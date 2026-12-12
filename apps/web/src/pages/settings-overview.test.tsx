import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { SettingsWarningsContext } from '@/lib/settings-warnings'
import { SettingsOverviewPage } from './settings-overview'

afterEach(() => {
  cleanup()
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

function renderOverview() {
  render(
    <MemoryRouter>
      <SaveNoticeProvider>
        <SettingsWarningsContext value={['scanner']}>
          <SettingsOverviewPage />
        </SettingsWarningsContext>
      </SaveNoticeProvider>
    </MemoryRouter>,
  )
}

it('links the eight settings tiles in order and shows section warnings on them', () => {
  renderOverview()

  const links = within(screen.getByRole('main')).getAllByRole('link')
  expect(links.map((link) => link.getAttribute('href'))).toEqual([
    '/einstellungen/ki',
    '/einstellungen/scanner',
    '/einstellungen/speicher',
    '/einstellungen/ablage-regeln',
    '/einstellungen/kalender',
    '/einstellungen/konten',
    '/einstellungen/status',
    '/einstellungen/ueber',
  ])
  expect(links[1]).toHaveAccessibleName(
    'Scanner Wie gescannte Briefe bei PostFuchs ankommen. Hier gibt es einen Hinweis.',
  )
  expect(screen.getAllByText('Hier gibt es einen Hinweis.')).toHaveLength(1)
})

it('selects the device scheme by default', () => {
  renderOverview()

  const group = screen.getByRole('group', { name: 'Farbschema' })
  expect(
    within(group).getByRole('radio', { name: 'Wie das Gerät' }),
  ).toBeChecked()
})

it('saves and applies the dark scheme when selected', async () => {
  const user = userEvent.setup()
  renderOverview()

  const dark = screen.getByRole('radio', { name: 'Dunkel' })
  await user.click(dark)

  expect(dark).toBeChecked()
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  expect(localStorage.getItem('postfuchs-theme')).toBe('dark')
})

it('shows the scheme the page currently uses when opening the settings', () => {
  // Another tab may have saved a different choice since this page loaded.
  localStorage.setItem('postfuchs-theme', 'dark')
  document.documentElement.dataset.theme = 'light'
  renderOverview()

  expect(screen.getByRole('radio', { name: 'Hell' })).toBeChecked()
})
