import { z } from 'zod'
import { documentTypeSchema } from './document-types.js'

// Folders (#113): a folder is a tag that stands on the shelf. A letter may
// lie in several folders. Letters without a folder are "Lose Blätter".
//
// PostFuchs files a letter by itself, from the first of these levels that
// names a folder: the folders of the other letters of its case (as filed by
// hand or by a rule), the user's filing rules, the analysis' suggestion.
// The user adds to that, folder by folder: a folder added by hand stays, a
// folder taken out by hand stays out; PostFuchs keeps managing the others.

const idSchema = z.int().positive()
const positionSchema = z.int()

export const folderIdParamsSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[1-9][0-9]{0,14}$/u)
    .transform(Number)
    .pipe(idSchema),
})

/** Colours of a folder's spine; the web app maps them to its palette. */
export const folderColors = [
  'blau',
  'gruen',
  'rot',
  'gelb',
  'orange',
  'lila',
  'tuerkis',
  'grau',
] as const
const folderColorSchema = z.enum(folderColors)
export type FolderColor = z.infer<typeof folderColorSchema>

export const starterFolders = [
  { name: 'Haus und Wohnen', color: 'gruen' },
  { name: 'Auto und Verkehr', color: 'blau' },
  { name: 'Versicherungen', color: 'lila' },
  { name: 'Bank und Finanzen', color: 'tuerkis' },
  { name: 'Steuer', color: 'gelb' },
  { name: 'Gesundheit', color: 'rot' },
  { name: 'Haustiere', color: 'orange' },
  { name: 'Arbeit und Rente', color: 'blau' },
  { name: 'Behörden', color: 'grau' },
  { name: 'Verträge und Abos', color: 'lila' },
  { name: 'Sonstiges', color: 'grau' },
] as const satisfies readonly { name: string; color: FolderColor }[]

/** How PostFuchs put a letter into a folder; absent when the user did. */
export const filingSources = ['case', 'rule', 'ai'] as const
export const filingSourceSchema = z.enum(filingSources)
export type FilingSource = z.infer<typeof filingSourceSchema>

export const folderRefSchema = z.strictObject({
  id: idSchema,
  name: z.string(),
  color: folderColorSchema,
})
export type FolderRef = z.infer<typeof folderRefSchema>

const filingRuleLabelSchema = z.strictObject({
  id: idSchema,
  label: z.string(),
  // Missing in an answer of an older server: null, the label stands.
  kind: z.enum(['sender', 'contract', 'documentType']).nullable().catch(null),
  value: z.string().nullable().catch(null),
})

export const documentFolderSchema = folderRefSchema.extend({
  filedBy: z.enum(['user', ...filingSources]),
  rule: filingRuleLabelSchema.nullable(),
})
export const removedFolderSchema = folderRefSchema.pick({
  id: true,
  name: true,
})

export const maxFoldersPerFiling = 20
export const fileDocumentSchema = z.strictObject({
  folderIds: z.array(idSchema).min(1).max(maxFoldersPerFiling),
})
export const maxDocumentsPerFiling = 50
export const fileDocumentsSchema = fileDocumentSchema.extend({
  documentIds: z.array(idSchema).min(1).max(maxDocumentsPerFiling),
})
export const fileDocumentsResponseSchema = z.strictObject({
  filed: z.int().positive(),
})
const ruleOfferSchema = z.strictObject({
  senderId: idSchema,
  senderName: z.string(),
  folderId: idSchema,
  folderName: z.string(),
})
export type RuleOffer = z.infer<typeof ruleOfferSchema>
export const fileDocumentResponseSchema = z.strictObject({
  ruleOffer: ruleOfferSchema.nullable(),
})

/** The most folder names the analysis is shown. */
export const maxSuggestedFolders = 50

export const folderNameSchema = z.string().trim().min(1).max(100)

const letterStatsSchema = z.strictObject({
  letterCount: z.int().nonnegative(),
  years: z.array(
    z.strictObject({
      year: z.string().regex(/^\d{4}$/u),
      letterCount: z.int().positive(),
    }),
  ),
})

