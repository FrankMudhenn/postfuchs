import { z } from 'zod'
import { apiErrorSchema } from './api-errors.js'
import { documentTypeSchema } from './document-types.js'
import {
  documentFolderSchema,
  folderRefSchema,
  removedFolderSchema,
} from './folders.js'
import { letterDateStateSchema } from './letter-date.js'
import { letterStateSchema } from './letter-state.js'
import { inputIssueMessages } from './input-issues.js'
import { crossedReminderHintSchema } from './payments.js'
import { taskItemSchema } from './tasks.js'

export { isValidIban, normalizeIban } from './iban.js'
export * from './api-errors.js'
export * from './input-issues.js'
export * from './household.js'
export * from './history-events.js'
export * from './photos.js'
export * from './scanner.js'
export * from './storage.js'
export * from './backup.js'
export * from './backup-retention.js'
export * from './senders.js'
export * from './letter-state.js'

// Public via /api/status and /api/auth/session, so URLs with credentials are refused.
export const sourceUrlSchema = z
  .url({ protocol: /^https?$/u, normalize: true })
  .refine((value) => {
    // new URL instead of URL.parse: older browsers in the build target lack it.
    try {
      const url = new URL(value)
      return url.username === '' && url.password === ''
    } catch {
      return true // z.url already reports an invalid address.
    }
  })

export const statusResponseSchema = z.strictObject({
  status: z.enum(['ok', 'degraded']),
  version: z.string().min(1),
  sourceUrl: sourceUrlSchema,
  database: z.strictObject({
    ok: z.boolean(),
    migrationsApplied: z.int().nonnegative().nullable(),
    fts5: z.boolean(),
  }),
  analysisConfigured: z.boolean(),
  /** Whether ingestion runs and can read both scan folders (#17). */
  ingestionWorking: z.boolean(),
  /**
   * Requests since the start whose X-Forwarded-* headers came from a sender
   * not listed as trusted proxy, so they were ignored (#132).
   */
  untrustedForwarding: z.int().nonnegative(),
})

export type StatusResponse = z.infer<typeof statusResponseSchema>

export const usernameSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9._-]{3,32}$/u, {
    error: inputIssueMessages['username-invalid'],
  })

const passwordSchema = z
  .string()
  .min(10, { error: inputIssueMessages['password-too-short'] })
  .max(256, { error: inputIssueMessages['password-too-long'] })

export const credentialsSchema = z.strictObject({
  username: usernameSchema,
  password: passwordSchema,
})

export const displayNameMaxLength = 60

/** Hangul fillers: letters by category, but they show nothing. */
const blankFillers = /[\u115F\u1160\u3164\uFFA0]/gu

/**
 * The name PostFuchs shows for an account (#92). It is display text only:
 * never a sign-in credential, never unique, never compared with a username.
 * Control, format (e.g. bidi overrides), private-use and unassigned code
 * points as well as line and paragraph separators are refused.
 */
const displayNameSchema = z
  .string()
  .normalize('NFC')
  .trim()
  .min(1, { error: inputIssueMessages['display-name-required'] })
  .max(displayNameMaxLength, {
    error: inputIssueMessages['display-name-too-long'],
  })
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u, {
    error: inputIssueMessages['display-name-invalid'],
  })
  // Stacked combining marks ("Zalgo" text) spill over neighbouring lines.
  .regex(/^(?!.*\p{M}{3})/su, {
    error: inputIssueMessages['display-name-invalid'],
  })
  // Something must be visible: a letter or digit that is no blank filler.
  .refine((name) => /[\p{L}\p{N}]/u.test(name.replace(blankFillers, '')), {
    error: inputIssueMessages['display-name-not-visible'],
  })

const newAccountSchema = credentialsSchema.extend({
  displayName: displayNameSchema.optional(),
})

const invalidSetupCode = 'Bitte gib einen gültigen Einrichtungscode ein.'

export const setupCodeSchema = z
  .string()
  .trim()
  .min(24, invalidSetupCode)
  .max(128, invalidSetupCode)
  .regex(/^\S+$/u, invalidSetupCode)

export const accountSetupSchema = newAccountSchema.extend({
  setupCode: setupCodeSchema,
})

export const accountDeactivateSchema = z.strictObject({
  currentPassword: passwordSchema,
})

export const accountCreateSchema = newAccountSchema.extend(
  accountDeactivateSchema.shape,
)

export const displayNameChangeSchema = z.strictObject({
  displayName: displayNameSchema,
})

/**
 * The language an account chose for the interface (#133): the name of a
 * language folder of the web app, such as "de" or "en". The server does not
 * know which folders exist, so it only accepts this narrow pattern; the web
 * app falls back to German for a code it has no files for. Null means no
 * choice: the interface follows the device.
 */
export const languageCodeSchema = z.string().regex(/^[a-z]{2,3}$/u)

export const accountLanguageSchema = z.strictObject({
  language: languageCodeSchema.nullable(),
})
export type AccountLanguage = z.infer<typeof accountLanguageSchema>

export const passwordChangeSchema = z.strictObject({
  currentPassword: passwordSchema,
  newPassword: passwordSchema,
})

export const accountSchema = z.strictObject({
  id: z.int().positive(),
  username: z.string(),
  displayName: z.string(),
})

export const accountIdParamsSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[1-9][0-9]*$/u)
    .transform(Number)
    .pipe(accountSchema.shape.id),
})

export const accountListSchema = z.array(
  accountSchema.extend({ createdAt: z.string() }),
)

export const sessionGenerationHeader = 'x-postfuchs-session-generation'

/**
 * Request header with the ID of the account an open page belongs to (#209).
 * If it does not name the account of the session cookie, the server answers
 * 401; every protected write must carry it. Reads may leave it out, because
 * the browser loads previews, images and downloads without custom headers.
 */
