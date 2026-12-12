import {
  contractUncertainFields,
  contractUserFields,
  type ContractDetail,
  type ContractSummary,
  type ContractUncertainField,
  type ContractUserField,
  contractCreateSchema,
  contractUpdateSchema,
} from '@postfuchs/shared'
import type { z } from 'zod'
import type { openDatabase } from '../database.js'
import { normalizeSenderName } from '../analysis/senders.js'
import { findOrCreateSender, markUserFields } from '../documents/queries.js'
import {
  activeContractDocument,
  activeDocument,
  shownContract,
  visiblePayment,
} from '../documents/active.js'
import { payableAmounts } from '../payments/queries.js'
import { letterStates } from '../documents/letter-state.js'
import { refile } from '../folders/filing.js'
import { moveRules } from '../folders/manage.js'
import { effectiveLetterDateSql } from '../calendar.js'
import {
  contractDatedFields,
  type ContractDatedField,
  type ContractFieldDates,
} from '../db/schema.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']
type ContractCreate = z.output<typeof contractCreateSchema>
type ContractUpdate = z.output<typeof contractUpdateSchema>

// Letter date when known, otherwise the day the scan arrived.
const sortDateSql = effectiveLetterDateSql()

// Open payments of a contract: those of its letters, and those of the cases
// its letters belong to (a reminder often names no contract).
const openPaymentsWhere = `p.status = 'offen' AND (
  p.document_id IN (SELECT document_id FROM ${activeContractDocument} WHERE contract_id = c.id)
  OR p.case_id IN (
    SELECT d.case_id FROM ${activeContractDocument} cd
    JOIN ${activeDocument} d ON d.id = cd.document_id
    WHERE cd.contract_id = c.id AND d.case_id IS NOT NULL))`

type SummaryRow = Omit<
  ContractSummary,
  'provider' | 'userFields' | 'uncertainFields'
> & {
  providerId: number
  providerName: string
  userFields: string
  uncertainFields: string
  notes: string | null
}

const summarySelect = `SELECT c.id, c.category, c.title, c.provider_id AS providerId,
    s.name AS providerName, c.contract_number AS contractNumber,
    c.premium_cents AS premiumCents, c.premium_interval AS premiumInterval,
    c.end_date AS endDate, c.notice_period AS noticePeriod,
    c.next_premium_change AS nextPremiumChange, c.ended_on AS endedOn,
    c.notes, c.user_fields AS userFields, c.uncertain_fields AS uncertainFields,
    (SELECT count(*) FROM ${activeContractDocument} cd WHERE cd.contract_id = c.id)
      AS documentCount,
    (SELECT count(*) FROM ${visiblePayment} p WHERE ${openPaymentsWhere}) AS openPaymentCount
  FROM contract c JOIN sender s ON s.id = c.provider_id
  WHERE ${shownContract('c')}`

/** Stored JSON lists keep only the values this version knows. */
function parseList<T extends string>(value: string, known: readonly T[]): T[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed)
      ? known.filter((field) => parsed.includes(field))
      : []
  } catch {
    return []
  }
}

function toSummary(row: SummaryRow): ContractSummary {
  return {
    id: row.id,
    category: row.category,
    title: row.title,
    provider: { id: row.providerId, name: row.providerName },
    contractNumber: row.contractNumber,
    premiumCents: row.premiumCents,
    premiumInterval: row.premiumInterval,
    endDate: row.endDate,
    noticePeriod: row.noticePeriod,
    nextPremiumChange: row.nextPremiumChange,
    endedOn: row.endedOn,
    documentCount: row.documentCount,
    openPaymentCount: row.openPaymentCount,
    userFields: parseList(row.userFields, contractUserFields),
    uncertainFields: parseList(row.uncertainFields, contractUncertainFields),
  }
}

export function listContracts(sqlite: Sqlite): ContractSummary[] {
  return sqlite
    .prepare<[], SummaryRow>(
      `${summarySelect}
       ORDER BY s.name COLLATE NOCASE, c.title COLLATE NOCASE, c.id`,
    )
    .all()
    .map(toSummary)
}

