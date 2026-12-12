import { sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { removeRunDir } from './run-dirs.mjs'

const tmpRoot = fileURLToPath(new URL('../.tmp/', import.meta.url))

// Removes this run's browser temp directory (created in playwright.config.ts).
export default async function globalTeardown() {
  const directory = process.env.TMPDIR
  if (directory && (directory + sep).startsWith(tmpRoot)) {
    await removeRunDir(directory)
  }
}
