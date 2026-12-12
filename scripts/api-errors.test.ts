import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apiErrorCodes } from '@postfuchs/shared'
import { expect, it } from 'vitest'
import { germanErrorMessages } from '../apps/server/src/api-errors.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const serverSource = join(root, 'apps/server/src')

function readMessages(language: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(
      join(root, `apps/web/src/locales/${language}/errors.json`),
      'utf8',
    ),
  ) as Record<string, unknown>
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')
      ? [path]
      : []
  })
}

it('has a German and an English text for every error code, and no others', () => {
  const codes = [...apiErrorCodes].sort()
  expect(Object.keys(readMessages('de')).sort()).toEqual(codes)
  expect(Object.keys(readMessages('en')).sort()).toEqual(codes)
})

it('sends the German text the web app shows for each code', () => {
  // The server's fallback text and the German page text must not drift
  // apart: pages show the German text for a code, word for word as before.
  const german = readMessages('de')
  const drift = apiErrorCodes.filter(
    (code) => german[code] !== germanErrorMessages[code],
  )
  expect(drift).toEqual([])
})

it('gives every German text its own code', () => {
  // One text, one code: two codes for the same sentence would let a code
  // tell more than the sentence.
  const texts = Object.values(germanErrorMessages)
  expect(texts.filter((text, index) => texts.indexOf(text) !== index)).toEqual(
    [],
  )
})

it('answers errors only through the error helper', () => {
  // A body with `message` written by hand would carry no code.
  // Also a shorthand `{ message }` and objects nested one level deep; a body
  // built beforehand and sent as a variable is left to review.
  const handWritten =
    /(?:\.send|JSON\.stringify)\(\s*\{(?:[^{}]|\{[^{}]*\})*?\bmessage\b\s*[:,}]/su
  const offenders = sourceFiles(serverSource)
    .filter((path) => !path.endsWith('/api-errors.ts'))
    .filter((path) => handWritten.test(readFileSync(path, 'utf8')))
    .map((path) => relative(root, path))
  expect(offenders).toEqual([])
})

// Schemas whose messages the server passes on as error codes. A message
// written into such a schema directly would have no code and reach the page
// as the general "invalid input" text.
const passedOnSchemas = [
  { file: 'packages/shared/src/backup.ts', table: 'backupIssueMessages' },
  {
    file: 'packages/shared/src/calendar-sync.ts',
    table: 'calendarIssueMessages',
  },
]

it('takes every message of a passed-on schema from its table of codes', () => {
  const direct = passedOnSchemas.flatMap(({ file, table }) => {
    const source = readFileSync(join(root, file), 'utf8')
    expect(source).toContain(`${table}[`)
    // `error:`/`message:` options and the short form `.min(1, '…')`.
    const values = [
      ...source.matchAll(/\b(?:error|message)\s*:\s*([^,}\n]+)/gu),
      ...source.matchAll(
        /\.(?:min|max|length|regex|refine|superRefine|check|startsWith|endsWith|includes)\((?:[^()]|\([^()]*\))*?,\s*(['"`])/gu,
      ),
    ]
    return (
      values
        // A string, or a function returning one: `error: () => '…'`.
        .filter(([, value]) =>
          /^(?:\([^)]*\)\s*=>\s*)?['"`]/u.test(value?.trim() ?? ''),
        )
        .map(([match]) => `${file}: ${match.trim()}`)
    )
  })
  expect(direct).toEqual([])
})
