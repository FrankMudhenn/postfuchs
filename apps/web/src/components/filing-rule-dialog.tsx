import {
  documentTypes,
  type FilingRule,
  type FilingRuleCondition,
  type FilingRulePreviewInput,
  type Folder,
  type FolderPreview,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FormError } from '@/components/auth-form'
import { DialogHelp } from '@/components/dialog-help'
import { SenderPicker } from '@/components/sender-picker'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { errorMessage } from '@/lib/api'
import { contractListQuery, contractTitle } from '@/lib/contracts'
import {
  previewRuleChange,
  saveRuleChange,
  type RuleChange,
} from '@/lib/filing-rules'
import { documentTypeLabel } from '@/lib/documents'
import { filingRuleLabel } from '@/lib/folders'
import { formatLocale } from '@/lib/i18n'
import { sendWhenOnline } from '@/lib/offline-write'

export type RuleAction =
  { kind: 'create' } | { kind: 'edit' | 'toggle' | 'delete'; rule: FilingRule }

const conditionKinds = ['senderId', 'contractId', 'docType'] as const
type ConditionKind = (typeof conditionKinds)[number]

/**
 * The sender or contract name of a rule; an answer without kind and value
 * (an older server) still has it after the German prefix of its label.
 */
function ruleValue(
  rule: FilingRule,
  kind: 'sender' | 'contract',
  prefix: RegExp,
) {
  return rule.kind === kind && rule.value !== null
    ? rule.value
    : rule.label.replace(prefix, '')
}

