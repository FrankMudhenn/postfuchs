import { formatLocale } from '@/lib/i18n'
import { useTranslation } from 'react-i18next'
import {
  maxFoldersPerFiling,
  tagAssignmentSchema,
  type DocumentListItem,
  type FolderRef,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AssignmentMoreResults } from '@/components/assignment-more-results'
import { FormError } from '@/components/auth-form'
import { DialogHelp } from '@/components/dialog-help'
import {
  FolderLabel,
  type FilingFeedback,
} from '@/components/file-letter-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { errorMessage } from '@/lib/api'
import {
  contractListQuery,
  contractTitle,
  matchesSearch,
} from '@/lib/contracts'
import { documentQuery, filterOptionsQuery, letterTitle } from '@/lib/documents'
import { shelfQuery } from '@/lib/folders'
import {
  assignmentMessage,
  hasFolder,
  hasTag,
  newCaseRequestId,
  saveLetterAssignments,
  type AssignmentDraft,
  type AssignmentReport,
  type AssignmentSnapshot,
  type NamedChoice,
  type TagChoice,
} from '@/lib/letter-assignments'
import { useSenderList } from '@/lib/senders'

export type LetterAssignmentTarget = {
  trigger: HTMLButtonElement
} & ({ letter: DocumentListItem } | { letters: DocumentListItem[] })

type ContractChoice = NamedChoice & { provider: string }

const resultLimit = 6
const choiceClass =
  'flex min-h-8 min-w-0 items-center gap-2 text-sm wrap-anywhere'
const inputClass = 'size-4 shrink-0 accent-primary'

function choices<T>(
  edited: T[],
  candidates: T[],
  key: (item: T) => string | number,
  matches: (item: T) => boolean,
  limit = resultLimit,
  assigned: T[] = [],
) {
  const matching = candidates.filter(matches)
  const matchingKeys = new Set<string | number>()
  const keptKeys = new Set([...assigned, ...edited].map(key))
  const result: T[] = []
  let uneditedCount = 0
  let more = 0
  for (const item of matching) {
    const id = key(item)
    if (matchingKeys.has(id)) continue
    matchingKeys.add(id)
    if (!keptKeys.has(id)) {
      if (uneditedCount === limit) {
        more += 1
        continue
      }
      uneditedCount += 1
    }
    result.push(item)
  }
  return {
    items: result.concat(edited.filter((item) => !matchingKeys.has(key(item)))),
    more,
  }
}

function ChoiceSection({
  title,
  hits,
  error,
  loading,
  children,
}: {
  title: string
  hits: number
  error?: Error | null
  loading?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('letter')

  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-sm font-semibold">{title}</legend>
      {children}
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('assignment.loading')}
        </p>
      )}
      {!loading && !error && hits === 0 && (
        <p className="text-sm text-muted-foreground">
          {t('assignment.noMatch')}
        </p>
      )}
      <FormError message={error ? errorMessage(error) : null} />
    </fieldset>
  )
}

function MultiChoice({
  count,
  total,
  checked,
  disabled,
  onChange,
  children,
}: {
  count: number
  total: number
  checked: boolean | undefined
  disabled?: boolean
  onChange: (checked: boolean) => void
  children: ReactNode
}) {
  const mixed = checked === undefined && count > 0 && count < total
  return (
    <label className={choiceClass}>
      <input
        type="checkbox"
        className={inputClass}
        checked={checked ?? count === total}
        aria-checked={mixed ? 'mixed' : undefined}
        ref={(input) => {
          if (input) input.indeterminate = mixed
        }}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {children}
    </label>
  )
}

function RadioChoice({
  name,
  checked,
  onChange,
  children,
}: {
  name: string
  checked: boolean
  onChange: () => void
  children: ReactNode
}) {
  return (
    <label className={choiceClass}>
      <input
        type="radio"
        name={name}
        checked={checked}
        className={inputClass}
        onChange={onChange}
      />
      {children}
    </label>
  )
}

