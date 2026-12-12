import i18n from 'i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  availableLanguages,
  detectLanguage,
  formatLocale,
  initI18n,
  readDeviceLanguage,
  saveDeviceLanguage,
  setLanguage,
} from './i18n'

function browserLanguages(...languages: string[]) {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages)
}

afterEach(async () => {
  vi.restoreAllMocks()
  localStorage.clear()
  await setLanguage('de')
})

describe('detectLanguage', () => {
  it('prefers the account mirror over the explicit device choice', () => {
    browserLanguages('de-DE')
    localStorage.setItem('postfuchs-account-language', 'en')
    localStorage.setItem('postfuchs-language', 'de')
    expect(detectLanguage()).toBe('en')
  })

  it('prefers the saved language over the browser', () => {
    browserLanguages('de-AT')
    saveDeviceLanguage('en')
    expect(localStorage.getItem('postfuchs-language')).toBe('en')
    expect(detectLanguage()).toBe('en')
    saveDeviceLanguage(null)
    expect(readDeviceLanguage()).toBeNull()
  })

  it('uses the first supported browser language', () => {
    browserLanguages('en-US', 'de')
    expect(detectLanguage()).toBe('en')
  })

  it('falls back to German when the browser language is unsupported', () => {
    browserLanguages('fr-FR')
    expect(detectLanguage()).toBe('de')
  })

  it('ignores a saved language that is no longer available', () => {
    browserLanguages('en-GB')
    saveDeviceLanguage('xx')
    expect(detectLanguage()).toBe('en')
  })

  it('uses navigator.language when there is no preference list', () => {
    browserLanguages()
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-GB')
    expect(detectLanguage()).toBe('en')
  })
})

it('initializes with English translations ready to use', async () => {
  browserLanguages('en-US')
  await initI18n()
  expect(document.documentElement.lang).toBe('en')
  expect(i18n.t('language.sameAsBrowser')).toBe('Same as browser')
})

it('switches translations and the document language', async () => {
  await setLanguage('en')
  expect(document.documentElement.lang).toBe('en')
  expect(i18n.t('language.label')).toBe('Language')

  await setLanguage('de')
  expect(document.documentElement.lang).toBe('de')
  expect(i18n.t('language.label')).toBe('Sprache')
})

it('switches to German for an unknown language', async () => {
  await setLanguage('en')
  await setLanguage('xx')
  expect(document.documentElement.lang).toBe('de')
  expect(i18n.t('language.label')).toBe('Sprache')
})

it('keeps the most recently requested language while another loads', async () => {
  const english = setLanguage('en')
  await setLanguage('de')
  await english
  expect(document.documentElement.lang).toBe('de')
  expect(i18n.t('language.label')).toBe('Sprache')
})

it.each([
  ['en', 'en-US', 'en-US'],
  ['en', 'de-DE', 'en-GB'],
  ['de', 'de-AT', 'de-DE'],
  ['de', 'de-CH', 'de-DE'],
  ['en', 'en-AU', 'en-AU'],
  ['en', 'en-IE', 'en-IE'],
  ['en', 'en-NZ', 'en-NZ'],
  ['en', 'en-CA', 'en-GB'],
  ['en', 'en-IN', 'en-GB'],
  ['en', 'en-ZA', 'en-GB'],
  ['en', 'en-SG', 'en-GB'],
])(
  'uses the formatting locale for %s with browser preference %s',
  async (code, browser, expected) => {
    browserLanguages(browser)
    await setLanguage(code)
    expect(formatLocale()).toBe(expected)
  },
)

it.each([
  ['de', 'de-DE-u-ca-buddhist', 'de-DE'],
  ['en', 'en-US-u-nu-arab', 'en-US'],
  ['en', 'en-US-u-hc-h11', 'en-US'],
  ['en', 'en-Latn-US', 'en-US'],
  ['en', 'en-US-posix', 'en-US'],
])(
  'drops calendar, digit and hour settings for %s from browser preference %s',
  async (code, browser, expected) => {
    browserLanguages(browser)
    await setLanguage(code)
    expect(formatLocale()).toBe(expected)
  },
)

it('skips an unlisted region in favour of a later listed one', async () => {
  browserLanguages('en-CA', 'en-US')
  await setLanguage('en')
  expect(formatLocale()).toBe('en-US')
})

it('lists the German and English names with German first', () => {
  const languages = availableLanguages()
  expect(languages[0]).toEqual({ code: 'de', name: 'Deutsch' })
  expect(languages).toContainEqual({ code: 'en', name: 'English' })
})

it('uses navigator.language for formatting when there is no preference list', async () => {
  browserLanguages()
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US')
  await setLanguage('en')
  expect(formatLocale()).toBe('en-US')
})
