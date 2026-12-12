import type { IbanWarning } from '@postfuchs/shared'
import type { openDatabase } from '../database.js'
import { effectiveLetterDateSql } from '../calendar.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

// The sender of a payment: that of its letter, else that of its case (the
// same rule as the to-do list).
export const paymentSenderSql = `coalesce(d.sender_id, c.sender_id)`

export type IbanTrust = {
  /** Per sender: the account of its first letter (see ibanTrust). */
  oldest: Map<number, string>
  /** Per sender: the accounts the user confirmed. */
  confirmed: Map<number, Set<string>>
  /** Per sender: its first letter, if oldest and first-arrived agree. */
  firstLetters: Map<number, number>
}

/**
 * What PostFuchs trusts per sender (#19): the bank account named in the
 * sender's very first letter, and every account the user confirmed.
 * Everything is derived from the letters, so merging, splitting, re-analysis
 * and corrected senders or dates never leave stale knowledge. Being paid does
 * not make an account trusted: only an explicit confirmation does, so a second
 * forged letter with the same account still warns.
 *
 * The first letter must be the sender's oldest by letter date and also the
 * one that came in first, and it must name the account itself:
 * - a forged letter dated back and scanned later never becomes it;
 * - a sender known from letters without an account (e.g. paid by direct
 *   debit) gets no trusted account from its first invoice: that account is
 *   new for a known sender and warns until the user confirms it.
 * When oldest and first-arrived letter differ (e.g. an old pile scanned in
 * any order), no account is trusted by itself either.
 */
export function ibanTrust(sqlite: Sqlite, senderId?: number): IbanTrust {
  const params = senderId === undefined ? [] : [senderId]
  // The sender's first letter, if its oldest letter also came in first.
  const firsts = sqlite
    .prepare<number[], { senderId: number; documentId: number }>(
      `SELECT senderId, documentId FROM (
         SELECT d.sender_id AS senderId, d.id AS documentId,
           row_number() OVER (PARTITION BY d.sender_id
             ORDER BY ${effectiveLetterDateSql()} ASC, d.id ASC) AS byDate,
           row_number() OVER (PARTITION BY d.sender_id
             ORDER BY d.received_at ASC, d.id ASC) AS byArrival
         /* trash-guard: the first letter of a sender counts even in the trash, so trashing it never makes a later IBAN trusted */ FROM document d
         WHERE d.sender_id IS NOT NULL
           ${senderId === undefined ? '' : 'AND d.sender_id = ?'})
       WHERE byDate = 1 AND byArrival = 1`,
    )
    .all(...params)
  const accountOf = sqlite
    .prepare<[number], string>(
      `SELECT iban /* trash-guard: the first letter of a sender counts even in the trash, so trashing it never makes a later IBAN trusted */ FROM payment WHERE document_id = ? AND iban IS NOT NULL
         /* Only an account the analysis read from the letter vouches for it,
            never one the user typed or corrected by hand (#118). */
         AND origin = 'ai' AND iban_by_hand = 0
         /* Nor one read uncertainly: it may be a misreading of the letter,
            and would vouch for every later letter naming it. */
         AND NOT EXISTS (
           SELECT 1 /* trash-guard: the first letter counts even in the trash (see above) */ FROM document d, json_each(d.uncertain_fields) u
           WHERE d.id = payment.document_id AND u.value = 'payment.iban')
       ORDER BY id LIMIT 1`,
    )
    .pluck()
  const oldest = new Map<number, string>()
  const firstLetters = new Map<number, number>()
  for (const { senderId: id, documentId } of firsts) {
    firstLetters.set(id, documentId)
    const iban = accountOf.get(documentId)
    if (iban !== undefined) oldest.set(id, iban)
  }
  // Once a letter of a sender was deleted for good (#81), what its first
  // letter vouched for is kept on the sender, and no later letter becomes
  // the first one: deleting letters never makes another account trusted.
  for (const anchor of sqlite
    .prepare<number[], { senderId: number; iban: string | null }>(
      `SELECT id AS senderId, iban_anchor AS iban FROM sender
       WHERE iban_anchor_fixed = 1
         ${senderId === undefined ? '' : 'AND id = ?'}`,
    )
    .all(...params)) {
    oldest.delete(anchor.senderId)
    if (anchor.iban !== null) oldest.set(anchor.senderId, anchor.iban)
  }
  const confirmed = new Map<number, Set<string>>()
  for (const row of sqlite
    .prepare<number[], { senderId: number; iban: string }>(
      `SELECT sender_id AS senderId, iban FROM sender_iban
       ${senderId === undefined ? '' : 'WHERE sender_id = ?'}
       ORDER BY id`,
    )
    .all(...params)) {
    const set = confirmed.get(row.senderId) ?? new Set<string>()
    set.add(row.iban)
    confirmed.set(row.senderId, set)
  }
  return { oldest, confirmed, firstLetters }
}

export function trustedIbans(trust: IbanTrust, senderId: number): string[] {
  const oldest = trust.oldest.get(senderId)
  return [
    ...new Set([
      ...(oldest === undefined ? [] : [oldest]),
      ...(trust.confirmed.get(senderId) ?? []),
    ]),
  ]
}

/**
 * The warning for an open payment whose account the sender has not used
 * before (#19): another account than that of the sender's oldest letter,
 * not confirmed by the user. A payment of the sender's oldest letter, or of
 * a sender PostFuchs knows no account of, never warns.
 */
export function ibanWarning(
  trust: IbanTrust,
  payment: {
    status: string
    iban: string | null
    senderId: number | null
    /** The user typed or corrected the account by hand (#118). */
    ibanByHand: boolean
  },
): IbanWarning | null {
  if (
    payment.status !== 'offen' ||
    payment.iban === null ||
    payment.senderId === null
  )
    return null
  const trusted = trustedIbans(trust, payment.senderId)
  // With no trusted account (oldest and first letter disagree), every
  // account of the sender warns until the user confirms one.
  if (trusted.includes(payment.iban)) return null
  return {
    senderId: payment.senderId,
    trustedIbans: trusted,
    enteredByHand: payment.ibanByHand,
  }
}
