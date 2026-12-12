import { useTranslation } from 'react-i18next'
import { useId, useState } from 'react'
import { FormError } from '@/components/auth-form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { errorMessage } from '@/lib/api'
import { useSenderList, type SenderChoice } from '@/lib/senders'

export function SenderPicker({
  value,
  onChange,
  excludeId,
}: {
  value: SenderChoice | null
  onChange: (value: SenderChoice | null) => void
  excludeId?: number
}) {
  const { t } = useTranslation('letter')

  const id = useId()
  const [search, setSearch] = useState('')
  const list = useSenderList({ q: search })
  const items = (list.data?.items ?? []).filter((item) => item.id !== excludeId)
  const choices =
    value && !items.some((item) => item.id === value.id)
      ? [value, ...items]
      : items

  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={`${id}-search`}>{t('senderPicker.search')}</Label>
      <Input
        id={`${id}-search`}
        type="search"
        value={search}
        maxLength={200}
        onChange={(event) => {
          setSearch(event.target.value)
          onChange(null)
        }}
      />
      <Label htmlFor={id}>{t('senderPicker.label')}</Label>
      <NativeSelect
        id={id}
        value={value?.id ?? ''}
        onChange={(event) =>
          onChange(
            choices.find(({ id }) => String(id) === event.target.value) ?? null,
          )
        }
        required
      >
        <option value="">{t('senderPicker.choose')}</option>
        {choices.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </NativeSelect>
      {list.isPending && <p role="status">{t('senderPicker.loading')}</p>}
      <FormError message={list.isError ? errorMessage(list.error) : null} />
      {list.data && choices.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t('senderPicker.noMatch')}
        </p>
      )}
    </div>
  )
}
