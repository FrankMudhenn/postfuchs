import type { HistoryResponse } from '@postfuchs/shared'
import { expect } from 'vitest'
import { apiClient } from './api-client.js'
import { startTestApp } from './app-fixture.js'

/**
 * A signed-in app for the history (#87) on a freshly migrated database.
 * The clock starts at 2026-11-22 11:00 UTC (midday in Germany, so the
 * day is the same in every time zone the tests run in) and can be moved.
 */
export async function notesApp() {
  let clock = new Date('2026-11-22T11:00:00.000Z')
  const { app, config, sqlite } = await startTestApp(() => clock)
  const client = apiClient(app)
  const account = await client.signUp(
    'notiz.test',
    'synthetic-notes-password-1',
  )

  let counter = 0
  function sender(name: string) {
    return Number(
      sqlite
        .prepare(
          `INSERT INTO sender (name, normalized_name) VALUES (?, ?)
           ON CONFLICT (normalized_name) DO UPDATE SET name = excluded.name
           RETURNING id`,
        )
        .pluck()
        .get(name, name.toLowerCase()),
    )
  }
  function newCase(title: string, senderName = 'Stadtwerke Muster') {
    return Number(
      sqlite
        .prepare(
          `INSERT INTO "case" (title, sender_id) VALUES (?, ?) RETURNING id`,
        )
        .pluck()
        .get(title, sender(senderName)),
    )
  }
  function letter(
    seed: {
      caseId?: number | null
      source?: 'scan' | 'privat'
      summary?: string
      letterDate?: string
      receivedAt?: string
      legacy?: boolean
      senderName?: string
      docType?: string
    } = {},
  ) {
    counter += 1
    const id = Number(
      sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name,
             original_path, letter_date, doc_type, sender_id, case_id, summary,
             ocr_text, ocr_status, analysis_status, received_at, legacy)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'complete', ?, coalesce(?, CURRENT_TIMESTAMP), ?)
           RETURNING id`,
        )
        .pluck()
        .get(
          (1000 + counter).toString(16).padStart(64, '0'),
          seed.source ?? 'scan',
          `brief-${counter}.pdf`,
          `2026/11/n${counter}/original.pdf`,
          seed.letterDate ?? '2026-11-01',
          seed.docType ?? 'rechnung',
          sender(seed.senderName ?? 'Stadtwerke Muster'),
          seed.caseId ?? null,
          seed.summary ?? `Anlass ${counter}`,
          `Erkannter Text ${counter}`,
          seed.source === 'privat' ? 'skipped' : 'complete',
          seed.receivedAt ?? null,
          seed.legacy ? 1 : 0,
        ),
    )
    return id
  }
  function payment(
    caseId: number,
    documentId: number,
    seed: {
      dueDate?: string | null
      dunningLevel?: number
      amountCents?: number
      currency?: string
      status?: string
    } = {},
  ) {
    return Number(
      sqlite
        .prepare(
          `INSERT INTO payment (case_id, document_id, amount_cents, currency,
             recipient, due_date, dunning_level, status)
           VALUES (?, ?, ?, ?, 'Stadtwerke Muster GmbH', ?, ?, ?)
           RETURNING id`,
        )
        .pluck()
        .get(
          caseId,
          documentId,
          seed.amountCents ?? 1000,
          seed.currency ?? 'EUR',
          seed.dueDate === undefined ? '2026-12-15' : seed.dueDate,
          seed.dunningLevel ?? 0,
          seed.status ?? 'offen',
        ),
    )
  }

  async function addNote(body: Record<string, unknown>) {
    const response = await client.send('POST', '/api/notes', {
      kind: 'notiz',
      ...body,
    })
    expect(response.statusCode, response.body).toBe(201)
    return response.json<{ id: number }>().id
  }

  async function history(path: string) {
    const response = await client.send('GET', `/api/${path}/history`)
    expect(response.statusCode, response.body).toBe(200)
    return response.json<HistoryResponse>()
  }

  async function texts(path: string) {
    return (await history(path)).entries.map(({ text }) => text)
  }

  return {
    app,
    config,
    sqlite,
    client,
    account,
    newCase,
    letter,
    payment,
    sender,
    addNote,
    history,
    texts,
    setClock: (iso: string) => {
      clock = new Date(iso)
    },
  }
}
