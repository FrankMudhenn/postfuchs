import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readDocumentPdf } from '../src/analysis/read-pdf.js'
import { documents } from '../src/db/schema.js'
import { OcrRefusedError } from '../src/ingestion/errors.js'
import { reprocessDocument } from '../src/ingestion/index.js'
import { ingestionStatus } from '../src/ingestion/status.js'
import type { PdfTools, PhotoPage } from '../src/ingestion/tools.js'
import { ingestionFixture, sha256 } from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeHeic, fakeJpeg, fakePng, photoBundle } from './photo-fixtures.js'

const waitFor = { interval: 10, timeout: 2_500 }

/** Records which photos the ingestion hands to the converter. */
function photoTools(qualityWarning: 'small' | 'blurry' | null = null) {
  const calls: {
    pages: { name: string; rotation: number; bytes: Buffer }[]
  }[] = []
  const tools: PdfTools = {
    pageCount: async () => 1,
    recognize: async (input, output) =>
      writeFile(output, await readFile(input)),
    extractText: async () => 'Erfundener Fototext',
    renderThumbnails: async (_pdf, prefix) =>
      writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
    imagesToPdf: async (pages: readonly PhotoPage[], output: string) => {
      const seen = await Promise.all(
        pages.map(async (page) => ({
          name: basename(page.path),
          rotation: page.rotation,
          bytes: await readFile(page.path),
        })),
      )
      calls.push({ pages: seen })
      await writeFile(output, textPdf(['Erfundenes Foto']))
      return { qualityWarning }
    },
  }
  return { tools, calls }
}

const first = fakeJpeg(2480, 3508, 'Erste Seite')
const second = fakePng(2480, 3508, 'Zweite Seite')
const third = fakeJpeg(3508, 2480, 'Dritte Seite')

it('takes in a new private letter even if an older private OCR PDF is missing', async () => {
  const fixture = ingestionFixture()
  const { scanPrivateDir } = fixture.config
  const { tools } = photoTools()
  const oldHash = 'a'.repeat(64)
  fixture.db
    .insert(documents)
    .values({
      sha256: oldHash,
      source: 'privat',
      originalFileName: 'alter-testbrief.pdf',
      originalPath: `2026/11/${oldHash}/original.pdf`,
      ocrPath: `2026/11/${oldHash}/durchsuchbar.pdf`,
      ocrStatus: 'complete',
    })
    .run()
  await writeFile(join(scanPrivateDir, 'neuer-fotobrief.jpg'), first)
  fixture.start({ tools })
  await vi.waitFor(
    () =>
      expect(fixture.rows()).toMatchObject([
        { originalFileName: 'alter-testbrief.pdf', source: 'privat' },
        {
          originalFileName: 'neuer-fotobrief.jpg',
          source: 'privat',
          ocrStatus: 'complete',
          analysisStatus: 'skipped',
        },
      ]),
    waitFor,
  )
})

it('sends only the searchable PDF recorded when the photo letter was processed', async () => {
  const fixture = ingestionFixture()
  const { archiveDir, scanDir } = fixture.config
  const { tools } = photoTools()
  await writeFile(join(scanDir, 'fotobrief.jpg'), first)
  fixture.start({ tools })
  await vi.waitFor(
    () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'complete' }]),
    waitFor,
  )
  const [letter] = fixture.rows()
  const path = join(archiveDir, letter!.ocrPath!)
  await expect(
    readDocumentPdf(fixture.config, letter!),
  ).resolves.toBeInstanceOf(Buffer)
  await writeFile(
    path,
    textPdf(['Fiktive PDF aus einem falsch bestückten Archiv']),
  )
  await expect(readDocumentPdf(fixture.config, letter!)).rejects.toMatchObject({
    code: 'file_integrity',
  })
})

