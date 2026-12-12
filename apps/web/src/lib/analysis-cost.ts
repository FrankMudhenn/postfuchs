import type { AnalysisCost } from '@postfuchs/shared'
import i18n from 'i18next'
import { formatLocale } from '@/lib/i18n'

const usdFormats = new Map<string, Intl.NumberFormat>()

function usd() {
  const locale = formatLocale()
  let format = usdFormats.get(locale)
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'USD',
    })
    usdFormats.set(locale, format)
  }
  return format
}

export function formatMicroUsd(microUsd: number) {
  const cents = (BigInt(microUsd) + 5_000n) / 10_000n
  if (microUsd > 0 && cents === 0n)
    return i18n.t('ai:costs.below', { amount: usd().format(0.01) })
  return usd().format(Number(cents) / 100)
}

export function formatAnalysisCost({
  knownMicroUsd,
  unknownRuns,
  pricedRuns,
}: AnalysisCost) {
  if (unknownRuns === 0) return formatMicroUsd(knownMicroUsd)

  const withoutPrice = i18n.t('ai:costs.withoutPrice', { count: unknownRuns })
  if (pricedRuns === 0) return i18n.t('ai:costs.unknown', { withoutPrice })
  const cents = BigInt(knownMicroUsd) / 10_000n
  return i18n.t('ai:costs.minimum', {
    amount: usd().format(Number(cents) / 100),
    withoutPrice,
  })
}
