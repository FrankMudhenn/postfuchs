import {
  analyzeSkipReasons,
  documentListQuerySchema,
  documentTypes,
  documentStatuses,
  intakeSchema,
  maxTrashBatch,
  maxUploadBytes,
  senderIdParamsSchema,
  type AnalyzeDocumentsResult,
  type AnalyzeSkipReason,
  type DocumentListItem,
  type FilterOptions,
  type Folder,
  type Intake,
  type SessionResponse,
} from '@postfuchs/shared'
import {
  focusManager,
  onlineManager,
  useIsMutating,
  useMutationState,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import i18n from 'i18next'
import { CameraIcon, ChevronDownIcon, UploadIcon, XIcon } from 'lucide-react'
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
} from 'react'
import { Trans, useTranslation } from 'react-i18next'
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router'
import noLetters from '@/assets/no-letters.webp'
import noResults from '@/assets/no-results.webp'
import {
  FilingResult,
  FolderLabel,
  useFileLetter,
  type FilingFeedback,
} from '@/components/file-letter-dialog'
import { FolderDialog } from '@/components/folder-dialog'
import { FilingBasket } from '@/components/filing-basket'
import { FilingPager } from '@/components/filing-pager'
import { HistoryPanel } from '@/components/history-panel'
import { FormError } from '@/components/auth-form'
import { LetterCheckbox } from '@/components/letter-selection'
import {
  LetterAssignmentDialog,
  type LetterAssignmentTarget,
} from '@/components/letter-assignment-dialog'
import { TrashDialog, TrashMoveNotice } from '@/components/trash-dialog'
import {
  photoPages,
  PhotoUploadDialog,
  type PhotoSelection,
} from '@/components/photo-upload'
import { Shelf } from '@/components/shelf'
import { Badge } from '@/components/ui/badge'
import { LetterStateBadge } from '@/components/ui/letter-state-badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import {
  searchChoiceLimit,
  SearchCombobox,
  type SearchChoice,
} from '@/components/ui/search-combobox'
import { ApiError, errorMessage, sessionKey } from '@/lib/api'
import { useFilingBasket } from '@/lib/basket'
import {
  allLettersTitle,
  defaultFilingSearch,
  dragType,
  folderActions,
  shelfQuery,
  unfiledTitle,
} from '@/lib/folders'
import { updateWatch } from '@/lib/app-update'
import { formatLocale } from '@/lib/i18n'
import { ingestionKey, ingestionOptions } from '@/lib/ingestion'
import { sendWhenOnline } from '@/lib/offline-write'
import {
  analyzeDocuments,
  analysisRequestIds,
  analysisRequestKey,
  basketOptions,
  documentsKey,
  documentListOptions,
  documentTypeLabel,
  filterKeys,
  filterOptionsQuery,
  formatDate,
  formatReceived,
  letterTitle,
  listParams,
  listRefreshInterval,
  parseFilingPageSize,
  readFilingPageSize,
  rememberFilingPageSize,
  documentStatusLabel,
  uploadKey,
  uploadPdf,
  AccountChangedError,
  type AnalysisLetters,
  type FilingPageSize,
} from '@/lib/documents'
import { droppedKind } from '@/lib/photos'
import { watchTrash, type TrashMove } from '@/lib/trash'
import { fromFiling, returningLetter } from '@/lib/return-path'
import { senderQuery, useSenderList } from '@/lib/senders'
import { useWideScreen } from '@/lib/use-wide-screen'

const pdfUploadKey = [...uploadKey, 'pdf'] as const

function withPage(search: URLSearchParams, page: number) {
  const next = new URLSearchParams(search)
  if (page > 1) next.set('seite', String(page))
  else next.delete('seite')
  // Keep the all-letters view when removing its only parameter.
  if (next.size === 0) next.set('ordner', 'alle')
  return next
}

const analysisSkipKeys = {
  gone: 'gone',
  private: 'private',
  'too-many-pages': 'tooManyPages',
  unreadable: 'unreadable',
  reading: 'reading',
  'already-queued': 'alreadyQueued',
  running: 'running',
  done: 'done',
  failed: 'failed',
  'not-waiting': 'notWaiting',
  changed: 'changed',
} as const satisfies Record<AnalyzeSkipReason, string>

/** At most five titles, the rest counted; unknown titles are counted too. */
function namedLetters(
  ids: readonly number[],
  items: ReadonlyMap<number, DocumentListItem> | undefined,
) {
  const titles = ids
    .flatMap((id) => {
      const item = items?.get(id)
      return item ? [letterTitle(item)] : []
    })
    .slice(0, 5)
  const rest = ids.length - titles.length
  if (titles.length === 0)
    return i18n.t('filing:analysis.unnamedLetters', {
      count: rest,
      locale: formatLocale(),
    })
  const names = titles.join(', ')
  return rest > 0
    ? i18n.t('filing:analysis.andMore', { names, rest, locale: formatLocale() })
    : names
}

function analysisNotice(
  { queued, skipped }: AnalyzeDocumentsResult,
  items: ReadonlyMap<number, DocumentListItem> | undefined,
) {
  const started =
    queued === 0
      ? i18n.t('filing:analysis.none')
      : i18n.t('filing:analysis.queued', {
          count: queued,
          locale: formatLocale(),
        })
  const reasons = analyzeSkipReasons.flatMap((reason) => {
    const letters = skipped.filter((letter) => letter.reason === reason)
    if (letters.length === 0) return []
    const named = namedLetters(
      letters.map(({ id }) => id),
      items,
    )
    return i18n.t('filing:analysis.skipped', {
      letters: named,
      reason: i18n.t(`filing:analysis.reasons.${analysisSkipKeys[reason]}`),
    })
  })
  return [started, ...reasons].join(' ')
}

function trashDetail(ids: readonly number[], pageIds: readonly number[]) {
  const shown = new Set(pageIds)
  const elsewhere = ids.filter((id) => !shown.has(id)).length
  if (elsewhere === 0) return undefined
  if (elsewhere === ids.length)
    return i18n.t('filing:basket.noneOnCurrentPage', { count: ids.length })
  return i18n.t('filing:basket.elsewhereOnCurrentPage', {
    count: elsewhere,
    locale: formatLocale(),
  })
}

/**
 * The message of an analysis whose answer came after its page was left
 * (#291): the filing shown next takes it over, once. One per query client,
 * so it ends with the page's account.
 */
type LateNotice = {
  text: string
  // The visit of the filing that showed it; later visits do not show it.
  shownBy: object | null
  listeners: Set<() => void>
}
const lateNotices = new WeakMap<QueryClient, LateNotice>()

function lateNoticeOf(client: QueryClient) {
  let late = lateNotices.get(client)
  if (!late) {
    late = { text: '', shownBy: null, listeners: new Set() }
    lateNotices.set(client, late)
  }
  return late
}

function setLateNotice(client: QueryClient, text: string) {
  const late = lateNoticeOf(client)
  if (late.text === text && late.shownBy === null) return
  late.text = text
  late.shownBy = null
  for (const listener of late.listeners) listener()
}