it('archives three photos unchanged and passes them to the converter in order', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  const bundle = photoBundle([
    { bytes: first },
    { bytes: second, rotation: 90 },
    { bytes: third, rotation: 270 },
  ])
  await writeFile(join(scanDir, 'Fotos-1a2b3c4d.tar'), bundle)
  const { tools, calls } = photoTools('blurry')
  fixture.start({ tools })

  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  const [document] = fixture.rows()
  expect(document).toMatchObject({
    source: 'scan',
    analysisStatus: 'pending',
    processingError: null,
    qualityWarning: 'blurry',
  })
  expect(document!.originalPath).toMatch(
    new RegExp(`^\\d{4}/\\d{2}/${sha256(bundle)}/original\\.tar$`, 'u'),
  )
  // The archive keeps the bundle byte for byte, and with it each photo.
  const archived = await readFile(join(archiveDir, document!.originalPath))
  expect(archived.equals(bundle)).toBe(true)
  expect(archived.subarray(512, 512 + first.length).equals(first)).toBe(true)

  // The tools got the three photos, unchanged, in the chosen order.
  expect(calls).toHaveLength(1)
  expect(calls[0]!.pages.map(({ name, rotation }) => [name, rotation])).toEqual(
    [
      ['seite-001.jpg', 0],
      ['seite-002.png', 90],
      ['seite-003.jpg', 270],
    ],
  )
  expect(calls[0]!.pages[0]!.bytes.equals(first)).toBe(true)
  expect(calls[0]!.pages[1]!.bytes.equals(second)).toBe(true)
  expect(calls[0]!.pages[2]!.bytes.equals(third)).toBe(true)

  expect(document!.ocrPath).toMatch(/\/durchsuchbar\.pdf$/u)
  const searchable = await readFile(join(archiveDir, document!.ocrPath!))
  expect(searchable.toString('ascii', 0, 5)).toBe('%PDF-')
  expect(searchable.includes('(Erfundenes Foto) Tj')).toBe(true)
})

it('takes a photo from the scan folder by its content as a one-page letter, whatever its name', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  const photo = fakePng(1700, 2200, 'Foto im Scan-Ordner')
  await writeFile(join(scanDir, 'scan-0001.dat'), photo)
  const { tools, calls } = photoTools()
  fixture.start({ tools })

  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  const [document] = fixture.rows()
  expect(document!.originalPath).toMatch(/\/original\.png$/u)
  expect(document!.qualityWarning).toBe(null)
  expect(
    (await readFile(join(archiveDir, document!.originalPath))).equals(photo),
  ).toBe(true)
  expect(
    calls.map(({ pages }) => pages.map(({ rotation }) => rotation)),
  ).toEqual([[0]])
  expect(calls[0]!.pages[0]!.bytes.equals(photo)).toBe(true)
})

it('keeps a HEIC photo in the archive but says it cannot be read yet', async () => {
  const fixture = ingestionFixture()
  const { scanDir, archiveDir } = fixture.config
  await writeFile(join(scanDir, 'IMG_0001.HEIC'), fakeHeic)
  const { tools, calls } = photoTools()
  fixture.start({ tools })

  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('error'),
    waitFor,
  )
  const [document] = fixture.rows()
  expect(document!.processingError).toBe(
    'HEIC-Fotos kann PostFuchs noch nicht lesen. Das Foto ist aufbewahrt, wird aber nicht ausgewertet.',
  )
  expect(document!.originalPath).toMatch(/\/original\.heic$/u)
  expect(
    (await readFile(join(archiveDir, document!.originalPath))).equals(fakeHeic),
  ).toBe(true)
  await fixture.fullPass()
  expect(calls).toEqual([])
})

const refusedBundles: [string, Buffer, string][] = [
  [
    'a PDF disguised as a photo',
    photoBundle([{ bytes: first }, { bytes: textPdf(['Kein Foto']) }]),
    'Ein Foto ist beschädigt oder kein unterstütztes Bild (JPEG, PNG oder WebP).',
  ],
  [
    'a tiny photo claiming a gigantic picture',
    photoBundle([{ bytes: fakePng(30_000, 30_000, 'Bombe') }]),
    'Ein Foto ist zu groß. Erlaubt sind höchstens 25 MB und 50 Megapixel je Foto.',
  ],
  [
    'a damaged bundle',
    (() => {
      const bundle = photoBundle([{ bytes: first }])
      bundle[200] = 0x41
      return bundle
    })(),
    'Die Fotos dieses Briefs konnten nicht gelesen werden.',
  ],
  [
    'a bundle with more than 20 photos',
    photoBundle(Array.from({ length: 21 }, () => ({ bytes: first }))),
    'Der Brief hat zu viele Fotos. Erlaubt sind höchstens 20.',
  ],
]

