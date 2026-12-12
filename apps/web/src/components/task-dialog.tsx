import { useTranslation } from 'react-i18next'
import {
  maxTaskPlaceLength,
  maxTaskTitleLength,
  taskKinds,
  type TaskItem,
  type TaskKind,
  type TaskUpdate,
} from '@postfuchs/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useRef, useState, type FormEvent } from 'react'
import { FormError } from '@/components/auth-form'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { DateField, TimeField } from '@/components/moment-fields'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { errorMessage, isSeenConflict, type ApiError } from '@/lib/api'
import { wallClockOf } from '@/lib/calendar'
import { taskActions, taskKindKeys } from '@/lib/tasks'
import { sendWhenOnline } from '@/lib/offline-write'

export function TaskDialog({
  documentId,
  task,
  onConflict,
}: { documentId: number } & (
  | { task?: undefined; onConflict?: undefined }
  | { task: TaskItem; onConflict: (error: ApiError) => void }
)) {
  const { t } = useTranslation('tasks')

  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  // Until the lists show the saved task, a new dialog would start from the
  // old values and the next change would fail as changed in the meantime.
  const [reloading, setReloading] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const conflicted = useRef(false)
  const label = task ? t('dialog.edit') : t('dialog.create')
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving || (next && reloading)) return
        if (next) conflicted.current = false
        setOpen(next)
      }}
    >
      <DialogTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          size="sm"
          variant="outline"
          aria-disabled={reloading || undefined}
          aria-busy={reloading || undefined}
          className="aria-disabled:opacity-50"
        >
          {task ? t('dialog.editButton') : label}
          {reloading && (
            <span className="sr-only">
              {' '}
              {/* Keep the space between the button label and the status. */}
              {t('dialog.refreshing')}
            </span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent
        closeDisabled={saving}
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          if (!conflicted.current) return
          event.preventDefault()
          trigger.current?.focus({ preventScroll: true })
        }}
      >
        <DialogTitle>{label}</DialogTitle>
        {open && (
          <TaskForm
            documentId={documentId}
            task={task}
            onSavingChange={setSaving}
            onDone={(refreshed) => {
              setOpen(false)
              if (!task) return
              setReloading(true)
              void refreshed.finally(() => setReloading(false))
            }}
            onConflict={(error) => {
              conflicted.current = true
              onConflict?.(error)
              setOpen(false)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function TaskForm({
  documentId,
  task,
  onSavingChange,
  onDone,
  onConflict,
}: {
  documentId: number
  task?: TaskItem
  onSavingChange: (saving: boolean) => void
  onDone: (refreshed: Promise<void>) => void
  onConflict: (error: ApiError) => void
}) {
  const { t } = useTranslation(['tasks', 'common'])

  const client = useQueryClient()
  const id = useId()
  const [seen] = useState<TaskUpdate['seen']>(() =>
    task
      ? {
          kind: task.kind,
          title: task.title,
          dueOn: task.dueOn,
          dueTime: task.dueTime,
          place: task.place,
        }
      : undefined,
  )
  const [kind, setKind] = useState<TaskKind>(task?.kind ?? 'sonstiges')
  const [title, setTitle] = useState(task?.title ?? '')
  const [dueOn, setDueOn] = useState(task?.dueOn ?? '')
  const [dueTime, setDueTime] = useState(task?.dueTime ?? '')
  const [place, setPlace] = useState(task?.place ?? '')
  const appointment = kind === 'termin'
  // "Jetzt" starts date and time afresh, also over an unreadable draft.
  const [round, setRound] = useState(0)
  const submitting = useRef(false)
  const save = useMutation({
    networkMode: 'always',
    mutationFn: () => {
      const fields = {
        kind,
        title: title.trim(),
        dueOn: dueOn || null,
        dueTime: appointment ? dueTime || null : null,
        place: appointment ? place.trim() || null : null,
      }
      return sendWhenOnline(() =>
        task
          ? taskActions.update(client, task.id, { ...fields, seen })
          : taskActions.create(client, { documentId, ...fields }),
      )
    },
    onSuccess: ({ refreshed }) => onDone(refreshed),
    onError: (error) => {
      if (task && isSeenConflict(error)) onConflict(error)
    },
    onSettled: () => {
      submitting.current = false
      onSavingChange(false)
    },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!title.trim() || submitting.current || save.isPending) return
    submitting.current = true
    onSavingChange(true)
    save.mutate()
  }

  return (
    <form className="grid min-w-0 gap-3" onSubmit={submit}>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${id}-kind`}>{t('dialog.kind')}</Label>
        <NativeSelect
          id={`${id}-kind`}
          value={kind}
          onChange={(event) => setKind(event.target.value as TaskKind)}
        >
          {taskKinds.map((value) => (
            <option key={value} value={value}>
              {t(taskKindKeys[value])}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${id}-title`}>{t('dialog.title')}</Label>
        <Input
          id={`${id}-title`}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={maxTaskTitleLength}
          required
        />
      </div>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-date`}>{t('dialog.date')}</Label>
          <DateField
            key={round}
            id={`${id}-date`}
            value={dueOn}
            onChange={setDueOn}
            onNow={
              appointment
                ? () => {
                    const now = wallClockOf(new Date())
                    setRound((current) => current + 1)
                    setDueOn(now.date)
                    setDueTime(now.time)
                  }
                : undefined
            }
            required={kind === 'wiedervorlage'}
          />
        </div>
        {appointment && (
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${id}-time`}>{t('dialog.time')}</Label>
            <TimeField
              key={round}
              id={`${id}-time`}
              value={dueTime}
              onChange={setDueTime}
            />
          </div>
        )}
      </div>
      {appointment && (
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-place`}>{t('dialog.place')}</Label>
          <Input
            id={`${id}-place`}
            value={place}
            onChange={(event) => setPlace(event.target.value)}
            maxLength={maxTaskPlaceLength}
          />
        </div>
      )}
      <FormError message={save.isError ? errorMessage(save.error) : null} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={!title.trim()}
          busy={save.isPending}
          busyLabel={t('common:saveNotice.saving')}
        >
          {task ? t('dialog.saveChanges') : t('dialog.create')}
        </Button>
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={save.isPending}>
            {t('common:actions.cancel')}
          </Button>
        </DialogClose>
      </div>
    </form>
  )
}
