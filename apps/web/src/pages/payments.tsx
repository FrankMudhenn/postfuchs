import {
  defaultPaymentSort,
  maxPaymentBatch,
  paymentSorts,
  type DeferResponse,
  type PaymentListItem,
  type PaymentListResponse,
  type PaymentReopen,
  type PaymentSort,
  type PaymentSettleResponse,
  type PaymentUndefer,
  type SettledPaymentStatus,
  type TaskItem,
  type TaskUndefer,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { TriangleAlertIcon } from 'lucide-react'
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import nothingToPay from '@/assets/nothing-to-pay.webp'
import { FormError } from '@/components/auth-form'
import { CrossedReminderNotice } from '@/components/crossed-reminder-notice'
import { DeferDialog, type DeferRequest } from '@/components/defer-dialog'
import { DeferralNotice } from '@/components/deferral-notice'
import { useSaveNotice } from '@/components/save-notice'
import { SeenConflictNotice } from '@/components/seen-conflict-notice'
import { TaskRow } from '@/components/task-row'
import { LetterDate } from '@/components/letter-date'
import {
  countLabel,
  SettleDialog,
  type SettleRequest,
  type SettledTransfer,
} from '@/components/settle-dialog'
import { TransferPart } from '@/components/transfer-details'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { DialogPresence } from '@/components/ui/dialog'
import { DateField } from '@/components/moment-fields'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { aiSettingsOptions } from '@/lib/ai-settings'
import { errorMessage, isGoneOrChanged, type ApiError } from '@/lib/api'
import { sendWhenOnline } from '@/lib/offline-write'
import { formatDate } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'
import {
  daysLabel,
  deferralReturnDate,
  deferChoicesQuery,
  dunningLabel,
  deletedLetterText,
  formatAmount,
  ibanWithoutSender,
  refreshPayments,
  formatTotals,
  openedLegacyText,
  openLegacyPayments,
  paidInCaseText,
  paymentActions,
  reopenedHint,
  paymentFilterKeys,
  paymentListParams,
  paymentListQuery,
  paymentSortLabels,
  reopenedText,
  settlementText,
  storedPaymentSort,
  storePaymentSort,
  sumPayable,
} from '@/lib/payments'
import {
  taskActions,
  taskCountLabel,
  taskDeferredText,
  useTaskAnchor,
} from '@/lib/tasks'
import { transferActions, transferHintText } from '@/lib/transfers'
import { cn } from '@/lib/utils'
import { RefLinks } from '@/pages/payment'

type UndoRequest = PaymentReopen & { transferId?: number }
type UndeferRequest =
  | { target: 'payment'; body: PaymentUndefer }
  | { target: 'task'; body: TaskUndefer }
type LastAction = { message: string } & (
  | { kind: 'settled'; body: UndoRequest }
  | ({ kind: 'deferred' } & UndeferRequest)
)

export function PaymentsPage() {
  const { t } = useTranslation(['payments', 'common'])
  const client = useQueryClient()
  const [search, setSearch] = useSearchParams()
  const settledView = search.get('ansicht') === 'erledigt'
  // A convenience per device, not part of the address.
  const [sort, setSort] = useState(storedPaymentSort)
  const params = paymentListParams(search)
  // The server sorts, so "Alle sichtbaren" follows the order shown.
  if (!settledView && sort !== defaultPaymentSort)
    params.set('sortierung', sort)
  const filters = params.toString()
  const list = useQuery(paymentListQuery(client, filters))
  const [data, registerDialog] = useListDuringDialogs(filters, list.data)
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set())
  const [request, setRequest] = useState<SettleRequest | null>(null)
  const [deferRequest, setDeferRequest] = useState<DeferRequest | null>(null)
  const [lastAction, setLastAction] = useState<LastAction | null>(null)
  // What did not happen stays on the page; only plain successes fade.
  const [kept, setKept] = useState('')
  const { notify } = useSaveNotice()
  const changing = useRef(false)
  const [conflict, setConflict] = useState<ApiError | null>(null)

  const items = data?.items ?? []
  const deferred = settledView ? [] : (data?.deferred ?? [])
  const crossedHints = settledView ? [] : (data?.crossedHints ?? [])
  const deferredTasks = settledView ? [] : (data?.deferredTasks ?? [])
  const hasDeferred = deferred.length + deferredTasks.length > 0
  // Payments and tasks in the order the server chose.
  const agenda = data?.agenda ?? []
  const paymentById = new Map(items.map((item) => [item.id, item]))
  const tasks = data?.tasks ?? []
  const taskById = new Map(tasks.map((task) => [task.id, task]))
  // One call per section: a task that moves between them once the list is
  // fresh (e.g. just put off from its letter) gets the focus where it is now.
  useTaskAnchor(settledView ? [] : tasks, { focus: true })
  useTaskAnchor(deferredTasks, { focus: true })
  // Only what is visible counts as chosen (filters may hide some).
  const chosen = items.filter((item) => selected.has(item.id))

  const undo = useMutation({
    networkMode: 'always',
    mutationFn: ({
      body: { transferId, ids, settledAt },
    }: {
      body: UndoRequest
      from: 'notice' | 'row'
    }) =>
      sendWhenOnline(() =>
        transferId === undefined
          ? paymentActions.reopen(client, { ids, settledAt })
          : transferActions.undo(client, transferId, ids),
      ),

    onSuccess: (result) => {
      setLastAction(null)
      report(reopenedText(result), result.superseded.length > 0)
    },
    onError: (error, { body: { transferId } }) => {
      if (transferId === undefined || !isGoneOrChanged(error)) {
        notify('error', errorMessage(error))
        return
      }
      setLastAction(null)
      setConflict(error)
      void refreshPayments(client)
    },
    onSettled: releaseChange,
  })
  const undefer = useMutation({
    networkMode: 'always',
    mutationFn: (action: UndeferRequest) =>
      sendWhenOnline(() =>
        action.target === 'task'
          ? taskActions.undefer(client, action.body)
          : paymentActions.undefer(client, action.body),
      ),

    onSuccess: (
      _result,
      { target, body: { ids, deferredAt, undo: isUndo } },
    ) => {
      setLastAction((action) =>
        action?.kind === 'deferred' &&
        action.target === target &&
        action.body.deferredAt === deferredAt &&
        ids.some((id) => action.body.ids.includes(id))
          ? null
          : action,
      )
      notify(
        'ok',
        target === 'task'
          ? // Undoing a change may keep the task put off, as before.
            isUndo
            ? t('paymentPage.deferralUndone')
            : t('overview.notices.taskBackInList')
          : !isUndo
            ? t('paymentPage.backInListNotice')
            : t('overview.notices.paymentsBackInList', {
                count: ids.length,
                payments: countLabel(ids.length),
              }),
      )
    },
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: releaseChange,
  })
  const openLegacy = useMutation({
    networkMode: 'always',
    mutationFn: (id: number) =>
      sendWhenOnline(() => openLegacyPayments(client, { ids: [id] })),

    onSuccess: (result, id) =>
      report(
        openedLegacyText(id, result.superseded),
        result.superseded.includes(id),
      ),
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: releaseChange,
  })

  const changePending =
    undo.isPending || undefer.isPending || openLegacy.isPending

  function releaseChange() {
    changing.current = false
  }

  function report(text: string, partial: boolean) {
    if (partial) {
      setKept(text)
      return
    }
    setKept('')
    notify('ok', text)
  }

  function startChange(mutate: () => void) {
    if (changing.current || changePending) return
    changing.current = true
    setKept('')
    mutate()
  }

  function showError(message: string) {
    notify('error', message)
  }

  function showSaved(message: string) {
    notify('ok', message)
  }

  function setFilter(key: (typeof paymentFilterKeys)[number], value: string) {
    setSearch(() => {
      const next = new URLSearchParams(window.location.search)
      if (value) next.set(key, value)
      else next.delete(key)
      return next
    })
    setSelected(new Set())
  }

  function onSettled(
    { ids, settledAt }: PaymentSettleResponse,
    status: SettledPaymentStatus,
    transfer?: SettledTransfer,
  ) {
    setSelected(new Set())
    setKept('')
    setLastAction({
      kind: 'settled',
      body: { ids, settledAt, transferId: transfer?.id },
      message: transfer
        ? t('overview.notices.markedPaidAsTransfer', {
            payments: countLabel(ids.length),
            amount: formatAmount(transfer.amountCents, transfer.currency),
          })
        : t(
            status === 'bezahlt'
              ? 'overview.notices.markedPaid'
              : 'overview.notices.markedNotPayable',
            { payments: countLabel(ids.length) },
          ),
    })
  }

  function onDeferred(
    result: DeferResponse,
    until: string,
    request: DeferRequest,
  ) {
    const { ids, deferredAt, backBeforeDeadline } = result
    const early = backBeforeDeadline.length
    const days = client.getQueryData(
      deferChoicesQuery(client).queryKey,
    )?.daysBeforeDeadline
    const beforeDeadline = days === undefined ? '' : ` ${daysLabel(days)}`
    if ('payments' in request) setSelected(new Set())
    setKept('')
    setLastAction({
      kind: 'deferred',
      target: 'task' in request ? 'task' : 'payment',
      body: { ids, deferredAt, undo: true },
      message:
        'task' in request
          ? taskDeferredText(request.task, result, until, days)
          : t('overview.notices.deferredUntil', {
              payments: countLabel(ids.length),
              date: formatDate(until),
            }) +
            (early > 0
              ? t('overview.notices.backBeforeDeadline', {
                  count: early,
                  payments: countLabel(early),
                  beforeDeadline,
                })
              : ''),
    })
  }

  function deferTask(task: TaskItem) {
    setDeferRequest({ task })
  }

  function toggle(id: number, on: boolean) {
    setSelected((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const selectionBarProps = {
    items,
    chosen,
    selectAll: (on: boolean) =>
      setSelected(new Set(on ? items.map(({ id }) => id) : [])),
  }
  const selectionDisabled =
    chosen.length === 0 || chosen.length > maxPaymentBatch
  const selectionActions = (
    <>
      <Button
        size="sm"
        disabled={selectionDisabled}
        onClick={() => setRequest({ status: 'bezahlt', payments: chosen })}
      >
        {t('overview.selection.markPaid')}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectionDisabled}
        onClick={() =>
          setRequest({ status: 'nicht_zu_bezahlen', payments: chosen })
        }
      >
        {t('paymentPage.markNotPayable')}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectionDisabled}
        onClick={() => setDeferRequest({ payments: chosen })}
      >
        {t('paymentPage.defer')}
      </Button>
    </>
  )

  const content = (
    <main className="mx-auto grid w-full max-w-6xl min-w-0 gap-4 px-4 py-5">
      <h1 className="text-2xl font-bold">{t('common:navigation.toDo')}</h1>
      {data && <Summary summary={data.summary} />}
      {data && data.summary.unreadLetters > 0 && (
        <UnreadNotice summary={data.summary} />
      )}

      <nav aria-label={t('overview.view.label')} className="flex gap-2">
        <Button
          variant={settledView ? 'outline' : 'default'}
          size="sm"
          aria-current={settledView ? undefined : 'page'}
          onClick={() => setFilter('ansicht', '')}
        >
          {t('status.open')}
        </Button>
        <Button
          variant={settledView ? 'default' : 'outline'}
          size="sm"
          aria-current={settledView ? 'page' : undefined}
          onClick={() => setFilter('ansicht', 'erledigt')}
        >
          {t('common:letterState.done')}
        </Button>
      </nav>

      <Filters
        search={search}
        senders={data?.senders ?? []}
        sort={settledView ? null : sort}
        setSort={(next) => {
          setSort(next)
          storePaymentSort(next)
        }}
        setFilter={setFilter}
        reset={() => {
          const next = new URLSearchParams()
          if (settledView) next.set('ansicht', 'erledigt')
          setSearch(next)
          setSelected(new Set())
        }}
      />

      <div role="status" className="grid gap-2 empty:hidden">
        {lastAction && (
          <p className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
            {lastAction.message}
            {lastAction.kind === 'settled' &&
              lastAction.body.transferId !== undefined && (
                <Link
                  to={`/ueberweisungen/${lastAction.body.transferId}`}
                  className="underline"
                >
                  {t('paymentPage.viewTransfer')}
                </Link>
              )}
            <Button
              variant="outline"
              size="sm"
              disabled={changePending}
              busy={
                lastAction.kind === 'settled'
                  ? undo.isPending && undo.variables.from === 'notice'
                  : undefer.isPending &&
                    undefer.variables.body === lastAction.body
              }
              busyLabel={t('transferPage.undoing')}
              onClick={() =>
                startChange(() => {
                  if (lastAction.kind === 'settled') {
                    undo.mutate({ body: lastAction.body, from: 'notice' })
                  } else {
                    undefer.mutate(lastAction)
                  }
                })
              }
            >
              {t('transferPage.undo')}
            </Button>
          </p>
        )}
        {kept && <p className="text-sm font-medium text-emerald-800">{kept}</p>}
      </div>
      <FormError message={list.isError ? errorMessage(list.error) : null} />

      <SeenConflictNotice
        error={conflict}
        onDismiss={() => setConflict(null)}
      />
      <section
        aria-label={t('overview.list.label')}
        className="grid min-w-0 gap-2"
      >
        {!settledView && items.length > 0 && (
          <SelectionBar position="top" {...selectionBarProps}>
            {selectionActions}
          </SelectionBar>
        )}
        {list.isPending ? (
          <p role="status">{t('transferPage.loadingPayments')}</p>
        ) : list.isError && !data ? null : (
            settledView ? items.length === 0 : agenda.length === 0
          ) ? (
          <div className="rounded-lg border border-frame bg-card p-4 text-sm text-muted-foreground">
            {settledView || hasDeferred ? (
              <p>
                {settledView
                  ? t('overview.list.noDoneItems')
                  : t('overview.list.onlyDeferred')}
              </p>
            ) : (
              <div className="grid justify-items-center gap-2 text-center">
                <img
                  src={nothingToPay}
                  width="480"
                  height="320"
                  alt=""
                  className="h-auto w-60"
                />
                <p>{t('overview.list.nothingToPay')}</p>
              </div>
            )}
          </div>
        ) : (
          <ul className="grid min-w-0 gap-2">
            {settledView
              ? items.map((item) => (
                  <SettledRow
                    key={item.id}
                    item={item}
                    disabled={changePending}
                    reopening={
                      (openLegacy.isPending &&
                        openLegacy.variables === item.id) ||
                      (undo.isPending &&
                        undo.variables.from === 'row' &&
                        undo.variables.body.ids[0] === item.id)
                    }
                    reopen={() =>
                      startChange(() => {
                        if (item.status === 'altbestand') {
                          openLegacy.mutate(item.id)
                        } else {
                          undo.mutate({
                            body: { ids: [item.id], settledAt: item.settledAt },
                            from: 'row',
                          })
                        }
                      })
                    }
                  />
                ))
              : agenda.map((entry) => {
                  if (entry.type === 'task') {
                    const task = taskById.get(entry.id)
                    return task ? (
                      <TaskRow
                        key={`t${entry.id}`}
                        task={task}
                        onConflict={setConflict}
                        onError={showError}
                        onSaved={showSaved}
                        onDefer={deferTask}
                      />
                    ) : null
                  }
                  const item = paymentById.get(entry.id)
                  return item ? (
                    <OpenRow
                      key={`p${item.id}`}
                      item={item}
                      checked={selected.has(item.id)}
                      onCheck={(on) => toggle(item.id, on)}
                    />
                  ) : null
                })}
          </ul>
        )}
      </section>
      {!settledView && (
        <SelectionBar position="bottom" {...selectionBarProps}>
          {selectionActions}
        </SelectionBar>
      )}
      {crossedHints.length > 0 && (
        <Card aria-labelledby="crossed-reminders" className="min-w-0">
          <CardHeader>
            <CardTitle id="crossed-reminders">
              {t('paymentPage.notices')}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            {crossedHints.map((hint) => (
              <CrossedReminderNotice
                key={hint.reminderPaymentId}
                hint={hint}
                onConflict={setConflict}
                onError={showError}
              />
            ))}
          </CardContent>
        </Card>
      )}
      {hasDeferred && (
        <DeferredItems
          items={deferred}
          tasks={deferredTasks}
          removing={changePending}
          active={
            undefer.isPending && !undefer.variables.body.undo
              ? undefer.variables
              : null
          }
          remove={(action) => startChange(() => undefer.mutate(action))}
          deferTask={deferTask}
          onConflict={setConflict}
          onError={showError}
          onSaved={showSaved}
        />
      )}
      <SettleDialog
        request={request}
        onClose={() => setRequest(null)}
        onSettled={onSettled}
        onConflict={setConflict}
      />
      <DeferDialog
        request={deferRequest}
        onClose={() => setDeferRequest(null)}
        onDeferred={onDeferred}
        onConflict={setConflict}
      />
    </main>
  )
  return (
    <DialogPresence.Provider value={registerDialog}>
      {content}
    </DialogPresence.Provider>
  )
}

// A refresh can move rows between separate lists (or remove them). Keep
// their dialogs and edits mounted until the last dialog closes.
function useListDuringDialogs(
  filters: string,
  data: PaymentListResponse | undefined,
) {
  const newest = useRef({ filters, data })
  const open = useRef(0)
  const [snapshot, setSnapshot] = useState<typeof newest.current | null>(null)
  useLayoutEffect(() => {
    newest.current = { filters, data }
  }, [filters, data])
  const registerDialog = useCallback(() => {
    if (open.current++ === 0) setSnapshot(newest.current)
    return () => {
      if (--open.current === 0) setSnapshot(null)
    }
  }, [])
  return [
    snapshot?.filters === filters ? snapshot.data : data,
    registerDialog,
  ] as const
}

function Summary({ summary }: { summary: PaymentListResponse['summary'] }) {
  const { t } = useTranslation('payments')
  const locale = formatLocale()
  const numberOptions = { useGrouping: false } as const
  const hasDeferred = summary.deferredCount + summary.taskDeferredCount > 0
  return (
    <section
      aria-label={t('overview.summary.label')}
      className={cn(
        'grid grid-cols-2 gap-3 sm:grid-cols-4',
        hasDeferred && 'md:grid-cols-5',
      )}
    >
      <Card className="col-span-2 grid min-w-0 content-start gap-0.5 p-3 wrap-anywhere sm:col-span-1">
        <span className="text-sm text-muted-foreground">
          {t('overview.summary.totalOpen')}
        </span>
        <strong className="text-2xl">{formatTotals(summary.totals)}</strong>
      </Card>
      <Card className="grid min-w-0 content-start gap-0.5 p-3 wrap-anywhere">
        <span className="text-sm text-muted-foreground">
          {t('overview.summary.openPayments')}
        </span>
        <strong className="text-2xl">
          {summary.openCount.toLocaleString(locale, numberOptions)}
        </strong>
      </Card>
      <Card className="grid min-w-0 content-start gap-0.5 p-3 wrap-anywhere">
        <span className="text-sm text-muted-foreground">
          {t('paymentPage.overdue')}
        </span>
        <strong
          className={cn(
            'text-2xl',
            summary.overdueCount > 0 && 'text-destructive',
          )}
        >
          {summary.overdueCount.toLocaleString(locale, numberOptions)}
        </strong>
      </Card>
      <Card className="grid min-w-0 content-start gap-0.5 p-3 wrap-anywhere">
        <strong className="font-semibold">
          {t('overview.summary.tasks', {
            total: summary.taskCount.toLocaleString(locale, numberOptions),
          })}
        </strong>
        {summary.taskOverdueCount > 0 && (
          <span className="text-sm text-destructive">
            {t('overview.summary.overdueTasks', {
              total: summary.taskOverdueCount.toLocaleString(
                locale,
                numberOptions,
              ),
            })}
          </span>
        )}
      </Card>
      {hasDeferred && (
        <Card className="grid min-w-0 content-start gap-0.5 p-3 wrap-anywhere">
          <span className="text-sm text-muted-foreground">
            {t('paymentPage.deferred')}
          </span>
          {summary.deferredCount > 0 && (
            <>
              <strong className="text-2xl">
                {formatTotals(summary.deferredTotals)}
              </strong>
              <span className="text-sm text-muted-foreground">
                {countLabel(summary.deferredCount)}
              </span>
            </>
          )}
          {summary.taskDeferredCount > 0 &&
            (summary.deferredCount > 0 ? (
              <span className="text-sm text-muted-foreground">
                {taskCountLabel(summary.taskDeferredCount)}
              </span>
            ) : (
              <strong className="text-2xl">
                {taskCountLabel(summary.taskDeferredCount)}
              </strong>
            ))}
        </Card>
      )}
    </section>
  )
}

/** Payments of letters the analysis has not read yet are still missing. */
function UnreadNotice({
  summary,
}: {
  summary: PaymentListResponse['summary']
}) {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const held = summary.pageLimitHeldLetters
  const waiting = summary.unreadLetters - held
  const { data: settings } = useQuery({
    ...aiSettingsOptions(client),
    enabled: waiting > 0,
  })
  const manual = settings?.analysis.automatic === false
  return (
    <>
      {held > 0 && (
        <p className="text-sm text-muted-foreground">
          {t('overview.unread.held', { count: held })}
        </p>
      )}
      {waiting > 0 &&
        (summary.waitingForKey ? (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm">
            <Trans
              t={t}
              i18nKey={
                manual
                  ? 'overview.unread.keyMissingManual'
                  : 'overview.unread.keyMissing'
              }
              count={waiting}
              components={{
                setupLink: (
                  <Link
                    to="/einstellungen/ki"
                    className="font-medium underline"
                  />
                ),
              }}
            />
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t(
              manual
                ? 'overview.unread.waitingForManual'
                : 'overview.unread.waiting',
              { count: waiting },
            )}
          </p>
        ))}
    </>
  )
}

