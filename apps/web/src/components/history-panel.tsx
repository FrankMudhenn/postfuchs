import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import {
  contactPhonePattern,
  isRecordedHistoryEntryKind,
  maxContactNameLength,
  maxContactPhoneLength,
  documentTypeSchema,
  maxNoteLength,
  noteKinds,
  type FollowUp,
  type FollowUpChoice,
  type HistoryEntry,
  type HistoryLetter,
  type NoteKind,
  type NoteUpdate,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { FormError } from '@/components/auth-form'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { DateField, TimeField } from '@/components/moment-fields'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage, isSeenConflict, type ApiError } from '@/lib/api'
import { SeenConflictNotice } from '@/components/seen-conflict-notice'
import { today } from '@/lib/calendar'
import { historyEventText } from '@/lib/history-events'
import { documentTypeLabel, formatDate, formatReceived } from '@/lib/documents'
import {
  formatMoment,
  fromLocalInput,
  historyQuery,
  noteActions,
  toLocalInput,
  type HistoryScope,
} from '@/lib/notes'
import { cn } from '@/lib/utils'
import { sendWhenOnline } from '@/lib/offline-write'
import { noteKindKeys } from '@/lib/tasks'

/**
 * A letter as the history names it, e.g. "Mahnung vom 03.11.2026". Among
 * `others` with the same name the file name tells them apart.
 */
function letterLabel(
  letter: HistoryLetter,
  others: HistoryLetter[] = [],
): string {
  const docType = documentTypeSchema.safeParse(letter.docType).data
  const type = docType
    ? documentTypeLabel(docType)
    : i18n.t('letter:history.letter')
  const date = letter.letterDate
    ? formatDate(letter.letterDate)
    : formatReceived(letter.receivedAt)
  const name = i18n.t('letter:history.letterOn', { type, date })
  const twin = others.some(
    (other) => other.id !== letter.id && letterLabel(other) === name,
  )
  return twin
    ? i18n.t('letter:history.letterWithFile', {
        name,
        fileName: letter.fileName,
      })
    : name
}

type FollowUpValue = '' | '1' | '3' | '7' | 'datum'

const followUpOptions = [
  { value: '1', labelKey: 'history.tomorrow' },
  { value: '3', labelKey: 'history.inThreeDays' },
  { value: '7', labelKey: 'history.inAWeek' },
  { value: 'datum', labelKey: 'history.customDate' },
] as const

/**
 * Choosing a follow-up day. The server counts the days, so "morgen" means
 * tomorrow on the household's calendar, whatever the device's clock says.
 */
function FollowUpPicker({
  label,
  allowNone,
  onChange,
}: {
  label: string
  /** Offer "keine" (for a new note). */
  allowNone: boolean
  onChange: (choice: FollowUpChoice | null | undefined) => void
}) {
  const { t } = useTranslation('letter')

  const id = useId()
  const [value, setValue] = useState<FollowUpValue>('')
  const [date, setDate] = useState('')
  function update(next: FollowUpValue, nextDate: string) {
    setValue(next)
    setDate(nextDate)
    if (next === '') onChange(allowNone ? null : undefined)
    else if (next === 'datum') onChange(nextDate ? { on: nextDate } : undefined)
    else onChange({ inDays: Number(next) as 1 | 3 | 7 })
  }
  return (
    <div className="grid min-w-0 gap-2 sm:grid-cols-2">
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${id}-choice`}>{label}</Label>
        <NativeSelect
          id={`${id}-choice`}
          value={value}
          onChange={(event) =>
            update(event.target.value as FollowUpValue, date)
          }
        >
          <option value="">
            {allowNone ? t('history.none') : t('history.choose')}
          </option>
          {followUpOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.labelKey)}
            </option>
          ))}
        </NativeSelect>
      </div>
      {value === 'datum' && (
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-date`}>{t('history.followUpDate')}</Label>
          <DateField
            id={`${id}-date`}
            value={date}
            min={today()}
            minMessage={t('history.pastFollowUp')}
            onChange={(next) => update('datum', next)}
          />
        </div>
      )}
    </div>
  )
}

