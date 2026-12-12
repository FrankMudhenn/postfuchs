import { archiveFixtureLetter, seedViews } from '../support/seed-helpers.mjs'
import { localDay } from './calendar.mjs'

export const notizenTime = '2030-02-02T12:00:00Z'

// Invented letters, cases and notes for the history tests (#87). Everything
// here is made up. Notes and follow-ups show to every account, so each view
// gets its own senders and filters by them.

/** One account per view (the login limit counts attempts per account). */
export const notizAccounts = Object.fromEntries(
  seedViews.map((view) => [view, `Notiz.${view}`]),
)

export function notizNames(view) {
  return {
    /** A case with an invoice and a reminder with its payment. */
    sender: `Notizversand ${view}`,
    invoice: `Stromrechnung Notiz ${view}`,
    reminder: `Mahnung Notiz ${view}`,
    recipient: `Notizempfänger ${view}`,
  }
}

/** A case with follow-ups due today and yesterday, fresh for a retry. */
export function followUpNames(view, retry) {
  const suffix = `${view} Lauf${retry + 1}`
  return {
    sender: `Rückrufdienst ${suffix}`,
    caseTitle: `Rückruf Versicherung ${suffix}`,
    damage: `Schadensmeldung ${suffix}`,
    dueToday: `Rückruf der Versicherung abwarten ${suffix}`,
    overdue: `Bei der Versicherung nachhaken ${suffix}`,
  }
}

const passwordHash =
  '$argon2id$v=19$m=65536,t=3,p=4$rp7jNQUS8TYmUGzPhsAKqA$wLRvIBV4lsobDKp6/FK0hdrexdw2OV1wh0HRbPRf96w'

export const notizen = {
  name: 'notizen',
  run(sqlite, { archiveDir, notizenAttempts = 1, notizenNow = new Date() }) {
    let counter = 0
    const sender = (name) =>
      sqlite
        .prepare(
          'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
        )
        .pluck()
        .get(name, name.toLowerCase())
    const newCase = (title, senderId) =>
      sqlite
        .prepare(
          'INSERT INTO "case" (title, sender_id) VALUES (?, ?) RETURNING id',
        )
        .pluck()
        .get(title, senderId)
    const letter = ({ senderId, caseId, summary, docType = 'rechnung' }) => {
      counter += 1
      const { sha256, originalPath } = archiveFixtureLetter(
        archiveDir,
        '2026/03',
        `notizen-${counter}`,
      )
      return sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name, original_path,
             page_count, letter_date, doc_type, sender_id, case_id, summary,
             ocr_status, analysis_status)
           VALUES (?, 'scan', ?, ?, 1, '2026-03-02', ?, ?, ?, ?, 'complete', 'complete')
           RETURNING id`,
        )
        .pluck()
        .get(
          sha256,
          `erfundene-notiz-${counter}.pdf`,
          originalPath,
          docType,
          senderId,
          caseId,
          summary,
        )
    }
    const note = ({ documentId, accountId, text, followUpOn }) => {
      const createdAt = new Date(
        notizenNow.getTime() - 2 * 86_400_000,
      ).toISOString()
      const noteId = sqlite
        .prepare(
          `INSERT INTO note (document_id, kind, text, occurred_at, created_at,
             created_by_account_id)
           VALUES (?, 'notiz', ?, ?, ?, ?) RETURNING id`,
        )
        .pluck()
        .get(documentId, text, createdAt, createdAt, accountId)
      sqlite
        .prepare(
          `INSERT INTO task (document_id, source, kind, title, due_on, note_id,
             created_at, created_by_account_id)
           VALUES (?, 'nutzer', 'wiedervorlage', '', ?, ?, ?, ?)`,
        )
        .run(documentId, followUpOn, noteId, createdAt, accountId)
    }

    sqlite.transaction(() => {
      for (const view of seedViews) {
        const names = notizNames(view)
        const accountId = sqlite
          .prepare(
            'INSERT INTO user_account (username, display_name, password_hash) VALUES (?, ?, ?) RETURNING id',
          )
          .pluck()
          .get(
            notizAccounts[view].toLowerCase(),
            notizAccounts[view],
            passwordHash,
          )

        const senderId = sender(names.sender)
        const caseId = newCase(`Strom ${view}`, senderId)
        letter({ senderId, caseId, summary: names.invoice })
        const reminder = letter({
          senderId,
          caseId,
          summary: names.reminder,
          docType: 'mahnung',
        })
        sqlite
          .prepare(
            `INSERT INTO payment (case_id, document_id, amount_cents, recipient,
               iban, due_date, dunning_level)
             VALUES (?, ?, 4200, ?, 'DE89370400440532013000', '2099-12-31', 1)`,
          )
          .run(caseId, reminder, names.recipient)

        for (let retry = 0; retry < notizenAttempts; retry += 1) {
          const followUp = followUpNames(view, retry)
          const followUpSender = sender(followUp.sender)
          const followUpCase = newCase(followUp.caseTitle, followUpSender)
          const damage = letter({
            senderId: followUpSender,
            caseId: followUpCase,
            summary: followUp.damage,
          })
          note({
            documentId: damage,
            accountId,
            text: followUp.dueToday,
            followUpOn: localDay(0, notizenNow),
          })
          note({
            documentId: damage,
            accountId,
            text: followUp.overdue,
            followUpOn: localDay(-1, notizenNow),
          })
        }
      }
    })()
  },
}
