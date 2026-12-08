/**
 * SSH transport for dsh-ssh-server.
 *
 * Owns one `ssh2.Client` per saved host, the SFTP subsystem used by
 * `lib/remote-fs.js`, non-interactive command execution for the terminal card
 * and the agent tool, host-key pinning, and reconnect-free error mapping.
 * Nothing here touches the browser; routes and tools call into it.
 */
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import ssh2 from 'ssh2'
import { SshError, clampInt, errorText, nowIso, text } from './util.js'
import { shellQuote } from './paths.js'

const { Client } = ssh2

/** Default cap for a single exec stream (stdout+stderr). */
const DEFAULT_EXEC_BYTES = 1024 * 1024

/** Compute the OpenSSH-style SHA256 fingerprint of a host key blob. */
export function fingerprintOf(key) {
  const hash = createHash('sha256').update(key).digest('base64').replace(/=+$/u, '')
  return `SHA256:${hash}`
}

/** Expand `~` in a local path. */
function expandLocal(value) {
  const raw = text(value)
  if (raw === '' || raw === '~') return raw === '~' ? os.homedir() : ''
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(os.homedir(), raw.slice(2))
  return raw
}

/** Map a low-level ssh2/network error to a stable SshError. */
export function mapConnectionError(error, stage = 'connect') {
  if (error instanceof SshError) return error
  const code = String(error?.code ?? '')
  const level = String(error?.level ?? '')
  const message = error instanceof Error ? error.message : String(error ?? '')
  const lower = message.toLowerCase()
  if (
    lower.includes('fingerprint') ||
    lower.includes('host key') ||
    lower.includes('host denied') ||
    lower.includes('verification failed')
  ) {
    return new SshError('host-key-mismatch', '主机密钥与已记录的不一致，连接已拒绝；如确认服务器已更换密钥，请在设置中清除指纹或关闭校验', { status: 409 })
  }
  if (level === 'client-authentication') {
    return new SshError('ssh-auth-failed', `SSH 认证失败：${message || '用户名、密码或私钥不正确'}`, { status: 401 })
  }
  if (code === 'ECONNREFUSED') return new SshError('ssh-connection-refused', '目标主机拒绝连接，请确认 SSH 服务已启动且端口正确', { status: 502 })
  if (['ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN'].includes(code)) {
    return new SshError('ssh-unreachable', '无法连接目标主机（网络不可达或地址错误）', { status: 502 })
  }
  if (['ECONNRESET', 'EPIPE', 'ENOTCONN'].includes(code) || lower.includes('disconnect')) {
    return new SshError('ssh-disconnected', `SSH 连接已断开${message ? `：${message}` : ''}`, { status: 502 })
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return new SshError('ssh-timeout', 'SSH 连接超时', { status: 504 })
  }
  return new SshError(stage === 'sftp' ? 'sftp-failed' : 'ssh-failed', `SSH 连接失败：${message || '未知错误'}`, { status: 502 })
}

/** Public session view for the browser. */
function sessionView(session) {
  const host = session.host
  return {
    hostId: session.hostId,
    label: host.label,
    user: host.username,
    host: host.host,
    port: host.port,
    status: session.status,
    cwd: session.cwd ?? null,
    home: session.home ?? null,
    connectedAt: session.connectedAt ?? null,
    lastError: session.lastError ?? null,
    serverBanner: session.serverBanner ?? null,
  }
}

export class SshManager {
  /**
   * @param {{ store: import('./config-store.js').ConfigStore, logger?: { info?: Function, warn?: Function, error?: Function } }} options
   */
  constructor(options = {}) {
    this.store = options.store
    this.logger = options.logger ?? {}
    /** @type {Map<string, any>} */
    this.sessions = new Map()
  }

  /** All live session views. */
  list() {
    return [...this.sessions.values()].map(sessionView)
  }

  /** Raw session record for one host, or null. */
  get(hostId) {
    return this.sessions.get(text(hostId)) ?? null
  }

  /** Session view for one host, or null. */
  getView(hostId) {
    const session = this.get(hostId)
    return session ? sessionView(session) : null
  }

  /** True when the host has a ready client. */
  isConnected(hostId) {
    const session = this.get(hostId)
    return Boolean(session && session.status === 'connected' && session.client)
  }

  /** Ensure a host record exists, mapping by id/label/hostname. */
  requireHost(reference) {
    const host = this.store.findHost(reference)
    if (!host) throw new SshError('host-not-found', '找不到该主机，请先在「主机」页添加', { status: 404 })
    return host
  }

