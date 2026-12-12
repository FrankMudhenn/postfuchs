import type { Folder, FolderCreate, ShelfData } from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import { useId, useRef, useState, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { FormError } from '@/components/auth-form'
import { FolderDialog } from '@/components/folder-dialog'
import { useSaveNotice } from '@/components/save-notice'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, errorMessage } from '@/lib/api'
import { documentsKey } from '@/lib/documents'
import { filingRulesPath } from '@/lib/filing-rules'
import { formatLocale } from '@/lib/i18n'
import { sendWhenOnline } from '@/lib/offline-write'
import {
  allLettersTitle,
  dragType,
  folderActions,
  rememberFilingTray,
  shelfStarterQuery,
  unfiledTitle,
} from '@/lib/folders'
import { cn } from '@/lib/utils'

const shelfBoard = 'rounded-b-sm border-b-[7px] border-input'
const shelfLink =
  'relative top-0 min-w-0 outline-none hover:underline focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-safe:transition-[top] motion-safe:duration-200'

function countInYear(stats: ShelfData['all'], year: string) {
  if (!year) return stats.letterCount
  return stats.years.find((entry) => entry.year === year)?.letterCount ?? 0
}

function shelfLabel(name: string, count: number, year: string) {
  const letters = i18n.t('filing:letters', { count, locale: formatLocale() })
  return year
    ? i18n.t('filing:shelf.labelInYear', { name, letters, year })
    : i18n.t('filing:shelf.label', { name, letters })
}

