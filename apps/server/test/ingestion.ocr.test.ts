import { spawnSync } from 'node:child_process'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import {
  ingestionFixture,
  scanFolderFiles,
  sha256,
} from './ingestion-fixtures.js'
import { encryptedPdf, scannedPdf, textPdf } from './pdf-fixtures.js'
import { photoBundle } from './photo-fixtures.js'
import {
  hasPhotoTools,
  metadataMarker,
  pdfSearchText,
  realPhoto,
} from './real-photos.js'

const hasOcr =
  spawnSync('ocrmypdf', ['--version'], {
    stdio: 'ignore',
    timeout: 10_000,
  }).status === 0
const requireOcr = process.env.POSTFUCHS_REQUIRE_OCR_TESTS === '1'

it.skipIf(!hasOcr && !requireOcr)(
  'uses real OCR and Poppler for an image-only PDF and a PDF with a text layer',
  async () => {
    if (!hasOcr)
      throw new Error('Für diesen Test muss ocrmypdf verfügbar sein.')

    const fixture = ingestionFixture()
    const { archiveDir, scanDir } = fixture.config
    const scan = await scannedPdf(['Fuchsbau Gebühr 4711'])
    const text = textPdf(['Wiesenpost Übungsgebühr 9832'])
    await writeFile(join(scanDir, 'bild.pdf'), scan)
    await writeFile(join(scanDir, 'text.pdf'), text)
    const locked = await encryptedPdf(['Erfundener geschützter Brief'])
    await writeFile(join(scanDir, 'passwort.pdf'), locked)
    // Issue #16: invented fixed files with rights protection and a signature.
    const fixed = (name: string) =>
      readFile(fileURLToPath(new URL(`fixtures/${name}`, import.meta.url)))
    const rightsProtected = await fixed('rechteschutz.pdf')
    const signed = await fixed('signiert.pdf')
    await writeFile(join(scanDir, 'rechteschutz.pdf'), rightsProtected)
    await writeFile(join(scanDir, 'signiert.pdf'), signed)
    fixture.start({ stableMs: 35, pollIntervalMs: 15 })

    await vi.waitFor(
      () => {
        const rows = fixture.rows()
        expect(rows).toHaveLength(5)
        expect(rows.find((row) => row.sha256 === sha256(locked))).toMatchObject(
          {
            ocrStatus: 'error',
            processingError:
              'Dieses PDF ist mit einem Passwort geschützt. PostFuchs kann es deshalb nicht lesen und fragt nicht nach Passwörtern. Öffne es mit „PDF öffnen“, speichere es ohne Passwort (zum Beispiel über „Drucken“ als PDF) und lade es neu hoch, bei einem privaten Brief wieder unter „Privat“. Diesen Eintrag kannst du danach löschen.',
          },
        )
        for (const document of rows.filter(
          (row) => row.sha256 !== sha256(locked),
        )) {
          expect(document.processingError).toBeNull()
          expect(document.ocrStatus).toBe('complete')
        }
      },
      { interval: 50, timeout: 55_000 },
    )

    for (const [source, word] of [
      [scan, 'fuchsbau'],
      [text, 'wiesenpost'],
    ] as const) {
      const document = fixture
        .rows()
        .find((row) => row.sha256 === sha256(source))!
      expect(document.pageCount).toBe(1)
      expect(fixture.search(`ocr_text:${word}`)).toEqual([document.id])
      const original = join(archiveDir, document.originalPath)
      expect((await readFile(original)).equals(source)).toBe(true)
      expect(document.originalPath).toMatch(
        new RegExp(`^\\d{4}/\\d{2}/${sha256(source)}/original\\.pdf$`, 'u'),
      )
      expect(document.ocrPath).toMatch(
        new RegExp(`^\\d{4}/\\d{2}/${sha256(source)}/durchsuchbar\\.pdf$`, 'u'),
      )
      expect(
        (await readFile(join(archiveDir, document.ocrPath!)))
          .subarray(0, 5)
          .toString(),
      ).toBe('%PDF-')
      expect(await readdir(join(dirname(original), 'seiten'))).toEqual([
        'seite-001.jpg',
      ])
    }

    for (const [source, word] of [
      [rightsProtected, 'rechteschutzprobe'],
      [signed, 'signaturprobe'],
    ] as const) {
      const document = fixture
        .rows()
        .find((row) => row.sha256 === sha256(source))!
      expect(document.pageCount).toBe(1)
      expect(fixture.search(`ocr_text:${word}`)).toEqual([document.id])
      const original = join(archiveDir, document.originalPath)
      expect((await readFile(original)).equals(source)).toBe(true)
      expect(await readdir(join(dirname(original), 'seiten'))).toEqual([
        'seite-001.jpg',
      ])
    }
    // ocrmypdf never writes a searchable copy of a signed PDF.
    expect(
      fixture.rows().find((row) => row.sha256 === sha256(signed))?.ocrPath,
    ).toBeNull()
    expect(await scanFolderFiles(scanDir)).toEqual([])
  },
  60_000,
)

