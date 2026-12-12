import {
  contractCategories,
  premiumIntervals,
  type ContractCategory,
  type ContractDetail,
  type ContractUncertainField,
  type ContractUpdate,
  type ContractUserField,
  type PremiumInterval,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  AmountLanguageNotice,
  useAmountLanguageCheck,
} from '@/components/amount-language-check'
import { FormError } from '@/components/auth-form'
import { useSaveNotice } from '@/components/save-notice'
import { InstantSaveNote } from '@/components/settings-layout'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DateField } from '@/components/moment-fields'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage } from '@/lib/api'
import { sendWhenOnline } from '@/lib/offline-write'
import {
  amountInput,
  categoryLabels,
  contractActions,
  contractQuery,
  intervalLabels,
  parseAmount,
} from '@/lib/contracts'
import { filterOptionsQuery } from '@/lib/documents'
import { reloadSavedQuery, useInstantSave } from '@/lib/instant-save'

type Values = {
  category: string
  providerName: string
  title: string
  contractNumber: string
  premium: string
  premiumInterval: string
  endDate: string
  noticePeriod: string
  nextPremiumChange: string
  notes: string
}

function valuesOf(contract: ContractDetail | undefined): Values {
  return {
    category: contract?.category ?? '',
    providerName: contract?.provider.name ?? '',
    title: contract?.title ?? '',
    contractNumber: contract?.contractNumber ?? '',
    premium: amountInput(contract?.premiumCents ?? null),
    premiumInterval: contract?.premiumInterval ?? '',
    endDate: contract?.endDate ?? '',
    noticePeriod: contract?.noticePeriod ?? '',
    nextPremiumChange: contract?.nextPremiumChange ?? '',
    notes: contract?.notes ?? '',
  }
}

function sameValues(first: Values, second: Values) {
  return (Object.keys(first) as (keyof Values)[]).every(
    (key) => first[key] === second[key],
  )
}

const textKeys = new Set<keyof Values>([
  'providerName',
  'title',
  'contractNumber',
  'noticePeriod',
  'notes',
])

/** Whether a field means the same in both: text ignores outer spaces, "9,9" equals "9,90". */
function sameField(key: keyof Values, first: Values, second: Values) {
  if (textKeys.has(key)) return first[key].trim() === second[key].trim()
  if (key === 'premium') {
    const [a, b] = [parseAmount(first.premium), parseAmount(second.premium)]
    if (a !== 'invalid' && b !== 'invalid') return a === b
  }
  return first[key] === second[key]
}

/** The fields that differ from the saved values. Selections save separately on existing contracts. */
function changes(
  values: Values,
  initial: Values,
  creating: boolean,
): ContractUpdate | 'invalid' {
  const update: ContractUpdate = {}
  const text = (key: keyof Values) => !sameField(key, values, initial)
  if (creating && values.category !== initial.category)
    update.category = values.category as ContractCategory
  if (text('providerName')) update.providerName = values.providerName
  if (text('title')) update.title = values.title
  if (text('contractNumber')) update.contractNumber = values.contractNumber
  // Compared as amounts: "9,9" is the same premium as "9,90".
  const cents = parseAmount(values.premium)
  if (cents === 'invalid') return 'invalid'
  if (cents !== parseAmount(initial.premium)) update.premiumCents = cents
  if (creating && values.premiumInterval !== initial.premiumInterval)
    update.premiumInterval = (values.premiumInterval ||
      null) as PremiumInterval | null
  if (values.endDate !== initial.endDate)
    update.endDate = values.endDate || null
  if (text('noticePeriod')) update.noticePeriod = values.noticePeriod
  if (values.nextPremiumChange !== initial.nextPremiumChange)
    update.nextPremiumChange = values.nextPremiumChange || null
  if (text('notes')) update.notes = values.notes
  return update
}

function Marks({
  contract,
  field,
}: {
  contract: ContractDetail | undefined
  field: ContractUserField
}) {
  const { t } = useTranslation('contracts')
  if (!contract) return null
  return (
    <>
      {contract.userFields.includes(field) && (
        <Badge variant="secondary" className="px-2 py-0 text-xs">
          {t('form.manual')}
        </Badge>
      )}
      {contract.uncertainFields.includes(field as ContractUncertainField) && (
        <UncertainBadge />
      )}
    </>
  )
}

export function UncertainBadge() {
  const { t } = useTranslation('contracts')
  return (
    <Badge
      variant="destructive"
      className="px-2 py-0 text-xs"
      title={t('form.uncertainHint')}
    >
      {t('form.uncertain')}
    </Badge>
  )
}

function Field({
  label,
  htmlFor,
  marks,
  children,
}: {
  label: string
  htmlFor: string
  marks?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={htmlFor}>{label}</Label>
        {marks}
      </div>
      {children}
    </div>
  )
}

/**
 * Creates a contract by hand (without `contract`) or corrects one. Only
 * changed fields are sent; they count as entered by hand from then on.
 */
