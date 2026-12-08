/**
 * In-process SSH server for the dsh-ssh-server test suite.
 *
 * Serves a real temporary directory through two channels:
 *   - `exec`: a small POSIX-ish shell (pwd/echo/ls/cat/mkdir/rm/mv/touch/head/
 *     sleep/printf/test/exit/cd-chaining plus a few extras) operating on a
 *     virtual absolute filesystem whose root is `rootDir`.
 *   - `sftp`: enough of the SFTP v3 protocol for a standard `ssh2.Client`
 *     session (open/read/write/close/fstat/setstat/fsync + lstat/stat +
 *     realpath/opendir/readdir/mkdir/rmdir/remove/rename/readlink).
 *
 * Authentication accepts the configured username/password and ANY public key
 * (a probe and the real signature phase are both accepted). This is a test
 * fixture only; it makes no security promise and must never be exposed.
 *
 * Everything is synchronous inside the request handlers: test payloads are
 * tiny and synchronous fs calls keep the protocol server deterministic.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import ssh2 from 'ssh2'

const { Server } = ssh2
const { STATUS_CODE, OPEN_MODE } = ssh2.utils.sftp

/** Banner sent before authentication (the client emits `banner`). */
export const MOCK_BANNER = 'dsh-ssh-server mock SSH server'

/** Marker thrown when an exec stream is closed/timed out mid-command. */
const ABORTED = Symbol('mock-ssh-aborted')

/**
 * Generate an ed25519 host key pair whose public blob round-trips.
 *
 * ssh2's `generateKeyPairSync` intermittently emits a malformed public key
 * (~0.5% of calls), which previously made CI fail at random with
 * "could not derive the host key blob". Regenerate until the private key and
 * the public key agree on the same SSH public blob.
 * @returns {{ keyPair: { private: string, public: string }, publicBlob: Buffer }}
 */
export function generateValidHostKeyPair() {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const keyPair = ssh2.utils.generateKeyPairSync('ed25519')
    let parsedPrivate
    let parsedPublic
    try {
      parsedPrivate = ssh2.utils.parseKey(keyPair.private)
      parsedPublic = ssh2.utils.parseKey(keyPair.public)
    } catch {
      continue
    }
    if (parsedPrivate instanceof Error || parsedPublic instanceof Error) continue
    try {
      const privateBlob = parsedPrivate.getPublicSSH()
      const publicBlob = parsedPublic.getPublicSSH()
      if (privateBlob && publicBlob && Buffer.compare(privateBlob, publicBlob) === 0) {
        return { keyPair, publicBlob }
      }
    } catch {
      // try another pair
    }
  }
  throw new Error('mock-ssh-server: could not generate a valid host key pair')
}

// ---------------------------------------------------------------------------
// Temp roots and file trees
// ---------------------------------------------------------------------------

/**
 * Write a `{ relativePath: content }` tree under `rootDir`.
 * Content may be a string, a Buffer, or `{ content, mode }`.
 */
export function writeTree(rootDir, files = {}) {
  const root = path.resolve(rootDir)
  for (const [relative, value] of Object.entries(files)) {
    const target = path.join(root, relative)
    if (!isInside(root, target)) throw new Error(`writeTree path escapes root: ${relative}`)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const content = value && typeof value === 'object' && !Buffer.isBuffer(value) ? value.content : value
    fs.writeFileSync(target, content ?? '')
    if (value && typeof value === 'object' && !Buffer.isBuffer(value) && typeof value.mode === 'number') {
      try {
        fs.chmodSync(target, value.mode)
      } catch {
        // POSIX modes are advisory on Windows.
      }
    }
  }
}

/**
 * Create a temp directory (optionally seeded) that the caller removes.
 * @returns {{ rootDir: string, cleanup: () => Promise<void> }}
 */
export function makeTempRoot(files = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-mock-'))
  writeTree(rootDir, files)
  return {
    rootDir,
    cleanup: async () => {
      await fsp.rm(rootDir, { recursive: true, force: true }).catch(() => {})
    },
  }
}

function isInside(root, target) {
  const rootResolved = path.resolve(root)
  const targetResolved = path.resolve(target)
  const prefix = rootResolved.endsWith(path.sep) ? rootResolved : `${rootResolved}${path.sep}`
  return targetResolved === rootResolved || targetResolved.startsWith(prefix)
}

// ---------------------------------------------------------------------------
// Virtual (POSIX) <-> real (platform) path mapping
// ---------------------------------------------------------------------------

class PathRejected extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

