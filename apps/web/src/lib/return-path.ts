import i18n from 'i18next'

/**
 * The way back from a payment opened from the filing (#86): to the letter,
 * or to the filing list with its filters and the letter in view. A contract
 * or sender page can be the starting point as well (#280).
 *
 * Router state comes from the browser history, so it is checked before use.
 * Targets are built from fixed paths and checked ids only, never taken as a
 * whole from the state, so "Zurück" always stays inside the app.
 *
 * `returnTo` on a letter is either the filters of the filing (a string) or
 * the contract or sender page the letter was opened from.
 */

/** A contract or sender page that opened a letter, its task or payment. */
export type ReturnPage = { contractId: number } | { senderId: number }

function returnPage(value: unknown): ReturnPage | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { contractId, senderId } = value as Record<string, unknown>
  if (isId(contractId)) return { contractId }
  if (isId(senderId)) return { senderId }
  return undefined
}

function pageBackLink(value: unknown) {
  const page = returnPage(value)
  if (!page) return undefined
  return 'contractId' in page
    ? {
        to: `/vertraege/${page.contractId}`,
        label: i18n.t('letter:page.backToContract'),
      }
    : {
        to: `/absender/${page.senderId}`,
        label: i18n.t('letter:page.backToSender'),
      }
}

/** The filing list with the filters a letter was opened with. */
export function filingPath(returnTo: unknown) {
  return typeof returnTo === 'string' && returnTo
    ? `/ablage?${returnTo}`
    : '/ablage'
}

/** Where "Zurück" on a letter leads. */
export function letterBackLink(returnTo: unknown) {
  return (
    pageBackLink(returnTo) ?? {
      to: filingPath(returnTo),
      label: i18n.t('letter:page.backToArchive'),
    }
  )
}

/** State for links from a contract or sender page to a letter, its task or payment. */
export function fromPage(page: ReturnPage) {
  return { returnTo: page, origin: { page } }
}

/** State for a link from a letter to one of its payments. */
export function fromLetter(letterId: number, returnTo: unknown) {
  return {
    origin: {
      letterId,
      returnTo:
        typeof returnTo === 'string' ? returnTo : (returnPage(returnTo) ?? ''),
    },
  }
}

/** State for a link from a row of the filing list to its payment. */
export function fromFiling(filters: string, letterId: number) {
  return { origin: { filing: filters, letterId } }
}

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Where "Zurück" on a payment leads, or undefined for the default. */
export function paymentBackLink(state: unknown) {
  if (typeof state !== 'object' || state === null) return undefined
  const origin = (state as { origin?: unknown }).origin
  if (typeof origin !== 'object' || origin === null) return undefined
  const { letterId, returnTo, filing, page } = origin as Record<string, unknown>
  const toPage = pageBackLink(page)
  if (toPage) return { ...toPage, state: undefined }
  if (!isId(letterId)) return undefined
  if (typeof filing === 'string')
    return {
      to: filing ? `/ablage?${filing}` : '/ablage',
      state: { letterId },
      label: i18n.t('letter:page.backToArchive'),
    }
  const letterReturn =
    typeof returnTo === 'string' ? returnTo : returnPage(returnTo)
  if (letterReturn !== undefined)
    return {
      to: `/ablage/${letterId}`,
      state: { returnTo: letterReturn },
      label: i18n.t('filing:returnPath.letter'),
    }
  return undefined
}

/** The letter to bring back into view when returning to the filing. */
export function returningLetter(state: unknown) {
  if (typeof state !== 'object' || state === null) return undefined
  const { letterId } = state as { letterId?: unknown }
  return isId(letterId) ? letterId : undefined
}
