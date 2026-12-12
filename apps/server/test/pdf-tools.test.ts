import { spawnSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { OcrRefusedError, ProcessingError } from '../src/ingestion/errors.js'
import { pdfTools, run } from '../src/ingestion/tools.js'
import {
  brokenPdf,
  encryptedPdf,
  incompletePdf,
  textPdf,
} from './pdf-fixtures.js'

// These tests run the real Poppler/Ghostscript programs (no fakes). OCR itself
// is covered by ingestion.ocr.test.ts.
const available = (program: string, flag: string) =>
  spawnSync(program, [flag], { stdio: 'ignore', timeout: 10_000 }).error ===
  undefined
const requireTools = process.env.POSTFUCHS_REQUIRE_OCR_TESTS === '1'
const hasPoppler = available('pdfinfo', '-v')
const hasGhostscript = available('gs', '--version')
const hasOcr = available('ocrmypdf', '--version')

async function workspace() {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-tools-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  return directory
}

async function file(name: string, content: Buffer) {
  const path = join(await workspace(), name)
  await writeFile(path, content)
  return path
}

const signal = new AbortController().signal
const fixture = (name: string) =>
  fileURLToPath(new URL(`fixtures/${name}`, import.meta.url))
const openPasswordMessage =
  'Dieses PDF ist mit einem Passwort geschützt. PostFuchs kann es deshalb nicht lesen und fragt nicht nach Passwörtern. Öffne es mit „PDF öffnen“, speichere es ohne Passwort (zum Beispiel über „Drucken“ als PDF) und lade es neu hoch, bei einem privaten Brief wieder unter „Privat“. Diesen Eintrag kannst du danach löschen.'

describe.skipIf(!hasPoppler && !requireTools)('real PDF tools', () => {
  it('counts pages and extracts the text layer of an invented PDF', async () => {
    const path = await file('brief.pdf', textPdf(['Wiesenpost Beitrag 9832']))
    expect(await pdfTools.pageCount(path, signal)).toBe(1)
    expect(await pdfTools.extractText(path, signal)).toContain(
      'Wiesenpost Beitrag 9832',
    )
  })

  it.each([
    ['damaged', brokenPdf],
    ['truncated', incompletePdf],
  ])('reports a %s PDF as broken', async (_kind, content) => {
    const path = await file('kaputt.pdf', content)
    await expect(pdfTools.pageCount(path, signal)).rejects.toMatchObject({
      code: 'BROKEN_PDF',
      message: 'Das PDF ist beschädigt und kann nicht gelesen werden.',
    })
  })

  it.skipIf(!hasGhostscript && !requireTools)(
    'reports a password-protected PDF as encrypted',
    async () => {
      const path = await file(
        'passwort.pdf',
        await encryptedPdf(['Erfundener geschützter Brief']),
      )
      await expect(pdfTools.pageCount(path, signal)).rejects.toMatchObject({
        code: 'ENCRYPTED_PDF',
        message: openPasswordMessage,
      })
    },
  )

  it('reports the fixed PDF with an open password as encrypted', async () => {
    await expect(
      pdfTools.pageCount(fixture('oeffnen-passwort.pdf'), signal),
    ).rejects.toMatchObject({
      code: 'ENCRYPTED_PDF',
      message: openPasswordMessage,
    })
  })

  it.each([
    ['rights-protected', 'rechteschutz.pdf', 'Rechteschutzprobe 4417'],
    ['signed', 'signiert.pdf', 'Signaturprobe 5523'],
  ])(
    'counts the pages of a %s PDF that opens without a password',
    async (_kind, name, text) => {
      expect(await pdfTools.pageCount(fixture(name), signal)).toBe(1)
      expect(await pdfTools.extractText(fixture(name), signal)).toContain(text)
    },
  )

  it('renders one JPEG thumbnail per page', async () => {
    const path = await file('brief.pdf', textPdf(['Erfundene Vorschau']))
    const directory = await workspace()
    await pdfTools.renderThumbnails(path, join(directory, 'seite'), signal)
    const names = await readdir(directory)
    expect(names).toEqual(['seite-1.jpg'])
    const jpeg = await readFile(join(directory, 'seite-1.jpg'))
    expect([...jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff])
  })
})

it.skipIf(hasOcr)(
  'reports a missing ocrmypdf installation clearly',
  async () => {
    const path = await file('brief.pdf', textPdf(['Erfundener Brief']))
    await expect(
      pdfTools.recognize(path, `${path}.ocr.pdf`, signal),
    ).rejects.toMatchObject({
      code: 'OCR_NOT_INSTALLED',
      message:
        'Die Texterkennung (ocrmypdf) ist auf diesem System nicht installiert.',
    })
  },
)

describe('ocrmypdf invocation', () => {
  // A stand-in program replaces the external ocrmypdf binary (a dependency);
  // the code under test is our invocation and exit-code handling.
  async function fakeOcrmypdf(script: string) {
    const directory = await workspace()
    const program = join(directory, 'ocrmypdf')
    await writeFile(program, `#!/bin/sh\n${script}\n`, { mode: 0o700 })
    const path = process.env.PATH
    process.env.PATH = `${directory}:${path ?? ''}`
    onTestFinished(() => {
      process.env.PATH = path
    })
  }

  it.each([
    [2, 'BROKEN_PDF', 'Das PDF ist beschädigt und kann nicht gelesen werden.'],
    [
      3,
      'OCR_DEPENDENCY_MISSING',
      'Für die Texterkennung fehlt ein Bestandteil, zum Beispiel ein Sprachpaket.',
    ],
    [4, 'OCR_FAILED', 'Die Texterkennung ist fehlgeschlagen.'],
  ])('maps exit code %i to %s', async (exitCode, code, message) => {
    await fakeOcrmypdf(`exit ${exitCode}`)
    const path = await file('brief.pdf', textPdf(['Erfundener Brief']))
    await expect(
      pdfTools.recognize(path, `${path}.ocr.pdf`, signal),
    ).rejects.toMatchObject({ code, message })
  })

  it.each([
    // Exit code and message as printed by ocrmypdf 16.7 for invented PDFs.
    [
      2,
      'signed',
      'DigitalSignatureError: Input PDF has a digital signature. OCR would alter the document,\ninvalidating the signature.',
    ],
    // The same refusal without the class name in front of the message.
    [
      2,
      'signed',
      'Input PDF has a digital signature. OCR would alter the document,\ninvalidating the signature.',
    ],
    [
      8,
      'protected',
      'EncryptedPdfError: Input PDF is encrypted. The encryption must be removed to\nperform OCR.',
    ],
  ])(
    'reports a refusal with exit code %i as a %s PDF',
    async (exitCode, reason, message) => {
      await fakeOcrmypdf(`printf '%s\\n' '${message}' >&2; exit ${exitCode}`)
      const path = await file('brief.pdf', textPdf(['Erfundener Brief']))
      const refusal = pdfTools.recognize(path, `${path}.ocr.pdf`, signal)
      await expect(refusal).rejects.toBeInstanceOf(OcrRefusedError)
      await expect(refusal).rejects.toMatchObject({ reason })
    },
  )

  it('reports a dynamic XFA form as a final failure with its own message', async () => {
    await fakeOcrmypdf(
      "printf '%s\\n' 'This PDF contains dynamic XFA forms created by Adobe LiveCycle Designer and can only be read by Adobe Acrobat or Adobe Reader.' >&2; exit 2",
    )
    const path = await file('formular.pdf', textPdf(['Erfundener Antrag']))
    await expect(
      pdfTools.recognize(path, `${path}.ocr.pdf`, signal),
    ).rejects.toMatchObject({
      code: 'XFA_FORM',
      message:
        'Dieses PDF ist ein Formular, das nur Adobe Acrobat Reader richtig anzeigt. PostFuchs kann es nicht lesen. Öffne es in Adobe Acrobat Reader, speichere es dort über „Drucken“ als PDF und lade das neu hoch, bei einem privaten Brief wieder unter „Privat“. Diesen Eintrag kannst du danach löschen.',
      transient: false,
    })
  })

  it('still reports other input file errors as a broken PDF', async () => {
    await fakeOcrmypdf(
      "printf '%s\\n' 'InputFileError: Could not read the PDF.' >&2; exit 2",
    )
    const path = await file('brief.pdf', textPdf(['Erfundener Brief']))
    await expect(
      pdfTools.recognize(path, `${path}.ocr.pdf`, signal),
    ).rejects.toMatchObject({
      code: 'BROKEN_PDF',
      message: 'Das PDF ist beschädigt und kann nicht gelesen werden.',
      transient: false,
    })
  })

  it.each([
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_CUSTOM_HEADERS',
    'ANTHROPIC_WEBHOOK_SIGNING_KEY',
    'OPENAI_API_KEY',
    'OPENAI_ADMIN_KEY',
    'OPENAI_CUSTOM_HEADERS',
    'OPENAI_WEBHOOK_SECRET',
    'POSTFUCHS_TEST_SENTINEL',
  ])(
    'never passes provider credentials in %s to helper programs',
    async (name) => {
      // Reports whether the variable was set, without printing its contents.
      await fakeOcrmypdf(
        `for last; do :; done; printf %s "\${${name}+gesetzt}" > "$last"`,
      )
      const previous = process.env[name]
      process.env[name] = 'dummy-not-real'
      onTestFinished(() => {
        if (previous === undefined) delete process.env[name]
        else process.env[name] = previous
      })
      const path = await file('brief.pdf', textPdf(['Erfundener Brief']))
      await pdfTools.recognize(path, `${path}.ocr.pdf`, signal)
      expect(await readFile(`${path}.ocr.pdf`, 'utf8')).toBe('')
    },
  )

  it('keeps helper temp files in the folder of the output file', async () => {
    await fakeOcrmypdf('for last; do :; done; printf %s "$TMPDIR" > "$last"')
    const input = await file('brief.pdf', textPdf(['Erfundener Brief']))
    const output = join(await workspace(), 'arbeit', 'durchsuchbar.pdf')
    await mkdir(dirname(output))
    await pdfTools.recognize(input, output, signal)
    expect(await readFile(output, 'utf8')).toBe(dirname(output))
  })

  it.each([
    ['TESSDATA_PREFIX', '/opt/erfunden/tessdata'],
    ['OMP_THREAD_LIMIT', '2'],
  ] as const)('passes %s to OCR only when set', async (name, value) => {
    await fakeOcrmypdf(
      `for last; do :; done; printf %s "\${${name}-unset}" > "$last"`,
    )
    const input = await file('brief.pdf', textPdf(['Erfundener Brief']))
    const output = `${input}.ocr.pdf`
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })

    vi.stubEnv(name, value)
    await pdfTools.recognize(input, output, signal)
    expect(await readFile(output, 'utf8')).toBe(value)

    vi.stubEnv(name, undefined)
    await pdfTools.recognize(input, output, signal)
    expect(await readFile(output, 'utf8')).toBe('unset')
  })
})

