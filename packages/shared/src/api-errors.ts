import { z } from 'zod'

const processingErrorCodes = [
  'not-pdf',
  'processing-broken-pdf',
  'processing-encrypted-pdf',
  'processing-xfa-form',
  'processing-protected-without-text',
  'processing-ocr-not-installed',
  'processing-tool-not-installed',
  'processing-tool-timeout',
  'processing-tool-interrupted',
  'processing-ocr-dependency-missing',
  'processing-ocr-failed',
  'processing-original-missing',
  'processing-original-changed',
  'processing-heif-unsupported',
  'processing-photos-invalid',
  'processing-photos-too-many',
  'processing-photos-too-large',
  'processing-image-too-large',
  'processing-image-unreadable',
  'processing-photo-tools-missing',
  'processing-photo-pdf-too-large',
  'processing-photo-conversion-failed',
] as const
export type ProcessingErrorCode = (typeof processingErrorCodes)[number]

export const invalidInputMessage = 'Bitte überprüfe deine Eingaben.'

/**
 * Every error the server answers with carries one of these codes (#133). The
 * web app shows the text for the code in the user's language; the German
 * `message` that still goes along is only a fallback for pages loaded before
 * the codes existed. One text, one code: a code never tells more than the
 * text it stands for.
 */
export const apiErrorCodes = [
  // General
  'invalid-input',
  'invalid-request',
  'malformed-http',
  'outdated-page',
  'page-not-found',
  'rate-limited',
  'request-failed',
  'server-error',
  'https-required',
  // Auth
  'csrf-invalid',
  'sign-in-required',
  'already-set-up',
  'wrong-setup-code',
  'session-expired',
  'invalid-credentials',
  'wrong-password',
  'username-taken',
  'account-not-found',
  'last-account',
  // Documents and Uploads
  ...processingErrorCodes,
  'letter-not-found',
  'file-unavailable',
  'changed-letter',
  'analysis-settings-changed',
  'letter-processing',
  'held-for-pages',
  'no-failure',
  'private-letter',
  'ai-key-missing',
  'letter-analyzing',
  'ocr-failed',
  'ocr-pending',
  'filed-without-analysis',
  'not-awaiting-analysis',
  'not-held-for-pages',
  'ocr-running',
  'cannot-file-without-analysis',
  'not-filed-without-analysis',
  'cannot-mark-private',
  'page-render-busy',
  'sender-name-required',
  'sender-gone',
  'case-not-found',
  'contract-not-found',
  'folder-not-found',
  'tag-unavailable',
  'payment-not-found',
  'pdf-too-large',
  'photos-too-large',
  'empty-pdf',
  'no-photos',
  'intake-unavailable',
  'intake-blocked',
  'incomplete-photos',
  'too-many-photos',
  'photo-not-image',
  'photo-heic',
  'photo-too-large',
  'photo-too-many-pixels',
  'photo-unreadable',
  'legacy-folder-missing',
  'storage-full',
  'invalid-iban',
  'payment-exists',
  // Payments and Transfers
  'letter-deleted',
  'remainder-changed',
  'crossed-changed',
  'different-payees',
  'transfer-not-found',
  'future-payment-date',
  'changed-meanwhile',
  'payment-changed',
  'payment-settled',
  'deferral-reason-required',
  'deferral-date-past',
  'deferral-date-far',
  'deferral-changed',
  'payment-state-required',
  'transfer-page-outdated',
  'sender-not-found',
  'transfer-changed',
  'transfer-undone',
  'transfer-letter-deleted',
  'transfer-or-payment-not-found',
  'transfer-full',
  // Senders
  'sender-name-taken',
  'merge-same-sender',
  'merge-sender-not-found',
  'main-sender-name',
  'alias-not-found',
  'alias-taken',
  'sender-invalid-iban',
  // Folders
  'folder-name-taken',
  'shelf-already-set-up',
  'rule-not-found',
  'rule-exists',
  // Notes and History
  'entry-not-found',
  'future-time',
  'follow-up-past',
  'follow-up-far',
  'recorded-entry',
  'follow-up-done',
  'follow-up-changed',
  'note-changed',
  // Contracts
  'provider-required',
  'merge-same-contract',
  'merge-contract-not-found',
  // Tasks
  'task-not-found',
  'task-date-far',
  'task-not-open',
  'task-date-missing',
  'task-from-note',
  'task-conflict',
  'task-changed',
  'task-letter-deleted',
  // Trash
  'in-trash',
  'trash-letters-changed',
  'trash-letter-processing',
  'trash-letter-rescanned',
  'purge-incomplete',
  // Settings and AI
  'ai-key-changed',
  'analysis-release-changed',
  'analysis-hold-changed',
  'analysis-hold-not-released',
  // Questions about the letters
  'question-ai-key-missing',
  'question-held',
  'question-provider-auth',
  'question-provider-billing',
  'question-provider-busy',
  'question-provider-unreachable',
  'question-provider-refused',
  'question-model-unavailable',
  'question-provider-failed',
  'question-history-not-found',
  // Backup
  'backup-host-invalid',
  'backup-username-invalid',
  'backup-path-invalid',
  'backup-path-dot',
  'backup-share-required',
  'backup-share-invalid',
  'backup-password-invalid',
  'smb-password-leading-space',
  'backup-path-required',
  'backup-outside-home-network',
  'backup-nas-required',
  'backup-target-required',
  'backup-folder-missing',
  'backup-host-not-configured',
  'backup-host-outside-home-network',
  'backup-negotiation-failed',
  'backup-ssh-unreachable',
  'host-key-changed',
  'backup-tls-not-configured',
  'ftps-unavailable',
  'backup-tls-unreachable',
  'certificate-changed',
  'backup-running',
  'backup-incomplete',
  // Scanner
  'scanner-account-not-found',
  'unknown-host-key',
  // Calendar and CalDAV
  'calendar-username-colon',
  'calendar-input-invalid',
  'calendar-address-invalid',
  'calendar-required',
  'calendar-password-required',
  'calendar-old-entries',
  'calendar-removing',
  // Input checks of the shared schemas, run by the web app (input-issues.ts)
  'username-invalid',
  'password-too-short',
  'password-too-long',
  'display-name-required',
  'display-name-too-long',
  'display-name-invalid',
  'display-name-not-visible',
  'scanner-password-invalid',
  'ai-model-invalid',
  'ai-key-invalid',
] as const

export type ApiErrorCode = (typeof apiErrorCodes)[number]

export const apiErrorCodeSchema = z.enum(apiErrorCodes)

/**
 * Codes the web app acts on, kept as they were before #133 so that pages
 * loaded earlier still recognise them. Where one of them covers several
 * texts, the text's own code goes along as `messageCode`.
 */
export const apiErrorKinds = [
  'seen-changed',
  'in-trash',
  'csrf-invalid',
  'account-missing',
] as const

export type ApiErrorKind = (typeof apiErrorKinds)[number]

/** Values a text needs, e.g. a limit in megabytes or a name. */
export const apiErrorParamsSchema = z.record(
  z.string(),
  z.union([z.string(), z.number()]),
)

export type ApiErrorParams = z.infer<typeof apiErrorParamsSchema>

/**
 * The body of an error answer. Not strict: some answers carry more, e.g.
 * the current settings of a conflict.
 */
export const apiErrorSchema = z.object({
  message: z.string().min(1),
  code: z.string().optional(),
  messageCode: z.string().optional(),
  params: apiErrorParamsSchema.optional(),
})

export type ApiErrorBody = z.infer<typeof apiErrorSchema>
