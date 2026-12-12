import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import { taskFixture } from '@/test-fixtures/tasks'
import { DeferDialog } from './defer-dialog'

afterEach(async () => {
  cleanup()
  await setLanguage('de')
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('shows the task deferral dates and deadline warning in English', async () => {
  const browserLanguages = vi
    .spyOn(navigator, 'languages', 'get')
    .mockReturnValue(['en-GB'])
  onTestFinished(() => browserLanguages.mockRestore())
  await setLanguage('en')
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/payments/defer-choices'
        ? Response.json({
            today: '2026-11-22',
            tomorrow: '2026-11-23',
            inAWeek: '2026-11-29',
            inAMonth: '2026-12-22',
            latest: '2029-11-24',
            daysBeforeDeadline: 3,
          })
        : new Response(null, { status: 404 }),
    ),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  render(
    <QueryClientProvider client={client}>
      <DeferDialog
        request={{
          task: {
            ...taskFixture,
            title: 'Send the application',
            dueOn: '2026-11-24',
          },
        }}
        onClose={() => {}}
        onDeferred={() => {}}
        onConflict={() => {}}
      />
    </QueryClientProvider>,
  )

  const dialog = screen.getByRole('dialog', { name: 'Defer task' })
  expect(
    within(dialog).getByText('Deadline: Send the application'),
  ).toBeVisible()
  expect(
    await within(dialog).findByRole('radio', {
      name: 'One week (until 29/11/2026)',
    }),
  ).toBeVisible()
  expect(
    within(dialog).getByText(
      'The deadline is on 24/11/2026. PostFuchs will show the task again 3 days before the deadline. It will return before the chosen date unless you tick “Deadline agreed”.',
    ),
  ).toBeVisible()
})
