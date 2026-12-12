import '@testing-library/jest-dom/vitest'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import { PageHelpButton } from './page-help'

const dialogName = 'Was kann ich hier machen?'

function renderHelp(
  pathname: string,
  buttonName = 'Hilfe: Was kann ich hier machen?',
) {
  const user = userEvent.setup()
  render(
    <MemoryRouter initialEntries={[pathname]}>
      <PageHelpButton />
    </MemoryRouter>,
  )
  const button = screen.getByRole('button', {
    name: buttonName,
  })
  return { button, user }
}

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await setLanguage('de')
  localStorage.clear()
})

it('opens help for the current page without fetching and restores focus on Escape', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected request'))
  const { button, user } = renderHelp('/papierkorb')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

  await user.click(button)
  const dialog = within(screen.getByRole('dialog', { name: dialogName }))
  expect(dialog.getByText('Papierkorb', { exact: true })).toBeVisible()
  expect(
    dialog.getByText(
      'Mit „Endgültig löschen“ einen Brief aus PostFuchs entfernen. PostFuchs fragt vorher nach; in älteren Sicherungen kann er noch stecken.',
    ),
  ).toBeVisible()
  expect(dialog.getByRole('heading', { name: 'Gut zu wissen' })).toBeVisible()
  expect(fetch).toHaveBeenCalledTimes(0)

  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await waitFor(() => expect(button).toHaveFocus())
  expect(fetch).toHaveBeenCalledTimes(0)
})

it.each(['Alles klar', 'Schließen'])('closes via %s', async (name) => {
  const { button, user } = renderHelp('/papierkorb')
  await user.click(button)
  const dialog = within(screen.getByRole('dialog', { name: dialogName }))
  await user.click(dialog.getByRole('button', { name }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await waitFor(() => expect(button).toHaveFocus())
})

it('shows sign-in help without a session', async () => {
  const { button, user } = renderHelp('/anmelden')
  await user.click(button)
  const dialog = within(screen.getByRole('dialog', { name: dialogName }))
  expect(dialog.getByText('Anmelden', { exact: true })).toBeVisible()
})

it('omits the notes box when there are no notes', async () => {
  const { button, user } = renderHelp('/gibt-es-nicht')
  await user.click(button)
  const dialog = within(screen.getByRole('dialog', { name: dialogName }))
  expect(
    dialog.getByText('Seite nicht gefunden', { exact: true }),
  ).toBeVisible()
  expect(
    dialog.queryByRole('heading', { name: 'Gut zu wissen' }),
  ).not.toBeInTheDocument()
})

it('expands detailed help, jumps to a section and closes it on reopening', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected request'))
  const { button, user } = renderHelp('/zu-erledigen')
  await user.click(button)
  const dialog = within(screen.getByRole('dialog', { name: dialogName }))
  const more = dialog.getByRole('button', {
    name: 'Ausführliche Hilfe',
  })
  expect(more).toHaveAttribute('aria-expanded', 'false')
  expect(dialog.queryByRole('navigation')).not.toBeInTheDocument()

  await user.click(more)
  expect(
    dialog.getByRole('button', {
      name: 'Ausführliche Hilfe zuklappen',
    }),
  ).toHaveAttribute('aria-expanded', 'true')
  expect(
    dialog.getByRole('heading', { name: 'Die Zahlen ganz oben' }),
  ).toBeVisible()
  expect(
    dialog.getByRole('heading', { name: 'Als bezahlt markieren' }),
  ).toBeVisible()
  const heading = dialog.getByRole('heading', {
    name: 'Zurückstellen',
  })
  const scrollIntoView = vi.fn()
  Object.assign(heading, { scrollIntoView })
  const sections = within(
    dialog.getByRole('navigation', { name: 'Abschnitte' }),
  )
  await user.click(sections.getByRole('button', { name: 'Zurückstellen' }))
  expect(heading).toHaveFocus()
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })

  await user.click(dialog.getByRole('button', { name: 'Alles klar' }))
  await user.click(button)
  const reopened = within(screen.getByRole('dialog', { name: dialogName }))
  expect(
    reopened.getByRole('button', { name: 'Ausführliche Hilfe' }),
  ).toHaveAttribute('aria-expanded', 'false')
  expect(reopened.queryByRole('navigation')).not.toBeInTheDocument()
  expect(fetch).toHaveBeenCalledTimes(0)
})

it('opens and expands the English help without fetching', async () => {
  await setLanguage('en')
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected request'))
  const { button, user } = renderHelp(
    '/zu-erledigen',
    'Help: What can I do here?',
  )
  await user.click(button)
  const dialog = within(
    screen.getByRole('dialog', { name: 'What can I do here?' }),
  )
  await user.click(dialog.getByRole('button', { name: 'Detailed help' }))
  expect(
    dialog.getByRole('heading', { name: 'The figures at the top' }),
  ).toBeVisible()
  expect(fetch).toHaveBeenCalledTimes(0)
})
