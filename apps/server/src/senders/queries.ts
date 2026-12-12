import {
  isValidIban,
  normalizeIban,
  senderDetailFields,
  senderKinds,
  senderReferenceKinds,
  senderUserFields,
  type MergeSuggestion,
  type MergeSuggestionReason,
  type SenderDetail,
  type SenderKind,
  type SenderList,
  type SenderReference,
  type SenderReferenceKind,
  type SenderUserField,
  senderListQuerySchema,
  senderUpdateSchema,
} from '@postfuchs/shared'
import type { z } from 'zod'
import { refreshCase, removeEmptyCase } from '../analysis/cases.js'
import { normalizeReference } from '../analysis/conversions.js'
import { normalizeSenderName } from '../analysis/senders.js'
import { effectiveLetterDateSql } from '../calendar.js'
import {
  activeContractDocument,
  activeDocument,
  caseTitleSql,
  shownCase,
  shownContract,
  visiblePayment,
} from '../documents/active.js'
import { letterStates } from '../documents/letter-state.js'
import type { openDatabase } from '../database.js'
import { listPayments } from '../payments/queries.js'
import { refile } from '../folders/filing.js'
import { moveRules } from '../folders/manage.js'
import {
  paidCentsSql,
  transferRef,
  transferRows,
  transferSenderSql,
} from '../payments/transfer-refs.js'
import { ibanTrust, paymentSenderSql, trustedIbans } from './ibans.js'

type Database = ReturnType<typeof openDatabase>
type Sqlite = Database['sqlite']
type ListQuery = z.output<typeof senderListQuerySchema>
type SenderUpdate = z.output<typeof senderUpdateSchema>

// Letter date when known, otherwise the day the scan arrived.
const letterDateSql = effectiveLetterDateSql()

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

function asKind(value: string | null): SenderKind | null {
  return senderKinds.find((kind) => kind === value) ?? null
}

type SenderRow = {
  id: number
  name: string
  normalizedName: string
  origin: 'ai' | 'user'
  kind: string | null
  address: string | null
  phone: string | null
  email: string | null
  website: string | null
  notes: string | null
  userFields: string
  detailDates: string
}

function senderRow(sqlite: Sqlite, id: number) {
  return sqlite
    .prepare<[number], SenderRow>(
      `SELECT id, name, normalized_name AS normalizedName, origin, kind,
         address, phone, email, website, notes, user_fields AS userFields,
         detail_dates AS detailDates
       FROM sender WHERE id = ?`,
    )
    .get(id)
}

/**
 * Senders worth listing: those with letters, letters written on their
 * behalf, cases or contracts, and those the user created or worked on. A
 * creditor that a re-analysis no longer reads drops out of the list.
 */
const visibleSql = `(
  s.origin = 'user' OR s.user_fields <> '[]'
  OR EXISTS (SELECT 1 FROM ${activeDocument} d WHERE d.sender_id = s.id)
  OR EXISTS (SELECT 1 FROM ${activeDocument} d WHERE d.creditor_id = s.id)
  -- A paid payment whose letter was deleted for good (#81) keeps its sender.
  OR EXISTS (SELECT 1 FROM ${visiblePayment} x
    WHERE x.deleted_letter_sender_id = s.id AND x.document_id IS NULL)
  OR EXISTS (SELECT 1 FROM "case" c WHERE c.sender_id = s.id AND ${shownCase('c')})
  OR EXISTS (SELECT 1 FROM contract k WHERE k.provider_id = s.id
    AND ${shownContract('k')})
  OR EXISTS (SELECT 1 FROM sender_alias a WHERE a.sender_id = s.id)
  OR EXISTS (SELECT 1 FROM sender_iban i WHERE i.sender_id = s.id)
  OR EXISTS (SELECT 1 FROM sender_reference r WHERE r.sender_id = s.id)
  -- A transfer the user entered (#93) is the user's own record; it belongs
  -- to the sender it went to (see transferSenderSql).
  OR EXISTS (SELECT 1 FROM transfer t WHERE ${transferSenderSql('t')} = s.id))`

function aliasesOf(sqlite: Sqlite, senderId: number) {
  return sqlite
    .prepare<[number], string>(
      `SELECT name FROM sender_alias WHERE sender_id = ?
       ORDER BY name COLLATE NOCASE, id`,
    )
    .pluck()
    .all(senderId)
}

// ---------------------------------------------------------------- suggestions

type VisibleSender = { id: number; name: string; normalizedName: string }

function visibleSenders(sqlite: Sqlite) {
  return sqlite
    .prepare<[], VisibleSender>(
      `SELECT s.id, s.name, s.normalized_name AS normalizedName
       FROM sender s WHERE ${visibleSql} ORDER BY s.id`,
    )
    .all()
}

/** Reference numbers shorter than this say too little to suggest a merge. */
const minSuggestionReference = 6

/**
 * Pairs of senders that may be one and the same (#19). PostFuchs never
 * merges them by itself; the user decides. Reasons: the same bank account,
 * the same customer or contract number, or one name continuing the other
 * ("Stadtwerke Musterstadt" and "Stadtwerke Musterstadt Netz"). Pairs the
 * user turned down are left out.
 */
