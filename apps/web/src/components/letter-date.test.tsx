// The arrival day shown for a letter without a date is the day the server
// counts it on (#84), whatever zone the device is in.
import '@testing-library/jest-dom/vitest'
import { cleanup, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { LetterDate } from '@/components/letter-date'
import { setServerTimeZone, today } from '@/lib/calendar'
import { formatReceived } from '@/lib/documents'

// The device runs in New York; the server counts days in Berlin.
const deviceZone = process.env.TZ
beforeAll(() => {
  process.env.TZ = 'America/New_York'
})
afterAll(() => {
  if (deviceZone === undefined) delete process.env.TZ
  else process.env.TZ = deviceZone
})
afterEach(() => {
  cleanup()
  setServerTimeZone('Europe/Berlin')
})

it('shows the Berlin day of arrival when no letter date was read', () => {
  setServerTimeZone('Europe/Berlin')
  // 2026-07-14 22:30 UTC is 2026-07-15 00:30 in Berlin (CEST).
  const { container } = render(
    <LetterDate
      letterDate={null}
      state="eingang"
      receivedAt="2026-07-14 22:30:00"
    />,
  )
  expect(container).toHaveTextContent(
    'Eingang am 15.07.2026 (kein Briefdatum erkannt)',
  )
})

it('shows the arrival day the analysis put in as it is stored', () => {
  setServerTimeZone('Europe/Berlin')
  // Analysed before #84, the stored stand-in is the UTC day (28.03.), while
  // the arrival in Berlin was on the 29th: the stored day is what the server
  // sorts and filters by, so it is shown.
  const { container } = render(
    <LetterDate
      letterDate="2026-03-28"
      state="eingang"
      receivedAt="2026-03-28 23:30:00"
    />,
  )
  expect(container).toHaveTextContent(
    'Eingang am 28.03.2026 (kein Briefdatum erkannt)',
  )
})

it('counts arrival days and today at midnight of the server zone', () => {
  setServerTimeZone('Europe/Berlin')
  // The night the clocks go back: 2026-10-25 ends at 23:00 UTC.
  expect(formatReceived('2026-10-25 22:59:59')).toBe('25.10.2026')
  expect(formatReceived('2026-10-25 23:00:00')).toBe('26.10.2026')
  expect(formatReceived('2026-10-25T23:00:00.000Z')).toBe('26.10.2026')
  expect(today(new Date('2026-01-14T22:59:59.000Z'))).toBe('2026-01-14')
  expect(today(new Date('2026-01-14T23:00:00.000Z'))).toBe('2026-01-15')
})

it('uses the device zone only while the server zone is unknown to it', () => {
  setServerTimeZone('Europe/Atlantis')
  // New York (UTC-5): 2026-01-15 03:30 UTC is still 2026-01-14 there.
  expect(formatReceived('2026-01-15 03:30:00')).toBe('14.01.2026')
})