it.skipIf(!(hasOcr && hasPhotoTools) && !requireOcr)(
  'turns three photos into one searchable letter in their order, without the photos’ metadata',
  async () => {
    if (!hasOcr || !hasPhotoTools)
      throw new Error(
        'Für diesen Test müssen ocrmypdf, Python, Pillow und img2pdf verfügbar sein.',
      )

    const fixture = ingestionFixture()
    const { archiveDir, scanDir } = fixture.config
    // Stored on its side with GPS position and other metadata; skewed by 4
    // degrees; and a plain PNG.
    const turned = await realPhoto(['Fuchsbau Gebuehr 4711'], {
      turned: true,
      metadata: true,
    })
    const skewed = await realPhoto(['Wiesenpost Rechnung 9832'], { skew: 4 })
    const plain = await realPhoto(['Dachsweg Kundennummer 5150'], {
      format: 'PNG',
    })
    expect(turned.includes(metadataMarker)).toBe(true)
    const bundle = photoBundle([
      { bytes: turned },
      { bytes: skewed },
      { bytes: plain },
    ])
    await writeFile(join(scanDir, 'Fotos-0a1b2c3d.tar'), bundle)
    fixture.start({ stableMs: 35, pollIntervalMs: 15 })

    await vi.waitFor(
      () => {
        const [document] = fixture.rows()
        expect(document?.processingError).toBeNull()
        expect(document?.ocrStatus).toBe('complete')
      },
      { interval: 50, timeout: 110_000 },
    )
    const [document] = fixture.rows()
    expect(document).toMatchObject({ pageCount: 3, qualityWarning: null })

    // The archive holds the photos byte for byte.
    const original = await readFile(join(archiveDir, document!.originalPath))
    expect(original.equals(bundle)).toBe(true)
    expect(original.subarray(512, 512 + turned.length).equals(turned)).toBe(
      true,
    )

    // Each page carries its own photo's text, in the chosen order.
    const searchable = join(archiveDir, document!.ocrPath!)
    const pageText = (page: number) =>
      spawnSync(
        'pdftotext',
        ['-f', String(page), '-l', String(page), searchable, '-'],
        { encoding: 'utf8' },
      ).stdout
    expect(pageText(1)).toContain('Fuchsbau Gebuehr 4711')
    expect(pageText(2)).toContain('Wiesenpost Rechnung 9832')
    expect(pageText(3)).toContain('Dachsweg Kundennummer 5150')
    expect(fixture.search('ocr_text:wiesenpost')).toEqual([document!.id])

    // What goes to the analysis has none of the photos' metadata.
    const pdf = pdfSearchText(await readFile(searchable))
    expect(pdf.includes(metadataMarker)).toBe(false)
    expect(pdf.includes('Exif\0\0', 0, 'latin1')).toBe(false)
    expect(
      await readdir(
        join(dirname(join(archiveDir, document!.originalPath)), 'seiten'),
      ),
    ).toEqual(['seite-001.jpg', 'seite-002.jpg', 'seite-003.jpg'])
  },
  120_000,
)
