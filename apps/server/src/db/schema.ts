// Re-analysis updates AI-owned fields in place and replaces only AI-owned links.
// User edits set the affected row or link to "user" and protect it from replacement.
// Payment confirmation, manual tags, case status and contract notes are user state.
// Originals and local OCR are managed by ingestion, independently of analysis.

import {
  aiProviders,
  householdLanguages,
  backupEncryptions,
  backupErrorKinds,
  backupRunStatuses,
  backupTargetKinds,
  backupTriggers,
  calendarErrorCodes,
  contractCategories,
  contractKinds,
  documentSources,
  documentTypes,
  filingSources,
  folderColors,
  historyEntryKinds,
  taskKinds,
  taskSources,
  taskStatuses,
  paymentStatuses,
  premiumIntervals,
  type ContractUncertainField,
  type ContractUserField,
  type PaymentUserField,
  type UserEditableField,
  qualityWarnings,
  senderKinds,
  senderReferenceKinds,
  type SenderDetailField,
  type SenderUserField,
  scannerAttemptResults,
  scannerFolders,
  type ScannerRefusedOperation,
} from '@postfuchs/shared'
import type { AnalysisErrorCode } from '../analysis/errors.js'
import type { StoredUncertainField } from '../analysis/extraction-schema.js'
import { sql } from 'drizzle-orm'
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

const createdAt = () =>
  text('created_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`)
const origin = () =>
  text('origin', { enum: ['ai', 'user'] })
    .notNull()
    .default('ai')
const processingStatuses = [
  'pending',
  'running',
  'complete',
  'error',
  'skipped',
] as const

export const userAccounts = sqliteTable(
  'user_account',
  {
    id: integer('id').primaryKey(),
    username: text('username').notNull(),
    passwordHash: text('password_hash').notNull(),
    passwordResetAt: integer('password_reset_at'),
    displayName: text('display_name').notNull(),
    createdAt: createdAt(),
    deletedAt: text('deleted_at'),
    // The interface language the account chose (#133), e.g. "de"; null
    // follows the device. Checked against a narrow pattern before saving.
    language: text('language'),
  },
  (table) => [
    uniqueIndex('user_account_active_username_unique')
      .on(table.username)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
)

export const sessions = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    accountId: integer('account_id')
      .notNull()
      .references(() => userAccounts.id, { onDelete: 'cascade' }),
    data: text('data').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [
    index('session_account_idx').on(table.accountId),
    index('session_expiry_idx').on(table.expiresAt),
  ],
)

// Senders and tags only the AI created for one letter go when that letter is
// deleted for good (#81); their IDs appear in addresses, so never reused.
export const senders = sqliteTable('sender', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  normalizedName: text('normalized_name').notNull().unique(),
  origin: origin(),
  createdAt: createdAt(),
  // Directory details (#19). The analysis fills kind and contact details
  // from the newest letter that names them (detail_dates holds that letter's
  // date per field); details listed in user_fields were set by hand and the
  // analysis never changes them.
  kind: text('kind', { enum: senderKinds }),
  address: text('address'),
  phone: text('phone'),
  email: text('email'),
  website: text('website'),
  notes: text('notes'),
  userFields: text('user_fields', { mode: 'json' })
    .$type<SenderUserField[]>()
    .notNull()
    .default(sql`'[]'`),
  detailDates: text('detail_dates', { mode: 'json' })
    .$type<Partial<Record<SenderDetailField, string>>>()
    .notNull()
    .default(sql`'{}'`),
  // Once a letter of this sender was deleted for good (#81), which account
  // its first letter vouches for is kept here, so that deleting letters
  // never makes a later letter's account trusted (see senders/ibans.ts).
  ibanAnchorFixed: integer('iban_anchor_fixed', { mode: 'boolean' })
    .notNull()
    .default(false),
  ibanAnchor: text('iban_anchor'),
  // The user said no to "Immer so für diesen Absender?" (#113); PostFuchs
  // does not ask again for this sender.
  folderRuleDeclinedAt: text('folder_rule_declined_at'),
})

// Further spellings of a sender: names of merged senders and former names.
// A letter whose sender name normalises to one of them belongs to the sender,
// so a re-analysis never splits a merge again.
export const senderAliases = sqliteTable(
  'sender_alias',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    senderId: integer('sender_id')
      .notNull()
      .references(() => senders.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull().unique(),
    createdAt: createdAt(),
  },
  (table) => [index('sender_alias_sender_idx').on(table.senderId)],
)

// Bank accounts the user confirmed for a sender ("Bankverbindung stimmt").
// Accounts seen in letters are derived from the payments, never stored here.
export const senderIbans = sqliteTable(
  'sender_iban',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    senderId: integer('sender_id')
      .notNull()
      .references(() => senders.id, { onDelete: 'cascade' }),
    iban: text('iban').notNull(),
    confirmedAt: text('confirmed_at').notNull(),
    confirmedByAccountId: integer('confirmed_by_account_id').references(
      () => userAccounts.id,
    ),
  },
  (table) => [uniqueIndex('sender_iban_unique').on(table.senderId, table.iban)],
)

// Reference numbers the user entered for a sender. Numbers read from the
// letters are derived from the letters, never stored here.
export const senderReferences = sqliteTable(
  'sender_reference',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    senderId: integer('sender_id')
      .notNull()
      .references(() => senders.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: senderReferenceKinds }).notNull(),
    value: text('value').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('sender_reference_sender_idx').on(table.senderId)],
)

// Merge suggestions the user turned down; each pair once, lower id first.
export const senderSuggestionsDismissed = sqliteTable(
  'sender_suggestion_dismissed',
  {
    senderId: integer('sender_id')
      .notNull()
      .references(() => senders.id, { onDelete: 'cascade' }),
    otherSenderId: integer('other_sender_id')
      .notNull()
      .references(() => senders.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.senderId, table.otherSenderId] }),
    index('sender_suggestion_dismissed_other_idx').on(table.otherSenderId),
    check(
      'sender_suggestion_dismissed_order',
      sql`${table.senderId} < ${table.otherSenderId}`,
    ),
  ],
)

export const cases = sqliteTable(
  'case',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    title: text('title').notNull(),
    senderId: integer('sender_id').references(() => senders.id),
    customerNumber: text('customer_number'),
    contractNumber: text('contract_number'),
    fileNumber: text('file_number'),
    invoiceNumber: text('invoice_number'),
    dunningLevel: integer('dunning_level').notNull().default(0),
    status: text('status', { enum: ['offen', 'erledigt'] })
      .notNull()
      .default('offen'),
    origin: origin(),
    createdAt: createdAt(),
    // The key the form sent when the user created this case, so a repeated
    // request (e.g. after a lost response) reuses it instead of adding a
    // second case of the same name (#241).
    createRequestId: text('create_request_id').unique(),
  },
  (table) => [index('case_sender_idx').on(table.senderId)],
)

