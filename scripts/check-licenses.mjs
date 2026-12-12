import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// No *-3.0-only: PostFuchs is AGPL-3.0-or-later and must stay so.
const compatibleLicenses = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  '0BSD',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'CC-BY-4.0',
  'Unlicense',
  'Zlib',
  'Python-2.0',
  'MPL-2.0',
  'GPL-2.0-or-later',
  'LGPL-2.1-only',
  'LGPL-2.1-or-later',
  'LGPL-3.0-only',
  'LGPL-3.0-or-later',
  'GPL-3.0-or-later',
  'AGPL-3.0-or-later',
])

// Keys are exact name@version pairs, values document the review.
const exceptions = {
  // The lockfile omits licenses given in the old `licenses` array format.
  // Checked with `npm view <name>@<version> licenses` (2026-11-28): MIT.
  'buildcheck@0.0.7': 'MIT (altes Feld licenses)',
  'cpu-features@0.0.10': 'MIT (altes Feld licenses)',
  'ssh2@1.17.0': 'MIT (altes Feld licenses)',
}

const identifier = /^[\da-zA-Z][\da-zA-Z.-]*$/u
const licenseReference =
  /^(?:DocumentRef-[\da-zA-Z.-]+:)?LicenseRef-[\da-zA-Z.-]+$/u
const expressionKeywords = new Set(['AND', 'OR', 'WITH'])

// Reviewed license exceptions, as "license WITH exception". Any other
// combination needs a manual review first.
const compatibleExceptions = new Set(['Apache-2.0 WITH LLVM-exception'])

function evaluateLicense(license) {
  if (typeof license !== 'string') return undefined
  const tokens = license.match(/[()]|[^\s()]+/gu) ?? []
  let index = 0

  function take(token) {
    if (tokens[index] !== token) return false
    index++
    return true
  }

  function atom() {
    if (take('(')) {
      const value = expression()
      return take(')') ? value : undefined
    }
    const token = tokens[index++]
    if (token === undefined || expressionKeywords.has(token)) return undefined
    if (
      !identifier.test(token.replace(/\+$/u, '')) &&
      !licenseReference.test(token)
    )
      return undefined

    // Deprecated "+" suffix, e.g. GPL-2.0+ means GPL-2.0-or-later.
    const id = token.endsWith('+') ? `${token.slice(0, -1)}-or-later` : token
    if (!take('WITH')) return compatibleLicenses.has(id)

    const exception = tokens[index++]
    if (
      exception === undefined ||
      expressionKeywords.has(exception) ||
      !identifier.test(exception)
    )
      return undefined
    if (!compatibleLicenses.has(id)) return false
    // An unknown exception may add terms: unclear until reviewed.
    return compatibleExceptions.has(`${id} WITH ${exception}`)
      ? true
      : undefined
  }

  function conjunction() {
    let value = atom()
    while (value !== undefined && take('AND')) {
      const next = atom()
      value = next === undefined ? undefined : value && next
    }
    return value
  }

  function expression() {
    let value = conjunction()
    while (value !== undefined && take('OR')) {
      const next = conjunction()
      value = next === undefined ? undefined : value || next
    }
    return value
  }

  const value = expression()
  return index === tokens.length ? value : undefined
}

export function checkLockfile(lock) {
  if (
    lock?.lockfileVersion !== 3 ||
    !lock.packages ||
    typeof lock.packages !== 'object' ||
    Array.isArray(lock.packages)
  )
    throw new Error(
      'Erwartet wird eine package-lock.json mit lockfileVersion 3 und einem packages-Objekt.',
    )

  const rows = []
  const problems = []
  const workspaces = new Set(lock.packages['']?.workspaces ?? [])
  for (const [path, linkOrEntry] of Object.entries(lock.packages)) {
    const segments = path.split('/')
    const offset = segments.lastIndexOf('node_modules', segments.length - 2)
    if (offset === -1 || segments.length < 2) continue
    // Own workspaces are PostFuchs itself. Other links (e.g. file:vendor/a)
    // are third-party code; their license sits on the link target.
    if (linkOrEntry.link === true && workspaces.has(linkOrEntry.resolved))
      continue
    const entry =
      linkOrEntry.link === true
        ? (lock.packages[linkOrEntry.resolved] ?? {})
        : linkOrEntry
    const row = {
      name: segments.slice(offset + 1).join('/'),
      version: entry.version,
      license: entry.license,
      // devOptional packages may still be needed at runtime.
      dev: linkOrEntry.dev === true,
    }
    rows.push(row)

    const compatible = evaluateLicense(row.license)
    if (
      compatible !== true &&
      !(
        row.license === undefined &&
        Object.hasOwn(exceptions, `${row.name}@${row.version}`)
      )
    ) {
      problems.push({
        ...row,
        reason: compatible === undefined ? 'unklar' : 'nicht verträglich',
      })
    }
  }
  return { rows, problems }
}

function licenseLabel(license) {
  if (typeof license === 'string' && license.trim() !== '')
    return license.trim()
  return license == null ? 'fehlt' : 'unklar'
}

function markdownText(value) {
  return String(value)
    .replace(/\s+/gu, ' ')
    .replace(/[\\|`*_<>[\]&]/gu, '\\$&')
}

function printMarkdown(rows, problems) {
  const counts = new Map()
  for (const row of rows) {
    const label = licenseLabel(row.license)
    const count = counts.get(label) ?? { total: 0, dev: 0 }
    count.total++
    if (row.dev) count.dev++
    counts.set(label, count)
  }
  console.log('| Lizenz | Anzahl Pakete | davon nur zum Entwickeln |')
  console.log('| --- | ---: | ---: |')
  const sorted = [...counts].sort(
    ([a, first], [b, second]) =>
      second.total - first.total || a.localeCompare(b, 'de'),
  )
  for (const [label, { total, dev }] of sorted) {
    console.log(`| ${markdownText(label)} | ${total} | ${dev} |`)
  }
  console.log('\n### Problemfälle\n')
  if (problems.length === 0) console.log('Keine.')
  for (const { name, version, license, reason } of problems) {
    console.log(
      `- ${markdownText(name)} ${markdownText(version)}: ${markdownText(licenseLabel(license))} (${reason})`,
    )
  }
}

function main() {
  const lock = JSON.parse(
    readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'),
  )
  const { rows, problems } = checkLockfile(lock)
  if (process.argv.includes('--markdown')) {
    printMarkdown(rows, problems)
  } else if (problems.length === 0) {
    console.log(`${rows.length} Pakete geprüft, alle Lizenzen verträglich`)
  } else {
    for (const { name, version, license, reason } of problems) {
      console.error(`${name} ${version}: ${licenseLabel(license)} (${reason})`)
    }
  }
  if (problems.length > 0) process.exitCode = 1
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  main()
}
