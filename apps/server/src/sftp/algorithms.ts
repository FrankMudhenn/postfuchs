import type { Algorithms } from 'ssh2'

/**
 * Methods the SFTP receiver offers. Only current methods by default; the
 * library's own defaults are never used, because they still include ssh-rsa
 * and hmac-sha1.
 */
const modern = {
  kex: [
    'curve25519-sha256',
    'curve25519-sha256@libssh.org',
    'ecdh-sha2-nistp256',
    'ecdh-sha2-nistp384',
    'ecdh-sha2-nistp521',
    // No group exchange and no 8192-bit group: their arithmetic runs in the
    // PostFuchs process, and any device in the home network could keep it
    // busy with them before signing in.
    'diffie-hellman-group16-sha512',
    'diffie-hellman-group14-sha256',
  ],
  serverHostKey: ['ssh-ed25519', 'rsa-sha2-512', 'rsa-sha2-256'],
  cipher: [
    'chacha20-poly1305@openssh.com',
    'aes256-gcm@openssh.com',
    'aes128-gcm@openssh.com',
    'aes256-ctr',
    'aes192-ctr',
    'aes128-ctr',
  ],
  hmac: [
    'hmac-sha2-256-etm@openssh.com',
    'hmac-sha2-512-etm@openssh.com',
    'hmac-sha2-256',
    'hmac-sha2-512',
  ],
  compress: ['none'],
} satisfies Algorithms

/**
 * The two older methods some scanners still need (reports for Brother
 * devices): key exchange with SHA-1, and the RSA host key signed with SHA-1.
 * Offered only when the household turns on "Ältere Scanner zulassen", and
 * always after all current methods, so a client that can do better does.
 */
export const legacyMethods = {
  kex: 'diffie-hellman-group14-sha1',
  serverHostKey: 'ssh-rsa',
} as const

export function offeredAlgorithms(legacy: boolean): Algorithms {
  if (!legacy) return structuredClone(modern)
  return {
    ...structuredClone(modern),
    kex: [...modern.kex, legacyMethods.kex],
    serverHostKey: [...modern.serverHostKey, legacyMethods.serverHostKey],
  }
}

export function isLegacyMethod(kex: string, serverHostKey: string) {
  return (
    kex === legacyMethods.kex || serverHostKey === legacyMethods.serverHostKey
  )
}
