import { describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
import { parseManifest } from '../src/backup/layout.js'

const valid = {
  format: 'postfuchs-sicherung',
  version: 1,
  stand: '2026-11-23T03-00-00Z',
  createdAt: '2026-11-23T03:00:00.000Z',
  postfuchsVersion: '1.0.0',
  database: {
    sha256: '8f00000000000000000000000000000000000000000000000000000000000000',
    size: 4096,
  },
  files: [
    {
      path: '2026/11/brief/original.pdf',
      sha256:
        'ab00000000000000000000000000000000000000000000000000000000000000',
      size: 12,
    },
  ],
}

describe('reading a stand list', () => {
  it('reads a valid list', () => {
    expect(parseManifest(JSON.stringify(valid))).toEqual(valid)
  })

  it('still checks the rest of the list when every entry is valid', () => {
    expect(() =>
      parseManifest(JSON.stringify({ ...valid, format: 'andere-sicherung' })),
    ).toThrow(ZodError)
    expect(() =>
      parseManifest(JSON.stringify({ ...valid, unexpected: true })),
    ).toThrow(ZodError)
  })

  it('stops at the first invalid entry instead of collecting one error each', () => {
    // Each entry has exactly one fault: a path PostFuchs never gives.
    const files = Array.from({ length: 100_000 }, () => ({
      ...valid.files[0]!,
      path: 'x',
    }))
    let error: unknown
    try {
      parseManifest(JSON.stringify({ ...valid, files }))
    } catch (failure) {
      error = failure
    }
    expect(error).toBeInstanceOf(ZodError)
    expect((error as ZodError).issues).toHaveLength(1)
  })

  it('refuses more than 2,000,000 entries before looking at any of them', () => {
    const text = `{"files":[${Array.from({ length: 2_000_001 }, () => '0').join(',')}]}`
    expect(() => parseManifest(text)).toThrow('The stand list is invalid.')
  })
})
