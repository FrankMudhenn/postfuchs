import { DateField } from '@/components/moment-fields'
import {
  isValidIban,
  type PaymentDetail,
  type PaymentUpdate,
  type PaymentUserField,
} from '@postfuchs/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentProps,
  type ReactNode,
  type SubmitEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  AmountLanguageNotice,
  useAmountLanguageCheck,
} from '@/components/amount-language-check'
import { FormError } from '@/components/auth-form'
import { UncertainBadge } from '@/components/contract-form'
import { usePaymentDialogSaving } from '@/components/payment-dialog'
import { Button } from '@/components/ui/button'
import { DialogClose } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ApiError, errorMessage } from '@/lib/api'
import { amountInput, parseAmount } from '@/lib/contracts'
import { paymentActions } from '@/lib/payments'
import { sendWhenOnline } from '@/lib/offline-write'

function oneLine(value: string | null | undefined) {
  return value?.replace(/\s+/gu, ' ').trim() ?? ''
}

function formValues(payment?: PaymentDetail) {
  return {
    amount: amountInput(payment?.amountCents ?? null),
    currency: payment?.currency ?? 'EUR',
    // One line, as the server compares it (#118).
    recipient: oneLine(payment?.recipient),
    iban: payment?.iban ?? '',
    referenceText: oneLine(payment?.referenceText),
    dueDate: payment?.dueDate ?? '',
    invoiceNumber: payment?.letterInvoiceNumber ?? '',
    principal: amountInput(payment?.principalCents ?? null),
  }
}

function optional(value: string) {
  return value.trim() || null
}

function enteredAmount(value: string) {
  const cents = parseAmount(value)
  return typeof cents === 'number' && cents <= 0 ? 'invalid' : cents
}

function Field({
  label,
  hint,
  review,
  ...input
}: ComponentProps<typeof Input> & {
  label: string
  hint?: ReactNode
  review?: ReactNode
}) {
  const id = useId()
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id}>{label}</Label>
        {review}
      </div>
      <Input
        id={id}
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...input}
      />
      {hint && <div id={`${id}-hint`}>{hint}</div>}
    </div>
  )
}

type Target =
  | { documentId: number; legacy: boolean; payment?: never; locked?: never }
  | {
      payment: PaymentDetail
      locked: boolean
      documentId?: never
      legacy?: never
    }