export function Shelf({
  data,
  pending,
  failed,
  wide,
  search,
  activeFolderId,
  title,
  onYearChange,
  onFile,
  filingFolderId,
}: {
  data: ShelfData | undefined
  pending: boolean
  failed: boolean
  wide: boolean
  search: URLSearchParams
  activeFolderId?: string
  title: string
  onYearChange: (year: string) => void
  onFile: (documentId: number, folder: Folder) => void
  filingFolderId?: number
}) {
  const { t } = useTranslation(['filing', 'common'])
  const [open, setOpen] = useState(false)
  const [term, setTerm] = useState('')
  const toggle = useRef<HTMLButtonElement>(null)
  const shelfId = useId()
  const year = search.get('jahr') ?? ''
  const years = (data?.all.years ?? [])
    .map((entry) => entry.year)
    .toSorted((a, b) => b.localeCompare(a))
  const previous = year ? years.find((value) => value < year) : years[0]
  const next = year ? years.findLast((value) => value > year) : undefined
  const folders = data?.folders ?? []
  const lying = folders.length >= 25
  const short = folders.length > 12 && !lying
  const columns = short && wide ? 5 : 4
  const boards: Folder[][] = []
  if (lying) {
    const locale = formatLocale()
    const query = term.trim().toLocaleLowerCase(locale)
    const matches = folders.filter(({ name }) =>
      name.toLocaleLowerCase(locale).includes(query),
    )
    if (matches.length > 0) boards.push(matches)
  } else {
    for (let index = 0; index < folders.length; index += columns)
      boards.push(folders.slice(index, index + columns))
  }

  function folderLink(id: string) {
    const params = new URLSearchParams(search)
    params.set('ordner', id)
    params.delete('seite')
    // A search covers all letters; choosing a folder ends it.
    params.delete('q')
    return `?${params}`
  }

  function choose(
    event: MouseEvent<HTMLAnchorElement>,
    tray?: 'ohne' | 'alle',
  ) {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    if (tray) rememberFilingTray(tray)
    if (!wide) {
      setOpen(false)
      toggle.current?.focus()
    }
  }

  return (
    // Not a scroll anchor: beside the list it would keep the page still
    // while the letters move when the list refreshes itself.
    <aside
      aria-label={t('shelf.title')}
      className="grid min-w-0 gap-2 [overflow-anchor:none]"
    >
      <Button
        ref={toggle}
        variant="outline"
        className="h-auto min-h-9 justify-start whitespace-normal lg:hidden"
        aria-expanded={open}
        aria-controls={shelfId}
        onClick={() => setOpen(!open)}
      >
        {open ? (
          <ChevronDownIcon aria-hidden="true" />
        ) : (
          <ChevronRightIcon aria-hidden="true" />
        )}
        <span className="text-left wrap-anywhere">
          {t('shelf.summary', { title, period: year || t('shelf.anyYear') })}
        </span>
      </Button>
      {pending && <p role="status">{t('shelf.loading')}</p>}
      <FormError message={failed ? t('shelf.loadFailed') : null} />
      <div
        id={shelfId}
        hidden={!wide && !open}
        className={cn(
          wide || open ? 'grid' : 'hidden',
          'min-w-0 gap-3 rounded-[10px] border border-frame bg-card p-3',
        )}
      >
        {data && (
          <>
            <div
              role="group"
              aria-label={t('shelf.letterYear')}
              className="flex flex-wrap items-center gap-1.5"
            >
              <Button
                size="sm"
                variant="outline"
                aria-label={t('shelf.previousYear')}
                disabled={!previous}
                onClick={() => previous && onYearChange(previous)}
              >
                ‹
              </Button>
              <span
                className="min-w-[5.5ch] text-center text-lg font-bold"
                aria-live="polite"
              >
                {year || t('shelf.allYears')}
              </span>
              <Button
                size="sm"
                variant="outline"
                aria-label={t('shelf.nextYear')}
                disabled={!next}
                onClick={() => next && onYearChange(next)}
              >
                ›
              </Button>
              <Button
                size="sm"
                variant={year ? 'outline' : 'secondary'}
                aria-pressed={!year}
                onClick={() => onYearChange('')}
              >
                {t('shelf.allYears')}
              </Button>
            </div>
            <div
              className={cn(shelfBoard, 'mb-2 grid grid-cols-2 gap-2 pb-1.5')}
            >
              {(
                [
                  ['ohne', unfiledTitle(), data.unfiled],
                  ['alle', allLettersTitle(), data.all],
                ] as const
              ).map(([id, name, stats]) => {
                const count = countInYear(stats, year)
                return (
                  <Link
                    key={id}
                    to={folderLink(id)}
                    onClick={(event) => choose(event, id)}
                    aria-label={shelfLabel(name, count, year)}
                    aria-current={activeFolderId === id ? 'page' : undefined}
                    className={cn(
                      shelfLink,
                      'grid content-start gap-0.5 rounded-md bg-secondary px-2.5 py-2 text-sm wrap-anywhere',
                      activeFolderId === id
                        ? 'top-4 z-10 border-[3px] border-double border-foreground'
                        : 'border-[3px] border-input',
                    )}
                  >
                    <strong>{name}</strong>
                    <span className="text-xs text-muted-foreground">
                      {t('letters', { count, locale: formatLocale() })}
                    </span>
                  </Link>
                )
              })}
            </div>
            {data.setUp ? (
              folders.length > 0 && (
                <div
                  role="group"
                  aria-label={t('shelf.folders')}
                  className="grid min-w-0 gap-2"
                >
                  {lying && (
                    <Input
                      type="search"
                      aria-label={t('shelf.search')}
                      placeholder={t('shelf.searchPlaceholder')}
                      value={term}
                      onChange={(event) => setTerm(event.target.value)}
                    />
                  )}
                  {lying && boards.length === 0 && (
                    <p role="status" className="text-sm text-muted-foreground">
                      {t('shelf.noMatch')}
                    </p>
                  )}
                  {boards.map((board, index) => (
                    <ul
                      key={index}
                      className={cn(
                        'grid min-w-0 gap-1.5',
                        lying
                          ? 'pb-2 lg:grid-cols-2'
                          : cn(
                              shelfBoard,
                              'mb-3.5 grid-cols-4 px-1',
                              short && 'lg:grid-cols-5',
                            ),
                      )}
                    >
                      {board.map((folder) => (
                        <li key={folder.id} className="min-w-0">
                          <FolderSpine
                            folder={folder}
                            to={folderLink(String(folder.id))}
                            active={String(folder.id) === activeFolderId}
                            year={year}
                            lying={lying}
                            short={short}
                            onClick={choose}
                            onFile={
                              wide && filingFolderId === undefined
                                ? onFile
                                : undefined
                            }
                            filing={folder.id === filingFolderId}
                          />
                        </li>
                      ))}
                    </ul>
                  ))}
                </div>
              )
            ) : (
              <ShelfSetUp folders={folders} />
            )}
          </>
        )}
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-border pt-2.5 text-sm">
          <FolderDialog />
          <Link className="underline underline-offset-2" to={filingRulesPath}>
            {t('rules.title')}
          </Link>
          <Link className="underline underline-offset-2" to="/papierkorb">
            {t('common:navigation.bin')}
          </Link>
        </div>
      </div>
    </aside>
  )
}

