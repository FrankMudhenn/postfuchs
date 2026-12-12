import type { AiProvider } from '@postfuchs/shared'
import { loadDataSecret } from '../auth/secret.js'
import type { Secret } from '../config.js'
import { createSecretBox } from './secret-box.js'

/**
 * Encrypts stored API keys. The 32-byte key lives in the file `ai-key-secret`
 * in the data folder, never in the database, so a copy of the database file
 * alone does not reveal the API keys.
 */
export function createKeyCrypto(
  dataDir: string,
  onPermissionsFixed?: (fileName: string) => void,
) {
  const box = createSecretBox(
    loadDataSecret(
      dataDir,
      'ai-key-secret',
      'Der Schlüssel für die KI-Zugangsdaten ist ungültig.',
      onPermissionsFixed,
    ),
  )

  // The provider is bound to the ciphertext, so a value copied to the other
  // provider's row cannot be decrypted there.
  const purpose = (provider: AiProvider) => `postfuchs-ai-key:${provider}`

  return {
    encrypt: (provider: AiProvider, apiKey: Secret) =>
      box.seal(purpose(provider), apiKey),
    /** Returns undefined if the value cannot be decrypted with this key. */
    decrypt: (provider: AiProvider, stored: string) =>
      box.open(purpose(provider), stored),
  }
}

export type KeyCrypto = ReturnType<typeof createKeyCrypto>
