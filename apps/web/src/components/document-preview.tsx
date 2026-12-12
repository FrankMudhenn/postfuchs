import { formatLocale } from '@/lib/i18n'
import { useTranslation } from 'react-i18next'
import type { DocumentDetail } from '@postfuchs/shared'
import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { DocumentPreviewImage } from '@/components/document-preview-image'
import { Button } from '@/components/ui/button'
import { documentTextQuery, letterTitle } from '@/lib/documents'
import {
  center,
  centeredOffset,
  stepZoom,
  zoomAt,
  type Point,
  type Zoom,
} from '@/lib/zoom'

type Mode = 'image' | 'text'
type PreviewZoom = { scale: Zoom; offsets: Record<number, Point> }

const initialZoom: PreviewZoom = { scale: 1, offsets: {} }
const pageSelector = '[data-preview-page]'

function mostVisiblePage(content: HTMLElement) {
  let top = 0
  let bottom = window.innerHeight
  for (
    let parent = content.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    if (parent === document.scrollingElement) continue
    if (
      !['auto', 'scroll', 'hidden', 'clip'].includes(
        getComputedStyle(parent).overflowY,
      )
    )
      continue
    const edge = parent.getBoundingClientRect().top + parent.clientTop
    top = Math.max(top, edge)
    bottom = Math.min(bottom, edge + parent.clientHeight)
  }

  let largest = 0
  let page: number | undefined
  for (const section of content.querySelectorAll<HTMLElement>(pageSelector)) {
    const rect = section.getBoundingClientRect()
    const visible = Math.min(rect.bottom, bottom) - Math.max(rect.top, top)
    if (visible > largest) {
      largest = visible
      page = Number(section.dataset.previewPage)
    }
  }
  return page
}

function TextPage({ page, text }: { page: number; text: string }) {
  const { t } = useTranslation(['letter', 'common'])

  const [copyStatus, setCopyStatus] = useState<'copied' | 'error'>()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  async function copy() {
    clearTimeout(timer.current)
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus('copied')
      timer.current = setTimeout(() => setCopyStatus(undefined), 2000)
    } catch {
      setCopyStatus('error')
    }
  }

  return (
    <section
      data-preview-page={page}
      className="grid gap-3 rounded-lg border border-border bg-card p-4"
    >
      <h3 className="font-medium">
        {t('common:documentPreview.page', { page })}
      </h3>
      <div className="whitespace-pre-wrap wrap-anywhere select-text">
        {text}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-start"
        onClick={() => void copy()}
      >
        {copyStatus === 'copied'
          ? t('preview.copied')
          : t('preview.copyPage', { page })}
      </Button>
      {copyStatus === 'error' && (
        <p role="status" className="text-sm">
          {t('preview.copyFailed')}
        </p>
      )}
    </section>
  )
}

function ZoomControls({
  scale,
  changeZoom,
  bottom = false,
}: {
  scale: Zoom
  changeZoom: (scale: Zoom) => void
  bottom?: boolean
}) {
  const { t } = useTranslation('letter')

  return (
    <div
      role="group"
      aria-label={bottom ? t('preview.zoomBottom') : t('preview.zoom')}
      className="flex flex-wrap items-center gap-2"
    >
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={scale === 1}
        onClick={() => changeZoom(stepZoom(scale, -1))}
      >
        {t('preview.zoomOut')}
      </Button>
      <span
        aria-live={bottom ? undefined : 'polite'}
        className="min-w-[3.5rem] text-center text-sm tabular-nums"
      >
        {t('preview.zoomPercent', {
          percent: (scale * 100).toLocaleString(formatLocale()),
        })}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={scale === 3}
        onClick={() => changeZoom(stepZoom(scale, 1))}
      >
        {t('preview.zoomIn')}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={scale === 1}
        onClick={() => changeZoom(1)}
      >
        {t('preview.actualSize')}
      </Button>
    </div>
  )
}

type PreviewProps = {
  letter: DocumentDetail
  wide: boolean
}

export function DocumentPreview(props: PreviewProps) {
  return <Preview key={props.letter.id} {...props} />
}

