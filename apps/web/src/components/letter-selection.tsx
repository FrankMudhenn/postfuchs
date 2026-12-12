import { maxTrashBatch } from '@postfuchs/shared'
import { useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { formatLocale } from '@/lib/i18n'
import { Label } from '@/components/ui/label'

export function useLetterSelection(items: { id: number }[]) {
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set())
  const ids = items.map(({ id }) => id)
  const chosen = ids.filter((id) => selected.has(id))

  return {
    chosen,
    visibleCount: ids.length,
    clear: () => setSelected(new Set()),
    selectAll: (checked: boolean) =>
      setSelected(new Set(checked ? ids.slice(0, maxTrashBatch) : [])),
    toggle: (id: number, checked: boolean) =>
      setSelected((current) => {
        const next = new Set(ids.filter((visibleId) => current.has(visibleId)))
        if (checked && next.size < maxTrashBatch) next.add(id)
        if (!checked) next.delete(id)
        return next
      }),
    remove: (removed: number[]) =>
      setSelected((current) => {
        const next = new Set(current)
        for (const id of removed) next.delete(id)
        return next
      }),
  }
}

export function LetterCheckbox({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      className="mt-0.5 size-5 shrink-0 accent-primary"
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
    />
  )
}

export function LetterSelectionBar({
  selection,
  position,
  disabled = false,
  children,
}: {
  selection: ReturnType<typeof useLetterSelection>
  position: 'top' | 'bottom'
  disabled?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('filing')
  const id = useId()
  const count = selection.chosen.length
  const limited = selection.visibleCount > maxTrashBatch
  const top = position === 'top'
  if (!top && count === 0) return null

  const all = count === selection.visibleCount
  return (
    <div
      aria-label={top ? t('selection.title') : t('selection.selectedLetters')}
      role="group"
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card p-3"
    >
      {top && (
        <div className="flex items-center gap-2">
          <input
            id={id}
            type="checkbox"
            className="size-5 shrink-0 accent-primary"
            checked={all}
            disabled={disabled}
            ref={(element) => {
              if (element) element.indeterminate = count > 0 && !all
            }}
            onChange={(event) => selection.selectAll(event.target.checked)}
          />
          <Label htmlFor={id}>{t('selection.allVisible')}</Label>
        </div>
      )}
      <p className="mr-auto text-sm" aria-live={top ? 'polite' : undefined}>
        {count === 0
          ? t('selection.none')
          : t('selection.selected', { count, locale: formatLocale() })}
        {limited && (
          <span className="block text-muted-foreground">
            {t('selection.limit', {
              limit: maxTrashBatch,
              locale: formatLocale(),
            })}
          </span>
        )}
      </p>
      {limited && count > 0 && (
        <Button size="sm" variant="ghost" onClick={selection.clear}>
          {t('selection.clear')}
        </Button>
      )}
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  )
}
