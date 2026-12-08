/**
 * Route-handler and agent-tool tests against lib/routes.js and lib/tools.js.
 *
 * The Host handlers are called directly with `Request` objects (no HTTP
 * server); the SSH connection is a real in-process mock server.
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ConfigStore } from '../lib/config-store.js'
import { SshManager } from '../lib/ssh-manager.js'
import { RemoteFs } from '../lib/remote-fs.js'
import { createHandlers } from '../lib/routes.js'
import { createToolDefinition, ACTIONS } from '../lib/tools.js'
import { startMockSshServer } from './mock-ssh-server.mjs'

const silent = { info() {}, warn() {}, error() {} }

let mock
let store
let manager
let remoteFs
let handlers
let tool
let hostId
let tempDir

const ACTION_URL = 'http://localhost/api/ssh-server/action'
const STATE_URL = 'http://localhost/api/ssh-server/state'

function actionRequest(action, payload = {}) {
  return new Request(ACTION_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, payload }),
  })
}

async function postAction(action, payload) {
  const response = await handlers.action(actionRequest(action, payload))
  return { response, body: await response.json() }
}

function getUrl(route, query) {
  const params = new URLSearchParams(query)
  return new Request(`http://localhost/api/ssh-server/${route}?${params.toString()}`)
}

before(async () => {
  mock = await startMockSshServer({
    files: {
      'hello.txt': 'hi',
      'dir/a.txt': 'A',
      'bin.dat': Buffer.from([0, 1, 2, 255]),
    },
  })
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-ssh-routes-'))
  store = new ConfigStore({ packageDir: tempDir, fallbackDir: path.join(tempDir, '.fallback'), logger: silent })
  await store.load()
  const { host } = await store.upsertHost({
    host: mock.host,
    port: mock.port,
    username: mock.username,
    password: mock.password,
    label: 'mock',
  })
  hostId = host.id
  manager = new SshManager({ store, logger: silent })
  remoteFs = new RemoteFs({ manager, store, logger: silent })
  handlers = createHandlers({ store, manager, remoteFs, logger: silent })
  tool = createToolDefinition({ store, manager, remoteFs, logger: silent })
  // Sanity: the connect action route works before the real tests run.
  const { body } = await postAction('connect', {})
  assert.equal(body.ok, true, `connect route failed: ${JSON.stringify(body)}`)
})

after(async () => {
  try {
    manager?.dispose()
  } catch {
    // ignore
  }
  await mock?.close().catch(() => {})
  await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
})

test('GET /state returns the documented public state shape', async () => {
  const response = await handlers.state(new Request(STATE_URL))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  const value = body.value
  assert.equal(value.version, 1)
  assert.equal(typeof value.config.path, 'string')
  assert.ok(value.config.path.endsWith('ssh-hosts.json'))
  assert.equal(typeof value.config.writable, 'boolean')
  assert.equal(value.config.error, null)
  assert.ok(Array.isArray(value.hosts))
  assert.equal(value.hosts.length, 1)
  // Public host projection: no raw secrets.
  const publicHost = value.hosts[0]
  assert.equal(publicHost.hasPassword, true)
  assert.equal('password' in publicHost, false)
  assert.equal('passphrase' in publicHost, false)
  assert.ok(!JSON.stringify(body).includes(mock.password))

  assert.ok(Array.isArray(value.sessions))
  assert.equal(value.sessions.length, 1)
  assert.equal(value.sessions[0].status, 'connected')
  assert.deepEqual(Object.keys(value.active).sort(), ['cwd', 'hostId'])
  assert.equal(value.active.hostId, hostId)
  assert.deepEqual(value.capabilities, { sftp: true, exec: true, connected: 1 })
  assert.equal(typeof value.sshConfig.path, 'string')
  assert.equal(typeof value.sshConfig.exists, 'boolean')
  assert.equal(value.settings.connectTimeoutMs, 15000)
})

test('POST /action connect returns a session plus the fresh state', async () => {
  const { response, body } = await postAction('connect', {})
  assert.equal(response.status, 200)
  assert.equal(body.ok, true)
  assert.equal(typeof body.value.message, 'string')
  assert.equal(body.value.state.sessions.length, 1)
  assert.equal(body.value.state.active.hostId, hostId)
  const result = body.value.value
  assert.equal(result.session.status, 'connected')
  assert.equal(result.session.hostId, hostId)
})

test('POST /action list/stat_host/read_file/exec work through the active host', async () => {
  const listed = await postAction('list', {})
  assert.equal(listed.body.ok, true)
  assert.equal(listed.body.value.value.path, '/')
  assert.ok(listed.body.value.value.entries.some(entry => entry.name === 'hello.txt'))

  const stat = await postAction('stat_host', { path: '/hello.txt' })
  assert.equal(stat.body.ok, true)
  assert.equal(stat.body.value.value.stat.type, 'file')
  assert.equal(stat.body.value.value.stat.size, 2)

  const read = await postAction('read_file', { path: '/hello.txt' })
  assert.equal(read.body.ok, true)
  assert.equal(read.body.value.value.content, 'hi')
  assert.equal(read.body.value.value.encoding, 'utf8')

  // Relative paths resolve against the active cwd.
  const relative = await postAction('read_file', { path: 'hello.txt' })
  assert.equal(relative.body.value.value.content, 'hi')

  const exec = await postAction('exec', { command: 'echo routes' })
  assert.equal(exec.body.ok, true)
  assert.equal(exec.body.value.value.stdout, 'routes\n')
  assert.equal(exec.body.value.value.code, 0)
  assert.equal(exec.body.value.value.hostId, hostId)

  // A non-zero exit code is data, not an action failure.
  const nonZero = await postAction('exec', { command: 'exit 7' })
  assert.equal(nonZero.body.ok, true)
  assert.equal(nonZero.body.value.value.code, 7)
})

test('POST /action create_dir/write_file/cd/edit_file/delete round-trips', async () => {
  const createdDir = await postAction('create_dir', { path: '/routes-dir', recursive: true })
  assert.equal(createdDir.body.ok, true)
  assert.equal(createdDir.body.value.value.path, '/routes-dir')

  const written = await postAction('write_file', { path: '/routes-dir/file.txt', content: 'in-dir' })
  assert.equal(written.body.ok, true)
  assert.equal(written.body.value.value.size, 6)
  assert.equal(written.body.value.value.path, '/routes-dir/file.txt')

  const edited = await postAction('edit_file', {
    path: '/routes-dir/file.txt',
    oldText: 'in-dir',
    newText: 'edited-in-dir',
  })
  assert.equal(edited.body.ok, true)
  assert.equal(edited.body.value.value.replacements, 1)

  const cd = await postAction('cd', { path: '/routes-dir' })
  assert.equal(cd.body.ok, true)
  assert.equal(cd.body.value.value.active.cwd, '/routes-dir')
  assert.ok(cd.body.value.value.entries.entries.some(entry => entry.name === 'file.txt'))

  const relativeRead = await postAction('read_file', { path: 'file.txt' })
  assert.equal(relativeRead.body.value.value.content, 'edited-in-dir')

  // Restore the workspace cwd and clean up.
  await postAction('cd', { path: '/' })
  const removed = await postAction('delete', { path: '/routes-dir', recursive: true })
  assert.equal(removed.body.ok, true)
})

test('POST /action host_save, secrets, settings and deletion', async () => {
  const saved = await postAction('host_save', {
    host: '127.0.0.42',
    port: 2222,
    username: 'saved',
    password: 'pw-secret',
    label: 'saved-host',
  })
  assert.equal(saved.body.ok, true)
  assert.equal(saved.body.value.value.created, true)
  assert.equal(saved.body.value.value.host.hasPassword, true)
  const savedId = saved.body.value.value.host.id
  assert.ok(saved.body.value.state.hosts.some(host => host.id === savedId))

  const revealed = await postAction('host_secret_reveal', { id: savedId, field: 'password' })
  assert.equal(revealed.body.ok, true)
  assert.deepEqual(revealed.body.value.value, { id: savedId, field: 'password', secret: 'pw-secret' })
  const badReveal = await postAction('host_secret_reveal', { id: savedId, field: 'nope' })
  assert.equal(badReveal.body.ok, false)
  assert.equal(badReveal.body.error.code, 'bad-field')

  const settings = await postAction('settings_save', { settings: { connectTimeoutMs: 20000 } })
  assert.equal(settings.body.ok, true)
  assert.equal(settings.body.value.value.settings.connectTimeoutMs, 20000)
  assert.equal(settings.body.value.state.settings.connectTimeoutMs, 20000)
  await postAction('settings_save', { connectTimeoutMs: 15000 })

  const reload = await postAction('config_reload', {})
  assert.equal(reload.body.ok, true)
  assert.ok(Array.isArray(reload.body.value.value.hosts))

  const open = await postAction('config_open', {})
  assert.equal(open.body.ok, true)
  assert.equal(open.body.value.value.path, store.configInfo().path)

  const deleted = await postAction('host_delete', { id: savedId })
  assert.equal(deleted.body.ok, true)
  assert.ok(!deleted.body.value.state.hosts.some(host => host.id === savedId))
})

test('POST /action returns error envelopes for bad actions and payloads', async () => {
  const unknown = await postAction('definitely-not-an-action', {})
  assert.equal(unknown.response.status, 400)
  assert.equal(unknown.body.ok, false)
  assert.equal(unknown.body.error.code, 'unknown-action')
  assert.equal(typeof unknown.body.error.message, 'string')

  const missingHost = await postAction('host_save', { label: 'no address' })
  assert.equal(missingHost.body.ok, false)
  assert.equal(missingHost.body.error.code, 'missing-host')

  const missingPath = await postAction('read_file', { path: '/definitely-missing.txt' })
  assert.equal(missingPath.response.status, 404)
  assert.equal(missingPath.body.ok, false)
  assert.equal(missingPath.body.error.code, 'not-found')
  assert.equal(missingPath.body.state, undefined) // error envelopes carry no state

  const badJson = await handlers.action(
    new Request(ACTION_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not json' }),
  )
  assert.equal(badJson.status, 400)
  const badJsonBody = await badJson.json()
  assert.equal(badJsonBody.ok, false)
  assert.equal(badJsonBody.error.code, 'bad-json')
})

test('GET /read serves text windows and base64 for binary files', async () => {
  const textResponse = await handlers.read(getUrl('read', { hostId, path: '/hello.txt' }))
  assert.equal(textResponse.status, 200)
  const textBody = await textResponse.json()
  assert.equal(textBody.ok, true)
  assert.equal(textBody.value.content, 'hi')
  assert.equal(textBody.value.encoding, 'utf8')

  const base64 = await handlers.read(getUrl('read', { hostId, path: '/bin.dat', mode: 'base64' }))
  const base64Body = await base64.json()
  assert.equal(base64Body.ok, true)
  assert.equal(base64Body.value.encoding, 'base64')
  assert.deepEqual(Buffer.from(base64Body.value.content, 'base64'), Buffer.from([0, 1, 2, 255]))

  const missing = await handlers.read(getUrl('read', { hostId, path: '/missing.txt' }))
  assert.equal(missing.status, 404)
  const missingBody = await missing.json()
  assert.equal(missingBody.ok, false)
  assert.equal(missingBody.error.code, 'not-found')
})

test('GET /download streams bytes with an attachment header', async () => {
  const response = await handlers.download(getUrl('download', { hostId, path: '/hello.txt' }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/octet-stream')
  const disposition = response.headers.get('content-disposition')
  assert.ok(disposition.includes('attachment'))
  assert.ok(disposition.includes('hello.txt'))
  assert.equal(await response.text(), 'hi')

  const missing = await handlers.download(getUrl('download', { hostId, path: '/missing.txt' }))
  assert.equal(missing.status, 404)
  const missingBody = await missing.json()
  assert.equal(missingBody.ok, false)
})

test('POST /upload writes raw request bytes to the remote path', async () => {
  const payload = Buffer.from('uploaded-bytes')
  const response = await handlers.upload(
    new Request(`http://localhost/api/ssh-server/upload?${new URLSearchParams({ hostId, path: '/uploaded.txt' })}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: payload,
    }),
  )
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.value.path, '/uploaded.txt')
  assert.equal(body.value.size, payload.length)

  const read = await postAction('read_file', { path: '/uploaded.txt' })
  assert.equal(read.body.value.value.content, 'uploaded-bytes')
  await postAction('delete', { path: '/uploaded.txt' })

  const missingPath = await handlers.upload(
    new Request(`http://localhost/api/ssh-server/upload?${new URLSearchParams({ hostId })}`, {
      method: 'POST',
      body: Buffer.from('x'),
    }),
  )
  assert.equal(missingPath.status, 400)
  const missingBody = await missingPath.json()
  assert.equal(missingBody.error.code, 'missing-path')
})

test('createToolDefinition exposes a valid object schema with the action enum', () => {
  assert.equal(tool.name, 'ssh_server')
  assert.equal(typeof tool.description, 'string')
  assert.ok(tool.description.length > 100)
  assert.equal(tool.parameters.type, 'object')
  assert.equal(tool.parameters.additionalProperties, false)
  assert.deepEqual(tool.parameters.required, ['action'])
  const actionSchema = tool.parameters.properties.action
  assert.equal(actionSchema.type, 'string')
  for (const action of ['status', 'list_hosts', 'host_save', 'host_delete', 'connect', 'disconnect', 'ls', 'read_file', 'write_file', 'edit_file', 'exec', 'search', 'upload', 'download', 'settings_save', 'config_reload']) {
    assert.ok(actionSchema.enum.includes(action), `missing tool action ${action}`)
  }
  assert.deepEqual([...actionSchema.enum].sort(), [...ACTIONS].sort())
  // snake_case parameter names per contract.
  for (const key of ['old_text', 'new_text', 'replace_all', 'create_parents', 'timeout_ms', 'max_bytes', 'local_path', 'remote_path']) {
    assert.ok(key in tool.parameters.properties, `missing parameter ${key}`)
  }
  assert.equal(typeof tool.execute, 'function')
  assert.equal(tool.output.schema.type, 'object')
  assert.equal(typeof tool.output.render, 'function')
  assert.deepEqual(tool.output.render({ action: 'status' }, { ok: true }), [
    { type: 'text', text: JSON.stringify({ ok: true }, null, 2) },
  ])
})

test('tool execute status/list_hosts/ls/read_file/exec return { ok: true }', async () => {
  const status = await tool.execute({ action: 'status' })
  assert.equal(status.ok, true)
  assert.equal(status.action, 'status')
  assert.equal(typeof status.config.path, 'string')
  assert.ok(status.hostCount >= 1)
  assert.ok(Array.isArray(status.sessions))
  assert.ok(Array.isArray(status.hosts) === false) // status reports hostCount, not the host list

  const hosts = await tool.execute({ action: 'list_hosts' })
  assert.equal(hosts.ok, true)
  assert.ok(Array.isArray(hosts.hosts))
  const listed = hosts.hosts.find(host => host.id === hostId)
  assert.ok(listed)
  assert.equal(listed.hasPassword, true)
  assert.equal('password' in listed, false)

  const ls = await tool.execute({ action: 'ls', path: '/' })
  assert.equal(ls.ok, true)
  assert.equal(ls.path, '/')
  assert.ok(ls.entries.some(entry => entry.name === 'hello.txt'))

  const read = await tool.execute({ action: 'read_file', path: '/hello.txt' })
  assert.equal(read.ok, true)
  assert.equal(read.content, 'hi')
  assert.equal(read.encoding, 'utf8')

  const exec = await tool.execute({ action: 'exec', command: 'echo tool' })
  assert.equal(exec.ok, true)
  assert.equal(exec.stdout, 'tool\n')
  assert.equal(exec.code, 0)

  const pwd = await tool.execute({ action: 'pwd' })
  assert.equal(pwd.ok, true)
  assert.equal(pwd.cwd, '/')
})

test('tool execute write_file/edit_file/create_file/mkdir/delete round-trips', async () => {
  const written = await tool.execute({ action: 'write_file', path: '/tool/created.txt', content: 'tool-data', create_parents: true })
  assert.equal(written.ok, true)
  assert.equal(written.size, 9)

  const edited = await tool.execute({ action: 'edit_file', path: '/tool/created.txt', old_text: 'tool-data', new_text: 'tool-edited' })
  assert.equal(edited.ok, true)
  assert.equal(edited.replacements, 1)

  const read = await tool.execute({ action: 'read_file', path: '/tool/created.txt' })
  assert.equal(read.content, 'tool-edited')

  const created = await tool.execute({ action: 'create_file', path: '/tool/empty.txt' })
  assert.equal(created.ok, true)
  assert.equal(created.size, 0)

  const mkdir = await tool.execute({ action: 'mkdir', path: '/tool/sub/dir', recursive: true })
  assert.equal(mkdir.ok, true)

  const removed = await tool.execute({ action: 'delete', path: '/tool', recursive: true })
  assert.equal(removed.ok, true)
})

test('tool execute host_save/list_hosts/host_delete manage saved hosts', async () => {
  const saved = await tool.execute({
    action: 'host_save',
    hostname: '10.10.10.10',
    port: 22,
    username: 'tooluser',
    auth_type: 'password',
    password: 'tool-pw',
    label: 'tool-host',
  })
  assert.equal(saved.ok, true)
  assert.equal(saved.created, true)
  assert.equal(saved.host.hasPassword, true)
  const savedId = saved.host.id

  const hosts = await tool.execute({ action: 'list_hosts' })
  assert.ok(hosts.hosts.some(host => host.id === savedId))

  const deleted = await tool.execute({ action: 'host_delete', id: savedId })
  assert.equal(deleted.ok, true)
  const after = await tool.execute({ action: 'list_hosts' })
  assert.ok(!after.hosts.some(host => host.id === savedId))
})

test('tool execute never throws: invalid actions and args return { ok: false, error }', async () => {
  const unknown = await tool.execute({ action: 'definitely-not-an-action' })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.action, 'definitely-not-an-action')
  assert.equal(unknown.error.code, 'unknown-action')
  assert.equal(typeof unknown.error.message, 'string')

  for (const args of [{}, undefined, { action: '' }]) {
    const result = await tool.execute(args)
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'unknown-action')
  }

  const missingFile = await tool.execute({ action: 'read_file', path: '/definitely-missing.txt' })
  assert.equal(missingFile.ok, false)
  assert.equal(missingFile.error.code, 'not-found')

  const emptyCommand = await tool.execute({ action: 'exec', command: '' })
  assert.equal(emptyCommand.ok, false)
  assert.equal(emptyCommand.error.code, 'missing-command')

  const badEdit = await tool.execute({ action: 'edit_file', path: '/hello.txt', old_text: 'zzz', new_text: 'x' })
  assert.equal(badEdit.ok, false)
  assert.equal(badEdit.error.code, 'edit-not-found')
})
