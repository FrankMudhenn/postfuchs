import { expect, it } from 'vitest'
import { formatAnalysisCost, formatMicroUsd } from './analysis-cost'

it.each([
  [0, '0,00\u00a0$'],
  [1, 'unter 0,01\u00a0$'],
  [4_999, 'unter 0,01\u00a0$'],
  [5_000, '0,01\u00a0$'],
  [80_000, '0,08\u00a0$'],
  [12_345_678, '12,35\u00a0$'],
  [1_234_500_000, '1.234,50\u00a0$'],
])('formats %i micro-dollars as %s', (microUsd, expected) => {
  expect(formatMicroUsd(microUsd)).toBe(expected)
})

it.each([
  [0, 0, 0, 0, '0,00\u00a0$'],
  [55_000, 0, 1, 1, '0,06\u00a0$'],
  [80_000, 0, 1, 1, '0,08\u00a0$'],
  [40_000, 1, 2, 1, 'mindestens 0,04\u00a0$, 1 Analyse ohne Preis'],
  [55_000, 1, 2, 1, 'mindestens 0,05\u00a0$, 1 Analyse ohne Preis'],
  [4_000, 1, 2, 1, 'mindestens 0,00\u00a0$, 1 Analyse ohne Preis'],
  [80_000, 2, 3, 1, 'mindestens 0,08\u00a0$, 2 Analysen ohne Preis'],
  [0, 1, 1, 0, 'unbekannt (1 Analyse ohne Preis)'],
  [0, 1, 2, 0, 'unbekannt (1 Analyse ohne Preis)'],
  [0, 2, 2, 0, 'unbekannt (2 Analysen ohne Preis)'],
  [0, 3, 3, 0, 'unbekannt (3 Analysen ohne Preis)'],
  [0, 1, 2, 1, 'mindestens 0,00\u00a0$, 1 Analyse ohne Preis'],
])(
  'formats %i known micro-dollars with %i unknown runs and %i total runs, %i of them priced',
  (knownMicroUsd, unknownRuns, runs, pricedRuns, expected) => {
    expect(
      formatAnalysisCost({ knownMicroUsd, unknownRuns, runs, pricedRuns }),
    ).toBe(expected)
  },
)