export function LetterAssignmentDialog({
  target,
  basketIds,
  blockedReason,
  onClose,
  onSaved,
  restoreFocus,
}: {
  target: LetterAssignmentTarget
  /**
   * For letters from the basket: the letters it holds now. Saving takes those
   * at the click, not the ones at opening (#291).
   */
  basketIds?: readonly number[]
  /** Why saving is not possible right now, e.g. while the basket loads. */
  blockedReason?: string
  onClose: () => void
  onSaved: (feedback: FilingFeedback, savedIds: number[]) => void
  restoreFocus: (trigger: HTMLButtonElement) => void
}) {
  const { t } = useTranslation(['letter', 'common'])

  const client = useQueryClient()
  const bulk = 'letters' in target
  const [snapshot, setSnapshot] = useState<AssignmentSnapshot>(() => ({
    letters: bulk ? target.letters : [target.letter],
    contracts: undefined,
  }))
  const letters = basketIds
    ? snapshot.letters.filter(({ id }) => basketIds.includes(id))
    : snapshot.letters
  const blockedId = useId()
  const single = bulk ? undefined : letters[0]
  const assignedFolders = letters.flatMap(({ folders }) => folders)
  const assignedTags = letters.flatMap(({ tags }) => tags)
  const [search, setSearch] = useState('')
  const [folderEdits, setFolderEdits] = useState<
    Map<number, AssignmentDraft['folders'][number]>
  >(new Map())
  const [tagEdits, setTagEdits] = useState<
    Map<string, AssignmentDraft['tags'][number]>
  >(new Map())
  const [caseChoice, setCaseChoice] = useState<NamedChoice | null>()
  const [newCaseTitle, setNewCaseTitle] = useState<string | null>(null)
  const [contractEdits, setContractEdits] = useState<
    Map<number, { value: ContractChoice; checked: boolean }>
  >(new Map())
  const [senderChoice, setSenderChoice] = useState<NamedChoice>()
  const [report, setReport] = useState<AssignmentReport>({
    added: [],
    removed: [],
    ruleOffer: null,
  })
  const [failed, setFailed] = useState<string[]>([])
  const [failedIds, setFailedIds] = useState(() => new Set<number>())
  const searchInput = useRef<HTMLInputElement>(null)
  const caseInput = useRef<HTMLInputElement>(null)
  const pendingRequestId = useRef<string | null>(null)
  const submitting = useRef(false)
  const editingCaseTitle = newCaseTitle !== null
  useEffect(() => {
    if (editingCaseTitle) caseInput.current?.focus()
  }, [editingCaseTitle])

  const searchText = search.trim()
  const locale = formatLocale()
  const term = searchText.toLocaleLowerCase(locale)
  const matches = (name: string) =>
    name.toLocaleLowerCase(locale).includes(term)
  const shelf = useQuery(shelfQuery(client))
  const options = useQuery(filterOptionsQuery(client))
  const detail = useQuery({
    ...documentQuery(client, single?.id ?? 0),
    enabled: !!single,
  })
  const contracts = useQuery({
    ...contractListQuery(client),
    enabled: !!single,
  })
  const senders = useSenderList({ q: searchText }, !!single && term !== '')
  const links = snapshot.contracts ?? detail.data?.contracts

  const { items: folders } = choices(
    [...folderEdits.values()].map(({ value }) => value),
    assignedFolders.concat(shelf.data?.folders ?? []),
    ({ id }) => id,
    ({ name }) => matches(name),
    Infinity,
  )
  const editedTags = [...tagEdits.values()].map(({ value }) => value)
  const availableTags = options.data?.tags ?? []
  const availableIds = new Set(availableTags.map(({ id }) => id))
  // A private letter can keep a keyword after its tag became a folder.
  // Prefer a selectable spelling, but keep old keywords for removal.
  const knownTags = [
    ...assignedTags.filter(({ id }) => availableIds.has(id)),
    ...availableTags,
    ...assignedTags,
    ...editedTags,
  ]
  const { items: tags, more: moreTags } = choices(
    editedTags,
    knownTags,
    ({ name }) => name.toLowerCase(),
    ({ name }) => matches(name),
    resultLimit,
    assignedTags,
  )
  const unusedTagSearch =
    !!options.data &&
    tagAssignmentSchema.safeParse({ newName: searchText }).success &&
    !knownTags.some(
      ({ name }) => name.trim().toLocaleLowerCase(locale) === term,
    )
  const folderWithTagName = shelf.data?.folders.some(
    ({ name }) => name.toLocaleLowerCase(locale) === term,
  )

  const allCases = (options.data?.cases ?? []).map(({ id, title, status }) => ({
    id,
    name: status === 'erledigt' ? t('assignment.closedCase', { title }) : title,
  }))
  const currentCase =
    single?.caseId == null
      ? undefined
      : (allCases.find(({ id }) => id === single.caseId) ?? {
          id: single.caseId,
          name:
            detail.data?.case?.id === single.caseId
              ? detail.data.case.title
              : t('assignment.unnamedCase', { caseId: single.caseId }),
        })
  const selectedCase = editingCaseTitle
    ? undefined
    : caseChoice === undefined
      ? (currentCase?.id ?? null)
      : (caseChoice?.id ?? null)
  const { items: cases, more: moreCases } = choices(
    caseChoice && !editingCaseTitle ? [caseChoice] : [],
    currentCase ? [currentCase, ...allCases] : allCases,
    ({ id }) => id,
    ({ name }) => matches(name),
    resultLimit,
    currentCase ? [currentCase] : [],
  )

  const matchingContracts = (contracts.data ?? []).filter((item) =>
    matchesSearch(item, term),
  )
  const currentContracts = (links ?? [])
    .map((item) => ({
      id: item.id,
      name: contractTitle(item),
      provider: item.providerName,
    }))
    .filter(
      ({ id, name, provider }) =>
        matches(`${name} ${provider}`) ||
        matchingContracts.some((item) => item.id === id),
    )
  const { items: contractChoices, more: moreContracts } = choices(
    [...contractEdits.values()].map(({ value }) => value),
    [
      ...currentContracts,
      ...matchingContracts
        .filter(({ endedOn }) => endedOn === null)
        .map((item) => ({
          id: item.id,
          name: contractTitle(item),
          provider: item.provider.name,
        })),
    ],
    ({ id }) => id,
    () => true,
  )
  const originalSender = single?.sender
  const matchingSenders = term ? (senders.data?.items ?? []) : []
  const originalSenderMatches =
    originalSender &&
    (matches(originalSender.name) ||
      matchingSenders.some(({ id }) => id === originalSender.id))
  const { items: senderChoices, more: moreSenders } = choices(
    senderChoice ? [senderChoice] : [],
    originalSenderMatches
      ? [originalSender, ...matchingSenders]
      : matchingSenders,
    ({ id }) => id,
    () => true,
  )

  const folderAdditions = [...folderEdits.values()].filter(
    ({ value, checked }) =>
      checked && letters.some((letter) => !hasFolder(letter, value.id)),
  ).length
  const folderLimitReached = folderAdditions >= maxFoldersPerFiling
  const savedMessage = assignmentMessage(report)

  function close(feedback: FilingFeedback, remaining: ReadonlySet<number>) {
    if (feedback.message) {
      const savedIds = letters
        .map(({ id }) => id)
        .filter((id) => !remaining.has(id))
      onSaved(feedback, savedIds)
    }
    onClose()
  }

  const save = useMutation({
    networkMode: 'always',
    mutationFn: (draft: AssignmentDraft) =>
      saveLetterAssignments(
        client,
        { ...snapshot, letters, contracts: links },
        draft,
        bulk,
      ),
    onSuccess: (result) => {
      const combined: AssignmentReport = {
        added: [...report.added, ...result.report.added],
        removed: [...report.removed, ...result.report.removed],
        ruleOffer: result.report.ruleOffer ?? report.ruleOffer,
      }
      if (!result.failed.length) {
        close(
          {
            message: assignmentMessage(combined),
            ruleOffer: combined.ruleOffer,
          },
          result.failedIds,
        )
        return
      }
      setReport(combined)
      setFailed(result.failed)
      setFailedIds(result.failedIds)
      setSnapshot(result.snapshot)
      if (result.createdCase) selectCase(result.createdCase)
    },
    onSettled: () => {
      submitting.current = false
    },
  })

  function editFolder(value: FolderRef, checked: boolean) {
    setFolderEdits((edits) => new Map(edits).set(value.id, { value, checked }))
  }

  function editTag(value: TagChoice, checked: boolean | undefined) {
    setTagEdits((edits) => {
      const next = new Map(edits)
      const key = value.name.toLowerCase()
      if (checked === undefined) next.delete(key)
      else next.set(key, { value, checked })
      return next
    })
  }

  function editContract(value: ContractChoice, checked: boolean) {
    setContractEdits((edits) =>
      new Map(edits).set(value.id, { value, checked }),
    )
  }

  function selectCase(value: NamedChoice | null) {
    pendingRequestId.current = null
    setNewCaseTitle(null)
    setCaseChoice(value)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending && !submitting.current)
          close(
            { message: savedMessage, ruleOffer: report.ruleOffer },
            failedIds,
          )
      }}
    >
      <DialogContent
        closeDisabled={save.isPending}
        className="min-w-0 max-w-[62rem] content-start wrap-anywhere max-md:inset-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          searchInput.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          restoreFocus(target.trigger)
        }}
      >
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (save.isPending || submitting.current || blockedReason) return
            submitting.current = true
            save.mutate({
              folders: [...folderEdits.values()],
              tags: [...tagEdits.values()],
              caseChoice: editingCaseTitle
                ? {
                    title: newCaseTitle.trim(),
                    requestId: (pendingRequestId.current ??=
                      newCaseRequestId()),
                  }
                : caseChoice,
              contracts: [...contractEdits.values()],
              sender: senderChoice,
            })
          }}
        >
          <div className="grid gap-1">
            <DialogTitle>{t('assignment.title')}</DialogTitle>
            <DialogDescription>
              {single
                ? letterTitle(single)
                : t('assignment.multiple', {
                    count: letters.length,
                    formatParams: { count: { locale } },
                  })}
            </DialogDescription>
          </div>
          <DialogHelp topic="assign" />
          <fieldset
            role="presentation"
            disabled={save.isPending}
            className="grid min-w-0 gap-4"
          >
            <Input
              ref={searchInput}
              type="search"
              aria-label={t('assignment.searchTargets')}
              placeholder={t('common:searchCombobox.placeholder')}
              autoComplete="off"
              maxLength={200}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault()
              }}
            />
            <div className="grid min-w-0 gap-x-6 gap-y-4 md:grid-cols-3">
              <ChoiceSection
                title={t('assignment.folders')}
                hits={folders.length}
                error={shelf.error}
                loading={shelf.isPending}
              >
                {folders.map((folder) => {
                  const count = letters.filter((letter) =>
                    hasFolder(letter, folder.id),
                  ).length
                  const checked = folderEdits.get(folder.id)?.checked
                  return (
                    <MultiChoice
                      key={folder.id}
                      count={count}
                      total={letters.length}
                      checked={checked}
                      disabled={
                        folderLimitReached && !checked && count < letters.length
                      }
                      onChange={(next) => editFolder(folder, next)}
                    >
                      <FolderLabel folder={folder} />
                    </MultiChoice>
                  )
                })}
                {folderLimitReached && (
                  <p role="status" className="text-sm text-muted-foreground">
                    {t('assignment.folderLimit', {
                      count: maxFoldersPerFiling,
                    })}
                  </p>
                )}
              </ChoiceSection>
              <ChoiceSection
                title={t('assignment.tags')}
                hits={tags.length}
                error={options.error}
                loading={options.isPending}
              >
                {tags.map((tag) => {
                  const { id, name } = tag
                  const key = name.toLowerCase()
                  const checked = tagEdits.get(key)?.checked
                  const count = letters.filter((letter) =>
                    hasTag(letter, name),
                  ).length
                  const mixed = count > 0 && count < letters.length
                  const removeOnly =
                    mixed &&
                    !options.isPending &&
                    !checked &&
                    id !== null &&
                    !availableIds.has(id)
                  return (
                    <MultiChoice
                      key={key}
                      count={count}
                      total={letters.length}
                      checked={removeOnly ? checked === false : checked}
                      disabled={mixed && options.isPending}
                      onChange={
                        removeOnly
                          ? (remove) => editTag(tag, remove ? false : undefined)
                          : (next) => editTag(tag, next)
                      }
                    >
                      {removeOnly ? t('page.removeTag', { name }) : name}
                    </MultiChoice>
                  )
                })}
                {unusedTagSearch && folderWithTagName && (
                  <p className="text-sm text-muted-foreground">
                    {t('assignment.existingFolder', { name: searchText })}
                  </p>
                )}
                {unusedTagSearch && shelf.data && !folderWithTagName && (
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto justify-start px-0 py-1 text-left whitespace-normal"
                    onClick={() =>
                      editTag({ id: null, name: searchText }, true)
                    }
                  >
                    {t('assignment.newTag', { name: searchText })}
                  </Button>
                )}
                <AssignmentMoreResults count={moreTags} />
              </ChoiceSection>
              {single && (
                <>
                  <ChoiceSection
                    title={t('assignment.case')}
                    hits={cases.length}
                    error={options.error}
                    loading={options.isPending}
                  >
                    {cases.map((item) => (
                      <RadioChoice
                        key={item.id}
                        name="case"
                        checked={selectedCase === item.id}
                        onChange={() => selectCase(item)}
                      >
                        {item.name}
                      </RadioChoice>
                    ))}
                    <RadioChoice
                      name="case"
                      checked={selectedCase === null}
                      onChange={() => selectCase(null)}
                    >
                      {t('assignment.noCase')}
                    </RadioChoice>
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto justify-start px-0 py-1 text-left whitespace-normal"
                      onClick={() =>
                        setNewCaseTitle(newCaseTitle ?? searchText)
                      }
                    >
                      {t('assignment.newCase')}
                    </Button>
                    {editingCaseTitle && (
                      <label className="grid gap-1 text-sm">
                        {t('assignment.newCaseName')}
                        <Input
                          ref={caseInput}
                          value={newCaseTitle}
                          onChange={(event) => {
                            const title = event.target.value
                            if (newCaseTitle.trim() !== title.trim())
                              pendingRequestId.current = null
                            setNewCaseTitle(title)
                          }}
                          maxLength={200}
                          pattern={'.*\\S.*'}
                          required
                        />
                      </label>
                    )}
                    <AssignmentMoreResults count={moreCases} />
                  </ChoiceSection>
                  <ChoiceSection
                    title={t('assignment.contracts')}
                    hits={contractChoices.length}
                    error={detail.error ?? contracts.error}
                    loading={
                      (!links && detail.isPending) || contracts.isPending
                    }
                  >
                    {links &&
                      contractChoices.map((item) => (
                        <MultiChoice
                          key={item.id}
                          count={links.some(({ id }) => id === item.id) ? 1 : 0}
                          total={1}
                          checked={contractEdits.get(item.id)?.checked}
                          onChange={(checked) => editContract(item, checked)}
                        >
                          {`${item.name} – ${item.provider}`}
                        </MultiChoice>
                      ))}
                    <AssignmentMoreResults count={moreContracts} />
                  </ChoiceSection>
                  <ChoiceSection
                    title={t('assignment.senders')}
                    hits={senderChoices.length}
                    error={term ? senders.error : null}
                    loading={!!term && senders.isPending}
                  >
                    {senderChoices.map((item) => (
                      <RadioChoice
                        key={item.id}
                        name="sender"
                        checked={
                          (senderChoice ?? originalSender)?.id === item.id
                        }
                        onChange={() => setSenderChoice(item)}
                      >
                        {item.name}
                      </RadioChoice>
                    ))}
                    <AssignmentMoreResults count={moreSenders} />
                  </ChoiceSection>
                </>
              )}
            </div>
          </fieldset>
          {failed.length > 0 && (
            <div role="alert" className="grid gap-1 text-sm">
              <p>{savedMessage || t('assignment.nothingSaved')}</p>
              <p className="font-medium text-destructive">
                {t('common:saveNotice.failed')}
              </p>
              <ul className="list-disc pl-5">
                {failed.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            </div>
          )}
          {blockedReason && (
            <p id={blockedId} className="text-sm">
              {blockedReason}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline" type="button" disabled={save.isPending}>
                {t('common:actions.cancel')}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={!!blockedReason}
              aria-describedby={blockedReason ? blockedId : undefined}
              busy={save.isPending}
              busyLabel={t('common:saveNotice.saving')}
              showBusyLabel
            >
              {t('assignment.apply')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
