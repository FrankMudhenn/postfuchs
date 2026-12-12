import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import {
  documentTypes,
  documentTypeSchema,
  maxAutoProcessedPages,
  tagAssignmentSchema,
  type AnalysisPolicy,
  type DeferResponse,
  type DocumentDetail,
  type DocumentType,
  type DocumentUpdate,
  type ReanalysisClick,
  type TaskUndefer,
  type UserEditableField,
} from '@postfuchs/shared'
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { ArrowLeftIcon, ArrowRightIcon, Loader2Icon, XIcon } from 'lucide-react'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
  type SubmitEvent,
} from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import privateLetter from '@/assets/private-letter.webp'
import { AssignDialog, type AssignTarget } from '@/components/assign-dialog'
import {
  CaseAssignDialog,
  type CaseAssignTarget,
} from '@/components/case-assign-dialog'
import { DeferDialog, type DeferRequest } from '@/components/defer-dialog'
import { HistoryPanel } from '@/components/history-panel'
import { LeaveGuard } from '@/components/leave-guard'
import { TaskDialog } from '@/components/task-dialog'
import { SeenConflictNotice } from '@/components/seen-conflict-notice'
import { TaskRow } from '@/components/task-row'
import { FormError } from '@/components/auth-form'
import { CrossedReminderNotice } from '@/components/crossed-reminder-notice'
import { TrashDialog } from '@/components/trash-dialog'
import { LetterDate } from '@/components/letter-date'
import { LetterFolders } from '@/components/letter-folders'
import { DocumentPreview } from '@/components/document-preview'
import { PaymentDialogContent } from '@/components/payment-dialog'
import { PaymentForm } from '@/components/payment-form'
import { SaveNoticeScope, useSaveNotice } from '@/components/save-notice'
import { InstantSaveNote } from '@/components/settings-layout'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { LetterStateBadge } from '@/components/ui/letter-state-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { DateField } from '@/components/moment-fields'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { aiSettingsOptions, providerNames } from '@/lib/ai-settings'
import { readSettings, useAiSettingsState } from '@/lib/ai-settings-state'
import { ApiError, errorMessage } from '@/lib/api'
import { analysisErrorText, processingErrorText } from '@/lib/server-texts'
import { formatServerTime, today, wallClockOf } from '@/lib/calendar'
import { contractActions, contractsKey, contractTitle } from '@/lib/contracts'
import { confirmedMissingDetail } from '@/lib/detail-query'
import {
  analysisRequestKey,
  documentActions,
  documentQuery,
  documentStatusLabel,
  documentTypeLabel,
  filterOptionsQuery,
  formatDate,
  formatLetterAmount,
  formatReceived,
  letterTitle,
  setDocumentLegacy,
} from '@/lib/documents'
import { formatAnalysisCost } from '@/lib/analysis-cost'
import {
  deferChoicesQuery,
  paymentStatusLabel,
  paymentsKey,
} from '@/lib/payments'
import { reloadSavedQuery, useInstantSave } from '@/lib/instant-save'
import { filingPath, fromLetter, letterBackLink } from '@/lib/return-path'
import { taskActions, taskDeferredText, useTaskAnchor } from '@/lib/tasks'
import type { TrashMove } from '@/lib/trash'
import { useWideScreen } from '@/lib/use-wide-screen'
import { sendWhenOnline } from '@/lib/offline-write'

export function LetterPage() {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const { id: rawId } = useParams()
  const id = Number(rawId)
  const valid = Number.isSafeInteger(id) && id > 0
  const currentId = useRef<number | null>(null)
  const [move, setTrashMove] = useState<TrashMove | null>(null)
  const trashMove = move?.ids.includes(id) ? move : null
  const detail = documentQuery(client, id)
  const letter = useQuery({ ...detail, enabled: valid && !trashMove })
  const navigate = useNavigate()
  const error = letter.error ?? confirmedMissingDetail(client, detail.queryKey)
  const missing = error instanceof ApiError && error.status === 404
  const inTrash = missing && error.code === 'in-trash'
  const location = useLocation()
  const state = location.state as { returnTo?: unknown } | null
  const returnTo = filingPath(state?.returnTo)
  const back = letterBackLink(state?.returnTo)

  useLayoutEffect(() => {
    currentId.current = id
    return () => {
      currentId.current = null
    }
  }, [id])

  useEffect(() => {
    // The confirmed move removes the letter and its leave guard before navigating.
    if (trashMove)
      void navigate(returnTo, { replace: true, state: { trashMove } })
  }, [navigate, returnTo, trashMove])

  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-5 px-4 py-6">
      <Button
        variant="link"
        size="sm"
        className="justify-self-start px-0"
        asChild
      >
        <Link to={back.to} state={valid ? { letterId: id } : undefined}>
          <ArrowLeftIcon aria-hidden="true" />
          {back.label}
        </Link>
      </Button>
      <FormError
        message={
          !valid
            ? t('page.notFound')
            : error && !inTrash
              ? errorMessage(error)
              : null
        }
      />
      {trashMove ? null : inTrash ? (
        <Alert>
          <AlertDescription>
            <p>{t('page.inBin')}</p>
            <Link
              to="/papierkorb"
              className="font-medium text-primary underline"
            >
              {t('page.goToBin')}
            </Link>
          </AlertDescription>
        </Alert>
      ) : letter.data && !missing ? (
        // A notice that answers after leaving this letter names it.
        <SaveNoticeScope
          key={letter.data.id}
          name={t('page.quotedTitle', { title: letterTitle(letter.data) })}
        >
          <LetterView
            letter={letter.data}
            returnTo={state?.returnTo}
            onMoved={(move) => {
              if (currentId.current === id) setTrashMove(move)
            }}
          />
        </SaveNoticeScope>
      ) : valid && !error ? (
        <p role="status">{t('page.loading')}</p>
      ) : null}
    </main>
  )
}

