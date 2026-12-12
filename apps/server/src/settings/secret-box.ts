import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { Secret } from '../config.js'

const format = 'v1'
const ivLength = 12
const tagLength = 16

/**
 * AES-256-GCM with a 32-byte key from a file in the data folder. The
 * purpose is bound to each value as associated data, so a value copied to
 * another place (another provider, the NAS password) cannot be opened there.
 */
export function createSecretBox(key: Buffer) {
  return {
    seal(purpose: string, value: Secret): string {
      const iv = randomBytes(ivLength)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(Buffer.from(purpose))
      const ciphertext = Buffer.concat([
        cipher.update(value.reveal(), 'utf8'),
        cipher.final(),
      ])
      const payload = Buffer.concat([iv, cipher.getAuthTag(), ciphertext])
      return `${format}:${payload.toString('base64')}`
    },

    /** Returns undefined if the value cannot be opened with this key. */
    open(purpose: string, stored: string): Secret | undefined {
      const [version, encoded] = stored.split(':')
      if (version !== format || encoded === undefined) return undefined
      const payload = Buffer.from(encoded, 'base64')
      if (payload.length <= ivLength + tagLength) return undefined
      try {
        const decipher = createDecipheriv(
          'aes-256-gcm',
          key,
          payload.subarray(0, ivLength),
        )
        decipher.setAAD(Buffer.from(purpose))
        decipher.setAuthTag(payload.subarray(ivLength, ivLength + tagLength))
        const plaintext = Buffer.concat([
          decipher.update(payload.subarray(ivLength + tagLength)),
          decipher.final(),
        ])
        return new Secret(plaintext.toString('utf8'))
      } catch {
        return undefined
      }
    },
  }
}