export function mergeSuggestions(
  sqlite: Sqlite,
  senderId?: number,
): Map<number, MergeSuggestion[]> {
  const senders = visibleSenders(sqlite)
  const byId = new Map(senders.map((sender) => [sender.id, sender]))
  const reasons = new Map<string, Set<MergeSuggestionReason>>()
  const add = (a: number, b: number, reason: MergeSuggestionReason) => {
    if (a === b || !byId.has(a) || !byId.has(b)) return
    const key = a < b ? `${a}:${b}` : `${b}:${a}`
    const set = reasons.get(key) ?? new Set<MergeSuggestionReason>()
    set.add(reason)
    reasons.set(key, set)
  }
  const pairsBy = (
    rows: { senderId: number; value: string }[],
    reason: MergeSuggestionReason,
  ) => {
    const owners = new Map<string, Set<number>>()
    for (const { senderId, value } of rows) {
      const set = owners.get(value) ?? new Set<number>()
      set.add(senderId)
      owners.set(value, set)
    }
    for (const ids of owners.values()) {
      if (senderId !== undefined) {
        if (ids.has(senderId)) for (const id of ids) add(senderId, id, reason)
        continue
      }
      const list = [...ids]
      for (let i = 0; i < list.length; i += 1)
        for (let j = i + 1; j < list.length; j += 1)
          add(list[i]!, list[j]!, reason)
    }
  }

  pairsBy(
    sqlite
      .prepare<[], { senderId: number; value: string }>(
        `SELECT DISTINCT ${paymentSenderSql} AS senderId, p.iban AS value
         FROM ${visiblePayment} p
         JOIN ${activeDocument} d ON d.id = p.document_id
         JOIN "case" c ON c.id = p.case_id
         WHERE p.iban IS NOT NULL AND ${paymentSenderSql} IS NOT NULL
         UNION
         SELECT sender_id, iban FROM sender_iban`,
      )
      .all(),
    'iban',
  )
  pairsBy(
    sqlite
      .prepare<[], { senderId: number; value: string }>(
        `SELECT sender_id AS senderId, customer_number AS value FROM ${activeDocument}
         WHERE sender_id IS NOT NULL AND customer_number IS NOT NULL
         UNION
         SELECT sender_id, contract_number FROM ${activeDocument}
         WHERE sender_id IS NOT NULL AND contract_number IS NOT NULL
         UNION
         SELECT c.provider_id, c.contract_number FROM contract c
         WHERE c.contract_number IS NOT NULL AND ${shownContract('c')}
         UNION
         SELECT sender_id, value FROM sender_reference
         WHERE kind IN ('customer', 'contract')`,
      )
      .all()
      .map(({ senderId, value }) => ({
        senderId,
        value: normalizeReference(value),
      }))
      .filter(({ value }) => value.length >= minSuggestionReference),
    'reference',
  )
  // One name continues the other word by word; the shorter one must say
  // enough on its own ("aok" alone is too short).
  const tokens = senders.map((sender) => ({
    id: sender.id,
    words: sender.normalizedName.split(' '),
    compact: sender.normalizedName.replaceAll(' ', ''),
  }))
  const selected =
    senderId === undefined ? tokens : tokens.filter(({ id }) => id === senderId)
  // Keep the order of the full directory for names that sort equally.
  const others = (id: number) => (id === senderId ? tokens : selected)
  // The same name with other word breaks ("Muster-Stadt", "Musterstadt").
  for (const a of tokens)
    for (const b of others(a.id))
      if (a.id < b.id && a.compact === b.compact) add(a.id, b.id, 'name')
  for (const a of tokens)
    for (const b of others(a.id)) {
      if (a.words.length >= b.words.length) continue
      const prefix = a.words.join(' ')
      if (a.words.length < 2 && prefix.length < 6) continue
      if (b.words.slice(0, a.words.length).join(' ') === prefix)
        add(a.id, b.id, 'name')
    }

  const dismissed = new Set(
    sqlite
      .prepare<[], { a: number; b: number }>(
        `SELECT sender_id AS a, other_sender_id AS b
         FROM sender_suggestion_dismissed`,
      )
      .all()
      .map(({ a, b }) => `${a}:${b}`),
  )
  const result = new Map<number, MergeSuggestion[]>()
  for (const [key, set] of reasons) {
    if (dismissed.has(key)) continue
    const [a, b] = key.split(':').map(Number) as [number, number]
    const ordered = [...set].sort()
    for (const [self, other] of [
      [a, b],
      [b, a],
    ] as const) {
      if (senderId !== undefined && self !== senderId) continue
      const list = result.get(self) ?? []
      list.push({
        other: { id: other, name: byId.get(other)!.name },
        reasons: ordered,
      })
      result.set(self, list)
    }
  }
  for (const list of result.values())
    list.sort((x, y) => x.other.name.localeCompare(y.other.name, 'de'))
  return result
}

/** The user says two senders are not the same; the suggestion stays away. */
export function dismissSuggestion(
  sqlite: Sqlite,
  senderId: number,
  otherId: number,
): 'ok' | 'not-found' | 'same' {
  if (senderId === otherId) return 'same'
  return sqlite.transaction(() => {
    if (!senderRow(sqlite, senderId) || !senderRow(sqlite, otherId))
      return 'not-found' as const
    sqlite
      .prepare(
        `INSERT INTO sender_suggestion_dismissed (sender_id, other_sender_id)
         VALUES (?, ?) ON CONFLICT DO NOTHING`,
      )
      .run(Math.min(senderId, otherId), Math.max(senderId, otherId))
    return 'ok' as const
  })()
}

// ----------------------------------------------------------------------- list

export function listSenders(sqlite: Sqlite, query: ListQuery): SenderList {
  const where = [visibleSql]
  const params: Record<string, string> = {}
  if (query.q) {
    params.like = `%${query.q.replace(/[\\%_]/gu, (char) => `\\${char}`)}%`
    where.push(`(unicode_lower(s.name) LIKE unicode_lower(@like) ESCAPE '\\' OR EXISTS (
      SELECT 1 FROM sender_alias a WHERE a.sender_id = s.id
        AND unicode_lower(a.name) LIKE unicode_lower(@like) ESCAPE '\\'))`)
  }
  if (query.art) {
    where.push('s.kind = @kind')
    params.kind = query.art
  }
  const rows = sqlite
    .prepare<
      Record<string, string>,
      {
        id: number
        name: string
        kind: string | null
        documentCount: number
        openPaymentCount: number
        lastLetterDate: string | null
      }
    >(
      `SELECT s.id, s.name, s.kind,
         (SELECT count(*) FROM ${activeDocument} d WHERE d.sender_id = s.id)
           AS documentCount,
         (SELECT count(*) FROM ${visiblePayment} p
            JOIN ${activeDocument} d ON d.id = p.document_id
            JOIN "case" c ON c.id = p.case_id
          WHERE p.status = 'offen' AND ${paymentSenderSql} = s.id)
           AS openPaymentCount,
         (SELECT max(${letterDateSql}) FROM ${activeDocument} d WHERE d.sender_id = s.id)
           AS lastLetterDate
       FROM sender s WHERE ${where.join(' AND ')}
       ORDER BY s.name COLLATE NOCASE, s.id`,
    )
    .all(params)
  const suggestions = mergeSuggestions(sqlite)
  let pairs = 0
  for (const list of suggestions.values()) pairs += list.length
  return {
    items: rows.map((row) => ({
      ...row,
      kind: asKind(row.kind),
      aliases: aliasesOf(sqlite, row.id),
      suggestionCount: suggestions.get(row.id)?.length ?? 0,
    })),
    suggestionCount: pairs / 2,
  }
}