export function FilingPage() {
  const { t } = useTranslation(['filing', 'common', 'inbox', 'letter'])
  const client = useQueryClient()
  const [urlSearch, setSearch] = useSearchParams()
  // Keep the list mounted when the navigation link opens the default tray.
  const normalizingAddress = urlSearch.size === 0
  const search = normalizingAddress ? defaultFilingSearch() : urlSearch
  const location = useLocation()
  const navigate = useNavigate()
  const incoming = location.state as {
    trashMove?: TrashMove
    dissolved?: Folder
    pageCorrectionFrom?: string
  } | null
  const [lastMove, setLastMove] = useState<TrashMove | null>(
    incoming?.trashMove ?? null,
  )
  const [dissolvedFolder, setDissolvedFolder] = useState<Folder | null>(
    incoming?.dissolved ?? null,
  )
  const [restoredFolder, setRestoredFolder] = useState('')
  const [trashOpen, setTrashOpen] = useState(false)
  useEffect(() => {
    if (!normalizingAddress && (incoming?.trashMove || incoming?.dissolved))
      void navigate(
        {
          pathname: location.pathname,
          search: location.search,
          hash: location.hash,
        },
        { replace: true },
      )
  }, [
    incoming,
    location.pathname,
    location.search,
    location.hash,
    navigate,
    normalizingAddress,
  ])
  const filters = listParams(search)
  const filterText = filters.toString()
  const searching = filters.has('q')
  const hasSearchOrFilters = [...filters.keys()].some(
    (key) => key !== 'ordner' && key !== 'jahr',
  )
  const folderId = search.get('ordner') || 'alle'
  const year = search.get('jahr') ?? ''
  const wide = useWideScreen()
  const page =
    documentListQuerySchema.shape.seite.safeParse(
      search.get('seite') ?? undefined,
    ).data ?? 1
  const [rememberedPageSize, setRememberedPageSize] =
    useState(readFilingPageSize)
  const pageSize =
    parseFilingPageSize(search.get('groesse')) ?? rememberedPageSize
  const scope = JSON.stringify([
    page,
    pageSize,
    ...filterKeys.map((key) => (key === 'ordner' ? folderId : search.get(key))),
  ])
  const list = useQuery(documentListOptions(client, filterText, page, pageSize))
  // Locked while the rows belong to another page: the previous page, or a
  // cached answer the server had moved to another page. A cached answer for
  // this very page is as current as a list between two refreshes.
  const pageLoading =
    list.isPlaceholderData ||
    (list.isFetching && list.data !== undefined && list.data.page !== page)
  const refresh = !pageLoading && listRefreshInterval(list.data?.refresh)
  const shelf = useQuery({
    ...shelfQuery(client),
    refetchInterval: refresh,
  })
  const previousRefresh = useRef<{ scope: string; interval: number | false }>(
    null,
  )
  const refreshShelf = shelf.refetch
  const { dataUpdatedAt: listUpdatedAt } = list
  const { dataUpdatedAt: shelfUpdatedAt } = shelf
  useEffect(() => {
    const previous = previousRefresh.current
    previousRefresh.current = { scope, interval: refresh }
    // The list can finish before the shelf's timer fires on the same cycle.
    // Pick up its final counts before slowing down or stopping the timer.
    if (
      previous?.scope === scope &&
      previous.interval &&
      (!refresh || refresh > previous.interval) &&
      shelfUpdatedAt < listUpdatedAt &&
      focusManager.isFocused() &&
      onlineManager.isOnline()
    )
      void refreshShelf({ cancelRefetch: false })
  }, [scope, refresh, refreshShelf, shelfUpdatedAt, listUpdatedAt])
  const folder = shelf.data?.folders.find(({ id }) => String(id) === folderId)
  const title =
    folderId === 'ohne'
      ? unfiledTitle()
      : folderId === 'alle'
        ? allLettersTitle()
        : (folder?.name ?? t('letter:folders.title'))
  const options = useQuery(filterOptionsQuery(client))
  const legacyFolder =
    useQuery(ingestionOptions(client)).data?.legacyFolder === true
  const [assignTarget, setAssignTarget] =
    useState<LetterAssignmentTarget | null>(null)
  const lettersHeading = useRef<HTMLHeadingElement>(null)
  const basketHeading = useRef<HTMLHeadingElement>(null)
  const pageBasketId = useId()
  const pagerNavigation = useRef<{
    search: string
    size?: FilingPageSize
    focusHeading: boolean
  } | null>(null)
  const searchText = search.toString()
  const [shownSearch, setShownSearch] = useState(searchText)
  // Links in the previous page still lead back to the page showing the letter.
  if (!pageLoading && shownSearch !== searchText) setShownSearch(searchText)
  useEffect(() => {
    const pending = pagerNavigation.current
    if (pending?.search !== searchText) return
    if (pending.size !== undefined) {
      rememberFilingPageSize(pending.size)
      setRememberedPageSize(pending.size)
      delete pending.size
    }
    if (pending.focusHeading && (pageLoading || !list.data)) return
    pagerNavigation.current = null
    if (pending.focusHeading) lettersHeading.current?.focus()
  }, [searchText, pageLoading, list.data])

  useEffect(() => {
    // A cached answer can be outdated: correct only with a fresh one.
    if (!list.data || pageLoading || list.isFetching) return
    const actualPage = list.data.page
    if (actualPage === page && (page !== 1 || !search.has('seite'))) return
    if (actualPage !== page) {
      const { queryKey } = documentListOptions(
        client,
        filterText,
        actualPage,
        pageSize,
      )
      client.setQueryData(queryKey, list.data)
    }
    // Like paging, a later page keeps its size in the address.
    const corrected = new URLSearchParams(search)
    if (actualPage > 1) corrected.set('groesse', String(pageSize))
    void navigate(
      {
        pathname: location.pathname,
        search: `?${withPage(corrected, actualPage)}`,
        hash: location.hash,
      },
      {
        replace: true,
        state: { ...incoming, pageCorrectionFrom: location.key },
      },
    )
  }, [
    client,
    filterText,
    incoming,
    list.data,
    list.isFetching,
    location,
    navigate,
    page,
    pageLoading,
    pageSize,
    search,
  ])

  function navigatePage(
    target: number,
    position: 'top' | 'bottom',
    size?: FilingPageSize,
  ) {
    const params = new URLSearchParams(search)
    // Which letters a later page shows depends on the size: a saved link
    // keeps it even after another size is remembered.
    if (size !== undefined || target > 1)
      params.set('groesse', String(size ?? pageSize))
    const next = withPage(params, target)
    pagerNavigation.current = {
      search: next.toString(),
      size,
      focusHeading: position === 'bottom',
    }
    setSearch(next)
  }

  const assignmentFocus = useRef<HTMLButtonElement | null>(null)
  // A refresh can remove the trigger after the dialog has returned focus.
  useEffect(() => {
    const trigger = assignmentFocus.current
    if (!trigger || list.isFetching) return
    assignmentFocus.current = null
    if (!trigger.isConnected && document.activeElement === document.body)
      lettersHeading.current?.focus()
  }, [list.data, list.isFetching])

  function restoreAssignmentFocus(trigger: HTMLButtonElement) {
    if (trigger.isConnected && !trigger.disabled) {
      trigger.focus()
      assignmentFocus.current = trigger
    } else {
      lettersHeading.current?.focus()
    }
  }

  const [ownNotice, setOwnNotice] = useState('')
  const [visit] = useState(() => ({}))
  const lateNotice = useSyncExternalStore(
    (listener) => {
      const { listeners } = lateNoticeOf(client)
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => {
      const late = lateNoticeOf(client)
      return late.shownBy === null || late.shownBy === visit ? late.text : ''
    },
  )
  // Shown once: this visit keeps it, later visits of the filing do not.
  useEffect(() => {
    const late = lateNoticeOf(client)
    if (lateNotice && late.text === lateNotice && late.shownBy === null)
      late.shownBy = visit
  }, [client, lateNotice, visit])
  // Any message of this page replaces a late one.
  const setNotice = (text: string) => {
    setLateNotice(client, '')
    setOwnNotice(text)
  }
  // A late message is the newest: each message of this page clears it.
  const notice = lateNotice || ownNotice
  const [uploadNotice, setUploadNotice] = useState('')
  const [uploadProblem, setUploadProblem] = useState<string | null>(null)
  const [filingFeedback, setFilingFeedback] = useState<FilingFeedback | null>(
    null,
  )
  const fileByDrop = useFileLetter(setFilingFeedback)
  const [fileDragging, setFileDragging] = useState(false)
  const [selectedIntake, setIntake] = useState<Intake>('scan')
  const intake =
    selectedIntake === 'altbestand' && !legacyFolder ? 'scan' : selectedIntake
  const fileInput = useRef<HTMLInputElement>(null)
  const intakeId = useId()
  // The photo dialog, with the photos that opened it (if dropped).
  // With the account fixed when photos were dropped, if they were.
  const [photos, setPhotos] = useState<{
    initial: PhotoSelection
    intake: Intake
    accountId?: number | null
  } | null>(null)
  // Dropped photos are being checked; the dialog opens with them after.
  const [checkingPhotos, setCheckingPhotos] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const upload = useMutation({
    networkMode: 'always',
    // A drop may start a second batch while the first still runs.
    mutationKey: pdfUploadKey,
    // The target and account chosen with the files apply to the whole batch.
    // If the connection is offline, the remaining files are left unsent.
    mutationFn: async ({
      files,
      intake,
      accountId,
    }: {
      files: File[]
      intake: Intake
      accountId: number | null
    }) => {
      let uploaded = 0
      const failed: string[] = []
      let offlineProblem = ''
      for (const [index, file] of files.entries()) {
        try {
          await sendWhenOnline(() => uploadPdf(client, file, intake, accountId))
          uploaded += 1
        } catch (error) {
          // Only a check before sending proves that nothing went out.
          if (error instanceof ApiError && error.status === 0) {
            const unsent = files.slice(index).map(({ name }) => name)
            offlineProblem = i18n.t('inbox:pdf.uploadOffline', {
              count: unsent.length,
              files: unsent.join(', '),
            })
            break
          }
          failed.push(`${file.name}: ${errorMessage(error)}`)
          if (error instanceof AccountChangedError) break
        }
      }
      const problem = [
        failed.length > 0
          ? i18n.t('inbox:pdf.uploadFailed', { files: failed.join('; ') })
          : '',
        offlineProblem,
      ]
        .filter(Boolean)
        .join(' ')
      return { uploaded, problem }
    },
    onSuccess: ({ uploaded, problem }) => {
      if (problem) {
        appendUploadProblem(problem)
        // A refused upload may point to a problem in the scan folder.
        void client.invalidateQueries({ queryKey: ingestionKey })
      }
      if (uploaded === 0) return
      reportUploadSuccess(
        i18n.t('inbox:pdf.uploaded', {
          count: uploaded,
          locale: formatLocale(),
        }),
      )
    },
    onError: (error) => appendUploadProblem(errorMessage(error)),
  })

  const uploading = useIsMutating({ mutationKey: pdfUploadKey }) > 0

  function reportUploadSuccess(message: string) {
    setUploadNotice(message)
    // The scan folder is checked every few seconds; refresh until it shows.
    for (const delay of [3000, 8000, 15000, 25000]) {
      setTimeout(
        () => void client.invalidateQueries({ queryKey: ['documents'] }),
        delay,
      )
    }
  }

  function startUploadBatch() {
    if (client.isMutating({ mutationKey: uploadKey }) > 0) return
    setUploadNotice('')
    setUploadProblem(null)
  }

  function appendUploadProblem(message: string) {
    setUploadProblem((current) => (current ? `${current} ${message}` : message))
  }

  /** The account signed in right now, fixed when files are chosen. */
  function currentAccountId() {
    return client.getQueryData<SessionResponse>(sessionKey)?.account?.id ?? null
  }

  function uploadFiles(
    files: FileList | File[] | null,
    intake: Intake,
    accountId = currentAccountId(),
  ) {
    const chosen = [...(files ?? [])]
    if (chosen.length === 0) return
    startUploadBatch()
    // Checked before sending: a rejected large upload often ends as a broken
    // connection, and the server's message would not arrive.
    const problem = chosen.some((file) => file.size > maxUploadBytes)
      ? t('inbox:pdf.sizeLimit')
      : chosen.some(
            (file) =>
              file.type !== 'application/pdf' &&
              !file.name.toLowerCase().endsWith('.pdf'),
          )
        ? t('inbox:pdf.onlyPdf')
        : null
    if (problem) appendUploadProblem(problem)
    else upload.mutate({ files: chosen, intake, accountId })
  }

  function setFilter(key: (typeof filterKeys)[number], value: string) {
    setSearch(
      (current) => {
        const next = new URLSearchParams(current)
        next.delete('seite')
        if (value) next.set(key, value)
        else next.delete(key)
        if (next.size === 0) next.set('ordner', 'alle')
        return next
      },
      { replace: key === 'q' },
    )
  }

  function fileOnShelf(documentId: number, target: Folder) {
    const item = items.find(({ id }) => id === documentId)
    if (
      !item ||
      pageLoading ||
      item.folders.some(({ id }) => id === target.id) ||
      fileByDrop.isPending
    )
      return
    fileByDrop.mutate({ documentId, folders: [target] })
  }

  const items = list.data?.items ?? []
  // While another page or search loads, the old answer is no empty state.
  const emptyState =
    list.isSuccess && !pageLoading && items.length === 0
      ? shelf.data?.all.letterCount === 0
        ? { image: noLetters, message: t('list.empty') }
        : hasSearchOrFilters
          ? {
              image: noResults,
              message: t('list.noMatch'),
            }
          : null
      : null
  const basket = useFilingBasket()
  const { remove: removeFromBasket } = basket
  const [basketNotice, setBasketNotice] = useState('')
  const {
    data: basketData,
    isError: basketFailed,
    fetchStatus: basketFetchStatus,
    refetch: refetchBasket,
  } = useQuery({
    ...basketOptions(client, basket.ids, (gone, known) => {
      removeFromBasket(gone)
      setBasketNotice(
        i18n.t('filing:basket.gone', {
          letters: namedLetters(
            gone,
            new Map(known.map((item) => [item.id, item])),
          ),
        }),
      )
    }),
    refetchInterval: refresh,
  })
  const basketItems = new Map(
    basketData?.items
      .filter(({ id }) => basket.has(id))
      .map((item) => [item.id, item]),
  )
  // Letters the page knows to be outdated: after a change (trash, restore,
  // saving) the shown revision waits for a new answer, or a click would send
  // it and be refused as changed. The answer shown must still be the latest
  // of a basket and not marked as outdated, so a smaller basket keeps the
  // mark of the answer it shows until its own comes. A reload that was broken
  // off leaves the mark, and "Erneut laden" fetches again. A refresh in the
  // background does not set it, so the buttons do not flicker with it.
  // Without a connection the buttons stay usable: nothing is sent then, and a
  // click says so. Watches the cache, as a change during a running refresh
  // alters nothing else the page reads.
  const basketOffline = basketFetchStatus === 'paused'
  const basketOutdated = useSyncExternalStore(
    (listener) => client.getQueryCache().subscribe(listener),
    () =>
      !basketOffline &&
      basketData !== undefined &&
      !client
        .getQueryCache()
        .findAll({ queryKey: [...documentsKey, 'selection'] })
        .some(({ state }) => state.data === basketData && !state.isInvalidated),
  )
  // Actions take only letters the basket shows from a confirmed answer.
  const basketReady =
    basket.ids.length > 0 &&
    basketItems.size === basket.ids.length &&
    !basketFailed &&
    !basketOutdated
  // In the dialogs for the basket: confirming waits for the same answer.
  const basketBlocked = basketReady
    ? undefined
    : basketFailed
      ? t('basket.dialogLoadFailed')
      : basketOffline
        ? t('basket.dialogWaitingOffline')
        : t('basket.dialogLoading')
  // Emptied while a dialog was open, e.g. every letter was gone.
  if (basket.ids.length === 0) {
    if (trashOpen) setTrashOpen(false)
    if (assignTarget && 'letters' in assignTarget) setAssignTarget(null)
  }
  const pageIds = items.map(({ id }) => id)
  const onPage = pageIds.filter(basket.has).length
  const allOnPage = onPage === pageIds.length

  function addToBasket(ids: number[]) {
    const rejected = basket.add(ids)
    if (rejected === 0) return
    setBasketNotice(
      t('basket.full', {
        limit: maxTrashBatch,
        count: rejected,
        locale: formatLocale(),
      }),
    )
  }

  const analyze = useMutation({
    mutationKey: analysisRequestKey,
    networkMode: 'always',
    mutationFn: (letters: AnalysisLetters) =>
      sendWhenOnline(() => analyzeDocuments(client, letters)),
    onMutate: (letters) => {
      setNotice('')
      return {
        titles: basketItems,
        trash: watchTrash(
          client,
          letters.map(({ id }) => id),
        ),
      }
    },
    onSuccess: async (result, _letters, context) => {
      // Trash does not wait for this answer (#293). Letters this page sent
      // to the trash meanwhile are left out: the trash told about them, and
      // the server took back or refused their analysis. Restored, one may
      // already be in the basket again.
      const trashed = await context.trash.trashed()
      const queuedIds = result.queuedIds.filter((id) => !trashed.has(id))
      const skipped = result.skipped.filter(({ id }) => !trashed.has(id))
      // Letters reported gone leave with the next basket answer, which
      // confirms it: one may have come back from the trash meanwhile.
      removeFromBasket(queuedIds)
      if (queuedIds.length === 0 && skipped.length === 0) return
      const text = analysisNotice(
        { queued: queuedIds.length, queuedIds, skipped },
        context.titles,
      )
      // Left meanwhile: the next filing shows it.
      if (mounted.current) setNotice(text)
      else setLateNotice(client, text)
    },
    onSettled: (_result, _error, _letters, context) => {
      context?.trash.end()
      void client.invalidateQueries({ queryKey: documentsKey })
      void client.invalidateQueries({ queryKey: ['payments'] })
    },
  })
  // Also a request started before the page was left and opened again: the
  // basket stays as it was sent until the answer, so its message and
  // `removeFromBasket` fit (#289, #291). Trash does not wait (#293): a late
  // request carries the old revision and is refused.
  // Analysis requests on their way, as the letters they name; null when
  // that is unknown. Only those touching the basket hold it.
  const analysisRequests = useMutationState({
    filters: { mutationKey: analysisRequestKey, status: 'pending' },
    select: (mutation): number[] | null => {
      const single = mutation.options.mutationKey?.[analysisRequestKey.length]
      if (typeof single === 'number') return [single]
      return analysisRequestIds(mutation.state.variables)
    },
  })
  const analyzing =
    analyze.isPending ||
    analysisRequests.some((ids) => ids === null || ids.some(basket.has))
  // The count belongs to the filters of the letters shown: after a filter
  // change it waits for the new answer, while paging it stays.
  const total =
    listParams(new URLSearchParams(shownSearch)).toString() === filterText
      ? list.data?.total
      : undefined
  const processing = items.filter(({ status }) => status === 'in-arbeit').length
  useReturnToLetter(items.length, list.isSuccess && !list.isFetching)
  const activeCase = search.get('vorgang')
  const activeCaseId =
    activeCase && /^[1-9][0-9]{0,14}$/u.test(activeCase)
      ? Number(activeCase)
      : null
  const caseTitle = options.data?.cases.find(
    ({ id }) => String(id) === activeCase,
  )?.title

  function onPageDragOver(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    setFileDragging(true)
  }

  function onPageDrop(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    setFileDragging(false)
    // The open photo dialog takes its own drops.
    if (photos || checkingPhotos) return
    // Photos become the pages of one letter (#26), PDFs are uploaded as
    // before; the content decides which is which.
    const files = [...event.dataTransfer.files]
    // The account that dropped them, even if the session changes while the
    // files are checked.
    const accountId = currentAccountId()
    setCheckingPhotos(true)
    // An update must not reload the page while the photos are prepared (#102).
    void updateWatch.holdWhile(
      (async () => {
        const kinds = await Promise.all(files.map(droppedKind))
        const dropped = files.filter((_, index) => kinds[index] === 'photo')
        const others = files.filter((_, index) => kinds[index] === 'pdf')
        if (others.length > 0) uploadFiles(others, intake, accountId)
        const selection =
          dropped.length > 0 ? await photoPages(dropped) : undefined
        if (!mounted.current) {
          // The page was left meanwhile: nothing to show the photos in.
          for (const page of selection?.pages ?? [])
            URL.revokeObjectURL(page.url)
          return
        }
        setCheckingPhotos(false)
        if (selection) setPhotos({ initial: selection, intake, accountId })
      })(),
    )
  }

  const basketPanel = (
    <FilingBasket
      wide={wide}
      heading={basketHeading}
      lettersHeading={lettersHeading}
      ids={basket.ids}
      items={basketItems}
      onPage={onPage}
      returnTo={shownSearch}
      loadFailed={basketFailed}
      offline={basketOffline}
      analyzing={analyzing}
      dialogOpen={assignTarget !== null || trashOpen}
      ready={basketReady}
      onRetry={async () => {
        // A request still waiting is dropped first; refetching alone would
        // wait for it while there are no letters yet.
        await client.cancelQueries({
          queryKey: basketOptions(client, basket.ids).queryKey,
          exact: true,
        })
        void refetchBasket()
      }}
      onAssign={(trigger) =>
        setAssignTarget({
          letters: basket.ids.flatMap((id) => {
            const item = basketItems.get(id)
            return item ? [item] : []
          }),
          trigger,
        })
      }
      onAnalyze={() =>
        analyze.mutate(
          Array.from(basketItems.values(), ({ id, analysisRevision }) => ({
            id,
            revision: analysisRevision,
          })),
        )
      }
      onTrash={() => setTrashOpen(true)}
      onRemove={(id) => removeFromBasket([id])}
      onClear={basket.clear}
    />
  )

  function pager(position: 'top' | 'bottom') {
    if (!list.data) return null
    const { page: current, pageSize: size } = list.data
    return (
      <FilingPager
        position={position}
        data={list.data}
        busy={pageLoading}
        offline={pageLoading && list.fetchStatus === 'paused'}
        onPage={(target) => navigatePage(target, position)}
        onSize={(nextSize) =>
          navigatePage(
            Math.floor(((current - 1) * size) / nextSize) + 1,
            position,
            nextSize,
          )
        }
      />
    )
  }

  return (
    <main
      className="relative mx-auto grid w-full max-w-page min-w-0 gap-4 px-4 py-5"
      onDragOver={onPageDragOver}
      onDragLeave={(event) => {
        // Leaving the page area (also out of the window or with Escape).
        const next = event.relatedTarget
        if (!(next instanceof Node && event.currentTarget.contains(next)))
          setFileDragging(false)
      }}
      onDrop={onPageDrop}
    >
      {normalizingAddress && (
        <Navigate
          to={{
            pathname: location.pathname,
            search: `?${search}`,
            hash: location.hash,
          }}
          replace
          state={location.state}
        />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-bold">
          {t('common:navigation.archive')}
        </h1>
        <div className="flex items-center gap-2 text-sm">
          <Label htmlFor={intakeId}>{t('inbox:upload.intake')}</Label>
          <NativeSelect
            id={intakeId}
            value={intake}
            onChange={(event) =>
              setIntake(intakeSchema.parse(event.target.value))
            }
          >
            <option value="scan">
              {t('inbox:upload.targets.normal.label')}
            </option>
            <option value="privat">
              {t('inbox:upload.targets.private.label')}
            </option>
            {legacyFolder && (
              <option value="altbestand">
                {t('inbox:upload.targets.oldLetters.label')}
              </option>
            )}
          </NativeSelect>
        </div>
        <Button
          variant="outline"
          busy={uploading}
          busyLabel={t('inbox:upload.uploading')}
          showBusyLabel
          onClick={() => fileInput.current?.click()}
        >
          <UploadIcon aria-hidden="true" />
          {t('inbox:pdf.upload')}
        </Button>
        <Button
          variant="outline"
          disabled={checkingPhotos}
          onClick={() =>
            setPhotos({ initial: { pages: [], problems: [] }, intake })
          }
        >
          <CameraIcon aria-hidden="true" />
          {t('inbox:photos.upload')}
        </Button>
        {photos && (
          <PhotoUploadDialog
            onClose={() => setPhotos(null)}
            initial={photos.initial}
            intake={photos.intake}
            accountId={photos.accountId}
            legacyFolder={legacyFolder}
            onUploadStart={startUploadBatch}
            onUploadError={appendUploadProblem}
            onUploaded={(count) =>
              reportUploadSuccess(
                i18n.t('inbox:photos.uploaded', {
                  count,
                  locale: formatLocale(),
                }),
              )
            }
          />
        )}
        <input
          ref={fileInput}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          hidden
          aria-label={t('inbox:pdf.choose')}
          onChange={(event) => {
            uploadFiles(event.target.files, intake)
            event.target.value = ''
          }}
        />
      </div>
      <p className="-mt-2 text-sm text-muted-foreground">
        {t('inbox:upload.dragHint')}
      </p>
      {fileDragging && (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-lg border-2 border-dashed border-primary bg-background/90 text-lg font-semibold">
          {t('inbox:upload.drop')}
        </div>
      )}
      <FormError message={uploadProblem} />
      <FormError
        message={analyze.isError ? errorMessage(analyze.error) : null}
      />
      <p
        role="status"
        className="text-sm font-medium text-emerald-800 empty:hidden"
      >
        {uploadNotice}
      </p>
      <p
        role="status"
        className="text-sm font-medium text-emerald-800 empty:hidden"
      >
        {notice}
      </p>

      {lastMove && (
        <TrashMoveNotice
          key={lastMove.ids.join(',')}
          move={lastMove}
          onRestored={(count) => {
            setLastMove(null)
            setNotice(t('list.restored', { count, locale: formatLocale() }))
          }}
        />
      )}
      {dissolvedFolder && (
        <DissolvedNotice
          key={dissolvedFolder.id}
          folder={dissolvedFolder}
          onDismiss={() => setDissolvedFolder(null)}
          onRestored={(message) => {
            setDissolvedFolder((current) =>
              current === dissolvedFolder ? null : current,
            )
            setRestoredFolder(message)
          }}
        />
      )}
      <p role="status" className="text-sm empty:hidden">
        {restoredFolder}
      </p>
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[22rem_minmax(0,1fr)] lg:gap-6">
        {/* Shelf and basket are never the scroll anchor: the browser keeps
            the letters in place when lines above the list come and go. */}
        <div className="grid min-w-0 content-start gap-4 [overflow-anchor:none]">
          <Shelf
            data={shelf.data}
            pending={shelf.isPending}
            failed={shelf.isError}
            wide={wide}
            search={search}
            activeFolderId={searching ? undefined : folderId}
            title={title}
            onYearChange={(value) => setFilter('jahr', value)}
            onFile={fileOnShelf}
            filingFolderId={
              fileByDrop.isPending
                ? fileByDrop.variables.folders[0]?.id
                : undefined
            }
          />
          {wide && basketPanel}
        </div>
        <section
          aria-label={t('list.title')}
          className="grid min-w-0 content-start gap-2"
        >
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-2">
            <h2
              ref={lettersHeading}
              tabIndex={-1}
              className="min-w-0 text-xl font-bold wrap-anywhere"
            >
              {searching ? t('list.searchAll') : title}
            </h2>
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {!searching && year && `${year} · `}
              {total === undefined
                ? t('list.loading')
                : t('letters', { count: total, locale: formatLocale() })}
            </p>
            {!searching && folder && (
              <div className="ml-auto">
                <FolderDialog
                  key={folder.id}
                  folder={folder}
                  onDissolved={(dissolved) => {
                    const next = withPage(search, 1)
                    next.set('ordner', 'ohne')
                    setRestoredFolder('')
                    setDissolvedFolder(dissolved)
                    setSearch(next, { replace: true })
                  }}
                />
              </div>
            )}
          </div>
          <FormError
            message={
              shelf.data &&
              !folder &&
              folderId !== 'ohne' &&
              folderId !== 'alle'
                ? t('list.folderNotFound')
                : null
            }
          />
          <Filters
            search={search}
            setFilter={setFilter}
            reset={() => {
              const next = new URLSearchParams({ ordner: folderId })
              if (year) next.set('jahr', year)
              const query = search.get('q')
              if (query !== null) next.set('q', query)
              const size = search.get('groesse')
              if (size !== null) next.set('groesse', size)
              setSearch(next)
            }}
            options={options.data}
            optionsFailed={options.isError}
          />
          {activeCase && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Trans
                t={t}
                i18nKey="list.case"
                components={{
                  caseTitle: <strong>{caseTitle ?? activeCase}</strong>,
                }}
              />
              <Button
                variant="link"
                size="sm"
                onClick={() => setFilter('vorgang', '')}
              >
                {t('list.showAll')}
              </Button>
            </p>
          )}
          {/* Only for a case the filing knows (not one hidden by the trash). */}
          {activeCaseId !== null && caseTitle !== undefined && (
            <HistoryPanel
              key={activeCaseId}
              scope={{ caseId: activeCaseId }}
              description={t('list.caseHistory')}
            />
          )}

          <FilingResult feedback={filingFeedback} />
          <FormError
            message={fileByDrop.isError ? errorMessage(fileByDrop.error) : null}
          />
          <FormError message={list.isError ? errorMessage(list.error) : null} />
          {wide
            ? basket.ids.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-1 text-sm [overflow-anchor:none]">
                  <span>
                    {t('basket.inBasket', {
                      count: basket.ids.length,
                      locale: formatLocale(),
                    })}
                  </span>
                  <Button
                    variant="link"
                    size="sm"
                    className="px-0"
                    onClick={() => {
                      basketHeading.current?.scrollIntoView?.({
                        block: 'nearest',
                      })
                      basketHeading.current?.focus({ preventScroll: true })
                    }}
                  >
                    {t('basket.goTo')}
                  </Button>
                </div>
              )
            : basketPanel}
          {pager('top')}
          {/* Lines that come and go with a refresh are never the scroll
              anchor, so the browser keeps the letters on screen in place. */}
          {processing > 0 && (
            <p className="text-sm text-muted-foreground [overflow-anchor:none]">
              {t('list.processing', {
                count: processing,
                locale: formatLocale(),
              })}
            </p>
          )}
          <BasketNotice
            message={basketNotice}
            onDismiss={() => setBasketNotice('')}
          />
          {items.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card p-3 [overflow-anchor:none]">
              <div className="flex items-center gap-2">
                <input
                  id={pageBasketId}
                  type="checkbox"
                  className="size-5 shrink-0 accent-primary"
                  checked={allOnPage}
                  disabled={analyzing || pageLoading}
                  ref={(element) => {
                    if (element)
                      element.indeterminate = onPage > 0 && !allOnPage
                  }}
                  onChange={(event) => {
                    event.currentTarget.indeterminate = onPage > 0 && !allOnPage
                    if (event.target.checked) addToBasket(pageIds)
                    else removeFromBasket(pageIds)
                  }}
                />
                <Label htmlFor={pageBasketId}>{t('basket.selectPage')}</Label>
              </div>
              {onPage > 0 && (
                <p className="text-sm text-muted-foreground" aria-live="polite">
                  {t('basket.onPage', {
                    onPage,
                    total: items.length,
                    locale: formatLocale(),
                  })}
                </p>
              )}
            </div>
          )}
          {emptyState ? (
            <div className="grid justify-items-center gap-2 rounded-lg border border-frame bg-card p-4 text-center">
              <img
                src={emptyState.image}
                width="480"
                height="320"
                alt=""
                className="h-auto w-60"
              />
              <p className="text-sm text-muted-foreground">
                {emptyState.message}
              </p>
            </div>
          ) : (
            <ul
              aria-busy={pageLoading || undefined}
              className="grid min-w-0 gap-2"
            >
              {items.map((item) => (
                <DocumentRow
                  key={item.id}
                  item={item}
                  wide={wide && !pageLoading}
                  returnTo={shownSearch}
                  checked={basket.has(item.id)}
                  basketDisabled={
                    analyzing ||
                    pageLoading ||
                    (basket.ids.length >= maxTrashBatch && !basket.has(item.id))
                  }
                  assignmentDisabled={
                    analyzing || fileByDrop.isPending || pageLoading
                  }
                  onCheck={(checked) => {
                    if (checked) addToBasket([item.id])
                    else removeFromBasket([item.id])
                  }}
                  onAssign={(trigger) =>
                    setAssignTarget({ letter: item, trigger })
                  }
                />
              ))}
            </ul>
          )}
          {pager('bottom')}
        </section>
      </div>
      {trashOpen && (
        <TrashDialog
          // Always the letters in the basket now; it confirms only while
          // the basket shows all of them (#291).
          ids={basket.ids}
          detail={trashDetail(basket.ids, pageIds)}
          blockedReason={basketBlocked}
          onClose={() => setTrashOpen(false)}
          onGone={() => {
            setTrashOpen(false)
            setBasketNotice(t('basket.outdated'))
            void client.invalidateQueries({ queryKey: documentsKey })
          }}
          onMoved={(move) => {
            setTrashOpen(false)
            removeFromBasket(move.ids)
            setNotice('')
            setLastMove(move)
          }}
        />
      )}
      {assignTarget && (
        <LetterAssignmentDialog
          target={assignTarget}
          {...('letters' in assignTarget && {
            basketIds: basket.ids,
            blockedReason: basketBlocked,
          })}
          onClose={() => setAssignTarget(null)}
          onSaved={(feedback, savedIds) => {
            setFilingFeedback(feedback)
            if ('letters' in assignTarget) removeFromBasket(savedIds)
          }}
          restoreFocus={restoreAssignmentFocus}
        />
      )}
    </main>
  )
}

