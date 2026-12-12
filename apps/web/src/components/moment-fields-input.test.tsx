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
})

it.each([
  ['de', 'de-DE', 'decimal', 'decimal'],
  ['en', 'en-GB', 'text', 'decimal'],
  ['en', 'en-US', 'text', 'text'],
])(
  'picks the date and time keyboards in %s (%s)',
  async (language, locale, dateKeyboard, timeKeyboard) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([locale])
    await setLanguage(language)
    render(
      <>
        <label htmlFor="date">Date</label>
        <DateField id="date" value="" onChange={vi.fn()} />
        <label htmlFor="time">Time</label>
        <TimeField id="time" value="" onChange={vi.fn()} />
      </>,
    )

    expect(screen.getByRole('textbox', { name: 'Date' })).toHaveAttribute(
      'inputmode',
      dateKeyboard,
    )
    expect(screen.getByRole('textbox', { name: 'Time' })).toHaveAttribute(
      'inputmode',
      timeKeyboard,
    )
  },
)

it.each([
  ['12am', '00:00', '12:00 AM'],
  ['12pm', '12:00', '12:00 PM'],
])(
  'accepts %j as %s in the en-US time field',
  async (input, value, display) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
    await setLanguage('en')
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<TimeField id="time" value="09:30" onChange={onChange} />)

    const field = screen.getByRole('textbox')
    await user.clear(field)
    await user.type(field, input)
    await user.tab()
    expect(onChange).toHaveBeenLastCalledWith(value)
    expect(field).toHaveValue(display)
  },
)

it('discards an uncommitted date draft when the language changes', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <DateField id="date" value="2026-11-23" onChange={onChange} commitOnBlur />,
  )

  const field = screen.getByRole('textbox')
  expect(field).toHaveValue('23.11.2026')
  await user.clear(field)
  await user.type(field, '24.11.2026')
  expect(field).toHaveValue('24.11.2026')
  expect(onChange).not.toHaveBeenCalled()

  await act(() => setLanguage('en'))
  expect(field).toHaveValue('11/23/2026')
  await user.tab()
  expect(onChange).not.toHaveBeenCalled()
})

it.each([
  ['de', 'de-DE-u-ca-buddhist', '23.11.2026'],
  ['en', 'en-US-u-nu-arab', '11/23/2026'],
])(
  'shows and reads back a Gregorian date with Latin digits in %s (%s)',
  async (language, locale, display) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([locale])
    await setLanguage(language)
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<DateField id="date" value="2026-11-23" onChange={onChange} />)

    const field = screen.getByRole('textbox')
    expect(field).toHaveValue(display)
    await user.clear(field)
    await user.type(field, display)
    await user.tab()
    expect(onChange).toHaveBeenLastCalledWith('2026-11-23')
  },
)

it('shows midnight as 12:30 AM and reads it back with hour cycle h11 in the browser preference', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US-u-hc-h11'])
  await setLanguage('en')
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(<TimeField id="time" value="00:30" onChange={onChange} />)

  const field = screen.getByRole('textbox')
  expect(field).toHaveValue('12:30 AM')
  await user.clear(field)
  await user.type(field, '12:30 AM')
  await user.tab()
  expect(onChange).toHaveBeenLastCalledWith('00:30')
})
