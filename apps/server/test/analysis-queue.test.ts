import { createHash } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'
import {
  createAnalysisWorker,
  createAnthropicExtractor,
  reanalyzeByClick,
  requestReanalysis,
} from '../src/analysis/index.js'
import { documentAnalysisCost } from '../src/analysis/costs.js'
import { analysisHold } from '../src/analysis/hold.js'
import { runCost } from '../src/analysis/prices.js'
import { markPrivate } from '../src/analysis/release.js'
import { Secret } from '../src/config.js'
import { readDocumentPdf } from '../src/analysis/read-pdf.js'
import { retryDocument } from '../src/documents/queries.js'
import { reprocessDocument } from '../src/ingestion/processor.js'
import {
  analysisRuns,
  cases,
  documents,
  payments,
  senders,
} from '../src/db/schema.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import {
  apiError,
  fakeAnthropic,
  message,
  networkError,
} from './fake-anthropic.js'
import { folderData } from './folders-fixture.js'
import { letters } from './letters/letters.js'
import { createTextPdf } from './letters/pdf.js'

it('stores whether the reported usage is partial', async () => {
  const f = analysisFixture()
  f.seed(letters.rechnung)
  f.seed(letters.info)
  f.fake.replies.push(
    message(null, { stopReason: 'refusal', content: [] }),
    apiError(500, 'api_error'),
  )

  expect(await f.worker.runOnce()).toBe(2)
  expect(
    f.sqlite
      .prepare('SELECT usage_partial FROM analysis_run ORDER BY id')
      .pluck()
      .all(),
  ).toEqual([1, 1])
})

it('leaves private PDF, status and audit untouched while processing a scanned letter', async () => {
  const f = analysisFixture()
  const privateDoc = f.seed(letters.rechnung, { source: 'privat' })
  const before = f.getDocument(privateDoc.id)
  expect(before?.analysisStatus).toBe('skipped')
  expect(await f.worker.runOnce()).toBe(0)
  await f.worker.analyzeDocument(privateDoc.id)
  expect(requestReanalysis(f.db, privateDoc.id)).toBe(false)
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(privateDoc.id)).toEqual(before)
  expect(f.db.select().from(analysisRuns).all()).toEqual([])

  const publicDoc = f.seed(letters.info)
  f.fake.replies.push(message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(publicDoc.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(privateDoc.id)).toEqual(before)
  expect(f.db.select().from(analysisRuns).all()).toMatchObject([
    { documentId: publicDoc.id, outcome: 'complete' },
  ])
})

it('direct analysis rejects an unknown source before opening the PDF', async () => {
  const reader = vi.fn(readDocumentPdf)
  const f = analysisFixture({ readPdf: reader })
  const doc = f.seed(letters.rechnung)
  f.sqlite
    .prepare('UPDATE document SET source = ? WHERE id = ?')
    .run('unbekannt', doc.id)

  await f.worker.analyzeDocument(doc.id)

  expect(reader).not.toHaveBeenCalled()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('pending')
  expect(f.db.select().from(analysisRuns).all()).toEqual([])
})

it('queue discovery only counts due documents whose source is scan', async () => {
  const f = analysisFixture()
  const unsupported = f.seed(letters.rechnung)
  f.sqlite
    .prepare('UPDATE document SET source = ? WHERE id = ?')
    .run('unbekannt', unsupported.id)
  const scanned = f.seed(letters.info)
  f.fake.replies.push(message(letters.info.expected))

  expect(await f.worker.runOnce()).toBe(1)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(unsupported.id)?.analysisStatus).toBe('pending')
  expect(f.getDocument(scanned.id)?.analysisStatus).toBe('complete')
})

it('checks the source again after reading and never sends a newly private PDF', async () => {
  const readPdf = vi.fn<typeof readDocumentPdf>(async (config, document) => {
    const pdf = await readDocumentPdf(config, document)
    f.db
      .update(documents)
      .set({ source: 'privat', analysisStatus: 'skipped' })
      .where(eq(documents.id, documentId))
      .run()
    return pdf
  })
  const f = analysisFixture({ readPdf })
  const documentId = f.seed(letters.rechnung).id
  f.fake.replies.push(message(letters.rechnung.expected))

  expect(await f.worker.runOnce()).toBe(1)
  expect(readPdf).toHaveBeenCalledOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(documentId)).toMatchObject({
    source: 'privat',
    analysisStatus: 'skipped',
    summary: null,
  })
  expect(f.db.select().from(analysisRuns).all()).toEqual([])
})

it('refuses a reanalysis while the letter waits or is being analysed', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  expect(requestReanalysis(f.db, doc.id)).toBe(false)
  let duringRequest: boolean | undefined
  f.fake.replies.push(async () => {
    duringRequest = requestReanalysis(f.db, doc.id)
    return message(letters.rechnung.expected)()
  })

  expect(await f.worker.runOnce()).toBe(1)
  expect(duringRequest).toBe(false)
  // The answer in flight is applied, and nothing is queued a second time.
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'complete',
    summary:
      'Die Stadtwerke bitten um Überweisung von 123,45 EUR bis zum 15. Oktober 2026.',
  })
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)

  expect(requestReanalysis(f.db, doc.id)).toBe(true)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('pending')
})

it.each(['complete', 'error'])(
  'never queues a letter from "privat" again, even with status %s',
  (status) => {
    const f = analysisFixture()
    const doc = f.seed(letters.rechnung)
    // Without the database's own guard, so this check stands on its own.
    f.sqlite.exec(`DROP TRIGGER document_private_skip_analysis;
      DROP TRIGGER document_private_no_analysis;`)
    f.sqlite
      .prepare(
        "UPDATE document SET source = 'privat', analysis_status = ? WHERE id = ?",
      )
      .run(status, doc.id)
    expect(requestReanalysis(f.db, doc.id)).toBe(false)
    expect(f.getDocument(doc.id)).toMatchObject({
      source: 'privat',
      analysisStatus: status,
    })
  },
)

