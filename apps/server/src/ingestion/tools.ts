import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { dirname } from 'node:path'
import {
  maxPhotoPixels,
  maxPhotoSide,
  type PhotoRotation,
  type QualityWarning,
} from '@postfuchs/shared'
import { z } from 'zod'
import { errorCode, OcrRefusedError, ProcessingError } from './errors.js'
import { photoToPdfScript } from './photo-script.js'

export type PhotoPage = { path: string; rotation: PhotoRotation }

export interface PdfTools {
  pageCount(original: string, signal: AbortSignal): Promise<number>
  /** Throws OcrRefusedError for a rights-protected or signed PDF. */
  recognize(
    original: string,
    output: string,
    signal: AbortSignal,
    options?: { photos?: boolean },
  ): Promise<void>
  /**
   * Writes the photos of a letter as one PDF without their metadata (#26)
   * and says whether they are too small or blurred for reliable OCR.
   */
  imagesToPdf(
    pages: readonly PhotoPage[],
    output: string,
    signal: AbortSignal,
    options?: { maxPdfBytes?: number },
  ): Promise<{ qualityWarning: QualityWarning | null }>
  extractText(pdf: string, signal: AbortSignal): Promise<string>
  renderThumbnails(
    pdf: string,
    prefix: string,
    signal: AbortSignal,
  ): Promise<void>
}

const toolTimeoutMs = 2 * 60_000
const ocrTimeoutMs = 15 * 60_000
const photoTimeoutMs = 5 * 60_000
// The analysis takes PDFs up to 20 MiB (analysis/read-pdf.ts); the text
// layer and PDF structure need a little room on top of the page images.
const photoPdfBudgetBytes = 18 * 1024 * 1024
const photoReportSchema = z.strictObject({
  small: z.int().nonnegative(),
  blurry: z.int().nonnegative(),
})
const maxStderrBytes = 32 * 1024
const separateProcessGroup = process.platform !== 'win32'

function childEnvironment(temporaryDirectory?: string) {
  return {
    // OCRmyPDF finds Tesseract and other executables on PATH. Compose
    // explicitly configures TZ for local timestamps in the helpers.
    PATH: process.env.PATH,
    TZ: process.env.TZ,
    // Work files stay in the document workspace when one is supplied.
    TMPDIR: temporaryDirectory ?? process.env.TMPDIR,
    // Find Tesseract's language data and cap the number of OpenMP threads.
    TESSDATA_PREFIX: process.env.TESSDATA_PREFIX,
    OMP_THREAD_LIMIT: process.env.OMP_THREAD_LIMIT,
  }
}

const transient = { transient: true }

/**
 * Poppler exit codes (pdfinfo, pdftotext, pdftoppm): 1 the PDF cannot be
 * opened, 2 an output file cannot be opened, 3 PDF permissions, 99 other.
 * Exit code 1 is the document's fault unless the file itself could not be
 * opened (it is PostFuchs' own verified copy, so that is a system problem,
 * e.g. too many open files) or pdftoppm could not write a page image (e.g.
 * a full disk; Poppler 25 ends with 1 then). Code 3 is a property of the
 * PDF, as is 99 for a PDF without pages. Everything else is worth another
 * attempt.
 */
