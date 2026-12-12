import { asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import {
  createAnthropicExtractor,
  createOpenAiExtractor,
} from '../src/analysis/index.js'
import { Secret } from '../src/config.js'
import { contracts, documents, payments, senders } from '../src/db/schema.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { fakeAnthropic, message } from './fake-anthropic.js'
import { openAiResponse } from './fake-openai.js'
import { letters } from './letters/letters.js'

type JsonSchema = Record<string, unknown>

/** Follows a local reference ("#/$defs/…") to the schema it names. */
function resolve(schema: JsonSchema, root: JsonSchema): JsonSchema {
  let node = schema
  for (let hops = 0; typeof node.$ref === 'string' && hops < 20; hops += 1) {
    const path = node.$ref.replace(/^#\//u, '').split('/')
    node = path.reduce<JsonSchema>(
      (current, key) => (current[key] ?? {}) as JsonSchema,
      root,
    )
  }
  return node
}

/** Walks every property schema of a JSON schema, nested ones included. */
function* propertySchemas(
  schema: unknown,
  depth = 1,
  root = schema as JsonSchema,
): Generator<{ schema: JsonSchema; required: boolean; depth: number }> {
  if (typeof schema !== 'object' || schema === null || depth > 20) return
  const node = resolve(schema as JsonSchema, root)
  const properties = (node.properties ?? {}) as Record<string, JsonSchema>
  const required = new Set((node.required ?? []) as string[])
  for (const [name, property] of Object.entries(properties)) {
    yield {
      schema: resolve(property, root),
      required: required.has(name),
      depth,
    }
    yield* propertySchemas(property, depth + 1, root)
  }
  for (const branch of (node.anyOf ?? []) as unknown[])
    yield* propertySchemas(branch, depth, root)
  if (node.items) yield* propertySchemas(node.items, depth, root)
}

function* objectSchemas(
  schema: unknown,
  root = schema as JsonSchema,
  depth = 0,
): Generator<JsonSchema> {
  if (typeof schema !== 'object' || schema === null || depth > 20) return
  const node = resolve(schema as JsonSchema, root)
  if (node.type === 'object') yield node
  for (const property of Object.values(
    (node.properties ?? {}) as Record<string, unknown>,
  ))
    yield* objectSchemas(property, root, depth + 1)
  for (const branch of (node.anyOf ?? []) as unknown[])
    yield* objectSchemas(branch, root, depth + 1)
  if (node.items) yield* objectSchemas(node.items, root, depth + 1)
}

function hasUnionType(schema: JsonSchema) {
  return Array.isArray(schema.anyOf) || Array.isArray(schema.type)
}

function* keywords(schema: unknown): Generator<string> {
  if (typeof schema !== 'object' || schema === null) return
  if (Array.isArray(schema)) {
    for (const item of schema as unknown[]) yield* keywords(item)
    return
  }
  for (const [key, value] of Object.entries(schema)) {
    yield key
    // Property names are not keywords.
    if (key === 'properties')
      for (const property of Object.values(value as object))
        yield* keywords(property)
    else yield* keywords(value)
  }
}

async function sentAnthropicSchema(): Promise<JsonSchema> {
  const fake = fakeAnthropic(message(letters.rechnung.expected))
  const extractor = createAnthropicExtractor({
    apiKey: new Secret(dummyKey),
    model: 'claude-opus-5-5',
    fetch: fake.fetch,
  })
  await extractor.extract(Buffer.from('%PDF-1.7 erfunden'))
  const body = fake.calls[0]!.body as {
    output_config: { format: { type: string; schema: JsonSchema } }
  }
  expect(body.output_config.format.type).toBe('json_schema')
  return body.output_config.format.schema
}

async function sentOpenAiSchema(): Promise<JsonSchema> {
  const fake = fakeAnthropic(openAiResponse(letters.rechnung.expected))
  const extractor = createOpenAiExtractor({
    apiKey: new Secret(dummyKey),
    model: 'gpt-6.2-astra',
    fetch: fake.fetch,
  })
  await extractor.extract(Buffer.from('%PDF-1.7 erfunden'))
  const body = fake.calls[0]!.body as {
    text: { format: { type: string; strict: boolean; schema: JsonSchema } }
  }
  expect(body.text.format).toMatchObject({ type: 'json_schema', strict: true })
  return body.text.format.schema
}

it.each([
  ['Anthropic', sentAnthropicSchema],
  ['OpenAI', sentOpenAiSchema],
] as const)(
  'requires the exact task fields in the schema sent to %s',
  async (_provider, sentSchema) => {
    const root = await sentSchema()
    const schema = resolve(root, root)
    expect(schema.required).toContain('tasks')
    const tasks = resolve(
      (schema.properties as Record<string, JsonSchema>).tasks!,
      root,
    )
    expect(tasks.type).toBe('array')
    const item = resolve(tasks.items as JsonSchema, root)
    expect(item.type).toBe('object')
    expect(item.additionalProperties).toBe(false)
    expect([...(item.required as string[])].sort()).toEqual([
      'due_date',
      'due_date_uncertain',
      'due_time',
      'kind',
      'place',
      'title',
    ])
    const properties = item.properties as Record<string, JsonSchema>
    expect(Object.keys(properties).sort()).toEqual([
      'due_date',
      'due_date_uncertain',
      'due_time',
      'kind',
      'place',
      'title',
    ])
    expect(resolve(properties.kind!, root).enum).toEqual([
      'termin',
      'frist',
      'einreichen',
      'entscheiden',
      'sonstiges',
    ])
    expect(resolve(properties.due_date_uncertain!, root).type).toBe('boolean')
    for (const field of ['due_date', 'due_time', 'place', 'title'])
      expect(resolve(properties[field]!, root).type).toBe('string')
  },
)

describe('the JSON schema sent to Anthropic', () => {
  // Limits from https://platform.claude.com/docs/en/build-with-claude/structured-outputs,
  // "Schema complexity limits" (checked 2026-11-22).
  it('stays within the documented limits for union types and optional parameters', async () => {
    const schema = await sentAnthropicSchema()
    const properties = [...propertySchemas(schema)]
    const unions = properties.filter((p) => hasUnionType(p.schema)).length
    const optional = properties.filter((p) => !p.required).length
    expect(unions).toBeLessThanOrEqual(16)
    expect(optional).toBeLessThanOrEqual(24)
    // Issue #63 asks for a clear margin: at most about 8 union parameters.
    expect(unions).toBeLessThanOrEqual(8)
    expect(unions).toBe(3)
    expect(optional).toBe(0)
  })

  it('uses no JSON schema feature the documentation lists as unsupported', async () => {
    const schema = await sentAnthropicSchema()
    const unsupported = [
      'oneOf',
      'not',
      'minimum',
      'maximum',
      'exclusiveMinimum',
      'exclusiveMaximum',
      'multipleOf',
      'minLength',
      'maxLength',
      'maxItems',
    ]
    expect(
      [...keywords(schema)].filter((k) => unsupported.includes(k)),
    ).toEqual([])
    for (const object of objectSchemas(schema))
      expect(object.additionalProperties).toBe(false)
    // anyOf must not share a schema object with "type" or "properties".
    for (const { schema: property } of propertySchemas(schema))
      if (property.anyOf)
        expect(
          Object.keys(property).filter(
            (k) => k === 'type' || k === 'properties',
          ),
        ).toEqual([])
  })
})

describe('the JSON schema sent to OpenAI', () => {
  // Limits from https://developers.openai.com/api/docs/guides/structured-outputs,
  // "Supported schemas" (checked 2026-11-22). OpenAI has no limit on unions.
  it('stays within the documented limits of strict mode', async () => {
    const schema = await sentOpenAiSchema()
    const properties = [...propertySchemas(schema)]
    expect(properties.filter((p) => !p.required)).toEqual([])
    expect(properties.length).toBeLessThanOrEqual(5000)
    expect(Math.max(...properties.map((p) => p.depth))).toBeLessThanOrEqual(10)
    const enumValues = properties.flatMap((p) => {
      const values = [p.schema.enum, p.schema.items].flatMap((v) =>
        Array.isArray(v) ? v : ((v as JsonSchema | undefined)?.enum ?? []),
      )
      return values as unknown[]
    })
    expect(enumValues.length).toBeLessThanOrEqual(1000)
    for (const object of objectSchemas(schema))
      expect(object.additionalProperties).toBe(false)
  })
})

// A wire answer as the providers return it: absent text values are empty
// (or, against the instructions, blank) strings.
const wireAnswer = {
  sender_name: '',
  sender_kind: 'versicherung',
  sender_address: '',
  sender_phone: ' ',
  sender_email: '',
  sender_website: '',
  creditor_name: '',
  letter_date: ' ',
  document_type: 'vertrag',
  subject: 'Beitragsanpassung Hausratversicherung',
  summary: 'Die Versicherung kündigt einen neuen Beitrag an.',
  keywords: ['versicherung'],
  folder: '',
  customer_number: '',
  contract_number: 'HR-998877',
  file_number: '',
  invoice_number: '',
  payment: {
    amount: '89.90',
    principal_amount: '',
    currency: '',
    recipient: '',
    iban: '',
    reference: '',
    due_date: '',
    dunning_level: 0,
  },
  contract: {
    kind: 'versicherung',
    title: '',
    contract_number: 'HR-998877',
    premium_amount: '',
    premium_interval: null,
    category: 'versicherung',
    end_date: '',
    notice_period: '',
    next_premium_change: '\t',
  },
  tasks: [
    {
      kind: 'frist',
      title: '  Widerspruch einlegen  ',
      due_date: '',
      due_time: ' ',
      place: '',
      due_date_uncertain: false,
    },
  ],
  uncertain_fields: [],
}

const expectedExtraction = {
  sender_name: null,
  sender_kind: 'versicherung',
  sender_address: null,
  sender_phone: null,
  sender_email: null,
  sender_website: null,
  creditor_name: null,
  letter_date: null,
  document_type: 'vertrag',
  subject: 'Beitragsanpassung Hausratversicherung',
  summary: 'Die Versicherung kündigt einen neuen Beitrag an.',
  keywords: ['versicherung'],
  folder: null,
  customer_number: null,
  contract_number: 'HR-998877',
  file_number: null,
  invoice_number: null,
  payment: {
    amount: '89.90',
    principal_amount: null,
    currency: null,
    recipient: null,
    iban: null,
    reference: null,
    due_date: null,
    dunning_level: 0,
  },
  contract: {
    kind: 'versicherung',
    title: null,
    contract_number: 'HR-998877',
    premium_amount: null,
    premium_interval: null,
    category: 'versicherung',
    end_date: null,
    notice_period: null,
    next_premium_change: null,
  },
  tasks: [
    {
      kind: 'frist',
      title: 'Widerspruch einlegen',
      due_date: null,
      due_time: null,
      place: null,
      due_date_uncertain: false,
    },
  ],
  uncertain_fields: [],
}

describe('an empty text value from the provider', () => {
  it('arrives as "not present" from Anthropic', async () => {
    const fake = fakeAnthropic(() =>
      Response.json({
        id: 'msg_fictional',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [{ type: 'text', text: JSON.stringify(wireAnswer) }],
        stop_reason: 'end_turn',
        stop_details: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      }),
    )
    const extractor = createAnthropicExtractor({
      apiKey: new Secret(dummyKey),
      model: 'claude-opus-5-5',
      fetch: fake.fetch,
    })
    const outcome = await extractor.extract(Buffer.from('%PDF-1.7 erfunden'))
    expect(outcome.result).toEqual(expectedExtraction)
  })

  it('arrives as "not present" from OpenAI', async () => {
    const fake = fakeAnthropic(() =>
      Response.json({
        id: 'resp_fictional',
        object: 'response',
        created_at: 1795300000,
        status: 'completed',
        incomplete_details: null,
        error: null,
        model: 'gpt-6.2-astra',
        output: [
          {
            id: 'msg_fictional',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [
              {
                type: 'output_text',
                text: JSON.stringify(wireAnswer),
                annotations: [],
              },
            ],
          },
        ],
        usage: {
          input_tokens: 10,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 10,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 20,
        },
      }),
    )
    const extractor = createOpenAiExtractor({
      apiKey: new Secret(dummyKey),
      model: 'gpt-6.2-astra',
      fetch: fake.fetch,
    })
    const outcome = await extractor.extract(Buffer.from('%PDF-1.7 erfunden'))
    expect(outcome.result).toEqual(expectedExtraction)
  })

  it('is required: null in a text field makes the answer unusable', async () => {
    const fake = fakeAnthropic(() =>
      Response.json({
        id: 'msg_fictional',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [
          {
            type: 'text',
            text: JSON.stringify({ ...wireAnswer, sender_name: null }),
          },
        ],
        stop_reason: 'end_turn',
        stop_details: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      }),
    )
    const extractor = createAnthropicExtractor({
      apiKey: new Secret(dummyKey),
      model: 'claude-opus-5-5',
      fetch: fake.fetch,
    })
    const outcome = await extractor.extract(Buffer.from('%PDF-1.7 erfunden'))
    expect(outcome.errorCode).toBe('invalid_output')
  })

  it('never lands in the database as an empty string', async () => {
    const f = analysisFixture()
    const doc = f.seed(letters.versicherung)
    f.fake.replies.push(() =>
      Response.json({
        id: 'msg_fictional',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [
          {
            type: 'text',
            // A contract needs a sender, so this answer names one.
            text: JSON.stringify({
              ...wireAnswer,
              sender_name: 'Erfundene Versicherung AG',
            }),
          },
        ],
        stop_reason: 'end_turn',
        stop_details: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      }),
    )
    expect(await f.worker.runOnce()).toBe(1)

    expect(f.getDocument(doc.id)).toMatchObject({
      analysisStatus: 'complete',
      // Without a letter date the day of receipt stands in, marked uncertain
      // (existing rule); a missing currency means EUR, marked uncertain.
      letterDate: '2026-11-21',
      uncertainFields: ['payment.currency', 'letter_date'],
      customerNumber: null,
      contractNumber: 'HR-998877',
      fileNumber: null,
      invoiceNumber: null,
    })
    expect(f.getPayment(doc.id)).toMatchObject({
      amountCents: 8990,
      principalCents: null,
      currency: 'EUR',
      recipient: 'Erfundene Versicherung AG',
      iban: null,
      invalidIban: null,
      referenceText: null,
      dueDate: null,
    })
    expect(
      f.db.select().from(contracts).orderBy(asc(contracts.id)).all(),
    ).toMatchObject([
      {
        title: null,
        contractNumber: 'HR-998877',
        premiumCents: null,
        premiumInterval: null,
        endDate: null,
        noticePeriod: null,
        nextPremiumChange: null,
      },
    ])
    expect(f.db.select({ name: senders.name }).from(senders).all()).toEqual([
      { name: 'Erfundene Versicherung AG' },
    ])

    // No text column of the analysed rows holds an empty string.
    const emptyText = f.sqlite
      .prepare(
        `SELECT
           (SELECT count(*) FROM document WHERE id = ? AND ('' IN (letter_date, subject, customer_number, contract_number, file_number, invoice_number))) +
           (SELECT count(*) FROM payment WHERE document_id = ? AND ('' IN (recipient, iban, invalid_iban, reference_text, due_date, currency))) +
           (SELECT count(*) FROM contract WHERE '' IN (title, contract_number, end_date, notice_period, next_premium_change)) AS n`,
      )
      .get(doc.id, doc.id) as { n: number }
    expect(emptyText.n).toBe(0)
    expect(
      f.db.select().from(documents).where(eq(documents.id, doc.id)).get()
        ?.subject,
    ).toBe('Beitragsanpassung Hausratversicherung')
    expect(f.db.select().from(payments).all()).toHaveLength(1)
  })
})