  /** Connect (or reuse) a host session, resolving the internal session record. */
  async ensure(hostId) {
    const host = this.requireHost(hostId)
    const existing = this.sessions.get(host.id)
    if (existing?.status === 'connected') return existing
    if (existing?.status === 'connecting' && existing.connectPromise) {
      await existing.connectPromise
      const ready = this.sessions.get(host.id)
      if (ready) return ready
      throw new SshError('ssh-disconnected', 'SSH 连接不可用，请重新连接', { status: 502 })
    }
    await this.connect(host.id)
    const session = this.sessions.get(host.id)
    if (!session) throw new SshError('ssh-disconnected', 'SSH 连接不可用，请重新连接', { status: 502 })
    return session
  }

  /** Connect a host, returning its session view. */
  async connect(hostId) {
    const host = this.requireHost(hostId)
    const existing = this.sessions.get(host.id)
    if (existing?.status === 'connected') return sessionView(existing)
    if (existing?.status === 'connecting' && existing.connectPromise) {
      await existing.connectPromise
      return sessionView(this.sessions.get(host.id) ?? existing)
    }
    const settings = this.store.settings()
    const session = {
      hostId: host.id,
      host,
      client: null,
      sftp: null,
      sftpPromise: null,
      status: 'connecting',
      cwd: null,
      home: null,
      connectedAt: null,
      lastError: null,
      serverBanner: null,
      connectPromise: null,
    }
    this.sessions.set(host.id, session)
    session.connectPromise = this.#open(session, settings)
    try {
      await session.connectPromise
      return sessionView(session)
    } finally {
      session.connectPromise = null
    }
  }

