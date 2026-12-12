// The test clock of the ingestion fixture moves only between scan rounds
// (#83): within one round every scan folder sees the same test time.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import Fastify from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { PdfTools } from '../src/ingestion/tools.js'
import { tempEnvironment } from './fixtures.js'
import { ingestionFixture, waitLimit } from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'

// The file system is a dependency of the code under test. This stand-in
// passes every call through and only lets the test act at the moment the
// scanner lists a folder.
const hooks = vi.hoisted(() => ({
  beforeReaddir: undefined as undefined | ((path: string) => void),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      hooks.beforeReaddir?.(String(args[0]))
      return actual.readdir(...args)
    }) as typeof actual.readdir,
  }
})

const tools: PdfTools = {
  pageCount: async () => 1,
  recognize: async () => undefined,
  extractText: async () => 'Erfundener Text',
  renderThumbnails: async () => undefined,
  imagesToPdf: async () => {
    throw new Error('Hier werden keine Fotos erwartet.')
  },
}

it('lets a jump asked for in the middle of a scan round apply only from the next round', async () => {
  const fixture = ingestionFixture(
    Fastify().log,
    tempEnvironment({ legacy: true }),
  )
  const { scanPrivateDir, scanLegacyDir } = fixture.config
  const letter = textPdf(['Erfundener alter privater Brief'])
  await writeFile(join(scanLegacyDir!, 'alt.pdf'), letter)
  await writeFile(join(scanPrivateDir, 'alt-privat.pdf'), letter)
  fixture.start({ tools, clock: fixture.clock })
  // Both copies have been seen, at test time 0.
  await fixture.fullPass()

  // Within the next round: "altbestand" has been read at the old time, and
  // "privat" is about to be read. A jump right here would let only the
  // private copy count as stable in this round.
  let asked = false
  hooks.beforeReaddir = (path) => {
    if (asked || path !== scanPrivateDir) return
    asked = true
    fixture.requestJump()
  }
  onTestFinished(() => {
    hooks.beforeReaddir = undefined
  })

  // Both copies become stable in the same, later round; "altbestand" is
  // read first there, so the letter keeps its name and mark, and the private
  // copy makes it private.
  await vi.waitFor(
    () =>
      expect(
        fixture
          .rows()
          .map((row) => [row.originalFileName, row.source, row.legacy]),
      ).toEqual([['alt.pdf', 'privat', true]]),
    { interval: 10, timeout: waitLimit },
  )
  expect(asked).toBe(true)
})
