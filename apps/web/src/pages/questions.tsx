import {
  maxQuestionLength,
  questionResponseSchema,
  type QuestionResponse,
} from '@postfuchs/shared'
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { FormError } from '@/components/auth-form'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ApiError, apiFetch, errorMessage, parseResponse } from '@/lib/api'
import { formatReceived } from '@/lib/documents'
import { offlineWriteMessage } from '@/lib/offline-write'
import {
  announcementOf,
  answeredFromHistory,
  answeredFromResponse,
  deleteHistoryEntry,
  deleteWholeHistory,
  fetchHistoryPage,
  questionHistoryKey,
  questionsPath,
  type AnsweredQuestion,
  type HistoryPages,
} from '@/lib/questions'
import { AnsweredBody } from './question-answer'

// Errors the user can only fix in the AI settings.
const settingsErrors = new Set([
  'question-ai-key-missing',
  'question-held',
  'question-provider-auth',
  'question-model-unavailable',
])

// Errors after which certainly nothing went to the provider. Every other
// error may come from the second step, after the first one was billed.
const freeErrors = new Set([
  'question-ai-key-missing',
  'question-held',
  'rate-limited',
  'invalid-input',
  'csrf-invalid',
  'sign-in-required',
])

/** A question asked on this page; finished ones are also in the history. */
type Entry = { id: number; question: string } & (
  | { state: 'pending' }
  | { state: 'done'; answered: AnsweredQuestion }
  | { state: 'cancelled' }
  | {
      state: 'failed'
      message: string
      code: string | undefined
      mayHaveCost: boolean
    }
)

/** What the list shows: questions of this page first, then the history. */
type Shown =
  | { kind: 'entry'; key: string; entry: Entry }
  | { kind: 'history'; key: string; answered: AnsweredQuestion }

/**
 * Whether the question may have reached the provider and cost something.
 * Only errors where certainly nothing went out (no key, held, too many
 * questions, offline, invalid input) are free: a refused key, used-up
 * credit, a busy provider or a missing model can also come from the second
 * step, when the first one has already cost something.
 */
function mayHaveCost(error: unknown, offline: boolean) {
  if (offline) return false
  if (!(error instanceof ApiError)) return true
  if (error.code !== undefined) return !freeErrors.has(error.code)
  return error.status >= 500
}

/** Longest part of the question in a button's name. */
const maxNamedQuestion = 60

/**
 * "Fragen an deine Briefe". Each account has its own history on the
 * server; the page loads it with the query client, which `endPage` empties
 * on every sign-out and account change. Nothing goes to browser storage.
 * Questions asked here stay in the page's state until the page is left.
 */