function popplerFailure(
  exitCode: number,
  stderr: string,
  documentFault: 'BROKEN_PDF' | 'OCR_FAILED',
) {
  const final =
    (exitCode === 1 && !/couldn't open file|could not write/iu.test(stderr)) ||
    exitCode === 3 ||
    (exitCode === 99 && /invalid page count/iu.test(stderr))
  return final
    ? new ProcessingError(documentFault)
    : new ProcessingError('OCR_FAILED', transient)
}

/** Runs a helper program; exported for tests of its failure handling. */
export function run(
  program: string,
  args: string[],
  signal: AbortSignal,
  timeoutMs: number,
  maxStdoutBytes = 0,
  temporaryDirectory?: string,
  /** An open folder the helper gets as its file descriptor 3. */
  folderFd?: number,
) {
  signal.throwIfAborted()
  const timeout = AbortSignal.timeout(timeoutMs)
  const cancellation = AbortSignal.any([signal, timeout])

  return new Promise<{
    exitCode: number
    stdout: string
    stderr: string
  }>((resolve, reject) => {
    // stdout and stderr are pipes; a fourth slot does not change that.
    const child = spawn(program, args, {
      stdio: ['ignore', 'pipe', 'pipe', folderFd ?? 'ignore'],
      detached: separateProcessGroup,
      env: childEnvironment(temporaryDirectory),
    }) as ChildProcessWithoutNullStreams
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let failure: ProcessingError | undefined

    function kill() {
      if (child.pid === undefined) return
      try {
        // OCRmyPDF also runs helpers. Terminate the entire group on Unix.
        if (separateProcessGroup) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch (error) {
        if (errorCode(error) !== 'ESRCH')
          failure = new ProcessingError('OCR_FAILED', transient)
      }
    }

    cancellation.addEventListener('abort', kill, { once: true })
    child.stdout.on('data', (chunk: Buffer) => {
      if (!maxStdoutBytes || failure) return
      stdoutBytes += chunk.length
      if (stdoutBytes > maxStdoutBytes) {
        failure = new ProcessingError('OCR_FAILED')
        kill()
      } else {
        stdout.push(chunk)
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes >= maxStderrBytes) return
      const part = chunk.subarray(0, maxStderrBytes - stderrBytes)
      stderr.push(part)
      stderrBytes += part.length
    })
    child.on('error', (error) => {
      const missing =
        program === 'ocrmypdf'
          ? 'OCR_NOT_INSTALLED'
          : program === 'python3'
            ? 'PHOTO_TOOLS_MISSING'
            : 'TOOL_NOT_INSTALLED'
      // A missing program needs installing; any other start failure (e.g.
      // too many processes, low memory) may pass.
      failure =
        errorCode(error) === 'ENOENT'
          ? new ProcessingError(missing)
          : new ProcessingError('OCR_FAILED', transient)
    })
    child.once('close', (exitCode) => {
      cancellation.removeEventListener('abort', kill)
      if (signal.aborted) reject(signal.reason)
      // A slow machine may finish next time; the attempts are limited.
      else if (timeout.aborted)
        reject(new ProcessingError('TOOL_TIMEOUT', transient))
      else if (failure) reject(failure)
      // Killed from outside (e.g. by the kernel when memory runs out).
      else if (exitCode === null)
        reject(new ProcessingError('TOOL_INTERRUPTED', transient))
      else
        resolve({
          exitCode,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
        })
    })
  })
}

export const pdfTools: PdfTools = {
  async pageCount(original, signal) {
    const { exitCode, stdout, stderr } = await run(
      'pdfinfo',
      [original],
      signal,
      toolTimeoutMs,
      1024 * 1024,
    )
    // Only a PDF that needs a password to open is rejected; one with rights
    // protection (owner password) opens without one and is read normally.
    if (
      exitCode !== 0 &&
      /password|encrypted|passwort|verschlüsselt/iu.test(stderr)
    ) {
      throw new ProcessingError('ENCRYPTED_PDF')
    }
    if (exitCode !== 0) throw popplerFailure(exitCode, stderr, 'BROKEN_PDF')
    const pages = Number(/^Pages:[ \t]+(\d+)\s*$/mu.exec(stdout)?.[1])
    if (!Number.isSafeInteger(pages) || pages < 1) {
      throw new ProcessingError('BROKEN_PDF')
    }
    return pages
  },

  async recognize(original, output, signal, options = {}) {
    const { exitCode, stderr } = await run(
      'ocrmypdf',
      [
        // Photos may lie on their side or upside down without EXIF data.
        ...(options.photos ? ['--rotate-pages'] : []),
        '--skip-text',
        '-l',
        'deu+eng',
        '--output-type',
        'pdf',
        '--jobs',
        '1',
        original,
        output,
      ],
      signal,
      ocrTimeoutMs,
      0,
      dirname(output),
    )
    if (exitCode === 0) return
    // ocrmypdf exit codes: 1 bad arguments, 2 input file, 3 missing
    // dependency, 8 encrypted, 9 invalid configuration; others (e.g. 5 file
    // access, 7 a helper of ocrmypdf failed, 15 other error such as a full
    // disk, 130 interrupted) are worth another attempt.
    if (exitCode === 2) {
      // ocrmypdf also reports signatures and dynamic XFA forms as input errors.
      if (
        /\bDigitalSignatureError\b|\bhas a digital signature\b/iu.test(stderr)
      )
        throw new OcrRefusedError('signed')
      if (/\bdynamic XFA forms\b/iu.test(stderr))
        throw new ProcessingError('XFA_FORM')
      throw new ProcessingError('BROKEN_PDF')
    }
    if (exitCode === 3) throw new ProcessingError('OCR_DEPENDENCY_MISSING')
    // Exit code 8 only means rights protection here: pageCount has already
    // opened the file without a password.
    if (exitCode === 8) throw new OcrRefusedError('protected')
    if (exitCode === 1 || exitCode === 9)
      throw new ProcessingError('OCR_FAILED')
    throw new ProcessingError('OCR_FAILED', transient)
  },

  async imagesToPdf(pages, output, signal, options = {}) {
    const { exitCode, stdout } = await run(
      'python3',
      // Isolated: no PYTHON* variables, no user site, not the current folder.
      [
        '-I',
        '-c',
        photoToPdfScript,
        output,
        String(maxPhotoPixels),
        String(maxPhotoSide),
        String(options.maxPdfBytes ?? photoPdfBudgetBytes),
        ...pages.flatMap((page) => [page.path, String(page.rotation)]),
      ],
      signal,
      photoTimeoutMs,
      64 * 1024,
      dirname(output),
    )
    if (exitCode === 3) throw new ProcessingError('IMAGE_TOO_LARGE')
    if (exitCode === 4) throw new ProcessingError('IMAGE_UNREADABLE')
    if (exitCode === 5) throw new ProcessingError('PHOTO_TOOLS_MISSING')
    if (exitCode === 6) throw new ProcessingError('PHOTO_PDF_TOO_LARGE')
    // Anything else is temporary: too little memory (7) or an unexpected
    // Python error, e.g. a full disk while writing the PDF.
    if (exitCode !== 0)
      throw new ProcessingError('PHOTO_CONVERSION_FAILED', transient)
    let report
    try {
      report = photoReportSchema.parse(JSON.parse(stdout))
    } catch {
      throw new ProcessingError('PHOTO_CONVERSION_FAILED')
    }
    return {
      qualityWarning:
        report.small > 0 ? 'small' : report.blurry > 0 ? 'blurry' : null,
    }
  },

  async extractText(pdf, signal) {
    const { exitCode, stdout, stderr } = await run(
      'pdftotext',
      ['-enc', 'UTF-8', pdf, '-'],
      signal,
      toolTimeoutMs,
      64 * 1024 * 1024,
    )
    if (exitCode !== 0) throw popplerFailure(exitCode, stderr, 'OCR_FAILED')
    return stdout
  },

  async renderThumbnails(pdf, prefix, signal) {
    const { exitCode, stderr } = await run(
      'pdftoppm',
      ['-jpeg', '-scale-to', '600', pdf, prefix],
      signal,
      toolTimeoutMs,
    )
    if (exitCode !== 0) throw popplerFailure(exitCode, stderr, 'OCR_FAILED')
  },
}

/**
 * Renders one page of a PDF as a JPEG at `<prefix>.jpg`, its longer side
 * `longSide` pixels, for the zoomed preview (#146). The PDF is a working
 * copy; the archive is never read by the tool.
 */
export async function renderPage(
  pdf: string,
  page: number,
  prefix: string,
  longSide: number,
  signal: AbortSignal,
  timeoutMs: number,
) {
  // Paths through an open folder of this process (/proc/self/fd/N/name)
  // reach the helper as its descriptor 3, so it works in exactly that
  // folder, however the path to it changes meanwhile.
  const handle = /^\/proc\/self\/fd\/(\d+)\/([^/]+)$/u
  const input = handle.exec(pdf)
  const output = handle.exec(prefix)
  if ((input === null) !== (output === null) || input?.[1] !== output?.[1])
    throw new ProcessingError('OCR_FAILED')
  const folderFd = input ? Number(input[1]) : undefined
  if (input && output) {
    pdf = `/proc/self/fd/3/${input[2]}`
    prefix = `/proc/self/fd/3/${output[2]}`
  }
  const { exitCode, stderr } = await run(
    'pdftoppm',
    [
      '-jpeg',
      '-f',
      String(page),
      '-l',
      String(page),
      '-scale-to',
      String(longSide),
      '-singlefile',
      pdf,
      prefix,
    ],
    signal,
    timeoutMs,
    0,
    undefined,
    folderFd,
  )
  if (exitCode !== 0) throw popplerFailure(exitCode, stderr, 'OCR_FAILED')
}