export function getContract(
  sqlite: Sqlite,
  id: number,
  today: string,
): ContractDetail | undefined {
  const row = sqlite
    .prepare<[number], SummaryRow>(`${summarySelect} AND c.id = ?`)
    .get(id)
  if (!row) return undefined
  const documents = sqlite
    .prepare<
      [number],
      Omit<ContractDetail['documents'][number], 'letterState'>
    >(
      `SELECT d.id, d.letter_date AS letterDate, d.received_at AS receivedAt,
         d.doc_type AS docType, s.name AS senderName, d.summary
       FROM ${activeContractDocument} cd
       JOIN ${activeDocument} d ON d.id = cd.document_id
       LEFT JOIN sender s ON s.id = d.sender_id
       WHERE cd.contract_id = ?
       ORDER BY ${sortDateSql} DESC, d.id DESC`,
    )
    .all(id)
  const openPayments = sqlite
    .prepare<[number], ContractDetail['openPayments'][number]>(
      `SELECT p.id, p.document_id AS documentId, p.amount_cents AS amountCents,
         p.currency, p.recipient, p.due_date AS dueDate,
         p.dunning_level AS dunningLevel
       FROM ${visiblePayment} p, contract c
       WHERE c.id = ? AND ${openPaymentsWhere}
       ORDER BY p.due_date IS NULL, p.due_date, p.id`,
    )
    .all(id)
  // A confirmed remainder counts here as on the to-do page (#35).
  const payable = payableAmounts(
    sqlite,
    openPayments.map(({ id: paymentId }) => paymentId),
  )
  const states = letterStates(
    sqlite,
    documents.map((letter) => letter.id),
    today,
  )
  return {
    ...toSummary(row),
    notes: row.notes,
    documents: documents.map((letter) => ({
      ...letter,
      letterState: states.get(letter.id)?.letterState ?? null,
    })),
    openPayments: openPayments.map((payment) => ({
      ...payment,
      amountCents: payable.get(payment.id) ?? payment.amountCents,
    })),
  }
}

/** Database columns of the details a user can set, by user field. */
const columns: Record<
  Exclude<ContractUserField, 'category' | 'provider' | 'premium'>,
  { column: string; key: keyof ContractUpdate }
> = {
  title: { column: 'title', key: 'title' },
  contract_number: { column: 'contract_number', key: 'contractNumber' },
  end_date: { column: 'end_date', key: 'endDate' },
  notice_period: { column: 'notice_period', key: 'noticePeriod' },
  next_premium_change: {
    column: 'next_premium_change',
    key: 'nextPremiumChange',
  },
  notes: { column: 'notes', key: 'notes' },
}

/** The assignments of one change; `fields` lists what the user set. */
function changes(update: ContractUpdate) {
  const set: Record<string, string | number | null> = {}
  const fields: ContractUserField[] = []
  if (update.category !== undefined) {
    set.category = update.category
    // The analysis matches contracts by the kind it reads. A changed category
    // keeps the kind, so later letters still find the contract; only an
    // insurance always becomes one.
    if (update.category === 'versicherung') set.kind = 'versicherung'
    fields.push('category')
  }
  if (
    update.premiumCents !== undefined ||
    update.premiumInterval !== undefined
  ) {
    if (update.premiumCents !== undefined)
      set.premium_cents = update.premiumCents
    if (update.premiumInterval !== undefined)
      set.premium_interval = update.premiumInterval
    fields.push('premium')
  }
  for (const [field, { column, key }] of Object.entries(columns)) {
    const value = update[key]
    if (value === undefined) continue
    set[column] = value as string | null
    fields.push(field as ContractUserField)
  }
  return { set, fields }
}

function providerFor(sqlite: Sqlite, name: string) {
  return findOrCreateSender(sqlite, name)
}

