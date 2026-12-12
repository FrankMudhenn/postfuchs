import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import { readDocumentPdf } from '../src/analysis/read-pdf.js'
import { pdfTools } from '../src/ingestion/tools.js'
import {
  ingestionFixture,
  scanFolderFiles,
  sha256,
} from './ingestion-fixtures.js'
import { dynamicXfaPdf } from './pdf-fixtures.js'

// Issue #16: invented rights-protected and signed PDFs reach "Text erkannt"
// and stay byte for byte unchanged; one that needs a password to open fails
// with a clear message. Real Poppler reads the fixed fixture files. ocrmypdf is
// an external dependency and replaced by a stand-in that refuses the files
// with ocrmypdf's exit codes: 2 for a signature or dynamic XFA form
// (ocrmypdf 16.7), 8 for rights protection (ocrmypdf versions that do not
// open such files themselves).
const requireTools = process.env.POSTFUCHS_REQUIRE_OCR_TESTS === '1'
const hasPoppler =
  spawnSync('pdfinfo', ['-v'], { stdio: 'ignore', timeout: 10_000 }).error ===
  undefined
const waitFor = { interval: 10, timeout: 10_000 }
const fixture = (name: string) =>
  readFile(fileURLToPath(new URL(`fixtures/${name}`, import.meta.url)))

async function refusingOcrmypdf() {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-ocr-stand-in-'))
  const program = join(directory, 'ocrmypdf')
  // The input is the second to last argument, the output the last.
  await writeFile(
    program,
    `#!/bin/sh
for last; do input=$previous; previous=$last; done
if grep -q /NeedsRendering "$input"; then
  echo 'This PDF contains dynamic XFA forms created by Adobe LiveCycle Designer and can only be read by Adobe Acrobat or Adobe Reader.' >&2
  exit 2
fi
if grep -q /SigFlags "$input"; then
  echo 'DigitalSignatureError: Input PDF has a digital signature.' >&2
  exit 2
fi
if grep -q /Encrypt "$input"; then
  echo 'EncryptedPdfError: Input PDF is encrypted.' >&2
  exit 8
fi
cp "$input" "$last"
`,
    { mode: 0o700 },
  )
  const path = process.env.PATH
  process.env.PATH = `${directory}:${path ?? ''}`
  onTestFinished(async () => {
    process.env.PATH = path
    await rm(directory, { recursive: true, force: true })
  })
}

it.skipIf(!hasPoppler && !requireTools)(
  'reads text and page images of rights-protected and signed PDFs from the unchanged original',
  async () => {
    await refusingOcrmypdf()
    const ingestion = ingestionFixture()
    const { scanDir, archiveDir } = ingestion.config
    const protectedPdf = await fixture('rechteschutz.pdf')
    const signedPdf = await fixture('signiert.pdf')
    await writeFile(join(scanDir, 'rechteschutz.pdf'), protectedPdf)
    await writeFile(join(scanDir, 'signiert.pdf'), signedPdf)
    ingestion.start({ tools: pdfTools, clock: ingestion.clock })
    await ingestion.elapse()

    await vi.waitFor(
      () =>
        expect(
          ingestion.rows().map((row) => [row.ocrStatus, row.processingError]),
        ).toEqual([
          ['complete', null],
          ['complete', null],
        ]),
      waitFor,
    )
    for (const [source, word] of [
      [protectedPdf, 'rechteschutzprobe'],
      [signedPdf, 'signaturprobe'],
    ] as const) {
      const document = ingestion
        .rows()
        .find((row) => row.sha256 === sha256(source))!
      expect(document.pageCount).toBe(1)
      expect(document.ocrPath).toBeNull()
      expect(ingestion.search(`ocr_text:${word}`)).toEqual([document.id])
      const original = join(archiveDir, document.originalPath)
      expect((await readFile(original)).equals(source)).toBe(true)
      await expect(
        readDocumentPdf(ingestion.config, document),
      ).rejects.toMatchObject({ code: 'file_protected' })
      expect(await readdir(join(dirname(original), 'seiten'))).toEqual([
        'seite-001.jpg',
      ])
    }
    expect(await scanFolderFiles(scanDir)).toEqual([])
  },
)

it.skipIf(!hasPoppler && !requireTools)(
  'keeps a PDF that needs a password to open in the error state with a clear message',
  async () => {
    await refusingOcrmypdf()
    const ingestion = ingestionFixture()
    const { scanDir, archiveDir } = ingestion.config
    const locked = await fixture('oeffnen-passwort.pdf')
    await writeFile(join(scanDir, 'passwort.pdf'), locked)
    ingestion.start({ tools: pdfTools, clock: ingestion.clock })
    await ingestion.elapse()

    await vi.waitFor(
      () =>
        expect(ingestion.rows()).toMatchObject([
          {
            ocrStatus: 'error',
            ocrText: null,
            ocrPath: null,
            processingError:
              'Dieses PDF ist mit einem Passwort geschützt. PostFuchs kann es deshalb nicht lesen und fragt nicht nach Passwörtern. Öffne es mit „PDF öffnen“, speichere es ohne Passwort (zum Beispiel über „Drucken“ als PDF) und lade es neu hoch, bei einem privaten Brief wieder unter „Privat“. Diesen Eintrag kannst du danach löschen.',
          },
        ]),
      waitFor,
    )
    const [document] = ingestion.rows()
    expect(
      (await readFile(join(archiveDir, document!.originalPath))).equals(locked),
    ).toBe(true)
  },
)

it.skipIf(!hasPoppler && !requireTools)(
  'reports a dynamic XFA form without changing the archived original',
  async () => {
    await refusingOcrmypdf()
    const ingestion = ingestionFixture()
    const { scanDir, archiveDir } = ingestion.config
    const pdf = dynamicXfaPdf()
    await writeFile(join(scanDir, 'formular.pdf'), pdf)
    ingestion.start({ tools: pdfTools, clock: ingestion.clock })
    await ingestion.elapse()

    await vi.waitFor(
      () =>
        expect(ingestion.rows()).toMatchObject([
          {
            ocrStatus: 'error',
            ocrText: null,
            ocrPath: null,
            processingError:
              'Dieses PDF ist ein Formular, das nur Adobe Acrobat Reader richtig anzeigt. PostFuchs kann es nicht lesen. Öffne es in Adobe Acrobat Reader, speichere es dort über „Drucken“ als PDF und lade das neu hoch, bei einem privaten Brief wieder unter „Privat“. Diesen Eintrag kannst du danach löschen.',
          },
        ]),
      waitFor,
    )
    const [document] = ingestion.rows()
    expect(await readFile(join(archiveDir, document!.originalPath))).toEqual(
      pdf,
    )
  },
)
