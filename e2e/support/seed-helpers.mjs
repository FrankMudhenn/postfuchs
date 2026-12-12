import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const seedViews = Object.freeze(['chromium', 'firefox', 'mobile'])

export function fixturePath(name) {
  return fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))
}

export function normalizeSeedName(name) {
  return name
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
}

export function archivedFixturePath(directory) {
  return `${directory}/original.pdf`
}

/** Copies the invented PDF and its first page, returning the relative PDF path. */
export function writeArchivedFixture(
  archiveDir,
  directory,
  fixture = 'erfundene-musterrechnung',
) {
  const originalPath = archivedFixturePath(directory)
  const pages = join(archiveDir, directory, 'seiten')
  mkdirSync(pages, { recursive: true })
  copyFileSync(fixturePath(`${fixture}.pdf`), join(archiveDir, originalPath))
  copyFileSync(
    fixturePath(`${fixture}-seite-001.jpg`),
    join(pages, 'seite-001.jpg'),
  )
  return originalPath
}

/** Seeds with the same PDF use distinct synthetic hashes for distinct letters. */
export function archiveFixtureLetter(archiveDir, month, hashInput, fixture) {
  const sha256 = createHash('sha256').update(hashInput).digest('hex')
  const originalPath = writeArchivedFixture(
    archiveDir,
    `${month}/${sha256}`,
    fixture,
  )
  return { sha256, originalPath }
}
