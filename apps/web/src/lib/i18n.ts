import i18n, { type InitOptions, type ResourceLanguage } from 'i18next'
import { initReactI18next } from 'react-i18next'
import type accounts from '../locales/de/accounts.json'
import type ai from '../locales/de/ai.json'
import type analysisErrors from '../locales/de/analysisErrors.json'
import type auth from '../locales/de/auth.json'
import type calendar from '../locales/de/calendar.json'
import type common from '../locales/de/common.json'
import type contracts from '../locales/de/contracts.json'
import type payments from '../locales/de/payments.json'
import type errors from '../locales/de/errors.json'
import type historyEvents from '../locales/de/historyEvents.json'
import type household from '../locales/de/household.json'
import type scanner from '../locales/de/scanner.json'
import type senders from '../locales/de/senders.json'
import type settings from '../locales/de/settings.json'
import type storage from '../locales/de/storage.json'
import type trash from '../locales/de/trash.json'

type HelpJson = typeof import('../locales/de/help.json')
type HelpTextSection = {
  heading: string
  body: string[]
  list?: string[]
  after?: string[]
}
// The help texts are typed by their outer keys only. Typing every section key
// made TypeScript give up on all translation keys (TS2589).
type HelpResources = Pick<HelpJson, 'button' | 'dialog' | 'dialogHelp'> & {
  pages: Record<
    keyof HelpJson['pages'],
    {
      title: string
      intro: string
      actions: string[]
      notes?: string[]
      more?: Record<string, HelpTextSection>
    }
  >
  shared: Record<keyof HelpJson['shared'], HelpTextSection>
  dialogs: Record<
    keyof HelpJson['dialogs'],
    { short: string; more: Record<string, HelpTextSection> }
  >
}

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common'
    resources: {
      common: typeof common
      auth: typeof auth
      contracts: typeof contracts
      payments: typeof payments
      errors: typeof errors
      analysisErrors: typeof analysisErrors
      historyEvents: typeof historyEvents
      household: typeof household
      settings: typeof settings
      storage: typeof storage
      ai: typeof ai
      scanner: typeof scanner
      calendar: typeof calendar
      accounts: typeof accounts
      letter: typeof import('../locales/de/letter.json')
      tasks: typeof import('../locales/de/tasks.json')
      filing: typeof import('../locales/de/filing.json')
      inbox: typeof import('../locales/de/inbox.json')
      trash: typeof trash
      senders: typeof senders
      questions: typeof import('../locales/de/questions.json')
      help: HelpResources
    }
    strictKeyChecks: true
  }
}

interface LanguageMetadata {
  name: string
  locale: string
  /**
   * Browser regions whose dates, times and amounts the input fields read back
   * exactly; any other region formats like `locale`.
   */
  regions: string[]
}

const fallbackLanguage = 'de'
const deviceLanguageKey = 'postfuchs-language'
const accountLanguageMirrorKey = 'postfuchs-account-language'
// The account whose choice the mirror holds; another account drops it.
const accountLanguageOwnerKey = 'postfuchs-account-language-owner'
const metadata = new Map(
  Object.entries(
    import.meta.glob<LanguageMetadata>('../locales/*/meta.json', {
      eager: true,
      import: 'default',
    }),
  ).map(([path, value]) => [path.split('/')[2]!, value]),
)
const germanMessages = import.meta.glob<ResourceLanguage[string]>(
  ['../locales/de/*.json', '!../locales/de/meta.json'],
  { eager: true, import: 'default' },
)
const otherMessages = import.meta.glob<ResourceLanguage[string]>(
  ['../locales/*/*.json', '!../locales/de/*.json', '!../locales/*/meta.json'],
  { import: 'default' },
)
const germanResources = Object.fromEntries(
  Object.entries(germanMessages).map(([path, messages]) => [
    path.split('/').at(-1)!.slice(0, -'.json'.length),
    messages,
  ]),
)
const namespaces = Object.keys(germanResources)
let languageRequest = 0

export function availableLanguages(): { code: string; name: string }[] {
  const codes = [...metadata.keys()].sort()
  return [
    fallbackLanguage,
    ...codes.filter((code) => code !== fallbackLanguage),
  ].map((code) => ({ code, name: metadata.get(code)!.name }))
}

