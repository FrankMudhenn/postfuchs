import '@testing-library/jest-dom/vitest'
import type { CalendarStatus } from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { sessionKey } from '@/lib/api'
import { CalendarPage } from './calendar'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const savedStatus: CalendarStatus = {
  configured: true,
  enabled: false,
  serverUrl: 'https://192.0.2.10/dav',
  username: 'testkonto',
  hasPassword: true,
  calendarUrl: 'https://192.0.2.10/dav/bisher/',
  calendarName: 'Bisher',
  allowHomeNetwork: false,
  includePrivate: false,
  kinds: ['termin', 'frist', 'einreichen', 'wiedervorlage'],
  reminderTerminDays: 1,
  reminderFristDays: 3,
  state: 'off',
  error: null,
  errorAt: null,
  lastSuccessAt: null,
  entryCount: 0,
  pendingCount: 0,
  failedCount: 0,
}

const foundCalendars = {
  ok: true,
  calendars: [
    { url: 'https://192.0.2.10/dav/arbeit/', name: 'Arbeit' },
    { url: 'https://192.0.2.10/dav/familie/', name: 'Familie' },
  ],
}

type Request = {
  path: string
  method: string
  body: unknown
  csrfToken: string | null
}

function renderPage({
  status = () => savedStatus,
  testResult = () => Response.json(foundCalendars),
  save = () => Response.json(savedStatus),
  sync,
  remove,
}: {
  status?: () => CalendarStatus
  testResult?: () => Response | Promise<Response>
  save?: () => Response | Promise<Response>
  sync?: () => Promise<Response>
  remove?: () => Response | Promise<Response>
} = {}) {
  const requests: Request[] = []
  vi.stubGlobal('fetch', (async (input, init) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    requests.push({
      path,
      method,
      body: init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
      csrfToken: new Headers(init?.headers).get('x-csrf-token'),
    })
    if (path === '/api/calendar' && method === 'GET')
      return Response.json(status())
    if (path === '/api/calendar/test' && method === 'POST') return testResult()
    if (
      path === '/api/calendar/settings' &&
      (method === 'PUT' || method === 'PATCH')
    )
      return save()
    if (path === '/api/calendar/sync' && method === 'POST' && sync)
      return sync()
    if (path === '/api/calendar/remove-all' && method === 'POST' && remove)
      return remove()
    throw new Error(`Unexpected request: ${method} ${path}`)
  }) satisfies typeof fetch)

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  client.setQueryDefaults(sessionKey, { gcTime: Infinity })
  client.setQueryData(sessionKey, {
    account: { id: 1, username: 'testkonto', displayName: 'Testkonto' },
    setupRequired: false,
    csrfToken: 'test-token',
    timeZone: 'Europe/Berlin',
    sourceUrl: null,
  })
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <CalendarPage />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return { requests, user: userEvent.setup() }
}

it('shows a stored password only as a placeholder', async () => {
  renderPage()

  const password = await screen.findByLabelText('Passwort oder App-Passwort')
  expect(password).toHaveAttribute('type', 'password')
  expect(password).toHaveValue('')
  expect(password).toHaveAttribute(
    'placeholder',
    'Gespeichert. Leer lassen, um es zu behalten.',
  )
})

it('omits the password key when saving with an empty password field', async () => {
  const { user, requests } = renderPage({
    save: () => Response.json({ ...savedStatus, allowHomeNetwork: true }),
  })
  await user.click(
    await screen.findByRole('switch', {
      name: 'Kalender im Heimnetz erlauben',
    }),
  )
  expect(
    await screen.findByText('Gespeichert: Kalender im Heimnetz sind erlaubt.'),
  ).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Verbindung speichern' }),
  ).toBeDisabled()
  const [request] = requests.filter(({ method }) => method === 'PATCH')
  expect(request).toStrictEqual({
    path: '/api/calendar/settings',
    method: 'PATCH',
    csrfToken: 'test-token',
    body: { allowHomeNetwork: true },
  })
})

