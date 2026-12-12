import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { amountNotationCode } from '@/lib/amount-input'

/**
 * Amounts the user typed are read in the notation of the display language.
 * If the language changes while a typed amount is not saved yet, the draft
 * would be read in another notation than it was typed in ("1.234" typed in
 * English is refused, in German it is 1,234.00 €). So the form waits until
 * the field is edited again or the user confirms the amount (#133).
 *
 * `fields` holds the current text of each amount field. A field only waits
 * while it still holds exactly the text the user typed: an empty field, an
 * amount the form wrote itself (prefilled, or written anew after saving) and
 * a form that was saved need no check.
 */
export function useAmountLanguageCheck(fields: Record<string, string>) {
  // Renders again when the language changes.
  useTranslation()
  const current = amountNotationCode()
  const [typedIn, setTypedIn] = useState<
    Record<string, { language: string; text: string }>
  >({})
  const remember = (field: string, text: string) =>
    setTypedIn((previous) => {
      const next = { ...previous }
      if (text.trim() === '') delete next[field]
      else next[field] = { language: current, text }
      return next
    })
  const stale = (field: string) => {
    const typed = typedIn[field]
    return (
      typed !== undefined &&
      typed.language !== current &&
      typed.text === fields[field]
    )
  }
  return {
    /** Call with the new text when the user types into the field. */
    typed: remember,
    /** The user confirmed the amount in the field as it stands. */
    confirm: (field: string) => remember(field, fields[field] ?? ''),
    /** The form was saved: what the user typed is no draft any more. */
    saved: () => setTypedIn({}),
    stale,
    blocked: Object.keys(fields).some(stale),
  }
}

export function AmountLanguageNotice({
  stale,
  onConfirm,
}: {
  stale: boolean
  onConfirm: () => void
}) {
  const { t } = useTranslation('payments')
  if (!stale) return null
  return (
    <div role="alert" className="grid justify-items-start gap-1.5 text-sm">
      <p className="text-destructive">{t('amountLanguage.notice')}</p>
      <Button type="button" variant="outline" size="sm" onClick={onConfirm}>
        {t('amountLanguage.confirm')}
      </Button>
    </div>
  )
}