/** Build the virtual filesystem wrapper for one server instance. */
function createVirtualFs(rootDir) {
  const root = path.resolve(rootDir)

  /** Resolve a virtual path against cwd; returns { virtual, real }. */
  function resolve(input, cwd = '/') {
    const raw = String(input ?? '')
    if (raw.includes('\0')) throw new PathRejected('bad-path')
    let value = raw.trim()
    if (value === '' || value === '.') value = cwd
    if (value === '~') value = '/'
    else if (value.startsWith('~/')) value = `/${value.slice(2)}`
    const segments = value.startsWith('/') ? [] : String(cwd || '/').split('/').filter(Boolean)
    for (const part of value.split('/')) {
      if (part === '' || part === '.') continue
      if (part === '..') {
        if (segments.length === 0) throw new PathRejected('escape')
        segments.pop()
        continue
      }
      segments.push(part)
    }
    const virtual = `/${segments.join('/')}`
    const real = segments.length === 0 ? root : path.join(root, ...segments)
    if (!isInside(root, real)) throw new PathRejected('escape')
    return { virtual, real }
  }

  /** Virtual path from a real path (used by REALPATH responses). */
  function virtualOf(real) {
    const relative = path.relative(root, path.resolve(real))
    if (relative === '') return '/'
    return `/${relative.split(path.sep).join('/')}`
  }

  return { root, resolve, virtualOf }
}

function errorStatus(error) {
  if (error instanceof PathRejected) {
    return error.code === 'escape' ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE
  }
  switch (error?.code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return STATUS_CODE.NO_SUCH_FILE
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return STATUS_CODE.PERMISSION_DENIED
    default:
      return STATUS_CODE.FAILURE
  }
}

// ---------------------------------------------------------------------------
// SFTP attributes and presentation helpers
// ---------------------------------------------------------------------------

/** Full mode including the file-type bits for a Stats object. */
function fullMode(stat) {
  const permissions = (stat.mode ?? 0) & 0o7777
  let type = 0o100000
  if (stat.isDirectory()) type = 0o040000
  else if (stat.isSymbolicLink()) type = 0o120000
  else if (stat.isBlockDevice?.()) type = 0o060000
  else if (stat.isCharacterDevice?.()) type = 0o020000
  else if (stat.isFIFO?.()) type = 0o010000
  else if (stat.isSocket?.()) type = 0o140000
  return type | permissions
}

/**
 * Real byte length of a regular file.
 *
 * Windows/NTFS exposes the "valid data length" through path-based
 * `fs.statSync().size` on some machines (this test box reports real size +
 * 4096 for small files), while the bytes actually readable are fewer. SFTP
 * clients size their reads from `attrs.size`, so the mock must report the
 * readable length or `readFile` loops/truncates. Linux CI is unaffected.
 */
function actualFileSize(real) {
  try {
    return fs.readFileSync(real).length
  } catch {
    return null
  }
}

/** Plain SFTP attrs object (ssh2 `sftp.attrs`/`sftp.name` shape). */
function attrsFromStat(stat, realPath) {
  let size = Number(stat.size ?? 0)
  if (realPath && stat.isFile()) {
    const actual = actualFileSize(realPath)
    if (actual !== null) size = actual
  }
  return {
    mode: fullMode(stat),
    uid: typeof stat.uid === 'number' && stat.uid >= 0 ? stat.uid : 0,
    gid: typeof stat.gid === 'number' && stat.gid >= 0 ? stat.gid : 0,
    size,
    atime: Math.floor(Number(stat.atimeMs ?? Date.now()) / 1000),
    mtime: Math.floor(Number(stat.mtimeMs ?? Date.now()) / 1000),
  }
}

/** `drwxr-xr-x` style mode text for `ls -l` / `longname`. */
function modeText(mode) {
  const kind = mode & 0o170000
  let prefix = '-'
  if (kind === 0o040000) prefix = 'd'
  else if (kind === 0o120000) prefix = 'l'
  else if (kind === 0o060000) prefix = 'b'
  else if (kind === 0o020000) prefix = 'c'
  else if (kind === 0o010000) prefix = 'p'
  else if (kind === 0o140000) prefix = 's'
  const bits = [
    [0o400, 'r'],
    [0o200, 'w'],
    [0o100, 'x'],
    [0o040, 'r'],
    [0o020, 'w'],
    [0o010, 'x'],
    [0o004, 'r'],
    [0o002, 'w'],
    [0o001, 'x'],
  ]
  return prefix + bits.map(([mask, char]) => (mode & mask ? char : '-')).join('')
}

/** `longname` field of a directory entry: `drwxr-xr-x 1 owner group 12 date name`. */
function longName(attributes, name) {
  const date = new Date(attributes.mtime * 1000)
  const stamp = Number.isNaN(date.getTime())
    ? '1970-01-01 00:00'
    : `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`
  return `${modeText(attributes.mode)} 1 owner group ${String(attributes.size).padStart(8, ' ')} ${stamp} ${name}`
}

