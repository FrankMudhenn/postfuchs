import { resolveArchivePath } from '../ingestion/archive.js'
import type { FileErrorCode } from './errors.js'

export class AnalysisFileError extends Error {
  constructor(readonly code: FileErrorCode) {
    super(
      {
        file_path_rejected:
          'Der Dokumentpfad liegt außerhalb des erlaubten Archivs.',
        file_missing: 'Die PDF-Datei fehlt oder ist nicht lesbar.',
        file_too_large: 'Die PDF-Datei ist größer als 20 MiB.',
        file_invalid: 'Die Datei ist kein gültiges PDF-Dokument.',
        file_protected: 'Für die Auswertung fehlt ein durchsuchbares PDF.',
        file_integrity: 'Die Prüfsumme des durchsuchbaren PDFs stimmt nicht.',
      }[code],
    )
  }
}

/**
 * The single place where analysis turns a stored archive path into a file
 * path, using the archive's own resolver from ingestion (rejects absolute
 * paths, escapes from the archive and symbolic links).
 */
export async function resolveDocumentPath(
  archiveDir: string,
  storedPath: string,
): Promise<string> {
  try {
    return await resolveArchivePath(archiveDir, storedPath)
  } catch {
    throw new AnalysisFileError('file_path_rejected')
  }
}
