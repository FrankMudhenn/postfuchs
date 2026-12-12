// Notes are never part of a letter (#87): no request to an AI provider
// contains them, no log line names them, and no analysis changes them.
import { Writable } from 'node:stream'
import type { AiProvider } from '@postfuchs/shared'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { analysisFixture } from './analysis-fixture.js'
import { apiClient } from './api-client.js'
import { message } from './fake-anthropic.js'
import { openAiResponse } from './fake-openai.js'
import { tempEnvironment } from './fixtures.js'
import { letters } from './letters/letters.js'

// Invented words that occur nowhere else: in no letter, prompt or schema.
const noteText =
  'Rückruf von Herrn Zaunkönig wegen Quittung Q-58213 vereinbart.'
const contactName = 'Herr Zaunkönig'
const contactPhone = '0170 5550199'
const markers = ['Zaunkönig', 'Zaunk', 'Q-58213', '5550199', '0170 555']

const reply = {
  anthropic: (data: unknown) => message(data),
  openai: (data: unknown) => openAiResponse(data),
} satisfies Record<AiProvider, (data: unknown) => unknown>

function insertAccount(sqlite: ReturnType<typeof analysisFixture>['sqlite']) {
  return Number(
    sqlite
      .prepare(
        `INSERT INTO user_account (username, password_hash, display_name)
         VALUES ('notiz.analyse', 'synthetic-placeholder', 'Notiz Analyse')`,
      )
      .run().lastInsertRowid,
  )
}

function insertNote(
  sqlite: ReturnType<typeof analysisFixture>['sqlite'],
  documentId: number,
  accountId: number,
) {
  sqlite
    .prepare(
      `INSERT INTO note (document_id, kind, text, contact_name,
         contact_phone, occurred_at, created_at, created_by_account_id)
       VALUES (?, 'telefonat', ?, ?, ?, '2026-11-20T09:00:00.000Z',
         '2026-11-20T09:05:00.000Z', ?)`,
    )
    .run(documentId, noteText, contactName, contactPhone, accountId)
  // Its follow-up is a task of the note (#104).
  sqlite
    .prepare(
      `INSERT INTO task (document_id, source, kind, title, due_on, note_id,
         created_at, created_by_account_id)
       VALUES (?, 'nutzer', 'wiedervorlage', '', '2026-11-25', 1,
         '2026-11-20T09:05:00.000Z', ?)`,
    )
    .run(documentId, accountId)
}

function noteRows(sqlite: ReturnType<typeof analysisFixture>['sqlite']) {
  return sqlite
    .prepare(
      `SELECT id, document_id, kind, text, contact_name, contact_phone, occurred_at,
         created_at, updated_at,
         (SELECT t.due_on FROM task t WHERE t.note_id = note.id) AS follow_up_on,
         (SELECT t.done_at FROM task t WHERE t.note_id = note.id) AS follow_up_done_at
       FROM note ORDER BY id`,
    )
    .all()
}

describe.each(['anthropic', 'openai'] as const)(
  'analysis with %s',
  (provider) => {
    it('sends no note of the letter or of other letters of its case, and changes none on re-analysis', async () => {
      const f = analysisFixture({ provider })
      const accountId = insertAccount(f.sqlite)
      // The note exists before the letter's first analysis, which then puts
      // the letter into a case.
      const invoice = f.seed(letters.rechnung)
      insertNote(f.sqlite, invoice.id, accountId)
      const before = noteRows(f.sqlite)
      expect(before).toEqual([
        {
          id: 1,
          document_id: invoice.id,
          kind: 'telefonat',
          text: noteText,
          contact_name: contactName,
          contact_phone: contactPhone,
          occurred_at: '2026-11-20T09:00:00.000Z',
          created_at: '2026-11-20T09:05:00.000Z',
          updated_at: null,
          follow_up_on: '2026-11-25',
          follow_up_done_at: null,
        },
      ])
      f.fake.replies.push(reply[provider](letters.rechnung.expected))
      expect(await f.worker.runOnce()).toBe(1)
      const caseId = f.getDocument(invoice.id)!.caseId
      expect(caseId).not.toBeNull()
      expect(noteRows(f.sqlite)).toEqual(before)

      // A reminder of the same case and a re-analysis of the invoice.
      const reminder = f.seed(letters.mahnung)
      f.fake.replies.push(reply[provider](letters.mahnung.expected))
      expect(await f.worker.runOnce()).toBe(1)
      expect(f.getDocument(reminder.id)!.caseId).toBe(caseId)
      f.sqlite
        .prepare(
          "UPDATE document SET analysis_status = 'pending', analysis_next_attempt_at = NULL WHERE id = ?",
        )
        .run(invoice.id)
      f.fake.replies.push(reply[provider](letters.rechnung.expected))
      expect(await f.worker.runOnce()).toBe(1)

      // Three requests went out; none names the note in any part.
      expect(f.fake.calls).toHaveLength(3)
      for (const call of f.fake.calls) {
        const sent = JSON.stringify(call.body)
        expect(sent.length).toBeGreaterThan(1000)
        for (const marker of markers) expect(sent).not.toContain(marker)
        // The PDF goes as base64; the note is not inside it either.
        const decoded = Buffer.from(
          sent
            .match(/"(JVBER[A-Za-z0-9+/=]+)"|base64,([A-Za-z0-9+/=]+)/u)
            ?.slice(1)
            .find(Boolean) ?? '',
          'base64',
        ).toString('latin1')
        expect(decoded).toContain('%PDF')
        for (const marker of markers) expect(decoded).not.toContain(marker)
      }
      // The worker's log names no note either.
      expect(f.logs.length).toBeGreaterThan(0)
      const logged = JSON.stringify(f.logs)
      for (const marker of markers) expect(logged).not.toContain(marker)

      expect(noteRows(f.sqlite)).toEqual(before)
    })

    it('keeps the notes of a letter when a re-analysis finds no payment any more', async () => {
      const f = analysisFixture({ provider })
      const accountId = insertAccount(f.sqlite)
      const letter = f.seed(letters.rechnung)
      f.fake.replies.push(reply[provider](letters.rechnung.expected))
      expect(await f.worker.runOnce()).toBe(1)
      insertNote(f.sqlite, letter.id, accountId)
      const before = noteRows(f.sqlite)

      // Re-read as a mere information without payment.
      f.sqlite
        .prepare(
          "UPDATE document SET analysis_status = 'pending', analysis_next_attempt_at = NULL WHERE id = ?",
        )
        .run(letter.id)
      f.fake.replies.push(reply[provider](letters.info.expected))
      expect(await f.worker.runOnce()).toBe(1)

      expect(f.getPayment(letter.id)).toBeUndefined()
      expect(noteRows(f.sqlite)).toEqual(before)
    })
  },
)