// ---------------------------------------------------------------------------
// SFTP request handling
// ---------------------------------------------------------------------------

/**
 * Wire all SFTP request handlers for one accepted subsystem channel.
 * @returns {() => void} cleanup callback closing any open file descriptors
 */
function attachSftp(sftp, vroot) {
  /** @type {Map<number, {kind: 'file'|'dir', fd?: number, real: string, append?: boolean, sent?: boolean}>} */
  const handles = new Map()
  let nextHandle = 1
  let cleaned = false

  const status = (reqid, code) => sftp.status(reqid, code)
  const reply = (reqid, fn) => {
    try {
      fn()
    } catch (error) {
      status(reqid, errorStatus(error))
    }
  }
  const makeHandle = entry => {
    const id = nextHandle++
    handles.set(id, entry)
    const buffer = Buffer.alloc(4)
    buffer.writeUInt32BE(id, 0)
    return buffer
  }
  const lookup = buffer => {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null
    return handles.get(buffer.readUInt32BE(0)) ?? null
  }
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    for (const entry of handles.values()) {
      if (typeof entry.fd === 'number') {
        try {
          fs.closeSync(entry.fd)
        } catch {
          // ignore
        }
      }
    }
    handles.clear()
  }
  sftp.on('end', cleanup)
  sftp.on('close', cleanup)

  sftp.on('OPEN', (reqid, filename, pflags, attributes) => {
    reply(reqid, () => {
      const { virtual, real } = vroot.resolve(filename)
      const read = (pflags & OPEN_MODE.READ) !== 0
      const write = (pflags & OPEN_MODE.WRITE) !== 0
      const create = (pflags & OPEN_MODE.CREAT) !== 0
      const truncate = (pflags & OPEN_MODE.TRUNC) !== 0
      const exclusive = (pflags & OPEN_MODE.EXCL) !== 0
      let flags = fs.constants.O_RDONLY
      if (read && write) flags = fs.constants.O_RDWR
      else if (write) flags = fs.constants.O_WRONLY
      if (create) flags |= fs.constants.O_CREAT
      if (truncate) flags |= fs.constants.O_TRUNC
      if (exclusive) flags |= fs.constants.O_EXCL
      const mode = typeof attributes?.mode === 'number' ? attributes.mode & 0o777 : 0o666
      const fd = fs.openSync(real, flags, mode || 0o666)
      sftp.handle(reqid, makeHandle({ kind: 'file', fd, real, virtual, append: (pflags & OPEN_MODE.APPEND) !== 0 }))
    })
  })

  sftp.on('READ', (reqid, handle, offset, length) => {
    reply(reqid, () => {
      const entry = lookup(handle)
      if (!entry || entry.kind !== 'file') throw new PathRejected('bad-handle')
      const lengthSafe = Math.max(0, Math.min(Number(length) || 0, 1024 * 1024))
      const buffer = Buffer.alloc(lengthSafe)
      const bytesRead = fs.readSync(entry.fd, buffer, 0, buffer.length, Number(offset) || 0)
      sftp.data(reqid, buffer.subarray(0, bytesRead))
    })
  })

  sftp.on('WRITE', (reqid, handle, offset, data) => {
    reply(reqid, () => {
      const entry = lookup(handle)
      if (!entry || entry.kind !== 'file') throw new PathRejected('bad-handle')
      const payload = Buffer.isBuffer(data) ? data : Buffer.from(data ?? '')
      let position = Number(offset) || 0
      if (entry.append) {
        try {
          position = fs.fstatSync(entry.fd).size
        } catch {
          position = Number(offset) || 0
        }
      }
      let written = 0
      while (written < payload.length) {
        written += fs.writeSync(entry.fd, payload, written, payload.length - written, position + written)
      }
      status(reqid, STATUS_CODE.OK)
    })
  })

  sftp.on('CLOSE', (reqid, handle) => {
    reply(reqid, () => {
      const entry = lookup(handle)
      if (!entry) throw new PathRejected('bad-handle')
      if (typeof entry.fd === 'number') fs.closeSync(entry.fd)
      handles.delete(Buffer.isBuffer(handle) ? handle.readUInt32BE(0) : -1)
      status(reqid, STATUS_CODE.OK)
    })
  })

  sftp.on('FSTAT', (reqid, handle) => {
    reply(reqid, () => {
      const entry = lookup(handle)
      if (!entry) throw new PathRejected('bad-handle')
      const stat = typeof entry.fd === 'number' ? fs.fstatSync(entry.fd) : fs.statSync(entry.real)
      sftp.attrs(reqid, attrsFromStat(stat, entry.real))
    })
  })

  sftp.on('STAT', (reqid, remotePath) => {
    reply(reqid, () => {
      const { real } = vroot.resolve(remotePath)
      sftp.attrs(reqid, attrsFromStat(fs.statSync(real), real))
    })
  })

  sftp.on('LSTAT', (reqid, remotePath) => {
    reply(reqid, () => {
      const { real } = vroot.resolve(remotePath)
      sftp.attrs(reqid, attrsFromStat(fs.lstatSync(real), real))
    })
  })

  const applyAttrs = (real, attributes) => {
    if (!attributes) return
    if (typeof attributes.mode === 'number') fs.chmodSync(real, attributes.mode & 0o7777)
    if (typeof attributes.atime === 'number' && typeof attributes.mtime === 'number') {
      fs.utimesSync(real, attributes.atime, attributes.mtime)
    }
    if (typeof attributes.size === 'number') fs.truncateSync(real, attributes.size)
  }

  sftp.on('SETSTAT', (reqid, remotePath, attributes) => {
    reply(reqid, () => {
      const { real } = vroot.resolve(remotePath)
      applyAttrs(real, attributes)
      status(reqid, STATUS_CODE.OK)
    })
  })

  sftp.on('FSETSTAT', (reqid, handle, attributes) => {
    reply(reqid, () => {
      const entry = lookup(handle)
      if (!entry) throw new PathRejected('bad-handle')
      applyAttrs(entry.real, attributes)
      status(reqid, STATUS_CODE.OK)
    })
  })

  sftp.on('REALPATH', (reqid, remotePath) => {
    reply(reqid, () => {
      const { virtual, real } = vroot.resolve(remotePath)
      let attributes
      try {
        attributes = attrsFromStat(fs.statSync(real), real)
      } catch {
        attributes = undefined
      }
      sftp.name(reqid, [{ filename: virtual, longname: virtual, attrs: attributes }])
    })
  })

  sftp.on('OPENDIR', (reqid, remotePath) => {
    reply(reqid, () => {
      const { virtual, real } = vroot.resolve(remotePath)
      const stat = fs.statSync(real)
      if (!stat.isDirectory()) throw new PathRejected('not-a-directory')
      sftp.handle(reqid, makeHandle({ kind: 'dir', real, virtual, sent: false }))
    })
  })

  sftp.on('READDIR', (reqid, handle) => {
    reply(reqid, () => {
      const entry = lookup(handle)
      if (!entry || entry.kind !== 'dir') throw new PathRejected('bad-handle')
      if (entry.sent) {
        status(reqid, STATUS_CODE.EOF)
        return
      }
      entry.sent = true
      const names = fs.readdirSync(entry.real).map(name => {
        const childReal = path.join(entry.real, name)
        let attributes
        try {
          attributes = attrsFromStat(fs.lstatSync(childReal), childReal)
        } catch {
          attributes = { mode: 0o100644, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 }
        }
        return {
          filename: name,
          longname: longName(attributes, name),
          attrs: attributes,
        }
      })
      sftp.name(reqid, names)
    })
  })

  sftp.on('MKDIR', (reqid, remotePath, attributes) => {
    reply(reqid, () => {
      const { real } = vroot.resolve(remotePath)
      const mode = typeof attributes?.mode === 'number' ? attributes.mode & 0o777 : 0o755
      fs.mkdirSync(real, { mode })
      status(reqid, STATUS_CODE.OK)
    })
  })

  sftp.on('RMDIR', (reqid, remotePath) => {
    reply(reqid, () => {
      const { real } = vroot.resolve(remotePath)
      fs.rmdirSync(real)
      status(reqid, STATUS_CODE.OK)
    })
  })

  sftp.on('REMOVE', (reqid, remotePath) => {
    reply(reqid, () => {
      const { real } = vroot.resolve(remotePath)
      fs.unlinkSync(real)
      status(reqid, STATUS_CODE.OK)
    })
  })

  sftp.on('RENAME', (reqid, oldPath, newPath) => {
    reply(reqid, () => {
      const source = vroot.resolve(oldPath)
      const target = vroot.resolve(newPath)
      fs.renameSync(source.real, target.real)
      status(reqid, STATUS_CODE.OK)
    })
  })

  sftp.on('READLINK', (reqid, remotePath) => {
    reply(reqid, () => {
      const { real } = vroot.resolve(remotePath)
      const target = fs.readlinkSync(real)
      sftp.name(reqid, [{ filename: String(target), longname: String(target) }])
    })
  })

  sftp.on('EXTENDED', (reqid, extension) => {
    reply(reqid, () => {
      // fsync@openssh.com is the only extended request a plain ssh2 client
      // might send for a normal file write; everything else is unsupported.
      if (extension === 'fsync@openssh.com') {
        status(reqid, STATUS_CODE.OK)
        return
      }
      status(reqid, STATUS_CODE.OP_UNSUPPORTED)
    })
  })

  return cleanup
}

