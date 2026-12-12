import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { Button } from './button'

afterEach(cleanup)

it('announces a running action and ignores subsequent clicks', async () => {
  const user = userEvent.setup()
  const onClick = vi.fn()
  const { rerender } = render(
    <Button busy={false} onClick={onClick}>
      Sichern
    </Button>,
  )
  const button = screen.getByRole('button', { name: 'Sichern' })
  const status = liveRegion()
  expect(button.nextElementSibling).toBe(status)
  expect(status).toBeEmptyDOMElement()
  await user.click(button)
  expect(onClick).toHaveBeenCalledTimes(1)

  rerender(
    <Button busy onClick={onClick}>
      Sichern
    </Button>,
  )

  expect(screen.getByRole('button', { name: 'Sichern' })).toBeDisabled()
  expect(button).toHaveAttribute('aria-busy', 'true')
  expect(button.querySelector('svg')).toHaveClass('animate-spin')
  expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  expect(status).toHaveTextContent('Läuft …')
  await user.click(button)
  expect(onClick).toHaveBeenCalledTimes(1)
})

it('announces a custom label without changing the button name', () => {
  render(
    <Button busy busyLabel="Sicherung läuft …">
      Sichern
    </Button>,
  )

  expect(screen.getByRole('button', { name: 'Sichern' })).toBeVisible()
  expect(liveRegion()).toHaveTextContent('Sicherung läuft …')
})

/** The one polite live region of the rendered tree (no status role, so it never collides with page messages). */
function liveRegion() {
  const regions = document.querySelectorAll<HTMLElement>('[aria-live="polite"]')
  expect(regions).toHaveLength(1)
  return regions[0]!
}
