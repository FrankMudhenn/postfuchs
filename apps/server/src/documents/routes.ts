import type { Readable } from 'node:stream'
import { localToday } from '../calendar.js'
import {
  analysisClickSchema,
  analyzeDocumentsResultSchema,
  analyzeDocumentsSchema,
  caseAssignmentSchema,
  caseChoicesResponseSchema,
  createDocumentListQuerySchema,
  documentContractParamsSchema,
  documentDetailSchema,
  documentIdParamsSchema,
  documentLegacyUpdateSchema,
  documentListResponseSchema,
  documentSelectionQuerySchema,
  documentSelectionResponseSchema,
  documentPageParamsSchema,
  documentTextSchema,
  documentTagParamsSchema,
  documentUpdateSchema,
  filterOptionsSchema,
  intakes,
  maxPhotoBytes,
  maxPhotoPages,
  maxPhotoPixels,
  maxPhotoUploadBytes,
  maxUploadBytes,
  reanalysisClickSchema,
  tagAssignmentSchema,
  tagRemovalQuerySchema,
  uploadResponseSchema,
  type ApiErrorCode,
  type ApiErrorParams,
  type Intake,
  type PhotoProblem,
  type ReanalysisClick,
} from '@postfuchs/shared'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { sendError } from '../api-errors.js'
import type { Config } from '../config.js'
import type { openDatabase } from '../database.js'
import { assignContract, detachContract } from '../contracts/queries.js'
import { arrivalOf } from '../ingestion/arrival.js'
import { handoverDirectoryName } from '../ingestion/handover.js'
import {
  defaultAnalysisPolicy,
  fileWithoutAnalysis,
  markPrivate,
  readAnalysisPolicy,
  releaseForAnalysis,
  releaseSelectionForAnalysis,
  undoFileWithoutAnalysis,
} from '../analysis/release.js'
import { openArchiveFile, pageImagePath } from './files.js'
import { caseChoices } from './case-choices.js'
import type { LargePages } from './large-pages.js'
import {
  addTag,
  assignCase,
  documentPages,
  documentText,
  textPages,
  documentPdfPath,
  filterOptions,
  getDocument,
  listDocuments,
  selectedDocuments,
  reanalyzeDocument,
  releaseForProcessing,
  removeTag,
  retryDocument,
  setLegacy,
  tagIdsByName,
  updateDocument,
} from './queries.js'
import {
  receiveUpload,
  removeStaleUploads,
  UploadError,
  type UploadFormat,
} from './upload.js'
import { carriesFields, sendOutdatedPage } from '../outdated-page.js'
import { activeDocument } from './active.js'

type Database = ReturnType<typeof openDatabase>

const pdfSizeLimit = { params: { maxMb: maxUploadBytes / 1024 ** 2 } }
const photosSizeLimit = { params: { maxMb: maxPhotoUploadBytes / 1024 ** 2 } }

type UploadRefusal = { code: ApiErrorCode; params?: ApiErrorParams }

const notPdf = { code: 'not-pdf' } as const
const incompletePhotos = { code: 'incomplete-photos' } as const
const intakeUnavailable = { code: 'intake-unavailable' } as const
const intakeBlocked = {
  code: 'intake-blocked',
  params: { handoverDirectory: handoverDirectoryName },
} as const

/**
 * How a refused upload is answered, for PDFs and photos alike: one entry
 * per code, so a new code cannot be left out (and never counts as success).
 */
const uploadRefusals: Record<
  UploadError['code'],
  { status: 413 | 415 | 503; pdf: UploadRefusal; photos: UploadRefusal }
> = {
  TOO_LARGE: {
    status: 413,
    pdf: { code: 'pdf-too-large', ...pdfSizeLimit },
    photos: { code: 'photos-too-large', ...photosSizeLimit },
  },
  NOT_PDF: { status: 415, pdf: notPdf, photos: incompletePhotos },
  EMPTY: {
    status: 415,
    pdf: { code: 'empty-pdf' },
    photos: { code: 'no-photos' },
  },
  UNAVAILABLE: {
    status: 503,
    pdf: intakeUnavailable,
    photos: intakeUnavailable,
  },
  BLOCKED: { status: 503, pdf: intakeBlocked, photos: intakeBlocked },
  NOT_PHOTOS: { status: 415, pdf: notPdf, photos: incompletePhotos },
  TOO_MANY_PAGES: {
    status: 413,
    pdf: notPdf,
    photos: { code: 'too-many-photos', params: { maxPages: maxPhotoPages } },
  },
  PHOTO: { status: 415, pdf: notPdf, photos: incompletePhotos },
}