export const folderCreateSchema = z.strictObject({
  name: folderNameSchema,
  color: folderColorSchema,
  aiFiling: z.boolean(),
})
export type FolderCreate = z.infer<typeof folderCreateSchema>

export const shelfStarterSchema = z.strictObject({
  starter: z.array(folderCreateSchema.pick({ name: true, color: true })),
  fromTags: z.array(
    z.strictObject({
      name: z.string(),
      letterCount: letterStatsSchema.shape.letterCount,
    }),
  ),
})

export const shelfSetUpSchema = z
  .strictObject({
    folders: z
      .array(folderCreateSchema.extend({ name: z.string().trim().min(1) }))
      .max(30),
  })
  .optional()

export const folderCreatedSchema = z.strictObject({ id: idSchema })
export const folderUpdateSchema = folderCreateSchema.partial().extend({
  position: positionSchema.optional(),
})
export type FolderUpdate = z.infer<typeof folderUpdateSchema>

const folderSchema = folderCreateSchema.extend({
  // A keyword made a folder may be longer than a name typed in.
  name: z.string().min(1),
  id: idSchema,
  position: positionSchema,
  ...letterStatsSchema.shape,
})
export type Folder = z.infer<typeof folderSchema>

export const folderRestoreSchema = folderSchema.pick({
  name: true,
  color: true,
  aiFiling: true,
  position: true,
})
export type FolderRestore = z.infer<typeof folderRestoreSchema>

export const shelfSchema = z.strictObject({
  setUp: z.boolean(),
  folders: z.array(folderSchema),
  unfiled: letterStatsSchema,
  all: letterStatsSchema,
})
export type ShelfData = z.infer<typeof shelfSchema>

export const folderPreviewInputSchema = folderCreateSchema.pick({ name: true })
export const folderPreviewSchema = z.strictObject({
  letters: z.int().nonnegative(),
  nowUnfiled: z.int().nonnegative(),
  newlyFiled: z.int().nonnegative(),
})
export type FolderPreview = z.infer<typeof folderPreviewSchema>

/** How a change to rules or folders would move letters. */
export const filingChangeSchema = z.strictObject({
  documentId: idSchema,
  added: z.array(idSchema),
  removed: z.array(idSchema),
})
export type FilingChange = z.infer<typeof filingChangeSchema>

/** A rule matches on exactly one of sender, contract or letter type. */
const filingRuleConditionSchema = z.union([
  z.strictObject({ senderId: idSchema }),
  z.strictObject({ contractId: idSchema }),
  z.strictObject({ docType: documentTypeSchema }),
])
export type FilingRuleCondition = z.infer<typeof filingRuleConditionSchema>

const filingRuleTargetSchema = z.strictObject({
  condition: filingRuleConditionSchema,
  folderId: idSchema,
})
export const filingRuleCreateSchema = filingRuleTargetSchema.extend({
  enabled: z.boolean().optional(),
})
export type FilingRuleCreate = z.infer<typeof filingRuleCreateSchema>

export const filingRuleCreatedSchema = z.strictObject({ id: idSchema })
export const filingRuleUpdateSchema = filingRuleCreateSchema.partial()
export type FilingRuleUpdate = z.infer<typeof filingRuleUpdateSchema>

export const filingRulePreviewInputSchema = z.union([
  z.strictObject({ create: filingRuleTargetSchema }),
  z.strictObject({ update: filingRuleUpdateSchema.extend({ id: idSchema }) }),
  z.strictObject({ delete: filingRuleCreatedSchema }),
])
export type FilingRulePreviewInput = z.infer<
  typeof filingRulePreviewInputSchema
>

const filingRuleSchema = filingRuleLabelSchema.extend({
  condition: filingRuleConditionSchema,
  folder: folderRefSchema,
  enabled: z.boolean(),
  letterCount: letterStatsSchema.shape.letterCount,
  lastFiledAt: z.iso.datetime().nullable(),
  createdAt: z.string(),
})
export type FilingRule = z.infer<typeof filingRuleSchema>
export const filingRuleListSchema = z.array(filingRuleSchema)
