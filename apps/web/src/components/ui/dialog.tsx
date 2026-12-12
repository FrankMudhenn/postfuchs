import { XIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import {
  createContext,
  useContext,
  useLayoutEffect,
  type ComponentProps,
} from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogClose = DialogPrimitive.Close

const DialogPresence = createContext<(() => () => void) | null>(null)

function TrackDialogPresence() {
  const register = useContext(DialogPresence)
  useLayoutEffect(() => register?.(), [register])
  return null
}

function DialogContent({
  className,
  children,
  closeDisabled = false,
  scrollOverlay = false,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & {
  closeDisabled?: boolean
  scrollOverlay?: boolean
}) {
  const { t } = useTranslation()
  const overlayClassName =
    'fixed inset-0 z-50 bg-backdrop data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0'
  const content = (
    <DialogPrimitive.Content
      className={cn(
        'grid gap-4 rounded-lg border border-border bg-card p-5 shadow-lg',
        scrollOverlay
          ? 'relative mx-auto my-3 w-[calc(100%-1.25rem)] max-w-xl sm:my-8'
          : 'fixed top-1/2 left-1/2 z-50 max-h-[calc(100svh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto',
        className,
      )}
      {...props}
    >
      <TrackDialogPresence />
      {children}
      <DialogPrimitive.Close
        disabled={closeDisabled}
        className="absolute top-3 right-3 rounded-sm p-1 opacity-70 hover:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50"
      >
        <XIcon className="size-4" aria-hidden="true" />
        <span className="sr-only">{t('actions.close')}</span>
      </DialogPrimitive.Close>
    </DialogPrimitive.Content>
  )

  if (scrollOverlay) {
    return (
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(overlayClassName, 'overflow-y-auto')}
        >
          {content}
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    )
  }

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className={overlayClassName} />
      {content}
    </DialogPrimitive.Portal>
  )
}

function DialogTitle({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn('pr-6 text-lg font-semibold', className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogPresence,
  DialogTitle,
  DialogTrigger,
}