it.each([
  {
    label: 'Aufgaben an Briefen aus ‚privat‘ auch eintragen',
    role: 'checkbox',
    field: 'includePrivate',
    on: 'Gespeichert: Aufgaben aus „privat“ werden übertragen.',
    off: 'Gespeichert: Aufgaben aus „privat“ werden nicht übertragen.',
    warning:
      'Kurze Titel dieser Aufgaben landen dann bei deinem Kalender-Anbieter, also außerhalb deines Heimnetzes, wenn der Kalender nicht bei dir zu Hause läuft. Dort stehen nur ihre Art, ihr Titel und wann sie fällig sind, ohne Absender, Briefdatum und Ort.',
  },
  {
    label: 'Kalender im Heimnetz erlauben',
    role: 'switch',
    field: 'allowHomeNetwork',
    on: 'Gespeichert: Kalender im Heimnetz sind erlaubt.',
    off: 'Gespeichert: Kalender im Heimnetz sind nicht erlaubt.',
    warning:
      'PostFuchs schickt dann Passwort und Termine auch an Geräte in deinem Heimnetz, dort auch ohne Verschlüsselung (http). Schalte das nur ein, wenn dein Kalender bei dir zu Hause läuft.',
  },
])(
  'only warns while "$label" is on',
  async ({ label, warning, role, field, on, off }) => {
    let allowed = false
    const { user, requests } = renderPage({
      save: () => {
        allowed = !allowed
        return Response.json({ ...savedStatus, [field]: allowed })
      },
    })
    const toggle = await screen.findByRole(role, { name: label })

    expect(toggle).not.toBeChecked()
    expect(screen.queryByText(warning)).not.toBeInTheDocument()
    await user.click(toggle)
    expect(screen.getByText(warning)).toBeVisible()
    expect(await screen.findByText(on)).toBeVisible()
    await user.click(toggle)
    expect(await screen.findByText(off)).toBeVisible()
    expect(requests.filter(({ method }) => method === 'PATCH')).toEqual([
      {
        path: '/api/calendar/settings',
        method: 'PATCH',
        csrfToken: 'test-token',
        body: { [field]: true },
      },
      {
        path: '/api/calendar/settings',
        method: 'PATCH',
        csrfToken: 'test-token',
        body: { [field]: false },
      },
    ])
    expect(screen.queryByText(warning)).not.toBeInTheDocument()
  },
)

it('tests with the stored password and saves only the connection from a stale tab', async () => {
  let includePrivate = true
  const { user, requests } = renderPage({
    status: () => ({
      ...savedStatus,
      configured: false,
      includePrivate,
      calendarUrl: '',
      calendarName: '',
    }),
    save: () =>
      Response.json({
        ...savedStatus,
        includePrivate,
        calendarUrl: 'https://192.0.2.10/dav/familie/',
        calendarName: 'Familie',
      }),
  })
  const testButton = await screen.findByRole('button', {
    name: 'Verbindung prüfen',
  })
  expect(
    screen.queryByRole('combobox', { name: 'Kalender' }),
  ).not.toBeInTheDocument()
  await user.click(testButton)

  const select = await screen.findByRole('combobox', {
    name: 'Kalender',
  })
  expect(within(select).getByRole('option', { name: 'Familie' })).toBeVisible()
  await user.selectOptions(
    select,
    within(select).getByRole('option', { name: 'Familie' }),
  )
  expect(select).toHaveValue('https://192.0.2.10/dav/familie/')
  expect(screen.getByText('Nicht gespeichert')).toBeVisible()
  expect(requests.filter(({ method }) => method === 'PUT')).toHaveLength(0)
  const privateTasks = screen.getByRole('checkbox', {
    name: 'Aufgaben an Briefen aus ‚privat‘ auch eintragen',
  })
  // Another tab turns off private entries while this tab still shows them on.
  includePrivate = false
  expect(privateTasks).toBeChecked()
  await user.click(screen.getByRole('button', { name: 'Verbindung speichern' }))
  expect(
    await screen.findByText('Gespeichert: Kalenderverbindung.'),
  ).toBeVisible()
  expect(select).toHaveValue('https://192.0.2.10/dav/familie/')
  const [testRequest] = requests.filter(({ method }) => method === 'POST')
  expect(testRequest).toStrictEqual({
    path: '/api/calendar/test',
    method: 'POST',
    csrfToken: 'test-token',
    body: {
      serverUrl: 'https://192.0.2.10/dav',
      username: 'testkonto',
    },
  })
  expect(
    requests.filter(({ method }) => method === 'PUT' || method === 'PATCH'),
  ).toEqual([
    {
      path: '/api/calendar/settings',
      method: 'PUT',
      csrfToken: 'test-token',
      body: {
        serverUrl: 'https://192.0.2.10/dav',
        username: 'testkonto',
        calendarUrl: 'https://192.0.2.10/dav/familie/',
        calendarName: 'Familie',
      },
    },
  ])
  expect(privateTasks).not.toBeChecked()
})