const photoRefusals: Record<PhotoProblem, UploadRefusal> = {
  'not-image': { code: 'photo-not-image' },
  heif: { code: 'photo-heic' },
  'too-large': {
    code: 'photo-too-large',
    params: { maxMb: maxPhotoBytes / 1024 ** 2 },
  },
  'too-many-pixels': {
    code: 'photo-too-many-pixels',
    params: { maxMegapixels: maxPhotoPixels / 1_000_000 },
  },
  unreadable: { code: 'photo-unreadable' },
}

function uploadRefusal(error: UploadError, format: UploadFormat) {
  const refusal = uploadRefusals[error.code]
  const photo = error.photo
  if (photo) {
    const { code, params } = photoRefusals[photo.problem]
    return {
      status:
        photo.problem === 'too-large' || photo.problem === 'too-many-pixels'
          ? 413
          : 415,
      code,
      params: { page: photo.page, ...params },
    }
  }
  return { status: refusal.status, ...refusal[format] }
}

/**
 * Where an upload goes: the scan folder, "privat" (`privat=1`) or
 * "Altbestand" (`altbestand=1`, #15). Anything else, and both flags at once,
 * is refused: a misspelled flag must never send a private letter to the
 * analysis.
 */
function uploadIntake(query: unknown): Intake | undefined {
  const { privat, altbestand, ...rest } = query as Record<string, unknown>
  if (
    Object.keys(rest).length > 0 ||
    (privat !== undefined && privat !== '1') ||
    (altbestand !== undefined && altbestand !== '1') ||
    (privat !== undefined && altbestand !== undefined)
  )
    return undefined
  if (privat === '1') return 'privat'
  return altbestand === '1' ? 'altbestand' : 'scan'
}

async function sendFile(
  reply: FastifyReply,
  archiveDir: string,
  storedPaths: string[],
  contentType: string,
  fileName: string,
) {
  // The first path that opens under the archive rules is served.
  let file
  for (const storedPath of storedPaths) {
    file = await openArchiveFile(archiveDir, storedPath)
    if (file) break
  }
  if (!file) return sendError(reply, 404, 'file-unavailable')
  return (
    reply
      .header('Content-Type', contentType)
      .header('Content-Length', file.size)
      // A fixed name: the original file name comes from the scanner and
      // never goes into a header.
      .header('Content-Disposition', `inline; filename="${fileName}"`)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .send(file.stream)
  )
}