function LetterView({
  letter,
  returnTo,
  onMoved,
}: {
  letter: DocumentDetail
  returnTo: unknown
  onMoved: (move: TrashMove) => void
}) {
  const { t } = useTranslation(['letter', 'common'])

  const wide = useWideScreen()
  const header = useRef<HTMLElement>(null)
  const paymentsCard = useRef<HTMLElement>(null)
  const assignButton = useRef<HTMLButtonElement>(null)
  const { notify } = useSaveNotice()
  const client = useQueryClient()
  const writes = useLetterWrites(letter.id, () =>
    client.invalidateQueries({
      queryKey: documentQuery(client, letter.id).queryKey,
    }),
  )
  const [detailsDirty, setDetailsDirty] = useState(false)
  const [tagDirty, setTagDirty] = useState(false)
  const [target, setTarget] = useState<AssignTarget | null>(null)
  const [confirmTrash, setConfirmTrash] = useState(false)
  const title = letterTitle(letter)
  return (
    <>
      <LeaveGuard dirty={detailsDirty || tagDirty} />
      <Card ref={header}>
        <CardHeader>
          <h1 className="min-w-0 flex-1 basis-52 text-2xl font-bold wrap-anywhere">
            {letter.sender && letter.docType ? (
              <Trans
                t={t}
                i18nKey="page.titleWithSender"
                values={{ type: documentTypeLabel(letter.docType) }}
                components={{
                  senderLink: (
                    <Link
                      to={`/absender/${letter.sender.id}`}
                      className="underline-offset-4 hover:underline focus-visible:underline"
                    >
                      {letter.sender.name}
                    </Link>
                  ),
                }}
              />
            ) : letter.sender ? (
              <Link
                to={`/absender/${letter.sender.id}`}
                className="underline-offset-4 hover:underline focus-visible:underline"
              >
                {letter.sender.name}
              </Link>
            ) : (
              title
            )}
          </h1>
          <div className="ml-auto flex min-w-0 flex-wrap justify-end gap-2">
            <Button
              ref={assignButton}
              variant="outline"
              disabled={writes.locked}
              onClick={() =>
                setTarget({ kind: 'sender', documentId: letter.id, title })
              }
            >
              {t('page.assignSender')}
            </Button>
            <Button
              variant="outline"
              // Waits for this page's own writes, not for "Analysieren" in
              // the filing (#293): a request arriving after the trash
              // carries the old revision and is refused.
              disabled={writes.locked}
              onClick={() => setConfirmTrash(true)}
            >
              {t('common:actions.delete')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-3">
          <OnBehalfNotice onBehalf={letter.onBehalf} />
          <div className="grid min-w-0 gap-x-8 gap-y-3 md:grid-cols-[fit-content(28rem)_minmax(0,1fr)]">
            <div className="grid min-w-0 content-start justify-items-start gap-3">
              <dl className="flex min-w-0 flex-wrap items-center gap-x-2 text-lg">
                <dt className="text-muted-foreground">
                  {t('page.letterDate')}
                </dt>
                <dd className="min-w-0 font-semibold">
                  <LetterDate
                    letterDate={letter.letterDate}
                    state={letter.letterDateState}
                    receivedAt={letter.receivedAt}
                  />
                </dd>
              </dl>
              <LetterStateBadge
                state={letter.letterState}
                showDoneDate
                paymentLinkState={fromLetter(letter.id, returnTo)}
                returnTo={returnTo}
              />
              <HeadPayments
                letter={letter}
                returnTo={returnTo}
                onShowAll={() => paymentsCard.current?.focus()}
              />
            </div>
            <LetterSummary summary={letter.summary} />
          </div>
        </CardContent>
      </Card>
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(22rem,2fr)] lg:grid-rows-[auto_1fr]">
        <div className="grid min-w-0 gap-5 lg:col-start-2 lg:row-start-1">
          <PaymentsPanel
            ref={paymentsCard}
            letter={letter}
            returnTo={returnTo}
          />
          <TasksPanel letter={letter} writes={writes} />
        </div>
        <LetterSection
          title={t('page.document')}
          className="lg:col-start-1 lg:row-span-2 lg:row-start-1"
        >
          <DocumentPreview letter={letter} wide={wide} />
        </LetterSection>
        <div className="grid min-w-0 content-start gap-5 lg:col-start-2 lg:row-start-2">
          <StatusPanel letter={letter} writes={writes} />
          <DetailsForm
            letter={letter}
            writes={writes}
            onDirtyChange={setDetailsDirty}
          />
          <LetterFolders letter={letter} writes={writes} />
          <TagsPanel
            letter={letter}
            writes={writes}
            onDirtyChange={setTagDirty}
          />
          <CasePanel letter={letter} returnTo={returnTo} writes={writes} />
          <HistoryPanel
            // The notes follow the letter into a case (also when the
            // analysis assigns one), so a new case loads the history anew.
            key={letter.case?.id ?? 'ohne-vorgang'}
            scope={{ documentId: letter.id }}
            description={
              letter.case
                ? t('page.historyForCase')
                : t('page.historyMovesWithLetter')
            }
          />
          <ContractsPanel letter={letter} writes={writes} />
        </div>
      </div>
      <AssignDialog
        target={target}
        mutationKey={writes.mutationKey}
        onClose={() => setTarget(null)}
        onAssigned={(message) => {
          blurClosingDialog()
          notify(
            'ok',
            message,
            assignButton.current?.isConnected
              ? assignButton.current
              : header.current,
          )
        }}
      />
      {confirmTrash && (
        <TrashDialog
          ids={[letter.id]}
          mutationKey={writes.mutationKey}
          onClose={() => setConfirmTrash(false)}
          onMoved={onMoved}
        />
      )}
    </>
  )
}

function LetterSection({
  title,
  mark,
  children,
  className,
  id,
  ref,
  tabIndex,
}: {
  title: string
  mark?: ReactNode
  children: ReactNode
  className?: string
  id?: string
  ref?: Ref<HTMLElement>
  tabIndex?: number
}) {
  const headingId = useId()
  return (
    <Card
      id={id}
      ref={ref}
      tabIndex={tabIndex}
      aria-labelledby={headingId}
      className={className}
    >
      <CardHeader className="justify-start">
        <CardTitle id={headingId}>{title}</CardTitle>
        {mark}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">{children}</CardContent>
    </Card>
  )
}

function blurClosingDialog() {
  const focused = document.activeElement
  if (focused instanceof HTMLElement && focused.closest('[role="dialog"]')) {
    focused.blur()
  }
}

function canRestoreFocus(anchor: HTMLElement) {
  const focused = document.activeElement
  return focused === anchor || focused === null || focused === document.body
}

type LetterWrite =
  | 'type'
  | 'legacy'
  | 'details'
  | 'add-tag'
  | `remove-tag-${number}`
  | `folder-${number}`
  | `allow-folder-${number}`
  | `detach-${number}`
  | 'retry'
  | 'undo-without-analysis'
  | 'process'
  | 'analyze'
  | 'reanalyze'
  | 'undefer'
  | `undefer-task-${number}`

/** Writes that keep the letter away from the AI provider. */
type PrivacyWrite = 'private' | 'without-analysis'

// Writes that replace or evict the cached letter detail share this lock,
// except for privacy actions. Writes that only invalidate queries can stay independent.
export function useLetterWrites(
  letterId: number,
  reload?: () => Promise<unknown>,
) {
  const { notify } = useSaveNotice()
  const client = useQueryClient()
  const runningAction = useRef<LetterWrite | null>(null)
  const [active, setActive] = useState<LetterWrite | null>(null)
  // Each privacy action only locks itself.
  const privacyRunning = useRef(new Set<PrivacyWrite>())
  const [privacyActive, setPrivacyActive] = useState<PrivacyWrite[]>([])
  const reloadAfterRun = useRef(false)
  const writeFilter = { mutationKey: ['letter-write', letterId], exact: true }
  // Without `exact`: matches both privacy actions of this letter.
  const privacyFilter = { mutationKey: ['letter-privacy', letterId] }
  const privacyKey = (action: PrivacyWrite) => [
    'letter-privacy',
    letterId,
    action,
  ]
  const writePending = useIsMutating(writeFilter) > 0
  const privacyPending = useIsMutating(privacyFilter) > 0
  const privatePending =
    useIsMutating({ mutationKey: privacyKey('private'), exact: true }) > 0
  const withoutAnalysisPending =
    useIsMutating({
      mutationKey: privacyKey('without-analysis'),
      exact: true,
    }) > 0
  // Keep the app from reloading for an update while the write is running.
  const mutation = useMutation({
    mutationKey: writeFilter.mutationKey,
    networkMode: 'always',
    mutationFn: (running: Promise<void>) => running,
  })
  const privateMutation = useMutation({
    mutationKey: privacyKey('private'),
    networkMode: 'always',
    mutationFn: (running: Promise<void>) => running,
  })
  const withoutAnalysisMutation = useMutation({
    mutationKey: privacyKey('without-analysis'),
    networkMode: 'always',
    mutationFn: (running: Promise<void>) => running,
  })

  async function run(action: LetterWrite, write: () => Promise<void>) {
    if (
      runningAction.current !== null ||
      privacyRunning.current.size > 0 ||
      client.isMutating(writeFilter) ||
      client.isMutating(privacyFilter)
    )
      return
    runningAction.current = action
    setActive(action)
    try {
      const running = write()
      running.catch(() => {})
      await mutation.mutateAsync(running)
    } finally {
      runningAction.current = null
      setActive(null)
      if (reloadAfterRun.current) {
        reloadAfterRun.current = false
        void reload?.()
      }
    }
  }

  /**
   * Keeping a letter away from the AI provider never waits for another
   * write: an automatic analysis could start meanwhile. Only a second
   * click on the same action is refused.
   */
  async function runPrivacy(action: PrivacyWrite, write: () => Promise<void>) {
    if (
      privacyRunning.current.has(action) ||
      client.isMutating({ mutationKey: privacyKey(action), exact: true })
    )
      return
    privacyRunning.current.add(action)
    setPrivacyActive((current) => [...current, action])
    // Whichever of two overlapping writes answers last may carry the letter
    // as it was before the other one, so the letter is read again after both.
    const overlapped =
      runningAction.current !== null || client.isMutating(writeFilter) > 0
    try {
      const running = write()
      running.catch(() => {})
      await (
        action === 'private' ? privateMutation : withoutAnalysisMutation
      ).mutateAsync(running)
    } finally {
      privacyRunning.current.delete(action)
      setPrivacyActive((current) => current.filter((item) => item !== action))
      if (runningAction.current !== null) reloadAfterRun.current = true
      else if (overlapped) void reload?.()
    }
  }

  function save(
    action: LetterWrite,
    write: () => Promise<unknown>,
    message: string,
    anchor: Element | null,
    card: RefObject<HTMLElement | null>,
    reload?: () => Promise<unknown>,
  ) {
    return run(action, async () => {
      try {
        await sendWhenOnline(write)
        notify('ok', message, anchor?.isConnected ? anchor : card.current)
      } catch (error) {
        notify(
          'error',
          errorMessage(error),
          anchor?.isConnected ? anchor : card.current,
        )
        await reload?.()
      }
    })
  }

  return {
    mutationKey: writeFilter.mutationKey,
    locked:
      active !== null ||
      privacyActive.length > 0 ||
      writePending ||
      privacyPending,
    /** Whether this privacy action is running; it locks only itself. */
    privacyBusy: (action: PrivacyWrite) =>
      privacyActive.includes(action) ||
      (action === 'private' ? privatePending : withoutAnalysisPending),
    /** The local action, if known, for the busy indicator. */
    active: active ?? privacyActive[0] ?? null,
    run,
    runPrivacy,
    save,
    isRunning: (action: LetterWrite | PrivacyWrite) =>
      runningAction.current === action ||
      privacyRunning.current.has(action as PrivacyWrite),
  }
}

