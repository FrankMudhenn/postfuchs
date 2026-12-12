import { useTranslation } from 'react-i18next'
import { CalendarDaysIcon } from 'lucide-react'
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ComponentProps,
  type RefObject,
} from 'react'
import { formatDate as displayDate } from '@/lib/documents'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { today } from '@/lib/calendar'
import { formatLocale } from '@/lib/i18n'
import {
  dateInputPlaceholder,
  formatDate,
  formatTime,
  parseDate,
  parseTime,
  usesTwelveHourClock,
  type Parsed,
} from '@/lib/moment-input'
import { cn } from '@/lib/utils'

/**
 * One typed field for dates and one for times (#117), the same everywhere a
 * form asks for a point in time. Both are plain text fields: "0930" becomes
 * 09:30, "2311" the 23rd of November. Unreadable input stays in the field
 * with a message next to it and keeps the form from being sent; the parent
 * only ever receives readable values (or '' for an empty field).
 */

type TypedFieldProps = {
  id: string
  /** YYYY-MM-DD or HH:MM, '' for empty. */
  value: string
  onChange: (value: string) => void
  required?: boolean
  disabled?: boolean
  className?: string
}

function useTypedField(
  ref: RefObject<HTMLInputElement | null>,
  value: string,
  onChange: (value: string) => void,
  parse: (text: string) => Parsed,
  show: (value: string) => string,
  check: (value: string) => string | null,
  commitOnBlur = false,
) {
  const [draft, setDraft] = useState<string | null>(null)
  // The value the text stands for; a new value from outside (a button, a
  // reset) replaces the text.
  const [shown, setShown] = useState(value)
  // The last value from outside: only a change of it replaces the text. A
  // parent that updates later (e.g. the URL in a transition) renders once
  // more with its old value; that must not undo what was just typed.
  const [outside, setOutside] = useState(value)
  const [touched, setTouched] = useState(false)
  const locale = formatLocale()
  const [draftLocale, setDraftLocale] = useState(locale)
  if (locale !== draftLocale) {
    // A draft can have a different meaning in the new region.
    setDraftLocale(locale)
    setDraft(null)
  }
  if (value !== outside) {
    setOutside(value)
    if (value !== shown) {
      setShown(value)
      setDraft(null)
    }
  }
  const parsed = parse(draft ?? shown)
  const error =
    'error' in parsed ? parsed.error : parsed.value ? check(parsed.value) : null
  function commit(result: Parsed) {
    if ('value' in result && result.value !== shown) {
      setShown(result.value)
      onChange(result.value)
    }
  }
  useEffect(() => {
    ref.current?.setCustomValidity(error ?? '')
  }, [ref, error])
  return {
    // A complete value out of range shows at once; a half-typed one only
    // after leaving the field or trying to send the form.
    visibleError: touched || 'value' in parsed ? error : null,
    error,
    unreadable: 'error' in parsed,
    input: {
      value: draft ?? show(shown),
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        const next = event.target.value
        setDraft(next)
        if (!commitOnBlur) commit(parse(next))
      },
      onBlur: () => {
        setTouched(true)
        commit(parsed)
        if ('value' in parsed) setDraft(null)
      },
      onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Enter' && commitOnBlur) commit(parsed)
      },
      onInvalid: () => setTouched(true),
    },
    set: (next: string) => {
      setTouched(false)
      setShown(next)
      setDraft(null)
      onChange(next)
    },
  }
}

function FieldError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null
  return (
    <p id={id} role="alert" className="text-sm text-destructive">
      {message}
    </p>
  )
}