// --------------------------------------------------------------------- detail

function senderIbans(sqlite: Sqlite, senderId: number) {
  const seen = sqlite
    .prepare<
      [number],
      {
        iban: string
        firstSeen: string
        lastSeen: string
        letterCount: number
      }
    >(
      `SELECT p.iban, min(${letterDateSql}) AS firstSeen,
         max(${letterDateSql}) AS lastSeen,
         count(DISTINCT p.document_id) AS letterCount
       FROM ${visiblePayment} p
       JOIN ${activeDocument} d ON d.id = p.document_id
       JOIN "case" c ON c.id = p.case_id
       WHERE p.iban IS NOT NULL AND ${paymentSenderSql} = ?
         -- Accounts named in letters; one typed by hand is no letter's (#118).
         AND p.origin = 'ai' AND p.iban_by_hand = 0
       GROUP BY p.iban ORDER BY firstSeen, p.iban`,
    )
    .all(senderId)
  const trust = ibanTrust(sqlite, senderId)
  const oldest = trust.oldest.get(senderId)
  const confirmed = trust.confirmed.get(senderId) ?? new Set<string>()
  const trusted = new Set(trustedIbans(trust, senderId))
  const list: SenderDetail['ibans'] = seen.map((row) => ({
    ...row,
    oldest: row.iban === oldest,
    confirmed: confirmed.has(row.iban),
    trusted: trusted.has(row.iban),
  }))
  for (const iban of confirmed)
    if (!seen.some((row) => row.iban === iban))
      list.push({
        iban,
        firstSeen: null,
        lastSeen: null,
        letterCount: 0,
        oldest: false,
        confirmed: true,
        trusted: true,
      })
  return list
}

function senderReferences(sqlite: Sqlite, senderId: number) {
  const references: SenderReference[] = []
  const known = new Set<string>()
  const push = (
    id: number | null,
    kind: SenderReferenceKind,
    value: string,
    origin: 'ai' | 'user',
  ) => {
    const key = `${kind}:${normalizeReference(value)}`
    if (known.has(key)) return
    known.add(key)
    references.push({ id, kind, value, origin })
  }
  // Entered by hand first: they are the user's word.
  for (const row of sqlite
    .prepare<[number], { id: number; kind: string; value: string }>(
      `SELECT id, kind, value FROM sender_reference WHERE sender_id = ?
       ORDER BY id`,
    )
    .all(senderId)) {
    const kind = senderReferenceKinds.find((k) => k === row.kind)
    if (kind) push(row.id, kind, row.value, 'user')
  }
  for (const row of sqlite
    .prepare<
      [number],
      { customer: string | null; contract: string | null; file: string | null }
    >(
      `SELECT customer_number AS customer, contract_number AS contract,
         file_number AS file
       FROM ${activeDocument} d WHERE d.sender_id = ?
       ORDER BY ${letterDateSql} DESC, d.id DESC`,
    )
    .all(senderId)) {
    if (row.customer) push(null, 'customer', row.customer, 'ai')
    if (row.contract) push(null, 'contract', row.contract, 'ai')
    if (row.file) push(null, 'file', row.file, 'ai')
  }
  return references
}

/**
 * The spellings the sender's letters were read under, plus the further
 * spellings (aliases) without letters. The spelling of the sender's own
 * name cannot be split off.
 */
function senderSpellings(sqlite: Sqlite, sender: SenderRow) {
  const groups = new Map<
    string,
    { names: Map<string, number>; documentCount: number }
  >()
  for (const name of sqlite
    .prepare<[number], string>(
      `SELECT sender_name_read FROM ${activeDocument}
       WHERE sender_id = ? AND sender_name_read IS NOT NULL
         AND 'sender' NOT IN (SELECT value FROM json_each(user_fields))`,
    )
    .pluck()
    .all(sender.id)) {
    const normalized = normalizeSenderName(name)
    if (!normalized) continue
    const group = groups.get(normalized) ?? {
      names: new Map<string, number>(),
      documentCount: 0,
    }
    group.names.set(name, (group.names.get(name) ?? 0) + 1)
    group.documentCount += 1
    groups.set(normalized, group)
  }
  for (const alias of sqlite
    .prepare<[number], { name: string; normalizedName: string }>(
      `SELECT name, normalized_name AS normalizedName FROM sender_alias
       WHERE sender_id = ?`,
    )
    .all(sender.id))
    if (!groups.has(alias.normalizedName))
      groups.set(alias.normalizedName, {
        names: new Map([[alias.name, 0]]),
        documentCount: 0,
      })
  return [...groups]
    .map(([normalized, group]) => ({
      // The spelling read most often stands for the group.
      name: [...group.names].sort((a, b) => b[1] - a[1])[0]![0],
      main: normalized === sender.normalizedName,
      documentCount: group.documentCount,
    }))
    .sort(
      (a, b) =>
        Number(b.main) - Number(a.main) || a.name.localeCompare(b.name, 'de'),
    )
}

/**
 * The sender's open payments with what is to pay now, worked out exactly as
 * on the to-do page (a confirmed remainder only while it still fits, #35).
 */
function openPaymentsOf(sqlite: Sqlite, senderId: number, today: string) {
  const { items, deferred } = listPayments(
    sqlite,
    { ansicht: 'offen', absender: senderId },
    today,
  )
  return [...items, ...deferred]
}

/**
 * The sender's transfers (#93), newest first, each with the payments it
 * covers: those that went to the sender (see transferSenderSql), counted
 * here, and those covering a payment of the sender but counted at the
 * sender they went to (their payments have several senders, e.g. after
 * splitting). Dates as in transferDateSql.
 */