type Fields = {
  kind: NoteKind
  text: string
  contactName: string
  contactPhone: string
  /** Date and time on the server's clock; empty means now. */
  occurredAt: string
  /** The moment "Jetzt" filled in, kept while the fields still show it. */
  nowAt?: string
}

/** The moment the fields stand for (UTC, ISO), or null. */
function momentOf(values: Fields) {
  // Once a year a wall-clock time exists twice; "Jetzt" knows which.
  return values.nowAt && toLocalInput(values.nowAt) === values.occurredAt
    ? values.nowAt
    : fromLocalInput(values.occurredAt)
}

/** Date and time fields as one value; both empty is empty ("jetzt"). */
function joinMoment(date: string, time: string) {
  return date || time ? `${date}T${time}` : ''
}

function NoteFields({
  values,
  set,
  suggestedPhone,
  requireMoment,
}: {
  values: Fields
  set: (values: Partial<Fields>) => void
  suggestedPhone: string | null
  requireMoment: boolean
}) {
  const { t } = useTranslation('letter')

  const id = useId()
  const [occurredOn = '', occurredTime = ''] = values.occurredAt.split('T')
  // "Jetzt" starts both fields afresh, also over an unreadable draft.
  const [round, setRound] = useState(0)
  return (
    <>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${id}-kind`}>{t('history.kind')}</Label>
        <NativeSelect
          id={`${id}-kind`}
          value={values.kind}
          onChange={(event) => set({ kind: event.target.value as NoteKind })}
        >
          {noteKinds.map((kind) => (
            <option key={kind} value={kind}>
              {t(noteKindKeys[kind])}
            </option>
          ))}
        </NativeSelect>
      </div>
      {values.kind === 'telefonat' && (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${id}-contact`}>{t('history.contact')}</Label>
            <Input
              id={`${id}-contact`}
              value={values.contactName}
              maxLength={maxContactNameLength}
              autoComplete="off"
              onChange={(event) => set({ contactName: event.target.value })}
            />
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${id}-phone`}>{t('history.phone')}</Label>
            <Input
              id={`${id}-phone`}
              type="tel"
              inputMode="tel"
              value={values.contactPhone}
              maxLength={maxContactPhoneLength}
              pattern={contactPhonePattern}
              title={t('history.phoneHint')}
              autoComplete="off"
              placeholder={suggestedPhone ?? undefined}
              onChange={(event) => set({ contactPhone: event.target.value })}
            />
            {suggestedPhone && !values.contactPhone && (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="justify-self-start px-0"
                onClick={() => set({ contactPhone: suggestedPhone })}
              >
                {t('history.useSenderPhone')}
              </Button>
            )}
          </div>
        </div>
      )}
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${id}-text`}>{t('history.note')}</Label>
        <Textarea
          id={`${id}-text`}
          value={values.text}
          required
          maxLength={maxNoteLength}
          rows={3}
          onChange={(event) => set({ text: event.target.value })}
        />
      </div>
      <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={`${id}-when`}>{t('history.momentDate')}</Label>
          <DateField
            key={round}
            id={`${id}-when`}
            value={occurredOn}
            required={requireMoment || occurredTime !== ''}
            onChange={(date) =>
              set({ occurredAt: joinMoment(date, occurredTime) })
            }
            onNow={() => {
              const now = new Date()
              setRound((current) => current + 1)
              set({ occurredAt: toLocalInput(now), nowAt: now.toISOString() })
            }}
          />
        </div>
        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={`${id}-when-time`}>{t('history.momentTime')}</Label>
          <TimeField
            key={round}
            id={`${id}-when-time`}
            value={occurredTime}
            required={requireMoment || occurredOn !== ''}
            onChange={(time) =>
              set({ occurredAt: joinMoment(occurredOn, time) })
            }
          />
        </div>
        {!requireMoment && (
          <span className="text-xs text-muted-foreground sm:col-span-2">
            {t('history.nowHint')}
          </span>
        )}
      </div>
    </>
  )
}