// ---------------------------------------------------------------------------
// Exec shell
// ---------------------------------------------------------------------------

/** Split a command line into `&&` / `||` / `;` chained segments. */
function splitChain(command) {
  const segments = []
  let current = ''
  let quote = ''
  let joiner = ''
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]
    if (quote) {
      current += char
      if (char === quote) quote = ''
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      current += char
      continue
    }
    if (char === '&' && command[index + 1] === '&') {
      segments.push({ command: current, joiner })
      current = ''
      joiner = '&&'
      index += 1
      continue
    }
    if (char === '|' && command[index + 1] === '|') {
      segments.push({ command: current, joiner })
      current = ''
      joiner = '||'
      index += 1
      continue
    }
    if (char === ';') {
      segments.push({ command: current, joiner })
      current = ''
      joiner = ';'
      continue
    }
    current += char
  }
  segments.push({ command: current, joiner })
  return segments.filter(segment => segment.command.trim() !== '')
}

/** Tokenize one command segment, honouring quotes and `>`/`>>` redirections. */
function tokenize(segment) {
  const tokens = []
  let current = ''
  let quote = ''
  let started = false
  const flush = () => {
    if (started || current !== '') tokens.push(current)
    current = ''
    started = false
  }
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index]
    if (quote) {
      if (char === quote) quote = ''
      else current += char
      started = true
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      flush()
      continue
    }
    if (char === '>') {
      flush()
      if (segment[index + 1] === '>') {
        tokens.push('>>')
        index += 1
      } else {
        tokens.push('>')
      }
      continue
    }
    current += char
    started = true
  }
  flush()
  return tokens
}

