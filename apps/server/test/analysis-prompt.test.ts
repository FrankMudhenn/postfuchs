import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { systemPrompt } from '../src/analysis/prompt.js'

it('preserves the original German instructions byte for byte', () => {
  expect(createHash('sha256').update(systemPrompt('de')).digest('hex')).toBe(
    '41c6469176405dc1fd1fa32ab7f36e289e03b6eba0315684cef4981b4ae87f40',
  )
})

it('asks for English output while retaining the German letter and its terminology', () => {
  const prompt = systemPrompt('en')

  expect(prompt).toContain(
    'Write an English subject of around 80 characters or fewer, an English summary of one to three sentences without repeating IBANs, and up to six lowercase English nouns as keywords.',
  )
  expect(prompt).toContain('each with a short English title saying what to do')
  expect(prompt.match(/\bGerman\b/gu)).toEqual(['German'])
  expect(prompt).toContain('one scanned German letter')
  expect(prompt).toContain('Aktenzeichen, Geschäftszeichen, or Vorgangsnummer')
  expect(prompt).toContain('Widerspruch, Einspruch, Stellungnahme')
  expect(prompt).not.toContain('German subject')
  expect(prompt).not.toContain('German summary')
  expect(prompt).not.toContain('German nouns')
  expect(prompt).not.toContain('German title')
})
