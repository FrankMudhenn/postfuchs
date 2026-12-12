import { describe, expect, it, onTestFinished } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { listDocuments } from '../src/documents/queries.js'
import { tempEnvironment } from './fixtures.js'

const options = {
  analysisConfigured: true,
  today: '2026-11-22',
  now: new Date('2026-11-22T10:05:00Z'),
}

function filing(letterCount = 1) {
  const { sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite
    .prepare(
      `
      WITH RECURSIVE letters(id) AS (
        VALUES (1) UNION ALL SELECT id + 1 FROM letters WHERE id < ?
      )
      INSERT INTO document (id, sha256, source, original_file_name, original_path,
        letter_date, received_at, ocr_status, analysis_status)
      SELECT id, printf('%064x', id), 'scan', 'paper-lanterns.pdf', 'letter.pdf',
        CASE
          WHEN id = 121 THEN '2026-11-04'
          WHEN id >= 75 THEN '2026-11-03'
          WHEN id >= 68 THEN '2026-11-02'
          ELSE '2026-11-01'
        END,
        '2026-11-22 10:00:00', 'complete', 'complete'
      FROM letters
    `,
    )
    .run(letterCount)
  return sqlite
}

function filingWithPages() {
  const sqlite = filing(121)
  sqlite.exec(
    "UPDATE document SET deleted_at = '2026-11-22T10:01:00Z' WHERE id = 121",
  )
  return sqlite
}

describe('filing pages', () => {
  const lastPageIds = [
    20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1,
  ]

  it('returns all 120 active letters across three pages in stable order', () => {
    const sqlite = filingWithPages()
    const first = listDocuments(sqlite, { seite: 1, groesse: 50 }, options)
    const second = listDocuments(sqlite, { seite: 2, groesse: 50 }, options)
    const third = listDocuments(sqlite, { seite: 3, groesse: 50 }, options)

    for (const result of [first, second, third]) {
      expect(result).toMatchObject({ total: 120, pageCount: 3, pageSize: 50 })
    }
    expect([first.page, second.page, third.page]).toEqual([1, 2, 3])
    expect([
      first.items.length,
      second.items.length,
      third.items.length,
    ]).toEqual([50, 50, 20])
    expect([first.items[0]?.id, first.items.at(-1)?.id]).toEqual([120, 71])
    expect([second.items[0]?.id, second.items.at(-1)?.id]).toEqual([70, 21])
    expect([third.items[0]?.id, third.items.at(-1)?.id]).toEqual([20, 1])
    expect(
      [...first.items.slice(-4), ...second.items.slice(0, 3)].map(
        ({ id }) => id,
      ),
    ).toEqual([74, 73, 72, 71, 70, 69, 68])
    expect(
      [...first.items, ...second.items, ...third.items]
        .map(({ id }) => id)
        .sort((a, b) => a - b),
    ).toEqual(Array.from({ length: 120 }, (_, index) => index + 1))
  })

  it('jumps to the last page at sizes 20 and 100', () => {
    const sqlite = filingWithPages()
    const small = listDocuments(sqlite, { seite: 6, groesse: 20 }, options)
    const large = listDocuments(sqlite, { seite: 2, groesse: 100 }, options)

    expect(small).toMatchObject({
      total: 120,
      page: 6,
      pageCount: 6,
      pageSize: 20,
    })
    expect(large).toMatchObject({
      total: 120,
      page: 2,
      pageCount: 2,
      pageSize: 100,
    })
    expect(small.items.map(({ id }) => id)).toEqual(lastPageIds)
    expect(large.items.map(({ id }) => id)).toEqual(lastPageIds)
  })

  it('falls back to the last page when the requested page is past the end', () => {
    const sqlite = filingWithPages()
    const result = listDocuments(sqlite, { seite: 99, groesse: 50 }, options)

    expect(result).toMatchObject({
      total: 120,
      page: 3,
      pageCount: 3,
      pageSize: 50,
    })
    expect(result.items.map(({ id }) => id)).toEqual(lastPageIds)
  })

  it('returns an empty first page when a filter matches no letters', () => {
    const sqlite = filingWithPages()
    const result = listDocuments(
      sqlite,
      { jahr: '2025', seite: 3, groesse: 20 },
      options,
    )

    expect(result).toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      pageCount: 1,
      refresh: null,
    })
  })

  it('defaults to the first 50 letters', () => {
    const sqlite = filingWithPages()
    const result = listDocuments(sqlite, {}, options)

    expect(result).toMatchObject({
      total: 120,
      page: 1,
      pageCount: 3,
      pageSize: 50,
    })
    expect(result.items).toHaveLength(50)
    expect([result.items[0]?.id, result.items.at(-1)?.id]).toEqual([120, 71])
  })
})