/** Format one `ls -l` line (shared by ls and longname). */
function lsLine(name, stat, realPath) {
  const attributes = attrsFromStat(stat, realPath)
  const date = new Date(attributes.mtime * 1000)
  const stamp = `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`
  return `${modeText(attributes.mode)} 1 owner group ${String(attributes.size).padStart(8, ' ')} ${stamp} ${name}\n`
}

/** Render `printf`-style escapes and `%s`/`%d` substitutions. */
function printfFormat(format, args) {
  let out = ''
  let argIndex = 0
  for (let index = 0; index < format.length; index += 1) {
    const char = format[index]
    if (char === '\\') {
      const next = format[index + 1]
      index += 1
      if (next === 'n') out += '\n'
      else if (next === 't') out += '\t'
      else if (next === 'r') out += '\r'
      else if (next === '\\') out += '\\'
      else if (next === '0') out += '\0'
      else out += `\\${next ?? ''}`
      continue
    }
    if (char === '%') {
      const next = format[index + 1]
      if (next === '%') {
        out += '%'
        index += 1
        continue
      }
      if (next === 's' || next === 'd') {
        index += 1
        out += String(args[argIndex] ?? '')
        argIndex += 1
        continue
      }
    }
    out += char
  }
  return out
}

/**
 * Run one exec command against the virtual filesystem.
 * @param {{ rootDir: string, username: string, command: string,
 *           write: (text: string, channel: 'out'|'err') => void,
 *           onAbort: (fn: () => void) => void }} options
 * @returns {Promise<{ code: number }>}
 */