/** A contract entered by hand; the analysis never changes it. */
export function createContract(
  sqlite: Sqlite,
  input: ContractCreate,
): number | 'invalid-provider' {
  // A name of only a legal form or punctuation ("GmbH") names no provider.
  if (!normalizeSenderName(input.providerName)) return 'invalid-provider'
  return sqlite.transaction(() => {
    const { set, fields } = changes(input)
    const values: Record<string, string | number | null> = {
      kind: input.category === 'versicherung' ? 'versicherung' : 'vertrag',
      ...set,
      provider_id: providerFor(sqlite, input.providerName),
      origin: 'user',
      user_fields: JSON.stringify(['provider', ...fields]),
    }
    const names = Object.keys(values)
    return Number(
      sqlite
        .prepare(
          `INSERT INTO contract (${names.join(', ')})
           VALUES (${names.map((name) => `@${name}`).join(', ')})`,
        )
        .run(values).lastInsertRowid,
    )
  })()
}

function contractExists(sqlite: Sqlite, id: number) {
  return (
    sqlite
      .prepare(
        `SELECT 1 FROM contract c WHERE id = ? AND ${shownContract('c')}`,
      )
      .pluck()
      .get(id) === 1
  )
}

function storedLists(sqlite: Sqlite, id: number) {
  const row = sqlite
    .prepare<[number], { userFields: string; uncertainFields: string }>(
      `SELECT user_fields AS userFields, uncertain_fields AS uncertainFields
       FROM contract WHERE id = ?`,
    )
    .get(id)!
  return {
    userFields: parseList(row.userFields, contractUserFields),
    uncertainFields: parseList(row.uncertainFields, contractUncertainFields),
  }
}

/**
 * Applies a correction by hand. Corrected details are listed in the
 * contract's user fields, so a re-analysis keeps them.
 */
export function updateContract(
  sqlite: Sqlite,
  id: number,
  update: ContractUpdate,
): 'ok' | 'not-found' | 'invalid-provider' {
  if (
    update.providerName !== undefined &&
    !normalizeSenderName(update.providerName)
  )
    return 'invalid-provider'
  return sqlite.transaction(() => {
    if (!contractExists(sqlite, id)) return 'not-found'
    const { set, fields } = changes(update)
    if (update.providerName !== undefined) {
      set.provider_id = providerFor(sqlite, update.providerName)
      fields.push('provider')
    }
    if (update.endedOn !== undefined) set.ended_on = update.endedOn
    const stored = storedLists(sqlite, id)
    const userFields = new Set([...stored.userFields, ...fields])
    // A value the user typed is no longer an uncertain reading.
    const uncertain = stored.uncertainFields.filter(
      (field) => !userFields.has(field),
    )
    set.user_fields = JSON.stringify(
      contractUserFields.filter((field) => userFields.has(field)),
    )
    set.uncertain_fields = JSON.stringify(uncertain)
    sqlite
      .prepare(
        `UPDATE contract SET ${Object.keys(set)
          .map((column) => `${column} = @${column}`)
          .join(', ')} WHERE id = @id`,
      )
      .run({ ...set, id })
    return 'ok' as const
  })()
}

type ContractRow = {
  id: number
  category: string
  providerId: number
  title: string | null
  contractNumber: string | null
  premiumCents: number | null
  premiumInterval: string | null
  endDate: string | null
  noticePeriod: string | null
  nextPremiumChange: string | null
  endedOn: string | null
  notes: string | null
  origin: 'ai' | 'user'
  userFields: string
  uncertainFields: string
  fieldDates: string
}

function contractRow(sqlite: Sqlite, id: number) {
  return sqlite
    .prepare<[number], ContractRow>(
      `SELECT id, category, provider_id AS providerId, title, contract_number AS contractNumber,
         premium_cents AS premiumCents, premium_interval AS premiumInterval,
         end_date AS endDate, notice_period AS noticePeriod,
         next_premium_change AS nextPremiumChange, ended_on AS endedOn, notes, origin,
         user_fields AS userFields, uncertain_fields AS uncertainFields,
         field_dates AS fieldDates
       FROM contract c WHERE id = ? AND ${shownContract('c')}`,
    )
    .get(id)
}