export const accountHeader = 'x-postfuchs-account'

/** Marks a protected write without the account header: an outdated page. */
export const accountMissingCode = 'account-missing'

export const sessionResponseSchema = z.strictObject({
  setupRequired: z.boolean(),
  account: accountSchema.nullable(),
  csrfToken: z.string().min(1),
  /** The time zone the server counts its days in (#84), e.g. "Europe/Berlin". */
  timeZone: z.string().min(1),
  /** The source code URL configured for this instance (#94). */
  sourceUrl: sourceUrlSchema,
})

/**
 * Response header with the build of the web app the server ships (#102). An
 * open page compares it with its own build to notice an update. Not secret.
 */
export const buildHeader = 'x-postfuchs-build'

/**
 * Marks the server's rejection of a missing or invalid CSRF token. Only such a
 * 403 lets the web client fetch the current token and repeat a write.
 */
export const csrfInvalidCode = 'csrf-invalid'

export type Account = z.infer<typeof accountSchema>
export type SessionResponse = z.infer<typeof sessionResponseSchema>

export const documentSources = ['scan', 'privat'] as const
const documentSourceSchema = z.enum(documentSources)
export type DocumentSource = z.infer<typeof documentSourceSchema>

/**
 * The ways into PostFuchs (#15): the scan folder, "privat", and "Altbestand"
 * for old letters scanned later. "Altbestand" is a mark of its own on the
 * letter (`legacy`), independent of its source: a letter from "Altbestand"
 * has the source `scan`, and a private letter can be marked as well.
 */
export const intakes = ['scan', 'privat', 'altbestand'] as const
export const intakeSchema = z.enum(intakes)
export type Intake = z.infer<typeof intakeSchema>

/**
 * - `offen`: the claim to pay now (at most one per case)
 * - `ersetzt`: superseded by a newer letter of the same case
 * - `altbestand`: from an old letter scanned later (#15); counts as settled
 *   until the user opens it by hand or a newer letter of the case comes in
 * - `bezahlt`: paid, set by the user
 * - `nicht_zu_bezahlen`: settled without paying (direct debit, error), set by the user
 */
export const paymentStatuses = [
  'offen',
  'ersetzt',
  'altbestand',
  'bezahlt',
  'nicht_zu_bezahlen',
] as const
const paymentStatusSchema = z.enum(paymentStatuses)
export type PaymentStatus = z.infer<typeof paymentStatusSchema>

export const contractKinds = ['vertrag', 'versicherung'] as const
export const contractKindSchema = z.enum(contractKinds)

export const premiumIntervals = [
  'monatlich',
  'vierteljährlich',
  'halbjährlich',
  'jährlich',
  'einmalig',
] as const
export const premiumIntervalSchema = z.enum(premiumIntervals)
export type PremiumInterval = z.infer<typeof premiumIntervalSchema>

/** How contracts are grouped in the overview ("Art"). */
export const contractCategories = [
  'versicherung',
  'energie',
  'telekommunikation',
  'bank',
  'miete',
  'sonstiges',
] as const
export const contractCategorySchema = z.enum(contractCategories)
export type ContractCategory = z.infer<typeof contractCategorySchema>

const idSchema = z.int().positive()
const idString = z
  .string()
  .regex(/^[1-9][0-9]{0,14}$/u)
  .transform(Number)
  .pipe(idSchema)

/** Calendar date as stored in the database (YYYY-MM-DD). */
const calendarDateSchema = z.iso.date()

/** Letters above this page count wait for explicit release before OCR. */
export const maxAutoProcessedPages = 50

/**
 * Processing state shown in the filing list:
 * - `zu-viele-seiten`: the letter exceeds the automatic processing limit
 * - `in-arbeit`: text recognition or analysis is pending or running
 * - `wartet-auf-schluessel`: the analysis waits until an API key is set
 * - `analyse-angehalten`: the analysis is held (see `analysisHoldReasons`)
 * - `wartet`: the analysis waits for the waiting time after arrival (#170)
 * - `nicht-analysiert`: automatic analysis is off; the letter waits for a click
 * - `fehler`: text recognition or analysis failed
 * - `fertig`: everything that applies to the letter is done
 */
export const documentStatuses = [
  'zu-viele-seiten',
  'in-arbeit',
  'wartet-auf-schluessel',
  'analyse-angehalten',
  'wartet',
  'nicht-analysiert',
  'fehler',
  'fertig',
] as const
const documentStatusSchema = z.enum(documentStatuses)
export type DocumentStatus = z.infer<typeof documentStatusSchema>

/** Fields a user can correct by hand; listed in `userFields` once edited. */
const userEditableFields = [
  'letter_date',
  'doc_type',
  'sender',
  'summary',
  'case',
  'tags',
  // The letter's contracts: once assigned or detached by hand, the analysis
  // neither adds nor removes a contract link of this letter.
  'contract',
  // The invoice number, corrected with the letter's payment (#118).
  'invoice_number',
] as const
const userEditableFieldSchema = z.enum(userEditableFields)
export type UserEditableField = z.infer<typeof userEditableFieldSchema>

export const documentPageSize = 50
export const documentPageSizes = [20, 50, 100] as const
const documentPageSizeSchema = z.literal(documentPageSizes)
export const maxTagLength = 200

/**
 * Filters of the filing list. They are also the query parameters of the
 * page address, so a view can be bookmarked.
 */