for (const [problem, bundle, message] of refusedBundles) {
  it(`refuses ${problem} before any tool decodes it`, async () => {
    const fixture = ingestionFixture()
    await writeFile(join(fixture.config.scanDir, 'fotos.tar'), bundle)
    const { tools, calls } = photoTools()
    // A damaged bundle may be a copy in progress; it is taken after the
    // waiting period for unfinished files, here without delay.
    fixture.start({ tools, incompletePdfMs: 0 })

    await vi.waitFor(
      () => expect(fixture.rows()[0]?.ocrStatus).toBe('error'),
      waitFor,
    )
    expect(fixture.rows()[0]!.processingError).toBe(message)
    expect(calls).toEqual([])
  })
}

it('never prepares a photo letter from the private folder for the analysis', async () => {
  const fixture = ingestionFixture()
  const bundle = photoBundle([{ bytes: first }, { bytes: second }])
  await writeFile(join(fixture.config.scanPrivateDir, 'fotos.tar'), bundle)
  const { tools } = photoTools()
  fixture.start({ tools })

  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  expect(fixture.rows()[0]).toMatchObject({
    source: 'privat',
    analysisStatus: 'skipped',
  })
})

it('never hands an original photo or bundle to the analysis, only the PDF made from it', async () => {
  const fixture = ingestionFixture()
  const hash = 'c'.repeat(64)
  for (const name of ['original.tar', 'original.jpg']) {
    await expect(
      readDocumentPdf(fixture.config, {
        sha256: hash,
        ocrPath: null,
        ocrSha256: null,
        originalPath: `2026/11/${hash}/${name}`,
      }),
    ).rejects.toMatchObject({ code: 'file_path_rejected' })
  }
})

it('processes a photo archived as original.bin before photos were supported, once it is retried', async () => {
  const fixture = ingestionFixture()
  const { archiveDir } = fixture.config
  const photo = fakeJpeg(1700, 2200, 'Altes Foto')
  const hash = sha256(photo)
  const originalPath = `2026/01/${hash}/original.bin`
  await mkdir(dirname(join(archiveDir, originalPath)), { recursive: true })
  await writeFile(join(archiveDir, originalPath), photo)
  await chmod(join(archiveDir, originalPath), 0o400)
  fixture.db
    .insert(documents)
    .values({
      id: 1,
      sha256: hash,
      source: 'scan',
      originalPath,
      originalFileName: 'alt.jpg',
      ocrStatus: 'error',
      processingError: 'Die Datei ist kein PDF.',
    })
    .run()
  const { tools, calls } = photoTools()
  fixture.start({ tools })

  // "Erneut versuchen" queues it for text recognition again.
  expect(reprocessDocument(fixture.db, 1)).toBe('queued')
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  expect(calls).toHaveLength(1)
  expect(calls[0]!.pages[0]!.bytes.equals(photo)).toBe(true)
  // The archived original stays exactly as it was.
  expect(fixture.rows()[0]!.originalPath).toBe(originalPath)
  expect((await readFile(join(archiveDir, originalPath))).equals(photo)).toBe(
    true,
  )
})

it('still refuses an original.bin that is neither a PDF nor a photo', async () => {
  const fixture = ingestionFixture()
  const { archiveDir } = fixture.config
  const content = Buffer.from('Erfundener Text, kein Foto')
  const hash = sha256(content)
  const originalPath = `2026/01/${hash}/original.bin`
  await mkdir(dirname(join(archiveDir, originalPath)), { recursive: true })
  await writeFile(join(archiveDir, originalPath), content)
  fixture.db
    .insert(documents)
    .values({
      id: 1,
      sha256: hash,
      source: 'scan',
      originalPath,
      originalFileName: 'x.txt',
    })
    .run()
  const { tools, calls } = photoTools()
  fixture.start({ tools })
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('error'),
    waitFor,
  )
  expect(fixture.rows()[0]!.processingError).toBe('Die Datei ist kein PDF.')
  expect(calls).toEqual([])
})

it('waits for a photo that is still being copied, like for an unfinished PDF', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  const photo = fakeJpeg(1700, 2200, 'Wird noch kopiert')
  // Without its end marker (FF D9), the copy has stalled.
  await writeFile(join(scanDir, 'foto.jpg'), photo.subarray(0, -2))
  const { tools } = photoTools()
  fixture.start({ tools, clock: fixture.clock, incompletePdfMs: 60_000 })
  await fixture.elapse()
  await fixture.fullPass()
  expect(fixture.rows()).toEqual([])

  // Finished: taken at once.
  await writeFile(join(scanDir, 'foto.jpg'), photo)
  await fixture.elapse()
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  expect(fixture.rows()).toHaveLength(1)
})

