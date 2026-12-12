import { describe, expect, it } from 'vitest'
import { parseRetries } from './retries.mjs'

describe('parseRetries', () => {
  it('accepts 0 and 1', () => {
    expect(parseRetries('0', false)).toBe(0)
    expect(parseRetries('1', false)).toBe(1)
  })

  it.each(['1.5', '1abc', '2', '-1', ' 1', '01'])('rejects %s', (value) => {
    expect(() => parseRetries(value, false)).toThrow('muss 0 oder 1 sein')
  })

  it('defaults to 1 in the CI and 0 elsewhere', () => {
    expect(parseRetries(undefined, true)).toBe(1)
    expect(parseRetries(undefined, false)).toBe(0)
  })
})
