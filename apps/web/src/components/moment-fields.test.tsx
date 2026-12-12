import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { startTransition, useState, type ComponentProps } from 'react'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { setServerTimeZone } from '@/lib/calendar'
import { DateField, TimeField } from './moment-fields'

function ControlledTimeField({
  onChange,
}: {
  onChange: (value: string) => void
}) {
  const [value, setValue] = useState('')
  return (
    <>
      <label htmlFor="test-time">Uhrzeit</label>
      <TimeField
        id="test-time"
        value={value}
        onChange={(next) => {
          setValue(next)
          onChange(next)
        }}
      />
    </>
  )
}

function ControlledDateField({
  onChange,
  ...props
}: Omit<ComponentProps<typeof DateField>, 'id' | 'value'>) {
  const [value, setValue] = useState('')
  return (
    <>
      <label htmlFor="test-date">Datum</label>
      <DateField
        {...props}
        id="test-date"
        value={value}
        onChange={(next) => {
          setValue(next)
          onChange(next)
        }}
      />
    </>
  )
}

afterEach(cleanup)

describe('TimeField', () => {
  it('passes the normalized time to onChange and displays it after tabbing away', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<ControlledTimeField onChange={onChange} />)

    const field = screen.getByRole('textbox', { name: 'Uhrzeit' })
    await user.type(field, '0930')
    expect(onChange).toHaveBeenLastCalledWith('09:30')
    await user.tab()
    expect(field).toHaveValue('09:30')
  })

  it('keeps an invalid time visible and blocks form validation', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn<(value: string) => void>()
    render(<ControlledTimeField onChange={onChange} />)

    const field = screen.getByRole('textbox', {
      name: 'Uhrzeit',
    }) as HTMLInputElement
    await user.click(field)
    // Enter the invalid value in one edit without first entering a valid prefix.
    await user.paste('2561')
    await user.tab()

    expect(field).toHaveValue('2561')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    const alert = screen.getByRole('alert')
    expect(alert).toBeVisible()
    expect(alert.textContent).toBe(
      'Diese Uhrzeit gibt es nicht. Möglich ist 00:00 bis 23:59.',
    )
    expect(alert).toHaveAttribute('id', 'test-time-error')
    expect(field).toHaveAttribute('aria-describedby', 'test-time-error')
    expect(field).toHaveAccessibleDescription(
      'Diese Uhrzeit gibt es nicht. Möglich ist 00:00 bis 23:59.',
    )
    expect(onChange.mock.calls.filter(([value]) => value !== '')).toEqual([])
    act(() => expect(field.checkValidity()).toBe(false))
  })

  it('uses a decimal keyboard on a text input', () => {
    render(<ControlledTimeField onChange={vi.fn()} />)

    const field = screen.getByRole('textbox', { name: 'Uhrzeit' })
    expect(field).toHaveAttribute('inputmode', 'decimal')
    expect(field).toHaveAttribute('type', 'text')
  })
})

describe('DateField', () => {
  beforeEach(() => {
    setServerTimeZone('Europe/Berlin')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-23T10:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    setServerTimeZone('Europe/Berlin')
  })

  it('fills the current year when a day and month are typed', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<ControlledDateField onChange={onChange} />)

    const field = screen.getByRole('textbox', { name: 'Datum' })
    await user.type(field, '2311')
    expect(onChange).toHaveBeenLastCalledWith('2026-11-23')
    await user.tab()
    expect(field).toHaveValue('23.11.2026')
  })

  it.each([
    ['2026-11-23T22:59:30Z', '2026-11-23', '23.11.2026'],
    ['2026-11-23T23:00:30Z', '2026-11-24', '24.11.2026'],
  ])(
    'fills the Berlin date when Heute is clicked at %s',
    async (utc, value, display) => {
      vi.setSystemTime(new Date(utc))
      const user = userEvent.setup()
      const onChange = vi.fn()
      render(<ControlledDateField onChange={onChange} />)

      await user.click(screen.getByRole('button', { name: 'Heute' }))
      expect(screen.getByRole('textbox', { name: 'Datum' })).toHaveValue(
        display,
      )
      expect(onChange).toHaveBeenLastCalledWith(value)
    },
  )

  it('offers Jetzt and calls onNow when provided', async () => {
    const user = userEvent.setup()
    const onNow = vi.fn()
    render(<ControlledDateField onChange={vi.fn()} onNow={onNow} />)

    expect(
      screen.queryByRole('button', { name: 'Heute' }),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Jetzt' }))
    expect(onNow).toHaveBeenCalledTimes(1)
  })

  it('shows the limit error while the field is still focused', async () => {
    const user = userEvent.setup()
    render(
      <ControlledDateField
        onChange={vi.fn()}
        max="2026-11-23"
        maxMessage="Das Datum darf nicht in der Zukunft liegen."
      />,
    )

    const field = screen.getByRole('textbox', {
      name: 'Datum',
    }) as HTMLInputElement
    await user.type(field, '24.11.2026')
    expect(field).toHaveFocus()
    const alert = screen.getByRole('alert')
    expect(alert).toBeVisible()
    expect(alert.textContent).toBe(
      'Das Datum darf nicht in der Zukunft liegen.',
    )
    act(() => expect(field.checkValidity()).toBe(false))
  })
})

function TransitionDateField() {
  // Like the payment filter: the value comes back later, in a transition.
  const [value, setValue] = useState('')
  return (
    <>
      <label htmlFor="test-transition">Briefdatum von</label>
      <DateField
        id="test-transition"
        value={value}
        onChange={(next) => startTransition(() => setValue(next))}
      />
      <output aria-label="Wert">{value}</output>
    </>
  )
}

describe('DateField with a parent that updates in a transition', () => {
  it('keeps every typed character', async () => {
    setServerTimeZone('Europe/Berlin')
    const user = userEvent.setup()
    render(<TransitionDateField />)
    const field = screen.getByLabelText('Briefdatum von')
    await user.type(field, '1.12.2025')
    expect(field).toHaveValue('1.12.2025')
    expect(screen.getByLabelText('Wert')).toHaveTextContent('2025-12-01')
    await user.tab()
    expect(field).toHaveValue('01.12.2025')
  })
})

describe('DateField with commitOnBlur', () => {
  it('passes the date on only when leaving the field', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-23T10:00:00Z'))
    onTestFinished(() => {
      vi.useRealTimers()
    })
    setServerTimeZone('Europe/Berlin')
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(
      <>
        <label htmlFor="test-lazy">Briefdatum bis</label>
        <DateField id="test-lazy" value="" onChange={onChange} commitOnBlur />
      </>,
    )
    await user.type(screen.getByLabelText('Briefdatum bis'), '1.12.2025')
    expect(onChange).not.toHaveBeenCalled()
    await user.tab()
    expect(onChange.mock.calls).toEqual([['2025-12-01']])
  })
})

describe('DateField with buttonsFor', () => {
  it('describes its buttons with the field name', () => {
    render(
      <>
        <label htmlFor="test-from">Briefdatum von</label>
        <DateField
          id="test-from"
          value=""
          onChange={() => undefined}
          buttonsFor="Briefdatum von"
        />
      </>,
    )
    expect(
      screen.getByRole('button', { name: 'Heute' }),
    ).toHaveAccessibleDescription('Briefdatum von')
    expect(
      screen.getByRole('button', { name: 'Kalender öffnen' }),
    ).toHaveAccessibleDescription('Briefdatum von')
    expect(screen.getByLabelText('Briefdatum von')).toHaveAttribute(
      'id',
      'test-from',
    )
  })
})
