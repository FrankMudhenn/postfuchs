import { createHash, randomBytes, sign } from 'node:crypto'
import {
  closeSync,
  linkSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { ScannerHostKey } from '@postfuchs/shared'
// ssh2 is a CommonJS package: Node offers only its default export to ESM.
import ssh2, { type ParsedKey } from 'ssh2'

import { openPrivateDataFile } from '../auth/secret.js'

const { utils } = ssh2

/**
 * Host keys of the SFTP receiver. Ed25519 for current clients; RSA because
 * many scanners can only import an RSA (or DSA) server key (Brother:
 * "Algorithm: RSA or DSA", OpenSSH format, single line). 3072 bits is what
 * OpenSSH creates by default for its own RSA host key.
 */
const keyFiles = {
  ed25519: 'sftp-host-ed25519',
  rsa: 'sftp-host-rsa',
} as const
const rsaBits = 3072

export type HostKey = ScannerHostKey & {
  /** The private key in OpenSSH format; never sent or logged. */
  privateKey: string
}

function hasCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code
}

/**
 * ssh2 now and then writes an Ed25519 key it cannot read back itself (about
 * one in 150 in a test). A new key is therefore checked before it is stored,
 * and made again if needed; at most a few times.
 */
const maxGenerateAttempts = 10

function generate(algorithm: keyof typeof keyFiles) {
  for (let attempt = 1; attempt <= maxGenerateAttempts; attempt++) {
    const key =
      algorithm === 'ed25519'
        ? utils.generateKeyPairSync('ed25519').private
        : utils.generateKeyPairSync('rsa', { bits: rsaBits }).private
    try {
      parse(key, algorithm)
      return key
    } catch {
      // Made again.
    }
  }
  throw new Error(
    'Der Server-Schlüssel des Scanner-Empfangs konnte nicht erzeugt werden.',
  )
}

function parse(privateKey: string, algorithm: keyof typeof keyFiles) {
  const parsed = utils.parseKey(privateKey)
  const expected = algorithm === 'ed25519' ? 'ssh-ed25519' : 'ssh-rsa'
  if (parsed instanceof Error || Array.isArray(parsed))
    throw new Error('Der Server-Schlüssel des Scanner-Empfangs ist ungültig.')
  if (parsed.type !== expected || !parsed.isPrivateKey())
    throw new Error('Der Server-Schlüssel des Scanner-Empfangs ist ungültig.')
  return parsed
}

/** The fingerprint as OpenSSH shows it: SHA256 of the key, base64. */
export function fingerprintOf(key: ParsedKey) {
  return `SHA256:${createHash('sha256')
    .update(key.getPublicSSH())
    .digest('base64')
    .replace(/=+$/u, '')}`
}

/**
 * Reads one host key from the data folder, creating it on the first start.
 * Like the other secrets there it is written to a temporary file first and
 * linked into place, readable by the PostFuchs user only, so an interrupted
 * first start never leaves half a key and two starts cannot race. The key
 * stays the same across restarts and updates.
 */
function loadKey(
  dataDir: string,
  algorithm: keyof typeof keyFiles,
  onPermissionsFixed: (fileName: string) => void,
): HostKey {
  const fileName = keyFiles[algorithm]
  const path = join(dataDir, fileName)
  function readKey() {
    const fd = openPrivateDataFile(path, fileName, onPermissionsFixed)
    try {
      return readFileSync(fd, 'utf8')
    } finally {
      closeSync(fd)
    }
  }
  let privateKey: string
  try {
    privateKey = readKey()
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
    privateKey = generate(algorithm)
    const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`
    try {
      writeFileSync(temporary, privateKey, { flag: 'wx', mode: 0o600 })
      linkSync(temporary, path)
    } catch (writeError) {
      if (!hasCode(writeError, 'EEXIST')) throw writeError
      privateKey = readKey()
    } finally {
      rmSync(temporary, { force: true })
    }
  }
  const parsed = parse(privateKey, algorithm)
  const blob = parsed.getPublicSSH().toString('base64')
  return {
    algorithm,
    fingerprint: fingerprintOf(parsed),
    publicKey: `${parsed.type} ${blob} postfuchs`,
    privateKey,
  }
}

export function loadHostKeys(
  dataDir: string,
  onPermissionsFixed: (fileName: string) => void = () => undefined,
): HostKey[] {
  return [
    loadKey(dataDir, 'ed25519', onPermissionsFixed),
    loadKey(dataDir, 'rsa', onPermissionsFixed),
  ]
}

/**
 * Whether this system can still sign with SHA-1, which the older method
 * "ssh-rsa" needs. Some systems forbid it entirely (e.g. Fedora's default
 * crypto policy); the settings page then says so instead of failing quietly.
 */
export function legacySignatureUsable(keys: readonly HostKey[]) {
  const rsa = keys.find(({ algorithm }) => algorithm === 'rsa')
  if (!rsa) return false
  try {
    const parsed = parse(rsa.privateKey, 'rsa')
    const pem = parsed.getPrivatePEM()
    sign('sha1', Buffer.from('postfuchs'), pem)
    return true
  } catch {
    return false
  }
}
