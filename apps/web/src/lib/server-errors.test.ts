import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, apiFetch, isSeenConflict } from './api'
import { setLanguage } from './i18n'

afterEach(async () => {
  vi.unstubAllGlobals()
  localStorage.clear()
  await setLanguage('de')
})

/** The error apiFetch throws for this answer of the server. */
async function errorFor(status: number, body: unknown): Promise<ApiError> {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  )
  const error: unknown = await apiFetch(new QueryClient(), '/api/folders').then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  if (!(error instanceof ApiError)) throw new Error('expected an ApiError')
  return error
}

it('shows the text for the code in the chosen language', async () => {
  await setLanguage('en')
  const error = await errorFor(400, {
    code: 'invalid-input',
    message: 'Bitte überprüfe deine Eingaben.',
  })
  expect(error.message).toBe('Please check your entries.')
  expect(error.status).toBe(400)
})

it.each([
  ['de', 'Bitte überprüfe die Kalenderangaben.'],
  ['en', 'Please check the calendar entries.'],
] as const)(
  'shows an invalid calendar request in %s',
  async (language, expected) => {
    await setLanguage(language)
    const error = await errorFor(400, {
      code: 'calendar-input-invalid',
      message: 'Bitte überprüfe die Kalenderangaben.',
    })
    expect(error.message).toBe(expected)
  },
)

it('keeps the German text word for word', async () => {
  const error = await errorFor(429, {
    code: 'rate-limited',
    message: 'irrelevant',
  })
  expect(error.message).toBe(
    'Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.',
  )
})

it('shows the message of an answer with a code it does not know', async () => {
  await setLanguage('en')
  const error = await errorFor(409, {
    code: 'some-later-code',
    message: 'Ein Satz eines neueren Servers.',
  })
  expect(error.message).toBe('Ein Satz eines neueren Servers.')
})

it('shows the general text for an unknown code without a message', async () => {
  await setLanguage('en')
  const error = await errorFor(409, { code: 'some-later-code' })
  expect(error.message).toBe('We could not complete your request.')
})

it('falls back to the message of an answer without a code', async () => {
  await setLanguage('en')
  const error = await errorFor(502, {
    message: 'Satz eines Vorschalt-Dienstes.',
  })
  expect(error.message).toBe('Satz eines Vorschalt-Dienstes.')
})

it('names the text of a code the app acts on by its messageCode', async () => {
  await setLanguage('en')
  const error = await errorFor(403, {
    code: 'account-missing',
    messageCode: 'outdated-page',
    message: 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.',
  })
  expect(error.message).toBe(
    'PostFuchs has been updated. Please reload the page.',
  )
  expect(error.code).toBe('account-missing')
})

it('still recognises a seen conflict that names its text', async () => {
  const error = await errorFor(409, {
    code: 'seen-changed',
    messageCode: 'some-later-code',
    message: 'Der Brief hat sich geändert.',
  })
  expect(isSeenConflict(error)).toBe(true)
})

it('shows the message of an answer that names only an action code', async () => {
  await setLanguage('en')
  const error = await errorFor(409, {
    code: 'seen-changed',
    message: 'Die Zahlung wurde inzwischen geändert.',
  })
  expect(error.message).toBe('Die Zahlung wurde inzwischen geändert.')
  expect(isSeenConflict(error)).toBe(true)
})

it('translates an action code that names itself as its text', async () => {
  await setLanguage('en')
  const error = await errorFor(403, {
    code: 'csrf-invalid',
    messageCode: 'csrf-invalid',
    message:
      'Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte lade die Seite neu.',
  })
  expect(error.message).toBe(
    'The request was refused for security reasons. Please reload the page.',
  )
})

it('fills the values a text names', async () => {
  await setLanguage('en')
  const error = await errorFor(413, {
    code: 'pdf-too-large',
    params: { maxMb: 50 },
    message: 'Die Datei ist zu groß. Erlaubt sind höchstens 50 MB.',
  })
  expect(error.message).toBe('The file is too large. The limit is 50 MB.')
})

it('takes no option of the translation from the values of a text', async () => {
  await setLanguage('en')
  const error = await errorFor(413, {
    code: 'pdf-too-large',
    params: { maxMb: 50, lng: 'de' },
    message: 'Die Datei ist zu groß. Erlaubt sind höchstens 50 MB.',
  })
  expect(error.message).toBe('The file is too large. The limit is 50 MB.')
})

it('falls back to the message when a value of the text is missing', async () => {
  await setLanguage('en')
  const error = await errorFor(413, {
    code: 'pdf-too-large',
    message: 'Die Datei ist zu groß. Erlaubt sind höchstens 50 MB.',
  })
  expect(error.message).toBe(
    'Die Datei ist zu groß. Erlaubt sind höchstens 50 MB.',
  )
})

it('takes no option from a value named like one', async () => {
  await setLanguage('en')
  const error = await errorFor(413, {
    code: 'pdf-too-large',
    params: { maxMb: 50, nsSeparator: '-', skipInterpolation: 1 },
    message: 'Die Datei ist zu groß. Erlaubt sind höchstens 50 MB.',
  })
  expect(error.message).toBe('The file is too large. The limit is 50 MB.')
})
