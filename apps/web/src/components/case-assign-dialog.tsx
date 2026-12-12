import { formatLocale } from '@/lib/i18n'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import type { CaseAssignment, CaseChoice } from '@postfuchs/shared'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type MutationKey,
} from '@tanstack/react-query'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AssignmentMoreResults } from '@/components/assignment-more-results'
import { FormError } from '@/components/auth-form'
import { DialogHelp } from '@/components/dialog-help'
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
import { LetterStateBadge } from '@/components/ui/letter-state-badge'
import { errorMessage } from '@/lib/api'
import {
  caseChoicesQuery,
  documentActions,
  documentTypeLabel,
  formatDate,
  formatReceived,
} from '@/lib/documents'
import { newCaseRequestId } from '@/lib/letter-assignments'
import { sendWhenOnline } from '@/lib/offline-write'

export type CaseAssignTarget = {
  documentId: number
  description: string
  currentCaseId: number | null
  sender: CaseChoice['sender']
  allowRemove: boolean
}

const resultLimit = 6
const radioClass = 'mt-0.5 size-4 shrink-0 accent-primary'

function CaseGroup({
  heading,
  cases,
  selected,
  onSelect,
}: {
  heading: string
  cases: { item: CaseChoice; lastLetterText: string; searchText: string }[]
  selected: number | 'new' | 'remove' | null
  onSelect: (id: number) => void
}) {
  const { t } = useTranslation('letter')

  const headingId = useId()
  if (cases.length === 0) return null
  const chosen = cases.find(({ item }) => item.id === selected)
  const others = cases.filter(({ item }) => item.id !== selected)
  const visible = others.slice(0, resultLimit)
  if (chosen) visible.unshift(chosen)

  return (
    <section aria-labelledby={headingId} className="grid gap-2">
      <h3 id={headingId} className="text-sm font-semibold">
        {heading}
      </h3>
      {visible.map(({ item, lastLetterText }) => (
        <label
          key={item.id}
          className="flex min-w-0 items-start gap-2 rounded-md border border-border p-3 text-sm"
        >
          <input
            type="radio"
            name="case"
            className={radioClass}
            checked={item.id === selected}
            onChange={() => onSelect(item.id)}
          />
          <span className="grid min-w-0 gap-1">
            <span className="font-semibold">{item.title}</span>{' '}
            {item.sender && (
              <span className="text-muted-foreground">{item.sender.name} </span>
            )}
            {item.lastLetter && (
              <span className="text-muted-foreground">
                {t('caseAssignment.latestLetter', {
                  letter: lastLetterText,
                })}{' '}
              </span>
            )}
            {item.status === 'erledigt' && (
              <span className="text-muted-foreground">
                {t('caseAssignment.done')}
              </span>
            )}
            <LetterStateBadge state={item.state} link={false} showDoneDate />
          </span>
        </label>
      ))}
      <AssignmentMoreResults count={Math.max(0, others.length - resultLimit)} />
    </section>
  )
}

export function CaseAssignDialog({
  target,
  mutationKey,
  onClose,
  onAssigned,
}: {
  target: CaseAssignTarget | null
  /** Lets a page see the running assignment, e.g. as part of its write lock. */
  mutationKey?: MutationKey
  onClose: () => void
  onAssigned: (message: string) => void
}) {
  return (
    target && (
      <OpenCaseAssignDialog
        key={target.documentId}
        target={target}
        mutationKey={mutationKey}
        onClose={onClose}
        onAssigned={onAssigned}
      />
    )
  )
}

