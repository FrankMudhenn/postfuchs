import { formatLocale } from '@/lib/i18n'
import i18n from 'i18next'
import type {
  DocumentDetail,
  DocumentListItem,
  FolderRef,
  RuleOffer,
} from '@postfuchs/shared'
import type { QueryClient } from '@tanstack/react-query'
import { ApiError, errorMessage, pageIsCurrent } from '@/lib/api'
import { contractActions } from '@/lib/contracts'
import { documentActions, documentsKey } from '@/lib/documents'
import { folderActions } from '@/lib/folders'
import { sendWhenOnline } from '@/lib/offline-write'
import { senderActions, type SenderChoice } from '@/lib/senders'

export type NamedChoice = { id: number; name: string }
export type TagChoice = { id: number | null; name: string }
type NewCaseChoice = { title: string; requestId: string }
type Toggle<T> = { value: T; checked: boolean }

export function newCaseRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}

export type AssignmentDraft = {
  folders: Toggle<FolderRef>[]
  tags: Toggle<TagChoice>[]
  caseChoice: NamedChoice | NewCaseChoice | null | undefined
  contracts: Toggle<NamedChoice>[]
  sender: SenderChoice | undefined
}

export type AssignmentSnapshot = {
  letters: DocumentListItem[]
  contracts: DocumentDetail['contracts'] | undefined
}

export type AssignmentReport = {
  added: string[]
  removed: string[]
  ruleOffer: RuleOffer | null
}

export function assignmentMessage({ added, removed }: AssignmentReport) {
  const list = (items: string[]) =>
    [...new Set(items)]
      .sort((a, b) => a.localeCompare(b, formatLocale()))
      .join(', ')
  const sentences = []
  if (added.length)
    sentences.push(i18n.t('letter:assignments.added', { items: list(added) }))
  if (removed.length)
    sentences.push(
      i18n.t('letter:assignments.removed', { items: list(removed) }),
    )
  return sentences.join(' ')
}

export function hasTag(letter: DocumentListItem, name: string) {
  return letter.tags.some(
    (tag) => tag.name.toLowerCase() === name.toLowerCase(),
  )
}

export function hasFolder(letter: DocumentListItem, folderId: number) {
  return letter.folders.some(({ id }) => id === folderId)
}

