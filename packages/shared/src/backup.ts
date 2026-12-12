import { z } from 'zod'
import { invalidInputMessage, type ApiErrorCode } from './api-errors.js'

/**
 * Backup to the NAS (#69). "ordner" writes into a folder on the server
 * (`POSTFUCHS_BACKUP_DIR`, e.g. a share of the NAS mounted there); "sftp",
 * "smb", "webdav" and "ftp" connect to the NAS itself.
 */
export const backupTargetKinds = [
  'ordner',
  'sftp',
  'smb',
  'webdav',
  'ftp',
] as const
const backupTargetKindSchema = z.enum(backupTargetKinds)
export type BackupTargetKind = z.infer<typeof backupTargetKindSchema>

export const backupWayTraits = {
  ordner: {
    encryption: 'unknown',
    passwordInClearWhenUnencrypted: false,
    peerConfirmation: null,
  },
  sftp: {
    encryption: 'always',
    passwordInClearWhenUnencrypted: false,
    peerConfirmation: 'host-key',
  },
  smb: {
    encryption: 'preferred',
    passwordInClearWhenUnencrypted: false,
    peerConfirmation: null,
  },
  webdav: {
    encryption: 'chosen',
    passwordInClearWhenUnencrypted: true,
    peerConfirmation: 'certificate',
  },
  ftp: {
    encryption: 'chosen',
    passwordInClearWhenUnencrypted: true,
    peerConfirmation: 'certificate',
  },
} as const satisfies Record<
  BackupTargetKind,
  {
    encryption: 'unknown' | 'always' | 'preferred' | 'chosen'
    passwordInClearWhenUnencrypted: boolean
    peerConfirmation: 'host-key' | 'certificate' | null
  }
>

/** Defaults and bounds of the settings. */
export const backupDefaults = {
  scheduleHour: 3,
  keepDays: 7,
  keepWeeks: 4,
  keepMonths: 12,
  keepYears: 3,
  warnAfterDays: 3,
  sftpPort: 22,
  /** Standard ports; many NAS use others for WebDAV (see the NAS settings). */
  webdavPort: { tls: 443, none: 80 },
  ftpPort: 21,
} as const
export const backupBounds = {
  keepDays: { min: 1, max: 365 },
  warnAfterDays: { min: 1, max: 60 },
} as const
export const backupRetentionBounds = {
  keepWeeks: { min: 0, max: 52 },
  keepMonths: { min: 0, max: 60 },
  keepYears: { min: 0, max: 20 },
} as const

/** Zero switches off the corresponding retention tier. */
export const backupRetentionSchema = z.strictObject({
  keepWeeks: z
    .int()
    .min(backupRetentionBounds.keepWeeks.min)
    .max(backupRetentionBounds.keepWeeks.max),
  keepMonths: z
    .int()
    .min(backupRetentionBounds.keepMonths.min)
    .max(backupRetentionBounds.keepMonths.max),
  keepYears: z
    .int()
    .min(backupRetentionBounds.keepYears.min)
    .max(backupRetentionBounds.keepYears.max),
})
export type BackupRetention = z.infer<typeof backupRetentionSchema>

export const backupPasswordMaxLength = 256
export const backupPasswordInvalidMessage =
  'Das Passwort darf höchstens {{maxLength}} Zeichen und keine Steuerzeichen enthalten.'

export const backupIssueMessages = {
  'invalid-input': invalidInputMessage,
  'backup-host-invalid':
    'Bitte gib die Adresse oder den Namen deines NAS im Heimnetz ein.',
  'backup-username-invalid':
    'Der Benutzername darf nur Buchstaben (A–Z), Ziffern, Punkte, Unterstriche und Bindestriche enthalten.',
  'backup-path-invalid':
    'Der Ordner darf nur Buchstaben (A–Z), Ziffern, Leerzeichen, Punkte, Unterstriche und Bindestriche enthalten, getrennt durch „/“.',
  'backup-path-dot': 'Der Ordner darf keine Teile „.“ oder „..“ enthalten.',
  'backup-share-required': 'Bitte gib den Namen der Freigabe an.',
  'backup-share-invalid':
    'Der Name der Freigabe darf nur Buchstaben (A–Z), Ziffern, Leerzeichen, Punkte, Unterstriche, Bindestriche und $ enthalten.',
  'backup-password-invalid': backupPasswordInvalidMessage.replace(
    '{{maxLength}}',
    String(backupPasswordMaxLength),
  ),
  'smb-password-leading-space':
    'Das Passwort darf bei der Windows-Freigabe nicht mit einem Leerzeichen beginnen.',
  'backup-path-required': 'Bitte gib den Ordner auf dem NAS an.',
} satisfies Partial<Record<ApiErrorCode, string>>

