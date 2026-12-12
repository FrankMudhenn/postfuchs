import {
  documentTypeSchema,
  senderIdParamsSchema,
  senderKindSchema,
  senderKinds,
  senderReferenceKinds,
  senderReferenceKindSchema,
  senderUpdateSchema,
  senderUserFields,
  type SenderDetail,
  type SenderHistoryEntry,
  type SenderKind,
  type SenderReferenceKind,
  type SenderTransferEntry,
  type TransferCreate,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftIcon } from 'lucide-react'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import {
  AmountLanguageNotice,
  useAmountLanguageCheck,
} from '@/components/amount-language-check'
import { FormError } from '@/components/auth-form'
import { DialogHelp } from '@/components/dialog-help'
import { LeaveGuard, UnsavedChangesDialog } from '@/components/leave-guard'
import { DateField } from '@/components/moment-fields'
import { useSaveNotice } from '@/components/save-notice'
import { SenderPicker } from '@/components/sender-picker'
import { InstantSaveNote } from '@/components/settings-layout'
import { TransferNote } from '@/components/transfer-details'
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
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, errorMessage, isSeenConflict } from '@/lib/api'
import { sendWhenOnline } from '@/lib/offline-write'
import { today } from '@/lib/calendar'
import { documentTypeLabel, formatDate, formatReceived } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'
import { reloadSavedQuery, useInstantSave } from '@/lib/instant-save'
import { fromPage } from '@/lib/return-path'
import {
  deletedLetterText,
  formatAmount,
  formatIban,
  refreshPayments,
} from '@/lib/payments'
import {
  conflictingSenderId,
  senderActions,
  senderKindKeys,
  senderQuery,
  type SenderChoice,
} from '@/lib/senders'
import {
  invoiceCount,
  parseAmount,
  transferActions,
  unassignedText,
} from '@/lib/transfers'

const contactFields = [
  { key: 'address', maxLength: 500 },
  { key: 'phone', maxLength: 100 },
  { key: 'email', maxLength: 200 },
  { key: 'website', maxLength: 300 },
  { key: 'notes', maxLength: 5000 },
] as const
const senderTextFields = senderUserFields.filter((field) => field !== 'kind')

type PendingAction =
  | { kind: 'merge'; source?: SenderChoice; sourceId?: number }
  | { kind: 'split'; spelling: string }
  | { kind: 'iban'; iban: string }

const linkClass = 'font-medium underline-offset-4 hover:underline'

type SenderWrite =
  | 'kind'
  | 'details'
  | `dismiss-${number}`
  | `revoke-${string}`
  | 'add-reference'
  | `remove-reference-${number}`
  | 'transfer'
  | 'confirm'

function useSenderWrites() {
  const { notify } = useSaveNotice()
  const locked = useRef(false)
  const [active, setActive] = useState<SenderWrite | null>(null)
  // A mutation, so a running write keeps an app update from reloading.
  const writing = useMutation({
    networkMode: 'always',
    mutationFn: (running: Promise<void>) => running,
  })

  async function run(action: SenderWrite, write: () => Promise<void>) {
    // Sender writes can replace the same cached detail.
    if (locked.current) return
    locked.current = true
    setActive(action)
    try {
      // Started at once: forms read their fields before they are disabled.
      const running = write()
      running.catch(() => {})
      await writing.mutateAsync(running)
    } finally {
      locked.current = false
      setActive(null)
    }
  }

  function save(
    action: SenderWrite,
    write: () => Promise<unknown>,
    message: string,
    anchor: Element,
  ) {
    return run(action, async () => {
      try {
        await sendWhenOnline(write)
        notify('ok', message, anchor)
      } catch (error) {
        notify('error', errorMessage(error), anchor)
      }
    })
  }

  return { active, run, save }
}

type SenderWrites = ReturnType<typeof useSenderWrites>

export function SenderPage() {
  const params = useParams()
  return <SenderPageContent key={params.id} />
}

function SenderPageContent() {
  const { t } = useTranslation('senders')
  const client = useQueryClient()
  const params = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const { notify } = useSaveNotice()
  // Shown once: the notice is taken out of the history entry, so reloading
  // or going back and forth does not bring it back.
  const noticedEntry = useRef<string | null>(null)
  useEffect(() => {
    const message = location.state?.transferNotice
    if (typeof message !== 'string' || noticedEntry.current === location.key)
      return
    noticedEntry.current = location.key
    notify('ok', message)
    void navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: null,
    })
  }, [location, navigate, notify])
  const id = senderIdParamsSchema.safeParse({ id: params.id }).data?.id
  const sender = useQuery({
    ...senderQuery(client, id ?? 0),
    enabled: id !== undefined,
  })

  const missing =
    sender.error instanceof ApiError && sender.error.status === 404

  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-5 px-4 py-6 wrap-anywhere">
      <Button
        asChild
        variant="link"
        size="sm"
        className="justify-self-start px-0"
      >
        <Link to="/absender">
          <ArrowLeftIcon aria-hidden="true" />
          {t('detail.page.back')}
        </Link>
      </Button>
      {sender.data && !missing ? (
        <>
          <FormError
            message={sender.isError ? errorMessage(sender.error) : null}
          />
          <SenderView key={sender.data.id} sender={sender.data} />
        </>
      ) : id === undefined || sender.isError ? (
        <FormError
          message={
            id === undefined
              ? t('detail.page.notFound')
              : errorMessage(sender.error)
          }
        />
      ) : (
        <p role="status">{t('detail.page.loading')}</p>
      )}
    </main>
  )
}

