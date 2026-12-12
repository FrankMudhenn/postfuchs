// @vitest-environment node

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, it } from 'vitest'

const sourceDir = fileURLToPath(new URL('.', import.meta.url))
const allowlist = {
  // Short notice after saving: never covers the control in use; success hides itself, errors stay until closed.
  'components/save-notice.tsx': 1,
} as Record<string, number>

function hasFloatingBar(value: string): boolean {
  const tokens = value.split(/\s+/u)
  return (
    tokens.some((token) => /^(?:[a-z0-9-]+:)*(?:sticky|fixed)$/u.test(token)) &&
    tokens.some((token) => /^(?:[a-z0-9-]+:)*bottom-/u.test(token))
  )
}

function countFloatingBars(file: string): number {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
  )

  let count = 0
  function visit(node: ts.Node): void {
    if (ts.isStringLiteralLike(node) && hasFloatingBar(node.text)) count++
    if (ts.isTemplateExpression(node)) {
      const parts = [
        node.head.text,
        ...node.templateSpans.map((span) => span.literal.text),
      ]
      if (hasFloatingBar(parts.join('${}'))) count++
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return count
}

it('keeps action bars in the page flow', () => {
  const files = readdirSync(sourceDir, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /\.tsx?$/u.test(entry.name) &&
        !/\.test\.tsx?$/u.test(entry.name),
    )
    .map((entry) => relative(sourceDir, join(entry.parentPath, entry.name)))

  expect(files.length).toBeGreaterThan(0)
  expect(files).toContain('components/letter-selection.tsx')
  expect(files).toContain('pages/payments.tsx')

  const violations = files.filter(
    (file) => countFloatingBars(join(sourceDir, file)) > (allowlist[file] ?? 0),
  )
  expect(violations).toEqual([])
})

it('detects bars positioned at the bottom', () => {
  expect(hasFloatingBar('sticky bottom-4 z-30 flex')).toBe(true)
  expect(hasFloatingBar('md:fixed md:bottom-[2rem]')).toBe(true)
  expect(hasFloatingBar('sticky top-0 z-50')).toBe(false)
  expect(hasFloatingBar('fixed inset-0 z-50')).toBe(false)
})
