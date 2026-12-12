// Issue #81: letters in the trash keep all their rows, so every query that
// reads letters or their payments, tags or contract links must go through
// documents/active.ts. This test reads the server's source and fails for a
// query that reads one of these tables directly. A deliberate exception is
// marked with a "trash-guard:" comment on the line before (or the same line)
// saying why; the trash module itself, which works on the trash, is exempt.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url))

// Files that work on the trash or define the expressions themselves.
const exempt = new Set([
  'documents/active.ts',
  'trash/trash.ts',
  'trash/routes.ts',
  'trash/files.ts',
  'db/schema.ts',
])

const guardedTables = [
  'document',
  'payment',
  'document_tag',
  'contract_document',
]
const guardedDrizzle = [
  'documents',
  'payments',
  'documentTags',
  'contractDocuments',
]

// SQL that reads a guarded table: FROM or JOIN it (but not DELETE FROM).
const rawRead = new RegExp(
  String.raw`(?<!DELETE\s+)\b(?:FROM|JOIN)\s+["\x60\[]?(${guardedTables.join('|')})\b["\x60\]]?(?!_|\.)`,
  'giu',
)
// Drizzle that reads a guarded table.
const drizzleRead = new RegExp(
  String.raw`\.(?:from|innerJoin|leftJoin|rightJoin|fullJoin)\(\s*(${guardedDrizzle.join('|')})\s*[,)]`,
  'gu',
)

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.ts') ? [path] : []
  })
}

// A drizzle table put into an sql`` template: FROM ${documents}.
const templateRead = new RegExp(
  String.raw`\b(?:FROM|JOIN)\s+\$\{\s*(${guardedDrizzle.join('|')})\s*\}`,
  'giu',
)
/** Drizzle's query API on a guarded table (db.query.documents...). */
const queryApiRead = new RegExp(
  String.raw`\.query\.(${guardedDrizzle.join('|')})\b`,
  'gu',
)

/**
 * Direct reads of guarded tables, as "file:line: match", unmarked only. The
 * whole file is searched at once, so a query broken over lines is found too;
 * the line is the one where the match starts.
 */
function unguardedReads(file: string, text: string) {
  const lines = text.split('\n')
  // Comment lines never count as a query; blanked out, lines and offsets stay.
  const code = lines
    .map((line) =>
      /^\s*(\/\/|\*)/u.test(line) ? ' '.repeat(line.length) : line,
    )
    .join('\n')
  const found: { index: number; text: string }[] = []
  for (const pattern of [rawRead, drizzleRead, queryApiRead, templateRead]) {
    pattern.lastIndex = 0
    for (const match of code.matchAll(pattern)) {
      const index = code.slice(0, match.index).split('\n').length - 1
      const marked = [lines[index] ?? '', lines[index - 1] ?? ''].some(
        (nearby) => nearby.includes('trash-guard:'),
      )
      if (!marked)
        found.push({ index, text: match[0].replace(/\s+/gu, ' ').trim() })
    }
  }
  return found
    .sort((first, second) => first.index - second.index)
    .map(({ index, text }) => `${file}:${index + 1}: ${text}`)
}

describe('queries and letters in the trash', () => {
  it('reads letters, payments, tags and contract links only through documents/active.ts', () => {
    const found = sourceFiles(sourceRoot).flatMap((path) => {
      const file = relative(sourceRoot, path)
      if (exempt.has(file)) return []
      return unguardedReads(file, readFileSync(path, 'utf8'))
    })
    expect(found).toEqual([])
  })

  it('recognises direct reads in every form it guards against', () => {
    // The patterns themselves: each of these must be caught ...
    expect(
      unguardedReads(
        'example.ts',
        [
          "sqlite.prepare('SELECT id FROM document WHERE id = ?')",
          '`SELECT 1 FROM payment p JOIN document d ON d.id = p.document_id`',
          "'SELECT tag_id FROM document_tag'",
          '`FROM "document" d`',
          '`LEFT JOIN contract_document cd ON cd.contract_id = c.id`',
          '.from(documents)',
          '.innerJoin(payments, eq(payments.id, 1))',
          '.leftJoin(documentTags, x)',
          '.from(contractDocuments)',
          '`SELECT 1 FROM',
          '  document WHERE id = ?`',
          '.from(',
          '  documents,',
          ')',
          'db.query.payments.findMany()',
          'sql`x IN (SELECT y FROM ${documents} WHERE z)`',
          "'SELECT id FROM \x60payment\x60 WHERE x'",
          "'SELECT id FROM [document_tag] WHERE x'",
        ].join('\n'),
      ),
    ).toEqual([
      'example.ts:1: FROM document',
      'example.ts:2: FROM payment',
      'example.ts:2: JOIN document',
      'example.ts:3: FROM document_tag',
      'example.ts:4: FROM "document"',
      'example.ts:5: JOIN contract_document',
      'example.ts:6: .from(documents)',
      'example.ts:7: .innerJoin(payments,',
      'example.ts:8: .leftJoin(documentTags,',
      'example.ts:9: .from(contractDocuments)',
      'example.ts:10: FROM document',
      'example.ts:12: .from( documents,',
      'example.ts:15: .query.payments',
      'example.ts:16: FROM ${documents}',
      'example.ts:17: FROM \x60payment\x60',
      'example.ts:18: FROM [document_tag]',
    ])
    // ... and these are not reads of a guarded table, or are marked.
    expect(
      unguardedReads(
        'example.ts',
        [
          "'DELETE FROM payment WHERE id = ?'",
          "'SELECT rowid FROM document_fts WHERE document_fts MATCH ?'",
          '`FROM ${activeDocument} d`',
          '.from(activeDocuments)',
          '// trash-guard: the letter itself, by its ID',
          "'SELECT 1 FROM document WHERE id = ?'",
          "'UPDATE document SET case_id = ? WHERE id = ?'",
          '  // SELECT x FROM document in a comment',
        ].join('\n'),
      ),
    ).toEqual([])
  })
})
