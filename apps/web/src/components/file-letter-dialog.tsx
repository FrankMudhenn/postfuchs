import {
  maxFoldersPerFiling,
  type FolderPreview,
  type FolderRef,
  type RuleOffer,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FormError } from '@/components/auth-form'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { errorMessage } from '@/lib/api'
import { documentsKey } from '@/lib/documents'
import { previewRuleChange, saveRuleChange } from '@/lib/filing-rules'
import { folderActions, shelfQuery } from '@/lib/folders'
import { formatLocale } from '@/lib/i18n'
import { sendWhenOnline } from '@/lib/offline-write'

export type FilingFeedback = {
  message: string
  ruleOffer: RuleOffer | null
}

type FilingTarget = { documentId: number } | { documentIds: number[] }

export function useFileLetter(onFiled: (feedback: FilingFeedback) => void) {
  const client = useQueryClient()
  return useMutation({
    networkMode: 'always',
    mutationFn: async ({
      folders,
      ...target
    }: FilingTarget & {
      folders: FolderRef[]
    }): Promise<FilingFeedback> => {
      const folderIds = folders.map(({ id }) => id)
      const names = folders.map(({ name }) =>
        i18n.t('filing:fileLetter.quotedFolder', { name }),
      )
      if ('documentIds' in target) {
        const { filed } = await sendWhenOnline(() =>
          folderActions.fileMany(client, target.documentIds, folderIds),
        )
        const destination =
          names.length === 1
            ? names[0]
            : i18n.t('filing:fileLetter.folderCount', {
                count: names.length,
                locale: formatLocale(),
              })
        return {
          message: i18n.t('filing:fileLetter.filedMany', {
            count: filed,
            destination,
            locale: formatLocale(),
          }),
          ruleOffer: null,
        }
      }
      const { ruleOffer } = await sendWhenOnline(() =>
        folderActions.file(client, target.documentId, folderIds),
      )
      const joined = new Intl.ListFormat(formatLocale()).format(names)
      return {
        message: i18n.t('filing:fileLetter.filed', { folders: joined }),
        ruleOffer,
      }
    },
    onSuccess: (feedback) => {
      onFiled(feedback)
      void client.invalidateQueries({ queryKey: documentsKey })
    },
  })
}

export function FolderLabel({ folder }: { folder: FolderRef }) {
  return (
    <span
      className="folder-color rounded px-2 py-0.5 text-xs font-medium wrap-anywhere"
      data-color={folder.color}
    >
      {folder.name}
    </span>
  )
}