function Preview({ letter, wide }: PreviewProps) {
  const { t } = useTranslation('letter')

  // Cached letter details do not include page images or the PDF. Wait only
  // on opening: losing the connection must leave an open preview in place.
  const [ready, setReady] = useState(() => onlineManager.isOnline())
  useEffect(() => {
    if (ready) return
    const check = () => {
      if (onlineManager.isOnline()) setReady(true)
    }
    check()
    return onlineManager.subscribe(check)
  }, [ready])

  const client = useQueryClient()
  const [mode, setMode] = useState<Mode>('image')
  const [zoom, setZoom] = useState(initialZoom)
  const instructionsId = useId()
  const imageContent = useRef<HTMLDivElement>(null)
  const textContent = useRef<HTMLDivElement>(null)
  const [pdfPage, setPdfPage] = useState(1)
  const pageToRestore = useRef<number | undefined>(undefined)
  const lastPage = useRef(1)
  const held = letter.status === 'zu-viele-seiten'
  const ocrFailed = letter.ocrStatus === 'error'
  const text = useQuery({
    ...documentTextQuery(client, letter.id, letter.ocrStatus),
    enabled: mode === 'text' && !held,
  })
  const base = `/api/documents/${letter.id}`

  function switchMode(next: Mode, button: HTMLButtonElement) {
    if (mode === next) return
    const current =
      mode === 'image' ? imageContent.current : textContent.current
    lastPage.current = (current && mostVisiblePage(current)) ?? lastPage.current
    pageToRestore.current = lastPage.current
    // The native PDF viewer accepts a page fragment but exposes no current page.
    if (next === 'image' && wide) setPdfPage(lastPage.current)
    button.focus({ preventScroll: true })
    setMode(next)
  }

  useLayoutEffect(() => {
    const page = pageToRestore.current
    if (
      page === undefined ||
      (mode === 'text' && !held && !text.data && !text.isError)
    )
      return
    const current =
      mode === 'image' ? imageContent.current : textContent.current
    const target =
      current?.querySelector<HTMLElement>(`[data-preview-page="${page}"]`) ??
      current?.querySelector<HTMLElement>(pageSelector) ??
      current
    target?.scrollIntoView?.({ block: 'nearest' })
    pageToRestore.current = undefined
  }, [mode, held, text.data, text.isError])

  const changeZoom = useCallback(
    (scale: Zoom, page?: number, offset?: Point) => {
      setZoom((current) => {
        if (scale === 1) return initialZoom
        const offsets = { ...current.offsets }
        if (scale !== current.scale) {
          for (const key of Object.keys(offsets)) {
            const number = Number(key)
            offsets[number] = zoomAt(
              offsets[number]!,
              current.scale,
              scale,
              center,
            )
          }
        }
        if (page !== undefined && offset) offsets[page] = offset
        return { scale, offsets }
      })
    },
    [],
  )

  const scale = zoom.scale
  const defaultOffset = centeredOffset(scale)
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div role="group" aria-label={t('preview.mode')} className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant={mode === 'image' ? 'default' : 'outline'}
            aria-pressed={mode === 'image'}
            onClick={(event) => switchMode('image', event.currentTarget)}
          >
            {t('preview.image')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === 'text' ? 'default' : 'outline'}
            aria-pressed={mode === 'text'}
            onClick={(event) => switchMode('text', event.currentTarget)}
          >
            {t('preview.text')}
          </Button>
        </div>
        {mode === 'image' &&
          ready &&
          !wide &&
          !ocrFailed &&
          letter.hasPdf &&
          !!letter.pageCount && (
            <ZoomControls scale={scale} changeZoom={changeZoom} />
          )}
      </div>
      {mode === 'text' && (
        <div ref={textContent} className="min-w-0">
          {held ? (
            <p className="rounded-lg border border-border bg-card p-4 text-sm">
              {t('preview.held')}
            </p>
          ) : text.isError && !text.data ? (
            <p
              role="alert"
              className="rounded-lg border border-border bg-card p-4 text-sm"
            >
              {t('preview.textFailed')}
            </p>
          ) : !text.data ? (
            <p role="status" className="text-sm">
              {text.fetchStatus === 'paused'
                ? t('preview.offline')
                : t('preview.textLoading')}
            </p>
          ) : text.data.pages.length ? (
            <div className="grid gap-3">
              {text.data.pages.map((page, index) => (
                <TextPage key={index} page={index + 1} text={page} />
              ))}
            </div>
          ) : (
            <p className="rounded-lg border border-border bg-card p-4 text-sm">
              {letter.ocrStatus === 'pending' || letter.ocrStatus === 'running'
                ? t('preview.recognising')
                : t('preview.noText')}
            </p>
          )}
        </div>
      )}
      <div
        ref={imageContent}
        className="@container min-w-0"
        hidden={mode === 'text'}
      >
        {held && (!wide || !letter.hasPdf) ? (
          <p className="rounded-lg border border-border bg-card p-4 text-sm">
            {t('preview.held')}
          </p>
        ) : !letter.hasPdf ? (
          <p className="rounded-lg border border-border bg-card p-4 text-sm">
            {t('preview.noPdf')}
          </p>
        ) : ocrFailed && !wide ? (
          <p className="rounded-lg border border-border bg-card p-4 text-sm">
            {t('preview.noPreview')}
          </p>
        ) : !ready ? (
          <p role="status">{t('preview.offline')}</p>
        ) : wide ? (
          <iframe
            src={`${base}/pdf${pdfPage > 1 ? `#page=${pdfPage}` : ''}`}
            title={t('preview.pdfTitle', { title: letterTitle(letter) })}
            // Tall enough for a whole A4 page upright at this width (297 / 210)
            // plus the viewer's toolbar, so the page scrolls rather than a
            // small viewer window; never lower than before (80svh).
            className="h-[max(80svh,calc(141.5cqw+5rem))] w-full rounded-lg border border-border bg-card"
          />
        ) : letter.pageCount ? (
          <>
            <p id={instructionsId} className="sr-only">
              {t('preview.shortcuts')}
            </p>
            <ol
              className="grid gap-3"
              aria-label={t('preview.pages')}
              role="list"
            >
              {Array.from({ length: letter.pageCount }, (_, index) => {
                const page = index + 1
                return (
                  <li key={page} data-preview-page={page}>
                    <DocumentPreviewImage
                      src={`${base}/pages/${page}`}
                      page={page}
                      visible={mode === 'image'}
                      instructionsId={instructionsId}
                      scale={scale}
                      offset={zoom.offsets[page] ?? defaultOffset}
                      onView={changeZoom}
                    />
                  </li>
                )
              })}
            </ol>
            {mode === 'image' && scale > 1 && (
              <div className="mt-3">
                <ZoomControls scale={scale} changeZoom={changeZoom} bottom />
              </div>
            )}
          </>
        ) : (
          <p className="rounded-lg border border-border bg-card p-4 text-sm">
            {t('preview.previewPending')}
          </p>
        )}
      </div>
      {letter.hasPdf && ready && (
        <Button variant="outline" className="justify-self-start" asChild>
          <a href={`${base}/pdf`} target="_blank" rel="noopener">
            {t('preview.openPdf')}
          </a>
        </Button>
      )}
    </div>
  )
}
