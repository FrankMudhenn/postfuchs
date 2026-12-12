import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'

// Invented provider, letters and amounts. Issue #272: the letters on a
// contract page carry the same state badge as the other letter lists.

async function start(now: () => Date) {
  const config = loadConfig(tempEnvironment())
  const app = buildApp(config, { enabled: false }, { now })
  onTestFinished(() => app.close())
  await app.ready()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })
  const client = apiClient(app)
  await client.signUp('vertragsabzeichen.test', 'synthetic-account-password-1')
  return { sqlite, send: client.send }
}

it('gives every letter of a contract exactly one state, ranked as elsewhere', async () => {
  let current = new Date('2026-11-10T12:00:00Z')
  const t = await start(() => current)
  const run = (sql: string, ...values: unknown[]) =>
    Number(t.sqlite.prepare(sql).run(...values).lastInsertRowid)
  const provider = run(
    `INSERT INTO sender (name, normalized_name)
     VALUES ('Erfundener Anbieter', 'erfundener anbieter')`,
  )
  const contract = run(
    `INSERT INTO contract (provider_id, kind, category, title)
     VALUES (?, 'vertrag', 'sonstiges', 'Erfundenes Abo')`,
    provider,
  )
  const openCase = run(`INSERT INTO "case" (title) VALUES ('Offen')`)
  const doneCase = run(`INSERT INTO "case" (title) VALUES ('Fertig')`)
  let counter = 0
  const letter = (letterDate: string, caseId: number | null = null) => {
    counter += 1
    const id = run(
      `INSERT INTO document (sha256, source, original_file_name, original_path,
         received_at, letter_date, doc_type, case_id, ocr_status, analysis_status)
       VALUES (?, 'scan', 'brief.pdf', ?, '2026-11-01 10:00:00', ?, 'rechnung',
         ?, 'complete', 'complete')`,
      counter.toString(16).padStart(64, '0'),
      `2026/11/${counter}/original.pdf`,
      letterDate,
      caseId,
    )
    run(
      'INSERT INTO contract_document (contract_id, document_id) VALUES (?, ?)',
      contract,
      id,
    )
    return id
  }
  const payment = (
    documentId: number,
    caseId: number,
    status: string,
    paidAt: string | null = null,
    deferredUntil: string | null = null,
  ) =>
    run(
      `INSERT INTO payment (case_id, document_id, amount_cents, status,
         recipient, paid_at, deferred_until, deferred_at)
       VALUES (?, ?, 1200, ?, 'Erfundener Empfänger', ?, ?, ?)`,
      caseId,
      documentId,
      status,
      paidAt,
      deferredUntil,
      deferredUntil === null ? null : '2026-11-05 08:00:00',
    )
  const task = (documentId: number, status: string, doneAt: string | null) =>
    run(
      `INSERT INTO task (document_id, source, kind, title, created_at, status,
         done_at)
       VALUES (?, 'nutzer', 'sonstiges', 'Erfundene Aufgabe',
         '2026-11-02 08:00:00', ?, ?)`,
      documentId,
      status,
      doneAt,
    )

  // Newest letter first on the page; the dates set that order.
  const deferred = letter('2026-10-09', openCase)
  const deferredPayment = payment(
    deferred,
    openCase,
    'offen',
    null,
    '2026-11-20',
  )
  const both = letter('2026-10-08')
  const bothCase = run(`INSERT INTO "case" (title) VALUES ('Beides')`)
  const bothPayment = payment(both, bothCase, 'offen')
  task(both, 'offen', null)
  const taskOnly = letter('2026-10-07')
  const openTask = task(taskOnly, 'offen', null)
  const replacedOpen = letter('2026-10-06', openCase)
  payment(replacedOpen, openCase, 'ersetzt')
  const replacedDone = letter('2026-10-05', doneCase)
  payment(replacedDone, doneCase, 'ersetzt')
  const paid = letter('2026-10-04', doneCase)
  payment(paid, doneCase, 'bezahlt', '2026-10-20 09:00:00')
  const taskDone = letter('2026-10-03')
  task(taskDone, 'erledigt', '2026-10-22 09:00:00')
  const info = letter('2026-10-02')

  const states = async () => {
    const response = await t.send('GET', `/api/contracts/${contract}`)
    expect(response.statusCode).toBe(200)
    return response
      .json<{ documents: { id: number; letterState: unknown }[] }>()
      .documents.map(({ id, letterState }) => [id, letterState])
  }

  expect(await states()).toEqual([
    [
      deferred,
      {
        kind: 'payment_open',
        paymentId: deferredPayment,
        deferredUntil: '2026-11-20',
      },
    ],
    [
      both,
      { kind: 'payment_open', paymentId: bothPayment, deferredUntil: null },
    ],
    [
      taskOnly,
      {
        kind: 'task_open',
        taskId: openTask,
        taskDocumentId: taskOnly,
        deferredUntil: null,
      },
    ],
    [replacedOpen, { kind: 'replaced', caseOpen: true }],
    [replacedDone, { kind: 'replaced', caseOpen: false }],
    [paid, { kind: 'done', doneOn: '2026-10-20' }],
    [taskDone, { kind: 'done', doneOn: '2026-10-22' }],
    [info, null],
  ])

  // The page asks the server's clock: once the return day has passed, the
  // payment is due again and the note "zurückgestellt bis" goes away.
  current = new Date('2026-11-25T12:00:00Z')
  expect((await states())[0]).toEqual([
    deferred,
    { kind: 'payment_open', paymentId: deferredPayment, deferredUntil: null },
  ])
})
