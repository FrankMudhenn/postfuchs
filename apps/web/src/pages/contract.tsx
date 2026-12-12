import type { ContractDetail } from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { FormError } from '@/components/auth-form'
import { ContractForm } from '@/components/contract-form'
import { DialogHelp } from '@/components/dialog-help'
import { DateField } from '@/components/moment-fields'
import { LeaveGuard } from '@/components/leave-guard'
import { useSaveNotice } from '@/components/save-notice'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { LetterStateBadge } from '@/components/ui/letter-state-badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { ApiError, errorMessage } from '@/lib/api'
import { sendWhenOnline } from '@/lib/offline-write'
import { today } from '@/lib/calendar'
import {
  categoryLabels,
  contractActions,
  contractListQuery,
  contractQuery,
  contractTitle,
  formatMoney,
} from '@/lib/contracts'
import { confirmedMissingDetail } from '@/lib/detail-query'
import { documentTypeLabel, formatDate, formatReceived } from '@/lib/documents'
import { fromPage } from '@/lib/return-path'

export function ContractPage() {
  const { t } = useTranslation('contracts')
  const client = useQueryClient()
  const { id: rawId } = useParams()
  const id = Number(rawId)
  const valid = Number.isSafeInteger(id) && id > 0
  const detail = contractQuery(client, id)
  const contract = useQuery({ ...detail, enabled: valid })
  const error =
    contract.error ?? confirmedMissingDetail(client, detail.queryKey)
  const missing = error instanceof ApiError && error.status === 404
  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-5 px-4 py-6">
      <Button
        variant="link"
        size="sm"
        className="justify-self-start px-0"
        asChild
      >
        <Link to="/vertraege">
          <ArrowLeftIcon aria-hidden="true" />
          {t('detail.back')}
        </Link>
      </Button>
      <FormError
        message={
          !valid ? t('detail.notFound') : error ? errorMessage(error) : null
        }
      />
      {contract.data && !missing ? (
        <ContractView key={contract.data.id} contract={contract.data} />
      ) : valid && !error ? (
        <p role="status">{t('detail.loading')}</p>
      ) : null}
    </main>
  )
}

function ContractView({ contract }: { contract: ContractDetail }) {
  const { t } = useTranslation('contracts')
  const [detailsDirty, setDetailsDirty] = useState(false)
  const [endedOnDirty, setEndedOnDirty] = useState(false)
  return (
    <>
      <LeaveGuard dirty={detailsDirty || endedOnDirty} />
      <div className="grid gap-1">
        <h1 className="text-2xl font-bold break-words">
          {contractTitle(contract)}
        </h1>
        <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <span className="break-words">{contract.provider.name}</span>
          <Badge variant="secondary">{categoryLabels[contract.category]}</Badge>
          {contract.endedOn && (
            <Badge>
              {t('detail.endedOn', { date: formatDate(contract.endedOn) })}
            </Badge>
          )}
        </p>
      </div>
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <div className="grid min-w-0 gap-5">
          <Card aria-label={t('detail.detailsLabel')}>
            <CardHeader>
              <CardTitle>{t('labels.details')}</CardTitle>
              {detailsDirty && <UnsavedNote />}
            </CardHeader>
            <CardContent>
              <ContractForm
                contract={contract}
                onDirtyChange={setDetailsDirty}
              />
            </CardContent>
          </Card>
          <LettersPanel contract={contract} />
        </div>
        <aside className="grid min-w-0 gap-5">
          <PaymentsPanel contract={contract} />
          <EndPanel contract={contract} onDirtyChange={setEndedOnDirty} />
          <MergePanel contract={contract} />
        </aside>
      </div>
    </>
  )
}

function UnsavedNote() {
  const { t } = useTranslation('contracts')
  return (
    <span className="rounded-md border border-yellow-800 bg-card px-2 py-1 text-sm text-yellow-900">
      <span aria-hidden="true">✎</span> {t('detail.unsaved')}
    </span>
  )
}

function letterDate(letter: { letterDate: string | null; receivedAt: string }) {
  return letter.letterDate
    ? formatDate(letter.letterDate)
    : formatReceived(letter.receivedAt)
}

