import { describe, expect, it } from 'vitest'
import {
  documentListQuerySchema,
  statusResponseSchema,
  type StatusResponse,
} from './index.js'

const status: StatusResponse = {
  status: 'ok',
  version: '0.1.0',
  sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  database: { ok: true, migrationsApplied: 2, fts5: true },
  analysisConfigured: false,
  ingestionWorking: true,
  untrustedForwarding: 0,
}

describe('statusResponseSchema', () => {
  it('accepts a valid status response', () => {
    expect(statusResponseSchema.parse(status)).toEqual(status)
  })

  it('rejects invalid values and unexpected fields', () => {
    expect(
      statusResponseSchema.safeParse({ ...status, sourceUrl: 'ftp://x' })
        .success,
    ).toBe(false)
    expect(
      statusResponseSchema.safeParse({ ...status, analysisConfigured: 'false' })
        .success,
    ).toBe(false)
    expect(
      statusResponseSchema.safeParse({ ...status, unexpected: true }).success,
    ).toBe(false)
  })
})

describe('filing page parameters', () => {
  it.each(['0', '-1', '01', '1e3', '1.5', 'abc', '100001', '', ' 1', '1 '])(
    'rejects page %j',
    (seite) => {
      expect(documentListQuerySchema.safeParse({ seite }).success).toBe(false)
    },
  )

  it.each([
    ['1', 1],
    ['100000', 100_000],
  ])('parses page %s as a number', (seite, page) => {
    expect(documentListQuerySchema.parse({ seite })).toEqual({ seite: page })
  })

  it.each(['30', '0', '', '020', '20 ', '2e1'])(
    'rejects page size %j',
    (groesse) => {
      expect(documentListQuerySchema.safeParse({ groesse }).success).toBe(false)
    },
  )

  it.each([
    ['20', 20],
    ['50', 50],
    ['100', 100],
  ])('parses page size %s as a number', (groesse, pageSize) => {
    expect(documentListQuerySchema.parse({ groesse })).toEqual({
      groesse: pageSize,
    })
  })
})
