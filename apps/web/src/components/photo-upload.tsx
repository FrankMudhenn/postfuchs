import {
  onlineManager,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import i18n from 'i18next'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ImagePlusIcon,
  RotateCwIcon,
  Trash2Icon,
} from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { type Intake, type SessionResponse } from '@postfuchs/shared'
import { Trans, useTranslation } from 'react-i18next'
import { FormError } from '@/components/auth-form'
import { DialogHelp } from '@/components/dialog-help'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { errorMessage, sessionKey } from '@/lib/api'
import { today } from '@/lib/calendar'
import { formatDate, uploadKey, uploadPhotos } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'
import {
  inspectPhoto,
  pagesProblem,
  photoBundle,
  turnedRight,
  type PhotoPage,
} from '@/lib/photos'

const targets = [
  { value: 'scan', key: 'normal' },
  { value: 'privat', key: 'private' },
  { value: 'altbestand', key: 'oldLetters' },
] as const

type ShownPage = PhotoPage & { url: string }

let nextId = 0

/**
 * Turns chosen files into pages, checked by their content; refused files
 * come back with the reason.
 */
export async function photoPages(files: File[]) {
  const pages: ShownPage[] = []
  const problems: string[] = []
  for (const file of files) {
    // A picture only in the cloud, or deleted since it was chosen, cannot
    // be read: it is named, not silently dropped.
    const result = await inspectPhoto(file).catch(() => ({
      message: i18n.t('inbox:photos.readFailed'),
    }))
    if ('message' in result) problems.push(`${file.name}: ${result.message}`)
    else
      pages.push({
        id: String((nextId += 1)),
        file,
        format: result.format,
        rotation: 0,
        url: URL.createObjectURL(file),
      })
  }
  return { pages, problems }
}

export type PhotoSelection = Awaited<ReturnType<typeof photoPages>>

/**
 * Collects photos as the pages of one letter: from the camera or the gallery
 * (the phone offers both for this kind of file choice), or dropped onto the
 * filing page. The pages can be reordered, turned and removed before they
 * go out as one upload.
 */
