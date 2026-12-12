import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import Fastify from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { Processor } from '../src/ingestion/processor.js'
import { tempEnvironment } from './fixtures.js'

it('reads only the next OCR candidate when a backlog is ready', async () => {
  const config = loadConfig(tempEnvironment())
  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  const staging = join(config.archiveDir, 'staging')
  await mkdir(staging, { recursive: true })
  sqlite.exec(`
    WITH RECURSIVE ids(id) AS (VALUES (1) UNION ALL SELECT id+1 FROM ids WHERE id<128)
    INSERT INTO document (id, sha256, source, original_file_name, original_path)
    SELECT id, printf('%064x', id), 'scan', 'brief.pdf', 'missing.pdf' FROM ids;
  `)
  const processor = new Processor(
    db,
    config.archiveDir,
    {
      pageCount: vi.fn(),
      recognize: vi.fn(),
      extractText: vi.fn(),
      renderThumbnails: vi.fn(),
      imagesToPdf: vi.fn(),
    },
    Fastify().log,
    0,
    60_000,
  )
  let candidateRows = 0
  const prepare = sqlite.prepare.bind(sqlite)
  const spy = vi.spyOn(sqlite, 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql)
    if (sql.startsWith('select "id", "original_path", "sha256"')) {
      const all = statement.all.bind(statement)
      const get = statement.get.bind(statement)
      vi.spyOn(statement, 'all').mockImplementation((...args) => {
        const rows = all(...args)
        candidateRows += rows.length
        return rows
      })
      vi.spyOn(statement, 'get').mockImplementation((...args) => {
        const row = get(...args)
        if (row !== undefined) candidateRows++
        return row
      })
    }
    return statement
  })
  onTestFinished(() => spy.mockRestore())
  const { signal } = new AbortController()

  for (let pass = 0; pass < 3; pass++)
    expect(await processor.processNext(staging, signal)).toBe(true)

  expect(
    sqlite
      .prepare("SELECT id FROM document WHERE ocr_status = 'error' ORDER BY id")
      .pluck()
      .all(),
  ).toEqual([1, 2, 3])
  expect(candidateRows).toBeGreaterThan(0)
  expect(candidateRows).toBeLessThanOrEqual(3)
})
