// Read and verify all local package versions, optionally set them together.
// Deliberately leave test expectations, changelog, Git and npm untouched.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'

const versionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-dev\.(?:0|[1-9]\d*))?$/u
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const root = read('package.json')
const lock = read('package-lock.json')
const current = root.version
const [requested, ...extra] = process.argv.slice(2)
const version = requested ?? current
assert(
  extra.length === 0 && versionPattern.test(version),
  'Erwartet wird eine Version wie 1.0.0 oder 1.1.0-dev.0.',
)
const files = new Map([
  ['package.json', root],
  ['package-lock.json', lock],
])

function update(record, key, path) {
  assert.equal(
    record[key],
    current,
    `${path} hat eine abweichende Versionsnummer`,
  )
  record[key] = version
}

update(lock, 'version', 'package-lock.json')
for (const name of ['', ...root.workspaces]) {
  const path = name ? `${name}/package.json` : 'package.json'
  const pkg = name ? read(path) : root
  files.set(path, pkg)
  const entry = lock.packages[name]
  assert.equal(entry.name, pkg.name, `Paket fehlt im Lockfile für ${path}`)
  update(pkg, 'version', path)
  update(entry, 'version', 'package-lock.json')
  if (name === 'apps/server' || name === 'apps/web') {
    update(pkg.dependencies, '@postfuchs/shared', path)
    update(entry.dependencies, '@postfuchs/shared', 'package-lock.json')
  }
}

if (requested !== undefined) {
  for (const [path, content] of files)
    writeFileSync(path, JSON.stringify(content, null, 2) + '\n')
}
console.log(version)