export function registerDocumentRoutes(
  app: FastifyInstance,
  database: Database,
  config: Pick<
    Config,
    'archiveDir' | 'dataDir' | 'scanDir' | 'scanPrivateDir' | 'scanLegacyDir'
  >,
  /** Whether a usable API key is set; it can change at any time (#25). */
  analysisReady: () => boolean,
  /**
   * Starts the analysis at once instead of at its next pass (#31). The letter
   * started by hand is sent even while the queue is held after a rejected
   * request format (#63), if it is due for analysis.
   */
  wakeAnalysis: (startedByHand: number) => void = () => undefined,
  /** Whether the analysis is held (#64): waiting letters say so. */
  analysisHeld: () => boolean = () => false,
  /**
   * Whether a new letter fits into this scan folder, the archive and the
   * data folder (#69); below the reserve uploads are refused up front.
   */
  hasRoom: (scanDirectory: string) => Promise<boolean> = async () => true,
  /** The clock, for "today" of tasks (#104) through calendar.ts. */
  now: () => Date = () => new Date(),
  /** Larger page images for zooming (#146). */
  largePages?: LargePages,
  analysis: {
    matchesSettings: (shown: ReanalysisClick['settings']) => boolean
    /** Starts a pass of the analysis for letters released by a click. */
    wake: () => void
    /** Cancels a request running for one of these letters right away. */
    withdraw: (documentIds: readonly number[]) => void
    /** Whether the analysis is sending this letter right now (#297). */
    isSending?: (documentId: number) => boolean
  } = {
    matchesSettings: () => false,
    wake: () => undefined,
    withdraw: () => undefined,
  },
  wakeTextRecognition: () => void = () => undefined,
) {
  const { sqlite } = database
  const documentListQuerySchema = createDocumentListQuerySchema(
    (name) => tagIdsByName(sqlite, name).length > 0,
  )
  const statusOptions = {
    get today() {
      return localToday(now())
    },
    get now() {
      return now()
    },
    get policy() {
      try {
        return readAnalysisPolicy(database.db)
      } catch {
        return defaultAnalysisPolicy
      }
    },
    get analysisConfigured() {
      try {
        return analysisReady()
      } catch {
        return false
      }
    },
    get analysisHeld() {
      try {
        return analysisHeld()
      } catch {
        return false
      }
    },
    isSending: (documentId: number) =>
      analysis.isSending?.(documentId) ?? false,
  }

  function detail(reply: FastifyReply, id: number) {
    const document = getDocument(database, id, statusOptions)
    if (!document) return sendError(reply, 404, 'letter-not-found')
    return reply.send(documentDetailSchema.parse(document))
  }

  app.get('/api/documents', (request, reply) => {
    const query = documentListQuerySchema.safeParse(request.query)
    if (!query.success) return sendError(reply, 400, 'invalid-input')
    return reply.send(
      documentListResponseSchema.parse(
        listDocuments(sqlite, query.data, statusOptions),
      ),
    )
  })

  // The basket of the filing (#291) keeps only numbers and reads its
  // letters here; it learns this way which ones are gone.
  app.get('/api/documents/selection', (request, reply) => {
    const query = documentSelectionQuerySchema.safeParse(request.query)
    if (!query.success) return sendError(reply, 400, 'invalid-input')
    return reply.send(
      documentSelectionResponseSchema.parse(
        selectedDocuments(sqlite, query.data.ids, statusOptions),
      ),
    )
  })

  app.get('/api/documents/filters', (_request, reply) =>
    reply.send(filterOptionsSchema.parse(filterOptions(sqlite))),
  )

  app.get('/api/documents/case-choices', (_request, reply) =>
    reply.send(
      caseChoicesResponseSchema.parse(caseChoices(sqlite, statusOptions.today)),
    ),
  )

  app.get('/api/documents/:id', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    return detail(reply, params.data.id)
  })

  app.patch('/api/documents/:id', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const update = documentUpdateSchema.safeParse(request.body)
    if (!update.success) return sendError(reply, 400, 'invalid-input')
    const result = updateDocument(database, params.data.id, update.data)
    if (result === 'not-found') return sendError(reply, 404, 'letter-not-found')
    if (result === 'invalid-sender')
      return sendError(reply, 400, 'sender-name-required')
    if (result === 'sender-not-found')
      return sendError(reply, 400, 'sender-gone')
    return detail(reply, params.data.id)
  })

  // Into "Altbestand" or out of it (#15); the payment follows.
  app.put('/api/documents/:id/legacy', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const body = documentLegacyUpdateSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    if (!setLegacy(database, params.data.id, body.data.legacy))
      return sendError(reply, 404, 'letter-not-found')
    return detail(reply, params.data.id)
  })

  app.post('/api/documents/:id/tags', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const body = tagAssignmentSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = addTag(sqlite, params.data.id, body.data)
    if (result === 'not-found') return sendError(reply, 404, 'letter-not-found')
    if (result === 'tag-unavailable')
      return sendError(reply, 409, 'tag-unavailable')
    return detail(reply, params.data.id)
  })

  app.delete('/api/documents/:id/tags/:tagId', (request, reply) => {
    const params = documentTagParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const query = tagRemovalQuerySchema.safeParse(request.query)
    if (!query.success) return sendError(reply, 400, 'invalid-input')
    const { id, tagId } = params.data
    if (removeTag(sqlite, id, tagId, query.data.ifKind) === 'tag-unavailable')
      return sendError(reply, 409, 'tag-unavailable')
    return detail(reply, params.data.id)
  })

  app.put('/api/documents/:id/case', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const body = caseAssignmentSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const result = assignCase(database, params.data.id, body.data)
    if (result === 'not-found') return sendError(reply, 404, 'letter-not-found')
    if (result === 'case-not-found')
      return sendError(reply, 400, 'case-not-found')
    return detail(reply, params.data.id)
  })

  app.put('/api/documents/:id/contracts/:contractId', (request, reply) => {
    const params = documentContractParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const result = assignContract(
      sqlite,
      params.data.id,
      params.data.contractId,
    )
    if (result === 'not-found') return sendError(reply, 404, 'letter-not-found')
    if (result === 'contract-not-found')
      return sendError(reply, 400, 'contract-not-found')
    return detail(reply, params.data.id)
  })

  app.delete('/api/documents/:id/contracts/:contractId', (request, reply) => {
    const params = documentContractParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    // A link that is already gone changes nothing; the answer is the letter.
    if (detachContract(sqlite, params.data.id, params.data.contractId) !== 'ok')
      return sendError(reply, 404, 'letter-not-found')
    return detail(reply, params.data.id)
  })

  /** A letter named without the revision its page showed (#293). */
  function lettersWithoutRevision(body: unknown) {
    const { letters } = body as { letters: unknown }
    return (
      Array.isArray(letters) &&
      letters.some(
        (letter) =>
          typeof letter === 'object' &&
          letter !== null &&
          !carriesFields(letter, ['revision']),
      )
    )
  }

  /**
   * The revision a click to analyse carries (#293); undefined once the
   * answer is sent. A page from before the update sends none: it is told to
   * reload and nothing is released. A page that showed another revision of
   * the letter is told so, whatever the letter's state is now. The write
   * checks the revision once more, for a change in between.
   */
  function clickedRevision(
    request: FastifyRequest,
    reply: FastifyReply,
    id: number,
  ): number | undefined {
    if (!carriesFields(request.body, ['revision'])) {
      void sendOutdatedPage(reply)
      return undefined
    }
    const body = analysisClickSchema.safeParse(request.body)
    if (!body.success) {
      void sendError(reply, 400, 'invalid-input')
      return undefined
    }
    const current = sqlite
      .prepare<[number], number>(
        `SELECT analysis_revision FROM ${activeDocument} d WHERE id = ?`,
      )
      .pluck()
      .get(id)
    if (current !== undefined && current !== body.data.revision) {
      // A click from a page that showed an older state of the letter (#293).
      void sendError(reply, 409, 'changed-letter')
      return undefined
    }
    return body.data.revision
  }

  app.post('/api/documents/:id/retry', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const revision = clickedRevision(request, reply, params.data.id)
    if (revision === undefined) return reply
    const result = retryDocument(
      database,
      params.data.id,
      revision,
      statusOptions,
    )
    if (result === 'not-found') return sendError(reply, 404, 'letter-not-found')
    if (result === 'changed') return sendError(reply, 409, 'changed-letter')
    if (result === 'running') return sendError(reply, 409, 'letter-processing')
    if (result === 'held') return sendError(reply, 409, 'held-for-pages')
    if (result === 'not-failed') return sendError(reply, 409, 'no-failure')
    // The worker checks whether the letter waits for its analysis; one queued
    // for text recognition again is not sent past a hold.
    wakeAnalysis(params.data.id)
    return detail(reply, params.data.id)
  })

  app.post('/api/documents/:id/reanalyze', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    if (
      !carriesFields(request.body, ['revision']) ||
      !carriesFields(request.body, ['settings'])
    )
      return sendOutdatedPage(reply)
    const click = reanalysisClickSchema.safeParse(request.body)
    if (!click.success) return sendError(reply, 400, 'invalid-input')
    // No settings write may separate the check from the release. Once
    // released, the worker still uses the household's choice at dispatch.
    const result = sqlite
      .transaction(() => {
        if (!analysis.matchesSettings(click.data.settings))
          return 'settings-changed'
        return reanalyzeDocument(
          database,
          params.data.id,
          click.data.revision,
          statusOptions,
        )
      })
      .immediate()
    if (result === 'settings-changed')
      return sendError(reply, 409, 'analysis-settings-changed')
    if (result === 'not-found') return sendError(reply, 404, 'letter-not-found')
    if (result === 'changed') return sendError(reply, 409, 'changed-letter')
    if (result === 'private') return sendError(reply, 409, 'private-letter')
    if (result === 'no-key') return sendError(reply, 409, 'ai-key-missing')
    if (result === 'running') return sendError(reply, 409, 'letter-analyzing')
    if (result === 'ocr-failed') return sendError(reply, 409, 'ocr-failed')
    if (result === 'not-ready') return sendError(reply, 409, 'ocr-pending')
    if (result === 'filed')
      return sendError(reply, 409, 'filed-without-analysis')
    request.log.info({ documentId: params.data.id, state: result })
    wakeAnalysis(params.data.id)
    return detail(reply, params.data.id)
  })

  // "Analysieren" for several letters at once (#170), e.g. while automatic
  // analysis is off. Letters that do not qualify are left out.
  app.post('/api/documents/analyze', (request, reply) => {
    // A page from before the update names the letters without revision.
    if (
      !carriesFields(request.body, ['letters']) ||
      lettersWithoutRevision(request.body)
    )
      return sendOutdatedPage(reply)
    const body = analyzeDocumentsSchema.safeParse(request.body)
    if (!body.success) return sendError(reply, 400, 'invalid-input')
    const { queuedIds, skipped } = releaseSelectionForAnalysis(
      database.db,
      body.data.letters,
      now(),
    )
    if (queuedIds.length > 0) analysis.wake()
    return reply.send(
      analyzeDocumentsResultSchema.parse({
        queued: queuedIds.length,
        queuedIds,
        skipped,
      }),
    )
  })

  // "Analysieren" and "Jetzt analysieren" at one letter (#170).
  app.post('/api/documents/:id/analyze', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const revision = clickedRevision(request, reply, params.data.id)
    if (revision === undefined) return reply
    const [released] = releaseForAnalysis(
      database.db,
      [{ id: params.data.id, revision }],
      now(),
    )
    if (released === undefined) {
      const document = getDocument(database, params.data.id, statusOptions)
      if (!document) return sendError(reply, 404, 'letter-not-found')
      // It still waits: only the page showed an older state (#293).
      const waits =
        document.source === 'scan' &&
        document.ocrStatus === 'complete' &&
        document.analysisStatus === 'pending' &&
        document.analysisRevision !== revision
      return sendError(
        reply,
        409,
        waits ? 'changed-letter' : 'not-awaiting-analysis',
      )
    }
    wakeAnalysis(released)
    return detail(reply, released)
  })

  app.post('/api/documents/:id/process', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const { id } = params.data
    const revision = clickedRevision(request, reply, params.data.id)
    if (revision === undefined) return reply
    const result = releaseForProcessing(
      sqlite,
      id,
      request.account!.id,
      revision,
      now(),
    )
    if (result === 'not-found') return sendError(reply, 404, 'letter-not-found')
    if (result === 'changed') return sendError(reply, 409, 'changed-letter')
    if (result === 'not-held')
      return sendError(reply, 409, 'not-held-for-pages')
    wakeTextRecognition()
    return detail(reply, id)
  })

  // "Ohne Analyse ablegen" (#49): only for a letter whose analysis cannot
  // work with its PDF; nothing is sent, and "Rückgängig" restores the error.
  for (const [path, change, refusal] of [
    ['without-analysis', fileWithoutAnalysis, 'cannot-file-without-analysis'],
    [
      'without-analysis/undo',
      undoFileWithoutAnalysis,
      'not-filed-without-analysis',
    ],
  ] as const) {
    app.post(`/api/documents/:id/${path}`, (request, reply) => {
      const params = documentIdParamsSchema.safeParse(request.params)
      if (!params.success) return sendError(reply, 404, 'letter-not-found')
      const { id } = params.data
      if (!change(database.db, id)) {
        const document = getDocument(database, id, statusOptions)
        if (!document) return sendError(reply, 404, 'letter-not-found')
        const recognizing =
          document.filedWithoutAnalysis &&
          (document.ocrStatus === 'pending' || document.ocrStatus === 'running')
        return sendError(reply, 409, recognizing ? 'ocr-running' : refusal)
      }
      return detail(reply, id)
    })
  }

  // "Doch privat" (#170): the letter never goes to the AI from now on; a
  // request running for it is cancelled.
  app.post('/api/documents/:id/private', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const id = params.data.id
    const marked = markPrivate(database.db, id, now())
    if (!marked) {
      const document = getDocument(database, id, statusOptions)
      if (!document) return sendError(reply, 404, 'letter-not-found')
      // Already private: nothing to do.
      if (document.source !== 'privat')
        return sendError(reply, 409, 'cannot-mark-private')
    }
    analysis.withdraw([id])
    return detail(reply, id)
  })

  app.get('/api/documents/:id/pdf', async (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const paths = documentPdfPath(sqlite, params.data.id)
    if (paths === undefined) return sendError(reply, 404, 'letter-not-found')
    return sendFile(
      reply,
      config.archiveDir,
      paths,
      'application/pdf',
      `brief-${params.data.id}.pdf`,
    )
  })

  app.get('/api/documents/:id/pages/:page', async (request, reply) => {
    const params = documentPageParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const document = documentPages(sqlite, params.data.id)
    if (!document?.pageCount || params.data.page > document.pageCount)
      return sendError(reply, 404, 'file-unavailable')
    return sendFile(
      reply,
      config.archiveDir,
      [pageImagePath(document.originalPath, params.data.page)],
      'image/jpeg',
      `brief-${params.data.id}-seite-${params.data.page}.jpg`,
    )
  })

  // A larger image of one page for zooming (#146). Without a PDF to render
  // from, or if rendering fails, the small page image is served instead.
  app.get('/api/documents/:id/pages/:page/large', async (request, reply) => {
    const params = documentPageParamsSchema.safeParse(request.params)
    if (!params.success || !largePages)
      return sendError(reply, 404, 'letter-not-found')
    const { id, page } = params.data
    const result = await largePages.get(id, page)
    const fileName = `brief-${id}-seite-${page}-gross.jpg`
    if (result.kind === 'not-found')
      return sendError(reply, 404, 'file-unavailable')
    if (result.kind === 'busy') return sendError(reply, 503, 'page-render-busy')
    if (result.kind === 'fallback')
      return sendFile(
        reply,
        config.archiveDir,
        [pageImagePath(result.originalPath, page)],
        'image/jpeg',
        fileName,
      )
    const headers = {
      'Content-Type': 'image/jpeg',
      'Content-Disposition': `inline; filename="${fileName}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    }
    if (result.kind === 'image') return reply.headers(headers).send(result.data)
    return reply
      .headers(headers)
      .header('Content-Length', result.size)
      .send(result.stream)
  })

  // The recognized text, one entry per page (#146). pdftotext ends every
  // page with a form feed. Sent as JSON; the page shows it as plain text.
  app.get('/api/documents/:id/text', (request, reply) => {
    const params = documentIdParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 404, 'letter-not-found')
    const text = documentText(sqlite, params.data.id)
    if (text === undefined) return sendError(reply, 404, 'letter-not-found')
    return documentTextSchema.parse({ pages: textPages(text) })
  })

  const scanFolders: Record<Intake, string | undefined> = {
    scan: config.scanDir,
    privat: config.scanPrivateDir,
    altbestand: config.scanLegacyDir,
  }
  /**
   * The scan folder of an upload, and the folders it must never be: the
   * same folders the scanner keeps apart.
   */
  function uploadFolders(intake: Intake) {
    const directory = scanFolders[intake]
    if (directory === undefined) return undefined
    return {
      directory,
      others: [
        ...intakes
          .filter((other) => other !== intake)
          .map((other) => scanFolders[other])
          .filter((other) => other !== undefined),
        config.archiveDir,
        config.dataDir,
      ],
    }
  }
  // Partial files of uploads a crash or restart interrupted.
  app.addHook('onReady', async () => {
    for (const directory of Object.values(scanFolders))
      if (directory !== undefined) await removeStaleUploads(directory)
  })
  // The PDF body is streamed into the scan folder instead of being buffered.
  // Registered in its own scope, so only this route accepts raw PDF bodies.
  app.register(async (uploads) => {
    uploads.addContentTypeParser('application/pdf', (_request, payload, done) =>
      done(null, payload),
    )
    uploads.post('/api/uploads', async (request, reply) => {
      if (!request.headers['content-type']?.startsWith('application/pdf'))
        return sendError(reply, 415, 'not-pdf')
      const declared = Number(request.headers['content-length'])
      if (declared > maxUploadBytes)
        return sendError(reply, 413, 'pdf-too-large', pdfSizeLimit)
      const intake = uploadIntake(request.query)
      if (!intake) return sendError(reply, 400, 'invalid-input')
      const folders = uploadFolders(intake)
      if (!folders)
        return sendError(
          reply.header('Connection', 'close'),
          409,
          'legacy-folder-missing',
        )
      if (!(await hasRoom(folders.directory)))
        return sendError(
          reply.header('Connection', 'close'),
          507,
          'storage-full',
        )
      const rawName = request.headers['x-file-name']
      const body = request.body as Readable | undefined
      if (typeof body?.pipe !== 'function')
        return sendError(reply, 415, 'empty-pdf')
      try {
        const fileName = await receiveUpload(
          body,
          folders.directory,
          typeof rawName === 'string' ? rawName : undefined,
          maxUploadBytes,
          folders.others,
        )
        request.log.info({ state: 'uploaded', intake })
        return reply
          .code(202)
          .send(uploadResponseSchema.parse({ fileName, ...arrivalOf(intake) }))
      } catch (error) {
        if (error instanceof UploadError) {
          const { status, code, params } = uploadRefusal(error, 'pdf')
          // The rest of the body is not read; the connection ends after
          // the answer instead of waiting for it.
          return sendError(reply.header('Connection', 'close'), status, code, {
            params,
          })
        }
        throw error
      }
    })
  })

  // Photos of one letter (#26), bundled by the browser in page order. They
  // take the same way as a PDF: into the scan folder, then like a scan.
  app.register(async (photos) => {
    photos.addContentTypeParser(
      'application/x-tar',
      (_request, payload, done) => done(null, payload),
    )
    photos.post('/api/uploads/fotos', async (request, reply) => {
      const type = request.headers['content-type']?.split(';')[0]?.trim()
      if (type?.toLowerCase() !== 'application/x-tar')
        return sendError(reply, 415, 'incomplete-photos')
      if (Number(request.headers['content-length']) > maxPhotoUploadBytes)
        return sendError(reply, 413, 'photos-too-large', photosSizeLimit)
      const intake = uploadIntake(request.query)
      if (!intake) return sendError(reply, 400, 'invalid-input')
      const folders = uploadFolders(intake)
      if (!folders)
        return sendError(
          reply.header('Connection', 'close'),
          409,
          'legacy-folder-missing',
        )
      if (!(await hasRoom(folders.directory)))
        return sendError(
          reply.header('Connection', 'close'),
          507,
          'storage-full',
        )
      const body = request.body as Readable | undefined
      if (typeof body?.pipe !== 'function')
        return sendError(reply, 415, 'no-photos')
      const rawName = request.headers['x-file-name']
      try {
        const fileName = await receiveUpload(
          body,
          folders.directory,
          typeof rawName === 'string' ? rawName : undefined,
          maxPhotoUploadBytes,
          folders.others,
          'photos',
        )
        request.log.info({ state: 'uploaded', intake, kind: 'photos' })
        return reply
          .code(202)
          .send(uploadResponseSchema.parse({ fileName, ...arrivalOf(intake) }))
      } catch (error) {
        if (!(error instanceof UploadError)) throw error
        const { status, code, params } = uploadRefusal(error, 'photos')
        return sendError(reply.header('Connection', 'close'), status, code, {
          params,
        })
      }
    })
  })
}
