import {
  intakeSchema,
  sniffImage,
  type Intake,
  type SessionResponse,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { CameraIcon, UploadIcon } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { FormError } from '@/components/auth-form'
import {
  PhotoUploadDialog,
  photoPages,
  type PhotoSelection,
} from '@/components/photo-upload'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { errorMessage, sessionKey } from '@/lib/api'
import { formatLocale } from '@/lib/i18n'
import { ingestionKey, ingestionOptions } from '@/lib/ingestion'
import { pdfSelectionProblem, sendPdfBatch } from '@/lib/pdf-upload'
import {
  clearSharedFiles,
  readSharedFiles,
  removeSharedFiles,
  type SharedFile,
  type SharedFiles,
} from '@/lib/shared-files'

type Kind = 'pdf' | 'photo' | 'other'
type ShownFile = SharedFile & { kind: Kind }

/** What a shared file is, by its content only: the sender's type may lie. */
async function sharedKind(file: File): Promise<Kind> {
  try {
    const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer())
    if (sniffImage(head)) return 'photo'
    if (new TextDecoder('latin1').decode(head).includes('%PDF-')) return 'pdf'
  } catch {
    // Unreadable: offered as nothing.
  }
  return 'other'
}

/** A file whose content is a PDF is uploaded as one, whatever its name. */
function asPdf(file: File) {
  return file.type === 'application/pdf'
    ? file
    : new File([file], file.name, { type: 'application/pdf' })
}

/**
 * Shows the files shared with the installed app (Android "Share", see
 * public/share-target.js). Nothing goes out without a click here, because
 * any website could have sent them: the page says when they arrived and
 * lets the user discard them.
 */