export function backupIssueErrorCode(
  message: string,
): ApiErrorCode | undefined {
  return (
    Object.keys(backupIssueMessages) as (keyof typeof backupIssueMessages)[]
  ).find((code) => backupIssueMessages[code] === message)
}

/** A host name or an IPv4/IPv6 address, as the user types it. */
const backupHostSchema = z
  .string()
  .trim()
  .max(253)
  .regex(
    /^(?:(?:[a-zA-Z\d](?:[a-zA-Z\d-]*[a-zA-Z\d])?\.)*[a-zA-Z\d](?:[a-zA-Z\d-]*[a-zA-Z\d])?|\d{1,3}(?:\.\d{1,3}){3}|[\da-fA-F:]*:[\da-fA-F:]*)$/u,
    {
      error: backupIssueMessages['backup-host-invalid'],
    },
  )

const backupUsernameSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9._-]{1,64}$/u, {
    error: backupIssueMessages['backup-username-invalid'],
  })

/**
 * The folder on the NAS. Only plain names separated by "/", never ".." or
 * an empty part. An empty path points to the root of an SMB share.
 */
const backupRemotePathSchema = z
  .string()
  .trim()
  .max(200)
  .regex(
    /^(?:\/?[A-Za-z0-9_-][A-Za-z0-9 ._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9 ._-]*)*)?$/u,
    {
      error: backupIssueMessages['backup-path-invalid'],
    },
  )
  .refine((path) => !path.split('/').some((part) => /^\.+$/u.test(part)), {
    error: backupIssueMessages['backup-path-dot'],
  })

const backupShareSchema = z
  .string()
  .trim()
  .min(1, { error: backupIssueMessages['backup-share-required'], abort: true })
  .max(80)
  .regex(/^[A-Za-z0-9_$-][A-Za-z0-9 ._$-]*$/u, {
    error: backupIssueMessages['backup-share-invalid'],
  })

/** Printable characters only. Empty or missing keeps the saved password. */
export const backupPasswordSchema = z
  .string()
  .regex(/^[^\p{Cc}\p{Cf}]{1,256}$/u, {
    error: backupIssueMessages['backup-password-invalid'],
  })
  .or(z.literal(''))
  .optional()

export const smbPasswordSchema = backupPasswordSchema.refine(
  (password) => !password?.startsWith(' '),
  backupIssueMessages['smb-password-leading-space'],
)

/** "tls": https or FTPS (explicit); "none": http or FTP without TLS. */
export const backupEncryptions = ['tls', 'none'] as const
const backupEncryptionSchema = z.enum(backupEncryptions)
export type BackupEncryption = z.infer<typeof backupEncryptionSchema>

/** WebDAV and FTP (#220): the same fields for both. */
const backupRemoteUpdateSchema = z.strictObject({
  host: backupHostSchema,
  port: z.int().min(1).max(65535),
  encryption: backupEncryptionSchema,
  path: backupRemotePathSchema,
  username: backupUsernameSchema,
  password: backupPasswordSchema,
  /** Consent to send without encryption; only kept for the saved device. */
  allowUnencrypted: z.boolean(),
})
export type BackupRemoteUpdate = z.infer<typeof backupRemoteUpdateSchema>

export const backupSettingsUpdateSchema = z.strictObject({
  target: backupTargetKindSchema.nullable(),
  sftp: z
    .strictObject({
      host: backupHostSchema,
      port: z.int().min(1).max(65535),
      username: backupUsernameSchema,
      path: z
        .string()
        .trim()
        .min(1, {
          error: backupIssueMessages['backup-path-required'],
          abort: true,
        })
        .pipe(backupRemotePathSchema),
      password: backupPasswordSchema,
    })
    .nullable(),
  smb: z
    .strictObject({
      host: backupHostSchema,
      share: backupShareSchema,
      path: backupRemotePathSchema,
      username: backupUsernameSchema,
      password: smbPasswordSchema,
      allowUnencrypted: z.boolean(),
    })
    .nullable(),
  /** Missing or null: the saved WebDAV or FTP details stay as they are. */
  webdav: backupRemoteUpdateSchema.nullish(),
  ftp: backupRemoteUpdateSchema.nullish(),
})
export type BackupSettingsUpdate = z.infer<typeof backupSettingsUpdateSchema>