it('reanalyses only letters with recognised text', () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  f.db
    .update(documents)
    .set({ ocrStatus: 'pending', analysisStatus: 'complete' })
    .where(eq(documents.id, doc.id))
    .run()
  expect(requestReanalysis(f.db, doc.id)).toBe(false)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
})

it.each(['privat', 'pending'])(
  'discards a result for a document changed during the request (%s), but records usage',
  async (state) => {
    const f = analysisFixture()
    const doc = f.seed(letters.rechnung)
    const folders = folderData(f)
    folders.hand(doc.id, folders.folder('Haus'))
    folders.folder('Garten')
    let afterRescan: ReturnType<typeof f.getDocument>
    f.fake.replies.push(async () => {
      if (state === 'privat') {
        markPrivate(f.db, doc.id, f.now(), 'rescan')
        afterRescan = f.getDocument(doc.id)
      } else {
        // Text recognition starts again during the request.
        f.db
          .update(documents)
          .set({ ocrStatus: 'pending' })
          .where(eq(documents.id, doc.id))
          .run()
      }
      return message({ ...letters.rechnung.expected, folder: 'Garten' })()
    })

    expect(await f.worker.runOnce()).toBe(1)
    if (state === 'privat') {
      expect(afterRescan).toMatchObject({
        analysisSentAt: '2026-11-21T10:00:00.000Z',
        analysisReleasedAt: null,
        analysisNextAttemptAt: null,
        analysisRevision: 1,
      })
      expect(f.getDocument(doc.id)).toEqual(afterRescan)
      expect(await f.worker.runOnce()).toBe(0)
    }
    expect(folders.links()).toEqual([[1, 1, 'user', null, null]])
    expect(f.sqlite.prepare('SELECT * FROM folder_suggestion').all()).toEqual(
      [],
    )
    expect(f.fake.calls).toHaveLength(1)
    expect(f.getDocument(doc.id)).toMatchObject({
      source: state === 'privat' ? 'privat' : 'scan',
      analysisStatus: state === 'privat' ? 'skipped' : 'error',
      senderId: null,
      analyzedAt: null,
      summary: null,
    })
    expect(f.db.select().from(senders).all()).toEqual([])
    expect(f.db.select().from(payments).all()).toEqual([])
    expect(f.db.select().from(cases).all()).toEqual([])
    expect(f.db.select().from(analysisRuns).all()).toMatchObject([
      {
        documentId: doc.id,
        outcome: 'discarded',
        inputTokens: 842,
        outputTokens: 209,
        model: 'claude-opus-5-5',
      },
    ])
  },
)

it.each([
  {
    name: '429',
    stopsPass: true,
    reply: apiError(429, 'rate_limit_error'),
    code: 'rate_limit',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: '500',
    stopsPass: true,
    terminal: true,
    holds: true,
    reply: apiError(500, 'api_error'),
    code: 'receipt_unknown',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: '401',
    stopsPass: true,
    reply: apiError(401, 'authentication_error'),
    code: 'auth',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: '403',
    stopsPass: true,
    reply: apiError(403, 'permission_error'),
    code: 'auth',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: '402',
    stopsPass: true,
    // An exhausted balance holds the analysis (#64): the next letter waits
    // until the failed one goes through on its retry.
    holds: true,
    reply: apiError(402, 'billing_error'),
    code: 'billing',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: '400',
    reply: apiError(400, 'invalid_request_error'),
    code: 'bad_request',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: '413',
    reply: apiError(413, 'request_too_large'),
    code: 'bad_request',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: '422',
    reply: apiError(422, 'invalid_request_error'),
    code: 'bad_request',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: '529',
    stopsPass: true,
    reply: apiError(529, 'overloaded_error'),
    code: 'overloaded',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: 'network',
    stopsPass: true,
    terminal: true,
    holds: true,
    reply: networkError,
    code: 'receipt_unknown',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: 'timeout',
    stopsPass: true,
    terminal: true,
    holds: true,
    reply: () => {
      throw new DOMException('fetch timed out', 'TimeoutError')
    },
    code: 'receipt_unknown',
    stopReason: null,
    inputTokens: null,
    outputTokens: null,
  },
  {
    name: 'refusal',
    terminal: true,
    reply: message(null, { stopReason: 'refusal', content: [] }),
    code: 'refusal',
    stopReason: 'refusal',
    inputTokens: 842,
    outputTokens: 209,
  },
  {
    name: 'max_tokens',
    terminal: true,
    reply: message(letters.rechnung.expected, { stopReason: 'max_tokens' }),
    code: 'max_tokens',
    stopReason: 'max_tokens',
    inputTokens: 842,
    outputTokens: 209,
  },
  {
    name: 'invalid JSON',
    terminal: true,
    reply: message(null, { content: [{ type: 'text', text: 'Kein JSON' }] }),
    code: 'invalid_output',
    stopReason: 'end_turn',
    inputTokens: 842,
    outputTokens: 209,
  },
  {
    name: 'wrong schema',
    terminal: true,
    reply: message({
      ...letters.rechnung.expected,
      tasks: [],
      uncertain_fields: ['case'],
    }),
    code: 'invalid_output',
    stopReason: 'end_turn',
    inputTokens: 842,
    outputTokens: 209,
  },
  {
    name: 'no text',
    terminal: true,
    reply: message(null, {
      content: [{ type: 'thinking', thinking: 'Nur interner Text' }],
    }),
    code: 'invalid_output',
    stopReason: 'end_turn',
    inputTokens: 842,
    outputTokens: 209,
  },
  {
    name: 'malformed content',
    terminal: true,
    reply: message(null, { content: [null] }),
    code: 'invalid_output',
    stopReason: 'end_turn',
    inputTokens: 842,
    outputTokens: 209,
  },
])('handles $name and records the billed usage', async (testCase) => {
  const { reply, code, stopReason, inputTokens, outputTokens } = testCase
  const stopsPass = 'stopsPass' in testCase
  const holds = 'holds' in testCase
  const terminal = 'terminal' in testCase
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  const next = f.seed(letters.info)
  f.fake.replies.push(reply, message(letters.info.expected))

  // An outage that hits every letter ends the pass; other errors do not
  // block the next letter.
  expect(await f.worker.runOnce()).toBe(stopsPass ? 1 : 2)
  expect(f.getDocument(next.id)?.analysisStatus).toBe(
    stopsPass ? 'pending' : 'complete',
  )
  expect(f.getDocument(invoice.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: code,
    analysisAttempts: 1,
    analysisNextAttemptAt: terminal ? null : '2026-11-21T10:01:00.000Z',
  })
  expect(
    f.db
      .select()
      .from(analysisRuns)
      .where(eq(analysisRuns.documentId, invoice.id))
      .all(),
  ).toMatchObject([
    {
      outcome: 'error',
      errorCode: code,
      stopReason,
      inputTokens,
      outputTokens,
    },
  ])
  f.setTime('2026-11-21T10:00:59.999Z')
  expect(await f.worker.runOnce()).toBe(holds ? 0 : stopsPass ? 1 : 0)
  expect(f.getDocument(next.id)?.analysisStatus).toBe(
    holds ? 'pending' : 'complete',
  )

  f.setTime('2026-11-21T10:01:00.000Z')
  if (terminal) {
    expect(await f.worker.runOnce()).toBe(0)
    expect(f.fake.calls).toHaveLength(holds ? 1 : 2)
    // "Neu analysieren" is a click: past the unclear-delivery hold only
    // with it (#297).
    expect(
      reanalyzeByClick(f.db, invoice.id, {
        at: f.now(),
        revision: f.shown(invoice.id),
      }),
    ).toBe('queued')
  }
  if (holds) f.fake.replies.splice(0, f.fake.replies.length)
  f.fake.replies.push(message(letters.rechnung.expected))
  if (holds) f.fake.replies.push(message(letters.info.expected))
  expect(await f.worker.runOnce()).toBe(holds ? 2 : 1)
  expect(f.getDocument(next.id)?.analysisStatus).toBe('complete')
  expect(f.getDocument(invoice.id)).toMatchObject({
    analysisStatus: 'complete',
    analysisAttempts: 0,
    analysisErrorCode: null,
    analysisNextAttemptAt: null,
    analyzedAt: '2026-11-21T10:01:00.000Z',
  })
  expect(
    f.db
      .select()
      .from(analysisRuns)
      .where(eq(analysisRuns.documentId, invoice.id))
      .all(),
  ).toMatchObject([
    { outcome: 'error', errorCode: code },
    {
      outcome: 'complete',
      errorCode: null,
      inputTokens: 842,
      outputTokens: 209,
    },
  ])
  expect(f.fake.calls).toHaveLength(3)
})