it('lists a photo that can never be processed among the ingestion problems', async () => {
  const fixture = ingestionFixture()
  await writeFile(join(fixture.config.scanDir, 'IMG_0002.HEIC'), fakeHeic)
  const { tools } = photoTools()
  const ingestion = fixture.start({ tools })
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('error'),
    waitFor,
  )
  expect(ingestionStatus(fixture.db, ingestion).problems).toContainEqual({
    kind: 'ocr-failed',
    folder: null,
    fileName: null,
    since: null,
    count: 1,
  })
})

it('waits for a bundle whose copy set the final size first and is still filling in zeros', async () => {
  const fixture = ingestionFixture()
  const { scanDir } = fixture.config
  const bundle = photoBundle([{ bytes: first }, { bytes: third }])
  // Size as the finished file, but the last photo has not arrived yet.
  // The second photo's data starts after two headers and the first photo
  // (padded to 512 bytes); only its first ten bytes have arrived.
  const secondData = 512 + Math.ceil(first.length / 512) * 512 + 512
  const copying = Buffer.alloc(bundle.length)
  bundle.copy(copying, 0, 0, secondData + 10)
  await writeFile(join(scanDir, 'fotos.tar'), copying)
  const { tools } = photoTools()
  fixture.start({ tools, clock: fixture.clock, incompletePdfMs: 60_000 })
  await fixture.elapse()
  await fixture.fullPass()
  expect(fixture.rows()).toEqual([])

  await writeFile(join(scanDir, 'fotos.tar'), bundle)
  await fixture.elapse()
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    waitFor,
  )
  expect(fixture.rows()[0]!.sha256).toBe(sha256(bundle))
})

it('refuses a photo letter whose searchable PDF would exceed what the analysis accepts', async () => {
  const fixture = ingestionFixture()
  await writeFile(
    join(fixture.config.scanDir, 'fotos.tar'),
    photoBundle([{ bytes: first }]),
  )
  const { tools } = photoTools()
  // Text recognition makes the PDF larger than 20 MiB.
  tools.recognize = async (_input, output) =>
    writeFile(output, Buffer.alloc(20 * 1024 * 1024 + 1))
  fixture.start({ tools })
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('error'),
    waitFor,
  )
  expect(fixture.rows()[0]!.processingError).toBe(
    'Aus den Fotos entsteht ein zu großes PDF für die Auswertung. Bitte weniger Fotos je Brief hochladen.',
  )
})

it('refuses a single photo over 25 MB from the scan folder without converting it', async () => {
  const fixture = ingestionFixture()
  await writeFile(
    join(fixture.config.scanDir, 'riesig.jpg'),
    Buffer.concat([
      fakeJpeg(4000, 3000, 'Groß'),
      Buffer.alloc(25 * 1024 * 1024),
      Buffer.from([0xff, 0xd9]),
    ]),
  )
  const { tools, calls } = photoTools()
  fixture.start({ tools })
  await vi.waitFor(() => expect(fixture.rows()[0]?.ocrStatus).toBe('error'), {
    interval: 20,
    timeout: 10_000,
  })
  expect(fixture.rows()[0]!.processingError).toBe(
    'Ein Foto ist zu groß. Erlaubt sind höchstens 25 MB und 50 Megapixel je Foto.',
  )
  expect(calls).toEqual([])
})

it('never falls back to the original photos if text recognition refuses the PDF made from them', async () => {
  const fixture = ingestionFixture()
  await writeFile(
    join(fixture.config.scanDir, 'fotos.tar'),
    photoBundle([{ bytes: first }]),
  )
  const { tools } = photoTools()
  // As for a signed PDF (#16); the PDF made from photos is never one.
  tools.recognize = async () => {
    throw new OcrRefusedError('signed')
  }
  fixture.start({ tools })
  await vi.waitFor(
    () => expect(fixture.rows()[0]?.ocrStatus).toBe('error'),
    waitFor,
  )
  expect(fixture.rows()[0]).toMatchObject({
    ocrPath: null,
    processingError: 'Die Fotos konnten nicht in ein PDF umgewandelt werden.',
  })
})
