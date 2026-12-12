import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, onTestFinished } from 'vitest'
import { pdfTools } from '../src/ingestion/tools.js'
import {
  hasPhotoTools,
  metadataMarker,
  pdfSearchText,
  realPhoto,
} from './real-photos.js'

const exec = promisify(execFile)
const requireTools = process.env.POSTFUCHS_REQUIRE_OCR_TESTS === '1'
const signal = new AbortController().signal

async function workspace() {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-fototools-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  return directory
}

async function pageSizes(pdf: string) {
  const { stdout } = await exec('pdfinfo', ['-f', '1', '-l', '99', pdf])
  return [
    ...stdout.matchAll(/^Page +\d+ size: +([\d.]+) x ([\d.]+) pts/gmu),
  ].map(([, width, height]) =>
    Number(width) > Number(height) ? 'quer' : 'hoch',
  )
}

describe.skipIf(!hasPhotoTools && !requireTools)(
  'real photo tools',
  // Several real conversions per test; slower on a busy machine.
  { timeout: 60_000 },
  () => {
    it('writes the photos as a PDF that contains none of their metadata', async () => {
      const directory = await workspace()
      const photo = await realPhoto(['Erfundener Brief mit Standort'], {
        metadata: true,
      })
      // The photo really carries EXIF with GPS, a comment and XMP data.
      expect(photo.includes('Exif\0\0', 0, 'latin1')).toBe(true)
      expect(photo.includes(metadataMarker)).toBe(true)
      expect(photo.includes('adobe:ns:meta')).toBe(true)
      await writeFile(join(directory, 'seite-001.jpg'), photo)
      await writeFile(join(directory, 'seite-002.jpg'), photo)
      const output = join(directory, 'aus-fotos.pdf')

      const result = await pdfTools.imagesToPdf(
        [
          { path: join(directory, 'seite-001.jpg'), rotation: 0 },
          { path: join(directory, 'seite-002.jpg'), rotation: 0 },
        ],
        output,
        signal,
      )

      expect(result).toEqual({ qualityWarning: null })
      const pdf = await readFile(output)
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
      const searchable = pdfSearchText(pdf)
      expect(searchable.includes(metadataMarker)).toBe(false)
      expect(searchable.includes('Exif\0\0', 0, 'latin1')).toBe(false)
      expect(searchable.includes('adobe:ns:meta')).toBe(false)
      expect(await pageSizes(output)).toEqual(['hoch', 'hoch'])
    })

    it('turns pages upright by their EXIF orientation and the chosen rotation', async () => {
      const directory = await workspace()
      // Stored on its side, EXIF says: turn it upright.
      await writeFile(
        join(directory, 'gedreht.jpg'),
        await realPhoto(['Erfundener gedrehter Brief'], { turned: true }),
      )
      await writeFile(
        join(directory, 'normal.png'),
        await realPhoto(['Erfundener Brief'], { format: 'PNG' }),
      )
      const output = join(directory, 'aus-fotos.pdf')
      await pdfTools.imagesToPdf(
        [
          { path: join(directory, 'gedreht.jpg'), rotation: 0 },
          { path: join(directory, 'normal.png'), rotation: 90 },
        ],
        output,
        signal,
      )
      expect(await pageSizes(output)).toEqual(['hoch', 'quer'])
    })

    it('marks too small and blurred photos as uncertain quality', async () => {
      const directory = await workspace()
      const cases: [string, Parameters<typeof realPhoto>[1], string | null][] =
        [
          ['scharf', {}, null],
          ['klein', { scale: 0.3 }, 'small'],
          // Still some edges, but too soft (judged by the threshold) …
          ['etwas-unscharf', { blur: 2 }, 'blurry'],
          // … and so blurred that no edge is left.
          ['unscharf', { blur: 5 }, 'blurry'],
        ]
      for (const [name, options, expected] of cases) {
        const path = join(directory, `${name}.jpg`)
        await writeFile(
          path,
          await realPhoto(
            ['Erfundene Rechnung 4711', 'Kundennummer 123456', 'Betrag 89,90'],
            options,
          ),
        )
        const result = await pdfTools.imagesToPdf(
          [{ path, rotation: 0 }],
          join(directory, `${name}.pdf`),
          signal,
        )
        expect(result.qualityWarning, name).toBe(expected)
      }
    })

    it('takes the photo of a phone JPEG with a second picture (MPF) and 16-bit grey PNGs', async () => {
      const directory = await workspace()
      const mpo = await realPhoto(['Erfundener HDR-Brief 4711'], {
        format: 'MPO',
      })
      // MPF marker: the JPEG really carries a second picture.
      expect(mpo.includes('MPF\0', 0, 'latin1')).toBe(true)
      await writeFile(join(directory, 'hdr.jpg'), mpo)
      await writeFile(
        join(directory, 'grau16.png'),
        await realPhoto(['Erfundener grauer Brief 9832'], { format: 'PNG16' }),
      )
      await writeFile(
        join(directory, 'grau16t.png'),
        await realPhoto(['Erfundener durchsichtiger Brief'], {
          format: 'PNG16T',
        }),
      )
      for (const name of ['hdr.jpg', 'grau16.png', 'grau16t.png']) {
        const output = join(directory, `${name}.pdf`)
        // A page cut off to white would have no edges and count as blurred.
        await expect(
          pdfTools.imagesToPdf(
            [{ path: join(directory, name), rotation: 0 }],
            output,
            signal,
          ),
          name,
        ).resolves.toEqual({ qualityWarning: null })
        expect(await pageSizes(output), name).toEqual(['hoch'])
      }
    })

    it('shows a transparent 16-bit grey background as white paper', async () => {
      const directory = await workspace()
      const path = join(directory, 'dunkel.png')
      await writeFile(
        path,
        await realPhoto(['Erfundener dunkler Brief'], { format: 'PNG16D' }),
      )
      const output = join(directory, 'aus.pdf')
      await pdfTools.imagesToPdf([{ path, rotation: 0 }], output, signal)
      // The page rendered small in grey: mostly white paper, not dark.
      const { stdout } = await exec(
        'pdftoppm',
        ['-gray', '-r', '20', '-singlefile', output],
        { encoding: 'buffer' },
      )
      const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/u.exec(
        stdout.subarray(0, 32).toString('latin1'),
      )!
      const pixels = stdout.subarray(header[0].length)
      const mean = pixels.reduce((sum, value) => sum + value, 0) / pixels.length
      expect(mean).toBeGreaterThan(200)
    })

    it('writes the pages smaller when they would exceed the size the analysis accepts', async () => {
      const directory = await workspace()
      const pages = []
      for (const number of [1, 2, 3]) {
        const path = join(directory, `seite-${number}.png`)
        await writeFile(
          path,
          await realPhoto(
            [`Erfundene Seite ${number}`, 'Kundennummer 123456'],
            {
              format: 'PNG',
            },
          ),
        )
        pages.push({ path, rotation: 0 as const })
      }
      const output = join(directory, 'aus-fotos.pdf')
      // 150 KB for three pages instead of 18 MiB.
      await pdfTools.imagesToPdf(pages, output, signal, {
        maxPdfBytes: 150_000,
      })
      expect((await readFile(output)).length).toBeLessThanOrEqual(160_000)
      expect(await pageSizes(output)).toEqual(['hoch', 'hoch', 'hoch'])
    })

    it('gives up with a clear message when the pages cannot get small enough', async () => {
      const directory = await workspace()
      const path = join(directory, 'seite.png')
      await writeFile(
        path,
        await realPhoto(['Erfundene Seite'], { format: 'PNG' }),
      )
      await expect(
        pdfTools.imagesToPdf(
          [{ path, rotation: 0 }],
          join(directory, 'aus.pdf'),
          signal,
          {
            maxPdfBytes: 100,
          },
        ),
      ).rejects.toMatchObject({
        code: 'PHOTO_PDF_TOO_LARGE',
        message:
          'Aus den Fotos entsteht ein zu großes PDF für die Auswertung. Bitte weniger Fotos je Brief hochladen.',
      })
    })

    it('refuses a photo with too many pixels itself, even if nothing checked it before', async () => {
      const directory = await workspace()
      const path = join(directory, 'riesig.png')
      // 8000 × 7000 = 56 megapixels of white, a small file.
      await exec('python3', [
        '-I',
        '-c',
        'import sys; from PIL import Image; Image.new("L", (8000, 7000), 255).save(sys.argv[1])',
        path,
      ])
      await expect(
        pdfTools.imagesToPdf(
          [{ path, rotation: 0 }],
          join(directory, 'aus.pdf'),
          signal,
        ),
      ).rejects.toMatchObject({
        code: 'IMAGE_TOO_LARGE',
        message:
          'Ein Foto ist zu groß. Erlaubt sind höchstens 25 MB und 50 Megapixel je Foto.',
      })
    })

    it('counts too little memory while reading a photo as temporary, not as a photo that is too large', async () => {
      const directory = await workspace()
      const path = join(directory, 'foto.jpg')
      await writeFile(path, await realPhoto(['Erfundener Brief']))
      // The real Python, given the real script with one change: reading the
      // photo runs out of memory. Without that change it exits with 4. The
      // exit code of the script is kept to check it as well.
      const { stdout } = await exec('sh', ['-c', 'command -v python3'])
      const shim = await workspace()
      await writeFile(
        join(shim, 'python3'),
        [
          '#!/bin/sh',
          `script="$(printf '%s' "$3" | sed 's/image\\.load()/raise MemoryError()/')"`,
          '[ "$script" != "$3" ] || exit 4',
          'shift 3',
          `'${stdout.trim()}' -I -c "$script" "$@"`,
          'code=$?',
          `printf '%s' "$code" > '${join(shim, 'exit-code')}'`,
          'exit "$code"',
        ].join('\n'),
        { mode: 0o700 },
      )
      const pathBefore = process.env.PATH
      process.env.PATH = `${shim}:${pathBefore ?? ''}`
      onTestFinished(() => {
        process.env.PATH = pathBefore
      })
      await expect(
        pdfTools.imagesToPdf(
          [{ path, rotation: 0 }],
          join(directory, 'aus.pdf'),
          signal,
        ),
      ).rejects.toMatchObject({
        code: 'PHOTO_CONVERSION_FAILED',
        transient: true,
      })
      // Its own code for too little memory, not just any failure.
      expect(await readFile(join(shim, 'exit-code'), 'utf8')).toBe('7')
    })

    it('refuses a file that only pretends to be a photo', async () => {
      const directory = await workspace()
      const path = join(directory, 'foto.jpg')
      await writeFile(path, Buffer.from('%PDF-1.4 kein Foto\n%%EOF\n'))
      await expect(
        pdfTools.imagesToPdf(
          [{ path, rotation: 0 }],
          join(directory, 'aus.pdf'),
          signal,
        ),
      ).rejects.toMatchObject({ code: 'IMAGE_UNREADABLE' })
    })
  },
)