it('retries rate-limit rejections daily but retries a refusal only by hand', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  const attemptTimes = [
    '2026-11-21T10:00:00.000Z',
    '2026-11-21T10:01:00.000Z',
    '2026-11-21T10:06:00.000Z',
    '2026-11-21T10:36:00.000Z',
    '2026-11-21T12:36:00.000Z',
    '2026-11-21T18:36:00.000Z',
    '2026-11-22T18:36:00.000Z',
    '2026-11-23T18:36:00.000Z',
    '2026-11-24T18:36:00.000Z',
    '2026-11-25T18:36:00.000Z',
  ]
  for (const [index, time] of attemptTimes.slice(0, -1).entries()) {
    f.setTime(time)
    f.fake.replies.push(apiError(429, 'rate_limit_error'))
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.getDocument(invoice.id)).toMatchObject({
      analysisAttempts: index + 1,
      analysisStatus: 'error',
      analysisErrorCode: 'rate_limit',
      analysisNextAttemptAt: attemptTimes[index + 1],
    })
  }
  f.setTime('2026-11-25T18:36:00.000Z')
  f.fake.replies.push(message(letters.rechnung.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getPayment(invoice.id)?.amountCents).toBe(12345)

  const refused = f.seed(letters.mahnung)
  f.setTime('2026-11-26T10:00:00.000Z')
  f.fake.replies.push(message({}, { stopReason: 'refusal', content: [] }))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(refused.id)).toMatchObject({
    analysisAttempts: 1,
    analysisErrorCode: 'refusal',
    analysisNextAttemptAt: null,
  })
  f.setTime('2026-12-31T10:00:00.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(11)

  expect(requestReanalysis(f.db, refused.id)).toBe(true)
  expect(f.getDocument(refused.id)).toMatchObject({
    analysisStatus: 'pending',
    analysisAttempts: 0,
    analysisErrorCode: null,
    analysisNextAttemptAt: null,
  })
  f.fake.replies.push(message(letters.mahnung.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getPayment(refused.id)?.amountCents).toBe(12845)
})

