import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { GiroCode } from '@/components/girocode'
import { scan } from '@/test-support/girocode-scan'

afterEach(cleanup)

function renderCode(payload: string) {
  render(<GiroCode payload={payload} />)
  return screen.getByRole('img', { name: 'GiroCode für die Banking-App' })
}

it('draws a QR code that a reader decodes to the exact EPC text', () => {
  const svg = renderCode(
    'BCD\n002\n1\nSCT\n\nStadtwerke Musterstadt GmbH\nDE89370400440532013000\nEUR128.45\n\n\nRE-2026-0815 Kd 4711',
  )
  expect(scan(svg)).toBe(
    'BCD\n002\n1\nSCT\n\nStadtwerke Musterstadt GmbH\nDE89370400440532013000\nEUR128.45\n\n\nRE-2026-0815 Kd 4711',
  )
})

it('keeps umlauts as UTF-8, as version 002 of the EPC code declares', () => {
  const svg = renderCode(
    'BCD\n002\n1\nSCT\n\nMüller & Söhne Bäckerei\nDE89370400440532013000\nEUR5.00\n\n\nBrötchen März',
  )
  expect(scan(svg)).toBe(
    'BCD\n002\n1\nSCT\n\nMüller & Söhne Bäckerei\nDE89370400440532013000\nEUR5.00\n\n\nBrötchen März',
  )
})

it('still fits the longest payload the guidelines allow (331 bytes)', () => {
  // 67 × "Ä" (2 bytes each) as name and 140 × "B": exactly 331 bytes.
  const name = 'Ä'.repeat(67)
  const reference = 'B'.repeat(140)
  const payload = `BCD\n002\n1\nSCT\n\n${name}\nDE89370400440532013000\nEUR999999999.99\n\n\n${reference}`
  expect(new TextEncoder().encode(payload)).toHaveLength(331)
  expect(scan(renderCode(payload))).toBe(payload)
})

it('draws dark modules on a white background in every theme', () => {
  const svg = renderCode(
    'BCD\n002\n1\nSCT\n\nStadtwerke Musterstadt GmbH\nDE89370400440532013000\nEUR5.00',
  )
  const size = svg.getAttribute('viewBox')?.split(' ')[2]
  const background = svg.querySelector('rect')
  expect(background?.getAttribute('fill')).toBe('#fff')
  expect(background?.getAttribute('width')).toBe(size)
  expect(background?.getAttribute('height')).toBe(size)
  expect(svg.querySelector('path')?.getAttribute('fill')).toBe('#000')
})
