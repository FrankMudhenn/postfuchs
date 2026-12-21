import { createHash } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import Database from 'better-sqlite3'
import type { DocumentListResponse } from '@postfuchs/shared'
import type { InjectOptions } from 'fastify'
import { describe, expect, it, onTestFinished } from 'vitest'
import { open as openFile } from 'node:fs/promises'
import { PassThrough, Readable } from 'node:stream'
import { buildApp } from '../src/app.js'
import {
  checkPlacement,
  receiveUpload,
  removeStaleUploads,
  uploadFileName,
} from '../src/documents/upload.js'
import { openArchiveFile } from '../src/documents/files.js'
import { loadConfig, type Config } from '../src/config.js'
import { readAnalysisRevision } from './app-fixture.js'
import { testSetupCode, tempEnvironment } from './fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { startTrashApp } from './trash-fixture.js'

const credentials = {
  username: 'ablage.test',
  password: 'synthetic-account-password-1',
}
// Ingestion may keep hidden helper folders in a scan folder.
function visible(directory: string) {
  return readdirSync(directory).filter((name) => !name.startsWith('.'))
}

const signedOut = { code: 'sign-in-required', message: 'Bitte melde dich an.' }

type Letter = {
  letterDate?: string | null
  receivedAt?: string
  docType?: string | null
  sender?: string | null
  summary?: string | null
  ocrText?: string | null
  source?: 'scan' | 'privat'
  legacy?: boolean
  ocrStatus?: string
  analysisStatus?: string
  originalPath?: string
  ocrPath?: string | null
  pageCount?: number | null
  tags?: string[]
  caseId?: number | null
  processingError?: string | null
}

/** Device and inode of a file, as checkPlacement compares them. */
function identityOf(path: string) {
  const { dev, ino } = statSync(path, { bigint: true })
  return { dev, ino }
}

/**
 * Archive folder of a made-up letter: YYYY/MM/<SHA-256>, with a SHA-256
 * derived from a short name. A letter inserted with a path in such a folder
 * gets that SHA-256, as the archive files every letter under its own hash.
 */
function letterFolder(name: string) {
  return `2026/11/${createHash('sha256').update(name).digest('hex')}`
}