function LettersPanel({ contract }: { contract: ContractDetail }) {
  const { t } = useTranslation('contracts')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const detaching = useRef(false)
  // "Zurück" on a letter, task or payment opened here leads back (#280).
  const back = fromPage({ contractId: contract.id })
  const detach = useMutation({
    networkMode: 'always',
    mutationFn: (documentId: number) =>
      sendWhenOnline(() =>
        contractActions.detach(client, documentId, contract.id),
      ),

    onSuccess: () => notify('ok', t('letters.detached')),
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: () => {
      detaching.current = false
    },
  })
  return (
    <Card aria-label={t('letters.label')}>
      <CardHeader>
        <CardTitle>{t('letters.title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        {contract.documents.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('letters.empty')}</p>
        ) : (
          <ul className="grid min-w-0 gap-2">
            {contract.documents.map((letter) => {
              const name =
                [
                  letter.docType ? documentTypeLabel(letter.docType) : null,
                  letter.senderName,
                ]
                  .filter(Boolean)
                  .join(', ') || t('letters.fallbackName')
              return (
                <li
                  key={letter.id}
                  className="flex min-w-0 items-start gap-2 border-b border-border pb-2 last:border-b-0 last:pb-0"
                >
                  <div className="grid min-w-0 flex-1 gap-0.5 text-sm">
                    <Link
                      to={`/ablage/${letter.id}`}
                      state={back}
                      className="font-medium break-words hover:underline"
                    >
                      {t('letters.datedName', {
                        date: letterDate(letter),
                        name,
                      })}
                    </Link>
                    {letter.summary && (
                      <span className="break-words text-muted-foreground">
                        {letter.summary}
                      </span>
                    )}
                    <LetterStateBadge
                      state={letter.letterState}
                      title={t('letters.datedName', {
                        date: String(letterDate(letter)),
                        name,
                      })}
                      paymentLinkState={back}
                      returnTo={back.returnTo}
                    />
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={detach.isPending}
                    busy={detach.isPending && detach.variables === letter.id}
                    busyLabel={t('letters.detaching')}
                    aria-label={t('letters.detachLabel', {
                      date: String(letterDate(letter)),
                    })}
                    onClick={() => {
                      if (detaching.current) return
                      detaching.current = true
                      detach.mutate(letter.id)
                    }}
                  >
                    {t('letters.detach')}
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
        <p className="text-sm text-muted-foreground">
          <Trans
            t={t}
            i18nKey="letters.assignHint"
            components={{
              archiveLink: (
                <Link to="/ablage" className="text-primary underline" />
              ),
            }}
          />
        </p>
      </CardContent>
    </Card>
  )
}

function PaymentsPanel({ contract }: { contract: ContractDetail }) {
  const { t } = useTranslation('contracts')
  return (
    <Card aria-label={t('payments.title')}>
      <CardHeader>
        <CardTitle>{t('payments.title')}</CardTitle>
      </CardHeader>
      <CardContent>
        {contract.openPayments.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('payments.empty')}</p>
        ) : (
          <ul className="grid min-w-0 gap-2 text-sm">
            {contract.openPayments.map((payment) => (
              <li key={payment.id} className="grid min-w-0 gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <strong>
                    {formatMoney(payment.amountCents, payment.currency)}
                  </strong>
                  {payment.dueDate && (
                    <span>
                      {t('payments.due', { date: formatDate(payment.dueDate) })}
                    </span>
                  )}
                  {payment.dunningLevel > 0 && (
                    <Badge variant="destructive">
                      {t('payments.reminder', { level: payment.dunningLevel })}
                    </Badge>
                  )}
                </span>
                <span className="break-words text-muted-foreground">
                  <Trans
                    t={t}
                    i18nKey="payments.links"
                    components={{
                      recipient: <>{payment.recipient}</>,
                      paymentLink: (
                        <Link
                          to={`/zu-erledigen/${payment.id}`}
                          className="text-primary underline"
                        />
                      ),
                      letterLink: (
                        <Link
                          to={`/ablage/${payment.documentId}`}
                          className="text-primary underline"
                        />
                      ),
                    }}
                  />
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

function EndPanel({
  contract,
  onDirtyChange,
}: {
  contract: ContractDetail
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation('contracts')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const id = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const [unreadable, setUnreadable] = useState(false)
  const defaultDay = today()
  const day = draft ?? defaultDay
  const dirty = !contract.endedOn && (unreadable || day !== defaultDay)
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])

  const changing = useRef(false)
  const change = useMutation({
    networkMode: 'always',
    mutationFn: (endedOn: string | null) =>
      sendWhenOnline(() =>
        contractActions.update(client, contract.id, { endedOn }),
      ),

    onSuccess: (detail) => {
      setDraft(null)
      setUnreadable(false)
      notify(
        'ok',
        detail.endedOn
          ? t('end.markedEnded', { date: formatDate(detail.endedOn) })
          : t('end.reopened'),
      )
    },
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: () => {
      changing.current = false
    },
  })
  function changeEnd(endedOn: string | null) {
    if (changing.current) return
    changing.current = true
    change.mutate(endedOn)
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (day && !unreadable) changeEnd(day)
  }
  return (
    <Card aria-label={t('end.label')}>
      <CardHeader>
        <CardTitle>{t('end.title')}</CardTitle>
        {dirty && <UnsavedNote />}
      </CardHeader>
      <CardContent className="grid gap-3">
        {contract.endedOn ? (
          <>
            <p className="text-sm">
              {t('end.endedHint', { date: formatDate(contract.endedOn) })}
            </p>
            <Button
              variant="outline"
              className="justify-self-start"
              busy={change.isPending}
              busyLabel={t('labels.saving')}
              onClick={() => changeEnd(null)}
            >
              {t('end.reopen')}
            </Button>
          </>
        ) : (
          <form
            className="flex min-w-0 flex-wrap items-end gap-2"
            onSubmit={submit}
          >
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${id}-ended`}>{t('end.date')}</Label>
              <DateField
                id={`${id}-ended`}
                value={day}
                required
                disabled={change.isPending}
                onChange={(value) =>
                  setDraft(value === defaultDay ? null : value)
                }
                onUnreadableChange={setUnreadable}
                showErrorWhileTyping
              />
            </div>
            <Button
              type="submit"
              variant="outline"
              disabled={unreadable}
              busy={change.isPending}
              busyLabel={t('labels.saving')}
            >
              {t('end.markEnded')}
            </Button>
          </form>
        )}
        <p className="text-sm text-muted-foreground">{t('end.hint')}</p>
      </CardContent>
    </Card>
  )
}

function MergePanel({ contract }: { contract: ContractDetail }) {
  const { t } = useTranslation('contracts')
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  return (
    <Card aria-label={t('merge.label')}>
      <CardHeader>
        <CardTitle>{t('merge.title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        <p className="text-sm text-muted-foreground">{t('merge.hint')}</p>
        <Button
          variant="outline"
          className="justify-self-start"
          onClick={() => setOpen(true)}
        >
          {t('merge.open')}
        </Button>
        <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
          <DialogContent closeDisabled={saving}>
            {open && (
              <MergeForm
                contract={contract}
                onDone={() => setOpen(false)}
                onSavingChange={setSaving}
              />
            )}
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  )
}

function MergeForm({
  contract,
  onDone,
  onSavingChange,
}: {
  contract: ContractDetail
  onDone: () => void
  onSavingChange: (saving: boolean) => void
}) {
  const { t } = useTranslation('contracts')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const list = useQuery(contractListQuery(client))
  const id = useId()
  const [sourceId, setSourceId] = useState('')
  // Contracts of the same provider are the likely duplicates; they come first.
  const others = (list.data ?? [])
    .filter(({ id: otherId }) => otherId !== contract.id)
    .sort(
      (first, second) =>
        Number(second.provider.id === contract.provider.id) -
        Number(first.provider.id === contract.provider.id),
    )
  const source = others.find(({ id: otherId }) => String(otherId) === sourceId)
  const merging = useRef(false)
  const merge = useMutation({
    networkMode: 'always',
    mutationFn: (source: { id: number; title: string }) =>
      sendWhenOnline(() =>
        contractActions.merge(client, contract.id, source.id),
      ),

    onSuccess: (_, source) => {
      notify('ok', t('merge.merged', { title: source.title }))
      onDone()
    },
    onSettled: () => {
      merging.current = false
      onSavingChange(false)
    },
  })
  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!source || merging.current) return
        merging.current = true
        onSavingChange(true)
        merge.mutate({ id: source.id, title: contractTitle(source) })
      }}
    >
      <DialogTitle>{t('merge.dialogTitle')}</DialogTitle>
      <DialogDescription>
        {t('merge.dialogHint', { title: contractTitle(contract) })}
      </DialogDescription>
      <DialogHelp topic="contractMerge" />
      <div className="grid gap-2">
        <Label htmlFor={`${id}-source`}>{t('merge.duplicate')}</Label>
        <NativeSelect
          id={`${id}-source`}
          value={sourceId}
          disabled={!list.data || merge.isPending}
          required
          onChange={(event) => setSourceId(event.target.value)}
        >
          <option value="">{t('labels.choose')}</option>
          {others.map((other) => (
            <option key={other.id} value={other.id}>
              {contractTitle(other)} – {other.provider.name}
              {other.contractNumber ? ` (${other.contractNumber})` : ''}
            </option>
          ))}
        </NativeSelect>
      </div>
      {source && (
        <p className="text-sm">
          {t('merge.letterCount', { count: source.documentCount })}
        </p>
      )}
      <FormError message={list.isError ? errorMessage(list.error) : null} />
      <FormError message={merge.isError ? errorMessage(merge.error) : null} />
      <Button
        type="submit"
        disabled={!source}
        busy={merge.isPending}
        busyLabel={t('merge.merging')}
      >
        {t('merge.label')}
      </Button>
    </form>
  )
}
