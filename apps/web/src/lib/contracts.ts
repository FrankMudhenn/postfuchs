import {
  contractDetailSchema,
  contractListSchema,
  documentDetailSchema,
  type ContractCategory,
  type ContractCreate,
  type ContractSummary,
  type ContractUpdate,
  type PremiumInterval,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { readAmount, writeAmount } from '@/lib/amount-input'
import { apiFetch, parseResponse } from '@/lib/api'
import { fetchDetail } from '@/lib/detail-query'
import { documentsKey, writeDocumentDetail } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'

const categoryKeys = {
  versicherung: 'insurance',
  energie: 'energy',
  telekommunikation: 'telecommunications',
  bank: 'bank',
  miete: 'rent',
  sonstiges: 'other',
} as const satisfies Record<ContractCategory, string>

export const categoryLabels: Record<ContractCategory, string> = {
  get versicherung() {
    return i18n.t('contracts:categories.insurance')
  },
  get energie() {
    return i18n.t('contracts:categories.energy')
  },
  get telekommunikation() {
    return i18n.t('contracts:categories.telecommunications')
  },
  get bank() {
    return i18n.t('contracts:categories.bank')
  },
  get miete() {
    return i18n.t('contracts:categories.rent')
  },
  get sonstiges() {
    return i18n.t('contracts:categories.other')
  },
}

export const intervalLabels: Record<PremiumInterval, string> = {
  get monatlich() {
    return i18n.t('contracts:intervals.monthly')
  },
  get vierteljährlich() {
    return i18n.t('contracts:intervals.quarterly')
  },
  get halbjährlich() {
    return i18n.t('contracts:intervals.halfYearly')
  },
  get jährlich() {
    return i18n.t('contracts:intervals.yearly')
  },
  get einmalig() {
    return i18n.t('contracts:intervals.oneOff')
  },
}

const paymentsPerYear: Record<PremiumInterval, number> = {
  monatlich: 12,
  vierteljährlich: 4,
  halbjährlich: 2,
  jährlich: 1,
  einmalig: 0,
}

/** What a contract costs in a year; unknown without amount or interval. */
export function yearlyCents(contract: {
  premiumCents: number | null
  premiumInterval: PremiumInterval | null
}) {
  if (contract.premiumCents === null || contract.premiumInterval === null)
    return null
  return contract.premiumCents * paymentsPerYear[contract.premiumInterval]
}

const currencyFormats = new Map<string, Intl.NumberFormat>()

/** An amount in cents as currency in the active display locale. */
export function formatMoney(cents: number, currency = 'EUR') {
  const locale = formatLocale()
  const key = `${locale}:${currency}`
  let formatter = currencyFormats.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'currency', currency })
    currencyFormats.set(key, formatter)
  }
  return formatter.format(cents / 100)
}

/** Cents for the amount as typed in the display language (see readAmount). */
export function parseAmount(text: string): number | null | 'invalid' {
  return readAmount(text)
}

/** Cents as the user would type them in the display language ("9,90"). */
export function amountInput(cents: number | null) {
  return writeAmount(cents)
}

export function contractTitle(contract: {
  title: string | null
  category: ContractCategory
}) {
  return contract.title ?? categoryLabels[contract.category]
}

/**
 * Matches provider, title, contract number and category ("Art"). The
 * category matches in the display language and in German, so a saved search
 * such as "?q=Versicherung" finds the same contracts in every language.
 */
export function matchesSearch(contract: ContractSummary, query: string) {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean)
  const compact = (value: string) => value.replace(/[\s./-]/gu, '')
  const haystack = [
    contract.provider.name,
    contract.title ?? '',
    categoryLabels[contract.category],
    i18n.t(`contracts:categories.${categoryKeys[contract.category]}`, {
      lng: 'de',
    }),
    contract.contractNumber ?? '',
  ]
    .join(' ')
    .toLowerCase()
  const number = compact(contract.contractNumber?.toLowerCase() ?? '')
  return words.every(
    (word) =>
      haystack.includes(word) ||
      (number !== '' && compact(word) !== '' && number.includes(compact(word))),
  )
}

export const contractsKey = ['contracts'] as const

export function contractListQuery(client: QueryClient) {
  return queryOptions({
    queryKey: [...contractsKey, 'list'],
    queryFn: async ({ signal }) =>
      parseResponse(
        contractListSchema,
        await apiFetch(client, '/api/contracts', { signal }),
      ),
  })
}

export function contractQuery(client: QueryClient, id: number) {
  return queryOptions({
    queryKey: [...contractsKey, 'detail', id],
    queryFn: ({ queryKey, signal }) =>
      fetchDetail(
        client,
        queryKey,
        signal,
        `/api/contracts/${id}`,
        contractDetailSchema,
      ),
  })
}

function refresh(client: QueryClient) {
  void client.invalidateQueries({ queryKey: contractsKey })
}

async function changeContract(
  client: QueryClient,
  path: string,
  method: 'POST' | 'PATCH',
  body: unknown,
) {
  const detail = parseResponse(
    contractDetailSchema,
    await apiFetch(client, path, { method, body }),
  )
  client.setQueryData([...contractsKey, 'detail', detail.id], detail)
  refresh(client)
  // Letter pages show their contracts.
  void client.invalidateQueries({ queryKey: [...documentsKey, 'detail'] })
  return detail
}

async function changeLink(
  client: QueryClient,
  documentId: number,
  contractId: number,
  method: 'PUT' | 'DELETE',
) {
  const detail = await writeDocumentDetail(client, documentId, async () =>
    parseResponse(
      documentDetailSchema,
      await apiFetch(
        client,
        `/api/documents/${documentId}/contracts/${contractId}`,
        { method },
      ),
    ),
  )
  refresh(client)
  return detail
}

export const contractActions = {
  create: (client: QueryClient, contract: ContractCreate) =>
    changeContract(client, '/api/contracts', 'POST', contract),
  update: (client: QueryClient, id: number, update: ContractUpdate) =>
    changeContract(client, `/api/contracts/${id}`, 'PATCH', update),
  merge: (client: QueryClient, id: number, sourceId: number) =>
    changeContract(client, `/api/contracts/${id}/merge`, 'POST', { sourceId }),
  assign: (client: QueryClient, documentId: number, contractId: number) =>
    changeLink(client, documentId, contractId, 'PUT'),
  detach: (client: QueryClient, documentId: number, contractId: number) =>
    changeLink(client, documentId, contractId, 'DELETE'),
}