it('tests with the typed password and omits the home network setting', async () => {
  const { requests, user } = renderPage({
    status: () => ({ ...savedStatus, allowHomeNetwork: true }),
  })
  await user.type(
    await screen.findByLabelText('Passwort oder App-Passwort'),
    'erfundenes-passwort',
  )
  await user.click(screen.getByRole('button', { name: 'Verbindung prüfen' }))

  expect(await screen.findByRole('option', { name: 'Familie' })).toBeVisible()
  expect(requests.filter(({ method }) => method === 'POST')).toStrictEqual([
    {
      path: '/api/calendar/test',
      method: 'POST',
      csrfToken: 'test-token',
      body: {
        serverUrl: 'https://192.0.2.10/dav',
        username: 'testkonto',
        password: 'erfundenes-passwort',
      },
    },
  ])
})

it('requires the password before saving a calendar on a different host', async () => {
  const { user, requests } = renderPage({
    testResult: () =>
      Response.json({
        ok: true,
        calendars: [
          { url: 'https://192.0.2.10/dav/arbeit/', name: 'Arbeit' },
          { url: 'https://192.0.2.20/dav/cal/', name: 'Familie' },
        ],
      }),
    save: () =>
      Response.json({
        ...savedStatus,
        calendarUrl: 'https://192.0.2.20/dav/cal/',
        calendarName: 'Familie',
      }),
  })
  const password = await screen.findByLabelText('Passwort oder App-Passwort')
  await user.click(screen.getByRole('button', { name: 'Verbindung prüfen' }))
  await screen.findByRole('option', { name: 'Familie' })
  const select = screen.getByRole('combobox', { name: 'Kalender' })
  const save = screen.getByRole('button', { name: 'Verbindung speichern' })

  await user.selectOptions(select, 'https://192.0.2.10/dav/arbeit/')
  expect(password).toHaveAttribute(
    'placeholder',
    'Gespeichert. Leer lassen, um es zu behalten.',
  )
  await user.selectOptions(select, 'https://192.0.2.20/dav/cal/')
  expect(password).not.toHaveAttribute('placeholder')
  await user.click(save)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Nicht gespeichert: Bitte gib das Passwort ein. Ein gespeichertes Passwort gilt nur für dieselbe Adresse und denselben Benutzernamen.',
  )
  expect(requests.filter(({ method }) => method === 'PUT')).toHaveLength(0)

  await user.type(password, 'erfundenes-passwort')
  expect(select).toHaveValue('https://192.0.2.20/dav/cal/')
  await user.click(save)
  expect(
    await screen.findByText('Gespeichert: Kalenderverbindung.'),
  ).toBeVisible()
  expect(requests.filter(({ method }) => method === 'PUT')).toMatchObject([
    {
      body: {
        serverUrl: 'https://192.0.2.10/dav',
        username: 'testkonto',
        calendarUrl: 'https://192.0.2.20/dav/cal/',
        calendarName: 'Familie',
        password: 'erfundenes-passwort',
      },
    },
  ])
})

