import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import type { PdfTools } from '../src/ingestion/tools.js'
import { ingestionStatus } from '../src/ingestion/status.js'
import {
  averageGrowth,
  createStorage,
  measureArchive,
} from '../src/storage/space.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'
import {
  handedOverScans,
  ingestionFixture,
  sha256,
  waitLimit,
} from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

const gib = 1024 * 1024 * 1024
const mib = 1024 * 1024
const waitFor = { interval: 10, timeout: waitLimit }

describe('growth per month', () => {
  it('averages the complete months since the first letter, at most six', () => {
    // Now is in November 2026: complete months are October and earlier.
    const now = new Date('2026-11-15T12:00:00Z')
    expect(
      averageGrowth(
        [
          { month: '2026-08', bytes: 300 },
          // September had no letters and counts as 0.
          { month: '2026-10', bytes: 600 },
          { month: '2026-11', bytes: 9_999 },
        ],
        now,
      ),
    ).toBe(300)
    expect(
      averageGrowth(
        [
          { month: '2025-01', bytes: 7_000 },
          { month: '2026-05', bytes: 600 },
          { month: '2026-06', bytes: 600 },
          { month: '2026-07', bytes: 600 },
          { month: '2026-08', bytes: 600 },
          { month: '2026-09', bytes: 600 },
          { month: '2026-10', bytes: 600 },
        ],
        now,
      ),
    ).toBe(600)
    // The first month (September, started mid-month) does not count.
    expect(
      averageGrowth(
        [
          { month: '2026-09', bytes: 900 },
          { month: '2026-10', bytes: 300 },
        ],
        now,
      ),
    ).toBe(300)
    // Only the current month so far: no complete month yet.
    expect(averageGrowth([{ month: '2026-11', bytes: 5 }], now)).toBeNull()
    expect(averageGrowth([], now)).toBeNull()
  })

  it('reads sizes per month from the archive without following links', async () => {
    const archiveDir = tempEnvironment().POSTFUCHS_ARCHIVE_DIR
    await mkdir(join(archiveDir, '2026/10/aaa/seiten'), { recursive: true })
    await mkdir(join(archiveDir, '2026/11/bbb'), { recursive: true })
    await mkdir(join(archiveDir, '.staging'), { recursive: true })
    await writeFile(
      join(archiveDir, '2026/10/aaa/original.pdf'),
      'x'.repeat(1000),
    )
    await writeFile(
      join(archiveDir, '2026/10/aaa/seiten/seite-001.jpg'),
      'y'.repeat(234),
    )
    await writeFile(
      join(archiveDir, '2026/11/bbb/original.pdf'),
      'z'.repeat(50),
    )
    // Work in progress, large preview images and links count for nothing.
    const cached = join(
      archiveDir,
      '.vorschau',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    )
    await mkdir(cached, { recursive: true })
    await writeFile(join(cached, 'seite-001.jpg'), 'q'.repeat(4000))
    await writeFile(join(archiveDir, '.staging/arbeit.tmp'), 'w'.repeat(5000))
    await symlink(
      join(archiveDir, '.staging/arbeit.tmp'),
      join(archiveDir, '2026/11/bbb/link.pdf'),
    )
    expect(await measureArchive(archiveDir)).toEqual([
      { month: '2026-10', bytes: 1234 },
      { month: '2026-11', bytes: 50 },
    ])
  })
})