it('writes no note text into the server log', async () => {
  const logs: string[] = []
  const config = loadConfig({ ...tempEnvironment(), LOG_LEVEL: 'trace' })
  const app = buildApp(
    config,
    { enabled: false },
    {
      now: () => new Date('2026-11-22T11:00:00.000Z'),
      logStream: new Writable({
        write(chunk, _encoding, done) {
          logs.push(String(chunk))
          done()
        },
      }),
    },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const client = apiClient(app)
  await client.signUp('notiz.log', 'synthetic-notes-log-password-1')
  const sqlite = (await import('better-sqlite3')).default
  const db = new sqlite(`${config.dataDir}/postfuchs.sqlite`)
  onTestFinished(() => {
    db.close()
  })
  const documentId = Number(
    db
      .prepare(
        `INSERT INTO document (sha256, source, original_file_name, original_path,
           ocr_status, analysis_status)
         VALUES ('${'a'.repeat(64)}', 'scan', 'log.pdf', '2026/11/log/original.pdf',
           'complete', 'complete') RETURNING id`,
      )
      .pluck()
      .get(),
  )

  const created = await client.send('POST', '/api/notes', {
    documentId,
    kind: 'telefonat',
    text: noteText,
    contactName,
    contactPhone,
    followUp: { inDays: 1 },
  })
  expect(created.statusCode).toBe(201)
  const id = created.json<{ id: number }>().id
  const invalid = await client.send('POST', '/api/notes', {
    documentId,
    kind: 'unbekannt',
    text: noteText,
  })
  expect(invalid.statusCode).toBe(400)
  expect(
    (
      await client.send('PUT', `/api/notes/${id}`, {
        kind: 'telefonat',
        text: `${noteText} Nachtrag Zaunkönig.`,
        contactName,
        contactPhone,
        occurredAt: '2026-11-22T10:00:00.000Z',
      })
    ).statusCode,
  ).toBe(200)
  expect(
    (await client.send('GET', `/api/documents/${documentId}/history`))
      .statusCode,
  ).toBe(200)
  expect(
    (
      await client.send(
        'GET',
        `/api/documents?q=${encodeURIComponent('Zaunkönig Q-58213')}`,
      )
    ).statusCode,
  ).toBe(200)
  expect((await client.send('DELETE', `/api/notes/${id}`)).statusCode).toBe(200)

  // A failing write is logged; the note is not in it.
  db.exec(`CREATE TRIGGER block_notes BEFORE INSERT ON note
    BEGIN SELECT RAISE(ABORT, 'belegt'); END`)
  const failed = await client.send('POST', '/api/notes', {
    documentId,
    kind: 'telefonat',
    text: noteText,
    contactName,
    contactPhone,
  })
  expect(failed.statusCode).toBe(500)
  expect(logs.join('')).toContain(
    'Die Anfrage konnte nicht verarbeitet werden.',
  )
  for (const marker of markers) expect(logs.join('')).not.toContain(marker)
})
