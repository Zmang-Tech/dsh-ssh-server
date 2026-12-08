/**
 * Shared helpers for the dsh-ssh-server Host plugin.
 * Plain ESM, Node builtins only.
 */

/** Error carrying a stable machine code and an optional HTTP-ish status. */
export class SshError extends Error {
  /**
   * @param {string} code stable error code returned to the browser
   * @param {string} message human readable message (Chinese UI copy)
   * @param {{ status?: number, details?: Record<string, unknown> }} [options]
   */
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'SshError'
    this.code = code
    this.status = Number.isFinite(options.status) ? options.status : 400
    if (options.details !== undefined) this.details = options.details
  }
}

/** Build an SshError. */
export function sshError(code, message, options) {
  return new SshError(code, message, options)
}

/** True for a non-array plain object. */
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Trimmed string, or '' for anything that is not a string. */
export function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** Non-empty trimmed string or the fallback. */
export function textOr(value, fallback) {
  const result = text(value)
  return result === '' ? fallback : result
}

/** Integer clamped into [min, max], or the fallback for non-numbers. */
export function clampInt(value, fallback, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

/** Boolean coercion for form payloads. */
export function asBool(value, fallback = false) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(lower)) return true
    if (['0', 'false', 'no', 'off', ''].includes(lower)) return false
  }
  if (typeof value === 'number') return value !== 0
  return fallback
}

/** UTF-8 byte length of a string. */
export function byteLength(value) {
  return Buffer.byteLength(String(value ?? ''), 'utf8')
}

/** Cancellable sleep. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, Math.max(0, ms))
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

/** JSON Response with the plugin envelope. */
export function okResponse(value, status = 200) {
  return Response.json({ ok: true, value }, { status })
}

/** JSON error Response with the plugin envelope. */
export function errorResponse(error, status) {
  const code = error instanceof SshError ? error.code : 'internal-error'
  const message = error instanceof Error ? error.message : String(error)
  const httpStatus = status ?? (error instanceof SshError ? error.status : 500)
  return Response.json({ ok: false, error: { code, message } }, { status: httpStatus })
}

/** Abort-aware fetch of a JSON body with a hard byte cap. */
export async function readJsonBody(request, maxBytes = 16 * 1024 * 1024) {
  const length = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(length) && length > maxBytes) {
    throw sshError('body-too-large', '请求内容过大', { status: 413 })
  }
  const raw = await request.text()
  if (byteLength(raw) > maxBytes) throw sshError('body-too-large', '请求内容过大', { status: 413 })
  if (raw.trim() === '') return {}
  try {
    const parsed = JSON.parse(raw)
    if (!isRecord(parsed)) throw new Error('not an object')
    return parsed
  } catch {
    throw sshError('bad-json', '请求不是合法的 JSON 对象', { status: 400 })
  }
}

/** Escape a filename for Content-Disposition. */
export function contentDisposition(filename, fallback = 'file.bin') {
  const name = filename && String(filename).trim() ? String(filename).trim() : fallback
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  const encoded = encodeURIComponent(name)
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

/** Human readable byte size. */
export function humanSize(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return '-'
  if (value < 1024) return `${value} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`
}

/** Format an unknown error for logs. */
export function errorText(error) {
  if (error instanceof Error) {
    const code = error.code ? ` [${error.code}]` : ''
    return `${error.name}${code}: ${error.message}`
  }
  return String(error)
}

/** Short stable-ish identifier with the given prefix. */
export function makeId(prefix) {
  const random = Math.random().toString(36).slice(2, 8)
  return `${prefix}_${Date.now().toString(36)}${random}`
}

/** Lossless JSON copy (throws on values JSON cannot represent). */
export function jsonSafe(value) {
  return JSON.parse(JSON.stringify(value))
}

/** ISO timestamp for stored records. */
export function nowIso() {
  return new Date().toISOString()
}

/** Parse a form/bool/undefined value into a finite positive int or fallback. */
export function positiveInt(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  return clampInt(value, fallback, 1, max)
}