function FolderSpine({
  folder,
  to,
  active,
  year,
  lying,
  short,
  onClick,
  onFile,
  filing,
}: {
  folder: Folder
  to: string
  active: boolean
  year: string
  lying: boolean
  short: boolean
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void
  onFile?: (documentId: number, folder: Folder) => void
  filing: boolean
}) {
  const { t } = useTranslation('filing')
  const [over, setOver] = useState(false)
  const count = countInYear(folder, year)
  const label = shelfLabel(folder.name, count, year)
  return (
    <Link
      to={to}
      onClick={onClick}
      title={folder.name}
      aria-label={filing ? t('shelf.filingLabel', { label }) : label}
      aria-busy={filing || undefined}
      aria-current={active ? 'page' : undefined}
      data-color={folder.color}
      className={cn(
        shelfLink,
        'folder-color flex rounded-sm border border-(--folder-edge) font-semibold',
        lying
          ? 'folder-spine h-full items-center gap-1.5 border-l-8 px-1.5 py-1'
          : cn(
              'flex-col items-center gap-1 p-1',
              short ? 'h-[7.5rem]' : 'h-[11.5rem]',
            ),
        active &&
          'z-10 after:pointer-events-none after:absolute after:inset-0 after:rounded-sm after:border-[3px] after:border-double after:border-foreground',
        active && (lying ? 'top-1' : 'top-4'),
        over &&
          'z-20 outline-2 outline-offset-2 outline-dashed outline-primary',
      )}
      onDragOver={
        onFile &&
        ((event) => {
          if (!event.dataTransfer.types.includes(dragType)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'link'
          setOver(true)
        })
      }
      onDragLeave={
        onFile &&
        ((event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
            return
          setOver(false)
        })
      }
      onDrop={
        onFile &&
        ((event) => {
          setOver(false)
          const id = Number(event.dataTransfer.getData(dragType))
          if (!Number.isSafeInteger(id) || id < 1) return
          event.preventDefault()
          event.stopPropagation()
          onFile(id, folder)
        })
      }
    >
      {!lying && (
        <>
          <span
            aria-hidden="true"
            className={cn(
              'shrink-0 rounded-full border-2 border-(--folder-edge) bg-card',
              short ? 'size-3' : 'size-[18px]',
            )}
          />
          <span
            aria-hidden="true"
            className="h-1.5 w-[70%] shrink-0 rounded-xs bg-(--folder-edge)"
          />
        </>
      )}
      <span
        className={cn(
          'min-w-0 flex-1 text-[13px] leading-tight',
          !lying &&
            'w-full rounded-xs border border-(--folder-edge) bg-card px-0.5 py-0.5 text-center text-foreground',
          short && 'text-xs',
        )}
      >
        <span
          lang="de"
          className={cn(
            'hyphens-auto wrap-break-word',
            !lying && !short ? 'line-clamp-4' : 'line-clamp-2',
          )}
        >
          {folder.name}
        </span>
        {year && <span className="mt-0.5 block text-xs">{year}</span>}
        {filing && (
          <span className="mt-0.5 block text-xs">{t('fileLetter.filing')}</span>
        )}
      </span>
      <span className="shrink-0 text-[13px] tabular-nums">
        {count.toLocaleString(formatLocale())}
      </span>
      {over && (
        <span className="pointer-events-none absolute inset-x-0 bottom-0 rounded-sm bg-card px-0.5 text-center text-xs text-primary">
          {t('shelf.drop')}
        </span>
      )}
    </Link>
  )
}

function ShelfSetUp({ folders }: { folders: Folder[] }) {
  const { t } = useTranslation('filing')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const suggestions = useQuery(shelfStarterQuery(client))
  const [choices, setChoices] = useState(() => new Map<string, boolean>())
  const setUp = useMutation({
    networkMode: 'always',
    mutationFn: (selection?: FolderCreate[]) =>
      sendWhenOnline(() => folderActions.setUp(client, selection)),
    onSettled: (_result, error) => {
      const conflict = error instanceof ApiError && error.status === 409
      if (conflict) notify('error', errorMessage(error))
      if (!error || conflict)
        void client.invalidateQueries({ queryKey: documentsKey })
    },
  })
  const setupConflict =
    setUp.error instanceof ApiError && setUp.error.status === 409

  const existingNames = new Set(folders.map(({ name }) => name.toLowerCase()))
  const starter =
    suggestions.data?.starter.filter(
      ({ name }) => !existingNames.has(name.toLowerCase()),
    ) ?? []
  const fromTags =
    suggestions.data?.fromTags.filter(
      ({ name }) => !existingNames.has(name.toLowerCase()),
    ) ?? []
  const checked = (name: string, defaultValue: boolean) =>
    choices.get(name) ?? defaultValue
  const selection: FolderCreate[] = [
    ...starter
      .filter(({ name }) => checked(name, true))
      .map((folder) => ({ ...folder, aiFiling: true })),
    ...fromTags
      .filter(({ name }) => checked(name, false))
      .map<FolderCreate>(({ name }) => ({
        name,
        color: 'grau',
        aiFiling: false,
      })),
  ]

  function checkbox(name: string, label: string, defaultValue: boolean) {
    return (
      <label key={name} className="flex min-h-9 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={checked(name, defaultValue)}
          onChange={(event) => {
            const value = event.currentTarget.checked
            setChoices((previous) => new Map(previous).set(name, value))
          }}
          className="size-4 shrink-0 accent-primary"
        />
        <span className="wrap-anywhere">{label}</span>
      </label>
    )
  }

  return (
    <section
      aria-labelledby="shelf-setup-title"
      className="grid gap-4 rounded-lg border border-frame bg-card p-4"
    >
      <h2 id="shelf-setup-title" className="text-lg font-semibold">
        {t('shelf.setup.title')}
      </h2>
      {suggestions.isPending && <p role="status">{t('shelf.setup.loading')}</p>}
      <FormError
        message={suggestions.isError ? errorMessage(suggestions.error) : null}
      />
      {starter.length > 0 && (
        <fieldset
          disabled={setUp.isPending}
          aria-describedby="shelf-setup-ai"
          className="min-w-0"
        >
          <legend className="sr-only">{t('shelf.setup.starter')}</legend>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {starter.map(({ name }) => checkbox(name, name, true))}
          </div>
          <p id="shelf-setup-ai" className="mt-2 text-sm">
            {t('shelf.setup.automaticFiling')}
          </p>
        </fieldset>
      )}
      {fromTags.length > 0 && (
        <fieldset disabled={setUp.isPending} className="min-w-0">
          <legend className="font-medium">{t('shelf.setup.fromTags')}</legend>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {fromTags.map(({ name, letterCount: count }) =>
              checkbox(
                name,
                `${name} · ${t('letters', { count, locale: formatLocale() })}`,
                false,
              ),
            )}
          </div>
        </fieldset>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={setUp.isPending || selection.length === 0}
          busy={setUp.isPending && setUp.variables !== undefined}
          busyLabel={t('shelf.setup.saving')}
          showBusyLabel
          onClick={() => setUp.mutate(selection)}
        >
          {t('folderDialog.create')}
        </Button>
        <Button
          variant="outline"
          disabled={setUp.isPending}
          busy={setUp.isPending && setUp.variables === undefined}
          busyLabel={t('shelf.setup.saving')}
          showBusyLabel
          onClick={() => setUp.mutate(undefined)}
        >
          {t('shelf.setup.skip')}
        </Button>
      </div>
      <FormError
        message={
          setUp.isError && !setupConflict ? errorMessage(setUp.error) : null
        }
      />
    </section>
  )
}
