import { useId, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export type SearchChoice = { value: string; label: string }
export const searchChoiceLimit = 8

export function SearchCombobox({
  label,
  selectedLabel,
  query,
  onQueryChange,
  choices,
  onSelect,
  status,
  maxLength,
}: {
  label: string
  selectedLabel: string
  query: string | null
  onQueryChange: (query: string | null) => void
  choices: SearchChoice[]
  onSelect: (choice: SearchChoice) => void
  status?: string
  maxLength?: number
}) {
  const { t } = useTranslation()
  const id = useId()
  const listId = `${id}-list`
  const [activeIndex, setActiveIndex] = useState(-1)
  const visibleChoices =
    query === null ? [] : choices.slice(0, searchChoiceLimit)
  const active = visibleChoices[activeIndex]
  const expanded = visibleChoices.length > 0

  function changeQuery(value: string | null) {
    setActiveIndex(-1)
    onQueryChange(value)
  }

  function choose(choice: SearchChoice) {
    changeQuery(null)
    onSelect(choice)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault()
        if (query === null) {
          changeQuery(selectedLabel.slice(0, maxLength))
          break
        }
        if (expanded) {
          const last = visibleChoices.length - 1
          setActiveIndex(
            event.key === 'ArrowDown'
              ? Math.min(activeIndex + 1, last)
              : activeIndex < 0
                ? last
                : Math.max(activeIndex - 1, 0),
          )
        }
        break
      case 'Enter':
        if (active) {
          event.preventDefault()
          choose(active)
        }
        break
      case 'Escape':
        if (query !== null) {
          event.preventDefault()
          changeQuery(null)
        }
        break
    }
  }

  return (
    <div className="grid min-w-0 content-start gap-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={active ? `${listId}-${activeIndex}` : undefined}
        autoComplete="off"
        placeholder={t('searchCombobox.placeholder')}
        maxLength={maxLength}
        value={query ?? selectedLabel}
        onChange={(event) => changeQuery(event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          if (query === null) event.currentTarget.select()
        }}
        onBlur={() => changeQuery(null)}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={label}
        hidden={!expanded}
        className="rounded-md border bg-background text-sm"
      >
        {visibleChoices.map((choice, index) => (
          <li
            key={choice.value}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === activeIndex}
            className="cursor-pointer rounded-sm px-2 py-1 wrap-anywhere hover:bg-secondary aria-selected:bg-secondary aria-selected:outline-2 aria-selected:-outline-offset-2 aria-selected:outline-ring"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(choice)}
          >
            {choice.label}
          </li>
        ))}
      </ul>
      {query !== null && status && (
        <p role="status" className="text-sm text-muted-foreground">
          {status}
        </p>
      )}
    </div>
  )
}