describe('passing and final failures of the helper programs (#42)', () => {
  // Stand-in programs replace the external helpers (dependencies); the code
  // under test decides from their exit whether another attempt makes sense.
  async function fakeProgram(name: string, script: string) {
    const directory = await workspace()
    await writeFile(join(directory, name), `#!/bin/sh\n${script}\n`, {
      mode: 0o700,
    })
    const path = process.env.PATH
    process.env.PATH = `${directory}:${path ?? ''}`
    onTestFinished(() => {
      process.env.PATH = path
    })
  }

  const killed = 'kill -KILL $$'
  const openFailure =
    "echo \"I/O Error: Couldn't open file 'eingabe.pdf': Too many open files.\" >&2; exit 1"
  const syntaxError =
    'echo "Syntax Error: Couldn\'t read xref table" >&2; exit 1'

  const calls = {
    pdfinfo: (pdf: string) => pdfTools.pageCount(pdf, signal),
    ocrmypdf: (pdf: string) =>
      pdfTools.recognize(pdf, `${pdf}.ocr.pdf`, signal),
    pdftotext: (pdf: string) => pdfTools.extractText(pdf, signal),
    pdftoppm: (pdf: string) =>
      pdfTools.renderThumbnails(pdf, `${pdf}-seite`, signal),
    python3: (pdf: string) =>
      pdfTools.imagesToPdf([{ path: pdf, rotation: 0 }], `${pdf}.pdf`, signal),
  }

  it.each([
    // Passing: tried again later.
    ['pdfinfo', killed, 'TOOL_INTERRUPTED', true],
    ['pdfinfo', openFailure, 'OCR_FAILED', true],
    ['pdfinfo', 'exit 99', 'OCR_FAILED', true],
    ['ocrmypdf', killed, 'TOOL_INTERRUPTED', true],
    ['ocrmypdf', 'exit 4', 'OCR_FAILED', true],
    ['ocrmypdf', 'exit 5', 'OCR_FAILED', true],
    ['ocrmypdf', 'exit 7', 'OCR_FAILED', true],
    ['ocrmypdf', 'exit 15', 'OCR_FAILED', true],
    ['ocrmypdf', 'exit 130', 'OCR_FAILED', true],
    ['pdftotext', killed, 'TOOL_INTERRUPTED', true],
    ['pdftotext', openFailure, 'OCR_FAILED', true],
    ['pdftotext', 'exit 99', 'OCR_FAILED', true],
    ['pdftoppm', killed, 'TOOL_INTERRUPTED', true],
    ['pdftoppm', 'exit 2', 'OCR_FAILED', true],
    ['pdftoppm', 'exit 99', 'OCR_FAILED', true],
    // As printed by pdftoppm (Poppler 25.07) when it cannot write a page.
    [
      'pdftoppm',
      'echo "Could not write image to seite-1.jpg; exiting" >&2; exit 1',
      'OCR_FAILED',
      true,
    ],
    ['python3', killed, 'TOOL_INTERRUPTED', true],
    ['python3', 'exit 1', 'PHOTO_CONVERSION_FAILED', true],
    // Caused by the document or by a missing installation: final at once.
    ['pdfinfo', syntaxError, 'BROKEN_PDF', false],
    ['pdfinfo', "printf 'Pages: 0\\n'", 'BROKEN_PDF', false],
    // As printed by pdfinfo (Poppler 25.07) for a PDF without pages.
    [
      'pdfinfo',
      'echo "Syntax Error: Invalid page count 0" >&2; exit 99',
      'BROKEN_PDF',
      false,
    ],
    [
      'pdftotext',
      'echo "Syntax Error: Invalid page count 0" >&2; exit 99',
      'OCR_FAILED',
      false,
    ],
    ['ocrmypdf', 'exit 1', 'OCR_FAILED', false],
    ['ocrmypdf', 'exit 2', 'BROKEN_PDF', false],
    ['ocrmypdf', 'exit 3', 'OCR_DEPENDENCY_MISSING', false],
    ['ocrmypdf', 'exit 9', 'OCR_FAILED', false],
    ['pdftotext', syntaxError, 'OCR_FAILED', false],
    ['pdftotext', 'exit 3', 'OCR_FAILED', false],
    ['pdftoppm', syntaxError, 'OCR_FAILED', false],
    ['pdftoppm', 'exit 3', 'OCR_FAILED', false],
    ['python3', 'exit 3', 'IMAGE_TOO_LARGE', false],
    ['python3', 'exit 4', 'IMAGE_UNREADABLE', false],
    ['python3', 'exit 5', 'PHOTO_TOOLS_MISSING', false],
    ['python3', 'exit 6', 'PHOTO_PDF_TOO_LARGE', false],
    ['python3', "printf 'kein Bericht'", 'PHOTO_CONVERSION_FAILED', false],
  ] as const)(
    '%s with `%s` fails with %s, passing: %s',
    async (program, script, code, transient) => {
      await fakeProgram(program, script)
      const path = await file('eingabe.pdf', textPdf(['Erfundener Brief']))
      const failure = calls[program](path)
      await expect(failure).rejects.toBeInstanceOf(ProcessingError)
      await expect(failure).rejects.toMatchObject({ code, transient })
    },
  )

  it('tries again after a helper ran into its time limit', async () => {
    const directory = await workspace()
    const program = join(directory, 'haengt')
    await writeFile(program, '#!/bin/sh\nexec sleep 30\n', { mode: 0o700 })
    await expect(run(program, [], signal, 50)).rejects.toMatchObject({
      code: 'TOOL_TIMEOUT',
      message:
        'Die Verarbeitung des PDFs hat zu lange gedauert und wurde abgebrochen.',
      transient: true,
    })
  })

  it('tries again when a helper cannot be started, but not when it is missing', async () => {
    const directory = await workspace()
    // Not executable: starting it fails although it exists.
    const program = join(directory, 'gesperrt')
    await writeFile(program, '#!/bin/sh\nexit 0\n', { mode: 0o600 })
    await expect(run(program, [], signal, 10_000)).rejects.toMatchObject({
      code: 'OCR_FAILED',
      transient: true,
    })
    await expect(
      run(join(directory, 'fehlt'), [], signal, 10_000),
    ).rejects.toMatchObject({ code: 'TOOL_NOT_INSTALLED', transient: false })
  })
})

describe.skipIf(!hasPoppler && !requireTools)(
  'real Poppler failures: passing or final (#42)',
  () => {
    // An invented PDF whose page tree is empty.
    const noPages = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
    )

    it('reports a PDF without pages as broken at once', async () => {
      const path = await file('ohne-seiten.pdf', noPages)
      await expect(pdfTools.pageCount(path, signal)).rejects.toMatchObject({
        code: 'BROKEN_PDF',
        transient: false,
      })
    })

    // Taking rights away does not stop root.
    it.skipIf(process.getuid?.() === 0)(
      'tries again when page images cannot be written',
      async () => {
        const path = await file('brief.pdf', textPdf(['Erfundener Brief']))
        const directory = join(await workspace(), 'gesperrt')
        await mkdir(directory, { mode: 0o500 })
        await expect(
          pdfTools.renderThumbnails(path, join(directory, 'seite'), signal),
        ).rejects.toMatchObject({ code: 'OCR_FAILED', transient: true })
      },
    )
  },
)
