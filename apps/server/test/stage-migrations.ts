import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from 'vitest'
import migrationJournal from '../drizzle/meta/_journal.json' with { type: 'json' }

/** Copy a historical migration set into a fresh folder inside the test's data directory. */
export function stageMigrations(
  dataDir: string,
  count: number,
  lastTag: string,
) {
  const entries = migrationJournal.entries.slice(0, count)
  expect(entries).toHaveLength(count)
  expect(entries.at(-1)).toMatchObject({ idx: count - 1, tag: lastTag })

  mkdirSync(dataDir, { recursive: true })
  const folder = mkdtempSync(join(dataDir, 'migrations-'))
  mkdirSync(join(folder, 'meta'))
  writeFileSync(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...migrationJournal, entries }),
  )
  for (const { tag } of entries)
    copyFileSync(
      new URL(`../drizzle/${tag}.sql`, import.meta.url),
      join(folder, `${tag}.sql`),
    )
  return folder
}