export function FilingRuleDialog({
  action,
  folders,
  onClose,
  onCloseAutoFocus,
  onSaved,
}: {
  action: RuleAction
  folders: Folder[]
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
  onSaved: (message: string, undo: RuleChange) => void
}) {
  const { t } = useTranslation(['filing', 'common'])
  const client = useQueryClient()
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [change, setChange] = useState<FilingRulePreviewInput | null>(() => {
    if (action.kind === 'delete') return { delete: { id: action.rule.id } }
    if (action.kind === 'toggle')
      return { update: { id: action.rule.id, enabled: !action.rule.enabled } }
    return null
  })
  const editing = action.kind === 'edit' || action.kind === 'create'
  const rule = 'rule' in action ? action.rule : undefined
  const buttonText =
    action.kind === 'delete'
      ? t('common:actions.delete')
      : action.kind === 'toggle'
        ? action.rule.enabled
          ? t('ruleDialog.disable')
          : t('ruleDialog.enable')
        : t('common:actions.save')
  const title =
    action.kind === 'edit'
      ? t('ruleDialog.edit')
      : action.kind === 'create'
        ? t('rules.new')
        : action.kind === 'delete'
          ? t('ruleDialog.deleteQuestion')
          : action.rule.enabled
            ? t('ruleDialog.disableQuestion')
            : t('ruleDialog.enableQuestion')

  const preview = useQuery({
    queryKey: ['filing-rule-preview', id, change],
    queryFn: ({ signal }) =>
      sendWhenOnline(() => previewRuleChange(client, change!, signal)),
    enabled: change !== null,
    retry: false,
    networkMode: 'always',
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const saving = useRef(false)
  const save = useMutation({
    networkMode: 'always',
    mutationFn: (reviewed: FilingRulePreviewInput) =>
      sendWhenOnline(() => saveRuleChange(client, reviewed)),
    onSuccess: (createdId) => {
      if (createdId !== null) {
        onSaved(t('ruleDialog.created'), { delete: { id: createdId } })
        return
      }
      if (!rule) return
      const target = { condition: rule.condition, folderId: rule.folder.id }
      if (action.kind === 'delete') {
        onSaved(t('ruleDialog.deleted'), {
          create: { ...target, enabled: rule.enabled },
        })
      } else if (action.kind === 'toggle') {
        onSaved(
          rule.enabled ? t('ruleDialog.disabled') : t('ruleDialog.enabled'),
          {
            update: { id: rule.id, enabled: rule.enabled },
          },
        )
      } else {
        onSaved(t('ruleDialog.changed'), { update: { id: rule.id, ...target } })
      }
    },
    onSettled: () => {
      saving.current = false
    },
  })
  useEffect(() => {
    if (change && editing) heading.current?.focus()
  }, [change, editing])

  const targetName =
    change && 'create' in change
      ? folders.find((folder) => folder.id === change.create.folderId)?.name
      : action.kind === 'toggle' && !action.rule.enabled
        ? action.rule.folder.name
        : undefined

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending && !saving.current) onClose()
      }}
    >
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        closeDisabled={save.isPending}
      >
        <div className="grid gap-2">
          <DialogTitle ref={heading} tabIndex={-1}>
            {title}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {editing
              ? change
                ? t('ruleDialog.review')
                : t('ruleDialog.description')
              : rule && `${filingRuleLabel(rule)} → ${rule.folder.name}`}
          </DialogDescription>
        </div>
        <DialogHelp topic="filingRule" />
        {editing && (
          <RuleForm
            rule={rule}
            folders={folders}
            hidden={change !== null}
            onContinue={(input) =>
              setChange(
                rule
                  ? { update: { id: rule.id, ...input } }
                  : { create: input },
              )
            }
          />
        )}
        {change && (
          <>
            <div role="status" className="text-sm">
              {preview.isPending && t('common:actions.previewLoading')}
              {preview.data && (
                <PreviewText counts={preview.data} targetName={targetName} />
              )}
            </div>
            <FormError
              message={
                preview.isError
                  ? errorMessage(preview.error)
                  : save.isError
                    ? errorMessage(save.error)
                    : null
              }
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={save.isPending}
                onClick={() => {
                  if (editing) {
                    save.reset()
                    setChange(null)
                  } else onClose()
                }}
              >
                {editing
                  ? t('common:actions.back')
                  : t('common:actions.cancel')}
              </Button>
              <Button
                variant={action.kind === 'delete' ? 'destructive' : 'default'}
                disabled={!preview.isSuccess || preview.isFetching}
                busy={save.isPending}
                busyLabel={
                  action.kind === 'delete'
                    ? t('common:actions.deleting')
                    : t('common:saveNotice.saving')
                }
                onClick={() => {
                  if (saving.current) return
                  saving.current = true
                  save.mutate(change)
                }}
              >
                {buttonText}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function RuleForm({
  rule,
  folders,
  hidden,
  onContinue,
}: {
  rule?: FilingRule
  folders: Folder[]
  hidden: boolean
  onContinue: (input: {
    condition: FilingRuleCondition
    folderId: number
  }) => void
}) {
  const { t } = useTranslation(['filing', 'letter'])
  const id = useId()
  const next = useRef<HTMLButtonElement>(null)
  const wasHidden = useRef(false)
  const [kind, setKind] = useState<ConditionKind>(() => {
    if (!rule || 'senderId' in rule.condition) return 'senderId'
    if ('contractId' in rule.condition) return 'contractId'
    return 'docType'
  })
  const [condition, setCondition] = useState<FilingRuleCondition | null>(
    rule?.condition ?? null,
  )
  const [senderName, setSenderName] = useState(
    rule ? ruleValue(rule, 'sender', /^Absender: /u) : '',
  )
  const [folderId, setFolderId] = useState(
    rule?.folder.id ?? (folders.length === 1 ? folders[0]!.id : 0),
  )
  const client = useQueryClient()
  const contracts = useQuery({
    ...contractListQuery(client),
    enabled: kind === 'contractId',
  })
  const contractId =
    condition && 'contractId' in condition ? condition.contractId : null

  useEffect(() => {
    if (!hidden && wasHidden.current) next.current?.focus()
    wasHidden.current = hidden
  }, [hidden])

  return (
    <form
      hidden={hidden}
      onSubmit={(event) => {
        event.preventDefault()
        if (!hidden && condition && folderId)
          onContinue({ condition, folderId })
      }}
    >
      <div className="grid gap-4">
        <fieldset className="flex flex-wrap gap-x-4">
          <legend className="mb-1 text-sm font-medium">
            {t('ruleDialog.whichLetters')}
          </legend>
          {conditionKinds.map((value) => (
            <label
              key={value}
              className="flex min-h-8 items-center gap-2 text-sm"
            >
              <input
                type="radio"
                name={`${id}-condition`}
                value={value}
                checked={kind === value}
                onChange={() => {
                  setKind(value)
                  setCondition(null)
                }}
              />
              {t(`ruleDialog.condition.${value}`)}
            </label>
          ))}
        </fieldset>
        {kind === 'senderId' && (
          <SenderPicker
            value={
              condition && 'senderId' in condition
                ? { id: condition.senderId, name: senderName }
                : null
            }
            onChange={(sender) => {
              setCondition(sender ? { senderId: sender.id } : null)
              setSenderName(sender?.name ?? '')
            }}
          />
        )}
        {kind === 'contractId' && (
          <div className="grid gap-2">
            <Label htmlFor={`${id}-contract`}>
              {t('letter:assign.contract')}
            </Label>
            <NativeSelect
              id={`${id}-contract`}
              required
              value={contractId ?? ''}
              onChange={(event) =>
                setCondition(
                  event.target.value
                    ? { contractId: Number(event.target.value) }
                    : null,
                )
              }
            >
              <option value="">{t('letter:assign.choose')}</option>
              {contractId !== null &&
                !contracts.data?.some(({ id }) => id === contractId) && (
                  <option value={contractId}>
                    {rule && ruleValue(rule, 'contract', /^Vertrag: /u)}
                  </option>
                )}
              {contracts.data?.map((contract) => (
                <option key={contract.id} value={contract.id}>
                  {contractTitle(contract)} – {contract.provider.name}
                  {contract.contractNumber && ` · ${contract.contractNumber}`}
                  {contract.endedOn && t('letter:assign.ended')}
                </option>
              ))}
            </NativeSelect>
            {contracts.isPending && (
              <p role="status">{t('letter:assign.loadingContracts')}</p>
            )}
            <FormError
              message={contracts.isError ? errorMessage(contracts.error) : null}
            />
          </div>
        )}
        {kind === 'docType' && (
          <div className="grid gap-2">
            <Label htmlFor={`${id}-type`}>
              {t('ruleDialog.condition.docType')}
            </Label>
            <NativeSelect
              id={`${id}-type`}
              required
              value={
                condition && 'docType' in condition ? condition.docType : ''
              }
              onChange={(event) => {
                const docType = documentTypes.find(
                  (type) => type === event.target.value,
                )
                setCondition(docType ? { docType } : null)
              }}
            >
              <option value="">{t('letter:assign.choose')}</option>
              {documentTypes.map((type) => (
                <option key={type} value={type}>
                  {documentTypeLabel(type)}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
        <div className="grid gap-2">
          <Label htmlFor={`${id}-folder`}>{t('letter:folders.title')}</Label>
          <NativeSelect
            id={`${id}-folder`}
            required
            value={folderId || ''}
            onChange={(event) => setFolderId(Number(event.target.value))}
          >
            <option value="">{t('letter:assign.choose')}</option>
            {folders.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button
          ref={next}
          type="submit"
          className="justify-self-end"
          disabled={!condition || !folderId}
        >
          {t('ruleDialog.preview')}
        </Button>
      </div>
    </form>
  )
}

function PreviewText({
  counts: { letters, newlyFiled, nowUnfiled },
  targetName,
}: {
  counts: FolderPreview
  targetName?: string
}) {
  const { t } = useTranslation('filing')
  if (letters === 0) return <p>{t('rulePreview.unchanged')}</p>
  const moved = letters - newlyFiled - nowUnfiled
  return (
    <>
      {newlyFiled > 0 && (
        <p>
          {targetName
            ? t('rulePreview.intoFolder', {
                count: newlyFiled,
                targetName,
                locale: formatLocale(),
              })
            : t('rulePreview.nowFiled', {
                count: newlyFiled,
                locale: formatLocale(),
              })}
        </p>
      )}
      {nowUnfiled > 0 && (
        <p>
          {t('rulePreview.nowUnfiled', {
            count: nowUnfiled,
            locale: formatLocale(),
          })}
        </p>
      )}
      {moved > 0 && (
        <p>
          {t('rulePreview.moved', { count: moved, locale: formatLocale() })}
        </p>
      )}
    </>
  )
}