function isDatedField(field: string): field is ContractDatedField {
  return (contractDatedFields as readonly string[]).includes(field)
}

/** The source letter dates of a contract's details (see schema.ts, #177). */
function parseFieldDates(json: string): ContractFieldDates {
  const parsed: unknown = JSON.parse(json)
  const dates: ContractFieldDates = {}
  if (typeof parsed !== 'object' || parsed === null) return dates
  for (const [field, date] of Object.entries(parsed))
    if (isDatedField(field) && typeof date === 'string') dates[field] = date
  return dates
}

/** Details compared for protection, with columns for values that can be copied. */
const mergeable: {
  field: ContractUserField
  keys: (keyof ContractRow)[]
  columns?: string[]
}[] = [
  { field: 'category', keys: ['category'] },
  { field: 'provider', keys: ['providerId'] },
  { field: 'title', keys: ['title'], columns: ['title'] },
  {
    field: 'contract_number',
    keys: ['contractNumber'],
    columns: ['contract_number'],
  },
  {
    field: 'premium',
    keys: ['premiumCents', 'premiumInterval'],
    columns: ['premium_cents', 'premium_interval'],
  },
  { field: 'end_date', keys: ['endDate'], columns: ['end_date'] },
  {
    field: 'notice_period',
    keys: ['noticePeriod'],
    columns: ['notice_period'],
  },
  {
    field: 'next_premium_change',
    keys: ['nextPremiumChange'],
    columns: ['next_premium_change'],
  },
]

/**
 * Merges a duplicate into the contract to keep. All letters of both end up
 * with the kept contract, assigned by hand, so a re-analysis never splits
 * them up again. Details the kept contract lacks come from the duplicate;
 * notes of both are kept. The duplicate is removed afterwards.
 */
export function mergeContracts(
  sqlite: Sqlite,
  targetId: number,
  sourceId: number,
): 'ok' | 'not-found' | 'source-not-found' | 'same' {
  return sqlite.transaction(() => {
    const target = contractRow(sqlite, targetId)
    if (!target) return 'not-found'
    if (targetId === sourceId) return 'same'
    const source = contractRow(sqlite, sourceId)
    if (!source) return 'source-not-found'

    const documentIds = sqlite
      .prepare<[number, number], number>(
        // trash-guard: letters in the trash move along, for their restore
        `SELECT DISTINCT document_id FROM contract_document
         WHERE contract_id IN (?, ?)`,
      )
      .pluck()
      .all(targetId, sourceId)
    const link = sqlite.prepare(
      `INSERT INTO contract_document (contract_id, document_id, origin)
       VALUES (?, ?, 'user')
       ON CONFLICT (contract_id, document_id) DO UPDATE SET origin = 'user'`,
    )
    for (const documentId of documentIds) {
      link.run(targetId, documentId)
      markUserFields(sqlite, documentId, ['contract'], { protectRow: false })
    }

    const set: Record<string, string | number | null> = {}
    const targetLists = {
      userFields: new Set(parseList(target.userFields, contractUserFields)),
      uncertain: new Set(
        parseList(target.uncertainFields, contractUncertainFields),
      ),
    }
    const targetDates = parseFieldDates(target.fieldDates)
    const sourceDates = parseFieldDates(source.fieldDates)
    const sourceUser = parseList(source.userFields, contractUserFields)
    const sourceUncertain = parseList(
      source.uncertainFields,
      contractUncertainFields,
    )
    for (const { field, keys, columns: names } of mergeable) {
      // A detail the user set (or cleared) on the kept contract stays.
      if (targetLists.userFields.has(field)) continue
      // Amount and interval belong together: a premium comes as a whole.
      let taken = false
      if (names && target[keys[0]!] === null && source[keys[0]!] !== null) {
        keys.forEach((key, index) => {
          set[names[index]!] = source[key] as string | number | null
        })
        taken = true
        // The date of the letter the value came from moves with it (#177).
        if (isDatedField(field)) {
          const date = sourceDates[field]
          if (date === undefined) delete targetDates[field]
          else targetDates[field] = date
        }
      } else if (names && target[keys[0]!] === null) {
        // Without an amount on either side, a known interval may still help;
        // next to an amount of its own it would change what that amount means.
        keys.slice(1).forEach((key, index) => {
          if (target[key] !== null || source[key] === null) return
          set[names[index + 1]!] = source[key] as string | number | null
          taken = true
        })
      }
      const uncertainField = field as ContractUncertainField
      if (
        sourceUser.includes(field) &&
        (taken || keys.every((key) => target[key] === source[key]))
      ) {
        targetLists.userFields.add(field)
        targetLists.uncertain.delete(uncertainField)
      } else if (taken && sourceUncertain.includes(uncertainField)) {
        targetLists.uncertain.add(uncertainField)
      }
    }
    if (target.endedOn === null && source.endedOn !== null)
      set.ended_on = source.endedOn
    if (source.notes) {
      set.notes = target.notes
        ? `${target.notes}\n\n${source.notes}`
        : source.notes
      targetLists.userFields.add('notes')
    }
    if (source.origin === 'user') set.origin = 'user'
    set.user_fields = JSON.stringify(
      contractUserFields.filter((field) => targetLists.userFields.has(field)),
    )
    set.uncertain_fields = JSON.stringify(
      contractUncertainFields.filter((field) =>
        targetLists.uncertain.has(field),
      ),
    )
    set.field_dates = JSON.stringify(targetDates)
    sqlite
      .prepare(
        `UPDATE contract SET ${Object.keys(set)
          .map((column) => `${column} = @${column}`)
          .join(', ')} WHERE id = @id`,
      )
      .run({ ...set, id: targetId })
    // The filing rules of the merged contract now hold for the target (#113).
    moveRules(sqlite, 'contract_id', sourceId, targetId)
    sqlite.prepare('DELETE FROM contract WHERE id = ?').run(sourceId)
    refile(sqlite, new Date())
    return 'ok' as const
  })()
}

