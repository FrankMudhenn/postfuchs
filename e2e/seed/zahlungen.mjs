import { createHash } from 'node:crypto'
import {
  normalizeSeedName,
  seedViews,
  writeArchivedFixture,
} from '../support/seed-helpers.mjs'

// Invented payments for the to-do tests (issue #6). Everything here is made
// up: names, IBANs (public test IBANs), amounts and the PDF in e2e/fixtures/.
// Payments are shared by all accounts, so every view gets its own senders and
// filters by them; parallel views never change each other's payments.

/** One account per view (the login limit counts attempts per account). */
export const zahlungAccounts = Object.fromEntries(
  seedViews.map((view) => [view, `Zahlung.${view}`]),
)

/** Accounts that set a display name before settling (#92), one per view. */
export const displayNameAccounts = Object.fromEntries(
  seedViews.map((view) => [view, `Anzeige.${view}`]),
)

export function deferredRemainderSender(view, retry) {
  return `Musterstiftung Rest ${view} ${retry + 1}`
}

export function viewSenders(view) {
  return {
    stack: `Altpost ${view}`,
    sorting: `Sortierversand ${view}`,
    detail: `Stadtwerke Beispiel ${view}`,
    twice: `Doppelversand ${view}`,
    reminder: `Mahnwesen ${view}`,
    reminderWithoutNumber: `Musterbrunnen Versand ${view}`,
    dates: `Briefdatum Versand ${view}`,
    jump: `Sprungversand ${view}`,
    displayName: `Anzeigeversand ${view}`,
    notice: `Bescheidamt ${view}`,
  }
}

/** The five old payments of the stack: 10,00 + 20,50 + 30,00 + 45,25 + 99,99 €. */
export const stackAmounts = [1000, 2050, 3000, 4525, 9999]

const passwordHash =
  '$argon2id$v=19$m=65536,t=3,p=4$rp7jNQUS8TYmUGzPhsAKqA$wLRvIBV4lsobDKp6/FK0hdrexdw2OV1wh0HRbPRf96w'

