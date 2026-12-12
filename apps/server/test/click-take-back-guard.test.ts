import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

const sourceRoot = new URL('../src/', import.meta.url)

const exceptions = [
  // The shipment consumes the click, and a completed shipment clears it.
  // A failed attempt keeps a standing click or clears one a transmission
  // used up. Neither is a user decision.
  // The due queue projects the stored timestamp without writing it.
  {
    file: 'analysis/queue.ts',
    markers: ['shipment', 'completion', 'attempt', 'projection'],
  },
  // Recovery clears the click only if the request was already sent.
  { file: 'analysis/dispatch.ts', markers: ['interruptedAnalysis'] },
  // The schema declares the timestamp column without writing a value.
  { file: 'db/schema.ts', markers: ['column'] },
]

const interruptionExceptions = new Map([
  // Recovery after a restart or renewed text recognition during an attempt
  // clears only a click that a transmission has already consumed.
  ['analysis/queue.ts', 3],
  // The preceding UPDATE increments the revision in the same transaction.
  ['trash/trash.ts', 1],
])

function sourceFiles(directory: URL, prefix = ''): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(prefix, entry.name)
    if (entry.isDirectory())
      return sourceFiles(new URL(`${entry.name}/`, directory), file)
    return entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts')
      ? [file]
      : []
  })
}

function hasPropertyName(
  property: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
  name: string,
) {
  if (ts.isIdentifier(property.name)) return property.name.text === name
  const key = ts.isComputedPropertyName(property.name)
    ? property.name.expression
    : property.name
  return ts.isStringLiteralLike(key) && key.text === name
}

function propertyValue(object: ts.ObjectLiteralExpression, name: string) {
  const property = object.properties.find(
    (property): property is ts.PropertyAssignment =>
      ts.isPropertyAssignment(property) && hasPropertyName(property, name),
  )
  return property?.initializer.getText()
}

function incrementsRevision(object: ts.ObjectLiteralExpression) {
  return /^sql\s*`\s*\$\{\s*documents\s*\.\s*analysisRevision\s*\}\s*\+\s*1\s*`$/u.test(
    propertyValue(object, 'analysisRevision') ?? '',
  )
}

function interruptionIncrementsRevision(call: ts.CallExpression) {
  let value: ts.Expression = call
  // A conditional spread can contribute the interrupted state to the update.
  while (
    ts.isParenthesizedExpression(value.parent) ||
    (ts.isConditionalExpression(value.parent) &&
      (value.parent.whenTrue === value || value.parent.whenFalse === value))
  ) {
    value = value.parent
  }
  const spread = value.parent
  return (
    ts.isSpreadAssignment(spread) &&
    ts.isObjectLiteralExpression(spread.parent) &&
    incrementsRevision(spread.parent)
  )
}

function* updateAssignments(sql: string) {
  // Mask comments and quoted text while keeping the original source offsets.
  const code = sql.replace(
    /--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*'|"(?:""|[^"])*"/gu,
    (part) =>
      part.replace(/[^\r\n]+/gu, (line) =>
        (/^[-/]/u.test(part) ? ' ' : '~').repeat(line.length),
      ),
  )
  const tokens =
    /\b(?:UPDATE|SET|WHERE|FROM|RETURNING|ORDER|LIMIT)\b|[(),;]|$/giu
  let updating = false
  let depth = 0
  let start: number | undefined
  let assignments: { text: string; index: number }[] = []
  for (const { 0: token, index } of code.matchAll(tokens)) {
    if (token === '(') depth += 1
    if (token === ')') depth -= 1
    if (depth !== 0 || token === ')') continue
    const keyword = token.toUpperCase()
    if (start !== undefined) {
      if (keyword === 'SET') continue
      assignments.push({ text: code.slice(start, index), index: start })
      if (token === ',') {
        start = index + 1
        continue
      }
      yield assignments
      assignments = []
      start = undefined
    }
    if (keyword === 'SET' && updating) start = index + token.length
    if (token !== ',') updating = keyword === 'UPDATE'
  }
}

function isIsoTimestamp(value: ts.Expression) {
  return (
    ts.isCallExpression(value) &&
    !ts.isOptionalChain(value) &&
    ts.isPropertyAccessExpression(value.expression) &&
    value.expression.name.text === 'toISOString' &&
    value.arguments.length === 0
  )
}