function transfersOf(
  sqlite: Sqlite,
  senderId: number,
): SenderDetail['history']['transfers'] {
  const refs = transferRows(
    sqlite,
    `WHERE ${transferSenderSql('t')} = ? OR EXISTS (
       SELECT 1 FROM ${visiblePayment} m
       LEFT JOIN ${activeDocument} md ON md.id = m.document_id
       JOIN "case" mc ON mc.id = m.case_id
       WHERE m.transfer_id = t.id AND coalesce(md.sender_id,
         m.deleted_letter_sender_id, mc.sender_id) = ?)`,
    senderId,
    senderId,
  )
  const covered = sqlite.prepare<
    [number],
    {
      paymentId: number
      documentId: number | null
      letterDeletedAt: string | null
      letterInTrash: 0 | 1
      paidCents: number
      currency: string
      occasion: string | null
      letterDate: string | null
    }
  >(
    // Covered payments are paid, so they stay also without their letter.
    `SELECT p.id AS paymentId, d.id AS documentId,
       CASE WHEN d.id IS NULL THEN p.letter_deleted_at END AS letterDeletedAt,
       (d.id IS NULL AND p.document_id IS NOT NULL) AS letterInTrash,
       ${paidCentsSql('p')} AS paidCents, p.currency,
       coalesce(d.summary, d.subject, p.deleted_letter_occasion, c.title) AS occasion,
       coalesce(d.letter_date, p.deleted_letter_date) AS letterDate
     FROM ${visiblePayment} p
     LEFT JOIN ${activeDocument} d ON d.id = p.document_id
     JOIN "case" c ON c.id = p.case_id
     WHERE p.transfer_id = ?
     -- Without a letter date the arrival day stands in, as everywhere (#109).
     ORDER BY coalesce(${letterDateSql}, p.deleted_letter_date) IS NULL,
       coalesce(${letterDateSql}, p.deleted_letter_date), p.id`,
  )
  return [...refs.values()]
    .map((row) => ({
      ...transferRef(row),
      date: row.date,
      countedHere: row.senderId === senderId,
      payments: covered.all(row.id).map((payment) => ({
        ...payment,
        letterInTrash: payment.letterInTrash === 1,
      })),
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
}

function paymentHistory(
  sqlite: Sqlite,
  senderId: number,
  payable: Map<number, number>,
): SenderDetail['history'] {
  const rows = sqlite
    .prepare<
      [number],
      {
        paymentId: number
        documentId: number | null
        status: 'offen' | 'bezahlt'
        amountCents: number
        currency: string
        paidAt: string | null
        letterDate: string | null
        occasion: string | null
        caseId: number
        caseTitle: string
        effectiveDate: string
      }
    >(
      `SELECT p.id AS paymentId, d.id AS documentId, p.status,
         -- What was paid: a confirmed remainder (#35), else the amount.
         CASE WHEN p.status = 'bezahlt'
           THEN coalesce(p.remainder_cents, p.amount_cents)
           ELSE p.amount_cents END AS amountCents,
         p.currency, p.paid_at AS paidAt,
         coalesce(d.letter_date, p.deleted_letter_date) AS letterDate,
         coalesce(d.summary, d.subject, p.deleted_letter_occasion, c.title) AS occasion,
         c.id AS caseId, ${caseTitleSql('c')} AS caseTitle,
         coalesce(p.paid_at, ${letterDateSql}, p.deleted_letter_date) AS effectiveDate
       -- A paid payment stays without its letter (#81), with its details.
       FROM ${visiblePayment} p
       LEFT JOIN ${activeDocument} d ON d.id = p.document_id
       JOIN "case" c ON c.id = p.case_id
       WHERE coalesce(d.sender_id, p.deleted_letter_sender_id, c.sender_id) = ?
         AND p.status IN ('offen', 'bezahlt')
         -- A payment of a transfer (#93) is listed under that transfer and
         -- counted once, with the transfer.
         AND p.transfer_id IS NULL
       ORDER BY p.status = 'offen' DESC, effectiveDate DESC, p.id DESC`,
    )
    .all(senderId)
  const contracts = sqlite.prepare<[number], { id: number; title: string }>(
    `SELECT k.id, coalesce(k.title, k.contract_number, 'Vertrag') AS title
     FROM ${activeContractDocument} cd JOIN contract k ON k.id = cd.contract_id
     WHERE cd.document_id = ? ORDER BY k.id`,
  )
  const transfers = transfersOf(sqlite, senderId)
  const totals = new Map<string, number>()
  const unassigned = new Map<string, number>()
  const overassigned = new Map<string, number>()
  const add = (map: Map<string, number>, key: string, cents: number) =>
    map.set(key, (map.get(key) ?? 0) + cents)
  for (const row of rows) {
    if (row.status !== 'bezahlt') continue
    add(
      totals,
      `${row.effectiveDate.slice(0, 4)}\0${row.currency}`,
      row.amountCents,
    )
  }
  // A transfer counts once, with what actually left the account; its
  // payments are not counted again. Its difference is shown on its own,
  // more and less never offset against each other.
  for (const transfer of transfers) {
    if (!transfer.countedHere) continue
    const key = `${transfer.date.slice(0, 4)}\0${transfer.currency}`
    add(totals, key, transfer.amountCents)
    if (transfer.unassignedCents > 0)
      add(unassigned, key, transfer.unassignedCents)
    if (transfer.unassignedCents < 0)
      add(overassigned, key, -transfer.unassignedCents)
  }
  return {
    entries: rows.map((row) => ({
      paymentId: row.paymentId,
      documentId: row.documentId,
      status: row.status,
      amountCents:
        row.status === 'offen'
          ? (payable.get(row.paymentId) ?? row.amountCents)
          : row.amountCents,
      currency: row.currency,
      paidAt: row.paidAt,
      letterDate: row.letterDate,
      date: row.effectiveDate,
      occasion: row.occasion,
      caseId: row.caseId,
      caseTitle: row.caseTitle,
      contracts: row.documentId === null ? [] : contracts.all(row.documentId),
    })),
    transfers,
    yearTotals: [...totals]
      .map(([key, amountCents]) => {
        const [year, currency] = key.split('\0') as [string, string]
        const more = unassigned.get(key)
        const less = overassigned.get(key)
        return {
          year,
          currency,
          amountCents,
          ...(more === undefined ? {} : { unassignedCents: more }),
          ...(less === undefined ? {} : { overassignedCents: less }),
        }
      })
      .sort(
        (a, b) =>
          b.year.localeCompare(a.year) || a.currency.localeCompare(b.currency),
      ),
  }
}

/** `today` (YYYY-MM-DD, localToday in calendar.ts) decides which payments are overdue. */
export function getSender(
  sqlite: Sqlite,
  id: number,
  today: string,
): SenderDetail | undefined {
  const sender = senderRow(sqlite, id)
  if (!sender) return undefined
  // Known only from letters in the trash (#81): not shown, as in the list.
  const shown = sqlite
    .prepare<[number], number>(
      `SELECT 1 FROM sender s WHERE s.id = ? AND ${visibleSql}`,
    )
    .pluck()
    .get(id)
  if (shown !== 1) return undefined
  const open = openPaymentsOf(sqlite, id, today)
  const documents = sqlite
    .prepare<[number], Omit<SenderDetail['documents'][number], 'letterState'>>(
      `SELECT d.id, d.letter_date AS letterDate, d.received_at AS receivedAt,
         d.doc_type AS docType, d.summary, d.case_id AS caseId
       FROM ${activeDocument} d WHERE d.sender_id = ?
       ORDER BY ${letterDateSql} DESC, d.id DESC`,
    )
    .all(id)
  const onBehalfLetters = sqlite
    .prepare<
      [number],
      {
        id: number
        letterDate: string | null
        senderId: number | null
        senderName: string | null
        caseId: number | null
      }
    >(
      `SELECT d.id, d.letter_date AS letterDate, d.sender_id AS senderId,
         s.name AS senderName, d.case_id AS caseId
       FROM ${activeDocument} d LEFT JOIN sender s ON s.id = d.sender_id
       WHERE d.creditor_id = ?
       ORDER BY ${letterDateSql} DESC, d.id DESC`,
    )
    .all(id)
  const states = letterStates(
    sqlite,
    [...documents, ...onBehalfLetters].map((letter) => letter.id),
    today,
  )
  return {
    id: sender.id,
    name: sender.name,
    kind: asKind(sender.kind),
    address: sender.address,
    phone: sender.phone,
    email: sender.email,
    website: sender.website,
    notes: sender.notes,
    userFields: parseList(sender.userFields, senderUserFields),
    aliases: aliasesOf(sqlite, id),
    spellings: senderSpellings(sqlite, sender),
    ibans: senderIbans(sqlite, id),
    references: senderReferences(sqlite, id),
    documents: documents.map((letter) => ({
      ...letter,
      letterState: states.get(letter.id)?.letterState ?? null,
    })),
    cases: sqlite
      .prepare<[number, number, number], SenderDetail['cases'][number]>(
        `SELECT c.id, ${caseTitleSql('c')} AS title, c.status,
           (SELECT count(*) FROM ${activeDocument} d WHERE d.case_id = c.id)
             AS documentCount
         FROM "case" c
         WHERE ${shownCase('c')} AND (c.sender_id = ? OR c.id IN (
           SELECT case_id FROM ${activeDocument}
           WHERE (sender_id = ? OR creditor_id = ?) AND case_id IS NOT NULL))
         ORDER BY c.status = 'erledigt', c.id DESC`,
      )
      .all(id, id, id),
    contracts: sqlite
      .prepare<[number], SenderDetail['contracts'][number]>(
        `SELECT id, title, contract_number AS contractNumber,
           ended_on AS endedOn
         FROM contract c WHERE provider_id = ? AND ${shownContract('c')}
         ORDER BY ended_on IS NOT NULL, title COLLATE NOCASE, id`,
      )
      .all(id),
    // An open payment always has its letter (only "paid" outlives it, #81).
    openPayments: open.flatMap((payment) =>
      payment.documentId === null
        ? []
        : [
            {
              id: payment.id,
              documentId: payment.documentId,
              amountCents: payment.payableCents,
              currency: payment.currency,
              dueDate: payment.dueDate,
              dunningLevel: payment.dunningLevel,
            },
          ],
    ),
    history: paymentHistory(
      sqlite,
      id,
      new Map(open.map((payment) => [payment.id, payment.payableCents])),
    ),
    onBehalfLetters: onBehalfLetters.map(
      ({ senderId, senderName, ...row }) => ({
        ...row,
        letterState: states.get(row.id)?.letterState ?? null,
        sender:
          senderId === null ? null : { id: senderId, name: senderName ?? '' },
      }),
    ),
    suggestions: mergeSuggestions(sqlite, id).get(id) ?? [],
  }
}

// ------------------------------------------------------------------ changes

/** The sender (by own name or spelling) a normalised name belongs to. */
function ownerOf(sqlite: Sqlite, normalizedName: string) {
  return sqlite
    .prepare<[string, string], number>(
      `SELECT id FROM sender WHERE normalized_name = ?
       UNION ALL
       SELECT sender_id FROM sender_alias WHERE normalized_name = ?`,
    )
    .pluck()
    .get(normalizedName, normalizedName)
}

function addUserFields(
  sqlite: Sqlite,
  id: number,
  stored: string,
  fields: SenderUserField[],
) {
  const merged = new Set([...parseList(stored, senderUserFields), ...fields])
  sqlite
    .prepare('UPDATE sender SET user_fields = ? WHERE id = ?')
    .run(
      JSON.stringify(senderUserFields.filter((field) => merged.has(field))),
      id,
    )
}

/**
 * A correction by hand; corrected details are the user's and a re-analysis
 * keeps them. A new name keeps the old one as a further spelling, so later
 * letters under the old name still find the sender. A name that belongs to
 * another sender is refused: that is a case for merging.
 */
export function updateSender(
  sqlite: Sqlite,
  id: number,
  update: SenderUpdate,
): 'ok' | 'not-found' | 'invalid-name' | { conflict: number } {
  const normalized =
    update.name === undefined ? undefined : normalizeSenderName(update.name)
  if (normalized === '') return 'invalid-name'
  return sqlite.transaction(() => {
    const sender = senderRow(sqlite, id)
    if (!sender) return 'not-found' as const
    const fields: SenderUserField[] = []
    if (update.name !== undefined && normalized !== undefined) {
      if (normalized !== sender.normalizedName) {
        const owner = ownerOf(sqlite, normalized)
        if (owner !== undefined && owner !== id) return { conflict: owner }
        sqlite
          .prepare('DELETE FROM sender_alias WHERE normalized_name = ?')
          .run(normalized)
        sqlite
          .prepare(
            `INSERT INTO sender_alias (sender_id, name, normalized_name)
             VALUES (?, ?, ?)`,
          )
          .run(id, sender.name, sender.normalizedName)
      }
      sqlite
        .prepare('UPDATE sender SET name = ?, normalized_name = ? WHERE id = ?')
        .run(update.name, normalized, id)
      fields.push('name')
    }
    for (const field of [
      'kind',
      'address',
      'phone',
      'email',
      'website',
      'notes',
    ] as const) {
      const value = update[field]
      if (value === undefined) continue
      sqlite
        .prepare(`UPDATE sender SET ${field} = ? WHERE id = ?`)
        .run(value, id)
      fields.push(field)
    }
    addUserFields(sqlite, id, sender.userFields, fields)
    return 'ok' as const
  })()
}

/** Details the kept sender takes over when it has none of its own. */
const mergeable = [...senderDetailFields] as const

/**
 * Merges a duplicate into the sender to keep (#19). Nothing is lost: all
 * letters (also those written on the duplicate's behalf), cases, contracts,
 * confirmed bank accounts and reference numbers move over, the duplicate's
 * name and spellings become spellings of the kept sender (so no re-analysis
 * splits them again), details the kept sender lacks are taken over and notes
 * of both are kept. The duplicate is removed afterwards.
 */
export function mergeSenders(
  database: Database,
  targetId: number,
  sourceId: number,
): 'ok' | 'not-found' | 'source-not-found' | 'same' {
  const { sqlite } = database
  if (targetId === sourceId) return 'same'
  return sqlite.transaction(() => {
    const target = senderRow(sqlite, targetId)
    if (!target) return 'not-found' as const
    const source = senderRow(sqlite, sourceId)
    if (!source) return 'source-not-found' as const

    // After a merge no letter vouches for an account by itself (#186), as
    // after a split: every account warns until the user confirms it (see
    // senders/ibans.ts).
    sqlite
      .prepare(
        'UPDATE sender SET iban_anchor_fixed = 1, iban_anchor = NULL WHERE id = ?',
      )
      .run(targetId)
    const move = (sql: string) => sqlite.prepare(sql).run(targetId, sourceId)
    move('UPDATE document SET sender_id = ? WHERE sender_id = ?')
    move('UPDATE document SET creditor_id = ? WHERE creditor_id = ?')
    move('UPDATE "case" SET sender_id = ? WHERE sender_id = ?')
    move('UPDATE contract SET provider_id = ? WHERE provider_id = ?')
    // Transfers the user entered (#93) go with the sender.
    move('UPDATE transfer SET sender_id = ? WHERE sender_id = ?')
    // Paid payments whose letter is in the trash or deleted keep a copy of
    // its sender (#81); they move along like the letters.
    move(
      'UPDATE payment SET deleted_letter_sender_id = ? WHERE deleted_letter_sender_id = ?',
    )
    move(
      'UPDATE payment SET deleted_letter_creditor_id = ? WHERE deleted_letter_creditor_id = ?',
    )
    move('UPDATE sender_alias SET sender_id = ? WHERE sender_id = ?')
    // Numbers entered by hand on both sides are kept once.
    const ownReferences = new Set(
      sqlite
        .prepare<[number], { kind: string; value: string }>(
          'SELECT kind, value FROM sender_reference WHERE sender_id = ?',
        )
        .all(targetId)
        .map(({ kind, value }) => `${kind}:${normalizeReference(value)}`),
    )
    for (const reference of sqlite
      .prepare<[number], { id: number; kind: string; value: string }>(
        'SELECT id, kind, value FROM sender_reference WHERE sender_id = ?',
      )
      .all(sourceId)) {
      const key = `${reference.kind}:${normalizeReference(reference.value)}`
      if (ownReferences.has(key))
        sqlite
          .prepare('DELETE FROM sender_reference WHERE id = ?')
          .run(reference.id)
      ownReferences.add(key)
    }
    move('UPDATE sender_reference SET sender_id = ? WHERE sender_id = ?')
    sqlite
      .prepare(
        `INSERT INTO sender_iban
           (sender_id, iban, confirmed_at, confirmed_by_account_id)
         SELECT ?, iban, confirmed_at, confirmed_by_account_id
         FROM sender_iban WHERE sender_id = ?
         ON CONFLICT (sender_id, iban) DO NOTHING`,
      )
      .run(targetId, sourceId)
    // A letter that named the kept sender as its own creditor is not on
    // anyone's behalf any more.
    sqlite
      .prepare(
        'UPDATE document SET creditor_id = NULL WHERE creditor_id = sender_id',
      )
      .run()

    const set: Record<string, string | null> = {}
    const targetFields = new Set(parseList(target.userFields, senderUserFields))
    const sourceFields = parseList(source.userFields, senderUserFields)
    const dates: Record<string, string> = JSON.parse(target.detailDates)
    const sourceDates: Record<string, string> = JSON.parse(source.detailDates)
    for (const field of mergeable) {
      // A detail the user set (or cleared) on the kept sender stays.
      if (targetFields.has(field)) continue
      // One the user set (or cleared) on the duplicate beats a reading.
      if (sourceFields.includes(field)) {
        set[field] = source[field]
        targetFields.add(field)
        continue
      }
      // A kind read as "sonstiges" only holds a place (as in the analysis).
      const placeholder = field === 'kind' && target.kind === 'sonstiges'
      if ((target[field] !== null && !placeholder) || source[field] === null)
        continue
      if (placeholder && source.kind === 'sonstiges') continue
      set[field] = source[field]
      if (sourceDates[field]) dates[field] = sourceDates[field]
    }
    if (source.notes) {
      set.notes = target.notes
        ? `${target.notes}\n\n${source.notes}`
        : source.notes
      targetFields.add('notes')
    }
    set.detail_dates = JSON.stringify(dates)
    set.user_fields = JSON.stringify(
      senderUserFields.filter((field) => targetFields.has(field)),
    )
    // The user decided this sender exists: it stays, whatever happens to
    // single letters.
    set.origin = 'user'
    sqlite
      .prepare(
        `UPDATE sender SET ${Object.keys(set)
          .map((column) => `${column} = @${column}`)
          .join(', ')} WHERE id = @id`,
      )
      .run({ ...set, id: targetId })

    sqlite
      .prepare(
        `WITH dismissals AS (
           SELECT CASE WHEN sender_id = @source THEN other_sender_id ELSE sender_id END AS other,
             created_at
           FROM sender_suggestion_dismissed
           WHERE sender_id = @source OR other_sender_id = @source
         )
         INSERT INTO sender_suggestion_dismissed (sender_id, other_sender_id, created_at)
         SELECT min(@target, other), max(@target, other), created_at
         FROM dismissals WHERE other <> @target
         ON CONFLICT (sender_id, other_sender_id) DO NOTHING`,
      )
      .run({ source: sourceId, target: targetId })
    // The filing rules of the merged sender now hold for the target (#113).
    moveRules(sqlite, 'sender_id', sourceId, targetId)
    // A "no" to "Immer so für diesen Absender?" holds for the merged sender.
    sqlite
      .prepare(
        `UPDATE sender SET folder_rule_declined_at = coalesce(folder_rule_declined_at,
           (SELECT folder_rule_declined_at FROM sender WHERE id = ?))
         WHERE id = ?`,
      )
      .run(sourceId, targetId)
    sqlite.prepare('DELETE FROM sender WHERE id = ?').run(sourceId)
    sqlite
      .prepare(
        `INSERT INTO sender_alias (sender_id, name, normalized_name)
         VALUES (?, ?, ?)`,
      )
      .run(targetId, source.name, source.normalizedName)
    refile(sqlite, new Date())
    return 'ok' as const
  })()
}

/**
 * Splits a wrongly merged spelling off into a sender of its own (#19). The
 * letters read under that spelling move to the new sender, except those
 * whose sender the user chose by hand. Cases of the analysis follow their
 * letters; a contract moves when all of its letters moved. Confirmed bank
 * accounts used in the moved letters are confirmed for the new sender, too.
 * Everything else (notes, details set by hand) stays with the old sender.
 */
export function splitSender(
  database: Database,
  id: number,
  spelling: string,
):
  | { id: number }
  | 'not-found'
  | 'main'
  | 'unknown-spelling'
  | { conflict: number } {
  const { sqlite } = database
  const normalized = normalizeSenderName(spelling)
  return sqlite.transaction(() => {
    const sender = senderRow(sqlite, id)
    if (!sender) return 'not-found' as const
    if (!normalized || normalized === sender.normalizedName)
      return 'main' as const
    const letters = sqlite
      .prepare<[number], { id: number; name: string; caseId: number | null }>(
        `SELECT id, sender_name_read AS name, case_id AS caseId
         /* trash-guard: letters in the trash go along, for their restore */ FROM document
         WHERE sender_id = ? AND sender_name_read IS NOT NULL
           AND 'sender' NOT IN (SELECT value FROM json_each(user_fields))
         ORDER BY ${effectiveLetterDateSql('')} DESC, id DESC`,
      )
      .all(id)
      .filter((letter) => normalizeSenderName(letter.name) === normalized)
    const alias = sqlite
      .prepare<[number, string], { id: number; name: string }>(
        `SELECT id, name FROM sender_alias
         WHERE sender_id = ? AND normalized_name = ?`,
      )
      .get(id, normalized)
    if (!alias && letters.length === 0) return 'unknown-spelling' as const
    // The spelling may belong to another sender meanwhile (e.g. a letter
    // read anew under another name): that is a case for merging.
    const owner = ownerOf(sqlite, normalized)
    if (owner !== undefined && owner !== id) return { conflict: owner }
    if (alias)
      sqlite.prepare('DELETE FROM sender_alias WHERE id = ?').run(alias.id)

    const newId = Number(
      sqlite
        .prepare(
          `INSERT INTO sender (name, normalized_name, origin)
           VALUES (?, ?, 'user')`,
        )
        .run(alias?.name ?? letters[0]!.name, normalized).lastInsertRowid,
    )
    const moveLetter = sqlite.prepare(
      'UPDATE document SET sender_id = ? WHERE id = ?',
    )
    // A letter in the trash keeps a copy of its sender on its payments
    // (#81); the copy moves with the letter.
    const moveCopy = sqlite.prepare(
      `UPDATE payment SET deleted_letter_sender_id = ?
       WHERE document_id = ? AND deleted_letter_sender_id IS NOT NULL`,
    )
    for (const letter of letters) {
      moveLetter.run(newId, letter.id)
      moveCopy.run(newId, letter.id)
    }
    // After a split neither sender trusts an account by itself (#186): which
    // letter is the first one changed for both, so every account warns until
    // the user confirms it (see senders/ibans.ts).
    sqlite
      .prepare(
        'UPDATE sender SET iban_anchor_fixed = 1, iban_anchor = NULL WHERE id IN (?, ?)',
      )
      .run(newId, id)
    const moved = new Set(letters.map((letter) => letter.id))
    // Letters that named this spelling as their creditor get it back; only
    // where the analysis assigned the letter by it (#160), not any letter
    // that merely names it.
    const giveBack = sqlite.prepare(
      'UPDATE document SET creditor_id = ? WHERE id = ?',
    )
    for (const letter of sqlite
      .prepare<[number, number], { id: number; name: string }>(
        `SELECT id, creditor_name_read AS name /* trash-guard: letters in the trash go along, for their restore */ FROM document
         WHERE creditor_name_read IS NOT NULL
           -- A creditor read uncertainly was left unassigned on purpose.
           AND 'creditor_name' NOT IN (SELECT value FROM json_each(uncertain_fields))
           AND (creditor_id = ? OR (creditor_id IS NULL AND creditor_name_used = 1))
           AND sender_id IS NOT ?`,
      )
      .all(id, newId))
      if (normalizeSenderName(letter.name) === normalized)
        giveBack.run(newId, letter.id)
    // A moved letter by a debt collector finds its creditor again, also when
    // a merge had made it its own creditor (and dropped the link).
    for (const letter of sqlite
      .prepare<[string], { id: number; name: string }>(
        `SELECT d.id, d.creditor_name_read AS name /* trash-guard: letters in the trash go along, for their restore */ FROM document d
         WHERE d.creditor_name_read IS NOT NULL
           AND 'creditor_name' NOT IN (
             SELECT value FROM json_each(d.uncertain_fields))
           AND d.creditor_name_used = 1
           AND d.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(letters.map((letter) => letter.id)))) {
      const owner = ownerOf(sqlite, normalizeSenderName(letter.name))
      if (owner !== undefined && owner !== newId) giveBack.run(owner, letter.id)
    }
    // The user just said these two are different: no merge suggestion.
    sqlite
      .prepare(
        `INSERT INTO sender_suggestion_dismissed (sender_id, other_sender_id)
         VALUES (?, ?) ON CONFLICT DO NOTHING`,
      )
      .run(Math.min(id, newId), Math.max(id, newId))

    // A contract goes with its letters when none of them stayed behind; a
    // provider the user set by hand stays, like a sender set by hand.
    for (const contract of sqlite
      .prepare<[number], number>(
        `SELECT id FROM contract WHERE provider_id = ?
           AND 'provider' NOT IN (SELECT value FROM json_each(user_fields))`,
      )
      .pluck()
      .all(id)) {
      const linked = sqlite
        .prepare<[number], number>(
          'SELECT document_id /* trash-guard: letters in the trash go along, for their restore */ FROM contract_document WHERE contract_id = ?',
        )
        .pluck()
        .all(contract)
      if (linked.length > 0 && linked.every((doc) => moved.has(doc)))
        sqlite
          .prepare('UPDATE contract SET provider_id = ? WHERE id = ?')
          .run(newId, contract)
    }
    sqlite
      .prepare(
        `INSERT INTO sender_iban
           (sender_id, iban, confirmed_at, confirmed_by_account_id)
         SELECT ?, si.iban, si.confirmed_at, si.confirmed_by_account_id
         FROM sender_iban si
         WHERE si.sender_id = ? AND si.iban IN (
           SELECT p.iban /* trash-guard: letters in the trash go along, for their restore */ FROM payment p WHERE p.document_id IN (
             SELECT value FROM json_each(?)))
         ON CONFLICT (sender_id, iban) DO NOTHING`,
      )
      .run(newId, id, JSON.stringify([...moved]))

    // A case of the analysis that held claims of both senders was joined
    // only because of the wrong merge: the moved letters (those whose case
    // the user did not choose) and their payments get a case of their own.
    const touched = new Set<number>()
    for (const caseId of new Set(letters.map((letter) => letter.caseId))) {
      if (caseId === null) continue
      touched.add(caseId)
      const row = sqlite
        .prepare<[number], { title: string; origin: string }>(
          'SELECT title, origin FROM "case" WHERE id = ?',
        )
        .get(caseId)
      if (row?.origin !== 'ai') continue
      const inCase = sqlite
        .prepare<[number], { id: number; userCase: number }>(
          `SELECT id, 'case' IN (SELECT value FROM json_each(user_fields))
             AS userCase
           /* trash-guard: letters in the trash go along, for their restore */ FROM document WHERE case_id = ?`,
        )
        .all(caseId)
      const leaving = inCase.filter(
        (letter) => moved.has(letter.id) && letter.userCase === 0,
      )
      if (leaving.length === 0 || leaving.length === inCase.length) continue
      const separate = Number(
        sqlite
          .prepare(
            `INSERT INTO "case" (title, sender_id, origin) VALUES (?, ?, 'ai')`,
          )
          .run(row.title, newId).lastInsertRowid,
      )
      touched.add(separate)
      for (const letter of leaving) {
        sqlite
          .prepare('UPDATE document SET case_id = ? WHERE id = ?')
          .run(separate, letter.id)
        sqlite
          .prepare('UPDATE payment SET case_id = ? WHERE document_id = ?')
          .run(separate, letter.id)
      }
    }
    // Cases of the analysis take their sender, numbers and open payment from
    // their letters again.
    database.db.transaction((tx) => {
      for (const caseId of touched) {
        refreshCase(tx, caseId)
        removeEmptyCase(tx, caseId)
      }
    })
    // The moved letters leave the old sender's filing rules (#113).
    refile(sqlite, new Date())
    return { id: newId }
  })()
}

/** Confirms a bank account for a sender: payments to it no longer warn. */
export function confirmIban(
  sqlite: Sqlite,
  senderId: number,
  iban: string,
  accountId: number,
  now: Date,
): 'ok' | 'not-found' | 'invalid-iban' {
  if (!isValidIban(iban)) return 'invalid-iban'
  return sqlite.transaction(() => {
    if (!senderRow(sqlite, senderId)) return 'not-found' as const
    sqlite
      .prepare(
        `INSERT INTO sender_iban
           (sender_id, iban, confirmed_at, confirmed_by_account_id)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (sender_id, iban) DO NOTHING`,
      )
      .run(
        senderId,
        normalizeIban(iban),
        now.toISOString().replace('T', ' ').slice(0, 19),
        accountId,
      )
    return 'ok' as const
  })()
}

/** Takes a confirmation back; payments to that account warn again. */
export function revokeIban(
  sqlite: Sqlite,
  senderId: number,
  iban: string,
): 'ok' | 'not-found' {
  return sqlite.transaction(() => {
    if (!senderRow(sqlite, senderId)) return 'not-found' as const
    sqlite
      .prepare('DELETE FROM sender_iban WHERE sender_id = ? AND iban = ?')
      .run(senderId, isValidIban(iban) ? normalizeIban(iban) : iban)
    return 'ok' as const
  })()
}

export function addReference(
  sqlite: Sqlite,
  senderId: number,
  kind: SenderReferenceKind,
  value: string,
): 'ok' | 'not-found' {
  return sqlite.transaction(() => {
    if (!senderRow(sqlite, senderId)) return 'not-found' as const
    const exists = sqlite
      .prepare<[number, string], string>(
        'SELECT value FROM sender_reference WHERE sender_id = ? AND kind = ?',
      )
      .pluck()
      .all(senderId, kind)
      .some((known) => normalizeReference(known) === normalizeReference(value))
    if (!exists)
      sqlite
        .prepare(
          'INSERT INTO sender_reference (sender_id, kind, value) VALUES (?, ?, ?)',
        )
        .run(senderId, kind, value)
    return 'ok' as const
  })()
}

export function removeReference(
  sqlite: Sqlite,
  senderId: number,
  referenceId: number,
): 'ok' | 'not-found' {
  const removed = sqlite
    .prepare('DELETE FROM sender_reference WHERE id = ? AND sender_id = ?')
    .run(referenceId, senderId).changes
  return removed > 0 ? 'ok' : 'not-found'
}
