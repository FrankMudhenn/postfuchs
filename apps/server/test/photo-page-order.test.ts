import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, onTestFinished } from 'vitest'
import { pdfTools } from '../src/ingestion/tools.js'
import { hasPhotoTools, realPhoto } from './real-photos.js'

const exec = promisify(execFile)
const requireTools = process.env.POSTFUCHS_REQUIRE_OCR_TESTS === '1'

it.skipIf(!hasPhotoTools && !requireTools)(
  'keeps three distinct photos in input order in the converted PDF',
  { timeout: 60_000 },
  async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'postfuchs-fotoreihenfolge-'),
    )
    onTestFinished(() => rm(directory, { recursive: true, force: true }))

    const first = join(directory, 'seite-001.jpg')
    const second = join(directory, 'seite-002.png')
    const third = join(directory, 'seite-003.jpg')
    await writeFile(first, await realPhoto(['Erste Seite'], { scale: 0.3 }))
    await writeFile(
      second,
      await realPhoto(['Zweite Seite'], { scale: 0.4, format: 'PNG' }),
    )
    await writeFile(third, await realPhoto(['Dritte Seite'], { scale: 0.5 }))

    const output = join(directory, 'aus-fotos.pdf')
    await pdfTools.imagesToPdf(
      [
        { path: first, rotation: 0 },
        { path: second, rotation: 90 },
        { path: third, rotation: 270 },
      ],
      output,
      AbortSignal.timeout(20_000),
    )

    // The embedded image dimensions identify each page, even after rotation.
    const { stdout } = await exec('pdfimages', ['-list', output], {
      timeout: 5_000,
    })
    const images = [
      ...stdout.matchAll(/^\s*(\d+) +\d+ +image +(\d+) +(\d+)/gmu),
    ].map(([, page, width, height]) => [
      Number(page),
      Number(width),
      Number(height),
    ])
    expect(images).toEqual([
      [1, 510, 660],
      [2, 880, 680],
      [3, 1100, 850],
    ])
  },
)