export function SharePage() {
  const { t } = useTranslation('inbox')
  const client = useQueryClient()
  const intakeId = useId()
  const legacyFolder =
    useQuery(ingestionOptions(client)).data?.legacyFolder === true
  const [share, setShare] = useState<
    | { state: 'loading' }
    | { state: 'ready'; share: SharedFiles | null; files: ShownFile[] }
  >({ state: 'loading' })
  const [selectedIntake, setIntake] = useState<Intake>('scan')
  const intake =
    selectedIntake === 'altbestand' && !legacyFolder ? 'scan' : selectedIntake
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [photos, setPhotos] = useState<{
    initial: PhotoSelection
    keys: string[]
    intake: Intake
    accountId: number | null
  } | null>(null)

  useEffect(() => {
    let current = true
    void (async () => {
      const shared = await readSharedFiles().catch(() => null)
      const files = await Promise.all(
        (shared?.files ?? []).map(async (item) => ({
          ...item,
          kind: await sharedKind(item.file),
        })),
      )
      if (current) setShare({ state: 'ready', share: shared, files })
    })()
    return () => {
      current = false
    }
  }, [])

  const files = share.state === 'ready' ? share.files : []
  const pdfs = files.filter(({ kind }) => kind === 'pdf')
  const photoFiles = files.filter(({ kind }) => kind === 'photo')
  const others = files.filter(({ kind }) => kind === 'other')

  /** Drops uploaded files from the page and the cache. */
  async function forget(keys: string[]) {
    await removeSharedFiles(keys).catch(() => undefined)
    setShare((shown) => {
      if (shown.state !== 'ready') return shown
      const left = shown.files.filter(({ key }) => !keys.includes(key))
      if (!left.some(({ kind }) => kind !== 'other'))
        void clearSharedFiles().catch(() => undefined)
      return { ...shown, files: left }
    })
  }

  function currentAccountId() {
    return client.getQueryData<SessionResponse>(sessionKey)?.account?.id ?? null
  }

  const upload = useMutation({
    networkMode: 'always',
    mutationFn: async (batch: {
      files: ShownFile[]
      intake: Intake
      accountId: number | null
    }) => {
      const byFile = new Map(
        batch.files.map((item) => [asPdf(item.file), item.key]),
      )
      const result = await sendPdfBatch(client, {
        files: [...byFile.keys()],
        intake: batch.intake,
        accountId: batch.accountId,
      })
      await forget(result.sent.map((file) => byFile.get(file) ?? ''))
      return result
    },
    onSuccess: ({ uploaded, problem }) => {
      if (problem) {
        setProblem(problem)
        void client.invalidateQueries({ queryKey: ingestionKey })
      }
      if (uploaded > 0)
        setNotice(
          i18n.t('inbox:pdf.uploaded', {
            count: uploaded,
            locale: formatLocale(),
          }),
        )
    },
    onError: (error) => setProblem(errorMessage(error)),
  })

  function uploadPdfs() {
    setNotice('')
    setProblem(null)
    const chosen = pdfs.map((item) => ({ ...item, file: asPdf(item.file) }))
    const refused = pdfSelectionProblem(chosen.map(({ file }) => file))
    if (refused) setProblem(refused)
    else upload.mutate({ files: chosen, intake, accountId: currentAccountId() })
  }

  async function openPhotos() {
    setNotice('')
    setProblem(null)
    const accountId = currentAccountId()
    const initial = await photoPages(photoFiles.map(({ file }) => file))
    setPhotos({
      initial,
      keys: photoFiles.map(({ key }) => key),
      intake,
      accountId,
    })
  }

  async function discard() {
    await clearSharedFiles().catch(() => undefined)
    setShare({ state: 'ready', share: null, files: [] })
    setProblem(null)
    setNotice(t('share.discarded'))
  }

  if (share.state === 'loading')
    return (
      <main className="mx-auto w-full max-w-page px-4 py-5" role="status">
        {t('share.loading')}
      </main>
    )

  const shared = share.share
  const skipped = shared?.skipped ?? []
  const tooLarge = skipped.filter(({ reason }) => reason === 'too-large')
  const tooMany = skipped.filter(({ reason }) => reason === 'too-many')
  const empty = skipped.filter(({ reason }) => reason === 'empty')
  const names = (list: { name: string }[]) =>
    list.map(({ name }) => name).join(', ')
  const waiting = pdfs.length + photoFiles.length > 0
  const busy = upload.isPending || photos !== null

  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-4 px-4 py-5">
      <h1 className="text-2xl font-bold">{t('share.title')}</h1>
      {shared?.failed && <FormError message={t('share.failed')} />}
      {shared && files.length > 0 && (
        <p>
          {t('share.origin', {
            time: new Intl.DateTimeFormat(formatLocale(), {
              dateStyle: 'medium',
              timeStyle: 'short',
            }).format(shared.sharedAt),
          })}
        </p>
      )}
      {files.length > 0 && (
        <section aria-labelledby={`${intakeId}-files`} className="grid gap-2">
          <h2 id={`${intakeId}-files`} className="text-lg font-semibold">
            {t('share.filesHeading')}
          </h2>
          <ul className="grid gap-1">
            {files.map(({ key, file, kind }) => (
              <li key={key} className="break-words">
                <span className="font-medium">{file.name}</span>{' '}
                <span className="text-sm text-muted-foreground">
                  ({t(`share.kinds.${kind}`)})
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {others.length > 0 && <p>{t('share.othersRefused')}</p>}
      {tooLarge.length > 0 && (
        <FormError message={t('share.tooLarge', { files: names(tooLarge) })} />
      )}
      {tooMany.length > 0 && (
        <FormError message={t('share.tooMany', { files: names(tooMany) })} />
      )}
      {empty.length > 0 && (
        <FormError message={t('share.empty', { files: names(empty) })} />
      )}
      {shared?.text && !waiting && <p>{t('share.textOnly')}</p>}
      {!shared && !notice && <p>{t('share.nothing')}</p>}

      {waiting && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-sm">
            <Label htmlFor={intakeId}>{t('upload.intake')}</Label>
            <NativeSelect
              id={intakeId}
              value={intake}
              disabled={busy}
              onChange={(event) =>
                setIntake(intakeSchema.parse(event.target.value))
              }
            >
              <option value="scan">{t('upload.targets.normal.label')}</option>
              <option value="privat">
                {t('upload.targets.private.label')}
              </option>
              {legacyFolder && (
                <option value="altbestand">
                  {t('upload.targets.oldLetters.label')}
                </option>
              )}
            </NativeSelect>
          </div>
          {pdfs.length > 0 && (
            <Button
              busy={upload.isPending}
              busyLabel={t('upload.uploading')}
              showBusyLabel
              disabled={busy}
              onClick={uploadPdfs}
            >
              <UploadIcon aria-hidden="true" />
              {t('share.uploadPdfs', {
                count: pdfs.length,
                locale: formatLocale(),
              })}
            </Button>
          )}
          {photoFiles.length > 0 && (
            <Button disabled={busy} onClick={() => void openPhotos()}>
              <CameraIcon aria-hidden="true" />
              {t('share.uploadPhotos', {
                count: photoFiles.length,
                locale: formatLocale(),
              })}
            </Button>
          )}
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void discard()}
          >
            {t('share.discard')}
          </Button>
        </div>
      )}
      {photos && (
        <PhotoUploadDialog
          onClose={() => setPhotos(null)}
          initial={photos.initial}
          intake={photos.intake}
          accountId={photos.accountId}
          legacyFolder={legacyFolder}
          onUploadError={setProblem}
          onUploaded={(count) => {
            void forget(photos.keys)
            setNotice(
              i18n.t('inbox:photos.uploaded', {
                count,
                locale: formatLocale(),
              }),
            )
          }}
        />
      )}
      <FormError message={problem} />
      <p
        role="status"
        className="text-sm font-medium text-emerald-800 empty:hidden"
      >
        {notice}
      </p>
      {!waiting && (
        <p>
          <Link to="/ablage" className="underline">
            {t('share.toFiling')}
          </Link>
        </p>
      )}
    </main>
  )
}