const documentListFilters = z.object({
  q: z.string().trim().max(200).optional(),
  absender: idString.optional(),
  typ: documentTypeSchema.optional(),
  ordner: z.union([idString, z.literal('ohne')]).optional(),
  jahr: z
    .string()
    .regex(/^\d{4}$/u)
    .optional(),
  status: documentStatusSchema.optional(),
  quelle: documentSourceSchema.optional(),
  /** Only letters from "Altbestand" (`ja`) or only the others (`nein`). */
  altbestand: z.enum(['ja', 'nein']).optional(),
  /** Only letters with an open task (#104). */
  aufgabe: z.literal('offen').optional(),
  vorgang: idString.optional(),
})

export function createDocumentListQuerySchema(
  isStoredTag: (name: string) => boolean = () => false,
) {
  return documentListFilters.extend({
    seite: z
      .string()
      .regex(/^[1-9][0-9]{0,5}$/u)
      .transform(Number)
      .pipe(z.int().max(100_000))
      .optional(),
    groesse: z
      .enum(documentPageSizes.map(String))
      .transform(Number)
      .pipe(documentPageSizeSchema)
      .optional(),
    schlagwort: z
      .string()
      .trim()
      .min(1)
      // Older versions stored analysis tags without a length limit.
      .refine((name) => name.length <= maxTagLength || isStoredTag(name))
      .optional(),
  })
}

export const documentListQuerySchema = createDocumentListQuerySchema()

const tagRefSchema = z.strictObject({
  id: idSchema,
  name: z.string(),
})

const documentTagSchema = tagRefSchema.extend({
  origin: z.enum(['ai', 'user']),
})

/**
 * Photos too small or blurred for reliable text recognition (#26), shown as
 * "Qualität unsicher". Only for letters whose text was recognised.
 */
export const qualityWarnings = ['small', 'blurry'] as const
const qualityWarningSchema = z.enum(qualityWarnings)
export type QualityWarning = z.infer<typeof qualityWarningSchema>

/**
 * The user's decisions about a letter's analysis, counted (#293). A click
 * that lets the letter go to the analysis sends the count its page showed;
 * the server refuses it once trash, restore, "Doch privat", "Ohne Analyse
 * ablegen" or another release changed the count.
 */
export const analysisRevisionSchema = z.int().nonnegative()

/** The letter revision carried by every click that releases it (#293). */
export const analysisClickSchema = z.strictObject({
  revision: analysisRevisionSchema,
})
export type AnalysisClick = z.infer<typeof analysisClickSchema>

const documentListItemSchema = z.strictObject({
  id: idSchema,
  letterDate: z.string().nullable(),
  receivedAt: z.string(),
  docType: documentTypeSchema.nullable(),
  sender: z.strictObject({ id: idSchema, name: z.string() }).nullable(),
  summary: z.string().nullable(),
  originalFileName: z.string(),
  source: documentSourceSchema,
  /** Marked as "Altbestand" (#15). */
  legacy: z.boolean(),
  status: documentStatusSchema,
  qualityWarning: qualityWarningSchema.nullable(),
  caseId: idSchema.nullable(),
  letterState: letterStateSchema,
  /** The letter's own open payment, for a link to the to-do page (#86). */
  openPaymentId: idSchema.nullable(),
  /** The letter's first open task, for a link to it (#104). */
  openTaskId: idSchema.nullable(),
  /** The letter that task belongs to: another of the case for a reminder. */
  openTaskDocumentId: idSchema.nullable(),
  tags: z.array(tagRefSchema),
  folders: z.array(folderRefSchema),
})
export type DocumentListItem = z.infer<typeof documentListItemSchema>

/**
 * Letters by number, for the basket in the filing (#291): `ids` is a
 * comma-separated list of at most 500 distinct letter numbers.
 */
export const documentSelectionQuerySchema = z.strictObject({
  ids: z
    .string()
    .regex(/^[1-9][0-9]{0,14}(?:,[1-9][0-9]{0,14}){0,499}$/u)
    .transform((value) => value.split(',').map(Number))
    .pipe(
      z
        .array(idSchema)
        .refine((ids) => new Set(ids).size === ids.length, 'duplicate id'),
    ),
})

/**
 * The letters of the selection that the filing shows, in the order asked
 * for. Letters in the trash and unknown numbers are left out.
 */
export const documentSelectionResponseSchema = z.strictObject({
  items: z.array(
    documentListItemSchema.extend({
      /** The count "Analysieren" sends back for this letter (#293). */
      analysisRevision: analysisRevisionSchema,
    }),
  ),
})
export type DocumentSelectionResponse = z.infer<
  typeof documentSelectionResponseSchema
>

export const documentListResponseSchema = z.strictObject({
  items: z.array(documentListItemSchema),
  total: z.int().nonnegative(),
  page: z.int().positive(),
  pageSize: documentPageSizeSchema,
  pageCount: z.int().positive(),
  refresh: z.enum(['soon', 'later']).nullable(),
})
export type DocumentListResponse = z.infer<typeof documentListResponseSchema>

const caseSummarySchema = z.strictObject({
  id: idSchema,
  title: z.string(),
  status: z.enum(['offen', 'erledigt']),
  documentCount: z.int().nonnegative(),
})
export type CaseSummary = z.infer<typeof caseSummarySchema>

export const caseChoiceSchema = caseSummarySchema.extend({
  sender: documentListItemSchema.shape.sender,
  lastLetter: documentListItemSchema
    .pick({ id: true, letterDate: true, receivedAt: true, docType: true })
    .nullable(),
  state: letterStateSchema,
})
export type CaseChoice = z.infer<typeof caseChoiceSchema>

export const caseChoicesResponseSchema = z.strictObject({
  cases: z.array(caseChoiceSchema),
})
export type CaseChoicesResponse = z.infer<typeof caseChoicesResponseSchema>

