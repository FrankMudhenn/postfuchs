import { describe, expect, it } from 'vitest'
import {
  documentListQuerySchema,
  statusResponseSchema,
  tagAssignmentSchema,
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

describe('tag assignments', () => {
  it('distinguishes a selected tag, a new tag and the original name request', () => {
    expect(tagAssignmentSchema.parse({ tagId: 7 })).toEqual({ tagId: 7 })
    expect(tagAssignmentSchema.parse({ newName: '  Haus ' })).toEqual({
      newName: 'Haus',
    })
    expect(tagAssignmentSchema.parse({ name: ' Wohnung ' })).toEqual({
      name: 'Wohnung',
    })
  })

  it('accepts at most 100 characters for either name and no ambiguous assignment', () => {
    for (const field of ['name', 'newName']) {
      expect(
        tagAssignmentSchema.safeParse({ [field]: 'a'.repeat(100) }).success,
      ).toBe(true)
      expect(
        tagAssignmentSchema.safeParse({ [field]: 'a'.repeat(101) }).success,
      ).toBe(false)
      expect(tagAssignmentSchema.safeParse({ [field]: ' ' }).success).toBe(
        false,
      )
    }
    for (const invalid of [
      { tagId: 0 },
      { tagId: '7' },
      { tagId: 1.5 },
      { tagId: 7, name: 'Haus' },
      { tagId: 7, newName: 'Haus' },
      { newName: 'Haus', name: 'Haus' },
    ])
      expect(tagAssignmentSchema.safeParse(invalid).success).toBe(false)
  })
})
