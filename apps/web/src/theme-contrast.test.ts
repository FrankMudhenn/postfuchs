// @vitest-environment node

import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8')

function colorsIn(rule: RegExp): Record<string, string> {
  const block = css.match(rule)?.[1]
  if (!block) throw new Error(`Missing color block matching ${rule}`)
  return Object.fromEntries(
    Array.from(
      block.matchAll(/--color-([\w-]+):\s*(#[\da-f]+);/giu),
      ([, name, hex]) => [name, hex],
    ),
  )
}

const light = colorsIn(/@theme\s*\{([^}]+)\}/u)
const dark = colorsIn(/@variant dark\s*\{([^}]+)\}/u)

function linearChannel(pair: string): number {
  const channel = Number.parseInt(pair, 16) / 255
  return channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string | undefined): number {
  if (!hex || !/^#[\da-f]{6}$/iu.test(hex)) {
    throw new Error(`Expected a six-digit hex color, received ${hex}`)
  }
  const red = linearChannel(hex.slice(1, 3))
  const green = linearChannel(hex.slice(3, 5))
  const blue = linearChannel(hex.slice(5, 7))
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function contrast(
  first: string | undefined,
  second: string | undefined,
): number {
  const a = luminance(first)
  const b = luminance(second)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

it('matches reference contrast ratios for black and mid-gray on white', () => {
  expect(contrast('#000000', '#ffffff')).toBe(21)
  expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2)
})

it('keeps the existing light theme colors', () => {
  expect(light).toMatchObject({
    background: '#f3eee6',
    foreground: '#172a40',
    card: '#ffffff',
    'card-foreground': '#172a40',
    frame: '#5e4e3d',
    'card-head': '#f5eee4',
    'muted-foreground': '#526273',
    border: '#eadfce',
    input: '#8a7660',
    unsaved: '#c08a12',
    ring: '#a43d08',
    destructive: '#a12722',
    primary: '#a43d08',
    'primary-foreground': '#fffdfa',
    secondary: '#f6eadb',
    'secondary-foreground': '#654529',
  })
})

it('uses the specified Dracula background, foreground and primary colors', () => {
  expect(dark).toMatchObject({
    background: '#282a36',
    foreground: '#f8f8f2',
    primary: '#bd93f9',
  })
})

it.each(['background', 'card'])(
  'has sufficient dark text contrast on %s',
  (surface) => {
    for (const ink of [
      'foreground',
      'muted-foreground',
      'primary',
      'destructive',
      'unsaved',
      'emerald-800',
      'amber-800',
      'red-800',
      'yellow-900',
    ]) {
      expect(
        contrast(dark[ink], dark[surface]),
        `${ink} on ${surface}`,
      ).toBeGreaterThanOrEqual(4.5)
    }
  },
)

it.each([
  ['foreground', 'card-head'],
  ['muted-foreground', 'card-head'],
  ['primary-foreground', 'primary'],
  ['background', 'destructive'],
])('has sufficient dark text contrast for %s on %s', (ink, surface) => {
  expect(contrast(dark[ink], dark[surface])).toBeGreaterThanOrEqual(4.5)
})

it.each(['background', 'card'])(
  'has sufficient dark border, focus and indicator contrast on %s',
  (surface) => {
    for (const color of [
      'input',
      'ring',
      'amber-500',
      'red-300',
      'emerald-200',
      'amber-300',
    ]) {
      expect(
        contrast(dark[color], dark[surface]),
        `${color} on ${surface}`,
      ).toBeGreaterThanOrEqual(3)
    }
  },
)

it.each(['muted-foreground', 'primary'])(
  'keeps the dark switch knob visible on the %s track',
  (track) => {
    expect(contrast(dark.background, dark[track])).toBeGreaterThanOrEqual(3)
  },
)

it('remaps every Tailwind palette shade the app uses in dark mode', () => {
  const sourceDir = new URL('./', import.meta.url)
  const shades = new Set<string>()
  for (const file of readdirSync(sourceDir, {
    recursive: true,
    encoding: 'utf8',
  })) {
    if (!/\.tsx?$/u.test(file) || /\.test\.tsx?$/u.test(file)) continue
    const source = readFileSync(new URL(file, sourceDir), 'utf8')
    for (const [, shade] of source.matchAll(
      /\b(?:bg|text|border|ring|outline|fill|stroke|decoration|accent|divide|shadow|from|via|to|placeholder|caret)-((?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3})\b/gu,
    )) {
      if (shade) shades.add(shade)
    }
  }
  expect(shades.size).toBeGreaterThan(0)
  expect([...shades].filter((shade) => !(shade in dark)).sort()).toEqual([])
})
