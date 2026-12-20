// "Fragen an deine Briefe": which letters may go to the provider (the rule
// in questions/eligible.ts) and how the local search picks the excerpts.
// All letters are invented.
import { describe, expect, it } from 'vitest'
import { markPrivate } from '../src/analysis/release.js'
import { eligibleIds } from '../src/questions/eligible.js'
import {
  cut,
  excerptOf,
  ftsQuery,
  questionWords,
  searchLetters,
} from '../src/questions/search.js'
import { questionDatabase, seedLetter } from './questions-fixture.js'

const loneSurrogate =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u

describe('rule: which letters may go to the provider', () => {
  it('takes a scanned letter the provider in use analysed', () => {
    const database = questionDatabase()
    const id = seedLetter(database, {
      ocrText: 'Ihre Wasserabrechnung Zirbelquelle beträgt 41,20 Euro.',
    })
    const found = searchLetters(database.sqlite, 'anthropic', 'Zirbelquelle')
    expect(found.letters.map((letter) => letter.documentId)).toEqual([id])
    expect(found.excludedMatches).toBe(0)
    expect(eligibleIds(database.sqlite, 'anthropic', [id])).toEqual(
      new Set([id]),
    )
  })

  it('never takes a letter from the private folder, even one with a finished run', () => {
    const database = questionDatabase()
    const id = seedLetter(database, {
      source: 'privat',
      ocrText: 'Befund Zirbelquelle vertraulich.',
    })
    const found = searchLetters(database.sqlite, 'anthropic', 'Zirbelquelle')
    expect(found.letters).toEqual([])
    expect(found.excludedMatches).toBe(1)
    expect(eligibleIds(database.sqlite, 'anthropic', [id]).size).toBe(0)
  })

  it('leaves out a letter in the trash and does not even count it', () => {
    const database = questionDatabase()
    const id = seedLetter(database, {
      ocrText: 'Mahnung Zirbelquelle.',
      deletedAt: '2026-11-22T08:00:00.000Z',
    })
    const found = searchLetters(database.sqlite, 'anthropic', 'Zirbelquelle')
    expect(found.letters).toEqual([])
    expect(found.excludedMatches).toBe(0)
    expect(eligibleIds(database.sqlite, 'anthropic', [id]).size).toBe(0)
  })

  it('leaves out a letter that never went to a provider', () => {
    const database = questionDatabase()
    seedLetter(database, { ocrText: 'Angebot Zirbelquelle.', runs: [] })
    const found = searchLetters(database.sqlite, 'anthropic', 'Zirbelquelle')
    expect(found.letters).toEqual([])
    expect(found.excludedMatches).toBe(1)
  })

  it('leaves out a letter only the other provider analysed', () => {
    const database = questionDatabase()
    const id = seedLetter(database, {
      ocrText: 'Vertrag Zirbelquelle.',
      runs: [{ provider: 'openai', outcome: 'complete' }],
    })
    const anthropic = searchLetters(
      database.sqlite,
      'anthropic',
      'Zirbelquelle',
    )
    expect(anthropic.letters).toEqual([])
    expect(anthropic.excludedMatches).toBe(1)
    const openai = searchLetters(database.sqlite, 'openai', 'Zirbelquelle')
    expect(openai.letters.map((letter) => letter.documentId)).toEqual([id])
  })

  it('counts a run without provider (before providers were recorded) as Anthropic', () => {
    const database = questionDatabase()
    const id = seedLetter(database, {
      ocrText: 'Beitrag Zirbelquelle.',
      runs: [{ provider: null, outcome: 'complete' }],
    })
    expect(eligibleIds(database.sqlite, 'anthropic', [id])).toEqual(
      new Set([id]),
    )
    expect(eligibleIds(database.sqlite, 'openai', [id]).size).toBe(0)
  })

  it('does not count failed runs: file errors and unclear delivery', () => {
    const database = questionDatabase()
    const fileError = seedLetter(database, {
      ocrText: 'Bescheid Zirbelquelle.',
      runs: [
        { provider: 'anthropic', outcome: 'error', errorCode: 'file_invalid' },
      ],
    })
    const unclear = seedLetter(database, {
      ocrText: 'Bescheid Zirbelquelle zwei.',
      runs: [
        {
          provider: 'anthropic',
          outcome: 'error',
          errorCode: 'receipt_unknown',
        },
      ],
    })
    const found = searchLetters(database.sqlite, 'anthropic', 'Zirbelquelle')
    expect(found.letters).toEqual([])
    expect(found.excludedMatches).toBe(2)
    expect(
      eligibleIds(database.sqlite, 'anthropic', [fileError, unclear]).size,
    ).toBe(0)
  })

  it('does not count a discarded run that had failed', () => {
    const database = questionDatabase()
    const id = seedLetter(database, {
      ocrText: 'Rechnung Zirbelquelle.',
      runs: [
        {
          provider: 'anthropic',
          outcome: 'discarded',
          errorCode: 'request_interrupted',
        },
      ],
    })
    expect(eligibleIds(database.sqlite, 'anthropic', [id]).size).toBe(0)
    expect(
      searchLetters(database.sqlite, 'anthropic', 'Zirbelquelle')
        .excludedMatches,
    ).toBe(1)
  })

  it('counts a finished analysis that was discarded afterwards', () => {
    const database = questionDatabase()
    const id = seedLetter(database, {
      ocrText: 'Rechnung Zirbelquelle.',
      runs: [{ provider: 'anthropic', outcome: 'discarded' }],
    })
    expect(eligibleIds(database.sqlite, 'anthropic', [id])).toEqual(
      new Set([id]),
    )
  })

  it('leaves out a letter marked private after its analysis', () => {
    const database = questionDatabase()
    const id = seedLetter(database, { ocrText: 'Kontoauszug Zirbelquelle.' })
    expect(markPrivate(database.db, id, new Date('2026-11-22T08:00:00Z'))).toBe(
      true,
    )
    const found = searchLetters(database.sqlite, 'anthropic', 'Zirbelquelle')
    expect(found.letters).toEqual([])
    expect(found.excludedMatches).toBe(1)
  })

  it('never finds a letter by the text of its note, and never sends the note', () => {
    const database = questionDatabase()
    seedLetter(database, {
      ocrText: 'Ihre Stromrechnung Kupferhain für November.',
      note: 'Notiz Nachtfalterweg: mit Bank telefoniert',
    })
    expect(
      searchLetters(database.sqlite, 'anthropic', 'Nachtfalterweg').letters,
    ).toEqual([])
    const found = searchLetters(database.sqlite, 'anthropic', 'Kupferhain')
    expect(found.letters).toHaveLength(1)
    expect(JSON.stringify(found.letters)).not.toContain('Nachtfalterweg')
  })

  it('leaves out a summary the household wrote itself', () => {
    const database = questionDatabase()
    seedLetter(database, {
      ocrText: 'Ihre Versicherung Kupferhain.',
      summary: 'Selbst geschrieben: Opa fragen',
      userFields: ['summary'],
    })
    const [letter] = searchLetters(
      database.sqlite,
      'anthropic',
      'Kupferhain',
    ).letters
    expect(letter?.excerpt.summary).toBe('')
  })
})