export const filterOptionsSchema = z.strictObject({
  senders: z.array(z.strictObject({ id: idSchema, name: z.string() })),
  tags: z.array(tagRefSchema),
  years: z.array(z.string()),
  cases: z.array(caseSummarySchema),
})
export type FilterOptions = z.infer<typeof filterOptionsSchema>

const analysisCostSchema = z.strictObject({
  knownMicroUsd: z.int().nonnegative(),
  unknownRuns: z.int().nonnegative(),
  runs: z.int().nonnegative(),
  pricedRuns: z.int().nonnegative(),
})
export type AnalysisCost = z.infer<typeof analysisCostSchema>

export const analysisMaxPdfBytes = 20 * 1024 * 1024
const analysisErrorDetailsSchema = z.strictObject({
  code: z.string(),
  automatic: z.boolean(),
  sentBefore: z.boolean(),
})
export type AnalysisErrorDetails = z.infer<typeof analysisErrorDetailsSchema>

export const documentDetailSchema = z.strictObject({
  id: idSchema,
  letterDate: z.string().nullable(),
  /** Read from the letter, read uncertainly, or only the arrival day. */
  letterDateState: letterDateStateSchema,
  receivedAt: z.string(),
  docType: documentTypeSchema.nullable(),
  sender: z.strictObject({ id: idSchema, name: z.string() }).nullable(),
  summary: z.string().nullable(),
  originalFileName: z.string(),
  source: documentSourceSchema,
  /** Marked as "Altbestand" (#15). */
  legacy: z.boolean(),
  status: documentStatusSchema,
  letterState: letterStateSchema,
  ocrStatus: z.enum(['pending', 'running', 'complete', 'error', 'skipped']),
  analysisStatus: z.enum([
    'pending',
    'running',
    'complete',
    'error',
    'skipped',
  ]),
  analysisCost: analysisCostSchema.nullable(),
  /**
   * While the letter waits for the waiting time after its arrival (#170):
   * when it goes to the analysis by itself (ISO timestamp, UTC).
   */
  analysisWaitsUntil: z.string().nullable(),
  /** The count a click to analyse sends back (#293). */
  analysisRevision: analysisRevisionSchema,
  /**
   * The letter's content was handed to an AI provider at least once (#170);
   * a letter marked private afterwards says so honestly.
   */
  sentToProvider: z.boolean(),
  processingError: z.string().nullable(),
  // Missing in an answer of an older server: null, the sentence stands.
  processingErrorCode: z.string().nullable().catch(null),
  qualityWarning: qualityWarningSchema.nullable(),
  // Why the analysis failed, in plain words (only when it failed).
  analysisError: z.string().nullable(),
  analysisErrorDetails: analysisErrorDetailsSchema.nullable().catch(null),
  canRetry: z.boolean(),
  /**
   * The analysis cannot work with this letter's PDF (signed, protected or
   * too large); it can be filed without one instead (#49).
   */
  canFileWithoutAnalysis: z.boolean(),
  /** Filed without an analysis (#49); it never goes to a provider. */
  filedWithoutAnalysis: z.boolean(),
  hasPdf: z.boolean(),
  pageCount: z.int().nonnegative().nullable(),
  /** The counted pages while held by the automatic processing limit. */
  heldPageCount: z.int().positive().nullable(),
  userFields: z.array(userEditableFieldSchema),
  tags: z.array(documentTagSchema),
  folders: z.array(documentFolderSchema),
  removedFolders: z.array(removedFolderSchema),
  case: caseSummarySchema
    .extend({
      documents: z.array(
        z.strictObject({
          id: idSchema,
          letterDate: z.string().nullable(),
          receivedAt: z.string(),
          docType: documentTypeSchema.nullable(),
          senderName: z.string().nullable(),
          summary: z.string().nullable(),
          letterState: letterStateSchema,
        }),
      ),
    })
    .nullable(),
  contracts: z.array(
    z.strictObject({
      id: idSchema,
      category: contractCategorySchema,
      title: z.string().nullable(),
      providerName: z.string(),
      endedOn: z.string().nullable(),
    }),
  ),
  /**
   * A letter written on behalf of someone else's claim (debt collector,
   * lawyer): the original creditor, if the letter names one, and whether the
   * letter's case holds a letter of that creditor. Null for other letters.
   */
  onBehalf: z
    .strictObject({
      creditor: z.strictObject({ id: idSchema, name: z.string() }).nullable(),
      creditorCaseFound: z.boolean(),
    })
    .nullable(),
  /**
   * Payments of the letter in any status, then the open payments of its case
   * from other letters (#86), each with a link to the to-do page.
   */
  payments: z.array(
    z.strictObject({
      id: idSchema,
      documentId: idSchema,
      status: paymentStatusSchema,
      /**
       * As on the to-do page: the amount of the letter, the remainder the
       * user confirmed (#35), or for a paid payment what was paid.
       */
      amountCents: z.int(),
      currency: z.string(),
      recipient: z.string(),
      dueDate: z.string().nullable(),
    }),
  ),
  /** The letter's tasks (#104) in any state, earliest date first. */
  tasks: z.array(taskItemSchema),
  /**
   * The user removed the letter's payment (#118): the analysis adds none
   * any more; only the user can add one.
   */
  paymentDismissed: z.boolean(),
  /** The hint stays on the reminder's letter even after dismissal. */
  crossedHint: crossedReminderHintSchema.nullable(),
  /** The user can still undo opening this letter's crossed reminder. */
  crossedOpened: z.boolean(),
})
export type DocumentDetail = z.infer<typeof documentDetailSchema>

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === '' ? null : value))
    .nullable()

