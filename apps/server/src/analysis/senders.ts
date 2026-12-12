import { senderDetailFields, type SenderDetailField } from '@postfuchs/shared'
import { eq } from 'drizzle-orm'
import { documents, senderAliases, senders } from '../db/schema.js'
import type { AnalysisTransaction } from './cases.js'
import type { Extraction } from './extraction-schema.js'

const legalForms = new Set([
  'gmbh',
  'mbh',
  'ag',
  'kg',
  'ohg',
  'gbr',
  'ug',
  'haftungsbeschraenkt',
  'ev',
  'eg',
  'se',
  'co',
  'kgaa',
])

export function normalizeSenderName(name: string): string {
  const tokens = name
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\be\s*\.\s*v\b\.?/gu, 'ev')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

  while (legalForms.has(tokens.at(-1) ?? '')) tokens.pop()
  return tokens.join(' ')
}

/** The sender with this normalised name or spelling (alias), if any. */
export function findSenderByNormalizedName(
  tx: AnalysisTransaction,
  normalizedName: string,
) {
  if (!normalizedName) return undefined
  const direct = tx
    .select()
    .from(senders)
    .where(eq(senders.normalizedName, normalizedName))
    .get()
  if (direct) return direct
  const alias = tx
    .select({ senderId: senderAliases.senderId })
    .from(senderAliases)
    .where(eq(senderAliases.normalizedName, normalizedName))
    .get()
  if (!alias) return undefined
  return tx.select().from(senders).where(eq(senders.id, alias.senderId)).get()
}

/** The sender of this name (or one of its spellings); created if unknown. */
export function findOrCreateSenderByName(
  tx: AnalysisTransaction,
  name: string,
) {
  const normalizedName = normalizeSenderName(name)
  if (!normalizedName) return undefined
  return (
    findSenderByNormalizedName(tx, normalizedName) ??
    tx.insert(senders).values({ name, normalizedName }).returning().get()
  )
}

/**
 * The single place where a letter's sender is resolved: spelling variants of
 * the same name, and the spellings of merged or renamed senders, map to one
 * sender row. A letter the user corrected keeps the sender it has.
 */
export function resolveSender(
  tx: AnalysisTransaction,
  document: typeof documents.$inferSelect,
  name: string | null,
) {
  if (document.origin === 'user') {
    if (document.senderId === null) return undefined
    return tx
      .select()
      .from(senders)
      .where(eq(senders.id, document.senderId))
      .get()
  }
  if (!name) return undefined
  return findOrCreateSenderByName(tx, name)
}

const detailColumns = {
  kind: 'sender_kind',
  address: 'sender_address',
  phone: 'sender_phone',
  email: 'sender_email',
  website: 'sender_website',
} as const satisfies Record<SenderDetailField, keyof Extraction>

/**
 * Takes kind and contact details read from a letter into the sender's entry:
 * a detail from the newest letter that names it wins, an older letter only
 * fills a gap, whatever the scan order. Details the user set stay as they are,
 * and an empty reading never removes a known detail.
 */
export function applySenderDetails(
  tx: AnalysisTransaction,
  senderId: number,
  result: Extraction,
  letterDate: string,
) {
  const sender = tx.select().from(senders).where(eq(senders.id, senderId)).get()
  if (!sender) return
  const own = new Set(sender.userFields)
  const dates = { ...sender.detailDates }
  const update: Partial<typeof senders.$inferInsert> = {}
  for (const field of senderDetailFields) {
    if (own.has(field)) continue
    const raw = result[detailColumns[field]]
    const value = typeof raw === 'string' ? raw.trim().slice(0, 500) : null
    // "Sonstiges" says nothing about the sender: it never replaces a kind.
    if (!value || (field === 'kind' && value === 'sonstiges' && sender.kind))
      continue
    const known = dates[field]
    // A kind read as "sonstiges" only holds a place: any letter with a
    // concrete kind replaces it, whatever its date.
    const placeholder = field === 'kind' && sender.kind === 'sonstiges'
    if (
      !placeholder &&
      sender[field] !== null &&
      known !== undefined &&
      known > letterDate
    )
      continue
    dates[field] = letterDate
    ;(update as Record<string, unknown>)[field] = value
  }
  if (Object.keys(update).length === 0) return
  tx.update(senders)
    .set({ ...update, detailDates: dates })
    .where(eq(senders.id, senderId))
    .run()
}