export const backupSettingsPatchSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    /** Hour of the day (server time) the daily backup starts. */
    scheduleHour: z.int().min(0).max(23).optional(),
    /** Number of days with stands to keep in full. */
    keepDays: z
      .int()
      .min(backupBounds.keepDays.min)
      .max(backupBounds.keepDays.max)
      .optional(),
    ...backupRetentionSchema.partial().shape,
    warnAfterDays: z
      .int()
      .min(backupBounds.warnAfterDays.min)
      .max(backupBounds.warnAfterDays.max)
      .optional(),
  })
  .refine(
    (patch) => Object.keys(patch).length > 0,
    backupIssueMessages['invalid-input'],
  )
export type BackupSettingsPatch = z.infer<typeof backupSettingsPatchSchema>

export const backupHostKeySchema = z.strictObject({
  /** The key type as SSH names it, e.g. "ssh-ed25519". */
  algorithm: z.string().regex(/^[a-z0-9@.-]{3,64}$/u),
  /** As OpenSSH shows it, e.g. "SHA256:…". */
  fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/u),
})
export type BackupHostKey = z.infer<typeof backupHostKeySchema>

/** SHA-256 over the certificate, as browsers show it ("AB:CD:…"). */
const certificateFingerprintSchema = z
  .string()
  .regex(/^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/u)

/** The certificate a NAS showed (WebDAV over https, FTPS). */
export const backupCertificateSchema = z.strictObject({
  fingerprint: certificateFingerprintSchema,
  validTo: z.iso.datetime().nullable(),
  /**
   * Valid for the entered name through the usual certificate authorities:
   * then it needs no confirmation.
   */
  trusted: z.boolean(),
  /** Why it is not trusted that way. */
  reason: z
    .enum(['self-signed', 'expired', 'other-name', 'unknown-issuer'])
    .nullable(),
})
export type BackupCertificate = z.infer<typeof backupCertificateSchema>

export const backupCertificateWays = ['webdav', 'ftp'] as const
export type BackupCertificateWay = (typeof backupCertificateWays)[number]

export const backupCertificateFetchSchema = z.strictObject({
  target: z.enum(backupCertificateWays),
})
export const backupCertificateConfirmSchema = z.strictObject({
  target: z.enum(backupCertificateWays),
  fingerprint: certificateFingerprintSchema,
})

export const backupHostKeyConfirmSchema = z.strictObject({
  fingerprint: backupHostKeySchema.shape.fingerprint,
})

/** Why a backup did not finish; never more than this (no paths, no names). */
export const backupErrorKinds = [
  'not-configured',
  'not-home-network',
  'password-unreadable',
  'unreachable',
  'timeout',
  'login-failed',
  'host-key-unconfirmed',
  'host-key-changed',
  'negotiation-failed',
  'share-missing',
  'encryption-unavailable',
  /** https/FTPS: the certificate is neither valid nor confirmed. */
  'certificate-unconfirmed',
  /** https/FTPS: another certificate than the confirmed one. */
  'certificate-changed',
  /** WebDAV: the NAS answered with a redirect; PostFuchs never follows. */
  'redirected',
  /** http/FTP chosen, but sending without encryption is not allowed. */
  'unencrypted-not-allowed',
  'target-missing',
  'target-not-writable',
  'target-full',
  'source-unreadable',
  'database-copy-failed',
  'interrupted',
  'failed',
] as const
const backupErrorKindSchema = z.enum(backupErrorKinds)
export type BackupErrorKind = z.infer<typeof backupErrorKindSchema>

export const backupTriggers = ['zeitplan', 'hand'] as const
const backupTriggerSchema = z.enum(backupTriggers)
export type BackupTrigger = z.infer<typeof backupTriggerSchema>

export const backupRunStatuses = ['running', 'success', 'failed'] as const
const backupRunStatusSchema = z.enum(backupRunStatuses)

