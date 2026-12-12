// Issue #81: scanning a letter again. If it lies in the trash, PostFuchs says
// so instead of filing it twice or swallowing the scan silently; once it was
// deleted for good, the scan is a new letter; while it is being deleted, the
// scan waits.
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import type { PdfTools } from '../src/ingestion/tools.js'
import {
  moveToTrash,
  purgeLetters,
  rescannedInTrash,
  sweepTrash,
} from '../src/trash/trash.js'
import {
  handedOverScans,
  ingestionFixture,
  scanFolderFiles,
  waitLimit,
} from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

const waitFor = { interval: 10, timeout: waitLimit }
const letterPdf = textPdf(['Erfundene Rechnung Quokkatarif'])
const logger = Fastify().log

function fakeTools(): PdfTools {
  return {
    pageCount: async () => 1,
    recognize: async (original, output) =>
      writeFile(
        output,
        Buffer.concat([await readFile(original), Buffer.from('\n% OCR\n')]),
      ),
    extractText: async () => 'Erfundene Rechnung Quokkatarif',
    renderThumbnails: async (_pdf, prefix) =>
      writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
    imagesToPdf: async () => {
      throw new Error('Hier werden keine Fotos erwartet.')
    },
  }
}

/** One letter scanned, recognised and moved into the trash. */
async function letterInTrash() {
  const fixture = ingestionFixture()
  const database = { db: fixture.db, sqlite: fixture.db.$client }
  database.sqlite
    .prepare(
      `INSERT INTO user_account (id, username, password_hash, display_name)
      VALUES (1, 'erika', 'synthetic-placeholder', 'Erika')`,
    )
    .run()
  fixture.start({ tools: fakeTools(), clock: fixture.clock, retryDelayMs: 20 })
  await writeFile(join(fixture.config.scanDir, 'brief.pdf'), letterPdf)
  await fixture.elapse()
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  const [row] = fixture.rows()
  expect(
    moveToTrash(database, [row!.id], 1, new Date('2026-11-22T11:00:00Z')),
  ).toEqual({ count: 1, analysing: [] })
  return { fixture, database, row: row! }
}

it('does not file a letter twice that lies in the trash, and says it was scanned again', async () => {
  const { fixture, database, row } = await letterInTrash()
  expect(rescannedInTrash(fixture.db)).toBe(0)

  await writeFile(join(fixture.config.scanDir, 'nochmal.pdf'), letterPdf)
  await fixture.elapse()
  await vi.waitFor(async () => {
    expect(await scanFolderFiles(fixture.config.scanDir)).toEqual([])
    expect(rescannedInTrash(fixture.db)).toBe(1)
  }, waitFor)
  expect(
    fixture.rows().map(({ id, deletedAt, rescannedAt }) => ({
      id,
      deletedAt,
      rescanned: rescannedAt !== null,
    })),
  ).toEqual([
    { id: row.id, deletedAt: '2026-11-22T11:00:00.000Z', rescanned: true },
  ])
  expect(
    database.sqlite.prepare('SELECT count(*) FROM document').pluck().get(),
  ).toBe(1)
})

it('takes a letter deleted for good as a new letter when it is scanned again', async () => {
  const { fixture, database, row } = await letterInTrash()
  expect(
    await purgeLetters(
      database,
      fixture.config.archiveDir,
      [row.id],
      new Date('2026-11-22T11:00:00Z'),
      logger,
    ),
  ).toEqual({ count: 1 })
  expect(fixture.rows()).toEqual([])

  await writeFile(join(fixture.config.scanDir, 'nochmal.pdf'), letterPdf)
  await fixture.elapse()
  await vi.waitFor(
    () =>
      expect(
        fixture
          .rows()
          .map(({ ocrStatus, deletedAt }) => ({ ocrStatus, deletedAt })),
      ).toEqual([{ ocrStatus: 'complete', deletedAt: null }]),
    waitFor,
  )
  const [again] = fixture.rows()
  expect(again!.id).toBeGreaterThan(row.id)
  expect(again!.sha256).toBe(row.sha256)
  expect(existsSync(join(fixture.config.archiveDir, again!.originalPath))).toBe(
    true,
  )
  expect(rescannedInTrash(fixture.db)).toBe(0)
})

it('keeps a scan waiting while the same letter is being deleted for good, then files it anew', async () => {
  const { fixture, database, row } = await letterInTrash()
  // As if the deletion were between its steps right now.
  database.sqlite
    .prepare(
      `UPDATE document SET purge_started_at = '2026-11-22T11:00:00.000Z' WHERE id = ?`,
    )
    .run(row.id)

  await writeFile(join(fixture.config.scanDir, 'nochmal.pdf'), letterPdf)
  await fixture.elapse()
  await fixture.fullPass()
  await fixture.fullPass()
  expect(await handedOverScans(fixture.config.scanDir)).toEqual([letterPdf])
  expect(
    fixture.rows().map(({ id, rescannedAt }) => ({ id, rescannedAt })),
  ).toEqual([{ id: row.id, rescannedAt: null }])

  expect(
    await sweepTrash(
      database,
      fixture.config.archiveDir,
      new Date('2026-11-22T12:00:00Z'),
      logger,
    ),
  ).toBe(1)
  // The scan is retried after the retry delay of the test clock.
  await fixture.elapse()
  await fixture.elapse()
  await vi.waitFor(async () => {
    expect(await handedOverScans(fixture.config.scanDir)).toEqual([])
    expect(
      fixture
        .rows()
        .map(({ ocrStatus, deletedAt }) => ({ ocrStatus, deletedAt })),
    ).toEqual([{ ocrStatus: 'complete', deletedAt: null }])
  }, waitFor)
  expect(fixture.rows()[0]!.id).toBeGreaterThan(row.id)
})
