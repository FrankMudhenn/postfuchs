export const zoomLevels = [1, 1.5, 2, 2.5, 3] as const
export type Zoom = (typeof zoomLevels)[number]

/** Coordinates are fractions of the page frame's width and height. */
export type Point = { x: number; y: number }
export const center: Point = { x: 0.5, y: 0.5 }

export function nearestZoom(scale: number): Zoom {
  const index = Math.min(4, Math.max(0, Math.round((scale - 1) * 2)))
  return zoomLevels[index]!
}

export function stepZoom(scale: Zoom, direction: -1 | 1): Zoom {
  return nearestZoom(scale + direction * 0.5)
}

export function clampOffset(offset: Point, scale: Zoom): Point {
  return {
    x: Math.max(1 - scale, Math.min(0, offset.x)),
    y: Math.max(1 - scale, Math.min(0, offset.y)),
  }
}

/** Keep the point under the anchor under the pointer, including a moving pinch. */
export function zoomAt(
  offset: Point,
  from: Zoom,
  to: Zoom,
  anchor: Point,
  destination = anchor,
): Point {
  const ratio = to / from
  return clampOffset(
    {
      x: destination.x - (anchor.x - offset.x) * ratio,
      y: destination.y - (anchor.y - offset.y) * ratio,
    },
    to,
  )
}

export function centeredOffset(scale: Zoom): Point {
  return zoomAt({ x: 0, y: 0 }, 1, scale, center)
}
