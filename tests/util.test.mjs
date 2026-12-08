/**
 * Unit tests for lib/util.js — error type, response envelopes, body reading,
 * header escaping and small scalar helpers.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SshError,
  clampInt,
  byteLength,
  contentDisposition,
  errorResponse,
  errorText,
  humanSize,
  isRecord,
  jsonSafe,
  makeId,
  nowIso,
  okResponse,
  positiveInt,
  readJsonBody,
  sleep,
  text,
  asBool,
} from '../lib/util.js'

const actionRequest = body =>
  new Request('http://localhost/api/ssh-server/action', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })

test('text trims strings and returns "" for non-strings', () => {
  assert.equal(text('  hello  '), 'hello')
  assert.equal(text(42), '')
  assert.equal(text(null), '')
  assert.equal(text(undefined), '')
})

test('clampInt truncates and bounds numbers', () => {
  assert.equal(clampInt(5, 1, 0, 10), 5)
  assert.equal(clampInt(150, 7, 0, 100), 100)
  assert.equal(clampInt(-3, 7, 0, 100), 0)
  assert.equal(clampInt(3.9, 1), 3)
  assert.equal(clampInt('8', 1), 8)
  assert.equal(clampInt(undefined, 7), 7)
  assert.equal(clampInt('nope', 7), 7)
  assert.equal(positiveInt(0, 2048), 1)
  assert.equal(positiveInt(999999999, 2048, 4096), 4096)
})

test('byteLength counts UTF-8 bytes', () => {
  assert.equal(byteLength('abc'), 3)
  assert.equal(byteLength('héllo'), 6)
  assert.equal(byteLength('中文'), 6)
  assert.equal(byteLength(''), 0)
  assert.equal(byteLength(undefined), 0)
})

test('asBool coerces common form values', () => {
  assert.equal(asBool(true), true)
  assert.equal(asBool('0'), false)
  assert.equal(asBool('yes'), true)
  assert.equal(asBool(1), true)
  assert.equal(asBool(undefined, true), true)
  assert.equal(isRecord({}), true)
  assert.equal(isRecord([]), false)
  assert.equal(isRecord(null), false)
})

test('okResponse wraps a value in the plugin envelope', async () => {
  const response = okResponse({ a: 1 })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, value: { a: 1 } })
})

test('errorResponse maps SshError code/message/status', async () => {
  const response = errorResponse(new SshError('bad-thing', '坏了', { status: 409 }))
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { ok: false, error: { code: 'bad-thing', message: '坏了' } })
})

test('errorResponse maps unknown errors to internal-error/500', async () => {
  const response = errorResponse(new Error('boom'))
  assert.equal(response.status, 500)
  const body = await response.json()
  assert.equal(body.ok, false)
  assert.equal(body.error.code, 'internal-error')
  assert.equal(body.error.message, 'boom')
})

test('readJsonBody parses a JSON object body', async () => {
  assert.deepEqual(await readJsonBody(actionRequest(JSON.stringify({ action: 'status', payload: { a: 1 } }))), {
    action: 'status',
    payload: { a: 1 },
  })
  assert.deepEqual(await readJsonBody(actionRequest('')), {})
})

test('readJsonBody reports bad-json for malformed or non-object bodies', async () => {
  await assert.rejects(readJsonBody(actionRequest('{oops')), error => {
    assert.ok(error instanceof SshError)
    assert.equal(error.code, 'bad-json')
    return true
  })
  await assert.rejects(readJsonBody(actionRequest('[1,2,3]')), error => error.code === 'bad-json')
})

test('readJsonBody enforces the byte cap', async () => {
  await assert.rejects(readJsonBody(actionRequest('x'.repeat(200)), 16), error => {
    assert.ok(error instanceof SshError)
    assert.equal(error.code, 'body-too-large')
    assert.equal(error.status, 413)
    return true
  })
})

test('contentDisposition escapes ASCII and keeps a UTF-8 filename', () => {
  const header = contentDisposition('报告 "final".txt')
  assert.ok(header.startsWith('attachment; '))
  const ascii = /filename="([^"]*)"/.exec(header)?.[1] ?? ''
  assert.ok(ascii.length > 0)
  assert.ok(!/["\\]/.test(ascii), `ascii fallback must not contain quotes: ${ascii}`)
  const encoded = header.split("filename*=UTF-8''")[1]
  assert.equal(decodeURIComponent(encoded), '报告 "final".txt')
  // Empty names fall back to a stable default.
  assert.ok(contentDisposition('', 'file.bin').includes('file.bin'))
})

test('humanSize formats byte sizes', () => {
  assert.equal(humanSize(0), '0 B')
  assert.equal(humanSize(1023), '1023 B')
  assert.equal(humanSize(1536), '1.5 KB')
  assert.equal(humanSize(1024 * 1024), '1.0 MB')
  assert.equal(humanSize(-1), '-')
  assert.equal(humanSize('nope'), '-')
})

test('SshError carries a stable code and default status', () => {
  const error = new SshError('no-host', '还没有配置主机')
  assert.ok(error instanceof Error)
  assert.equal(error.name, 'SshError')
  assert.equal(error.code, 'no-host')
  assert.equal(error.message, '还没有配置主机')
  assert.equal(error.status, 400)
  assert.equal(new SshError('x', 'y', { status: 404 }).status, 404)
})

test('errorText and misc helpers work', () => {
  assert.ok(errorText(new SshError('x', 'y')).includes('[x]'))
  assert.equal(errorText('plain'), 'plain')
  assert.ok(makeId('h').startsWith('h_'))
  assert.ok(Number.isFinite(Date.parse(nowIso())))
  assert.deepEqual(jsonSafe({ a: ['b'] }), { a: ['b'] })
})

test('sleep resolves and can be aborted', async () => {
  await sleep(5)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('stop')), 10)
  await assert.rejects(sleep(5000, controller.signal), /stop/)
  clearTimeout(timer)
})
