import { documentPageSizes, type DocumentListResponse } from '@postfuchs/shared'
import { Loader2Icon } from 'lucide-react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { parseFilingPageSize, type FilingPageSize } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'

const numberFormats = new Map<string, Intl.NumberFormat>()

function numberFormat() {
  const locale = formatLocale()
  let formatter = numberFormats.get(locale)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale)
    numberFormats.set(locale, formatter)
  }
  return formatter
}

export function FilingPager({
  position,
  data: { page, pageSize, pageCount, total },
  busy,
  offline = false,
  onPage,
  onSize,
}: {
  position: 'top' | 'bottom'
  data: DocumentListResponse
  busy: boolean
  /** The new page waits for the connection. */
  offline?: boolean
  onPage: (page: number) => void
  onSize: (size: FilingPageSize) => void
}) {
  const { t } = useTranslation(['filing', 'common'])
  const sizeId = useId()
  if (total <= 20) return null

  const buttons = [
    {
      name: t('pager.firstPage'),
      text: t('pager.first'),
      short: '«',
      target: 1,
      atEnd: page === 1,
    },
    {
      name: t('common:actions.back'),
      text: t('pager.previous'),
      target: page - 1,
      atEnd: page === 1,
    },
    {
      name: t('common:actions.next'),
      text: t('pager.next'),
      target: page + 1,
      atEnd: page === pageCount,
    },
    {
      name: t('pager.lastPage'),
      text: t('pager.last'),
      short: '»',
      target: pageCount,
      atEnd: page === pageCount,
    },
  ]

  return (
    <nav
      aria-label={position === 'top' ? t('pager.top') : t('pager.bottom')}
      className="flex min-w-0 flex-col items-center gap-2 border-y border-border py-2 sm:flex-row sm:flex-wrap"
    >
      {/* Only the upper bar speaks, so a screen reader hears it once. */}
      <p
        aria-live={position === 'top' ? 'polite' : undefined}
        className="flex items-center gap-2 text-sm font-semibold tabular-nums"
      >
        {busy && offline ? (
          t('pager.offline')
        ) : busy ? (
          <>
            <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
            {t('pager.loading')}
          </>
        ) : (
          <>
            {t('pager.summary', {
              page: numberFormat().format(page),
              pageCount: numberFormat().format(pageCount),
              count: total,
              total: numberFormat().format(total),
            })}
          </>
        )}
      </p>
      <div className="grid w-full grid-cols-4 gap-1 sm:flex sm:w-auto">
        {buttons.map(({ name, text, short, target, atEnd }) => (
          <Button
            key={name}
            type="button"
            variant="outline"
            size="sm"
            aria-label={name}
            aria-disabled={busy || atEnd}
            className="min-w-0 px-1 aria-disabled:opacity-50 sm:px-3"
            onClick={() => {
              // Keep the focused button available to focus even at the last page.
              if (!busy && !atEnd) onPage(target)
            }}
          >
            {short ? (
              <>
                <span className="sm:hidden">{short}</span>
                <span className="hidden sm:inline">{text}</span>
              </>
            ) : (
              text
            )}
          </Button>
        ))}
      </div>
      <div className="flex items-center gap-2 sm:ml-auto">
        <Label htmlFor={sizeId}>{t('pager.size')}</Label>
        <NativeSelect
          id={sizeId}
          className="w-auto aria-disabled:opacity-50"
          value={pageSize}
          // Not disabled: that would take the focus away while the page loads.
          aria-disabled={busy || undefined}
          onChange={(event) => {
            if (busy) return
            const size = parseFilingPageSize(event.target.value)
            if (size !== undefined) onSize(size)
          }}
        >
          {documentPageSizes.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </NativeSelect>
      </div>
    </nav>
  )
}