export function QuestionsPage() {
  const { t } = useTranslation(['questions', 'common'])
  const id = useId()
  const client = useQueryClient()
  const [question, setQuestion] = useState('')
  const [entries, setEntries] = useState<Entry[]>([])
  const [focusEntry, setFocusEntry] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  // History entries deleted here, or being deleted (shown as gone at once).
  const [removed, setRemoved] = useState<ReadonlySet<number>>(new Set())
  const [deleteErrors, setDeleteErrors] = useState<ReadonlyMap<number, string>>(
    new Map(),
  )
  const [confirmAll, setConfirmAll] = useState(false)
  // The browser hid the page (e.g. back-forward cache): nothing is shown.
  const [hidden, setHidden] = useState(false)
  const nextId = useRef(1)
  const running = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const historyHeading = useRef<HTMLHeadingElement>(null)
  const focusHistoryOnClose = useRef(false)

  const history = useInfiniteQuery({
    queryKey: questionHistoryKey,
    queryFn: ({ pageParam, signal }) =>
      fetchHistoryPage(client, pageParam, signal),
    initialPageParam: undefined as number | undefined,
    // The cursor is the last entry of a page. A page the server sent empty
    // although more follow has none: paging cannot go on from there.
    getNextPageParam: (last) =>
      last.hasMore ? last.entries.at(-1)?.id : undefined,
    enabled: !hidden,
    // Gone from memory as soon as the page is left.
    gcTime: 0,
    retry: false,
  })

  const ask = useMutation({
    // Leaves the mutation cache as soon as nothing shows it any more.
    gcTime: 0,
    retry: false,
    // Offline it fails at once instead of waiting to be sent later.
    networkMode: 'always',
    mutationFn: async ({
      text,
      signal,
    }: {
      text: string
      signal: AbortSignal
    }) =>
      parseResponse(
        questionResponseSchema,
        await apiFetch(client, questionsPath, {
          method: 'POST',
          body: { question: text },
          signal,
        }),
      ),
  })

  const deleteAll = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: () => deleteWholeHistory(client),
    onSuccess: async () => {
      await client.cancelQueries({ queryKey: questionHistoryKey })
      client.setQueryData<HistoryPages>(questionHistoryKey, {
        pages: [{ entries: [], hasMore: false }],
        pageParams: [undefined],
      })
      setEntries((current) =>
        current.filter(
          (entry) =>
            entry.state !== 'done' || entry.answered.historyId === null,
        ),
      )
      setRemoved(new Set())
      setDeleteErrors(new Map())
      // The button that opened the dialog is gone: the focus goes to the
      // heading of the history once the dialog has closed.
      focusHistoryOnClose.current = true
      setConfirmAll(false)
      setAnnouncement(t('history.deletedAll'))
    },
  })

  // A question still running when the page is left is cancelled.
  useEffect(() => () => running.current?.abort(), [])

  // A page kept in the browser's back-forward cache keeps nothing; shown
  // again, it loads the history anew from the server.
  useEffect(() => {
    function forget() {
      running.current?.abort()
      running.current = null
      setBusy(false)
      setEntries([])
      setQuestion('')
      setAnnouncement('')
      setRemoved(new Set())
      setDeleteErrors(new Map())
      setConfirmAll(false)
      setHidden(true)
      client.removeQueries({ queryKey: questionHistoryKey })
    }
    function shown(event: PageTransitionEvent) {
      if (event.persisted) setHidden(false)
    }
    window.addEventListener('pagehide', forget)
    window.addEventListener('pageshow', shown)
    return () => {
      window.removeEventListener('pagehide', forget)
      window.removeEventListener('pageshow', shown)
    }
  }, [client])

  function update(entryId: number, entry: Entry) {
    setEntries((current) =>
      current.map((item) => (item.id === entryId ? entry : item)),
    )
  }

  /** Sends `raw`; false if nothing was sent (empty, or a question runs). */
  function send(raw: string, { focusCard = false } = {}) {
    const text = raw.trim()
    if (!text) {
      input.current?.focus()
      return false
    }
    if (running.current) return false
    const controller = new AbortController()
    running.current = controller
    setBusy(true)
    const entryId = nextId.current++
    setEntries((current) => [
      { id: entryId, question: text, state: 'pending' },
      ...current,
    ])
    // E.g. after "Noch einmal versuchen": the focus moves with the question.
    if (focusCard) setFocusEntry(entryId)
    void ask.mutateAsync({ text, signal: controller.signal }).then(
      (response: QuestionResponse) => {
        if (controller.signal.aborted) return
        finish(controller)
        const answered = answeredFromResponse(text, response)
        update(entryId, {
          id: entryId,
          question: text,
          state: 'done',
          answered,
        })
        setQuestion((current) => (current.trim() === text ? '' : current))
        setAnnouncement(announcementOf(answered))
        moveFocus(entryId, text)
      },
      (error: unknown) => {
        // Cancelled: the card already says so.
        if (controller.signal.aborted) return
        finish(controller)
        update(entryId, {
          id: entryId,
          question: text,
          state: 'failed',
          message: failureText(error),
          code: error instanceof ApiError ? error.code : undefined,
          mayHaveCost: mayHaveCost(error, isOffline(error)),
        })
        moveFocus(entryId, text)
      },
    )
    return true
  }

  function finish(controller: AbortController) {
    if (running.current !== controller) return
    running.current = null
    setBusy(false)
  }

  // Someone typing the next question keeps the focus; the live region
  // tells of the answer instead. The question just sent, still in the
  // field after pressing Enter, is not a new one.
  function moveFocus(entryId: number, sent: string) {
    const field = input.current
    const typed = field?.value.trim()
    if (document.activeElement === field && typed && typed !== sent) {
      // Not later either, e.g. when the card moves into the history.
      setFocusEntry((current) => (current === entryId ? null : current))
      return
    }
    setFocusEntry(entryId)
  }

  function isOffline(error: unknown) {
    return (
      error instanceof ApiError &&
      error.status === 0 &&
      error.message === offlineWriteMessage()
    )
  }

  function failureText(error: unknown) {
    if (error instanceof ApiError && error.code === 'rate-limited')
      return t('entry.rateLimited')
    if (isOffline(error)) return t('entry.offline')
    return errorMessage(error)
  }

  function cancel(entryId: number, text: string) {
    const controller = running.current
    if (!controller) return
    controller.abort()
    // Released at once, so the next question can go out right away.
    finish(controller)
    update(entryId, { id: entryId, question: text, state: 'cancelled' })
    setAnnouncement(t('entry.cancelled'))
    input.current?.focus()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    send(question)
  }

  function retry(entry: Entry) {
    // The failed card goes only once the question is really sent again.
    if (send(entry.question, { focusCard: true }))
      setEntries((current) => current.filter((item) => item.id !== entry.id))
  }

  /** Deletes one history entry; it disappears at once, back on failure. */
  function remove(historyId: number) {
    setRemoved((current) => new Set(current).add(historyId))
    setDeleteErrors((current) => {
      const next = new Map(current)
      next.delete(historyId)
      return next
    })
    // The button goes with the card: the focus moves to the list.
    historyHeading.current?.focus()
    deleteHistoryEntry(client, historyId).then(
      () => setAnnouncement(t('history.deleted')),
      (error: unknown) => {
        // Already gone (e.g. deleted in another tab): it stays out.
        if (
          error instanceof ApiError &&
          error.code === 'question-history-not-found'
        )
          return
        setRemoved((current) => {
          const next = new Set(current)
          next.delete(historyId)
          return next
        })
        setDeleteErrors((current) =>
          new Map(current).set(historyId, errorMessage(error)),
        )
      },
    )
  }

  const examples = t('form.examples', { returnObjects: true })
  const steps = t('steps', { returnObjects: true })

  const freshIds = new Set(
    entries.flatMap((entry) =>
      entry.state === 'done' && entry.answered.historyId !== null
        ? [entry.answered.historyId]
        : [],
    ),
  )
  const saved = (entry: Entry) =>
    entry.state === 'done' && entry.answered.historyId !== null
  // Asked here but not in the history: running, cancelled, failed, unsaved.
  const recent = entries.filter((entry) => !saved(entry))
  // The history holds only what was really saved, newest first: history ids
  // grow with time, so fresh and loaded entries sort by them.
  const shown: Shown[] = [
    ...entries
      .filter(
        (entry) =>
          entry.state === 'done' &&
          entry.answered.historyId !== null &&
          !removed.has(entry.answered.historyId),
      )
      .map((entry): Shown => ({ kind: 'entry', key: `e${entry.id}`, entry })),
    ...(hidden ? [] : (history.data?.pages ?? []))
      .flatMap((page) => page.entries)
      .filter((entry) => !freshIds.has(entry.id) && !removed.has(entry.id))
      .map((entry): Shown => ({
        kind: 'history',
        key: `h${entry.id}`,
        answered: answeredFromHistory(entry),
      })),
  ].sort((a, b) => historyIdOf(b) - historyIdOf(a))
  const moreOnServer = !hidden && history.hasNextPage
  // Something is in the history: shown here, or older ones on the server.
  const deletable = shown.length > 0 || moreOnServer
  const loadedShown = shown.filter((item) => item.kind === 'history').length

  // All loaded entries deleted here while older ones exist: fetch them
  // instead of calling the history empty.
  useEffect(() => {
    if (
      loadedShown === 0 &&
      history.isSuccess &&
      history.hasNextPage &&
      !history.isFetchingNextPage &&
      !hidden
    )
      void history.fetchNextPage()
  }, [loadedShown, history, hidden])

  function historyIdOf(item: Shown) {
    return (
      (item.kind === 'entry'
        ? item.entry.state === 'done'
          ? item.entry.answered.historyId
          : null
        : item.answered.historyId) ?? 0
    )
  }

  function entryCard(entry: Entry) {
    return (
      <EntryCard
        key={`e${entry.id}`}
        entry={entry}
        focus={focusEntry === entry.id}
        onCancel={() => cancel(entry.id, entry.question)}
        onRetry={() => retry(entry)}
        retryDisabled={busy}
        onDelete={remove}
        deleteError={
          entry.state === 'done' && entry.answered.historyId !== null
            ? deleteErrors.get(entry.answered.historyId)
            : undefined
        }
      />
    )
  }

  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-5 px-4 py-6">
      <h1 className="text-2xl font-bold">{t('title')}</h1>
      <div className="grid max-w-prose gap-2 text-muted-foreground">
        <p id={`${id}-intro`}>{t('intro')}</p>
        <ol
          aria-labelledby={`${id}-intro`}
          className="grid list-decimal gap-1 pl-6"
        >
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p>{t('introSum')}</p>
      </div>
      <Card>
        <CardContent>
          <form
            className="grid min-w-0 gap-3"
            autoComplete="off"
            onSubmit={submit}
          >
            <Label htmlFor={`${id}-question`}>{t('form.label')}</Label>
            <div className="grid min-w-0 gap-2 sm:grid-cols-[1fr_auto]">
              <Input
                ref={input}
                id={`${id}-question`}
                value={question}
                maxLength={maxQuestionLength}
                placeholder={t('form.placeholder')}
                autoComplete="off"
                aria-describedby={`${id}-sent ${id}-hint ${id}-length`}
                onChange={(event) => setQuestion(event.target.value)}
              />
              <Button
                type="submit"
                busy={busy}
                busyLabel={t('form.submitting')}
              >
                {t('form.submit')}
              </Button>
            </div>
            {/* The question text itself is new to the provider. */}
            <p id={`${id}-sent`} className="text-sm font-medium">
              {t('form.alwaysSent')}
            </p>
            <div className="flex flex-wrap justify-between gap-x-3 text-sm text-muted-foreground">
              <p id={`${id}-hint`}>{t('form.historyHint')}</p>
              <p id={`${id}-length`}>
                {t('form.length', {
                  count: question.length,
                  max: maxQuestionLength,
                })}
              </p>
            </div>
            <div className="grid gap-1.5">
              <p
                id={`${id}-examples`}
                className="text-sm text-muted-foreground"
              >
                {t('form.examplesLabel')}
              </p>
              <ul
                aria-labelledby={`${id}-examples`}
                className="flex flex-wrap gap-2"
              >
                {examples.map((example) => (
                  <li key={example} className="min-w-0">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-auto min-h-8 py-1.5 text-left whitespace-normal"
                      onClick={() => {
                        // Only fills the field: every question costs money.
                        setQuestion(example)
                        input.current?.focus()
                      }}
                    >
                      {example}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          </form>
        </CardContent>
      </Card>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {recent.length > 0 && (
        <section
          aria-labelledby={`${id}-recent`}
          className="grid min-w-0 gap-4"
        >
          <div className="grid gap-2">
            <h2 id={`${id}-recent`} className="text-xl font-semibold">
              {t('history.recentHeading')}
            </h2>
            <p className="max-w-prose text-sm text-muted-foreground">
              {t('history.recentHint')}
            </p>
          </div>
          <div className="grid min-w-0 gap-4">{recent.map(entryCard)}</div>
        </section>
      )}
      <section aria-labelledby={`${id}-history`} className="grid min-w-0 gap-4">
        <div className="grid gap-2">
          <h2
            id={`${id}-history`}
            ref={historyHeading}
            tabIndex={-1}
            className="text-xl font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring"
          >
            {t('history.heading')}
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            {t('history.hint')}
          </p>
          <p className="max-w-prose text-sm text-muted-foreground">
            {t('history.privateNever')}
          </p>
          {/* Stays mounted while it closes, also once nothing is left. */}
          <Dialog
            open={confirmAll}
            onOpenChange={(open) => {
              if (deleteAll.isPending) return
              if (open) deleteAll.reset()
              setConfirmAll(open)
            }}
          >
            {deletable && (
              <div className="grid gap-1">
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-auto min-h-8 whitespace-normal"
                    // A question still running would be saved after the
                    // history was deleted.
                    disabled={busy}
                    aria-describedby={busy ? `${id}-wait` : undefined}
                    onClick={() => {
                      deleteAll.reset()
                      setConfirmAll(true)
                    }}
                  >
                    {t('history.deleteAll')}
                  </Button>
                </div>
                {busy && (
                  <p
                    id={`${id}-wait`}
                    className="text-sm text-muted-foreground"
                  >
                    {t('history.deleteAllWait')}
                  </p>
                )}
              </div>
            )}
            <DialogContent
              closeDisabled={deleteAll.isPending}
              onCloseAutoFocus={(event) => {
                if (!focusHistoryOnClose.current) return
                focusHistoryOnClose.current = false
                event.preventDefault()
                historyHeading.current?.focus()
              }}
            >
              <DialogTitle>{t('history.deleteAllTitle')}</DialogTitle>
              <DialogDescription>
                {t('history.deleteAllDescription')}
              </DialogDescription>
              {deleteAll.isError && (
                <FormError message={errorMessage(deleteAll.error)} />
              )}
              <div className="flex flex-wrap gap-2">
                <DialogClose asChild>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={deleteAll.isPending}
                  >
                    {t('common:actions.cancel')}
                  </Button>
                </DialogClose>
                <Button
                  type="button"
                  variant="destructive"
                  busy={deleteAll.isPending}
                  busyLabel={t('history.deletingAll')}
                  onClick={() => deleteAll.mutate()}
                >
                  {t('history.deleteAllConfirm')}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
        {shown.length > 0 && (
          <div className="grid min-w-0 gap-4">
            {shown.map((item) =>
              item.kind === 'entry' ? (
                entryCard(item.entry)
              ) : (
                <QuestionCard
                  key={item.key}
                  question={item.answered.question}
                  askedAt={item.answered.askedAt}
                >
                  <AnsweredBody data={item.answered} />
                  <DeleteControl
                    historyId={item.answered.historyId}
                    question={item.answered.question}
                    onDelete={remove}
                    error={
                      item.answered.historyId === null
                        ? undefined
                        : deleteErrors.get(item.answered.historyId)
                    }
                  />
                </QuestionCard>
              ),
            )}
          </div>
        )}
        {!hidden && history.isPending && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('history.loading')}
          </p>
        )}
        {!hidden && history.isError && (
          <Alert variant="destructive">
            <AlertDescription>
              <p>{t('history.loadFailed')}</p>
              <p>{errorMessage(history.error)}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={() => void history.refetch()}
              >
                {t('history.reload')}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {!hidden &&
          history.isSuccess &&
          shown.length === 0 &&
          !moreOnServer && (
            <p className="text-sm text-muted-foreground">
              {t('history.empty')}
            </p>
          )}
        {!hidden && history.hasNextPage && (
          <div>
            <Button
              type="button"
              variant="outline"
              busy={history.isFetchingNextPage}
              busyLabel={t('history.loadingMore')}
              onClick={() => void history.fetchNextPage()}
            >
              {t('history.more')}
            </Button>
          </div>
        )}
      </section>
    </main>
  )
}

function QuestionCard({
  question,
  askedAt,
  focus = false,
  children,
}: {
  question: string
  askedAt: string | null
  focus?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('questions')
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focus) heading.current?.focus()
  }, [focus])
  const day = askedAt === null ? null : formatReceived(askedAt)
  return (
    <Card aria-labelledby={headingId} className="grid min-w-0 gap-3 px-5 py-4">
      <div className="grid gap-0.5">
        <h3
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-base font-semibold break-words outline-none focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="font-normal text-muted-foreground">
            {t('entry.yourQuestion')}
          </span>{' '}
          {question}
        </h3>
        {day && (
          <p className="text-sm text-muted-foreground">
            {t('history.askedAt', { date: day })}
          </p>
        )}
      </div>
      {children}
    </Card>
  )
}