function OpenCaseAssignDialog({
  target,
  mutationKey,
  onClose,
  onAssigned,
}: {
  target: CaseAssignTarget
  mutationKey?: MutationKey
  onClose: () => void
  onAssigned: (message: string) => void
}) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const choices = useQuery(caseChoicesQuery(client))
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<number | 'new' | 'remove' | null>(
    target.currentCaseId,
  )
  const [newTitle, setNewTitle] = useState('')
  const requestId = useRef<string | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const submitting = useRef(false)
  const id = useId()
  const editingTitle = selected === 'new'
  useEffect(() => {
    if (editingTitle) titleInput.current?.focus()
  }, [editingTitle])

  const assign = useMutation({
    mutationKey,
    networkMode: 'always',
    mutationFn: async ({
      assignment,
      message,
    }: {
      assignment: CaseAssignment
      message: () => string
    }) => {
      await sendWhenOnline(() =>
        documentActions.assignCase(client, target.documentId, assignment),
      )
      return message()
    },
    onSuccess: (message) => {
      onClose()
      onAssigned(message)
    },
    onSettled: () => {
      submitting.current = false
    },
  })

  const locale = formatLocale()
  const cases = useMemo(
    () =>
      (choices.data?.cases ?? []).map((item) => {
        const letter = item.lastLetter
        const date =
          letter &&
          (letter.letterDate
            ? formatDate(letter.letterDate)
            : formatReceived(letter.receivedAt))
        const type = letter?.docType && documentTypeLabel(letter.docType)
        return {
          item,
          lastLetterText: [date, type].filter(Boolean).join(' · '),
          searchText: [item.title, item.sender?.name, date, type]
            .join(' ')
            .toLocaleLowerCase(locale),
        }
      }),
    [choices.data, locale],
  )
  const chosen = cases.find(({ item }) => item.id === selected)?.item
  const words = search
    .trim()
    .toLocaleLowerCase(locale)
    .split(/\s+/u)
    .filter(Boolean)
  const matches = cases.filter(
    ({ item, searchText }) =>
      item.id === selected || words.every((word) => searchText.includes(word)),
  )
  const hasOtherMatches = matches.some(({ item }) => item.id !== selected)
  const { sender, currentCaseId } = target
  const groups = sender
    ? [
        {
          heading: t('caseAssignment.senderCases', { name: sender.name }),
          cases: matches.filter(({ item }) => item.sender?.id === sender.id),
        },
        {
          heading: t('caseAssignment.otherSenders'),
          cases: matches.filter(({ item }) => item.sender?.id !== sender.id),
        },
      ]
    : [{ heading: t('caseAssignment.allCases'), cases: matches }]

  const title = editingTitle ? newTitle.trim() : chosen?.title
  const canRemove = target.allowRemove && currentCaseId !== null
  const canSubmit = editingTitle
    ? Boolean(title)
    : selected === 'remove'
      ? canRemove
      : Boolean(chosen)
  let effect = t('caseAssignment.chooseCase')
  if (chosen || title) {
    effect = t('caseAssignment.existingDescription', { title })
  } else if (editingTitle) {
    effect = t('caseAssignment.newDescription')
  } else if (selected === 'remove') {
    effect = t('caseAssignment.unassignDescription')
  }

  function submit() {
    if (!canSubmit || assign.isPending || submitting.current) return
    submitting.current = true
    if (editingTitle) {
      const title = newTitle.trim()
      assign.mutate({
        assignment: {
          title,
          requestId: (requestId.current ??= newCaseRequestId()),
        },
        message: () => i18n.t('letter:caseAssignment.created', { title }),
      })
    } else if (chosen) {
      assign.mutate({
        assignment: { caseId: chosen.id },
        message: () =>
          i18n.t('letter:caseAssignment.assigned', {
            title: chosen.title,
          }),
      })
    } else {
      assign.mutate({
        assignment: { caseId: null },
        message: () => i18n.t('letter:caseAssignment.removed'),
      })
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !assign.isPending && !submitting.current) onClose()
      }}
    >
      <DialogContent
        className="min-w-0 max-w-lg wrap-anywhere"
        closeDisabled={assign.isPending}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (document.activeElement instanceof HTMLElement)
            returnFocus.current = document.activeElement
          searchInput.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus.current?.focus()
        }}
        onEscapeKeyDown={(event) => {
          if (assign.isPending || submitting.current) event.preventDefault()
        }}
        onInteractOutside={(event) => {
          if (assign.isPending || submitting.current) event.preventDefault()
        }}
      >
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <div className="grid gap-1">
            <DialogTitle>{t('caseAssignment.title')}</DialogTitle>
            <DialogDescription>{target.description}</DialogDescription>
          </div>
          <DialogHelp topic="caseAssign" />
          <fieldset disabled={assign.isPending} className="grid min-w-0 gap-4">
            <div className="grid gap-2">
              <Label htmlFor={`${id}-search`}>
                {t('caseAssignment.search')}
              </Label>
              <Input
                ref={searchInput}
                id={`${id}-search`}
                type="search"
                placeholder={t('caseAssignment.placeholder')}
                autoComplete="off"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.preventDefault()
                }}
              />
            </div>
            {choices.isPending && (
              <p role="status" className="text-sm text-muted-foreground">
                {t('caseAssignment.loading')}
              </p>
            )}
            <FormError
              message={choices.isError ? errorMessage(choices.error) : null}
            />
            {choices.isSuccess && !hasOtherMatches && (
              <p role="status" className="text-sm text-muted-foreground">
                {t('caseAssignment.empty')}
              </p>
            )}
            {groups.map((group) => (
              <CaseGroup
                key={group.heading}
                {...group}
                selected={selected}
                onSelect={setSelected}
              />
            ))}
            <label className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name="case"
                className={radioClass}
                checked={editingTitle}
                onChange={() => setSelected('new')}
              />
              {t('caseAssignment.create')}
            </label>
            {editingTitle && (
              <div className="grid gap-2">
                <Label htmlFor={`${id}-title`}>
                  {t('caseAssignment.name')}
                </Label>
                <Input
                  ref={titleInput}
                  id={`${id}-title`}
                  value={newTitle}
                  onChange={(event) => {
                    const title = event.target.value
                    if (newTitle.trim() !== title.trim())
                      requestId.current = null
                    setNewTitle(title)
                  }}
                  maxLength={200}
                  required
                />
              </div>
            )}
            {canRemove && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="case"
                  className={radioClass}
                  checked={selected === 'remove'}
                  onChange={() => setSelected('remove')}
                />
                {t('caseAssignment.unassign')}
              </label>
            )}
          </fieldset>
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {effect}
          </p>
          <FormError
            message={assign.isError ? errorMessage(assign.error) : null}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                disabled={assign.isPending}
              >
                {t('common:actions.cancel')}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={!canSubmit || assign.isPending}
              aria-busy={assign.isPending || undefined}
            >
              {assign.isPending
                ? t('caseAssignment.assigning')
                : t('caseAssignment.submit')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
