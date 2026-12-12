import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type MutationKey,
} from '@tanstack/react-query'
import { useId, useRef, useState, type SubmitEvent } from 'react'
import { FormError } from '@/components/auth-form'
import { SenderPicker } from '@/components/sender-picker'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { errorMessage } from '@/lib/api'
import {
  contractActions,
  contractListQuery,
  contractTitle,
} from '@/lib/contracts'
import { documentActions, filterOptionsQuery } from '@/lib/documents'
import { senderActions, type SenderChoice } from '@/lib/senders'
import { sendWhenOnline } from '@/lib/offline-write'

export type AssignTarget = {
  kind: 'tag' | 'contract' | 'sender'
  documentId: number
  title: string
}

/**
 * The keyboard and phone way to do what drag-and-drop does: assign a
 * letter to a tag, a contract or a sender.
 */
export function AssignDialog({
  target,
  mutationKey,
  onClose,
  onAssigned,
}: {
  target: AssignTarget | null
  /** Lets a page see the running assignment, e.g. as part of its write lock. */
  mutationKey?: MutationKey
  onClose: () => void
  onAssigned: (message: string) => void
}) {
  const { t } = useTranslation(['letter', 'common'])

  const [saving, setSaving] = useState(false)

  function done(message: string) {
    onAssigned(message)
    onClose()
  }

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => !open && !saving && onClose()}
    >
      <DialogContent className="min-w-0 wrap-anywhere" closeDisabled={saving}>
        {target?.kind === 'sender' ? (
          <AssignSenderForm
            key={target.documentId}
            target={target}
            mutationKey={mutationKey}
            onSavingChange={setSaving}
            onDone={done}
          />
        ) : (
          target && (
            <AssignForm
              key={`${target.kind}-${target.documentId}`}
              target={target}
              mutationKey={mutationKey}
              onSavingChange={setSaving}
              onDone={done}
            />
          )
        )}
        <DialogClose asChild>
          <Button
            variant="outline"
            className="justify-self-start"
            disabled={saving}
          >
            {t('common:actions.cancel')}
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  )
}

function AssignSenderForm({
  target,
  mutationKey,
  onSavingChange,
  onDone,
}: {
  target: AssignTarget
  mutationKey?: MutationKey
  onSavingChange: (saving: boolean) => void
  onDone: (message: string) => void
}) {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const [choice, setChoice] = useState<SenderChoice | null>(null)
  const submitting = useRef(false)
  const assign = useMutation({
    mutationKey,
    networkMode: 'always',
    mutationFn: async (sender: SenderChoice) => {
      await sendWhenOnline(() =>
        senderActions.assign(client, target.documentId, sender.id),
      )
      return i18n.t('letter:assign.senderAssigned', { name: sender.name })
    },
    onSuccess: onDone,
    onSettled: () => {
      submitting.current = false
      onSavingChange(false)
    },
  })

  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!choice || submitting.current || assign.isPending) return
        submitting.current = true
        onSavingChange(true)
        assign.mutate(choice)
      }}
    >
      <DialogTitle>{t('assign.assignSender')}</DialogTitle>
      <DialogDescription>{target.title}</DialogDescription>
      <fieldset className="min-w-0" disabled={assign.isPending}>
        <SenderPicker value={choice} onChange={setChoice} />
      </fieldset>
      <FormError message={assign.isError ? errorMessage(assign.error) : null} />
      <Button
        type="submit"
        disabled={!choice}
        busy={assign.isPending}
        busyLabel={t('assign.assigning')}
      >
        {t('assign.submit')}
      </Button>
    </form>
  )
}

function AssignForm({
  target,
  mutationKey,
  onSavingChange,
  onDone,
}: {
  target: AssignTarget
  mutationKey?: MutationKey
  onSavingChange: (saving: boolean) => void
  onDone: (message: string) => void
}) {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const options = useQuery(filterOptionsQuery(client))
  const contracts = useQuery({
    ...contractListQuery(client),
    enabled: target.kind === 'contract',
  })
  const [contractChoice, setContractChoice] = useState('')
  const [tag, setTag] = useState('')
  const id = useId()

  const submitting = useRef(false)
  const assign = useMutation({
    mutationKey,
    networkMode: 'always',
    mutationFn: async () => {
      if (target.kind === 'contract') {
        const contractId = Number(contractChoice)
        await sendWhenOnline(() =>
          contractActions.assign(client, target.documentId, contractId),
        )
        const chosen = contracts.data?.find(({ id }) => id === contractId)
        return i18n.t('letter:assign.contractAssigned', {
          contract: chosen ? contractTitle(chosen) : '',
        })
      }
      await sendWhenOnline(() =>
        documentActions.addTag(client, target.documentId, tag.trim()),
      )
      return i18n.t('letter:assign.tagAssigned', { tag: tag.trim() })
    },
    onSuccess: onDone,
    onSettled: () => {
      submitting.current = false
      onSavingChange(false)
    },
  })

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || assign.isPending) return
    submitting.current = true
    onSavingChange(true)
    assign.mutate()
  }

  const running = (contracts.data ?? []).filter(
    ({ endedOn }) => endedOn === null,
  )
  const ended = (contracts.data ?? []).filter(({ endedOn }) => endedOn !== null)
  return (
    <form className="grid min-w-0 gap-4" onSubmit={submit}>
      <DialogTitle>
        {target.kind === 'contract'
          ? t('assign.assignContract')
          : t('assign.assignTag')}
      </DialogTitle>
      <DialogDescription>{target.title}</DialogDescription>
      {target.kind === 'contract' ? (
        <div className="grid gap-2">
          <Label htmlFor={`${id}-contract`}>{t('assign.contract')}</Label>
          <NativeSelect
            id={`${id}-contract`}
            value={contractChoice}
            required
            onChange={(event) => setContractChoice(event.target.value)}
          >
            <option value="">{t('assign.choose')}</option>
            {[...running, ...ended].map((item) => (
              <option key={item.id} value={item.id}>
                {contractTitle(item)} – {item.provider.name}
                {item.endedOn ? t('assign.ended') : ''}
              </option>
            ))}
          </NativeSelect>
          {contracts.isPending && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('assign.loadingContracts')}
            </p>
          )}
          <FormError
            message={contracts.isError ? errorMessage(contracts.error) : null}
          />
          {contracts.data?.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {t('assign.noContracts')}
            </p>
          )}
        </div>
      ) : (
        <div className="grid gap-2">
          <Label htmlFor={`${id}-tag`}>{t('assign.tag')}</Label>
          <Input
            id={`${id}-tag`}
            list={`${id}-tags`}
            value={tag}
            onChange={(event) => setTag(event.target.value)}
            maxLength={100}
            required
            autoComplete="off"
          />
          <datalist id={`${id}-tags`}>
            {options.data?.tags.map(({ id: tagId, name }) => (
              <option key={tagId} value={name} />
            ))}
          </datalist>
        </div>
      )}
      <FormError message={assign.isError ? errorMessage(assign.error) : null} />
      <Button
        type="submit"
        busy={assign.isPending}
        busyLabel={t('assign.assigning')}
      >
        {t('assign.submit')}
      </Button>
    </form>
  )
}