it('asks before leaving entries behind and resends the settings with confirmation', async () => {
  const reply = Promise.withResolvers<Response>()
  let saves = 0
  const { user, requests } = renderPage({
    status: () => ({ ...savedStatus, entryCount: 3 }),
    save: () =>
      ++saves === 1
        ? Response.json(
            { message: 'Bitte bestätige den Wechsel.', reason: 'old-entries' },
            { status: 409 },
          )
        : reply.promise,
  })
  await user.click(
    await screen.findByRole('button', { name: 'Verbindung prüfen' }),
  )
  const family = await screen.findByRole('option', { name: 'Familie' })
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Kalender' }),
    family,
  )
  expect(requests.filter(({ method }) => method === 'PUT')).toHaveLength(0)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Verbindung speichern' }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Im bisherigen Kalender stehen noch Einträge von PostFuchs.',
  })
  expect(
    within(dialog).getByRole('button', { name: 'Abbrechen' }),
  ).toBeVisible()
  expect(requests.filter(({ method }) => method === 'PUT')).toHaveLength(1)
  const confirm = within(dialog).getByRole('button', {
    name: 'Dort lassen und wechseln',
  })
  await user.click(confirm)
  await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'))
  expect(
    within(dialog).getByRole('button', { name: 'Schließen' }),
  ).toBeDisabled()
  await user.keyboard('{Escape}')
  expect(dialog).toBeVisible()
  reply.resolve(
    Response.json({
      ...savedStatus,
      calendarUrl: 'https://192.0.2.10/dav/familie/',
      calendarName: 'Familie',
    }),
  )

  expect(
    await screen.findByText('Gespeichert: Kalenderverbindung.'),
  ).toBeVisible()
  const puts = requests.filter(({ method }) => method === 'PUT')
  expect(puts).toMatchObject([
    {
      body: {
        calendarUrl: 'https://192.0.2.10/dav/familie/',
        calendarName: 'Familie',
      },
    },
    {
      body: {
        calendarUrl: 'https://192.0.2.10/dav/familie/',
        calendarName: 'Familie',
        leaveOldEntries: true,
      },
    },
  ])
  expect(puts[0]?.body).not.toHaveProperty('leaveOldEntries')
})

it.each([
  {
    label: 'Termine: so viele Tage vorher',
    before: '1',
    selected: '4',
    second: '5',
    change: { reminderTerminDays: 4 },
    kept: 'Es bleibt bei 1.',
  },
  {
    label: 'Fristen und Einreichen: so viele Tage vorher',
    before: '3',
    selected: '7',
    second: '8',
    change: { reminderFristDays: 7 },
    kept: 'Es bleibt bei 3.',
  },
])(
  'saves only "$label" immediately and restores it on rejection',
  async ({ label, before, selected, second, change, kept }) => {
    const reply = Promise.withResolvers<Response>()
    const { requests, user } = renderPage({ save: () => reply.promise })
    const control = await screen.findByRole('combobox', {
      name: label,
    })
    const patches = () => requests.filter(({ method }) => method === 'PATCH')
    expect(control).toHaveValue(before)
    await user.selectOptions(control, selected)
    await waitFor(() =>
      expect(patches()).toEqual([
        {
          path: '/api/calendar/settings',
          method: 'PATCH',
          csrfToken: 'test-token',
          body: change,
        },
      ]),
    )
    expect(control).toHaveValue(selected)
    expect(control).toHaveAttribute('aria-busy', 'true')
    expect(control).toHaveAttribute('aria-disabled', 'true')
    await user.selectOptions(control, second)
    expect(control).toHaveValue(selected)
    expect(patches()).toHaveLength(1)

    reply.resolve(
      Response.json(
        { message: 'Der Kalender ist gerade gesperrt.' },
        { status: 409 },
      ),
    )
    expect(
      await screen.findByText(
        `Nicht gespeichert: Der Kalender ist gerade gesperrt. ${kept}`,
      ),
    ).toBeVisible()
    expect(control).toHaveValue(before)
    expect(control).not.toHaveAttribute('aria-disabled')
    expect(patches()).toHaveLength(1)
  },
)

