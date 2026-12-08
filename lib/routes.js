/**
 * Browser-facing HTTP handlers for dsh-ssh-server.
 *
 * Five exact routes are registered on the DSH Connection Fetch channel:
 *   GET  /api/ssh-server/state
 *   POST /api/ssh-server/action
 *   GET  /api/ssh-server/read
 *   GET  /api/ssh-server/download
 *   POST /api/ssh-server/upload
 *
 * Every mutating action returns the fresh public state so the page never needs
 * a second round trip. Nothing here exposes stored passwords or passphrases
 * except the explicit `host_secret_reveal` action.
 */
import fs from 'node:fs'
import { Readable } from 'node:stream'
import { SshError, contentDisposition, errorResponse, isRecord, okResponse, readJsonBody, text } from './util.js'
import { parseSshConfigFile, findDefaultIdentityFile } from './ssh-config.js'

const MAX_UPLOAD_BYTES = 64 * 1024 * 1024

/** Build the complete public state document. */
function buildState({ store, manager }) {
  const snapshot = store.snapshot()
  const sessions = manager.list()
  let sshConfigExists = false
  try {
    sshConfigExists = fs.existsSync(store.sshConfigPath)
  } catch {
    sshConfigExists = false
  }
  return {
    version: 1,
    config: snapshot.config,
    settings: snapshot.settings,
    hosts: snapshot.hosts,
    sessions,
    active: store.activeInfo(),
    sshConfig: { path: store.sshConfigPath, exists: sshConfigExists },
    capabilities: {
      sftp: true,
      exec: true,
      connected: sessions.filter(session => session.status === 'connected').length,
    },
  }
}

/** Resolve an explicit host reference, the active host, or the default host. */
function resolveHostId(store, payload) {
  const source = isRecord(payload) ? payload : {}
  const explicit = text(source.hostId) || text(source.host)
  const reference =
    explicit ||
    store.activeInfo().hostId ||
    store.settings().defaultHostId ||
    store.hosts()[0]?.id ||
    ''
  if (reference === '') {
    throw new SshError('no-host', '还没有配置任何 SSH 主机，请先在「主机」页添加', { status: 400 })
  }
  const host = store.findHost(reference)
  if (!host) throw new SshError('host-not-found', '找不到该主机，请刷新后重试', { status: 404 })
  return host.id
}

/** Merge a form payload with a stored host record for connection testing. */
function mergeProbeHost(store, payload) {
  const source = isRecord(payload) ? payload : {}
  const existing = source.id ? store.getHost(text(source.id)) : null
  const probe = {
    id: existing?.id ?? '',
    label: text(source.label) || existing?.label || text(source.host),
    host: text(source.host) || existing?.host || '',
    port: source.port !== undefined ? Number(source.port) : existing?.port ?? 22,
    username: text(source.username) || existing?.username || 'root',
    authType: text(source.authType) || existing?.authType || 'password',
    privateKeyPath: text(source.privateKeyPath) || existing?.privateKeyPath || '',
    passphrase:
      typeof source.passphrase === 'string' && source.passphrase !== '' ? source.passphrase : existing?.passphrase ?? '',
    password: typeof source.password === 'string' && source.password !== '' ? source.password : existing?.password ?? '',
    fingerprint: existing?.fingerprint ?? '',
  }
  return probe
}

/** Format a message including the destination path. */
function savedMessage(host) {
  return `已保存主机 ${host.label}（${host.username}@${host.host}:${host.port}）`
}

