import {
  maxQuestionLength,
  questionResponseSchema,
  type QuestionLetter,
  type QuestionResponse,
} from '@postfuchs/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ExternalLink } from '@/components/external-link'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { providerNames } from '@/lib/ai-settings'
import { formatMicroUsd } from '@/lib/analysis-cost'
import { ApiError, apiFetch, errorMessage, parseResponse } from '@/lib/api'
import { formatDate } from '@/lib/documents'
import { offlineWriteMessage } from '@/lib/offline-write'

const questionsPath = '/api/questions'

// Errors the user can only fix in the AI settings.
const settingsErrors = new Set([
  'question-ai-key-missing',
  'question-held',
  'question-provider-auth',
  'question-model-unavailable',
])

// Provider errors after which the provider may have billed the question.
const costlyErrors = new Set([
  'question-provider-unreachable',
  'question-provider-refused',
  'question-provider-failed',
])

type Entry = { id: number; question: string } & (
  | { state: 'pending' }
  | { state: 'done'; response: QuestionResponse }
  | { state: 'cancelled' }
  | {
      state: 'failed'
      message: string
      code: string | undefined
      mayHaveCost: boolean
    }
)

/**
 * Whether the question may have reached the provider and cost something.
 * Not for errors where certainly nothing went out (no key, held, too many
 * questions, offline, invalid input) or the provider refused before work.
 */
function mayHaveCost(error: unknown) {
  if (!(error instanceof ApiError)) return true
  if (error.code !== undefined) return costlyErrors.has(error.code)
  return error.status >= 500
}

/**
 * "Fragen an deine Briefe": questions and answers live only in this page's
 * state, newest first. Nothing is kept once the page is left: no history,
 * no browser storage, and the mutation leaves the query client right away.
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
  const nextId = useRef(1)
  const running = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)

  const ask = useMutation({
    // Leaves the mutation cache as soon as nothing shows it any more, so the
    // question and the answer do not outlive the page.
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

  // A question still running when the page is left is cancelled.
  useEffect(() => () => running.current?.abort(), [])

  // A page kept in the browser's back-forward cache keeps nothing either.
  useEffect(() => {
    function forget() {
      running.current?.abort()
      running.current = null
      setBusy(false)
      setEntries([])
      setQuestion('')
      setAnnouncement('')
    }
    window.addEventListener('pagehide', forget)
    return () => window.removeEventListener('pagehide', forget)
  }, [])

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
      (response) => {
        if (controller.signal.aborted) return
        finish(controller)
        update(entryId, {
          id: entryId,
          question: text,
          state: 'done',
          response,
        })
        setQuestion((current) => (current.trim() === text ? '' : current))
        setAnnouncement(
          response.result === 'answer'
            ? response.answer
            : t(
                response.excludedMatches > 0
                  ? 'entry.noAllowedMatches'
                  : 'entry.noMatches',
              ),
        )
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
          mayHaveCost: mayHaveCost(error),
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
    if (document.activeElement === field && typed && typed !== sent) return
    setFocusEntry(entryId)
  }

  function failureText(error: unknown) {
    if (error instanceof ApiError && error.code === 'rate-limited')
      return t('entry.rateLimited')
    if (
      error instanceof ApiError &&
      error.status === 0 &&
      error.message === offlineWriteMessage()
    )
      return t('entry.offline')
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

  const examples = t('form.examples', { returnObjects: true })

  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-5 px-4 py-6">
      <h1 className="text-2xl font-bold">{t('title')}</h1>
      <p className="max-w-prose text-muted-foreground">{t('intro')}</p>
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
                aria-describedby={`${id}-hint ${id}-length`}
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
            <div className="flex flex-wrap justify-between gap-x-3 text-sm text-muted-foreground">
              <p id={`${id}-hint`}>{t('form.notStored')}</p>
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
      {entries.length > 0 && (
        <div className="grid min-w-0 gap-4">
          {entries.map((entry) => (
            <EntryCard
              key={entry.id}
              entry={entry}
              focus={focusEntry === entry.id}
              onCancel={() => cancel(entry.id, entry.question)}
              onRetry={() => retry(entry)}
              retryDisabled={busy}
            />
          ))}
        </div>
      )}
    </main>
  )
}

function EntryCard({
  entry,
  focus,
  onCancel,
  onRetry,
  retryDisabled,
}: {
  entry: Entry
  focus: boolean
  onCancel: () => void
  onRetry: () => void
  retryDisabled: boolean
}) {
  const { t } = useTranslation('questions')
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focus) heading.current?.focus()
  }, [focus])

  return (
    <Card aria-labelledby={headingId} className="grid min-w-0 gap-3 px-5 py-4">
      <h2
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="text-base font-semibold break-words outline-none focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="font-normal text-muted-foreground">
          {t('entry.yourQuestion')}
        </span>{' '}
        {entry.question}
      </h2>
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
      {entry.state === 'done' && <Result response={entry.response} />}
    </Card>
  )
}

function Result({ response }: { response: QuestionResponse }) {
  const { t } = useTranslation('questions')
  if (response.result === 'no-matches')
    return (
      <>
        <p>
          {response.excludedMatches > 0
            ? t('entry.noAllowedMatches')
            : t('entry.noMatches')}
        </p>
        {response.excludedMatches > 0 && (
          <p className="text-sm text-muted-foreground">
            {t('entry.excludedOnly', { count: response.excludedMatches })}
          </p>
        )}
      </>
    )

  const { microUsd } = response.cost
  return (
    <>
      {/* Plain text from the provider: never read as markup. */}
      <p className="whitespace-pre-wrap break-words">{response.answer}</p>
      {response.sources.length > 0 ? (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">{t('entry.sources')}</h3>
          <LetterList letters={response.sources} />
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">{t('entry.noSources')}</p>
      )}
      {response.excludedMatches > 0 && (
        <p className="text-sm text-muted-foreground">
          {t('entry.excluded', { count: response.excludedMatches })}
        </p>
      )}
      <details className="text-sm text-muted-foreground">
        <summary className="cursor-pointer">
          {t('entry.usedLetters', { count: response.usedLetters.length })}
        </summary>
        <div className="mt-2 grid gap-2">
          <LetterList letters={response.usedLetters} />
          <p>{t('entry.sentDetails')}</p>
          <p>
            {t('entry.provider', {
              provider: providerNames[response.provider],
              model: response.model,
            })}
          </p>
        </div>
      </details>
      <p className="text-sm text-muted-foreground">
        {microUsd === null
          ? t('entry.costUnknown')
          : t('entry.cost', { amount: formatMicroUsd(microUsd) })}
      </p>
    </>
  )
}

function LetterList({ letters }: { letters: QuestionLetter[] }) {
  const { t } = useTranslation('questions')
  return (
    <ul className="grid gap-2">
      {letters.map((letter) => (
        <li
          key={letter.documentId}
          className="flex min-w-0 flex-wrap gap-x-2 rounded-md border border-border px-3 py-2"
        >
          {/* A new tab keeps this page, and with it the answer. */}
          <ExternalLink
            href={`/ablage/${letter.documentId}`}
            className="font-medium break-words text-foreground underline"
          >
            {letter.subject ?? t('entry.noSubject')}
          </ExternalLink>
          <span className="break-words text-muted-foreground">
            {letter.senderName ?? t('entry.unknownSender')}
          </span>
          {letter.letterDate !== null && (
            <span className="text-muted-foreground">
              {formatDate(letter.letterDate)}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}
