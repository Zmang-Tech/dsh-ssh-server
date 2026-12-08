/**
 * Unit tests for lib/ssh-config.js — OpenSSH client-config parsing.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  MAX_CONFIG_BYTES,
  expandHome,
  isWildcardAlias,
  parseSshConfig,
  parseSshConfigFile,
} from '../lib/ssh-config.js'

const home = os.homedir()

test('parseSshConfig parses multiple Host blocks (tabs, comments, quoted paths)', () => {
  const config = [
    '# global comment',
    'Host alpha',
    '\tHostName 10.0.0.1',
    '\tUser deploy',
    '\tPort 2222',
    '\tIdentityFile "~/.ssh/id alpha"   # inline comment',
    '',
    'Host beta gamma',
    '  HostName beta.example.com',
    '  IdentityFile ~/.ssh/id_beta',
    '',
    'Host *',
    '  User ignored',
    '  Port 9999',
    '',
    'Host prod',
    '  HostName prod.example.com # trailing comment',
    '  User admin',
    '  Port 2200',
  ].join('\n')

  const parsed = parseSshConfig(config)
  assert.equal(parsed.entries.length, 4)
  assert.deepEqual(
    parsed.entries.map(entry => entry.alias),
    ['alpha', 'beta', 'gamma', 'prod'],
  )

  const alp = parsed.entries[0]
  assert.equal(alp.host, '10.0.0.1')
  assert.equal(alp.user, 'deploy')
  assert.equal(alp.port, 2222)
  assert.equal(alp.identityFile, path.join(home, '.ssh', 'id alpha'))

  const beta = parsed.entries[1]
  assert.equal(beta.host, 'beta.example.com')
  assert.equal(beta.port, 22)
  assert.equal(beta.identityFile, path.join(home, '.ssh', 'id_beta'))
  // A second alias on the same Host line reuses the same resolved values.
  assert.deepEqual(parsed.entries[2], { ...beta, alias: 'gamma' })

  const prod = parsed.entries[3]
  assert.equal(prod.host, 'prod.example.com')
  assert.equal(prod.user, 'admin')
  assert.equal(prod.port, 2200)
  assert.equal(prod.identityFile, '')

  // `Host *` is counted, not imported, and is not listed as an ignored pattern.
  assert.equal(parsed.wildcardBlocks, 1)
  assert.deepEqual(parsed.ignoredBlocks, [])
})

test('parseSshConfig skips wildcard patterns and reports them', () => {
  const parsed = parseSshConfig(
    ['Host *.example.com', '  HostName gate.example.com', 'Host *', 'Host web', '  HostName web.example.com'].join('\n'),
  )
  assert.deepEqual(parsed.entries.map(entry => entry.alias), ['web'])
  assert.equal(parsed.wildcardBlocks, 2)
  assert.deepEqual(parsed.ignoredBlocks, ['*.example.com'])
})

test('parseSshConfig keeps the first block for a duplicate alias', () => {
  const parsed = parseSshConfig(
    ['Host dup', '  HostName first.example.com', 'Host dup', '  HostName second.example.com'].join('\n'),
  )
  assert.equal(parsed.entries.length, 1)
  assert.equal(parsed.entries[0].alias, 'dup')
  assert.equal(parsed.entries[0].host, 'first.example.com')
})

test('parseSshConfig handles inline # comments and preserves # inside values', () => {
  const parsed = parseSshConfig(
    ['Host hash', '  HostName foo#bar', '  User admin # real comment', '  Port 2201 # note'].join('\n'),
  )
  assert.equal(parsed.entries[0].host, 'foo#bar')
  assert.equal(parsed.entries[0].user, 'admin')
  assert.equal(parsed.entries[0].port, 2201)
})

test('parseSshConfig defaults a missing HostName to the alias', () => {
  const parsed = parseSshConfig(['Host bare', '  User root'].join('\n'))
  assert.deepEqual(parsed.entries[0], { alias: 'bare', host: 'bare', user: 'root', port: 22, identityFile: '' })
})

test('parseSshConfig accepts Key=Value lines', () => {
  const parsed = parseSshConfig(['Host=web', 'Hostname=web.example.com', 'Port = 2201', 'User=deploy'].join('\n'))
  assert.equal(parsed.entries.length, 1)
  assert.deepEqual(parsed.entries[0], {
    alias: 'web',
    host: 'web.example.com',
    user: 'deploy',
    port: 2201,
    identityFile: '',
  })
})

test('parseSshConfig ignores invalid ports and out-of-range values', () => {
  const parsed = parseSshConfig(['Host bad', '  Port nope', 'Host bad2', '  Port 70000'].join('\n'))
  assert.equal(parsed.entries[0].port, 22)
  assert.equal(parsed.entries[1].port, 22)
})

test('parseSshConfig returns an empty result for empty or non-string input', () => {
  for (const input of ['', '   \n# only comments\n', undefined, 42]) {
    const parsed = parseSshConfig(input)
    assert.deepEqual(parsed.entries, [])
    assert.equal(parsed.wildcardBlocks, 0)
    assert.deepEqual(parsed.ignoredBlocks, [])
  }
})

test('parseSshConfigFile reads and parses a file from disk', async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-ssh-config-'))
  t.after(async () => {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
  })
  const file = path.join(dir, 'config')
  await fsp.writeFile(
    file,
    ['Host local', '  HostName 127.0.0.1', '  Port 2222', '  User tester', `  IdentityFile ${path.join(dir, 'id')}`].join('\n'),
  )
  const parsed = await parseSshConfigFile(file)
  assert.equal(parsed.file, path.resolve(file))
  assert.equal(parsed.entries.length, 1)
  assert.deepEqual(parsed.entries[0], {
    alias: 'local',
    host: '127.0.0.1',
    user: 'tester',
    port: 2222,
    identityFile: path.resolve(path.join(dir, 'id')),
  })
})

test('expandHome resolves ~ and ~/ prefixes; wildcard detection is exported', () => {
  assert.equal(expandHome('~'), home)
  assert.equal(expandHome('~/.ssh/id_rsa'), path.join(home, '.ssh', 'id_rsa'))
  assert.equal(expandHome(''), '')
  assert.equal(expandHome('/abs/path'), '/abs/path')
  assert.equal(isWildcardAlias('*'), true)
  assert.equal(isWildcardAlias('web-?'), true)
  assert.equal(isWildcardAlias('web'), false)
  assert.equal(typeof MAX_CONFIG_BYTES, 'number')
  assert.ok(MAX_CONFIG_BYTES > 0)
})