describe('filing refresh', () => {
  it('refreshes soon when text recognition is pending', () => {
    const sqlite = filing()
    sqlite.exec("UPDATE document SET ocr_status = 'pending'")

    const result = listDocuments(sqlite, {}, options)
    expect(result.items[0]?.status).toBe('in-arbeit')
    expect(result.refresh).toBe('soon')
  })

  it.each([
    ['wartet', { policy: { automatic: true, delayMinutes: 30 } }],
    ['analyse-angehalten', { analysisHeld: true }],
    ['wartet-auf-schluessel', { analysisConfigured: false }],
  ] as const)('refreshes later for status %s', (status, overrides) => {
    const sqlite = filing()
    sqlite.exec("UPDATE document SET analysis_status = 'pending'")

    const result = listDocuments(sqlite, {}, { ...options, ...overrides })
    expect(result.items[0]?.status).toBe(status)
    expect(result.refresh).toBe('later')
  })

  it.each([
    ['rate_limit', '2026-11-22T10:30:00Z', 'later'],
    ['refusal', '2026-11-22T10:30:00Z', null],
    ['rate_limit', null, null],
    [null, '2026-11-22T10:30:00Z', 'later'],
  ] as const)(
    'uses the error code %s and retry time %s',
    (errorCode, retryAt, refresh) => {
      const sqlite = filing()
      sqlite
        .prepare(
          `UPDATE document SET analysis_status = 'error',
        analysis_error_code = ?, analysis_next_attempt_at = ?`,
        )
        .run(errorCode, retryAt)

      const result = listDocuments(sqlite, {}, options)
      expect(result.items[0]?.status).toBe('fehler')
      expect(result.refresh).toBe(refresh)
    },
  )

  it('does not refresh finished letters', () => {
    const sqlite = filing()
    const result = listDocuments(sqlite, {}, options)
    expect(result.items[0]?.status).toBe('fertig')
    expect(result.refresh).toBeNull()
  })

  it('prefers soon when a page contains both active and waiting letters', () => {
    const sqlite = filing(2)
    sqlite.exec(`
      UPDATE document SET ocr_status = 'pending' WHERE id = 1;
      UPDATE document SET analysis_status = 'pending' WHERE id = 2;
    `)

    const result = listDocuments(
      sqlite,
      {},
      { ...options, analysisConfigured: false },
    )
    expect(result.items.map(({ status }) => status)).toEqual([
      'wartet-auf-schluessel',
      'in-arbeit',
    ])
    expect(result.refresh).toBe('soon')
  })

  it('only refreshes the page containing the letter in progress', () => {
    const sqlite = filingWithPages()
    sqlite.exec("UPDATE document SET ocr_status = 'pending' WHERE id = 100")

    const first = listDocuments(sqlite, { seite: 1, groesse: 20 }, options)
    const second = listDocuments(sqlite, { seite: 2, groesse: 20 }, options)

    expect(first.items.at(-1)?.id).toBe(101)
    expect(first.refresh).toBeNull()
    expect(second.items[0]).toMatchObject({ id: 100, status: 'in-arbeit' })
    expect(second.refresh).toBe('soon')
  })
})
