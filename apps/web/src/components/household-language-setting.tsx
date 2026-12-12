import { householdLanguages, type HouseholdLanguage } from '@postfuchs/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import {
  householdSettingsOptions,
  saveHouseholdLanguage,
} from '@/lib/household'
import { availableLanguages } from '@/lib/i18n'
import { reloadSavedQuery, useInstantSave } from '@/lib/instant-save'
import { FormError } from './auth-form'
import { InstantSaveNote } from './settings-layout'

export function HouseholdLanguageSetting() {
  const { t } = useTranslation('household')
  const client = useQueryClient()
  const query = useQuery(householdSettingsOptions(client))
  if (query.data) return <LanguageChoices saved={query.data.language} />
  // Only this section: the rest of the settings page stays usable.
  if (query.isError) return <FormError message={t('loadFailed')} />
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {t('loading')}
    </p>
  )
}

function LanguageChoices({ saved }: { saved: HouseholdLanguage }) {
  const { t } = useTranslation('household')
  const client = useQueryClient()
  const id = useId()
  const hintId = `${id}-hint`
  const setting = useInstantSave({
    saved,
    save: (code) => saveHouseholdLanguage(client, code),
    reload: () => reloadSavedQuery(client, householdSettingsOptions(client)),
    successText: () => i18n.t('saveNotice.saved'),
    keptText: () => i18n.t('household:languageUnchanged'),
  })
  const choices = availableLanguages().filter(
    (choice): choice is { code: HouseholdLanguage; name: string } =>
      householdLanguages.some((code) => code === choice.code),
  )

  return (
    <div className="grid gap-1">
      <fieldset
        aria-describedby={hintId}
        aria-disabled={setting.blocked || undefined}
        aria-busy={setting.pending || undefined}
        className="flex min-w-0 flex-wrap gap-x-4 aria-disabled:opacity-50"
      >
        <legend className="mb-1 text-sm font-medium">{t('title')}</legend>
        {choices.map(({ code, name }) => (
          <label key={code} className="flex min-h-8 items-center gap-2 text-sm">
            <input
              type="radio"
              name={id}
              value={code}
              checked={setting.value === code}
              onChange={(event) =>
                void setting.change(code, event.currentTarget)
              }
              className="size-4 accent-primary"
            />
            <span lang={code}>{name}</span>
          </label>
        ))}
      </fieldset>
      <p id={hintId} className="text-sm text-muted-foreground">
        {t('hint')}
      </p>
      <InstantSaveNote {...setting} />
    </div>
  )
}
