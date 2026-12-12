import i18n from 'i18next'
import {
  accountHeader,
  analysisClickSchema,
  analyzeDocumentsResultSchema,
  analyzeDocumentsSchema,
  caseChoicesResponseSchema,
  documentDetailSchema,
  documentLegacyUpdateSchema,
  documentListResponseSchema,
  documentSelectionResponseSchema,
  documentPageSize,
  documentPageSizes,
  documentTextSchema,
  filterOptionsSchema,
  tagAssignmentSchema,
  uploadResponseSchema,
  type CaseAssignment,
  type DocumentDetail,
  type DocumentListItem,
  type DocumentListResponse,
  type DocumentSelectionResponse,
  type DocumentStatus,
  type DocumentType,
  type DocumentUpdate,
  type Intake,
} from '@postfuchs/shared'
import {
  keepPreviousData,
  queryOptions,
  type QueryClient,
} from '@tanstack/react-query'
import type { z } from 'zod'
import {
  apiFetch,
  ApiError,
  noteUnauthorized,
  pageIsCurrent,
  parseResponse,
  sessionForRetry,
  withBuild,
  sessionForWrite,
  sessionKey,
} from '@/lib/api'
import { buildHeader, updateWatch } from '@/lib/app-update'
import { dayOf } from '@/lib/calendar'
import { fetchDetail } from '@/lib/detail-query'
import { formatLocale } from '@/lib/i18n'
import { sendWhenOnline } from '@/lib/offline-write'
import { serverErrorText } from '@/lib/server-texts'
import german from '@/locales/de/letter.json'

const documentStatusKeys = {
  'zu-viele-seiten': 'tooManyPages',
  'in-arbeit': 'processing',
  'wartet-auf-schluessel': 'missingKey',
  'analyse-angehalten': 'analysisOnHold',
  wartet: 'waiting',
  'nicht-analysiert': 'notAnalysed',
  fehler: 'failed',
  fertig: 'ready',
} as const satisfies Record<DocumentStatus, keyof typeof german.documentStatus>

// The archive builds its filter options before i18n is started.
export const statusLabels = Object.fromEntries(
  Object.entries(documentStatusKeys).map(([status, key]) => [
    status,
    german.documentStatus[key],
  ]),
) as Record<DocumentStatus, string>

export function documentStatusLabel(status: DocumentStatus) {
  return i18n.t(`letter:documentStatus.${documentStatusKeys[status]}`)
}

const documentTypeKeys = {
  rechnung: 'invoice',
  mahnung: 'reminder',
  bescheid: 'officialNotice',
  vertrag: 'contract',
  info: 'information',
  werbung: 'advertising',
  sonstiges: 'other',
} as const satisfies Record<DocumentType, string>

export function documentTypeLabel(type: DocumentType) {
  return i18n.t(`letter:documentType.${documentTypeKeys[type]}`)
}

/** Filter names as they appear in the page address. */
export const filterKeys = [
  'q',
  'absender',
  'typ',
  'schlagwort',
  'ordner',
  'jahr',
  'status',
  'quelle',
  'altbestand',
  'vorgang',
  'aufgabe',
] as const

export function listParams(search: URLSearchParams) {
  const params = new URLSearchParams()
  for (const key of filterKeys) {
    const value = search.get(key)?.trim()
    if (value) params.set(key, value)
  }
  if (params.get('ordner') === 'alle' || params.has('q'))
    params.delete('ordner')
  if (params.has('q')) params.delete('jahr')
  return params
}

export const documentsKey = ['documents'] as const

/**
 * The history of letters, cases and payments (#87, lib/notes.ts). Its
 * notes follow a letter into another case, so changing a letter reloads it.
 */
export const historyKey = ['history'] as const

export function caseChoicesQuery(client: QueryClient) {
  return queryOptions({
    queryKey: [...documentsKey, 'case-choices'],
    staleTime: 0,
    queryFn: async ({ signal }) =>
      parseResponse(
        caseChoicesResponseSchema,
        await apiFetch(client, '/api/documents/case-choices', { signal }),
      ),
  })
}

export type FilingPageSize = DocumentListResponse['pageSize']

const filingPageSizeKey = 'postfuchs.ablage.groesse'

export function parseFilingPageSize(value: string | null) {
  return documentPageSizes.find((size) => String(size) === value)
}

