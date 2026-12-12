// Issue #81: the first sweep after a start compacts the full-text index even
// without a new deletion, because a deletion just before a stop may not have
// been compacted. A file of its own: the sweep keeps that state per process.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { openDatabase } from '../src/database.js'
import { sweepTrash } from '../src/trash/trash.js'
import { startTrashApp } from './trash-fixture.js'

it('compacts the full-text index in the first sweep after a start, even without a new deletion', async () => {
  const context = await startTrashApp()
  const letter = context.letter({
    ocrText: 'Erfundener Text Kurzschwanzkänguru',
  })
  context.letter({ ocrText: 'Erfundener Rest' })
  // As if PostFuchs stopped right after deleting the row, before compacting.
  context.sqlite.prepare('DELETE FROM document WHERE id = ?').run(letter.id)
  const files = () =>
    ['postfuchs.sqlite', 'postfuchs.sqlite-wal']
      .map((name) => join(context.config.dataDir, name))
      .filter((path) => existsSync(path))
      .map((path) => readFileSync(path).toString('latin1'))
      .join('')
  expect(files()).toContain('kurzschwanz')
  const database = openDatabase(context.config.dataDir)
  onTestFinished(() => {
    database.sqlite.close()
  })
  expect(
    await sweepTrash(
      database,
      context.config.archiveDir,
      new Date('2026-11-22T12:00:00.000Z'),
      context.app.log,
    ),
  ).toBe(0)
  expect(files()).not.toContain('kurzschwanz')
})
