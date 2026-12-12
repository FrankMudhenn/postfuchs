import { folderColors, type Folder, type FolderCreate } from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PlusIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FormError } from '@/components/auth-form'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { errorMessage } from '@/lib/api'
import { documentsKey } from '@/lib/documents'
import { folderActions, folderColorLabels } from '@/lib/folders'
import { formatLocale } from '@/lib/i18n'
import { sendWhenOnline } from '@/lib/offline-write'

export function FolderDialog({
  folder,
  onDissolved,
}: {
  folder?: Folder
  onDissolved?: (folder: Folder) => void
}) {
  const { t } = useTranslation('filing')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmDissolve, setConfirmDissolve] = useState(false)
  const title = folder ? t('folderDialog.edit') : t('folderDialog.new')

  function changeOpen(next: boolean) {
    if (busy) return
    setOpen(next)
    if (!next) setConfirmDissolve(false)
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant={folder ? 'outline' : 'default'}>
          {!folder && <PlusIcon aria-hidden="true" />}
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent closeDisabled={busy}>
        {open && (
          <>
            <div className="grid gap-2">
              <DialogTitle>
                {confirmDissolve ? t('folderDialog.dissolveQuestion') : title}
              </DialogTitle>
              <DialogDescription>
                {confirmDissolve
                  ? t('folderDialog.dissolveDescription', {
                      name: folder?.name,
                    })
                  : t('folderDialog.description')}
              </DialogDescription>
            </div>
            <FolderForm
              folder={folder}
              hidden={confirmDissolve}
              onBusy={setBusy}
              onSaved={() => setOpen(false)}
              startDissolve={() => setConfirmDissolve(true)}
            />
            {confirmDissolve && folder && (
              <DissolveConfirmation
                folder={folder}
                onBusy={setBusy}
                onBack={() => setConfirmDissolve(false)}
                onDissolved={() => {
                  setOpen(false)
                  setConfirmDissolve(false)
                  onDissolved?.(folder)
                }}
              />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function FolderForm({
  folder,
  hidden,
  onBusy,
  onSaved,
  startDissolve,
}: {
  folder?: Folder
  hidden: boolean
  onBusy: (busy: boolean) => void
  onSaved: () => void
  startDissolve: () => void
}) {
  const { t } = useTranslation(['filing', 'common'])
  const client = useQueryClient()
  const id = useId()
  const dissolveButton = useRef<HTMLButtonElement>(null)
  const wasHidden = useRef(false)
  const [name, setName] = useState(folder?.name ?? '')
  const [color, setColor] = useState(folder?.color ?? 'blau')
  const [aiFiling, setAiFiling] = useState(folder?.aiFiling)
  const [preview, setPreview] = useState<number | null>(null)

  useEffect(() => {
    if (!hidden && wasHidden.current) dissolveButton.current?.focus()
    wasHidden.current = hidden
  }, [hidden])

  const save = useMutation({
    networkMode: 'always',
    mutationFn: async (input: FolderCreate) => {
      if (folder) {
        await sendWhenOnline(() =>
          folderActions.update(client, folder.id, input),
        )
        return null
      }
      if (preview === null) {
        const result = await sendWhenOnline(() =>
          folderActions.previewCreate(client, input.name),
        )
        return result.letters
      }
      await sendWhenOnline(() => folderActions.create(client, input))
      return null
    },
    onMutate: () => onBusy(true),
    onSettled: () => onBusy(false),
    onSuccess: (count) => {
      if (count !== null) {
        setPreview(count)
        return
      }
      onSaved()
      void client.invalidateQueries({ queryKey: documentsKey })
    },
  })

  return (
    <form
      hidden={hidden}
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!name.trim() || aiFiling === undefined || save.isPending) return
        save.mutate({ name: name.trim(), color, aiFiling })
      }}
    >
      <fieldset disabled={save.isPending} className="grid min-w-0 gap-4">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-name`}>{t('common:actions.name')}</Label>
          <Input
            id={`${id}-name`}
            value={name}
            required
            maxLength={100}
            onChange={(event) => {
              setName(event.target.value)
              setPreview(null)
              save.reset()
            }}
          />
        </div>
        <fieldset className="grid grid-cols-2 gap-2">
          <legend className="mb-2 text-sm font-medium">
            {t('folderDialog.colour')}
          </legend>
          {folderColors.map((value) => (
            <label
              className="flex min-h-8 items-center gap-2 text-sm"
              key={value}
            >
              <input
                type="radio"
                name={`${id}-color`}
                value={value}
                checked={color === value}
                onChange={() => setColor(value)}
              />
              <span
                className="folder-color size-4 rounded border border-current"
                data-color={value}
                aria-hidden="true"
              />
              {folderColorLabels(value)}
            </label>
          ))}
        </fieldset>
        <fieldset
          aria-describedby={`${id}-ai-help`}
          className="flex flex-wrap gap-x-4"
        >
          <legend className="text-sm font-medium">
            {t('folderDialog.automaticFiling')}
          </legend>
          <p
            className="mb-1 basis-full text-sm text-muted-foreground"
            id={`${id}-ai-help`}
          >
            {t('folderDialog.automaticFilingHint')}
          </p>
          {([true, false] as const).map((value) => (
            <label
              className="flex min-h-8 items-center gap-2 text-sm"
              key={String(value)}
            >
              <input
                type="radio"
                name={`${id}-ai`}
                value={String(value)}
                checked={aiFiling === value}
                onChange={() => setAiFiling(value)}
                required
              />
              {value ? t('common:actions.yes') : t('common:actions.no')}
            </label>
          ))}
        </fieldset>
      </fieldset>
      <div role="status" className="text-sm empty:hidden">
        {preview === 0
          ? t('folderDialog.empty')
          : preview !== null &&
            t('folderDialog.createPreview', {
              count: preview,
              name: name.trim(),
              locale: formatLocale(),
            })}
      </div>
      <FormError message={save.isError ? errorMessage(save.error) : null} />
      <div className="flex flex-wrap justify-between gap-2">
        {folder && (
          <Button
            ref={dissolveButton}
            type="button"
            variant="outline"
            disabled={save.isPending}
            onClick={startDissolve}
          >
            {t('folderDialog.dissolve')}
          </Button>
        )}
        <Button
          type="submit"
          className="ml-auto"
          disabled={!name.trim() || aiFiling === undefined}
          busy={save.isPending}
          busyLabel={
            folder
              ? t('common:saveNotice.saving')
              : preview === null
                ? t('common:actions.previewLoading')
                : t('folderDialog.creating')
          }
          showBusyLabel
        >
          {folder
            ? t('common:actions.save')
            : preview === null
              ? t('common:actions.next')
              : t('folderDialog.create')}
        </Button>
      </div>
    </form>
  )
}

function DissolveConfirmation({
  folder,
  onBusy,
  onBack,
  onDissolved,
}: {
  folder: Folder
  onBusy: (busy: boolean) => void
  onBack: () => void
  onDissolved: () => void
}) {
  const { t } = useTranslation(['filing', 'common'])
  const client = useQueryClient()
  const id = useId()
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => back.current?.focus(), [])
  const preview = useQuery({
    queryKey: ['folder-dissolve-preview', folder.id, id],
    networkMode: 'always',
    queryFn: () =>
      sendWhenOnline(
        () => folderActions.previewDissolve(client, folder.id),
        t('common:api.credentialsOffline'),
      ),
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const dissolve = useMutation({
    networkMode: 'always',
    mutationFn: () =>
      sendWhenOnline(() => folderActions.dissolve(client, folder.id)),
    onMutate: () => onBusy(true),
    onSettled: () => onBusy(false),
    onSuccess: () => {
      onDissolved()
      void client.invalidateQueries({ queryKey: documentsKey })
    },
  })
  const unfiled = preview.data?.nowUnfiled
  return (
    <>
      {preview.isPending && (
        <p role="status">{t('common:actions.previewLoading')}</p>
      )}
      {unfiled !== undefined && (
        <p role="status" className="text-sm">
          {t('folderDialog.unfiled', {
            count: unfiled,
            locale: formatLocale(),
          })}
        </p>
      )}
      <FormError
        message={
          preview.isError
            ? errorMessage(preview.error)
            : dissolve.isError
              ? errorMessage(dissolve.error)
              : null
        }
      />
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          ref={back}
          variant="outline"
          disabled={dissolve.isPending}
          onClick={onBack}
        >
          {t('common:actions.back')}
        </Button>
        <Button
          variant="destructive"
          disabled={!preview.isSuccess || preview.isFetching}
          busy={dissolve.isPending}
          busyLabel={t('folderDialog.dissolving')}
          showBusyLabel
          onClick={() => dissolve.mutate()}
        >
          {t('folderDialog.dissolve')}
        </Button>
      </div>
    </>
  )
}
