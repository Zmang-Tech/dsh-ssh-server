/**
 * Minimal OpenSSH client-configuration parser used by the "从 SSH 配置导入" action.
 * It understands Host blocks with HostName/User/Port/IdentityFile, ignores
 * wildcard aliases, and never executes anything.
 */
import os from 'node:os'
import path from 'node:path'

const MAX_CONFIG_BYTES = 4 * 1024 * 1024

/**
 * @typedef {object} SshConfigEntry
 * @property {string} alias      Host alias as written in the config
 * @property {string} host       HostName (defaults to the alias)
 * @property {string} user       User ('' when absent)
 * @property {number} port       Port (22 when absent)
 * @property {string} identityFile Absolute local path of the IdentityFile ('' when absent)
 */

/** Remove a trailing comment from a value, respecting quotes. */
function stripComment(value) {
  let quote = ''
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (quote) {
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '#' && (index === 0 || /\s/.test(value[index - 1]))) {
      return value.slice(0, index)
    }
  }
  return value
}

/** Expand a leading `~` or `~/` in a local path. */
export function expandHome(value) {
  const raw = String(value ?? '').trim()
  if (raw === '' || raw === '~') return raw === '~' ? os.homedir() : ''
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(os.homedir(), raw.slice(2))
  return raw
}

/** Split a config value into tokens, honouring single/double quotes. */
function splitTokens(value) {
  const tokens = []
  let current = ''
  let quote = ''
  let started = false
  for (const char of value) {
    if (quote) {
      if (char === quote) {
        quote = ''
      } else {
        current += char
      }
      started = true
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started || current !== '') {
        tokens.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
    started = true
  }
  if (started || current !== '') tokens.push(current)
  return tokens
}

/** Parse one `Key value` / `Key=value` line into a keyword and value tokens. */
function parseLine(rawLine) {
  const line = stripComment(rawLine).trim()
  if (line === '') return null
  let keyword = ''
  let rest = ''
  const match = /^([A-Za-z][A-Za-z0-9]*)\s*(?:=\s*|\s+)(.*)$/.exec(line)
  if (match) {
    keyword = match[1].toLowerCase()
    rest = match[2].trim()
  } else {
    keyword = line.toLowerCase()
    rest = ''
  }
  return { keyword, tokens: splitTokens(rest) }
}

/** True for aliases that OpenSSH would treat as patterns. */
export function isWildcardAlias(alias) {
  return /[*?!]/.test(alias)
}

/**
 * Parse OpenSSH client configuration text.
 * @param {string} input
 * @returns {{ entries: SshConfigEntry[], wildcardBlocks: number, ignoredBlocks: string[] }}
 */
export function parseSshConfig(input) {
  const source = typeof input === 'string' ? input : ''
  if (Buffer.byteLength(source, 'utf8') > MAX_CONFIG_BYTES) {
    throw new Error('SSH 配置文件过大')
  }
  /** @type {SshConfigEntry[]} */
  const entries = []
  let wildcardBlocks = 0
  /** @type {string[]} */
  const ignoredBlocks = []
  /** @type {null | { aliases: string[], host: string, user: string, port: number, identityFile: string }} */
  let current = null
  const seen = new Set()

  const flush = () => {
    if (!current) return
    const aliases = current.aliases.filter(alias => alias !== '' && alias !== '*')
    const wildcard = aliases.length === 0 || aliases.some(isWildcardAlias) || current.aliases.includes('*')
    if (wildcard) {
      wildcardBlocks += 1
      if (aliases.length > 0 && aliases.every(isWildcardAlias)) ignoredBlocks.push(aliases.join(' '))
      current = null
      return
    }
    for (const alias of aliases) {
      if (seen.has(alias)) continue
      seen.add(alias)
      entries.push({
        alias,
        host: current.host || alias,
        user: current.user,
        port: current.port,
        identityFile: current.identityFile,
      })
    }
    current = null
  }

  for (const rawLine of source.split(/\r?\n/)) {
    const parsed = parseLine(rawLine)
    if (!parsed) continue
    const { keyword, tokens } = parsed
    if (keyword === 'host') {
      flush()
      current = {
        aliases: tokens.filter(token => token !== ''),
        host: '',
        user: '',
        port: 22,
        identityFile: '',
      }
      continue
    }
    if (!current) continue
    if (keyword === 'hostname') {
      if (tokens[0]) current.host = tokens[0]
    } else if (keyword === 'user') {
      if (tokens[0]) current.user = tokens[0]
    } else if (keyword === 'port') {
      const port = Number.parseInt(tokens[0] ?? '', 10)
      if (Number.isFinite(port) && port > 0 && port <= 65535) current.port = port
    } else if (keyword === 'identityfile') {
      if (tokens[0] && !current.identityFile) current.identityFile = expandHome(tokens[0])
    }
  }
  flush()
  return { entries, wildcardBlocks, ignoredBlocks }
}

/** Read and parse the default `~/.ssh/config`. */
export async function parseSshConfigFile(file) {
  const { readFile } = await import('node:fs/promises')
  const target = String(file ?? '').trim() || path.join(os.homedir(), '.ssh', 'config')
  const content = await readFile(expandHome(target), 'utf8')
  return { file: expandHome(target), ...parseSshConfig(content) }
}

/**
 * First existing default OpenSSH identity file (`~/.ssh/id_ed25519`, `id_rsa`,
 * `id_ecdsa`), or '' when the user has none. Imported hosts use it because
 * OpenSSH would silently fall back to it.
 * @returns {Promise<string>}
 */
export async function findDefaultIdentityFile() {
  const { access } = await import('node:fs/promises')
  const candidates = ['id_ed25519', 'id_rsa', 'id_ecdsa'].map(name => path.join(os.homedir(), '.ssh', name))
  for (const candidate of candidates) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // try the next candidate
    }
  }
  return ''
}

export { MAX_CONFIG_BYTES }
