// @vitest-environment node

import { readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (value && typeof value === 'object')
    return Object.values(value).flatMap(strings)
  return []
}

function quotedLabels(text: string, open: string, close: string): string[] {
  const labels: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < text.length; index++) {
    if (text[index] === open) {
      if (depth === 0) start = index + 1
      depth++
    } else if (text[index] === close && depth > 0) {
      depth--
      if (depth === 0) labels.push(text.slice(start, index))
    }
  }
  return labels
}

// Quotes that are not PostFuchs labels: examples of what to type, menu names
// of the phone browsers (they may differ between versions) and the fixed
// scanner folder names, which the scanner page inserts from code.
const examples = {
  de: [
    'per Dauerauftrag',
    'Steuer 2026',
    'Strom',
    'Stromrechnung',
    'App installieren',
    'Zum Startbildschirm hinzufügen',
    'Zum Home-Bildschirm',
    'Teilen',
    'post',
    'privat',
    'altbestand',
    '1,234',
    '1.234',
  ],
  en: [
    'by standing order',
    'Tax 2026',
    'electric',
    'electricity',
    'Install app',
    'Add to Home screen',
    'Add to Home Screen',
    'Share',
    'post',
    'privat',
    'altbestand',
    '1,234',
    '1.234',
  ],
}

it.each([
  { language: 'de', open: '„', close: '“', examples: examples.de },
  { language: 'en', open: '“', close: '”', examples: examples.en },
])(
  'quotes only existing labels or approved examples in $language',
  ({ language, open, close, examples }) => {
    const directory = new URL(`./locales/${language}/`, import.meta.url)
    function readStrings(file: string): string[] {
      return strings(JSON.parse(readFileSync(new URL(file, directory), 'utf8')))
    }

    const uiStrings = readdirSync(directory)
      .filter(
        (file) =>
          file.endsWith('.json') &&
          file !== 'help.json' &&
          file !== 'meta.json',
      )
      .flatMap(readStrings)
    const quoted = new Set(
      readStrings('help.json').flatMap((text) =>
        quotedLabels(text, open, close),
      ),
    )
    const missing = [...quoted].filter(
      (label) =>
        !examples.includes(label) &&
        !uiStrings.some((text) => text.includes(label)),
    )
    expect(missing.sort()).toEqual([])
  },
)

it.each([
  { language: 'de', open: '„', close: '“' },
  { language: 'en', open: '“', close: '”' },
])(
  'closes every quote it opens in the $language help',
  ({ language, open, close }) => {
    const help = new URL(`./locales/${language}/help.json`, import.meta.url)
    const unbalanced = strings(JSON.parse(readFileSync(help, 'utf8'))).filter(
      (text) => text.split(open).length !== text.split(close).length,
    )
    expect(unbalanced).toEqual([])
  },
)