function BasketNotice({
  message,
  onDismiss,
}: {
  message: string
  onDismiss: () => void
}) {
  const { t } = useTranslation(['filing', 'letter'])
  return (
    <div
      className={
        message
          ? 'flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 [overflow-anchor:none]'
          : 'sr-only'
      }
    >
      <p role="status" className="mr-auto text-sm">
        {message}
      </p>
      {message && (
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          {t('letter:seenConflict.close')}
        </Button>
      )}
    </div>
  )
}

const filtersOpenKey = 'postfuchs.ablage.filter.offen'

function Filters({
  search,
  setFilter,
  reset,
  options,
  optionsFailed,
}: {
  search: URLSearchParams
  setFilter: (key: (typeof filterKeys)[number], value: string) => void
  reset: () => void
  options: FilterOptions | undefined
  optionsFailed: boolean
}) {
  const { t } = useTranslation(['filing', 'common', 'inbox', 'letter'])
  const id = useId()
  const panelId = `${id}-filters`
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(filtersOpenKey) === 'true'
    } catch {
      return false
    }
  })
  const client = useQueryClient()
  const urlQuery = search.get('q') ?? ''
  const [query, setQuery] = useState(urlQuery)
  const lastSent = useRef(urlQuery)
  const setFilterRef = useRef(setFilter)
  useEffect(() => {
    setFilterRef.current = setFilter
  })

  // Follow the address when it changes from outside (e.g. back button).
  useEffect(() => {
    if (urlQuery !== lastSent.current) {
      lastSent.current = urlQuery
      setQuery(urlQuery)
    }
  }, [urlQuery])

  useEffect(() => {
    if (query.trim() === lastSent.current.trim()) return
    const timer = setTimeout(() => {
      lastSent.current = query.trim()
      setFilterRef.current('q', query.trim())
    }, 300)
    return () => clearTimeout(timer)
  }, [query])

  const senderId = search.get('absender') ?? ''
  const tag = search.get('schlagwort') ?? ''
  const [pickedSender, setPickedSender] = useState<SearchChoice | null>(null)
  const knownSender =
    options?.senders.find(({ id }) => String(id) === senderId)?.name ??
    (pickedSender?.value === senderId ? pickedSender.label : undefined)
  const missingSenderId =
    senderId && knownSender === undefined && (options || optionsFailed)
      ? senderIdParamsSchema.safeParse({ id: senderId }).data?.id
      : undefined
  const sender = useQuery({
    ...senderQuery(client, missingSenderId ?? 0),
    enabled: missingSenderId !== undefined,
  })
  const senderLabel =
    knownSender ??
    sender.data?.name ??
    (senderId ? t('filters.senderById', { senderId }) : '')

  const typeChoices = documentTypes.map((value) => ({
    value,
    label: documentTypeLabel(value),
  }))

  const otherFilterChoices = [
    {
      key: 'status',
      label: t('filters.status'),
      choices: documentStatuses.map((value) => ({
        value,
        label: documentStatusLabel(value),
      })),
    },
    {
      key: 'quelle',
      label: t('filters.source'),
      choices: [
        { value: 'scan', label: t('filters.scan') },
        { value: 'privat', label: t('inbox:upload.targets.private.label') },
      ],
    },
    {
      key: 'altbestand',
      label: t('inbox:upload.targets.oldLetters.label'),
      choices: [
        { value: 'ja', label: t('filters.onlyOld') },
        { value: 'nein', label: t('filters.withoutOld') },
      ],
    },
    {
      key: 'aufgabe',
      label: t('filters.tasks'),
      choices: [{ value: 'offen', label: t('filters.openTask') }],
    },
  ] as const

  const activeFilters = (
    [
      {
        key: 'absender',
        label: t('letter:senderPicker.label'),
        choices: [{ value: senderId, label: senderLabel }],
      },
      { key: 'typ', label: t('filters.type'), choices: typeChoices },
      { key: 'schlagwort', label: t('letter:assign.tag'), choices: [] },
      ...otherFilterChoices,
    ] as const
  ).flatMap(({ key, label, choices }) => {
    const value = search.get(key)
    if (!value) return []
    const text =
      choices.find((choice) => choice.value === value)?.label ?? value
    return [{ key, label, text }]
  })
  const activeCount = activeFilters.length

  function toggle() {
    const next = !open
    setOpen(next)
    try {
      localStorage.setItem(filtersOpenKey, String(next))
    } catch {
      // The filter panel still works when storage is unavailable.
    }
  }

  const select = (
    key: (typeof filterKeys)[number],
    label: string,
    choices: readonly SearchChoice[],
  ) => (
    <div key={key} className="grid min-w-0 gap-1">
      <Label htmlFor={`${id}-${key}`}>{label}</Label>
      <NativeSelect
        id={`${id}-${key}`}
        value={search.get(key) ?? ''}
        onChange={(event) => setFilter(key, event.target.value)}
      >
        <option value="">{t('common:actions.all')}</option>
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </NativeSelect>
    </div>
  )

  return (
    <div
      role="search"
      className="grid min-w-0 gap-3 rounded-lg border border-frame bg-card p-3"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Input
          id={`${id}-q`}
          type="search"
          aria-label={t('filters.bodySearch')}
          placeholder={t('filters.bodySearch')}
          value={query}
          maxLength={200}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={toggle}
        >
          {activeCount
            ? t('filters.withCount', {
                count: activeCount,
                locale: formatLocale(),
              })
            : t('filters.title')}
          <ChevronDownIcon
            aria-hidden="true"
            className={open ? 'rotate-180' : ''}
          />
        </Button>
      </div>
      {activeFilters.length > 0 && (
        <ul
          aria-label={t('filters.active')}
          className="flex min-w-0 flex-wrap gap-2"
        >
          {activeFilters.map(({ key, label, text }) => (
            <li key={key} className="max-w-full">
              <Badge variant="secondary" className="gap-1 py-0 pr-1">
                <span className="min-w-0 wrap-anywhere">
                  {label}: {text}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('filters.remove', { label })}
                  onClick={() => setFilter(key, '')}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {optionsFailed && <FormError message={t('filters.loadFailed')} />}
      <div id={panelId} hidden={!open}>
        {open && (
          <>
            <div className="grid min-w-0 grid-cols-2 items-start gap-3 sm:grid-cols-4">
              <SenderFilter
                selectedLabel={senderLabel}
                onSelect={(choice) => {
                  setPickedSender(choice)
                  setFilter('absender', choice.value)
                }}
              />
              {select('typ', t('filters.type'), typeChoices)}
              <TagFilter
                selectedLabel={tag}
                tags={options?.tags}
                onSelect={({ value }) => setFilter('schlagwort', value)}
              />
              {otherFilterChoices.map(({ key, label, choices }) =>
                select(key, label, choices),
              )}
            </div>
            {activeCount > 0 && (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="mt-2 px-0"
                onClick={reset}
              >
                {t('filters.reset')}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function SenderFilter({
  selectedLabel,
  onSelect,
}: {
  selectedLabel: string
  onSelect: (choice: SearchChoice) => void
}) {
  const { t } = useTranslation(['filing', 'letter'])
  const [query, setQuery] = useState<string | null>(null)
  const searching = Boolean(query?.trim())
  const list = useSenderList({ q: query ?? '' }, searching)
  const items = searching ? (list.data?.items ?? []) : []
  let status: string | undefined
  if (searching) {
    if (list.isError) status = t('filters.senderLoadFailed')
    else if (list.isPending) status = t('filters.searchingSenders')
    else if (items.length === 0) status = t('letter:senderPicker.noMatch')
  }
  return (
    <SearchCombobox
      label={t('letter:senderPicker.label')}
      selectedLabel={selectedLabel}
      maxLength={200}
      query={query}
      onQueryChange={setQuery}
      choices={items.slice(0, searchChoiceLimit).map(({ id, name }) => ({
        value: String(id),
        label: name,
      }))}
      onSelect={onSelect}
      status={status}
    />
  )
}

function TagFilter({
  selectedLabel,
  tags,
  onSelect,
}: {
  selectedLabel: string
  tags: FilterOptions['tags'] | undefined
  onSelect: (choice: SearchChoice) => void
}) {
  const { t } = useTranslation(['filing', 'letter'])
  const locale = formatLocale()
  const [query, setQuery] = useState<string | null>(null)
  const term = query?.trim().toLocaleLowerCase(locale)
  const matches = new Map<string, string>()
  if (term !== undefined && tags) {
    for (const { name } of tags) {
      const lower = name.toLocaleLowerCase(locale)
      if (lower.includes(term)) matches.set(lower, name)
      if (matches.size === searchChoiceLimit) break
    }
  }
  return (
    <SearchCombobox
      label={t('letter:assign.tag')}
      selectedLabel={selectedLabel}
      query={query}
      onQueryChange={setQuery}
      choices={Array.from(matches.values(), (name) => ({
        value: name,
        label: name,
      }))}
      onSelect={onSelect}
      status={term && tags && !matches.size ? t('filters.noTags') : undefined}
    />
  )
}

/**
 * Back from a letter or its payment (#86): brings that letter's row into
 * view and focuses it, once per visit, as soon as the list shows it.
 */
function useReturnToLetter(itemCount: number, loaded: boolean) {
  const location = useLocation()
  const letterId = returningLetter(location.state)
  const done = useRef<string | null>(null)
  useEffect(() => {
    if (letterId === undefined || done.current === location.key) return
    // A page correction keeps the state; it is still the same visit.
    const { pageCorrectionFrom } = location.state as {
      pageCorrectionFrom?: unknown
    }
    if (done.current !== null && done.current === pageCorrectionFrom) {
      done.current = location.key
      return
    }
    const link = document.querySelector<HTMLElement>(
      `[data-letter-id="${letterId}"]`,
    )
    if (!link) {
      // Not on the loaded page: give up, so a later page never jumps.
      if (loaded) done.current = location.key
      return
    }
    done.current = location.key
    link.scrollIntoView?.({ block: 'center' })
    link.focus({ preventScroll: true })
  }, [letterId, location.key, location.state, itemCount, loaded])
}

function DocumentRow({
  item,
  wide,
  returnTo,
  checked,
  basketDisabled,
  assignmentDisabled,
  onCheck,
  onAssign,
}: {
  item: DocumentListItem
  wide: boolean
  returnTo: string
  checked: boolean
  basketDisabled: boolean
  assignmentDisabled: boolean
  onCheck: (checked: boolean) => void
  onAssign: (trigger: HTMLButtonElement) => void
}) {
  const { t } = useTranslation(['filing', 'inbox'])
  const title = letterTitle(item)
  const date = item.letterDate
    ? formatDate(item.letterDate)
    : formatReceived(item.receivedAt)
  return (
    <li
      draggable={wide}
      onDragStart={(event) => {
        if (!wide || event.target instanceof HTMLInputElement) {
          event.preventDefault()
          return
        }
        event.dataTransfer.setData(dragType, String(item.id))
        event.dataTransfer.effectAllowed = 'link'
      }}
      className="flex min-w-0 items-start gap-2 rounded-lg border border-border bg-card p-3 lg:cursor-grab lg:select-none"
    >
      <LetterCheckbox
        label={t('basket.addLetter', { title })}
        checked={checked}
        disabled={basketDisabled}
        onChange={onCheck}
      />
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <Link
            to={`/ablage/${item.id}`}
            state={{ returnTo }}
            data-letter-id={item.id}
            className="min-w-0 font-semibold break-words hover:underline"
          >
            {item.sender?.name ?? item.originalFileName}
          </Link>
          <span className="text-sm text-muted-foreground">{date}</span>
        </div>
        <div className="flex min-w-0 flex-wrap gap-1.5">
          <LetterStateBadge
            state={item.letterState}
            title={title}
            paymentLinkState={fromFiling(returnTo, item.id)}
            returnTo={returnTo}
          />
          {item.docType && (
            <Badge variant="secondary">{documentTypeLabel(item.docType)}</Badge>
          )}
          {item.source === 'privat' && (
            <Badge>{t('inbox:upload.targets.private.label')}</Badge>
          )}
          {item.legacy && (
            <Badge>{t('inbox:upload.targets.oldLetters.label')}</Badge>
          )}
          {item.qualityWarning && (
            <Badge variant="destructive">{t('list.uncertainQuality')}</Badge>
          )}
          {item.status !== 'fertig' && (
            <Badge
              variant={item.status === 'fehler' ? 'destructive' : 'secondary'}
            >
              {documentStatusLabel(item.status)}
            </Badge>
          )}
          {item.tags.map((tag) => (
            <Badge key={tag.id} variant="success">
              {tag.name}
            </Badge>
          ))}
          {item.folders.map((folder) => (
            <FolderLabel key={folder.id} folder={folder} />
          ))}
        </div>
        {item.summary && (
          <p className="text-sm break-words text-muted-foreground">
            {item.summary}
          </p>
        )}
      </div>
      <Button
        variant="outline"
        size="sm"
        aria-label={t('list.assignNamed', { title })}
        disabled={assignmentDisabled}
        onClick={(event) => onAssign(event.currentTarget)}
      >
        {t('list.assign')}
      </Button>
    </li>
  )
}

function DissolvedNotice({
  folder,
  onDismiss,
  onRestored,
}: {
  folder: Folder
  onDismiss: () => void
  onRestored: (message: string) => void
}) {
  const { t } = useTranslation(['filing', 'common', 'letter'])
  const client = useQueryClient()
  const undoButton = useRef<HTMLButtonElement>(null)
  useEffect(() => undoButton.current?.focus(), [])

  const undo = useMutation({
    networkMode: 'always',
    mutationFn: () => {
      const { name, color, aiFiling, position } = folder
      return sendWhenOnline(() =>
        folderActions.restore(client, folder.id, {
          name,
          color,
          aiFiling,
          position,
        }),
      )
    },
    onSuccess: () => {
      onRestored(t('folderDialog.restored', { name: folder.name }))
    },
    onSettled: () => void client.invalidateQueries({ queryKey: documentsKey }),
  })

  return (
    <div className="grid gap-2 rounded-lg border border-border bg-card px-3 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <p role="status">
          {t('folderDialog.dissolved', { name: folder.name })}
        </p>
        <Button
          ref={undoButton}
          variant="outline"
          busy={undo.isPending}
          busyLabel={t('common:actions.undoing')}
          showBusyLabel
          onClick={() => undo.mutate()}
        >
          {t('common:actions.undo')}
        </Button>
        <Button variant="ghost" disabled={undo.isPending} onClick={onDismiss}>
          {t('letter:seenConflict.close')}
        </Button>
      </div>
      <FormError message={undo.isError ? errorMessage(undo.error) : null} />
    </div>
  )
}