type LetterWrites = ReturnType<typeof useLetterWrites>

type LetterPanelProps = { letter: DocumentDetail; writes: LetterWrites }

function OnBehalfNotice({
  onBehalf,
}: {
  onBehalf: DocumentDetail['onBehalf']
}) {
  const { t } = useTranslation('letter')

  if (!onBehalf) return null
  const { creditor, creditorCaseFound } = onBehalf

  if (creditor && creditorCaseFound) {
    return (
      <p className="text-sm wrap-anywhere">
        <Trans
          t={t}
          i18nKey="page.onBehalf"
          components={{
            letterLink: (
              <Link
                to={`/absender/${creditor.id}`}
                className="font-medium underline underline-offset-4"
              >
                {creditor.name}
              </Link>
            ),
          }}
        />
      </p>
    )
  }

  return (
    <Alert variant="destructive" className="min-w-0 wrap-anywhere">
      <AlertDescription>
        <p>
          {creditor
            ? t('page.noCreditorCase', { name: creditor.name })
            : t('page.unknownCreditor')}
        </p>
      </AlertDescription>
    </Alert>
  )
}

function missingKeyNotice(policy?: AnalysisPolicy) {
  if (!policy) return i18n.t('letter:page.missingKey')
  if (!policy.automatic) return i18n.t('letter:page.missingKeyManual')
  return policy.delayMinutes > 0
    ? i18n.t('letter:page.missingKeyDelay', { count: policy.delayMinutes })
    : i18n.t('letter:page.missingKeyAutomatic')
}

