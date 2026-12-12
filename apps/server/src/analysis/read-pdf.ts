import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { analysisMaxPdfBytes } from '@postfuchs/shared'
import { contains, type Config } from '../config.js'
import { inOwnFolder, originalKind } from '../ingestion/archive.js'
import { AnalysisFileError, resolveDocumentPath } from './document-path.js'

export const maxPdfBytes = analysisMaxPdfBytes
const pdfHeader = Buffer.from('%PDF-')

type PdfDirectories = Pick<
  Config,
  'archiveDir' | 'scanDir' | 'scanPrivateDir' | 'scanLegacyDir'
>
type PdfPaths = {
  sha256: string
  ocrPath: string | null
  originalPath: string
}

async function openOcrPdf(config: PdfDirectories, document: PdfPaths) {
  // Only the locally prepared searchable copy belongs in the request.
  // An OCR refusal can leave a readable original with additional content.
  if (document.ocrPath === null) {
    if (
      inOwnFolder(document.originalPath, document.sha256) &&
      originalKind(document.originalPath) === 'pdf'
    )
      throw new AnalysisFileError('file_protected')
    throw new AnalysisFileError('file_path_rejected')
  }
  const match = /^\d{4}\/\d{2}\/([0-9a-f]{64})\/durchsuchbar\.pdf$/u.exec(
    document.ocrPath,
  )
  if (match?.[1] !== document.sha256)
    throw new AnalysisFileError('file_path_rejected')
  const path = await resolveDocumentPath(config.archiveDir, document.ocrPath)
  if (
    contains(config.scanPrivateDir, path) ||
    contains(config.scanDir, path) ||
    (config.scanLegacyDir !== undefined && contains(config.scanLegacyDir, path))
  ) {
    throw new AnalysisFileError('file_path_rejected')
  }

  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stats = await file.stat()
    if (!stats.isFile()) throw new AnalysisFileError('file_invalid')
    if (stats.nlink !== 1) throw new AnalysisFileError('file_path_rejected')
    // O_NOFOLLOW covers only the last component. Check all components and
    // compare with the open file even if a directory was swapped before open.
    const real = await realpath(path)
    const atPath = real === path && (await stat(real))
    if (!atPath || atPath.dev !== stats.dev || atPath.ino !== stats.ino)
      throw new AnalysisFileError('file_path_rejected')
    return { file, stats }
  } catch (error) {
    await file.close()
    throw error
  }
}

export async function readDocumentPdf(
  config: PdfDirectories,
  document: PdfPaths & { ocrSha256: string | null },
): Promise<Buffer> {
  try {
    const { file, stats } = await openOcrPdf(config, document)
    try {
      if (stats.size > maxPdfBytes)
        throw new AnalysisFileError('file_too_large')

      // Read at most one byte past the limit in case the file grows after stat.
      const chunks: Buffer[] = []
      let length = 0
      for await (const chunk of file.createReadStream({
        end: maxPdfBytes,
        autoClose: false,
      })) {
        chunks.push(chunk)
        length += chunk.length
      }
      if (length > maxPdfBytes) throw new AnalysisFileError('file_too_large')
      const pdf = Buffer.concat(chunks, length)
      if (!pdf.subarray(0, pdfHeader.length).equals(pdfHeader))
        throw new AnalysisFileError('file_invalid')
      if (
        document.ocrSha256 !== null &&
        createHash('sha256').update(pdf).digest('hex') !== document.ocrSha256
      )
        throw new AnalysisFileError('file_integrity')
      return pdf
    } finally {
      await file.close()
    }
  } catch (error) {
    if (error instanceof AnalysisFileError) throw error
    throw new AnalysisFileError('file_missing')
  }
}
