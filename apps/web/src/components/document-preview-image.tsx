import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  center,
  clampOffset,
  nearestZoom,
  stepZoom,
  zoomAt,
  type Point,
  type Zoom,
} from '@/lib/zoom'

type PageView = { scale: Zoom; offset: Point }
type Pinch = PageView & { anchor: Point; distance: number }
type Drag = { start: Point; last: Point; offset: Point; moved: boolean }

const largeRetryDelays = [2000, 5000]

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const midpoint = (a: Point, b: Point) => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
})

function pointInFrame(frame: HTMLDivElement, point: Point): Point {
  const rect = frame.getBoundingClientRect()
  return {
    x: (point.x - rect.left - frame.clientLeft) / (frame.clientWidth || 1),
    y: (point.y - rect.top - frame.clientTop) / (frame.clientHeight || 1),
  }
}

export function DocumentPreviewImage({
  src,
  page,
  scale,
  offset,
  visible,
  instructionsId,
  onView,
}: PageView & {
  src: string
  page: number
  visible: boolean
  instructionsId: string
  onView: (scale: Zoom, page: number, offset: Point) => void
}) {
  const { t } = useTranslation()
  const frame = useRef<HTMLDivElement>(null)
  const wheelDelta = useRef(0)
  const pointers = useRef(new Map<number, Drag>())
  const pinch = useRef<Pinch | null>(null)
  const tap = useRef<{ point: Point; time: number; type: string } | null>(null)
  const [largeResult, setLargeResult] = useState<'loaded' | 'fallback'>()
  const [largeAttempt, setLargeAttempt] = useState(0)
  const largeRetry = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  )
  const zoomed = visible && scale > 1
  const largeLoaded = largeResult === 'loaded'
  const label = t('documentPreview.page', { page })

  useEffect(() => {
    if (!zoomed) return
    return () => {
      clearTimeout(largeRetry.current)
      largeRetry.current = undefined
    }
  }, [zoomed])

  function retryLargeImage() {
    const delay = largeRetryDelays[largeAttempt]
    if (
      !zoomed ||
      largeResult ||
      delay === undefined ||
      largeRetry.current !== undefined
    )
      return
    largeRetry.current = setTimeout(() => {
      largeRetry.current = undefined
      setLargeAttempt(largeAttempt + 1)
    }, delay)
  }

  useEffect(() => {
    const element = frame.current
    if (!element) return
    function wheel(event: WheelEvent) {
      if (!event.ctrlKey) {
        wheelDelta.current = 0
        return
      }
      const mode = event.deltaMode
      const delta = event.deltaY
      if (!element || delta === 0) return
      event.preventDefault()
      let total = delta
      if (mode === 0) {
        total = wheelDelta.current += delta
        if (Math.abs(total) < 100) return
      }
      wheelDelta.current = 0
      const next = stepZoom(scale, total < 0 ? 1 : -1)
      if (next === scale) return
      const anchor = pointInFrame(element, {
        x: event.clientX,
        y: event.clientY,
      })
      onView(next, page, zoomAt(offset, scale, next, anchor))
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [scale, offset, onView, page])

  function pan(element: HTMLDivElement, x: number, y: number, from = offset) {
    const next = clampOffset(
      {
        x: from.x + x / (element.clientWidth || 1),
        y: from.y + y / (element.clientHeight || 1),
      },
      scale,
    )
    if (next.x === offset.x && next.y === offset.y) return false
    onView(scale, page, next)
    return true
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    let next: Zoom
    switch (event.key) {
      case '+':
      case '=':
        next = stepZoom(scale, 1)
        break
      case '-':
        next = stepZoom(scale, -1)
        break
      case '0':
        next = 1
        break
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowDown':
        if (
          scale > 1 &&
          pan(
            event.currentTarget,
            event.key === 'ArrowLeft'
              ? 48
              : event.key === 'ArrowRight'
                ? -48
                : 0,
            event.key === 'ArrowUp' ? 48 : event.key === 'ArrowDown' ? -48 : 0,
          )
        ) {
          event.preventDefault()
        }
        return
      default:
        return
    }
    if (next === scale) return
    event.preventDefault()
    onView(next, page, zoomAt(offset, scale, next, center))
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || pointers.current.size >= 2) return
    const element = event.currentTarget
    const point = { x: event.clientX, y: event.clientY }
    pointers.current.set(event.pointerId, {
      start: point,
      last: point,
      offset,
      moved: false,
    })
    element.setPointerCapture(event.pointerId)
    const [first, second] = pointers.current.values()
    if (first && second) {
      tap.current = null
      pinch.current = {
        scale,
        offset,
        distance: Math.max(1, distance(first.last, second.last)),
        anchor: pointInFrame(element, midpoint(first.last, second.last)),
      }
    }
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const pointer = pointers.current.get(event.pointerId)
    if (!pointer) return
    const element = event.currentTarget
    pointer.last = { x: event.clientX, y: event.clientY }
    if (distance(pointer.start, pointer.last) > 12) pointer.moved = true
    const [first, second] = pointers.current.values()
    const gesture = pinch.current
    if (gesture && first && second) {
      const next = nearestZoom(
        (gesture.scale * distance(first.last, second.last)) / gesture.distance,
      )
      const destination = pointInFrame(
        element,
        midpoint(first.last, second.last),
      )
      onView(
        next,
        page,
        zoomAt(
          gesture.offset,
          gesture.scale,
          next,
          gesture.anchor,
          destination,
        ),
      )
    } else if (scale > 1) {
      pan(
        element,
        pointer.last.x - pointer.start.x,
        pointer.last.y - pointer.start.y,
        pointer.offset,
      )
    }
  }

  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    const pointer = pointers.current.get(event.pointerId)
    if (!pointer) return
    const wasPinching = pinch.current !== null
    releasePointer(event.pointerId)

    const point = { x: event.clientX, y: event.clientY }
    if (wasPinching || pointer.moved || distance(pointer.start, point) > 12) {
      tap.current = null
      return
    }
    const previous = tap.current
    if (
      previous &&
      previous.type === event.pointerType &&
      event.timeStamp - previous.time <= 350 &&
      distance(previous.point, point) <= 28
    ) {
      tap.current = null
      const next = scale === 1 ? 2 : 1
      onView(
        next,
        page,
        zoomAt(offset, scale, next, pointInFrame(event.currentTarget, point)),
      )
    } else {
      tap.current = { point, time: event.timeStamp, type: event.pointerType }
    }
  }

  function releasePointer(id: number) {
    if (!pointers.current.delete(id)) return
    const [remaining] = pointers.current.values()
    if (remaining) {
      remaining.start = remaining.last
      remaining.offset = offset
    } else {
      pinch.current = null
    }
  }

  function pointerLost(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return
    releasePointer(event.pointerId)
    tap.current = null
  }

  const transform = `translate(${offset.x * 100}%, ${offset.y * 100}%) scale(${scale})`
  return (
    <div
      ref={frame}
      role="group"
      aria-label={t('documentPreview.zoom', {
        page,
        percent: scale * 100,
      })}
      aria-describedby={instructionsId}
      tabIndex={0}
      onKeyDown={keyDown}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerLost}
      onLostPointerCapture={pointerLost}
      className="relative overflow-hidden rounded-lg border border-border bg-card select-none focus-visible:outline-2 focus-visible:outline-ring"
      style={{
        touchAction: scale === 1 ? 'pan-y' : 'none',
        cursor: scale > 1 ? 'grab' : undefined,
      }}
    >
      <img
        src={src}
        alt={largeLoaded ? '' : label}
        aria-hidden={largeLoaded || undefined}
        loading="lazy"
        draggable={false}
        className={`aspect-[auto_612/792] h-auto w-full origin-top-left ${largeLoaded ? 'invisible' : ''}`}
        style={{ transform }}
      />
      {(zoomed || largeLoaded) && largeResult !== 'fallback' && (
        <img
          key={largeAttempt}
          src={`${src}/large${largeAttempt ? `?versuch=${largeAttempt}` : ''}`}
          alt={largeLoaded ? label : ''}
          aria-hidden={!largeLoaded || undefined}
          loading="lazy"
          draggable={false}
          className={`absolute inset-0 size-full origin-top-left ${largeLoaded ? '' : 'invisible'}`}
          style={{ transform }}
          onError={retryLargeImage}
          onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
            clearTimeout(largeRetry.current)
            largeRetry.current = undefined
            setLargeResult(
              naturalWidth <= 600 && naturalHeight <= 600
                ? 'fallback'
                : 'loaded',
            )
          }}
        />
      )}
    </div>
  )
}