/** A correction by hand. Only the given fields change. */
export const documentUpdateSchema = z
  .strictObject({
    letterDate: calendarDateSchema.nullable(),
    docType: documentTypeSchema.nullable(),
    senderName: optionalText(200),
    /** Assigns the letter to a known sender (e.g. dropped onto it). */
    senderId: idSchema,
    summary: optionalText(2000),
  })
  .partial()
  .refine((update) => Object.keys(update).length > 0)
  .refine((update) => !('senderName' in update && 'senderId' in update))
export type DocumentUpdate = z.input<typeof documentUpdateSchema>

const tagNameSchema = z.string().trim().min(1).max(100)

export const tagAssignmentSchema = z.union([
  z.strictObject({ tagId: idSchema }),
  z.strictObject({ newName: tagNameSchema }),
  // Older clients also file letters in folders by name.
  z.strictObject({ name: tagNameSchema }),
])
export type TagAssignment = z.infer<typeof tagAssignmentSchema>

// The old tag editor also removed folders through this route.
export const tagRemovalQuerySchema = z.strictObject({
  ifKind: z.literal('tag').optional(),
})

/** Marks a letter as "Altbestand" or takes it out again (#15). */
export const documentLegacyUpdateSchema = z.strictObject({
  legacy: z.boolean(),
})

/** Assign a letter to an existing case, a new case (by title), or none. */
export const caseAssignmentSchema = z.union([
  z.strictObject({ caseId: idSchema.nullable() }),
  z.strictObject({
    title: z.string().trim().min(1).max(200),
    requestId: z
      .string()
      .regex(/^[a-f0-9]{32}$/u)
      .optional(),
  }),
])
export type CaseAssignment = z.infer<typeof caseAssignmentSchema>

export const documentIdParamsSchema = z.strictObject({ id: idString })
export const documentFolderParamsSchema = documentIdParamsSchema.extend({
  folderId: idString,
})
export const documentTagParamsSchema = z.strictObject({
  id: idString,
  tagId: idString,
})
export const documentPageParamsSchema = z.strictObject({
  id: idString,
  page: z
    .string()
    .regex(/^[1-9][0-9]{0,3}$/u)
    .transform(Number),
})

/**
 * The recognized text of a letter, one entry per page (#146). Empty while
 * there is no recognized text (not yet done, failed, or no text).
 */
export const documentTextSchema = z.strictObject({
  pages: z.array(z.string()),
})

export const uploadResponseSchema = z.strictObject({
  fileName: z.string(),
  source: documentSourceSchema,
  /** Put into the "Altbestand" folder (#15). */
  legacy: z.boolean(),
})

/** Largest PDF accepted by the upload (50 MB). */
export const maxUploadBytes = 50 * 1024 * 1024

/**
 * Problems of the ingestion shown on every page (#17). Problems of a whole
 * scan folder name the folder; problems of single entries in it also carry
 * the entry's name; the text recognition problems carry a count.
 */
export const ingestionFolderProblems = [
  'scan-folder-unavailable',
  'scan-folder-unreadable',
  'handover-unusable',
  'handover-lost',
] as const
export const ingestionEntryProblems = [
  'unreadable',
  'not-movable',
  'link',
  'hard-link',
  'folder',
  'special',
  'archive-failed',
  'archive-no-room',
] as const
/**
 * Problems of the SFTP receiver (#68). Login problems carry a count; file
 * problems name the file and folder the scanner sent.
 */
export const scannerProblems = [
  'scanner-login-failed',
  'scanner-account-disabled',
  'scanner-login-blocked',
  'scanner-negotiation-failed',
  'scanner-file-too-large',
  'scanner-file-unsupported',
  'scanner-upload-aborted',
  'scanner-disk-full',
  'scanner-folder-blocked',
] as const
const ingestionProblemKinds = [
  ...ingestionFolderProblems,
  ...ingestionEntryProblems,
  ...scannerProblems,
  'ingestion-stopped',
  'ocr-waiting',
  'ocr-retrying',
  'ocr-failed',
] as const
const ingestionProblemKindSchema = z.enum(ingestionProblemKinds)

/** Longest entry name shown, in characters, including the closing "…". */
export const maxShownFileNameLength = 120

const ingestionProblemSchema = z.strictObject({
  kind: ingestionProblemKindSchema,
  folder: intakeSchema.nullable(),
  /** Already shortened and free of control characters; show as text only. */
  fileName: z
    .string()
    .min(1)
    .max(maxShownFileNameLength * 2)
    .nullable(),
  since: z.iso.datetime().nullable(),
  count: z.int().positive().nullable(),
})
export type IngestionProblem = z.infer<typeof ingestionProblemSchema>

export const ingestionStatusSchema = z.strictObject({
  working: z.boolean(),
  lastIngestedAt: z.iso.datetime().nullable(),
  problems: z.array(ingestionProblemSchema),
  /** Entry problems beyond those listed. */
  moreProblems: z.int().nonnegative(),
  /** Whether an "Altbestand" folder is set up, so uploads can go there (#15). */
  legacyFolder: z.boolean(),
  /**
   * Letters in the trash whose file was scanned again (#81): the scan was
   * not filed twice, the user can restore the letter instead.
   */
  rescannedInTrash: z.int().nonnegative(),
})
export type IngestionStatus = z.infer<typeof ingestionStatusSchema>

export const aiProviders = ['anthropic', 'openai'] as const
export const aiProviderSchema = z.enum(aiProviders)
export type AiProvider = z.infer<typeof aiProviderSchema>

export const aiCostOverviewSchema = z.strictObject({
  currency: z.literal('USD'),
  priceListAsOf: calendarDateSchema,
  months: z
    .array(
      z.strictObject({
        month: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u),
        providers: z.array(
          z.strictObject({
            provider: aiProviderSchema,
            cost: analysisCostSchema,
          }),
        ),
      }),
    )
    .max(12),
})
export type AiCostOverview = z.infer<typeof aiCostOverviewSchema>