it('validates archive containment, PDF signature, existence, regular file and size before sending', async () => {
  const f = analysisFixture()
  const archive = f.config.archiveDir
  const outsideDir = `${archive}-extern`
  mkdirSync(outsideDir)
  const outside = join(outsideDir, 'outside.pdf')
  writeFileSync(outside, createTextPdf(letters.rechnung.lines))
  writeFileSync(
    join(archive, '..', 'outside.pdf'),
    createTextPdf(letters.rechnung.lines),
  )
  const own = (name: string) => {
    const sha256 = name.repeat(64)
    const ocrPath = `2026/11/${sha256}/durchsuchbar.pdf`
    mkdirSync(join(archive, '2026', '11', sha256), { recursive: true })
    return { sha256, ocrPath, path: join(archive, ocrPath) }
  }
  const escape = own('a')
  symlinkSync(outside, escape.path)
  const fake = own('b')
  writeFileSync(fake.path, 'Erfundene Datei ohne PDF-Kopf')
  const large = own('c')
  writeFileSync(large.path, '%PDF-1.4')
  truncateSync(large.path, 20_971_521)
  const missing = own('d')
  const directory = own('e')
  mkdirSync(directory.path)
  // Another letter's PDF (e.g. a private one) under a valid archive path.
  const other = own('f')
  writeFileSync(other.path, createTextPdf(letters.rechnung.lines))
  const fallback = `2026/11/${other.sha256}/original.pdf`
  writeFileSync(join(archive, fallback), createTextPdf(letters.rechnung.lines))

  const rows = [
    [{ ocrPath: '../outside.pdf' }, 'file_path_rejected', null],
    [{ ocrPath: outside }, 'file_path_rejected', null],
    [
      { sha256: escape.sha256, ocrPath: escape.ocrPath },
      'file_path_rejected',
      null,
    ],
    [
      { sha256: fake.sha256, ocrPath: fake.ocrPath },
      'file_invalid',
      '2026-11-21T10:01:00.000Z',
    ],
    [
      { sha256: large.sha256, ocrPath: large.ocrPath },
      'file_too_large',
      '2026-11-21T10:01:00.000Z',
    ],
    [
      { sha256: missing.sha256, ocrPath: missing.ocrPath },
      'file_missing',
      '2026-11-21T10:01:00.000Z',
    ],
    [
      { sha256: directory.sha256, ocrPath: directory.ocrPath },
      'file_invalid',
      '2026-11-21T10:01:00.000Z',
    ],
    [{ ocrPath: other.ocrPath }, 'file_path_rejected', null],
    [{ sha256: other.sha256, ocrPath: fallback }, 'file_path_rejected', null],
  ] as const
  const entries = rows.map(([, ...rest]) => rest)
  const docs = rows.map(([paths]) => f.seed(letters.rechnung, paths))
  expect(await f.worker.runOnce()).toBe(9)
  expect(f.fake.calls).toHaveLength(0)
  for (const [index, doc] of docs.entries()) {
    const [errorCode, retryAt] = entries[index]!
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: errorCode,
      analysisAttempts: 1,
      analysisNextAttemptAt: retryAt,
    })
    expect(
      f.db
        .select()
        .from(analysisRuns)
        .where(eq(analysisRuns.documentId, doc.id))
        .all(),
    ).toMatchObject([
      { outcome: 'error', errorCode, inputTokens: null, outputTokens: null },
    ])
  }
})

it('blocks both inboxes even if a changed archive configuration puts them under the archive', async () => {
  const f = analysisFixture()
  const archive = f.config.archiveDir
  const sha256 = 'a'.repeat(64)
  const config = {
    ...f.config,
    scanDir: join(archive, '2026'),
    scanPrivateDir: join(archive, '2025'),
  }
  const pdf = createTextPdf(letters.rechnung.lines)
  for (const year of ['2025', '2026']) {
    mkdirSync(join(archive, year, '11', sha256), { recursive: true })
    writeFileSync(join(archive, year, '11', sha256, 'durchsuchbar.pdf'), pdf)
  }
  for (const year of ['2025', '2026']) {
    const document = {
      sha256,
      originalPath: `${year}/11/${sha256}/original.pdf`,
      ocrPath: `${year}/11/${sha256}/durchsuchbar.pdf`,
      ocrSha256: createHash('sha256').update(pdf).digest('hex'),
    }
    await expect(readDocumentPdf(config, document)).rejects.toMatchObject({
      code: 'file_path_rejected',
    })
    // Control: the same file is read when no inbox lies over it.
    await expect(readDocumentPdf(f.config, document)).resolves.toBeInstanceOf(
      Buffer,
    )
  }
})

it('blocks the "Altbestand" inbox too if a changed configuration puts it under the archive', async () => {
  const f = analysisFixture()
  const archive = f.config.archiveDir
  const sha256 = 'b'.repeat(64)
  const config = { ...f.config, scanLegacyDir: join(archive, '2024') }
  mkdirSync(join(archive, '2024', '11', sha256), { recursive: true })
  const pdf = createTextPdf(letters.rechnung.lines)
  writeFileSync(join(archive, '2024', '11', sha256, 'durchsuchbar.pdf'), pdf)
  const document = {
    sha256,
    originalPath: `2024/11/${sha256}/original.pdf`,
    ocrPath: `2024/11/${sha256}/durchsuchbar.pdf`,
    ocrSha256: createHash('sha256').update(pdf).digest('hex'),
  }
  await expect(readDocumentPdf(config, document)).rejects.toMatchObject({
    code: 'file_path_rejected',
  })
  // Control: the same file is read when no inbox lies over it.
  await expect(readDocumentPdf(f.config, document)).resolves.toBeInstanceOf(
    Buffer,
  )
})

it('logs only fixed metadata for successful, failed and refused requests', async () => {
  const f = analysisFixture()
  f.seed(letters.rechnung)
  const refused = f.seed(letters.rechnung)
  f.fake.replies.push(
    message(letters.rechnung.expected),
    apiError(500, 'api_error'),
    message(null, {
      stopReason: 'refusal',
      content: [
        {
          type: 'text',
          text: 'Die Stadtwerke bitten um Überweisung von 123,45 EUR bis zum 15. Oktober 2026.',
        },
      ],
    }),
  )
  expect(await f.worker.runOnce()).toBe(2)
  expect(await f.worker.runOnce()).toBe(0)
  expect(
    retryDocument(f, refused.id, f.shown(refused.id), {
      analysisConfigured: true,
      now: f.now(),
    }),
  ).toBe('queued')
  f.worker.resume(refused.id)
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.logs).toEqual([
    [
      {
        documentId: 1,
        provider: 'anthropic',
        outcome: 'complete',
        errorCode: null,
        inputTokens: 842,
        outputTokens: 209,
        durationMs: 0,
      },
      'Analyse abgeschlossen',
    ],
    [
      {
        documentId: 2,
        provider: 'anthropic',
        outcome: 'error',
        errorCode: 'receipt_unknown',
        inputTokens: null,
        outputTokens: null,
        durationMs: 0,
      },
      'Analyse fehlgeschlagen',
    ],
    [
      {
        documentId: 2,
        provider: 'anthropic',
        outcome: 'error',
        errorCode: 'refusal',
        inputTokens: 842,
        outputTokens: 209,
        durationMs: 0,
      },
      'Analyse fehlgeschlagen',
    ],
  ])
  const serialized = JSON.stringify(f.logs)
  for (const privateText of [
    'Stadtwerke Musterstadt GmbH',
    'DE89 3704 0044 0532 0130 00',
    'DE89370400440532013000',
    'Die Stadtwerke bitten um Überweisung',
    '123.45',
    '123,45',
    dummyKey,
    'Erfundener Fehlerinhalt',
  ]) {
    expect(serialized).not.toContain(privateText)
  }
})

