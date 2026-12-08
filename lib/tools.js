/**
 * Agent-facing `ssh_server` tool.
 *
 * One tool, one action enum. It talks to the same ConfigStore / SshManager /
 * RemoteFs instances as the browser routes, so a remote connection or working
 * directory chosen in the panel is the same one the model sees, and vice versa.
 */
import { SshError, clampInt, humanSize, isRecord, text } from './util.js'
import { parseSshConfigFile, findDefaultIdentityFile } from './ssh-config.js'

const ACTIONS = [
  'status',
  'list_hosts',
  'host_save',
  'host_delete',
  'import_ssh_config',
  'connect',
  'disconnect',
  'use',
  'cd',
  'pwd',
  'ls',
  'stat',
  'read_file',
  'write_file',
  'append_file',
  'edit_file',
  'create_file',
  'mkdir',
  'delete',
  'move',
  'copy',
  'chmod',
  'exec',
  'upload',
  'download',
  'search',
  'settings_save',
  'config_reload',
]

const DEFAULT_TOOL_READ_BYTES = 256 * 1024
const MAX_TOOL_READ_BYTES = 4 * 1024 * 1024
const MAX_TOOL_LIST_ENTRIES = 500

/** Resolve the host reference for one tool call. */
function pickHostId(store, args) {
  const reference =
    text(args.host) ||
    text(args.host_id) ||
    store.activeInfo().hostId ||
    store.settings().defaultHostId ||
    store.hosts()[0]?.id ||
    ''
  if (reference === '') {
    throw new SshError('no-host', '还没有配置任何 SSH 主机。先用 action=host_save 添加一个主机，或让用户在「SSH远程」面板中添加。', {
      status: 400,
    })
  }
  const host = store.findHost(reference)
  if (!host) throw new SshError('host-not-found', `找不到主机 ${reference}`, { status: 404 })
  return host.id
}

/** Compact entry projection for tool results. */
function compactEntries(entries) {
  return entries.slice(0, MAX_TOOL_LIST_ENTRIES).map(entry => ({
    name: entry.name,
    type: entry.type,
    size: entry.size,
    humanSize: humanSize(entry.size),
    mtime: entry.mtime,
    mode: entry.mode,
  }))
}

/** Compact session projection. */
function compactSession(session) {
  if (!session) return null
  return {
    hostId: session.hostId,
    label: session.label,
    user: session.user,
    host: session.host,
    port: session.port,
    status: session.status,
    cwd: session.cwd,
    home: session.home,
    lastError: session.lastError,
  }
}

/** Current workspace (active host + cwd) as a tool result. */
function activeView(store, manager) {
  const active = store.activeInfo()
  const host = active.hostId ? store.publicHost(active.hostId) : null
  return {
    host: host
      ? { id: host.id, label: host.label, user: host.username, host: host.host, port: host.port, authType: host.authType }
      : null,
    cwd: active.cwd,
    session: host ? compactSession(manager.getView(host.id)) : null,
  }
}

/**
 * Build the tool definition.
 * @param {{ store: import('./config-store.js').ConfigStore, manager: import('./ssh-manager.js').SshManager, remoteFs: import('./remote-fs.js').RemoteFs, logger?: any }} deps
 */
