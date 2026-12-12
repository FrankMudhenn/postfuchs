import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import {
  type RelatedTask,
  type TaskDeferral,
  type TaskItem,
  type TaskStatus,
  type TaskUndefer,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { FormError } from '@/components/auth-form'
import { DeferralNotice } from '@/components/deferral-notice'
import { FollowUpForm } from '@/components/history-panel'
import { TaskDialog } from '@/components/task-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { errorMessage, isGoneOrChanged, type ApiError } from '@/lib/api'
import { sendWhenOnline } from '@/lib/offline-write'
import { formatLocale } from '@/lib/i18n'
import { formatDate, formatReceived, formatWeekday } from '@/lib/documents'
import { deferChoicesQuery } from '@/lib/payments'
import {
  canExportToCalendar,
  letterTaskPath,
  noteKindKeys,
  taskActions,
  taskAnchor,
  taskChangeKeys,
  taskDeferralReturnDate,
  taskKindKeys,
  taskStateKeys,
} from '@/lib/tasks'
import { cn } from '@/lib/utils'

export function TaskRow({
  task,
  onLetter = false,
  onConflict,
  onDefer,
  onUndefer,
  removing = false,
  removingTask = false,
  onError,
  onSaved,
}: {
  task: TaskItem
  onLetter?: boolean
  onConflict: (error: ApiError) => void
  onDefer?: (task: TaskItem) => void
  onUndefer?: (body: TaskUndefer) => void
  removing?: boolean
  removingTask?: boolean
  /** Pages with a save notice show errors and successes there. */
  onError?: (message: string) => void
  onSaved?: (message: string) => void
}) {
  const { t } = useTranslation(['tasks', 'letter'])

  const date = formatDate(task.dueOn)
  const weekday = task.dueOn ? formatWeekday(task.dueOn) : null
  const dueTime = task.kind === 'termin' ? task.dueTime : null
  const anchor = taskAnchor(task.id)
  const deferred =
    task.state === 'offen' && task.deferral?.state === 'zurueckgestellt'
      ? task.deferral
      : null
  const state = deferred
    ? t('row.deferred')
    : task.state === 'erledigt' && task.doneAt
      ? t('row.doneOn', { doneAt: formatReceived(task.doneAt) })
      : t(taskStateKeys[task.state])
  return (
    <li
      id={anchor}
      tabIndex={-1}
      aria-label={task.title}
      className={cn(
        'grid min-w-0 gap-2 rounded-lg border bg-card p-3 wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring',
        task.overdue
          ? 'border-red-300 bg-red-50/40'
          : onLetter
            ? 'border-border'
            : 'border-frame',
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
        <Badge variant="secondary">{t(taskKindKeys[task.kind])}</Badge>
        {onLetter && (
          <Badge variant={task.state === 'erledigt' ? 'success' : 'secondary'}>
            {state}
          </Badge>
        )}
        {task.source === 'ki' && (
          <Badge variant="secondary">{t('row.recognised')}</Badge>
        )}
        {task.dueUncertain && (
          <Badge variant="secondary">{t('row.uncertainDate')}</Badge>
        )}
        {task.overdue && (
          <Badge variant="destructive">
            {task.note ? t('row.overdueSince', { date }) : t('row.overdue')}
          </Badge>
        )}
        {task.note && (
          <span className="text-muted-foreground">
            {task.note.contactName
              ? t('row.noteWithContact', {
                  kind: t(`letter:${noteKindKeys[task.note.kind]}`),
                  name: task.note.contactName,
                })
              : t(`letter:${noteKindKeys[task.note.kind]}`)}
          </span>
        )}
      </div>
      <p className="font-medium whitespace-pre-wrap">{task.title}</p>
      <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-sm">
        <span
          className={cn(
            task.overdue && 'font-semibold text-red-800 dark:text-red-300',
          )}
        >
          {weekday && <span className="hidden sm:inline">{weekday}, </span>}
          {date ?? t('row.noDate')}
          {task.note && task.listed && !task.overdue && (
            <span className="ml-2">{t('row.dueToday')}</span>
          )}
        </span>
        {dueTime && (
          <span>
            {t('row.time', {
              time: /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(dueTime)
                ? new Date(`2000-01-01T${dueTime}:00Z`).toLocaleTimeString(
                    formatLocale(),
                    { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' },
                  )
                : dueTime,
            })}
          </span>
        )}
        {task.kind === 'termin' && task.place && <span>{task.place}</span>}
      </div>
      {!onLetter && <TaskLetterDetails task={task} />}
      <TaskHints task={task} />
      <DeferralNotice
        deferral={task.deferral}
        dueDate={task.dueOn}
        appointment={task.kind === 'termin'}
      />
      {deferred && (
        <TaskReturn
          deferral={deferred}
          appointment={task.kind === 'termin'}
          removing={removing}
          busy={removingTask}
          onRemove={
            onUndefer &&
            (() =>
              onUndefer({
                ids: [task.id],
                deferredAt: deferred.deferredAt,
                undo: false,
              }))
          }
        />
      )}
      {onLetter && task.state === 'offen' && (task.listed || deferred) && (
        <Link
          to={`/zu-erledigen#${anchor}`}
          className="justify-self-start text-sm text-primary underline underline-offset-4"
        >
          {t('row.showInToDo')}
        </Link>
      )}
      <TaskControls
        task={task}
        onConflict={onConflict}
        onDefer={onDefer}
        deferringDisabled={removing}
        onError={onError}
        onSaved={onSaved}
      />
    </li>
  )
}

function TaskReturn({
  deferral,
  appointment,
  removing,
  busy,
  onRemove,
}: {
  deferral: TaskDeferral
  appointment: boolean
  removing: boolean
  busy: boolean
  onRemove?: () => void
}) {
  const { t } = useTranslation('tasks')

  const client = useQueryClient()
  const choices = useQuery({
    ...deferChoicesQuery(client),
    enabled: deferral.returnsOn < deferral.until,
  })
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <span>
        {t('row.returns', {
          date: taskDeferralReturnDate(
            deferral,
            choices.data?.daysBeforeDeadline,
            appointment,
          ),
        })}
      </span>
      {deferral.deadlineCleared && (
        <Badge variant="secondary">{t('row.deadlineCleared')}</Badge>
      )}
      {onRemove && (
        <Button
          size="sm"
          variant="outline"
          disabled={removing}
          busy={busy}
          busyLabel={t('row.lifting')}
          onClick={onRemove}
        >
          {t('row.lift')}
        </Button>
      )}
    </div>
  )
}

function TaskLetterDetails({ task }: { task: TaskItem }) {
  const { t } = useTranslation('tasks')

  return (
    <dl className="flex min-w-0 flex-wrap gap-x-5 gap-y-1 text-sm">
      {task.sender && (
        <div className="flex min-w-0 flex-wrap gap-x-1.5">
          <dt className="text-muted-foreground">{t('row.sender')}</dt>
          <dd className="min-w-0">{task.sender.name}</dd>
        </div>
      )}
      {task.caseId !== null && (
        <div className="flex min-w-0 flex-wrap gap-x-1.5">
          <dt className="text-muted-foreground">{t('row.case')}</dt>
          <dd className="min-w-0">
            <Link
              to={`/ablage?vorgang=${task.caseId}`}
              className="underline-offset-4 hover:underline"
            >
              {task.caseTitle ?? t('row.unnamedCase', { caseId: task.caseId })}
            </Link>
          </dd>
        </div>
      )}
      <div className="flex min-w-0 flex-wrap gap-x-1.5">
        <dt className="text-muted-foreground">{t('row.letter')}</dt>
        <dd className="min-w-0">
          <Link
            to={`/ablage/${task.documentId}`}
            className="underline-offset-4 hover:underline"
          >
            {[formatDate(task.letterDate), task.occasion]
              .filter(Boolean)
              .join(t('row.letterDetailsSeparator')) || t('row.openLetter')}
          </Link>
        </dd>
      </div>
    </dl>
  )
}

function relatedDate(task: RelatedTask) {
  return formatDate(task.letterDate) ?? formatReceived(task.receivedAt)
}

function TaskHints({ task }: { task: TaskItem }) {
  const { t } = useTranslation('tasks')

  const { alsoIn, doneBefore, standsBehind, maybeSame } = task
  const linkClass = 'underline underline-offset-4'
  return (
    <div className="grid min-w-0 gap-1 text-sm empty:hidden">
      {alsoIn.map((other) => (
        <Link
          key={other.taskId}
          to={letterTaskPath(other.documentId, other.taskId)}
          className={linkClass}
        >
          {t('row.alsoIn', { date: relatedDate(other) })}
        </Link>
      ))}
      {doneBefore && (
        <p>
          <Link
            to={letterTaskPath(
              doneBefore.task.documentId,
              doneBefore.task.taskId,
            )}
            className={linkClass}
          >
            {t('row.alreadyDone', { date: formatDate(doneBefore.doneOn) })}
          </Link>{' '}
          {t('row.anotherReminder')}
        </p>
      )}
      {standsBehind && (
        <Link
          to={letterTaskPath(standsBehind.documentId, standsBehind.taskId)}
          className={linkClass}
        >
          {t('row.sameTask', { date: relatedDate(standsBehind) })}
        </Link>
      )}
      {maybeSame.map((other) => (
        <Link
          key={other.taskId}
          to={letterTaskPath(other.documentId, other.taskId)}
          className={linkClass}
        >
          {t('row.possibleDuplicate', { date: relatedDate(other) })}
        </Link>
      ))}
    </div>
  )
}

function TaskControls({
  task,
  onConflict,
  onDefer,
  deferringDisabled,
  onError,
  onSaved,
}: {
  task: TaskItem
  onConflict: (error: ApiError) => void
  onDefer?: (task: TaskItem) => void
  deferringDisabled: boolean
  onError?: (message: string) => void
  onSaved?: (message: string) => void
}) {
  const { t } = useTranslation(['tasks', 'common', 'letter'])

  const client = useQueryClient()
  const [moving, setMoving] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const changing = useRef(false)
  const change = useMutation({
    networkMode: 'always',
    mutationFn: (action: TaskStatus | 'delete') =>
      sendWhenOnline(() =>
        action === 'delete'
          ? taskActions.remove(client, task.id)
          : taskActions.setStatus(client, task, action),
      ),

    onSuccess: (_result, action) => {
      // The list may still show the task; „Wirklich löschen“ must not stay
      // armed for a second DELETE without a new confirmation.
      if (action === 'delete') setConfirming(false)
      onSaved?.(i18n.t(taskChangeKeys[action]))
    },
    onError: (error) => {
      if (!onError) return
      // A changed task is a conflict on the page, like its other actions.
      if (isGoneOrChanged(error)) onConflict(error)
      else onError(errorMessage(error))
    },
    onSettled: () => {
      changing.current = false
    },
  })

  function start(action: TaskStatus | 'delete') {
    if (changing.current) return
    changing.current = true
    change.mutate(action)
  }
  const noteLabel = task.note
    ? t('row.followUp', {
        kind: t(`letter:${noteKindKeys[task.note.kind]}`),
        dueOn: formatDate(task.dueOn),
      })
    : undefined
  return (
    <>
      <div className="flex flex-wrap items-start gap-2">
        {task.state === 'offen' ? (
          <>
            <Button
              size="sm"
              disabled={change.isPending}
              busy={change.isPending && change.variables === 'erledigt'}
              busyLabel={t('row.completing')}
              aria-label={
                noteLabel
                  ? t('row.completeNote', { noteLabel })
                  : t('row.completeTask', { title: task.title })
              }
              onClick={() => start('erledigt')}
            >
              {t('row.done')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={change.isPending}
              busy={change.isPending && change.variables === 'nicht_noetig'}
              busyLabel={t('row.markingUnneeded')}
              onClick={() => start('nicht_noetig')}
            >
              {t('row.unneeded')}
            </Button>
            {/* The server puts off only tasks open in fact: not a follow-up (with or without a note),
                not one standing back behind another letter's task. */}
            {onDefer && task.kind !== 'wiedervorlage' && !task.standsBehind && (
              <Button
                size="sm"
                variant="outline"
                disabled={change.isPending || deferringDisabled}
                aria-label={t('row.deferLabel', { title: task.title })}
                onClick={() => onDefer(task)}
              >
                {task.deferral?.state === 'zurueckgestellt'
                  ? t('row.editDeferral')
                  : t('row.defer')}
              </Button>
            )}
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={change.isPending}
            busy={change.isPending && change.variables === 'offen'}
            busyLabel={t('row.opening')}
            onClick={() => start('offen')}
          >
            {task.state === 'altbestand' ? t('row.open') : t('row.reopen')}
          </Button>
        )}
        {task.note ? (
          task.state === 'offen' && (
            <Button
              size="sm"
              variant="outline"
              aria-expanded={moving}
              aria-label={t('row.moveLabel', { noteLabel })}
              disabled={change.isPending}
              onClick={() => setMoving(!moving)}
            >
              {t('row.move')}
            </Button>
          )
        ) : (
          <TaskDialog
            documentId={task.documentId}
            task={task}
            onConflict={onConflict}
          />
        )}
        {canExportToCalendar(task) && (
          <Button asChild size="sm" variant="outline">
            <a
              href={`/api/tasks/${task.id}/calendar.ics`}
              download={`postfuchs-aufgabe-${task.id}.ics`}
              aria-label={t('row.exportLabel', {
                title: noteLabel ?? task.title,
              })}
            >
              {t('row.export')}
            </a>
          </Button>
        )}
        {confirming ? (
          <>
            <Button
              size="sm"
              variant="destructive"
              disabled={change.isPending}
              busy={change.isPending && change.variables === 'delete'}
              busyLabel={t('row.deleting')}
              onClick={() => start('delete')}
            >
              {t('row.confirmDelete')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={change.isPending}
              onClick={() => setConfirming(false)}
            >
              {t('row.keep')}
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={change.isPending}
            onClick={() => setConfirming(true)}
          >
            {t('common:actions.delete')}
          </Button>
        )}
      </div>
      {/* Only a hint (#151): the button works the same for private letters. */}
      {canExportToCalendar(task) && task.letterPrivate && (
        <p className="text-sm text-muted-foreground">
          {t('row.privateExport')}
        </p>
      )}
      {moving && task.note && task.state === 'offen' && (
        <FollowUpForm
          noteId={task.note.id}
          open
          onDone={() => setMoving(false)}
        />
      )}
      <FormError
        message={!onError && change.isError ? errorMessage(change.error) : null}
      />
    </>
  )
}
