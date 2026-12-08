/**
 * Remote filesystem operations over SFTP.
 *
 * Every method resolves relative paths against the session working directory,
 * expands `~` with the session home, maps SFTP status codes to stable plugin
 * error codes, and bounds large or recursive work. Routes and the agent tool
 * share this class.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { SshError, clampInt, errorText } from './util.js'
import {
  basenameRemote,
  compareRemoteEntries,
  dirnameRemote,
  isBinaryBuffer,
  joinRemote,
  matchesGlob,
  modeString,
  normalizeRemotePath,
  parseMode,
  typeFromMode,
} from './paths.js'

const READ_CHUNK = 64 * 1024
const WRITE_CHUNK = 64 * 1024
const DEFAULT_MAX_READ = 1024 * 1024
const MAX_EDIT_BYTES = 16 * 1024 * 1024
const MAX_COPY_BYTES = 256 * 1024 * 1024
const SEARCH_MAX_ENTRIES = 20000
const SEARCH_MAX_DEPTH = 8
const SEARCH_MAX_FILE_BYTES = 1024 * 1024
const SEARCH_MAX_RESULTS = 500

/** Map an SFTP status error to a stable SshError. */
export function mapSftpError(error, action = 'sftp') {
  if (error instanceof SshError) return error
  const code = error?.code
  const message = error instanceof Error ? error.message : String(error ?? '')
  const made = value => new SshError(value.code, value.message, { status: value.status ?? 502 })
  switch (code) {
    case 2:
    case 'ENOENT':
      return made({ code: 'not-found', message: '远程路径不存在', status: 404 })
    case 3:
    case 'EACCES':
    case 'EPERM':
      return made({ code: 'permission-denied', message: '没有权限访问该远程路径', status: 403 })
    case 4:
    case 'FAILURE':
      return made({ code: 'sftp-failure', message: `远程操作失败（${action}）${message ? `：${message}` : ''}`, status: 502 })
    case 8:
    case 'EEXIST':
      return made({ code: 'already-exists', message: '目标已存在', status: 409 })
    default:
      if (typeof message === 'string' && /no such file/i.test(message)) {
        return made({ code: 'not-found', message: '远程路径不存在', status: 404 })
      }
      if (typeof message === 'string' && /permission denied/i.test(message)) {
        return made({ code: 'permission-denied', message: '没有权限访问该远程路径', status: 403 })
      }
      return made({ code: 'sftp-error', message: `远程操作失败（${action}）${message ? `：${message}` : ''}`, status: 502 })
  }
}

/** Promisified simple SFTP call (`cb(error, result)`). */
function call(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    let settled = false
    try {
      sftp[method](...args, (error, result) => {
        if (settled) return
        settled = true
        if (error) reject(mapSftpError(error, method))
        else resolve(result)
      })
    } catch (error) {
      if (!settled) reject(mapSftpError(error, method))
    }
  })
}

/** SFTP read one chunk: resolves `{ bytesRead, buffer }`. */
function readChunk(sftp, handle, length, position) {
  const buffer = Buffer.alloc(length)
  return new Promise((resolve, reject) => {
    sftp.read(handle, buffer, 0, length, position, (error, bytesRead) => {
      if (error) reject(mapSftpError(error, 'read'))
      else resolve({ bytesRead, buffer: buffer.subarray(0, bytesRead) })
    })
  })
}

/** SFTP write one chunk until the whole buffer is written. */
async function writeChunk(sftp, handle, buffer, position) {
  let offset = 0
  while (offset < buffer.length) {
    const length = Math.min(WRITE_CHUNK, buffer.length - offset)
    const slice = buffer.subarray(offset, offset + length)
    const written = await new Promise((resolve, reject) => {
      sftp.write(handle, slice, 0, slice.length, position + offset, (error, bytesWritten) => {
        if (error) reject(mapSftpError(error, 'write'))
        else resolve(bytesWritten)
      })
    })
    if (!written) throw new SshError('sftp-write-failed', '远程写入未完成', { status: 502 })
    offset += written
  }
}

