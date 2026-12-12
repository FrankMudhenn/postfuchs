import { archiveFixtureLetter } from '../support/seed-helpers.mjs'

export const abzeichen = {
  name: 'abzeichen',
  run(sqlite, { archiveDir }) {
    const senderId = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
      )
      .pluck()
      .get('Papierdrachen-Kontor', 'papierdrachen-kontor')
    const addCase = sqlite
      .prepare(
        'INSERT INTO "case" (title, sender_id) VALUES (?, ?) RETURNING id',
      )
      .pluck()
    const addLetter = sqlite
      .prepare(
        `INSERT INTO document (sha256, original_file_name, original_path,
           source, legacy, page_count, sender_id, case_id, doc_type, summary, letter_date,
           received_at, ocr_status, analysis_status)
         VALUES (@sha256, @fileName, @originalPath, 'scan', @legacy, 1, @senderId,
           @caseId, @type, @summary, '2022-10-10', '2022-10-11 08:00:00',
           'complete', 'complete') RETURNING id`,
      )
      .pluck()
    const addPayment = sqlite.prepare(
      `INSERT INTO payment (document_id, case_id, amount_cents, recipient,
         status, deferred_until, deferred_at, paid_at)
       VALUES (?, ?, 360, 'Papierdrachen-Kontor',
         ?, ?, '2022-10-12 08:00:00', ?)`,
    )
    const addTask = sqlite.prepare(
      `INSERT INTO task (document_id, source, kind, title, created_at, status,
         done_at, deferred_until, deferred_at)
       VALUES (?, 'nutzer', 'sonstiges', 'Faltplan abgleichen',
         '2022-10-11 08:00:00', ?, ?, ?, '2022-10-12 08:00:00')`,
    )
    const letter = (summary, type, caseId = null, legacy = 0) => {
      const { sha256, originalPath } = archiveFixtureLetter(
        archiveDir,
        '2022/10',
        `abzeichen-${summary}`,
      )
      return addLetter.get({
        sha256,
        originalPath,
        fileName: 'faltpost.pdf',
        senderId,
        caseId,
        type,
        summary,
        legacy,
      })
    }

    sqlite.transaction(() => {
      const openCase = addCase.get('Papierdrachen Faltbogen', senderId)
      const deferredCase = addCase.get('Papierdrachen Klebstoff', senderId)
      const doneCase = addCase.get('Papierdrachen Schnur', senderId)
      const legacyCase = addCase.get('Papierdrachen Archiv', senderId)
      const expiredCase = addCase.get('Papierdrachen Stäbe', senderId)

      const open = letter('Gebühr für neue Faltbögen', 'rechnung', openCase)
      const deferred = letter('Gebühr für Klebstoff', 'rechnung', deferredCase)
      const expired = letter('Gebühr für Stäbe', 'rechnung', expiredCase)
      const replacedOpen = letter(
        'Frühere Gebühr für Faltbögen',
        'rechnung',
        openCase,
      )
      const replacedDone = letter(
        'Frühere Gebühr für Schnur',
        'rechnung',
        doneCase,
      )
      const paid = letter('Quittung für Schnur', 'rechnung', doneCase)
      const legacy = letter(
        'Alte Gebühr aus dem Archiv',
        'rechnung',
        legacyCase,
        1,
      )

      // These dates keep the return-day labels fixed across test runs.
      addPayment.run(open, openCase, 'offen', null, null)
      addPayment.run(deferred, deferredCase, 'offen', '2099-01-15', null)
      addPayment.run(expired, expiredCase, 'offen', '2022-10-20', null)
      addPayment.run(replacedOpen, openCase, 'ersetzt', null, null)
      addPayment.run(replacedDone, doneCase, 'ersetzt', null, null)
      addPayment.run(paid, doneCase, 'bezahlt', null, '2022-10-12')
      addPayment.run(legacy, legacyCase, 'altbestand', null, null)

      addTask.run(open, 'offen', null, null)
      addTask.run(letter('Faltplan abgleichen', 'info'), 'offen', null, null)
      addTask.run(
        letter('Faltplan später abgleichen', 'info'),
        'offen',
        null,
        '2099-02-01',
      )
      addTask.run(
        letter('Faltplan bereits abgeglichen', 'info'),
        'erledigt',
        '2022-10-12 08:00:00',
        null,
      )
      letter('Nachricht zur Faltpost', 'info')

      // The contract page lists the same letters with the same badges (#272).
      const contractId = sqlite
        .prepare(
          `INSERT INTO contract (provider_id, kind, category, title)
           VALUES (?, 'vertrag', 'sonstiges', 'Faltpapier-Abo') RETURNING id`,
        )
        .pluck()
        .get(senderId)
      sqlite
        .prepare(
          `INSERT INTO contract_document (contract_id, document_id)
           SELECT ?, id FROM document WHERE sender_id = ?`,
        )
        .run(contractId, senderId)
    })()
  },
}
