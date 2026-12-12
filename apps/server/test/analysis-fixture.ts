import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { eq } from 'drizzle-orm'
import { onTestFinished } from 'vitest'
import type { AiProvider } from '@postfuchs/shared'
import {
  createAnalysisWorker,
  createExtractor,
  defaultModels,
} from '../src/analysis/index.js'
import { Secret, loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { documents, payments } from '../src/db/schema.js'
import { fakeAnthropic } from './fake-anthropic.js'
import { tempEnvironment } from './fixtures.js'
import { createTextPdf } from './letters/pdf.js'

export const dummyKey = 'test-key-not-real'

export function analysisFixture({
  provider = 'anthropic',
  ...overrides
}: Partial<
  Pick<
    Parameters<typeof createAnalysisWorker>[0],
    'readPdf' | 'pollIntervalMs' | 'getExtractor'
  >
> & { provider?: AiProvider } = {}) {
  const config = loadConfig(tempEnvironment())
  const { db, sqlite } = openDatabase(config.dataDir)
  const fake = fakeAnthropic()
  const extractor = createExtractor(provider, {
    apiKey: new Secret(dummyKey),
    model: defaultModels[provider],
    fetch: fake.fetch,
  })
  const logs: unknown[][] = []
  let currentTime = '2026-11-21T10:00:00.000Z'
  const now = () => new Date(currentTime)
  let sequence = 0
  const worker = createAnalysisWorker({
    db,
    config,
    getExtractor: () => extractor,
    logger: {
      info: (...args) => {
        logs.push(args)
      },
    },
    now,
    ...overrides,
  })

  onTestFinished(async () => {
    await worker.stop()
    sqlite.close()
  })

  function seed(
    letter: { lines: string[] },
    overrides: Partial<typeof documents.$inferInsert> = {},
  ) {
    sequence += 1
    const pdf = Buffer.concat([
      createTextPdf(letter.lines),
      Buffer.from(`\n% Testbrief ${sequence}\n`),
    ])
    const ocrPdf = Buffer.concat([
      pdf,
      Buffer.from('\n% Durchsuchbare Fassung\n'),
    ])
    const ocrSha256 = createHash('sha256').update(ocrPdf).digest('hex')
    const sha256 =
      overrides.sha256 ?? createHash('sha256').update(pdf).digest('hex')
    const ocrPath = `2026/11/${sha256}/durchsuchbar.pdf`
    const { id } = db
      .insert(documents)
      .values({
        sha256,
        source: 'scan',
        originalFileName: 'test.pdf',
        originalPath: `2026/11/${sha256}/original.pdf`,
        ...(overrides.originalPath === undefined ? { ocrPath, ocrSha256 } : {}),
        receivedAt: '2026-11-21T09:00:00.000Z',
        ocrStatus: 'complete',
        ...overrides,
      })
      .returning({ id: documents.id })
      .get()
    const row = db.select().from(documents).where(eq(documents.id, id)).get()!
    if (overrides.originalPath === undefined) {
      const path = join(config.archiveDir, row.originalPath)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, pdf)
      if (overrides.ocrPath === undefined && row.ocrPath === ocrPath)
        writeFileSync(join(config.archiveDir, ocrPath), ocrPdf)
    }
    return row
  }

  return {
    db,
    sqlite,
    fake,
    extractor,
    config,
    logs,
    worker,
    seed,
    now,
    setTime: (iso: string) => {
      currentTime = iso
    },
    getDocument: (id: number) =>
      db.select().from(documents).where(eq(documents.id, id)).get(),
    /** The analysis revision a page loaded right now would show (#293). */
    shown: (id: number) =>
      db
        .select({ revision: documents.analysisRevision })
        .from(documents)
        .where(eq(documents.id, id))
        .get()!.revision,
    getPayment: (documentId: number) =>
      db
        .select()
        .from(payments)
        .where(eq(payments.documentId, documentId))
        .get(),
  }
}
