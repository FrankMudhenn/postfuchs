import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import type { DocumentDetail } from '@postfuchs/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useId, useRef, useState } from 'react'
import {
  FileLetterDialog,
  FilingResult,
  FolderLabel,
  type FilingFeedback,
} from '@/components/file-letter-dialog'
import { useSaveNotice } from '@/components/save-notice'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { errorMessage } from '@/lib/api'
import { sendWhenOnline } from '@/lib/offline-write'
import { documentsKey } from '@/lib/documents'
import { filingRuleLabel, folderActions } from '@/lib/folders'

const filedByLabels = {
  user: 'folders.assignedByYou',
  case: 'folders.inherited',
  rule: 'folders.assignedByPostFuchs',
  ai: 'folders.suggested',
} as const

type FolderWrite = `folder-${number}` | `allow-folder-${number}`

function folderWrite(folderId: number, allow: boolean): FolderWrite {
  return allow ? `allow-folder-${folderId}` : `folder-${folderId}`
}

type FolderWrites = {
  active: string | null
  locked: boolean
  run: (action: FolderWrite, write: () => Promise<void>) => Promise<void>
}

export function LetterFolders({
  letter,
  writes,
}: {
  letter: DocumentDetail
  writes: FolderWrites
}) {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const card = useRef<HTMLElement>(null)
  const headingId = useId()
  const [feedback, setFeedback] = useState<FilingFeedback | null>(null)

  async function changeFolder({
    folderId,
    allow,
    anchor,
  }: {
    folderId: number
    allow: boolean
    anchor: HTMLButtonElement
  }) {
    try {
      await sendWhenOnline(() =>
        allow
          ? folderActions.allowAgain(client, letter.id, folderId)
          : folderActions.remove(client, letter.id, folderId),
      )
      if (!allow && feedback?.ruleOffer?.folderId === folderId)
        setFeedback(null)
      // Locked until the letter shows the change: the server answers 204 for
      // a second removal too, so a second click would report success again.
      await client.invalidateQueries({ queryKey: documentsKey })
      notify(
        'ok',
        allow
          ? i18n.t('letter:folders.allowed')
          : i18n.t('letter:folders.removed'),
        card.current,
      )
    } catch (error) {
      notify(
        'error',
        errorMessage(error),
        anchor.isConnected ? anchor : card.current,
      )
    }
  }

  const { active, locked } = writes

  function submit(folderId: number, allow: boolean, anchor: HTMLButtonElement) {
    void writes.run(folderWrite(folderId, allow), () =>
      changeFolder({ folderId, allow, anchor }),
    )
  }

  return (
    <Card ref={card} aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle id={headingId}>{t('folders.title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        {letter.folders.length ? (
          <ul className="grid gap-2">
            {letter.folders.map((folder) => (
              <li
                key={folder.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2"
              >
                <div className="grid min-w-0 justify-items-start gap-1">
                  <FolderLabel folder={folder} />
                  <span className="text-sm wrap-anywhere text-muted-foreground">
                    {t(filedByLabels[folder.filedBy])}
                    {folder.rule &&
                      t('folders.rule', {
                        label: filingRuleLabel(folder.rule),
                      })}
                  </span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={t('folders.removeNamed', { name: folder.name })}
                  disabled={locked}
                  busy={active === `folder-${folder.id}`}
                  busyLabel={t('folders.removing')}
                  onClick={(event) =>
                    submit(folder.id, false, event.currentTarget)
                  }
                >
                  {t('folders.remove')}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t('folders.unfiled')}
          </p>
        )}
        {letter.removedFolders.length > 0 && (
          <ul className="grid gap-2">
            {letter.removedFolders.map(({ id, name }) => (
              <li
                key={id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2"
              >
                <span className="text-sm wrap-anywhere text-muted-foreground">
                  {t('folders.removedByYou', { name })}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={t('folders.allowNamed', { name })}
                  disabled={locked}
                  busy={active === `allow-folder-${id}`}
                  busyLabel={t('folders.allowing')}
                  onClick={(event) => submit(id, true, event.currentTarget)}
                >
                  {t('folders.allow')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <FileLetterDialog
          documentId={letter.id}
          occupied={letter.folders}
          onFiled={setFeedback}
        />
        <FilingResult feedback={feedback} />
      </CardContent>
    </Card>
  )
}