  /** Build the ssh2 connection options for a host. */
  async #connectionOptions(host, settings) {
    const options = {
      host: host.host,
      port: host.port || 22,
      username: host.username,
      readyTimeout: clampInt(settings.connectTimeoutMs, 15000, 1000, 120000),
      keepaliveInterval: clampInt(settings.keepaliveIntervalMs, 10000, 1000, 120000),
      keepaliveCountMax: 3,
      hostVerifier: () => true,
    }
    if (host.authType === 'privateKey') {
      const keyPath = expandLocal(host.privateKeyPath)
      if (keyPath === '') throw new SshError('missing-private-key', '请填写私钥文件路径', { status: 400 })
      try {
        options.privateKey = await fs.readFile(keyPath)
      } catch (error) {
        throw new SshError('key-read-failed', `无法读取私钥文件：${errorText(error)}`, { status: 400 })
      }
      if (host.passphrase) options.passphrase = host.passphrase
    } else if (host.authType === 'agent') {
      const agent = text(process.env.SSH_AUTH_SOCK)
      if (agent === '') throw new SshError('agent-unavailable', '未检测到 SSH agent（SSH_AUTH_SOCK 为空）', { status: 400 })
      options.agent = agent
    } else {
      if (!host.password) throw new SshError('missing-password', '请填写密码，或改用私钥认证', { status: 400 })
      options.password = host.password
    }
    return options
  }

  /** Open the client and wait for `ready`. */
  async #open(session, settings) {
    const host = session.host
    const mode = settings.hostVerification || 'accept-new'
    let lastFingerprint = ''
    let options
    try {
      options = await this.#connectionOptions(host, settings)
    } catch (error) {
      session.status = 'error'
      session.lastError = error instanceof Error ? error.message : String(error)
      throw error
    }
    options.hostVerifier = key => {
      const fingerprint = fingerprintOf(key)
      lastFingerprint = fingerprint
      if (mode === 'off') return true
      if (host.fingerprint) return host.fingerprint === fingerprint
      return mode === 'accept-new'
    }
    const client = new Client()
    session.client = client
    const timeoutMs = clampInt(settings.connectTimeoutMs, 15000, 1000, 120000) + 2000
    await new Promise((resolve, reject) => {
      let settled = false
      const settle = error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) {
          session.status = 'error'
          session.lastError = error instanceof Error ? error.message : String(error)
          try {
            client.end()
          } catch {
            // ignore
          }
          this.sessions.delete(host.id)
          reject(error)
        } else {
          resolve()
        }
      }
      const timer = setTimeout(() => {
        try {
          client.destroy()
        } catch {
          // ignore
        }
        settle(new SshError('ssh-timeout', 'SSH 连接超时，请检查主机地址、端口和网络', { status: 504 }))
      }, timeoutMs)
      client.once('ready', () => settle(null))
      client.once('error', error => settle(mapConnectionError(error)))
      client.once('close', () => settle(new SshError('ssh-disconnected', 'SSH 连接在就绪前被关闭', { status: 502 })))
      client.on('banner', banner => {
        session.serverBanner = String(banner ?? '').slice(0, 1000)
      })
      client.on('error', error => {
        if (session.status === 'connected') session.lastError = error instanceof Error ? error.message : String(error)
      })
      client.on('close', () => {
        if (session.status === 'connected') {
          session.status = 'closed'
          session.sftp = null
          session.sftpPromise = null
          session.client = null
        }
      })
      client.connect(options)
    })
    session.status = 'connected'
    session.connectedAt = nowIso()
    session.lastError = null
    if (!host.fingerprint && lastFingerprint && mode !== 'off') {
      await this.store.touchHost(host.id, { fingerprint: lastFingerprint, lastConnectedAt: nowIso() }).catch(() => {})
      host.fingerprint = lastFingerprint
    } else {
      await this.store.touchHost(host.id, { lastConnectedAt: nowIso() }).catch(() => {})
    }
    try {
      session.home = await this.sftpRealpath(session, '.')
    } catch {
      session.home = null
    }
    session.cwd = host.lastDirectory || host.remoteRoot || session.home || '/'
    this.logger.info?.(`[ssh-server] connected ${host.username}@${host.host}:${host.port} (cwd ${session.cwd})`)
    return session
  }

  /** Promisified `sftp.realpath`. */
  async sftpRealpath(session, remotePath) {
    const sftp = await this.getSftpFor(session)
    return new Promise((resolve, reject) => {
      sftp.realpath(remotePath, (error, resolved) => {
        if (error) reject(mapConnectionError(error, 'sftp'))
        else resolve(String(resolved))
      })
    })
  }

  /** Get (create once) the SFTP subsystem for a live session. */
  async getSftpFor(session) {
    if (session.sftp) return session.sftp
    if (session.sftpPromise) return session.sftpPromise
    const client = session.client
    if (!client) throw new SshError('ssh-disconnected', 'SSH 连接不可用，请重新连接', { status: 502 })
    session.sftpPromise = new Promise((resolve, reject) => {
      client.sftp((error, sftp) => {
        session.sftpPromise = null
        if (error) {
          reject(mapConnectionError(error, 'sftp'))
          return
        }
        session.sftp = sftp
        sftp.on('close', () => {
          session.sftp = null
        })
        resolve(sftp)
      })
    })
    return session.sftpPromise
  }

  /** Get the SFTP subsystem for a host id, connecting if needed. */
  async getSftp(hostId) {
    const session = await this.ensure(hostId)
    return this.getSftpFor(session)
  }

  /** Run `fn(sftp, session)` with a connected SFTP subsystem, retrying once after a drop. */
  async withSftp(hostId, fn) {
    const session = await this.ensure(hostId)
    try {
      const sftp = await this.getSftpFor(session)
      return await fn(sftp, session)
    } catch (error) {
      const mapped = error instanceof SshError ? error : mapConnectionError(error, 'sftp')
      if (mapped.code === 'ssh-disconnected' || mapped.code === 'sftp-failed') {
        session.status = 'closed'
        this.sessions.delete(session.hostId)
        const retried = await this.ensure(hostId)
        const sftp = await this.getSftpFor(retried)
        return fn(sftp, retried)
      }
      throw mapped
    }
  }

  /** Execute one non-interactive command on a host. */
  async exec(hostId, command, options = {}) {
    const raw = String(command ?? '')
    if (raw.trim() === '') throw new SshError('missing-command', '命令不能为空', { status: 400 })
    const maxBytes = clampInt(options.maxBytes, DEFAULT_EXEC_BYTES, 1024, 16 * 1024 * 1024)
    const settings = this.store.settings()
    const timeoutMs = clampInt(options.timeoutMs, settings.commandTimeoutMs, 1000, 1800000)
    const session = await this.ensure(hostId)
    const host = session.host
    const cwd = typeof options.cwd === 'string' && options.cwd !== '' ? options.cwd : session.cwd
    const fullCommand = cwd ? `cd ${shellQuote(cwd)} && ${raw}` : raw
    const client = session.client
    if (!client) throw new SshError('ssh-disconnected', 'SSH 连接不可用，请重新连接', { status: 502 })
    const startedAt = Date.now()
    return new Promise((resolve, reject) => {
      let settled = false
      let timedOut = false
      let truncated = false
      let stdoutBytes = 0
      let stderrBytes = 0
      const stdout = []
      const stderr = []
      let timer = null
      const finish = (error, exitCode = null, exitSignal = null, stream = null) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (error) {
          reject(mapConnectionError(error))
          return
        }
        resolve({
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          code: timedOut ? null : exitCode,
          signal: timedOut ? 'timeout' : exitSignal,
          durationMs: Date.now() - startedAt,
          truncated,
          cwd: cwd ?? null,
          command: raw,
          host: `${host.username}@${host.host}:${host.port}`,
        })
        if (stream) {
          try {
            stream.close()
          } catch {
            // ignore
          }
        }
      }
      client.exec(fullCommand, { env: {} }, (error, stream) => {
        if (error) {
          finish(error)
          return
        }
        timer = setTimeout(() => {
          timedOut = true
          try {
            stream.close()
          } catch {
            // ignore
          }
          finish(null, null, 'timeout')
        }, timeoutMs)
        stream.on('data', chunk => {
          if (stdoutBytes >= maxBytes) {
            truncated = true
            return
          }
          const room = maxBytes - stdoutBytes
          const slice = chunk.length > room ? chunk.subarray(0, room) : chunk
          if (slice.length < chunk.length) truncated = true
          stdoutBytes += slice.length
          stdout.push(slice)
        })
        stream.stderr.on('data', chunk => {
          if (stderrBytes >= maxBytes) {
            truncated = true
            return
          }
          const room = maxBytes - stderrBytes
          const slice = chunk.length > room ? chunk.subarray(0, room) : chunk
          if (slice.length < chunk.length) truncated = true
          stderrBytes += slice.length
          stderr.push(slice)
        })
        stream.once('exit', exitCode => {
          // The exit status arrives before the stream is drained, so keep the
          // code and finish on `close`.
          stream.exitCode = exitCode ?? null
        })
        stream.once('close', (code, signal) => {
          const resolvedCode = typeof stream.exitCode === 'number' ? stream.exitCode : typeof code === 'number' ? code : null
          finish(null, resolvedCode, signal ?? null, stream)
        })
        stream.once('error', streamError => {
          finish(streamError)
        })
      })
    })
  }

  /**
   * Probe one host configuration without registering a session.
   * Secrets can come from the payload (form) or from a stored host record.
   * @returns {Promise<{ latencyMs: number, fingerprint: string, serverBanner: string }>}
   */
  async testConnection(hostLike) {
    const settings = this.store.settings()
    const host = {
      id: text(hostLike?.id) || 'probe',
      label: text(hostLike?.label) || text(hostLike?.host),
      host: text(hostLike?.host),
      port: clampInt(hostLike?.port, 22, 1, 65535),
      username: text(hostLike?.username) || 'root',
      authType: ['password', 'privateKey', 'agent'].includes(text(hostLike?.authType)) ? text(hostLike.authType) : 'password',
      password: typeof hostLike?.password === 'string' ? hostLike.password : '',
      privateKeyPath: text(hostLike?.privateKeyPath),
      passphrase: typeof hostLike?.passphrase === 'string' ? hostLike.passphrase : '',
      fingerprint: text(hostLike?.fingerprint),
    }
    if (host.host === '') throw new SshError('missing-host', '请填写远程主机地址', { status: 400 })
    const options = await this.#connectionOptions(host, settings)
    const mode = settings.hostVerification || 'accept-new'
    let fingerprint = ''
    let banner = ''
    options.hostVerifier = key => {
      fingerprint = fingerprintOf(key)
      if (mode === 'off') return true
      if (host.fingerprint) return host.fingerprint === fingerprint
      return mode === 'accept-new'
    }
    const client = new Client()
    const startedAt = Date.now()
    const timeoutMs = clampInt(settings.connectTimeoutMs, 15000, 1000, 120000) + 2000
    const result = await new Promise((resolve, reject) => {
      let settled = false
      const settle = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) {
          try {
            client.end()
          } catch {
            // ignore
          }
          reject(mapConnectionError(error))
        } else {
          resolve(value)
        }
      }
      const timer = setTimeout(() => {
        try {
          client.destroy()
        } catch {
          // ignore
        }
        settle(new SshError('ssh-timeout', 'SSH 连接超时，请检查主机地址、端口和网络', { status: 504 }))
      }, timeoutMs)
      client.on('banner', value => {
        banner = String(value ?? '').slice(0, 1000)
      })
      client.once('ready', () => settle(null, { latencyMs: Date.now() - startedAt, fingerprint, serverBanner: banner }))
      client.once('error', error => settle(error))
      client.once('close', () => settle(new SshError('ssh-disconnected', 'SSH 连接在就绪前被关闭', { status: 502 })))
      client.connect(options)
    })
    try {
      client.end()
    } catch {
      // ignore
    }
    return result
  }

  /** Close one host session. */
  async disconnect(hostId) {
    const key = text(hostId)
    const session = this.sessions.get(key)
    if (!session) return { id: key }
    this.sessions.delete(key)
    session.status = 'closed'
    const client = session.client
    session.client = null
    session.sftp = null
    session.sftpPromise = null
    if (client) {
      await new Promise(resolve => {
        const done = () => resolve()
        try {
          client.once('close', done)
          client.end()
        } catch {
          done()
          return
        }
        setTimeout(done, 2000).unref?.()
      })
    }
    return { id: key }
  }

  /** Close every session (plugin disposal). */
  dispose() {
    for (const session of [...this.sessions.values()]) {
      session.status = 'closed'
      try {
        session.client?.end()
      } catch {
        // ignore
      }
      try {
        session.client?.destroy()
      } catch {
        // ignore
      }
    }
    this.sessions.clear()
  }
}
