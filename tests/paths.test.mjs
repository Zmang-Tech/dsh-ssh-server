/**
 * Unit tests for lib/paths.js — POSIX remote path helpers, quoting, globs and
 * binary detection. No SSH, no network, platform independent.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PathError,
  basenameRemote,
  compareRemoteEntries,
  dirnameRemote,
  globToRegExp,
  isBinaryBuffer,
  joinRemote,
  matchesGlob,
  modeString,
  normalizeRemotePath,
  parseMode,
  shellQuote,
  typeFromMode,
} from '../lib/paths.js'

test('normalizeRemotePath keeps absolute paths and collapses . / .. / slashes', () => {
  assert.equal(normalizeRemotePath('/a/b/../c/./d/'), '/a/c/d')
  assert.equal(normalizeRemotePath('/a//b///c'), '/a/b/c')
  assert.equal(normalizeRemotePath('/../../x'), '/x')
  assert.equal(normalizeRemotePath('/'), '/')
  assert.equal(normalizeRemotePath('  /a/b  '), '/a/b')
})

test('normalizeRemotePath resolves relative paths against a base', () => {
  assert.equal(normalizeRemotePath('file.txt', '/base/dir'), '/base/dir/file.txt')
  assert.equal(normalizeRemotePath('./a/../b', '/base'), '/base/b')
  assert.equal(normalizeRemotePath('..', '/base/dir'), '/base')
  assert.equal(normalizeRemotePath('.', '/base/dir'), '/base/dir')
  assert.equal(normalizeRemotePath('', '/base/dir'), '/base/dir')
  // Relative input without a base resolves against /.
  assert.equal(normalizeRemotePath('a/b'), '/a/b')
})

test('normalizeRemotePath rejects NUL bytes and empty input without a base', () => {
  assert.throws(() => normalizeRemotePath('a\0b'), error => {
    assert.ok(error instanceof PathError)
    assert.equal(error.code, 'bad-path')
    return true
  })
  assert.throws(() => normalizeRemotePath('', ''), error => {
    assert.equal(error.code, 'bad-path')
    return true
  })
})

test('normalizeRemotePath preserves a leading tilde for the caller to expand', () => {
  assert.equal(normalizeRemotePath('~'), '~')
  assert.equal(normalizeRemotePath('~/dir/../file.txt'), '~/file.txt')
})

test('joinRemote joins and normalizes POSIX fragments', () => {
  assert.equal(joinRemote('/root', 'dir', 'file.txt'), '/root/dir/file.txt')
  assert.equal(joinRemote('/', 'etc', 'ssh'), '/etc/ssh')
  assert.equal(joinRemote('/base/', '/child'), '/base/child')
  assert.equal(joinRemote('a', 'b'), '/a/b')
  assert.equal(joinRemote(), '/')
  assert.equal(joinRemote('/a', '', 'b'), '/a/b')
})

test('dirnameRemote returns the POSIX parent directory', () => {
  assert.equal(dirnameRemote('/a/b/c'), '/a/b')
  assert.equal(dirnameRemote('/a'), '/')
  assert.equal(dirnameRemote('/'), '/')
  assert.equal(dirnameRemote('/a/b/../c'), '/a')
  assert.equal(dirnameRemote('~/x'), '~')
})

test('basenameRemote returns the final component', () => {
  assert.equal(basenameRemote('/a/b/c.txt'), 'c.txt')
  assert.equal(basenameRemote('/a/b/'), 'b')
  assert.equal(basenameRemote('/'), '/')
  assert.equal(basenameRemote('~/file'), 'file')
})

test('shellQuote wraps values in single quotes and escapes embedded quotes', () => {
  assert.equal(shellQuote('plain'), "'plain'")
  assert.equal(shellQuote('it\'s'), "'it'\\''s'")
  assert.equal(shellQuote('a b'), "'a b'")
  assert.equal(shellQuote(''), "''")
  assert.equal(shellQuote('/root/dir'), "'/root/dir'")
})

test('globToRegExp translates *, ?, ** and character classes', () => {
  assert.ok(globToRegExp('*.txt').test('a.txt'))
  assert.ok(!globToRegExp('*.txt').test('dir/a.txt'))
  assert.ok(globToRegExp('**/*.js').test('c.js'))
  assert.ok(globToRegExp('**/*.js').test('a/b/c.js'))
  assert.ok(globToRegExp('a?c').test('abc'))
  assert.ok(!globToRegExp('a?c').test('a/c'))
  assert.ok(!globToRegExp('a?c').test('ac'))
  assert.ok(globToRegExp('file[0-9]').test('file7'))
  assert.ok(!globToRegExp('file[0-9]').test('filex'))
})

test('matchesGlob supports case-insensitive matching', () => {
  assert.ok(matchesGlob('a.txt', '*.txt'))
  assert.ok(!matchesGlob('a.txt', '*.TXT'))
  assert.ok(matchesGlob('A.TXT', '*.txt', { nocase: true }))
  assert.ok(matchesGlob('src/lib/x.js', 'src/**/*.js'))
  assert.ok(!matchesGlob('src/lib/x.js', '*.js'))
})

test('isBinaryBuffer flags NUL bytes and invalid UTF-8', () => {
  assert.equal(isBinaryBuffer(Buffer.from('hello world')), false)
  assert.equal(isBinaryBuffer(Buffer.from('héllo wörld')), false)
  assert.equal(isBinaryBuffer(Buffer.from('a\0b')), true)
  assert.equal(isBinaryBuffer(Buffer.from([0xff, 0xfe, 0xfd])), true)
  assert.equal(isBinaryBuffer(Buffer.alloc(0)), false)
  // The NUL byte probe only inspects the requested window.
  assert.equal(isBinaryBuffer(Buffer.from([0x41, 0x42, 0x00, 0x43]), 2), false)
})

test('compareRemoteEntries sorts directories first then names', () => {
  const entries = [
    { name: 'zeta.txt', type: 'file' },
    { name: 'beta', type: 'directory' },
    { name: 'Alpha.txt', type: 'file' },
    { name: 'alpha', type: 'directory' },
  ]
  const sorted = [...entries].sort(compareRemoteEntries).map(entry => entry.name)
  assert.deepEqual(sorted, ['alpha', 'beta', 'Alpha.txt', 'zeta.txt'])
})

test('typeFromMode / modeString / parseMode round-trip common values', () => {
  assert.equal(typeFromMode(0o040755), 'directory')
  assert.equal(typeFromMode(0o100644), 'file')
  assert.equal(typeFromMode(0o120777), 'symlink')
  assert.equal(typeFromMode(undefined), 'other')
  assert.equal(modeString(0o100755), '755')
  assert.equal(modeString(0o644), '644')
  assert.equal(modeString(undefined), '')
  assert.equal(parseMode('755'), 0o755)
  assert.equal(parseMode('0755'), 0o755)
  assert.equal(parseMode('0o644'), 0o644)
  assert.throws(() => parseMode('abc'), error => error.code === 'bad-mode')
  assert.throws(() => parseMode(''), error => error.code === 'bad-mode')
})
