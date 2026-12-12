import {
  maxDocumentsPerFiling,
  maxTrashBatch,
  type DocumentListItem,
} from '@postfuchs/shared'
import i18n from 'i18next'
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { formatDate, formatReceived, letterTitle } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'

const previewSize = 10

function pageCoverage(count: number, onPage: number) {
  const elsewhere = count - onPage
  if (elsewhere === 0) return i18n.t('filing:basket.allOnPage')
  if (onPage === 0) return i18n.t('filing:basket.noneOnPage')
  return i18n.t('filing:basket.elsewhere', {
    count: elsewhere,
    locale: formatLocale(),
  })
}

export function FilingBasket({
  wide,
  heading,
  lettersHeading,
  ids,
  items,
  onPage,
  returnTo,
  loadFailed,
  offline,
  analyzing,
  dialogOpen,
  ready,
  onRetry,
  onAssign,
  onAnalyze,
  onTrash,
  onRemove,
  onClear,
}: {
  wide: boolean
  heading: RefObject<HTMLHeadingElement | null>
  lettersHeading: RefObject<HTMLHeadingElement | null>
  ids: number[]
  items: ReadonlyMap<number, DocumentListItem>
  onPage: number
  returnTo: string
  loadFailed: boolean
  /** Loading the letters waits for the connection. */
  offline: boolean
  analyzing: boolean
  dialogOpen: boolean
  /**
   * Every letter in the basket is shown from a confirmed answer that is not
   * known to be outdated.
   */
  ready: boolean
  onRetry: () => void
  onAssign: (trigger: HTMLButtonElement) => void
  onAnalyze: () => void
  onTrash: () => void
  onRemove: (id: number) => void
  onClear: () => void
}) {
  const { t } = useTranslation(['filing', 'common'])
  const headingId = useId()
  const panelId = useId()
  const assignmentLimitId = useId()
  const waitingId = useId()
  const providerNote = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const removeButtons = useRef(new Map<number, HTMLButtonElement>())
  const focusIndex = useRef<number | null>(null)
  const [open, setOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const count = ids.length
  const countText = t('letters', { count, locale: formatLocale() })
  const visibleCount = showAll ? count : Math.min(count, previewSize)
  const assignmentLimited = count > maxDocumentsPerFiling
  const trashSelectionDisabled = count === 0 || dialogOpen || !ready

  // "Analysieren", the trash or an assignment can take the letters out
  // whose button had the focus: then it goes to the basket or the list.
  // Only when that button had the focus: a refresh in the background never
  // moves it.
  const previousCount = useRef(count)
  const lastFocused = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const before = previousCount.current
    previousCount.current = count
    if (count >= before || focusIndex.current !== null) return
    const active = document.activeElement
    if (active !== null && active !== document.body) return
    if (!lastFocused.current || lastFocused.current.isConnected) return
    lastFocused.current = null
    ;(heading.current ?? toggle.current ?? lettersHeading.current)?.focus({
      preventScroll: true,
    })
  }, [count, heading, lettersHeading])
  const trackFocus = (event: FocusEvent<HTMLElement>) => {
    lastFocused.current = event.target
  }

  useLayoutEffect(() => {
    const index = focusIndex.current
    if (index === null) return
    focusIndex.current = null
    const visible = ids.slice(0, visibleCount)
    const candidates = [
      ...visible.slice(index),
      ...visible.slice(0, index).reverse(),
    ]
    const next = candidates
      .map((id) => removeButtons.current.get(id))
      .find((button) => button !== undefined)
    const target =
      next ?? heading.current ?? toggle.current ?? lettersHeading.current
    target?.focus()
  }, [heading, ids, lettersHeading, visibleCount])

  function remove(id: number, index: number) {
    focusIndex.current = index
    if (count === 1) {
      setOpen(false)
      setShowAll(false)
    }
    onRemove(id)
  }

  function clear() {
    focusIndex.current = 0
    setOpen(false)
    setShowAll(false)
    onClear()
  }

  const content =
    count === 0 ? (
      <p className="text-sm text-muted-foreground">
        {t('basket.instructions')}
      </p>
    ) : (
      <>
        <p className="text-sm text-muted-foreground">
          {pageCoverage(count, onPage)}
        </p>
        {loadFailed ? (
          <div className="grid justify-items-start gap-1">
            <p id={waitingId} role="alert" className="text-sm text-destructive">
              {t('basket.loadFailed')}
            </p>
            <Button variant="outline" size="sm" onClick={onRetry}>
              {t('common:actions.reload')}
            </Button>
          </div>
        ) : (
          !ready && (
            // A request that never answers must not lock the basket for good.
            <div className="grid justify-items-start gap-1">
              <p id={waitingId} className="text-sm">
                {t(offline ? 'basket.waitingOffline' : 'basket.loading')}
              </p>
              <Button variant="outline" size="sm" onClick={onRetry}>
                {t('common:actions.reload')}
              </Button>
            </div>
          )
        )}
        <ul className="grid min-w-0 divide-y divide-border">
          {ids.slice(0, visibleCount).map((id, index) => {
            const item = items.get(id)
            if (!item)
              return (
                <li key={id} className="py-2 text-sm text-muted-foreground">
                  {t('common:actions.loading')}
                </li>
              )
            const title = letterTitle(item)
            return (
              <li key={id} className="flex min-w-0 items-center gap-2 py-2">
                <div className="grid min-w-0 flex-1 text-sm wrap-anywhere">
                  <span className="text-muted-foreground">
                    {item.letterDate
                      ? formatDate(item.letterDate)
                      : formatReceived(item.receivedAt)}
                    {item.sender && ` · ${item.sender.name}`}
                  </span>
                  <Link
                    to={`/ablage/${id}`}
                    state={{ returnTo }}
                    className="w-fit font-medium hover:underline"
                  >
                    {title}
                  </Link>
                </div>
                <Button
                  ref={(button) => {
                    if (button) removeButtons.current.set(id, button)
                    else removeButtons.current.delete(id)
                  }}
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('basket.remove', { title })}
                  disabled={analyzing || dialogOpen}
                  onClick={() => remove(id, index)}
                >
                  ✕
                </Button>
              </li>
            )
          })}
        </ul>
        {count > previewSize && (
          <Button
            variant="link"
            size="sm"
            className="w-fit px-0"
            onClick={() => setShowAll(!showAll)}
          >
            {showAll
              ? t('basket.showLess')
              : t('basket.showAll', { count, locale: formatLocale() })}
          </Button>
        )}
        <div className="grid justify-items-start gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={dialogOpen || analyzing || assignmentLimited || !ready}
            aria-describedby={
              !ready
                ? waitingId
                : assignmentLimited
                  ? assignmentLimitId
                  : undefined
            }
            onClick={(event) => onAssign(event.currentTarget)}
          >
            {t('basket.assign', { letters: countText })}
          </Button>
          {assignmentLimited && (
            <p id={assignmentLimitId} className="text-sm">
              {t('basket.assignmentLimit', {
                limit: maxDocumentsPerFiling,
                locale: formatLocale(),
              })}
            </p>
          )}
          <p id={providerNote} className="text-sm text-muted-foreground">
            {t('common:analysisAtSend')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={trashSelectionDisabled}
              busy={analyzing}
              busyLabel={t('basket.startingAnalysis')}
              showBusyLabel
              aria-describedby={ready ? providerNote : waitingId}
              onClick={onAnalyze}
            >
              {t('basket.analyse')}
            </Button>
            <Button
              size="sm"
              // Never waits for "Analysieren" (#293): trash takes back an
              // approval, and a request that arrives later carries the old
              // revision and is refused.
              disabled={trashSelectionDisabled}
              aria-describedby={ready ? undefined : waitingId}
              onClick={onTrash}
            >
              {t('basket.bin')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={analyzing || dialogOpen}
              onClick={clear}
            >
              {t('basket.clear')}
            </Button>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {t('basket.capacity', {
            limit: maxTrashBatch,
            locale: formatLocale(),
          })}
        </p>
      </>
    )
  // Like the shelf, never the scroll anchor: the browser keeps the letters
  // in place when a refresh changes the lines above the list (#291).
  const panelClass =
    'grid min-w-0 gap-2 rounded-lg border border-frame bg-card p-3 [overflow-anchor:none]'

  if (wide)
    return (
      <section
        aria-labelledby={headingId}
        className={panelClass}
        onFocus={trackFocus}
      >
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 id={headingId} ref={heading} tabIndex={-1} className="font-bold">
            {t('basket.title')}
          </h2>
          <span className="text-sm text-muted-foreground">
            {count === 0 ? t('basket.empty') : countText}
          </span>
        </div>
        {content}
      </section>
    )

  if (count === 0) return null
  return (
    <div
      className="grid min-w-0 justify-items-start gap-2 [overflow-anchor:none]"
      onFocus={trackFocus}
    >
      <Button
        ref={toggle}
        variant="outline"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        {t('basket.summary', { letters: countText })}
      </Button>
      <div id={panelId} hidden={!open} className="w-full min-w-0">
        <section aria-label={t('basket.title')} className={panelClass}>
          {open && content}
        </section>
      </div>
    </div>
  )
}