export const zahlungen = {
  name: 'zahlungen',
  run(sqlite, { archiveDir }) {
    let counter = 0
    const sender = (name) =>
      sqlite
        .prepare(
          'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
        )
        .pluck()
        .get(name, normalizeSeedName(name))
    const newCase = (title, senderId) =>
      sqlite
        .prepare(
          'INSERT INTO "case" (title, sender_id) VALUES (?, ?) RETURNING id',
        )
        .pluck()
        .get(title, senderId)
    // Every letter gets the invented PDF, so its view never asks for a missing file.
    const letter = ({ senderId, caseId, withPdf = true, ...fields }) => {
      counter += 1
      const sha256 = createHash('sha256')
        .update(`zahlungen-${counter}`)
        .digest('hex')
      const directory = `2026/02/${sha256}`
      if (withPdf) writeArchivedFixture(archiveDir, directory)
      return sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name, original_path,
             page_count, letter_date, doc_type, sender_id, case_id, summary,
             invoice_number, file_number, uncertain_fields, ocr_status,
             analysis_status)
           VALUES (@sha256, 'scan', @fileName, @originalPath, @pageCount,
             @letterDate, @docType, @senderId, @caseId, @summary,
             @invoiceNumber, @fileNumber, @uncertain, 'complete', 'complete')
           RETURNING id`,
        )
        .pluck()
        .get({
          sha256,
          fileName: `erfundene-zahlung-${counter}.pdf`,
          originalPath: `${directory}/original.pdf`,
          pageCount: withPdf ? 1 : null,
          letterDate: '2026-02-01',
          docType: 'rechnung',
          senderId,
          caseId,
          summary: null,
          invoiceNumber: null,
          fileNumber: null,
          uncertain: '[]',
          ...fields,
        })
    }
    const payment = ({ caseId, documentId, ...fields }) =>
      sqlite
        .prepare(
          `INSERT INTO payment (case_id, document_id, amount_cents, currency,
             recipient, iban, invalid_iban, reference_text, due_date,
             dunning_level, status, paid_at, settled_at, principal_cents)
           VALUES (@caseId, @documentId, @amountCents, 'EUR', @recipient, @iban,
             @invalidIban, @referenceText, @dueDate, @dunningLevel, @status,
             @paidAt, @settledAt, @principalCents)`,
        )
        .run({
          caseId,
          documentId,
          amountCents: 1000,
          recipient: 'Unbekannt',
          iban: 'DE89370400440532013000',
          invalidIban: null,
          referenceText: null,
          dueDate: '2099-12-31',
          dunningLevel: 0,
          status: 'offen',
          paidAt: null,
          settledAt: null,
          principalCents: null,
          ...fields,
        })
    /** A case with one letter and its payment. */
    const claim = (senderId, letterFields, paymentFields) => {
      const caseId = newCase(letterFields.summary ?? 'Vorgang', senderId)
      const documentId = letter({ senderId, caseId, ...letterFields })
      payment({ caseId, documentId, ...paymentFields })
      return { caseId, documentId }
    }

    sqlite.transaction(() => {
      const insertAccount = sqlite.prepare(
        'INSERT INTO user_account (username, display_name, password_hash) VALUES (?, ?, ?)',
      )
      for (const name of [
        ...Object.values(zahlungAccounts),
        ...Object.values(displayNameAccounts),
      ])
        insertAccount.run(name.toLowerCase(), name, passwordHash)

      for (const view of seedViews) {
        const names = viewSenders(view)

        // Same account on two letters, neither with a sender.
        for (const number of [1, 2]) {
          claim(
            null,
            { summary: `Rechnung ohne Absender ${view} ${number}` },
            { amountCents: 2950, recipient: `Musterbad ${view} ${number}` },
          )
        }

        // A stack of old letters, paid before PostFuchs.
        const stack = sender(names.stack)
        stackAmounts.forEach((amountCents, index) =>
          claim(
            stack,
            {
              letterDate: `2026-0${(index % 3) + 1}-1${index}`,
              summary: `Alte Rechnung ${index + 1} von ${names.stack}`,
            },
            { amountCents, recipient: names.stack, dueDate: '2026-04-30' },
          ),
        )
        // Not part of the stack: dated after the filter's end.
        claim(
          stack,
          { letterDate: '2026-06-01', summary: `Neue Rechnung ${names.stack}` },
          { amountCents: 7777, recipient: names.stack },
        )

        // Display names (#92): one open payment per attempt, so a retry
        // settles a fresh one.
        const displayName = sender(names.displayName)
        for (const attempt of [0, 1])
          claim(
            displayName,
            { summary: `Anzeigename Versuch ${attempt}` },
            { recipient: `${names.displayName} Versuch ${attempt}` },
          )

        // Sorting: overdue first, then the reminder, then the rest.
        const sorting = sender(names.sorting)
        claim(
          sorting,
          { summary: 'Später fällig' },
          { recipient: `${names.sorting} Später`, dueDate: '2099-12-20' },
        )
        claim(
          sorting,
          { summary: 'Längst fällig' },
          { recipient: `${names.sorting} Überfällig`, dueDate: '2026-01-10' },
        )
        claim(
          sorting,
          { docType: 'mahnung', summary: 'Erste Mahnung' },
          {
            recipient: `${names.sorting} Mahnung`,
            dueDate: '2099-06-01',
            dunningLevel: 1,
          },
        )

        // Letter dates (#82): A and D have the same letter date, B's was
        // read uncertainly, C has none, D has no due date. C arrived on
        // 10.02.2026 at 00:30 in Berlin, still 09.02. in UTC (#84): every
        // page shows and sorts it by the Berlin day.
        const dates = sender(names.dates)
        const dated = (name, letterFields, dueDate, amountCents) =>
          claim(
            dates,
            { summary: `Briefdatum ${name}`, ...letterFields },
            { recipient: `${names.dates} ${name}`, dueDate, amountCents },
          )
        dated('A', { letterDate: '2026-03-02' }, '2099-05-01', 1100)
        dated(
          'B',
          { letterDate: '2026-01-15', uncertain: '["letter_date"]' },
          '2099-02-01',
          2200,
        )
        const undated = dated('C', { letterDate: null }, '2099-03-01', 3300)
        sqlite
          .prepare('UPDATE document SET received_at = ? WHERE id = ?')
          .run('2026-02-09 23:30:00', undated.documentId)
        dated('D', { letterDate: '2026-03-02' }, null, 4400)

        // Details with the letter next to them, and a second letter.
        const detail = sender(names.detail)
        // Its account is confirmed (#19): these tests check copying and the
        // usual checks before the GiroCode, not the warning about a new
        // account (its oldest letter, an information letter, names none).
        sqlite
          .prepare(
            `INSERT INTO sender_iban (sender_id, iban, confirmed_at)
             VALUES (?, 'DE89370400440532013000', '2026-02-01 10:00:00')`,
          )
          .run(detail)
        const { caseId } = claim(
          detail,
          {
            letterDate: '2026-02-15',
            invoiceNumber: `RE-${view}-0815`,
            summary: `Die Stadtwerke bitten um 128,45 EUR (${view}).`,
            uncertain: '["payment.due_date"]',
          },
          {
            amountCents: 12845,
            recipient: `Stadtwerke Beispiel GmbH ${view}`,
            referenceText: `RE-${view}-0815 Kd 4711`,
            dueDate: '2099-03-01',
          },
        )
        letter({
          senderId: detail,
          caseId,
          docType: 'info',
          letterDate: '2026-01-05',
          summary: `Vertragsinfo ${view}`,
        })
        // An amount read uncertainly: the GiroCode only after checking.
        claim(
          detail,
          {
            summary: `Rechnung mit unsicherem Betrag ${view}`,
            uncertain: '["payment.amount"]',
          },
          { amountCents: 6150, recipient: `Unsicherer Betrag ${view}` },
        )
        // An invalid IBAN: a warning, no GiroCode.
        claim(
          detail,
          { summary: `Rechnung mit falscher IBAN ${view}` },
          {
            amountCents: 5000,
            recipient: `Falsche IBAN ${view}`,
            iban: null,
            invalidIban: 'DE89 3704 0044 0532 0130 01',
          },
        )

        // Paying twice: a second invoice with the number of a paid one.
        const twice = sender(names.twice)
        claim(
          twice,
          { invoiceNumber: `D-${view}-1`, summary: 'Erste Rechnung' },
          {
            amountCents: 4000,
            recipient: `${names.twice} bezahlt`,
            status: 'bezahlt',
            paidAt: '2026-10-10',
            settledAt: '2026-10-10 18:00:00',
          },
        )
        claim(
          twice,
          { invoiceNumber: `D-${view}-1`, summary: 'Zweite Rechnung' },
          { amountCents: 4100, recipient: `${names.twice} zweite` },
        )

        // Reminders after a paid invoice of 100,00 € (#35).
        const reminders = sender(names.reminder)
        const paidInvoice = (summary, invoiceNumber = null) =>
          claim(
            reminders,
            { letterDate: '2026-10-01', summary, invoiceNumber },
            {
              amountCents: 10000,
              recipient: `${names.reminder} bezahlt`,
              status: 'bezahlt',
              paidAt: '2026-10-10',
              settledAt: '2026-10-10 18:00:00.000',
            },
          ).caseId
        // Crossed: 120,00 € with principal 100,00 €, so probably 20,00 € open.
        const crossed = paidInvoice(
          'Rechnung, bezahlt (gekreuzt)',
          `M-${view}-1`,
        )
        payment({
          caseId: crossed,
          documentId: letter({
            senderId: reminders,
            caseId: crossed,
            docType: 'mahnung',
            letterDate: '2026-10-20',
            summary: 'Mahnung über 120 Euro',
            invoiceNumber: `M-${view}-1`,
          }),
          amountCents: 12000,
          principalCents: 10000,
          dunningLevel: 1,
          recipient: `${names.reminder} Rest`,
        })
        // A corrected bill under the same file number (#75): both stay
        // open, each points to the other; the amended one is unsure.
        const notices = sender(names.notice)
        claim(
          notices,
          {
            letterDate: '2026-09-20',
            fileNumber: `AZ-${view}`,
            summary: 'Abfallgebühren',
          },
          { amountCents: 25000, recipient: `${names.notice} Bescheid` },
        )
        claim(
          notices,
          {
            letterDate: '2026-10-15',
            fileNumber: `AZ-${view}`,
            summary: 'Abfallgebühren, korrigiert',
            uncertain: '["case"]',
          },
          { amountCents: 28000, recipient: `${names.notice} Änderung` },
        )

        // Only the fee, without principal: no suggestion, only a hint.
        const fee = paidInvoice('Rechnung, bezahlt (Gebühr)', `M-${view}-2`)
        payment({
          caseId: fee,
          documentId: letter({
            senderId: reminders,
            caseId: fee,
            docType: 'mahnung',
            letterDate: '2026-10-20',
            summary: 'Mahnung über die Gebühr',
            invoiceNumber: `M-${view}-2`,
          }),
          amountCents: 2000,
          dunningLevel: 1,
          recipient: `${names.reminder} Gebühr`,
        })

        // A recent reminder without an invoice number can suggest 5,00 € (#121).
        const withoutNumberSender = sender(names.reminderWithoutNumber)
        const { caseId: withoutNumberCase } = claim(
          withoutNumberSender,
          {
            letterDate: '2026-10-01',
            summary: 'Rechnung über 120 Euro',
            invoiceNumber: `MB-${view}-1`,
          },
          {
            amountCents: 12000,
            recipient: names.reminderWithoutNumber,
            status: 'bezahlt',
            paidAt: '2026-10-10',
            settledAt: '2026-10-10 18:00:00.000',
          },
        )
        payment({
          caseId: withoutNumberCase,
          documentId: letter({
            senderId: withoutNumberSender,
            caseId: withoutNumberCase,
            docType: 'mahnung',
            letterDate: '2026-10-20',
            summary: 'Mahnung über 125 Euro ohne Rechnungsnummer',
            invoiceNumber: null,
          }),
          amountCents: 12500,
          principalCents: 12000,
          dunningLevel: 1,
          recipient: names.reminderWithoutNumber,
        })

        for (const retry of [0, 1]) {
          const name = deferredRemainderSender(view, retry)
          const senderId = sender(name)
          const invoiceNumber = `MR-${view}-${retry}`
          const { caseId } = claim(
            senderId,
            {
              letterDate: '2026-10-01',
              invoiceNumber,
              summary: 'Bezahlt vor der Mahnung',
            },
            {
              amountCents: 12345,
              recipient: name,
              status: 'bezahlt',
              paidAt: '2026-10-20',
              settledAt: '2026-10-20 18:00:00',
            },
          )
          const documentId = letter({
            senderId,
            caseId,
            invoiceNumber,
            letterDate: '2026-11-01',
            docType: 'mahnung',
            summary: 'Erfundene Mahnung mit Restbetrag',
          })
          sqlite
            .prepare('UPDATE document SET received_at = ? WHERE case_id = ?')
            .run('2026-11-02 09:00:00', caseId)
          payment({
            caseId,
            documentId,
            amountCents: 12845,
            principalCents: 12345,
            dunningLevel: 1,
            recipient: name,
          })
          sqlite
            .prepare(
              `UPDATE payment SET remainder_cents = 500,
            remainder_basis_cents = 12845, remainder_confirmed_at = '2026-11-21 11:00:00',
            deferred_until = '2099-11-01', deferred_at = '2026-11-21 11:00:00'
            WHERE document_id = ?`,
            )
            .run(documentId)
        }

        // From the letter to its payment (#86): an invoice, a second letter
        // of its case without a payment of its own, and a letter without any.
        const jump = sender(names.jump)
        const invoice = claim(
          jump,
          {
            letterDate: '2026-03-10',
            summary: `Rechnung zum Springen ${view}`,
          },
          {
            amountCents: 3456,
            recipient: `Sprungkasse ${view}`,
            dueDate: '2099-05-01',
          },
        )
        letter({
          senderId: jump,
          caseId: invoice.caseId,
          docType: 'info',
          letterDate: '2026-03-01',
          summary: `Begleitbrief ${view}`,
        })
        letter({
          senderId: jump,
          caseId: null,
          docType: 'info',
          letterDate: '2026-02-20',
          summary: `Infobrief ohne Zahlung ${view}`,
        })
        // Newer letters above the invoice, so that its row starts out of
        // view and the way back has to bring it there.
        for (let day = 11; day <= 22; day += 1)
          letter({
            senderId: jump,
            caseId: null,
            docType: 'info',
            letterDate: `2026-04-${day}`,
            summary: `Neuere Post ${day} ${view}`,
          })
      }
    })()
  },
}