export const aiModelSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/u, {
    error: inputIssueMessages['ai-model-invalid'],
  })

/**
 * Models PostFuchs recommends, per provider, in the order shown. Each reads
 * PDFs and answers in a fixed structure with an adjustable effort (sources:
 * platform.claude.com/docs/en/build-with-claude/pdf-support and
 * /structured-outputs; developers.openai.com/api/docs/models and
 * /guides/pdf-files, as of 2026-11-22). `note` says in half a sentence what
 * the model is good for and whether it is cheap or expensive.
 */
export const recommendedAiModels = {
  anthropic: [
    {
      id: 'claude-opus-5-5',
      note: 'gründlich, auch bei schwierigen Briefen; mittlerer Preis',
    },
    {
      id: 'claude-sonnet-5-5',
      note: 'schnell und gut für die meisten Briefe; günstiger',
    },
    {
      id: 'claude-haiku-5-5',
      note: 'sehr schnell, für einfache Briefe; sehr günstig',
    },
  ],
  openai: [
    {
      id: 'gpt-6.2-sol',
      note: 'gut für die meisten Briefe; günstig',
    },
    {
      id: 'gpt-6.2-astra',
      note: 'das stärkste Modell von OpenAI; teuer',
    },
    {
      id: 'gpt-6-luna',
      note: 'sehr schnell, für einfache Briefe; sehr günstig',
    },
  ],
} as const satisfies Record<AiProvider, readonly { id: string; note: string }[]>

/** At most this many models from a provider's own list reach the page. */
export const maxListedAiModels = 100

/**
 * The models a provider offers for the stored key, already filtered to those
 * that can analyse letters. Without a usable key, or when the provider cannot
 * be asked, the list is empty and `problem` says why.
 */
export const aiModelListSchema = z.strictObject({
  models: z.array(aiModelSchema).max(maxListedAiModels),
  // "rejected": the provider refused the key or the list for it (lasting);
  // "failed": the provider could not be reached or had a fault (passing).
  problem: z.enum(['no_key', 'unreadable', 'rejected', 'failed']).nullable(),
})
export type AiModelList = z.infer<typeof aiModelListSchema>

export const aiApiKeySchema = z
  .string()
  .trim()
  .regex(/^[\x21-\x7e]{20,512}$/u, {
    error: inputIssueMessages['ai-key-invalid'],
  })

export const aiProviderParamsSchema = z.strictObject({
  provider: aiProviderSchema,
})

export const aiSettingsPatchSchema = z
  .strictObject({
    activeProvider: aiProviderSchema.optional(),
    models: z
      .strictObject({
        anthropic: aiModelSchema.optional(),
        openai: aiModelSchema.optional(),
      })
      .optional(),
  })
  .refine(
    ({ activeProvider, models }) =>
      activeProvider !== undefined ||
      models?.anthropic !== undefined ||
      models?.openai !== undefined,
  )
export type AiSettingsPatch = z.infer<typeof aiSettingsPatchSchema>

export const aiKeyUpdateSchema = z.strictObject({ apiKey: aiApiKeySchema })

/**
 * A change counter of the AI settings: every write to the provider, the
 * models, the automatic analysis, the waiting time or a key raises it by one.
 * It names a stored change (for `ifKey` and the note that something changed
 * meanwhile); pages order answers by `served`, not by it (#297).
 */
export const aiRevisionSchema = z.int().nonnegative()

const aiBootSchema = z.string().min(1).max(64)

/** The letter and the provider choice the user saw before confirming. */
export const reanalysisClickSchema = analysisClickSchema.extend({
  settings: z.strictObject({
    boot: aiBootSchema,
    revision: aiRevisionSchema,
    activeProvider: aiProviderSchema,
  }),
})
export type ReanalysisClick = z.infer<typeof reanalysisClickSchema>

/**
 * Deleting a key (#297): `ifKey` names the key state the page showed
 * (`keyRevision`), so an old click never deletes a key saved after it.
 * `any` deletes whatever key is stored, for a page that cannot tell.
 */
export const aiKeyDeleteQuerySchema = z.strictObject({
  ifKey: z.union([
    z.literal('any'),
    z
      .string()
      .regex(/^(0|[1-9][0-9]{0,14})$/u)
      .transform(Number),
  ]),
})

/**
 * "Erneut versuchen" names the hold it was shown for (#297) and the analysis
 * revision of its letter (#293).
 */
export const aiHoldRetrySchema = z.strictObject({
  run: idSchema,
  revision: analysisRevisionSchema,
})

const aiChangeSchema = z
  .strictObject({ at: z.string(), by: z.string().nullable() })
  .nullable()

const aiProviderSettingsSchema = z.strictObject({
  model: z.string(),
  defaultModel: z.string(),
  // "settings": stored in PostFuchs; "environment": ANTHROPIC_API_KEY on the
  // server; "unreadable": stored, but the server can no longer decrypt it.
  keySource: z.enum(['settings', 'environment', 'unreadable']).nullable(),
  // Whether ANTHROPIC_API_KEY would take over once the stored key is deleted.
  environmentFallback: z.boolean(),
  // Only ever the last four characters of a stored key.
  keyHint: z.string().max(4).nullable(),
  keyChanged: aiChangeSchema,
  // The `revision` of the last change to this provider's key (0: never).
  keyRevision: aiRevisionSchema,
})

const aiKeyProblems = ['auth', 'billing', 'model_unavailable'] as const

/**
 * Why the analysis is held: the provider rejected the format of PostFuchs'
 * request, the balance at the provider is used up, or the connection broke
 * off after a letter was sent, so it is unclear whether it arrived (an
 * outage). Every other letter would fail the same way, so they wait until
 * this is resolved.
 */