describe('photo conversion invocation', () => {
  // A stand-in program replaces the external python3 (a dependency); the
  // code under test is our invocation and the handling of its result.
  async function fakePython(script: string) {
    const directory = await workspace()
    await writeFile(join(directory, 'python3'), `#!/bin/sh\n${script}\n`, {
      mode: 0o700,
    })
    const path = process.env.PATH
    process.env.PATH = `${directory}:${path ?? ''}`
    onTestFinished(() => {
      process.env.PATH = path
    })
    return directory
  }

  const convert = async (directory: string) =>
    pdfTools.imagesToPdf(
      [
        { path: join(directory, 'seite-001.jpg'), rotation: 90 },
        { path: join(directory, 'seite-002.png'), rotation: 0 },
      ],
      join(directory, 'aus.pdf'),
      signal,
    )

  it.each([
    [3, 'IMAGE_TOO_LARGE'],
    [4, 'IMAGE_UNREADABLE'],
    [5, 'PHOTO_TOOLS_MISSING'],
    [6, 'PHOTO_PDF_TOO_LARGE'],
    [1, 'PHOTO_CONVERSION_FAILED'],
  ])('maps exit code %i to %s', async (exitCode, code) => {
    const directory = await fakePython(`exit ${exitCode}`)
    await expect(convert(directory)).rejects.toMatchObject({ code })
  })

  it('tries again when Python had too little memory, but not for a photo too large by its measure', async () => {
    let directory = await fakePython('exit 7')
    await expect(convert(directory)).rejects.toMatchObject({
      code: 'PHOTO_CONVERSION_FAILED',
      transient: true,
    })
    directory = await fakePython('exit 3')
    await expect(convert(directory)).rejects.toMatchObject({
      code: 'IMAGE_TOO_LARGE',
      transient: false,
    })
  })

  it('reads the quality report and refuses anything else', async () => {
    let directory = await fakePython(`echo '{"small": 0, "blurry": 2}'`)
    await expect(convert(directory)).resolves.toEqual({
      qualityWarning: 'blurry',
    })
    directory = await fakePython(`echo '{"small": 1, "blurry": 2}'`)
    await expect(convert(directory)).resolves.toEqual({
      qualityWarning: 'small',
    })
    directory = await fakePython(`echo 'fertig'`)
    await expect(convert(directory)).rejects.toMatchObject({
      code: 'PHOTO_CONVERSION_FAILED',
    })
  })

  it('runs Python isolated, with the pages in order, and without API keys', async () => {
    // Records the arguments after the script and the inherited keys.
    const directory = await fakePython(
      [
        'out="$(dirname "$0")/aufruf.txt"',
        'printf "%s|" "$1" "$2" > "$out"',
        'shift 3',
        'printf "%s|" "$@" >> "$out"',
        'printf "%s|%s" "${ANTHROPIC_API_KEY:-leer}" "${OPENAI_API_KEY:-leer}" >> "$out"',
        `echo '{"small": 0, "blurry": 0}'`,
      ].join('\n'),
    )
    for (const name of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) {
      const previous = process.env[name]
      process.env[name] = 'dummy-not-real'
      onTestFinished(() => {
        if (previous === undefined) delete process.env[name]
        else process.env[name] = previous
      })
    }
    await convert(directory)
    expect(await readFile(join(directory, 'aufruf.txt'), 'utf8')).toBe(
      [
        '-I',
        '-c',
        join(directory, 'aus.pdf'),
        '50000000',
        '20000',
        // 18 MiB, below the 20 MiB the analysis accepts.
        '18874368',
        join(directory, 'seite-001.jpg'),
        '90',
        join(directory, 'seite-002.png'),
        '0',
        'leer',
        'leer',
      ].join('|'),
    )
  })
})