export function readFilingPageSize(): FilingPageSize {
  try {
    return (
      parseFilingPageSize(localStorage.getItem(filingPageSizeKey)) ??
      documentPageSize
    )
  } catch {
    return documentPageSize
  }
}

export function rememberFilingPageSize(size: FilingPageSize) {
  try {
    localStorage.setItem(filingPageSizeKey, String(size))
  } catch {
    // The address still works when storage is disabled.
  }
}

export function listRefreshInterval(
  refresh: DocumentListResponse['refresh'] | undefined,
) {
  if (refresh === 'soon') return 5000
  if (refresh === 'later') return 60_000
  return false
}

export function documentListOptions(
  client: QueryClient,
  filters: string,
  page: number,
  pageSize: FilingPageSize,
) {
  return queryOptions<DocumentListResponse>({
    queryKey: [...documentsKey, 'list', filters, page, pageSize],
    placeholderData: keepPreviousData,
    refetchInterval: (query) => listRefreshInterval(query.state.data?.refresh),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams(filters)
      params.set('seite', String(page))
      params.set('groesse', String(pageSize))
      return parseResponse(
        documentListResponseSchema,
        await apiFetch(client, `/api/documents?${params}`, {
          signal,
        }),
      )
    },
  })
}

/**
 * The letters in the basket of the filing (#291). `onGone` gets the numbers
 * this very request asked for and the answer left out: letters in the trash
 * or deleted. Numbers added meanwhile are never among them.
 */
export function basketOptions(
  client: QueryClient,
  ids: number[],
  onGone?: (ids: number[], known: DocumentListItem[]) => void,
) {
  return queryOptions({
    queryKey: [...documentsKey, 'selection', ids.join(',')] as const,
    enabled: ids.length > 0,
    placeholderData: keepPreviousData,
    queryFn: async ({ queryKey: [, , requested], signal }) => {
      const result = parseResponse(
        documentSelectionResponseSchema,
        await apiFetch(client, `/api/documents/selection?ids=${requested}`, {
          signal,
        }),
      )
      const found = new Set(result.items.map(({ id }) => id))
      const gone = requested
        .split(',')
        .map(Number)
        .filter((id) => !found.has(id))
      if (gone.length > 0) {
        // What the basket showed of them before, to name them.
        const shown = new Map(
          client
            .getQueriesData<DocumentSelectionResponse>({
              queryKey: [...documentsKey, 'selection'],
            })
            .flatMap(([, data]) => data?.items ?? [])
            .map((item) => [item.id, item]),
        )
        onGone?.(
          gone,
          gone.flatMap((id) => shown.get(id) ?? []),
        )
      }
      return result
    },
  })
}

export function filterOptionsQuery(client: QueryClient) {
  return queryOptions({
    queryKey: [...documentsKey, 'filters'],
    queryFn: async ({ signal }) =>
      parseResponse(
        filterOptionsSchema,
        await apiFetch(client, '/api/documents/filters', { signal }),
      ),
  })
}

export function documentTextQuery(
  client: QueryClient,
  id: number,
  ocrStatus: DocumentDetail['ocrStatus'],
) {
  return queryOptions({
    queryKey: [...documentsKey, 'text', id, ocrStatus],
    queryFn: async ({ signal }) =>
      parseResponse(
        documentTextSchema,
        await apiFetch(client, `/api/documents/${id}/text`, { signal }),
      ),
  })
}

export function documentQuery(client: QueryClient, id: number) {
  return queryOptions({
    queryKey: [...documentsKey, 'detail', id],
    queryFn: async ({ queryKey, signal }) => {
      const detail = await fetchDetail(
        client,
        queryKey,
        signal,
        `/api/documents/${id}`,
        documentDetailSchema,
      )
      if (
        detail.status !== 'zu-viele-seiten' &&
        client.getQueryData<DocumentDetail>(queryKey)?.status ===
          'zu-viele-seiten'
      ) {
        void client.invalidateQueries({
          queryKey: [...historyKey, { documentId: id }],
          exact: true,
        })
      }
      return detail
    },
    // A letter that is gone or in the trash (#81) stays so: say it at once
    // instead of asking three more times.
    retry: (failures, error) =>
      !(error instanceof ApiError && error.status === 404) && failures < 3,
    // Letters in progress update themselves until they are done.
    refetchInterval: (query) =>
      query.state.data?.status === 'in-arbeit' ||
      query.state.data?.status === 'wartet'
        ? 5000
        : // Someone may release the letter or set the key meanwhile.
          query.state.data?.status === 'zu-viele-seiten' ||
            query.state.data?.status === 'wartet-auf-schluessel' ||
            query.state.data?.status === 'analyse-angehalten' ||
            query.state.data?.status === 'nicht-analysiert'
          ? 15_000
          : false,
  })
}