it('picks up crashed jobs at start, wakes early and polls without external notification', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const f = analysisFixture({ pollIntervalMs: 60_000 })
  try {
    const crashed = f.seed(letters.info, { analysisStatus: 'running' })
    f.fake.replies.push(message(letters.info.expected))
    f.worker.start()
    await vi.waitFor(() =>
      expect(f.getDocument(crashed.id)?.analysisStatus).toBe('complete'),
    )
    const wakeDoc = f.seed(letters.rechnung)
    f.fake.replies.push(message(letters.rechnung.expected))
    f.worker.wake()
    await vi.waitFor(() =>
      expect(f.getDocument(wakeDoc.id)?.analysisStatus).toBe('complete'),
    )
    const polled = f.seed(letters.mahnung)
    f.fake.replies.push(message(letters.mahnung.expected))
    expect(f.getDocument(polled.id)?.analysisStatus).toBe('pending')
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(() =>
      expect(f.getDocument(polled.id)?.analysisStatus).toBe('complete'),
    )
    expect(f.fake.calls).toHaveLength(3)
  } finally {
    await f.worker.stop()
    vi.useRealTimers()
  }
})

it('processes in receive order, never overlaps fetches and cancels the in-flight request on stop', async () => {
  const f = analysisFixture()
  const later = f.seed(letters.rechnung, {
    receivedAt: '2026-11-21T09:30:00.000Z',
  })
  const first = f.seed(letters.info, { receivedAt: '2026-11-21T09:00:00.000Z' })
  let markEntered!: () => void
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve
  })
  // Behaves like fetch: the request only ends when it is aborted.
  f.fake.replies.push(
    (init) =>
      new Promise<Response>((_resolve, reject) => {
        markEntered()
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'))
        })
      }),
    message(letters.rechnung.expected),
  )

  const pass = f.worker.runOnce()
  await entered
  const overlap = f.worker.runOnce()
  expect(f.getDocument(first.id)?.analysisStatus).toBe('running')
  expect(f.getDocument(later.id)?.analysisStatus).toBe('pending')
  expect(f.fake.calls).toHaveLength(1)

  await f.worker.stop()
  expect(await pass).toBe(1)
  expect(await overlap).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.db.select().from(analysisRuns).all()).toEqual([])
  expect(f.getDocument(first.id)?.analysisStatus).toBe('running')
  expect(f.getDocument(later.id)?.analysisStatus).toBe('pending')

  // The cancelled upload might already have been billed.
  f.worker.start()
  await f.worker.stop()
  expect(f.getDocument(first.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'request_interrupted',
    analysisNextAttemptAt: null,
  })
})

it('still accounts for an answer received as the worker stops', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.info)
  let stopping: Promise<void> | undefined
  f.fake.replies.push(() => {
    // The fetch has a response already; cancellation cannot take it back.
    stopping = f.worker.stop()
    return message(letters.info.expected)()
  })

  expect(await f.worker.runOnce()).toBe(1)
  expect(stopping).toBeDefined()
  await stopping
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
  expect(f.db.select().from(analysisRuns).all()).toMatchObject([
    {
      documentId: doc.id,
      outcome: 'complete',
      inputTokens: 842,
      outputTokens: 209,
    },
  ])
  expect(f.fake.calls).toHaveLength(1)
})

it('rolls back partial result writes and records billed usage when applying the result fails', async () => {
  const f = analysisFixture()
  const invoice = f.seed(letters.rechnung)
  const next = f.seed(letters.werbung)
  f.sqlite.exec(`
    CREATE TRIGGER reject_test_payment BEFORE INSERT ON payment
    BEGIN
      SELECT RAISE(ABORT, 'Geheimer erfundener Inhalt');
    END;
  `)
  f.fake.replies.push(
    message(letters.rechnung.expected),
    message(letters.werbung.expected),
  )

  expect(await f.worker.runOnce()).toBe(2)
  expect(f.getDocument(invoice.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'apply_failed',
    analysisAttempts: 1,
    analysisNextAttemptAt: null,
    senderId: null,
    caseId: null,
    summary: null,
  })
  expect(f.getDocument(next.id)?.analysisStatus).toBe('complete')
  expect(f.db.select().from(cases).all()).toEqual([])
  expect(f.db.select().from(payments).all()).toEqual([])
  expect(f.db.select().from(senders).all()).toMatchObject([
    { name: 'Fernseh-Paradies Musterstadt' },
  ])
  expect(f.db.select().from(analysisRuns).all()).toMatchObject([
    {
      documentId: invoice.id,
      outcome: 'error',
      errorCode: 'apply_failed',
      inputTokens: 842,
      outputTokens: 209,
    },
    {
      documentId: next.id,
      outcome: 'complete',
      inputTokens: 842,
      outputTokens: 209,
    },
  ])
  expect(JSON.stringify(f.logs)).not.toContain('Geheimer erfundener Inhalt')
  f.sqlite.exec('DROP TRIGGER reject_test_payment')
  f.setTime('2026-11-22T10:00:00.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(2)
})

it('leaves retries to the queue, so every upload passes the source check again', async () => {
  const fake = fakeAnthropic(
    apiError(429, 'rate_limit_error'),
    networkError,
    message(letters.info.expected),
  )
  const extractor = createAnthropicExtractor({
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  expect(await extractor.extract(createTextPdf(letters.info.lines))).toEqual({
    errorCode: 'rate_limit',
  })
  expect(fake.calls).toHaveLength(1)
})

it('rejects an archive whose root was replaced by a link', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  const link = `${f.config.archiveDir}-verlinkt`
  symlinkSync(f.config.archiveDir, link)
  await expect(
    readDocumentPdf({ ...f.config, archiveDir: link }, doc),
  ).rejects.toMatchObject({ code: 'file_path_rejected' })
  await expect(readDocumentPdf(f.config, doc)).resolves.toBeInstanceOf(Buffer)
})

it('sends nothing when the worker is stopped while the PDF is read', async () => {
  const readPdf = vi.fn<typeof readDocumentPdf>(async (config, document) => {
    const pdf = await readDocumentPdf(config, document)
    stopped = f.worker.stop()
    return pdf
  })
  let stopped: Promise<void> | undefined
  const f = analysisFixture({ readPdf })
  const doc = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))

  await f.worker.runOnce()
  await stopped
  expect(readPdf).toHaveBeenCalledOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('running')
  expect(f.db.select().from(analysisRuns).all()).toEqual([])
})

