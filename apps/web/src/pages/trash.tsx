import {
  backupDefaults,
  deletedLetterHorizon,
  maxTrashBatch,
  type TrashItem,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { FormError } from '@/components/auth-form'
import {
  LetterCheckbox,
  LetterSelectionBar,
  useLetterSelection,
} from '@/components/letter-selection'
import { useSaveNotice } from '@/components/save-notice'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { errorMessage } from '@/lib/api'
import { backupOptions } from '@/lib/backup'
import { today } from '@/lib/calendar'
import { formatDate, formatReceived } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'
import { sendWhenOnline } from '@/lib/offline-write'
import { changeTrash, trashListQuery } from '@/lib/trash'

type PurgeConfirmation = {
  ids: number[]
  /** For deleting for good: the list state the user confirmed. */
  seenAt?: string
}

type SelectionPosition = 'top' | 'bottom'
type TrashRequest =
  | { action: 'restore'; ids: number[]; source: number | SelectionPosition }
  | ({ action: 'purge' } & PurgeConfirmation)

/**
 * How long a letter deleted for good stays in the backup on the NAS (#69):
 * until the last kept stand that holds it goes. Asked only while the
 * question is open.
 */
function BackupRetention() {
  const { t } = useTranslation('trash')
  const client = useQueryClient()
  const backup = useQuery(backupOptions(client))
  if (!backup.data?.enabled) return null
  const { keepDays, keepWeeks, keepMonths, keepYears } = backup.data
  const { day, precision } = deletedLetterHorizon(
    {
      days: keepDays,
      weeks: keepWeeks ?? backupDefaults.keepWeeks,
      months: keepMonths ?? backupDefaults.keepMonths,
      years: keepYears ?? backupDefaults.keepYears,
    },
    today(),
  )
  const until = new Date(`${day}T00:00:00Z`).toLocaleDateString(
    formatLocale(),
    {
      ...(precision === 'day' && { day: 'numeric' }),
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    },
  )
  return (
    <p className="text-sm text-muted-foreground">
      {t('purgeDialog.backupRetention', { until })}
    </p>
  )
}

export function TrashPage() {
  const { t } = useTranslation('trash')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const list = useQuery(trashListQuery(client))
  const items = list.data?.items ?? []
  // Letters being deleted for good can be neither restored nor chosen.
  const selection = useLetterSelection(
    items.filter((item) => item.purgeStartedAt === null),
  )
  // The letters to delete for good and the list state shown when the
  // question opened: a reload meanwhile never stands in for the user's look.
  const [purge, setPurge] = useState<PurgeConfirmation | null>(null)
  const changing = useRef(false)
  // Where the focus goes once a restored or deleted card is gone.
  const focusAfter = useRef<number | 'heading' | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const goal = focusAfter.current
    if (goal === null) return
    focusAfter.current = null
    const target =
      goal === 'heading'
        ? heading.current
        : document.querySelector<HTMLElement>(`[data-restore-letter="${goal}"]`)
    target?.focus()
  }, [list.data])
  const change = useMutation({
    networkMode: 'always',
    mutationFn: (request: TrashRequest) =>
      sendWhenOnline(() =>
        changeTrash(
          client,
          request.action,
          request.ids,
          request.action === 'purge' ? request.seenAt : undefined,
        ),
      ),
    // After a refusal (e.g. a letter scanned again meanwhile) the question
    // closes: the reloaded list must be looked at and confirmed anew.
    onError: (error, { action }) => {
      if (action === 'purge') setPurge(null)
      notify('error', errorMessage(error))
    },
    onSuccess: ({ count }, { action, ids }) => {
      selection.remove(ids)
      // Drop the cards at once: the reload runs in the background, and a
      // card left standing could be restored or deleted a second time.
      const restorable = items.filter((item) => item.purgeStartedAt === null)
      const first = restorable.findIndex((item) => ids.includes(item.id))
      const rest = restorable.filter((item) => !ids.includes(item.id))
      const next = rest[Math.min(Math.max(first, 0), rest.length - 1)]
      focusAfter.current = next?.id ?? 'heading'
      client.setQueryData(
        trashListQuery(client).queryKey,
        (data) =>
          data && {
            ...data,
            items: data.items.filter((item) => !ids.includes(item.id)),
          },
      )
      setPurge(null)
      notify(
        'ok',
        t(action === 'restore' ? 'page.restored' : 'page.purged', {
          count,
          locale: formatLocale(),
        }),
      )
    },
    onSettled: () => {
      changing.current = false
    },
  })
  const restoring =
    change.isPending && change.variables.action === 'restore'
      ? change.variables.source
      : null

  function submitChange(request: TrashRequest) {
    if (changing.current) return
    changing.current = true
    change.mutate(request)
  }

  function askToPurge(ids: number[]) {
    if (changing.current) return
    setPurge({ ids, seenAt: list.data?.listedAt })
  }

  function closePurge() {
    if (!changing.current && !change.isPending) setPurge(null)
  }

  function selectionBar(position: SelectionPosition) {
    const disabled = selection.chosen.length === 0 || change.isPending
    return (
      <LetterSelectionBar position={position} selection={selection}>
        <Button
          size="sm"
          disabled={disabled}
          busy={restoring === position}
          busyLabel={t('actions.restoring')}
          onClick={() =>
            submitChange({
              action: 'restore',
              ids: selection.chosen,
              source: position,
            })
          }
        >
          {t('actions.restore')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => askToPurge(selection.chosen)}
        >
          {t('actions.purge')}
        </Button>
      </LetterSelectionBar>
    )
  }

  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-5 px-4 py-6">
      <Link
        to="/ablage"
        className="justify-self-start text-sm font-medium text-primary underline"
      >
        {t('page.backToArchive')}
      </Link>
      <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold">
        {t('page.heading')}
      </h1>
      <FormError message={list.isError ? errorMessage(list.error) : null} />
      {list.isPending && <p role="status">{t('page.loading')}</p>}
      {list.data && items.length === 0 && (
        <p>
          {t('page.empty', {
            days: list.data.retentionDays,
            locale: formatLocale(),
            useGrouping: false,
          })}
        </p>
      )}
      {items.length > 0 && (
        <>
          {selectionBar('top')}
          <ul
            aria-label={t('page.listLabel')}
            className="grid min-w-0 items-start gap-4 lg:grid-cols-2"
          >
            {items.map((item) => {
              const checked = selection.chosen.includes(item.id)
              return (
                <TrashCard
                  key={item.id}
                  item={item}
                  listedAt={list.data?.listedAt ?? item.deletedAt}
                  checked={checked}
                  selectionFull={selection.chosen.length >= maxTrashBatch}
                  onCheck={(on) => selection.toggle(item.id, on)}
                  actionsDisabled={change.isPending}
                  restoring={restoring === item.id}
                  onRestore={() =>
                    submitChange({
                      action: 'restore',
                      ids: [item.id],
                      source: item.id,
                    })
                  }
                  onPurge={() => askToPurge([item.id])}
                />
              )
            })}
          </ul>
          {selectionBar('bottom')}
        </>
      )}
      {purge && (
        <Dialog open onOpenChange={(show) => !show && closePurge()}>
          <DialogContent closeDisabled={change.isPending}>
            <DialogTitle>
              {t('purgeDialog.title', {
                count: purge.ids.length,
                locale: formatLocale(),
              })}
            </DialogTitle>
            <DialogDescription>
              {t('purgeDialog.description', { count: purge.ids.length })}
            </DialogDescription>
            <BackupRetention />
            {items.some(
              (item) => purge.ids.includes(item.id) && item.rescannedAt,
            ) && (
              <Alert className="border-primary">
                <AlertDescription className="font-medium text-foreground">
                  {t('purgeDialog.rescannedWarning')}
                </AlertDescription>
              </Alert>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={change.isPending}
                onClick={closePurge}
              >
                {t('actions.cancel')}
              </Button>
              <Button
                variant="destructive"
                disabled={change.isPending}
                busy={change.isPending && change.variables.action === 'purge'}
                busyLabel={t('purgeDialog.purging')}
                onClick={() => submitChange({ action: 'purge', ...purge })}
              >
                {t('actions.purge')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </main>
  )
}

function TrashCard({
  item,
  listedAt,
  checked,
  selectionFull,
  onCheck,
  actionsDisabled,
  restoring,
  onRestore,
  onPurge,
}: {
  item: TrashItem
  /** When the server made the list; a deletion older by an hour is stuck. */
  listedAt: string
  checked: boolean
  selectionFull: boolean
  onCheck: (checked: boolean) => void
  actionsDisabled: boolean
  restoring: boolean
  onRestore: () => void
  onPurge: () => void
}) {
  const { t } = useTranslation('trash')
  const titleId = useId()
  const title = item.senderName ?? item.originalFileName
  const purging = item.purgeStartedAt
  const locale = formatLocale()
  return (
    <li className="min-w-0">
      <Card aria-labelledby={titleId} className="wrap-anywhere">
        <CardHeader className="flex-nowrap items-start justify-start">
          {purging === null && (
            <LetterCheckbox
              label={t('card.select', { title })}
              checked={checked}
              disabled={selectionFull && !checked}
              onChange={onCheck}
            />
          )}
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <CardTitle id={titleId}>{title}</CardTitle>
            <span className="text-sm text-muted-foreground">
              {item.letterDate
                ? formatDate(item.letterDate)
                : formatReceived(item.receivedAt)}
            </span>
            {item.source === 'privat' && <Badge>{t('card.private')}</Badge>}
            {item.legacy && <Badge>{t('card.olderLetters')}</Badge>}
          </div>
        </CardHeader>
        <CardContent className="grid gap-2">
          {(item.summary || item.senderName) && (
            <p>{item.summary ?? item.originalFileName}</p>
          )}
          <div className="grid gap-1 text-sm text-muted-foreground">
            <p>
              {item.deletedBy
                ? t('card.deletedBy', {
                    date: formatReceived(item.deletedAt),
                    name: item.deletedBy,
                  })
                : t('card.deleted', {
                    date: formatReceived(item.deletedAt),
                  })}
            </p>
            <p>{t('card.purgeDate', { date: formatReceived(item.purgeAt) })}</p>
          </div>
          {item.rescannedAt && (
            <Alert className="border-primary">
              <AlertDescription className="font-medium text-foreground">
                {t('card.rescanned', {
                  date: formatReceived(item.rescannedAt),
                })}
              </AlertDescription>
            </Alert>
          )}
          {(item.openPayments > 0 || item.paidPayments > 0) && (
            <ul
              aria-label={t('card.payments')}
              className="flex flex-wrap gap-x-3 text-sm"
            >
              {item.openPayments > 0 && (
                <li>
                  {t('card.openPayments', {
                    count: item.openPayments,
                    locale,
                    useGrouping: false,
                  })}
                </li>
              )}
              {item.paidPayments > 0 && (
                <li>
                  {t('card.paidPayments', {
                    count: item.paidPayments,
                    locale,
                    useGrouping: false,
                  })}
                </li>
              )}
            </ul>
          )}
          {purging !== null ? (
            <p role="status" className="text-sm font-medium">
              {Date.parse(listedAt) - Date.parse(purging) > 60 * 60 * 1000
                ? t('card.purgeStuck')
                : t('card.purging')}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={actionsDisabled}
                busy={restoring}
                data-restore-letter={item.id}
                busyLabel={t('actions.restoring')}
                onClick={onRestore}
              >
                {t('actions.restore')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={actionsDisabled}
                onClick={onPurge}
              >
                {t('actions.purge')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </li>
  )
}
