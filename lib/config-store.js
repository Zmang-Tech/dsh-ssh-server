/**
 * Durable host configuration for dsh-ssh-server.
 *
 * Requirement: remote connections live in ONE config file inside the plugin
 * installation directory — `<packageDir>/config/ssh-hosts.json` — created
 * lazily, written atomically with restrictive permissions, and re-readable
 * after a hand edit. When that directory is not writable (read-only install),
 * the store falls back to `$DSH_HOME/ssh-server/ssh-hosts.json` and reports the
 * fallback in the public state.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { SshError, clampInt, isRecord, nowIso, text } from './util.js'

export const CONFIG_VERSION = 1
export const MAX_HOSTS = 200
export const AUTH_TYPES = ['password', 'privateKey', 'agent']
export const HOST_VERIFICATION_MODES = ['accept-new', 'strict', 'off']

/** Default settings, also the normalization baseline. */
export const DEFAULT_SETTINGS = Object.freeze({
  defaultHostId: '',
  connectTimeoutMs: 15000,
  keepaliveIntervalMs: 10000,
  commandTimeoutMs: 60000,
  maxReadBytes: 1048576,
  maxListEntries: 5000,
  hostVerification: 'accept-new',
})

/** Default settings schema limits used by normalization and the UI. */
export const SETTINGS_LIMITS = Object.freeze({
  connectTimeoutMs: [1000, 120000],
  keepaliveIntervalMs: [1000, 120000],
  commandTimeoutMs: [1000, 1800000],
  maxReadBytes: [1024, 64 * 1024 * 1024],
  maxListEntries: [10, 50000],
})

/** Fields that must never reach the browser. */
const SECRET_FIELDS = ['password', 'passphrase']

/** A fresh empty document. */
function emptyDocument() {
  return {
    version: CONFIG_VERSION,
    updatedAt: nowIso(),
    settings: { ...DEFAULT_SETTINGS },
    hosts: [],
  }
}

/** Normalize the settings object. */
export function normalizeSettings(input = {}) {
  const source = isRecord(input) ? input : {}
  const result = { ...DEFAULT_SETTINGS }
  result.defaultHostId = text(source.defaultHostId)
  for (const [key, limits] of Object.entries(SETTINGS_LIMITS)) {
    result[key] = clampInt(source[key], DEFAULT_SETTINGS[key], limits[0], limits[1])
  }
  const mode = text(source.hostVerification)
  result.hostVerification = HOST_VERIFICATION_MODES.includes(mode) ? mode : DEFAULT_SETTINGS.hostVerification
  return result
}

