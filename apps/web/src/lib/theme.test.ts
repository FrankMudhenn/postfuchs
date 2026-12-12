import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyThemeChoice, readThemeChoice, saveThemeChoice } from './theme'

function metaColors() {
  return Array.from(
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
    (meta) => meta.content,
  )
}

beforeEach(() => {
  document.head.innerHTML = `
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#fff8ef">
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#282a36">
  `
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.head.replaceChildren()
})

it('defaults to the device scheme when the stored choice is missing or invalid', () => {
  expect(readThemeChoice()).toBe('system')
  localStorage.setItem('postfuchs-theme', 'invalid')
  expect(readThemeChoice()).toBe('system')
})

it.each(['light', 'dark', 'system'])('reads the stored choice %s', (choice) => {
  localStorage.setItem('postfuchs-theme', choice)
  expect(readThemeChoice()).toBe(choice)
})

it('defaults to the device scheme when reading storage fails', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('Storage unavailable')
  })
  expect(readThemeChoice()).toBe('system')
})

it('applies each choice to the root element and both theme-color tags', () => {
  applyThemeChoice('dark')
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  expect(metaColors()).toEqual(['#282a36', '#282a36'])

  applyThemeChoice('light')
  expect(document.documentElement.getAttribute('data-theme')).toBe('light')
  expect(metaColors()).toEqual(['#fff8ef', '#fff8ef'])

  applyThemeChoice('system')
  expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  expect(metaColors()).toEqual(['#fff8ef', '#282a36'])
})

it('saves and applies the choice immediately', () => {
  saveThemeChoice('dark')
  expect(localStorage.getItem('postfuchs-theme')).toBe('dark')
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  expect(metaColors()).toEqual(['#282a36', '#282a36'])
})

it('applies the choice even if saving to storage fails', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage unavailable')
  })
  saveThemeChoice('light')
  expect(document.documentElement.getAttribute('data-theme')).toBe('light')
  expect(metaColors()).toEqual(['#fff8ef', '#fff8ef'])
})
