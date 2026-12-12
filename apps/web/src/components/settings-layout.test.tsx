import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { SettingsPart } from './settings-layout'

afterEach(cleanup)

it('announces the unsaved tag in a status region that is there before the tag appears', () => {
  const { rerender } = render(
    <SettingsPart title="Verbindung" saveMode="button" dirty={false}>
      <input aria-label="Adresse" />
    </SettingsPart>,
  )
  // Screen readers only announce changes inside a region that already exists.
  const region = screen.getByRole('status')
  expect(region).toBeEmptyDOMElement()

  rerender(
    <SettingsPart title="Verbindung" saveMode="button" dirty>
      <input aria-label="Adresse" />
    </SettingsPart>,
  )
  expect(screen.getByRole('status')).toBe(region)
  expect(region).toHaveTextContent(
    /^Verbindung: ✎ Nicht gespeichert\. Erst der Knopf am Ende dieses Bereichs speichert deine Eingaben\.$/u,
  )
  expect(screen.getByText('Nicht gespeichert')).toBeVisible()

  rerender(
    <SettingsPart title="Verbindung" saveMode="button" dirty={false}>
      <input aria-label="Adresse" />
    </SettingsPart>,
  )
  expect(region).toBeEmptyDOMElement()
})

it('shows no hint about how the group saves', () => {
  render(
    <SettingsPart title="Zeitplan" saveMode="instant">
      <input type="checkbox" aria-label="Tägliche Sicherung" />
    </SettingsPart>,
  )
  expect(
    screen.getByRole('heading', { name: 'Zeitplan', level: 3 }),
  ).toBeVisible()
  expect(
    screen.queryByText(/speichert (beim Anklicken|mit dem Knopf)/u),
  ).toBeNull()
})