/** Slug for a new host id, deterministic from the connection tuple. */
export function hostSlug(host, port, username) {
  const base = String(host ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  const suffixPort = Number(port) && Number(port) !== 22 ? `_${Number(port)}` : ''
  const suffixUser = text(username) && text(username) !== 'root' ? `_${text(username).replace(/[^a-z0-9]+/gi, '_')}` : ''
  return `h_${base || 'host'}${suffixPort}${suffixUser}`
}

/** Coerce a raw stored host into the canonical record. */
function normalizeHost(input) {
  if (!isRecord(input)) return null
  const host = text(input.host)
  if (host === '') return null
  const port = clampInt(input.port, 22, 1, 65535)
  const username = text(input.username) || 'root'
  const authType = AUTH_TYPES.includes(text(input.authType)) ? text(input.authType) : 'password'
  const record = {
    id: text(input.id) || hostSlug(host, port, username),
    label: text(input.label) || host,
    host,
    port,
    username,
    authType,
    privateKeyPath: text(input.privateKeyPath),
    remoteRoot: text(input.remoteRoot),
    lastDirectory: text(input.lastDirectory),
    lastConnectedAt: text(input.lastConnectedAt),
    fingerprint: text(input.fingerprint),
    tags: Array.isArray(input.tags) ? input.tags.map(tag => text(tag)).filter(Boolean).slice(0, 20) : [],
    createdAt: text(input.createdAt) || nowIso(),
    updatedAt: text(input.updatedAt) || nowIso(),
  }
  for (const field of SECRET_FIELDS) {
    if (typeof input[field] === 'string' && input[field] !== '') record[field] = input[field]
  }
  return record
}

/** Normalize a whole document; invalid hosts are dropped. */
export function normalizeDocument(input) {
  const source = isRecord(input) ? input : {}
  const document = {
    version: CONFIG_VERSION,
    updatedAt: text(source.updatedAt) || nowIso(),
    settings: normalizeSettings(source.settings),
    hosts: [],
  }
  const seen = new Set()
  const rawHosts = Array.isArray(source.hosts) ? source.hosts.slice(0, MAX_HOSTS) : []
  for (const entry of rawHosts) {
    const host = normalizeHost(entry)
    if (!host) continue
    let id = host.id
    let counter = 2
    while (seen.has(id)) {
      id = `${host.id}_${counter}`
      counter += 1
    }
    seen.add(id)
    host.id = id
    document.hosts.push(host)
  }
  if (document.settings.defaultHostId && !seen.has(document.settings.defaultHostId)) {
    document.settings.defaultHostId = ''
  }
  return document
}

/** Public projection of one host (no secrets). */
export function publicHost(host) {
  if (!host) return null
  return {
    id: host.id,
    label: host.label,
    host: host.host,
    port: host.port,
    username: host.username,
    authType: host.authType,
    privateKeyPath: host.privateKeyPath,
    remoteRoot: host.remoteRoot,
    lastDirectory: host.lastDirectory,
    lastConnectedAt: host.lastConnectedAt,
    fingerprint: host.fingerprint,
    tags: [...(host.tags ?? [])],
    hasPassword: typeof host.password === 'string' && host.password !== '',
    hasPassphrase: typeof host.passphrase === 'string' && host.passphrase !== '',
    hasKey: host.privateKeyPath !== '',
    createdAt: host.createdAt,
    updatedAt: host.updatedAt,
  }
}

/** Serialize writes so two concurrent saves cannot interleave. */
function chain(previous, task) {
  return previous.then(task, task)
}

export class ConfigStore {
  /**
   * @param {{ packageDir: string, fallbackDir?: string, logger?: { info?: Function, warn?: Function }, configPath?: string }} options
   */
  constructor(options = {}) {
    const packageDir = path.resolve(text(options.packageDir) || process.cwd())
    const fallbackDir = path.resolve(
      text(options.fallbackDir) || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'ssh-server'),
    )
    this.packageDir = packageDir
    this.logger = options.logger ?? {}
    const configured = text(options.configPath)
    this.primaryFile = configured
      ? path.resolve(this.packageDir, configured)
      : path.join(packageDir, 'config', 'ssh-hosts.json')
    this.fallbackFile = path.join(fallbackDir, 'ssh-hosts.json')
    this.file = this.primaryFile
    this.writable = true
    this.usedFallback = false
    this.exists = false
    this.error = null
    this.loadedAt = 0
    this.data = emptyDocument()
    this.active = { hostId: null, cwd: null }
    this.writeChain = Promise.resolve()
    this.sshConfigPath = path.join(os.homedir(), '.ssh', 'config')
  }

  /** Public info about where the configuration lives. */
  configInfo() {
    return {
      path: this.file,
      primaryPath: this.primaryFile,
      fallbackPath: this.usedFallback ? this.fallbackFile : null,
      writable: this.writable,
      exists: this.exists,
      error: this.error,
      reloadedAt: this.loadedAt,
    }
  }

  /** Load (or reload) the file. A corrupt file is reported, not overwritten. */
  async load(options = {}) {
    const reload = options.reload === true
    this.error = null
    const candidates = []
    if (reload) candidates.push(this.primaryFile)
    candidates.push(this.primaryFile)
    if (this.fallbackFile !== this.primaryFile) candidates.push(this.fallbackFile)
    let chosen = this.primaryFile
    let content = null
    for (const candidate of candidates) {
      try {
        content = await fsp.readFile(candidate, 'utf8')
        chosen = candidate
        break
      } catch (error) {
        if (error && error.code === 'ENOENT') continue
        this.error = `读取配置失败：${error instanceof Error ? error.message : String(error)}`
      }
    }
    this.file = chosen
    this.usedFallback = chosen === this.fallbackFile
    this.exists = content !== null
    this.loadedAt = Date.now()
    if (content === null) {
      this.data = emptyDocument()
      return this.snapshot()
    }
    try {
      const parsed = JSON.parse(content)
      this.data = normalizeDocument(parsed)
    } catch (error) {
      this.data = emptyDocument()
      this.error = `配置文件不是合法的 JSON：${error instanceof Error ? error.message : String(error)}`
      this.logger.warn?.(`[ssh-server] ${this.error}`)
    }
    return this.snapshot()
  }

  /** Snapshot for the browser (no secrets). */
  snapshot() {
    return {
      config: this.configInfo(),
      settings: { ...this.data.settings },
      hosts: this.publicHosts(),
    }
  }

  settings() {
    return { ...this.data.settings }
  }

  hosts() {
    return this.data.hosts
  }

  hostCount() {
    return this.data.hosts.length
  }

  getHost(id) {
    const key = text(id)
    if (key === '') return null
    return this.data.hosts.find(host => host.id === key) ?? null
  }

  /** Resolve a host by id, then label, then (case-insensitive) hostname. */
  findHost(reference) {
    const key = text(reference).toLowerCase()
    if (key === '') return null
    return (
      this.data.hosts.find(host => host.id.toLowerCase() === key) ??
      this.data.hosts.find(host => host.label.toLowerCase() === key) ??
      this.data.hosts.find(host => host.host.toLowerCase() === key) ??
      null
    )
  }

  publicHost(id) {
    return publicHost(this.getHost(id))
  }

  publicHosts() {
    return this.data.hosts.map(publicHost)
  }

  /** Currently selected host (runtime only; sessions die with the plugin). */
  activeInfo() {
    return { hostId: this.active.hostId, cwd: this.active.cwd }
  }

  setActive(hostId, cwd) {
    this.active = {
      hostId: text(hostId) || null,
      cwd: typeof cwd === 'string' && cwd !== '' ? cwd : null,
    }
    return this.activeInfo()
  }

  /** Persist a new or updated host. */
  async upsertHost(payload = {}) {
    const source = isRecord(payload) ? payload : {}
    const requestedId = text(source.id)
    const existing = requestedId ? this.getHost(requestedId) : null
    const hostValue = text(source.host) || existing?.host || ''
    if (hostValue === '') throw new SshError('missing-host', '请填写远程主机地址', { status: 400 })
    if (hostValue.includes('/') || hostValue.includes(' ') || hostValue.includes('@')) {
      throw new SshError('bad-host', '主机地址不能包含空格、斜杠或用户名', { status: 400 })
    }
    const port = clampInt(source.port, existing?.port ?? 22, 1, 65535)
    const username = text(source.username) || existing?.username || 'root'
    const authType = AUTH_TYPES.includes(text(source.authType))
      ? text(source.authType)
      : existing?.authType ?? 'password'
    const now = nowIso()
    const record = {
      id: existing?.id ?? '',
      label: text(source.label) || existing?.label || hostValue,
      host: hostValue,
      port,
      username,
      authType,
      privateKeyPath: source.privateKeyPath !== undefined ? text(source.privateKeyPath) : existing?.privateKeyPath ?? '',
      remoteRoot: source.remoteRoot !== undefined ? text(source.remoteRoot) : existing?.remoteRoot ?? '',
      lastDirectory: existing?.lastDirectory ?? '',
      lastConnectedAt: existing?.lastConnectedAt ?? '',
      fingerprint: existing?.fingerprint ?? '',
      tags: Array.isArray(source.tags) ? source.tags.map(tag => text(tag)).filter(Boolean).slice(0, 20) : existing?.tags ?? [],
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    for (const field of SECRET_FIELDS) {
      if (typeof source[field] === 'string' && source[field] !== '') record[field] = source[field]
      else if (existing?.[field] !== undefined && source[`clear${field === 'password' ? 'Password' : 'Passphrase'}`] !== true) {
        record[field] = existing[field]
      }
    }
    if (source.clearPassword === true) delete record.password
    if (source.clearPassphrase === true) delete record.passphrase
    if (authType === 'password' && record.password === undefined && source.password === undefined && !existing) {
      // allow saving without a stored secret; the connect step reports the missing password
    }
    if (!existing) {
      if (this.data.hosts.length >= MAX_HOSTS) throw new SshError('too-many-hosts', '主机数量已达上限', { status: 400 })
      let id = hostSlug(hostValue, port, username)
      let counter = 2
      while (this.getHost(id)) {
        id = `${hostSlug(hostValue, port, username)}_${counter}`
        counter += 1
      }
      record.id = id
      record.createdAt = now
      this.data.hosts.push(record)
    } else {
      record.id = existing.id
      const index = this.data.hosts.findIndex(host => host.id === existing.id)
      this.data.hosts[index] = record
    }
    if (this.data.settings.defaultHostId === '' || !this.getHost(this.data.settings.defaultHostId)) {
      this.data.settings.defaultHostId = record.id
    }
    this.data.updatedAt = now
    await this.flush()
    return { host: record, created: !existing }
  }

  /** Remove a host and clear references to it. */
  async deleteHost(id) {
    const key = text(id)
    const index = this.data.hosts.findIndex(host => host.id === key)
    if (index < 0) throw new SshError('host-not-found', '主机不存在', { status: 404 })
    this.data.hosts.splice(index, 1)
    if (this.data.settings.defaultHostId === key) {
      this.data.settings.defaultHostId = this.data.hosts[0]?.id ?? ''
    }
    if (this.active.hostId === key) this.setActive(null, null)
    this.data.updatedAt = nowIso()
    await this.flush()
    return { id: key }
  }

  /** Reveal one stored secret for the settings form. */
  revealSecret(id, field) {
    if (!SECRET_FIELDS.includes(field)) throw new SshError('bad-field', '不支持的字段', { status: 400 })
    const host = this.getHost(id)
    if (!host) throw new SshError('host-not-found', '主机不存在', { status: 404 })
    const secret = host[field]
    if (typeof secret !== 'string' || secret === '') throw new SshError('secret-not-stored', '没有保存该字段的值', { status: 404 })
    return { id: host.id, field, secret }
  }

  /** Merge settings. */
  async setSettings(patch = {}) {
    const next = normalizeSettings({ ...this.data.settings, ...(isRecord(patch) ? patch : {}) })
    if (next.defaultHostId && !this.getHost(next.defaultHostId)) next.defaultHostId = ''
    this.data.settings = next
    this.data.updatedAt = nowIso()
    await this.flush()
    return { ...next }
  }

  /** Record connection metadata (last directory and host key fingerprint). */
  async touchHost(id, patch = {}) {
    const host = this.getHost(id)
    if (!host) return null
    if (typeof patch.lastDirectory === 'string' && patch.lastDirectory !== '') host.lastDirectory = patch.lastDirectory
    if (typeof patch.fingerprint === 'string' && patch.fingerprint !== '') host.fingerprint = patch.fingerprint
    if (typeof patch.lastConnectedAt === 'string' && patch.lastConnectedAt !== '') host.lastConnectedAt = patch.lastConnectedAt
    host.updatedAt = nowIso()
    this.data.updatedAt = host.updatedAt
    await this.flush()
    return host
  }

  /** Persist the document atomically, switching to the fallback on permission errors. */
  flush() {
    const task = async () => {
      const serialized = `${JSON.stringify(this.data, null, 2)}\n`
      const targets = this.usedFallback ? [this.fallbackFile, this.primaryFile] : [this.primaryFile, this.fallbackFile]
      let lastError = null
      for (const target of targets) {
        try {
          if (this.exists && this.error && target === this.file) await this.#backupCorrupt(target)
          await this.#writeAtomic(target, serialized)
          if (target !== this.file) {
            this.file = target
            this.usedFallback = target === this.fallbackFile
            this.writable = !this.usedFallback
            this.loadedAt = Date.now()
          }
          this.exists = true
          this.error = null
          return
        } catch (error) {
          lastError = error
          const code = error && typeof error === 'object' ? error.code : ''
          if (!['EACCES', 'EPERM', 'EROFS', 'ENOTSUP'].includes(String(code))) break
        }
      }
      this.error = `保存配置失败：${lastError instanceof Error ? lastError.message : String(lastError)}`
      throw new SshError('config-write-failed', this.error, { status: 500 })
    }
    this.writeChain = chain(this.writeChain, task)
    return this.writeChain
  }

  /** Copy an unparseable file aside before the first successful overwrite. */
  async #backupCorrupt(file) {
    const backup = `${file}.corrupt-${Date.now().toString(36)}.json`
    try {
      await fsp.copyFile(file, backup)
      this.logger.warn?.(`[ssh-server] 无法解析的配置已备份到 ${backup}`)
      this.error = null
    } catch {
      // A failed backup must not block saving a valid document.
    }
  }

  /** Write one file atomically with 0600 permissions where supported. */
  async #writeAtomic(file, serialized) {
    await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    const temporary = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`
    try {
      await fsp.writeFile(temporary, serialized, { encoding: 'utf8', mode: 0o600 })
      try {
        await fsp.chmod(temporary, 0o600)
      } catch {
        // Windows and some filesystems do not support POSIX modes.
      }
      try {
        await fsp.rename(temporary, file)
      } catch (error) {
        // Some Windows sandboxes expose the write target across a device
        // boundary, where rename is refused with EXDEV. The copy fallback is
        // not atomic, but it keeps the single-file contract working.
        if (error && error.code === 'EXDEV') {
          await fsp.copyFile(temporary, file)
          await fsp.rm(temporary, { force: true })
        } else {
          throw error
        }
      }
    } catch (error) {
      await fsp.rm(temporary, { force: true }).catch(() => {})
      throw error
    }
  }
}

export { SECRET_FIELDS }
