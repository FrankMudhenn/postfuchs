import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'

export const testSetupCode = 'postfuchs-test-setup-code-159'

/** With `legacy`, also a scan folder for "Altbestand" (#15). */
export function tempEnvironment({ legacy = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'postfuchs-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))

  const scanDir = join(root, 'scan')
  const scanPrivateDir = join(root, 'scan-privat')
  mkdirSync(scanDir)
  mkdirSync(scanPrivateDir)

  const scanLegacyDir = join(root, 'scan-altbestand')
  if (legacy) mkdirSync(scanLegacyDir)

  return {
    POSTFUCHS_SETUP_CODE: testSetupCode,
    POSTFUCHS_SCAN_DIR: scanDir,
    POSTFUCHS_SCAN_PRIVATE_DIR: scanPrivateDir,
    ...(legacy && { POSTFUCHS_SCAN_LEGACY_DIR: scanLegacyDir }),
    POSTFUCHS_ARCHIVE_DIR: join(root, 'archiv'),
    POSTFUCHS_DATA_DIR: join(root, 'db'),
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
  }
}
