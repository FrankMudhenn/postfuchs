import {
  intakeSchema,
  sniffImage,
  type Intake,
  type SessionResponse,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { CameraIcon, UploadIcon } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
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
  sharedFilesId,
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
    shareId: string
    files: ShownFile[]
    intake: Intake
    accountId: number | null
  } | null>(null)
  // Photos are being checked for the dialog; every button waits meanwhile.
  const [preparingPhotos, setPreparingPhotos] = useState(false)
  // Counts loads and leaving the page: a result for an older state is dropped.
  const run = useRef(0)

  const load = useCallback(async () => {
    const mine = (run.current += 1)
    const shared = await readSharedFiles().catch(() => null)
    const files = await Promise.all(
      (shared?.files ?? []).map(async (item) => ({
        ...item,
        kind: await sharedKind(item.file),
      })),
    )
    if (run.current === mine) setShare({ state: 'ready', share: shared, files })
  }, [])

  useEffect(() => {
    void load()
    return () => {
      run.current += 1
    }
  }, [load])

  const shown = share.state === 'ready' ? share.share : null
  const files = share.state === 'ready' ? share.files : []
  const pdfs = files.filter(({ kind }) => kind === 'pdf')
  const photoFiles = files.filter(({ kind }) => kind === 'photo')
  const others = files.filter(({ kind }) => kind === 'other')

  /** Another share replaced the one shown: show the new one instead. */
  function replaced() {
    setProblem(null)
    setNotice(t('share.changed'))
    void load()
  }

  /** Whether the share shown is still the one waiting in the cache. */
  async function stillShown(id: string) {
    return (await sharedFilesId().catch(() => null)) === id
  }

  /**
   * Drops uploaded files of the share `id` from the cache and the page.
   * Returns false if another share has arrived meanwhile.
   */
  async function forget(id: string, keys: string[]) {
    if (!(await removeSharedFiles(id, keys).catch(() => true))) return false
    setShare((current) => {
      if (current.state !== 'ready' || current.share?.id !== id) return current
      const left = current.files.filter(({ key }) => !keys.includes(key))
      if (!left.some(({ kind }) => kind !== 'other'))
        void clearSharedFiles(id).catch(() => undefined)
      return { ...current, files: left }
    })
    return true
  }

  function currentAccountId() {
    return client.getQueryData<SessionResponse>(sessionKey)?.account?.id ?? null
  }

  const upload = useMutation({
    networkMode: 'always',
    mutationFn: async (batch: {
      shareId: string
      files: ShownFile[]
      intake: Intake
      accountId: number | null
    }) => {
      if (!(await stillShown(batch.shareId))) return null
      const byFile = new Map(
        batch.files.map((item) => [asPdf(item.file), item.key]),
      )
      const result = await sendPdfBatch(client, {
        files: [...byFile.keys()],
        intake: batch.intake,
        accountId: batch.accountId,
      })
      const forgotten = await forget(
        batch.shareId,
        result.sent.map((file) => byFile.get(file) ?? ''),
      )
      return { ...result, replaced: !forgotten }
    },
    onSuccess: (result) => {
      if (!result || result.replaced) replaced()
      if (!result) return
      const { uploaded, problem } = result
      if (problem) {
        setProblem(problem)
        void client.invalidateQueries({ queryKey: ingestionKey })
      }
      if (uploaded > 0)
        setNotice(
          [
            i18n.t('inbox:pdf.uploaded', {
              count: uploaded,
              locale: formatLocale(),
            }),
            result.replaced ? t('share.changed') : '',
          ]
            .filter(Boolean)
            .join(' '),
        )
    },
    onError: (error) => setProblem(errorMessage(error)),
  })

  function uploadPdfs() {
    if (!shown) return
    setNotice('')
    setProblem(null)
    const chosen = pdfs.map((item) => ({ ...item, file: asPdf(item.file) }))
    const refused = pdfSelectionProblem(chosen.map(({ file }) => file))
    if (refused) setProblem(refused)
    else
      upload.mutate({
        shareId: shown.id,
        files: chosen,
        intake,
        accountId: currentAccountId(),
      })
  }

  async function openPhotos() {
    if (!shown || preparingPhotos) return
    setNotice('')
    setProblem(null)
    setPreparingPhotos(true)
    const mine = run.current
    const accountId = currentAccountId()
    const chosen = photoFiles
    const target = intake
    try {
      if (!(await stillShown(shown.id))) {
        if (run.current === mine) replaced()
        return
      }
      const initial = await photoPages(chosen.map(({ file }) => file))
      if (run.current !== mine) {
        // The page was left or shows another state now.
        for (const page of initial.pages) URL.revokeObjectURL(page.url)
        return
      }
      setPhotos({
        initial,
        shareId: shown.id,
        files: chosen,
        intake: target,
        accountId,
      })
    } finally {
      if (run.current === mine) setPreparingPhotos(false)
    }
  }

  async function discard() {
    if (!shown) return
    const done = await clearSharedFiles(shown.id).catch(() => true)
    if (!done) {
      replaced()
      return
    }
    run.current += 1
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

  const shared = shown
  const skipped = shared?.skipped ?? []
  const tooLarge = skipped.filter(({ reason }) => reason === 'too-large')
  const tooMany = skipped.filter(({ reason }) => reason === 'too-many')
  const empty = skipped.filter(({ reason }) => reason === 'empty')
  const names = (list: { name: string }[]) =>
    list.map(({ name }) => name).join(', ')
  const waiting = pdfs.length + photoFiles.length > 0
  const busy = upload.isPending || photos !== null || preparingPhotos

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
            <Button
              busy={preparingPhotos}
              disabled={busy}
              onClick={() => void openPhotos()}
            >
              <CameraIcon aria-hidden="true" />
              {t('share.uploadPhotos', {
                count: photoFiles.length,
                locale: formatLocale(),
              })}
            </Button>
          )}
        </div>
      )}
      {shared && (
        <p>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void discard()}
          >
            {t('share.discard')}
          </Button>
        </p>
      )}
      {photos && (
        <PhotoUploadDialog
          onClose={() => setPhotos(null)}
          initial={photos.initial}
          intake={photos.intake}
          accountId={photos.accountId}
          legacyFolder={legacyFolder}
          onUploadError={setProblem}
          onUploaded={(count, sent) => {
            // Only the photos that went out; ones removed in the dialog stay.
            const keys = photos.files
              .filter(({ file }) => sent.includes(file))
              .map(({ key }) => key)
            const uploaded = i18n.t('inbox:photos.uploaded', {
              count,
              locale: formatLocale(),
            })
            setNotice(uploaded)
            void forget(photos.shareId, keys).then((forgotten) => {
              if (!forgotten) {
                setNotice(`${uploaded} ${t('share.changed')}`)
                void load()
              }
            })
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