it('saves the home network switch while the address is edited', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user, requests } = renderPage({ save: () => reply.promise })
  const home = await screen.findByRole('switch', {
    name: 'Kalender im Heimnetz erlauben',
  })
  const address = screen.getByLabelText('Adresse des Kalenders')
  await user.clear(address)
  await user.type(address, 'http://192.0.2.11/dav')

  const patches = () => requests.filter(({ method }) => method === 'PATCH')
  expect(patches()).toHaveLength(0)
  expect(home).toBeEnabled()
  await user.click(home)
  await waitFor(() =>
    expect(patches()).toEqual([
      {
        path: '/api/calendar/settings',
        method: 'PATCH',
        csrfToken: 'test-token',
        body: { allowHomeNetwork: true },
      },
    ]),
  )
  expect(home).toBeChecked()
  expect(home).toHaveAttribute('aria-busy', 'true')
  await user.click(home)
  expect(patches()).toHaveLength(1)

  reply.resolve(
    Response.json(
      { message: 'Der Kalender ist gerade gesperrt.' },
      { status: 409 },
    ),
  )
  expect(
    await screen.findByText(
      'Nicht gespeichert: Der Kalender ist gerade gesperrt. Kalender im Heimnetz sind weiterhin nicht erlaubt.',
    ),
  ).toBeVisible()
  expect(home).not.toBeChecked()
  expect(home).not.toHaveAttribute('aria-disabled')
  expect(address).toHaveValue('http://192.0.2.11/dav')
  expect(patches()).toHaveLength(1)
})

it('replaces a calendar missing from discovery and saves the selection with the edited address', async () => {
  const { requests, user } = renderPage({
    save: () =>
      Response.json({
        ...savedStatus,
        serverUrl: 'https://192.0.2.10/dav/neu',
        calendarUrl: 'https://192.0.2.10/dav/familie/',
        calendarName: 'Familie',
      }),
  })
  const address = await screen.findByLabelText('Adresse des Kalenders')
  await user.clear(address)
  await user.type(address, 'https://192.0.2.10/dav/neu')
  expect(screen.getByRole('combobox', { name: 'Kalender' })).toHaveValue(
    'https://192.0.2.10/dav/bisher/',
  )
  await user.click(screen.getByRole('button', { name: 'Verbindung prüfen' }))
  const family = await screen.findByRole('option', { name: 'Familie' })
  const select = screen.getByRole('combobox', { name: 'Kalender' })
  expect(select).toBeEnabled()
  expect(select).toHaveValue('')
  expect(within(select).queryByRole('option', { name: 'Bisher' })).toBeNull()
  await user.selectOptions(select, family)
  expect(select).toHaveValue('https://192.0.2.10/dav/familie/')
  expect(requests.filter(({ method }) => method === 'PUT')).toHaveLength(0)
  await user.click(screen.getByRole('button', { name: 'Verbindung speichern' }))
  expect(
    await screen.findByText('Gespeichert: Kalenderverbindung.'),
  ).toBeVisible()
  expect(select).toBeEnabled()
  expect(select).toHaveValue('https://192.0.2.10/dav/familie/')
  expect(within(select).getByRole('option', { name: 'Familie' })).toBeVisible()
  expect(requests.filter(({ method }) => method === 'PUT')).toMatchObject([
    {
      body: {
        serverUrl: 'https://192.0.2.10/dav/neu',
        calendarUrl: 'https://192.0.2.10/dav/familie/',
        calendarName: 'Familie',
      },
    },
  ])
})

it('shows the reason and time when the calendar refuses the sign-in', async () => {
  renderPage({
    status: () => ({
      ...savedStatus,
      enabled: true,
      state: 'stopped',
      error: 'auth-rejected',
      errorAt: '2026-11-28T10:15:00.000Z',
    }),
  })

  const error = await screen.findByText(
    'Der Kalender lehnt Benutzername oder Passwort ab. PostFuchs überträgt nichts mehr, bis du die Verbindung mit dem gespeicherten Passwort erfolgreich testest oder neue Zugangsdaten speicherst.',
  )
  expect(error).toBeVisible()
  expect(within(error).getByRole('time')).toHaveAttribute(
    'datetime',
    '2026-11-28T10:15:00.000Z',
  )
})

it('says that all other tasks are in the calendar when one failed', async () => {
  renderPage({
    status: () => ({
      ...savedStatus,
      enabled: true,
      state: 'ok',
      failedCount: 1,
    }),
  })

  expect(
    await screen.findByText('Alle übrigen Aufgaben stehen im Kalender.', {
      exact: false,
    }),
  ).toBeVisible()
})