it('discards a result when text recognition started again during the request', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  f.fake.replies.push(async () => {
    f.db
      .update(documents)
      .set({ ocrStatus: 'pending' })
      .where(eq(documents.id, doc.id))
      .run()
    return message(letters.rechnung.expected)()
  })

  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    ocrStatus: 'pending',
    analysisStatus: 'error',
    analysisErrorCode: 'request_interrupted',
    analyzedAt: null,
    summary: null,
  })
  expect(f.db.select().from(payments).all()).toEqual([])
  expect(f.db.select().from(analysisRuns).all()).toMatchObject([
    { documentId: doc.id, outcome: 'discarded' },
  ])
})

it('records an attempt the database could not store in a later pass', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  f.sqlite.exec(`
    CREATE TRIGGER reject_test_run BEFORE INSERT ON analysis_run
    BEGIN
      SELECT RAISE(ABORT, 'Erfundener Speicherfehler');
    END;
  `)
  f.fake.replies.push(message(letters.rechnung.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(doc.id)?.analysisStatus).toBe('running')

  f.sqlite.exec('DROP TRIGGER reject_test_run')
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'apply_failed',
    analysisAttempts: 1,
    analysisNextAttemptAt: null,
  })
  expect(f.db.select().from(analysisRuns).all()).toMatchObject([
    {
      outcome: 'error',
      errorCode: 'apply_failed',
      inputTokens: 842,
      outputTokens: 209,
    },
  ])
  f.setTime('2026-11-22T10:00:00.000Z')
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
})

it.each([false, true])(
  'backs off after a failed shipment marker and retries after restart (manual reanalysis: %s)',
  async (manual) => {
    const f = analysisFixture()
    const doc = f.seed(letters.info)
    if (manual) {
      f.fake.replies.push(message(letters.info.expected))
      expect(await f.worker.runOnce()).toBe(1)
      f.sqlite.exec(`
        INSERT INTO ai_settings
          (id, active_provider, analysis_automatic, updated_at)
        VALUES (1, 'anthropic', 0, '2026-11-21T11:00:00.000Z');
      `)
      expect(
        reanalyzeByClick(f.db, doc.id, {
          at: new Date('2026-11-21T11:00:00.000Z'),
          revision: f.shown(doc.id),
        }),
      ).toBe('queued')
      f.worker.resume(doc.id)
    }
    f.setTime('2026-11-21T11:00:00.000Z')
    f.sqlite.exec(`
      CREATE TRIGGER reject_test_shipment BEFORE UPDATE OF analysis_sent_at ON document
      WHEN NEW.analysis_dispatch = 'sending'
      BEGIN
        SELECT RAISE(ABORT, 'Erfundener Speicherfehler');
      END;
    `)
    f.fake.replies.push(message(letters.info.expected))
    expect(await f.worker.runOnce()).toBe(1)
    expect(f.fake.calls).toHaveLength(manual ? 1 : 0)
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'preflight_failed',
      analysisDispatch: null,
      analysisSentAt: manual ? '2026-11-21T10:00:00.000Z' : null,
      analysisNextAttemptAt: '2026-11-21T11:01:00.000Z',
      analysisReleasedAt: manual ? '2026-11-21T11:00:00.000Z' : null,
    })
    expect(documentAnalysisCost(f.sqlite, doc.id)).toEqual(
      manual
        ? expect.objectContaining({ runs: 1, pricedRuns: 1, unknownRuns: 0 })
        : null,
    )
    await f.worker.stop()
    f.sqlite.exec('DROP TRIGGER reject_test_shipment')

    const restarted = createAnalysisWorker({
      db: f.db,
      config: f.config,
      getExtractor: () => f.extractor,
      now: f.now,
      logger: { info: () => undefined },
    })
    try {
      restarted.start()
      expect(await restarted.runOnce()).toBe(0)
      expect(f.fake.calls).toHaveLength(manual ? 1 : 0)
      expect(f.getDocument(doc.id)?.analysisErrorCode).toBe('preflight_failed')

      f.setTime('2026-11-21T11:01:00.000Z')
      expect(await restarted.runOnce()).toBe(1)
      expect(await restarted.runOnce()).toBe(0)
      expect(f.fake.calls).toHaveLength(manual ? 2 : 1)
      expect(f.getDocument(doc.id)).toMatchObject({
        analysisStatus: 'complete',
        analysisSentAt: '2026-11-21T11:01:00.000Z',
        analysisReleasedAt: null,
      })
      expect(documentAnalysisCost(f.sqlite, doc.id)).toMatchObject({
        runs: manual ? 2 : 1,
        unknownRuns: 0,
      })
    } finally {
      await restarted.stop()
    }
  },
)