describe('search words', () => {
  it('keeps letters and digits only, without stop words, each once', () => {
    expect(
      questionWords(
        'Wann muss ich "die" Stromrechnung* bezahlen? NEAR( Stromrechnung 2026',
      ),
    ).toEqual(['stromrechnung', 'bezahlen', 'near', '2026'])
  })

  it('folds umlauts like the full-text index', () => {
    expect(questionWords('Müller Größe')).toEqual(['muller', 'große'])
  })

  it('takes at most twelve words', () => {
    expect(
      questionWords(
        'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november',
      ),
    ).toEqual([
      'alpha',
      'bravo',
      'charlie',
      'delta',
      'echo',
      'foxtrot',
      'golf',
      'hotel',
      'india',
      'juliet',
      'kilo',
      'lima',
    ])
  })

  it('matches words of two characters only as a whole word', () => {
    expect(ftsQuery(['kw', 'abc', 'strom'])).toBe(
      '{summary ocr_text} : ("kw" OR "abc"* OR "strom"*)',
    )
    const database = questionDatabase()
    const whole = seedLetter(database, { ocrText: 'Verbrauch in KW 48' })
    seedLetter(database, { ocrText: 'Verbrauch 3500 KWh' })
    expect(
      searchLetters(database.sqlite, 'anthropic', 'KW').letters.map(
        (letter) => letter.documentId,
      ),
    ).toEqual([whole])
  })

  it('quotes every word as a prefix in an OR query over two columns', () => {
    expect(ftsQuery(['strom', 'zahlen'])).toBe(
      '{summary ocr_text} : ("strom"* OR "zahlen"*)',
    )
  })

  it.each([
    '"',
    '*',
    'NEAR(',
    'Strom" OR "x',
    '{ocr_text}: x',
    '^Strom AND NOT',
    "'); DROP TABLE document; --",
    '\u0000Strom',
    'Strom'.repeat(100),
    'ä'.repeat(500),
  ])('never fails on the input %j', (question) => {
    const database = questionDatabase()
    seedLetter(database, { ocrText: 'Stromrechnung Kupferhain.' })
    expect(() =>
      searchLetters(database.sqlite, 'anthropic', question),
    ).not.toThrow()
  })

  it('treats FTS5 syntax typed by the user as words', () => {
    const database = questionDatabase()
    const id = seedLetter(database, { ocrText: 'NEAR Kupferhain' })
    seedLetter(database, { ocrText: 'Gartenzaun' })
    const found = searchLetters(database.sqlite, 'anthropic', 'NEAR(')
    expect(found.letters.map((letter) => letter.documentId)).toEqual([id])
  })
})

