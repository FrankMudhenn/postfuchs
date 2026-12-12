import { z } from 'zod'

export const documentTypes = [
  'rechnung',
  'mahnung',
  'bescheid',
  'vertrag',
  'info',
  'werbung',
  'sonstiges',
] as const
export const documentTypeSchema = z.enum(documentTypes)
export type DocumentType = z.infer<typeof documentTypeSchema>

export const documentTypeLabels: Record<DocumentType, string> = {
  rechnung: 'Rechnung',
  mahnung: 'Mahnung',
  bescheid: 'Bescheid',
  vertrag: 'Vertrag',
  info: 'Info',
  werbung: 'Werbung',
  sonstiges: 'Sonstiges',
}