const emptyFields: Fields = {
  kind: 'notiz',
  text: '',
  contactName: '',
  contactPhone: '',
  occurredAt: '',
}

function NewEntryForm({
  letters,
  preset,
  onDone,
}: {
  letters: HistoryLetter[]
  preset: number
  onDone: () => void
}) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const id = useId()
  const [documentId, setDocumentId] = useState(preset)
  // The list follows other tabs: a letter moved to another case meanwhile
  // must be chosen anew (the draft stays).
  const chosen = letters.find((letter) => letter.id === documentId)
  const [values, setValues] = useState<Fields>(emptyFields)
  const [followUp, setFollowUp] = useState<FollowUpChoice | null | undefined>(
    null,
  )
  const creating = useRef(false)
  const create = useMutation({
    networkMode: 'always',
    mutationFn: () =>
      sendWhenOnline(() =>
        noteActions.create(client, {
          documentId,
          kind: values.kind,
          text: values.text,
          contactName: values.kind === 'telefonat' ? values.contactName : null,
          contactPhone:
            values.kind === 'telefonat' ? values.contactPhone : null,
          occurredAt: momentOf(values),
          followUp: followUp ?? null,
        }),
      ),
    onSuccess: onDone,
    onSettled: () => {
      creating.current = false
    },
  })
  const unreadableMoment = values.occurredAt !== '' && momentOf(values) === null
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      creating.current ||
      create.isPending ||
      !chosen ||
      followUp === undefined ||
      !values.text.trim() ||
      unreadableMoment
    )
      return
    creating.current = true
    create.mutate()
  }
  return (
    <form
      aria-label={t('history.newEntry')}
      className="grid min-w-0 gap-3 rounded-md border border-border p-3"
      onSubmit={submit}
    >
      {/* Every note belongs to one letter; from a case or a payment the
          letter is preset and can be changed. */}
      {(letters.length > 1 || !chosen) && (
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-letter`}>{t('history.belongsTo')}</Label>
          <NativeSelect
            id={`${id}-letter`}
            value={chosen ? documentId : ''}
            onChange={(event) => setDocumentId(Number(event.target.value))}
          >
            {!chosen && <option value="">{t('history.choose')}</option>}
            {letters.map((letter) => (
              <option key={letter.id} value={letter.id}>
                {letterLabel(letter, letters)}
              </option>
            ))}
          </NativeSelect>
          {!chosen && (
            <span className="text-sm text-destructive">
              {t('history.letterMoved')}
            </span>
          )}
        </div>
      )}
      <NoteFields
        values={values}
        set={(next) => setValues((current) => ({ ...current, ...next }))}
        suggestedPhone={chosen?.phone ?? null}
        requireMoment={false}
      />
      <FollowUpPicker
        label={t('history.followUp')}
        allowNone
        onChange={setFollowUp}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={create.isPending || followUp === undefined || !chosen}
          busy={create.isPending}
          busyLabel={t('common:saveNotice.saving')}
        >
          {t('common:actions.save')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={create.isPending}
          onClick={onDone}
        >
          {t('common:actions.cancel')}
        </Button>
      </div>
      <FormError
        message={
          unreadableMoment
            ? t('history.missingMoment')
            : create.isError
              ? errorMessage(create.error)
              : null
        }
      />
    </form>
  )
}

function EditEntryForm({
  entry,
  kind,
  onDone,
  onConflict,
}: {
  entry: HistoryEntry
  kind: NoteKind
  onDone: () => void
  onConflict: (error: ApiError) => void
}) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const [seen] = useState<NonNullable<NoteUpdate['seen']>>(() => ({
    kind,
    text: entry.text,
    contactName: entry.contactName,
    contactPhone: entry.contactPhone,
    occurredAt: entry.occurredAt,
  }))
  const [values, setValues] = useState<Fields>({
    kind,
    text: entry.text,
    contactName: entry.contactName ?? '',
    contactPhone: entry.contactPhone ?? '',
    occurredAt: toLocalInput(entry.occurredAt),
  })
  const updating = useRef(false)
  const update = useMutation({
    networkMode: 'always',
    mutationFn: (occurredAt: string) =>
      sendWhenOnline(() =>
        noteActions.update(client, entry.id, {
          kind: values.kind,
          text: values.text,
          contactName: values.kind === 'telefonat' ? values.contactName : null,
          contactPhone:
            values.kind === 'telefonat' ? values.contactPhone : null,
          occurredAt,
          seen,
        }),
      ),
    onSuccess: onDone,
    onError: (error) => {
      if (!isSeenConflict(error)) return
      onConflict(error)
      onDone()
    },
    onSettled: () => {
      updating.current = false
    },
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (updating.current || update.isPending) return
    // Unchanged, the moment keeps its seconds (the field shows minutes);
    // "Jetzt" counts as a change even within the same minute.
    const occurredAt =
      !values.nowAt && values.occurredAt === toLocalInput(seen.occurredAt)
        ? seen.occurredAt
        : momentOf(values)
    if (!occurredAt || !values.text.trim()) return
    updating.current = true
    update.mutate(occurredAt)
  }
  return (
    <form
      aria-label={t('history.editEntry')}
      className="grid min-w-0 gap-3"
      onSubmit={submit}
    >
      <NoteFields
        values={values}
        set={(next) => setValues((current) => ({ ...current, ...next }))}
        suggestedPhone={entry.letter.phone}
        requireMoment
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={update.isPending}
          busy={update.isPending}
          busyLabel={t('common:saveNotice.saving')}
        >
          {t('history.saveChanges')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={update.isPending}
          onClick={onDone}
        >
          {t('common:actions.cancel')}
        </Button>
      </div>
      <FormError message={update.isError ? errorMessage(update.error) : null} />
    </form>
  )
}

/** The follow-up actions of a note in the history. */
function FollowUpActions({
  noteId,
  followUp,
  label,
}: {
  noteId: number
  followUp: FollowUp | null
  /** Names the note for screen readers, e.g. its kind and day. */
  label: string
}) {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const [moving, setMoving] = useState(false)
  const open = followUp !== null && followUp.doneAt === null
  const completing = useRef(false)
  const done = useMutation({
    networkMode: 'always',
    mutationFn: ({ on, version }: FollowUp) =>
      sendWhenOnline(() =>
        noteActions.completeFollowUp(client, noteId, {
          seen: { on, version },
        }),
      ),
    onSettled: () => {
      completing.current = false
    },
  })
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap gap-2">
        {open && (
          <Button
            size="sm"
            disabled={done.isPending}
            busy={done.isPending}
            busyLabel={t('history.completing')}
            aria-label={t('history.completeLabel', { label })}
            onClick={() => {
              if (completing.current || done.isPending) return
              completing.current = true
              done.mutate(followUp)
            }}
          >
            {t('history.done')}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          aria-expanded={moving}
          aria-label={t(
            open ? 'history.moveLabel' : 'history.setFollowUpLabel',
            { label },
          )}
          onClick={() => setMoving((current) => !current)}
        >
          {open ? t('history.move') : t('history.setFollowUp')}
        </Button>
      </div>
      {/* Mounted afresh each time, so no earlier choice is applied unseen. */}
      {moving && (
        <FollowUpForm
          noteId={noteId}
          open={open}
          onDone={() => setMoving(false)}
        />
      )}
      <FormError message={done.isError ? errorMessage(done.error) : null} />
    </div>
  )
}

export function FollowUpForm({
  noteId,
  open,
  onDone,
}: {
  noteId: number
  open: boolean
  onDone: () => void
}) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const [choice, setChoice] = useState<FollowUpChoice | null | undefined>(
    undefined,
  )
  const moving = useRef(false)
  const move = useMutation({
    networkMode: 'always',
    mutationFn: (next: FollowUpChoice) =>
      sendWhenOnline(() => noteActions.setFollowUp(client, noteId, next)),
    onSuccess: onDone,
    onSettled: () => {
      moving.current = false
    },
  })
  return (
    <form
      aria-label={
        open ? t('history.moveFollowUp') : t('history.setFollowUpTitle')
      }
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (!choice || moving.current || move.isPending) return
        moving.current = true
        move.mutate(choice)
      }}
    >
      <FollowUpPicker
        label={open ? t('history.newDay') : t('history.followUp')}
        allowNone={false}
        onChange={setChoice}
      />
      <Button
        type="submit"
        size="sm"
        className="justify-self-start"
        disabled={!choice || move.isPending}
        busy={move.isPending}
        busyLabel={t('common:saveNotice.saving')}
      >
        {t('history.apply')}
      </Button>
      <FormError message={move.isError ? errorMessage(move.error) : null} />
    </form>
  )
}

function FollowUpLine({ entry }: { entry: HistoryEntry }) {
  const { t } = useTranslation('letter')

  const followUp = entry.followUp
  if (!followUp) return null
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm">
      <span>{t('history.followUpOn', { date: formatDate(followUp.on) })}</span>
      {followUp.doneAt ? (
        <Badge variant="success">
          {followUp.doneBy
            ? t(followUp.notNeeded ? 'history.notNeededBy' : 'history.doneBy', {
                date: formatMoment(followUp.doneAt),
                name: followUp.doneBy,
              })
            : t(followUp.notNeeded ? 'history.notNeededOn' : 'history.doneOn', {
                date: formatMoment(followUp.doneAt),
              })}
        </Badge>
      ) : followUp.overdue ? (
        <Badge variant="destructive">{t('history.overdue')}</Badge>
      ) : followUp.due ? (
        <Badge variant="secondary">{t('history.dueToday')}</Badge>
      ) : null}
    </p>
  )
}

function EntryItem({
  entry,
  letters,
  currentDocumentId,
  onConflict,
}: {
  entry: HistoryEntry
  /** The letters of the history, to tell those of the same name apart. */
  letters: HistoryLetter[]
  /** The letter whose page shows the history, if any. */
  currentDocumentId: number | null
  onConflict: (error: ApiError) => void
}) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const removing = useRef(false)
  const remove = useMutation({
    networkMode: 'always',
    mutationFn: () =>
      sendWhenOnline(() => noteActions.remove(client, entry.id)),
    onSettled: () => {
      removing.current = false
    },
  })
  const editableKind = isRecordedHistoryEntryKind(entry.kind)
    ? null
    : entry.kind
  const recorded = editableKind === null
  const kindLabel = t(noteKindKeys[entry.kind])
  const label = t('history.entryLabel', {
    kindLabel,
    occurredAt: formatMoment(entry.occurredAt),
  })
  return (
    <li
      aria-label={label}
      className={cn(
        'grid min-w-0 gap-1.5 border-b border-border pb-3 last:border-b-0 last:pb-0',
        entry.followUp?.overdue && 'rounded-md border border-red-300 p-2',
      )}
    >
      {editing && editableKind ? (
        <EditEntryForm
          entry={entry}
          kind={editableKind}
          onDone={() => setEditing(false)}
          onConflict={onConflict}
        />
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            <Badge variant={recorded ? 'success' : 'secondary'}>
              {kindLabel}
            </Badge>
            <span>{formatMoment(entry.occurredAt)}</span>
            {recorded && <span>{t('history.recorded')}</span>}
            {entry.createdBy && (
              <span>{t('history.by', { name: entry.createdBy })}</span>
            )}
            <span>
              {entry.letter.id === currentDocumentId ? (
                <>{t('history.thisLetter')}</>
              ) : (
                <Trans
                  t={t}
                  i18nKey="history.forLetter"
                  components={{
                    letterLink: (
                      <Link
                        to={`/ablage/${entry.letter.id}`}
                        className="underline underline-offset-4"
                      >
                        {letterLabel(entry.letter, letters)}
                      </Link>
                    ),
                  }}
                />
              )}
            </span>
          </p>
          <p
            className={cn(
              'min-w-0 break-words whitespace-pre-wrap',
              recorded && 'text-sm text-muted-foreground',
            )}
          >
            {(entry.event && historyEventText(entry.event)) ?? entry.text}
          </p>
          {(entry.contactName || entry.contactPhone) && (
            <p className="min-w-0 text-sm break-words">
              {entry.contactName && (
                <>{t('history.withContact', { name: entry.contactName })}</>
              )}
              {entry.contactName && entry.contactPhone && ', '}
              {entry.contactPhone && (
                <a
                  href={`tel:${entry.contactPhone.replace(/[^0-9+]/gu, '')}`}
                  className="underline"
                >
                  {entry.contactPhone}
                </a>
              )}
            </p>
          )}
          <FollowUpLine entry={entry} />
          {entry.updatedAt && (
            <p className="text-xs text-muted-foreground">
              {entry.updatedBy
                ? t('history.editedBy', {
                    date: formatMoment(entry.updatedAt),
                    name: entry.updatedBy,
                  })
                : t('history.editedOn', {
                    date: formatMoment(entry.updatedAt),
                  })}
            </p>
          )}
          {!recorded && (
            <div className="grid min-w-0 gap-2">
              <FollowUpActions
                noteId={entry.id}
                followUp={entry.followUp}
                label={label}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="link"
                  className="px-0"
                  aria-label={t('history.editLabel', { label })}
                  onClick={() => setEditing(true)}
                >
                  {t('history.edit')}
                </Button>
                {confirming ? (
                  <>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={remove.isPending}
                      busy={remove.isPending}
                      busyLabel={t('history.deleting')}
                      onClick={() => {
                        if (removing.current || remove.isPending) return
                        removing.current = true
                        remove.mutate()
                      }}
                    >
                      {t('history.confirmDelete')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={remove.isPending}
                      onClick={() => setConfirming(false)}
                    >
                      {t('history.keep')}
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="link"
                    className="px-0 text-destructive"
                    aria-label={t('history.deleteLabel', { label })}
                    onClick={() => setConfirming(true)}
                  >
                    {t('common:actions.delete')}
                  </Button>
                )}
              </div>
              <FormError
                message={remove.isError ? errorMessage(remove.error) : null}
              />
            </div>
          )}
        </>
      )}
    </li>
  )
}

/**
 * The history of a case (#87): notes, calls, e-mails and letters written,
 * with follow-ups. Shown at every letter of the case, at its payments and
 * at the case in the filing. Notes never go to an AI provider.
 */
export function HistoryPanel({
  scope,
  description,
}: {
  scope: HistoryScope
  /** Says where a new entry goes, e.g. "Gilt für alle Briefe des Vorgangs." */
  description?: string
}) {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const history = useQuery(historyQuery(client, scope))
  const headingId = useId()
  const [adding, setAdding] = useState(false)
  const [conflict, setConflict] = useState<ApiError | null>(null)
  const entries = history.data?.entries ?? []
  const letters = history.data?.letters ?? []
  const preset = history.data?.defaultDocumentId ?? null
  const currentDocumentId = 'documentId' in scope ? scope.documentId : null
  return (
    <Card aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle id={headingId}>{t('history.title')}</CardTitle>
        {!adding && preset !== null && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('history.addEntry')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        <SeenConflictNotice
          error={conflict}
          onDismiss={() => setConflict(null)}
        />
        {description && (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
        {history.data && preset === null && (
          <p className="text-sm text-muted-foreground">
            {t('history.noLetter')}
          </p>
        )}
        {adding && preset !== null && (
          <NewEntryForm
            letters={letters}
            preset={preset}
            onDone={() => setAdding(false)}
          />
        )}
        {history.isError && <FormError message={errorMessage(history.error)} />}
        {history.isPending ? (
          <p role="status" className="text-sm">
            {t('history.loading')}
          </p>
        ) : !history.data ? null : entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('history.empty')}</p>
        ) : (
          <ul className="grid min-w-0 gap-3">
            {entries.map((entry) => (
              <EntryItem
                key={entry.id}
                entry={entry}
                letters={letters}
                currentDocumentId={currentDocumentId}
                onConflict={setConflict}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
