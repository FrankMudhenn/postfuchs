import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import { DateField, TimeField } from './moment-fields'

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await setLanguage('de')
  localStorage.clear()
})

it('displays and accepts a date in the en-GB format', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  await setLanguage('en')
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <>
      <label htmlFor="date">Date</label>
      <DateField id="date" value="2026-11-23" onChange={onChange} />
    </>,
  )

  const field = screen.getByRole('textbox', { name: 'Date' })
  expect(field).toHaveValue('23/11/2026')
  expect(field).toHaveAttribute('placeholder', 'DD/MM/YYYY')
  await user.clear(field)
  await user.type(field, '24/11/2026')
  await user.tab()
  expect(field).toHaveValue('24/11/2026')
  expect(onChange).toHaveBeenLastCalledWith('2026-11-24')
})

it('reformats the same date when the language switches to en-US', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
  const onChange = vi.fn()
  render(<DateField id="date" value="2026-11-23" onChange={onChange} />)

  const field = screen.getByRole('textbox')
  expect(field).toHaveValue('23.11.2026')
  expect(field).toHaveAttribute('placeholder', 'TT.MM.JJJJ')
  await act(() => setLanguage('en'))
  expect(field).toHaveValue('11/23/2026')
  expect(field).toHaveAttribute('placeholder', 'MM/DD/YYYY')
  expect(onChange).not.toHaveBeenCalled()
})

it('displays a 12-hour clock in en-US and passes a 24-hour value on', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
  await setLanguage('en')
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(<TimeField id="time" value="09:30" onChange={onChange} />)

  const field = screen.getByRole('textbox')
  expect(field).toHaveValue('09:30 AM')
  expect(field).toHaveAttribute('inputmode', 'text')
  await user.clear(field)
  await user.type(field, '9:30 pm')
  await user.tab()
  expect(field).toHaveValue('09:30 PM')
  expect(onChange).toHaveBeenLastCalledWith('21:30')
})

// Every region in en/meta.json "regions": the prefilled date and time must
// read back to the same value. Regions outside the list format like en-GB.
it.each([
  ['en-GB', '03/11/2026', '23/11/2026'],
  ['en-US', '11/03/2026', '11/23/2026'],
  ['en-AU', '03/11/2026', '23/11/2026'],
  ['en-IE', '03/11/2026', '23/11/2026'],
  ['en-NZ', '03/11/2026', '23/11/2026'],
  ['en-CA', '03/11/2026', '23/11/2026'],
  ['en-IN', '03/11/2026', '23/11/2026'],
  ['en-ZA', '03/11/2026', '23/11/2026'],
])(
  'reads back the prefilled dates and times in %s',
  async (locale, earlyDay, lateDay) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([locale])
    await setLanguage('en')
    const user = userEvent.setup()
    const cases = [
      ['2026-11-03', earlyDay],
      ['2026-11-23', lateDay],
    ] as const
    for (const [value, display] of cases) {
      const onChange = vi.fn()
      render(<DateField id="date" value={value} onChange={onChange} />)
      const field = screen.getByRole('textbox')
      expect(field).toHaveValue(display)
      await user.clear(field)
      await user.type(field, display)
      await user.tab()
      expect(onChange).toHaveBeenLastCalledWith(value)
      cleanup()
    }
    for (const value of ['15:05', '00:30', '12:00']) {
      const onChange = vi.fn()
      render(<TimeField id="time" value={value} onChange={onChange} />)
      const field = screen.getByRole('textbox')
      const shown = (field as HTMLInputElement).value
      await user.clear(field)
      await user.type(field, shown)
      await user.tab()
      expect(onChange).toHaveBeenLastCalledWith(value)
      cleanup()
    }
  },
)
