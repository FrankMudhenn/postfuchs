import { trashRetentionDays } from '@postfuchs/shared'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type MutationKey,
} from '@tanstack/react-query'
import { useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { FormError } from '@/components/auth-form'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { ApiError, errorMessage } from '@/lib/api'
import { formatLocale } from '@/lib/i18n'
import { sendWhenOnline } from '@/lib/offline-write'
import { changeTrash, trashPreviewQuery, type TrashMove } from '@/lib/trash'

export function TrashDialog({
  ids,
  detail,
  blockedReason,
  mutationKey,
  onClose,
  onMoved,
  onGone,
}: {
  ids: number[]
  /** A line about the letters, e.g. how many are not on the page shown. */
  detail?: string
  /** Why the letters cannot be moved right now, e.g. while they load. */
  blockedReason?: string
  mutationKey?: MutationKey
  onClose: () => void
  onMoved: (move: TrashMove) => void
  /**
   * The server moves all letters or none: one of them is gone (409). Without
   * this the dialog shows the server's message.
   */
  onGone?: () => void
}) {
  const { t } = useTranslation(['trash', 'common'])
  const client = useQueryClient()
  const requestId = useId()
  const blockedId = useId()
  const preview = useQuery(trashPreviewQuery(client, ids, requestId))
  const moving = useRef(false)
  const move = useMutation({
    mutationKey,
    networkMode: 'always',
    // The letters at the click, not at opening: `ids` may change meanwhile.
    mutationFn: (sent: number[]) =>
      sendWhenOnline(() => changeTrash(client, 'move', sent)),
    onSuccess: ({ count }, sent) => onMoved({ ids: sent, count }),
    onError: (error) => {
      if (onGone && error instanceof ApiError && error.status === 409) onGone()
    },
    onSettled: () => {
      moving.current = false
    },
  })
  const count = ids.length
  const open = preview.data?.openPayments ?? 0
  const paid = preview.data?.paidPayments ?? 0
  const locale = formatLocale()

  function close() {
    if (!moving.current && !move.isPending) onClose()
  }

  return (
    <Dialog open onOpenChange={(show) => !show && close()}>
      <DialogContent closeDisabled={move.isPending}>
        <DialogTitle>{t('dialog.title', { count, locale })}</DialogTitle>
        <DialogDescription>
          {t('dialog.description', {
            count,
            days: trashRetentionDays,
            locale,
            useGrouping: false,
          })}
        </DialogDescription>
        {detail && <p className="text-sm">{detail}</p>}
        {preview.isPending && (
          <p role="status">{t('dialog.checkingPayments')}</p>
        )}
        {(open > 0 || paid > 0) && (
          <Alert className="border-primary">
            <AlertDescription className="font-medium text-foreground">
              {open > 0 && (
                <p>
                  {t('dialog.openPayments', {
                    count: open,
                    locale,
                    useGrouping: false,
                  })}
                </p>
              )}
              {paid > 0 && (
                <p>
                  {t('dialog.paidPayments', {
                    count: paid,
                    locale,
                    useGrouping: false,
                  })}
                </p>
              )}
            </AlertDescription>
          </Alert>
        )}
        <FormError
          message={
            move.isError
              ? errorMessage(move.error)
              : preview.isError
                ? errorMessage(preview.error)
                : null
          }
        />
        {blockedReason && (
          <p id={blockedId} className="text-sm">
            {blockedReason}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={move.isPending} onClick={close}>
            {t('actions.cancel')}
          </Button>
          {preview.isError && (
            <Button variant="outline" onClick={() => void preview.refetch()}>
              {t('common:actions.retry')}
            </Button>
          )}
          <Button
            disabled={
              !!blockedReason || !preview.isSuccess || preview.isFetching
            }
            aria-describedby={blockedReason ? blockedId : undefined}
            busy={move.isPending}
            busyLabel={t('dialog.moving')}
            onClick={() => {
              if (moving.current || move.isPending) return
              moving.current = true
              move.mutate(ids)
            }}
          >
            {move.isPending ? t('dialog.movingToBin') : t('dialog.confirm')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function TrashMoveNotice({
  move,
  onRestored,
}: {
  move: TrashMove
  onRestored: (count: number) => void
}) {
  const { t } = useTranslation('trash')
  const client = useQueryClient()
  const restoring = useRef(false)
  const undo = useMutation({
    networkMode: 'always',
    mutationFn: () =>
      sendWhenOnline(() => changeTrash(client, 'restore', move.ids)),
    onSuccess: ({ count }) => onRestored(count),
    onSettled: () => {
      restoring.current = false
    },
  })

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card p-3">
      <p role="status" className="text-sm font-medium">
        {t('moveNotice.moved', {
          count: move.count,
          locale: formatLocale(),
          useGrouping: false,
        })}
      </p>
      <Button
        size="sm"
        variant="outline"
        busy={undo.isPending}
        busyLabel={t('actions.restoring')}
        onClick={() => {
          if (restoring.current || undo.isPending) return
          restoring.current = true
          undo.mutate()
        }}
      >
        {t('moveNotice.undo')}
      </Button>
      <Link
        className="text-sm font-medium text-primary underline"
        to="/papierkorb"
      >
        {t('moveNotice.openBin')}
      </Link>
      <FormError message={undo.isError ? errorMessage(undo.error) : null} />
    </div>
  )
}
