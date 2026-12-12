import { contractCategories, type ContractSummary } from '@postfuchs/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { PlusIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { FormError } from '@/components/auth-form'
import { ContractForm, UncertainBadge } from '@/components/contract-form'
import { LeaveGuard, UnsavedChangesDialog } from '@/components/leave-guard'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { errorMessage } from '@/lib/api'
import { today } from '@/lib/calendar'
import {
  categoryLabels,
  contractListQuery,
  contractTitle,
  formatMoney,
  intervalLabels,
  matchesSearch,
  yearlyCents,
} from '@/lib/contracts'
import { formatDate } from '@/lib/documents'

export function ContractsPage() {
  const { t } = useTranslation('contracts')
  const client = useQueryClient()
  const list = useQuery(contractListQuery(client))
  const [search, setSearch] = useSearchParams()
  const query = search.get('q') ?? ''
  const [creating, setCreating] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [askDiscard, setAskDiscard] = useState(false)
  function closeCreate() {
    setAskDiscard(false)
    setCreating(false)
    setDirty(false)
  }
  const navigate = useNavigate()

  const shown = (list.data ?? []).filter((contract) =>
    matchesSearch(contract, query),
  )
  const running = shown.filter(({ endedOn }) => endedOn === null)
  const ended = shown.filter(({ endedOn }) => endedOn !== null)
  const yearly = running.reduce((sum, contract) => {
    const cents = yearlyCents(contract)
    return cents === null ? sum : sum + cents
  }, 0)

  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-5 px-4 py-6">
      <LeaveGuard dirty={creating && dirty} />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-bold">{t('overview.title')}</h1>
        <Button variant="outline" onClick={() => setCreating(true)}>
          <PlusIcon aria-hidden="true" />
          {t('labels.newContract')}
        </Button>
      </div>
      <SearchField
        value={query}
        onChange={(value) =>
          setSearch(value ? { q: value } : {}, { replace: true })
        }
      />
      <FormError message={list.isError ? errorMessage(list.error) : null} />
      {list.isPending ? (
        <p role="status">{t('overview.loading')}</p>
      ) : list.data && list.data.length === 0 ? (
        <p className="text-muted-foreground">{t('overview.empty')}</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {t('overview.runningCount', { count: running.length })}
            {yearly > 0 &&
              t('overview.yearlyTotal', { amount: formatMoney(yearly) })}
            {query && shown.length === 0 && t('overview.noResults')}
          </p>
          {contractCategories.map((category) => {
            const group = running.filter(
              (contract) => contract.category === category,
            )
            if (group.length === 0) return null
            const groupYearly = group.reduce(
              (sum, contract) => sum + (yearlyCents(contract) ?? 0),
              0,
            )
            return (
              <ContractGroup
                key={category}
                title={categoryLabels[category]}
                note={
                  groupYearly > 0
                    ? t('overview.yearlyGroup', {
                        amount: formatMoney(groupYearly),
                      })
                    : null
                }
                contracts={group}
              />
            )
          })}
          {ended.length > 0 && (
            <ContractGroup
              title={t('labels.ended')}
              note={null}
              contracts={ended}
            />
          )}
        </>
      )}
      <Dialog
        open={creating}
        onOpenChange={(open) => {
          if (saving) return
          if (open) setCreating(true)
          // Escape, the cross or a click beside it would drop the typed input.
          else if (dirty) setAskDiscard(true)
          else closeCreate()
        }}
      >
        <DialogContent
          className="@container sm:max-w-2xl"
          closeDisabled={saving}
        >
          <DialogTitle>{t('labels.newContract')}</DialogTitle>
          <DialogDescription>{t('overview.createHint')}</DialogDescription>
          {creating && (
            <ContractForm
              onDirtyChange={setDirty}
              onSavingChange={setSaving}
              onSaved={(detail) => {
                // Clear the navigation guard before opening the new contract.
                flushSync(() => {
                  setCreating(false)
                  setDirty(false)
                  setSaving(false)
                })
                void navigate(`/vertraege/${detail.id}`)
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      {askDiscard && (
        <UnsavedChangesDialog
          onStay={() => setAskDiscard(false)}
          onDiscard={closeCreate}
        />
      )}
    </main>
  )
}

function SearchField({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const { t } = useTranslation('contracts')
  const id = useId()
  const [text, setText] = useState(value)
  const sent = useRef(value)
  const onChangeRef = useRef(onChange)
  useEffect(() => {
    onChangeRef.current = onChange
  })
  // Follow the address when it changes from outside (back button).
  useEffect(() => {
    if (value !== sent.current) {
      sent.current = value
      setText(value)
    }
  }, [value])
  useEffect(() => {
    if (text.trim() === sent.current) return
    const timer = setTimeout(() => {
      sent.current = text.trim()
      onChangeRef.current(text.trim())
    }, 200)
    return () => clearTimeout(timer)
  }, [text])
  return (
    <div role="search" className="grid gap-1">
      <Label htmlFor={id}>{t('overview.search')}</Label>
      <Input
        id={id}
        type="search"
        value={text}
        maxLength={200}
        onChange={(event) => setText(event.target.value)}
      />
    </div>
  )
}

function ContractGroup({
  title,
  note,
  contracts,
}: {
  title: string
  note: string | null
  contracts: ContractSummary[]
}) {
  return (
    <Card aria-label={title}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {note && <span className="text-sm text-muted-foreground">{note}</span>}
      </CardHeader>
      <CardContent>
        <ul className="grid min-w-0 gap-3 @2xl:grid-cols-2 @5xl:grid-cols-3">
          {contracts.map((contract) => (
            <ContractCard key={contract.id} contract={contract} />
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

/** The next known date that still lies ahead, for the overview. */
function nextDate(contract: ContractSummary) {
  const now = today()
  const dates = [
    {
      label: i18n.t('contracts:labels.endDate'),
      value: contract.endDate,
      field: 'end_date',
    },
    {
      label: i18n.t('contracts:card.premiumChange'),
      value: contract.nextPremiumChange,
      field: 'next_premium_change',
    },
  ] as const
  return dates
    .filter(({ value }) => value !== null && value >= now)
    .sort((first, second) => first.value!.localeCompare(second.value!))[0]
}

function ContractCard({ contract }: { contract: ContractSummary }) {
  const { t } = useTranslation('contracts')
  const upcoming = nextDate(contract)
  const uncertain = (field: string) =>
    contract.uncertainFields.some((name) => name === field)
  return (
    <li className="grid min-w-0 gap-1 rounded-lg border border-frame p-3">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <Link
          to={`/vertraege/${contract.id}`}
          className="min-w-0 font-semibold break-words hover:underline"
        >
          {contractTitle(contract)}
        </Link>
        <span className="min-w-0 text-sm break-words text-muted-foreground">
          {contract.provider.name}
        </span>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm">
        {contract.contractNumber && (
          <>
            <dt className="text-muted-foreground">{t('card.number')}</dt>
            <dd className="flex flex-wrap items-center gap-1.5 break-all">
              {contract.contractNumber}
              {uncertain('contract_number') && <UncertainBadge />}
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">{t('card.premium')}</dt>
        <dd className="flex flex-wrap items-center gap-1.5">
          {contract.premiumCents === null
            ? t('card.unknown')
            : contract.premiumInterval
              ? t('card.premiumWithInterval', {
                  amount: formatMoney(contract.premiumCents),
                  interval: intervalLabels[contract.premiumInterval],
                })
              : formatMoney(contract.premiumCents)}
          {uncertain('premium') && <UncertainBadge />}
        </dd>
        {upcoming && (
          <>
            <dt className="text-muted-foreground">{upcoming.label}</dt>
            <dd className="flex flex-wrap items-center gap-1.5">
              {formatDate(upcoming.value)}
              {uncertain(upcoming.field) && <UncertainBadge />}
            </dd>
          </>
        )}
        {contract.endedOn && (
          <>
            <dt className="text-muted-foreground">{t('labels.ended')}</dt>
            <dd>{formatDate(contract.endedOn)}</dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap gap-1.5">
        <Badge variant="secondary">
          {t('card.letterCount', { count: contract.documentCount })}
        </Badge>
        {contract.openPaymentCount > 0 && (
          <Badge variant="destructive">
            {t('card.openPaymentCount', { count: contract.openPaymentCount })}
          </Badge>
        )}
      </div>
    </li>
  )
}
