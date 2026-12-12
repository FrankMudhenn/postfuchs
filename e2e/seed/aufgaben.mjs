import { archiveFixtureLetter, seedViews } from '../support/seed-helpers.mjs'
import { localDay } from './calendar.mjs'

const attempts = 2

// Each view and retry gets its own letters. Only browse the filing sender's
// letters, so changing a task elsewhere cannot change that filter's count.
export function taskSenders(view, retry) {
  const suffix = `${view} Lauf ${retry + 1}`
  return {
    filing: `Musterpost Tannental ${suffix}`,
    notice: `Bescheidstelle Mustertal ${suffix}`,
    manual: `Musterarchiv Kieselbach ${suffix}`,
    privateMail: `Praxis Musterau ${suffix}`,
  }
}

export const aufgaben = {
  name: 'aufgaben',
  run(sqlite, { archiveDir }) {
    const addSender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const addCase = sqlite
      .prepare(
        'INSERT INTO "case" (title, sender_id) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const addLetter = sqlite
      .prepare(
        `INSERT INTO document (sha256, source, legacy, original_file_name, original_path,
           page_count, letter_date, doc_type, sender_id, case_id, summary, ocr_status,
           analysis_status)
         VALUES (@sha256, @source, @legacy, @fileName, @originalPath, 1,
           @letterDate, @docType, @senderId, @caseId, @summary, 'complete', @analysisStatus)
         RETURNING id`,
      )
      .pluck()
    const addTask = sqlite.prepare(
      `INSERT INTO task (document_id, source, kind, title, due_on, due_time,
         place, due_uncertain, created_at)
       VALUES (@documentId, @source, @kind, @title, @dueOn, @dueTime,
         @place, @uncertain, @createdAt)`,
    )
    const addPayment = sqlite.prepare(
      `INSERT INTO payment (case_id, document_id, amount_cents, recipient, due_date)
       VALUES (?, ?, 2450, 'Musterkasse Tannental', ?)`,
    )
    const createdAt = new Date().toISOString()
    const task = (documentId, title, dueOn, fields = {}) =>
      addTask.run({
        documentId,
        kind: 'frist',
        title,
        dueOn,
        dueTime: null,
        place: null,
        uncertain: 0,
        source: 'ki',
        createdAt,
        ...fields,
      })

    let counter = 0
    const letter = (senderId, summary, fields = {}) => {
      counter += 1
      const { sha256, originalPath } = archiveFixtureLetter(
        archiveDir,
        '2024/06',
        `aufgaben-${counter}`,
      )
      return addLetter.get({
        sha256,
        fileName: `erfundener-aufgabenbrief-${counter}.pdf`,
        originalPath,
        letterDate: localDay(-8),
        docType: 'info',
        senderId,
        caseId: null,
        legacy: 0,
        source: 'scan',
        analysisStatus: 'complete',
        summary,
        ...fields,
      })
    }

    sqlite.transaction(() => {
      for (const view of seedViews) {
        for (let retry = 0; retry < attempts; retry += 1) {
          const names = taskSenders(view, retry)
          const filing = addSender.get(names.filing, names.filing.toLowerCase())
          const notices = addSender.get(
            names.notice,
            names.notice.toLowerCase(),
          )
          const manual = addSender.get(names.manual, names.manual.toLowerCase())

          const notice = letter(notices, 'Bescheid Grundsteuer', {
            docType: 'bescheid',
          })
          task(notice, 'Widerspruch einlegen', localDay(-2), { uncertain: 1 })

          const appointment = letter(filing, 'Einladung Ablesetermin')
          task(appointment, 'Zähler ablesen lassen', localDay(6), {
            kind: 'termin',
            dueTime: '10:30',
            place: 'Hausanschlussraum im Musterhof',
          })

          // A letter from "privat" (#151): the calendar link carries a hint.
          const privateMail = addSender.get(
            names.privateMail,
            names.privateMail.toLowerCase(),
          )
          const privateLetter = letter(
            privateMail,
            'Einladung Vorsorgetermin',
            {
              source: 'privat',
              // Letters from "privat" never go to an AI provider.
              analysisStatus: 'skipped',
            },
          )
          task(privateLetter, 'Vorsorgetermin wahrnehmen', localDay(9), {
            kind: 'termin',
            dueTime: '08:15',
            source: 'nutzer',
          })

          const paymentCase = addCase.get('Mustergebühr Tannental', filing)
          const invoice = letter(filing, 'Gebührenbrief mit Frist', {
            caseId: paymentCase,
            docType: 'rechnung',
          })
          addPayment.run(paymentCase, invoice, localDay(11))
          task(invoice, 'Gebührenbescheid prüfen', localDay(11))

          const legacy = letter(manual, 'Alter Bescheid zur Musterleitung', {
            legacy: 1,
            docType: 'bescheid',
            letterDate: localDay(-90),
          })
          task(legacy, 'Leitungsplan prüfen', localDay(-30))

          const caseId = addCase.get('Nachweis Musteranschluss', filing)
          const original = letter(filing, 'Schreiben zum Nachweis', {
            caseId,
            letterDate: '2024-06-13',
          })
          const reminder = letter(filing, 'Erinnerung an den Nachweis', {
            caseId,
            letterDate: '2024-06-14',
          })
          const deadline = localDay(2)
          task(original, 'Nachweis abgeben', deadline)
          task(reminder, 'Nachweis abgeben', deadline)

          letter(filing, 'Mitteilung zur Kenntnis')
          letter(manual, 'Infobrief für eigene Aufgaben')
        }
      }
    })()
  },
}
