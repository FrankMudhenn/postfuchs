import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import { expect, it } from 'vitest'
import tseslint from 'typescript-eslint'
import { i18nConfig } from '../eslint.config.js'
import postfuchs from './eslint/postfuchs-i18n.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const locales = join(root, 'apps/web/src/locales')
const pendingPath = join(root, 'apps/web/i18n-pending.json')
const languages = readdirSync(locales, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()

type Messages = Record<string, unknown>

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function isObject(value: unknown): value is Messages {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

const tokenPattern = /\{\{[^{}]+\}\}|<\/?[\p{L}\d][^<>]*>/gu

/** Placeholders and tags of one message, each as often as it occurs. */
function messageTokens(values: unknown[]): string[] {
  return values
    .flat()
    .filter(hasText)
    .flatMap((text) => text.match(tokenPattern) ?? [])
    .sort()
}

/** Placeholders and tags used by any form of a plural message. */
function pluralTokens(values: unknown[]): string[] {
  return [...new Set(messageTokens(values))].sort()
}

function compareMessages(
  reference: unknown,
  translation: unknown,
  language: string,
  file: string,
) {
  const categories = new Intl.PluralRules(language).resolvedOptions()
    .pluralCategories
  const issues: string[] = []

  function report(key: string, problem: string) {
    issues.push(`${language}/${file} ${key}: ${problem}`)
  }

  function checkValue(reference: unknown, value: unknown, key: string) {
    if (Array.isArray(reference)) {
      if (!Array.isArray(value) || value.length !== reference.length) {
        report(key, `expected an array with ${reference.length} entries`)
      } else if (!value.every(hasText)) {
        report(key, 'expected an array of non-empty strings')
      }
    } else if (!hasText(value)) {
      report(key, 'expected a non-empty string')
    }
  }

  function checkTokens(
    reference: unknown[],
    values: unknown[],
    key: string,
    tokens = messageTokens,
  ) {
    const expected = tokens(reference)
    const found = tokens(values)
    if (JSON.stringify(expected) !== JSON.stringify(found)) {
      report(
        key,
        `expected placeholders and tags ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`,
      )
    }
  }

  function compareObject(
    reference: unknown,
    translation: unknown,
    prefix = '',
  ) {
    if (!isObject(reference) || !isObject(translation)) {
      report(
        prefix || '<root>',
        'expected an object containing translation keys',
      )
      return
    }

    const ordinary = new Map<string, unknown>()
    const plurals = new Map<string, Map<string, unknown>>()
    for (const [key, value] of Object.entries(reference)) {
      const match = /^(.+)_(zero|one|two|few|many|other)$/u.exec(key)
      if (match) {
        const [, base, category] = match
        const forms = plurals.get(base!) ?? new Map<string, unknown>()
        forms.set(category!, value)
        plurals.set(base!, forms)
      } else {
        ordinary.set(key, value)
      }
    }

    const expected = new Set(ordinary.keys())
    for (const base of plurals.keys()) {
      for (const category of categories) expected.add(`${base}_${category}`)
    }
    for (const key of expected) {
      if (!Object.hasOwn(translation, key)) report(prefix + key, 'missing key')
    }
    for (const key of Object.keys(translation)) {
      if (!expected.has(key)) report(prefix + key, 'unexpected key')
    }

    for (const [key, source] of ordinary) {
      if (!Object.hasOwn(translation, key)) continue
      const value = translation[key]
      if (isObject(source)) {
        compareObject(source, value, `${prefix}${key}.`)
      } else {
        checkValue(source, value, prefix + key)
        if (
          Array.isArray(source) &&
          Array.isArray(value) &&
          value.length === source.length
        ) {
          source.forEach((entry, index) =>
            checkTokens([entry], [value[index]], `${prefix}${key}.${index}`),
          )
        } else {
          checkTokens([source], [value], prefix + key)
        }
      }
    }

    for (const [base, forms] of plurals) {
      const translatedForms = []
      for (const category of categories) {
        const key = `${base}_${category}`
        if (!Object.hasOwn(translation, key)) continue
        const value = translation[key]
        checkValue(
          forms.get(category) ?? forms.get('other'),
          value,
          prefix + key,
        )
        translatedForms.push(value)
      }
      checkTokens(
        [...forms.values()],
        translatedForms,
        prefix + base,
        pluralTokens,
      )
    }
  }

  compareObject(reference, translation)
  return issues
}

it('provides both required language directories', () => {
  expect(languages).toEqual(expect.arrayContaining(['de', 'en']))
  expect(readdirSync(join(locales, 'de'))).toContain('meta.json')
})

/** meta.json holds a region list besides texts; it is checked on its own below. */
function withoutSettings(file: string, messages: unknown): unknown {
  if (
    file !== 'meta.json' ||
    typeof messages !== 'object' ||
    messages === null ||
    Array.isArray(messages)
  )
    return messages
  return Object.fromEntries(
    Object.entries(messages).filter(([key]) => key !== 'regions'),
  )
}

it('provides the required German translation files', () => {
  expect(readdirSync(join(locales, 'de'))).toEqual(
    expect.arrayContaining([
      'meta.json',
      'common.json',
      'auth.json',
      'settings.json',
    ]),
  )
})

it.each(languages)(
  'validates the translation files for %s against German',
  (language) => {
    const files = readdirSync(join(locales, 'de')).sort()
    expect(
      readdirSync(join(locales, language)).sort(),
      `${language}: locale files`,
    ).toEqual(files)

    const issues = files.flatMap((file) =>
      compareMessages(
        withoutSettings(file, readJson(join(locales, 'de', file))),
        withoutSettings(file, readJson(join(locales, language, file))),
        language,
        file,
      ),
    )
    expect(issues).toEqual([])

    const meta = readJson(join(locales, language, 'meta.json')) as Messages
    expect(
      hasText(meta.name),
      `${language}/meta.json name: expected a non-empty string`,
    ).toBe(true)
    expect(
      hasText(meta.locale),
      `${language}/meta.json locale: expected a non-empty string`,
    ).toBe(true)
    const locale = meta.locale as string
    expect(
      () => Intl.getCanonicalLocales(locale),
      `${language}/meta.json locale: invalid locale tag`,
    ).not.toThrow()
    expect(
      new Intl.Locale(locale).language,
      `${language}/meta.json locale: primary language`,
    ).toBe(language)
    const regions = meta.regions
    expect(
      Array.isArray(regions) && regions.every(hasText),
      `${language}/meta.json regions: expected a list of locale tags`,
    ).toBe(true)
    for (const region of regions as string[]) {
      const tag = new Intl.Locale(region)
      expect(
        tag.language === language && tag.region !== undefined,
        `${language}/meta.json regions: ${region} is not a region of ${language}`,
      ).toBe(true)
      expect(tag.baseName, `${language}/meta.json regions: ${region}`).toBe(
        region,
      )
    }
    expect(
      regions,
      `${language}/meta.json regions: must contain the locale`,
    ).toContain(locale)
  },
)

it('reports a missing nested key', () => {
  expect(
    compareMessages(
      { action: { save: 'Speichern' } },
      { action: {} },
      'en',
      'common.json',
    ),
  ).toEqual(['en/common.json action.save: missing key'])
})

it('reports an unexpected key', () => {
  expect(
    compareMessages(
      { save: 'Speichern' },
      { save: 'Save', cancel: 'Cancel' },
      'en',
      'common.json',
    ),
  ).toEqual(['en/common.json cancel: unexpected key'])
})

it('requires the other plural form for both English and German', () => {
  const german = { count_one: 'Ein Brief', count_other: 'Briefe' }
  expect(
    compareMessages(german, { count_one: 'One letter' }, 'en', 'common.json'),
  ).toEqual(['en/common.json count_other: missing key'])
  const incompleteGerman = { count_one: 'Ein Brief' }
  expect(
    compareMessages(incompleteGerman, incompleteGerman, 'de', 'common.json'),
  ).toEqual(['de/common.json count_other: missing key'])
})

it('accepts the plural forms of the target language and compares tokens across forms', () => {
  const german = {
    count_one: 'Ein Brief',
    count_other: '<b>{{count}} Briefe</b>',
  }
  const russian = {
    count_one: '<b>{{count}} письмо</b>',
    count_few: 'Письма',
    count_many: 'Писем',
    count_other: 'Письма',
  }
  expect(compareMessages(german, russian, 'ru', 'common.json')).toEqual([])
  expect(
    compareMessages(
      german,
      { ...russian, count_two: 'Письма' },
      'ru',
      'common.json',
    ),
  ).toEqual(['ru/common.json count_two: unexpected key'])
})

it('reports a changed placeholder or a missing tag', () => {
  expect(
    compareMessages(
      { hello: 'Hallo {{name}}' },
      { hello: 'Hello {{person}}' },
      'en',
      'common.json',
    ),
  ).toEqual([
    'en/common.json hello: expected placeholders and tags ["{{name}}"], found ["{{person}}"]',
  ])
  expect(
    compareMessages(
      { hello: '<b>Hallo</b>' },
      { hello: 'Hello' },
      'en',
      'common.json',
    ),
  ).toEqual([
    'en/common.json hello: expected placeholders and tags ["</b>","<b>"], found []',
  ])
})

it('validates the contents and length of arrays', () => {
  const german = { actions: ['Speichern', 'Abbrechen'] }
  expect(
    compareMessages(
      german,
      { actions: ['Save', 'Cancel'] },
      'en',
      'common.json',
    ),
  ).toEqual([])
  expect(
    compareMessages(german, { actions: ['Save'] }, 'en', 'common.json'),
  ).toEqual(['en/common.json actions: expected an array with 2 entries'])
  expect(
    compareMessages(german, { actions: ['Save', ' '] }, 'en', 'common.json'),
  ).toEqual(['en/common.json actions: expected an array of non-empty strings'])
  // A repeated placeholder or tag must stay repeated in a single message.
  expect(
    compareMessages(
      { greeting: '{{name}} und {{name}}', marked: '<b>a</b> <b>b</b>' },
      { greeting: '{{name}} and you', marked: '<b>a and b</b>' },
      'en',
      'x.json',
    ),
  ).toEqual([
    'en/x.json greeting: expected placeholders and tags ["{{name}}","{{name}}"], found ["{{name}}"]',
    'en/x.json marked: expected placeholders and tags ["</b>","</b>","<b>","<b>"], found ["</b>","<b>"]',
  ])
  // Placeholders and tags are compared entry by entry.
  const counted = { items: ['{{count}} Briefe', '<b>Neu</b>'] }
  expect(
    compareMessages(
      counted,
      { items: ['letters', '<b>New</b>'] },
      'en',
      'x.json',
    ),
  ).toEqual([
    'en/x.json items.0: expected placeholders and tags ["{{count}}"], found []',
  ])
  expect(
    compareMessages(
      counted,
      { items: ['<b>{{count}}</b> letters', 'New'] },
      'en',
      'x.json',
    ),
  ).toEqual([
    'en/x.json items.0: expected placeholders and tags ["{{count}}"], found ["</b>","<b>","{{count}}"]',
    'en/x.json items.1: expected placeholders and tags ["</b>","<b>"], found []',
  ])
})

it('lists only existing files with remaining translation findings', async () => {
  const pending = readJson(pendingPath) as string[]
  expect(pending).toEqual([...new Set(pending)].sort())
  for (const path of pending) {
    expect(path).toMatch(/^apps\/web\/src\/.+\.(ts|tsx)$/u)
    expect(existsSync(join(root, path)), `${path}: Datei fehlt`).toBe(true)
  }
  if (pending.length === 0) return

  // Only the parser and the two rules: the full repository configuration
  // takes too long for a test on a busy machine.
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.{ts,tsx}'],
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: { postfuchs },
      },
      ...i18nConfig(),
    ],
  })
  const results = await eslint.lintFiles(pending)
  const withFindings = new Set(
    results
      .filter(({ messages }) =>
        messages.some(
          ({ ruleId }) =>
            ruleId === 'postfuchs/no-literal-text' ||
            ruleId === 'postfuchs/no-fixed-locale',
        ),
      )
      .map(({ filePath }) => relative(root, filePath)),
  )
  for (const path of pending) {
    expect(
      withFindings.has(path),
      `${path}: Datei ist umgestellt – bitte aus apps/web/i18n-pending.json streichen`,
    ).toBe(true)
  }
}, 120_000)

