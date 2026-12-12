import { z } from 'zod'
import { inputIssueMessages } from './input-issues.js'

/**
 * The built-in SFTP receiver for network scanners (#68). The scanner sees
 * only these folders; each one leads into one of the scan folders.
 * "altbestand" (#15) is offered only while that scan folder is set up.
 */
export const scannerFolders = ['post', 'privat', 'altbestand'] as const
const scannerFolderSchema = z.enum(scannerFolders)
export type ScannerFolder = z.infer<typeof scannerFolderSchema>

/**
 * Scanner devices allow at most 32 characters for user name and password
 * (Brother ADS-2400N manual, "Configure the SFTP default settings").
 */
export const scannerUsernameSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9._-]{3,32}$/u, {
    error: inputIssueMessages['username-invalid'],
  })
  .transform((name) => name.toLowerCase())

export const scannerPasswordSchema = z.string().regex(/^[\x21-\x7e]{12,32}$/u, {
  error: inputIssueMessages['scanner-password-invalid'],
})

export const scannerAccountCreateSchema = z.strictObject({
  username: scannerUsernameSchema,
  password: scannerPasswordSchema,
})

export const scannerPasswordUpdateSchema = z.strictObject({
  password: scannerPasswordSchema,
})

export const scannerAccountUpdateSchema = z.strictObject({
  disabled: z.boolean(),
})

export const scannerSettingsUpdateSchema = z.strictObject({
  /** Also offer the two older methods some scanners need (see docs). */
  legacyAlgorithms: z.boolean(),
})

/** How the last connection of an account (or an unknown one) ended. */
export const scannerAttemptResults = [
  'ok',
  'wrong-password',
  'disabled',
  'blocked',
  'timeout',
  'aborted',
] as const
const scannerAttemptResultSchema = z.enum(scannerAttemptResults)
export type ScannerAttemptResult = z.infer<typeof scannerAttemptResultSchema>

/**
 * SFTP operations the receiver refused, named as in the protocol, with the
 * folder they aimed at (never a file name).
 */
const scannerRefusedOperationSchema = z.strictObject({
  operation: z.string().regex(/^[A-Z_]{2,20}$/u),
  folder: scannerFolderSchema.or(z.literal('/')).nullable(),
})
export type ScannerRefusedOperation = z.infer<
  typeof scannerRefusedOperationSchema
>

const scannerAttemptSchema = z.strictObject({
  at: z.iso.datetime(),
  result: scannerAttemptResultSchema,
  /** At most a few, each listed once. */
  refused: z.array(scannerRefusedOperationSchema).max(20),
})
export type ScannerAttempt = z.infer<typeof scannerAttemptSchema>

const scannerAccountSchema = z.strictObject({
  id: z.int().positive(),
  username: z.string(),
  disabled: z.boolean(),
  createdAt: z.iso.datetime(),
  lastAttempt: scannerAttemptSchema.nullable(),
  lastFile: z
    .strictObject({
      at: z.iso.datetime(),
      /** Already cleaned up for display; show as text only. */
      fileName: z.string(),
      folder: scannerFolderSchema,
    })
    .nullable(),
})
export type ScannerAccount = z.infer<typeof scannerAccountSchema>

const algorithmList = z.array(z.string().max(64)).max(40)

/**
 * The methods the latest connection offered and agreed on, so the first real
 * attempt shows whether the scanner needs the older methods.
 */
const scannerHandshakeSchema = z.strictObject({
  at: z.iso.datetime(),
  /** Which part failed while agreeing on methods; null if none did. */
  failedStage: z
    .enum(['kex', 'host-key', 'cipher', 'mac', 'compression', 'other'])
    .nullable(),
  /** The scanner's own name for its software, cleaned up; text only. */
  client: z.string().max(120).nullable(),
  offered: z.strictObject({
    kex: algorithmList,
    hostKey: algorithmList,
    cipher: algorithmList,
    mac: algorithmList,
  }),
  agreed: z
    .strictObject({
      kex: z.string(),
      hostKey: z.string(),
      cipher: z.string(),
      mac: z.string(),
    })
    .nullable(),
  /** Whether the agreed methods are among the older ones. */
  legacy: z.boolean(),
})
export type ScannerHandshake = z.infer<typeof scannerHandshakeSchema>

export const scannerHostKeySchema = z.strictObject({
  algorithm: z.enum(['ed25519', 'rsa']),
  /** As OpenSSH shows it, e.g. "SHA256:…". */
  fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/u),
  /** The public key in one line (OpenSSH format), for import on the scanner. */
  publicKey: z.string(),
})
export type ScannerHostKey = z.infer<typeof scannerHostKeySchema>

export const scannerSettingsSchema = z.strictObject({
  /** Whether the receiver is listening. */
  running: z.boolean(),
  port: z.int().min(1).max(65535).nullable(),
  folders: z.array(scannerFolderSchema),
  hostKeys: z.array(scannerHostKeySchema),
  legacyAlgorithms: z.boolean(),
  /** Whether this system can use the older methods at all. */
  legacyAvailable: z.boolean(),
  accounts: z.array(scannerAccountSchema),
  /** The latest connection, whether it succeeded or not. */
  lastHandshake: scannerHandshakeSchema.nullable(),
})
export type ScannerSettings = z.infer<typeof scannerSettingsSchema>
