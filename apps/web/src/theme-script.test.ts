import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import html from '../index.html?raw'
import script from '../public/theme.js?raw'

const runThemeScript = new Function(script)

function metaColors() {
  return Array.from(
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
    (meta) => meta.content,
  )
}

beforeEach(() => {
  document.head.innerHTML = new DOMParser().parseFromString(
    html,
    'text/html',
  ).head.innerHTML
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.head.replaceChildren()
})

it('applies a saved dark scheme before the app loads', () => {
  localStorage.setItem('postfuchs-theme', 'dark')
  runThemeScript()
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  expect(metaColors()).toEqual(['#282a36', '#282a36'])
})

it('uses the device scheme when the stored choice is invalid', () => {
  localStorage.setItem('postfuchs-theme', 'invalid')
  runThemeScript()
  expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  expect(metaColors()).toEqual(['#fff8ef', '#282a36'])
})

it('keeps the device scheme when reading local storage fails', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('Storage unavailable')
  })
  expect(runThemeScript).not.toThrow()
  expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  expect(metaColors()).toEqual(['#fff8ef', '#282a36'])
})
