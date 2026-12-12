import { randomUUID } from 'node:crypto'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import type { PdfTools } from '../src/ingestion/tools.js'
import { tempEnvironment } from './fixtures.js'
import { ingestionFixture, sha256, waitLimit } from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

// Fixed names from the design of #20 and #68; deliberately not imported.
const handover = '.postfuchs-uebergabe'
const waitFor = { interval: 5, timeout: waitLimit }

function fakeTools(): PdfTools {
  return {
    pageCount: async () => 1,
    recognize: async (original, output) =>
      writeFile(output, await readFile(original)),
    extractText: async () => 'Erfundener Brief',
    renderThumbnails: async (_pdf, prefix) =>
      writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
    imagesToPdf: async () => {
      throw new Error('Hier werden keine Fotos erwartet.')
    },
  }
}

it('takes a handed-over letter whose record is a link as private', async () => {
  const environment = tempEnvironment()
  const item = join(environment.POSTFUCHS_SCAN_DIR, handover, randomUUID())
  await mkdir(item, { recursive: true, mode: 0o700 })
  // A record elsewhere that says "scan"; never read through the link.
  const elsewhere = join(dirname(environment.POSTFUCHS_SCAN_DIR), 'info.json')
  await writeFile(
    elsewhere,
    JSON.stringify({
      source: 'scan',
      legacy: false,
      name: Buffer.from('Verweis-0123abcd.pdf').toString('hex'),
    }),
  )
  await symlink(elsewhere, join(item, 'info.json'))
  const letter = textPdf(['Erfundener Brief mit verlinkter Begleitdatei'])
  await writeFile(join(item, 'datei'), letter)

  const fixture = ingestionFixture(Fastify().log, environment)
  let now = 0
  fixture.start({ tools: fakeTools(), clock: () => now })
  // Taken once it is stable.
  await fixture.fullPass()
  now += 60_000
  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        {
          sha256: sha256(letter),
          source: 'privat',
          analysisStatus: 'skipped',
        },
      ]),
    waitFor,
  )
})
