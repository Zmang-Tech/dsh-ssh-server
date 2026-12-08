/**
 * Remote (POSIX) path helpers and small matching/scalar utilities.
 * No Node builtins except Buffer for UTF-8 detection.
 */

const { TextDecoder } = globalThis

/** Error used for invalid remote paths. */
export class PathError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'PathError'
    this.code = code
  }
}

/**
 * Normalize a remote path to POSIX form.
 * Relative paths resolve against `base`; `.`/`..` segments collapse; dotfiles and
 * unicode are preserved; NUL bytes are rejected. A leading `~` is preserved for
 * the caller to expand (the SFTP session knows the home directory).
 * @param {string} input
 * @param {string} [base] absolute base directory used for relative input
 * @returns {string} absolute path (or a path starting with `~`)
 */
export function normalizeRemotePath(input, base = '/') {
  const value = typeof input === 'string' ? input : ''
  if (value.includes('\0')) throw new PathError('bad-path', '路径中包含非法字符')
  const trimmed = value.trim()
  if (trimmed === '') {
    if (typeof base !== 'string' || base.trim() === '') throw new PathError('bad-path', '路径不能为空')
    return normalizeRemotePath(base, '/')
  }
  if (trimmed.startsWith('~')) return collapsePosix(trimmed)
  const absolute = trimmed.startsWith('/') ? trimmed : joinRaw(base, trimmed)
  return collapsePosix(absolute)
}

/** Join two remote path fragments without normalizing the left side. */
function joinRaw(base, child) {
  const left = typeof base === 'string' && base.trim() !== '' ? base.trim() : '/'
  if (child.startsWith('/')) return child
  return left.endsWith('/') ? `${left}${child}` : `${left}/${child}`
}

/** Collapse duplicate slashes, `.` and `..` while keeping the leading `~`. */
function collapsePosix(path) {
  const home = path.startsWith('~')
  const rest = home ? path.slice(1) : path
  const absolute = home ? true : rest.startsWith('/')
  const segments = rest.split('/')
  const stack = []
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop()
      else if (!absolute) stack.push('..')
      continue
    }
    stack.push(segment)
  }
  const joined = stack.join('/')
  if (home) return joined === '' ? '~' : `~/${joined}`
  if (absolute) return joined === '' ? '/' : `/${joined}`
  return joined === '' ? '.' : joined
}

/** Join remote path segments into one normalized absolute path. */
export function joinRemote(...parts) {
  const filtered = parts.filter(part => typeof part === 'string' && part !== '')
  if (filtered.length === 0) return '/'
  let result = filtered[0]
  for (let index = 1; index < filtered.length; index += 1) {
    const part = filtered[index]
    result = result.endsWith('/') ? `${result}${part}` : `${result}/${part}`
  }
  return normalizeRemotePath(result, '/')
}

/** Parent directory of a remote path. */
export function dirnameRemote(path) {
  const normalized = normalizeRemotePath(path, '/')
  if (normalized === '/' || normalized === '~' || normalized === '/~') return normalized
  const index = normalized.lastIndexOf('/')
  if (index <= 0) return normalized.startsWith('~') ? '~' : '/'
  return normalized.slice(0, index)
}

/** Final path component. */
export function basenameRemote(path) {
  const normalized = normalizeRemotePath(path, '/')
  if (normalized === '/' || normalized === '~') return normalized
  const index = normalized.lastIndexOf('/')
  return index < 0 ? normalized : normalized.slice(index + 1)
}

/** Quote a string for a POSIX shell single-quoted argument. */
export function shellQuote(value) {
  const raw = String(value ?? '')
  if (raw === '') return "''"
  return `'${raw.replace(/'/g, `'\\''`)}'`
}

/**
 * Convert a glob pattern to a RegExp. Supports `*`, `?`, `**` and `[...]` passthrough.
 * @param {string} pattern
 * @param {{ nocase?: boolean }} [options]
 * @returns {RegExp}
 */
export function globToRegExp(pattern, options = {}) {
  const source = String(pattern ?? '')
  let out = '^'
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (char === '*') {
      if (source[index + 1] === '*') {
        index += 1
        if (source[index + 1] === '/') {
          index += 1
          out += '(?:.*/)?'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
      continue
    }
    if (char === '?') {
      out += '[^/]'
      continue
    }
    if (char === '[') {
      const close = source.indexOf(']', index + 1)
      if (close > index + 1) {
        const body = source.slice(index + 1, close)
        out += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`
        index = close
        continue
      }
    }
    out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  out += '$'
  return new RegExp(out, options.nocase ? 'i' : '')
}

/** True when the glob pattern matches the whole string. */
export function matchesGlob(value, pattern, options) {
  try {
    return globToRegExp(pattern, options).test(String(value ?? ''))
  } catch {
    return false
  }
}

/**
 * Heuristic: a buffer is binary when it has a NUL byte in the probe window or is
 * not valid UTF-8.
 * @param {Buffer|Uint8Array} buffer
 * @param {number} [probeBytes]
 */
export function isBinaryBuffer(buffer, probeBytes = 8000) {
  if (!buffer || buffer.length === 0) return false
  const probe = buffer.subarray(0, Math.min(buffer.length, probeBytes))
  if (probe.includes(0)) return true
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(probe)
    return false
  } catch {
    return true
  }
}

/** Sort remote entries: directories first, then case-insensitive name. */
export function compareRemoteEntries(left, right) {
  const leftDir = left.type === 'directory' ? 0 : 1
  const rightDir = right.type === 'directory' ? 0 : 1
  if (leftDir !== rightDir) return leftDir - rightDir
  return String(left.name).localeCompare(String(right.name), 'en', { sensitivity: 'base', numeric: true })
}

/** File type from an SFTP attrs.mode value. */
export function typeFromMode(mode) {
  if (typeof mode !== 'number') return 'other'
  const kind = mode & 0o170000
  if (kind === 0o040000) return 'directory'
  if (kind === 0o100000) return 'file'
  if (kind === 0o120000) return 'symlink'
  if (kind === 0o060000 || kind === 0o020000) return 'other'
  return 'other'
}

/** Octal permission string such as `755` from an attrs.mode value. */
export function modeString(mode) {
  if (typeof mode !== 'number' || !Number.isFinite(mode)) return ''
  const permissions = mode & 0o7777
  return permissions.toString(8).padStart(3, '0')
}

/** Parse a user-supplied octal mode (`755`, `0755`, `0o755`) or throw. */
export function parseMode(value) {
  const raw = String(value ?? '').trim().toLowerCase()
  if (raw === '') throw new PathError('bad-mode', '权限模式不能为空')
  const cleaned = raw.startsWith('0o') ? raw.slice(2) : raw.startsWith('0') && raw.length > 1 ? raw.slice(1) : raw
  if (!/^[0-7]{1,4}$/.test(cleaned)) throw new PathError('bad-mode', '权限模式必须是八进制数字，例如 755')
  return Number.parseInt(cleaned, 8) & 0o7777
}
