/**
 * Integration tests for lib/remote-fs.js against the in-process SFTP server:
 * listing/stat/read/write/edit/move/copy/remove/chmod/search/upload/download.
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ConfigStore } from '../lib/config-store.js'
import { SshManager } from '../lib/ssh-manager.js'
import { RemoteFs } from '../lib/remote-fs.js'
import { startMockSshServer } from './mock-ssh-server.mjs'

const silent = { info() {}, warn() {}, error() {} }

let mock
let store
let manager
let remoteFs
let hostId
let tempDir

before(async () => {
  mock = await startMockSshServer({
    files: {
      'hello.txt': 'hi',
      'a.txt': 'alpha',
      'b.log': 'beta',
      'bin.dat': Buffer.from([0, 1, 2, 255]),
      'dup.txt': 'one two two',
      'large.txt': 'x'.repeat(2048),
      'dir/c.txt': 'gamma',
      'dir/sub/d.txt': 'delta',
    },
  })
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-ssh-remotefs-'))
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

test('list returns directory entries sorted dirs-first then files', async () => {
  const listed = await remoteFs.list(hostId, '/')
  assert.equal(listed.path, '/')
  assert.equal(listed.parent, null)
  assert.equal(listed.total, 7)
  assert.deepEqual(
    listed.entries.map(entry => entry.name),
    ['dir', 'a.txt', 'b.log', 'bin.dat', 'dup.txt', 'hello.txt', 'large.txt'],
  )
  const dir = listed.entries[0]
  assert.equal(dir.type, 'directory')
  assert.equal(dir.path, '/dir')
  assert.equal(typeof dir.size, 'number')
  assert.equal(typeof dir.mtime, 'number')
  assert.match(dir.mode, /^[0-7]{3}$/)
  const file = listed.entries.find(entry => entry.name === 'hello.txt')
  assert.equal(file.type, 'file')
  assert.equal(file.size, 2)
  assert.equal(file.readable, true)
  assert.equal(file.path, '/hello.txt')
})

test('list rejects files and missing paths', async () => {
  await assert.rejects(remoteFs.list(hostId, '/hello.txt'), error => error.code === 'not-a-directory')
  await assert.rejects(remoteFs.list(hostId, '/does-not-exist'), error => error.code === 'not-found')
})

test('stat returns metadata and maps not-found', async () => {
  const dir = await remoteFs.stat(hostId, '/dir')
  assert.equal(dir.type, 'directory')
  assert.equal(dir.name, 'dir')
  assert.equal(dir.path, '/dir')
  const file = await remoteFs.stat(hostId, '/a.txt')
  assert.equal(file.type, 'file')
  assert.equal(file.size, 5)
  assert.equal(typeof file.mtime, 'number')
  assert.equal(typeof file.uid, 'number')
  await assert.rejects(remoteFs.stat(hostId, '/nope.txt'), error => error.code === 'not-found')
})

test('mkdir creates one directory or a recursive tree', async () => {
  const created = await remoteFs.mkdir(hostId, '/newdir')
  assert.equal(created.path, '/newdir')
  assert.equal((await remoteFs.stat(hostId, '/newdir')).type, 'directory')
  await assert.rejects(remoteFs.mkdir(hostId, '/newdir'), error => error.code === 'already-exists')

  const nested = await remoteFs.mkdir(hostId, '/nested/deep/tree', { recursive: true })
  assert.equal(nested.path, '/nested/deep/tree')
  assert.equal((await remoteFs.stat(hostId, '/nested/deep/tree')).type, 'directory')
  // Non-recursive creation below a missing parent fails with not-found.
  await assert.rejects(remoteFs.mkdir(hostId, '/no-parent/child'), error => error.code === 'not-found')
})

test('writeFile and readFile round-trip text with metadata', async () => {
  const written = await remoteFs.writeFile(hostId, '/newdir/w.txt', { content: 'hello' })
  assert.equal(written.path, '/newdir/w.txt')
  assert.equal(written.size, 5)
  assert.equal(typeof written.mtime, 'number')

  const read = await remoteFs.readFile(hostId, '/newdir/w.txt')
  assert.equal(read.content, 'hello')
  assert.equal(read.encoding, 'utf8')
  assert.equal(read.binary, false)
  assert.equal(read.size, 5)
  assert.equal(read.truncated, false)
  assert.equal(read.eof, true)
  assert.equal(read.offset, 0)

  // createParents creates the missing directories.
  const nested = await remoteFs.writeFile(hostId, '/auto/parents/file.txt', { content: 'nested', createParents: true })
  assert.equal(nested.size, 6)
  assert.equal((await remoteFs.readFile(hostId, '/auto/parents/file.txt')).content, 'nested')
  await assert.rejects(remoteFs.readFile(hostId, '/missing.txt'), error => error.code === 'not-found')
})

test('appendFile appends to an existing file', async () => {
  await remoteFs.writeFile(hostId, '/newdir/append.txt', { content: 'first' })
  const appended = await remoteFs.appendFile(hostId, '/newdir/append.txt', { content: ' second' })
  assert.equal(appended.path, '/newdir/append.txt')
  assert.equal(appended.appended, 7)
  assert.equal(appended.size, 12)
  assert.equal((await remoteFs.readFile(hostId, '/newdir/append.txt')).content, 'first second')
})

test('readFile detects binary content and supports base64', async () => {
  const binary = await remoteFs.readFile(hostId, '/bin.dat')
  assert.equal(binary.binary, true)
  assert.equal(binary.encoding, 'base64')
  assert.deepEqual(Buffer.from(binary.content, 'base64'), Buffer.from([0, 1, 2, 255]))

  const forced = await remoteFs.readFile(hostId, '/hello.txt', { encoding: 'base64' })
  assert.equal(forced.encoding, 'base64')
  assert.equal(Buffer.from(forced.content, 'base64').toString('utf8'), 'hi')
  await assert.rejects(remoteFs.readFile(hostId, '/dir'), error => error.code === 'is-directory')
})

test('readFile windows large files with offset/nextOffset/truncated', async () => {
  const first = await remoteFs.readFile(hostId, '/large.txt', { maxBytes: 1024 })
  assert.equal(first.offset, 0)
  assert.equal(first.bytes, 1024)
  assert.equal(first.nextOffset, 1024)
  assert.equal(first.truncated, true)
  assert.equal(first.eof, false)

  const second = await remoteFs.readFile(hostId, '/large.txt', { offset: 1024, maxBytes: 1024 })
  assert.equal(second.offset, 1024)
  assert.equal(second.bytes, 1024)
  assert.equal(second.nextOffset, 2048)
  assert.equal(second.eof, true)
  assert.equal(second.content.length, 1024)
})

test('createFile creates empty files and refuses existing paths', async () => {
  const created = await remoteFs.createFile(hostId, '/newdir/created.txt')
  assert.equal(created.path, '/newdir/created.txt')
  assert.equal(created.size, 0)
  await assert.rejects(remoteFs.createFile(hostId, '/newdir/created.txt'), error => error.code === 'already-exists')

  const withContent = await remoteFs.createFile(hostId, '/newdir/created2.txt', { content: 'seed' })
  assert.equal(withContent.size, 4)
  assert.equal((await remoteFs.readFile(hostId, '/newdir/created2.txt')).content, 'seed')
})

test('edit replaces exactly one match, or all, and reports ambiguity', async () => {
  await remoteFs.writeFile(hostId, '/newdir/edit.txt', { content: 'alpha beta alpha' })
  const edited = await remoteFs.edit(hostId, '/newdir/edit.txt', { oldText: 'beta', newText: 'BETA' })
  assert.equal(edited.replacements, 1)
  assert.equal((await remoteFs.readFile(hostId, '/newdir/edit.txt')).content, 'alpha BETA alpha')

  await assert.rejects(remoteFs.edit(hostId, '/newdir/edit.txt', { oldText: 'alpha', newText: 'A' }), error => {
    assert.equal(error.code, 'edit-ambiguous')
    return true
  })
  await assert.rejects(remoteFs.edit(hostId, '/newdir/edit.txt', { oldText: 'zzz', newText: 'x' }), error => {
    assert.equal(error.code, 'edit-not-found')
    return true
  })
  await assert.rejects(
    remoteFs.edit(hostId, '/newdir/edit.txt', { oldText: 'alpha', newText: 'A', expectedCount: 3 }),
    error => error.code === 'edit-count-mismatch',
  )

  const all = await remoteFs.edit(hostId, '/newdir/edit.txt', { oldText: 'alpha', newText: 'omega', replaceAll: true })
  assert.equal(all.replacements, 2)
  assert.equal((await remoteFs.readFile(hostId, '/newdir/edit.txt')).content, 'omega BETA omega')
  // Binary files are refused before any matching work.
  await assert.rejects(remoteFs.edit(hostId, '/bin.dat', { oldText: 'a', newText: 'b' }), error => error.code === 'binary-file')
})

test('move renames files and guards existing targets', async () => {
  await remoteFs.writeFile(hostId, '/newdir/move-a.txt', { content: 'mv' })
  const moved = await remoteFs.move(hostId, '/newdir/move-a.txt', '/newdir/moved.txt')
  assert.equal(moved.from, '/newdir/move-a.txt')
  assert.equal(moved.to, '/newdir/moved.txt')
  assert.equal((await remoteFs.readFile(hostId, '/newdir/moved.txt')).content, 'mv')
  await assert.rejects(remoteFs.stat(hostId, '/newdir/move-a.txt'), error => error.code === 'not-found')

  await remoteFs.writeFile(hostId, '/newdir/target.txt', { content: 'target' })
  await assert.rejects(remoteFs.move(hostId, '/newdir/moved.txt', '/newdir/target.txt'), error => error.code === 'target-exists')
  const overwritten = await remoteFs.move(hostId, '/newdir/moved.txt', '/newdir/target.txt', { overwrite: true })
  assert.equal(overwritten.to, '/newdir/target.txt')
  assert.equal((await remoteFs.readFile(hostId, '/newdir/target.txt')).content, 'mv')
})

test('copy duplicates files and guards existing targets', async () => {
  await remoteFs.writeFile(hostId, '/newdir/copy-src.txt', { content: 'copy-data' })
  const copied = await remoteFs.copy(hostId, '/newdir/copy-src.txt', '/newdir/copy-dst.txt')
  assert.equal(copied.size, 9)
  assert.equal((await remoteFs.readFile(hostId, '/newdir/copy-dst.txt')).content, 'copy-data')
  await assert.rejects(remoteFs.copy(hostId, '/newdir/copy-src.txt', '/newdir/copy-dst.txt'), error => error.code === 'target-exists')
  const overwritten = await remoteFs.copy(hostId, '/newdir/copy-src.txt', '/newdir/copy-dst.txt', { overwrite: true })
  assert.equal(overwritten.size, 9)
})

test('remove deletes files, empty dirs and recursive trees', async () => {
  await remoteFs.writeFile(hostId, '/newdir/gone.txt', { content: 'bye' })
  const removed = await remoteFs.remove(hostId, '/newdir/gone.txt')
  assert.equal(removed.type, 'file')
  await assert.rejects(remoteFs.stat(hostId, '/newdir/gone.txt'), error => error.code === 'not-found')

  await remoteFs.mkdir(hostId, '/empty-target')
  const emptyDir = await remoteFs.remove(hostId, '/empty-target')
  assert.equal(emptyDir.type, 'directory')

  await assert.rejects(remoteFs.remove(hostId, '/dir'), error => error.code === 'not-empty')
  const recursive = await remoteFs.remove(hostId, '/dir', { recursive: true })
  assert.equal(recursive.type, 'directory')
  await assert.rejects(remoteFs.stat(hostId, '/dir'), error => error.code === 'not-found')

  await assert.rejects(remoteFs.remove(hostId, '/'), error => error.code === 'refuse-dangerous')
})

test('chmod validates and applies octal modes', async () => {
  const changed = await remoteFs.chmod(hostId, '/hello.txt', '644')
  assert.equal(changed.path, '/hello.txt')
  assert.equal(changed.mode, '644')
  await assert.rejects(remoteFs.chmod(hostId, '/hello.txt', 'nope'), error => error.code === 'bad-mode')
  const stat = await remoteFs.stat(hostId, '/hello.txt')
  assert.match(stat.mode, /^[0-7]{3}$/)
})

test('search matches file names by glob (case-insensitive by default)', async () => {
  await remoteFs.mkdir(hostId, '/search', { recursive: true })
  await remoteFs.writeFile(hostId, '/search/alpha.js', { content: 'js' })
  await remoteFs.writeFile(hostId, '/search/beta.txt', { content: 'txt' })
  await remoteFs.writeFile(hostId, '/search/gamma.md', { content: 'md' })
  await remoteFs.writeFile(hostId, '/search/notes.txt', { content: 'notes' })

  const glob = await remoteFs.search(hostId, '/search', { pattern: '*.txt', kind: 'name' })
  assert.deepEqual(glob.results.map(result => result.name).sort(), ['beta.txt', 'notes.txt'])
  assert.equal(glob.truncated, false)
  assert.ok(glob.scanned >= 4)

  const caseInsensitive = await remoteFs.search(hostId, '/search', { pattern: '*.TXT', kind: 'name' })
  assert.equal(caseInsensitive.results.length, 2)
  const caseSensitive = await remoteFs.search(hostId, '/search', { pattern: '*.TXT', kind: 'name', nocase: false })
  assert.equal(caseSensitive.results.length, 0)
})

test('search matches file content line by line', async () => {
  await remoteFs.mkdir(hostId, '/search2/sub', { recursive: true })
  await remoteFs.writeFile(hostId, '/search2/content1.txt', { content: 'HELLO world\nsecond hello\n' })
  await remoteFs.writeFile(hostId, '/search2/content2.txt', { content: 'nothing here\n' })
  await remoteFs.writeFile(hostId, '/search2/sub/content3.txt', { content: 'hello nested\n' })

  const caseInsensitive = await remoteFs.search(hostId, '/search2', { pattern: 'hello', kind: 'content' })
  assert.equal(caseInsensitive.results.length, 3)
  const first = caseInsensitive.results.find(result => result.name === 'content1.txt' && result.line === 1)
  assert.ok(first)
  assert.equal(first.path, '/search2/content1.txt')
  assert.equal(first.excerpt, 'HELLO world')
  assert.ok(caseInsensitive.results.some(result => result.path === '/search2/sub/content3.txt'))

  const caseSensitive = await remoteFs.search(hostId, '/search2', { pattern: 'hello', kind: 'content', nocase: false })
  assert.equal(caseSensitive.results.length, 2)
  await assert.rejects(remoteFs.search(hostId, '/search2', { pattern: '', kind: 'content' }), error => error.code === 'missing-pattern')
})

test('relative paths resolve against the session working directory', async () => {
  await remoteFs.mkdir(hostId, '/relbase/sub', { recursive: true })
  await remoteFs.writeFile(hostId, '/relbase/c.txt', { content: 'gamma' })
  const session = await manager.ensure(hostId)
  const previous = session.cwd
  session.cwd = '/relbase'
  try {
    const listed = await remoteFs.list(hostId, 'sub')
    assert.equal(listed.path, '/relbase/sub')
    assert.deepEqual(listed.entries.map(entry => entry.name), [])
    assert.equal((await remoteFs.readFile(hostId, 'c.txt')).content, 'gamma')
  } finally {
    session.cwd = previous
  }
})

test('upload and download round-trip file bytes', async () => {
  const localDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-ssh-io-'))
  try {
    const localSource = path.join(localDir, 'source.bin')
    await fsp.writeFile(localSource, Buffer.from('upload-content'))
    const uploaded = await remoteFs.upload(hostId, localSource, '/io/uploaded.bin')
    assert.equal(uploaded.path, '/io/uploaded.bin')
    assert.equal(uploaded.size, 14)
    assert.equal((await remoteFs.readFile(hostId, '/io/uploaded.bin')).content, 'upload-content')

    const localDestination = path.join(localDir, 'downloaded.bin')
    const downloaded = await remoteFs.download(hostId, '/io/uploaded.bin', localDestination)
    assert.equal(downloaded.path, '/io/uploaded.bin')
    assert.equal(downloaded.size, 14)
    assert.equal(await fsp.readFile(localDestination, 'utf8'), 'upload-content')

    await assert.rejects(remoteFs.upload(hostId, path.join(localDir, 'missing.bin'), '/io/x.bin'), error => error.code === 'local-file-not-found')
    await assert.rejects(remoteFs.download(hostId, '/io/uploaded.bin', ''), error => error.code === 'missing-local-path')
  } finally {
    await fsp.rm(localDir, { recursive: true, force: true }).catch(() => {})
  }
})

test('openReadStream and writeBytes expose raw file access', async () => {
  const opened = await remoteFs.openReadStream(hostId, '/hello.txt')
  assert.equal(opened.name, 'hello.txt')
  assert.equal(opened.size, 2)
  const chunks = []
  await new Promise((resolve, reject) => {
    opened.stream.on('data', chunk => chunks.push(chunk))
    opened.stream.on('end', resolve)
    opened.stream.on('error', reject)
  })
  assert.equal(Buffer.concat(chunks).toString('utf8'), 'hi')

  const written = await remoteFs.writeBytes(hostId, '/io/bytes.bin', Buffer.from([1, 2, 3]))
  assert.equal(written.size, 3)
  assert.deepEqual(Buffer.from((await remoteFs.readFile(hostId, '/io/bytes.bin', { encoding: 'base64' })).content, 'base64'), Buffer.from([1, 2, 3]))
})