it('holds a sent letter after restart when neither the result nor usage could be saved', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  f.sqlite.exec(`
    CREATE TRIGGER reject_test_run BEFORE INSERT ON analysis_run
    BEGIN
      SELECT RAISE(ABORT, 'Erfundener Speicherfehler');
    END;
  `)
  f.fake.replies.push(message(letters.rechnung.expected))
  expect(await f.worker.runOnce()).toBe(1)
  await f.worker.stop()
  f.sqlite.exec('DROP TRIGGER reject_test_run')

  const restarted = createAnalysisWorker({
    db: f.db,
    config: f.config,
    getExtractor: () => f.extractor,
    now: f.now,
    logger: { info: () => undefined },
  })
  try {
    restarted.start()
    await restarted.runOnce()
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'request_interrupted',
      analysisNextAttemptAt: null,
    })
    expect(f.fake.calls).toHaveLength(1)
    expect(f.db.select().from(analysisRuns).all()).toMatchObject([
      {
        documentId: 1,
        outcome: 'error',
        errorCode: 'request_interrupted',
        usagePartial: true,
        provider: 'anthropic',
        model: 'claude-opus-5-5',
      },
    ])
  } finally {
    await restarted.stop()
  }
})

it('keeps the saved usage on restart without counting the shipment twice or holding the queue', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  f.sqlite.exec(`
    CREATE TRIGGER reject_test_finish BEFORE UPDATE OF analysis_status ON document
    WHEN OLD.analysis_status = 'running'
    BEGIN
      SELECT RAISE(ABORT, 'Erfundener Speicherfehler');
    END;
  `)
  f.fake.replies.push(message(letters.rechnung.expected))
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'running',
    analysisDispatch: 'sending',
    analysisSentAt: '2026-11-21T10:00:00.000Z',
  })
  await f.worker.stop()
  f.sqlite.exec('DROP TRIGGER reject_test_finish')

  const restarted = createAnalysisWorker({
    db: f.db,
    config: f.config,
    getExtractor: () => f.extractor,
    now: f.now,
    logger: { info: () => undefined },
  })
  try {
    restarted.start()
    expect(await restarted.runOnce()).toBe(0)
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'request_interrupted',
      analysisNextAttemptAt: null,
    })
    expect(f.fake.calls).toHaveLength(1)
    expect(f.db.select().from(analysisRuns).all()).toMatchObject([
      {
        documentId: doc.id,
        outcome: 'error',
        errorCode: 'apply_failed',
        finishedAt: '2026-11-21T10:00:00.000Z',
        inputTokens: 842,
        outputTokens: 209,
      },
    ])
    expect(analysisHold(f.db, f.extractor) ?? null).toBeNull()
  } finally {
    await restarted.stop()
  }
})

it('resumes a newly approved reanalysis interrupted before upload despite an earlier shipment', async () => {
  const readPdf = vi.fn(readDocumentPdf)
  const f = analysisFixture({ readPdf })
  const doc = f.seed(letters.info)
  f.fake.replies.push(
    message(letters.info.expected),
    message(letters.info.expected),
  )
  expect(await f.worker.runOnce()).toBe(1)
  f.setTime('2026-11-21T11:00:00.000Z')
  expect(
    reanalyzeByClick(f.db, doc.id, { at: f.now(), revision: f.shown(doc.id) }),
  ).toBe('queued')
  let stopping: Promise<void> | undefined
  readPdf.mockImplementationOnce((config, document) => {
    stopping = f.worker.stop()
    return readDocumentPdf(config, document)
  })
  await f.worker.runOnce()
  await stopping
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'running',
    analysisSentAt: '2026-11-21T10:00:00.000Z',
    analysisReleasedAt: '2026-11-21T11:00:00.000Z',
  })

  f.worker.start()
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(2)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'complete',
    analysisSentAt: '2026-11-21T11:00:00.000Z',
    analysisReleasedAt: null,
  })
})

it('holds a sent running letter left by a previous version', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.info, {
    analysisStatus: 'running',
    analysisSentAt: '2026-11-21T09:30:00.000Z',
  })
  f.worker.start()
  await f.worker.runOnce()
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'request_interrupted',
    analysisNextAttemptAt: null,
  })
  expect(f.fake.calls).toHaveLength(0)
})

it('marks a legacy transmission without a stored provider as interrupted without counting a run', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.info, {
    analysisStatus: 'running',
    analysisDispatch: 'sending',
    analysisDispatchProvider: null,
    analysisDispatchModel: null,
    analysisSentAt: '2026-11-21T09:30:00.000Z',
  })
  f.worker.start()
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisDispatch: null,
    analysisErrorCode: 'request_interrupted',
    analysisNextAttemptAt: null,
    analysisReleasedAt: null,
    analysisSentAt: '2026-11-21T09:30:00.000Z',
  })
  expect(f.db.select().from(analysisRuns).all()).toEqual([])
  expect(f.fake.calls).toHaveLength(0)
})

it('saves consumption even when SQLite cannot write the final analysis status', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  f.sqlite.exec(`
    CREATE TRIGGER reject_test_finish BEFORE UPDATE OF analysis_status ON document
    WHEN OLD.analysis_status = 'running'
    BEGIN
      SELECT RAISE(ABORT, 'Erfundener Speicherfehler');
    END;
  `)
  f.fake.replies.push(
    message(letters.rechnung.expected, { model: 'claude-sonnet-5-5-20261101' }),
  )
  expect(await f.worker.runOnce()).toBe(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'running',
    summary: null,
  })
  const runs = f.db.select().from(analysisRuns).all()
  expect(runs).toMatchObject([
    {
      outcome: 'error',
      errorCode: 'apply_failed',
      model: 'claude-sonnet-5-5-20261101',
      inputTokens: 842,
      outputTokens: 209,
    },
  ])

  expect(runCost(runs[0]!)).toEqual({ kind: 'known', microUsd: 3774 })

  f.sqlite.exec('DROP TRIGGER reject_test_finish')
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'apply_failed',
    analysisNextAttemptAt: null,
  })
  expect(f.fake.calls).toHaveLength(1)
  expect(f.db.select().from(analysisRuns).all()).toHaveLength(1)
})

