import { mkdirSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

try {
  const defaults = parseEnv(
    readFileSync(new URL('../.env.development', import.meta.url), 'utf8'),
  )
  for (const directory of [
    defaults.POSTFUCHS_SCAN_DIR,
    defaults.POSTFUCHS_SCAN_PRIVATE_DIR,
    // Optional: without it there is no "Altbestand" folder.
    defaults.POSTFUCHS_SCAN_LEGACY_DIR || undefined,
  ]) {
    if (directory !== undefined) mkdirSync(directory, { recursive: true })
  }
} catch {
  console.error(
    'Die Scan-Ordner für die Entwicklung konnten nicht angelegt werden.',
  )
  process.exitCode = 1
}
