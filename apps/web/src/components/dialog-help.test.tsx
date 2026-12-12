import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SubmitEvent } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { DialogHelp } from './dialog-help'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('opens assignment help and its details without submitting or fetching', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected request'))
  const submit = vi.fn((event: SubmitEvent<HTMLFormElement>) =>
    event.preventDefault(),
  )
  const user = userEvent.setup()
  render(
    <form onSubmit={submit}>
      <DialogHelp topic="assign" />
    </form>,
  )

  const help = screen.getByRole('button', { name: 'Hilfe zu diesem Fenster' })
  expect(help).toHaveAttribute('aria-expanded', 'false')
  expect(
    screen.queryByText(/^Hier legst du fest, wohin dieser Brief gehört\./u),
  ).not.toBeInTheDocument()

  await user.click(help)
  expect(
    screen.getByText(/^Hier legst du fest, wohin dieser Brief gehört\./u),
  ).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Hilfe zuklappen' }),
  ).toHaveAttribute('aria-expanded', 'true')

  const more = screen.getByRole('button', { name: 'Mehr dazu' })
  expect(more).toHaveAttribute('aria-expanded', 'false')
  await user.click(more)
  expect(
    screen.getByRole('heading', { name: 'Mehrere Briefe auf einmal' }),
  ).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Weniger anzeigen' }),
  ).toHaveAttribute('aria-expanded', 'true')
  expect(submit).toHaveBeenCalledTimes(0)
  expect(fetch).toHaveBeenCalledTimes(0)
})
