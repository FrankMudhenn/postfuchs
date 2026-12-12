import { readFileSync } from 'node:fs'
import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import postfuchs from './scripts/eslint/postfuchs-i18n.mjs'

const pendingFiles = JSON.parse(
  readFileSync(
    new URL('./apps/web/i18n-pending.json', import.meta.url),
    'utf8',
  ),
)

/** German label tables from @postfuchs/shared that the web app must not show. */
export const germanTables = [
  'backupIssueMessages',
  'calendarIssueMessages',
  'documentTypeLabels',
  'noteKindLabels',
  'photoProblemMessages',
  'senderKindLabels',
  'taskKindLabels',
  'taskStateLabels',
]

export function i18nConfig(pending = []) {
  return [
    {
      files: ['apps/web/src/**/*.{ts,tsx}'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            paths: [
              {
                name: '@postfuchs/shared',
                importNames: germanTables,
                message:
                  'German text: take the label from the translation files or their helper (e.g. documentTypeLabel).',
              },
            ],
          },
        ],
        // A dynamic import would get around the list above.
        'no-restricted-syntax': [
          'error',
          {
            selector: "ImportExpression[source.value='@postfuchs/shared']",
            message:
              'Import @postfuchs/shared statically so the German label tables stay checked.',
          },
        ],
      },
    },
    {
      files: ['apps/web/src/**/*.{ts,tsx}'],
      ignores: [
        '**/*.test.{ts,tsx}',
        'apps/web/src/test-support/**',
        'apps/web/src/test-fixtures/**',
        ...pending,
      ],
      rules: {
        'postfuchs/no-literal-text': 'error',
        'postfuchs/no-fixed-locale': 'error',
      },
    },
    {
      files: ['apps/web/src/lib/i18n.ts'],
      rules: { 'postfuchs/no-fixed-locale': 'off' },
    },
  ]
}

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/dev-dist/',
    '**/coverage/',
    'e2e/.run/',
    'e2e/.tmp/',
    'e2e/.output/',
    'test-results/',
    'playwright-report/',
    'blob-report/',
    'playwright/.cache/',
    '.dev-data/',
    'postfuchs-daten/',
    'postfuchs-daten-kopie*/',
  ]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['**/*.{js,mjs,ts,tsx}'],
    languageOptions: { globals: globals.node },
  },
  {
    ...reactHooks.configs.flat.recommended,
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: { ...reactHooks.configs.flat.recommended.plugins, postfuchs },
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['apps/web/public/theme.js'],
    languageOptions: { globals: globals.browser },
  },
  ...i18nConfig(pendingFiles),
)