/** PostFuchs with ingestion off and a drive stub: free bytes per folder role. */
async function storageApp(free: {
  archiv: number
  daten: number
  eingang: number
}) {
  const environment = tempEnvironment()
  const config = loadConfig(environment)
  const roleOf = (directory: string) =>
    directory === config.archiveDir
      ? 'archiv'
      : directory === config.dataDir
        ? 'daten'
        : 'eingang'
  const app = buildApp(
    config,
    { enabled: false },
    {
      analysis: { start: false },
      now: () => new Date('2026-11-15T12:00:00Z'),
      storage: {
        // Archive and data folder share one drive, the scan folders another.
        measure: async (directory) => {
          const role = roleOf(directory)
          return {
            freeBytes: free[role],
            totalBytes: 100 * gib,
            device: role === 'eingang' ? 'platte-2' : 'platte-1',
          }
        },
      },
    },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const api = apiClient(app)
  await api.signUp('anna', 'erfundenes-Passwort-1')
  return { app, api, config, free }
}

describe('GET /api/storage', () => {
  it('needs a session', async () => {
    const { app } = await storageApp({
      archiv: 10 * gib,
      daten: 10 * gib,
      eingang: 10 * gib,
    })
    const response = await app.inject({ method: 'GET', url: '/api/storage' })
    expect(response.statusCode).toBe(401)
  })

  it('reports each drive once with its level, and the archive per month', async () => {
    const context = await storageApp({
      archiv: 4 * gib,
      daten: 4 * gib,
      eingang: 20 * gib,
    })
    await mkdir(join(context.config.archiveDir, '2026/10/aaa'), {
      recursive: true,
    })
    await writeFile(
      join(context.config.archiveDir, '2026/10/aaa/original.pdf'),
      Buffer.alloc(3 * mib),
    )
    // The archive is measured in the background; the first answers say
    // "not yet measured".
    const first = await context.api.send('GET', '/api/storage')
    expect(first.statusCode).toBe(200)
    let body: Record<string, unknown> = {}
    await vi.waitFor(
      async () => {
        const response = await context.api.send('GET', '/api/storage')
        body = response.json<Record<string, unknown>>()
        expect(body.measuredAt).not.toBeNull()
      },
      { interval: 10, timeout: waitLimit },
    )
    expect(body).toMatchObject({
      level: 'warning',
      volumes: [
        {
          roles: ['archiv', 'daten'],
          freeBytes: 4 * gib,
          totalBytes: 100 * gib,
          level: 'warning',
        },
        {
          roles: ['eingang', 'eingang-privat'],
          freeBytes: 20 * gib,
          totalBytes: 100 * gib,
          level: 'ok',
        },
      ],
      archiveBytes: 3 * mib,
      archiveMeasureFailed: false,
      months: [{ month: '2026-10', bytes: 3 * mib }],
      // October is the first month with letters, so only part of a month:
      // no complete month yet.
      averageMonthlyBytes: null,
      warnBytes: 5_000_000_000,
      reserveBytes: 1_000_000_000,
    })
    expect(body.databaseBytes).toBeGreaterThan(0)
  })

  it('is full below one gigabyte', async () => {
    const context = await storageApp({
      archiv: 20 * gib,
      daten: 20 * gib,
      eingang: 0.5 * gib,
    })
    const response = await context.api.send('GET', '/api/storage')
    expect(response.json()).toMatchObject({ level: 'full' })
  })
})

describe('uploads with little room', () => {
  const pdfHeaders = { 'content-type': 'application/pdf' }

  it('refuses a letter while the archive drive is below its reserve, and takes it again once there is room', async () => {
    const context = await storageApp({
      archiv: 0.9 * gib,
      daten: 0.9 * gib,
      eingang: 50 * gib,
    })
    const refused = await context.api.send(
      'POST',
      '/api/uploads',
      textPdf(['Platte voll']),
      undefined,
      pdfHeaders,
    )
    expect(refused.statusCode).toBe(507)
    expect(refused.json<{ message: string }>().message).toContain(
      'kaum noch Platz',
    )
    expect(refused.json().code).toBe('storage-full')
    expect(await readdir(context.config.scanDir)).not.toContainEqual(
      expect.stringMatching(/\.pdf$/u),
    )

    context.free.archiv = 2 * gib
    context.free.daten = 2 * gib
    const accepted = await context.api.send(
      'POST',
      '/api/uploads',
      textPdf(['Wieder Platz']),
      undefined,
      pdfHeaders,
    )
    expect(accepted.statusCode).toBe(202)
  })

  it('refuses photos while the scan folder drive is below its reserve', async () => {
    const context = await storageApp({
      archiv: 50 * gib,
      daten: 50 * gib,
      eingang: 0.2 * gib,
    })
    const refused = await context.api.send(
      'POST',
      '/api/uploads/fotos',
      Buffer.alloc(1024),
      undefined,
      { 'content-type': 'application/x-tar' },
    )
    expect(refused.statusCode).toBe(507)
  })
})

describe('filing with little room', () => {
  const tools: PdfTools = {
    pageCount: async () => 1,
    recognize: async (original, output) =>
      writeFile(output, await readFile(original)),
    extractText: async () => 'Erfundener Text',
    imagesToPdf: async () => {
      throw new Error('Hier werden keine Fotos erwartet.')
    },
    renderThumbnails: async (_pdf, prefix) =>
      writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
  }
  const seen = '2026-11-22T08:15:00.000Z'

  it('waits when the archive reserve leaves no room for the file, then files it with room for one copy', async () => {
    const fixture = ingestionFixture()
    const { config } = fixture
    const content = Buffer.alloc(4_096, ' ')
    textPdf(['Erfundener Brief zur Platzprobe']).copy(content)
    content.write('%%EOF\n', 4_090)
    const fileName = 'Platzprobe.pdf'
    await writeFile(join(config.scanDir, fileName), content)
    let archiveFree = 1_000_000_001
    const storage = createStorage(config, {
      measure: async (directory) => ({
        freeBytes:
          directory === config.archiveDir ? archiveFree : 10_000_000_000,
        totalBytes: 20_000_000_000,
        device: directory,
      }),
    })
    const ingestion = fixture.start({
      tools,
      clock: fixture.clock,
      now: () => new Date(seen),
      retryDelayMs: 0,
      roomForFiling: storage.roomForFiling,
    })
    await fixture.elapse()
    await fixture.fullPass()
    expect(fixture.rows()).toEqual([])
    expect(await handedOverScans(config.scanDir)).toEqual([content])
    expect(ingestionStatus(fixture.db, ingestion).problems).toMatchObject([
      { kind: 'archive-no-room', fileName },
    ])

    archiveFree = 1_000_004_096
    await fixture.elapse()
    await vi.waitFor(
      () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'complete' }]),
      waitFor,
    )
    const [letter] = fixture.rows()
    expect(
      await readFile(join(config.archiveDir, letter!.originalPath)),
    ).toEqual(content)
    expect(await handedOverScans(config.scanDir)).toEqual([])
    expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([])
  })

  it('marks a scan as private when there is room above the reserve for only one copy', async () => {
    const fixture = ingestionFixture()
    const { config } = fixture
    const content = textPdf(['Erfundener Brief aus beiden Scan-Ordnern'])
    const original = join(
      config.archiveDir,
      '2026/11',
      sha256(content),
      'original.pdf',
    )
    await writeFile(join(config.scanDir, 'Brief.pdf'), content)
    await writeFile(join(config.scanPrivateDir, 'Private Kopie.pdf'), content)
    const storage = createStorage(config, {
      measure: async (directory) => ({
        freeBytes:
          directory === config.archiveDir
            ? 1_000_000_000 + (existsSync(original) ? 0 : content.length)
            : 10_000_000_000,
        totalBytes: 20_000_000_000,
        device: directory,
      }),
    })
    const ingestion = fixture.start({
      tools,
      clock: fixture.clock,
      now: () => new Date(seen),
      roomForFiling: storage.roomForFiling,
    })
    await fixture.elapse()
    await fixture.fullPass()

    expect(fixture.rows()).toMatchObject([
      {
        source: 'privat',
        analysisStatus: 'skipped',
        originalFileName: 'Brief.pdf',
      },
    ])
    expect(await handedOverScans(config.scanPrivateDir)).toEqual([])
    expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([])
  })

  it('leaves a scan in the handover folder while the archive is below its reserve, then files it', async () => {
    const fixture = ingestionFixture()
    let room = false
    const ingestion = fixture.start({
      tools,
      clock: fixture.clock,
      now: () => new Date(seen),
      retryDelayMs: 0,
      roomForFiling: async () => room,
    })
    await fixture.fullPass()
    await writeFile(
      join(fixture.config.scanDir, 'Platte voll.pdf'),
      textPdf(['Erfundener Brief']),
    )
    await fixture.elapse()
    await fixture.elapse()
    await fixture.fullPass()
    expect(fixture.rows()).toEqual([])
    expect(await readdir(fixture.config.archiveDir)).toEqual(['.staging'])
    expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([
      {
        kind: 'archive-no-room',
        folder: 'scan',
        fileName: 'Platte voll.pdf',
        since: seen,
        count: null,
      },
    ])

    room = true
    await fixture.elapse()
    await vi.waitFor(
      () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'complete' }]),
      waitFor,
    )
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([])
  })
})