it('waits for removal to finish before warning about entries that remain', async () => {
  const initial = { ...savedStatus, entryCount: 3, enabled: true }
  let status: CalendarStatus = { ...initial, state: 'ok' }
  const { user, requests } = renderPage({
    status: () => status,
    remove: () => {
      status = { ...initial, state: 'off', enabled: false, entryCount: 2 }
      return Response.json(
        { ...initial, state: 'removing', enabled: false },
        { status: 202 },
      )
    },
  })
  await user.click(
    await screen.findByRole('button', {
      name: 'Alle PostFuchs-Einträge aus dem Kalender entfernen',
    }),
  )
  const dialog = screen.getByRole('dialog')
  expect(dialog).toHaveAccessibleDescription(
    'PostFuchs entfernt alle Einträge, die er selbst angelegt hat, und schaltet die Übertragung aus. Fremde Einträge bleiben unberührt.',
  )
  await user.click(
    within(dialog).getByRole('button', { name: 'Alle entfernen' }),
  )

  expect(
    await screen.findByText('PostFuchs entfernt gerade seine Einträge …'),
  ).toBeVisible()
  expect(
    screen.queryByText(/Einträge konnten nicht entfernt werden/u),
  ).not.toBeInTheDocument()
  expect(
    await screen.findByText(
      '2 Einträge konnten nicht entfernt werden. Versuch es bitte noch einmal.',
      {},
      { timeout: 5000 },
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('switch', { name: 'Aufgaben in den Kalender übertragen' }),
  ).not.toBeChecked()
  expect(requests.map(({ path, method }) => [method, path])).toEqual([
    ['GET', '/api/calendar'],
    ['POST', '/api/calendar/remove-all'],
    ['GET', '/api/calendar'],
  ])
})

it('locks the removal dialog while sending and unlocks it after a failure', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user } = renderPage({
    status: () => ({ ...savedStatus, entryCount: 3, enabled: true }),
    remove: () => reply.promise,
  })
  await user.click(
    await screen.findByRole('button', {
      name: 'Alle PostFuchs-Einträge aus dem Kalender entfernen',
    }),
  )
  const dialog = screen.getByRole('dialog')
  const remove = within(dialog).getByRole('button', { name: 'Alle entfernen' })
  const close = within(dialog).getByRole('button', { name: 'Schließen' })
  await user.click(remove)
  await waitFor(() => expect(remove).toHaveAttribute('aria-busy', 'true'))
  expect(close).toBeDisabled()
  await user.keyboard('{Escape}')
  expect(dialog).toBeVisible()
  reply.resolve(
    Response.json(
      { message: 'Der Kalender antwortet gerade nicht.' },
      { status: 502 },
    ),
  )
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    'Der Kalender antwortet gerade nicht.',
  )
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  expect(dialog).toBeVisible()
  expect(close).toBeEnabled()
  expect(remove).toBeEnabled()
})

function transferSwitch() {
  return screen.findByRole('switch', {
    name: 'Aufgaben in den Kalender übertragen',
  })
}

it.each([
  { button: 'Jetzt übertragen', path: '/api/calendar/sync' },
  { button: 'Verbindung prüfen', path: '/api/calendar/test' },
])(
  'saves the private task setting while "$button" is pending',
  async ({ button, path }) => {
    const reply = Promise.withResolvers<Response>()
    let current: CalendarStatus = {
      ...savedStatus,
      enabled: true,
      includePrivate: true,
      state: 'ok',
    }
    const syncStatus = { ...current }
    const { requests, user } = renderPage({
      status: () => current,
      sync: () => reply.promise,
      testResult: () => reply.promise,
      save: () => {
        current = { ...current, includePrivate: false }
        return Response.json(current)
      },
    })
    const action = await screen.findByRole('button', { name: button })
    const includePrivate = screen.getByRole('checkbox', {
      name: 'Aufgaben an Briefen aus ‚privat‘ auch eintragen',
    })
    await user.click(action)

    try {
      await waitFor(() =>
        expect(requests).toContainEqual(
          expect.objectContaining({ path, method: 'POST' }),
        ),
      )
      expect(includePrivate).toBeChecked()
      await user.click(includePrivate)
      await waitFor(() =>
        expect(requests.filter(({ method }) => method === 'PATCH')).toEqual([
          {
            path: '/api/calendar/settings',
            method: 'PATCH',
            csrfToken: 'test-token',
            body: { includePrivate: false },
          },
        ]),
      )
      expect(action).toHaveAttribute('aria-busy', 'true')
      expect(
        await screen.findByText(
          'Gespeichert: Aufgaben aus „privat“ werden nicht übertragen.',
        ),
      ).toBeVisible()
    } finally {
      reply.resolve(
        path === '/api/calendar/sync'
          ? Response.json(syncStatus, { status: 202 })
          : Response.json(foundCalendars),
      )
    }
    await waitFor(() => expect(action).toBeEnabled())
    expect(includePrivate).not.toBeChecked()
  },
)

