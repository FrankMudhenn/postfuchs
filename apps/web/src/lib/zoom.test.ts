import { expect, it } from 'vitest'
import {
  centeredOffset,
  clampOffset,
  nearestZoom,
  stepZoom,
  zoomAt,
} from './zoom'

it('steps through the five levels and stops at either end', () => {
  expect(stepZoom(1, -1)).toBe(1)
  expect(stepZoom(1, 1)).toBe(1.5)
  expect(stepZoom(1.5, 1)).toBe(2)
  expect(stepZoom(2, 1)).toBe(2.5)
  expect(stepZoom(2.5, 1)).toBe(3)
  expect(stepZoom(3, 1)).toBe(3)
  expect(stepZoom(3, -1)).toBe(2.5)
  expect(stepZoom(1.5, -1)).toBe(1)
})

it('rounds a pinch to the nearest level within the range', () => {
  expect(nearestZoom(0.8)).toBe(1)
  expect(nearestZoom(1.24)).toBe(1)
  expect(nearestZoom(1.26)).toBe(1.5)
  expect(nearestZoom(2.72)).toBe(2.5)
  expect(nearestZoom(2.78)).toBe(3)
  expect(nearestZoom(4)).toBe(3)
})

it('clamps both axes so the page covers the entire frame', () => {
  expect(clampOffset({ x: -0.75, y: 0.3 }, 1.5)).toEqual({ x: -0.5, y: 0 })
  expect(clampOffset({ x: -0.25, y: -1.25 }, 2)).toEqual({ x: -0.25, y: -1 })
  expect(clampOffset({ x: -0.75, y: 0.3 }, 1)).toEqual({ x: 0, y: 0 })
  expect(centeredOffset(2.5)).toEqual({ x: -0.75, y: -0.75 })
})

it('keeps an anchored point in place through zoom in and out', () => {
  expect(zoomAt({ x: 0, y: 0 }, 1, 2, { x: 0.25, y: 0.75 })).toEqual({
    x: -0.25,
    y: -0.75,
  })
  expect(zoomAt({ x: -0.5, y: -0.75 }, 2, 1.5, { x: 0.5, y: 0.25 })).toEqual({
    x: -0.25,
    y: -0.5,
  })
  expect(zoomAt({ x: -1, y: -1 }, 2, 1.5, { x: 0.75, y: 0 })).toEqual({
    x: -0.5,
    y: -0.5,
  })
})

it('follows the center of a moving pinch', () => {
  expect(
    zoomAt({ x: 0, y: 0 }, 1, 2, { x: 0.25, y: 0.5 }, { x: 0.375, y: 0.25 }),
  ).toEqual({
    x: -0.125,
    y: -0.75,
  })
})
