import { matchPath } from 'react-router'

export const pageHelpKeys = {
  '/anmelden': 'signIn',
  '/einrichten': 'setup',
  '/zu-erledigen': 'payments',
  '/zu-erledigen/:id': 'payment',
  '/ueberweisungen/:id': 'transfer',
  '/ablage': 'filing',
  '/ablage/:id': 'letter',
  '/papierkorb': 'trash',
  '/teilen': 'share',
  '/vertraege': 'contracts',
  '/vertraege/:id': 'contract',
  '/absender': 'senders',
  '/absender/:id': 'sender',
  '/fragen': 'questions',
  '/einstellungen': 'settings',
  '/einstellungen/ki': 'ai',
  '/einstellungen/scanner': 'scanner',
  '/einstellungen/speicher': 'storage',
  '/einstellungen/ablage-regeln': 'filingRules',
  '/einstellungen/kalender': 'calendar',
  '/einstellungen/konten': 'accounts',
  '/einstellungen/status': 'status',
  '/einstellungen/ueber': 'about',
  '*': 'notFound',
} as const

export type PageHelpKey = (typeof pageHelpKeys)[keyof typeof pageHelpKeys]
type SharedSectionKey = 'installApp' | 'typing'

export const sharedHelpSections: Partial<
  Record<PageHelpKey, readonly SharedSectionKey[]>
> = {
  signIn: ['installApp'],
  settings: ['installApp'],
  share: ['installApp'],
  // Pages with fields for amounts or dates.
  payments: ['typing'],
  payment: ['typing'],
  letter: ['typing'],
  contracts: ['typing'],
  contract: ['typing'],
  sender: ['typing'],
}

export const dialogHelpTopics = [
  'assign',
  'caseAssign',
  'settle',
  'defer',
  'filingRule',
  'photos',
  'transferWithoutLetter',
  'senderMerge',
  'contractMerge',
  'transferUndo',
] as const

export type DialogHelpTopic = (typeof dialogHelpTopics)[number]

const routeHelp = Object.entries(pageHelpKeys).filter(
  ([pattern]) => pattern !== '*',
)

export function findPageHelp(pathname: string): PageHelpKey {
  return (
    routeHelp.find(([path]) => matchPath({ path, end: true }, pathname))?.[1] ??
    'notFound'
  )
}