it('discards a result when text recognition was started again and finished during the request', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  f.fake.replies.push(async () => {
    // "Texterkennung neu starten" while the request runs, and the new text
    // recognition finishes before the provider answers.
    expect(reprocessDocument(f.db, doc.id)).toBe('queued')
    f.db
      .update(documents)
      .set({ ocrStatus: 'complete' })
      .where(eq(documents.id, doc.id))
      .run()
    return message(letters.rechnung.expected)()
  })

  await f.worker.analyzeDocument(doc.id)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    ocrStatus: 'complete',
    analysisStatus: 'error',
    analysisErrorCode: 'request_interrupted',
    analyzedAt: null,
    summary: null,
  })
  expect(f.db.select().from(payments).all()).toEqual([])
  expect(await f.worker.runOnce()).toBe(0)
  expect(f.fake.calls).toHaveLength(1)
})

it('cancels the running request as soon as the letter becomes private', async () => {
  const f = analysisFixture()
  const doc = f.seed(letters.rechnung)
  let cancelled = false
  let fallbackReached = false
  f.fake.replies.push(
    (init) =>
      new Promise<Response>((resolve, reject) => {
        // The private copy of the same letter arrives while the request is
        // still being sent (as the ingestion marks it).
        f.db
          .update(documents)
          .set({ source: 'privat', analysisStatus: 'skipped' })
          .where(eq(documents.id, doc.id))
          .run()
        // Fixed upper bound: without a cancellation the provider "answers"
        // after 3 seconds.
        const fallback = setTimeout(() => {
          fallbackReached = true
          resolve(message(letters.rechnung.expected)())
        }, 3_000)
        init?.signal?.addEventListener('abort', () => {
          cancelled = true
          clearTimeout(fallback)
          reject(new DOMException('Abgebrochen', 'AbortError'))
        })
      }),
  )

  await f.worker.analyzeDocument(doc.id)
  expect(cancelled).toBe(true)
  expect(fallbackReached).toBe(false)
  expect(f.fake.calls).toHaveLength(1)
  expect(f.getDocument(doc.id)).toMatchObject({
    source: 'privat',
    analysisStatus: 'skipped',
    analyzedAt: null,
    summary: null,
  })
  expect(f.db.select().from(payments).all()).toEqual([])
})

it('never sends a PDF that is a hard link to another file', async () => {
  const f = analysisFixture()
  const privateDoc = f.seed(letters.rechnung, { source: 'privat' })
  const doc = f.seed(letters.info)
  // The normal letter's archive file is replaced by a second link to the
  // private letter's file (only possible with write access to the archive).
  const own = join(f.config.archiveDir, doc.ocrPath!)
  rmSync(own)
  linkSync(join(f.config.archiveDir, privateDoc.ocrPath!), own)
  await expect(readDocumentPdf(f.config, doc)).rejects.toMatchObject({
    code: 'file_path_rejected',
  })

  await f.worker.analyzeDocument(doc.id)
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)).toMatchObject({
    analysisStatus: 'error',
    analysisErrorCode: 'file_path_rejected',
  })
})

it('sends nothing when text recognition is started again while the PDF is read', async () => {
  const readPdf = vi.fn<typeof readDocumentPdf>(async (config, document) => {
    const pdf = await readDocumentPdf(config, document)
    expect(reprocessDocument(f.db, doc.id)).toBe('queued')
    return pdf
  })
  const f = analysisFixture({ readPdf })
  const doc = f.seed(letters.rechnung)
  f.fake.replies.push(message(letters.rechnung.expected))

  await f.worker.analyzeDocument(doc.id)
  expect(readPdf).toHaveBeenCalledOnce()
  expect(f.fake.calls).toHaveLength(0)
  expect(f.getDocument(doc.id)).toMatchObject({
    ocrStatus: 'pending',
    analysisStatus: 'pending',
    summary: null,
  })
})

it.each(['refusal', 'max_tokens', 'invalid_output', 'apply_failed'] as const)(
  'does not retry a billed %s left over from an older version',
  async (analysisErrorCode) => {
    const f = analysisFixture()
    const doc = f.seed(letters.info, {
      analysisStatus: 'error',
      analysisErrorCode,
      analysisAttempts: 1,
      analysisNextAttemptAt: '2026-11-21T09:30:00.000Z',
    })
    f.worker.start()
    await f.worker.runOnce()
    expect(f.fake.calls).toHaveLength(0)
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode,
      analysisNextAttemptAt: null,
    })
  },
)

it.each([
  'network',
  'timeout',
  'server_error',
  'unknown',
  'bad_request',
] as const)(
  'never automatically repeats a due %s from the previous version',
  async (analysisErrorCode) => {
    const f = analysisFixture()
    const doc = f.seed(letters.info, {
      analysisStatus: 'error',
      analysisErrorCode,
      analysisAttempts: 1,
      analysisNextAttemptAt: '2026-11-21T09:30:00.000Z',
      analysisSentAt: '2026-11-21T09:29:00.000Z',
    })
    f.worker.start()
    await f.worker.runOnce()
    expect(f.fake.calls).toHaveLength(0)
    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'error',
      analysisErrorCode: 'receipt_unknown',
      analysisNextAttemptAt: null,
    })

    f.fake.replies.push(message(letters.info.expected))
    expect(requestReanalysis(f.db, doc.id)).toBe(true)
    await f.worker.runOnce()
    expect(f.fake.calls).toHaveLength(1)
    expect(f.getDocument(doc.id)?.analysisStatus).toBe('complete')
  },
)