export function StatusPanel({ letter, writes }: LetterPanelProps) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const card = useRef<HTMLElement>(null)
  const held = letter.status === 'analyse-angehalten'
  const waitingForKey = letter.status === 'wartet-auf-schluessel'
  const { data: settings } = useQuery({
    ...aiSettingsOptions(client),
    enabled: held || waitingForKey,
  })
  // Refused (e.g. another tab changed the letter): show the letter as it is.
  const reload = () =>
    client.invalidateQueries({
      queryKey: documentQuery(client, letter.id).queryKey,
    })
  const locked = writes.locked
  return (
    <LetterSection title={t('page.status')} ref={card}>
      <div className="flex flex-wrap gap-1.5">
        <Badge
          variant={
            letter.status === 'fehler'
              ? 'destructive'
              : letter.status === 'fertig'
                ? 'success'
                : 'secondary'
          }
        >
          {documentStatusLabel(letter.status)}
        </Badge>
        {letter.source === 'privat' && <Badge>{t('page.private')}</Badge>}
        {letter.legacy && <Badge>{t('page.oldLetters')}</Badge>}
        {letter.qualityWarning && (
          <Badge variant="destructive">{t('page.unsureQuality')}</Badge>
        )}
      </div>
      {letter.analysisCost && (
        <p className="text-sm text-muted-foreground">
          {letter.analysisCost.runs > 1
            ? t('page.analysisCostWithRuns', {
                cost: formatAnalysisCost(letter.analysisCost),
                count: letter.analysisCost.runs,
              })
            : t('page.analysisCost', {
                cost: formatAnalysisCost(letter.analysisCost),
              })}
        </p>
      )}
      {letter.qualityWarning && (
        <p className="text-sm text-muted-foreground">
          {letter.qualityWarning === 'small'
            ? t('page.smallPhotos')
            : t('page.blurryPhotos')}{' '}
          {t('page.checkOcr')}
        </p>
      )}
      {letter.source === 'privat' && (
        <div className="flex items-center gap-3">
          {!letter.sentToProvider && (
            <img
              src={privateLetter}
              width="128"
              height="128"
              alt=""
              className="size-16 shrink-0"
            />
          )}
          <p className="text-sm text-muted-foreground">
            {letter.sentToProvider
              ? t('page.privateAfterSending')
              : t('page.privateLetter')}
          </p>
        </div>
      )}
      {waitingForKey && (
        <Alert>
          <AlertDescription>
            <p>{missingKeyNotice(settings?.analysis)}</p>
            <Link
              to="/einstellungen/ki"
              className="font-medium text-primary underline"
            >
              {t('page.settings')}
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {held && (
        <Alert>
          <AlertDescription>
            <p>
              {t('page.analysisOnHold')}
              {settings?.analysis.automatic === true &&
                t('page.automaticAfterHold')}
              {settings?.analysis.automatic === false &&
                t('page.manualAfterHold')}
            </p>
            <Link
              to="/einstellungen/ki"
              className="font-medium text-primary underline"
            >
              {t('page.settings')}
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {letter.status === 'fehler' && (
        <Alert variant="destructive">
          <AlertDescription>
            {processingErrorText(letter) ??
              analysisErrorText(
                letter.analysisErrorDetails,
                letter.analysisError,
              ) ??
              t('page.processingFailed')}
          </AlertDescription>
        </Alert>
      )}
      {(letter.canRetry || letter.canFileWithoutAnalysis) && (
        <div className="flex flex-wrap gap-2">
          {letter.canRetry && (
            <Button
              variant="outline"
              disabled={locked}
              busy={writes.active === 'retry'}
              busyLabel={t('page.retryingProcessing')}
              onClick={(event) => {
                const revision = letter.analysisRevision
                void writes.save(
                  'retry',
                  () => documentActions.retry(client, letter.id, revision),
                  t('page.retryStarted'),
                  event.currentTarget,
                  card,
                  reload,
                )
              }}
            >
              {t('common:actions.retry')}
            </Button>
          )}
          {letter.canFileWithoutAnalysis && (
            <Button
              variant="outline"
              // Never held up by other writes: it keeps the letter from the AI.
              disabled={writes.privacyBusy('without-analysis')}
              busy={writes.privacyBusy('without-analysis')}
              busyLabel={t('page.filingWithoutAnalysis')}
              onClick={(event) => {
                const anchor = event.currentTarget
                void writes.runPrivacy('without-analysis', async () => {
                  try {
                    await sendWhenOnline(() =>
                      documentActions.fileWithoutAnalysis(client, letter.id),
                    )
                    notify(
                      'ok',
                      t('page.filedWithoutAnalysis'),
                      anchor.isConnected ? anchor : card.current,
                    )
                  } catch (error) {
                    notify(
                      'error',
                      errorMessage(error),
                      anchor.isConnected ? anchor : card.current,
                    )
                    await reload()
                  }
                })
              }}
            >
              {t('page.fileWithoutAnalysis')}
            </Button>
          )}
        </div>
      )}
      {letter.filedWithoutAnalysis && (
        <Alert>
          <AlertDescription>
            <p>
              {letter.sentToProvider
                ? t('page.filedAfterSending')
                : t('page.filedWithoutSending')}
            </p>
            <Button
              variant="outline"
              disabled={locked}
              busy={writes.active === 'undo-without-analysis'}
              busyLabel={t('page.undoing')}
              onClick={(event) =>
                void writes.save(
                  'undo-without-analysis',
                  () =>
                    documentActions.undoFileWithoutAnalysis(client, letter.id),
                  t('page.undoneFilingWithoutAnalysis'),
                  event.currentTarget,
                  card,
                  reload,
                )
              }
            >
              {t('common:actions.undo')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <Reanalyze letter={letter} writes={writes} card={card} reload={reload} />
      {letter.heldPageCount !== null && (
        <>
          <p className="text-sm text-muted-foreground">
            {t('page.heldPages', {
              count: letter.heldPageCount,
              limit: maxAutoProcessedPages,
            })}
          </p>
          <Button
            className="justify-self-start"
            disabled={locked}
            busy={writes.active === 'process'}
            busyLabel={t('page.startingProcessing')}
            onClick={(event) => {
              const revision = letter.analysisRevision
              void writes.save(
                'process',
                () => documentActions.process(client, letter.id, revision),
                t('page.processingStarted'),
                event.currentTarget,
                card,
                reload,
              )
            }}
          >
            {t('page.processAnyway')}
          </Button>
        </>
      )}
      {(letter.source === 'scan' || writes.privacyBusy('private')) && (
        <AnalysisControls
          letter={letter}
          writes={writes}
          card={card}
          reload={reload}
        />
      )}
      <LegacyCheckbox letter={letter} writes={writes} />
    </LetterSection>
  )
}

function LegacyCheckbox({ letter, writes }: LetterPanelProps) {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const id = useId()
  const legacy = useInstantSave({
    saved: letter.legacy,
    save: async (next) => {
      await sendWhenOnline(() => setDocumentLegacy(client, letter.id, next))
      void client.invalidateQueries({ queryKey: paymentsKey })
      void client.invalidateQueries({ queryKey: contractsKey })
    },
    reload: () => reloadSavedQuery(client, documentQuery(client, letter.id)),
    successText: (next) =>
      i18n.t(
        next
          ? 'letter:page.addedToOldLetters'
          : 'letter:page.removedFromOldLetters',
      ),
    keptText: (saved) =>
      i18n.t(
        saved
          ? 'letter:page.staysInOldLetters'
          : 'letter:page.staysOutsideOldLetters',
      ),
  })
  const blocked = legacy.blocked || writes.locked

  return (
    <div className="grid gap-1">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="size-4 accent-primary aria-disabled:cursor-wait aria-disabled:opacity-70"
          checked={legacy.value}
          aria-disabled={blocked || undefined}
          aria-busy={legacy.pending || undefined}
          aria-describedby={id}
          onChange={(event) => {
            if (blocked) return
            const input = event.currentTarget
            const next = input.checked
            void writes.run('legacy', () => legacy.change(next, input))
          }}
        />
        {t('page.oldLetters')}
      </label>
      <p id={id} className="text-sm text-muted-foreground">
        {t('page.oldPaymentsDone')}
      </p>
      <InstantSaveNote {...legacy} />
    </div>
  )
}

type AnalysisControlProps = LetterPanelProps & {
  card: RefObject<HTMLElement | null>
  reload: () => Promise<unknown>
}

function AnalysisControls({
  letter,
  writes,
  card,
  reload,
}: AnalysisControlProps) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const providerNote = useId()
  const marking = writes.privacyBusy('private')
  // Under its own key, so trash in the filing waits for the answer too, also
  // after this page was left (#289, #291).
  const analyzeRequest = useMutation({
    mutationKey: [...analysisRequestKey, letter.id],
    networkMode: 'always',
    mutationFn: (revision: number) =>
      documentActions.analyze(client, letter.id, revision),
  })

  function markPrivate() {
    // Never held up by other writes: an automatic analysis could start meanwhile.
    void writes.runPrivacy('private', async () => {
      setError(null)
      try {
        // Offline it fails at once: the user must see it was not marked.
        await sendWhenOnline(() =>
          documentActions.markPrivate(client, letter.id),
        )
        setOpen(false)
        notify('ok', i18n.t('letter:page.markedPrivate'), card.current)
      } catch (error) {
        setError(errorMessage(error))
        await reload()
      }
    })
  }

  const waiting = letter.status === 'wartet'
  const manual = letter.status === 'nicht-analysiert'
  const until = letter.analysisWaitsUntil
    ? new Date(letter.analysisWaitsUntil)
    : null
  const clock =
    waiting && until && !Number.isNaN(until.getTime())
      ? wallClockOf(until)
      : null
  return (
    <>
      {clock && (
        <p className="text-sm text-muted-foreground">
          {clock.date === today()
            ? t('page.sendsToday', {
                time: formatServerTime(until!, {
                  hour: '2-digit',
                  minute: '2-digit',
                }),
              })
            : t('page.sendsOn', {
                date: formatServerTime(until!, {
                  day: '2-digit',
                  month: '2-digit',
                }),
                time: formatServerTime(until!, {
                  hour: '2-digit',
                  minute: '2-digit',
                }),
              })}
        </p>
      )}
      {manual && (
        <p className="text-sm text-muted-foreground">
          {t('page.automaticAnalysisOff')}
        </p>
      )}
      {(waiting || manual) && (
        <p id={providerNote} className="text-sm text-muted-foreground">
          {t('common:analysisAtSend')}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {(waiting || manual) && (
          <Button
            aria-describedby={providerNote}
            disabled={writes.locked}
            busy={writes.active === 'analyze'}
            busyLabel={t('page.startingAnalysis')}
            onClick={(event) => {
              const revision = letter.analysisRevision
              void writes.save(
                'analyze',
                () => analyzeRequest.mutateAsync(revision),
                t('page.analysisStarted'),
                event.currentTarget,
                card,
                reload,
              )
            }}
          >
            {waiting ? t('page.analyseNow') : t('page.analyse')}
          </Button>
        )}
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (writes.isRunning('private')) return
            if (next) {
              setError(null)
              void reload()
            }
            setOpen(next)
          }}
        >
          <DialogTrigger asChild>
            <Button variant={waiting || manual ? 'outline' : 'ghost'}>
              {t('page.makePrivate')}
            </Button>
          </DialogTrigger>
          <DialogContent closeDisabled={marking}>
            <DialogTitle>{t('page.makePrivateTitle')}</DialogTitle>
            <DialogDescription>
              {letter.sentToProvider
                ? t('page.confirmPrivateAfterSending')
                : t('page.confirmPrivate')}
            </DialogDescription>
            <FormError message={error} />
            <div className="flex flex-wrap justify-end gap-2">
              <DialogClose asChild>
                <Button variant="outline" disabled={marking}>
                  {t('common:actions.cancel')}
                </Button>
              </DialogClose>
              <Button
                disabled={marking}
                busy={marking}
                busyLabel={t('page.markingPrivate')}
                onClick={markPrivate}
              >
                {t('page.markPrivate')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </>
  )
}

/**
 * Sends a finished letter to the AI provider once more (#31), after asking:
 * it costs money. Letters from "privat" never get the button.
 */
function Reanalyze({ letter, writes, card, reload }: AnalysisControlProps) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const offered =
    letter.source === 'scan' &&
    letter.ocrStatus === 'complete' &&
    letter.analysisStatus === 'complete'
  const settings = useQuery({ ...aiSettingsOptions(client), enabled: offered })
  const [open, setOpen] = useState(false)
  const { notify } = useSaveNotice()
  const [error, setError] = useState<string | null>(null)
  const analyzing = writes.active === 'reanalyze'
  const state = useAiSettingsState(client)
  // Keep the choice shown in this dialog separate from background reads.
  const check = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (revision: number): Promise<ReanalysisClick> => {
      const current = await readSettings(client)
      return {
        revision,
        settings: {
          boot: current.served.boot,
          revision: current.revision,
          activeProvider: current.activeProvider,
        },
      }
    },
  })
  function refresh() {
    setError(null)
    check.mutate(letter.analysisRevision)
  }

  function reanalyze(click: ReanalysisClick) {
    void writes.run('reanalyze', async () => {
      setError(null)
      try {
        await sendWhenOnline(() =>
          documentActions.reanalyze(client, letter.id, click),
        )
        setOpen(false)
        notify('ok', i18n.t('letter:page.reanalysisStarted'), card.current)
      } catch (error) {
        check.reset()
        setError(errorMessage(error))
        await reload()
      }
    })
  }

  // Keep a refusal visible even if the reload takes away the action.
  if (!offered && !analyzing && !(open && error)) {
    if (open) setOpen(false)
    return null
  }
  const current = settings.data
  const ready = current?.analysisReady === true
  const click = check.data
  const confirmed =
    offered &&
    ready &&
    state === 'confirmed' &&
    click?.revision === letter.analysisRevision &&
    click.settings.boot === current.served.boot &&
    click.settings.revision === current.revision &&
    click.settings.activeProvider === current.activeProvider
  // Corrected details stay; depending on when they were corrected, the
  // analysis may change little else about the letter (apply-result.ts).
  const corrected = letter.userFields.some((field) =>
    ['sender', 'letter_date', 'doc_type', 'summary', 'case'].includes(field),
  )
  return (
    <div className="grid gap-2">
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (writes.isRunning('reanalyze')) return
          if (next) refresh()
          else check.reset()
          setOpen(next)
        }}
      >
        {/* As the dialog's trigger, the button gets the focus back. */}
        <DialogTrigger asChild>
          <Button
            variant="outline"
            className="justify-self-start"
            disabled={!ready || !offered}
          >
            {t('page.reanalyse')}
          </Button>
        </DialogTrigger>
        {settings.isError && !settings.data && (
          <p className="text-sm text-muted-foreground">
            {t('page.settingsFailed')}
          </p>
        )}
        {settings.data && !ready && (
          <p className="text-sm text-muted-foreground">
            {t('page.reanalysisNeedsKey')}{' '}
            <Link
              to="/einstellungen/ki"
              className="font-medium text-primary underline"
            >
              {t('page.settings')}
            </Link>
          </p>
        )}
        <DialogContent closeDisabled={analyzing}>
          <DialogTitle>{t('page.reanalyseTitle')}</DialogTitle>
          <DialogDescription aria-live="polite">
            {confirmed
              ? t('page.reanalysisDescription', {
                  provider: providerNames[click.settings.activeProvider],
                })
              : check.isPending
                ? t('common:actions.loading')
                : !ready && state === 'confirmed'
                  ? t('page.reanalysisNeedsKey')
                  : t('page.reanalysisUnclear')}
          </DialogDescription>
          {corrected && (
            <p className="text-sm text-muted-foreground">
              {t('page.reanalysisManualChanges')}
            </p>
          )}
          <FormError message={error} />
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline" disabled={analyzing}>
                {t('common:actions.cancel')}
              </Button>
            </DialogClose>
            {!confirmed && offered && (
              <Button
                variant="outline"
                disabled={analyzing}
                busy={check.isPending}
                busyLabel={t('common:actions.loading')}
                onClick={refresh}
              >
                {t('common:actions.reload')}
              </Button>
            )}
            <Button
              disabled={writes.locked || !confirmed}
              busy={analyzing}
              busyLabel={t('page.startingReanalysis')}
              onClick={() => confirmed && reanalyze(click)}
            >
              {t('page.confirmReanalyse')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ManualMark({
  field,
  letter,
}: {
  field: UserEditableField
  letter: DocumentDetail
}) {
  const { t } = useTranslation('letter')

  return letter.userFields.includes(field) ? (
    <Badge variant="secondary" className="px-2 py-0 text-xs">
      {t('page.manuallyEdited')}
    </Badge>
  ) : null
}

function Field({
  label,
  htmlFor,
  mark,
  children,
}: {
  label: string
  htmlFor: string
  mark: ReactNode
  children: ReactNode
}) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex items-center gap-2">
        <Label htmlFor={htmlFor}>{label}</Label>
        {mark}
      </div>
      {children}
    </div>
  )
}

function LetterTypeSelect({ letter, writes }: LetterPanelProps) {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const id = useId()
  const type = useInstantSave<DocumentType | null>({
    saved: letter.docType,
    save: (docType) =>
      sendWhenOnline(() =>
        documentActions.update(client, letter.id, { docType }),
      ),
    reload: () => reloadSavedQuery(client, documentQuery(client, letter.id)),
    successText: () => i18n.t('letter:page.typeSaved'),
    keptText: (saved) =>
      i18n.t('letter:page.typeUnchanged', {
        type: saved
          ? documentTypeLabel(saved)
          : i18n.t('letter:page.unknownType'),
      }),
  })
  const blocked = type.blocked || writes.locked

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Label htmlFor={id}>{t('page.type')}</Label>
      <NativeSelect
        id={id}
        className="w-auto max-w-full aria-disabled:cursor-wait aria-disabled:opacity-70"
        value={type.value ?? ''}
        aria-disabled={blocked || undefined}
        aria-busy={type.pending || undefined}
        onChange={(event) => {
          if (blocked) return
          const select = event.currentTarget
          const next = select.value
            ? documentTypeSchema.parse(select.value)
            : null
          void writes.run('type', () => type.change(next, select))
        }}
      >
        <option value="">{t('page.unknownType')}</option>
        {documentTypes.map((option) => (
          <option key={option} value={option}>
            {documentTypeLabel(option)}
          </option>
        ))}
      </NativeSelect>
      <ManualMark field="doc_type" letter={letter} />
      <InstantSaveNote {...type} />
    </div>
  )
}

function formValues(letter: DocumentDetail) {
  return {
    senderName: letter.sender?.name ?? '',
    letterDate: letter.letterDate ?? '',
    summary: letter.summary ?? '',
  }
}

type FormValues = ReturnType<typeof formValues>

function detailsChanges(values: FormValues, base: FormValues) {
  const update: DocumentUpdate = {}
  if (values.senderName.trim() !== base.senderName.trim())
    update.senderName = values.senderName
  if (values.letterDate !== base.letterDate)
    update.letterDate = values.letterDate || null
  if (values.summary.trim() !== base.summary.trim())
    update.summary = values.summary
  return update
}

type DraftPanelProps = LetterPanelProps & {
  onDirtyChange: (dirty: boolean) => void
}

export function DetailsForm({
  letter,
  writes,
  onDirtyChange,
}: DraftPanelProps) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const card = useRef<HTMLElement>(null)
  const options = useQuery(filterOptionsQuery(client))
  const id = useId()
  const fromServer = formValues(letter)
  // Compare corrections against the values that were shown when typing began.
  const [draft, setDraft] = useState<{
    base: FormValues
    values: FormValues
  } | null>(null)
  const values = draft?.values ?? fromServer
  const update = draft ? detailsChanges(values, draft.base) : {}
  const [unreadable, setUnreadable] = useState(false)
  const changed = Object.keys(update).length > 0
  const dirty = unreadable || changed
  const saving = writes.active === 'details'
  if (
    draft &&
    !dirty &&
    Object.keys(detailsChanges(fromServer, draft.base)).length > 0
  ) {
    setDraft(null)
  }

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!changed || unreadable) return
    const form = event.currentTarget
    void writes.run('details', async () => {
      try {
        await sendWhenOnline(() =>
          documentActions.update(client, letter.id, update),
        )
        setDraft(null)
        notify(
          'ok',
          i18n.t('letter:page.detailsSaved'),
          form.isConnected ? form : card.current,
        )
      } catch (error) {
        notify(
          'error',
          errorMessage(error),
          form.isConnected ? form : card.current,
        )
      }
    })
  }

  function changeDateReadability(unreadable: boolean) {
    setUnreadable(unreadable)
    if (unreadable)
      setDraft((current) => current ?? { base: fromServer, values: fromServer })
  }

  function set(key: keyof FormValues, value: string) {
    setDraft((current) => {
      const base = current?.base ?? fromServer
      return {
        base,
        values: { ...(current?.values ?? fromServer), [key]: value },
      }
    })
  }

  return (
    <Card ref={card}>
      <CardHeader>
        <CardTitle id={`${id}-heading`}>{t('page.details')}</CardTitle>
        {dirty && (
          <span className="rounded-md border border-yellow-800 bg-card px-2 py-1 text-sm text-yellow-900">
            <span aria-hidden="true">✎</span> {t('common:saveNotice.failed')}
          </span>
        )}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        <LetterTypeSelect letter={letter} writes={writes} />
        <form
          aria-labelledby={`${id}-heading`}
          className="grid min-w-0 gap-3"
          onSubmit={submit}
        >
          {/* Locked while saving, so nothing typed meanwhile is lost. */}
          <fieldset disabled={saving} className="grid min-w-0 gap-3">
            <Field
              label={t('page.sender')}
              htmlFor={`${id}-sender`}
              mark={<ManualMark field="sender" letter={letter} />}
            >
              <Input
                id={`${id}-sender`}
                list={`${id}-senders`}
                value={values.senderName}
                maxLength={200}
                autoComplete="off"
                onChange={(event) => set('senderName', event.target.value)}
              />
              <datalist id={`${id}-senders`}>
                {options.data?.senders.map(({ id: senderId, name }) => (
                  <option key={senderId} value={name} />
                ))}
              </datalist>
            </Field>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <Field
                label={t('page.date')}
                htmlFor={`${id}-date`}
                mark={<ManualMark field="letter_date" letter={letter} />}
              >
                <DateField
                  id={`${id}-date`}
                  value={values.letterDate}
                  showErrorWhileTyping
                  onChange={(value) => set('letterDate', value)}
                  onUnreadableChange={changeDateReadability}
                />
              </Field>
            </div>
            <Field
              label={t('page.summary')}
              htmlFor={`${id}-summary`}
              mark={<ManualMark field="summary" letter={letter} />}
            >
              <Textarea
                id={`${id}-summary`}
                value={values.summary}
                maxLength={2000}
                onChange={(event) => set('summary', event.target.value)}
              />
            </Field>
          </fieldset>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <dt>{t('page.received')}</dt>
            <dd>{formatReceived(letter.receivedAt)}</dd>
            <dt>{t('page.file')}</dt>
            <dd className="break-words">{letter.originalFileName}</dd>
          </dl>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={!changed || unreadable || writes.locked}
              busy={saving}
              busyLabel={t('common:saveNotice.saving')}
            >
              {t('common:actions.save')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

function TagsPanel({ letter, writes, onDirtyChange }: DraftPanelProps) {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const options = useQuery(filterOptionsQuery(client))
  const id = useId()
  const card = useRef<HTMLElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [tagId, setTagId] = useState<number>()
  const adding = writes.active === 'add-tag'
  const tooLong =
    tagId === undefined &&
    name.trim() !== '' &&
    !tagAssignmentSchema.safeParse({ newName: name }).success

  function changeName(next: string) {
    setName(next)
    const value = next.trim()
    // Remember the suggestion when picked, even if the list refreshes.
    const tags = options.data?.tags
    const match =
      tags?.find((tag) => tag.name === value) ??
      tags?.find((tag) => tag.name.toLowerCase() === value.toLowerCase())
    setTagId(match?.id)
    onDirtyChange(value !== '')
  }

  function addTag(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim() || tooLong) return
    void writes.save(
      'add-tag',
      async () => {
        await documentActions.addTag(client, letter.id, tagId ?? name.trim())
        changeName('')
      },
      i18n.t('letter:page.tagAdded'),
      event.nativeEvent.submitter,
      card,
    )
  }

  function removeTag(tagId: number, anchor: HTMLButtonElement) {
    void writes.run(`remove-tag-${tagId}`, async () => {
      try {
        await sendWhenOnline(() =>
          documentActions.removeTag(client, letter.id, tagId),
        )
        const restoreFocus = canRestoreFocus(anchor)
        if (document.activeElement === anchor) anchor.blur()
        notify('ok', i18n.t('letter:page.tagRemoved'), card.current)
        if (restoreFocus) field.current?.focus()
      } catch (error) {
        notify(
          'error',
          errorMessage(error),
          anchor.isConnected ? anchor : card.current,
        )
      }
    })
  }

  return (
    <LetterSection
      title={t('page.tags')}
      ref={card}
      mark={<ManualMark field="tags" letter={letter} />}
    >
      {letter.tags.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('page.noTags')}</p>
      ) : (
        <ul className="flex min-w-0 flex-wrap gap-1.5">
          {letter.tags.map((tag) => {
            const removing = writes.active === `remove-tag-${tag.id}`
            const Icon = removing ? Loader2Icon : XIcon
            return (
              <li key={tag.id}>
                <Badge variant="success" className="pr-1">
                  <span className="break-all">{tag.name}</span>
                  {tag.origin === 'user' && (
                    <span className="text-xs font-normal">
                      {t('page.manualTag')}
                    </span>
                  )}
                  <button
                    type="button"
                    className="rounded-full p-0.5 hover:bg-emerald-100 disabled:opacity-50"
                    aria-label={t('page.removeTag', { name: tag.name })}
                    aria-busy={removing || undefined}
                    disabled={writes.locked}
                    onClick={(event) => removeTag(tag.id, event.currentTarget)}
                  >
                    <Icon
                      className={
                        removing ? 'size-3.5 animate-spin' : 'size-3.5'
                      }
                      aria-hidden="true"
                    />
                  </button>
                </Badge>
              </li>
            )
          })}
        </ul>
      )}
      <form className="flex min-w-0 items-end gap-2" onSubmit={addTag}>
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor={`${id}-tag`}>{t('page.newTag')}</Label>
          <Input
            ref={field}
            id={`${id}-tag`}
            disabled={adding}
            list={`${id}-tags`}
            value={name}
            aria-invalid={tooLong}
            autoComplete="off"
            onChange={(event) => changeName(event.target.value)}
          />
          <FormError message={tooLong ? t('page.tagTooLong') : null} />
          <datalist id={`${id}-tags`}>
            {options.data?.tags.map(({ id: tagId, name: tagName }) => (
              <option key={tagId} value={tagName} />
            ))}
          </datalist>
        </div>
        <Button
          type="submit"
          variant="outline"
          disabled={writes.locked || tooLong}
          busy={adding}
          busyLabel={t('page.adding')}
        >
          {t('page.add')}
        </Button>
      </form>
    </LetterSection>
  )
}