const backupRunSchema = z.strictObject({
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  trigger: backupTriggerSchema,
  status: backupRunStatusSchema,
  errorKind: backupErrorKindSchema.nullable(),
  /** Name of the stand on the NAS, e.g. "2026-11-23T03-00-00Z". */
  stand: z.string().nullable(),
  files: z.int().nonnegative(),
  /** Files that were new on the NAS in this run. */
  uploadedFiles: z.int().nonnegative(),
  uploadedBytes: z.number().nonnegative(),
  /** Archive files left out (odd names, unreadable, changed meanwhile). */
  skippedFiles: z.int().nonnegative(),
  damagedCopies: z.int().nonnegative(),
  repairedCopies: z.int().nonnegative(),
})
export type BackupRun = z.infer<typeof backupRunSchema>

/** Notices shown on every page while they apply. */
const backupNoticeKinds = [
  'too-old',
  'never',
  'prune-held',
  'prune-held-listing',
  'prune-held-own',
  'host-key-changed',
  'password-unreadable',
  'encryption-unavailable',
  'certificate-changed',
  'certificate-unconfirmed',
] as const
const backupNoticeKindSchema = z.enum(backupNoticeKinds)

const backupRemoteStatusSchema = z.strictObject({
  host: z.string(),
  port: z.int(),
  encryption: backupEncryptionSchema,
  path: z.string(),
  username: z.string(),
  passwordSet: z.boolean(),
  allowUnencrypted: z.boolean(),
  /** The confirmed certificate; null if none (then it must be valid). */
  certificate: z
    .strictObject({
      fingerprint: certificateFingerprintSchema,
      confirmedAt: z.iso.datetime(),
    })
    .nullable(),
  /** Another certificate the NAS showed since; the backup stops for it. */
  changedCertificate: z
    .strictObject({
      fingerprint: certificateFingerprintSchema,
      seenAt: z.iso.datetime(),
    })
    .nullable(),
})
export type BackupRemoteStatus = z.infer<typeof backupRemoteStatusSchema>

export const backupStatusSchema = z.strictObject({
  /** Setup can be pending even while a changed key or certificate is reported. */
  restorePending: z.literal(true).optional(),
  enabled: z.boolean(),
  target: backupTargetKindSchema.nullable(),
  /** Whether `POSTFUCHS_BACKUP_DIR` is set, so "ordner" can be chosen. */
  folderAvailable: z.boolean(),
  sftp: z
    .strictObject({
      host: z.string(),
      port: z.int(),
      username: z.string(),
      path: z.string(),
      passwordSet: z.boolean(),
      /** The confirmed key of the NAS; null until confirmed. */
      hostKey: backupHostKeySchema
        .extend({ confirmedAt: z.iso.datetime() })
        .nullable(),
      /** A different key the NAS showed since; the backup stops for it. */
      changedHostKey: backupHostKeySchema
        .extend({ seenAt: z.iso.datetime() })
        .nullable(),
    })
    .nullable(),
  smb: z
    .strictObject({
      host: z.string(),
      share: z.string(),
      path: z.string(),
      username: z.string(),
      passwordSet: z.boolean(),
      allowUnencrypted: z.boolean(),
    })
    .nullable(),
  webdav: backupRemoteStatusSchema.nullable(),
  ftp: backupRemoteStatusSchema.nullable(),
  scheduleHour: z.int().min(0).max(23),
  /** Number of days with stands to keep in full. */
  keepDays: z.int().positive(),
  // The server always sends these. Older example responses may omit them.
  ...backupRetentionSchema.partial().shape,
  warnAfterDays: z.int().positive(),
  running: z
    .strictObject({
      startedAt: z.iso.datetime(),
      trigger: backupTriggerSchema,
      done: z.int().nonnegative(),
      total: z.int().nonnegative(),
    })
    .nullable(),
  lastSuccess: backupRunSchema.nullable(),
  lastRun: backupRunSchema.nullable(),
  damagedCopies: z
    .strictObject({
      foundAt: z.iso.datetime(),
      remaining: z.int().nonnegative(),
      repaired: z.int().nonnegative(),
    })
    .nullable(),
  /** When the next attempt is due (schedule or retry); null if none. */
  nextAttemptAt: z.iso.datetime().nullable(),
  notice: z
    .strictObject({
      kind: backupNoticeKindSchema,
      /** The last successful backup, if there was one. */
      lastSuccessAt: z.iso.datetime().nullable(),
    })
    .nullable(),
})
export type BackupStatus = z.infer<typeof backupStatusSchema>

/** Result of "Verbindung prüfen". */
export const backupCheckResultSchema = z.strictObject({
  ok: z.boolean(),
  errorKind: backupErrorKindSchema.nullable(),
})
export type BackupCheckResult = z.infer<typeof backupCheckResultSchema>
