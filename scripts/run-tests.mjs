// Cross-platform test entry: Node's test runner does not accept a directory on
// every supported Node 22 minor, so resolve the test files explicitly.
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const testsDirectory = fileURLToPath(new URL('../tests/', import.meta.url))
const files = readdirSync(testsDirectory)
  .filter(name => name.endsWith('.test.mjs'))
  .sort()
  .map(name => path.join(testsDirectory, name))

if (files.length === 0) {
  console.error(`no test files found in ${testsDirectory}`)
  process.exit(1)
}

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' })
process.exit(result.status ?? 1)