/**
 * The letter's payments and the open ones of its case, each leading to its
 * page on the to-do list (#86). Shown above the letter, also on phones.
 */
type LetterPayment = DocumentDetail['payments'][number]

/** Amount, recipient, state and due date: the same in the head and the card. */
function PaymentLine({
  payment,
  letterId,
}: {
  payment: LetterPayment
  letterId: number
}) {
  const { t } = useTranslation('letter')

  return (
    <span className="grid min-w-0 gap-0.5">
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <strong>
          {formatLetterAmount(payment.amountCents, payment.currency)}
        </strong>
        <span className="min-w-0 break-words">
          {t('page.recipient', { name: payment.recipient })}
        </span>
        <Badge variant={payment.status === 'offen' ? 'default' : 'secondary'}>
          {paymentStatusLabel(payment.status)}
        </Badge>
      </span>
      <span className="text-sm text-muted-foreground empty:hidden">
        {[
          payment.dueDate
            ? t('page.paymentDue', { dueDate: formatDate(payment.dueDate) })
            : null,
          payment.documentId === letterId
            ? null
            : t('page.paymentFromOtherLetter'),
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </span>
  )
}

const headPaymentLimit = 3

/**
 * Whether the letter is paid, at a glance in the head of the page. Only on
 * wide screens: on a phone the payments card follows right below anyway.
 */
function HeadPayments({
  letter,
  returnTo,
  onShowAll,
}: {
  letter: DocumentDetail
  returnTo: unknown
  onShowAll: () => void
}) {
  const { t } = useTranslation('letter')

  const shown = letter.payments.slice(0, headPaymentLimit)
  const more = letter.payments.length - shown.length
  if (shown.length === 0) return null
  return (
    <div className="hidden min-w-0 gap-2 lg:grid">
      <ul
        aria-label={t('page.letterAndCasePayments')}
        className="grid min-w-0 gap-2"
      >
        {shown.map((payment) => (
          <li key={payment.id} className="min-w-0">
            <Link
              to={`/zu-erledigen/${payment.id}`}
              state={fromLetter(letter.id, returnTo)}
              className="block min-w-0 rounded-md underline-offset-4 hover:underline focus-visible:underline"
            >
              <PaymentLine payment={payment} letterId={letter.id} />
            </Link>
          </li>
        ))}
      </ul>
      {more > 0 && (
        <Button
          variant="link"
          className="h-auto justify-self-start p-0"
          onClick={onShowAll}
        >
          <Trans
            t={t}
            i18nKey="page.morePayments"
            count={more}
            components={{ label: <span className="sr-only" /> }}
          />
        </Button>
      )}
    </div>
  )
}

/** The summary as saved, to read only; it is edited in "Angaben". */
function LetterSummary({ summary }: { summary: string | null }) {
  const { t } = useTranslation('letter')

  const text = summary?.trim()
  if (!text) return null
  return (
    <dl className="grid min-w-0 content-start gap-1">
      <dt className="text-sm text-muted-foreground">
        {t('page.summaryLabel')}
      </dt>
      <dd className="min-w-0 whitespace-pre-line wrap-anywhere">{text}</dd>
    </dl>
  )
}

function PaymentsPanel({
  letter,
  returnTo,
  ref,
}: {
  letter: DocumentDetail
  returnTo: unknown
  ref?: Ref<HTMLElement>
}) {
  const { t } = useTranslation('letter')

  const [adding, setAdding] = useState(false)
  const [crossedConflict, setCrossedConflict] = useState<ApiError | null>(null)
  const ownPayment = letter.payments.find(
    (payment) => payment.documentId === letter.id,
  )
  return (
    // Focusable, so "+ N weitere" in the head can lead here.
    <LetterSection title={t('page.payments')} ref={ref} tabIndex={-1}>
      <SeenConflictNotice
        error={crossedConflict}
        onDismiss={() => setCrossedConflict(null)}
      />
      {letter.crossedOpened && ownPayment ? (
        <CrossedReminderNotice
          openedPaymentId={ownPayment.id}
          onConflict={setCrossedConflict}
        />
      ) : letter.crossedHint ? (
        <CrossedReminderNotice
          hint={letter.crossedHint}
          onConflict={setCrossedConflict}
        />
      ) : null}
      {letter.payments.length > 0 && (
        <ul className="grid min-w-0 gap-3">
          {letter.payments.map((payment) => {
            const open = payment.status === 'offen'
            return (
              <li
                key={payment.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2"
              >
                <PaymentLine payment={payment} letterId={letter.id} />
                <Button variant={open ? 'default' : 'outline'} asChild>
                  <Link
                    to={`/zu-erledigen/${payment.id}`}
                    state={fromLetter(letter.id, returnTo)}
                  >
                    {open ? t('page.payNow') : t('page.openPayment')}
                    <ArrowRightIcon aria-hidden="true" />
                  </Link>
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {ownPayment ? (
        <div className="grid gap-2">
          <p className="text-sm text-muted-foreground">
            {t('page.onePayment')}
          </p>
          <Button variant="outline" className="justify-self-start" asChild>
            <Link
              to={`/zu-erledigen/${ownPayment.id}?korrigieren=1`}
              state={fromLetter(letter.id, returnTo)}
            >
              {t('page.correctPayment')}
            </Link>
          </Button>
        </div>
      ) : (
        <>
          {letter.paymentDismissed && (
            <p className="text-sm text-muted-foreground">
              {t('page.removedPayment')}
            </p>
          )}
          <Dialog open={adding} onOpenChange={setAdding}>
            <DialogTrigger asChild>
              <Button variant="outline" className="justify-self-start">
                {t('page.addPayment')}
              </Button>
            </DialogTrigger>
            <PaymentDialogContent
              title={t('page.addPayment')}
              documentId={letter.id}
            >
              <PaymentForm
                documentId={letter.id}
                legacy={letter.legacy}
                onSaved={() => setAdding(false)}
              />
            </PaymentDialogContent>
          </Dialog>
        </>
      )}
    </LetterSection>
  )
}

function TasksPanel({ letter, writes }: LetterPanelProps) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const card = useRef<HTMLElement>(null)
  const { notify } = useSaveNotice()
  const [deferRequest, setDeferRequest] = useState<DeferRequest | null>(null)
  const [lastDeferral, setLastDeferral] = useState<{
    body: TaskUndefer
    message: string
  } | null>(null)
  const [conflict, setConflict] = useState<ApiError | null>(null)
  useTaskAnchor(letter.tasks, { section: true })

  function undefer(body: TaskUndefer, anchor = document.activeElement) {
    const action: LetterWrite = body.undo
      ? 'undefer'
      : `undefer-task-${body.ids[0] ?? 0}`
    void writes.run(action, async () => {
      try {
        await sendWhenOnline(() => taskActions.undefer(client, body))
        setLastDeferral((last) =>
          last?.body.deferredAt === body.deferredAt &&
          body.ids.some((id) => last.body.ids.includes(id))
            ? null
            : last,
        )
        if (
          anchor instanceof HTMLElement &&
          document.activeElement === anchor
        ) {
          anchor.blur()
        }
        notify(
          'ok',
          body.undo
            ? i18n.t('letter:page.undoDeferral')
            : i18n.t('letter:page.taskBack'),
          card.current,
        )
      } catch (error) {
        notify(
          'error',
          errorMessage(error),
          anchor?.isConnected ? anchor : card.current,
        )
      }
    })
  }

  function onDeferred(
    result: DeferResponse,
    until: string,
    request: DeferRequest,
  ) {
    if (!('task' in request)) return
    const { ids, deferredAt } = result
    setLastDeferral({
      body: { ids, deferredAt, undo: true },
      message: taskDeferredText(
        request.task,
        result,
        until,
        client.getQueryData(deferChoicesQuery(client).queryKey)
          ?.daysBeforeDeadline,
      ),
    })
  }

  return (
    <LetterSection id="aufgaben" ref={card} title={t('page.tasks')}>
      <SeenConflictNotice
        error={conflict}
        onDismiss={() => setConflict(null)}
      />
      {letter.tasks.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('page.noTasks')}</p>
      ) : (
        <>
          {lastDeferral &&
            letter.tasks.some(
              ({ id, state }) =>
                state === 'offen' && lastDeferral.body.ids.includes(id),
            ) && (
              <p
                role="status"
                className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
              >
                {lastDeferral.message}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={writes.locked}
                  busy={writes.active === 'undefer'}
                  busyLabel={t('page.undoing')}
                  onClick={(event) =>
                    undefer(lastDeferral.body, event.currentTarget)
                  }
                >
                  {t('common:actions.undo')}
                </Button>
              </p>
            )}
          <ul className="grid min-w-0 gap-2">
            {letter.tasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                onLetter
                onConflict={setConflict}
                onDefer={(task) => setDeferRequest({ task })}
                onUndefer={undefer}
                removing={
                  writes.locked && task.deferral?.state === 'zurueckgestellt'
                }
                removingTask={writes.active === `undefer-task-${task.id}`}
                onError={(message) => notify('error', message, card.current)}
                onSaved={(message) => notify('ok', message, card.current)}
              />
            ))}
          </ul>
        </>
      )}
      <div className="justify-self-start">
        <TaskDialog documentId={letter.id} />
      </div>
      <DeferDialog
        request={deferRequest}
        onClose={() => setDeferRequest(null)}
        onDeferred={onDeferred}
        onConflict={setConflict}
      />
    </LetterSection>
  )
}

function CasePanel({
  letter,
  returnTo,
  writes,
}: LetterPanelProps & { returnTo: unknown }) {
  const { t } = useTranslation('letter')

  const card = useRef<HTMLElement>(null)
  const assignButton = useRef<HTMLButtonElement>(null)
  const { notify } = useSaveNotice()
  const [target, setTarget] = useState<CaseAssignTarget | null>(null)
  const others = letter.case?.documents.filter(({ id }) => id !== letter.id)
  return (
    <LetterSection
      ref={card}
      title={t('page.case')}
      mark={<ManualMark field="case" letter={letter} />}
    >
      {letter.case ? (
        <>
          <p className="break-words">
            <Link
              to={`/ablage?vorgang=${letter.case.id}`}
              className="font-medium hover:underline"
            >
              {letter.case.title}
            </Link>{' '}
            <span className="text-sm text-muted-foreground">
              {t(
                letter.case.status === 'offen'
                  ? 'page.caseOpen'
                  : 'page.caseDone',
              )}
            </span>
          </p>
          {others && others.length > 0 ? (
            <ul
              aria-label={t('page.otherLetters')}
              className="grid gap-1.5 text-sm"
            >
              {others.map((other) => (
                <li key={other.id} className="min-w-0 break-words">
                  <Link
                    to={`/ablage/${other.id}`}
                    state={{ returnTo }}
                    className="hover:underline"
                  >
                    {other.letterDate
                      ? formatDate(other.letterDate)
                      : formatReceived(other.receivedAt)}
                    {' – '}
                    {[
                      other.docType ? documentTypeLabel(other.docType) : null,
                      other.senderName,
                    ]
                      .filter(Boolean)
                      .join(', ') || t('page.letter')}
                  </Link>
                  {other.summary && (
                    <span className="text-muted-foreground">
                      {' '}
                      · {other.summary}
                    </span>
                  )}{' '}
                  <LetterStateBadge
                    state={other.letterState}
                    paymentLinkState={fromLetter(letter.id, returnTo)}
                    returnTo={returnTo}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t('page.noOtherLetters')}
            </p>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t('page.noCase')}</p>
      )}
      <Button
        ref={assignButton}
        variant="outline"
        className="justify-self-start"
        aria-haspopup="dialog"
        disabled={writes.locked}
        onClick={() =>
          setTarget({
            documentId: letter.id,
            description: letterTitle(letter),
            currentCaseId: letter.case?.id ?? null,
            sender: letter.sender,
            allowRemove: true,
          })
        }
      >
        {t('page.assignCase')}
      </Button>
      <CaseAssignDialog
        target={target}
        mutationKey={writes.mutationKey}
        onClose={() => setTarget(null)}
        onAssigned={(message) => {
          blurClosingDialog()
          notify(
            'ok',
            message,
            assignButton.current?.isConnected
              ? assignButton.current
              : card.current,
          )
        }}
      />
    </LetterSection>
  )
}

function ContractsPanel({ letter, writes }: LetterPanelProps) {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const card = useRef<HTMLElement>(null)
  const assignButton = useRef<HTMLButtonElement>(null)
  const focusAfterDetach = useRef<HTMLButtonElement | null>(null)
  const { notify } = useSaveNotice()
  const [target, setTarget] = useState<AssignTarget | null>(null)

  useLayoutEffect(() => {
    // The assignment button can receive focus once the write lock is released.
    if (writes.locked) return
    const anchor = focusAfterDetach.current
    focusAfterDetach.current = null
    if (anchor && canRestoreFocus(anchor)) assignButton.current?.focus()
  }, [writes.locked])

  function detach(contractId: number, anchor: HTMLButtonElement) {
    void writes.run(`detach-${contractId}`, async () => {
      try {
        await sendWhenOnline(() =>
          contractActions.detach(client, letter.id, contractId),
        )
        if (canRestoreFocus(anchor)) focusAfterDetach.current = anchor
        if (document.activeElement === anchor) anchor.blur()
        notify('ok', i18n.t('letter:page.contractUnlinked'), card.current)
      } catch (error) {
        notify(
          'error',
          errorMessage(error),
          anchor.isConnected ? anchor : card.current,
        )
      }
    })
  }

  return (
    <LetterSection
      ref={card}
      title={t('page.contracts')}
      mark={<ManualMark field="contract" letter={letter} />}
    >
      {letter.contracts.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('page.noContract')}</p>
      ) : (
        <ul className="grid min-w-0 gap-1.5">
          {letter.contracts.map((contract) => (
            <li
              key={contract.id}
              className="flex min-w-0 flex-wrap items-center gap-2"
            >
              <Link
                to={`/vertraege/${contract.id}`}
                className="min-w-0 font-medium break-words hover:underline"
              >
                {contractTitle(contract)} – {contract.providerName}
              </Link>
              {contract.endedOn && (
                <Badge variant="secondary">{t('page.contractEnded')}</Badge>
              )}
              <Button
                variant="ghost"
                size="sm"
                disabled={writes.locked}
                busy={writes.active === `detach-${contract.id}`}
                busyLabel={t('page.unlinking')}
                aria-label={t('page.unlinkNamedContract', {
                  contract: contractTitle(contract),
                })}
                onClick={(event) => detach(contract.id, event.currentTarget)}
              >
                {t('page.unlink')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button
        ref={assignButton}
        variant="outline"
        className="justify-self-start"
        disabled={writes.locked}
        onClick={() =>
          setTarget({
            kind: 'contract',
            documentId: letter.id,
            title: letterTitle(letter),
          })
        }
      >
        {t('page.assignContract')}
      </Button>
      <AssignDialog
        target={target}
        mutationKey={writes.mutationKey}
        onClose={() => setTarget(null)}
        onAssigned={(message) => {
          blurClosingDialog()
          notify(
            'ok',
            message,
            assignButton.current?.isConnected
              ? assignButton.current
              : card.current,
          )
        }}
      />
    </LetterSection>
  )
}