function documentExists(sqlite: Sqlite, id: number) {
  return (
    sqlite
      .prepare(`SELECT 1 FROM ${activeDocument} d WHERE id = ?`)
      .pluck()
      .get(id) === 1
  )
}

/**
 * Assigns a letter to a contract by hand. From then on the analysis leaves
 * the letter's contracts as the user set them.
 */
export function assignContract(
  sqlite: Sqlite,
  documentId: number,
  contractId: number,
): 'ok' | 'not-found' | 'contract-not-found' {
  return sqlite.transaction(() => {
    if (!documentExists(sqlite, documentId)) return 'not-found'
    if (!contractExists(sqlite, contractId)) return 'contract-not-found'
    sqlite
      .prepare(
        `INSERT INTO contract_document (contract_id, document_id, origin)
         VALUES (?, ?, 'user')
         ON CONFLICT (contract_id, document_id) DO UPDATE SET origin = 'user'`,
      )
      .run(contractId, documentId)
    markUserFields(sqlite, documentId, ['contract'], { protectRow: false })
    refile(sqlite, new Date())
    return 'ok' as const
  })()
}

/**
 * Detaches a letter from a contract by hand; a re-analysis does not assign
 * it again. The contract stays, even without letters.
 */
export function detachContract(
  sqlite: Sqlite,
  documentId: number,
  contractId: number,
): 'ok' | 'not-found' {
  return sqlite.transaction(() => {
    if (!documentExists(sqlite, documentId)) return 'not-found'
    const removed = sqlite
      .prepare(
        'DELETE FROM contract_document WHERE contract_id = ? AND document_id = ?',
      )
      .run(contractId, documentId).changes
    // A link that is already gone (double click, old page) changes nothing.
    if (removed > 0) {
      markUserFields(sqlite, documentId, ['contract'], { protectRow: false })
      refile(sqlite, new Date())
    }
    return 'ok' as const
  })()
}
