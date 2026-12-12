import { z } from 'zod'
import { letterStateSchema } from './letter-state.js'
import { transferRefSchema } from './transfers.js'

const idSchema = z.int().positive()
const idString = z
  .string()
  .regex(/^[1-9][0-9]{0,14}$/u)
  .transform(Number)
  .pipe(idSchema)

/** What kind of sender writes ("Art"). */
export const senderKinds = [
  'firma',
  'behoerde',
  'versicherung',
  'bank',
  'inkasso_anwalt',
  'privatperson',
  'sonstiges',
] as const
export const senderKindSchema = z.enum(senderKinds)
export type SenderKind = z.infer<typeof senderKindSchema>

/** Labels for the interface. */
export const senderKindLabels: Record<SenderKind, string> = {
  firma: 'Firma',
  behoerde: 'Behörde',
  versicherung: 'Versicherung',
  bank: 'Bank',
  inkasso_anwalt: 'Inkasso oder Anwalt',
  privatperson: 'Privatperson',
  sonstiges: 'Sonstiges',
}

/** Details of a sender the user can set by hand; listed once set. */
export const senderUserFields = [
  'name',
  'kind',
  'address',
  'phone',
  'email',
  'website',
  'notes',
] as const
const senderUserFieldSchema = z.enum(senderUserFields)
export type SenderUserField = z.infer<typeof senderUserFieldSchema>

/** Details the analysis reads from the letters (newest letter wins). */
export const senderDetailFields = [
  'kind',
  'address',
  'phone',
  'email',
  'website',
] as const
export type SenderDetailField = (typeof senderDetailFields)[number]

/** Reference numbers the household has with a sender. */
export const senderReferenceKinds = ['customer', 'contract', 'file'] as const
export const senderReferenceKindSchema = z.enum(senderReferenceKinds)
export type SenderReferenceKind = z.infer<typeof senderReferenceKindSchema>

const senderRef = z.strictObject({ id: idSchema, name: z.string() })

export const senderListQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  art: senderKindSchema.optional(),
})
export type SenderListQuery = z.input<typeof senderListQuerySchema>

export const senderSummarySchema = z.strictObject({
  id: idSchema,
  name: z.string(),
  kind: senderKindSchema.nullable(),
  /** Other spellings the sender appears under. */
  aliases: z.array(z.string()),
  documentCount: z.int().nonnegative(),
  openPaymentCount: z.int().nonnegative(),
  /** Letter date (or receipt day) of the newest letter. */
  lastLetterDate: z.string().nullable(),
  /** Open suggestions to merge this sender with another one. */
  suggestionCount: z.int().nonnegative(),
})
export type SenderSummary = z.infer<typeof senderSummarySchema>

export const senderListSchema = z.strictObject({
  items: z.array(senderSummarySchema),
  /** Open merge suggestions over all senders (each pair once). */
  suggestionCount: z.int().nonnegative(),
})
export type SenderList = z.infer<typeof senderListSchema>

/** A bank account seen in the letters of a sender or confirmed by hand. */
const senderIbanSchema = z.strictObject({
  iban: z.string(),
  /** Letter dates of the first and last letter naming it (null: only confirmed). */
  firstSeen: z.string().nullable(),
  lastSeen: z.string().nullable(),
  letterCount: z.int().nonnegative(),
  /** The account of the sender's oldest letter. */
  oldest: z.boolean(),
  /** Confirmed by the user ("Bankverbindung stimmt"). */
  confirmed: z.boolean(),
  /** No warning for this account: oldest or confirmed. */
  trusted: z.boolean(),
})

const senderReferenceSchema = z.strictObject({
  /** Only entries added by hand have an id (and can be removed). */
  id: idSchema.nullable(),
  kind: senderReferenceKindSchema,
  value: z.string(),
  origin: z.enum(['ai', 'user']),
})
export type SenderReference = z.infer<typeof senderReferenceSchema>

/** One spelling of the sender, with the letters read under it. */
const senderSpellingSchema = z.strictObject({
  name: z.string(),
  /** The spelling of the sender's own name (cannot be split off). */
  main: z.boolean(),
  documentCount: z.int().nonnegative(),
})

const mergeSuggestionReasons = ['iban', 'reference', 'name'] as const
const mergeSuggestionReasonSchema = z.enum(mergeSuggestionReasons)
export type MergeSuggestionReason = z.infer<typeof mergeSuggestionReasonSchema>

const mergeSuggestionSchema = z.strictObject({
  other: senderRef,
  reasons: z.array(mergeSuggestionReasonSchema),
})
export type MergeSuggestion = z.infer<typeof mergeSuggestionSchema>

const senderHistoryEntrySchema = z.strictObject({
  paymentId: idSchema,
  /** Null once the letter is in the trash or deleted (#81). */
  documentId: idSchema.nullable(),
  status: z.enum(['offen', 'bezahlt']),
  amountCents: z.int(),
  currency: z.string(),
  /** Payment date; null for open payments or "paid before PostFuchs". */
  paidAt: z.string().nullable(),
  letterDate: z.string().nullable(),
  /** The day the entry is ordered by: payment date, letter date, arrival. */
  date: z.string(),
  occasion: z.string().nullable(),
  caseId: idSchema,
  caseTitle: z.string(),
  contracts: z.array(z.strictObject({ id: idSchema, title: z.string() })),
})
export type SenderHistoryEntry = z.infer<typeof senderHistoryEntrySchema>

/**
 * A transfer to the sender (#93) as one history entry, with the payments it
 * covers. `date` is the payment date, else the day it was entered.
 */
