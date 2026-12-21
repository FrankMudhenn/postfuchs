import { createHash } from 'node:crypto'
import type { AiProvider, UserEditableField } from '@postfuchs/shared'
import { onTestFinished } from 'vitest'
import type { CriteriaWire } from '../src/analysis/criteria-prompt.js'
import type { AnalysisErrorCode } from '../src/analysis/errors.js'
import { loadConfig, type Config } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { analysisRuns, documents, notes } from '../src/db/schema.js'
import { findOrCreateSender } from '../src/documents/queries.js'
import { message } from './fake-anthropic.js'
import { tempEnvironment } from './fixtures.js'

type Database = ReturnType<typeof openDatabase>

export interface InventedLetter {
  ocrText: string
  summary?: string
  subject?: string
  senderName?: string
  /** What the analysis read; by default the sender's name. */
  senderNameRead?: string | null
  letterDateFromArrival?: boolean
  /** The letter waits for its analysis after this failure. */
  waitsAfter?: AnalysisErrorCode
  letterDate?: string
  source?: 'scan' | 'privat'
  deletedAt?: string
  userFields?: UserEditableField[]
  /** Analysis runs of the letter; by default one finished Anthropic run. */
  runs?: {
    provider: AiProvider | null
    outcome: 'complete' | 'error' | 'discarded'
    errorCode?: AnalysisErrorCode
  }[]
  note?: string
}

let sequence = 0

/** Stores an invented letter with its runs; returns its number. */
export function seedLetter(database: Database, letter: InventedLetter) {
  sequence += 1
  const sha256 = createHash('sha256')
    .update(`fragen-testbrief-${sequence}-${Math.random()}`)
    .digest('hex')
  const senderId = letter.senderName
    ? findOrCreateSender(database.sqlite, letter.senderName)
    : null
  const { id } = database.db
    .insert(documents)
    .values({
      sha256,
      source: letter.source ?? 'scan',
      originalFileName: 'scan.pdf',
      originalPath: `2026/11/${sha256}/original.pdf`,
      receivedAt: '2026-11-21T09:00:00.000Z',
      ocrStatus: 'complete',
      ocrText: letter.ocrText,
      summary: letter.summary ?? null,
      subject: letter.subject ?? null,
      letterDate: letter.letterDate ?? null,
      senderId,
      senderNameRead:
        letter.senderNameRead === undefined
          ? (letter.senderName ?? null)
          : letter.senderNameRead,
      letterDateFromArrival: letter.letterDateFromArrival ?? false,
      analysisStatus:
        letter.source === 'privat'
          ? 'skipped'
          : letter.waitsAfter
            ? 'error'
            : 'complete',
      analysisErrorCode: letter.waitsAfter ?? null,
      deletedAt: letter.deletedAt ?? null,
      userFields: letter.userFields ?? [],
    })
    .returning({ id: documents.id })
    .get()
  for (const run of letter.runs ?? [
    { provider: 'anthropic', outcome: 'complete' },
  ]) {
    database.db
      .insert(analysisRuns)
      .values({
        documentId: id,
        startedAt: '2026-11-21T09:10:00.000Z',
        finishedAt: '2026-11-21T09:11:00.000Z',
        provider: run.provider,
        outcome: run.outcome,
        errorCode: run.errorCode ?? null,
      })
      .run()
  }
  if (letter.note)
    database.db
      .insert(notes)
      .values({
        documentId: id,
        kind: 'notiz',
        text: letter.note,
        occurredAt: '2026-11-21T10:00:00.000Z',
        createdAt: '2026-11-21T10:00:00.000Z',
      })
      .run()
  return id
}

/** A fresh database in its own temporary folder. */
export function questionDatabase(
  config: Config = loadConfig(tempEnvironment()),
) {
  const database = openDatabase(config.dataDir)
  onTestFinished(() => {
    database.sqlite.close()
  })
  return database
}

/** The first step's answer as Claude sends it (usage 100 in, 20 out). */
export function claudeCriteria(criteria: Partial<CriteriaWire> = {}) {
  return message(null, {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          kind: 'find_letters',
          words: [],
          sender: null,
          from: null,
          to: null,
          payment_status: null,
          ...criteria,
        }),
      },
    ],
    usage: { input_tokens: 100, output_tokens: 20 },
  })
}