export function createHandlers(deps) {
  const { store, manager, remoteFs, logger } = deps

  /** Wrap a handler with error mapping. */
  const guarded = handler => async request => {
    try {
      return await handler(request)
    } catch (error) {
      if (!(error instanceof SshError)) logger?.warn?.(`[ssh-server] route error: ${error?.stack ?? error}`)
      return errorResponse(error)
    }
  }

  /** GET /api/ssh-server/state */
  const state = guarded(async () => {
    const value = buildState({ store, manager })
    return okResponse(value)
  })

  /** Dispatch one action; returns `{ message, value? }`. */
  async function dispatch(name, payload) {
    switch (name) {
      case 'host_save': {
        const result = await store.upsertHost(payload)
        return {
          message: result.created ? `已添加主机 ${result.host.label}` : savedMessage(result.host),
          value: { host: store.publicHost(result.host.id), created: result.created },
        }
      }
      case 'host_delete': {
        const id = text(payload.id) || text(payload.hostId)
        const host = store.getHost(id ?? '')
        if (host) await manager.disconnect(host.id)
        const result = await store.deleteHost(id)
        return { message: '已删除主机', value: result }
      }
      case 'host_secret_reveal': {
        const result = store.revealSecret(text(payload.id ?? payload.hostId), text(payload.field))
        return { message: '已读取已保存的凭据', value: result }
      }
      case 'host_test': {
        const probe = mergeProbeHost(store, payload)
        const result = await manager.testConnection(probe)
        return {
          message: `连接成功（${result.latencyMs} ms）`,
          value: {
            ok: true,
            latencyMs: result.latencyMs,
            fingerprint: result.fingerprint,
            serverBanner: result.serverBanner,
          },
        }
      }
      case 'host_import_ssh_config': {
        const source = text(payload.path)
        const parsed = await parseSshConfigFile(source === '' ? undefined : source)
        const fallbackIdentity = await findDefaultIdentityFile()
        let imported = 0
        let skipped = 0
        const failures = []
        for (const entry of parsed.entries) {
          const existing = store.hosts().find(host => host.host === entry.host && host.port === entry.port && host.username === (entry.user || 'root'))
          if (existing) {
            skipped += 1
            continue
          }
          const identityFile = entry.identityFile || fallbackIdentity
          try {
            await store.upsertHost({
              label: entry.alias,
              host: entry.host,
              port: entry.port,
              username: entry.user || 'root',
              authType: identityFile ? 'privateKey' : 'agent',
              privateKeyPath: identityFile,
              remoteRoot: '',
            })
            imported += 1
          } catch (error) {
            failures.push(`${entry.alias}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        return {
          message: `已从 SSH 配置导入 ${imported} 个主机${skipped ? `，跳过 ${skipped} 个已存在项` : ''}`,
          value: { imported, skipped, failures, file: parsed.file },
        }
      }
      case 'connect': {
        const hostId = resolveHostId(store, payload)
        const session = await manager.connect(hostId)
        store.setActive(hostId, session.cwd ?? null)
        return { message: `已连接 ${session.user}@${session.host}:${session.port}`, value: { session } }
      }
      case 'disconnect': {
        const hostId = resolveHostId(store, payload)
        await manager.disconnect(hostId)
        return { message: '已断开连接', value: { id: hostId } }
      }
      case 'use': {
        const hostId = resolveHostId(store, payload)
        const target = text(payload.cwd)
        if (target !== '') {
          const listed = await remoteFs.list(hostId, target)
          store.setActive(hostId, listed.path)
          return { message: `工作目录已切换`, value: { active: store.activeInfo(), entries: listed } }
        }
        const session = manager.get(hostId)
        store.setActive(hostId, session?.cwd ?? null)
        return { message: '已选择主机', value: { active: store.activeInfo() } }
      }
      case 'cd': {
        const hostId = resolveHostId(store, payload)
        const listed = await remoteFs.list(hostId, text(payload.path))
        store.setActive(hostId, listed.path)
        const session = manager.get(hostId)
        if (session) session.cwd = listed.path
        await store.touchHost(hostId, { lastDirectory: listed.path }).catch(() => {})
        return { message: `已进入 ${listed.path}`, value: { active: store.activeInfo(), entries: listed, hostId } }
      }
      case 'list': {
        const hostId = resolveHostId(store, payload)
        const listed = await remoteFs.list(hostId, text(payload.path) || undefined)
        return { message: '', value: { ...listed, hostId } }
      }
      case 'stat_host': {
        const hostId = resolveHostId(store, payload)
        const stat = await remoteFs.stat(hostId, text(payload.path))
        return { message: '', value: { stat, hostId } }
      }
      case 'read_file': {
        const hostId = resolveHostId(store, payload)
        const read = await remoteFs.readFile(hostId, text(payload.path), {
          encoding: text(payload.encoding) || 'auto',
          maxBytes: payload.maxBytes,
          offset: payload.offset,
        })
        return { message: '', value: read }
      }
      case 'write_file': {
        const hostId = resolveHostId(store, payload)
        const written = await remoteFs.writeFile(hostId, text(payload.path), {
          content: typeof payload.content === 'string' ? payload.content : '',
          encoding: text(payload.encoding) || 'utf8',
          createParents: payload.createParents === true,
          expectedMtime: typeof payload.expectedMtime === 'number' ? payload.expectedMtime : undefined,
        })
        return { message: `已保存 ${written.path}`, value: written }
      }
      case 'edit_file': {
        const hostId = resolveHostId(store, payload)
        const edited = await remoteFs.edit(hostId, text(payload.path), {
          oldText: typeof payload.oldText === 'string' ? payload.oldText : '',
          newText: typeof payload.newText === 'string' ? payload.newText : '',
          replaceAll: payload.replaceAll === true,
          expectedCount: typeof payload.expectedCount === 'number' ? payload.expectedCount : undefined,
        })
        return { message: `已在 ${edited.path} 替换 ${edited.replacements} 处`, value: edited }
      }
      case 'create_file': {
        const hostId = resolveHostId(store, payload)
        const created = await remoteFs.createFile(hostId, text(payload.path), {
          content: typeof payload.content === 'string' ? payload.content : '',
          createParents: payload.createParents === true,
        })
        return { message: `已创建文件 ${created.path}`, value: created }
      }
      case 'create_dir': {
        const hostId = resolveHostId(store, payload)
        const created = await remoteFs.mkdir(hostId, text(payload.path), { recursive: payload.recursive !== false })
        return { message: `已创建目录 ${created.path}`, value: created }
      }
      case 'delete': {
        const hostId = resolveHostId(store, payload)
        const removed = await remoteFs.remove(hostId, text(payload.path), { recursive: payload.recursive === true })
        return { message: `已删除 ${removed.path}`, value: removed }
      }
      case 'move': {
        const hostId = resolveHostId(store, payload)
        const moved = await remoteFs.move(hostId, text(payload.from), text(payload.to), {
          overwrite: payload.overwrite === true,
        })
        return { message: `已重命名 ${moved.from} → ${moved.to}`, value: moved }
      }
      case 'copy': {
        const hostId = resolveHostId(store, payload)
        const copied = await remoteFs.copy(hostId, text(payload.from), text(payload.to), {
          overwrite: payload.overwrite === true,
          createParents: payload.createParents !== false,
        })
        return { message: `已复制 ${copied.from} → ${copied.to}`, value: copied }
      }
      case 'chmod': {
        const hostId = resolveHostId(store, payload)
        const result = await remoteFs.chmod(hostId, text(payload.path), text(payload.mode))
        return { message: `已修改权限 ${result.path} → ${result.mode}`, value: result }
      }
      case 'exec': {
        const hostId = resolveHostId(store, payload)
        const result = await manager.exec(hostId, text(payload.command), {
          cwd: text(payload.cwd) || undefined,
          timeoutMs: payload.timeoutMs,
          maxBytes: payload.maxBytes,
        })
        return { message: '', value: { ...result, hostId } }
      }
      case 'search': {
        const hostId = resolveHostId(store, payload)
        const result = await remoteFs.search(hostId, text(payload.path) || undefined, {
          pattern: text(payload.pattern),
          kind: text(payload.kind) === 'content' ? 'content' : 'name',
          maxResults: payload.maxResults,
          nocase: payload.nocase !== false,
        })
        return { message: '', value: { ...result, hostId } }
      }
      case 'settings_save': {
        const settings = await store.setSettings(isRecord(payload.settings) ? payload.settings : payload)
        return { message: '设置已保存', value: { settings } }
      }
      case 'config_reload': {
        await store.load({ reload: true })
        return { message: '配置文件已重新载入', value: { hosts: store.publicHosts(), settings: store.settings() } }
      }
      case 'config_open': {
        return { message: `配置文件：${store.configInfo().path}`, value: { path: store.configInfo().path } }
      }
      case 'refresh': {
        return { message: '已刷新', value: {} }
      }
      default:
        throw new SshError('unknown-action', `未知操作：${name || '(空)'}`, { status: 400 })
    }
  }

  /** POST /api/ssh-server/action */
  const action = guarded(async request => {
    const body = await readJsonBody(request, 32 * 1024 * 1024)
    const name = text(body.action)
    const payload = isRecord(body.payload) ? body.payload : {}
    const result = await dispatch(name, payload)
    const stateValue = buildState({ store, manager })
    return okResponse({
      message: result.message ?? '',
      state: stateValue,
      value: result.value ?? null,
    })
  })

  /** GET /api/ssh-server/read */
  const read = guarded(async request => {
    const url = new URL(request.url)
    const hostId = resolveHostId(store, {
      hostId: url.searchParams.get('hostId') ?? '',
      host: url.searchParams.get('host') ?? '',
    })
    const readValue = await remoteFs.readFile(hostId, url.searchParams.get('path') ?? '', {
      encoding: url.searchParams.get('mode') ?? 'auto',
      maxBytes: Number(url.searchParams.get('maxBytes') ?? '') || undefined,
      offset: Number(url.searchParams.get('offset') ?? '') || 0,
    })
    return okResponse(readValue)
  })

  /** GET /api/ssh-server/download */
  const download = guarded(async request => {
    const url = new URL(request.url)
    const hostId = resolveHostId(store, {
      hostId: url.searchParams.get('hostId') ?? '',
      host: url.searchParams.get('host') ?? '',
    })
    const opened = await remoteFs.openReadStream(hostId, url.searchParams.get('path') ?? '')
    const headers = {
      'content-type': 'application/octet-stream',
      'content-disposition': contentDisposition(opened.name, 'download.bin'),
      'cache-control': 'no-store',
    }
    if (typeof opened.size === 'number') headers['content-length'] = String(opened.size)
    return new Response(Readable.toWeb(opened.stream), { status: 200, headers })
  })

  /** POST /api/ssh-server/upload?hostId=&path=&overwrite=1 */
  const upload = guarded(async request => {
    const url = new URL(request.url)
    const hostId = resolveHostId(store, {
      hostId: url.searchParams.get('hostId') ?? '',
      host: url.searchParams.get('host') ?? '',
    })
    const remotePath = url.searchParams.get('path') ?? ''
    if (remotePath.trim() === '') throw new SshError('missing-path', '请提供远程保存路径', { status: 400 })
    const length = Number(request.headers.get('content-length') ?? '0')
    if (Number.isFinite(length) && length > MAX_UPLOAD_BYTES) {
      throw new SshError('upload-too-large', '上传文件超过 64 MB 限制', { status: 413 })
    }
    const array = await request.arrayBuffer()
    if (array.byteLength > MAX_UPLOAD_BYTES) {
      throw new SshError('upload-too-large', '上传文件超过 64 MB 限制', { status: 413 })
    }
    const written = await remoteFs.writeBytes(hostId, remotePath, Buffer.from(array))
    return okResponse({ ...written, message: `已上传 ${written.path}` })
  })

  return { state, action, read, download, upload, buildState, dispatch, resolveHostId }
}

export { buildState, resolveHostId, mergeProbeHost }