export const analysisHoldReasons = [
  'request_format',
  'billing',
  'receipt_unknown',
  // A restart cut a transmission off: unclear whether it arrived (#212).
  'request_interrupted',
] as const

/** Longest waiting time before the analysis: one week (#170). */
export const analysisDelayMaxMinutes = 10_080

/**
 * When letters go to the analysis by themselves (#170). `automatic: false`
 * sends a letter only after a click; otherwise a letter goes once
 * `delayMinutes` have passed since its arrival (0: right away).
 */
export const analysisPolicySchema = z.strictObject({
  automatic: z.boolean(),
  delayMinutes: z.int().min(0).max(analysisDelayMaxMinutes),
})
export type AnalysisPolicy = z.infer<typeof analysisPolicySchema>

const waitingStampSchema = z.string().regex(/^[a-f0-9]{64}$/u)

export const analysisPolicyPatchSchema = z
  .strictObject({
    ...analysisPolicySchema.shape,
    // Approve only the letters and timing the page showed.
    ifWaiting: waitingStampSchema,
    // An empty queue has no stamp, but the provider or delay may change.
    ifRevision: aiRevisionSchema,
    // Preparing a delay while off must never shorten a running delay.
    ifAutomatic: z.literal(false),
  })
  .partial()
  .refine(
    ({ automatic, delayMinutes, ifWaiting, ifRevision, ifAutomatic }) =>
      (automatic !== undefined || delayMinutes !== undefined) &&
      (automatic === true ||
        (ifWaiting === undefined && ifRevision === undefined)) &&
      (ifAutomatic === undefined || automatic === undefined),
  )
export type AnalysisPolicyPatch = z.infer<typeof analysisPolicyPatchSchema>

/** Letters to analyse by hand (#170), e.g. selected in the list. */
export const analyzeDocumentsSchema = z.strictObject({
  // Each letter with the count the basket showed for it (#293).
  letters: z
    .array(z.strictObject({ id: idSchema, revision: analysisRevisionSchema }))
    .min(1)
    .max(500)
    // The same letter twice counts once; with two revisions it is unclear.
    .refine(
      (letters) =>
        new Set(letters.map(({ id }) => id)).size ===
        new Set(letters.map(({ id, revision }) => `${id}:${revision}`)).size,
      'conflicting revisions',
    ),
})

/** Why "Analysieren" left a letter out (#292). */
export const analyzeSkipReasons = [
  // Not in the filing: in the trash or unknown.
  'gone',
  // Private letters never go to a provider.
  'private',
  // Held for having too many pages until released at the letter.
  'too-many-pages',
  // Text recognition failed or was skipped.
  'unreadable',
  // Text recognition has not finished.
  'reading',
  // Released before and still waiting for its turn (e.g. while on hold).
  'already-queued',
  // The analysis runs right now.
  'running',
  // Analysed already.
  'done',
  // The analysis failed.
  'failed',
  // Any other letter that does not wait for the analysis.
  'not-waiting',
  // Waits for the analysis, but was changed since the basket showed it, e.g.
  // put in the trash and restored (#293).
  'changed',
] as const
export type AnalyzeSkipReason = (typeof analyzeSkipReasons)[number]

export const analyzeDocumentsResultSchema = z.strictObject({
  // Letters that now go to the analysis (the others did not qualify).
  queued: z.int().nonnegative(),
  // The same letters by number, and the others with the reason (#292).
  queuedIds: z.array(idSchema),
  skipped: z.array(
    z.strictObject({ id: idSchema, reason: z.enum(analyzeSkipReasons) }),
  ),
})
export type AnalyzeDocumentsResult = z.infer<
  typeof analyzeDocumentsResultSchema
>

export const aiSettingsSchema = z.strictObject({
  revision: aiRevisionSchema,
  // When the server read this state (#297): `boot` names the server's run
  // (a random name, no time), `seq` counts the states it handed out in that
  // run. Pages order answers by it; `revision` only names a stored change.
  served: z.strictObject({
    boot: aiBootSchema,
    seq: z.int().positive(),
  }),
  activeProvider: aiProviderSchema,
  analysis: analysisPolicySchema,
  analysisReady: z.boolean(),
  // Letters whose analysis waits to start (without a key: for the key).
  waitingDocuments: z.int().nonnegative(),
  // Only while off, and only for letters newly released by switching on.
  automaticRelease: z
    .strictObject({
      dueNow: z.int().nonnegative(),
      dueLater: z.int().nonnegative(),
      stamp: waitingStampSchema,
    })
    .optional(),
  // Letters that failed on the key, the balance or the model, by the most
  // common of these reasons; they are tried again after a change.
  keyProblem: z
    .strictObject({
      code: z.enum(aiKeyProblems),
      documents: z.int().positive(),
    })
    .nullable(),
  // Held analysis: waiting letters are not sent until this is resolved.
  // `run` names the attempt that caused it; `retrying`: its letter is
  // already on its way again and has no answer yet; `revision`: the analysis
  // revision of its letter, which "Erneut versuchen" sends back (#293).
  analysisHold: z
    .strictObject({
      reason: z.enum(analysisHoldReasons),
      run: idSchema,
      retrying: z.boolean(),
      revision: analysisRevisionSchema,
    })
    .nullable(),
  changed: aiChangeSchema,
  providers: z.strictObject({
    anthropic: aiProviderSettingsSchema,
    openai: aiProviderSettingsSchema,
  }),
})

export type AiSettings = z.infer<typeof aiSettingsSchema>

/**
 * A refused delete or retry (409, #297): the error and the state the
 * refusal was decided on, taken over like any other answer. Not strict
 * (unlike the settings in it), so further error fields never cost a page
 * the state.
 */