export function createToolDefinition(deps) {
  const { store, manager, remoteFs, logger } = deps

  /** Execute one action; throws SshError on failure. */
  async function run(args) {
    const action = text(args?.action)
    switch (action) {
      case 'status': {
        return {
          config: store.configInfo(),
          hostCount: store.hostCount(),
          sessions: manager.list().map(compactSession),
          active: activeView(store, manager),
          settings: store.settings(),
        }
      }
      case 'list_hosts': {
        return {
          hosts: store.publicHosts().map(host => ({
            id: host.id,
            label: host.label,
            host: host.host,
            port: host.port,
            username: host.username,
            authType: host.authType,
            hasPassword: host.hasPassword,
            hasKey: host.hasKey,
            privateKeyPath: host.privateKeyPath,
            remoteRoot: host.remoteRoot,
            lastDirectory: host.lastDirectory,
            connected: manager.isConnected(host.id),
          })),
          active: store.activeInfo(),
        }
      }
      case 'host_save': {
        const explicitAddress = text(args.hostname) || text(args.host_address) || text(args.address)
        const payload = {
          id: text(args.id),
          label: text(args.label),
          // Without an id, `host` is treated as the address (agent-friendly
          // shorthand); with an id it is only the lookup reference.
          host: explicitAddress || (text(args.id) === '' ? text(args.host) : ''),
          port: args.port,
          username: text(args.username),
          authType: text(args.auth_type),
          password: typeof args.password === 'string' ? args.password : undefined,
          privateKeyPath: text(args.private_key_path),
          passphrase: typeof args.passphrase === 'string' ? args.passphrase : undefined,
          remoteRoot: text(args.remote_root),
          clearPassword: args.clear_password === true,
          clearPassphrase: args.clear_passphrase === true,
        }
        const result = await store.upsertHost(payload)
        return { host: store.publicHost(result.host.id), created: result.created }
      }
      case 'host_delete': {
        const id = text(args.id) || pickHostId(store, args)
        await manager.disconnect(id)
        return await store.deleteHost(id)
      }
      case 'import_ssh_config': {
        const parsed = await parseSshConfigFile(text(args.path) || undefined)
        const fallbackIdentity = await findDefaultIdentityFile()
        let imported = 0
        let skipped = 0
        for (const entry of parsed.entries) {
          const existing = store
            .hosts()
            .find(host => host.host === entry.host && host.port === entry.port && host.username === (entry.user || 'root'))
          if (existing) {
            skipped += 1
            continue
          }
          const identityFile = entry.identityFile || fallbackIdentity
          await store.upsertHost({
            label: entry.alias,
            host: entry.host,
            port: entry.port,
            username: entry.user || 'root',
            authType: identityFile ? 'privateKey' : 'agent',
            privateKeyPath: identityFile,
          })
          imported += 1
        }
        return { file: parsed.file, imported, skipped }
      }
      case 'connect': {
        const hostId = pickHostId(store, args)
        const session = await manager.connect(hostId)
        store.setActive(hostId, session.cwd)
        return { session: compactSession(session), active: activeView(store, manager) }
      }
      case 'disconnect': {
        const hostId = pickHostId(store, args)
        await manager.disconnect(hostId)
        return { hostId, status: 'closed' }
      }
      case 'use': {
        const hostId = pickHostId(store, args)
        if (text(args.cwd) || text(args.path)) {
          const listed = await remoteFs.list(hostId, text(args.cwd) || text(args.path))
          store.setActive(hostId, listed.path)
          const session = manager.get(hostId)
          if (session) session.cwd = listed.path
          return { active: activeView(store, manager), entries: compactEntries(listed.entries) }
        }
        const session = manager.get(hostId)
        store.setActive(hostId, session?.cwd ?? null)
        return { active: activeView(store, manager) }
      }
      case 'cd': {
        const hostId = pickHostId(store, args)
        const listed = await remoteFs.list(hostId, text(args.path) || text(args.cwd))
        store.setActive(hostId, listed.path)
        const session = manager.get(hostId)
        if (session) session.cwd = listed.path
        await store.touchHost(hostId, { lastDirectory: listed.path }).catch(() => {})
        return { active: activeView(store, manager), path: listed.path, entries: compactEntries(listed.entries) }
      }
      case 'pwd': {
        const hostId = pickHostId(store, args)
        const session = await manager.ensure(hostId)
        return { hostId, cwd: session.cwd, home: session.home, host: `${session.host.username}@${session.host.host}:${session.host.port}` }
      }
      case 'ls': {
        const hostId = pickHostId(store, args)
        const listed = await remoteFs.list(hostId, text(args.path) || undefined)
        return {
          path: listed.path,
          parent: listed.parent,
          entries: compactEntries(listed.entries),
          total: listed.total,
          truncated: listed.truncated || listed.entries.length > MAX_TOOL_LIST_ENTRIES,
        }
      }
      case 'stat': {
        const hostId = pickHostId(store, args)
        const stat = await remoteFs.stat(hostId, text(args.path))
        return { stat: { ...stat, humanSize: humanSize(stat.size) } }
      }
      case 'read_file': {
        const hostId = pickHostId(store, args)
        const encoding = text(args.encoding) === 'base64' ? 'base64' : 'utf8'
        const maxBytes = clampInt(args.max_bytes, DEFAULT_TOOL_READ_BYTES, 1024, MAX_TOOL_READ_BYTES)
        const read = await remoteFs.readFile(hostId, text(args.path), {
          encoding,
          maxBytes,
          offset: clampInt(args.offset, 0, 0, Number.MAX_SAFE_INTEGER),
        })
        if (read.binary && encoding !== 'base64') {
          return {
            path: read.path,
            size: read.size,
            offset: read.offset,
            nextOffset: read.nextOffset,
            eof: read.eof,
            binary: true,
            content: '',
            hint: '二进制文件不返回文本内容；如需原始字节请传 encoding=base64，或让用户用面板下载。',
          }
        }
        const result = {
          path: read.path,
          content: read.content,
          encoding: read.encoding,
          size: read.size,
          offset: read.offset,
          nextOffset: read.nextOffset,
          eof: read.eof,
          binary: read.binary,
          truncated: read.truncated,
        }
        if (read.truncated) {
          result.hint = `内容已截断（上限 ${humanSize(maxBytes)}），用 offset=${read.nextOffset} 继续读取。`
        }
        return result
      }
      case 'write_file':
      case 'create_file': {
        const hostId = pickHostId(store, args)
        const content = typeof args.content === 'string' ? args.content : ''
        if (action === 'create_file') {
          const created = await remoteFs.createFile(hostId, text(args.path), {
            content,
            createParents: args.create_parents !== false,
          })
          return { ...created, created: true }
        }
        const written = await remoteFs.writeFile(hostId, text(args.path), {
          content,
          encoding: text(args.encoding) === 'base64' ? 'base64' : 'utf8',
          createParents: args.create_parents !== false,
        })
        return { ...written, humanSize: humanSize(written.size) }
      }
      case 'append_file': {
        const hostId = pickHostId(store, args)
        const appended = await remoteFs.appendFile(hostId, text(args.path), {
          content: typeof args.content === 'string' ? args.content : '',
          createParents: args.create_parents === true,
        })
        return appended
      }
      case 'edit_file': {
        const hostId = pickHostId(store, args)
        return await remoteFs.edit(hostId, text(args.path), {
          oldText: typeof args.old_text === 'string' ? args.old_text : '',
          newText: typeof args.new_text === 'string' ? args.new_text : '',
          replaceAll: args.replace_all === true,
          expectedCount: typeof args.expected_count === 'number' ? args.expected_count : undefined,
        })
      }
      case 'mkdir': {
        const hostId = pickHostId(store, args)
        return await remoteFs.mkdir(hostId, text(args.path), { recursive: args.recursive !== false })
      }
      case 'delete': {
        const hostId = pickHostId(store, args)
        return await remoteFs.remove(hostId, text(args.path), { recursive: args.recursive === true })
      }
      case 'move': {
        const hostId = pickHostId(store, args)
        return await remoteFs.move(hostId, text(args.from), text(args.to), { overwrite: args.overwrite === true })
      }
      case 'copy': {
        const hostId = pickHostId(store, args)
        return await remoteFs.copy(hostId, text(args.from), text(args.to), {
          overwrite: args.overwrite === true,
          createParents: args.create_parents !== false,
        })
      }
      case 'chmod': {
        const hostId = pickHostId(store, args)
        return await remoteFs.chmod(hostId, text(args.path), text(args.mode))
      }
      case 'exec': {
        const hostId = pickHostId(store, args)
        const result = await manager.exec(hostId, text(args.command), {
          cwd: text(args.cwd) || undefined,
          timeoutMs: args.timeout_ms,
          maxBytes: args.max_bytes,
        })
        return result
      }
      case 'upload': {
        const hostId = pickHostId(store, args)
        return await remoteFs.upload(hostId, text(args.local_path), text(args.remote_path) || text(args.path))
      }
      case 'download': {
        const hostId = pickHostId(store, args)
        return await remoteFs.download(hostId, text(args.remote_path) || text(args.path), text(args.local_path))
      }
      case 'search': {
        const hostId = pickHostId(store, args)
        return await remoteFs.search(hostId, text(args.path) || undefined, {
          pattern: text(args.pattern),
          kind: text(args.kind) === 'content' ? 'content' : 'name',
          maxResults: args.max_results,
          nocase: args.nocase !== false,
        })
      }
      case 'settings_save': {
        if (!isRecord(args.settings)) throw new SshError('missing-settings', '请提供 settings 对象', { status: 400 })
        const settings = await store.setSettings(args.settings)
        return { settings }
      }
      case 'config_reload': {
        await store.load({ reload: true })
        return { config: store.configInfo(), hostCount: store.hostCount() }
      }
      default:
        throw new SshError('unknown-action', `未知操作：${action || '(空)'}`, { status: 400 })
    }
  }

  return {
    name: 'ssh_server',
    description:
      'Manage the user\'s saved SSH hosts and operate remote files directly: list hosts, connect, choose a remote '
      + 'working directory, list/read/write/edit/create/move/delete remote files and directories, run non-interactive '
      + 'remote commands, search by name or content, and upload/download between the DSH host and the remote host. '
      + 'The connection, the active host and the remote working directory are shared with the "SSH remote" panel in '
      + 'the DSH sidebar, so changes made here are visible there and vice versa. Use action=status first to see the '
      + 'configured hosts and the active workspace. Host credentials can be provided with host_save but are normally '
      + 'entered by the user in the panel; never print stored passwords. Actions: '
      + `${ACTIONS.join(', ')}.`,
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ACTIONS,
          description: 'Operation to perform.',
        },
        host: {
          type: 'string',
          description: 'Host id, label or hostname; defaults to the active/default host.',
        },
        path: {
          type: 'string',
          description: 'Remote path; relative paths resolve against the active remote working directory.',
        },
        from: { type: 'string', description: 'Source remote path for move/copy.' },
        to: { type: 'string', description: 'Destination remote path for move/copy.' },
        content: { type: 'string', description: 'File content for write_file/create_file/append_file (UTF-8, or base64 when encoding=base64).' },
        encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'File content encoding; default utf8.' },
        old_text: { type: 'string', description: 'Exact text to replace for edit_file.' },
        new_text: { type: 'string', description: 'Replacement text for edit_file.' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence for edit_file (default: exactly one).' },
        expected_count: { type: 'number', description: 'Expected number of matches for edit_file.' },
        recursive: { type: 'boolean', description: 'Recursive flag for mkdir/delete.' },
        create_parents: { type: 'boolean', description: 'Create missing parent directories for write/create/copy (default true).' },
        overwrite: { type: 'boolean', description: 'Allow overwriting an existing destination for move/copy.' },
        mode: { type: 'string', description: 'Octal permission mode for chmod, for example 755.' },
        command: { type: 'string', description: 'Shell command for exec, run in the active remote working directory.' },
        cwd: { type: 'string', description: 'Working directory override for exec/use.' },
        timeout_ms: { type: 'number', description: 'Command timeout in milliseconds (default from plugin settings).' },
        max_bytes: { type: 'number', description: 'Byte cap for read_file/exec output.' },
        offset: { type: 'number', description: 'Byte offset for read_file.' },
        local_path: { type: 'string', description: 'Local path on the DSH host for upload/download.' },
        remote_path: { type: 'string', description: 'Remote path for upload/download.' },
        pattern: { type: 'string', description: 'Name glob or literal text for search.' },
        kind: { type: 'string', enum: ['name', 'content'], description: 'Search by file name (default) or file content.' },
        max_results: { type: 'number', description: 'Maximum search results (default 200).' },
        nocase: { type: 'boolean', description: 'Case-insensitive search (default true).' },
        id: { type: 'string', description: 'Host id for host_save/host_delete.' },
        label: { type: 'string', description: 'Display label for host_save.' },
        hostname: { type: 'string', description: 'Address for host_save (also accepts the host parameter when it looks like an address).' },
        port: { type: 'number', description: 'SSH port for host_save (default 22).' },
        username: { type: 'string', description: 'SSH user for host_save.' },
        auth_type: { type: 'string', enum: ['password', 'privateKey', 'agent'], description: 'Authentication method for host_save.' },
        password: { type: 'string', description: 'Password for host_save; omitted means keep the stored one.' },
        private_key_path: { type: 'string', description: 'Local private key path for host_save with auth_type=privateKey.' },
        passphrase: { type: 'string', description: 'Private key passphrase for host_save; omitted means keep the stored one.' },
        remote_root: { type: 'string', description: 'Initial remote directory for host_save.' },
        clear_password: { type: 'boolean', description: 'Forget the stored password for host_save.' },
        clear_passphrase: { type: 'boolean', description: 'Forget the stored passphrase for host_save.' },
        settings: { type: 'object', description: 'Settings patch for settings_save.', additionalProperties: true },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
      },
    },
    async execute(args) {
      const action = text(args?.action)
      try {
        const value = await run(args ?? {})
        return { ok: true, action, ...value }
      } catch (error) {
        const mapped = error instanceof SshError ? error : new SshError('tool-failed', error instanceof Error ? error.message : String(error), { status: 500 })
        if (!(error instanceof SshError)) logger?.warn?.(`[ssh-server] tool error: ${error?.stack ?? error}`)
        return {
          ok: false,
          action,
          error: { code: mapped.code, message: mapped.message },
        }
      }
    },
  }
}

export { ACTIONS }