function SenderView({ sender }: { sender: SenderDetail }) {
  const { t } = useTranslation('senders')
  const [editing, setEditing] = useState(false)
  // The form unmounts when editing ends; its button gets the focus back.
  const editButton = useRef<HTMLButtonElement>(null)
  const refocusEdit = useRef(false)
  useEffect(() => {
    if (editing || !refocusEdit.current) return
    refocusEdit.current = false
    editButton.current?.focus()
  }, [editing])
  function closeEditor() {
    refocusEdit.current = true
    setEditing(false)
  }
  const [action, setAction] = useState<PendingAction | null>(null)
  const writes = useSenderWrites()

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="min-w-0 text-2xl font-bold">{sender.name}</h1>
            {sender.userFields.includes('name') && <ManualMark />}
          </div>
          <SenderKindSelect sender={sender} writes={writes} />
        </CardHeader>
      </Card>
      {/* On phones the side column comes before the long letter lists. */}
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)] lg:grid-rows-[auto_1fr]">
        <div className="grid min-w-0 gap-5 lg:col-start-1 lg:row-start-1">
          {editing ? (
            <SenderEditor
              sender={sender}
              writes={writes}
              onClose={closeEditor}
              onConflict={(sourceId) => setAction({ kind: 'merge', sourceId })}
            />
          ) : (
            <SenderSection
              title={t('detail.profile.heading')}
              actions={
                <Button
                  ref={editButton}
                  variant="outline"
                  disabled={writes.active !== null}
                  onClick={() => setEditing(true)}
                >
                  {t('detail.actions.edit')}
                </Button>
              }
            >
              {contactFields.some(
                ({ key }) => sender[key] || sender.userFields.includes(key),
              ) ? (
                <dl className="grid min-w-0 gap-3 @xl:grid-cols-2">
                  {contactFields.map(({ key }) => {
                    const manual = sender.userFields.includes(key)
                    if (!sender[key] && !manual) return null
                    return (
                      <div key={key} className="grid min-w-0 gap-1">
                        <dt className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                          {t(`detail.profile.fields.${key}`)}{' '}
                          {manual && <ManualMark />}
                        </dt>
                        <dd className="whitespace-pre-wrap">
                          {sender[key] ?? t('detail.labels.noValue')}
                        </dd>
                      </div>
                    )
                  })}
                </dl>
              ) : (
                <Empty>{t('detail.profile.empty')}</Empty>
              )}
            </SenderSection>
          )}
          {sender.suggestions.length > 0 && (
            <Suggestions
              sender={sender}
              writes={writes}
              onMerge={(source) => setAction({ kind: 'merge', source })}
            />
          )}
          <SenderSection title={t('detail.spellings.heading')}>
            {sender.spellings.length === 0 ? (
              <Empty>{t('detail.spellings.empty')}</Empty>
            ) : (
              <ul className="grid gap-2">
                {sender.spellings.map((spelling) => (
                  <li
                    key={spelling.name}
                    className="flex min-w-0 flex-wrap items-center gap-2"
                  >
                    <span className="min-w-0 font-medium">{spelling.name}</span>
                    {spelling.main ? (
                      <Badge variant="secondary">
                        {t('detail.spellings.main')}
                      </Badge>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={writes.active !== null}
                        onClick={() =>
                          setAction({ kind: 'split', spelling: spelling.name })
                        }
                      >
                        {t('detail.spellings.split')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </SenderSection>
        </div>
        <aside className="grid min-w-0 gap-5 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <BankAccounts
            sender={sender}
            writes={writes}
            onConfirm={(iban) => setAction({ kind: 'iban', iban })}
          />
          <References sender={sender} writes={writes} />
          <SenderSection title={t('detail.merge.heading')}>
            <Button
              variant="outline"
              className="h-auto min-h-9 max-w-full justify-self-start whitespace-normal"
              disabled={writes.active !== null}
              onClick={() => setAction({ kind: 'merge' })}
            >
              {t('detail.merge.start')}
            </Button>
          </SenderSection>
        </aside>
        <div className="grid min-w-0 gap-5 lg:col-start-1 lg:row-start-2">
          <RelatedSections sender={sender} />
        </div>
      </div>
      <PaymentHistory sender={sender} writes={writes} />
      {action && (
        <SenderActionDialog
          sender={sender}
          action={action}
          writes={writes}
          onClose={() => setAction(null)}
          // The merge can change the notes and other details, so an open
          // editor would save an old state over them.
          onMerged={() => setEditing(false)}
        />
      )}
    </>
  )
}

function SenderKindSelect({
  sender,
  writes,
}: {
  sender: SenderDetail
  writes: SenderWrites
}) {
  const { t } = useTranslation('senders')
  const client = useQueryClient()
  const id = useId()
  const kind = useInstantSave<SenderKind | null>({
    saved: sender.kind,
    save: (kind) =>
      sendWhenOnline(() => senderActions.update(client, sender.id, { kind })),
    reload: () => reloadSavedQuery(client, senderQuery(client, sender.id)),
    successText: () => t('detail.kind.saved'),
    keptText: (saved) =>
      t('detail.kind.kept', {
        kind: saved
          ? t(`kinds.${senderKindKeys[saved]}`)
          : t('detail.kind.unknown'),
      }),
  })
  const blocked = kind.blocked || writes.active !== null

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Label htmlFor={id}>{t('filters.kind')}</Label>
      <NativeSelect
        id={id}
        className="w-auto max-w-full aria-disabled:cursor-wait aria-disabled:opacity-70"
        value={kind.value ?? ''}
        aria-disabled={blocked || undefined}
        aria-busy={kind.pending || undefined}
        onChange={(event) => {
          if (blocked) return
          const select = event.currentTarget
          const next = select.value
            ? senderKindSchema.parse(select.value)
            : null
          void writes.run('kind', () => kind.change(next, select))
        }}
      >
        <option value="">{t('detail.kind.unknown')}</option>
        {senderKinds.map((option) => (
          <option key={option} value={option}>
            {t(`kinds.${senderKindKeys[option]}`)}
          </option>
        ))}
      </NativeSelect>
      {sender.userFields.includes('kind') && <ManualMark />}
      <InstantSaveNote {...kind} />
    </div>
  )
}

function ManualMark() {
  const { t } = useTranslation('senders')
  return <Badge variant="secondary">{t('detail.profile.manual')}</Badge>
}

function senderTextChanges(form: HTMLFormElement, original: SenderDetail) {
  const data = new FormData(form)
  return Object.fromEntries(
    senderTextFields.flatMap((field) => {
      const value = String(data.get(field) ?? '').trim()
      return value === (original[field] ?? '').trim() ? [] : [[field, value]]
    }),
  )
}

function SenderEditor({
  sender,
  writes,
  onClose,
  onConflict,
}: {
  sender: SenderDetail
  writes: SenderWrites
  onClose: () => void
  onConflict: (id: number) => void
}) {
  const { t } = useTranslation(['senders', 'common'])
  const id = useId()
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const [original] = useState(sender)
  const [dirty, setDirty] = useState(false)
  const [askDiscard, setAskDiscard] = useState(false)
  const [conflictId, setConflictId] = useState<number>()
  const saving = writes.active === 'details'

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    void writes.run('details', async () => {
      const changes = senderTextChanges(form, original)
      if (Object.keys(changes).length === 0) {
        onClose()
        return
      }
      const parsed = senderUpdateSchema.safeParse(changes)
      setConflictId(undefined)
      if (!parsed.success) {
        notify('error', t('detail.profile.invalid'), form)
        return
      }
      try {
        await sendWhenOnline(() =>
          senderActions.update(client, sender.id, parsed.data),
        )
        notify('ok', t('detail.profile.saved'), form)
        onClose()
      } catch (error) {
        setConflictId(conflictingSenderId(error))
        notify('error', errorMessage(error), form)
      }
    })
  }

  return (
    <SenderSection
      title={t('detail.profile.heading')}
      actions={
        dirty && (
          <span className="rounded-md border border-yellow-800 bg-white px-2 py-1 text-sm text-yellow-900">
            <span aria-hidden="true">✎</span> {t('common:saveNotice.failed')}
          </span>
        )
      }
    >
      <LeaveGuard dirty={dirty} />
      <form
        className="grid min-w-0 gap-3"
        aria-label={t('detail.profile.heading')}
        onChange={(event) =>
          setDirty(
            Object.keys(senderTextChanges(event.currentTarget, original))
              .length > 0,
          )
        }
        onSubmit={submit}
      >
        <fieldset
          disabled={saving}
          className="grid min-w-0 gap-3 @xl:grid-cols-2"
        >
          <div className="grid min-w-0 gap-1">
            <Label htmlFor={`${id}-name`}>
              {t('detail.profile.fields.name')}{' '}
              {sender.userFields.includes('name') && <ManualMark />}
            </Label>
            <Input
              id={`${id}-name`}
              name="name"
              defaultValue={original.name}
              maxLength={200}
              required
            />
          </div>
          {contactFields.map(({ key, maxLength }) => {
            const Control =
              key === 'address' || key === 'notes' ? Textarea : Input
            return (
              <div key={key} className="grid min-w-0 gap-1">
                <Label htmlFor={`${id}-${key}`}>
                  {t(`detail.profile.fields.${key}`)}{' '}
                  {sender.userFields.includes(key) && <ManualMark />}
                </Label>
                <Control
                  id={`${id}-${key}`}
                  name={key}
                  defaultValue={original[key] ?? ''}
                  maxLength={maxLength}
                />
              </div>
            )
          })}
        </fieldset>
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button
            type="submit"
            busy={saving}
            busyLabel={t('common:saveNotice.saving')}
            disabled={writes.active !== null}
          >
            {t('detail.actions.save')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => (dirty ? setAskDiscard(true) : onClose())}
          >
            {t('detail.actions.cancel')}
          </Button>
          {conflictId !== undefined && (
            <Button
              type="button"
              variant="outline"
              className="h-auto min-h-9 max-w-full whitespace-normal"
              disabled={writes.active !== null}
              onClick={() => onConflict(conflictId)}
            >
              {t('detail.profile.mergeConflict')}
            </Button>
          )}
        </div>
      </form>
      {askDiscard && (
        <UnsavedChangesDialog
          onStay={() => setAskDiscard(false)}
          onDiscard={onClose}
        />
      )}
    </SenderSection>
  )
}

function SenderSection({
  title,
  actions,
  children,
}: {
  title: string
  actions?: ReactNode
  children: ReactNode
}) {
  const id = useId()
  return (
    <Card aria-labelledby={id}>
      <CardHeader>
        <CardTitle id={id}>{title}</CardTitle>
        {actions}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">{children}</CardContent>
    </Card>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>
}

function Suggestions({
  sender,
  writes,
  onMerge,
}: {
  sender: SenderDetail
  writes: SenderWrites
  onMerge: (source: SenderChoice) => void
}) {
  const { t } = useTranslation('senders')
  const client = useQueryClient()

  return (
    <SenderSection title={t('detail.suggestions.heading')}>
      <ul className="grid gap-3">
        {sender.suggestions.map(({ other, reasons }) => (
          <li key={other.id} className="grid min-w-0 gap-2">
            <p>
              <Trans
                t={t}
                i18nKey="detail.suggestions.possibleDuplicate"
                components={{
                  senderLink: (
                    <Link className={linkClass} to={`/absender/${other.id}`}>
                      {other.name}
                    </Link>
                  ),
                }}
              />
            </p>
            <p className="text-sm text-muted-foreground">
              {reasons
                .map((reason) => t(`detail.suggestions.reasons.${reason}`))
                .join(', ')}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={writes.active !== null}
                onClick={() => onMerge(other)}
              >
                {t('detail.suggestions.merge')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={writes.active !== null}
                busy={writes.active === `dismiss-${other.id}`}
                busyLabel={t('detail.suggestions.dismissing')}
                onClick={(event) =>
                  void writes.save(
                    `dismiss-${other.id}`,
                    () =>
                      senderActions.dismissSuggestion(
                        client,
                        sender.id,
                        other.id,
                      ),
                    t('detail.suggestions.dismissed'),
                    event.currentTarget,
                  )
                }
              >
                {t('detail.suggestions.dismiss')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </SenderSection>
  )
}

function BankAccounts({
  sender,
  writes,
  onConfirm,
}: {
  sender: SenderDetail
  writes: SenderWrites
  onConfirm: (iban: string) => void
}) {
  const { t } = useTranslation('senders')
  const client = useQueryClient()

  return (
    <SenderSection title={t('detail.bankAccounts.heading')}>
      {sender.ibans.length === 0 ? (
        <Empty>{t('detail.bankAccounts.empty')}</Empty>
      ) : (
        <ul className="grid gap-3 divide-y divide-border">
          {sender.ibans.map((account) => (
            <li
              key={account.iban}
              className="grid min-w-0 gap-2 pb-3 last:pb-0"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 font-medium">
                  {formatIban(account.iban)}
                </span>
                {account.oldest && (
                  <Badge variant="secondary">
                    {t('detail.bankAccounts.oldest')}
                  </Badge>
                )}
                {account.confirmed && (
                  <Badge variant="success">
                    {t('detail.bankAccounts.confirmed')}
                  </Badge>
                )}
                {!account.trusted && (
                  <Badge variant="destructive">
                    {t('detail.bankAccounts.untrusted')}
                  </Badge>
                )}
              </div>
              <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                <span>
                  {t('detail.bankAccounts.firstSeen', {
                    date:
                      formatDate(account.firstSeen) ??
                      t('detail.labels.noValue'),
                  })}
                </span>
                <span>
                  {t('detail.bankAccounts.lastSeen', {
                    date:
                      formatDate(account.lastSeen) ??
                      t('detail.labels.noValue'),
                  })}
                </span>
                <span>
                  {t('detail.bankAccounts.letters', {
                    count: account.letterCount,
                    locale: formatLocale(),
                    useGrouping: false,
                  })}
                </span>
              </p>
              {!account.trusted && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-8 justify-self-start whitespace-normal"
                  disabled={writes.active !== null}
                  onClick={() => onConfirm(account.iban)}
                >
                  {t('detail.bankAccounts.confirm')}
                </Button>
              )}
              {account.confirmed && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-8 max-w-full justify-self-start whitespace-normal"
                  disabled={writes.active !== null}
                  busy={writes.active === `revoke-${account.iban}`}
                  busyLabel={t('detail.bankAccounts.revoking')}
                  onClick={(event) =>
                    void writes.save(
                      `revoke-${account.iban}`,
                      () =>
                        senderActions.revokeIban(
                          client,
                          sender.id,
                          account.iban,
                        ),
                      t('detail.bankAccounts.revoked'),
                      event.currentTarget,
                    )
                  }
                >
                  {t('detail.bankAccounts.revoke')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </SenderSection>
  )
}

function References({
  sender,
  writes,
}: {
  sender: SenderDetail
  writes: SenderWrites
}) {
  const { t } = useTranslation('senders')
  const id = useId()
  const client = useQueryClient()
  const [kind, setKind] = useState<SenderReferenceKind>('customer')
  const [value, setValue] = useState('')
  const adding = writes.active === 'add-reference'

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const number = value.trim()
    if (!number) return
    void writes.save(
      'add-reference',
      async () => {
        await senderActions.addReference(client, sender.id, {
          kind,
          value: number,
        })
        setValue('')
      },
      t('detail.references.added'),
      event.currentTarget,
    )
  }

  return (
    <SenderSection title={t('detail.references.heading')}>
      {sender.references.length === 0 ? (
        <Empty>{t('detail.references.empty')}</Empty>
      ) : (
        <ul className="grid gap-2">
          {sender.references.map(({ id: referenceId, kind, value, origin }) => (
            <li
              key={referenceId ?? `${kind}:${value}`}
              className="flex min-w-0 flex-wrap items-center gap-2"
            >
              <span className="min-w-0">
                {t('detail.references.entry', {
                  kind: t(`detail.references.kinds.${kind}`),
                  value,
                })}
              </span>
              <Badge variant="secondary">
                {t(`detail.references.origins.${origin}`)}
              </Badge>
              {referenceId !== null && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={writes.active !== null}
                  busy={writes.active === `remove-reference-${referenceId}`}
                  busyLabel={t('detail.references.removing')}
                  onClick={(event) =>
                    void writes.save(
                      `remove-reference-${referenceId}`,
                      () =>
                        senderActions.removeReference(
                          client,
                          sender.id,
                          referenceId,
                        ),
                      t('detail.references.removed'),
                      event.currentTarget,
                    )
                  }
                >
                  {t('detail.references.remove')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submit}>
        <fieldset
          className="grid min-w-0 items-end gap-2 @xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
          disabled={adding}
        >
          <div className="grid min-w-0 gap-1">
            <Label htmlFor={`${id}-kind`}>{t('detail.references.kind')}</Label>
            <NativeSelect
              id={`${id}-kind`}
              value={kind}
              onChange={(event) =>
                setKind(senderReferenceKindSchema.parse(event.target.value))
              }
            >
              {senderReferenceKinds.map((option) => (
                <option key={option} value={option}>
                  {t(`detail.references.kinds.${option}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid min-w-0 gap-1">
            <Label htmlFor={`${id}-value`}>
              {t('detail.references.value')}
            </Label>
            <Input
              id={`${id}-value`}
              value={value}
              maxLength={100}
              onChange={(event) => setValue(event.target.value)}
              required
            />
          </div>
          <Button
            type="submit"
            disabled={!value.trim() || writes.active !== null}
            busy={adding}
            busyLabel={t('detail.references.adding')}
            className="justify-self-start"
          >
            {t('detail.references.add')}
          </Button>
        </fieldset>
      </form>
    </SenderSection>
  )
}

function RelatedList({
  title,
  empty,
  children,
}: {
  title: string
  empty: string
  children: ReactNode[]
}) {
  return (
    <SenderSection title={title}>
      {children.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        <ul className="grid min-w-0 gap-2">{children}</ul>
      )}
    </SenderSection>
  )
}

function RelatedSections({ sender }: { sender: SenderDetail }) {
  const { t } = useTranslation(['senders', 'common'])
  // "Zurück" on a letter, task or payment opened here leads back (#280).
  const back = fromPage({ senderId: sender.id })
  return (
    <>
      <RelatedList
        title={t('detail.related.payments.heading')}
        empty={t('detail.related.payments.empty')}
      >
        {sender.openPayments.map((payment) => (
          <li key={payment.id}>
            <Link className={linkClass} to={`/zu-erledigen/${payment.id}`}>
              {formatAmount(payment.amountCents, payment.currency)}
            </Link>
            {payment.dueDate && (
              <span className="text-sm text-muted-foreground">
                {t('detail.related.payments.due', {
                  date: formatDate(payment.dueDate),
                })}
              </span>
            )}
          </li>
        ))}
      </RelatedList>
      <RelatedList
        title={t('detail.related.cases.heading')}
        empty={t('detail.related.cases.empty')}
      >
        {sender.cases.map((item) => (
          <li key={item.id}>
            <Link className={linkClass} to={`/ablage?vorgang=${item.id}`}>
              {item.title}
            </Link>
            <span className="text-sm text-muted-foreground">
              {t('detail.related.cases.statusLabel', {
                status: t(`detail.related.cases.status.${item.status}`),
              })}
            </span>
          </li>
        ))}
      </RelatedList>
      <RelatedList
        title={t('common:navigation.contracts')}
        empty={t('detail.related.contracts.empty')}
      >
        {sender.contracts.map((contract) => (
          <li key={contract.id}>
            <Link className={linkClass} to={`/vertraege/${contract.id}`}>
              {contract.title ??
                contract.contractNumber ??
                t('detail.related.contracts.untitled')}
            </Link>
            {contract.endedOn && (
              <span className="text-sm text-muted-foreground">
                {t('detail.related.contracts.ended', {
                  date: formatDate(contract.endedOn),
                })}
              </span>
            )}
          </li>
        ))}
      </RelatedList>
      <RelatedList
        title={t('detail.related.letters.heading')}
        empty={t('detail.related.letters.empty')}
      >
        {sender.documents.map((letter) => {
          const type = documentTypeSchema.safeParse(letter.docType).data
          const date = letter.letterDate
            ? formatDate(letter.letterDate)
            : formatReceived(letter.receivedAt)
          return (
            <li key={letter.id}>
              <Link
                className={linkClass}
                to={`/ablage/${letter.id}`}
                state={back}
              >
                {t('detail.related.letters.label', {
                  date,
                  type: type
                    ? documentTypeLabel(type)
                    : t('detail.labels.letter'),
                })}
              </Link>
              {letter.summary && (
                <span className="text-sm text-muted-foreground">
                  {t('detail.related.letters.summary', {
                    summary: letter.summary,
                  })}
                </span>
              )}{' '}
              <LetterStateBadge
                state={letter.letterState}
                paymentLinkState={back}
                returnTo={back.returnTo}
              />
            </li>
          )
        })}
      </RelatedList>
      <RelatedList
        title={t('detail.related.onBehalf.heading')}
        empty={t('detail.related.onBehalf.empty')}
      >
        {sender.onBehalfLetters.map((letter) => {
          const label = letter.sender
            ? t('detail.related.onBehalf.fromSender', {
                name: letter.sender.name,
              })
            : t('detail.related.onBehalf.unknownSender')
          return (
            <li key={letter.id}>
              <Link
                className={linkClass}
                to={`/ablage/${letter.id}`}
                state={back}
              >
                {letter.letterDate
                  ? t('detail.related.onBehalf.datedLabel', {
                      letter: label,
                      date: formatDate(letter.letterDate),
                    })
                  : label}
              </Link>{' '}
              <LetterStateBadge
                state={letter.letterState}
                paymentLinkState={back}
                returnTo={back.returnTo}
              />
            </li>
          )
        })}
      </RelatedList>
    </>
  )
}

function HistoryRow({ entry }: { entry: SenderHistoryEntry }) {
  const { t } = useTranslation('senders')
  const date =
    formatDate(entry.paidAt) ??
    (entry.status === 'offen'
      ? t('detail.history.open')
      : t('detail.history.paidBeforePostFuchs'))

  return (
    <tr
      role="row"
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 rounded-md border border-border p-3 md:table-row md:rounded-none md:border-0 md:border-b md:p-0 [&>td]:min-w-0 md:[&>td]:px-2 md:[&>td]:py-2 md:[&>td]:align-top"
    >
      <td role="cell" className="text-muted-foreground">
        {date}
      </td>
      <td role="cell" className="text-right font-semibold md:text-left">
        {formatAmount(entry.amountCents, entry.currency)}
      </td>
      <td role="cell" className="col-span-2">
        {entry.occasion ?? t('detail.labels.noValue')}
      </td>
      <td role="cell" className="col-span-2">
        {entry.documentId !== null ? (
          <Trans
            t={t}
            i18nKey="detail.history.letterAndPaymentLinks"
            components={{
              letterLink: (
                <Link
                  className={linkClass}
                  to={`/ablage/${entry.documentId}`}
                />
              ),
              paymentLink: (
                <Link
                  className={linkClass}
                  to={`/zu-erledigen/${entry.paymentId}`}
                />
              ),
            }}
          />
        ) : (
          <Link className={linkClass} to={`/zu-erledigen/${entry.paymentId}`}>
            {t('detail.labels.payment')}
          </Link>
        )}
      </td>
      <td role="cell" className="col-span-2">
        <Link className={linkClass} to={`/ablage?vorgang=${entry.caseId}`}>
          {entry.caseTitle}
        </Link>
      </td>
      <td role="cell" className="col-span-2">
        {entry.contracts.map((contract) => (
          <Link
            key={contract.id}
            className={`block ${linkClass}`}
            to={`/vertraege/${contract.id}`}
          >
            {contract.title}
          </Link>
        ))}
      </td>
    </tr>
  )
}

function TransferHistoryRow({ transfer }: { transfer: SenderTransferEntry }) {
  const { t } = useTranslation('senders')
  return (
    <tr
      role="row"
      className="grid min-w-0 gap-2 rounded-md border border-border p-3 md:table-row md:rounded-none md:border-0 md:border-b md:p-0"
    >
      <td
        role="cell"
        className="min-w-0 text-muted-foreground md:px-2 md:py-2 md:align-top"
      >
        {formatDate(transfer.date)}
      </td>
      <td
        role="cell"
        className="min-w-0 font-semibold md:px-2 md:py-2 md:align-top"
      >
        {formatAmount(transfer.amountCents, transfer.currency)}
      </td>
      <td role="cell" colSpan={4} className="min-w-0 md:px-2 md:py-2">
        <p className="font-semibold">{t('detail.history.transfer.label')}</p>
        <p>
          {t('detail.history.transfer.summary', {
            coverage:
              transfer.paymentCount === 0
                ? t('detail.history.transfer.withoutLetter')
                : invoiceCount(transfer.paymentCount),
            difference: unassignedText(
              transfer.unassignedCents,
              transfer.currency,
            ),
          })}
        </p>
        {!transfer.countedHere && (
          <p>{t('detail.history.transfer.countedElsewhere')}</p>
        )}
        {transfer.paidAt === null && transfer.paymentCount === 0 && (
          <p>{t('detail.history.transfer.unknownDate')}</p>
        )}
        <TransferNote note={transfer.note} />
        <Link className={linkClass} to={`/ueberweisungen/${transfer.id}`}>
          {t('detail.history.transfer.view')}
        </Link>
        {transfer.payments.length > 0 && (
          <ul className="mt-2 grid gap-1 border-l border-border pl-3">
            {transfer.payments.map((payment) => (
              <li key={payment.paymentId} className="flex flex-wrap gap-x-2">
                <span>{payment.occasion ?? t('detail.labels.payment')}</span>
                <span>{formatAmount(payment.paidCents, payment.currency)}</span>
                {payment.documentId === null ? (
                  <span className="text-muted-foreground">
                    {deletedLetterText(
                      payment.letterDeletedAt,
                      payment.letterInTrash,
                    )}
                  </span>
                ) : (
                  <Link
                    className={linkClass}
                    to={`/ablage/${payment.documentId}`}
                  >
                    {t('detail.labels.letter')}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </td>
    </tr>
  )
}

function PaymentHistory({
  sender,
  writes,
}: {
  sender: SenderDetail
  writes: SenderWrites
}) {
  const { t } = useTranslation(['senders', 'common'])
  const { history } = sender
  const [addingTransfer, setAddingTransfer] = useState(false)
  const rows = [
    ...history.entries.map((entry) => ({
      open: entry.status === 'offen',
      date: entry.date,
      id: entry.paymentId,
      currency: entry.currency,
      isTransfer: false,
      row: <HistoryRow key={`payment-${entry.paymentId}`} entry={entry} />,
    })),
    ...history.transfers.map((transfer) => ({
      open: false,
      date: transfer.date,
      id: transfer.id,
      currency: transfer.currency,
      isTransfer: true,
      row: (
        <TransferHistoryRow
          key={`transfer-${transfer.id}`}
          transfer={transfer}
        />
      ),
    })),
  ].sort(
    (first, second) =>
      Number(second.open) - Number(first.open) ||
      second.date.localeCompare(first.date) ||
      Number(second.isTransfer) - Number(first.isTransfer) ||
      second.id - first.id,
  )

  return (
    <SenderSection title={t('detail.history.heading')}>
      <Button
        variant="outline"
        className="h-auto min-h-9 max-w-full justify-self-start whitespace-normal"
        disabled={writes.active !== null}
        onClick={() => setAddingTransfer(true)}
      >
        {t('detail.transfer.heading')}
      </Button>
      {addingTransfer && (
        <CreateTransferDialog
          sender={sender}
          writes={writes}
          defaultCurrency={
            rows.find(({ isTransfer }) => !isTransfer)?.currency ?? 'EUR'
          }
          onClose={() => setAddingTransfer(false)}
        />
      )}
      {rows.length === 0 ? (
        <Empty>{t('detail.history.empty')}</Empty>
      ) : (
        <table
          role="table"
          aria-label={t('detail.history.heading')}
          className="block w-full min-w-0 text-sm md:table md:table-fixed"
        >
          <thead
            role="rowgroup"
            className="sr-only md:not-sr-only md:table-header-group"
          >
            <tr role="row" className="border-b border-border text-left">
              {[
                t('detail.history.columns.date'),
                t('detail.labels.amount'),
                t('detail.history.columns.occasion'),
                t('detail.history.columns.letterAndPayment'),
                t('detail.history.columns.case'),
                t('common:navigation.contracts'),
              ].map((label) => (
                <th
                  key={label}
                  role="columnheader"
                  scope="col"
                  className="px-2 pb-2"
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup" className="grid gap-2 md:table-row-group">
            {rows.map(({ row }) => row)}
          </tbody>
        </table>
      )}
      <h3 className="font-semibold">{t('detail.history.yearly.heading')}</h3>
      {history.yearTotals.length === 0 ? (
        <Empty>{t('detail.history.yearly.empty')}</Empty>
      ) : (
        <ul className="grid gap-1 text-sm">
          {history.yearTotals.map(
            ({
              year,
              currency,
              amountCents,
              unassignedCents,
              overassignedCents,
            }) => {
              const differences = [
                unassignedCents &&
                  t('detail.history.yearly.unassigned', {
                    difference: unassignedText(unassignedCents, currency),
                  }),
                overassignedCents &&
                  unassignedText(-overassignedCents, currency),
              ]
                .filter(Boolean)
                .join('; ')
              const amount = formatAmount(amountCents, currency)
              return (
                <li key={`${year}-${currency}`}>
                  {differences
                    ? t('detail.history.yearly.totalWithDifferences', {
                        year,
                        amount,
                        differences,
                      })
                    : t('detail.history.yearly.total', { year, amount })}
                </li>
              )
            },
          )}
        </ul>
      )}
    </SenderSection>
  )
}

function CreateTransferDialog({
  sender,
  writes,
  defaultCurrency,
  onClose,
}: {
  sender: SenderDetail
  writes: SenderWrites
  defaultCurrency: string
  onClose: () => void
}) {
  const { t } = useTranslation('senders')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const id = useId()
  const [amount, setAmount] = useState('')
  const amountCheck = useAmountLanguageCheck({ amount })
  const [currency, setCurrency] = useState(defaultCurrency)
  const [paidAt, setPaidAt] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<unknown>(null)
  const conflict = isSeenConflict(error)
  const saving = writes.active === 'transfer'
  const amountCents = parseAmount(amount)
  const invalid = amount.trim() !== '' && amountCents === null
  const maxDate = today()
  const futureDate = paidAt > maxDate
  const currencies = [
    'EUR',
    ...Array.from(
      new Set(
        [
          ...sender.history.entries,
          ...sender.history.transfers,
          ...sender.openPayments,
        ]
          .map((payment) => payment.currency)
          .filter((code) => code !== 'EUR'),
      ),
    ).sort(),
  ]
  const pendingRequestId = useRef<string | null>(null)
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      amountCents === null ||
      amountCheck.blocked ||
      paidAt > today() ||
      conflict
    )
      return
    void writes.run('transfer', async () => {
      const requestId =
        pendingRequestId.current ??
        Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('')
      pendingRequestId.current = requestId
      const body: TransferCreate = {
        requestId,
        senderId: sender.id,
        amountCents,
        currency,
        paidAt: paidAt || null,
        note: note.trim() || null,
      }
      setError(null)
      try {
        await sendWhenOnline(() => transferActions.create(client, body))
        notify('ok', t('detail.transfer.saved'))
        onClose()
      } catch (error) {
        setError(error)
        if (isSeenConflict(error)) void refreshPayments(client)
      }
    })
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open || saving) return
        onClose()
        if (error && !conflict) void refreshPayments(client)
      }}
    >
      <DialogContent closeDisabled={saving}>
        <form className="grid min-w-0 gap-4" onSubmit={submit}>
          <DialogTitle>{t('detail.transfer.heading')}</DialogTitle>
          <DialogDescription>
            {t('detail.transfer.description')}
          </DialogDescription>
          <DialogHelp topic="transferWithoutLetter" />
          <fieldset
            disabled={saving || conflict}
            className="grid min-w-0 gap-3"
          >
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${id}-amount`}>
                {t('detail.labels.amount')}
              </Label>
              <Input
                id={`${id}-amount`}
                inputMode="decimal"
                required
                value={amount}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? `${id}-amount-error` : undefined}
                onChange={(event) => {
                  amountCheck.typed('amount', event.target.value)
                  setAmount(event.target.value)
                }}
              />
              {invalid && (
                <p
                  id={`${id}-amount-error`}
                  role="alert"
                  className="text-sm text-destructive"
                >
                  {t('detail.transfer.invalidAmount')}
                </p>
              )}
              <AmountLanguageNotice
                stale={amountCheck.stale('amount')}
                onConfirm={() => amountCheck.confirm('amount')}
              />
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${id}-currency`}>
                {t('detail.transfer.currency')}
              </Label>
              <NativeSelect
                id={`${id}-currency`}
                value={currency}
                onChange={(event) => setCurrency(event.target.value)}
              >
                {currencies.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${id}-date`}>
                {t('detail.transfer.paidAt')}
              </Label>
              <DateField
                id={`${id}-date`}
                max={maxDate}
                maxMessage={t('detail.transfer.futureDate')}
                value={paidAt}
                onChange={setPaidAt}
              />
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${id}-note`}>{t('detail.transfer.note')}</Label>
              <Textarea
                id={`${id}-note`}
                maxLength={500}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
          </fieldset>
          <FormError message={error ? errorMessage(error) : null} />
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={saving}>
                {t('detail.actions.cancel')}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={
                amountCents === null ||
                amountCheck.blocked ||
                futureDate ||
                conflict ||
                writes.active !== null
              }
              busy={saving}
              busyLabel={t('detail.transfer.saving')}
            >
              {t('detail.transfer.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function SenderActionDialog({
  sender,
  action,
  writes,
  onClose,
  onMerged,
}: {
  sender: SenderDetail
  action: PendingAction
  writes: SenderWrites
  onClose: () => void
  onMerged: () => void
}) {
  const { t } = useTranslation('senders')
  const client = useQueryClient()
  const navigate = useNavigate()
  const { notify } = useSaveNotice()
  const [error, setError] = useState<string | null>(null)
  const saving = writes.active === 'confirm'
  const sourceId = action.kind === 'merge' ? action.sourceId : undefined
  const other = useQuery({
    ...senderQuery(client, sourceId ?? 0),
    enabled: sourceId !== undefined,
  })
  const [choice, setChoice] = useState<SenderChoice | null>(
    action.kind === 'merge' ? (action.source ?? null) : null,
  )
  const [choosing, setChoosing] = useState(
    action.kind === 'merge' && !action.source && !sourceId,
  )
  const source = choice ?? other.data
  let title: string
  let description: string
  let confirmLabel: string
  let busyLabel: string
  if (action.kind === 'merge') {
    title = t('detail.merge.dialogTitle')
    description =
      !choosing && source
        ? t('detail.merge.description', {
            source: source.name,
            target: sender.name,
          })
        : t('detail.merge.choose', { target: sender.name })
    confirmLabel = t('detail.merge.heading')
    busyLabel = t('detail.merge.saving')
  } else if (action.kind === 'split') {
    title = t('detail.spellings.dialog.title')
    description = t('detail.spellings.dialog.description', {
      spelling: action.spelling,
    })
    confirmLabel = t('detail.spellings.dialog.confirm')
    busyLabel = t('detail.spellings.dialog.saving')
  } else {
    title = t('detail.bankAccounts.dialog.title')
    description = t('detail.bankAccounts.dialog.description')
    confirmLabel = t('detail.bankAccounts.dialog.confirm')
    busyLabel = t('detail.bankAccounts.dialog.saving')
  }
  const canConfirm = action.kind !== 'merge' || !!source

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (choosing) {
      if (choice) setChoosing(false)
      return
    }
    if (!canConfirm) return
    void writes.run('confirm', async () => {
      setError(null)
      try {
        if (action.kind === 'split') {
          const result = await sendWhenOnline(() =>
            senderActions.split(client, sender.id, action.spelling),
          )
          onClose()
          notify('ok', t('detail.spellings.dialog.saved'))
          void navigate(`/absender/${result.id}`)
          return
        }
        if (action.kind === 'iban') {
          await sendWhenOnline(() =>
            senderActions.confirmIban(client, sender.id, action.iban),
          )
          notify('ok', t('detail.bankAccounts.dialog.saved'))
        } else if (source) {
          await sendWhenOnline(() =>
            senderActions.merge(client, sender.id, source.id),
          )
          onMerged()
          notify('ok', t('detail.merge.saved'))
        }
        onClose()
      } catch (error) {
        setError(errorMessage(error))
      }
    })
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
    >
      <DialogContent className="min-w-0 wrap-anywhere" closeDisabled={saving}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {action.kind === 'merge' && <DialogHelp topic="senderMerge" />}
        {action.kind === 'iban' && (
          <p className="text-sm">{formatIban(action.iban)}</p>
        )}
        {action.kind === 'merge' &&
          !choosing &&
          !source &&
          (sourceId !== undefined && other.isPending ? (
            <p role="status">{t('detail.page.loading')}</p>
          ) : (
            <FormError message={errorMessage(other.error)} />
          ))}
        <form className="grid min-w-0 gap-3" onSubmit={submit}>
          {choosing && (
            <SenderPicker
              value={choice}
              onChange={setChoice}
              excludeId={sender.id}
            />
          )}
          <FormError message={error} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              {t('detail.actions.cancel')}
            </Button>
            {choosing ? (
              <Button type="submit" disabled={!choice}>
                {t('detail.merge.next')}
              </Button>
            ) : (
              <Button
                type="submit"
                disabled={!canConfirm || writes.active !== null}
                busy={saving}
                busyLabel={busyLabel}
              >
                {confirmLabel}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