export const aiSettingsConflictSchema = apiErrorSchema.extend({
  settings: aiSettingsSchema,
})

export const aiKeyCheckResults = [
  'ok',
  'model_missing',
  'no_key',
  'unreadable',
  'no_permission',
  'auth',
  'billing',
  'rate_limit',
  'network',
  'server_error',
  'unknown',
] as const

export const aiKeyCheckSchema = z.strictObject({
  result: z.enum(aiKeyCheckResults),
  model: z.string().optional(),
  message: z.string().min(1),
})

export type AiKeyCheck = z.infer<typeof aiKeyCheckSchema>

/**
 * Contract details a user can set by hand; listed in a contract's
 * `userFields` once edited. The analysis never changes them again.
 */
export const contractUserFields = [
  'category',
  'title',
  'provider',
  'contract_number',
  'premium',
  'end_date',
  'notice_period',
  'next_premium_change',
  'notes',
] as const
const contractUserFieldSchema = z.enum(contractUserFields)
export type ContractUserField = z.infer<typeof contractUserFieldSchema>

/** Contract details the analysis read but marked as uncertain. */
export const contractUncertainFields = [
  'contract_number',
  'premium',
  'end_date',
  'notice_period',
  'next_premium_change',
] as const
const contractUncertainFieldSchema = z.enum(contractUncertainFields)
export type ContractUncertainField = z.infer<
  typeof contractUncertainFieldSchema
>

/** Largest premium accepted by hand: 1,000,000.00 (in cents). */
const maxPremiumCents = 100_000_000

const contractFields = {
  category: contractCategorySchema,
  providerName: z.string().trim().min(1).max(200),
  title: optionalText(200),
  contractNumber: optionalText(100),
  premiumCents: z.int().nonnegative().max(maxPremiumCents).nullable(),
  premiumInterval: premiumIntervalSchema.nullable(),
  endDate: calendarDateSchema.nullable(),
  noticePeriod: optionalText(200),
  nextPremiumChange: calendarDateSchema.nullable(),
  notes: optionalText(2000),
}

/** A contract created by hand: category and provider are required. */
export const contractCreateSchema = z.strictObject({
  ...contractFields,
  title: contractFields.title.optional(),
  contractNumber: contractFields.contractNumber.optional(),
  premiumCents: contractFields.premiumCents.optional(),
  premiumInterval: contractFields.premiumInterval.optional(),
  endDate: contractFields.endDate.optional(),
  noticePeriod: contractFields.noticePeriod.optional(),
  nextPremiumChange: contractFields.nextPremiumChange.optional(),
  notes: contractFields.notes.optional(),
})
export type ContractCreate = z.input<typeof contractCreateSchema>

/**
 * A correction by hand. Only the given fields change. `endedOn` marks the
 * contract as ended on that day; `null` makes it a running contract again.
 */
export const contractUpdateSchema = z
  .strictObject({ ...contractFields, endedOn: calendarDateSchema.nullable() })
  .partial()
  .refine((update) => Object.keys(update).length > 0)
export type ContractUpdate = z.input<typeof contractUpdateSchema>

/** Merges the contract `sourceId` into the contract of the address. */
export const contractMergeSchema = z.strictObject({ sourceId: idSchema })

export const contractIdParamsSchema = z.strictObject({ id: idString })
export const documentContractParamsSchema = z.strictObject({
  id: idString,
  contractId: idString,
})

const contractSummarySchema = z.strictObject({
  id: idSchema,
  category: contractCategorySchema,
  title: z.string().nullable(),
  provider: z.strictObject({ id: idSchema, name: z.string() }),
  contractNumber: z.string().nullable(),
  premiumCents: z.int().nonnegative().nullable(),
  premiumInterval: premiumIntervalSchema.nullable(),
  endDate: z.string().nullable(),
  noticePeriod: z.string().nullable(),
  nextPremiumChange: z.string().nullable(),
  endedOn: z.string().nullable(),
  documentCount: z.int().nonnegative(),
  openPaymentCount: z.int().nonnegative(),
  userFields: z.array(contractUserFieldSchema),
  uncertainFields: z.array(contractUncertainFieldSchema),
})
export type ContractSummary = z.infer<typeof contractSummarySchema>

export const contractListSchema = z.array(contractSummarySchema)

export const contractDetailSchema = contractSummarySchema.extend({
  notes: z.string().nullable(),
  // Newest letter first.
  documents: z.array(
    z.strictObject({
      id: idSchema,
      letterDate: z.string().nullable(),
      receivedAt: z.string(),
      docType: documentTypeSchema.nullable(),
      senderName: z.string().nullable(),
      summary: z.string().nullable(),
      letterState: letterStateSchema,
    }),
  ),
  // Open payments of the contract's letters and of their cases.
  openPayments: z.array(
    z.strictObject({
      id: idSchema,
      documentId: idSchema,
      /**
       * What is to pay, as on the to-do page: the amount of the letter, or
       * the remainder the user confirmed for a reminder after a payment (#35).
       */
      amountCents: z.int(),
      currency: z.string(),
      recipient: z.string(),
      dueDate: z.string().nullable(),
      dunningLevel: z.int().nonnegative(),
    }),
  ),
})
export type ContractDetail = z.infer<typeof contractDetailSchema>
export * from './letter-date.js'
export * from './calendar-days.js'
export * from './calendar-time.js'
export * from './deferral.js'
export * from './payments.js'
export * from './notes.js'
export * from './document-types.js'
export * from './folders.js'
export * from './tasks.js'
export * from './calendar-sync.js'
export * from './questions.js'
export * from './trash.js'
export * from './transfers.js'
export { giroCodePayload, singleLine } from './girocode.js'
