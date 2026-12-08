/**
 * Client-half contract test.
 *
 * Loads client.js exactly the way the DSH web VM does — a classic script that
 * calls `window.__ModuleLoader__.load({ id, factory(require) })` — then applies
 * the returned module object to a fake Cordis context and checks the module id,
 * the two slot registrations, the zh/en dictionaries and their key parity.
 *
 * The file is only read, never modified.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientPath = path.join(here, '..', 'client.js')
const clientSource = fs.existsSync(clientPath) ? fs.readFileSync(clientPath, 'utf8') : null
const skip = clientSource === null ? 'client.js is not present in this checkout' : false

/** Minimal React stub: the factory only needs to define components, not render them. */
function makeReactStub() {
  return {
    Fragment: 'Fragment',
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: factory => factory(),
    useRef: value => ({ current: value }),
    useCallback: callback => callback,
  }
}

/** Execute client.js in a VM with the loader stub and return the captured module. */
function loadClientModule() {
  if (clientSource === null) throw new Error(skip || 'client.js missing')
  let captured = null
  const window = {
    __ModuleLoader__: {
      load(config) {
        captured = config
      },
    },
    location: { reload() {} },
    addEventListener() {},
    removeEventListener() {},
  }
  const sandbox = {
    window,
    document: {
      createElement: () => ({ style: {}, appendChild() {}, removeChild() {}, setAttribute() {} }),
      addEventListener() {},
      removeEventListener() {},
      body: { appendChild() {}, removeChild() {} },
    },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
    URL,
    URLSearchParams,
    AbortController,
    TextEncoder,
    TextDecoder,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(clientSource, sandbox, { filename: 'client.js' })

  assert.ok(captured, 'client.js did not call window.__ModuleLoader__.load')
  const moduleObject = captured.factory(id => {
    assert.equal(id, 'react', `client.js required an unexpected module: ${id}`)
    return makeReactStub()
  })
  assert.equal(typeof moduleObject, 'object')
  return { captured, moduleObject }
}

/** Apply the client module to a fake ctx and record what it registers. */
function applyToFakeContext(moduleObject) {
  const effects = []
  const localeRegistrations = []
  const slotRegistrations = []
  const injections = {}
  const ctx = {
    effect(factory, label) {
      // Cordis runs an effect factory immediately and keeps its disposer.
      const disposer = factory()
      effects.push({ factory, label, disposer })
      return () => {}
    },
    logger: { info() {}, warn() {}, error() {} },
    locale: {
      register(namespace, dictionaries) {
        localeRegistrations.push({ namespace, dictionaries })
        return () => {}
      },
      bind(namespace) {
        return key => `t:${namespace}:${key}`
      },
    },
    slots: {
      inject(name, factory) {
        injections[name] = factory
        return () => {}
      },
      register(definition, component) {
        slotRegistrations.push({ definition, component })
        return () => {}
      },
    },
  }
  moduleObject.apply(ctx)
  return { effects, localeRegistrations, slotRegistrations, injections }
}

test('client.js registers the dsh-ssh-server module id', { skip }, () => {
  const { captured, moduleObject } = loadClientModule()
  assert.equal(captured.id, 'dsh-ssh-server')
  assert.equal(typeof captured.factory, 'function')
  assert.deepEqual(Array.from(moduleObject.inject), ['slots', 'locale'])
  assert.equal(typeof moduleObject.apply, 'function')
})

test('client.js registers one effect, the zh/en dictionaries and both slots', { skip }, () => {
  const { moduleObject } = loadClientModule()
  const { effects, localeRegistrations, slotRegistrations, injections } = applyToFakeContext(moduleObject)

  assert.equal(effects.length, 1, 'expected exactly one ctx.effect (dictionary registration)')
  assert.equal(typeof effects[0].disposer, 'function')

  assert.equal(localeRegistrations.length, 1)
  assert.equal(localeRegistrations[0].namespace, 'sshServer')
  const dictionaries = localeRegistrations[0].dictionaries
  assert.equal(typeof dictionaries.zh, 'object')
  assert.equal(typeof dictionaries.en, 'object')

  assert.deepEqual(Object.keys(injections).sort(), ['main', 'sidebar.panellist'])
  injections.main()
  injections['sidebar.panellist']()
  assert.equal(slotRegistrations.length, 2)
})

test('client.js main slot registration matches the contract', { skip }, () => {
  const { moduleObject } = loadClientModule()
  const { slotRegistrations, injections } = applyToFakeContext(moduleObject)
  injections.main()
  const registration = slotRegistrations.find(entry => entry.definition.name === 'main')
  assert.ok(registration, 'main slot was not registered')
  assert.equal(registration.definition.key, 'ssh-server')
  assert.equal(registration.definition.locale, 'sshServer')
  assert.equal(typeof registration.component, 'function')
})

test('client.js sidebar.panellist slot registration matches the contract', { skip }, () => {
  const { moduleObject } = loadClientModule()
  const { slotRegistrations, injections } = applyToFakeContext(moduleObject)
  injections['sidebar.panellist']()
  const registration = slotRegistrations.find(entry => entry.definition.name === 'sidebar.panellist')
  assert.ok(registration, 'sidebar.panellist slot was not registered')
  assert.equal(registration.definition.id, 'ssh-server')
  assert.equal(registration.definition.order, 40)
  assert.equal(registration.definition.locale, 'sshServer')
  assert.equal(typeof registration.definition.label, 'function')
  assert.equal(registration.definition.label(), 't:sshServer:sidebar.label')
  assert.equal(typeof registration.component, 'function')
})

test('client.js zh and en dictionaries have identical, mirrored key sets', { skip }, () => {
  const { moduleObject } = loadClientModule()
  const { localeRegistrations } = applyToFakeContext(moduleObject)
  const { zh, en } = localeRegistrations[0].dictionaries
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  assert.ok(zhKeys.length > 50, `expected a sizeable dictionary, got ${zhKeys.length} keys`)
  assert.deepEqual(enKeys, zhKeys, 'English dictionary does not mirror every Chinese key')
  assert.ok(zhKeys.includes('sidebar.label'))
  assert.ok(zhKeys.includes('app.title'))
  for (const key of zhKeys) {
    assert.equal(typeof zh[key], 'string', `zh[${key}] is not a string`)
    assert.equal(typeof en[key], 'string', `en[${key}] is not a string`)
    assert.ok(en[key].length > 0, `en[${key}] is empty`)
    assert.ok(zh[key].length > 0, `zh[${key}] is empty`)
  }
  assert.notEqual(zh['sidebar.label'], en['sidebar.label'])
})
