import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ssh2 from 'ssh2'
import { expect, it, onTestFinished, vi } from 'vitest'
import { fingerprintOf, loadHostKeys } from '../src/sftp/host-keys.js'

function dataDir() {
  const directory = mkdtempSync(join(tmpdir(), 'postfuchs-schluessel-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

it('makes a key again when the library writes one it cannot read back', () => {
  const real = ssh2.utils.generateKeyPairSync.bind(ssh2.utils)
  const generate = vi
    .spyOn(ssh2.utils, 'generateKeyPairSync')
    .mockReturnValueOnce({
      private:
        '-----BEGIN OPENSSH PRIVATE KEY-----\nkaputt\n-----END OPENSSH PRIVATE KEY-----\n',
      public: 'ssh-ed25519 kaputt',
    })
    .mockImplementation(real as never)
  onTestFinished(() => generate.mockRestore())
  const directory = dataDir()

  const keys = loadHostKeys(directory)
  expect(keys.map(({ algorithm }) => algorithm)).toEqual(['ed25519', 'rsa'])
  // The broken first attempt was never stored.
  const stored = readFileSync(join(directory, 'sftp-host-ed25519'), 'utf8')
  expect(stored).not.toContain('kaputt')
  expect(statSync(join(directory, 'sftp-host-ed25519')).mode & 0o777).toBe(
    0o600,
  )
  expect(loadHostKeys(directory)).toEqual(keys)
})

it('narrows restored host-key permissions and keeps the same key', () => {
  const directory = dataDir()
  const before = loadHostKeys(directory)[0]!.publicKey
  const path = join(directory, 'sftp-host-ed25519')
  chmodSync(path, 0o644)
  const fixed = vi.fn()

  expect(loadHostKeys(directory, fixed)[0]?.publicKey).toBe(before)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(fixed).toHaveBeenCalledExactlyOnceWith('sftp-host-ed25519')
})

it('requires a regular host-key file inside the data folder', () => {
  const directory = dataDir()
  const path = join(directory, 'sftp-host-ed25519')
  loadHostKeys(directory)
  const moved = join(directory, 'other')
  renameSync(path, moved)
  symlinkSync(moved, path)

  expect(() => loadHostKeys(directory)).toThrow('ist ein symbolischer Link')
})

it('leaves the rights of a host key with another hard link untouched', () => {
  const directory = dataDir()
  loadHostKeys(directory)
  const path = join(directory, 'sftp-host-ed25519')
  const other = join(directory, 'other')
  linkSync(path, other)
  chmodSync(other, 0o644)
  const fixed = vi.fn()

  expect(() => loadHostKeys(directory, fixed)).toThrow('mehrere Dateinamen')
  expect(statSync(other).mode & 0o777).toBe(0o644)
  expect(fixed).not.toHaveBeenCalled()
})

it('reads a private key while another start is removing the temporary link', () => {
  const directory = dataDir()
  const key = loadHostKeys(directory)[0]!
  const path = join(directory, 'sftp-host-ed25519')
  const temporary = join(directory, 'sftp-host-ed25519.test.tmp')
  linkSync(path, temporary)

  const fixed = vi.fn()
  expect(loadHostKeys(directory, fixed)[0]?.publicKey).toBe(key.publicKey)
  expect(statSync(temporary).mode & 0o777).toBe(0o600)
  expect(fixed).not.toHaveBeenCalled()
})

it('matches the OpenSSH fingerprint for the RFC 8032 test public key', () => {
  const publicKey = ssh2.utils.parseKey(
    'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINdamAGCsQq31Uv+08lkBzoO4XLz2qYjJa8CGmj3B1Ea RFC8032-test-1',
  )
  if (publicKey instanceof Error || Array.isArray(publicKey))
    throw new Error('The RFC 8032 test public key could not be read.')
  // Independently verified with ssh-keygen -lf for this fixed public key.
  expect(fingerprintOf(publicKey)).toBe(
    'SHA256:bbXpuKG6zhzdmnxq256TlqzFBzRl2f6OOg722cYNbU8',
  )
})
