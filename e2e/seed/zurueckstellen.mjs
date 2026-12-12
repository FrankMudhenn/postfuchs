import { archiveFixtureLetter } from '../support/seed-helpers.mjs'
import { localDay as berlinDay } from './calendar.mjs'
import { zahlungAccounts } from './zahlungen.mjs'

export function aufschubSenders(view, retry = 0) {
  const suffix = retry === 0 ? view : `${view} Lauf ${retry + 1}`
  return {
    sammel: `Aufschub Sammel ${suffix}`,
    einzeln: `Aufschub Einzeln ${suffix}`,
    frist: `Aufschub Frist ${suffix}`,
    neubrief: `Aufschub Neubrief ${view}`,
  }
}

export function taskDeferralSenders(view, retry) {
  const suffix = `${view} Lauf ${retry + 1}`
  return {
    tasks: `Musterstelle Wolkenbach ${suffix}`,
    newLetter: `Musterarchiv Federwiese ${suffix}`,
  }
}

function utcTimestamp(now, days) {
  const date = new Date(now)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, -1).replace('T', ' ')
}

export const zurueckstellen = {
  name: 'zurueckstellen',
  run(sqlite, { archiveDir }) {
    const now = new Date()
    const originalArrival = utcTimestamp(now, -10)
    const recentArrival = utcTimestamp(now, -1)
    const farDeadline = berlinDay(60)
    const bulkAmounts = [1000, 2000, 3000, 4000, 5050]
    const attempts = process.env.CI ? 2 : 1
    const insertSender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const insertCase = sqlite
      .prepare(
        'INSERT INTO "case" (title, sender_id) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const insertLetter = sqlite
      .prepare(
        `INSERT INTO document (sha256, source, original_file_name, original_path,
           page_count, received_at, doc_type, sender_id, case_id, summary,
           uncertain_fields, ocr_status, analysis_status)
         VALUES (@sha256, 'scan', @fileName, @originalPath, 1, @receivedAt,
           @docType, @senderId, @caseId, @summary, '[]', 'complete', 'complete')
         RETURNING id`,
      )
      .pluck()
    const insertPayment = sqlite.prepare(
      `INSERT INTO payment (case_id, document_id, amount_cents, currency, recipient,
         iban, due_date, status, deferred_until, deferred_deadline_cleared,
         deferred_at, deferred_by_account_id, deferred_note_id)
       VALUES (@caseId, @documentId, @amountCents, 'EUR', @recipient,
         'DE89370400440532013000', @dueDate, 'offen', @deferredUntil, 0,
         @deferredAt, @deferredBy, NULL)`,
    )
    const insertTask = sqlite.prepare(
      `INSERT INTO task (document_id, source, kind, title, due_on, due_time,
         place, created_at, deferred_until, deferred_at, deferred_by_account_id)
       VALUES (@documentId, 'ki', @kind, @title, @dueOn, @dueTime,
         @place, @createdAt, @deferredUntil, @deferredAt, @deferredBy)`,
    )
    const findAccount = sqlite
      .prepare('SELECT id FROM user_account WHERE username = ?')
      .pluck()
    const sender = (name) => insertSender.get(name, name.toLowerCase())

    function letter(
      senderId,
      caseId,
      summary,
      docType = 'rechnung',
      receivedAt = originalArrival,
    ) {
      const { sha256, originalPath } = archiveFixtureLetter(
        archiveDir,
        `${receivedAt.slice(0, 4)}/${receivedAt.slice(5, 7)}`,
        `zurueckstellen-${caseId}-${docType}`,
      )
      return insertLetter.get({
        sha256,
        fileName: `erfundener-aufschub-${caseId}-${docType}.pdf`,
        originalPath,
        receivedAt,
        docType,
        senderId,
        caseId,
        summary,
      })
    }

    function claim(senderId, recipient, amountCents, fields = {}) {
      const caseId = insertCase.get(recipient, senderId)
      const documentId = letter(senderId, caseId, `Rechnung von ${recipient}`)
      insertPayment.run({
        caseId,
        documentId,
        amountCents,
        recipient,
        dueDate: farDeadline,
        deferredUntil: null,
        deferredAt: null,
        deferredBy: null,
        ...fields,
      })
      return caseId
    }

    function task(senderId, summary, title, fields = {}) {
      // A case title of its own, so the row's links to case and letter differ.
      const caseId = insertCase.get(`Vorgang ${summary}`, senderId)
      const documentId = letter(senderId, caseId, summary, 'bescheid')
      insertTask.run({
        documentId,
        title,
        kind: 'frist',
        dueOn: null,
        dueTime: null,
        place: null,
        createdAt: originalArrival,
        deferredUntil: null,
        deferredAt: null,
        deferredBy: null,
        ...fields,
      })
      return caseId
    }

    sqlite.transaction(() => {
      for (const [view, account] of Object.entries(zahlungAccounts)) {
        // The payment accounts are inserted by the earlier zahlungen seed.
        const accountId = findAccount.get(account.toLowerCase())
        if (accountId === undefined)
          throw new Error(`Missing payment seed account for ${view}`)

        // A failed test may already have changed its payments before the CI retry.
        for (let retry = 0; retry < attempts; retry += 1) {
          const { sammel, einzeln, frist } = aufschubSenders(view, retry)
          const bulkSender = sender(sammel)
          bulkAmounts.forEach((amountCents, index) =>
            claim(bulkSender, `${sammel} ${index + 1}`, amountCents),
          )
          claim(sender(einzeln), einzeln, 7770, {
            deferredUntil: berlinDay(20),
            deferredAt: recentArrival,
            deferredBy: accountId,
          })
          claim(sender(frist), frist, 12000, { dueDate: berlinDay(5) })

          const names = taskDeferralSenders(view, retry)
          const taskSender = sender(names.tasks)
          task(
            taskSender,
            'Bescheid zur Mustergebühr',
            'Widerspruch einlegen',
            {
              dueOn: farDeadline,
            },
          )
          task(taskSender, 'Anfrage zum Musternachweis', 'Nachweis abgeben', {
            dueOn: berlinDay(5),
          })
          task(
            taskSender,
            'Einladung zur Musterablesung',
            'Zähler ablesen lassen',
            {
              kind: 'termin',
              dueOn: berlinDay(5),
              dueTime: '09:30',
              place: 'Zählerraum im Musterhof',
            },
          )
          task(taskSender, 'Hinweis zur Musterablage', 'Unterlagen sortieren', {
            kind: 'sonstiges',
          })
          task(
            taskSender,
            'Bescheid zum Mustergutachten',
            'Gutachten abwarten',
            {
              kind: 'sonstiges',
              deferredUntil: berlinDay(20),
              deferredAt: recentArrival,
              deferredBy: accountId,
            },
          )

          // A separate copy leaves the letter used for the live deferral
          // test independent of this already ended deferral.
          const replySender = sender(names.newLetter)
          const replyCase = task(
            replySender,
            'Hinweis zur Musterablage',
            'Unterlagen sortieren',
            {
              kind: 'sonstiges',
              deferredUntil: berlinDay(20),
              deferredAt: utcTimestamp(now, -3),
              deferredBy: accountId,
            },
          )
          letter(
            replySender,
            replyCase,
            'Antwort zur Musterablage',
            'info',
            recentArrival,
          )
        }

        const { neubrief } = aufschubSenders(view)
        const newerLetterSender = sender(neubrief)
        const caseId = claim(newerLetterSender, neubrief, 3330, {
          deferredUntil: berlinDay(30),
          deferredAt: utcTimestamp(now, -3),
          deferredBy: accountId,
        })
        letter(
          newerLetterSender,
          caseId,
          'Antwort zur Rechnung',
          'info',
          recentArrival,
        )
      }
    })()
  },
}