export async function saveLetterAssignments(
  client: QueryClient,
  snapshot: AssignmentSnapshot,
  draft: AssignmentDraft,
  bulk: boolean,
) {
  const letters = new Map(snapshot.letters.map((letter) => [letter.id, letter]))
  const single = bulk ? undefined : snapshot.letters[0]
  let contracts = snapshot.contracts
  let createdCase: NamedChoice | undefined
  const report: AssignmentReport = { added: [], removed: [], ruleOffer: null }
  const failed: string[] = []
  const failedIds = new Set<number>()
  let refreshDocuments = false

  const removalNames = new Set(
    draft.tags
      .filter(({ checked }) => !checked)
      .map(({ value }) => value.name.toLowerCase()),
  )
  const removing = (tag: NamedChoice) =>
    removalNames.has(tag.name.toLowerCase())

  function updateLetter(
    id: number,
    patch: Partial<DocumentListItem>,
    removedTagId?: number,
  ) {
    const letter = letters.get(id)
    if (!letter) return
    const next = { ...letter, ...patch }
    // A reply to another write can already show a new namesake or omit a
    // failed removal. Retry only the IDs shown when the user chose removal.
    if (patch.tags && removalNames.size) {
      next.tags = [
        ...patch.tags.filter((tag) => !removing(tag)),
        ...letter.tags.filter(
          (tag) => removing(tag) && tag.id !== removedTagId,
        ),
      ]
    }
    letters.set(id, next)
  }

  async function save(
    kind: 'added' | 'removed',
    label: string | string[],
    ids: number[],
    action: () => Promise<void>,
    context = '',
  ) {
    const labels = typeof label === 'string' ? [label] : label
    try {
      if (!pageIsCurrent(client))
        throw new ApiError(401, i18n.t('common:api.signInRequired'))
      await sendWhenOnline(action)
      report[kind].push(...labels)
    } catch (error) {
      for (const id of ids) failedIds.add(id)
      failed.push(
        i18n.t(
          kind === 'added'
            ? 'letter:assignments.addError'
            : 'letter:assignments.removeError',
          {
            labels: labels.join(', '),
            scope: context,
            error: errorMessage(error),
          },
        ),
      )
    }
  }

  for (const {
    value: { id: tagId, name },
    checked,
  } of draft.tags) {
    for (const letter of letters.values()) {
      const context = bulk
        ? i18n.t('letter:assignments.letterContext', {
            originalFileName: letter.originalFileName,
          })
        : ''
      const label = i18n.t('letter:assignments.tag', { name })
      if (checked && !hasTag(letter, name)) {
        await save(
          'added',
          label,
          [letter.id],
          async () => {
            const detail = await documentActions.addTag(
              client,
              letter.id,
              tagId ?? name,
            )
            updateLetter(letter.id, { tags: detail.tags })
          },
          context,
        )
      }
      if (!checked) {
        for (const tag of letter.tags.filter(
          (tag) => tag.name.toLowerCase() === name.toLowerCase(),
        )) {
          await save(
            'removed',
            label,
            [letter.id],
            async () => {
              const detail = await documentActions.removeTag(
                client,
                letter.id,
                tag.id,
              )
              // A rule can file this letter before the folder edits below.
              updateLetter(
                letter.id,
                { tags: detail.tags, folders: detail.folders },
                tag.id,
              )
            },
            context,
          )
        }
      }
    }
  }

  if (single) {
    const { id, caseId } = single
    const { caseChoice, sender } = draft
    if (caseChoice !== undefined) {
      const isNew = caseChoice !== null && 'title' in caseChoice
      const assignment = isNew ? caseChoice : { caseId: caseChoice?.id ?? null }
      if ('title' in assignment || assignment.caseId !== caseId) {
        const label = caseChoice
          ? i18n.t('letter:assignments.namedCase', {
              name: isNew ? caseChoice.title : caseChoice.name,
            })
          : i18n.t('letter:assignments.case')
        await save(caseChoice ? 'added' : 'removed', label, [id], async () => {
          const detail = await documentActions.assignCase(
            client,
            id,
            assignment,
          )
          const assignedCase = detail.case
          updateLetter(id, { caseId: assignedCase?.id ?? null })
          if (isNew && assignedCase)
            createdCase = { id: assignedCase.id, name: assignedCase.title }
        })
      }
    }
    if (sender && sender.id !== single.sender?.id) {
      await save(
        'added',
        i18n.t('letter:assignments.sender', { name: sender.name }),
        [id],
        async () => {
          const detail = await senderActions.assign(client, id, sender.id)
          updateLetter(id, {
            sender: detail.sender,
            folders: detail.folders,
            tags: detail.tags,
            caseId: detail.case?.id ?? null,
          })
        },
      )
    }
    for (const { value: contract, checked } of draft.contracts) {
      if (
        !contracts ||
        contracts.some((item) => item.id === contract.id) === checked
      )
        continue
      await save(
        checked ? 'added' : 'removed',
        i18n.t('letter:assignments.contract', { name: contract.name }),
        [id],
        async () => {
          const detail = checked
            ? await contractActions.assign(client, id, contract.id)
            : await contractActions.detach(client, id, contract.id)
          contracts = detail.contracts
          refreshDocuments = true
        },
      )
    }
  }

  // The batch endpoint applies each folder to each letter in the request.
  // Group folders by the letters that still need them.
  const filing = new Map<string, { ids: number[]; folders: FolderRef[] }>()
  for (const { value: folder, checked } of draft.folders) {
    const affected = [...letters.values()].filter(
      (letter) => hasFolder(letter, folder.id) !== checked,
    )
    if (affected.length === 0) continue
    if (checked) {
      const ids = affected.map(({ id }) => id)
      const key = ids.join(',')
      const group = filing.get(key)
      if (group) group.folders.push(folder)
      else filing.set(key, { ids, folders: [folder] })
    } else {
      for (const letter of affected) {
        const context = bulk
          ? i18n.t('letter:assignments.letterContext', {
              originalFileName: letter.originalFileName,
            })
          : ''
        await save(
          'removed',
          i18n.t('letter:assignments.folder', { name: folder.name }),
          [letter.id],
          async () => {
            await folderActions.remove(client, letter.id, folder.id)
            refreshDocuments = true
            updateLetter(letter.id, {
              folders: letter.folders.filter(({ id }) => id !== folder.id),
            })
          },
          context,
        )
      }
    }
  }
  for (const { ids, folders } of filing.values()) {
    const folderIds = folders.map(({ id }) => id)
    const names = folders.map(({ name }) =>
      i18n.t('letter:assignments.folder', { name }),
    )
    const context = bulk
      ? i18n.t('letter:assignments.lettersContext', {
          count: ids.length,
          formatParams: { count: { locale: formatLocale() } },
        })
      : ''
    await save(
      'added',
      names,
      ids,
      async () => {
        if (single) {
          const { ruleOffer } = await folderActions.file(
            client,
            single.id,
            folderIds,
          )
          report.ruleOffer = ruleOffer
        } else {
          await folderActions.fileMany(client, ids, folderIds)
        }
        refreshDocuments = true
        for (const id of ids) {
          const letter = letters.get(id)
          if (letter)
            updateLetter(id, { folders: [...letter.folders, ...folders] })
        }
      },
      context,
    )
  }

  if (refreshDocuments)
    void client.invalidateQueries({ queryKey: documentsKey })

  return {
    snapshot: { letters: [...letters.values()], contracts },
    report,
    failed,
    failedIds,
    createdCase,
  }
}