const senderTransferEntrySchema = transferRefSchema.extend({
  date: z.string(),
  /**
   * Counted in this sender's yearly sums. A transfer whose payments now
   * have several senders (e.g. after splitting) counts once, at the sender
   * it went to, and is only listed at the others.
   */
  countedHere: z.boolean(),
  payments: z.array(
    z.strictObject({
      paymentId: idSchema,
      /** Null once the letter is in the trash or deleted (#81). */
      documentId: idSchema.nullable(),
      /** When the letter went to the trash or was deleted for good (#81). */
      letterDeletedAt: z.string().nullable(),
      letterInTrash: z.boolean(),
      paidCents: z.int(),
      currency: z.string(),
      occasion: z.string().nullable(),
      letterDate: z.string().nullable(),
    }),
  ),
})
export type SenderTransferEntry = z.infer<typeof senderTransferEntrySchema>

/**
 * Paid amounts per year (payment date, else letter date) and currency. A
 * transfer (#93) counts once, with its amount. Its difference is shown on
 * its own, never offset against another transfer's: `unassignedCents` sums
 * what transfers of that year paid beyond their payments, `overassignedCents`
 * what their payments ask beyond the transfer (each only when not 0).
 */
const senderYearTotalSchema = z.strictObject({
  year: z.string(),
  currency: z.string(),
  amountCents: z.int(),
  unassignedCents: z.int().positive().optional(),
  overassignedCents: z.int().positive().optional(),
})

export const senderDetailSchema = z.strictObject({
  id: idSchema,
  name: z.string(),
  kind: senderKindSchema.nullable(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  website: z.string().nullable(),
  notes: z.string().nullable(),
  /** Details set by hand; a re-analysis keeps them. */
  userFields: z.array(senderUserFieldSchema),
  aliases: z.array(z.string()),
  spellings: z.array(senderSpellingSchema),
  ibans: z.array(senderIbanSchema),
  references: z.array(senderReferenceSchema),
  documents: z.array(
    z.strictObject({
      id: idSchema,
      letterDate: z.string().nullable(),
      receivedAt: z.string(),
      docType: z.string().nullable(),
      summary: z.string().nullable(),
      caseId: idSchema.nullable(),
      letterState: letterStateSchema,
    }),
  ),
  cases: z.array(
    z.strictObject({
      id: idSchema,
      title: z.string(),
      status: z.enum(['offen', 'erledigt']),
      documentCount: z.int().nonnegative(),
    }),
  ),
  contracts: z.array(
    z.strictObject({
      id: idSchema,
      title: z.string().nullable(),
      contractNumber: z.string().nullable(),
      endedOn: z.string().nullable(),
    }),
  ),
  openPayments: z.array(
    z.strictObject({
      id: idSchema,
      documentId: idSchema,
      amountCents: z.int(),
      currency: z.string(),
      dueDate: z.string().nullable(),
      dunningLevel: z.int().nonnegative(),
    }),
  ),
  history: z.strictObject({
    /** Payments, except those listed under one of the sender's transfers. */
    entries: z.array(senderHistoryEntrySchema),
    transfers: z.array(senderTransferEntrySchema),
    yearTotals: z.array(senderYearTotalSchema),
  }),
  /** Letters others (debt collectors, lawyers) wrote about this sender's claims. */
  onBehalfLetters: z.array(
    z.strictObject({
      id: idSchema,
      letterDate: z.string().nullable(),
      sender: senderRef.nullable(),
      caseId: idSchema.nullable(),
      letterState: letterStateSchema,
    }),
  ),
  suggestions: z.array(mergeSuggestionSchema),
})
export type SenderDetail = z.infer<typeof senderDetailSchema>

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === '' ? null : value))
    .nullable()

/** A correction by hand. Only the given fields change. */
export const senderUpdateSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(200),
    kind: senderKindSchema.nullable(),
    address: optionalText(500),
    phone: optionalText(100),
    email: optionalText(200),
    website: optionalText(300),
    // Room for the notes of merged senders, too.
    notes: optionalText(20000),
  })
  .partial()
  .refine((update) => Object.keys(update).length > 0)
export type SenderUpdate = z.input<typeof senderUpdateSchema>

export const senderIdParamsSchema = z.strictObject({ id: idString })
export const senderPairParamsSchema = z.strictObject({
  id: idString,
  otherId: idString,
})
export const senderReferenceParamsSchema = z.strictObject({
  id: idString,
  referenceId: idString,
})

/** Merge `sourceId` into the sender of the address; the source goes away. */
export const senderMergeSchema = z.strictObject({ sourceId: idSchema })

/** Split off one spelling (with its letters) as a sender of its own. */
export const senderSplitSchema = z.strictObject({
  spelling: z.string().trim().min(1).max(200),
})

export const senderSplitResponseSchema = z.strictObject({ id: idSchema })

/** Confirms a bank account of a sender ("Bankverbindung stimmt"). */
export const senderIbanConfirmSchema = z.strictObject({
  iban: z.string().trim().min(15).max(42),
})

export const senderReferenceCreateSchema = z.strictObject({
  kind: senderReferenceKindSchema,
  value: z.string().trim().min(1).max(100),
})
export type SenderReferenceCreate = z.infer<typeof senderReferenceCreateSchema>

/**
 * A payment's bank account differs from what PostFuchs trusts for its
 * sender (the account of the oldest letter, and those the user confirmed).
 */
export const ibanWarningSchema = z.strictObject({
  senderId: idSchema,
  /** The accounts that would not warn. */
  trustedIbans: z.array(z.string()),
  /** The user typed this account by hand (#118); not yet confirmed. */
  enteredByHand: z.boolean(),
})
export type IbanWarning = z.infer<typeof ibanWarningSchema>