function TypedInput({
  id,
  error,
  className,
  ...props
}: ComponentProps<'input'> & { id: string; error: string | null }) {
  return (
    <Input
      id={id}
      type="text"
      autoComplete="off"
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${id}-error` : undefined}
      className={cn('min-w-0', className)}
      {...props}
    />
  )
}

/** A time typed as "0930", "9:30" or "9", sent as HH:MM. */
export function TimeField({
  id,
  value,
  onChange,
  required,
  disabled,
  className,
}: TypedFieldProps) {
  const { t } = useTranslation('tasks')
  const ref = useRef<HTMLInputElement>(null)
  const twelveHourClock = usesTwelveHourClock()
  const field = useTypedField(
    ref,
    value,
    onChange,
    parseTime,
    formatTime,
    () => null,
  )
  return (
    <div className={cn('grid min-w-0 gap-1', className)}>
      <TypedInput
        ref={ref}
        id={id}
        error={field.visibleError}
        placeholder={t('moment.timePlaceholder')}
        inputMode={twelveHourClock ? 'text' : 'decimal'}
        maxLength={twelveHourClock ? undefined : 5}
        required={required}
        disabled={disabled}
        {...field.input}
      />
      <FieldError id={`${id}-error`} message={field.visibleError} />
    </div>
  )
}

/**
 * A date typed as "2311", "23.11." or "23.11.2026", sent as YYYY-MM-DD,
 * with "Heute" (or "Jetzt" when `onNow` also fills a time) and the
 * browser's calendar to pick from. "Heute" is the server's day (#84).
 */
export function DateField({
  id,
  value,
  onChange,
  onUnreadableChange,
  showErrorWhileTyping,
  onNow,
  commitOnBlur,
  withoutToday,
  buttonsFor,
  min,
  max,
  minMessage,
  maxMessage,
  required,
  disabled,
  className,
}: TypedFieldProps & {
  onUnreadableChange?: (unreadable: boolean) => void
  /** Shows the reason immediately when the form disables submission. */
  showErrorWhileTyping?: boolean
  /** Shows "Jetzt" instead of "Heute"; fills date and time. */
  onNow?: () => void
  /**
   * Passes a typed date on only when leaving the field or pressing Enter,
   * e.g. for a filter that would otherwise jump with every keystroke.
   */
  commitOnBlur?: boolean
  /** No "Heute" button, for a date that must lie in the future. */
  withoutToday?: boolean
  /**
   * The field's name, read out with its buttons where a page has several
   * date fields (e.g. "Briefdatum von"); not part of their name, so the
   * field's own label stays unique.
   */
  buttonsFor?: string
  min?: string
  max?: string
  minMessage?: string
  maxMessage?: string
}) {
  const { t } = useTranslation('tasks')
  const placeholder = dateInputPlaceholder()

  const ref = useRef<HTMLInputElement>(null)
  const field = useTypedField(
    ref,
    value,
    onChange,
    (text) => parseDate(text, today()),
    formatDate,
    (date) =>
      min && date < min
        ? (minMessage ?? t('moment.minimum', { date: displayDate(min) }))
        : max && date > max
          ? (maxMessage ?? t('moment.maximum', { date: displayDate(max) }))
          : null,
    commitOnBlur,
  )
  const { unreadable } = field
  const error = showErrorWhileTyping ? field.error : field.visibleError
  const notifyUnreadableChange = useEffectEvent((unreadable: boolean) =>
    onUnreadableChange?.(unreadable),
  )
  useEffect(() => notifyUnreadableChange(unreadable), [unreadable])
  const picker = useRef<HTMLInputElement>(null)
  function openPicker() {
    const input = picker.current
    if (!input) return
    try {
      input.showPicker()
    } catch {
      input.focus()
      input.click()
    }
  }
  return (
    <div className={cn('grid min-w-0 gap-1', className)}>
      {/* The buttons move below the field when the column is narrow. */}
      <div className="flex min-w-0 flex-wrap gap-2">
        <TypedInput
          ref={ref}
          id={id}
          error={error}
          placeholder={placeholder}
          inputMode={placeholder.includes('/') ? 'text' : 'decimal'}
          maxLength={Math.max(10, placeholder.length)}
          required={required}
          disabled={disabled}
          className="min-w-[8.5rem] flex-1"
          {...field.input}
        />
        <div className="flex gap-2">
          {(onNow || !withoutToday) && (
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              aria-describedby={buttonsFor ? `${id}-for` : undefined}
              onClick={() => (onNow ? onNow() : field.set(today()))}
            >
              {onNow ? t('moment.now') : t('moment.today')}
            </Button>
          )}
          <span className="relative shrink-0">
            <Button
              type="button"
              variant="outline"
              size="icon"
              disabled={disabled}
              aria-label={t('moment.openCalendar')}
              aria-describedby={buttonsFor ? `${id}-for` : undefined}
              onClick={openPicker}
            >
              <CalendarDaysIcon aria-hidden />
            </Button>
            {/* Only the calendar of this input is used; typing happens above. */}
            <input
              ref={picker}
              type="date"
              tabIndex={-1}
              aria-hidden
              min={min}
              max={max}
              // A value outside the limits would make this hidden input
              // block the form; the typed field reports it instead.
              value={
                (!min || value >= min) && (!max || value <= max) ? value : ''
              }
              onChange={(event) => field.set(event.target.value)}
              className="pointer-events-none absolute inset-0 opacity-0"
            />
          </span>
        </div>
      </div>
      {buttonsFor && (
        <span id={`${id}-for`} className="sr-only">
          {buttonsFor}
        </span>
      )}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  )
}
