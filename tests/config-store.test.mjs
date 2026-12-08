/**
 * Unit tests for lib/config-store.js — single-file host configuration,
 * atomic persistence, secret-free public projections and concurrency.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ConfigStore, hostSlug } from '../lib/config-store.js'

const silent = { info() {}, warn() {}, error() {} }

async function makeTempDir(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-ssh-store-'))
  t.after(async () => {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
  })
  return dir
}

async function makeStore(t, options = {}) {
  const dir = await makeTempDir(t)
  const store = new ConfigStore({
    packageDir: dir,
    fallbackDir: path.join(dir, '.fallback'),
    logger: silent,
    ...options,
  })
  await store.load()
  return { dir, store }
}

const mockHost = {
  host: '127.0.0.1',
  port: 2222,
  username: 'tester',
  password: 'secret',
  label: 'mock',
}

test('load() on a missing file yields an empty host list', async t => {
  const { dir, store } = await makeStore(t)
  assert.deepEqual(store.hosts(), [])
  assert.deepEqual(store.publicHosts(), [])
  const info = store.configInfo()
  assert.equal(info.path, path.join(dir, 'config', 'ssh-hosts.json'))
  assert.equal(info.exists, false)
  assert.equal(info.writable, true)
  assert.equal(info.error, null)
  assert.equal(store.snapshot().config.path, info.path)
  assert.equal(store.snapshot().version, undefined) // snapshot is {config, settings, hosts}
})

test('upsertHost creates a slug id and persists a versioned document atomically', async t => {
  const { store } = await makeStore(t)
  const result = await store.upsertHost(mockHost)
  assert.equal(result.created, true)
  assert.equal(result.host.id, 'h_127_0_0_1_2222_tester')
  assert.equal(result.host.password, 'secret')
  assert.equal(result.host.createdAt, result.host.updatedAt)

  const file = store.configInfo().path
  const document = JSON.parse(await fsp.readFile(file, 'utf8'))
  assert.equal(document.version, 1)
  assert.ok(Number.isFinite(Date.parse(document.updatedAt)))
  assert.equal(document.hosts.length, 1)
  assert.equal(document.hosts[0].id, result.host.id)
  assert.equal(document.hosts[0].host, '127.0.0.1')
  assert.equal(document.hosts[0].port, 2222)
  assert.equal(document.hosts[0].username, 'tester')
  assert.equal(document.hosts[0].password, 'secret')
  assert.equal(document.settings.connectTimeoutMs, 15000)
  assert.equal(document.settings.defaultHostId, result.host.id)
  // No temporary file is left behind.
  const leftovers = (await fsp.readdir(path.dirname(file))).filter(name => name.includes('.tmp-'))
  assert.deepEqual(leftovers, [])
})

test('public projections never expose password or passphrase', async t => {
  const { store } = await makeStore(t)
  await store.upsertHost({ ...mockHost, passphrase: 'key-secret' })
  const publicHost = store.publicHosts()[0]
  assert.equal(publicHost.hasPassword, true)
  assert.equal(publicHost.hasPassphrase, true)
  assert.equal(publicHost.hasKey, false)
  for (const secretField of ['password', 'passphrase']) {
    assert.equal(secretField in publicHost, false, `${secretField} leaked into the public host`)
  }
  assert.ok(!JSON.stringify(store.snapshot()).includes('secret'))
  assert.equal(store.publicHost('missing-id'), null)
})

test('upsertHost updates in place and keeps stored secrets unless cleared', async t => {
  const { store } = await makeStore(t)
  const first = await store.upsertHost(mockHost)
  const second = await store.upsertHost({ id: first.host.id, host: '127.0.0.1', port: 2222, username: 'tester', label: 'renamed' })
  assert.equal(second.created, false)
  assert.equal(second.host.label, 'renamed')
  assert.equal(second.host.password, 'secret')
  assert.equal(store.hosts().length, 1)

  const cleared = await store.upsertHost({ id: first.host.id, host: '127.0.0.1', clearPassword: true, clearPassphrase: true })
  assert.equal('password' in cleared.host, false)
  assert.equal(store.publicHosts()[0].hasPassword, false)
  const document = JSON.parse(await fsp.readFile(store.configInfo().path, 'utf8'))
  assert.equal('password' in document.hosts[0], false)
})

test('upsertHost validates the host address', async t => {
  const { store } = await makeStore(t)
  await assert.rejects(store.upsertHost({ username: 'root' }), error => error.code === 'missing-host')
  await assert.rejects(store.upsertHost({ host: 'bad host' }), error => error.code === 'bad-host')
  await assert.rejects(store.upsertHost({ host: 'user@host' }), error => error.code === 'bad-host')
  await assert.rejects(store.upsertHost({ host: 'a/b' }), error => error.code === 'bad-host')
  assert.equal(store.hosts().length, 0)
})

test('deleteHost removes the record and reports missing ids', async t => {
  const { store } = await makeStore(t)
  const { host } = await store.upsertHost(mockHost)
  const result = await store.deleteHost(host.id)
  assert.deepEqual(result, { id: host.id })
  assert.deepEqual(store.hosts(), [])
  await assert.rejects(store.deleteHost(host.id), error => error.code === 'host-not-found')
})

test('setSettings merges, clamps and validates values, then persists', async t => {
  const { store } = await makeStore(t)
  const { host } = await store.upsertHost(mockHost)
  const merged = await store.setSettings({ connectTimeoutMs: 5000 })
  assert.equal(merged.connectTimeoutMs, 5000)
  assert.equal(merged.defaultHostId, host.id)
  assert.equal(merged.hostVerification, 'accept-new')

  const clamped = await store.setSettings({ maxReadBytes: 1, commandTimeoutMs: 99999999 })
  assert.equal(clamped.maxReadBytes, 1024)
  assert.equal(clamped.commandTimeoutMs, 1800000)

  const validated = await store.setSettings({ hostVerification: 'bogus', defaultHostId: 'does-not-exist' })
  assert.equal(validated.hostVerification, 'accept-new')
  assert.equal(validated.defaultHostId, '')

  const document = JSON.parse(await fsp.readFile(store.configInfo().path, 'utf8'))
  assert.equal(document.settings.connectTimeoutMs, 5000)
  assert.equal(document.settings.hostVerification, 'accept-new')
})

test('revealSecret supports a round-trip and reports unsupported fields', async t => {
  const { store } = await makeStore(t)
  const { host } = await store.upsertHost({ ...mockHost, passphrase: 'key-secret' })
  assert.deepEqual(store.revealSecret(host.id, 'password'), { id: host.id, field: 'password', secret: 'secret' })
  assert.deepEqual(store.revealSecret(host.id, 'passphrase'), {
    id: host.id,
    field: 'passphrase',
    secret: 'key-secret',
  })
  assert.throws(() => store.revealSecret(host.id, 'bogus'), error => error.code === 'bad-field')
  assert.throws(() => store.revealSecret('missing', 'password'), error => error.code === 'host-not-found')

  const { host: plain } = await store.upsertHost({ host: '10.0.0.7', username: 'root' })
  assert.throws(() => store.revealSecret(plain.id, 'password'), error => error.code === 'secret-not-stored')
})

test('touchHost records lastDirectory/fingerprint/lastConnectedAt', async t => {
  const { store } = await makeStore(t)
  const { host } = await store.upsertHost(mockHost)
  const touched = await store.touchHost(host.id, {
    lastDirectory: '/srv/app',
    fingerprint: 'SHA256:abc',
    lastConnectedAt: '2026-12-08T00:00:00.000Z',
  })
  assert.equal(touched.lastDirectory, '/srv/app')
  assert.equal(touched.fingerprint, 'SHA256:abc')
  assert.equal(store.publicHost(host.id).fingerprint, 'SHA256:abc')
  assert.equal(store.publicHost(host.id).lastDirectory, '/srv/app')
  assert.equal(await store.touchHost('missing', { lastDirectory: '/x' }), null)

  const document = JSON.parse(await fsp.readFile(store.configInfo().path, 'utf8'))
  assert.equal(document.hosts[0].fingerprint, 'SHA256:abc')
  assert.equal(document.hosts[0].lastConnectedAt, '2026-12-08T00:00:00.000Z')
})

test('a corrupt file is reported, kept intact, and backed up before repair', async t => {
  const dir = await makeTempDir(t)
  const configDir = path.join(dir, 'config')
  await fsp.mkdir(configDir, { recursive: true })
  const file = path.join(configDir, 'ssh-hosts.json')
  await fsp.writeFile(file, '{ this is not json')

  const store = new ConfigStore({ packageDir: dir, fallbackDir: path.join(dir, '.fallback'), logger: silent })
  await store.load()
  assert.ok(store.error)
  assert.match(String(store.error), /JSON/i)
  assert.deepEqual(store.hosts(), [])
  // Loading must not rewrite a corrupt file.
  assert.equal(await fsp.readFile(file, 'utf8'), '{ this is not json')

  await store.upsertHost({ host: '10.1.2.3' })
  const repaired = JSON.parse(await fsp.readFile(file, 'utf8'))
  assert.equal(repaired.version, 1)
  assert.equal(repaired.hosts.length, 1)
  assert.equal(store.error, null)

  const backups = (await fsp.readdir(configDir)).filter(name => /\.corrupt-.*\.json$/.test(name))
  assert.equal(backups.length, 1)
  assert.equal(await fsp.readFile(path.join(configDir, backups[0]), 'utf8'), '{ this is not json')
})

test('two concurrent upserts are both persisted (flush serializes)', async t => {
  const { store } = await makeStore(t)
  await Promise.all([
    store.upsertHost({ host: '10.0.0.2', username: 'one' }),
    store.upsertHost({ host: '10.0.0.3', username: 'two' }),
  ])
  assert.equal(store.hosts().length, 2)
  const document = JSON.parse(await fsp.readFile(store.configInfo().path, 'utf8'))
  assert.equal(document.hosts.length, 2)
  assert.deepEqual(
    document.hosts.map(host => host.host).sort(),
    ['10.0.0.2', '10.0.0.3'],
  )
})

test('configPath option relocates the single config file', async t => {
  const dir = await makeTempDir(t)
  const store = new ConfigStore({
    packageDir: dir,
    fallbackDir: path.join(dir, '.fallback'),
    configPath: 'nested/custom-hosts.json',
    logger: silent,
  })
  await store.load()
  assert.equal(store.configInfo().path, path.join(dir, 'nested', 'custom-hosts.json'))
  await store.upsertHost({ host: '10.9.9.9', username: 'root' })
  assert.equal(fs.existsSync(path.join(dir, 'nested', 'custom-hosts.json')), true)
  assert.equal(store.hosts().length, 1)
})

test('load({reload:true}) re-reads a hand-edited file', async t => {
  const { store } = await makeStore(t)
  await store.upsertHost(mockHost)
  const file = store.configInfo().path
  const document = JSON.parse(await fsp.readFile(file, 'utf8'))
  document.hosts.push({ id: 'h_manual', label: 'manual', host: '192.168.0.5', port: 22, username: 'root' })
  await fsp.writeFile(file, `${JSON.stringify(document, null, 2)}\n`)

  await store.load({ reload: true })
  assert.equal(store.hosts().length, 2)
  assert.equal(store.publicHost('h_manual').host, '192.168.0.5')
})

test('hostSlug is deterministic and port/user aware', () => {
  assert.equal(hostSlug('172.17.1.174', 22, 'root'), 'h_172_17_1_174')
  assert.equal(hostSlug('10.0.0.2', 2222, 'tester'), 'h_10_0_0_2_2222_tester')
  assert.equal(hostSlug('Example.COM', 22, 'root'), 'h_example_com')
})

test('active host selection is runtime-only state', async t => {
  const { store } = await makeStore(t)
  const { host } = await store.upsertHost(mockHost)
  store.setActive(host.id, '/srv')
  assert.deepEqual(store.activeInfo(), { hostId: host.id, cwd: '/srv' })
  store.setActive(null, null)
  assert.deepEqual(store.activeInfo(), { hostId: null, cwd: null })
})
