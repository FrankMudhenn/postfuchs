import { afterEach, beforeEach, expect, it } from 'vitest'
import { setLanguage } from './i18n'
import {
  analysisErrorText,
  keyCheckText,
  processingErrorText,
} from './server-texts'

beforeEach(() => setLanguage('en'))
afterEach(() => setLanguage('de'))

it('translates a known processing error code', () => {
  expect(
    processingErrorText({
      processingError: 'Das Original fehlt im Archiv.',
      processingErrorCode: 'processing-original-missing',
    }),
  ).toBe('The original is missing from the archive.')
  expect(
    processingErrorText({
      processingError: 'Die Datei ist kein PDF.',
      processingErrorCode: 'not-pdf',
    }),
  ).toBe('The file is not a PDF.')
})

it.each(['processing-future-error', undefined, null])(
  'keeps the stored processing sentence for code %s',
  (processingErrorCode) => {
    expect(
      processingErrorText({
        processingError: 'Alter Fehlertext.',
        processingErrorCode,
      }),
    ).toBe('Alter Fehlertext.')
  },
)

it.each([
  {
    code: 'rate_limit',
    automatic: false,
    sentBefore: false,
    text: 'The AI provider is currently accepting no more requests. Try the analysis again later with “Try again”.',
  },
  {
    code: 'rate_limit',
    automatic: true,
    sentBefore: false,
    text: 'The AI provider is currently accepting no more requests. PostFuchs will try again later.',
  },
  {
    code: 'file_too_large',
    automatic: false,
    sentBefore: true,
    text: 'The PDF is too large to analyse (maximum 20 MB). PostFuchs will keep it on this device. PostFuchs already sent an earlier version to the AI provider, and it cannot be recalled. You can still view and search the text and pages. Enter the details yourself and select “File without analysis”.',
  },
])(
  'translates analysis error $code (automatic: $automatic)',
  ({ text, ...details }) => {
    expect(analysisErrorText(details, 'Deutscher Fehlertext.')).toBe(text)
  },
)

it.each([
  { code: 'future_error', automatic: true, sentBefore: false },
  undefined,
  null,
])('keeps the analysis sentence for details %j', (details) => {
  expect(analysisErrorText(details, 'Deutscher Fehlertext.')).toBe(
    'Deutscher Fehlertext.',
  )
})

it('translates a key check with the model from the response', () => {
  expect(
    keyCheckText({
      result: 'ok',
      model: 'test-model-133',
      message: 'Deutsche Antwort.',
    }),
  ).toBe(
    'Connection successful. The key is valid and the model “test-model-133” is available. The first analysis will show whether there is enough credit.',
  )
  expect(keyCheckText({ result: 'no_key', message: 'Deutsche Antwort.' })).toBe(
    'There is no key saved for this provider yet.',
  )
})

it.each([
  { result: 'future_result' },
  { result: 'ok' },
  { result: 'ok', model: '' },
  { result: 'model_missing', model: '' },
  {},
])(
  'keeps the key check sentence when the result or model is unavailable (%j)',
  (check) => {
    expect(keyCheckText({ ...check, message: 'Deutsche Antwort.' })).toBe(
      'Deutsche Antwort.',
    )
  },
)