async function runShell(options) {
  const vroot = createVirtualFs(options.rootDir)
  const state = { cwd: '/', exitCode: null }
  let aborted = false
  const abortPromise = new Promise(resolve => {
    options.onAbort(() => {
      aborted = true
      resolve('aborted')
    })
  })
  const pendingTimers = new Set()
  const throwIfAborted = () => {
    if (aborted) throw ABORTED
  }
  const sleepMs = async milliseconds => {
    let timer = null
    const slept = await Promise.race([
      new Promise(resolve => {
        timer = setTimeout(() => {
          pendingTimers.delete(timer)
          resolve('done')
        }, milliseconds)
        pendingTimers.add(timer)
      }),
      abortPromise,
    ])
    if (timer) clearTimeout(timer)
    pendingTimers.delete(timer)
    if (slept === 'aborted') throw ABORTED
    throwIfAborted()
  }
  const fail = message => ({ code: 1, stdout: '', stderr: message })

  /** Execute one tokenized command; returns its output and exit code. */
  const execute = async tokens => {
    let redirect = ''
    let redirectMode = '>'
    const args = []
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]
      if (token === '>' || token === '>>') {
        redirectMode = token
        redirect = tokens[index + 1] ?? ''
        index += 1
        continue
      }
      args.push(token)
    }
    if (args.length === 0) return { code: 0, stdout: '', stderr: '' }
    const command = args[0]
    const rest = args.slice(1)
    let stdout = ''
    let stderr = ''
    let code = 0
    switch (command) {
      case 'pwd':
        stdout = `${state.cwd}\n`
        break
      case 'echo': {
        const values = rest[0] === '-n' ? rest.slice(1) : rest
        stdout = values.join(' ') + (rest[0] === '-n' ? '' : '\n')
        break
      }
      case 'printf':
        stdout = printfFormat(rest[0] ?? '', rest.slice(1))
        break
      case 'whoami':
        stdout = `${options.username}\n`
        break
      case 'hostname':
        stdout = 'mock-ssh\n'
        break
      case 'true':
        code = 0
        break
      case 'false':
        code = 1
        break
      case 'sleep': {
        const seconds = Number.parseFloat(rest[0] ?? '0')
        if (!Number.isFinite(seconds) || seconds < 0) {
          stderr = `sleep: invalid time interval '${rest[0] ?? ''}'\n`
          code = 1
          break
        }
        await sleepMs(Math.min(seconds, 120) * 1000)
        break
      }
      case 'exit': {
        const value = rest[0] === undefined ? 0 : Number.parseInt(rest[0], 10)
        state.exitCode = Number.isFinite(value) ? value : 0
        code = state.exitCode
        break
      }
      case 'cd': {
        if (rest.length === 0) {
          state.cwd = '/'
          break
        }
        try {
          const { virtual, real } = vroot.resolve(rest[0], state.cwd)
          const stat = fs.statSync(real)
          if (!stat.isDirectory()) {
            stderr = `cd: ${rest[0]}: Not a directory\n`
            code = 1
            break
          }
          state.cwd = virtual
        } catch (error) {
          stderr = `cd: ${rest[0]}: No such file or directory\n`
          code = 1
          if (error === ABORTED) throw error
        }
        break
      }
      case 'ls': {
        const flags = new Set()
        const paths = []
        for (const value of rest) {
          if (value.startsWith('-') && value.length > 1 && !paths.length) {
            for (const letter of value.slice(1)) flags.add(letter)
          } else if (value !== '--') {
            paths.push(value)
          }
        }
        const showAll = flags.has('a')
        const showLong = flags.has('l')
        const targets = paths.length > 0 ? paths : ['.']
        for (const target of targets) {
          let entries
          try {
            const resolved = vroot.resolve(target, state.cwd)
            const stat = fs.statSync(resolved.real)
            if (!stat.isDirectory()) {
              stdout += showLong ? lsLine(target, stat, resolved.real) : `${target}\n`
              continue
            }
            entries = fs.readdirSync(resolved.real).filter(name => showAll || !name.startsWith('.'))
            entries.sort((left, right) => left.localeCompare(right, 'en'))
            for (const name of entries) {
              const child = path.join(resolved.real, name)
              const childStat = fs.lstatSync(child)
              stdout += showLong ? lsLine(name, childStat, child) : `${name}\n`
            }
          } catch {
            stderr += `ls: cannot access '${target}': No such file or directory\n`
            code = 1
          }
        }
        break
      }
      case 'cat': {
        if (rest.length === 0) {
          stderr = 'cat: missing operand\n'
          code = 1
          break
        }
        for (const target of rest) {
          try {
            const resolved = vroot.resolve(target, state.cwd)
            stdout += fs.readFileSync(resolved.real, 'utf8')
          } catch {
            stderr += `cat: ${target}: No such file or directory\n`
            code = 1
          }
        }
        break
      }
      case 'head': {
        let lines = 10
        const files = []
        for (let index = 0; index < rest.length; index += 1) {
          if (rest[index] === '-n') {
            lines = Number.parseInt(rest[index + 1] ?? '10', 10)
            index += 1
          } else if (/^-\d+$/.test(rest[index])) {
            lines = Number.parseInt(rest[index].slice(1), 10)
          } else {
            files.push(rest[index])
          }
        }
        if (files.length === 0) {
          stderr = 'head: missing operand\n'
          code = 1
          break
        }
        for (const target of files) {
          try {
            const resolved = vroot.resolve(target, state.cwd)
            const content = fs.readFileSync(resolved.real, 'utf8')
            stdout += content.split('\n').slice(0, Number.isFinite(lines) ? lines : 10).join('\n')
            if (!content.endsWith('\n') || content.split('\n').length > lines) stdout += '\n'
          } catch {
            stderr += `head: cannot open '${target}' for reading: No such file or directory\n`
            code = 1
          }
        }
        break
      }
      case 'mkdir': {
        const recursive = rest.some(value => /^-[a-zA-Z]*p/.test(value))
        const targets = rest.filter(value => !value.startsWith('-'))
        for (const target of targets) {
          try {
            const resolved = vroot.resolve(target, state.cwd)
            if (recursive) fs.mkdirSync(resolved.real, { recursive: true })
            else fs.mkdirSync(resolved.real)
          } catch (error) {
            stderr += `mkdir: cannot create directory '${target}': ${error?.code === 'EEXIST' ? 'File exists' : 'No such file or directory'}\n`
            code = 1
          }
        }
        break
      }
      case 'rm': {
        const letters = rest.filter(value => value.startsWith('-')).join('')
        const recursive = letters.includes('r') || letters.includes('R')
        const force = letters.includes('f')
        const targets = rest.filter(value => !value.startsWith('-'))
        for (const target of targets) {
          try {
            const resolved = vroot.resolve(target, state.cwd)
            const stat = fs.lstatSync(resolved.real)
            if (stat.isDirectory()) fs.rmSync(resolved.real, { recursive, force })
            else fs.unlinkSync(resolved.real)
          } catch (error) {
            if (force && error?.code === 'ENOENT') continue
            stderr += `rm: cannot remove '${target}': No such file or directory\n`
            code = 1
          }
        }
        break
      }
      case 'mv': {
        if (rest.length < 2) {
          stderr = 'mv: missing destination file operand\n'
          code = 1
          break
        }
        try {
          const source = vroot.resolve(rest[0], state.cwd)
          const target = vroot.resolve(rest[1], state.cwd)
          fs.renameSync(source.real, target.real)
        } catch {
          stderr = `mv: cannot move '${rest[0]}'\n`
          code = 1
        }
        break
      }
      case 'touch': {
        for (const target of rest) {
          try {
            const resolved = vroot.resolve(target, state.cwd)
            const now = new Date()
            if (fs.existsSync(resolved.real)) fs.utimesSync(resolved.real, now, now)
            else fs.writeFileSync(resolved.real, '')
          } catch {
            stderr += `touch: cannot touch '${target}'\n`
            code = 1
          }
        }
        break
      }
      case 'test': {
        const flags = rest.filter(value => value.startsWith('-'))
        const values = rest.filter(value => !value.startsWith('-'))
        const target = values[0] ?? ''
        let ok = false
        try {
          const resolved = vroot.resolve(target, state.cwd)
          const stat = fs.lstatSync(resolved.real)
          const kind = flags[0] ?? '-e'
          if (kind === '-d') ok = stat.isDirectory()
          else if (kind === '-f') ok = stat.isFile()
          else if (kind === '-e') ok = true
          else if (kind === '-s') ok = stat.size > 0
        } catch {
          ok = false
        }
        code = ok ? 0 : 1
        break
      }
      default:
        stderr = `${command}: command not found\n`
        code = 127
    }
    if (code === 0 && redirect !== '') {
      try {
        const resolved = vroot.resolve(redirect, state.cwd)
        if (redirectMode === '>>') fs.appendFileSync(resolved.real, stdout)
        else fs.writeFileSync(resolved.real, stdout)
        stdout = ''
      } catch {
        stderr = `${command}: cannot write '${redirect}'\n`
        code = 1
      }
    }
    return { code, stdout, stderr }
  }

  // Run the chain: `&&` requires success, `||` requires failure, `;` always.
  let overallCode = 0
  const segments = splitChain(options.command)
  for (const segment of segments) {
    if (segment.joiner === '&&' && overallCode !== 0) continue
    if (segment.joiner === '||' && overallCode === 0) continue
    const tokens = tokenize(segment.command)
    let result
    try {
      result = await execute(tokens)
    } catch (error) {
      if (error === ABORTED) return { code: null }
      result = { code: 1, stdout: '', stderr: `${error instanceof Error ? error.message : String(error)}\n` }
    }
    if (result.stdout) options.write(result.stdout, 'out')
    if (result.stderr) options.write(result.stderr, 'err')
    overallCode = result.code
    if (state.exitCode !== null) break
    throwIfAborted()
  }
  return { code: state.exitCode ?? overallCode }
}

