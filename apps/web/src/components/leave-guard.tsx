import { useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { pageIsCurrent } from '@/lib/api'

/** Asks before unsaved input is discarded. */
export function UnsavedChangesDialog({
  onStay,
  onDiscard,
}: {
  onStay: () => void
  onDiscard: () => void
}) {
  const { t } = useTranslation()
  return (
    <Dialog open onOpenChange={(open) => !open && onStay()}>
      <DialogContent>
        <DialogTitle>{t('leaveGuard.title')}</DialogTitle>
        <DialogDescription>{t('leaveGuard.description')}</DialogDescription>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={onStay}>
            {t('leaveGuard.stay')}
          </Button>
          <Button type="button" variant="outline" onClick={onDiscard}>
            {t('leaveGuard.discard')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function NavigationGuard({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker(dirty)
  useEffect(() => {
    if (!dirty && blocker.state === 'blocked') blocker.proceed()
  }, [blocker, dirty])

  if (!dirty || blocker.state !== 'blocked') return null
  return (
    <UnsavedChangesDialog onStay={blocker.reset} onDiscard={blocker.proceed} />
  )
}

export function LeaveGuard({ dirty }: { dirty: boolean }) {
  const dataRouter = useContext(UNSAFE_DataRouterContext)
  const client = useQueryClient()

  useEffect(() => {
    if (!dirty) return

    function beforeUnload(event: BeforeUnloadEvent) {
      // An ended session reloads the page on purpose (sign-out, 401, another
      // tab): asking then would leave a dead page if the user cancels.
      if (pageIsCurrent(client)) event.preventDefault()
    }

    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [client, dirty])

  return dataRouter ? <NavigationGuard dirty={dirty} /> : null
}
