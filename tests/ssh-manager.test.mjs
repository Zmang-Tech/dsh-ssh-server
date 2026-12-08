/**
 * Integration tests for lib/ssh-manager.js against an in-process SSH server:
 * password/private-key auth, exec semantics (cwd, exit codes, timeouts),
 * host-key fingerprint pinning and reconnect.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ConfigStore } from '../lib/config-store.js'
import { SshManager } from '../lib/ssh-manager.js'
import { SshError } from '../lib/util.js'
import { startMockSshServer } from './mock-ssh-server.mjs'

const silent = { info() {}, warn() {}, error() {} }

/** Start a mock server + store + manager and register teardown. */
async function setup(t, options = {}) {
  const mock = await startMockSshServer({
    files: options.files ?? { 'hello.txt': 'hi', 'dir/a.txt': 'A', 'large.txt': 'x'.repeat(2048) },
  })
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-ssh-manager-'))
  const store = new ConfigStore({ packageDir: dir, fallbackDir: path.join(dir, '.fallback'), logger: silent })
  await store.load()
  const { host } = await store.upsertHost({
    host: mock.host,
    port: mock.port,
    username: mock.username,
    password: mock.password,
    label: 'mock',
    authType: 'password',
  })
  const manager = new SshManager({ store, logger: silent })
  t.after(async () => {
    try {
      manager.dispose()
    } catch {
      // ignore
    }
    await mock.close().catch(() => {})
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
  })
  return { mock, dir, store, manager, host }
}

test('connect returns a connected session view with the server banner', async t => {
  const { mock, manager, host } = await setup(t)
  const view = await manager.connect(host.id)
  assert.equal(view.status, 'connected')
  assert.equal(view.hostId, host.id)
  assert.equal(view.user, mock.username)
  assert.equal(view.host, mock.host)
  assert.equal(view.port, mock.port)
  assert.ok(view.serverBanner.includes('mock SSH server'), `banner was ${JSON.stringify(view.serverBanner)}`)
  assert.equal(view.lastError, null)
  assert.ok(view.connectedAt)
  assert.equal(manager.list().length, 1)
  assert.ok(manager.get(host.id))
  assert.equal(manager.get('missing'), null)
  assert.equal(manager.isConnected(host.id), true)
})

test('connect is idempotent and reuses one session', async t => {
  const { manager, host } = await setup(t)
  const [first, second] = await Promise.all([manager.connect(host.id), manager.connect(host.id)])
  assert.equal(first.hostId, host.id)
  assert.equal(second.hostId, host.id)
  assert.equal(manager.list().length, 1)
})

test('exec runs commands through the remote shell', async t => {
  const { manager, host } = await setup(t)
  const pwd = await manager.exec(host.id, 'pwd')
  assert.equal(pwd.code, 0)
  assert.equal(pwd.signal, null)
  assert.equal(pwd.stdout.trim(), '/')
  assert.equal(pwd.stderr, '')
  assert.equal(pwd.truncated, false)
  assert.ok(pwd.durationMs >= 0)
  assert.equal(pwd.cwd, '/')

  const echo = await manager.exec(host.id, 'echo hello')
  assert.equal(echo.stdout, 'hello\n')
  assert.equal(echo.code, 0)

  const exitCode = await manager.exec(host.id, 'exit 3')
  assert.equal(exitCode.code, 3)
  assert.equal(exitCode.signal, null)
  assert.equal(exitCode.stdout, '')

  const unknown = await manager.exec(host.id, 'definitely-not-a-command')
  assert.equal(unknown.code, 127)
  assert.match(unknown.stderr, /command not found/)
})

test('exec honours the cwd option and sends a cd-prefixed command', async t => {
  const { mock, manager, host } = await setup(t)
  const result = await manager.exec(host.id, 'pwd', { cwd: '/dir' })
  assert.equal(result.stdout.trim(), '/dir')
  assert.equal(result.cwd, '/dir')
  assert.equal(mock.commands.at(-1), "cd '/dir' && pwd")
})