function Filters({
  search,
  senders,
  sort,
  setSort,
  setFilter,
  reset,
}: {
  search: URLSearchParams
  senders: { id: number; name: string }[]
  /** Null in the settled view, which is always newest first. */
  sort: PaymentSort | null
  setSort: (sort: PaymentSort) => void
  setFilter: (key: (typeof paymentFilterKeys)[number], value: string) => void
  reset: () => void
}) {
  const { t } = useTranslation('payments')
  const id = useId()
  // A new round after "Filter zurücksetzen" also clears unreadable drafts.
  const [round, setRound] = useState(0)
  const active = ['absender', 'von', 'bis'].some((key) => search.get(key))
  return (
    <div
      role="search"
      aria-label={t('overview.filters.label')}
      className="grid min-w-0 gap-3 rounded-lg border border-frame bg-card p-3"
    >
      <div
        className={cn(
          'grid min-w-0 gap-3 sm:grid-cols-3',
          sort && 'sm:grid-cols-2 lg:grid-cols-4',
        )}
      >
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${id}-sender`}>{t('overview.filters.sender')}</Label>
          <NativeSelect
            id={`${id}-sender`}
            value={search.get('absender') ?? ''}
            onChange={(event) => setFilter('absender', event.target.value)}
          >
            <option value="">{t('overview.filters.all')}</option>
            {senders.map((sender) => (
              <option key={sender.id} value={sender.id}>
                {sender.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${id}-from`}>{t('overview.filters.from')}</Label>
          <DateField
            key={round}
            id={`${id}-from`}
            commitOnBlur
            buttonsFor={t('overview.filters.from')}
            value={search.get('von') ?? ''}
            onChange={(value) => setFilter('von', value)}
          />
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${id}-until`}>{t('overview.filters.until')}</Label>
          <DateField
            key={round}
            id={`${id}-until`}
            commitOnBlur
            buttonsFor={t('overview.filters.until')}
            value={search.get('bis') ?? ''}
            onChange={(value) => setFilter('bis', value)}
          />
        </div>
        {sort && (
          <div className="grid min-w-0 gap-1">
            <Label htmlFor={`${id}-sort`}>{t('overview.filters.sort')}</Label>
            <NativeSelect
              id={`${id}-sort`}
              value={sort}
              onChange={(event) => {
                const next = paymentSorts.find(
                  (value) => value === event.target.value,
                )
                if (next) setSort(next)
              }}
            >
              {paymentSorts.map((value) => (
                <option key={value} value={value}>
                  {paymentSortLabels[value]}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
      </div>
      {active && (
        <Button
          variant="link"
          size="sm"
          className="justify-self-start px-0"
          onClick={() => {
            setRound((current) => current + 1)
            reset()
          }}
        >
          {t('overview.filters.reset')}
        </Button>
      )}
    </div>
  )
}

/**
 * Bulk payment actions at the start of the list and, while payments are
 * selected, at the end.
 */
function SelectionBar({
  position,
  items,
  chosen,
  selectAll,
  children,
}: {
  position: 'top' | 'bottom'
  items: PaymentListItem[]
  chosen: PaymentListItem[]
  selectAll: (on: boolean) => void
  children: ReactNode
}) {
  const { t } = useTranslation('payments')
  const id = useId()
  const top = position === 'top'
  if (!top && chosen.length === 0) return null

  const all = chosen.length === items.length
  const tooMany = chosen.length > maxPaymentBatch
  return (
    <div
      aria-label={t(
        top
          ? 'overview.selection.label'
          : 'overview.selection.selectedPayments',
      )}
      role="group"
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card p-3"
    >
      {top && (
        <div className="flex items-center gap-2">
          <input
            id={id}
            type="checkbox"
            className="size-5 accent-primary"
            checked={all}
            ref={(element) => {
              if (element) element.indeterminate = chosen.length > 0 && !all
            }}
            onChange={(event) => selectAll(event.target.checked)}
          />
          <Label htmlFor={id}>{t('overview.selection.selectAll')}</Label>
        </div>
      )}
      <p className="mr-auto text-sm" aria-live={top ? 'polite' : undefined}>
        {chosen.length === 0
          ? t('overview.selection.noneSelected')
          : t('overview.selection.selected', {
              payments: countLabel(chosen.length),
              total: formatTotals(sumPayable(chosen)),
            })}
        {tooMany && (
          <span className="block font-medium text-red-800">
            {t('overview.selection.limit', { limit: maxPaymentBatch })}
          </span>
        )}
      </p>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  )
}

export function deferredSummaryText(
  items: PaymentListItem[],
  taskCount: number,
) {
  const payments =
    items.length > 0
      ? i18n.t('payments:overview.deferred.paymentsTotal', {
          payments: countLabel(items.length),
          total: formatTotals(sumPayable(items)),
        })
      : null
  const tasks = taskCount > 0 ? taskCountLabel(taskCount) : null
  return [payments, tasks]
    .filter(Boolean)
    .join(i18n.t('payments:overview.deferred.separator'))
}

function DeferredItems({
  items,
  tasks,
  removing,
  active,
  remove,
  deferTask,
  onConflict,
  onError,
  onSaved,
}: {
  items: PaymentListItem[]
  tasks: TaskItem[]
  removing: boolean
  active: UndeferRequest | null
  remove: (request: UndeferRequest) => void
  deferTask: (task: TaskItem) => void
  onConflict: (error: ApiError) => void
  onError: (message: string) => void
  onSaved: (message: string) => void
}) {
  const { t } = useTranslation('payments')
  const id = useId()
  const client = useQueryClient()
  const choices = useQuery({
    ...deferChoicesQuery(client),
    enabled: items.some(
      ({ deferral }) => deferral && deferral.returnsOn < deferral.until,
    ),
  })
  // Stable sort keeps the server's order within each kind on the same day.
  const entries = [
    ...items.map((item) => ({ type: 'payment' as const, item })),
    ...tasks.map((item) => ({ type: 'task' as const, item })),
  ].sort((a, b) =>
    (a.item.deferral?.returnsOn ?? '').localeCompare(
      b.item.deferral?.returnsOn ?? '',
    ),
  )
  return (
    <Card aria-labelledby={id} className="min-w-0">
      <CardHeader>
        <CardTitle id={id}>{t('paymentPage.deferred')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">
        <p className="text-sm text-muted-foreground">
          {deferredSummaryText(items, tasks.length)}
        </p>
        <ul className="grid min-w-0 gap-2">
          {entries.map(({ type, item }) =>
            type === 'payment' ? (
              <OpenRow
                key={`p${item.id}`}
                item={item}
                daysBeforeDeadline={choices.data?.daysBeforeDeadline}
                removing={removing}
                removingPayment={
                  active?.target === 'payment' &&
                  active.body.ids.includes(item.id)
                }
                onRemove={(deferredAt) =>
                  remove({
                    target: 'payment',
                    body: { ids: [item.id], deferredAt, undo: false },
                  })
                }
              />
            ) : (
              <TaskRow
                key={`t${item.id}`}
                task={item}
                onConflict={onConflict}
                onDefer={deferTask}
                onUndefer={(body) => remove({ target: 'task', body })}
                removing={removing}
                removingTask={
                  active?.target === 'task' && active.body.ids.includes(item.id)
                }
                onError={onError}
                onSaved={onSaved}
              />
            ),
          )}
        </ul>
      </CardContent>
    </Card>
  )
}

function OpenRow({
  item,
  checked,
  onCheck,
  daysBeforeDeadline,
  removing,
  removingPayment,
  onRemove,
}: {
  item: PaymentListItem
  checked?: boolean
  onCheck?: (on: boolean) => void
  daysBeforeDeadline?: number
  removing?: boolean
  removingPayment?: boolean
  onRemove?: (deferredAt: string) => void
}) {
  const { t } = useTranslation('payments')
  const amount = formatAmount(item.payableCents, item.currency)
  const dunning = dunningLabel(item.dunningLevel)
  const urgent = item.overdue || item.dunningLevel > 0
  const candidates = [...item.duplicates, ...item.relatedPaid]
  const [paidBefore] = candidates
  const reopenedAfter = reopenedHint(item)
  const { deferral } = item
  return (
    <li
      className={cn(
        'flex min-w-0 items-start gap-3 rounded-lg border bg-card p-3',
        urgent ? 'border-red-300 bg-red-50/40' : 'border-frame',
      )}
    >
      {onCheck && (
        <input
          type="checkbox"
          className="mt-1 size-5 shrink-0 accent-primary"
          aria-label={t('overview.rows.select', {
            recipient: item.recipient,
            amount,
          })}
          checked={checked}
          onChange={(event) => onCheck(event.target.checked)}
        />
      )}
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
          <Link
            to={`/zu-erledigen/${item.id}`}
            className="min-w-0 font-semibold break-words hover:underline"
          >
            {item.recipient}
          </Link>
          <strong className="text-right text-lg whitespace-nowrap">
            {amount}
            {item.payableCents !== item.amountCents && (
              <span className="block text-sm font-normal text-muted-foreground">
                {t('overview.rows.remainderOf', {
                  amount: formatAmount(item.amountCents, item.currency),
                })}
              </span>
            )}
          </strong>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm empty:hidden">
          {item.overdue && (
            <Badge variant="destructive">{t('paymentPage.overdue')}</Badge>
          )}
          {dunning && <Badge variant="destructive">{dunning}</Badge>}
          {(item.ibanWarning || ibanWithoutSender(item)) && (
            <Badge variant="destructive">
              {item.ibanWarning
                ? t('paymentPage.newBankDetails')
                : t('paymentPage.ibanWithoutSender')}
            </Badge>
          )}
        </div>
        <dl className="flex min-w-0 flex-wrap gap-x-5 gap-y-1 text-sm">
          <div className="flex min-w-0 flex-wrap gap-x-1.5">
            <dt className="text-muted-foreground">
              {t('overview.rows.deadline')}
            </dt>
            <dd className={cn(item.overdue && 'font-semibold text-red-800')}>
              {item.dueDate
                ? formatDate(item.dueDate)
                : t('overview.rows.noDeadline')}
            </dd>
          </div>
          <LetterDateEntry item={item} />
        </dl>
        {item.occasion && (
          <p className="text-sm break-words text-muted-foreground">
            {item.occasion}
          </p>
        )}
        <PaidInCaseLine item={item} />
        <SameFileLine item={item} />
        <DeferralNotice deferral={deferral} dueDate={item.dueDate} />
        {reopenedAfter && (
          <p className="text-sm font-medium text-red-800">
            {t('overview.rows.reopenedAfter', {
              settlement: settlementText(reopenedAfter),
            })}
          </p>
        )}
        {(paidBefore || item.possibleTransfers.length > 0) && (
          <div className="flex min-w-0 items-start gap-1 text-sm font-medium wrap-anywhere text-red-800 dark:text-red-300">
            <TriangleAlertIcon
              className="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
            {!paidBefore ? (
              <div>
                {t('overview.rows.possiblyPaid')}
                {/* Lines, not list items: each row of the list is one payment. */}
                {item.possibleTransfers.map((transfer) => (
                  <span key={transfer.id} className="block">
                    <Trans
                      t={t}
                      i18nKey="overview.rows.possibleTransfer"
                      values={{ hint: transferHintText(transfer) }}
                      components={{
                        transferLink: (
                          <Link
                            to={`/ueberweisungen/${transfer.id}`}
                            className="underline"
                          />
                        ),
                      }}
                    />
                  </span>
                ))}
              </div>
            ) : candidates.length === 1 ? (
              <span>
                <Trans
                  t={t}
                  i18nKey="overview.rows.similarPayment"
                  values={{ settlement: settlementText(paidBefore) }}
                  components={{ links: <RefLinks target={paidBefore} /> }}
                />
              </span>
            ) : (
              <div>
                {t('overview.rows.possiblyPaid')}
                {/* Lines, not list items: each row of the list is one payment. */}
                {candidates.map((candidate) => (
                  <span key={candidate.paymentId} className="block">
                    <Trans
                      t={t}
                      i18nKey="overview.rows.earlierPayment"
                      values={{
                        amount: formatAmount(
                          candidate.paidCents,
                          candidate.currency,
                        ),
                        settlement: settlementText(candidate),
                      }}
                      components={{ links: <RefLinks target={candidate} /> }}
                    />
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
        {onRemove && deferral?.state === 'zurueckgestellt' && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-sm">
            <span>
              {t('overview.deferred.returnsOn', {
                date: deferralReturnDate(deferral, daysBeforeDeadline),
              })}
            </span>
            {deferral.deadlineCleared && (
              <Badge variant="secondary">
                {t('paymentPage.deadlineCleared')}
              </Badge>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={removing}
              busy={removingPayment}
              busyLabel={t('paymentPage.endingDeferral')}
              onClick={() => onRemove(deferral.deferredAt)}
            >
              {t('paymentPage.endDeferral')}
            </Button>
          </div>
        )}
      </div>
    </li>
  )
}

/** Another open payment under the same reference; an unsure case (#75). */
function SameFileLine({ item }: { item: PaymentListItem }) {
  const { t } = useTranslation('payments')
  if (item.sameFileOpen.length === 0 && !item.caseUncertain) return null
  return (
    <p className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-sm">
      {item.caseUncertain && (
        <span className="block">{t('overview.rows.uncertainCase')}</span>
      )}
      {item.sameFileOpen.length > 0 && (
        <span className="block">
          <Trans
            t={t}
            i18nKey="overview.rows.sameFile"
            components={{
              payments: (
                <>
                  {item.sameFileOpen.map((other, index) => (
                    <span key={other.paymentId}>
                      {index > 0 && ', '}
                      <Link
                        to={`/zu-erledigen/${other.paymentId}`}
                        className="underline"
                      >
                        {other.letterDate
                          ? t('paymentPage.sameFileDatedLink', {
                              amount: formatAmount(
                                other.amountCents,
                                other.currency,
                              ),
                              date: formatDate(other.letterDate),
                            })
                          : formatAmount(other.amountCents, other.currency)}
                      </Link>
                    </span>
                  ))}
                </>
              ),
            }}
          />
        </span>
      )}
    </p>
  )
}

/** A reminder after a payment (#35): what was paid, what is probably open. */
function PaidInCaseLine({ item }: { item: PaymentListItem }) {
  const { t } = useTranslation('payments')
  const paid = item.paidInCase
  if (!paid) return null
  const money = (cents: number) => formatAmount(cents, item.currency)
  const suggestion = paid.suggestedRemainderCents
  if (item.remainder?.current)
    return (
      <p className="text-sm">
        {t('overview.rows.confirmedRemainder', {
          amount: money(item.payableCents),
          paid: paidInCaseText(paid, item.currency),
        })}
      </p>
    )
  return (
    <p className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-sm">
      {suggestion !== null ? (
        <>
          <Trans
            t={t}
            i18nKey="overview.rows.suggestedRemainder"
            values={{
              amount: money(item.amountCents),
              paid: paidInCaseText(paid, item.currency),
              remainder: money(suggestion),
            }}
            components={{
              strong: <strong />,
              confirmLink: (
                <Link to={`/zu-erledigen/${item.id}`} className="underline" />
              ),
            }}
          />
          {!paid.invoiceNumberMatches && t('overview.rows.invoiceMismatch')}
        </>
      ) : (
        t(
          !paid.invoiceNumberMatches
            ? 'overview.rows.paidInCaseWithInvoiceMismatch'
            : 'paymentPage.alreadyPaidInCase',
          {
            amount: money(paid.paidCents),
            paid: paidInCaseText(paid, item.currency),
          },
        )
      )}
    </p>
  )
}

function SettledRow({
  item,
  reopening,
  disabled,
  reopen,
}: {
  item: PaymentListItem
  reopening: boolean
  disabled: boolean
  reopen: () => void
}) {
  const { t } = useTranslation('payments')
  const legacy = item.status === 'altbestand'
  return (
    <li className="flex min-w-0 flex-wrap items-start gap-3 rounded-lg border border-frame bg-card p-3">
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
          <Link
            to={`/zu-erledigen/${item.id}`}
            className="min-w-0 font-semibold break-words hover:underline"
          >
            {item.recipient}
          </Link>
          <strong className="text-right whitespace-nowrap">
            {formatAmount(item.payableCents, item.currency)}
            {item.payableCents !== item.amountCents && (
              <span className="block text-sm font-normal text-muted-foreground">
                {t('overview.rows.remainderOf', {
                  amount: formatAmount(item.amountCents, item.currency),
                })}
              </span>
            )}
          </strong>
        </div>
        <p className="text-sm wrap-anywhere">
          {legacy ? (
            <Badge variant="secondary">{t('overview.rows.oldLetters')}</Badge>
          ) : (
            <>
              <Badge
                variant={item.status === 'bezahlt' ? 'success' : 'secondary'}
              >
                {t(
                  item.status === 'bezahlt'
                    ? 'status.paid'
                    : 'status.notPayable',
                )}
              </Badge>{' '}
              {item.settledBy
                ? t('paymentPage.settledBy', {
                    settlement: settlementText(item),
                    name: item.settledBy,
                  })
                : settlementText(item)}
            </>
          )}
        </p>
        <dl className="flex min-w-0 flex-wrap text-sm">
          <LetterDateEntry item={item} />
        </dl>
        {item.note && (
          <p className="text-sm break-words text-muted-foreground">
            {t('transferDetails.note', { note: item.note })}
          </p>
        )}
        {item.transfer && (
          <p className="text-sm text-muted-foreground">
            <TransferPart transfer={item.transfer} />
          </p>
        )}
        {item.occasion && (
          <p className="text-sm break-words text-muted-foreground">
            {item.occasion}
          </p>
        )}
      </div>
      {item.documentId === null ? (
        <p className="text-sm text-muted-foreground">
          {deletedLetterText(item.letterDeletedAt, item.letterInTrash)}
        </p>
      ) : (
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          busy={reopening}
          busyLabel={t('paymentPage.opening')}
          onClick={reopen}
        >
          {t(legacy ? 'paymentPage.open' : 'paymentPage.reopen')}
        </Button>
      )}
    </li>
  )
}

/** The letter date of a payment, as its own labelled entry. */
function LetterDateEntry({ item }: { item: PaymentListItem }) {
  const { t } = useTranslation('payments')
  return (
    <div className="flex min-w-0 flex-wrap gap-x-1.5">
      <dt className="text-muted-foreground">{t('overview.rows.letterDate')}</dt>
      <dd className="min-w-0 font-medium">
        <LetterDate
          letterDate={item.letterDate}
          state={item.letterDateState}
          receivedAt={item.receivedAt}
          compact
        />
      </dd>
    </div>
  )
}
