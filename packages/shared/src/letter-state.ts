import { z } from 'zod'

const idSchema = z.int().positive()
const daySchema = z.iso.date().nullable()

export const letterStateSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('payment_open'),
      paymentId: idSchema,
      deferredUntil: daySchema,
    }),
    z.strictObject({
      kind: z.literal('task_open'),
      taskId: idSchema,
      taskDocumentId: idSchema,
      deferredUntil: daySchema,
    }),
    z.strictObject({ kind: z.literal('replaced'), caseOpen: z.boolean() }),
    z.strictObject({ kind: z.literal('done'), doneOn: daySchema }),
  ])
  .nullable()

export type LetterState = z.infer<typeof letterStateSchema>