function DeleteControl({
  historyId,
  question,
  onDelete,
  error,
}: {
  historyId: number | null
  question: string
  onDelete: (historyId: number) => void
  error: string | undefined
}) {
  const { t } = useTranslation('questions')
  if (historyId === null) return null
  return (
    <>
      {error !== undefined && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          // The question tells the buttons apart; plain text, shortened.
          aria-label={
            question.length > maxNamedQuestion
              ? t('history.deleteNamedCut', {
                  question: question.slice(0, maxNamedQuestion - 1),
                })
              : t('history.deleteNamed', { question })
          }
          onClick={() => onDelete(historyId)}
        >
          {t('history.delete')}
        </Button>
      </div>
    </>
  )
}

function EntryCard({
  entry,
  focus,
  onCancel,
  onRetry,
  retryDisabled,
  onDelete,
  deleteError,
}: {
  entry: Entry
  focus: boolean
  onCancel: () => void
  onRetry: () => void
  retryDisabled: boolean
  onDelete: (historyId: number) => void
  deleteError: string | undefined
}) {
  const { t } = useTranslation('questions')
  return (
    <QuestionCard question={entry.question} askedAt={null} focus={focus}>
      {entry.state === 'pending' && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="grow">
            {t('entry.pending')}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            {t('entry.cancel')}
          </Button>
        </div>
      )}
      {entry.state === 'failed' && (
        <>
          <Alert variant="destructive">
            <AlertDescription>
              <p>{entry.message}</p>
              {entry.code !== undefined && settingsErrors.has(entry.code) && (
                <Link to="/einstellungen/ki" className="underline">
                  {t('entry.toSettings')}
                </Link>
              )}
            </AlertDescription>
          </Alert>
          {entry.mayHaveCost && (
            <p className="text-sm text-muted-foreground">
              {t('entry.mayHaveCost')}
            </p>
          )}
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={retryDisabled}
              onClick={onRetry}
            >
              {t('entry.retry')}
            </Button>
          </div>
        </>
      )}
      {entry.state === 'cancelled' && (
        <>
          <p>{t('entry.cancelled')}</p>
          <p className="text-sm text-muted-foreground">
            {t('entry.mayHaveCost')}
          </p>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={retryDisabled}
              onClick={onRetry}
            >
              {t('entry.retry')}
            </Button>
          </div>
        </>
      )}
      {entry.state === 'done' && (
        <>
          <AnsweredBody data={entry.answered} />
          <DeleteControl
            historyId={entry.answered.historyId}
            question={entry.question}
            onDelete={onDelete}
            error={deleteError}
          />
        </>
      )}
    </QuestionCard>
  )
}
