import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import Fastify from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { documents } from '../src/db/schema.js'
import { ProcessingError } from '../src/ingestion/errors.js'
import { Processor } from '../src/ingestion/processor.js'
import type { PdfTools } from '../src/ingestion/tools.js'
import { ingestionFixture, sha256 } from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

const hooks = vi.hoisted(() => ({
  synced: undefined as ((path: string) => void) | undefined,
  renamed: undefined as ((destination: string) => void) | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      const file = await fs.open(...args)
      const sync = file.sync.bind(file)
      file.sync = async () => {
        await sync()
        hooks.synced?.(String(args[0]))
      }
      return file
    },
    rename: async (...args: Parameters<typeof fs.rename>) => {
      await fs.rename(...args)
      hooks.renamed?.(String(args[1]))
    },
  }
})

const tools: PdfTools = {
  pageCount: async () => 1,
  recognize: (input, output) => copyFile(input, output),
  extractText: async () => 'Erfundener Brieftext',
  renderThumbnails: (_pdf, prefix) =>
    writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Erfunden')),
  imagesToPdf: async () => {
    throw new Error('Unexpected photo')
  },
}

async function queuedLetter() {
  const logger = Fastify().log
  const fixture = ingestionFixture(logger)
  const { archiveDir } = fixture.config
  const input = textPdf(['Erfundener Brief'])
  const hash = sha256(input)
  const originalPath = `2026/11/${hash}/original.pdf`
  const original = join(archiveDir, originalPath)
  const folder = dirname(original)
  const staging = join(archiveDir, '.staging')
  await mkdir(folder, { recursive: true })
  await mkdir(staging)
  await writeFile(original, input)
  fixture.db
    .insert(documents)
    .values({
      sha256: hash,
      originalPath,
      originalFileName: 'brief.pdf',
      source: 'scan',
    })
    .run()
  return { ...fixture, logger, folder, staging }
}

it('syncs OCR files and directories before committing complete', async () => {
  const fixture = await queuedLetter()
  const { db, logger, folder, staging } = fixture
  const events: string[] = []
  const states: (string | undefined)[] = []
  function record(event: string) {
    events.push(event)
    states.push(fixture.rows()[0]?.ocrStatus)
  }
  hooks.synced = (path) => {
    if (path === folder) record('sync letter folder')
    else record(`sync ${relative(staging, path).split('/').slice(1).join('/')}`)
  }
  hooks.renamed = (destination) => {
    if (dirname(destination) === folder)
      record(`publish ${basename(destination)}`)
  }
  onTestFinished(() => {
    hooks.synced = undefined
    hooks.renamed = undefined
  })
  const processor = new Processor(
    db,
    fixture.config.archiveDir,
    {
      ...tools,
      pageCount: async () => 2,
      renderThumbnails: async (pdf, prefix, signal) => {
        await tools.renderThumbnails(pdf, prefix, signal)
        await writeFile(`${prefix}-2.jpg`, fakeJpeg(160, 240, 'Zweite Seite'))
      },
    },
    logger,
    0,
    60_000,
  )

  await processor.processNext(staging, new AbortController().signal)

  expect(fixture.rows()[0]?.ocrStatus).toBe('complete')
  expect(events.slice(0, 2).sort()).toEqual([
    'sync seiten/seite-1.jpg',
    'sync seiten/seite-2.jpg',
  ])
  expect(events.slice(2)).toEqual([
    'sync seiten',
    'sync durchsuchbar.pdf',
    'publish seiten',
    'publish durchsuchbar.pdf',
    'sync letter folder',
  ])
  expect(states).toEqual(Array<string>(7).fill('running'))
})

it('requeues only its own stuck OCR after a SQLite write failure without restarting', async () => {
  const fixture = await queuedLetter()
  const { db, logger, staging } = fixture
  const sqlite = db.$client
  const warn = vi.spyOn(logger, 'warn')
  onTestFinished(() => warn.mockRestore())
  db.insert(documents)
    .values({
      sha256: 'b'.repeat(64),
      originalPath: `2026/11/${'b'.repeat(64)}/original.pdf`,
      originalFileName: 'anderer-brief.pdf',
      source: 'scan',
      ocrStatus: 'running',
    })
    .run()
  let attempts = 0
  let now = 0
  const processor = new Processor(
    db,
    fixture.config.archiveDir,
    {
      ...tools,
      renderThumbnails: async (pdf, prefix, signal) => {
        await tools.renderThumbnails(pdf, prefix, signal)
        if (++attempts === 1) sqlite.pragma('query_only = ON')
      },
    },
    logger,
    0,
    60_000,
    undefined,
    () => now,
  )
  const signal = new AbortController().signal
  const states = () => fixture.rows().map(({ ocrStatus }) => ocrStatus)
  try {
    await processor.processNext(staging, signal)
    expect(states()).toEqual(['running', 'running'])
    expect(warn.mock.calls).toEqual([
      [{ documentId: 1, code: 'SQLITE_READONLY' }],
      [{ documentId: 1, state: 'error', code: 'SQLITE_READONLY' }],
    ])
    await processor.processNext(staging, signal)
    expect(states()).toEqual(['running', 'running'])
    expect(warn).toHaveBeenLastCalledWith({
      documentId: 1,
      code: 'SQLITE_READONLY',
    })
  } finally {
    sqlite.pragma('query_only = OFF')
  }

  await processor.processNext(staging, signal)
  expect(states()).toEqual(['pending', 'running'])
  now = 60_000
  await processor.processNext(staging, signal)
  expect(states()).toEqual(['complete', 'running'])
  expect(attempts).toBe(2)
})

it('writes the final error later when saving it failed, instead of trying again', async () => {
  const fixture = await queuedLetter()
  const { db, logger, staging } = fixture
  const sqlite = db.$client
  const processor = new Processor(
    db,
    fixture.config.archiveDir,
    {
      ...tools,
      // The letter's own fault, final at once; the database refuses the
      // write of that result.
      pageCount: async () => {
        sqlite.pragma('query_only = ON')
        throw new ProcessingError('BROKEN_PDF')
      },
    },
    logger,
    0,
    60_000,
  )
  const signal = new AbortController().signal
  try {
    await processor.processNext(staging, signal)
    expect(fixture.rows()[0]?.ocrStatus).toBe('running')
  } finally {
    sqlite.pragma('query_only = OFF')
  }

  await processor.processNext(staging, signal)
  expect(fixture.rows()[0]).toMatchObject({
    ocrStatus: 'error',
    processingError: 'Das PDF ist beschädigt und kann nicht gelesen werden.',
  })
})

it('lets a letter wait again when its missing original is back before the deferred error is saved', async () => {
  const fixture = await queuedLetter()
  const { db, logger, staging, folder } = fixture
  const sqlite = db.$client
  const original = join(folder, 'original.pdf')
  const content = await readFile(original)
  await rm(original)
  // The database refuses to save the error for the missing original.
  sqlite.exec(`CREATE TRIGGER refuse_error BEFORE UPDATE OF ocr_status ON document
    WHEN NEW.ocr_status = 'error' BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  const processor = new Processor(
    db,
    fixture.config.archiveDir,
    tools,
    logger,
    0,
    60_000,
  )
  const signal = new AbortController().signal
  await processor.processNext(staging, signal)
  expect(fixture.rows()[0]?.ocrStatus).toBe('running')

  sqlite.exec('DROP TRIGGER refuse_error')
  await writeFile(original, content)
  // Waiting again, it is taken in the same pass.
  await processor.processNext(staging, signal)
  expect(fixture.rows()[0]?.ocrStatus).toBe('complete')
})