export function FileLetterDialog({
  occupied = [],
  onFiled,
  letterName,
  disabled,
  ...target
}: FilingTarget & {
  occupied?: FolderRef[]
  onFiled: (feedback: FilingFeedback) => void
  letterName?: string
  disabled?: boolean
}) {
  const { t } = useTranslation('filing')
  const [openTarget, setOpenTarget] = useState<FilingTarget | null>(null)
  const file = useFileLetter((feedback) => {
    onFiled(feedback)
    setOpenTarget(null)
  })

  return (
    <Dialog
      open={openTarget !== null}
      onOpenChange={(next) => {
        if (file.isPending) return
        if (next) file.reset()
        setOpenTarget(next ? target : null)
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="justify-self-start"
          disabled={disabled}
          aria-label={
            letterName ? t('fileLetter.openNamed', { letterName }) : undefined
          }
        >
          {t('fileLetter.open')}
        </Button>
      </DialogTrigger>
      <DialogContent closeDisabled={file.isPending}>
        <DialogTitle>{t('fileLetter.title')}</DialogTitle>
        <DialogDescription>
          {'documentIds' in target
            ? t('fileLetter.chooseMany')
            : t('fileLetter.chooseOne')}
        </DialogDescription>
        {openTarget && (
          <FileLetterForm target={openTarget} occupied={occupied} file={file} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function FileLetterForm({
  target,
  occupied,
  file,
}: {
  target: FilingTarget
  occupied: FolderRef[]
  file: ReturnType<typeof useFileLetter>
}) {
  const { t } = useTranslation(['filing', 'common'])
  const client = useQueryClient()
  const shelf = useQuery(shelfQuery(client))
  const [selected, setSelected] = useState<FolderRef[]>([])
  const [search, setSearch] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const focused = useRef(false)
  const submitting = useRef(false)
  useEffect(() => {
    if (focused.current) return
    const field = form.current?.querySelector<HTMLInputElement>(
      'input[type="search"], input[type="checkbox"]:enabled',
    )
    if (field) {
      focused.current = true
      field.focus()
    }
  }, [shelf.data])
  const folders = shelf.data?.folders ?? []
  const locale = formatLocale()
  const term = search.trim().toLocaleLowerCase(locale)
  const visibleFolders = folders.filter(({ name }) =>
    name.toLocaleLowerCase(locale).includes(term),
  )
  const choices = selected.filter(
    ({ id }) =>
      folders.some((folder) => folder.id === id) &&
      !occupied.some((folder) => folder.id === id),
  )
  const limitReached = choices.length >= maxFoldersPerFiling
  return (
    <form
      ref={form}
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (!choices.length || submitting.current || file.isPending) return
        submitting.current = true
        file.mutate(
          { ...target, folders: choices },
          {
            onSettled: () => {
              submitting.current = false
            },
          },
        )
      }}
    >
      {shelf.isPending && <p role="status">{t('fileLetter.loading')}</p>}
      {shelf.data?.folders.length === 0 && <p>{t('fileLetter.noFolders')}</p>}
      {folders.length >= 8 && (
        <label className="grid gap-1 text-sm">
          {t('shelf.search')}
          <Input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault()
            }}
          />
        </label>
      )}
      {term && visibleFolders.length === 0 && (
        <p role="status">{t('fileLetter.noMatch')}</p>
      )}
      <fieldset
        className="grid min-w-0 gap-1"
        aria-label={t('shelf.folders')}
        disabled={file.isPending}
      >
        {visibleFolders.map((folder) => {
          const inFolder = occupied.some(({ id }) => id === folder.id)
          const chosen = choices.some(({ id }) => id === folder.id)
          return (
            <label key={folder.id} className="flex min-h-9 items-center gap-2">
              <input
                type="checkbox"
                checked={inFolder || chosen}
                disabled={inFolder || (limitReached && !chosen)}
                onChange={(event) =>
                  setSelected(
                    event.target.checked
                      ? [...choices, folder]
                      : choices.filter(({ id }) => id !== folder.id),
                  )
                }
              />
              <FolderLabel folder={folder} />
            </label>
          )
        })}
      </fieldset>
      {limitReached && <p role="status">{t('fileLetter.maxFolders')}</p>}
      <FormError message={file.isError ? errorMessage(file.error) : null} />
      <FormError message={shelf.isError ? errorMessage(shelf.error) : null} />
      <div className="flex flex-wrap justify-end gap-2">
        <DialogClose asChild>
          <Button variant="outline" disabled={file.isPending}>
            {t('common:actions.cancel')}
          </Button>
        </DialogClose>
        <Button
          type="submit"
          disabled={!choices.length}
          busy={file.isPending}
          busyLabel={t('fileLetter.filing')}
        >
          {t('fileLetter.submit')}
        </Button>
      </div>
    </form>
  )
}

export function FilingResult({
  feedback,
}: {
  feedback: FilingFeedback | null
}) {
  const { t } = useTranslation(['filing', 'common'])
  const client = useQueryClient()
  const noticeId = useId()
  const submitting = useRef(false)
  const onSettled = () => {
    submitting.current = false
  }
  const preview = useMutation({
    networkMode: 'always',
    mutationFn: ({ senderId, folderId }: RuleOffer) =>
      previewRuleChange(client, {
        create: { condition: { senderId }, folderId },
      }),
    onSettled,
  })
  const answer = useMutation({
    networkMode: 'always',
    mutationFn: async ({
      offer,
      accept,
    }: {
      offer: RuleOffer
      accept: boolean
    }) => {
      if (accept) {
        const { id } = await sendWhenOnline(() =>
          folderActions.makeSenderRule(client, offer.senderId, offer.folderId),
        )
        return id
      }
      await sendWhenOnline(() =>
        folderActions.declineSenderRule(client, offer.senderId),
      )
      return null
    },
    onSuccess: (_, { accept }) => {
      if (accept) void client.invalidateQueries({ queryKey: documentsKey })
    },
    onSettled,
  })
  const undo = useMutation({
    networkMode: 'always',
    mutationFn: ({ id }: { id: number; offer: RuleOffer }) =>
      sendWhenOnline(() => saveRuleChange(client, { delete: { id } })),
    onSettled,
  })
  const offer = feedback?.ruleOffer
  const currentAnswer = offer && answer.variables?.offer === offer
  const answered = currentAnswer && answer.isSuccess
  const ruleId = answered ? answer.data : null
  const counts = offer && preview.variables === offer ? preview.data : undefined
  const currentUndo = offer && undo.variables?.offer === offer
  const undone = currentUndo && undo.isSuccess
  const previewError = offer && preview.variables === offer && preview.isError

  return (
    <div className={feedback ? 'grid gap-2 text-sm wrap-anywhere' : 'contents'}>
      <p role="status" className="font-medium text-emerald-800 empty:hidden">
        {feedback?.message}
      </p>
      {offer && answered && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p role="status" id={noticeId}>
              {undone
                ? t('undoComplete')
                : ruleId == null
                  ? t('fileLetter.declinedRule', { sender: offer.senderName })
                  : t('fileLetter.createdRule', {
                      sender: offer.senderName,
                      folder: offer.folderName,
                    })}
            </p>
            {ruleId != null && !undone && (
              <Button
                size="sm"
                variant="outline"
                aria-describedby={noticeId}
                disabled={answer.isPending || preview.isPending}
                busy={undo.isPending}
                busyLabel={t('common:actions.undoing')}
                onClick={() => {
                  if (submitting.current || undo.isPending) return
                  submitting.current = true
                  undo.mutate({ id: ruleId, offer })
                }}
              >
                {t('common:actions.undo')}
              </Button>
            )}
          </div>
          <FormError
            message={
              currentUndo && undo.isError ? errorMessage(undo.error) : null
            }
          />
        </>
      )}
      {offer && !answered && (
        <div className="grid gap-2 rounded-md border border-border bg-card p-3">
          <p>
            {t('fileLetter.offer', {
              sender: offer.senderName,
              folder: offer.folderName,
            })}
          </p>
          {preview.isPending && (
            <p role="status">{t('common:actions.previewLoading')}</p>
          )}
          {counts && (
            <SenderRulePreview counts={counts} folderName={offer.folderName} />
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={answer.isPending || preview.isPending || undo.isPending}
              busy={
                preview.isPending ||
                (answer.isPending && answer.variables.accept)
              }
              busyLabel={
                counts
                  ? t('fileLetter.creatingRule')
                  : t('common:actions.loading')
              }
              onClick={() => {
                if (submitting.current || answer.isPending || preview.isPending)
                  return
                submitting.current = true
                if (counts) answer.mutate({ offer, accept: true })
                else preview.mutate(offer)
              }}
            >
              {counts ? t('fileLetter.createRule') : t('fileLetter.always')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={answer.isPending || preview.isPending || undo.isPending}
              busy={answer.isPending && !answer.variables.accept}
              busyLabel={t('common:saveNotice.saving')}
              onClick={() => {
                if (submitting.current || answer.isPending || preview.isPending)
                  return
                if (counts) {
                  preview.reset()
                  answer.reset()
                } else {
                  submitting.current = true
                  answer.mutate({ offer, accept: false })
                }
              }}
            >
              {counts ? t('common:actions.back') : t('common:actions.no')}
            </Button>
          </div>
          <FormError
            message={
              previewError
                ? errorMessage(preview.error)
                : currentAnswer && answer.isError
                  ? errorMessage(answer.error)
                  : null
            }
          />
        </div>
      )}
    </div>
  )
}

function SenderRulePreview({
  counts: { letters, newlyFiled, nowUnfiled },
  folderName,
}: {
  counts: FolderPreview
  folderName: string
}) {
  const { t } = useTranslation('filing')
  const moved = letters - newlyFiled - nowUnfiled
  return (
    <div role="status">
      {letters === 0 && <p>{t('rulePreview.unchanged')}</p>}
      {newlyFiled > 0 && (
        <p>
          {t('fileLetter.addedToFolder', {
            count: newlyFiled,
            folderName,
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
          {t('fileLetter.otherChanges', {
            count: moved,
            locale: formatLocale(),
          })}
        </p>
      )}
    </div>
  )
}