type LetterWriteCount = { started: number; open: number }
const letterWrites = new WeakMap<QueryClient, Map<number, LetterWriteCount>>()

/**
 * Sends a write whose answer is the whole letter. If another write for the
 * same letter ran at the same time, the answer may show the letter as it was
 * before the other write: then the letter is read again instead of storing
 * the answer.
 */
export async function writeDocumentDetail(
  client: QueryClient,
  id: number,
  send: () => Promise<DocumentDetail>,
): Promise<DocumentDetail> {
  let counts = letterWrites.get(client)
  if (!counts) {
    counts = new Map()
    letterWrites.set(client, counts)
  }
  const count = counts.get(id) ?? { started: 0, open: 0 }
  counts.set(id, count)
  const overlappedAtStart = count.open > 0
  const started = ++count.started
  count.open += 1
  try {
    const detail = await send()
    const queryKey = [...documentsKey, 'detail', id]
    // A reload that started before this change would bring back the old state.
    await client.cancelQueries({ queryKey, exact: true })
    if (overlappedAtStart || count.started !== started)
      void client.invalidateQueries({ queryKey, exact: true })
    else client.setQueryData(queryKey, detail)
    return detail
  } finally {
    count.open -= 1
  }
}

async function changeDocument(
  client: QueryClient,
  id: number,
  path: string,
  method: 'PATCH' | 'POST' | 'PUT' | 'DELETE',
  body?: unknown,
): Promise<DocumentDetail> {
  const detail = await writeDocumentDetail(client, id, async () =>
    parseResponse(
      documentDetailSchema,
      await apiFetch(client, path, { method, body }),
    ),
  )
  // List, filters and the case's other letters may all show the change.
  void client.invalidateQueries({
    queryKey: documentsKey,
    predicate: (query) =>
      !(query.queryKey[1] === 'detail' && query.queryKey[2] === detail.id),
  })
  void client.invalidateQueries({ queryKey: historyKey })
  void client.invalidateQueries({ queryKey: ['senders'] })
  // A letter's sender and date decide which bank account warns (#19): cached
  // payments not on screen are dropped, so none shows a GiroCode without its
  // new warning. (The key of lib/payments.ts, which imports this module.)
  client.removeQueries({ queryKey: ['payments'], type: 'inactive' })
  void client.invalidateQueries({ queryKey: ['payments'] })
  return detail
}

export const documentActions = {
  update: (client: QueryClient, id: number, update: DocumentUpdate) =>
    changeDocument(client, id, `/api/documents/${id}`, 'PATCH', update),
  addTag: (client: QueryClient, id: number, tag: number | string) =>
    changeDocument(
      client,
      id,
      `/api/documents/${id}/tags`,
      'POST',
      tagAssignmentSchema.parse(
        typeof tag === 'number' ? { tagId: tag } : { newName: tag },
      ),
    ),
  removeTag: (client: QueryClient, id: number, tagId: number) =>
    changeDocument(client, id, `/api/documents/${id}/tags/${tagId}`, 'DELETE'),
  assignCase: (client: QueryClient, id: number, assignment: CaseAssignment) =>
    changeDocument(client, id, `/api/documents/${id}/case`, 'PUT', assignment),
  retry: (client: QueryClient, id: number, revision: number) =>
    changeDocument(
      client,
      id,
      `/api/documents/${id}/retry`,
      'POST',
      analysisClickSchema.parse({ revision }),
    ),
  fileWithoutAnalysis: (client: QueryClient, id: number) =>
    changeDocument(client, id, `/api/documents/${id}/without-analysis`, 'POST'),
  undoFileWithoutAnalysis: (client: QueryClient, id: number) =>
    changeDocument(
      client,
      id,
      `/api/documents/${id}/without-analysis/undo`,
      'POST',
    ),
  reanalyze: (client: QueryClient, id: number, revision: number) =>
    changeDocument(
      client,
      id,
      `/api/documents/${id}/reanalyze`,
      'POST',
      analysisClickSchema.parse({ revision }),
    ),
  analyze: (client: QueryClient, id: number, revision: number) =>
    changeDocument(
      client,
      id,
      `/api/documents/${id}/analyze`,
      'POST',
      analysisClickSchema.parse({ revision }),
    ),
  process: (client: QueryClient, id: number, revision: number) =>
    changeDocument(
      client,
      id,
      `/api/documents/${id}/process`,
      'POST',
      analysisClickSchema.parse({ revision }),
    ),
  markPrivate: (client: QueryClient, id: number) =>
    changeDocument(client, id, `/api/documents/${id}/private`, 'POST'),
}

