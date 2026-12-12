import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CredentialsForm } from './auth-form'

afterEach(cleanup)

it.each([
  { busyLabel: 'Anmeldung läuft …', announced: 'Anmeldung läuft …' },
  { busyLabel: undefined, announced: 'Läuft …' },
])(
  'shows the running sign-in on the button (label: $busyLabel)',
  ({ busyLabel, announced }) => {
    render(
      <CredentialsForm
        submitLabel="Anmelden"
        busyLabel={busyLabel}
        pending
        submit={() => Promise.resolve()}
      />,
    )

    const button = screen.getByRole('button', { name: 'Anmelden' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    const region = document.querySelector('[aria-live="polite"]')
    expect(region).toHaveTextContent(announced)
  },
)