test('exec timeout returns signal=timeout and a null exit code', async t => {
  const { manager, host } = await setup(t)
  const startedAt = Date.now()
  const result = await manager.exec(host.id, 'sleep 5', { timeoutMs: 1000 })
  const elapsed = Date.now() - startedAt
  assert.equal(result.signal, 'timeout')
  assert.equal(result.code, null)
  assert.ok(elapsed < 5000, `timeout resolution took ${elapsed}ms`)
  // The session survives a killed command.
  const followUp = await manager.exec(host.id, 'echo alive')
  assert.equal(followUp.stdout, 'alive\n')
})

test('exec truncates output at maxBytes', async t => {
  const { manager, host } = await setup(t)
  const result = await manager.exec(host.id, 'cat large.txt', { maxBytes: 1024 })
  assert.equal(result.truncated, true)
  assert.ok(Buffer.byteLength(result.stdout) <= 1024)
  assert.ok(result.stdout.startsWith('xxx'))
})

test('exec rejects empty commands and commands on a missing host', async t => {
  const { manager, host } = await setup(t)
  await assert.rejects(manager.exec(host.id, '   '), error => error.code === 'missing-command')
  await assert.rejects(manager.exec('no-such-host', 'pwd'), error => error.code === 'host-not-found')
})

test('wrong password maps to a stable ssh-auth-failed code', async t => {
  const { mock, store, manager } = await setup(t)
  const { host: badHost } = await store.upsertHost({
    host: mock.host,
    port: mock.port,
    username: mock.username,
    password: 'not-the-password',
    label: 'bad',
  })
  await assert.rejects(manager.connect(badHost.id), error => {
    assert.ok(error instanceof SshError)
    assert.equal(error.code, 'ssh-auth-failed')
    assert.ok(error.status >= 400)
    return true
  })
  assert.equal(manager.list().length, 0)
})

test('a password-auth host without a stored password fails fast', async t => {
  const { mock, store, manager } = await setup(t)
  const { host } = await store.upsertHost({
    host: mock.host,
    port: mock.port,
    username: 'nopassword',
    label: 'nopassword',
  })
  await assert.rejects(manager.connect(host.id), error => error.code === 'missing-password')
})

test('fingerprint is remembered in the store after the first connect', async t => {
  const { mock, store, manager, host } = await setup(t)
  assert.equal(store.getHost(host.id).fingerprint, '')
  await manager.connect(host.id)
  assert.equal(store.getHost(host.id).fingerprint, mock.fingerprint)
  assert.ok(store.getHost(host.id).lastConnectedAt)
  // A second connect reuses the pinned fingerprint and still succeeds.
  await manager.disconnect(host.id)
  const view = await manager.connect(host.id)
  assert.equal(view.status, 'connected')
})

test('disconnect closes the session and reconnect works afterwards', async t => {
  const { manager, host } = await setup(t)
  await manager.connect(host.id)
  const result = await manager.disconnect(host.id)
  assert.deepEqual(result, { id: host.id })
  assert.equal(manager.get(host.id), null)
  assert.deepEqual(manager.list(), [])
  // Disconnecting again is harmless.
  assert.deepEqual(await manager.disconnect(host.id), { id: host.id })

  await manager.connect(host.id)
  const echo = await manager.exec(host.id, 'echo again')
  assert.equal(echo.stdout, 'again\n')
})

test('privateKey auth path connects with a generated key file', async t => {
  const { mock, dir, store, manager } = await setup(t)
  const keyFile = path.join(dir, 'id_ed25519')
  await fsp.writeFile(keyFile, mock.privateKeyPem, { mode: 0o600 })
  const { host } = await store.upsertHost({
    host: mock.host,
    port: mock.port,
    username: 'keyuser',
    authType: 'privateKey',
    privateKeyPath: keyFile,
    label: 'key',
  })
  const view = await manager.connect(host.id)
  assert.equal(view.status, 'connected')
  assert.equal(view.user, 'keyuser')
  const echo = await manager.exec(host.id, 'whoami')
  assert.equal(echo.stdout.trim(), 'keyuser')
})

test('privateKey auth reports unreadable key files', async t => {
  const { mock, store, manager } = await setup(t)
  const { host } = await store.upsertHost({
    host: mock.host,
    port: mock.port,
    username: 'keyuser',
    authType: 'privateKey',
    privateKeyPath: path.join(os.tmpdir(), 'dsh-ssh-does-not-exist-key'),
    label: 'key',
  })
  await assert.rejects(manager.connect(host.id), error => error.code === 'key-read-failed')
})
