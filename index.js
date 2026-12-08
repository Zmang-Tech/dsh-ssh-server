/**
 * dsh-ssh-server — Host half.
 *
 * Registers five authenticated Fetch routes under /api/ssh-server for the
 * sidebar panel, plus the model-facing `ssh_server` tool. The browser half is
 * `client.js` in the same package.
 *
 * Remote connections are stored in one file inside the plugin installation
 * directory (`config/ssh-hosts.json`), as requested; see lib/config-store.js.
 */
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { ConfigStore } from './lib/config-store.js'
import { SshManager } from './lib/ssh-manager.js'
import { RemoteFs } from './lib/remote-fs.js'
import { createHandlers } from './lib/routes.js'
import { createToolDefinition } from './lib/tools.js'
import { errorText, text } from './lib/util.js'

/** Plugin row name. */
export const name = 'ssh-server'

/** Host services this plugin needs. */
export const inject = ['connection', 'tools']

/** Directory that contains this installed package. */
function resolvePackageDir() {
  try {
    return path.dirname(fileURLToPath(import.meta.url))
  } catch {
    return process.cwd()
  }
}

/** Per-plugin data directory (only used when the package dir is read-only). */
function resolveDataDir(ctx) {
  try {
    const homePath = ctx.get('dshHomePath')
    if (typeof homePath === 'function') {
      const resolved = homePath('ssh-server')
      if (typeof resolved === 'string' && resolved.trim() !== '') return resolved
    }
  } catch {
    // fall through
  }
  return path.join(process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh'), 'ssh-server')
}

/**
 * Register the Host half.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [config]
 */
export async function apply(ctx, config) {
  const logger = {
    info: typeof ctx.logger?.info === 'function' ? ctx.logger.info.bind(ctx.logger) : () => {},
    warn: typeof ctx.logger?.warn === 'function' ? ctx.logger.warn.bind(ctx.logger) : () => {},
    error: typeof ctx.logger?.error === 'function' ? ctx.logger.error.bind(ctx.logger) : () => {},
  }
  const packageDir = resolvePackageDir()
  const store = new ConfigStore({
    packageDir,
    fallbackDir: resolveDataDir(ctx),
    logger,
    configPath: text(config?.configPath),
  })
  try {
    await store.load()
  } catch (error) {
    logger.warn(`[ssh-server] 配置载入失败：${errorText(error)}`)
  }

  const manager = new SshManager({ store, logger })
  const remoteFs = new RemoteFs({ manager, store, logger })
  const handlers = createHandlers({ store, manager, remoteFs, logger })

  // Route paths are a composition-level contract: register them as one effect
  // so a duplicate registration is logged and does not break the plugin.
  ctx.effect(() => {
    const routes = [
      { path: '/api/ssh-server/state', methods: ['GET', 'HEAD'], requestBody: 'buffered', fetch: handlers.state },
      { path: '/api/ssh-server/action', methods: ['POST'], requestBody: 'buffered', fetch: handlers.action },
      { path: '/api/ssh-server/read', methods: ['GET', 'HEAD'], requestBody: 'buffered', fetch: handlers.read },
      { path: '/api/ssh-server/download', methods: ['GET', 'HEAD'], requestBody: 'buffered', fetch: handlers.download },
      { path: '/api/ssh-server/upload', methods: ['POST'], requestBody: 'buffered', fetch: handlers.upload },
    ]
    const disposers = []
    for (const route of routes) {
      try {
        disposers.push(ctx.connection.fetch.register(route))
      } catch (error) {
        logger.warn(`[ssh-server] 无法注册 ${route.path}：${errorText(error)}`)
      }
    }
    logger.info(`[ssh-server] 已注册 ${disposers.length} 条路由，配置文件：${store.configInfo().path}`)
    return () => {
      for (const dispose of disposers) {
        try {
          Promise.resolve(dispose()).catch(() => {})
        } catch {
          // ignore
        }
      }
    }
  }, 'ssh-server: fetch routes')

  ctx.effect(() => () => {
    manager.dispose()
    void store.flush().catch(() => {})
  }, 'ssh-server: transport disposal')

  try {
    ctx.tools.register(createToolDefinition({ store, manager, remoteFs, logger }))
    logger.info('[ssh-server] ssh_server tool 已注册')
  } catch (error) {
    logger.warn(`[ssh-server] 无法注册 ssh_server tool：${errorText(error)}`)
  }

  logger.info(`[ssh-server] host ready (package ${packageDir})`)
}