export function PhotoUploadDialog({
  onClose,
  initial,
  intake,
  accountId: chosenAccountId,
  legacyFolder,
  onUploadStart,
  onUploadError,
  onUploaded,
}: {
  /** Rendered only while open; closing unmounts it and drops the pages. */
  onClose: () => void
  /** Photos dropped onto the page that opened the dialog. */
  initial: PhotoSelection
  intake: Intake
  /** The account that chose the photos (e.g. dropped them), if known. */
  accountId?: number | null
  legacyFolder: boolean
  onUploadStart?: () => void
  onUploadError?: (message: string) => void
  /** With the photos that went out, in page order. */
  onUploaded: (pages: number, files: readonly File[]) => void
}) {
  const { t } = useTranslation(['inbox', 'letter'])
  const locale = formatLocale()
  const client = useQueryClient()
  const [pages, setPages] = useState(initial.pages)
  const [problems, setProblems] = useState(initial.problems)
  const [selectedTarget, setTarget] = useState(intake)
  const target =
    selectedTarget === 'altbestand' && !legacyFolder ? 'scan' : selectedTarget
  const fileInput = useRef<HTMLInputElement>(null)
  const targetName = useId()
  // The account that chose the photos or opened the dialog: the photos never
  // go out under another one, even if the sign-in changes meanwhile.
  const [accountId] = useState(() =>
    chosenAccountId !== undefined
      ? chosenAccountId
      : (client.getQueryData<SessionResponse>(sessionKey)?.account?.id ?? null),
  )
  // Thumbnails are local object URLs, released when the dialog closes.
  const [urls] = useState(() => new Set(initial.pages.map(({ url }) => url)))

  // Set on closing: photos still being checked then are released at once.
  const releaseLater = useRef<ReturnType<typeof setTimeout>>(undefined)
  const closed = useRef(false)
  const cancelWait = useRef<(() => void) | null>(null)
  const [waitingForConnection, setWaitingForConnection] = useState(false)

  function releasePreviews() {
    for (const url of urls) URL.revokeObjectURL(url)
    urls.clear()
  }

  function close() {
    closed.current = true
    cancelWait.current?.()
    releasePreviews()
    onClose()
  }

  // Cancel during unmount, before an online event can start the upload.
  // Delay releasing URLs so React's trial unmount in development keeps them.
  useLayoutEffect(() => {
    closed.current = false
    const pending = releaseLater.current
    if (pending) clearTimeout(pending)
    return () => {
      closed.current = true
      cancelWait.current?.()
      releaseLater.current = setTimeout(releasePreviews, 0)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Choices are checked one after another, so pages keep the order in
  // which they were chosen; uploading waits until all are checked.
  const queue = useRef(Promise.resolve())
  const [checking, setChecking] = useState(0)

  function addFiles(files: File[]) {
    setChecking((count) => count + 1)
    queue.current = queue.current.then(async () => {
      const added = await photoPages(files)
      setChecking((count) => count - 1)
      if (closed.current) {
        for (const page of added.pages) URL.revokeObjectURL(page.url)
        return
      }
      for (const page of added.pages) urls.add(page.url)
      // Refusals stay listed until the dialog closes, so none goes unseen.
      setProblems((current) => [...current, ...added.problems])
      setPages((current) => [...current, ...added.pages])
    })
  }

  function move(index: number, by: -1 | 1) {
    setPages((current) => {
      const next = [...current]
      const [page] = next.splice(index, 1)
      next.splice(index + by, 0, page!)
      return next
    })
  }

  function remove(index: number) {
    const page = pages[index]
    if (!page) return
    URL.revokeObjectURL(page.url)
    urls.delete(page.url)
    // Pages still arriving from a choice are kept.
    setPages((current) => current.filter(({ id }) => id !== page.id))
  }

  function turn(index: number) {
    setPages((current) =>
      current.map((page, position) =>
        position === index
          ? { ...page, rotation: turnedRight(page.rotation) }
          : page,
      ),
    )
  }

  const upload = useMutation({
    // A paused TanStack mutation cannot be cancelled from the dialog.
    networkMode: 'always',
    mutationKey: [...uploadKey, 'photos'],
    mutationFn: async ({
      pages,
      intake,
    }: {
      pages: ShownPage[]
      intake: Intake
    }) => {
      if (closed.current) return null
      if (!onlineManager.isOnline()) {
        setWaitingForConnection(true)
        const connected = await new Promise<boolean>((resolve) => {
          const unsubscribe = onlineManager.subscribe((online) => {
            if (online) finish(true)
          })
          function finish(online: boolean) {
            unsubscribe()
            cancelWait.current = null
            resolve(online)
          }
          cancelWait.current = () => finish(false)
        })
        if (!connected || closed.current) return null
        setWaitingForConnection(false)
      }
      // The day in the server's time zone (#84, #102), like every day shown.
      // The server keeps only the part after the last slash of a file name,
      // so a date shown as 24/11/2026 is written as 24-11-2026.
      // The name is stored with the letter, so it does not follow the
      // language of whoever uploads it.
      // eslint-disable-next-line postfuchs/no-literal-text -- the name stays German, see above
      const name = `Fotos ${(formatDate(today()) ?? '').replaceAll('/', '-')}`
      const bundle = await photoBundle(pages)
      if (closed.current) return null
      await uploadPhotos(client, bundle, name, intake, accountId)
      return pages.map(({ file }) => file)
    },
    onSuccess: (files) => {
      if (files === null) return
      onUploaded(files.length, files)
      close()
    },
    onError: (error) => onUploadError?.(errorMessage(error)),
  })

  const problem = pagesProblem(pages)

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && (!upload.isPending || cancelWait.current)) close()
      }}
    >
      <DialogContent
        closeDisabled={upload.isPending && !waitingForConnection}
        className="max-w-lg"
        // Photos dropped onto the open dialog join the pages; the filing
        // page behind it does not see them.
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.stopPropagation()
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.stopPropagation()
          if (!upload.isPending) addFiles([...event.dataTransfer.files])
        }}
      >
        <DialogTitle>{t('photos.title')}</DialogTitle>
        <DialogDescription>{t('photos.description')}</DialogDescription>
        <DialogHelp topic="photos" />

        <Button
          type="button"
          variant="outline"
          className="justify-self-start"
          disabled={upload.isPending}
          onClick={() => fileInput.current?.click()}
        >
          <ImagePlusIcon aria-hidden="true" />
          {pages.length === 0 ? t('photos.takeOrChoose') : t('photos.addPage')}
        </Button>
        <input
          ref={fileInput}
          type="file"
          // The phone offers its camera and its gallery for this choice. HEIC
          // is not named on purpose: an iPhone then hands over a JPEG. The
          // content decides anyway.
          accept="image/*"
          multiple
          hidden
          aria-label={t('photos.choose')}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])]
            event.target.value = ''
            addFiles(files)
          }}
        />

        {problems.length > 0 && (
          <FormError
            message={t('photos.rejected', { problems: problems.join('; ') })}
          />
        )}

        {pages.length > 0 && (
          <ol aria-label={t('letter:preview.pages')} className="grid gap-2">
            {pages.map((page, index) => {
              const number = index + 1
              return (
                <li
                  key={page.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border p-2"
                >
                  <div className="grid size-16 shrink-0 place-items-center overflow-hidden rounded bg-muted">
                    <img
                      src={page.url}
                      alt={t('photos.page', {
                        page: number,
                        locale,
                      })}
                      className="max-h-16 max-w-16 object-contain transition-transform"
                      style={{ transform: `rotate(${page.rotation}deg)` }}
                    />
                  </div>
                  <span className="mr-auto min-w-0 text-sm font-medium">
                    {t('photos.page', { page: number, locale })}
                    {page.rotation !== 0 && (
                      <span className="block text-xs font-normal text-muted-foreground">
                        {t('photos.rotated', {
                          degrees: page.rotation,
                          locale,
                        })}
                      </span>
                    )}
                  </span>
                  <div className="ml-auto flex gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('photos.moveUp', {
                        page: number,
                        locale,
                      })}
                      disabled={index === 0 || upload.isPending}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUpIcon aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('photos.moveDown', {
                        page: number,
                        locale,
                      })}
                      disabled={index === pages.length - 1 || upload.isPending}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDownIcon aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('photos.rotate', {
                        page: number,
                        locale,
                      })}
                      disabled={upload.isPending}
                      onClick={() => turn(index)}
                    >
                      <RotateCwIcon aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('photos.remove', {
                        page: number,
                        locale,
                      })}
                      disabled={upload.isPending}
                      onClick={() => remove(index)}
                    >
                      <Trash2Icon aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              )
            })}
          </ol>
        )}

        <fieldset className="grid gap-1.5 text-sm">
          <legend className="mb-1 font-medium">{t('upload.intake')}</legend>
          {targets
            .filter((option) => option.value !== 'altbestand' || legacyFolder)
            .map((option) => (
              <label key={option.value} className="flex items-center gap-2">
                <input
                  type="radio"
                  name={targetName}
                  value={option.value}
                  className="size-4 accent-primary"
                  checked={target === option.value}
                  disabled={upload.isPending}
                  onChange={() => setTarget(option.value)}
                />
                <span>
                  <Trans
                    t={t}
                    i18nKey={`upload.targets.${option.key}.description`}
                    values={{ label: t(`upload.targets.${option.key}.label`) }}
                    components={{
                      hint: <span className="text-muted-foreground" />,
                    }}
                  />
                </span>
              </label>
            ))}
        </fieldset>

        <FormError
          message={
            problem ?? (upload.isError ? errorMessage(upload.error) : null)
          }
        />
        {waitingForConnection && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('photos.offline')}
          </p>
        )}
        <Button
          type="button"
          disabled={pages.length === 0 || problem !== null || checking > 0}
          busy={upload.isPending}
          busyLabel={
            waitingForConnection ? t('photos.waiting') : t('upload.uploading')
          }
          showBusyLabel
          onClick={() => {
            onUploadStart?.()
            upload.mutate({ pages, intake: target })
          }}
        >
          {checking > 0
            ? t('photos.checking')
            : t('photos.submit', {
                count: pages.length,
                locale,
              })}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