/**
 * Requests that approve an analysis (#289, #291): "Analysieren" for several
 * letters under this key, for one letter under [...key, id]. The basket in
 * the filing stays as it is until they answer, also after the page that
 * started them was left. Trash does not wait for them (#293).
 */
export const analysisRequestKey = [...documentsKey, 'analyze'] as const

const analysisLettersSchema = analyzeDocumentsSchema.shape.letters
export type AnalysisLetters = z.infer<typeof analysisLettersSchema>

export function analysisRequestIds(variables: unknown) {
  const letters = analysisLettersSchema.safeParse(variables)
  return letters.success ? letters.data.map(({ id }) => id) : null
}

export async function analyzeDocuments(
  client: QueryClient,
  letters: AnalysisLetters,
) {
  // No time limit of our own: giving up could not take back a request the
  // server already has, and only the answer tells which letters it released.
  return parseResponse(
    analyzeDocumentsResultSchema,
    await apiFetch(client, '/api/documents/analyze', {
      method: 'POST',
      body: analyzeDocumentsSchema.parse({ letters }),
    }),
  )
}

export function setDocumentLegacy(
  client: QueryClient,
  id: number,
  legacy: boolean,
) {
  return changeDocument(
    client,
    id,
    `/api/documents/${id}/legacy`,
    'PUT',
    documentLegacyUpdateSchema.parse({ legacy }),
  )
}

export class AccountChangedError extends ApiError {
  constructor() {
    super(409, i18n.t('letter:documents.accountChanged'))
  }
}

export const uploadKey = ['upload'] as const

/**
 * Sends a PDF to the server, which puts it into the scan folder. apiFetch
 * only sends JSON, so the raw upload repeats its CSRF handling here.
 * `accountId` is the account that chose the files: an upload never goes out
 * under another account, even if the session changed meanwhile.
 */
export function uploadPdf(
  client: QueryClient,
  file: File,
  intake: Intake,
  accountId: number | null,
) {
  return sendUpload(client, accountId, {
    path: '/api/uploads',
    intake,
    contentType: 'application/pdf',
    name: file.name,
    body: file,
  })
}

/** Sends the photos of one letter, bundled in page order (#26). */
export function uploadPhotos(
  client: QueryClient,
  bundle: Uint8Array<ArrayBuffer>,
  name: string,
  intake: Intake,
  accountId: number | null,
) {
  return sendUpload(client, accountId, {
    path: '/api/uploads/fotos',
    intake,
    contentType: 'application/x-tar',
    name,
    body: bundle,
  })
}