// Letters deleted for good (#81) never pass their number on: it appears in
// addresses (/ablage/12) and in the full-text index.
export const documents = sqliteTable(
  'document',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sha256: text('sha256').notNull().unique(),
    source: text('source', { enum: documentSources }).notNull(),
    // "Altbestand" (#15): an old letter scanned later. Analysed like any other
    // letter, but its payment is not open (status "altbestand"). Set by the
    // way the letter came in, and changeable by hand; independent of source.
    legacy: integer('legacy', { mode: 'boolean' }).notNull().default(false),
    originalFileName: text('original_file_name').notNull(),
    originalPath: text('original_path').notNull(),
    ocrPath: text('ocr_path'),
    ocrSha256: text('ocr_sha256'),
    pageCount: integer('page_count'),
    receivedAt: text('received_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    letterDate: text('letter_date'),
    // Set by the analysis (#90): true when it found no readable letter date
    // and stored the arrival day (calendar.ts) in letter_date instead. Null
    // for letters analysed before; see uncertain-fields.ts.
    letterDateFromArrival: integer('letter_date_from_arrival', {
      mode: 'boolean',
    }),
    docType: text('doc_type', { enum: documentTypes }),
    senderId: integer('sender_id').references(() => senders.id),
    // The sender's name as the analysis read it (#19); splitting a merged
    // sender moves letters by this spelling.
    senderNameRead: text('sender_name_read'),
    // For a letter written on behalf of someone else's claim (debt collector,
    // lawyer): the original creditor named in the letter.
    creditorId: integer('creditor_id').references(() => senders.id, {
      onDelete: 'set null',
    }),
    // The creditor's name as read, so splitting a merged sender can give
    // the letter back to the right creditor.
    creditorNameRead: text('creditor_name_read'),
    // The analysis assigned the letter by that name: only a debt collector's
    // or lawyer's certain reading counts (#160). A merge may drop the link
    // when creditor and writer become one; this tells a later split that the
    // name was the letter's creditor, not just a name in it.
    creditorNameUsed: integer('creditor_name_used', { mode: 'boolean' })
      .notNull()
      .default(false),
    caseId: integer('case_id').references(() => cases.id),
    summary: text('summary'),
    customerNumber: text('customer_number'),
    contractNumber: text('contract_number'),
    fileNumber: text('file_number'),
    invoiceNumber: text('invoice_number'),
    subject: text('subject'),
    uncertainFields: text('uncertain_fields', { mode: 'json' })
      .$type<StoredUncertainField[]>()
      .notNull()
      .default(sql`'[]'`),
    ocrText: text('ocr_text'),
    ocrStatus: text('ocr_status', { enum: processingStatuses })
      .notNull()
      .default('pending'),
    processingError: text('processing_error'),
    // Photo letters (#26) whose photos are too small or blurred for reliable
    // text recognition; null for everything else.
    qualityWarning: text('quality_warning', { enum: qualityWarnings }),
    analysisStatus: text('analysis_status', { enum: processingStatuses })
      .notNull()
      .default('pending'),
    analysisAttempts: integer('analysis_attempts').notNull().default(0),
    analysisNextAttemptAt: text('analysis_next_attempt_at'),
    analysisErrorCode: text('analysis_error_code').$type<AnalysisErrorCode>(),
    analyzedAt: text('analyzed_at'),
    // A click released the letter for the analysis (#170): it goes out
    // regardless of the waiting time and of automatic analysis. Cleared once
    // an attempt is recorded, so a retry after a failure needs a new click
    // while automatic analysis is off.
    analysisReleasedAt: text('analysis_released_at'),
    // When the letter's content was last handed to an AI provider (#170).
    analysisSentAt: text('analysis_sent_at'),
    // The phase of the current running attempt, separate from past shipments.
    analysisDispatch: text('analysis_dispatch', {
      enum: ['preparing', 'preparing_retry', 'sending'],
    }),
    // Where the current transmission went, read only while it is 'sending':
    // a restart in the middle records the attempt for that provider (#212).
    analysisDispatchProvider: text('analysis_dispatch_provider', {
      enum: aiProviders,
    }),
    analysisDispatchModel: text('analysis_dispatch_model'),
    // A letter with more pages than text recognition takes by itself
    // (maxAutoProcessedPages, #157): the pages counted when it was held, and
    // when it was released ("Trotzdem verarbeiten" or reprocessing a completed
    // letter). A pending letter is held while the count is set and the release is not.
    heldPageCount: integer('held_page_count'),
    pageLimitReleasedAt: text('page_limit_released_at'),
    // The user's decisions about this letter's analysis, counted (#293): a
    // click that lets it go to a provider names the count the page showed
    // and is refused once it changed. Raised by every accepted release and
    // by trash, restore, "Doch privat" and "Ohne Analyse ablegen" (and its
    // undo); never by the queue itself.
    analysisRevision: integer('analysis_revision').notNull().default(0),
    origin: origin(),
    // Fields the user corrected by hand, shown as such. The analysis keeps
    // them and fills in only the others. After a finished analysis, and on a
    // private letter, correcting a field or the case also sets origin "user";
    // a letter filed without analysis keeps its origin. Editing only the tags adds
    // 'tags' but keeps the origin; the analysis then adds or removes no tag.
    userFields: text('user_fields', { mode: 'json' })
      .$type<UserEditableField[]>()
      .notNull()
      .default(sql`'[]'`),
    // The user removed this letter's payment by hand (#118): the analysis
    // never creates one for it again. Only a payment the user adds counts.
    paymentDismissedAt: text('payment_dismissed_at'),
    // The user marked the hint on this reminder as done (#122: the reminder
    // crossed a payment and may still ask for fees). Kept through a new
    // analysis; only the user shows the hint again.
    crossedHintDismissedAt: text('crossed_hint_dismissed_at'),
    // Trash (#81): a deleted letter keeps everything until it is purged.
    // Read letters only through documents/active.ts, which leaves these out.
    deletedAt: text('deleted_at'),
    deletedByAccountId: integer('deleted_by_account_id').references(
      () => userAccounts.id,
    ),
    // Set before the files of a letter in the trash are removed for good; a
    // purge that stopped halfway is finished from here (see trash/trash.ts).
    purgeStartedAt: text('purge_started_at'),
    // The same file was scanned again while the letter was in the trash.
    rescannedAt: text('rescanned_at'),
    createdAt: createdAt(),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`)
      .$onUpdate(() => sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('document_sender_idx').on(table.senderId),
    index('document_case_idx').on(table.caseId),
    index('document_deleted_idx').on(table.deletedAt),
    index('document_analysis_queue_idx').on(
      table.analysisStatus,
      table.analysisNextAttemptAt,
    ),
  ],
)

// A bank transfer the user made (#93): one transfer may cover several paid
// payments of one sender, or none at all (a payment without a letter).
// PostFuchs never splits its amount: what is assigned is the sum of what the
// covered payments paid, the difference is shown, never stored. Numbers
// appear in addresses (/ueberweisungen/12) and are never given out twice.
export const transfers = sqliteTable(
  'transfer',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    // What actually left the account.
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('EUR'),
    // The payment date; empty means unknown ("paid before PostFuchs").
    paidAt: text('paid_at'),
    // What the user wrote about it (purpose, reason for a difference).
    note: text('note'),
    // The account it went to, if known; kept when its payments are taken out.
    iban: text('iban'),
    // The one sender (payee) of the transfer.
    senderId: integer('sender_id')
      .notNull()
      .references(() => senders.id),
    createdAt: text('created_at').notNull(),
    createdByAccountId: integer('created_by_account_id').references(
      () => userAccounts.id,
    ),
  },
  (table) => [index('transfer_sender_idx').on(table.senderId)],
)

// Keep the result of a retryable submission even if the transfer was undone.
export const transferCreateRequests = sqliteTable('transfer_create_request', {
  id: text('id').primaryKey(),
  signature: text('signature').notNull(),
  transferId: integer('transfer_id').notNull(),
})

export const payments = sqliteTable(
  'payment',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    caseId: integer('case_id')
      .notNull()
      .references(() => cases.id),
    // Null once the letter was deleted for good: a paid payment stays in the
    // history (#81), with the details below copied when it went to the trash.
    documentId: integer('document_id').references(() => documents.id),
    amountCents: integer('amount_cents').notNull(),
    principalCents: integer('principal_cents'),
    status: text('status', { enum: paymentStatuses })
      .notNull()
      .default('offen'),
    currency: text('currency').notNull().default('EUR'),
    recipient: text('recipient').notNull(),
    iban: text('iban'),
    invalidIban: text('invalid_iban'),
    referenceText: text('reference_text'),
    dueDate: text('due_date'),
    dunningLevel: integer('dunning_level').notNull().default(0),
    // Set by the user when settling a payment (paid or "nothing to pay"):
    // the payment date (optional, "paid before PostFuchs" when empty), a note,
    // who settled it and when. The analysis never changes a settled payment.
    paidAt: text('paid_at'),
    paidByAccountId: integer('paid_by_account_id').references(
      () => userAccounts.id,
    ),
    settledAt: text('settled_at'),
    note: text('note'),
    // When the user opened this payment of an "Altbestand" letter by hand
    // (#15); it then counts like a payment of any other letter. Cleared when
    // the letter is moved into or out of "Altbestand".
    legacyOpenedAt: text('legacy_opened_at'),
    // When the user opened this reminder by hand although it is dated on or
    // before the day the claim was paid (#122: the reminder crossed the
    // payment and may still ask for fees). The case rules then let it be the
    // open payment of the case it was opened in (the mark counts only
    // there); cleared when the user takes it back or the letter moves into
    // or out of "Altbestand".
    crossedOpenedAt: text('crossed_opened_at'),
    crossedOpenedCaseId: integer('crossed_opened_case_id'),
    // A reminder after a payment (#35): the remainder the user confirmed as
    // still open, and the reminder amount it was confirmed for. It counts
    // only while PostFuchs still suggests exactly this remainder; the
    // analysis never changes it.
    remainderCents: integer('remainder_cents'),
    remainderBasisCents: integer('remainder_basis_cents'),
    remainderConfirmedAt: text('remainder_confirmed_at'),
    remainderConfirmedByAccountId: integer(
      'remainder_confirmed_by_account_id',
    ).references(() => userAccounts.id),
    origin: origin(),
    // Copied from the letter when it goes to the trash (#81), so a paid
    // payment stays understandable without it; cleared on restore.
    letterDeletedAt: text('letter_deleted_at'),
    deletedLetterDate: text('deleted_letter_date'),
    deletedLetterOccasion: text('deleted_letter_occasion'),
    deletedLetterInvoiceNumber: text('deleted_letter_invoice_number'),
    deletedLetterDocType: text('deleted_letter_doc_type', {
      enum: documentTypes,
    }),
    deletedLetterSenderId: integer('deleted_letter_sender_id').references(
      () => senders.id,
    ),
    // The creditor a collector's letter named (#19), so the payment still
    // counts as the creditor's claim without its letter.
    deletedLetterCreditorId: integer('deleted_letter_creditor_id').references(
      () => senders.id,
    ),
    // The transfer that paid this payment (#93); only ever set while the
    // status is "bezahlt" (reopening clears it).
    transferId: integer('transfer_id').references(() => transfers.id),
    // Put off by the user (#88): the calendar day (YYYY-MM-DD) it comes back,
    // whether the deadline is settled (e.g. an agreed deferment), and who did
    // it when (UTC, "YYYY-MM-DD HH:MM:SS.SSS"; it also tells the action apart
    // for undo). Settling sets the time too and clears the day: then the
    // payment shows no deferral, not even that of a payment it replaced.
    // Whether it is put off right now is worked out on reading
    // (deferral.ts): the due date and a newer letter of the case end it
    // earlier. Not a status: the payment stays open.
    deferredUntil: text('deferred_until'),
    deferredDeadlineCleared: integer('deferred_deadline_cleared', {
      mode: 'boolean',
    })
      .notNull()
      .default(false),
    deferredAt: text('deferred_at'),
    deferredByAccountId: integer('deferred_by_account_id').references(
      () => userAccounts.id,
    ),
    // The history entry with the reason, removed again by "Rückgängig".
    // Note IDs are never reused, so no reference is needed.
    deferredNoteId: integer('deferred_note_id'),
    // What was stored before the last time it was put off (JSON, see
    // payments/deferrals.ts), so that "Rückgängig" restores exactly that.
    deferredPrevious: text('deferred_previous'),
    // Fields the user set or confirmed by hand (#118). The analysis never
    // changes them; a payment with origin "user" it never changes at all.
    userFields: text('user_fields', { mode: 'json' })
      .$type<PaymentUserField[]>()
      .notNull()
      .default(sql`'[]'`),
    // The user typed or changed the account by hand (#118), as opposed to
    // only confirming the one read from the letter. Such an account never
    // vouches for the sender (senders/ibans.ts) and warns until confirmed.
    ibanByHand: integer('iban_by_hand', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
  (table) => [
    index('payment_case_idx').on(table.caseId),
    index('payment_document_idx').on(table.documentId),
    index('payment_due_date_idx').on(table.dueDate),
    index('payment_transfer_idx').on(table.transferId),
  ],
)

// A tag with a shelf position is a folder (#113); see folders/filing.ts.
// Making a tag a folder sets its origin to "user", so that it is never
// removed with the last letter the AI tagged with it.
export const tags = sqliteTable('tag', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  origin: origin(),
  shelfPosition: integer('shelf_position'),
  color: text('color', { enum: folderColors }),
  // Whether the analysis may suggest this folder. Only then does its name go
  // to the AI provider; filing rules work either way.
  aiFiling: integer('ai_filing', { mode: 'boolean' }).notNull().default(false),
})

export const documentTags = sqliteTable(
  'document_tag',
  {
    documentId: integer('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    tagId: integer('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    origin: origin(),
    // Set when PostFuchs put the letter into this folder by itself (#113).
    // Only folders/filing.ts writes these links; the analysis' keywords
    // never replace them. A folder link with origin "user" was added by hand
    // and is never changed by PostFuchs.
    filedBy: text('filed_by', { enum: filingSources }),
    ruleId: integer('rule_id').references(() => filingRules.id, {
      onDelete: 'cascade',
    }),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.tagId] }),
    index('document_tag_tag_idx').on(table.tagId),
    index('document_tag_rule_idx').on(table.ruleId),
  ],
)

// A folder the user took a letter out of by hand (#113): PostFuchs never puts
// the letter back in, whatever a case, rule or analysis says, until the user
// files it there again.
export const folderRemovals = sqliteTable(
  'folder_removal',
  {
    documentId: integer('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    tagId: integer('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.tagId] }),
    index('folder_removal_tag_idx').on(table.tagId),
  ],
)

// A filing rule of the user (#113): letters of one sender, of one contract or
// of one type go into a folder. How many letters it filed is counted from
// document_tag.rule_id, never stored.
export const filingRules = sqliteTable(
  'filing_rule',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    senderId: integer('sender_id').references(() => senders.id, {
      onDelete: 'cascade',
    }),
    contractId: integer('contract_id').references(() => contracts.id, {
      onDelete: 'cascade',
    }),
    docType: text('doc_type', { enum: documentTypes }),
    tagId: integer('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    // The last time the rule put a letter into its folder.
    lastFiledAt: text('last_filed_at'),
    createdAt: createdAt(),
  },
  (table) => [
    check(
      'filing_rule_one_condition',
      sql`(${table.senderId} IS NOT NULL) + (${table.contractId} IS NOT NULL) + (${table.docType} IS NOT NULL) = 1`,
    ),
    uniqueIndex('filing_rule_sender_unique')
      .on(table.senderId, table.tagId)
      .where(sql`${table.senderId} IS NOT NULL`),
    uniqueIndex('filing_rule_contract_unique')
      .on(table.contractId, table.tagId)
      .where(sql`${table.contractId} IS NOT NULL`),
    uniqueIndex('filing_rule_doc_type_unique')
      .on(table.docType, table.tagId)
      .where(sql`${table.docType} IS NOT NULL`),
    index('filing_rule_tag_idx').on(table.tagId),
  ],
)

// The folders the analysis suggested for a letter (#113), kept so that the
// suggestion applies again once no case or rule names a folder.
export const folderSuggestions = sqliteTable(
  'folder_suggestion',
  {
    documentId: integer('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    tagId: integer('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.tagId] }),
    index('folder_suggestion_tag_idx').on(table.tagId),
  ],
)

// The shelf (#113): set_up_at is set once the user chose the first folders
// (or skipped that), so the starter set is offered only once.
export const shelf = sqliteTable(
  'shelf',
  {
    id: integer('id').primaryKey(),
    setUpAt: text('set_up_at'),
  },
  (table) => [check('shelf_single_row', sql`${table.id} = 1`)],
)

/** The contract details whose source letter date the analysis keeps (#177). */
export const contractDatedFields = [
  'title',
  'premium',
  'end_date',
  'notice_period',
  'next_premium_change',
] as const
export type ContractDatedField = (typeof contractDatedFields)[number]
export type ContractFieldDates = Partial<Record<ContractDatedField, string>>

export const contracts = sqliteTable(
  'contract',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    kind: text('kind', { enum: contractKinds }).notNull(),
    title: text('title'),
    providerId: integer('provider_id')
      .notNull()
      .references(() => senders.id),
    contractNumber: text('contract_number'),
    premiumCents: integer('premium_cents'),
    premiumInterval: text('premium_interval', { enum: premiumIntervals }),
    // Grouping in the overview; "versicherung" whenever kind is "versicherung".
    category: text('category', { enum: contractCategories })
      .notNull()
      .default('sonstiges'),
    // Dates as printed in the letters or entered by hand (YYYY-MM-DD); the
    // notice period stays text as printed ("3 Monate zum Ablauf").
    endDate: text('end_date'),
    noticePeriod: text('notice_period'),
    nextPremiumChange: text('next_premium_change'),
    // Set only by hand: the day the contract ended.
    endedOn: text('ended_on'),
    notes: text('notes'),
    // A contract created by hand has origin "user" and the analysis never
    // changes it. For a contract the analysis created, user_fields lists
    // the details corrected by hand; the analysis keeps those.
    userFields: text('user_fields', { mode: 'json' })
      .$type<ContractUserField[]>()
      .notNull()
      .default(sql`'[]'`),
    uncertainFields: text('uncertain_fields', { mode: 'json' })
      .$type<ContractUncertainField[]>()
      .notNull()
      .default(sql`'[]'`),
    // The letter date (or arrival day) of the letter each detail the
    // analysis took comes from (#177): a letter replaces a detail only if it
    // is at least as new. Details from before #177 have no entry.
    fieldDates: text('field_dates', { mode: 'json' })
      .$type<ContractFieldDates>()
      .notNull()
      .default(sql`'{}'`),
    origin: origin(),
  },
  (table) => [index('contract_provider_idx').on(table.providerId)],
)

export const contractDocuments = sqliteTable(
  'contract_document',
  {
    contractId: integer('contract_id')
      .notNull()
      .references(() => contracts.id, { onDelete: 'cascade' }),
    documentId: integer('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    origin: origin(),
  },
  (table) => [
    primaryKey({ columns: [table.contractId, table.documentId] }),
    index('contract_document_document_idx').on(table.documentId),
  ],
)

export const analysisRuns = sqliteTable(
  'analysis_run',
  {
    // Never handed out again (#297): "Erneut versuchen" names the run of the
    // hold, and a number freed by deleting a letter for good must not point
    // to another letter's run.
    id: integer('id').primaryKey({ autoIncrement: true }),
    documentId: integer('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    outcome: text('outcome', { enum: ['complete', 'error', 'discarded'] }),
    // Which provider and model handled this run; earlier runs were Anthropic.
    provider: text('provider', { enum: aiProviders }),
    errorCode: text('error_code').$type<AnalysisErrorCode>(),
    stopReason: text('stop_reason'),
    model: text('model'),
    requestedModel: text('requested_model'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cacheCreationInputTokens: integer('cache_creation_input_tokens'),
    cacheReadInputTokens: integer('cache_read_input_tokens'),
    // The token counts above do not cover everything the provider may bill
    // for this run (#38): Anthropic counts only the attempt that answered
    // when a fallback model ran, and bills a refusal depending on its kind.
    // The cost of such a run is unknown, never estimated.
    usagePartial: integer('usage_partial', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
  (table) => [
    index('analysis_run_document_idx').on(table.documentId),
    // The monthly cost overview reads the runs of the last twelve months.
    index('analysis_run_started_idx').on(table.startedAt),
  ],
)

// What an analysis run used, kept when its letter is deleted for good (#38):
// the money was spent, so the monthly cost estimate keeps counting it. Only
// the month (in the business time zone at deletion), the provider, the model
// and the token counts: no link to the letter, no time of day, nothing from
// its content.
export const deletedAnalysisRuns = sqliteTable(
  'deleted_analysis_run',
  {
    id: integer('id').primaryKey(),
    month: text('month').notNull(),
    provider: text('provider', { enum: aiProviders }),
    model: text('model'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cacheCreationInputTokens: integer('cache_creation_input_tokens'),
    cacheReadInputTokens: integer('cache_read_input_tokens'),
    usagePartial: integer('usage_partial', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
  (table) => [index('deleted_analysis_run_month_idx').on(table.month)],
)

// A question about the letters that went to a provider: only what it cost.
// Never the question, the answer or which letters went along.
export const questionRuns = sqliteTable(
  'question_run',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at').notNull(),
    outcome: text('outcome', { enum: ['complete', 'error'] }).notNull(),
    errorCode: text('error_code').$type<AnalysisErrorCode>(),
    provider: text('provider', { enum: aiProviders }).notNull(),
    model: text('model'),
    requestedModel: text('requested_model').notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cacheCreationInputTokens: integer('cache_creation_input_tokens'),
    cacheReadInputTokens: integer('cache_read_input_tokens'),
    usagePartial: integer('usage_partial', { mode: 'boolean' })
      .notNull()
      .default(false),
    // A question makes up to two requests (stage 2): 'criteria' (search
    // criteria from the question alone) and 'answer'. Each is a row, so
    // that each is priced with the model that answered it; rows of one
    // question share `question_id` (a random ID, null for older rows).
    step: text('step', { enum: ['criteria', 'answer'] })
      .notNull()
      .default('answer'),
    questionId: text('question_id'),
  },
  (table) => [index('question_run_started_idx').on(table.startedAt)],
)

// The local history of questions (stage 2), per account, deletable. Never
// sent to a provider, never logged. `outcome` is JSON checked with
// questions/history.ts. Removed with its account (deactivating an account
// deletes it as well), and whenever a letter it names is deleted for good
// or becomes private (question_history_document).
export const questionHistory = sqliteTable(
  'question_history',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountId: integer('account_id')
      .notNull()
      .references(() => userAccounts.id, { onDelete: 'cascade' }),
    askedAt: text('asked_at').notNull(),
    question: text('question').notNull(),
    outcome: text('outcome').notNull(),
  },
  (table) => [
    index('question_history_account_idx').on(table.accountId, table.id),
  ],
)

// Every letter a history entry names (source, letter sent along, letter of
// a payment in a sum). No foreign key to the letter: the letter's purge
// deletes the entries through this table first (trash/trash.ts).
export const questionHistoryDocuments = sqliteTable(
  'question_history_document',
  {
    historyId: integer('history_id')
      .notNull()
      .references(() => questionHistory.id, { onDelete: 'cascade' }),
    documentId: integer('document_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.historyId, table.documentId] }),
    index('question_history_document_idx').on(table.documentId),
  ],
)

// One row (id 1) for the whole instance: the household shares one provider.
export const aiSettings = sqliteTable(
  'ai_settings',
  {
    id: integer('id').primaryKey(),
    activeProvider: text('active_provider', { enum: aiProviders }).notNull(),
    // When letters go to the analysis by themselves (#170); without a row:
    // automatically and right away.
    analysisAutomatic: integer('analysis_automatic', { mode: 'boolean' })
      .notNull()
      .default(true),
    analysisDelayMinutes: integer('analysis_delay_minutes')
      .notNull()
      .default(0),
    updatedAt: text('updated_at').notNull(),
    updatedByAccountId: integer('updated_by_account_id').references(
      () => userAccounts.id,
    ),
  },
  (table) => [check('ai_settings_single_row', sql`${table.id} = 1`)],
)

// API keys are stored encrypted (AES-256-GCM) with a key that lives outside
// the database, in the data folder; see settings/key-crypto.ts.
export const aiProviderSettings = sqliteTable('ai_provider_settings', {
  provider: text('provider', { enum: aiProviders }).primaryKey(),
  model: text('model'),
  encryptedKey: text('encrypted_key'),
  keyHint: text('key_hint'),
  keyUpdatedAt: text('key_updated_at'),
  keyUpdatedByAccountId: integer('key_updated_by_account_id').references(
    () => userAccounts.id,
  ),
  // The settings revision of the last change to this key (#297): a delete
  // names it, so it never removes a key saved after the page was shown.
  keyRevision: integer('key_revision').notNull().default(0),
})

// One change counter for all AI settings, keys included (#297). Kept apart
// from ai_settings, whose row also says who last changed the settings.
export const aiSettingsRevision = sqliteTable(
  'ai_settings_revision',
  {
    id: integer('id').primaryKey(),
    revision: integer('revision').notNull(),
  },
  (table) => [check('ai_settings_revision_single_row', sql`${table.id} = 1`)],
)

// Settings for the whole household (#133), at most one row; without it the
// language is German. `language`: the language the analysis writes
// summaries, subjects, keywords and task titles in. Changing it never sends
// anything to an AI provider and never touches existing letters.
export const householdSettings = sqliteTable(
  'household_settings',
  {
    id: integer('id').primaryKey(),
    language: text('language', { enum: householdLanguages })
      .notNull()
      .default('de'),
  },
  (table) => [check('household_settings_single_row', sql`${table.id} = 1`)],
)

// Accounts of network scanners for the built-in SFTP receiver (#68). They
// can only drop files into the receiver's folders, never sign in to the web
// interface. Their IDs appear in addresses and rows are deleted for real, so
// IDs are never reused.
export const scannerAccounts = sqliteTable(
  'scanner_account',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    username: text('username').notNull(),
    passwordHash: text('password_hash').notNull(),
    disabledAt: text('disabled_at'),
    createdAt: createdAt(),
    createdByAccountId: integer('created_by_account_id').references(
      () => userAccounts.id,
    ),
    lastAttemptAt: text('last_attempt_at'),
    lastAttemptResult: text('last_attempt_result', {
      enum: scannerAttemptResults,
    }),
    // Operations the receiver refused during that attempt (JSON array).
    lastAttemptRefused: text('last_attempt_refused', { mode: 'json' }).$type<
      ScannerRefusedOperation[]
    >(),
    lastFileAt: text('last_file_at'),
    // As shown, already cleaned up; never used as a path.
    lastFileName: text('last_file_name'),
    lastFileFolder: text('last_file_folder', { enum: scannerFolders }),
  },
  (table) => [
    uniqueIndex('scanner_account_username_unique').on(table.username),
  ],
)

// One row (id 1): settings of the SFTP receiver.
export const scannerSettings = sqliteTable(
  'scanner_settings',
  {
    id: integer('id').primaryKey(),
    legacyAlgorithms: integer('legacy_algorithms', { mode: 'boolean' })
      .notNull()
      .default(false),
    updatedAt: text('updated_at').notNull(),
    updatedByAccountId: integer('updated_by_account_id').references(
      () => userAccounts.id,
    ),
  },
  (table) => [check('scanner_settings_single_row', sql`${table.id} = 1`)],
)

// History (#87): notes, phone calls, e-mails, letters written, and what
// happened to their follow-ups. Every entry belongs to exactly one letter;
// the history of a case is the entries of all its letters, so an entry
// moves with its letter into another case without any trigger. Entries are
// the user's own words, not part of the letter: they never go to an AI
// provider and the analysis never changes them. IDs appear in addresses and
// rows are deleted for real, so IDs are never reused.
export const notes = sqliteTable(
  'note',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    documentId: integer('document_id')
      .notNull()
      .references(() => documents.id),
    kind: text('kind', { enum: historyEntryKinds }).notNull(),
    text: text('text').notNull(),
    contactName: text('contact_name'),
    contactPhone: text('contact_phone'),
    // When it happened (ISO, UTC); the user may enter it afterwards.
    occurredAt: text('occurred_at').notNull(),
    createdAt: text('created_at').notNull(),
    createdByAccountId: integer('created_by_account_id').references(
      () => userAccounts.id,
    ),
    updatedAt: text('updated_at'),
    updatedByAccountId: integer('updated_by_account_id').references(
      () => userAccounts.id,
    ),
    // Unused since #104: follow-ups are tasks (table task, kind
    // "wiedervorlage", task.note_id); migration 0021 moved them there and
    // emptied these columns. They go at the next rebuild of note that is due
    // anyway (rebuilding needs the note_fts triggers again). Nothing reads or
    // writes them (checked by test/tasks-migration.test.ts).
    followUpOn: text('follow_up_on'),
    followUpDoneAt: text('follow_up_done_at'),
    followUpDoneByAccountId: integer('follow_up_done_by_account_id').references(
      () => userAccounts.id,
    ),
    // Entries PostFuchs records about a follow-up name their note.
    relatedNoteId: integer('related_note_id').references(
      (): AnySQLiteColumn => notes.id,
    ),
    // Entries PostFuchs records about a task (#104) name their task.
    relatedTaskId: integer('related_task_id').references(
      (): AnySQLiteColumn => tasks.id,
    ),
    // Entries PostFuchs writes itself (#133): the event and its values as
    // JSON (see historyEventSchema), next to the German sentence in text.
    // The values hold the same free texts as text: never in logs.
    event: text('event'),
    eventParams: text('event_params'),
  },
  (table) => [
    index('note_document_idx').on(table.documentId),
    index('note_follow_up_idx').on(table.followUpOn),
    index('note_related_idx').on(table.relatedNoteId),
  ],
)

// Tasks (#104): what a letter asks of the household apart from paying,
// detected by the analysis (source "ki") or made by the user ("nutzer").
// Follow-ups of notes (#87) are tasks of the kind "wiedervorlage" with
// note_id. Every task belongs to one letter and moves with it.
//
// A new analysis only replaces detected tasks the user never touched:
// done, "not needed", changed or deleted ones stay, and a deleted one keeps
// its row (deleted_at) so that it never comes back. read_key is the kind and
// date as the analysis read them last (see tasks/detected.ts); a change of
// the user never touches it.
export const tasks = sqliteTable(
  'task',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    documentId: integer('document_id')
      .notNull()
      .references(() => documents.id),
    source: text('source', { enum: taskSources }).notNull(),
    kind: text('kind', { enum: taskKinds }).notNull(),
    // Empty for a follow-up: its note's text stands for it.
    title: text('title').notNull(),
    // Calendar day (YYYY-MM-DD) it is due or takes place; HH:MM.
    dueOn: text('due_on'),
    dueTime: text('due_time'),
    place: text('place'),
    dueUncertain: integer('due_uncertain', { mode: 'boolean' })
      .notNull()
      .default(false),
    status: text('status', { enum: taskStatuses }).notNull().default('offen'),
    doneAt: text('done_at'),
    doneByAccountId: integer('done_by_account_id').references(
      () => userAccounts.id,
    ),
    readKey: text('read_key'),
    noteId: integer('note_id').references(() => notes.id),
    createdAt: text('created_at').notNull(),
    createdByAccountId: integer('created_by_account_id').references(
      () => userAccounts.id,
    ),
    // Set by every change of the user (also done, not needed, opened).
    userChangedAt: text('user_changed_at'),
    userChangedByAccountId: integer('user_changed_by_account_id').references(
      () => userAccounts.id,
    ),
    deletedAt: text('deleted_at'),
    // Put off by the user (#116), as with payments (#88, see above and
    // deferral.ts): the day it comes back, whether the deadline is settled,
    // who did it when, the history entry with the reason, and what
    // "Rückgängig" restores. Whether it is put off right now is worked out
    // on reading (tasks/board.ts). A follow-up is never put off.
    deferredUntil: text('deferred_until'),
    deferredDeadlineCleared: integer('deferred_deadline_cleared', {
      mode: 'boolean',
    })
      .notNull()
      .default(false),
    deferredAt: text('deferred_at'),
    deferredByAccountId: integer('deferred_by_account_id').references(
      () => userAccounts.id,
    ),
    deferredNoteId: integer('deferred_note_id'),
    deferredPrevious: text('deferred_previous'),
  },
  (table) => [
    index('task_document_idx').on(table.documentId),
    index('task_due_idx').on(table.dueOn),
    index('task_note_idx').on(table.noteId),
  ],
)

// One row (id 1): the backup to the NAS (#69). The password is encrypted
// with the key in the file `backup-key-secret` (data folder), never stored
// in plain text. The host key is the one the household confirmed; a
// different key seen later is kept aside and stops the backup.
export const backupSettings = sqliteTable(
  'backup_settings',
  {
    id: integer('id').primaryKey(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
    /** Set only on a restored copy, until daily backups have a usable target again. */
    restorePending: integer('restore_pending', { mode: 'boolean' })
      .notNull()
      .default(false),
    /** When the backup was last switched on ("never backed up" counts from here). */
    enabledAt: text('enabled_at'),
    target: text('target', { enum: backupTargetKinds }),
    sftpHost: text('sftp_host'),
    sftpPort: integer('sftp_port'),
    sftpUsername: text('sftp_username'),
    sftpPath: text('sftp_path'),
    sftpPasswordEncrypted: text('sftp_password_encrypted'),
    /** Windows share (#219): address, share, folder in it, user, password. */
    smbHost: text('smb_host'),
    smbShare: text('smb_share'),
    smbPath: text('smb_path'),
    smbUsername: text('smb_username'),
    smbPasswordEncrypted: text('smb_password_encrypted'),
    /**
     * The household accepted that this NAS may receive letters without
     * encryption (after a warning). Cleared with a new address.
     */
    smbAllowUnencrypted: integer('smb_allow_unencrypted', { mode: 'boolean' })
      .notNull()
      .default(false),
    /**
     * WebDAV (#220): address, port, encryption ("tls" or "none"), folder,
     * user, password. Sending without encryption needs the household's
     * consent for exactly this address, port and encryption.
     */
    webdavHost: text('webdav_host'),
    webdavPort: integer('webdav_port'),
    webdavEncryption: text('webdav_encryption', { enum: backupEncryptions }),
    webdavPath: text('webdav_path'),
    webdavUsername: text('webdav_username'),
    webdavPasswordEncrypted: text('webdav_password_encrypted'),
    webdavAllowUnencrypted: integer('webdav_allow_unencrypted', {
      mode: 'boolean',
    })
      .notNull()
      .default(false),
    /** SHA-256 of the confirmed certificate; null: it must be valid. */
    webdavCertificateFingerprint: text('webdav_certificate_fingerprint'),
    webdavCertificateConfirmedAt: text('webdav_certificate_confirmed_at'),
    webdavCertificateConfirmedByAccountId: integer(
      'webdav_certificate_confirmed_by_account_id',
    ).references(() => userAccounts.id),
    webdavChangedCertificateFingerprint: text(
      'webdav_changed_certificate_fingerprint',
    ),
    webdavChangedCertificateSeenAt: text('webdav_changed_certificate_seen_at'),
    /**
     * FTP (#220): address, port, encryption ("tls" or "none"), folder,
     * user, password. Sending without encryption needs the household's
     * consent for exactly this address, port and encryption.
     */
    ftpHost: text('ftp_host'),
    ftpPort: integer('ftp_port'),
    ftpEncryption: text('ftp_encryption', { enum: backupEncryptions }),
    ftpPath: text('ftp_path'),
    ftpUsername: text('ftp_username'),
    ftpPasswordEncrypted: text('ftp_password_encrypted'),
    ftpAllowUnencrypted: integer('ftp_allow_unencrypted', {
      mode: 'boolean',
    })
      .notNull()
      .default(false),
    /** SHA-256 of the confirmed certificate; null: it must be valid. */
    ftpCertificateFingerprint: text('ftp_certificate_fingerprint'),
    ftpCertificateConfirmedAt: text('ftp_certificate_confirmed_at'),
    ftpCertificateConfirmedByAccountId: integer(
      'ftp_certificate_confirmed_by_account_id',
    ).references(() => userAccounts.id),
    ftpChangedCertificateFingerprint: text(
      'ftp_changed_certificate_fingerprint',
    ),
    ftpChangedCertificateSeenAt: text('ftp_changed_certificate_seen_at'),
    hostKeyAlgorithm: text('host_key_algorithm'),
    /** The public key as sent by the NAS, base64. */
    hostKey: text('host_key'),
    hostKeyFingerprint: text('host_key_fingerprint'),
    hostKeyConfirmedAt: text('host_key_confirmed_at'),
    hostKeyConfirmedByAccountId: integer(
      'host_key_confirmed_by_account_id',
    ).references(() => userAccounts.id),
    changedHostKeyAlgorithm: text('changed_host_key_algorithm'),
    changedHostKeyFingerprint: text('changed_host_key_fingerprint'),
    changedHostKeySeenAt: text('changed_host_key_seen_at'),
    scheduleHour: integer('schedule_hour').notNull().default(3),
    /**
     * Retention (#254): every stand of the newest `keep_count` days with a
     * stand, and the newest stand of as many weeks, months and years.
     */
    keepDays: integer('keep_count').notNull().default(7),
    keepWeeks: integer('keep_weeks').notNull().default(4),
    keepMonths: integer('keep_months').notNull().default(12),
    keepYears: integer('keep_years').notNull().default(3),
    warnAfterDays: integer('warn_after_days').notNull().default(3),
    /**
     * When the way to the NAS last changed (target, address, user, folder,
     * password, key). Successes before it belong to another target; only
     * such a change ends the wait after a lasting error.
     */
    accessChangedAt: text('access_changed_at'),
    updatedAt: text('updated_at').notNull(),
    updatedByAccountId: integer('updated_by_account_id').references(
      () => userAccounts.id,
    ),
  },
  (table) => [
    check('backup_settings_single_row', sql`${table.id} = 1`),
    check(
      'backup_settings_schedule_hour',
      sql`${table.scheduleHour} BETWEEN 0 AND 23`,
    ),
    check('backup_settings_keep_count', sql`${table.keepDays} >= 1`),
    check('backup_settings_keep_weeks', sql`${table.keepWeeks} >= 0`),
    check('backup_settings_keep_months', sql`${table.keepMonths} >= 0`),
    check('backup_settings_keep_years', sql`${table.keepYears} >= 0`),
    check('backup_settings_warn_after', sql`${table.warnAfterDays} >= 1`),
  ],
)

// Every backup run, newest last; only fixed codes, never paths or names.
export const backupRuns = sqliteTable(
  'backup_run',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    target: text('target', { enum: backupTargetKinds }).notNull(),
    trigger: text('trigger', { enum: backupTriggers }).notNull(),
    status: text('status', { enum: backupRunStatuses }).notNull(),
    errorKind: text('error_kind', { enum: backupErrorKinds }),
    /** Name of the stand on the target, e.g. "2026-11-23T03-00-00Z". */
    stand: text('stand'),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    files: integer('files').notNull().default(0),
    uploadedFiles: integer('uploaded_files').notNull().default(0),
    uploadedBytes: integer('uploaded_bytes').notNull().default(0),
    /** Archive files left out of the stand (see the log for why). */
    skippedFiles: integer('skipped_files').notNull().default(0),
    /**
     * The clean-up removed nothing because a stand bears a time that cannot
     * be right (#254); shown as a notice until a run cleans up again.
     */
    pruneHeld: integer('prune_held', { mode: 'boolean' })
      .notNull()
      .default(false),
    /**
     * Why the clean-up removed nothing: 'listing' when a stand the run saw
     * was missing from its list, 'own' when the stand it had just published
     * was missing from that list (#264); 'clock' or empty for a wrong time.
     */
    pruneHeldReason: text('prune_held_reason', {
      enum: ['clock', 'listing', 'own'],
    }),
    /**
     * Copies on the target found damaged when read back in this run (#157):
     * read completely, of the expected size, with a different checksum.
     */
    damagedCopies: integer('damaged_copies').notNull().default(0),
    /** Damaged copies this run wrote again from an intact original. */
    repairedCopies: integer('repaired_copies').notNull().default(0),
  },
  (table) => [index('backup_run_started_at').on(table.startedAt)],
)

/**
 * Where reading back the copies on a backup target got to (#157): each
 * successful run reads back the copies whose name starts with the next hex
 * digit. Kept per target ("ordner", or "sftp:<host>:<port>:<path>"), so
 * another NAS never moves another target's round on, and a new password
 * keeps it.
 */
export const backupReadBack = sqliteTable('backup_read_back', {
  target: text('target').primaryKey(),
  prefix: text('prefix').notNull(),
  /** Copies the last successful run on this target wrote again. */
  repairedCopies: integer('repaired_copies').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
})

/**
 * Copies on a backup target that a read-back found damaged (#157), per
 * target. Only reported and written again from an intact original: they
 * never decide what a stand lists or what is removed.
 */
export const backupDamagedCopies = sqliteTable(
  'backup_damaged_copy',
  {
    target: text('target').notNull(),
    sha256: text('sha256').notNull(),
    foundAt: text('found_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.target, table.sha256] })],
)

// Checksums of archive files already read, so a backup run reads only new
// or changed files. A row counts only while size, change time and file
// identity are the same.
export const backupFileHashes = sqliteTable('backup_file_hash', {
  path: text('path').primaryKey(),
  size: integer('size').notNull(),
  mtimeNs: text('mtime_ns').notNull(),
  identity: text('identity').notNull(),
  sha256: text('sha256').notNull(),
})

// One row (id 1): the calendar connection over CalDAV (#127). The password
// is encrypted with the key in the file `calendar-key-secret` (data folder),
// never stored in plain text and never sent back to the browser. The
// installation key goes into the name and UID of every entry, so two
// installations writing into the same calendar never touch each other's
// entries.
export const calendarSettings = sqliteTable(
  'calendar_settings',
  {
    id: integer('id').primaryKey(),
    installationKey: text('installation_key').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
    serverUrl: text('server_url').notNull().default(''),
    username: text('username').notNull().default(''),
    passwordEncrypted: text('password_encrypted'),
    calendarUrl: text('calendar_url').notNull().default(''),
    calendarName: text('calendar_name').notNull().default(''),
    allowHomeNetwork: integer('allow_home_network', { mode: 'boolean' })
      .notNull()
      .default(false),
    includePrivate: integer('include_private', { mode: 'boolean' })
      .notNull()
      .default(false),
    /** JSON list of task kinds that go to the calendar. */
    kinds: text('kinds')
      .notNull()
      .default('["termin","frist","einreichen","wiedervorlage"]'),
    reminderTerminDays: integer('reminder_termin_days').notNull().default(1),
    reminderFristDays: integer('reminder_frist_days').notNull().default(3),
    /**
     * Set when the server refused the password (or it cannot be read):
     * nothing more is sent until the user tests or saves the access again,
     * so a provider never locks the account over repeated attempts.
     */
    stoppedReason: text('stopped_reason', { enum: calendarErrorCodes }),
    /** After a passing error (no answer, server error): not before then. */
    retryAt: text('retry_at'),
    retryCount: integer('retry_count').notNull().default(0),
    lastErrorCode: text('last_error_code', { enum: calendarErrorCodes }),
    lastErrorAt: text('last_error_at'),
    lastSuccessAt: text('last_success_at'),
    /** When the calendar was last searched for entries PostFuchs forgot. */
    lastSweepAt: text('last_sweep_at'),
    updatedAt: text('updated_at').notNull(),
    updatedByAccountId: integer('updated_by_account_id').references(
      () => userAccounts.id,
    ),
  },
  (table) => [
    check('calendar_settings_single_row', sql`${table.id} = 1`),
    check(
      'calendar_settings_reminders',
      sql`${table.reminderTerminDays} BETWEEN 0 AND 14 AND ${table.reminderFristDays} BETWEEN 0 AND 14`,
    ),
  ],
)

// One row per task PostFuchs has written (or is about to write) into the
// calendar. No foreign key: the row has to outlive its task, so that the
// entry is still removed when the task is gone. Only entries listed here, or
// found under this installation's own names with its own UID, are ever
// changed or removed.
export const calendarEntries = sqliteTable('calendar_entry', {
  taskId: integer('task_id').primaryKey(),
  calendarUrl: text('calendar_url').notNull(),
  href: text('href').notNull(),
  /** Unknown until the server confirmed the entry with an ETag. */
  etag: text('etag'),
  /** Hash of the entry as last written; null while it is not written. */
  contentHash: text('content_hash'),
  /** The content the server refused, and how often; tried again on change. */
  failedHash: text('failed_hash'),
  failures: integer('failures').notNull().default(0),
  retryAt: text('retry_at'),
  lastErrorCode: text('last_error_code', { enum: calendarErrorCodes }),
})