describe('ranking and limits', () => {
  it('puts the letter that matches more and in its summary first', () => {
    const database = questionDatabase()
    const weak = seedLetter(database, {
      ocrText: `Allgemeine Hinweise. ${'Füllwort '.repeat(80)} Heizöl erwähnt.`,
    })
    const strong = seedLetter(database, {
      ocrText:
        'Heizöl Lieferung: 2000 Liter Heizöl zum Preis von 1.950,00 Euro.',
      summary: 'Rechnung über Heizöl',
    })
    const found = searchLetters(database.sqlite, 'anthropic', 'Heizöl Preis')
    expect(found.letters.map((letter) => letter.documentId)).toEqual([
      strong,
      weak,
    ])
    expect(found.letters.map((letter) => letter.excerpt.label)).toEqual([
      'B1',
      'B2',
    ])
  })

  it('sends at most 8 letters, 1500 characters of text each, 12000 in all', () => {
    const database = questionDatabase()
    const page = `Kupferhain Abrechnung. ${'Lorem ipsum dolor sit amet. '.repeat(200)}`
    for (let index = 0; index < 11; index += 1)
      seedLetter(database, {
        ocrText: `${page}\f${page}`,
        summary: `Zusammenfassung ${'z'.repeat(700)}`,
        subject: `Betreff ${'b'.repeat(300)}`,
        senderName: `Absender ${index} ${'a'.repeat(200)}`,
        letterDate: '2026-11-01',
      })
    const found = searchLetters(database.sqlite, 'anthropic', 'Kupferhain')
    expect(found.letters.length).toBeLessThanOrEqual(8)
    expect(found.letters.length).toBeGreaterThan(0)
    let total = 0
    for (const { excerpt } of found.letters) {
      expect(excerpt.text.length).toBeLessThanOrEqual(1500)
      expect(excerpt.summary.length).toBeLessThanOrEqual(600)
      expect(excerpt.subject.length).toBeLessThanOrEqual(200)
      expect(excerpt.senderName.length).toBeLessThanOrEqual(120)
      total +=
        excerpt.text.length +
        excerpt.summary.length +
        excerpt.subject.length +
        excerpt.senderName.length +
        excerpt.letterDate.length
    }
    expect(total).toBeLessThanOrEqual(12000)
  })

  it('stops at 8 letters when many short ones match', () => {
    const database = questionDatabase()
    for (let index = 0; index < 10; index += 1)
      seedLetter(database, { ocrText: `Kupferhain Brief ${index}` })
    expect(
      searchLetters(database.sqlite, 'anthropic', 'Kupferhain').letters,
    ).toHaveLength(8)
  })
})

describe('excerpts', () => {
  it('takes the page with the hit, not the first page', () => {
    const text = [
      'Seite eins: Anschreiben ohne Bezug.',
      'Seite zwei: Allgemeine Bedingungen.',
      'Seite drei: Ihr Abschlag Kupferhain beträgt 88,00 Euro.',
    ].join('\f')
    expect(excerptOf(text, ['kupferhain'], 1500)).toBe(
      'Seite drei: Ihr Abschlag Kupferhain beträgt 88,00 Euro.',
    )
  })

  it('starts a little before a hit deep in a page', () => {
    const text = `${'x'.repeat(1000)} Kupferhain Ende`
    const excerpt = excerptOf(text, ['kupferhain'], 1500)
    expect(excerpt.startsWith('…')).toBe(true)
    expect(excerpt.endsWith('Kupferhain Ende')).toBe(true)
    expect(excerpt.length).toBe(216)
  })

  it('never cuts a surrogate pair in half', () => {
    expect(cut('ab😀cd', 4)).toBe('ab…')
    expect(cut('abc😀d', 5)).toBe('abc…')
    const text = `${'😀'.repeat(400)} Kupferhain ${'😀'.repeat(400)}`
    for (const budget of [201, 202, 203, 600, 601]) {
      const excerpt = excerptOf(text, ['kupferhain'], budget)
      expect(excerpt).not.toMatch(loneSurrogate)
      expect(excerpt.length).toBeLessThanOrEqual(budget)
    }
  })
})