export function PaymentForm({
  onSaved,
  onGone,
  ...currentTarget
}: Target & { onSaved: () => void; onGone?: (error: ApiError) => void }) {
  const { t } = useTranslation(['payments', 'common'])
  const client = useQueryClient()
  const setDialogSaving = usePaymentDialogSaving()
  const submitting = useRef(false)
  const legacyHintId = useId()
  // Keep the form's starting values even if the detail query refetches.
  const [target] = useState(currentTarget)
  const { payment, locked, legacy } = target
  const stored = formValues(payment)
  const [edits, setEdits] = useState<Partial<typeof stored>>({})
  const values = { ...stored, ...edits }
  const [open, setOpen] = useState(false)
  const [confirmed, setConfirmed] = useState<PaymentUserField[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const amountCheck = useAmountLanguageCheck({
    amount: values.amount,
    principal: values.principal,
  })
  const unknownRecipient = payment?.recipient === 'Unbekannt'
  const iban = optional(values.iban)
  const ibanInvalid = !locked && iban !== null && !isValidIban(iban)
  const save = useMutation({
    networkMode: 'always',
    mutationFn: (body: Omit<PaymentUpdate, 'stamp'>) =>
      sendWhenOnline(() =>
        target.payment
          ? paymentActions.update(client, target.payment.id, {
              ...body,
              stamp: target.payment.stamp,
            })
          : paymentActions.create(client, target.documentId, {
              ...body,
              open,
            }),
      ),
    onSettled: () => {
      submitting.current = false
      setDialogSaving?.(false)
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 404) onGone?.(error)
    },
  })

  const dueDateId = useId()

  function review(field: PaymentUserField, label: string) {
    if (!payment?.uncertain.includes(field)) return null
    return (
      <>
        <UncertainBadge />
        {!(field === 'recipient' && unknownRecipient) && (
          <label className="flex items-center gap-1.5 text-sm font-medium">
            <input
              type="checkbox"
              aria-label={t('paymentForm.checkedLabel', { label })}
              checked={confirmed.includes(field)}
              onChange={(event) => {
                const checked = event.target.checked
                setConfirmed((current) =>
                  checked
                    ? [...current, field]
                    : current.filter((checkedField) => checkedField !== field),
                )
              }}
            />
            {t('paymentForm.checked')}
          </label>
        )}
      </>
    )
  }

  function input(
    key: keyof typeof stored,
    label: string,
    field?: PaymentUserField,
  ) {
    return {
      label,
      value: locked && key !== 'invoiceNumber' ? stored[key] : values[key],
      review: field && review(field, label),
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        const value = event.target.value
        setProblem(null)
        if (key === 'amount' || key === 'principal')
          amountCheck.typed(key, value)
        setEdits((current) => ({ ...current, [key]: value }))
      },
    }
  }

  function amountNotice(key: 'amount' | 'principal') {
    // Nothing at all while the amount needs no check, so the field is not
    // described by an empty element.
    if (!amountCheck.stale(key)) return undefined
    return (
      <AmountLanguageNotice
        stale={amountCheck.stale(key)}
        onConfirm={() => amountCheck.confirm(key)}
      />
    )
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      save.isPending ||
      submitting.current ||
      ibanInvalid ||
      amountCheck.blocked
    )
      return
    function saveValues(body: Omit<PaymentUpdate, 'stamp'>) {
      submitting.current = true
      setDialogSaving?.(true)
      save.mutate(body, { onSuccess: onSaved })
    }
    if (payment && locked) {
      saveValues({
        amountCents: payment.amountCents,
        principalCents: payment.principalCents,
        currency: payment.currency,
        recipient: payment.recipient,
        iban: payment.iban,
        referenceText: payment.referenceText,
        dueDate: payment.dueDate,
        invoiceNumber: optional(values.invoiceNumber),
        confirmed: [],
      })
      return
    }
    const amountCents =
      payment && values.amount === stored.amount
        ? payment.amountCents
        : enteredAmount(values.amount)
    const principalCents =
      payment && values.principal === stored.principal
        ? payment.principalCents
        : enteredAmount(values.principal)
    if (amountCents === 'invalid' || amountCents === null) {
      setProblem(t('paymentForm.invalidAmount'))
      return
    }
    if (principalCents === 'invalid') {
      setProblem(t('paymentForm.invalidPrincipal'))
      return
    }
    saveValues({
      amountCents,
      principalCents,
      currency: values.currency.trim(),
      recipient: values.recipient.trim(),
      iban,
      referenceText: optional(values.referenceText),
      dueDate: optional(values.dueDate),
      invoiceNumber: optional(values.invoiceNumber),
      ...(payment && { confirmed }),
    })
  }

  return (
    <form className="grid min-w-0 gap-3" onSubmit={submit}>
      {locked && (
        <p className="text-sm text-muted-foreground">
          {t('paymentForm.locked')}
        </p>
      )}
      <fieldset disabled={save.isPending} className="grid min-w-0 gap-3">
        <fieldset disabled={locked} className="grid min-w-0 gap-3">
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Field
              inputMode="decimal"
              placeholder={t('paymentForm.amountExample')}
              required
              hint={amountNotice('amount')}
              {...input('amount', t('fields.amount'), 'amount')}
            />
            <Field
              required
              maxLength={3}
              pattern="[A-Za-z]{3}"
              hint={
                <p className="text-sm text-muted-foreground">
                  {t('paymentForm.noCurrencyConversion')}
                </p>
              }
              {...input('currency', t('fields.currency'), 'currency')}
            />
          </div>
          <Field
            maxLength={200}
            required
            hint={
              <div className="grid gap-1 text-sm text-muted-foreground">
                {unknownRecipient && <p>{t('paymentForm.enterRecipient')}</p>}
                <p>{t('paymentForm.recipientLength')}</p>
              </div>
            }
            {...input('recipient', t('fields.recipient'), 'recipient')}
          />
          <Field
            autoComplete="off"
            aria-invalid={ibanInvalid || undefined}
            hint={
              ibanInvalid && (
                <FormError message={t('paymentForm.invalidIban')} />
              )
            }
            {...input('iban', t('fields.iban'), 'iban')}
          />
          <Field
            maxLength={500}
            hint={
              <p className="text-sm text-muted-foreground">
                {t('paymentForm.referenceLength')}
              </p>
            }
            {...input('referenceText', t('fields.reference'), 'reference')}
          />
          <div className="grid min-w-0 gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor={dueDateId}>{t('paymentForm.dueDate')}</Label>
              {review('due_date', t('paymentForm.dueDate'))}
            </div>
            <DateField
              id={dueDateId}
              value={locked ? stored.dueDate : values.dueDate}
              onChange={(value) => {
                setProblem(null)
                setEdits((current) => ({ ...current, dueDate: value }))
              }}
            />
          </div>
          <Field
            inputMode="decimal"
            hint={amountNotice('principal')}
            {...input(
              'principal',
              t('fields.principalAmount'),
              'principal_amount',
            )}
          />
        </fieldset>
        <Field
          maxLength={100}
          hint={payment ? undefined : t('paymentForm.invoiceNumberHint')}
          {...input('invoiceNumber', t('paymentForm.invoiceNumber'))}
        />
        {legacy && (
          <div className="grid gap-1.5">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={open}
                aria-describedby={legacyHintId}
                onChange={(event) => setOpen(event.target.checked)}
              />
              {t('paymentForm.createOpen')}
            </label>
            <p id={legacyHintId} className="text-sm text-muted-foreground">
              {t('paymentForm.oldLettersHint')}
            </p>
          </div>
        )}
      </fieldset>
      {payment?.origin === 'ai' && !locked && (
        <p className="text-sm text-muted-foreground">
          {t('paymentForm.checkUncertain')}
        </p>
      )}
      <FormError
        message={problem ?? (save.isError ? errorMessage(save.error) : null)}
      />
      <div className="flex flex-wrap justify-end gap-2">
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={save.isPending}>
            {t('transferDetails.cancel')}
          </Button>
        </DialogClose>
        <Button
          type="submit"
          disabled={ibanInvalid || amountCheck.blocked}
          busy={save.isPending}
          busyLabel={t('common:saveNotice.saving')}
        >
          {t('paymentForm.save')}
        </Button>
      </div>
    </form>
  )
}
