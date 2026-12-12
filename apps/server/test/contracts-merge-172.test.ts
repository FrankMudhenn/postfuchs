import type {
  ContractDetail,
  ContractUpdate,
  DocumentDetail,
} from '@postfuchs/shared'
import { expect, it, onTestFinished } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { buildApp } from '../src/app.js'
import { analysisFixture } from './analysis-fixture.js'
import { apiClient } from './api-client.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

const policy: Extraction = letters.versicherung.expected
const blankDetails = {
  ...policy.contract!,
  title: null,
  contract_number: null,
  premium_amount: null,
  premium_interval: null,
}

async function start() {
  const f = analysisFixture()
  const app = buildApp(
    f.config,
    { enabled: false },
    {
      analysis: { start: false, fetch: f.fake.fetch },
    },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const client = apiClient(app)
  await client.signUp('vertraege172.test', 'synthetic-contract-password-172')

  async function analyse(
    sender: string,
    details: Partial<NonNullable<Extraction['contract']>> = {},
    uncertain_fields: Extraction['uncertain_fields'] = [],
  ) {
    const letter = f.seed({ lines: ['Erfundener Vertragsbrief.'] })
    f.fake.replies.push(
      message({
        ...policy,
        sender_name: sender,
        contract_number: null,
        contract: { ...blankDetails, ...details },
        uncertain_fields,
      }),
    )
    expect(await f.worker.runOnce()).toBe(1)
    const response = await client.send('GET', `/api/documents/${letter.id}`)
    expect(response.statusCode, response.body).toBe(200)
    const document = response.json<DocumentDetail>()
    expect(document.analysisStatus).toBe('complete')
    expect(document.contracts).toHaveLength(1)
    return document.contracts[0]!.id
  }

  async function update(id: number, body: ContractUpdate) {
    const response = await client.send('PATCH', `/api/contracts/${id}`, body)
    expect(response.statusCode, response.body).toBe(200)
    return response.json<ContractDetail>()
  }

  async function merge(target: number, sourceId: number) {
    const response = await client.send(
      'POST',
      `/api/contracts/${target}/merge`,
      { sourceId },
    )
    expect(response.statusCode, response.body).toBe(200)
    return response.json<ContractDetail>()
  }

  return { analyse, update, merge, sqlite: f.sqlite }
}

it('takes missing contract details and the recorded end date from the duplicate', async () => {
  const t = await start()
  const target = await t.analyse('Musterpolice Nord', {
    premium_interval: 'monatlich',
  })
  const source = await t.analyse('Musterpolice Süd', {
    title: 'Haushalt',
    contract_number: 'HV-172',
    premium_amount: '42.00',
    premium_interval: 'jährlich',
    end_date: '2027-12-31',
    notice_period: '3 Monate',
    next_premium_change: '2027-01-01',
  })
  await t.update(source, { endedOn: '2027-12-31' })

  expect(await t.merge(target, source)).toMatchObject({
    title: 'Haushalt',
    contractNumber: 'HV-172',
    premiumCents: 4200,
    premiumInterval: 'jährlich',
    endDate: '2027-12-31',
    noticePeriod: '3 Monate',
    nextPremiumChange: '2027-01-01',
    endedOn: '2027-12-31',
    userFields: [],
    uncertainFields: [],
  })
})

it('keeps equal manual details protected, including a deliberately cleared field', async () => {
  const t = await start()
  const target = await t.analyse(
    'Musterpolice Nord',
    { contract_number: 'HV-172' },
    ['contract.contract_number'],
  )
  const source = await t.analyse('Musterpolice Süd', {
    title: 'Haushalt',
    premium_amount: '42.00',
    premium_interval: 'jährlich',
    end_date: '2027-12-31',
    notice_period: '3 Monate',
    next_premium_change: '2027-01-01',
  })
  await t.update(source, {
    contractNumber: 'HV-172',
    noticePeriod: null,
    providerName: 'Musterpolice Nord',
    category: 'versicherung',
    endedOn: '2027-12-31',
  })

  const merged = await t.merge(target, source)
  expect(merged).toMatchObject({
    title: 'Haushalt',
    provider: { name: 'Musterpolice Nord' },
    category: 'versicherung',
    contractNumber: 'HV-172',
    premiumCents: 4200,
    premiumInterval: 'jährlich',
    endDate: '2027-12-31',
    noticePeriod: null,
    nextPremiumChange: '2027-01-01',
    endedOn: '2027-12-31',
  })
  expect
    .soft(merged.userFields)
    .toEqual(['category', 'provider', 'contract_number', 'notice_period'])
  expect(merged.uncertainFields).toEqual([])
})

it('carries the protection of a monthly interval on its own', async () => {
  const t = await start()
  const target = await t.analyse('Musterpolice Nord')
  const source = await t.analyse('Musterpolice Süd')
  await t.update(source, { premiumInterval: 'monatlich' })

  const merged = await t.merge(target, source)
  expect(merged).toMatchObject({
    premiumCents: null,
    premiumInterval: 'monatlich',
  })
  expect(merged.userFields).toEqual(['premium'])
})

it('clears stale uncertainty when taking over a confirmed premium', async () => {
  const t = await start()
  const target = await t.analyse('Musterpolice Nord')
  const source = await t.analyse('Musterpolice Süd')
  // A stored flag can outlive the reading it originally described.
  t.sqlite
    .prepare('UPDATE contract SET uncertain_fields = ? WHERE id = ?')
    .run('["premium"]', target)
  await t.update(source, { premiumCents: 4200, premiumInterval: 'jährlich' })

  const merged = await t.merge(target, source)
  expect(merged).toMatchObject({
    premiumCents: 4200,
    premiumInterval: 'jährlich',
    userFields: ['premium'],
  })
  expect(merged.uncertainFields).toEqual([])
})

it('keeps the target markings for conflicts and for equal uncertain readings', async () => {
  const t = await start()
  const target = await t.analyse('Musterpolice Nord', {
    contract_number: 'HV-1',
    premium_amount: '42.00',
    premium_interval: 'jährlich',
    end_date: '2027-12-31',
  })
  const source = await t.analyse(
    'Musterpolice Süd',
    { end_date: '2027-12-31' },
    ['contract.end_date'],
  )
  await t.update(source, {
    contractNumber: 'HV-2',
    premiumCents: 4200,
    premiumInterval: 'monatlich',
    providerName: 'Musterpolice West',
    category: 'energie',
  })

  expect(await t.merge(target, source)).toMatchObject({
    provider: { name: 'Musterpolice Nord' },
    category: 'versicherung',
    contractNumber: 'HV-1',
    premiumCents: 4200,
    premiumInterval: 'jährlich',
    endDate: '2027-12-31',
    userFields: [],
    uncertainFields: [],
  })
})

it('keeps the details entered or cleared on the target, including the whole premium', async () => {
  const t = await start()
  const target = await t.analyse('Musterpolice Nord')
  const source = await t.analyse('Musterpolice Süd', {
    title: 'Haushalt',
    premium_amount: '42.00',
    premium_interval: 'jährlich',
    notice_period: '3 Monate',
  })
  await t.update(target, {
    title: 'Wohnung',
    noticePeriod: null,
    premiumInterval: 'monatlich',
  })

  expect(await t.merge(target, source)).toMatchObject({
    title: 'Wohnung',
    noticePeriod: null,
    premiumCents: null,
    premiumInterval: 'monatlich',
    userFields: ['title', 'premium', 'notice_period'],
  })
})