it('forbids the German label tables from @postfuchs/shared in the web app', async () => {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.{ts,tsx}'],
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: { postfuchs },
      },
      ...i18nConfig(),
    ],
  })
  const lint = async (code: string, filePath: string) =>
    (await eslint.lintText(code, { filePath: join(root, filePath) }))
      .flatMap(({ messages }) => messages)
      .filter(
        ({ ruleId }) =>
          ruleId === 'no-restricted-imports' ||
          ruleId === 'no-restricted-syntax',
      ).length

  for (const name of [
    'backupIssueMessages',
    'calendarIssueMessages',
    'documentTypeLabels',
    'noteKindLabels',
    'photoProblemMessages',
    'senderKindLabels',
    'taskKindLabels',
    'taskStateLabels',
  ]) {
    expect(
      await lint(
        `import { ${name} } from '@postfuchs/shared'\nexport const x = ${name}\n`,
        'apps/web/src/pages/example.tsx',
      ),
      name,
    ).toBe(1)
  }
  expect(
    await lint(
      "export { taskKindLabels } from '@postfuchs/shared'\n",
      'apps/web/src/lib/example.ts',
    ),
  ).toBe(1)
  expect(
    await lint(
      "import { documentTypeLabels } from '@postfuchs/shared'\nexport const x = documentTypeLabels\n",
      'apps/web/src/pages/example.test.tsx',
    ),
  ).toBe(1)
  expect(
    await lint(
      "import * as shared from '@postfuchs/shared'\nexport const x = shared.documentTypeLabels\n",
      'apps/web/src/lib/example.ts',
    ),
  ).toBe(1)
  expect(
    await lint(
      "export async function x() {\n  const { documentTypeLabels } = await import('@postfuchs/shared')\n  return documentTypeLabels\n}\n",
      'apps/web/src/lib/example.ts',
    ),
  ).toBe(1)
  expect(
    await lint(
      "import { documentTypes } from '@postfuchs/shared'\nexport const x = documentTypes\n",
      'apps/web/src/pages/example.tsx',
    ),
  ).toBe(0)
}, 120_000)
