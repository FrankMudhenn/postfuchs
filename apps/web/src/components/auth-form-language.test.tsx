import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import { CredentialsForm } from './auth-form'

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await setLanguage('de')
})

const labels = {
  de: {
    username: 'Benutzername',
    password: 'Passwort',
    repeat: 'Passwort wiederholen',
    displayName: 'Anzeigename (freiwillig)',
    setupCode: 'Einrichtungscode',
  },
  en: {
    username: 'Username',
    password: 'Password',
    repeat: 'Repeat password',
    displayName: 'Display name (optional)',
    setupCode: 'Setup code',
  },
} as const

const valid = {
  username: 'anna',
  password: 'beispiel-passwort',
  displayName: 'Anna',
  setupCode: 'a'.repeat(24),
}

it.each([
  [
    'de',
    { username: 'a!' },
    'Der Benutzername muss 3 bis 32 Zeichen lang sein und darf nur Buchstaben (A–Z), Ziffern, Punkte, Unterstriche und Bindestriche enthalten.',
  ],
  [
    'en',
    { username: 'a!' },
    'The username must be 3 to 32 characters long. Use only letters (A–Z), numbers, full stops, underscores and hyphens.',
  ],
  [
    'de',
    { password: 'kurz' },
    'Das Passwort muss mindestens 10 Zeichen lang sein.',
  ],
  [
    'en',
    { password: 'kurz' },
    'The password must be at least 10 characters long.',
  ],
  [
    'de',
    { displayName: 'ㅤ' },
    'Der Anzeigename muss mindestens einen Buchstaben oder eine Ziffer enthalten.',
  ],
  [
    'en',
    { displayName: 'ㅤ' },
    'The display name must include at least one letter or number.',
  ],
  [
    'de',
    { setupCode: 'kurz' },
    'Bitte gib einen gültigen Einrichtungscode ein.',
  ],
  ['en', { setupCode: 'kurz' }, 'Please enter a valid setup code.'],
] as const)(
  'names the failed setup check in %s: %j',
  async (language, change, message) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([
      language === 'de' ? 'de-DE' : 'en-GB',
    ])
    await setLanguage(language)
    const submit = vi.fn(() => Promise.resolve())
    render(
      <CredentialsForm
        submitLabel="OK"
        mode="setup"
        pending={false}
        submit={submit}
      />,
    )
    const values = { ...valid, ...change }
    const label = labels[language]
    const set = (name: string, value: string) =>
      fireEvent.change(screen.getByLabelText(name, { exact: true }), {
        target: { value },
      })
    set(label.username, values.username)
    set(label.password, values.password)
    set(label.repeat, values.password)
    set(label.displayName, values.displayName)
    set(label.setupCode, values.setupCode)
    fireEvent.submit(
      screen.getByRole('button', { name: 'OK' }).closest('form')!,
    )

    expect(await screen.findByText(message)).toBeVisible()
    expect(submit).not.toHaveBeenCalled()
  },
)

it.each([
  ['de', 'Passwort', 'Das Passwort darf höchstens 256 Zeichen lang sein.'],
  ['en', 'Password', 'The password can be up to 256 characters long.'],
] as const)(
  'names a too long password at sign-in in %s',
  async (language, passwordLabel, message) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([
      language === 'de' ? 'de-DE' : 'en-GB',
    ])
    await setLanguage(language)
    const submit = vi.fn(() => Promise.resolve())
    render(<CredentialsForm submitLabel="OK" pending={false} submit={submit} />)
    fireEvent.change(
      screen.getByLabelText(language === 'de' ? 'Benutzername' : 'Username', {
        exact: true,
      }),
      { target: { value: 'anna' } },
    )
    fireEvent.change(screen.getByLabelText(passwordLabel, { exact: true }), {
      target: { value: 'a'.repeat(257) },
    })
    fireEvent.submit(
      screen.getByRole('button', { name: 'OK' }).closest('form')!,
    )

    expect(await screen.findByText(message)).toBeVisible()
    expect(submit).not.toHaveBeenCalled()
  },
)

it.each([
  [
    'de',
    'Dein aktuelles Passwort',
    'Das Passwort muss mindestens 10 Zeichen lang sein.',
  ],
  [
    'en',
    'Your current password',
    'The password must be at least 10 characters long.',
  ],
] as const)(
  'names a too short current password when adding an account in %s',
  async (language, currentLabel, message) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([
      language === 'de' ? 'de-DE' : 'en-GB',
    ])
    await setLanguage(language)
    const submit = vi.fn(() => Promise.resolve())
    render(
      <CredentialsForm
        submitLabel="OK"
        mode="add"
        pending={false}
        submit={submit}
      />,
    )
    const label = labels[language]
    const set = (name: string, value: string) =>
      fireEvent.change(screen.getByLabelText(name, { exact: true }), {
        target: { value },
      })
    set(label.username, valid.username)
    set(label.password, valid.password)
    set(label.repeat, valid.password)
    set(currentLabel, 'kurz')
    fireEvent.submit(
      screen.getByRole('button', { name: 'OK' }).closest('form')!,
    )

    expect(await screen.findByText(message)).toBeVisible()
    expect(submit).not.toHaveBeenCalled()
  },
)