async function start({ analysisConfigured = false } = {}) {
  const config: Config = loadConfig({
    ...tempEnvironment(),
    ...(analysisConfigured ? { ANTHROPIC_API_KEY: 'dummy-not-real' } : {}),
  })
  // These tests check the routes; the analysis worker stays off.
  const app = buildApp(
    config,
    { enabled: false },
    { analysis: { start: false } },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })

  const cookies: Record<string, string> = {}
  let token: string | undefined
  // The account the page belongs to, named on API requests like the web client (#209).
  let accountId: number | undefined
  async function send(
    method: NonNullable<InjectOptions['method']>,
    url: string,
    options: {
      payload?: InjectOptions['payload']
      headers?: Record<string, string>
      csrf?: boolean
      signedIn?: boolean
    } = {},
  ) {
    const { csrf = true, signedIn = true } = options
    const response = await app.inject({
      method,
      url,
      payload: options.payload,
      cookies: signedIn ? cookies : {},
      headers: {
        ...(signedIn &&
        accountId !== undefined &&
        !['/api/auth/session', '/api/auth/login', '/api/auth/setup'].includes(
          url,
        )
          ? { 'x-postfuchs-account': String(accountId) }
          : {}),
        ...(csrf && token ? { 'x-csrf-token': token } : {}),
        ...options.headers,
      },
    })
    for (const cookie of response.cookies) {
      if (cookie.maxAge === 0) delete cookies[cookie.name]
      else cookies[cookie.name] = cookie.value
    }
    return response
  }
  async function refreshToken() {
    const session = await send('GET', '/api/auth/session')
    const data = session.json<{
      csrfToken: string
      account: { id: number } | null
    }>()
    token = data.csrfToken
    accountId = data.account?.id
  }
  await refreshToken()
  expect(
    (
      await send('POST', '/api/auth/setup', {
        payload: { ...credentials, setupCode: testSetupCode },
      })
    ).statusCode,
  ).toBe(200)
  await refreshToken()

  let counter = 0
  function senderId(name: string) {
    const normalized = name.toLowerCase()
    const existing = sqlite
      .prepare('SELECT id FROM sender WHERE normalized_name = ?')
      .pluck()
      .get(normalized) as number | undefined
    return (
      existing ??
      Number(
        sqlite
          .prepare('INSERT INTO sender (name, normalized_name) VALUES (?, ?)')
          .run(name, normalized).lastInsertRowid,
      )
    )
  }
  function tagId(name: string) {
    const existing = sqlite
      .prepare('SELECT id FROM tag WHERE name = ?')
      .pluck()
      .get(name) as number | undefined
    return (
      existing ??
      Number(
        sqlite.prepare('INSERT INTO tag (name) VALUES (?)').run(name)
          .lastInsertRowid,
      )
    )
  }
  function insert(letter: Letter = {}) {
    counter += 1
    const sha256 =
      /^\d{4}\/\d{2}\/([0-9a-f]{64})\//u.exec(letter.originalPath ?? '')?.[1] ??
      counter.toString(16).padStart(64, '0')
    const id = Number(
      sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name, original_path,
             ocr_path, page_count, received_at, letter_date, doc_type, sender_id,
             case_id, summary, ocr_text, ocr_status, analysis_status, processing_error, legacy)
           VALUES (@sha256, @source, @name, @originalPath, @ocrPath, @pageCount,
             @receivedAt, @letterDate, @docType, @senderId, @caseId, @summary,
             @ocrText, @ocrStatus, @analysisStatus, @processingError, @legacy)`,
        )
        .run({
          sha256,
          source: letter.source ?? 'scan',
          legacy: letter.legacy ? 1 : 0,
          name: `brief-${counter}.pdf`,
          originalPath: letter.originalPath ?? `2026/11/${sha256}/original.pdf`,
          ocrPath: letter.ocrPath ?? null,
          pageCount: letter.pageCount ?? null,
          receivedAt: letter.receivedAt ?? '2026-11-20 10:00:00',
          letterDate:
            letter.letterDate === undefined ? '2026-11-01' : letter.letterDate,
          docType: letter.docType === undefined ? 'info' : letter.docType,
          senderId: letter.sender ? senderId(letter.sender) : null,
          caseId: letter.caseId ?? null,
          summary: letter.summary ?? null,
          ocrText: letter.ocrText ?? null,
          ocrStatus: letter.ocrStatus ?? 'complete',
          analysisStatus:
            letter.analysisStatus ??
            (letter.source === 'privat' ? 'skipped' : 'complete'),
          processingError: letter.processingError ?? null,
        }).lastInsertRowid,
    )
    for (const tag of letter.tags ?? []) {
      sqlite
        .prepare('INSERT INTO document_tag (document_id, tag_id) VALUES (?, ?)')
        .run(id, tagId(tag))
    }
    return id
  }
  function insertCase(title: string) {
    return Number(
      sqlite.prepare('INSERT INTO "case" (title) VALUES (?)').run(title)
        .lastInsertRowid,
    )
  }
  function archiveFile(storedPath: string, content: Buffer | string) {
    const path = join(config.archiveDir, storedPath)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    return path
  }

  const retry = (id: number) =>
    send('POST', `/api/documents/${id}/retry`, {
      payload: { revision: readAnalysisRevision(sqlite, id) },
    })
  return { app, config, sqlite, send, insert, insertCase, archiveFile, retry }
}

type Context = Awaited<ReturnType<typeof start>>

async function list(context: Context, query = '') {
  const response = await context.send('GET', `/api/documents${query}`)
  expect(response.statusCode).toBe(200)
  return response.json<DocumentListResponse>()
}

async function ids(context: Context, query = '') {
  return (await list(context, query)).items.map(({ id }) => id)
}

describe('without a session', () => {
  it('reaches no letter, file, or upload', async () => {
    const context = await start()
    const id = context.insert({
      ocrPath: `${letterFolder('1')}/durchsuchbar.pdf`,
      pageCount: 1,
      originalPath: `${letterFolder('1')}/original.pdf`,
    })
    context.archiveFile(
      `${letterFolder('1')}/durchsuchbar.pdf`,
      textPdf(['Geheim']),
    )
    context.archiveFile(`${letterFolder('1')}/seiten/seite-001.jpg`, 'jpeg')

    for (const url of [
      '/api/documents',
      '/api/documents/filters',
      `/api/documents/${id}`,
      `/api/documents/${id}/pdf`,
      `/api/documents/${id}/pages/1`,
    ]) {
      const response = await context.send('GET', url, { signedIn: false })
      expect(response.statusCode, url).toBe(401)
      expect(response.json<unknown>()).toEqual(signedOut)
    }

    const upload = await context.send('POST', '/api/uploads', {
      signedIn: false,
      payload: textPdf(['Hochgeladen']),
      headers: { 'content-type': 'application/pdf' },
    })
    expect(upload.statusCode).toBe(401)
    expect(visible(context.config.scanDir)).toEqual([])
  })
})

describe('filing list', () => {
  it('offers only ordinary keywords in the keyword filter', async () => {
    const context = await start()
    context.insert({ tags: ['Ablesung', 'Haus'] })
    context.sqlite
      .prepare("UPDATE tag SET shelf_position = 1 WHERE name = 'Haus'")
      .run()

    const response = await context.send('GET', '/api/documents/filters')
    expect(response.statusCode).toBe(200)
    expect(
      response.json<{ tags: { id: number; name: string }[] }>().tags,
    ).toEqual([{ id: 1, name: 'Ablesung' }])
  })

  it('shows the quality warning of photos only once their text was recognised', async () => {
    const context = await start()
    const done = context.insert({ ocrStatus: 'complete', summary: 'Fertig' })
    const failed = context.insert({ ocrStatus: 'error', summary: 'Fehler' })
    context.sqlite
      .prepare(
        "UPDATE document SET quality_warning = 'blurry' WHERE id IN (?, ?)",
      )
      .run(done, failed)

    const items = (await context.send('GET', '/api/documents')).json<{
      items: { id: number; qualityWarning: string | null }[]
    }>().items
    expect(items.find(({ id }) => id === done)?.qualityWarning).toBe('blurry')
    expect(items.find(({ id }) => id === failed)?.qualityWarning).toBe(null)
    for (const [id, expected] of [
      [done, 'blurry'],
      [failed, null],
    ] as const) {
      const detail = await context.send('GET', `/api/documents/${id}`)
      expect(
        detail.json<{ qualityWarning: string | null }>().qualityWarning,
      ).toBe(expected)
    }
  })

  it('lists the newest letters first with their details', async () => {
    const context = await start()
    const older = context.insert({ letterDate: '2025-03-04' })
    const newer = context.insert({
      letterDate: '2026-02-01',
      docType: 'rechnung',
      sender: 'Stadtwerke Beispielstadt',
      summary: 'Abschlag für Strom',
      tags: ['Strom', 'Abschlag'],
    })
    // Without a letter date the arrival day counts.
    const undated = context.insert({
      letterDate: null,
      receivedAt: '2025-12-24 08:00:00',
    })

    const response = await list(context)
    expect(response.total).toBe(3)
    expect(response.pageCount).toBe(1)
    expect(response.items.map(({ id }) => id)).toEqual([newer, undated, older])
    expect(response.items[0]).toEqual({
      id: newer,
      letterDate: '2026-02-01',
      receivedAt: '2026-11-20 10:00:00',
      docType: 'rechnung',
      sender: {
        id: expect.any(Number) as number,
        name: 'Stadtwerke Beispielstadt',
      },
      summary: 'Abschlag für Strom',
      originalFileName: 'brief-2.pdf',
      source: 'scan',
      legacy: false,
      status: 'fertig',
      qualityWarning: null,
      caseId: null,
      letterState: null,
      openPaymentId: null,
      openTaskId: null,
      openTaskDocumentId: null,
      tags: [
        { id: expect.any(Number) as number, name: 'Abschlag' },
        { id: expect.any(Number) as number, name: 'Strom' },
      ],
      folders: [],
    })
  })

  it('pages through the list in steps of 50', async () => {
    const context = await start()
    for (let day = 1; day <= 60; day += 1) {
      const date = `2026-01-${String((day % 28) + 1).padStart(2, '0')}`
      context.insert(
        day === 59
          ? { letterDate: null, receivedAt: '2026-01-04 08:00:00' }
          : { letterDate: date },
      )
    }
    const first = await list(context)
    expect(first.items).toHaveLength(50)
    expect(first.total).toBe(60)
    expect(first.items.at(-1)?.id).toBe(59)
    const second = await list(context, '?seite=2&groesse=50')
    expect(second.items.map(({ id }) => id)).toEqual([
      31, 3, 58, 30, 2, 57, 29, 1, 56, 28,
    ])
    expect(second.items).toHaveLength(10)
    expect(second.pageCount).toBe(2)
    const all = new Set([...first.items, ...second.items].map(({ id }) => id))
    expect(all.size).toBe(60)
  })

  it('uses the current positions of filtered letters after an insertion', async () => {
    const context = await start()
    context.insert({ letterDate: '2026-11-03', docType: 'rechnung' })
    for (let id = 1; id <= 52; id += 1)
      context.insert({ letterDate: '2026-11-02', docType: 'info' })
    const first = await list(context, '?typ=info')
    expect(first.items.map(({ id }) => id)).toEqual(
      Array.from({ length: 50 }, (_, index) => 53 - index),
    )
    expect(first.items.at(-1)?.id).toBe(4)

    expect(context.insert({ letterDate: '2026-11-02', docType: 'info' })).toBe(
      54,
    )
    const second = await list(context, '?typ=info&seite=2&groesse=50')
    expect(second.total).toBe(53)
    expect(second.items).toHaveLength(3)
    expect(second.items[0]?.id).toBe(4)
    expect(second.items.slice(1).map(({ id }) => id)).toEqual([3, 2])
    expect(second.pageCount).toBe(2)
    expect((await list(context, '?typ=info')).items[0]?.id).toBe(54)
  })

  it('rejects an invalid filing page number', async () => {
    const context = await start()
    const response = await context.send('GET', '/api/documents?seite=abc')

    expect(response.statusCode).toBe(400)
  })

  it('serves the requested filing page and size', async () => {
    const context = await start()
    for (let id = 1; id <= 21; id += 1) context.insert()

    const result = await list(context, '?seite=2&groesse=20')
    expect(result).toMatchObject({
      page: 2,
      pageSize: 20,
      pageCount: 2,
      total: 21,
      refresh: null,
    })
    expect(result.items.map(({ id }) => id)).toEqual([1])
  })

  it('ignores the removed cursor parameter and uses the requested page', async () => {
    const context = await start()
    for (let id = 1; id <= 21; id += 1) context.insert()
    const response = await list(context, '?seite=2&groesse=20&cursor=invalid')
    expect(response.page).toBe(2)
    expect(response.items.map(({ id }) => id)).toEqual([1])
    expect(response).not.toHaveProperty('nextCursor')
  })

  it('searches the letter text, summary, and sender', async () => {
    const context = await start()
    const water = context.insert({
      ocrText: 'Ihre Wasserrechnung für das Jahr 2025',
    })
    const summary = context.insert({ summary: 'Beitragsanpassung Hausrat' })
    const sender = context.insert({ sender: 'Zahnarztpraxis Lindenhof' })
    const umlaut = context.insert({ ocrText: 'Grundsteuer für Müllerstraße 3' })
    context.insert({ ocrText: 'Etwas ganz anderes' })

    expect(await ids(context, '?q=wasserrechnung')).toEqual([water])
    // Words count as prefixes, and all words must occur.
    expect(await ids(context, '?q=Wasser%20Jahr')).toEqual([water])
    expect(await ids(context, '?q=Wasser%20Hausrat')).toEqual([])
    expect(await ids(context, '?q=hausrat')).toEqual([summary])
    expect(await ids(context, '?q=Lindenhof')).toEqual([sender])
    expect(await ids(context, '?q=mullerstrasse')).toEqual([])
    expect(await ids(context, '?q=Muller')).toEqual([umlaut])
    // FTS5 syntax typed by the user is treated as text, not as an error.
    expect(await ids(context, '?q=%22Wasser%20OR%20NEAR(')).toEqual([])
    expect(await ids(context, '?q=*')).toEqual([])
  })

  it('filters by sender, type, tag, year, status, source, and case, also combined', async () => {
    const context = await start({ analysisConfigured: true })
    const caseId = context.insertCase('Kfz-Versicherung 2026')
    const a = context.insert({
      sender: 'Versicherung Nord',
      docType: 'rechnung',
      letterDate: '2026-05-01',
      tags: ['Auto'],
      caseId,
    })
    const b = context.insert({
      sender: 'Versicherung Nord',
      docType: 'vertrag',
      letterDate: '2025-05-01',
      tags: ['auto'],
    })
    const c = context.insert({
      sender: 'Finanzamt Musterhausen',
      docType: 'bescheid',
      letterDate: '2026-07-01',
      tags: ['Steuer'],
      source: 'privat',
    })
    const failed = context.insert({
      docType: 'rechnung',
      letterDate: '2026-06-01',
      ocrStatus: 'error',
    })
    const pending = context.insert({
      letterDate: '2024-01-01',
      analysisStatus: 'pending',
    })
    const filters = (await context.send('GET', '/api/documents/filters')).json<{
      senders: { id: number; name: string }[]
      tags: { id: number; name: string }[]
      years: string[]
      cases: { id: number; title: string; documentCount: number }[]
    }>()
    expect(filters.senders.map(({ name }) => name)).toEqual([
      'Finanzamt Musterhausen',
      'Versicherung Nord',
    ])
    expect(filters.years).toEqual(['2026', '2025', '2024'])
    expect(filters.tags.map(({ name }) => name)).toEqual([
      'Auto',
      'auto',
      'Steuer',
    ])
    expect(filters.cases).toEqual([
      {
        id: caseId,
        title: 'Kfz-Versicherung 2026',
        status: 'offen',
        documentCount: 1,
      },
    ])
    const nord = filters.senders.find(
      ({ name }) => name === 'Versicherung Nord',
    )!.id

    expect(await ids(context, `?absender=${nord}`)).toEqual([a, b])
    expect(await ids(context, '?typ=rechnung')).toEqual([failed, a])
    expect(await ids(context, '?schlagwort=AUTO')).toEqual([a, b])
    expect(await ids(context, '?jahr=2026')).toEqual([c, failed, a])
    expect(await ids(context, '?status=fehler')).toEqual([failed])
    expect(await ids(context, '?status=in-arbeit')).toEqual([pending])
    expect(await ids(context, '?status=fertig')).toEqual([c, a, b])
    expect(await ids(context, '?quelle=privat')).toEqual([c])
    expect(await ids(context, `?vorgang=${caseId}`)).toEqual([a])
    expect(
      await ids(context, `?absender=${nord}&jahr=2026&schlagwort=auto`),
    ).toEqual([a])
    expect(await ids(context, '?typ=rechnung&jahr=2026&status=fertig')).toEqual(
      [a],
    )
    expect(await ids(context, `?absender=${nord}&typ=bescheid`)).toEqual([])

    for (const query of [
      '?typ=brief',
      '?jahr=26',
      '?status=neu',
      '?absender=x',
    ]) {
      expect(
        (await context.send('GET', `/api/documents${query}`)).statusCode,
      ).toBe(400)
    }
  })

  it('shows a letter that waits only for an API key as such, until a key is set', async () => {
    const context = await start()
    const waiting = context.insert({ analysisStatus: 'pending' })
    const ocr = context.insert({
      ocrStatus: 'pending',
      analysisStatus: 'pending',
    })
    const running = context.insert({ analysisStatus: 'running' })
    expect(await ids(context, '?status=in-arbeit')).toEqual([running, ocr])
    expect(await ids(context, '?status=wartet-auf-schluessel')).toEqual([
      waiting,
    ])
    expect(await ids(context, '?status=fertig')).toEqual([])
    expect(
      (await context.send('GET', `/api/documents/${waiting}`)).json<unknown>(),
    ).toMatchObject({
      status: 'wartet-auf-schluessel',
      analysisStatus: 'pending',
      canRetry: false,
    })

    // A key entered in the settings counts at once, without a restart.
    expect(
      (
        await context.send('PUT', '/api/settings/ai/keys/anthropic', {
          payload: { apiKey: 'sk-ant-erfunden-Holunder2Ginster5-R2S3' },
        })
      ).statusCode,
    ).toBe(200)
    expect(
      (await context.send('GET', `/api/documents/${waiting}`)).json<unknown>(),
    ).toMatchObject({ status: 'in-arbeit' })
    expect(await ids(context, '?status=wartet-auf-schluessel')).toEqual([])
  })

  it('explains a failed analysis in plain words, never with provider text', async () => {
    const context = await start()
    const rejected = context.insert({ analysisStatus: 'error' })
    const broke = context.insert({ analysisStatus: 'error' })
    const fine = context.insert({ analysisStatus: 'complete' })
    const setCode = context.sqlite.prepare(
      'UPDATE document SET analysis_error_code = ? WHERE id = ?',
    )
    setCode.run('auth', rejected)
    setCode.run('billing', broke)
    setCode.run('auth', fine)
    const detail = async (id: number) =>
      (await context.send('GET', `/api/documents/${id}`)).json<{
        analysisError: string | null
        status: string
      }>()
    expect(await detail(rejected)).toMatchObject({
      status: 'fehler',
      analysisErrorDetails: {
        code: 'auth',
        automatic: true,
        sentBefore: false,
      },
      analysisError:
        'Der KI-Anbieter hat den Schlüssel abgelehnt oder ihm fehlen Rechte. Bitte prüfe ihn unter „Einstellungen“.',
    })
    expect((await detail(broke)).analysisError).toBe(
      'Beim KI-Anbieter ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht (oder es fehlt ein Zahlungsmittel). Die übrigen Briefe warten so lange. PostFuchs versucht es mit diesem Brief später von selbst erneut, spätestens nach einem Tag; nach dem Aufladen geht es mit „Erneut versuchen“ sofort weiter.',
    )
    expect((await detail(fine)).analysisError).toBeNull()
  })

  it('returns a processing error code only for a recognised stored sentence', async () => {
    const context = await start()
    const missing = context.insert({
      ocrStatus: 'error',
      processingError: 'Das Original fehlt im Archiv.',
    })
    const legacy = context.insert({
      ocrStatus: 'error',
      processingError: 'Alter Fehlertext',
    })
    const withoutError = context.insert()

    for (const [id, fields] of [
      [
        missing,
        {
          processingError: 'Das Original fehlt im Archiv.',
          processingErrorCode: 'processing-original-missing',
        },
      ],
      [
        legacy,
        { processingError: 'Alter Fehlertext', processingErrorCode: null },
      ],
      [
        withoutError,
        {
          processingError: null,
          processingErrorCode: null,
          analysisErrorDetails: null,
        },
      ],
    ] as const) {
      const response = await context.send('GET', `/api/documents/${id}`)
      expect(response.statusCode).toBe(200)
      expect(response.json()).toMatchObject(fields)
    }
  })

  it('gives analysis details only for a failed analysis, and the general text without a code', async () => {
    const context = await start()
    const waiting = context.insert({ analysisStatus: 'pending' })
    const failed = context.insert({ analysisStatus: 'error' })
    context.sqlite
      .prepare(
        "UPDATE document SET analysis_error_code = 'rate_limit' WHERE id = ?",
      )
      .run(waiting)

    const pending = await context.send('GET', `/api/documents/${waiting}`)
    expect(pending.json()).toMatchObject({
      analysisError: null,
      analysisErrorDetails: null,
    })
    expect(pending.json()).not.toHaveProperty('analysisErrorCode')
    const general = await context.send('GET', `/api/documents/${failed}`)
    expect(general.json()).toMatchObject({
      analysisError: 'Die Auswertung ist fehlgeschlagen.',
      analysisErrorDetails: {
        code: 'unknown',
        automatic: true,
        sentBefore: false,
      },
    })
  })

  it('names the kind of a rejected request format and that it is not the letter', async () => {
    const context = await start()
    const rejected = context.insert({ analysisStatus: 'error' })
    context.sqlite
      .prepare('UPDATE document SET analysis_error_code = ? WHERE id = ?')
      .run('request_format', rejected)
    const response = await context.send('GET', `/api/documents/${rejected}`)
    expect(response.json<{ analysisError: string | null }>()).toMatchObject({
      analysisError:
        'Der KI-Anbieter hat die Anfrage abgelehnt, weil ihr Aufbau nicht zu seinen Regeln passt (Fehlerart: Anfrageformat). Das liegt nicht an diesem Brief, sondern an PostFuchs oder am eingestellten Modell. PostFuchs schickt den Brief deshalb nicht von selbst noch einmal und wartet auch mit den übrigen Briefen, auch über einen Neustart hinweg; nach einem Wechsel von Anbieter oder Modell versucht er es wieder, nach einem Update von PostFuchs hilft „Erneut versuchen“.',
    })
  })

  it('returns the current automatic setting with the stored analysis code', async () => {
    const context = await start()
    const id = context.insert({ analysisStatus: 'error' })
    context.sqlite
      .prepare(
        "UPDATE document SET analysis_error_code = 'rate_limit' WHERE id = ?",
      )
      .run(id)
    const changed = await context.send('PATCH', '/api/settings/ai/analysis', {
      payload: { automatic: false, delayMinutes: 0 },
    })
    expect(changed.statusCode).toBe(200)
    const response = await context.send('GET', `/api/documents/${id}`)
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      analysisError:
        'Der KI-Anbieter nimmt gerade keine weiteren Anfragen an. Starte die Analyse später mit „Erneut versuchen“.',
      analysisErrorDetails: {
        code: 'rate_limit',
        automatic: false,
        sentBefore: false,
      },
    })
  })

  it('treats tags differing only in case as one, also with umlauts', async () => {
    const context = await start()
    const upper = context.insert({ tags: ['Ärztin'] })
    const lower = context.insert({ tags: ['ärztin'] })
    context.insert({ tags: ['Arzt'] })
    expect(await ids(context, '?schlagwort=%C3%84RZTIN')).toEqual([
      lower,
      upper,
    ])

    const other = context.insert()
    const added = await context.send('POST', `/api/documents/${other}/tags`, {
      payload: { name: 'ÄRZTIN' },
    })
    expect(
      added.json<{ tags: { name: string }[] }>().tags.map(({ name }) => name),
    ).toEqual(['Ärztin'])
  })

  it('stays fast with 5,000 letters', async () => {
    const context = await start()
    context.sqlite.transaction(() => {
      for (let index = 0; index < 5000; index += 1) {
        context.insert({
          sender: `Absender ${index % 40}`,
          letterDate: `${2020 + (index % 7)}-0${(index % 9) + 1}-15`,
          summary: `Erfundener Brief Nummer ${index}`,
          ocrText: `Text ${index} Stichwort${index % 100}`,
          tags: [`Schlagwort ${index % 25}`],
        })
      }
    })()
    const started = performance.now()
    const first = await list(context)
    const search = await list(context, '?q=Stichwort7&jahr=2023')
    const deep = await list(context, '?seite=100&groesse=50')
    const filters = await context.send('GET', '/api/documents/filters')
    const elapsed = performance.now() - started
    expect(first.total).toBe(5000)
    expect(first.items).toHaveLength(50)
    expect(deep.items).toHaveLength(50)
    expect(search.total).toBeGreaterThan(0)
    expect(filters.statusCode).toBe(200)
    // Generous bound for slow CI machines; locally this takes a few ms.
    expect(elapsed).toBeLessThan(1500)
  })
})

describe('documents from "Altbestand"', () => {
  it('moves a document into legacy and returns the change in its details', async () => {
    const context = await start()
    const id = context.insert()

    const response = await context.send('PUT', `/api/documents/${id}/legacy`, {
      payload: { legacy: true },
    })
    const detail = await context.send('GET', `/api/documents/${id}`)

    expect(response.statusCode).toBe(200)
    expect(response.json<unknown>()).toMatchObject({ id, legacy: true })
    expect(detail.statusCode).toBe(200)
    expect(detail.json<unknown>()).toMatchObject({ id, legacy: true })
  })

  it.each([
    { input: 'a string', payload: { legacy: 'ja' } },
    { input: 'a missing field', payload: {} },
  ])('rejects $input as a legacy flag', async ({ payload }) => {
    const context = await start()
    const id = context.insert()

    const response = await context.send('PUT', `/api/documents/${id}/legacy`, {
      payload,
    })

    expect(response.statusCode).toBe(400)
  })

  it('returns not found when changing the legacy flag of an unknown document', async () => {
    const context = await start()

    const response = await context.send('PUT', '/api/documents/9999/legacy', {
      payload: { legacy: true },
    })

    expect(response.statusCode).toBe(404)
  })

  it('requires a CSRF token to change the legacy flag', async () => {
    const context = await start()
    const id = context.insert()

    const response = await context.send('PUT', `/api/documents/${id}/legacy`, {
      payload: { legacy: true },
      csrf: false,
    })

    expect(response.statusCode).toBe(403)
  })

  it('filters the filing list by legacy status and returns boolean flags', async () => {
    const context = await start()
    const olderLegacy = context.insert({
      legacy: true,
      letterDate: '2026-10-01',
    })
    const regular = context.insert({ letterDate: '2026-11-01' })
    const newerLegacy = context.insert({
      legacy: true,
      letterDate: '2026-10-29',
    })

    expect((await list(context, '?altbestand=ja')).items).toMatchObject([
      { id: newerLegacy, legacy: true },
      { id: olderLegacy, legacy: true },
    ])
    expect((await list(context, '?altbestand=nein')).items).toMatchObject([
      { id: regular, legacy: false },
    ])
  })

  it('rejects an invalid legacy filter', async () => {
    const context = await start()

    const response = await context.send('GET', '/api/documents?altbestand=1')

    expect(response.statusCode).toBe(400)
  })
})

describe('corrections', () => {
  it('keeps a correction, marks it as made by hand, and protects the letter', async () => {
    const context = await start()
    const id = context.insert({
      letterDate: '2026-01-01',
      docType: 'info',
      summary: 'Von der KI erkannt',
      sender: 'Falscher Absender',
    })
    context.sqlite
      .prepare(
        `UPDATE document SET uncertain_fields =
           '["letter_date","invoice_number","sender_name","document_type"]'
         WHERE id = ?`,
      )
      .run(id)
    const before = (await context.send('GET', `/api/documents/${id}`)).json<{
      letterDateState: string
    }>()
    expect(before.letterDateState).toBe('unsicher')

    const response = await context.send('PATCH', `/api/documents/${id}`, {
      payload: {
        letterDate: '2026-02-03',
        docType: 'mahnung',
        summary: '  Zweite Mahnung Wasser  ',
        senderName: 'Wasserverband Talaue',
      },
    })
    expect(response.statusCode).toBe(200)

    const detail = (await context.send('GET', `/api/documents/${id}`)).json<{
      letterDate: string
      letterDateState: string
      docType: string
      summary: string
      sender: { name: string }
      userFields: string[]
    }>()
    expect(detail.letterDate).toBe('2026-02-03')
    // A date typed by hand is no longer an uncertain reading.
    expect(detail.letterDateState).toBe('gelesen')
    expect(detail.docType).toBe('mahnung')
    expect(detail.summary).toBe('Zweite Mahnung Wasser')
    expect(detail.sender.name).toBe('Wasserverband Talaue')
    expect([...detail.userFields].sort()).toEqual([
      'doc_type',
      'letter_date',
      'sender',
      'summary',
    ])
    // Typed values are no longer uncertain readings; the rest stay uncertain.
    expect(
      context.sqlite
        .prepare('SELECT uncertain_fields FROM document WHERE id = ?')
        .pluck()
        .get(id),
    ).toBe('["invoice_number"]')
    expect(
      context.sqlite
        .prepare('SELECT origin FROM document WHERE id = ?')
        .pluck()
        .get(id),
    ).toBe('user')
    expect(
      context.sqlite
        .prepare('SELECT origin FROM sender WHERE name = ?')
        .pluck()
        .get('Wasserverband Talaue'),
    ).toBe('user')

    // The same sender typed differently is the same sender.
    const other = context.insert()
    await context.send('PATCH', `/api/documents/${other}`, {
      payload: { senderName: 'wasserverband  TALAUE' },
    })
    expect(
      context.sqlite.prepare('SELECT count(*) FROM sender').pluck().get(),
    ).toBe(2)
    // Same rule as the analysis: a legal form does not make another sender.
    const withLegalForm = context.insert()
    await context.send('PATCH', `/api/documents/${withLegalForm}`, {
      payload: { senderName: 'Wasserverband Talaue e. V.' },
    })
    expect(
      context.sqlite.prepare('SELECT count(*) FROM sender').pluck().get(),
    ).toBe(2)

    // Correcting only one field marks only that one.
    const single = context.insert()
    const singleResponse = await context.send(
      'PATCH',
      `/api/documents/${single}`,
      { payload: { summary: '' } },
    )
    expect(
      singleResponse.json<{ userFields: string[]; summary: null }>(),
    ).toMatchObject({ userFields: ['summary'], summary: null })
  })

  it('rejects invalid corrections and requests without CSRF token', async () => {
    const context = await start()
    const id = context.insert({ summary: 'Unverändert' })
    for (const payload of [
      { letterDate: '2026-13-01' },
      { docType: 'brief' },
      {},
      { origin: 'user' },
      // Only a legal form: no sender to file the letter under.
      { senderName: 'GmbH' },
      { senderName: 'e. V.' },
    ]) {
      const response = await context.send('PATCH', `/api/documents/${id}`, {
        payload,
      })
      expect(response.statusCode, JSON.stringify(payload)).toBe(400)
    }
    const withoutToken = await context.send('PATCH', `/api/documents/${id}`, {
      payload: { summary: 'Fremd' },
      csrf: false,
    })
    expect(withoutToken.statusCode).toBe(403)
    expect(
      (
        await context.send('PATCH', '/api/documents/999', {
          payload: { summary: 'x' },
        })
      ).statusCode,
    ).toBe(404)
    expect(
      context.sqlite
        .prepare(
          'SELECT summary || origin || user_fields FROM document WHERE id = ?',
        )
        .pluck()
        .get(id),
    ).toBe('Unverändertai[]')
  })

  it('adds and removes tags by hand', async () => {
    const context = await start()
    const id = context.insert({ tags: ['Strom'] })

    const added = await context.send('POST', `/api/documents/${id}/tags`, {
      payload: { name: ' Nebenkosten ' },
    })
    expect(added.statusCode).toBe(200)
    // An existing tag is reused regardless of case; the AI link becomes the user's.
    const confirmed = await context.send('POST', `/api/documents/${id}/tags`, {
      payload: { name: 'strom' },
    })
    const tags = confirmed.json<{
      tags: { id: number; name: string; origin: string }[]
      userFields: string[]
    }>()
    expect(tags.tags.map(({ name, origin }) => [name, origin])).toEqual([
      ['Nebenkosten', 'user'],
      ['Strom', 'user'],
    ])
    expect(tags.userFields).toEqual(['tags'])
    expect(
      context.sqlite.prepare('SELECT count(*) FROM tag').pluck().get(),
    ).toBe(2)

    const strom = tags.tags.find(({ name }) => name === 'Strom')!.id
    const removed = await context.send(
      'DELETE',
      `/api/documents/${id}/tags/${strom}`,
    )
    expect(
      removed.json<{ tags: { name: string }[] }>().tags.map(({ name }) => name),
    ).toEqual(['Nebenkosten'])
    // Removing a tag the letter does not have changes nothing, not even the marks.
    const other = context.insert({ tags: ['Strom'] })
    const unchanged = await context.send(
      'DELETE',
      `/api/documents/${other}/tags/${strom + 99}`,
    )
    expect(unchanged.statusCode).toBe(200)
    expect(
      unchanged
        .json<{ tags: { name: string }[] }>()
        .tags.map(({ name }) => name),
    ).toEqual(['Strom'])
    expect(
      (await context.send('DELETE', `/api/documents/999/tags/${strom}`))
        .statusCode,
    ).toBe(404)
    expect(
      context.sqlite
        .prepare('SELECT user_fields FROM document WHERE id = ?')
        .pluck()
        .get(other),
    ).toBe('[]')
    expect(
      (
        await context.send('POST', `/api/documents/${id}/tags`, {
          payload: { name: '   ' },
        })
      ).statusCode,
    ).toBe(400)
  })

  it('assigns visible tags of any stored length by ID and limits new names', async () => {
    const { send, insert } = await start()
    const first = 'A'.repeat(101)
    const second = 'B'.repeat(200)
    const third = 'C'.repeat(350)
    insert({ tags: [first, second, third] })
    const id = insert()
    const path = `/api/documents/${id}/tags`
    for (const tagId of [1, 2, 3])
      expect(
        (await send('POST', path, { payload: { tagId } })).statusCode,
      ).toBe(200)
    for (const payload of [
      { name: first },
      { newName: first },
      { newName: 'D'.repeat(101) },
    ])
      expect((await send('POST', path, { payload })).statusCode).toBe(400)

    const added = await send('POST', path, {
      payload: { newName: 'D'.repeat(100) },
    })
    expect(added.statusCode).toBe(200)
    expect(added.json()).toMatchObject({
      tags: [
        { id: 1, name: first, origin: 'user' },
        { id: 2, name: second, origin: 'user' },
        { id: 3, name: third, origin: 'user' },
        { id: 4, name: 'D'.repeat(100), origin: 'user' },
      ],
      folders: [],
      userFields: ['tags'],
    })
  })

  it('does not turn a stale tag removal into a folder removal for the whole case', async () => {
    const { send, insert, insertCase } = await start()
    const caseId = insertCase('Wohnung')
    insert({ caseId })
    insert({ caseId })
    const tagged = await send('POST', '/api/documents/1/tags', {
      payload: { newName: 'Haus' },
    })
    expect(tagged.json()).toMatchObject({
      tags: [{ id: 1, name: 'Haus', origin: 'user' }],
      folders: [],
    })
    const folder = await send('POST', '/api/folders', {
      payload: { name: 'HAUS', color: 'blau', aiFiling: false },
    })
    expect(folder.statusCode).toBe(201)
    const first = () => send('GET', '/api/documents/1')
    const second = () => send('GET', '/api/documents/2')
    const hand = { id: 1, name: 'Haus', filedBy: 'user' }
    const inherited = { id: 1, name: 'Haus', filedBy: 'case' }
    expect((await first()).json()).toMatchObject({ tags: [], folders: [hand] })
    expect((await second()).json()).toMatchObject({
      tags: [],
      folders: [inherited],
    })

    for (const path of [
      '/api/documents/1/tags/1?ifKind=tag',
      '/api/documents/2/tags/1?ifKind=tag',
    ]) {
      const stale = await send('DELETE', path)
      expect(stale.statusCode).toBe(409)
      expect(stale.json()).toMatchObject({ code: 'tag-unavailable' })
    }
    const invalid = await send(
      'DELETE',
      '/api/documents/1/tags/1?ifKind=unknown',
    )
    expect(invalid.statusCode).toBe(400)
    expect((await first()).json()).toMatchObject({
      folders: [hand],
      removedFolders: [],
    })
    expect((await second()).json()).toMatchObject({
      folders: [inherited],
      removedFolders: [],
      userFields: [],
    })

    const removed = await send('DELETE', '/api/documents/1/folders/1')
    expect(removed.statusCode).toBe(204)
    expect((await first()).json()).toMatchObject({
      folders: [],
      removedFolders: [{ id: 1, name: 'Haus' }],
    })
    expect((await second()).json()).toMatchObject({
      folders: [],
      removedFolders: [],
    })
  })

  it('uses the selected tag even with older namesakes and allows unused tags', async () => {
    const { send, sqlite, insert } = await start()
    const id = insert()
    sqlite.exec(`
      INSERT INTO tag (id, name, shelf_position) VALUES
        (1, 'HAUS', 1), (2, 'haus', NULL), (3, 'Haus', NULL);
    `)
    const added = await send('POST', `/api/documents/${id}/tags`, {
      payload: { tagId: 3 },
    })
    expect(added.statusCode).toBe(200)
    expect(added.json()).toMatchObject({
      folders: [],
      tags: [{ id: 3, name: 'Haus', origin: 'user' }],
    })
    const removed = await send(
      'DELETE',
      `/api/documents/${id}/tags/3?ifKind=tag`,
    )
    expect(removed.statusCode).toBe(200)
    expect(removed.json()).toMatchObject({
      tags: [],
      folders: [],
      removedFolders: [],
    })
  })

  it('rejects stale choices and a new name taken by a folder without changing the letter', async () => {
    const { send, sqlite, insert } = await start()
    const privateId = insert({ source: 'privat', tags: ['Haus'] })
    const trashed = insert({ tags: ['Alt'] })
    const target = insert()
    sqlite.exec("INSERT INTO tag (id, name) VALUES (3, 'Wasser')")
    const before = await send('GET', '/api/documents/filters')
    expect(before.json()).toMatchObject({
      tags: [
        { id: 2, name: 'Alt' },
        { id: 1, name: 'Haus' },
        { id: 3, name: 'Wasser' },
      ],
    })
    const folder = await send('POST', '/api/folders', {
      payload: { name: 'Haus', color: 'blau', aiFiling: false },
    })
    expect(folder.statusCode).toBe(201)
    sqlite
      .prepare(
        'UPDATE document SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?',
      )
      .run(trashed)
    sqlite.exec(
      "DELETE FROM tag WHERE id = 3; INSERT INTO tag (id, name) VALUES (4, 'Wasser')",
    )
    for (const payload of [
      { tagId: 1 },
      { tagId: 2 },
      { tagId: 3 },
      { newName: 'haus' },
    ]) {
      const response = await send('POST', `/api/documents/${target}/tags`, {
        payload,
      })
      expect(response.statusCode).toBe(409)
      expect(response.json()).toMatchObject({ code: 'tag-unavailable' })
    }
    expect(
      (await send('GET', `/api/documents/${target}`)).json(),
    ).toMatchObject({
      tags: [],
      folders: [],
      userFields: [],
    })
    expect(
      (await send('GET', `/api/documents/${privateId}`)).json(),
    ).toMatchObject({
      tags: [{ id: 1, name: 'Haus', origin: 'ai' }],
      folders: [],
    })
    const removed = await send(
      'DELETE',
      `/api/documents/${privateId}/tags/1?ifKind=tag`,
    )
    expect(removed.json()).toMatchObject({
      tags: [],
      folders: [],
      removedFolders: [],
    })
    const legacy = await send('POST', `/api/documents/${target}/tags`, {
      payload: { name: 'haus' },
    })
    expect(legacy.json()).toMatchObject({
      tags: [],
      folders: [{ id: 1, name: 'Haus', filedBy: 'user' }],
    })
    const oldEditor = await send('DELETE', `/api/documents/${target}/tags/1`)
    expect(oldEditor.json()).toMatchObject({
      folders: [],
      removedFolders: [{ id: 1, name: 'Haus' }],
    })
  })

  it('assigns a letter to an existing or a new case and shows its letters', async () => {
    const context = await start()
    const caseId = context.insertCase('Wasser Abrechnung')
    const first = context.insert({ caseId, summary: 'Rechnung Wasser' })
    const second = context.insert({ sender: 'Wasserverband' })

    const assigned = await context.send(
      'PUT',
      `/api/documents/${second}/case`,
      {
        payload: { caseId },
      },
    )
    expect(assigned.statusCode).toBe(200)
    const detail = assigned.json<{
      case: { id: number; title: string; documents: { id: number }[] }
      userFields: string[]
    }>()
    expect(detail.case.title).toBe('Wasser Abrechnung')
    expect(detail.case.documents.map(({ id }) => id).sort()).toEqual(
      [first, second].sort(),
    )
    expect(detail.userFields).toEqual(['case'])

    const created = await context.send('PUT', `/api/documents/${second}/case`, {
      payload: { title: 'Neuer Vorgang' },
    })
    expect(created.json<{ case: { title: string } }>().case.title).toBe(
      'Neuer Vorgang',
    )
    expect(
      context.sqlite
        .prepare('SELECT origin FROM "case" WHERE title = ?')
        .pluck()
        .get('Neuer Vorgang'),
    ).toBe('user')

    const cleared = await context.send('PUT', `/api/documents/${second}/case`, {
      payload: { caseId: null },
    })
    expect(cleared.json<{ case: null }>().case).toBe(null)
    expect(
      (
        await context.send('PUT', `/api/documents/${second}/case`, {
          payload: { caseId: 999 },
        })
      ).statusCode,
    ).toBe(400)
  })

  it('starts failed letters again, but never analyzes private ones', async () => {
    const context = await start({ analysisConfigured: true })
    const ocrFailed = context.insert({
      ocrStatus: 'error',
      processingError: 'Die Texterkennung ist fehlgeschlagen.',
    })
    const analysisFailed = context.insert({
      analysisStatus: 'error',
      processingError: 'Alter Fehlertext',
    })
    // Retries used up, as the analysis worker leaves them: no automatic retry.
    context.sqlite
      .prepare(
        `UPDATE document SET analysis_attempts = 3,
           analysis_error_code = 'server_error', analysis_next_attempt_at = NULL
         WHERE id = ?`,
      )
      .run(analysisFailed)
    const done = context.insert()

    const first = await context.retry(ocrFailed)
    expect(first.json<unknown>()).toMatchObject({
      ocrStatus: 'pending',
      processingError: null,
      processingErrorCode: null,
      status: 'in-arbeit',
    })
    const second = await context.retry(analysisFailed)
    expect(second.json<unknown>()).toMatchObject({
      analysisStatus: 'pending',
      processingError: null,
      processingErrorCode: null,
    })
    // A fresh start: the worker picks the letter up at once.
    expect(
      context.sqlite
        .prepare(
          `SELECT analysis_attempts AS attempts, analysis_error_code AS code,
             analysis_next_attempt_at AS nextAttempt
           FROM document WHERE id = ?`,
        )
        .get(analysisFailed),
    ).toEqual({ attempts: 0, code: null, nextAttempt: null })
    expect((await context.retry(done)).statusCode).toBe(409)

    const privat = context.insert({ source: 'privat' })
    const response = await context.send('GET', `/api/documents/${privat}`)
    expect(response.json<unknown>()).toMatchObject({
      canRetry: false,
      analysisStatus: 'skipped',
    })
    expect((await context.retry(privat)).statusCode).toBe(409)
  })

  it('offers no analysis retry without an API key', async () => {
    const context = await start()
    const failed = context.insert({ analysisStatus: 'error' })
    expect(
      (await context.send('GET', `/api/documents/${failed}`)).json<unknown>(),
    ).toMatchObject({ canRetry: false })
    expect((await context.retry(failed)).statusCode).toBe(409)
  })
})

describe('PDF delivery', () => {
  it('serves the searchable PDF, falls back to the original, and serves page images', async () => {
    const context = await start()
    const searchable = textPdf(['Durchsuchbar'])
    const original = textPdf(['Original'])
    const withOcr = context.insert({
      originalPath: `${letterFolder('a')}/original.pdf`,
      ocrPath: `${letterFolder('a')}/durchsuchbar.pdf`,
      pageCount: 2,
    })
    context.archiveFile(`${letterFolder('a')}/original.pdf`, original)
    context.archiveFile(`${letterFolder('a')}/durchsuchbar.pdf`, searchable)
    context.archiveFile(
      `${letterFolder('a')}/seiten/seite-002.jpg`,
      'seite zwei',
    )
    // A leftover image beyond the page count is never served.
    context.archiveFile(`${letterFolder('a')}/seiten/seite-003.jpg`, 'veraltet')
    const pending = context.insert({
      originalPath: `${letterFolder('b')}/original.pdf`,
      ocrStatus: 'pending',
      analysisStatus: 'pending',
    })
    context.archiveFile(`${letterFolder('b')}/original.pdf`, original)

    const pdf = await context.send('GET', `/api/documents/${withOcr}/pdf`)
    expect(pdf.statusCode).toBe(200)
    expect(pdf.headers['content-type']).toBe('application/pdf')
    expect(pdf.headers['content-disposition']).toBe(
      `inline; filename="brief-${withOcr}.pdf"`,
    )
    expect(pdf.headers['x-content-type-options']).toBe('nosniff')
    expect(pdf.headers['cache-control']).toBe('no-store')
    expect(pdf.rawPayload.equals(searchable)).toBe(true)

    const fallback = await context.send('GET', `/api/documents/${pending}/pdf`)
    expect(fallback.rawPayload.equals(original)).toBe(true)

    // Searchable copy lost (e.g. only originals restored): the original shows.
    const lostCopy = context.insert({
      originalPath: `${letterFolder('c')}/original.pdf`,
      ocrPath: `${letterFolder('c')}/durchsuchbar.pdf`,
    })
    context.archiveFile(`${letterFolder('c')}/original.pdf`, original)
    const restored = await context.send('GET', `/api/documents/${lostCopy}/pdf`)
    expect(restored.statusCode).toBe(200)
    expect(restored.rawPayload.equals(original)).toBe(true)

    const image = await context.send('GET', `/api/documents/${withOcr}/pages/2`)
    expect(image.statusCode).toBe(200)
    expect(image.headers['content-type']).toBe('image/jpeg')
    expect(image.body).toBe('seite zwei')
    for (const url of [
      `/api/documents/${withOcr}/pages/3`,
      `/api/documents/${withOcr}/pages/0`,
      `/api/documents/${withOcr}/pages/..%2F..%2Foriginal.pdf`,
      `/api/documents/${pending}/pages/1`,
      '/api/documents/999/pdf',
    ]) {
      expect((await context.send('GET', url)).statusCode, url).toBe(404)
    }
  })

  it('never serves files outside the archive, through links, or non-PDF originals', async () => {
    const context = await start()
    const { archiveDir, dataDir } = context.config
    const secret = join(dataDir, 'original.pdf')
    const secretOcr = join(dataDir, 'durchsuchbar.pdf')
    const secretPdf = textPdf(['geheim'])
    writeFileSync(secret, secretPdf)
    writeFileSync(secretOcr, secretPdf)

    const traversal = context.insert({
      originalPath: relative(archiveDir, secret),
      ocrStatus: 'pending',
    })
    const absolute = context.insert({
      ocrPath: secret,
      originalPath: `${letterFolder('c')}/original.pdf`,
    })
    const linkedFile = context.insert({
      originalPath: `${letterFolder('d')}/original.pdf`,
      ocrStatus: 'pending',
    })
    mkdirSync(join(context.config.archiveDir, letterFolder('d')), {
      recursive: true,
    })
    symlinkSync(
      secret,
      join(context.config.archiveDir, `${letterFolder('d')}/original.pdf`),
    )
    const linkedFolder = context.insert({
      originalPath: `${letterFolder('e')}/original.pdf`,
      ocrStatus: 'pending',
    })
    mkdirSync(join(context.config.dataDir, 'e'))
    writeFileSync(join(context.config.dataDir, 'e', 'original.pdf'), '%PDF- x')
    symlinkSync(
      join(context.config.dataDir, 'e'),
      join(context.config.archiveDir, letterFolder('e')),
    )
    const binary = context.insert({
      originalPath: `${letterFolder('f')}/original.bin`,
      ocrStatus: 'error',
    })
    context.archiveFile(`${letterFolder('f')}/original.bin`, 'kein pdf')
    // The searchable copy is taken as stored, so its path is checked too.
    const ocrTraversal = context.insert({
      originalPath: `${letterFolder('g')}/original.pdf`,
      ocrPath: relative(archiveDir, secretOcr),
    })

    for (const id of [
      traversal,
      absolute,
      linkedFile,
      linkedFolder,
      binary,
      ocrTraversal,
    ]) {
      const response = await context.send('GET', `/api/documents/${id}/pdf`)
      expect(response.statusCode, String(id)).toBe(404)
      expect(response.body).not.toContain('geheim')
    }

    // A second hard link could point at any file of the same file system.
    const hardLinked = context.insert({
      originalPath: `${letterFolder('i')}/original.pdf`,
      ocrStatus: 'pending',
    })
    mkdirSync(join(context.config.archiveDir, letterFolder('i')), {
      recursive: true,
    })
    linkSync(
      secret,
      join(context.config.archiveDir, `${letterFolder('i')}/original.pdf`),
    )
    const hardLinkResponse = await context.send(
      'GET',
      `/api/documents/${hardLinked}/pdf`,
    )
    expect(hardLinkResponse.statusCode).toBe(404)
    expect(hardLinkResponse.body).not.toContain('geheim')

    // Page images behind a linked folder are not served either.
    const linkedPages = context.insert({
      originalPath: `${letterFolder('h')}/original.pdf`,
      pageCount: 1,
    })
    mkdirSync(join(context.config.dataDir, 'seiten'))
    writeFileSync(
      join(context.config.dataDir, 'seiten', 'seite-001.jpg'),
      'geheim',
    )
    mkdirSync(join(context.config.archiveDir, letterFolder('h')), {
      recursive: true,
    })
    symlinkSync(
      join(context.config.dataDir, 'seiten'),
      join(context.config.archiveDir, `${letterFolder('h')}/seiten`),
    )
    const page = await context.send(
      'GET',
      `/api/documents/${linkedPages}/pages/1`,
    )
    expect(page.statusCode).toBe(404)
    expect(page.body).not.toContain('geheim')
  })

  it('never opens a stored path outside the archive for delivery', async () => {
    const { POSTFUCHS_ARCHIVE_DIR: archiveDir, POSTFUCHS_DATA_DIR: dataDir } =
      tempEnvironment()
    mkdirSync(dataDir, { recursive: true })
    const secret = join(dataDir, 'original.pdf')
    writeFileSync(secret, textPdf(['geheim']))
    for (const storedPath of [
      secret,
      relative(archiveDir, secret),
      `2026/11/${'a'.repeat(64)}/../../../../${relative(dirname(archiveDir), secret)}`,
    ]) {
      expect(await openArchiveFile(archiveDir, storedPath), storedPath).toBe(
        undefined,
      )
    }
  })

  it("never serves another letter's files for a wrong stored path", async () => {
    const context = await start()
    const own = textPdf(['Eigenes Original'])
    const foreign = textPdf(['Fremder Brief im Papierkorb'])
    // The files of another letter, e.g. one in the trash.
    context.archiveFile(`${letterFolder('fremd')}/durchsuchbar.pdf`, foreign)
    context.archiveFile(`${letterFolder('fremd')}/original.pdf`, foreign)
    context.archiveFile(
      `${letterFolder('fremd')}/seiten/seite-001.jpg`,
      'fremde seite',
    )

    // Its searchable copy points into the other folder: its own original is
    // served instead.
    const wrongCopy = context.insert({
      originalPath: `${letterFolder('eigen')}/original.pdf`,
      ocrPath: `${letterFolder('fremd')}/durchsuchbar.pdf`,
      pageCount: 1,
    })
    context.archiveFile(`${letterFolder('eigen')}/original.pdf`, own)
    const served = await context.send('GET', `/api/documents/${wrongCopy}/pdf`)
    expect(served.statusCode).toBe(200)
    expect(served.rawPayload.equals(own)).toBe(true)

    // Its original lies in the other folder (and so would its pages).
    const wrongOriginal = context.insert({
      originalPath: `${letterFolder('fremd')}/original.pdf`,
      pageCount: 1,
    })
    context.sqlite
      .prepare('UPDATE document SET sha256 = ? WHERE id = ?')
      .run('e'.repeat(64), wrongOriginal)
    for (const url of [
      `/api/documents/${wrongOriginal}/pdf`,
      `/api/documents/${wrongOriginal}/pages/1`,
      `/api/documents/${wrongOriginal}/pages/1/large`,
    ]) {
      const response = await context.send('GET', url)
      expect(response.statusCode, url).toBe(404)
      expect(response.body, url).not.toContain('Fremder Brief')
      expect(response.body, url).not.toContain('fremde seite')
    }
  })

  it('serves nothing once the archive folder is replaced by a link', async () => {
    const context = await start()
    const { archiveDir, dataDir } = context.config
    const id = context.insert({
      originalPath: `${letterFolder('a')}/original.pdf`,
      ocrPath: `${letterFolder('a')}/durchsuchbar.pdf`,
      pageCount: 1,
    })
    context.archiveFile(`${letterFolder('a')}/original.pdf`, textPdf(['Echt']))
    // A tree elsewhere with files at the same places.
    const elsewhere = join(dataDir, 'anderswo')
    for (const name of ['original.pdf', 'durchsuchbar.pdf']) {
      mkdirSync(join(elsewhere, letterFolder('a'), 'seiten'), {
        recursive: true,
      })
      writeFileSync(
        join(elsewhere, letterFolder('a'), name),
        textPdf(['geheim']),
      )
    }
    writeFileSync(
      join(elsewhere, letterFolder('a'), 'seiten', 'seite-001.jpg'),
      'geheim',
    )
    renameSync(archiveDir, `${archiveDir}-vorher`)
    symlinkSync(elsewhere, archiveDir)

    for (const url of [
      `/api/documents/${id}/pdf`,
      `/api/documents/${id}/pages/1`,
      `/api/documents/${id}/pages/1/large`,
    ]) {
      const response = await context.send('GET', url)
      expect(response.statusCode, url).toBe(404)
      expect(response.body, url).not.toContain('geheim')
    }
  })
})

describe('upload', () => {
  const pdfHeaders = { 'content-type': 'application/pdf' }

  it('puts an uploaded PDF into the scan folder under a safe name', async () => {
    const context = await start()
    const content = textPdf(['Hochgeladener Brief'])
    const response = await context.send('POST', '/api/uploads', {
      payload: content,
      headers: {
        ...pdfHeaders,
        'x-file-name': encodeURIComponent('../Ablage/Brief vom Amt\u202e.pdf'),
      },
    })
    expect(response.statusCode).toBe(202)
    const { fileName, source } = response.json<{
      fileName: string
      source: string
    }>()
    expect(source).toBe('scan')
    expect(fileName).toMatch(/^Brief vom Amt_-[0-9a-f]{8}\.pdf$/u)
    expect(visible(context.config.scanDir)).toEqual([fileName])
    expect(
      readFileSync(join(context.config.scanDir, fileName)).equals(content),
    ).toBe(true)
    expect(visible(context.config.scanPrivateDir)).toEqual([])
  })

  it('puts a private upload into the private scan folder', async () => {
    const context = await start()
    const response = await context.send('POST', '/api/uploads?privat=1', {
      payload: textPdf(['Privat']),
      headers: { ...pdfHeaders, 'x-file-name': '.versteckt.pdf' },
    })
    expect(response.statusCode).toBe(202)
    const [name] = visible(context.config.scanPrivateDir)
    expect(name).toMatch(/^versteckt-[0-9a-f]{8}\.pdf$/u)
    expect(visible(context.config.scanDir)).toEqual([])
  })

  it('refuses unclear private flags instead of sending to the scan folder', async () => {
    const context = await start()
    for (const query of [
      'privat=true',
      'privat=ja',
      'privat=1&privat=1',
      'x=1',
    ]) {
      const response = await context.send('POST', `/api/uploads?${query}`, {
        payload: textPdf(['Privat']),
        headers: pdfHeaders,
      })
      expect(response.statusCode, query).toBe(400)
    }
    expect(visible(context.config.scanDir)).toEqual([])
    expect(visible(context.config.scanPrivateDir)).toEqual([])
  })

  it('never writes a private upload into the scan folder behind a link', async () => {
    const context = await start()
    rmSync(context.config.scanPrivateDir, { recursive: true })
    symlinkSync(context.config.scanDir, context.config.scanPrivateDir)
    const response = await context.send('POST', '/api/uploads?privat=1', {
      payload: textPdf(['Privat']),
      headers: pdfHeaders,
    })
    expect(response.statusCode).toBe(503)
    expect(readdirSync(context.config.scanDir)).toEqual([])
  })

  it('rejects other files, empty or oversized ones, and requests without CSRF token', async () => {
    const context = await start()
    const cases: [
      InjectOptions['payload'],
      Record<string, string>,
      number,
      { code: string; params?: { maxMb: number } },
    ][] = [
      ['Hallo, kein PDF', pdfHeaders, 415, { code: 'not-pdf' }],
      ['', pdfHeaders, 415, { code: 'empty-pdf' }],
      // Shorter than the PDF signature, but a correct start of it.
      ['%PD', pdfHeaders, 415, { code: 'not-pdf' }],
      [
        textPdf(['x']),
        { 'content-type': 'image/png' },
        415,
        { code: 'request-failed' },
      ],
      [
        Buffer.alloc(50 * 1024 * 1024 + 1, 0x25),
        pdfHeaders,
        413,
        { code: 'pdf-too-large', params: { maxMb: 50 } },
      ],
    ]
    for (const [payload, headers, status, fields] of cases) {
      const response = await context.send('POST', '/api/uploads', {
        payload,
        headers,
      })
      expect(response.statusCode).toBe(status)
      expect(response.json()).toMatchObject(fields)
    }
    const withoutToken = await context.send('POST', '/api/uploads', {
      payload: textPdf(['x']),
      headers: pdfHeaders,
      csrf: false,
    })
    expect(withoutToken.statusCode).toBe(403)
    // Not even a hidden partial file stays behind.
    expect(readdirSync(context.config.scanDir)).not.toContainEqual(
      expect.stringMatching(/^\.postfuchs-upload-/u),
    )
    expect(visible(context.config.scanDir)).toEqual([])
  })
})

describe('receiving an upload', () => {
  it('shortens long names to fit file systems and network shares', () => {
    const name = uploadFileName(
      encodeURIComponent(`${'書'.repeat(150)}.pdf`),
      'abcd1234',
    )
    // 66 characters of 3 bytes each fit into 200 bytes.
    expect(name).toBe(`${'書'.repeat(66)}-abcd1234.pdf`)
    expect(uploadFileName(undefined, 'abcd1234')).toBe(
      'Hochgeladen-abcd1234.pdf',
    )
  })

  it('cleans extremely long names in linear time (#83)', () => {
    const slow: string[] = []
    const cases: [string, string][] = [
      [`a${' '.repeat(200000)}b.pdf`, 'a-abcd1234.pdf'],
      [`a${' '.repeat(200000)}`, 'a-abcd1234.pdf'],
      [`${'.'.repeat(200000)}.pdf`, 'Hochgeladen-abcd1234.pdf'],
      [`${'.'.repeat(200000)}x`, 'x-abcd1234.pdf'],
      [`a${'. '.repeat(100000)}`, 'a-abcd1234.pdf'],
    ]
    for (const [raw, expected] of cases) {
      const start = performance.now()
      const name = uploadFileName(encodeURIComponent(raw), 'abcd1234')
      if (performance.now() - start > 200) slow.push(raw.slice(0, 5))
      expect(name).toBe(expected)
    }
    expect(slow).toEqual([])
  })

  it('removes partial files that an interrupted upload left behind', async () => {
    const { POSTFUCHS_SCAN_DIR: directory } = tempEnvironment()
    const stale = join(directory, '.postfuchs-upload-0123456789abcdef.part')
    const fresh = join(directory, '.postfuchs-upload-fedcba9876543210.part')
    writeFileSync(stale, '%PDF-alt')
    writeFileSync(fresh, '%PDF-laufend')
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
    utimesSync(stale, twoHoursAgo, twoHoursAgo)

    const name = await receiveUpload(
      Readable.from([Buffer.from('%PDF-1.4\n')]),
      directory,
      'Brief.pdf',
      1000,
    )
    expect(readdirSync(directory).sort()).toEqual(
      [name, '.postfuchs-upload-fedcba9876543210.part'].sort(),
    )
  })

  it('keeps the file hidden from the scanner until it is complete', async () => {
    const { POSTFUCHS_SCAN_DIR: directory } = tempEnvironment()
    const seen: string[][] = []
    const body = Readable.from(
      (function* () {
        yield Buffer.from('%PDF-1.4\n')
        seen.push(visible(directory))
        yield Buffer.from('Inhalt\n%%EOF\n')
        seen.push(visible(directory))
      })(),
    )
    const name = await receiveUpload(body, directory, 'Brief.pdf', 1000)
    expect(seen).toEqual([[], []])
    expect(visible(directory)).toEqual([name])
    expect(readdirSync(directory)).toEqual([name])
  })

  it('stops at the size limit even without a declared length', async () => {
    const { POSTFUCHS_SCAN_DIR: directory } = tempEnvironment()
    const body = Readable.from([
      Buffer.from('%PDF-1.4\n'),
      Buffer.alloc(20, 0x41),
    ])
    await expect(
      receiveUpload(body, directory, 'Groß.pdf', 16),
    ).rejects.toThrow('TOO_LARGE')
    expect(readdirSync(directory)).toEqual([])
  })
  it('leaves the request open when it stops early, so the answer still arrives', async () => {
    const { POSTFUCHS_SCAN_DIR: directory } = tempEnvironment()
    const body = new PassThrough()
    body.write('Kein PDF, und es kommt noch mehr')
    await expect(
      receiveUpload(body, directory, 'Brief.pdf', 1000),
    ).rejects.toThrow('NOT_PDF')
    expect(body.destroyed).toBe(false)
    body.destroy()
  })

  it('removes a finished file that did not end up in the checked folder', async () => {
    const { POSTFUCHS_SCAN_DIR: checked, POSTFUCHS_SCAN_PRIVATE_DIR: other } =
      tempEnvironment()
    const folder = await openFile(checked)
    onTestFinished(() => folder.close())
    // As if the path had been swapped for another folder meanwhile.
    const elsewhere = join(other, 'Brief-0123abcd.pdf')
    writeFileSync(elsewhere, '%PDF-1.4')
    await expect(
      checkPlacement(elsewhere, folder, identityOf(elsewhere)),
    ).rejects.toThrow('UNAVAILABLE')
    expect(readdirSync(other)).toEqual([])
    // A second link (e.g. to a file outside) is not accepted either.
    const linked = join(checked, 'Brief-4567cdef.pdf')
    writeFileSync(join(other, 'fremd.pdf'), '%PDF-1.4')
    linkSync(join(other, 'fremd.pdf'), linked)
    await expect(
      checkPlacement(linked, folder, identityOf(linked)),
    ).rejects.toThrow('UNAVAILABLE')
    expect(readdirSync(checked)).toEqual([])
    // Another file than the one written and checked, in the right place.
    const written = join(checked, '.geschrieben')
    writeFileSync(written, '%PDF-1.4')
    const replaced = join(checked, 'Brief-0a1b2c3d.pdf')
    writeFileSync(replaced, '%PDF-1.4')
    await expect(
      checkPlacement(replaced, folder, identityOf(written)),
    ).rejects.toThrow('UNAVAILABLE')
    expect(readdirSync(checked)).toEqual(['.geschrieben'])
    rmSync(written)
    // The right file in the right place passes.
    const placed = join(checked, 'Brief-89abcdef.pdf')
    writeFileSync(placed, '%PDF-1.4')
    await expect(
      checkPlacement(placed, folder, identityOf(placed)),
    ).resolves.toBeUndefined()
  })

  it('never publishes another file put under the temporary name meanwhile', async () => {
    const { POSTFUCHS_SCAN_DIR: directory } = tempEnvironment()
    const aside = join(dirname(directory), 'beiseite.part')
    const checked = textPdf(['Hochgeladener Brief'])
    // The last chunk is sent, then the temporary file is renamed away and
    // another file takes its name before the upload is published.
    async function* body() {
      yield checked
      const [temporary] = readdirSync(directory).filter((name) =>
        name.endsWith('.part'),
      )
      if (!temporary) throw new Error('no temporary file')
      renameSync(join(directory, temporary), aside)
      writeFileSync(join(directory, temporary), textPdf(['Untergeschoben']))
    }
    await expect(
      receiveUpload(Readable.from(body()), directory, 'Brief.pdf', 1_000_000),
    ).rejects.toThrow('UNAVAILABLE')
    expect(readdirSync(directory)).toEqual([])
    // What was written and checked is still the uploaded letter.
    expect(readFileSync(aside).equals(checked)).toBe(true)
  })

  it('removes the partial file of a finished upload at once', async () => {
    const { POSTFUCHS_SCAN_DIR: directory } = tempEnvironment()
    // A crash right after the final name was linked: two links, both fresh.
    const leftover = join(directory, '.postfuchs-upload-0123456789abcdef.part')
    writeFileSync(leftover, '%PDF-1.4')
    linkSync(leftover, join(directory, 'Brief-0123abcd.pdf'))
    const running = join(directory, '.postfuchs-upload-fedcba9876543210.part')
    writeFileSync(running, '%PDF-laufend')
    await removeStaleUploads(directory)
    expect(readdirSync(directory).sort()).toEqual(
      ['.postfuchs-upload-fedcba9876543210.part', 'Brief-0123abcd.pdf'].sort(),
    )
  })

  it('refuses a folder that is the same as another configured one', async () => {
    const { POSTFUCHS_SCAN_DIR: directory } = tempEnvironment()
    // The same folder under another name (as after a remount mix-up).
    const sameFolder = `${directory}/.`
    await expect(
      receiveUpload(
        Readable.from([Buffer.from('%PDF-1.4\n')]),
        directory,
        'Privat.pdf',
        1000,
        [sameFolder],
      ),
    ).rejects.toThrow('UNAVAILABLE')
    expect(readdirSync(directory)).toEqual([])
  })
})

it('still returns the last active letter after a letter from page one was trashed', async () => {
  const t = await startTrashApp()
  const oldest = t.letter({
    receivedAt: '2026-11-01 09:00:00',
    letterDate: '2026-11-01',
    files: false,
  })
  const newer = Array.from({ length: 50 }, () =>
    t.letter({
      receivedAt: '2026-11-02 09:00:00',
      letterDate: '2026-11-02',
      files: false,
    }),
  )
  const first = await t.send('GET', '/api/documents')
  expect(first.statusCode, first.body).toBe(200)
  const page = first.json<DocumentListResponse>()
  expect(page).toMatchObject({
    total: 51,
    page: 1,
    pageCount: 2,
  })
  expect(page.items).toHaveLength(50)
  expect(page.items.at(-1)?.id).toBe(2)
  expect(page.items.map(({ id }) => id)).not.toContain(oldest.id)

  const trash = await t.send('POST', '/api/trash', { ids: [newer[0]!.id] })
  expect(trash.statusCode, trash.body).toBe(200)
  const second = await t.send('GET', '/api/documents?seite=2&groesse=50')
  expect(second.statusCode, second.body).toBe(200)
  const next = second.json<DocumentListResponse>()
  expect(next).toMatchObject({
    total: 50,
    page: 1,
    pageCount: 1,
  })
  expect(next.items).toHaveLength(50)
  expect(next.items.at(-1)?.id).toBe(oldest.id)
})