async function sendUpload(
  client: QueryClient,
  accountId: number | null,
  upload: {
    path: string
    intake: Intake
    contentType: string
    name: string
    body: Blob | Uint8Array<ArrayBuffer>
  },
) {
  const path =
    upload.intake === 'scan' ? upload.path : `${upload.path}?${upload.intake}=1`
  const send = (csrfToken?: string) => {
    if (!pageIsCurrent(client)) throw new AccountChangedError()
    // Checked right before it goes out, like apiFetch: the upload may have
    // waited for the session, and nothing is sent after the connection dropped.
    return sendWhenOnline(() =>
      fetch(path, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          // The server refuses the upload if the cookie belongs to another account.
          ...(accountId === null ? {} : { [accountHeader]: String(accountId) }),
          'Content-Type': upload.contentType,
          'x-file-name': encodeURIComponent(upload.name),
          ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
        },
        body: upload.body,
        cache: 'no-store',
      }),
    )
  }
  // Waits for a session reload in flight, like apiFetch (#53).
  const before = await sessionForWrite(client)
  if ((before?.account?.id ?? null) !== accountId)
    throw new AccountChangedError()
  let response = await send(before?.csrfToken)
  // CSRF tokens belong to one sign-in; like apiFetch, retry once with the
  // current token, but only after the server's own CSRF rejection, and never
  // as another account. Without a session in time, the rejection stands.
  let sentWith = before
  const retryWith = await sessionForRetry(client, response)
  if (retryWith) {
    if ((retryWith.account?.id ?? null) !== accountId)
      throw new AccountChangedError()
    sentWith = retryWith
    response = await send(retryWith.csrfToken)
  }
  const build = response.headers.get(buildHeader)
  updateWatch.noteServerBuild(build)
  const body = withBuild(await response.json().catch(() => undefined), build)
  if (!pageIsCurrent(client)) throw new AccountChangedError()
  if (!response.ok) {
    // Like apiFetch: a 401 ends the page whose session it rejected (#209).
    if (response.status === 401) noteUnauthorized(client, sentWith)
    else if (response.status === 403)
      void client.invalidateQueries({ queryKey: sessionKey, exact: true })
    const message =
      serverErrorText(body) ?? i18n.t('letter:documents.uploadFailed')
    throw new ApiError(response.status, message)
  }
  // 202 confirms that the server took the upload. An answer this page cannot
  // read (#102) must not report it as failed then, or it would be uploaded a
  // second time. Any other success (e.g. a proxy's sign-in page after a
  // redirect) proves nothing and stays an error.
  try {
    return parseResponse(uploadResponseSchema, body)
  } catch (error) {
    if (response.status === 202) return undefined
    throw error
  }
}

const dateFormats = new Map<string, Intl.DateTimeFormat>()

/** A letter date (YYYY-MM-DD) as written on the letter. */
export function formatDate(value: string | null) {
  if (!value) return null
  const [year, month, day] = value.slice(0, 10).split('-')
  const instant = new Date(`${year}-${month}-${day}T00:00:00Z`)
  if (
    instant.getUTCFullYear() !== Number(year) ||
    instant.getUTCMonth() + 1 !== Number(month) ||
    instant.getUTCDate() !== Number(day)
  ) {
    return `${day}.${month}.${year}`
  }
  const locale = formatLocale()
  let formatter = dateFormats.get(locale)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'UTC',
    })
    dateFormats.set(locale, formatter)
  }
  return formatter.format(instant)
}

/**
 * A point in time stored in UTC ("YYYY-MM-DD HH:MM:SS", e.g. the arrival of a
 * scan), shown as the day the server counts it on (lib/calendar.ts).
 */
export function formatReceived(value: string) {
  // Stored without a zone means UTC; an ISO value may carry its own.
  const timestamp = value.replace(' ', 'T')
  const withTimezone = /(?:Z|[+-]\d{2}:\d{2})$/iu.test(timestamp)
  const date = new Date(withTimezone ? timestamp : `${timestamp}Z`)
  return Number.isNaN(date.getTime())
    ? formatDate(value)
    : formatDate(dayOf(date))
}

const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

/** The short weekday of a letter date (YYYY-MM-DD), e.g. "Mo.". */
export function formatWeekday(value: string) {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number)
  // Browsers abbreviate differently ("Mo" or "Mo."), so the names are fixed.
  const date = new Date(Date.UTC(year ?? NaN, (month ?? NaN) - 1, day ?? NaN))
  const weekday = weekdays[date.getUTCDay()]
  return weekday ? i18n.t(`letter:weekday.${weekday}`) : null
}

/** A short name for a letter, used in headings and menu labels. */
export function letterTitle(letter: {
  sender: { name: string } | null
  docType: DocumentType | null
  originalFileName: string
}) {
  const type = letter.docType ? documentTypeLabel(letter.docType) : null
  if (letter.sender && type)
    return i18n.t('letter:documents.typeFromSender', {
      type,
      name: letter.sender.name,
    })
  return letter.sender?.name ?? type ?? letter.originalFileName
}

const currencyFormats = new Map<string, Intl.NumberFormat>()

export function formatLetterAmount(amountCents: number, currency: string) {
  const locale = formatLocale()
  const key = `${locale}:${currency}`
  let format = currencyFormats.get(key)
  if (!format) {
    try {
      format = new Intl.NumberFormat(locale, { style: 'currency', currency })
      currencyFormats.set(key, format)
    } catch {
      return `${(amountCents / 100).toLocaleString(locale, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })} ${currency}`
    }
  }
  return format.format(amountCents / 100)
}