/** Map a raw SFTP attrs object to the public stat shape. */
function statFromAttrs(name, target, attrs) {
  const type = typeFromMode(attrs?.mode)
  const stat = {
    name,
    path: target,
    type,
    size: typeof attrs?.size === 'number' ? attrs.size : 0,
    mtime: typeof attrs?.mtime === 'number' ? attrs.mtime * 1000 : null,
    mode: typeof attrs?.mode === 'number' ? modeString(attrs.mode) : '',
    modeBits: typeof attrs?.mode === 'number' ? attrs.mode & 0o7777 : null,
    uid: attrs?.uid ?? null,
    gid: attrs?.gid ?? null,
  }
  return stat
}

export class RemoteFs {
  /**
   * @param {{ manager: import('./ssh-manager.js').SshManager, store: import('./config-store.js').ConfigStore, logger?: any }} options
   */
  constructor(options = {}) {
    this.manager = options.manager
    this.store = options.store
    this.logger = options.logger ?? {}
  }

  /** One settings snapshot for the current operation. */
  get settings() {
    return this.store.settings()
  }

  /** Resolve a remote path against the session cwd / home. */
  resolve(session, remotePath) {
    const raw = typeof remotePath === 'string' ? remotePath.trim() : ''
    if (raw === '' || raw === '.') {
      const cwd = session?.cwd || session?.home || '/'
      return normalizeRemotePath(cwd, '/')
    }
    if (raw === '~') return session?.home || '/'
    if (raw.startsWith('~/')) return joinRemote(session?.home || '/', raw.slice(2))
    return normalizeRemotePath(raw, session?.cwd || session?.home || '/')
  }

  /** Resolve a path for a host id without opening SFTP when a session exists. */
  async resolveFor(hostId, remotePath) {
    const session = await this.manager.ensure(hostId)
    return { session, path: this.resolve(session, remotePath) }
  }

  /** Ensure a directory (recursively) exists on the remote host. */
  async ensureDir(sftp, target) {
    const normalized = normalizeRemotePath(target, '/')
    if (normalized === '/') return
    const parent = dirnameRemote(normalized)
    if (parent && parent !== normalized) await this.ensureDir(sftp, parent)
    try {
      const attrs = await call(sftp, 'stat', normalized)
      if (typeFromMode(attrs.mode) !== 'directory') {
        throw new SshError('not-a-directory', `远程路径不是目录：${normalized}`, { status: 409 })
      }
      return
    } catch (error) {
      if (error instanceof SshError && error.code !== 'not-found') throw error
    }
    try {
      await call(sftp, 'mkdir', normalized)
    } catch (error) {
      // A concurrent mkdir may have won the race; verify before failing.
      const mapped = error instanceof SshError ? error : mapSftpError(error, 'mkdir')
      if (mapped.code === 'already-exists' || mapped.code === 'sftp-error') {
        try {
          const attrs = await call(sftp, 'stat', normalized)
          if (typeFromMode(attrs.mode) === 'directory') return
        } catch {
          // fall through to the original error
        }
      }
      throw mapped
    }
  }

