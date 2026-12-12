import { useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { ArrowRightIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useOutletContext } from 'react-router'
import { FormError } from '@/components/auth-form'
import { InstantSaveNote } from '@/components/settings-layout'
import {
  accountLanguageOptions,
  applyAccountLanguage,
  saveAccountLanguage,
  type useAccountLanguage,
} from '@/lib/account-language'
import { errorMessage } from '@/lib/api'
import { filingRulesPath } from '@/lib/filing-rules'
import { availableLanguages, saveDeviceLanguage } from '@/lib/i18n'
import { reloadSavedQuery, useInstantSave } from '@/lib/instant-save'
import {
  useSettingsWarnings,
  type WarningSection,
} from '@/lib/settings-warnings'
import {
  appliedThemeChoice,
  saveThemeChoice,
  type ThemeChoice,
} from '@/lib/theme'

const themeChoices = [
  'light',
  'dark',
  'system',
] as const satisfies readonly ThemeChoice[]

const sections = [
  {
    to: '/einstellungen/ki',
    warning: 'ki',
    section: 'ai',
  },
  {
    to: '/einstellungen/scanner',
    warning: 'scanner',
    section: 'scanner',
  },
  {
    to: '/einstellungen/speicher',
    warning: 'speicher',
    section: 'storage',
  },
  {
    to: filingRulesPath,
    section: 'filingRules',
  },
  {
    to: '/einstellungen/kalender',
    warning: 'kalender',
    section: 'calendar',
  },
  {
    to: '/einstellungen/konten',
    section: 'accounts',
  },
  {
    to: '/einstellungen/status',
    warning: 'status',
    section: 'status',
  },
  {
    to: '/einstellungen/ueber',
    section: 'about',
  },
] as const satisfies readonly {
  to: string
  section: string
  warning?: WarningSection
}[]

function LanguageSetting() {
  const { t } = useTranslation()
  const client = useQueryClient()
  const options = accountLanguageOptions(client)
  // The cache already has the saved value when a write settles. The layout's
  // query observer also re-renders this page when a later read changes it.
  const saved = client.getQueryData(options.queryKey)?.language ?? null
  const setting = useInstantSave({
    saved,
    save: (code) => saveAccountLanguage(client, code),
    reload: async () => {
      const current = await reloadSavedQuery(client, options)
      if (current.language !== saved) {
        if (current.language === null) saveDeviceLanguage(null)
        await applyAccountLanguage(current.language)
      }
    },
    successText: () => i18n.t('saveNotice.saved'),
    keptText: () => i18n.t('settings:overview.appearance.languageUnchanged'),
  })
  const choices = [
    { code: null, name: t('language.sameAsBrowser') },
    ...availableLanguages(),
  ]

  return (
    <div className="grid gap-1">
      <fieldset
        className="flex min-w-0 flex-wrap gap-x-4 aria-disabled:opacity-50"
        aria-disabled={setting.blocked || undefined}
        aria-busy={setting.pending || undefined}
      >
        <legend className="mb-1 text-sm font-medium">
          {t('language.label')}
        </legend>
        {choices.map(({ code, name }) => (
          <label
            key={code ?? 'device'}
            className="flex min-h-8 items-center gap-2 text-sm"
          >
            <input
              type="radio"
              name="language"
              value={code ?? ''}
              checked={setting.value === code}
              onChange={(event) =>
                void setting.change(code, event.currentTarget)
              }
              className="size-4 accent-primary"
            />
            <span lang={code ?? undefined}>{name}</span>
          </label>
        ))}
      </fieldset>
      <InstantSaveNote {...setting} />
    </div>
  )
}

export function SettingsOverviewPage() {
  const { t } = useTranslation(['settings', 'common'])
  const warnings = useSettingsWarnings()
  const language = useOutletContext<ReturnType<
    typeof useAccountLanguage
  > | null>()
  const [theme, setTheme] = useState(appliedThemeChoice)
  const themeHint = useId()
  return (
    <main className="mx-auto grid w-full max-w-page gap-5 px-4 py-6">
      <h1 className="text-2xl font-semibold">
        {t('common:navigation.settings')}
      </h1>
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" role="list">
        {sections.map((entry) => (
          <li key={entry.to}>
            <Link
              to={entry.to}
              className="flex h-full items-start justify-between gap-4 rounded-xl border border-frame bg-card px-5 py-4 text-card-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:px-6"
            >
              <span className="grid gap-1">
                <span className="font-bold">
                  {t(`overview.sections.${entry.section}.title`)}
                </span>{' '}
                <span className="text-sm text-muted-foreground">
                  {t(`overview.sections.${entry.section}.description`)}
                </span>{' '}
                {'warning' in entry && warnings.includes(entry.warning) && (
                  <span className="flex items-center gap-1.5 text-sm font-medium text-amber-800">
                    <span
                      aria-hidden="true"
                      className="size-2 rounded-full bg-amber-500"
                    />
                    {t('overview.sectionNotice')}
                  </span>
                )}
              </span>
              <ArrowRightIcon
                aria-hidden="true"
                className="mt-1 size-4 shrink-0"
              />
            </Link>
          </li>
        ))}
      </ul>
      <section className="grid gap-3 rounded-xl border border-frame bg-card px-5 py-4 text-card-foreground sm:px-6">
        <h2 className="font-bold">{t('overview.appearance.title')}</h2>
        <fieldset
          className="flex min-w-0 flex-wrap gap-x-4"
          aria-describedby={themeHint}
        >
          <legend className="mb-1 text-sm font-medium">
            {t('overview.appearance.theme')}
          </legend>
          <p id={themeHint} className="w-full text-sm text-muted-foreground">
            {t('overview.appearance.deviceOnly')}
          </p>
          {themeChoices.map((value) => (
            <label
              key={value}
              className="flex min-h-8 items-center gap-2 text-sm"
            >
              <input
                type="radio"
                name="theme"
                value={value}
                checked={theme === value}
                onChange={() => {
                  setTheme(value)
                  saveThemeChoice(value)
                }}
                className="size-4 accent-primary"
              />
              {t(`overview.appearance.${value}`)}
            </label>
          ))}
        </fieldset>
        {language?.data ? (
          <LanguageSetting />
        ) : language?.isError ? (
          <FormError message={errorMessage(language.error)} />
        ) : language?.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t('overview.appearance.languageLoading')}
          </p>
        ) : null}
      </section>
    </main>
  )
}
