import '@testing-library/jest-dom/vitest'
import type { CalendarStatus } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { calendarKey } from '@/lib/calendar-sync'
import { setLanguage } from '@/lib/i18n'
import { CalendarPage } from './calendar'

afterEach(async () => {
  cleanup()
  localStorage.clear()
  await setLanguage('de')
})

async function renderCalendar(changes: Partial<CalendarStatus>) {
  await setLanguage('en')
  const client = new QueryClient({
    defaultOptions: { queries: { enabled: false, gcTime: 0 } },
  })
  client.setQueryData<CalendarStatus>(calendarKey, {
    configured: true,
    enabled: true,
    serverUrl: 'https://192.0.2.10/dav',
    username: 'test-account',
    hasPassword: true,
    calendarUrl: 'https://192.0.2.10/dav/work/',
    calendarName: 'Work',
    allowHomeNetwork: false,
    includePrivate: false,
    kinds: ['termin', 'frist'],
    reminderTerminDays: 1,
    reminderFristDays: 3,
    state: 'pending',
    error: null,
    errorAt: null,
    lastSuccessAt: null,
    entryCount: 0,
    pendingCount: 0,
    failedCount: 0,
    ...changes,
  })
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <CalendarPage />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
}

it.each([
  [1, '1 change is waiting to be sent.'],
  [2, '2 changes are waiting to be sent.'],
])(
  'shows calendar settings and %i pending changes in English',
  async (pendingCount, message) => {
    await renderCalendar({ pendingCount })

    expect(
      screen.getByRole('heading', { name: 'Calendar', level: 1 }),
    ).toBeVisible()
    expect(screen.getByLabelText('Calendar address')).toBeVisible()
    expect(screen.getByLabelText('Username')).toBeVisible()
    expect(screen.getByLabelText('Password or app password')).toHaveAttribute(
      'placeholder',
      'Saved. Leave blank to keep it.',
    )
    expect(screen.getByRole('combobox', { name: 'Calendar' })).toBeVisible()
    expect(screen.getByRole('checkbox', { name: 'Appointment' })).toBeVisible()
    expect(screen.getByText(message)).toBeVisible()
  },
)

it('shows the calendar connection error in English', async () => {
  await renderCalendar({ state: 'stopped', error: 'calendar-missing' })

  expect(
    screen.getByText(
      'The selected calendar no longer exists. Check the connection and choose another calendar.',
    ),
  ).toBeVisible()
})

it('shows the last transfer label next to the timestamp in English', async () => {
  await renderCalendar({
    state: 'ok',
    lastSuccessAt: '2026-11-28T10:15:00.000Z',
  })

  const status = screen.getByText('All tasks are in the calendar. Last sent:')
  expect(status).toBeVisible()
  expect(status.querySelector('time')).toHaveAttribute(
    'datetime',
    '2026-11-28T10:15:00.000Z',
  )
})
