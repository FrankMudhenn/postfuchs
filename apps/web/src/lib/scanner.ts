import {
  scannerSettingsSchema,
  type ScannerAttempt,
  type ScannerHandshake,
  type ScannerRefusedOperation,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { apiFetch, parseResponse } from '@/lib/api'

export const scannerKey = ['scanner'] as const

export function scannerOptions(client: QueryClient) {
  return queryOptions({
    queryKey: scannerKey,
    queryFn: async ({ signal }) =>
      parseResponse(
        scannerSettingsSchema,
        await apiFetch(client, '/api/scanner', { signal }),
      ),
    retry: false,
    // While setting up the scanner, its attempts show up within moments.
    refetchInterval: 10_000,
  })
}

const resultTexts = {
  ok: 'signedIn',
  'wrong-password': 'wrongPassword',
  disabled: 'locked',
  blocked: 'rateLimited',
  timeout: 'timedOut',
  aborted: 'cancelled',
} as const satisfies Record<ScannerAttempt['result'], string>

export function attemptResultText(result: ScannerAttempt['result']) {
  return i18n.t(`scanner:attemptResults.${resultTexts[result]}`)
}

const operationTexts = {
  READ: 'read',
  OPEN: 'open',
  REMOVE: 'delete',
  RENAME: 'rename',
  MKDIR: 'createFolder',
  RMDIR: 'deleteFolder',
  SYMLINK: 'createLink',
  READLINK: 'readLink',
  REALPATH: 'resolvePath',
  STAT: 'readDetails',
  LSTAT: 'readDetails',
  SETSTAT: 'changeDetails',
  OPENDIR: 'openFolder',
  WRITE: 'write',
  WRITE_OFFSET: 'writeOutOfOrder',
  EXTENDED: 'extraCommand',
  EXEC: 'runCommand',
  SHELL: 'commandLine',
  PTY: 'terminal',
  SUBSYSTEM: 'otherSubsystem',
  SESSION: 'secondSession',
  TCPIP: 'forwarding',
  FORWARD: 'forwarding',
  STREAMLOCAL: 'forwarding',
  X11: 'displayForwarding',
  AGENT: 'keyForwarding',
  PUBLICKEY: 'signInWithKey',
  KBD_INTERACTIVE: 'signInWithPrompts',
  HOSTBASED: 'signInAsHost',
} as const

/** "Umbenennen (RENAME) in „post“": readable, with the protocol name. */
export function refusedText({ operation, folder }: ScannerRefusedOperation) {
  const key = operationTexts[operation as keyof typeof operationTexts]
  const name = key ? i18n.t(`scanner:operations.${key}`) : operation
  const messageKey =
    folder === null
      ? 'withoutFolder'
      : folder === '/'
        ? 'rootFolder'
        : 'inFolder'
  return i18n.t(`scanner:refusal.${messageKey}`, { name, operation, folder })
}

const stageTexts = {
  kex: 'keyExchange',
  'host-key': 'serverKey',
  cipher: 'encryption',
  mac: 'checksum',
  compression: 'compression',
  other: 'negotiation',
} as const satisfies Record<
  NonNullable<ScannerHandshake['failedStage']>,
  string
>

export function stageText(stage: NonNullable<ScannerHandshake['failedStage']>) {
  return i18n.t(`scanner:handshakeStages.${stageTexts[stage]}`)
}

/** Methods a scanner offered that only the setting for older scanners allows. */
export function needsLegacy(handshake: ScannerHandshake) {
  return (
    (handshake.failedStage === 'kex' &&
      handshake.offered.kex.includes('diffie-hellman-group14-sha1')) ||
    (handshake.failedStage === 'host-key' &&
      handshake.offered.hostKey.includes('ssh-rsa'))
  )
}

const passwordCharacters =
  'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'

/**
 * A random password for a scanner: 20 letters and digits without ones that
 * are easy to mix up (0/O, 1/l/I), because it is typed in at the scanner.
 */
export function generatePassword(length = 20) {
  const limit = 256 - (256 % passwordCharacters.length)
  const result: string[] = []
  while (result.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte >= limit) continue
      result.push(passwordCharacters[byte % passwordCharacters.length]!)
      if (result.length === length) break
    }
  }
  return result.join('')
}
