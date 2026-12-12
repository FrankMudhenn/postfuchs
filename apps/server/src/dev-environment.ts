import { existsSync, readFileSync } from 'node:fs'
import { loadEnvFile } from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

// Always use the development folders, even when the shell points to a production installation.
const devOnlyVariables = [
  'NODE_ENV',
  'POSTFUCHS_SCAN_DIR',
  'POSTFUCHS_SCAN_PRIVATE_DIR',
  'POSTFUCHS_SCAN_LEGACY_DIR',
  'POSTFUCHS_ARCHIVE_DIR',
  'POSTFUCHS_DATA_DIR',
] as const

export function loadDevelopmentEnvironment(includeAnalysisKey: boolean) {
  for (const name of devOnlyVariables) delete process.env[name]

  try {
    if (includeAnalysisKey && process.env.ANTHROPIC_API_KEY === undefined) {
      const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url))
      if (existsSync(rootEnv)) {
        const key = parseEnv(readFileSync(rootEnv, 'utf8')).ANTHROPIC_API_KEY
        if (key !== undefined) process.env.ANTHROPIC_API_KEY = key
      }
    }
    loadEnvFile(fileURLToPath(new URL('../.env.development', import.meta.url)))
  } catch {
    throw new Error(
      'Die Umgebungsdateien für die Entwicklung konnten nicht geladen werden.',
    )
  }
}
