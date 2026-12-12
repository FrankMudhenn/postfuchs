import i18n from 'i18next'
import { CheckIcon, XIcon } from 'lucide-react'
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'

type NoticeKind = 'ok' | 'error'
type Notice = { id: number; kind: NoticeKind; text: string }
type Placement = { position: 'top' | 'bottom'; space?: number }
type Notify = (kind: NoticeKind, text: string, anchor?: Element | null) => void

const SaveNoticeContext = createContext<{ notify: Notify } | null>(null)
const visibleLimit = 3

function getPlacement(anchor: Element | null): Placement {
  if (!anchor || anchor === document.body) return { position: 'bottom' }

  const { top, height = 0 } = anchor.getBoundingClientRect()
  if (top + height / 2 >= window.innerHeight / 2) {
    return { position: 'top', space: top }
  }
  return { position: 'bottom', space: window.innerHeight - top - height }
}

function addNotice(notices: Notice[], notice: Notice) {
  const next = [...notices, notice]
  if (next.length > visibleLimit) {
    const firstSuccess = next.findIndex(({ kind }) => kind === 'ok')
    const lastSuccess = next.findLastIndex(({ kind }) => kind === 'ok')
    if (firstSuccess !== lastSuccess) next.splice(firstSuccess, 1)
  }
  return next
}

function NoticeCard({ text, onClose }: { text: string; onClose?: () => void }) {
  const { t } = useTranslation()
  const Icon = onClose ? XIcon : CheckIcon
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-lg border border-frame bg-card px-3 py-2 text-sm',
        onClose && 'border-destructive text-destructive',
      )}
    >
      <div
        role={onClose ? 'alert' : undefined}
        className="flex min-w-0 flex-1 items-start gap-2 wrap-anywhere"
      >
        <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {text}
      </div>
      {onClose && (
        <button
          type="button"
          className="shrink-0 rounded-sm px-1 focus-visible:outline-2 focus-visible:outline-ring"
          aria-label={t('saveNotice.close')}
          onClick={onClose}
        >
          ✕
        </button>
      )}
    </div>
  )
}

export function SaveNoticeProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<Notice[]>([])
  const [placement, setPlacement] = useState<Placement>({ position: 'bottom' })
  const nextId = useRef(0)
  const timers = useRef(new Map<number, number>())
  const stack = useRef<HTMLDivElement>(null)
  const hasNotices = notices.length > 0

  useEffect(() => {
    const activeTimers = timers.current
    return () => {
      for (const timer of activeTimers.values()) window.clearTimeout(timer)
      activeTimers.clear()
    }
  }, [])

  useEffect(() => {
    if (!hasNotices) return

    function moveToFocusedElement(event: FocusEvent) {
      // Focus inside the notices (the close button) must not move them away
      // from under the pointer.
      if (
        event.target instanceof Element &&
        !stack.current?.contains(event.target)
      ) {
        setPlacement(getPlacement(event.target))
      }
    }

    document.addEventListener('focusin', moveToFocusedElement, true)
    return () =>
      document.removeEventListener('focusin', moveToFocusedElement, true)
  }, [hasNotices])

  function dismiss(id: number) {
    setNotices((current) => current.filter((notice) => notice.id !== id))
  }

  const notify: Notify = (kind, text, anchor = document.activeElement) => {
    const id = nextId.current++
    // The answer may arrive after the user has moved on: keep clear of the
    // control in use now, if focus is outside the notices.
    const focused = document.activeElement
    const inUse =
      focused && focused !== document.body && !stack.current?.contains(focused)
        ? focused
        : anchor
    setPlacement(getPlacement(inUse))
    setNotices((current) => addNotice(current, { id, kind, text }))

    if (kind === 'ok') {
      const timer = window.setTimeout(() => {
        timers.current.delete(id)
        dismiss(id)
      }, 3000)
      timers.current.set(id, timer)
    }
  }

  const { position, space } = placement
  const successes = notices.filter(({ kind }) => kind === 'ok')
  const errors = notices
    .filter(({ kind }) => kind === 'error')
    .slice(0, visibleLimit - successes.length)
  return (
    <SaveNoticeContext value={{ notify }}>
      {children}
      <div
        ref={stack}
        data-position={hasNotices ? position : undefined}
        className={cn(
          'right-4 z-40 grid max-h-[calc(50dvh-2rem)] w-[calc(100%-2rem)] max-w-[22rem] overflow-y-auto rounded-lg',
          position === 'top' ? 'fixed top-4' : 'fixed bottom-4',
          successes.length > 0 && 'gap-2',
        )}
        style={
          space === undefined
            ? undefined
            : { maxHeight: `min(50dvh - 2rem, ${space}px - 1rem)` }
        }
      >
        <div aria-live="polite" className="grid gap-2">
          {successes.map(({ id, text }) => (
            <NoticeCard key={id} text={text} />
          ))}
        </div>
        {errors.length > 0 && (
          <div className="grid gap-2">
            {errors.map(({ id, text }) => (
              <NoticeCard key={id} text={text} onClose={() => dismiss(id)} />
            ))}
          </div>
        )}
      </div>
    </SaveNoticeContext>
  )
}

/**
 * Notices from inside this scope that arrive after it was left (e.g. the user
 * went on to another letter) name what they belong to, so they cannot be
 * mistaken for the page now on screen.
 */
export function SaveNoticeScope({
  name,
  children,
}: {
  name: string
  children: ReactNode
}) {
  const parent = useSaveNotice()
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
    }
  }, [])
  const value = useMemo(
    () => ({
      notify: ((kind, text, anchor) =>
        parent.notify(
          kind,
          shown.current
            ? text
            : i18n.t('saveNotice.scopedText', { name, text }),
          anchor,
        )) satisfies Notify,
    }),
    [parent, name],
  )
  return <SaveNoticeContext value={value}>{children}</SaveNoticeContext>
}

export function useSaveNotice() {
  const context = useContext(SaveNoticeContext)
  if (!context) {
    // eslint-disable-next-line postfuchs/no-literal-text -- Internal error for an invalid component tree.
    throw new Error('useSaveNotice must be used within a SaveNoticeProvider.')
  }
  return context
}