  /** List a remote directory. */
  async list(hostId, remotePath) {
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      const attrs = await call(sftp, 'stat', target)
      if (typeFromMode(attrs.mode) !== 'directory') {
        throw new SshError('not-a-directory', `远程路径不是目录：${target}`, { status: 409 })
      }
      const raw = await call(sftp, 'readdir', target)
      const limit = clampInt(this.settings.maxListEntries, 5000, 10, 50000)
      const entries = []
      for (const item of raw) {
        const name = String(item.filename)
        if (name === '.' || name === '..') continue
        const entryPath = target === '/' ? `/${name}` : `${target}/${name}`
        const type = typeFromMode(item.attrs?.mode)
        const entry = {
          name,
          path: entryPath,
          type,
          size: typeof item.attrs?.size === 'number' ? item.attrs.size : 0,
          mtime: typeof item.attrs?.mtime === 'number' ? item.attrs.mtime * 1000 : null,
          mode: typeof item.attrs?.mode === 'number' ? modeString(item.attrs.mode) : '',
          uid: item.attrs?.uid ?? null,
          gid: item.attrs?.gid ?? null,
          readable: true,
        }
        if (type === 'symlink') {
          try {
            const linkTarget = await call(sftp, 'readlink', entryPath)
            entry.target = String(linkTarget)
          } catch {
            // not every server reports link targets
          }
        }
        entries.push(entry)
      }
      entries.sort(compareRemoteEntries)
      const truncated = entries.length > limit
      return {
        path: target,
        parent: target === '/' ? null : dirnameRemote(target),
        entries: truncated ? entries.slice(0, limit) : entries,
        truncated,
        total: entries.length,
      }
    })
  }

  /** Stat one remote path. */
  async stat(hostId, remotePath) {
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      let attrs
      try {
        attrs = await call(sftp, 'lstat', target)
      } catch (error) {
        if (error instanceof SshError && error.code === 'not-found') {
          attrs = await call(sftp, 'stat', target)
        } else {
          throw error
        }
      }
      const stat = statFromAttrs(basenameRemote(target), target, attrs)
      if (stat.type === 'symlink') {
        try {
          stat.target = String(await call(sftp, 'readlink', target))
        } catch {
          // ignore
        }
      }
      return stat
    })
  }

  /** Read a file window. */
  async readFile(hostId, remotePath, options = {}) {
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      const attrs = await call(sftp, 'stat', target)
      if (typeFromMode(attrs.mode) === 'directory') {
        throw new SshError('is-directory', '目标是一个目录，不能按文件读取', { status: 409 })
      }
      const size = typeof attrs.size === 'number' ? attrs.size : 0
      const settings = this.settings
      const maxBytes = clampInt(options.maxBytes, settings.maxReadBytes, 1024, 64 * 1024 * 1024)
      const offset = clampInt(options.offset, 0, 0, Math.max(0, size))
      const requested = options.encoding === 'base64' || options.encoding === 'utf8' ? options.encoding : 'auto'
      const handle = await call(sftp, 'open', target, 'r')
      let buffer
      try {
        const chunks = []
        let position = offset
        let total = 0
        const window = Math.min(maxBytes, Math.max(0, size - offset))
        while (total < window) {
          const want = Math.min(READ_CHUNK, window - total)
          const chunk = await readChunk(sftp, handle, want, position)
          if (!chunk.bytesRead) break
          chunks.push(chunk.buffer)
          total += chunk.bytesRead
          position += chunk.bytesRead
          if (chunk.bytesRead < want) break
        }
        buffer = Buffer.concat(chunks)
      } finally {
        await call(sftp, 'close', handle).catch(() => {})
      }
      const truncated = offset + buffer.length < size
      const binary = isBinaryBuffer(buffer)
      const encoding = requested === 'auto' ? (binary ? 'base64' : 'utf8') : requested
      const content = encoding === 'base64' ? buffer.toString('base64') : buffer.toString('utf8')
      return {
        path: target,
        content,
        encoding,
        size,
        bytes: buffer.length,
        offset,
        nextOffset: offset + buffer.length,
        eof: !truncated,
        mtime: typeof attrs.mtime === 'number' ? attrs.mtime * 1000 : null,
        mode: typeof attrs.mode === 'number' ? modeString(attrs.mode) : '',
        binary,
        truncated,
      }
    })
  }

  /** Write a whole file (creating parents when asked). */
  async writeFile(hostId, remotePath, options = {}) {
    const content = typeof options.content === 'string' ? options.content : ''
    const encoding = options.encoding === 'base64' ? 'base64' : 'utf8'
    const data = Buffer.from(content, encoding)
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      const parent = dirnameRemote(target)
      if (options.createParents === true) await this.ensureDir(sftp, parent)
      if (typeof options.expectedMtime === 'number' && Number.isFinite(options.expectedMtime)) {
        try {
          const current = await call(sftp, 'stat', target)
          const mtime = typeof current.mtime === 'number' ? current.mtime * 1000 : null
          if (mtime !== null && Math.abs(mtime - options.expectedMtime) > 1500) {
            throw new SshError('file-changed', '文件已被其他程序修改，请重新载入后再保存', { status: 409 })
          }
        } catch (error) {
          if (error instanceof SshError && error.code !== 'not-found') throw error
        }
      }
      const handle = await call(sftp, 'open', target, 'w')
      try {
        await writeChunk(sftp, handle, data, 0)
      } finally {
        await call(sftp, 'close', handle).catch(() => {})
      }
      const attrs = await call(sftp, 'stat', target).catch(() => null)
      return {
        path: target,
        size: data.length,
        mtime: typeof attrs?.mtime === 'number' ? attrs.mtime * 1000 : Date.now(),
        mode: typeof attrs?.mode === 'number' ? modeString(attrs.mode) : '',
      }
    })
  }

  /** Append to a file. */
  async appendFile(hostId, remotePath, options = {}) {
    const encoding = options.encoding === 'base64' ? 'base64' : 'utf8'
    const data = Buffer.from(typeof options.content === 'string' ? options.content : '', encoding)
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      if (options.createParents === true) await this.ensureDir(sftp, dirnameRemote(target))
      const handle = await call(sftp, 'open', target, 'a')
      let size = 0
      try {
        if (data.length > 0) await writeChunk(sftp, handle, data, 0)
        const attrs = await call(sftp, 'fstat', handle).catch(() => null)
        size = typeof attrs?.size === 'number' ? attrs.size : data.length
      } finally {
        await call(sftp, 'close', handle).catch(() => {})
      }
      return { path: target, appended: data.length, size }
    })
  }

  /** Replace text inside a UTF-8 file. */
  async edit(hostId, remotePath, options = {}) {
    const oldText = typeof options.oldText === 'string' ? options.oldText : ''
    const newText = typeof options.newText === 'string' ? options.newText : ''
    if (oldText === '') throw new SshError('missing-old-text', '要替换的原文不能为空', { status: 400 })
    const replaceAll = options.replaceAll === true
    const read = await this.readFile(hostId, remotePath, { encoding: 'utf8', maxBytes: MAX_EDIT_BYTES })
    if (read.binary) throw new SshError('binary-file', '目标文件是二进制文件，不能按文本编辑', { status: 409 })
    if (read.truncated) throw new SshError('file-too-large', '文件过大，无法安全地做文本替换', { status: 413 })
    const occurrences = read.content.split(oldText).length - 1
    if (occurrences === 0) throw new SshError('edit-not-found', '没有找到要替换的原文', { status: 422 })
    if (occurrences > 1 && !replaceAll && options.expectedCount === undefined) {
      throw new SshError('edit-ambiguous', `原文匹配到 ${occurrences} 处，请提供更精确的原文或允许全部替换`, { status: 422 })
    }
    if (typeof options.expectedCount === 'number' && occurrences !== options.expectedCount) {
      throw new SshError('edit-count-mismatch', `原文匹配 ${occurrences} 处，与预期的 ${options.expectedCount} 处不一致`, { status: 422 })
    }
    const next = replaceAll ? read.content.split(oldText).join(newText) : read.content.replace(oldText, newText)
    const written = await this.writeFile(hostId, read.path, { content: next, encoding: 'utf8' })
    return { path: written.path, replacements: replaceAll ? occurrences : 1, size: written.size, mtime: written.mtime }
  }

  /** Create an empty file (fails when it already exists). */
  async createFile(hostId, remotePath, options = {}) {
    const content = typeof options.content === 'string' ? options.content : ''
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      if (options.createParents === true) await this.ensureDir(sftp, dirnameRemote(target))
      let handle
      try {
        handle = await call(sftp, 'open', target, 'wx')
      } catch {
        throw new SshError('already-exists', '文件已存在', { status: 409 })
      }
      await call(sftp, 'close', handle).catch(() => {})
      if (content !== '') {
        const written = await this.writeFile(hostId, target, { content, encoding: options.encoding })
        return { path: target, size: written.size }
      }
      const attrs = await call(sftp, 'stat', target).catch(() => null)
      return { path: target, size: typeof attrs?.size === 'number' ? attrs.size : 0 }
    })
  }

  /** Create a directory. */
  async mkdir(hostId, remotePath, options = {}) {
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      if (options.recursive === true) {
        await this.ensureDir(sftp, target)
        return { path: target }
      }
      try {
        await call(sftp, 'stat', target)
        throw new SshError('already-exists', '目标已存在', { status: 409 })
      } catch (error) {
        if (error instanceof SshError && error.code !== 'not-found') throw error
      }
      try {
        await call(sftp, 'mkdir', target)
      } catch (error) {
        throw mapSftpError(error, 'mkdir')
      }
      return { path: target }
    })
  }

  /** Delete a file or directory. */
  async remove(hostId, remotePath, options = {}) {
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      if (target === '/' || target === session.home) {
        throw new SshError('refuse-dangerous', '拒绝对根目录或用户主目录执行删除', { status: 403 })
      }
      const type = await this.#removeWith(sftp, session, target, options.recursive === true)
      return { path: target, type }
    })
  }

  /** Recursive delete inside one SFTP session. */
  async #removeWith(sftp, session, target, recursive) {
    const attrs = await call(sftp, 'lstat', target).catch(error => {
      throw mapSftpError(error, 'lstat')
    })
    const type = typeFromMode(attrs.mode)
    if (type !== 'directory') {
      await call(sftp, 'unlink', target)
      return type
    }
    const children = await call(sftp, 'readdir', target)
    const visible = children.filter(item => item.filename !== '.' && item.filename !== '..')
    if (visible.length > 0 && !recursive) {
      throw new SshError('not-empty', '目录不是空的，需要递归删除', { status: 409 })
    }
    for (const child of visible) {
      const childPath = target === '/' ? `/${child.filename}` : `${target}/${child.filename}`
      const childTarget = normalizeRemotePath(childPath, '/')
      if (childTarget === '/' || childTarget === session.home) continue
      await this.#removeWith(sftp, session, childTarget, true)
    }
    await call(sftp, 'rmdir', target)
    return 'directory'
  }

  /** Rename or move a remote path. */
  async move(hostId, from, to, options = {}) {
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const source = this.resolve(session, from)
      const target = this.resolve(session, to)
      if (options.overwrite !== true) {
        try {
          await call(sftp, 'stat', target)
          throw new SshError('target-exists', '目标路径已存在', { status: 409 })
        } catch (error) {
          if (error instanceof SshError && error.code !== 'not-found') throw error
        }
      }
      try {
        await call(sftp, 'rename', source, target)
      } catch (error) {
        throw mapSftpError(error, 'rename')
      }
      return { from: source, to: target }
    })
  }

  /** Copy a remote file. */
  async copy(hostId, from, to, options = {}) {
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const source = this.resolve(session, from)
      const target = this.resolve(session, to)
      const attrs = await call(sftp, 'stat', source)
      if (typeFromMode(attrs.mode) !== 'file') throw new SshError('not-a-file', '只能复制文件', { status: 409 })
      const size = typeof attrs.size === 'number' ? attrs.size : 0
      if (size > MAX_COPY_BYTES) throw new SshError('file-too-large', '文件过大，无法复制', { status: 413 })
      if (options.overwrite !== true) {
        try {
          await call(sftp, 'stat', target)
          throw new SshError('target-exists', '目标路径已存在', { status: 409 })
        } catch (error) {
          if (error instanceof SshError && error.code !== 'not-found') throw error
        }
      }
      if (options.createParents === true) await this.ensureDir(sftp, dirnameRemote(target))
      const sourceHandle = await call(sftp, 'open', source, 'r')
      const targetHandle = await call(sftp, 'open', target, 'w')
      try {
        let position = 0
        while (position < size) {
          const chunk = await readChunk(sftp, sourceHandle, Math.min(READ_CHUNK, size - position), position)
          if (!chunk.bytesRead) break
          await writeChunk(sftp, targetHandle, chunk.buffer, position)
          position += chunk.bytesRead
        }
      } finally {
        await call(sftp, 'close', sourceHandle).catch(() => {})
        await call(sftp, 'close', targetHandle).catch(() => {})
      }
      return { from: source, to: target, size }
    })
  }

  /** Change POSIX permissions. */
  async chmod(hostId, remotePath, mode) {
    const bits = parseMode(mode)
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      await call(sftp, 'chmod', target, bits)
      return { path: target, mode: modeString(bits) }
    })
  }

  /**
   * Search by name glob or literal content under a directory.
   * @returns {Promise<{ results: any[], truncated: boolean, scanned: number }>}
   */
  async search(hostId, remotePath, options = {}) {
    const pattern = typeof options.pattern === 'string' ? options.pattern : ''
    if (pattern === '') throw new SshError('missing-pattern', '搜索内容不能为空', { status: 400 })
    const kind = options.kind === 'content' ? 'content' : 'name'
    const maxResults = clampInt(options.maxResults, 200, 1, SEARCH_MAX_RESULTS)
    const nocase = options.nocase !== false
    const namePattern = pattern.includes('*') || pattern.includes('?') || pattern.includes('[')
    const contentNeedle = nocase ? pattern.toLowerCase() : pattern
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const root = this.resolve(session, remotePath)
      const results = []
      let scanned = 0
      let truncated = false
      const queue = [{ path: root, depth: 0 }]
      while (queue.length > 0) {
        if (results.length >= maxResults || scanned >= SEARCH_MAX_ENTRIES) {
          truncated = true
          break
        }
        const current = queue.shift()
        let entries
        try {
          entries = await call(sftp, 'readdir', current.path)
        } catch {
          continue
        }
        entries.sort((left, right) => String(left.filename).localeCompare(String(right.filename)))
        for (const item of entries) {
          const name = String(item.filename)
          if (name === '.' || name === '..') continue
          scanned += 1
          if (scanned > SEARCH_MAX_ENTRIES) {
            truncated = true
            break
          }
          const entryPath = current.path === '/' ? `/${name}` : `${current.path}/${name}`
          const type = typeFromMode(item.attrs?.mode)
          if (kind === 'name') {
            const haystack = nocase ? name.toLowerCase() : name
            const hit = namePattern ? matchesGlob(name, pattern, { nocase }) : haystack.includes(nocase ? pattern.toLowerCase() : pattern)
            if (hit) results.push({ path: entryPath, name, type, size: item.attrs?.size ?? 0 })
          }
          if (type === 'directory') {
            if (current.depth + 1 <= SEARCH_MAX_DEPTH) queue.push({ path: entryPath, depth: current.depth + 1 })
            continue
          }
          if (kind !== 'content' || type !== 'file') continue
          const size = Number(item.attrs?.size ?? 0)
          if (size === 0 || size > SEARCH_MAX_FILE_BYTES) continue
          let textContent = ''
          try {
            const read = await this.readFile(hostId, entryPath, { encoding: 'utf8', maxBytes: SEARCH_MAX_FILE_BYTES })
            if (read.binary) continue
            textContent = read.content
          } catch {
            continue
          }
          const lines = textContent.split(/\r?\n/)
          for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index]
            const haystack = nocase ? line.toLowerCase() : line
            if (haystack.includes(contentNeedle)) {
              results.push({ path: entryPath, name, line: index + 1, excerpt: line.trim().slice(0, 240) })
              if (results.length >= maxResults) break
            }
          }
          if (results.length >= maxResults) {
            truncated = true
            break
          }
        }
      }
      return { results, truncated, scanned, root }
    })
  }

  /** Download a remote file to a local absolute path. */
  async download(hostId, remotePath, localPath) {
    const destination = String(localPath ?? '').trim()
    if (destination === '') throw new SshError('missing-local-path', '请提供本地保存路径', { status: 400 })
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      const attrs = await call(sftp, 'stat', target)
      if (typeFromMode(attrs.mode) === 'directory') throw new SshError('is-directory', '不能下载目录', { status: 409 })
      await fsp.mkdir(fsPathDirname(destination), { recursive: true })
      const stream = sftp.createReadStream(target)
      await pipeline(stream, fs.createWriteStream(destination))
      const stat = await fsp.stat(destination)
      return { path: target, localPath: destination, size: stat.size }
    })
  }

  /** Upload a local file to a remote path. */
  async upload(hostId, localPath, remotePath) {
    const source = String(localPath ?? '').trim()
    if (source === '') throw new SshError('missing-local-path', '请提供本地文件路径', { status: 400 })
    let stat
    try {
      stat = await fsp.stat(source)
    } catch (error) {
      throw new SshError('local-file-not-found', `本地文件不存在：${errorText(error)}`, { status: 404 })
    }
    if (!stat.isFile()) throw new SshError('not-a-file', '本地路径不是文件', { status: 409 })
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      await this.ensureDir(sftp, dirnameRemote(target))
      const stream = sftp.createWriteStream(target)
      await pipeline(fs.createReadStream(source), stream)
      const attrs = await call(sftp, 'stat', target).catch(() => null)
      return {
        localPath: source,
        path: target,
        size: typeof attrs?.size === 'number' ? attrs.size : stat.size,
        mtime: typeof attrs?.mtime === 'number' ? attrs.mtime * 1000 : Date.now(),
      }
    })
  }

  /** Open a remote file as a Node readable stream (used by the download route). */
  async openReadStream(hostId, remotePath) {
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      const attrs = await call(sftp, 'stat', target)
      if (typeFromMode(attrs.mode) === 'directory') throw new SshError('is-directory', '不能下载目录', { status: 409 })
      const stream = sftp.createReadStream(target)
      return {
        stream,
        size: typeof attrs.size === 'number' ? attrs.size : null,
        mtime: typeof attrs.mtime === 'number' ? attrs.mtime * 1000 : null,
        path: target,
        name: basenameRemote(target),
      }
    })
  }

  /** Write raw bytes uploaded by the browser to a remote file. */
  async writeBytes(hostId, remotePath, buffer) {
    return this.manager.withSftp(hostId, async (sftp, session) => {
      const target = this.resolve(session, remotePath)
      await this.ensureDir(sftp, dirnameRemote(target))
      const handle = await call(sftp, 'open', target, 'w')
      try {
        await writeChunk(sftp, handle, buffer, 0)
      } finally {
        await call(sftp, 'close', handle).catch(() => {})
      }
      const attrs = await call(sftp, 'stat', target).catch(() => null)
      return {
        path: target,
        size: buffer.length,
        mtime: typeof attrs?.mtime === 'number' ? attrs.mtime * 1000 : Date.now(),
      }
    })
  }
}

/** Local path dirname (avoids a second path import name clash). */
function fsPathDirname(value) {
  const normalized = String(value).replace(/[/\\]+$/u, '')
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  return index <= 0 ? '.' : normalized.slice(0, index)
}
