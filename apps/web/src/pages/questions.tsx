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
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { providerNames } from '@/lib/ai-settings'
import { formatMicroUsd } from '@/lib/analysis-cost'
import { ApiError, apiFetch, errorMessage, parseResponse } from '@/lib/api'
import { formatDate } from '@/lib/documents'

const questionsPath = '/api/questions'

// Errors the user can only fix in the AI settings.
const settingsErrors = new Set([
  'question-ai-key-missing',
  'question-held',
  'question-provider-auth',
  'question-model-unavailable',
])

type Entry = { id: number; question: string } & (
  | { state: 'pending' }
  | { state: 'done'; response: QuestionResponse }
  | { state: 'failed'; message: string; code: string | undefined }
)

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

  const busy = ask.isPending

  async function send(raw: string) {
    const text = raw.trim()
    if (!text) {
      input.current?.focus()
      return
    }
    if (running.current) return
    const controller = new AbortController()
    running.current = controller
    const entryId = nextId.current++
    setEntries((current) => [
      { id: entryId, question: text, state: 'pending' },
      ...current,
    ])
    const settle = (entry: Entry | null) =>
      setEntries((current) =>
        entry === null
          ? current.filter((item) => item.id !== entryId)
          : current.map((item) => (item.id === entryId ? entry : item)),
      )
    try {
      const response = await ask.mutateAsync({
        text,
        signal: controller.signal,
      })
      settle({ id: entryId, question: text, state: 'done', response })
      setQuestion((current) => (current.trim() === text ? '' : current))
      setFocusEntry(entryId)
    } catch (error) {
      if (controller.signal.aborted) {
        settle(null)
        input.current?.focus()
      } else {
        settle({
          id: entryId,
          question: text,
          state: 'failed',
          message: errorMessage(error),
          code: error instanceof ApiError ? error.code : undefined,
        })
        setFocusEntry(entryId)
      }
    } finally {
      if (running.current === controller) running.current = null
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void send(question)
  }

  function retry(entry: Entry) {
    setEntries((current) => current.filter((item) => item.id !== entry.id))
    void send(entry.question)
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
      {entries.length > 0 && (
        <div className="grid min-w-0 gap-4">
          {entries.map((entry) => (
            <EntryCard
              key={entry.id}
              entry={entry}
              focus={focusEntry === entry.id}
              onCancel={() => running.current?.abort()}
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
          <Link
            to={`/ablage/${letter.documentId}`}
            className="font-medium break-words text-foreground underline"
          >
            {letter.subject ?? t('entry.noSubject')}
          </Link>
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
