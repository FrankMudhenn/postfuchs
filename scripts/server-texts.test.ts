import { aiKeyCheckResults } from '@postfuchs/shared'
import i18n from 'i18next'
import { beforeAll, expect, it } from 'vitest'
import {
  analysisErrorMessage,
  shownAnalysisErrorCode,
} from '../apps/server/src/analysis/error-messages.js'
import { analysisErrorCodes } from '../apps/server/src/analysis/errors.js'
import { checkMessage } from '../apps/server/src/settings/routes.js'
import {
  analysisErrorText,
  keyCheckText,
} from '../apps/web/src/lib/server-texts.js'
import analysisErrors from '../apps/web/src/locales/de/analysisErrors.json'
import settings from '../apps/web/src/locales/de/settings.json'

beforeAll(async () => {
  await i18n.init({
    lng: 'de',
    resources: { de: { analysisErrors, settings } },
    interpolation: { escapeValue: false },
  })
})

const switches = [
  { automatic: false, sentBefore: false },
  { automatic: false, sentBefore: true },
  { automatic: true, sentBefore: false },
  { automatic: true, sentBefore: true },
]

it.each(
  analysisErrorCodes.flatMap((code) =>
    switches.map((flags) => ({ code, ...flags })),
  ),
)(
  'matches the German analysis text for $code (automatic: $automatic, sent: $sentBefore)',
  (details) => {
    expect(analysisErrorText(details, 'Unübersetzter Text.')).toBe(
      analysisErrorMessage(details.code, details.automatic, details.sentBefore),
    )
  },
)

it.each(aiKeyCheckResults)(
  'matches the German key check text for %s',
  (result) => {
    const model = 'test-model <1>&'
    expect(
      keyCheckText({ result, model, message: 'Unübersetzter Text.' }),
    ).toBe(checkMessage(result, model))
  },
)

it.each([
  {
    code: 'rate_limit',
    automatic: false,
    sentBefore: false,
    text: 'Der KI-Anbieter nimmt gerade keine weiteren Anfragen an. Starte die Analyse später mit „Erneut versuchen“.',
  },
  {
    code: 'rate_limit',
    automatic: true,
    sentBefore: false,
    text: 'Der KI-Anbieter nimmt gerade keine weiteren Anfragen an. PostFuchs versucht es später erneut.',
  },
  {
    code: 'file_too_large',
    automatic: false,
    sentBefore: true,
    text: 'Die PDF-Datei ist für die Auswertung zu groß (höchstens 20 MB). PostFuchs schickt sie deshalb nicht an die KI. Eine frühere Fassung hatte PostFuchs schon an die KI geschickt; das lässt sich nicht zurückholen. Text und Seiten kannst du trotzdem ansehen und durchsuchen. Trag die Angaben von Hand ein und leg den Brief mit „Ohne Analyse ablegen“ ab.',
  },
  {
    code: 'unknown',
    automatic: true,
    sentBefore: true,
    text: 'Die Auswertung ist fehlgeschlagen.',
  },
])('keeps the fixed German sentence for $code', ({ text, ...details }) => {
  expect(analysisErrorText(details, 'Unübersetzter Text.')).toBe(text)
})

it.each([
  ['timeout', 'network'],
  ['file_missing', 'file_invalid'],
  ['file_path_rejected', 'file_invalid'],
  ['aborted', 'unknown'],
  [null, 'unknown'],
  ['rate_limit', 'rate_limit'],
] as const)('shows the analysis code %s as %s', (code, shown) => {
  expect(shownAnalysisErrorCode(code)).toBe(shown)
})

it('shows codes with the same text as one code, so a code tells no more', () => {
  const texts = (code: (typeof analysisErrorCodes)[number]) =>
    switches
      .map(({ automatic, sentBefore }) =>
        analysisErrorMessage(code, automatic, sentBefore),
      )
      .join('|')
  const shownFor = new Map<string, Set<string>>()
  for (const code of analysisErrorCodes) {
    expect(texts(shownAnalysisErrorCode(code))).toBe(texts(code))
    const shown = shownFor.get(texts(code)) ?? new Set<string>()
    shown.add(shownAnalysisErrorCode(code))
    shownFor.set(texts(code), shown)
  }
  expect([...shownFor.values()].filter((shown) => shown.size > 1)).toEqual([])
})