function releaseClears(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const clears: {
    location: string
    bumpsRevision: boolean
    marker?: string
  }[] = []
  function record(index: number, bumpsRevision: boolean, marker?: string) {
    const { line } = source.getLineAndCharacterOfPosition(index)
    clears.push({ location: `${file}:${line + 1}`, bumpsRevision, marker })
  }

  function visit(node: ts.Node) {
    // Check the revision in the same object as the possible clear.
    if (
      (ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
      hasPropertyName(node, 'analysisReleasedAt') &&
      (ts.isShorthandPropertyAssignment(node) ||
        !isIsoTimestamp(node.initializer))
    ) {
      const object = node.parent
      const value = ts.isPropertyAssignment(node) ? node.initializer : node.name
      const status = propertyValue(object, 'analysisStatus') ?? ''
      const parent = object.parent
      let marker: string | undefined
      if (
        ts.isCallExpression(parent) &&
        parent.expression.getText() === 'sqliteTable' &&
        parent.arguments[1] === object &&
        /^text\((['"])analysis_released_at\1\)$/u.test(value.getText())
      )
        marker = 'column'
      else if (propertyValue(object, 'analysisSentAt') !== undefined)
        marker = 'shipment'
      else if (/^(['"])complete\1$/u.test(status)) marker = 'completion'
      else if (
        /^(['"])error\1$/u.test(status) &&
        propertyValue(object, 'analysisNextAttemptAt') === 'retryAt'
      )
        marker = 'attempt'
      else if (
        ts.isReturnStatement(parent) &&
        ts.isBlock(parent.parent) &&
        ts.isFunctionDeclaration(parent.parent.parent) &&
        parent.parent.parent.name?.text === 'interruptedAnalysis'
      )
        marker = 'interruptedAnalysis'
      else if (
        ts.isCallExpression(parent) &&
        ts.isPropertyAccessExpression(parent.expression) &&
        parent.expression.name.text === 'select' &&
        value.getText() === 'documents.analysisReleasedAt'
      )
        marker = 'projection'
      record(
        node.getStart(),
        propertyValue(object, 'analysisRevision') === 'nextAnalysisRevision' ||
          incrementsRevision(object),
        marker,
      )
    }

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'interruptedAnalysis'
    ) {
      record(
        node.getStart(),
        interruptionIncrementsRevision(node),
        'interruptedAnalysisCall',
      )
    }

    // Both assignments must be in the same UPDATE's SET clause.
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      for (const assignments of updateAssignments(
        node.getText().slice(1, -1),
      )) {
        const bumpsRevision = assignments.some(({ text }) =>
          /^\s*analysis_revision\s*=\s*analysis_revision\s*\+\s*1\s*$/iu.test(
            text,
          ),
        )
        for (const { text, index } of assignments) {
          if (
            /^\s*analysis_released_at\s*=\s*(?:(?:NULL|CASE)\b|\?)/iu.test(text)
          ) {
            const offset = text.length - text.trimStart().length
            record(node.getStart() + 1 + index + offset, bumpsRevision)
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return clears
}

it('increments the analysis revision whenever a write takes back a click', () => {
  const byFile = new Map(
    sourceFiles(sourceRoot).map((file) => [
      file,
      releaseClears(file, readFileSync(new URL(file, sourceRoot), 'utf8')),
    ]),
  )
  const violations = []
  for (const [file, clears] of byFile) {
    const allowed = exceptions.find((entry) => entry.file === file)?.markers
    for (const { location, bumpsRevision, marker } of clears) {
      if (bumpsRevision) continue
      const excepted =
        marker === 'interruptedAnalysisCall'
          ? interruptionExceptions.has(file)
          : marker !== undefined && allowed?.includes(marker)
      if (excepted) continue
      violations.push(
        `${location}: clearing the click needs a revision increment`,
      )
    }
  }
  expect(violations).toEqual([])

  for (const { file, markers } of exceptions) {
    const clears = (byFile.get(file) ?? []).filter(
      ({ marker }) => marker !== 'interruptedAnalysisCall',
    )
    expect(
      clears.map(({ marker }) => marker).sort(),
      `${file}: unexpected click clears at ${clears.map(({ location }) => location).join(', ')}`,
    ).toEqual([...markers].sort())
  }

  for (const [file, count] of interruptionExceptions) {
    const calls = (byFile.get(file) ?? []).filter(
      ({ marker, bumpsRevision }) =>
        marker === 'interruptedAnalysisCall' && !bumpsRevision,
    )
    expect(
      calls,
      `${file}: interrupted analysis calls without a revision increment at ${calls.map(({ location }) => location).join(', ')}`,
    ).toHaveLength(count)
  }

  expect(
    byFile.get('trash/trash.ts')?.filter(({ marker }) => marker === undefined)
      .length,
    'trash/trash.ts',
  ).toBeGreaterThanOrEqual(1)
  expect(
    byFile.get('analysis/release.ts')?.length,
    'analysis/release.ts',
  ).toBeGreaterThanOrEqual(2)
  expect(
    byFile.get('ingestion/scanner.ts')?.length,
    'ingestion/scanner.ts',
  ).toBeGreaterThanOrEqual(1)
})
