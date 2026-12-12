import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const sourceRoot = dirname(fileURLToPath(import.meta.url))

it('reserves native date inputs for the calendar and forbids native time pickers', () => {
  const findings: string[] = []
  for (const entry of readdirSync(sourceRoot, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (
      !entry.isFile() ||
      !/\.tsx?$/u.test(entry.name) ||
      /\.test\./u.test(entry.name)
    )
      continue

    const path = join(entry.parentPath, entry.name)
    const source = readFileSync(path, 'utf8')
    const relativePath = relative(sourceRoot, path)
    for (const match of source.matchAll(
      /\btype\s*=\s*\{?\s*(['"`])(date|time)\1|datetime-local/gu,
    )) {
      if (
        match[2] === 'date' &&
        relativePath === join('components', 'moment-fields.tsx')
      )
        continue

      findings.push(`${relativePath}: ${match[0]}`)
    }
  }

  expect(findings.sort()).toEqual([])
})