it('saves only calendar transfer while the connection username is being edited', async () => {
  const { requests, user } = renderPage({
    save: () => Response.json({ ...savedStatus, enabled: true }),
  })
  const transfer = await transferSwitch()
  const username = screen.getByRole('textbox', { name: 'Benutzername' })
  const password = screen.getByLabelText('Passwort oder App-Passwort')
  await user.clear(username)
  await user.type(username, 'angefang')
  expect(screen.queryByRole('combobox', { name: 'Kalender' })).toBeNull()
  await user.type(password, 'angefang')
  await user.click(transfer)

  expect(
    await screen.findByText('Gespeichert: Kalenderübertragung ist an.'),
  ).toBeVisible()
  expect(requests.filter(({ method }) => method === 'PATCH')).toEqual([
    {
      path: '/api/calendar/settings',
      method: 'PATCH',
      csrfToken: 'test-token',
      body: { enabled: true },
    },
  ])
  expect(username).toHaveValue('angefang')
  expect(password).toHaveValue('angefang')
})

it('ignores a second click while calendar transfer is saving', async () => {
  const reply = Promise.withResolvers<Response>()
  const { requests, user } = renderPage({ save: () => reply.promise })
  const transfer = await transferSwitch()
  const patches = () => requests.filter(({ method }) => method === 'PATCH')
  await user.click(transfer)
  await waitFor(() => expect(patches()).toHaveLength(1))
  expect(transfer).toBeChecked()
  expect(transfer).toHaveAttribute('aria-busy', 'true')
  await user.click(transfer)
  expect(transfer).toBeChecked()
  expect(patches()).toHaveLength(1)
  reply.resolve(Response.json({ ...savedStatus, enabled: true }))
  expect(
    await screen.findByText('Gespeichert: Kalenderübertragung ist an.'),
  ).toBeVisible()
  expect(patches()).toHaveLength(1)
})

it('restores calendar transfer when the server rejects the change', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user } = renderPage({ save: () => reply.promise })
  const transfer = await transferSwitch()
  await user.click(transfer)
  expect(transfer).toBeChecked()
  reply.resolve(
    Response.json(
      { message: 'Der Kalender ist gerade gesperrt.' },
      { status: 409 },
    ),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /^Nicht gespeichert: Der Kalender ist gerade gesperrt\. Die Kalenderübertragung ist weiterhin aus\.$/u,
  )
  expect(transfer).not.toBeChecked()
})

it('checks the calendar connection once when the button is double-clicked', async () => {
  const reply = Promise.withResolvers<Response>()
  const { requests, user } = renderPage({ testResult: () => reply.promise })
  const check = await screen.findByRole('button', { name: 'Verbindung prüfen' })
  const posts = () => requests.filter(({ method }) => method === 'POST')
  await user.dblClick(check)
  await waitFor(() => expect(posts()).toHaveLength(1))
  expect(check).toBeDisabled()
  expect(check).toHaveAttribute('aria-busy', 'true')
  reply.resolve(Response.json(foundCalendars))
  expect(await screen.findByRole('option', { name: 'Familie' })).toBeVisible()
  expect(posts()).toHaveLength(1)
})

