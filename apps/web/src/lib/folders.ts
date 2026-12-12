import {
  fileDocumentResponseSchema,
  fileDocumentSchema,
  fileDocumentsResponseSchema,
  fileDocumentsSchema,
  folderCreatedSchema,
  folderCreateSchema,
  folderPreviewInputSchema,
  folderPreviewSchema,
  folderRestoreSchema,
  folderUpdateSchema,
  shelfSchema,
  shelfStarterSchema,
  documentTypeSchema,
  type FilingRule,
  type FolderColor,
  type FolderCreate,
  type FolderRestore,
  type FolderUpdate,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { apiFetch, parseResponse } from '@/lib/api'
import { documentsKey, documentTypeLabel } from '@/lib/documents'
import { createFilingRule } from '@/lib/filing-rules'

const colorKeys = {
  blau: 'blue',
  gruen: 'green',
  rot: 'red',
  gelb: 'yellow',
  orange: 'orange',
  lila: 'purple',
  tuerkis: 'turquoise',
  grau: 'grey',
} as const satisfies Record<FolderColor, string>

export function folderColorLabels(color: FolderColor) {
  return i18n.t(`filing:folderColors.${colorKeys[color]}`)
}

export function unfiledTitle() {
  return i18n.t('letter:folders.unfiled')
}

export function allLettersTitle() {
  return i18n.t('filing:shelf.allLetters')
}
type RuleLabel = Pick<FilingRule, 'label' | 'kind' | 'value'>

/**
 * A rule in the active language, built from its kind and value. An answer
 * without them (an older server) keeps the server's German label.
 */
export function filingRuleLabel({ label, kind, value }: RuleLabel) {
  if (kind === null || value === null) return label
  if (kind === 'sender')
    return i18n.t('filing:rules.senderLabel', { name: value })
  if (kind === 'contract')
    return i18n.t('filing:rules.contractLabel', { name: value })
  const type = documentTypeSchema.safeParse(value).data
  return type
    ? i18n.t('filing:rules.typeLabel', { type: documentTypeLabel(type) })
    : label
}

export const dragType = 'application/x-postfuchs-document'

const trayStorageKey = 'postfuchs.ablage.fach'

export function defaultFilingSearch() {
  const search = new URLSearchParams({ ordner: 'ohne' })
  try {
    if (localStorage.getItem(trayStorageKey) === 'alle')
      search.set('ordner', 'alle')
  } catch {
    return new URLSearchParams({ ordner: 'ohne' })
  }
  return search
}

export function rememberFilingTray(tray: 'ohne' | 'alle') {
  try {
    localStorage.setItem(trayStorageKey, tray)
  } catch {
    // The address still works when storage is disabled.
  }
}

export function shelfQuery(client: QueryClient) {
  return queryOptions({
    // Counts and years also change when a letter changes or goes in the trash.
    queryKey: [...documentsKey, 'shelf'],
    queryFn: async ({ signal }) =>
      parseResponse(
        shelfSchema,
        await apiFetch(client, '/api/folders', { signal }),
      ),
  })
}

export function shelfStarterQuery(client: QueryClient) {
  return queryOptions({
    queryKey: [...documentsKey, 'shelf-starter'],
    queryFn: async ({ signal }) =>
      parseResponse(
        shelfStarterSchema,
        await apiFetch(client, '/api/shelf/starter', { signal }),
      ),
  })
}

export const folderActions = {
  setUp: async (client: QueryClient, folders?: FolderCreate[]) =>
    apiFetch(client, '/api/shelf/set-up', {
      method: 'POST',
      body: folders === undefined ? undefined : { folders },
    }),
  file: async (client: QueryClient, documentId: number, folderIds: number[]) =>
    parseResponse(
      fileDocumentResponseSchema,
      await apiFetch(client, `/api/documents/${documentId}/folders`, {
        method: 'POST',
        body: fileDocumentSchema.parse({ folderIds }),
      }),
    ),
  fileMany: async (
    client: QueryClient,
    documentIds: number[],
    folderIds: number[],
  ) =>
    parseResponse(
      fileDocumentsResponseSchema,
      await apiFetch(client, '/api/folders/file', {
        method: 'POST',
        body: fileDocumentsSchema.parse({ documentIds, folderIds }),
      }),
    ),
  remove: async (client: QueryClient, documentId: number, folderId: number) =>
    apiFetch(client, `/api/documents/${documentId}/folders/${folderId}`, {
      method: 'DELETE',
    }),
  allowAgain: async (
    client: QueryClient,
    documentId: number,
    folderId: number,
  ) =>
    apiFetch(client, `/api/documents/${documentId}/folders/${folderId}/allow`, {
      method: 'POST',
    }),
  makeSenderRule: (client: QueryClient, senderId: number, folderId: number) =>
    createFilingRule(client, { condition: { senderId }, folderId }),
  declineSenderRule: async (client: QueryClient, senderId: number) =>
    apiFetch(client, `/api/senders/${senderId}/folder-rule-declined`, {
      method: 'POST',
    }),
  previewCreate: async (client: QueryClient, name: string) =>
    parseResponse(
      folderPreviewSchema,
      await apiFetch(client, '/api/folders/preview', {
        method: 'POST',
        body: folderPreviewInputSchema.parse({ name }),
      }),
    ),
  create: async (client: QueryClient, folder: FolderCreate) =>
    parseResponse(
      folderCreatedSchema,
      await apiFetch(client, '/api/folders', {
        method: 'POST',
        body: folderCreateSchema.parse(folder),
      }),
    ),
  update: async (client: QueryClient, id: number, update: FolderUpdate) =>
    apiFetch(client, `/api/folders/${id}`, {
      method: 'PATCH',
      body: folderUpdateSchema.parse(update),
    }),
  previewDissolve: async (client: QueryClient, id: number) =>
    parseResponse(
      folderPreviewSchema,
      await apiFetch(client, `/api/folders/${id}/dissolve/preview`, {
        method: 'POST',
      }),
    ),
  dissolve: async (client: QueryClient, id: number) =>
    apiFetch(client, `/api/folders/${id}/dissolve`, { method: 'POST' }),
  restore: async (client: QueryClient, id: number, folder: FolderRestore) =>
    apiFetch(client, `/api/folders/${id}/restore`, {
      method: 'POST',
      body: folderRestoreSchema.parse(folder),
    }),
}
