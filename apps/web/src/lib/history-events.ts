import {
  historyEventSchema,
  taskKindSchema,
  type HistoryEvent,
} from '@postfuchs/shared'
import i18n, { type ParseKeys } from 'i18next'
import { formatDate, formatLetterAmount } from './documents'
import { formatLocale } from './i18n'
import { taskKindKeys, taskKindLabel } from './tasks'

type PaymentChange = Extract<
  HistoryEvent,
  { event: 'payment-changed' }
>['params']['changes'][number]

/** Returns a complete sentence in the active language, or lets the caller show the stored text. */
export function historyEventText(event: HistoryEvent): string | null {
  const parsed = historyEventSchema.safeParse(event)
  if (!parsed.success) return null

  const language = i18n.language
  const t = i18n.getFixedT(language, 'historyEvents')
  let complete = true

  function translate(
    key: ParseKeys<'historyEvents'>,
    values: Record<string, string | number> = {},
  ) {
    // A fallback translation would mix languages, especially in a sentence
    // with several parts. Check the active bundle before asking i18next.
    const template: unknown = i18n.getResource(language, 'historyEvents', key)
    if (typeof template !== 'string' || !template.trim()) {
      complete = false
      return ''
    }
    return t(key, {
      replace: values,
      nest: false,
      missingInterpolationHandler: () => {
        complete = false
        return ''
      },
    })
  }

  // The German version also serves as the original sentence in the history.
  const german = language === 'de'
  const locale = german ? 'de-DE' : formatLocale()
  const date = (day: string) =>
    german ? day.split('-').reverse().join('.') : formatDate(day)!
  const blank = (value: string | null) => value ?? translate('empty')
  const quoted = (text: string | null) =>
    text === null ? translate('empty') : translate('quoted', { text })
  const paymentDay = (day: string | null) =>
    day === null ? translate('no-date') : date(day)

  function paymentAmount(cents: number | null, currency: string) {
    if (cents === null) return translate('empty')
    if (!/^[a-z]{3}$/iu.test(currency)) {
      complete = false
      return ''
    }
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
      .format(cents / 100)
      .replace(/\u00a0/gu, ' ')
  }

  function paymentChange(change: PaymentChange) {
    const key = `change.${change.field}` as const
    switch (change.field) {
      case 'reference':
        return translate(key)
      case 'amount':
      case 'principal_amount':
        return translate(key, {
          from: paymentAmount(change.from, change.fromCurrency),
          to: paymentAmount(change.to, change.toCurrency),
        })
      case 'recipient':
        return translate(key, {
          from: quoted(change.from),
          to: quoted(change.to),
        })
      case 'due_date':
        return translate(key, {
          from: paymentDay(change.from),
          to: paymentDay(change.to),
        })
      case 'currency':
        if (!change.from || !change.to) complete = false
        return translate(key, { from: change.from, to: change.to })
      case 'iban':
      case 'invoice_number':
        return translate(key, {
          from: blank(change.from),
          to: blank(change.to),
        })
    }
  }

  function taskName(params: {
    taskKind: string
    title: string
    dueOn: string | null
  }) {
    const kind = taskKindSchema.safeParse(params.taskKind)
    const label: unknown = kind.success
      ? i18n.getResource(language, 'tasks', taskKindKeys[kind.data])
      : undefined
    if (!kind.success || typeof label !== 'string' || !label.trim()) {
      complete = false
      return ''
    }
    const values = { kind: taskKindLabel(kind.data), title: params.title }
    return params.dueOn === null
      ? translate('task-name', values)
      : translate('task-name-with-date', {
          ...values,
          date: date(params.dueOn),
        })
  }

  function sentence(history: HistoryEvent): string {
    const { event, params } = history
    switch (event) {
      case 'page-limit-released':
        return translate(event, params)
      case 'payment-deferred':
      case 'task-deferred':
        return translate(params.deadlineCleared ? `${event}-cleared` : event, {
          until: date(params.until),
          reason: params.reason,
        })
      case 'payment-created':
        return translate(event, {
          amount: paymentAmount(params.amountCents, params.currency),
          recipient: quoted(params.recipient),
          due:
            params.dueDate === null
              ? ''
              : translate('due', { date: date(params.dueDate) }),
          iban:
            params.iban === null
              ? ''
              : translate('iban', { iban: params.iban }),
        })
      case 'payment-removed':
        return translate(event, {
          amount: paymentAmount(params.amountCents, params.currency),
          recipient: quoted(params.recipient),
        })
      case 'payment-changed':
      case 'payment-checked': {
        const fields = params.checked
          .map((field) => translate(`field.${field}`))
          .join(', ')
        if (event === 'payment-checked') return translate(event, { fields })
        const changed = translate(event, {
          changes: params.changes.map(paymentChange).join('; '),
        })
        return fields
          ? translate('checked-also', { sentence: changed, fields })
          : changed
      }
      case 'transfer-paid': {
        const values = {
          id: params.transferId,
          amount: german
            ? new Intl.NumberFormat(locale, {
                style: 'currency',
                currency: params.currency,
              }).format(params.amountCents / 100)
            : formatLetterAmount(params.amountCents, params.currency),
        }
        const paid =
          params.paidAt === null
            ? translate('transfer-paid-no-date', values)
            : translate(event, { ...values, date: date(params.paidAt) })
        return params.note === null
          ? paid
          : translate('transfer-note', { sentence: paid, note: params.note })
      }
      case 'transfer-undone':
      case 'transfer-payment-removed':
        return translate(`${event}.${params.reopenedAs}`, {
          id: params.transferId,
        })
      case 'task-created':
      case 'task-deleted':
        return translate(event, { name: taskName(params) })
      case 'task-changed': {
        const changed = translate(event, { name: taskName(params) })
        const change = params.dateChange
        const dated =
          change === null
            ? changed
            : translate('task-date-changed', {
                sentence: changed,
                from:
                  change.from === null
                    ? translate('task-date-none')
                    : date(change.from),
                to:
                  change.to === null
                    ? translate('task-date-none')
                    : date(change.to),
              })
        return params.fromBacklog
          ? translate('task-changed-from-backlog', { sentence: dated })
          : dated
      }
      case 'task-status':
        return translate(`${event}.${params.status}`, {
          name: taskName(params),
        })
      case 'follow-up-status':
        return translate(`${event}.${params.status}`, { day: date(params.day) })
      case 'follow-up-deleted':
        return translate(event, { day: date(params.day) })
      case 'follow-up-moved':
        return translate(event, {
          from: date(params.from),
          to: date(params.to),
        })
    }
  }

  const text = sentence(parsed.data)
  return complete ? text : null
}
