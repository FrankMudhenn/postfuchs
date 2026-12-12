import type { ProcessingErrorCode } from '@postfuchs/shared'

const processingMessages = {
  NOT_PDF: 'Die Datei ist kein PDF.',
  BROKEN_PDF: 'Das PDF ist beschädigt und kann nicht gelesen werden.',
  ENCRYPTED_PDF:
    'Dieses PDF ist mit einem Passwort geschützt. PostFuchs kann es deshalb nicht lesen und fragt nicht nach Passwörtern. Öffne es mit „PDF öffnen“, speichere es ohne Passwort (zum Beispiel über „Drucken“ als PDF) und lade es neu hoch, bei einem privaten Brief wieder unter „Privat“. Diesen Eintrag kannst du danach löschen.',
  XFA_FORM:
    'Dieses PDF ist ein Formular, das nur Adobe Acrobat Reader richtig anzeigt. PostFuchs kann es nicht lesen. Öffne es in Adobe Acrobat Reader, speichere es dort über „Drucken“ als PDF und lade das neu hoch, bei einem privaten Brief wieder unter „Privat“. Diesen Eintrag kannst du danach löschen.',
  PROTECTED_WITHOUT_TEXT:
    'Dieses PDF ist geschützt oder digital unterschrieben und enthält keinen lesbaren Text. PostFuchs verändert es nicht. Öffne es mit „PDF öffnen“, speichere es ohne Schutz (zum Beispiel über „Drucken“ als PDF) und lade es neu hoch, bei einem privaten Brief wieder unter „Privat“. Diesen Eintrag kannst du danach löschen.',
  OCR_NOT_INSTALLED:
    'Die Texterkennung (ocrmypdf) ist auf diesem System nicht installiert.',
  TOOL_NOT_INSTALLED:
    'Ein Hilfsprogramm zur PDF-Verarbeitung (Poppler) ist auf diesem System nicht installiert.',
  TOOL_TIMEOUT:
    'Die Verarbeitung des PDFs hat zu lange gedauert und wurde abgebrochen.',
  TOOL_INTERRUPTED:
    'Ein Hilfsprogramm der Texterkennung wurde von außen abgebrochen, zum Beispiel weil der Arbeitsspeicher knapp war.',
  OCR_DEPENDENCY_MISSING:
    'Für die Texterkennung fehlt ein Bestandteil, zum Beispiel ein Sprachpaket.',
  OCR_FAILED: 'Die Texterkennung ist fehlgeschlagen.',
  ORIGINAL_MISSING: 'Das Original fehlt im Archiv.',
  ORIGINAL_CHANGED:
    'Das Original im Archiv wurde verändert und wird nicht verarbeitet.',
  HEIF_UNSUPPORTED:
    'HEIC-Fotos kann PostFuchs noch nicht lesen. Das Foto ist aufbewahrt, wird aber nicht ausgewertet.',
  PHOTOS_INVALID: 'Die Fotos dieses Briefs konnten nicht gelesen werden.',
  PHOTOS_TOO_MANY: 'Der Brief hat zu viele Fotos. Erlaubt sind höchstens 20.',
  PHOTOS_TOO_LARGE:
    'Die Fotos sind zusammen zu groß. Erlaubt sind höchstens 100 MB.',
  IMAGE_TOO_LARGE:
    'Ein Foto ist zu groß. Erlaubt sind höchstens 25 MB und 50 Megapixel je Foto.',
  IMAGE_UNREADABLE:
    'Ein Foto ist beschädigt oder kein unterstütztes Bild (JPEG, PNG oder WebP).',
  PHOTO_TOOLS_MISSING:
    'Für Fotos fehlt ein Hilfsprogramm (Python mit Pillow und img2pdf).',
  PHOTO_PDF_TOO_LARGE:
    'Aus den Fotos entsteht ein zu großes PDF für die Auswertung. Bitte weniger Fotos je Brief hochladen.',
  PHOTO_CONVERSION_FAILED:
    'Die Fotos konnten nicht in ein PDF umgewandelt werden.',
} as const

export const processingApiMessages = {
  'not-pdf': processingMessages.NOT_PDF,
  'processing-broken-pdf': processingMessages.BROKEN_PDF,
  'processing-encrypted-pdf': processingMessages.ENCRYPTED_PDF,
  'processing-xfa-form': processingMessages.XFA_FORM,
  'processing-protected-without-text':
    processingMessages.PROTECTED_WITHOUT_TEXT,
  'processing-ocr-not-installed': processingMessages.OCR_NOT_INSTALLED,
  'processing-tool-not-installed': processingMessages.TOOL_NOT_INSTALLED,
  'processing-tool-timeout': processingMessages.TOOL_TIMEOUT,
  'processing-tool-interrupted': processingMessages.TOOL_INTERRUPTED,
  'processing-ocr-dependency-missing':
    processingMessages.OCR_DEPENDENCY_MISSING,
  'processing-ocr-failed': processingMessages.OCR_FAILED,
  'processing-original-missing': processingMessages.ORIGINAL_MISSING,
  'processing-original-changed': processingMessages.ORIGINAL_CHANGED,
  'processing-heif-unsupported': processingMessages.HEIF_UNSUPPORTED,
  'processing-photos-invalid': processingMessages.PHOTOS_INVALID,
  'processing-photos-too-many': processingMessages.PHOTOS_TOO_MANY,
  'processing-photos-too-large': processingMessages.PHOTOS_TOO_LARGE,
  'processing-image-too-large': processingMessages.IMAGE_TOO_LARGE,
  'processing-image-unreadable': processingMessages.IMAGE_UNREADABLE,
  'processing-photo-tools-missing': processingMessages.PHOTO_TOOLS_MISSING,
  'processing-photo-pdf-too-large': processingMessages.PHOTO_PDF_TOO_LARGE,
  'processing-photo-conversion-failed':
    processingMessages.PHOTO_CONVERSION_FAILED,
} satisfies Record<ProcessingErrorCode, string>

const codesByMessage = new Map<string, ProcessingErrorCode>(
  Object.entries(processingApiMessages).map(([code, message]) => [
    message,
    code as ProcessingErrorCode,
  ]),
)

export function processingErrorCode(
  message: string | null,
): ProcessingErrorCode | null {
  return message === null ? null : (codesByMessage.get(message) ?? null)
}

export class ProcessingError extends Error {
  /**
   * The failure is not the document's fault (e.g. full disk, low memory, a
   * killed or timed-out helper): text recognition is tried again later, and
   * the message is stored only when the attempts are used up.
   */
  readonly transient: boolean

  constructor(
    readonly code: keyof typeof processingMessages,
    options: { transient?: boolean } = {},
  ) {
    super(processingMessages[code])
    this.transient = options.transient ?? false
  }
}

/**
 * ocrmypdf refused a PDF it can open because of rights protection (owner
 * password) or a digital signature. The text then comes from the PDF itself.
 */
export class OcrRefusedError extends Error {
  constructor(readonly reason: 'protected' | 'signed') {
    super(reason)
  }
}

export function errorCode(error: unknown): string {
  if (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    if (/^[A-Z][A-Z0-9_]{1,39}$/u.test(error.code)) return error.code
  }
  return 'UNEXPECTED_ERROR'
}