function readStoredLanguage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function saveStoredLanguage(key: string, code: string | null): void {
  try {
    if (code === null) localStorage.removeItem(key)
    else localStorage.setItem(key, code)
  } catch {
    // Language changes still work when storage is unavailable.
  }
}

export function readDeviceLanguage(): string | null {
  return readStoredLanguage(deviceLanguageKey)
}

export function saveDeviceLanguage(code: string | null): void {
  saveStoredLanguage(deviceLanguageKey, code)
}

export function readAccountLanguageMirror(): string | null {
  return readStoredLanguage(accountLanguageMirrorKey)
}

export function saveAccountLanguageMirror(code: string | null): void {
  saveStoredLanguage(accountLanguageMirrorKey, code)
}

export function readAccountLanguageOwner(): string | null {
  return readStoredLanguage(accountLanguageOwnerKey)
}

export function saveAccountLanguageOwner(accountId: number): void {
  saveStoredLanguage(accountLanguageOwnerKey, String(accountId))
}

function primaryLanguage(locale: string): string {
  return locale.split('-')[0]!.toLowerCase()
}

function browserLanguagePreferences(): readonly string[] {
  const browser = globalThis.navigator
  if (!browser) return []
  return browser.languages?.length ? browser.languages : [browser.language]
}

export function detectLanguage(): string {
  const account = readAccountLanguageMirror()
  if (account !== null && metadata.has(account)) return account
  const saved = readDeviceLanguage()
  if (saved !== null && metadata.has(saved)) return saved
  for (const locale of browserLanguagePreferences()) {
    const code = primaryLanguage(locale)
    if (metadata.has(code)) return code
  }
  return fallbackLanguage
}

function initOptions(language: string): InitOptions {
  return {
    lng: language,
    fallbackLng: fallbackLanguage,
    supportedLngs: [...metadata.keys()],
    ns: namespaces,
    defaultNS: 'common',
    resources: { [fallbackLanguage]: { ...germanResources } },
    interpolation: { escapeValue: false },
    returnNull: false,
    react: { useSuspense: false },
  }
}

export async function initI18n(language = detectLanguage()): Promise<void> {
  await i18n.use(initReactI18next).init(initOptions(fallbackLanguage))
  await setLanguage(language)
}

export function initI18nForTests(language = fallbackLanguage): void {
  languageRequest++
  void i18n.use(initReactI18next).init({
    ...initOptions(language),
    initAsync: false,
  })
  if (typeof document !== 'undefined')
    document.documentElement.lang = i18n.language
}

async function loadLanguage(code: string): Promise<void> {
  const missing = namespaces.filter((ns) => !i18n.hasResourceBundle(code, ns))
  const bundles = await Promise.all(
    missing.map(async (ns) => {
      const load = otherMessages[`../locales/${code}/${ns}.json`]
      // eslint-disable-next-line postfuchs/no-literal-text -- Internal diagnostic for a missing bundle.
      if (!load) throw new Error(`Missing locale bundle: ${code}/${ns}`)
      return { ns, messages: await load() }
    }),
  )
  for (const { ns, messages } of bundles)
    i18n.addResourceBundle(code, ns, messages)
}

export async function setLanguage(code: string): Promise<void> {
  const request = ++languageRequest
  const language = metadata.has(code) ? code : fallbackLanguage
  if (language !== fallbackLanguage) await loadLanguage(language)
  if (request !== languageRequest) return
  if (i18n.language !== language) await i18n.changeLanguage(language)
  if (typeof document !== 'undefined')
    document.documentElement.lang = i18n.language
}

export function formatLocale(): string {
  const language = i18n.language ?? fallbackLanguage
  const code = primaryLanguage(language)
  const meta = metadata.get(code) ?? metadata.get(fallbackLanguage)!
  for (const preference of browserLanguagePreferences()) {
    try {
      const locale = new Intl.Locale(preference)
      if (locale.language !== code) continue
      if (!locale.region) continue
      // Only language and region count: script, calendar, digits or hour
      // cycle from a browser preference would show values the date fields
      // cannot read.
      const region = `${locale.language}-${locale.region}`
      if (meta.regions.includes(region)) return region
    } catch {
      // Ignore preferences that are not valid locale tags.
    }
  }
  return meta.locale
}