it('sends just the changed task kind for each queued save', async () => {
  const reply = Promise.withResolvers<Response>()
  const save = vi
    .fn<() => Response | Promise<Response>>()
    .mockReturnValueOnce(reply.promise)
    .mockReturnValueOnce(
      Response.json({ ...savedStatus, kinds: ['einreichen', 'wiedervorlage'] }),
    )
  const { requests, user } = renderPage({ save })
  await user.click(await screen.findByRole('checkbox', { name: 'Termin' }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  await user.click(screen.getByRole('checkbox', { name: 'Frist' }))
  expect(save).toHaveBeenCalledTimes(1)
  reply.resolve(
    Response.json({
      ...savedStatus,
      kinds: ['frist', 'einreichen', 'wiedervorlage'],
    }),
  )
  expect(
    await screen.findByText('Gespeichert: „Frist“ ist im Kalender abgewählt.'),
  ).toBeVisible()
  expect(requests.filter(({ method }) => method === 'PATCH')).toEqual([
    {
      path: '/api/calendar/settings',
      method: 'PATCH',
      csrfToken: 'test-token',
      body: { kinds: { termin: false } },
    },
    {
      path: '/api/calendar/settings',
      method: 'PATCH',
      csrfToken: 'test-token',
      body: { kinds: { frist: false } },
    },
  ])
})

it('requires saved connection details before changing the task settings', async () => {
  const { user, requests } = renderPage({
    status: () => ({
      ...savedStatus,
      configured: false,
      serverUrl: '',
      username: '',
      calendarUrl: '',
      calendarName: '',
      hasPassword: false,
    }),
  })
  const transfer = await transferSwitch()
  const appointment = screen.getByRole('checkbox', { name: 'Termin' })
  await user.type(
    screen.getByLabelText('Adresse des Kalenders'),
    'https://192.0.2.10/dav',
  )
  await user.type(
    screen.getByRole('textbox', { name: 'Benutzername' }),
    'testkonto',
  )

  expect(transfer).toBeDisabled()
  expect(appointment).toBeDisabled()
  expect(
    screen.getByText(
      'Speichere zuerst die Adresse und den Benutzernamen unter „Verbindung“, um Aufgabenarten und Erinnerungen einzustellen.',
    ),
  ).toBeVisible()
  await user.click(appointment)
  expect(requests.filter(({ method }) => method === 'PATCH')).toEqual([])
})

it('refuses calendar sync offline and never resends it', async () => {
  const { user, requests } = renderPage({
    status: () => ({ ...savedStatus, enabled: true, state: 'ok' }),
  })
  const sync = await screen.findByRole('button', { name: 'Jetzt übertragen' })
  const writes = () => requests.filter(({ method }) => method !== 'GET')

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(sync)

  expect(
    await screen.findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(sync).toBeEnabled()
  expect(sync).not.toHaveAttribute('aria-busy')
  expect(writes()).toEqual([])
  await act(async () => onlineManager.setOnline(true))
  expect(writes()).toEqual([])
})

it('drops the calendars of an earlier test when testing again offline', async () => {
  const { user, requests } = renderPage()
  const check = await screen.findByRole('button', { name: 'Verbindung prüfen' })
  await user.click(check)
  const select = screen.getByRole('combobox', { name: 'Kalender' })
  expect(
    await within(select).findByRole('option', { name: 'Familie' }),
  ).toBeInTheDocument()
  await user.type(
    screen.getByLabelText('Passwort oder App-Passwort'),
    'neues-geheimnis',
  )

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(check)

  expect(
    await screen.findByText(
      'Keine Verbindung. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  // Nothing from the earlier test can be chosen any more.
  expect(screen.queryByRole('option', { name: 'Familie' })).toBeNull()
  expect(screen.queryByRole('option', { name: 'Arbeit' })).toBeNull()
  expect(check).toBeEnabled()
  expect(
    requests.filter(({ path }) => path === '/api/calendar/test'),
  ).toHaveLength(1)
  await act(async () => onlineManager.setOnline(true))
  expect(
    requests.filter(({ path }) => path === '/api/calendar/test'),
  ).toHaveLength(1)
})