export function ContractForm({
  contract,
  onSaved,
  onDirtyChange,
  onSavingChange,
}: {
  contract?: ContractDetail
  onSaved?: (detail: ContractDetail) => void
  onDirtyChange: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
}) {
  const { t } = useTranslation('contracts')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const options = useQuery(filterOptionsQuery(client))
  const id = useId()
  const [initial, setInitial] = useState(() => valuesOf(contract))
  const [values, setValues] = useState(initial)
  const [unreadable, setUnreadable] = useState({
    endDate: false,
    nextPremiumChange: false,
  })
  // Keep the user's draft while accepting new saved values for untouched fields.
  const fromServer = valuesOf(contract)
  if (contract && !sameValues(fromServer, initial)) {
    const next = { ...values }
    for (const key of Object.keys(initial) as (keyof Values)[]) {
      if ((key === 'endDate' || key === 'nextPremiumChange') && unreadable[key])
        continue
      if (sameField(key, values, initial)) next[key] = fromServer[key]
    }
    setInitial(fromServer)
    setValues(next)
  }
  const [problem, setProblem] = useState<string | null>(null)
  const amountCheck = useAmountLanguageCheck({ premium: values.premium })
  const saving = useRef(false)
  const save = useMutation({
    networkMode: 'always',
    mutationFn: (update: ContractUpdate) =>
      sendWhenOnline(() =>
        contract
          ? contractActions.update(client, contract.id, update)
          : contractActions.create(client, {
              ...update,
              category: values.category as ContractCategory,
              providerName: values.providerName,
            }),
      ),

    onSuccess: (detail) => {
      const next = valuesOf(detail)
      setInitial(next)
      setValues(next)
      amountCheck.saved()
      notify('ok', contract ? t('form.saved') : t('form.created'))
      onSaved?.(detail)
    },
    onError: (error) => {
      if (contract) notify('error', errorMessage(error))
    },
    onSettled: () => {
      saving.current = false
      onSavingChange?.(false)
    },
  })
  const reload = () =>
    reloadSavedQuery(client, contractQuery(client, contract!.id))
  const category = useInstantSave({
    saved: contract?.category ?? 'sonstiges',
    save: (category) =>
      sendWhenOnline(() =>
        contractActions.update(client, contract!.id, { category }),
      ),
    reload,
    successText: () => t('form.categorySaved'),
    keptText: (saved) => t('form.kept', { value: categoryLabels[saved] }),
  })
  const interval = useInstantSave({
    saved: contract?.premiumInterval ?? null,
    save: (premiumInterval) =>
      sendWhenOnline(() =>
        contractActions.update(client, contract!.id, { premiumInterval }),
      ),
    reload,
    successText: () => t('form.intervalSaved'),
    keptText: (saved) =>
      t('form.kept', {
        value: saved ? intervalLabels[saved] : t('form.unknownInterval'),
      }),
  })
  const update = changes(values, initial, !contract)
  const invalidDate = unreadable.endDate || unreadable.nextPremiumChange
  const changed =
    invalidDate || update === 'invalid' || Object.keys(update).length > 0
  const selecting = category.pending || interval.pending
  useEffect(() => onDirtyChange(changed), [changed, onDirtyChange])

  function set(key: keyof Values, value: string) {
    setProblem(null)
    setValues((current) => ({ ...current, [key]: value }))
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving.current || selecting || invalidDate || amountCheck.blocked)
      return
    if (update === 'invalid') {
      setProblem(t('form.invalidAmount'))
      return
    }
    if (Object.keys(update).length === 0) return
    saving.current = true
    onSavingChange?.(true)
    save.mutate(update)
  }

  const date = (
    key: 'endDate' | 'nextPremiumChange',
    label: string,
    field: ContractUserField,
  ) => (
    <Field
      label={label}
      htmlFor={`${id}-${key}`}
      marks={<Marks contract={contract} field={field} />}
    >
      <DateField
        id={`${id}-${key}`}
        value={values[key]}
        showErrorWhileTyping
        onChange={(value) => set(key, value)}
        onUnreadableChange={(invalid) =>
          setUnreadable((current) => ({ ...current, [key]: invalid }))
        }
      />
    </Field>
  )

  return (
    <form
      aria-label={contract ? t('labels.details') : t('labels.newContract')}
      className="grid min-w-0 gap-3"
      onSubmit={submit}
    >
      <fieldset disabled={save.isPending} className="grid min-w-0 gap-3">
        <div className="grid min-w-0 gap-3 @xl:grid-cols-2">
          <Field
            label={t('form.category')}
            htmlFor={`${id}-category`}
            marks={<Marks contract={contract} field="category" />}
          >
            <NativeSelect
              id={`${id}-category`}
              value={contract ? category.value : values.category}
              required
              aria-disabled={category.blocked || undefined}
              aria-busy={category.pending || undefined}
              onChange={(event) => {
                if (category.blocked) return
                if (contract)
                  void category.change(
                    event.target.value as ContractCategory,
                    event.currentTarget,
                  )
                else set('category', event.target.value)
              }}
            >
              {!contract && <option value="">{t('labels.choose')}</option>}
              {contractCategories.map((category) => (
                <option key={category} value={category}>
                  {categoryLabels[category]}
                </option>
              ))}
            </NativeSelect>
            <InstantSaveNote {...category} />
          </Field>
          <Field
            label={t('form.provider')}
            htmlFor={`${id}-provider`}
            marks={<Marks contract={contract} field="provider" />}
          >
            <Input
              id={`${id}-provider`}
              list={`${id}-providers`}
              value={values.providerName}
              maxLength={200}
              required
              autoComplete="off"
              onChange={(event) => set('providerName', event.target.value)}
            />
            <datalist id={`${id}-providers`}>
              {options.data?.senders.map(({ id: senderId, name }) => (
                <option key={senderId} value={name} />
              ))}
            </datalist>
          </Field>
          <Field
            label={t('form.title')}
            htmlFor={`${id}-title`}
            marks={<Marks contract={contract} field="title" />}
          >
            <Input
              id={`${id}-title`}
              value={values.title}
              maxLength={200}
              placeholder={t('form.titleExample')}
              onChange={(event) => set('title', event.target.value)}
            />
          </Field>
          <Field
            label={t('form.contractNumber')}
            htmlFor={`${id}-number`}
            marks={<Marks contract={contract} field="contract_number" />}
          >
            <Input
              id={`${id}-number`}
              value={values.contractNumber}
              maxLength={100}
              autoComplete="off"
              onChange={(event) => set('contractNumber', event.target.value)}
            />
          </Field>
          <Field
            label={t('form.premium')}
            htmlFor={`${id}-premium`}
            marks={<Marks contract={contract} field="premium" />}
          >
            <Input
              id={`${id}-premium`}
              value={values.premium}
              inputMode="decimal"
              placeholder={t('form.premiumExample')}
              autoComplete="off"
              onChange={(event) => {
                amountCheck.typed('premium', event.target.value)
                set('premium', event.target.value)
              }}
            />
            <AmountLanguageNotice
              stale={amountCheck.stale('premium')}
              onConfirm={() => amountCheck.confirm('premium')}
            />
          </Field>
          <Field label={t('form.interval')} htmlFor={`${id}-interval`}>
            <NativeSelect
              id={`${id}-interval`}
              value={contract ? (interval.value ?? '') : values.premiumInterval}
              aria-disabled={interval.blocked || undefined}
              aria-busy={interval.pending || undefined}
              onChange={(event) => {
                if (interval.blocked) return
                if (contract)
                  void interval.change(
                    (event.target.value || null) as PremiumInterval | null,
                    event.currentTarget,
                  )
                else set('premiumInterval', event.target.value)
              }}
            >
              <option value="">{t('form.unknownInterval')}</option>
              {premiumIntervals.map((interval) => (
                <option key={interval} value={interval}>
                  {intervalLabels[interval]}
                </option>
              ))}
            </NativeSelect>
            <InstantSaveNote {...interval} />
          </Field>
        </div>
        <h3 className="mt-1 text-sm font-semibold">{t('form.dates')}</h3>
        <p className="-mt-2 text-sm text-muted-foreground">
          {t('form.datesHint')}
        </p>
        <div className="grid min-w-0 gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
          {date('endDate', t('labels.endDate'), 'end_date')}
          <Field
            label={t('form.noticePeriod')}
            htmlFor={`${id}-notice`}
            marks={<Marks contract={contract} field="notice_period" />}
          >
            <Input
              id={`${id}-notice`}
              value={values.noticePeriod}
              maxLength={200}
              placeholder={t('form.noticePeriodExample')}
              onChange={(event) => set('noticePeriod', event.target.value)}
            />
          </Field>
          {date(
            'nextPremiumChange',
            t('form.nextPremiumChange'),
            'next_premium_change',
          )}
        </div>
        <Field
          label={t('form.notes')}
          htmlFor={`${id}-notes`}
          marks={<Marks contract={contract} field="notes" />}
        >
          <Textarea
            id={`${id}-notes`}
            value={values.notes}
            maxLength={2000}
            onChange={(event) => set('notes', event.target.value)}
          />
        </Field>
      </fieldset>
      <FormError
        message={
          problem ??
          (!contract && save.isError ? errorMessage(save.error) : null)
        }
      />
      <Button
        type="submit"
        className="justify-self-start"
        disabled={
          invalidDate ||
          (contract && !changed) ||
          selecting ||
          amountCheck.blocked
        }
        busy={save.isPending}
        busyLabel={contract ? t('labels.saving') : t('form.creating')}
      >
        {contract ? t('form.saveChanges') : t('form.create')}
      </Button>
    </form>
  )
}