// ---------------------------------------------------------------------------
// Server factory
// ---------------------------------------------------------------------------

/**
 * Start the mock SSH server.
 *
 * @param {{ rootDir?: string, files?: Record<string, string|Buffer|{content:any,mode?:number}>,
 *           username?: string, password?: string, port?: number, banner?: string }} [options]
 * @returns {Promise<{ host: string, port: number, rootDir: string, username: string,
 *   password: string, privateKeyPem: string, publicKeyPem: string, fingerprint: string,
 *   banner: string, commands: string[], getCommandCount: () => number,
 *   close: () => Promise<void> }>}
 */
export async function startMockSshServer(options = {}) {
  const username = typeof options.username === 'string' && options.username !== '' ? options.username : 'tester'
  const password = typeof options.password === 'string' ? options.password : 'secret'
  const banner = typeof options.banner === 'string' ? options.banner : MOCK_BANNER

  const createdRoot = typeof options.rootDir === 'string' && options.rootDir !== '' ? null : makeTempRoot()
  const rootDir = createdRoot ? createdRoot.rootDir : path.resolve(options.rootDir)
  if (createdRoot && options.files) writeTree(rootDir, options.files)

  const { keyPair, publicBlob } = generateValidHostKeyPair()
  const privateKeyPem = keyPair.private
  const publicKeyPem = keyPair.public
  const fingerprint = `SHA256:${createHash('sha256').update(publicBlob).digest('base64').replace(/=+$/u, '')}`

  /** Every `exec` command received (raw command string). */
  const commands = []
  /** @type {Set<any>} */
  const clients = new Set()
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set()
  /** @type {Set<() => void>} */
  const aborters = new Set()
  /** @type {Set<NodeJS.Timeout>} */
  const timerRegistry = new Set()
  let closed = false

  const server = new Server(
    {
      hostKeys: [privateKeyPem],
      banner,
      keepaliveInterval: 0,
    },
    incoming => {
      clients.add(incoming)
      if (incoming._sock) sockets.add(incoming._sock)
      // Abrupt client disconnects are normal in tests; never crash the suite.
      incoming.on('error', () => {})
      incoming.on('close', () => {
        clients.delete(incoming)
        if (incoming._sock) sockets.delete(incoming._sock)
      })

      incoming.on('authentication', ctx => {
        if (ctx.method === 'password') {
          if (ctx.username === username && ctx.password === password) {
            incoming.authenticatedUsername = ctx.username
            ctx.accept()
          } else ctx.reject(['password', 'publickey'])
          return
        }
        if (ctx.method === 'publickey') {
          // Probe and signature phases both accept: any key is allowed.
          incoming.authenticatedUsername = ctx.username
          ctx.accept()
          return
        }
        ctx.reject(['password', 'publickey'])
      })

      incoming.on('ready', () => {
        incoming.on('session', accept => {
          let session
          try {
            session = accept()
          } catch {
            return
          }
          session.on('exec', (acceptExec, rejectExec, info) => {
            const command = String(info?.command ?? '')
            commands.push(command)
            let stream
            try {
              stream = acceptExec()
            } catch {
              rejectExec?.()
              return
            }
            let abort = () => {}
            aborters.add(abort)
            stream.once('close', () => abort())
            stream.once('end', () => abort())
            const write = (text, channel) => {
              try {
                if (channel === 'err') stream.stderr.write(text)
                else stream.write(text)
              } catch {
                // The client may already have closed the channel.
              }
            }
            runShell({
              rootDir,
              username: incoming.authenticatedUsername || username,
              command,
              write,
              onAbort: fn => {
                const previous = abort
                abort = () => {
                  previous()
                  fn()
                }
              },
            })
              .then(result => {
                const code = result.code === null ? 1 : result.code
                try {
                  stream.exit(code)
                  stream.end()
                } catch {
                  // ignore
                }
              })
              .catch(() => {
                try {
                  stream.exit(1)
                  stream.end()
                } catch {
                  // ignore
                }
              })
              .finally(() => {
                aborters.delete(abort)
              })
          })
          session.on('sftp', acceptSftp => {
            let sftp
            try {
              sftp = acceptSftp()
            } catch {
              return
            }
            attachSftp(sftp, createVirtualFs(rootDir))
          })
          // Pre-real-session requests a client may send; accepting them keeps
          // the mock friendly to clients that negotiate env/pty/keepalive.
          session.on('env', acceptEnv => acceptEnv?.())
          session.on('pty', acceptPty => acceptPty?.())
          session.on('window-change', acceptChange => acceptChange?.())
        })
      })
    },
  )

  server.on('error', () => {})

  await new Promise((resolve, reject) => {
    const onError = error => {
      server.removeListener('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(typeof options.port === 'number' ? options.port : 0, '127.0.0.1')
  })

  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0

  return {
    host: '127.0.0.1',
    port,
    rootDir,
    username,
    password,
    privateKeyPem,
    publicKeyPem,
    fingerprint,
    banner,
    commands,
    getCommandCount: () => commands.length,
    async close() {
      if (closed) return
      closed = true
      for (const timer of timerRegistry) clearTimeout(timer)
      timerRegistry.clear()
      for (const abort of [...aborters]) {
        try {
          abort()
        } catch {
          // ignore
        }
      }
      aborters.clear()
      for (const client of clients) {
        try {
          client.end()
        } catch {
          // ignore
        }
      }
      for (const socket of sockets) {
        try {
          socket.destroy()
        } catch {
          // ignore
        }
      }
      clients.clear()
      sockets.clear()
      await new Promise(resolve => {
        try {
          server.close(() => resolve())
        } catch {
          resolve()
        }
      })
      if (createdRoot) await createdRoot.cleanup()
    },
  }
}

export { attachSftp, createVirtualFs, runShell, splitChain, tokenize, modeText, attrsFromStat }
