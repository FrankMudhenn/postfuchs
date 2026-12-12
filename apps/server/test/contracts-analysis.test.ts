import { asc } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { requestReanalysis } from '../src/analysis/index.js'
import {
  assignContract,
  detachContract,
  mergeContracts,
  updateContract,
} from '../src/contracts/queries.js'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { contractDocuments, contracts } from '../src/db/schema.js'
import { analysisFixture } from './analysis-fixture.js'
import { message } from './fake-anthropic.js'
import { letters } from './letters/letters.js'

// Invented letters only. The insurance letter's contract is "Hausrat-
// versicherung", HR-998877, 9.90 monthly (see letters/letters.ts).
const policy: Extraction = letters.versicherung.expected
const contract = policy.contract!

function allContracts(f: ReturnType<typeof analysisFixture>) {
  return f.db.select().from(contracts).orderBy(asc(contracts.id)).all()
}

function allLinks(f: ReturnType<typeof analysisFixture>) {
  return f.db
    .select()
    .from(contractDocuments)
    .orderBy(
      asc(contractDocuments.contractId),
      asc(contractDocuments.documentId),
    )
    .all()
}

async function analyse(
  f: ReturnType<typeof analysisFixture>,
  reply: Extraction,
  documentId?: number,
) {
  if (documentId !== undefined)
    expect(requestReanalysis(f.db, documentId)).toBe(true)
  f.fake.replies.push(message(reply))
  expect(await f.worker.runOnce()).toBe(1)
}

it('stores category, term end, notice period and next premium change as printed', async () => {
  const f = analysisFixture()
  const first = f.seed(letters.versicherung)
  await analyse(f, {
    ...policy,
    letter_date: '2026-01-15',
    contract: {
      ...contract,
      kind: 'vertrag',
      title: 'Ökostrom',
      category: 'energie',
      end_date: '2027-12-31',
      notice_period: '  3 Monate zum Ablauf ',
      next_premium_change: '2027-01-01',
    },
    tasks: [],
    uncertain_fields: ['contract.end_date'],
  })
  expect(allContracts(f)).toMatchObject([
    {
      kind: 'vertrag',
      category: 'energie',
      title: 'Ökostrom',
      endDate: '2027-12-31',
      noticePeriod: '3 Monate zum Ablauf',
      nextPremiumChange: '2027-01-01',
      uncertainFields: ['end_date'],
      userFields: [],
      endedOn: null,
    },
  ])

  // A newer letter: a readable new term end replaces the uncertain one; an
  // unreadable date is no value and leaves the known one in place.
  const second = f.seed(letters.versicherung)
  await analyse(f, {
    ...policy,
    letter_date: '2026-06-01',
    contract: {
      ...contract,
      kind: 'vertrag',
      title: 'Ökostrom',
      category: 'energie',
      end_date: '2028-12-31',
      notice_period: null,
      next_premium_change: '2027-02-31',
    },
    tasks: [],
    uncertain_fields: ['contract.premium_amount'],
  })
  expect(allContracts(f)).toMatchObject([
    {
      endDate: '2028-12-31',
      noticePeriod: '3 Monate zum Ablauf',
      nextPremiumChange: '2027-01-01',
      premiumCents: 990,
      uncertainFields: ['premium'],
    },
  ])
  expect(allLinks(f).map(({ documentId }) => documentId)).toEqual([
    first.id,
    second.id,
  ])

  // An older letter (the original policy) does not overwrite what is in force.
  const older = f.seed(letters.versicherung)
  await analyse(f, {
    ...policy,
    letter_date: '2025-01-01',
    contract: {
      ...contract,
      kind: 'vertrag',
      title: 'Strom Grundversorgung',
      category: 'sonstiges',
      end_date: '2026-12-31',
      notice_period: '6 Wochen',
      next_premium_change: '2025-07-01',
    },
    tasks: [],
    uncertain_fields: ['contract.notice_period'],
  })
  expect(allContracts(f)).toMatchObject([
    {
      title: 'Ökostrom',
      category: 'energie',
      endDate: '2028-12-31',
      noticePeriod: '3 Monate zum Ablauf',
      nextPremiumChange: '2027-01-01',
      uncertainFields: ['premium'],
    },
  ])
  expect(allLinks(f)).toHaveLength(3)
  expect(older.id).toBeGreaterThan(second.id)
})

it('always groups an insurance as insurance', async () => {
  const f = analysisFixture()
  f.seed(letters.versicherung)
  await analyse(f, {
    ...policy,
    contract: { ...contract, category: 'energie' },
  })
  expect(allContracts(f)).toMatchObject([
    { kind: 'versicherung', category: 'versicherung' },
  ])
  // And a contract that is no insurance is never grouped as one.
  f.seed(letters.versicherung)
  await analyse(f, {
    ...policy,
    contract_number: 'GV-1',
    contract: {
      ...contract,
      kind: 'vertrag',
      title: 'Girokonto',
      contract_number: 'GV-1',
      category: 'versicherung',
    },
  })
  expect(allContracts(f)).toMatchObject([
    { kind: 'versicherung', category: 'versicherung' },
    { kind: 'vertrag', category: 'sonstiges', title: 'Girokonto' },
  ])
})

it('keeps contract details corrected by hand through a re-analysis', async () => {
  const f = analysisFixture()
  const letter = f.seed(letters.versicherung)
  await analyse(f, policy)
  const [created] = allContracts(f)
  expect(
    updateContract(f.sqlite, created!.id, {
      title: 'Meine Hausrat',
      contractNumber: 'HR-998871',
      premiumCents: 11_88,
      premiumInterval: 'jährlich',
      notes: 'Ordner Versicherungen',
    }),
  ).toBe('ok')

  await analyse(
    f,
    {
      ...policy,
      contract: {
        ...contract,
        title: 'Hausratversicherung Plus',
        premium_amount: '12.50',
        premium_interval: 'monatlich',
        end_date: '2028-01-31',
      },
    },
    letter.id,
  )
  expect(allContracts(f)).toMatchObject([
    {
      id: created!.id,
      title: 'Meine Hausrat',
      contractNumber: 'HR-998871',
      premiumCents: 1188,
      premiumInterval: 'jährlich',
      notes: 'Ordner Versicherungen',
      // Not corrected, so the analysis still fills it in.
      endDate: '2028-01-31',
      category: 'versicherung',
      origin: 'ai',
    },
  ])
  expect(allLinks(f)).toMatchObject([
    { contractId: created!.id, documentId: letter.id, origin: 'ai' },
  ])
})

it('keeps a corrected contract when its last letter no longer names a contract', async () => {
  const f = analysisFixture()
  const letter = f.seed(letters.versicherung)
  await analyse(f, policy)
  const [created] = allContracts(f)
  updateContract(f.sqlite, created!.id, { title: 'Meine Hausrat' })
  await analyse(f, { ...policy, contract: null }, letter.id)
  expect(allContracts(f)).toMatchObject([
    { id: created!.id, title: 'Meine Hausrat' },
  ])
  // architektur.md, "Von Hand": a contract the user touched keeps its
  // letters and is never removed automatically.
  expect(allLinks(f)).toEqual([{ contractId: 1, documentId: 1, origin: 'ai' }])
})

it('drops an untouched contract when its only letter no longer names a contract', async () => {
  const f = analysisFixture()
  const letter = f.seed(letters.versicherung)
  await analyse(f, policy)
  expect(allContracts(f)).toHaveLength(1)
  await analyse(f, { ...policy, contract: null }, letter.id)
  expect(allLinks(f)).toEqual([])
  expect(allContracts(f)).toEqual([])
})

it('never assigns a letter again that was detached by hand', async () => {
  const f = analysisFixture()
  const letter = f.seed(letters.versicherung)
  await analyse(f, policy)
  const [created] = allContracts(f)
  expect(detachContract(f.sqlite, letter.id, created!.id)).toBe('ok')
  await analyse(f, policy, letter.id)
  expect(allLinks(f)).toEqual([])
  expect(allContracts(f)).toHaveLength(1)
})

it('keeps contracts assigned by hand through a re-analysis', async () => {
  const f = analysisFixture()
  const letter = f.seed(letters.versicherung)
  await analyse(f, policy)
  const [analysed] = allContracts(f)
  const chosen = f.db
    .insert(contracts)
    .values({
      kind: 'versicherung',
      category: 'versicherung',
      title: 'Glasversicherung',
      providerId: analysed!.providerId,
      origin: 'user',
    })
    .returning()
    .get()
  expect(assignContract(f.sqlite, letter.id, chosen.id)).toBe('ok')
  const before = allLinks(f)
  expect(before).toEqual([
    { contractId: analysed!.id, documentId: letter.id, origin: 'ai' },
    { contractId: chosen.id, documentId: letter.id, origin: 'user' },
  ])
  await analyse(
    f,
    { ...policy, contract: { ...contract, contract_number: 'HR-111' } },
    letter.id,
  )
  expect(allLinks(f)).toEqual(before)
  expect(allContracts(f)).toHaveLength(2)
})

it('does not split merged contracts again on a re-analysis', async () => {
  const f = analysisFixture()
  const first = f.seed(letters.versicherung)
  await analyse(f, policy)
  const second = f.seed(letters.versicherung)
  // The second letter was misread: another number, so another contract.
  const misread = {
    ...policy,
    contract_number: 'HR-998878',
    contract: { ...contract, contract_number: 'HR-998878' },
  }
  await analyse(f, misread)
  const [kept, duplicate] = allContracts(f)
  expect(duplicate).toBeDefined()
  expect(mergeContracts(f.sqlite, kept!.id, duplicate!.id)).toBe('ok')

  await analyse(f, misread, second.id)
  await analyse(f, policy, first.id)
  expect(allContracts(f)).toMatchObject([{ id: kept!.id }])
  expect(allLinks(f)).toEqual([
    { contractId: kept!.id, documentId: first.id, origin: 'user' },
    { contractId: kept!.id, documentId: second.id, origin: 'user' },
  ])
})

it('lets a re-read letter leave a corrected contract of another provider or number', async () => {
  const f = analysisFixture()
  const letter = f.seed(letters.versicherung)
  await analyse(f, policy)
  const [first] = allContracts(f)
  updateContract(f.sqlite, first!.id, { title: 'Meine Hausrat' })

  // Read again, the letter turns out to come from another insurer.
  await analyse(
    f,
    {
      ...policy,
      sender_name: 'Andere Fantasie Versicherung AG',
      contract_number: 'AF-1',
      contract: { ...contract, title: 'Glas', contract_number: 'AF-1' },
    },
    letter.id,
  )
  const after = allContracts(f)
  expect(after).toMatchObject([
    {
      id: first!.id,
      title: 'Meine Hausrat',
      contractNumber: 'HR-998877',
      premiumCents: 990,
    },
    { title: 'Glas', contractNumber: 'AF-1' },
  ])
  expect(allLinks(f)).toMatchObject([
    { contractId: after[1]!.id, documentId: letter.id, origin: 'ai' },
  ])
})

it('links the letter to the contract with the exact number and keeps the corrected contract', async () => {
  const f = analysisFixture()
  const letter = f.seed(letters.versicherung)
  await analyse(f, policy)
  const [first] = allContracts(f)
  updateContract(f.sqlite, first!.id, { notes: 'Ordner 2' })
  f.db
    .insert(contracts)
    .values({
      kind: 'versicherung',
      category: 'versicherung',
      title: 'Glasversicherung',
      contractNumber: 'GL-5',
      providerId: first!.providerId,
    })
    .run()
  await analyse(
    f,
    {
      ...policy,
      contract_number: 'GL-5',
      contract: { ...contract, title: null, contract_number: 'GL-5' },
    },
    letter.id,
  )
  expect(allLinks(f)).toMatchObject([
    { contractId: 1, documentId: 1 },
    { contractId: 2, documentId: 1 },
  ])
  expect(allContracts(f)).toHaveLength(2)
})

it('keeps both contracts corrected by hand when the letter names the first one again', async () => {
  const f = analysisFixture()
  const letter = f.seed(letters.versicherung)
  await analyse(f, policy)
  updateContract(f.sqlite, 1, { notes: 'Ordner Hausrat' })

  const glassPolicy = {
    ...policy,
    contract_number: 'GL-5',
    contract: {
      ...contract,
      title: 'Glasversicherung',
      contract_number: 'GL-5',
    },
  }
  f.seed(letters.versicherung)
  await analyse(f, glassPolicy)
  await analyse(f, glassPolicy, letter.id)
  updateContract(f.sqlite, 2, { notes: 'Ordner Glas' })

  const links = [
    { contractId: 1, documentId: 1, origin: 'ai' },
    { contractId: 2, documentId: 1, origin: 'ai' },
    { contractId: 2, documentId: 2, origin: 'ai' },
  ]
  expect(allLinks(f)).toEqual(links)

  await analyse(f, policy, letter.id)
  expect(allLinks(f)).toEqual(links)
})

it.each([
  {
    name: 'keeps the previous contract after the user ends it',
    endedOn: '2026-11-20',
    links: [
      { contractId: 1, documentId: 1, origin: 'ai' },
      { contractId: 2, documentId: 1, origin: 'ai' },
    ],
  },
  {
    name: 'moves the letter away from an untouched contract',
    endedOn: null,
    links: [{ contractId: 2, documentId: 1, origin: 'ai' }],
  },
])(
  '$name when the letter names another contract on reanalysis',
  async ({ endedOn, links }) => {
    const f = analysisFixture()
    const letter = f.seed(letters.versicherung)
    await analyse(f, policy)
    const [first] = allContracts(f)
    expect(allLinks(f)).toEqual([
      { contractId: 1, documentId: 1, origin: 'ai' },
    ])
    if (endedOn) updateContract(f.sqlite, first!.id, { endedOn })

    const revised = {
      ...policy,
      contract_number: 'GL-5',
      contract: {
        ...contract,
        title: 'Glasversicherung',
        contract_number: 'GL-5',
      },
    }
    f.seed(letters.versicherung)
    await analyse(f, revised)
    expect(allContracts(f)).toMatchObject([
      { id: 1, contractNumber: 'HR-998877', endedOn },
      { id: 2, contractNumber: 'GL-5', endedOn: null },
    ])

    await analyse(f, revised, letter.id)
    expect(allLinks(f)).toEqual([
      ...links,
      { contractId: 2, documentId: 2, origin: 'ai' },
    ])
  },
)

it('never puts an insurance letter into a contract the user marked as no insurance', async () => {
  const f = analysisFixture()
  const withoutNumber: Extraction = {
    ...policy,
    contract_number: null,
    contract: { ...contract, title: null, contract_number: null },
  }
  f.seed(letters.versicherung)
  await analyse(f, withoutNumber)
  const [created] = allContracts(f)
  updateContract(f.sqlite, created!.id, { category: 'bank' })
  const second = f.seed(letters.versicherung)
  await analyse(f, withoutNumber)
  const after = allContracts(f)
  expect(after).toMatchObject([
    { id: created!.id, category: 'bank' },
    { kind: 'versicherung', category: 'versicherung' },
  ])
  expect(
    allLinks(f).filter(({ documentId }) => documentId === second.id),
  ).toMatchObject([{ contractId: after[1]!.id }])
})

it('rejects a matching number when the user marked the contract as no insurance', async () => {
  const f = analysisFixture()
  const numberedPolicy: Extraction = {
    ...policy,
    contract_number: 'HR-998871',
    contract: {
      ...contract,
      kind: 'versicherung',
      contract_number: 'HR-998871',
    },
  }
  f.seed(letters.versicherung)
  await analyse(f, numberedPolicy)
  const [created] = allContracts(f)
  expect(updateContract(f.sqlite, created!.id, { category: 'bank' })).toBe('ok')
  f.seed(letters.versicherung)
  await analyse(f, numberedPolicy)

  expect(allLinks(f)).toEqual([
    { contractId: 1, documentId: 1, origin: 'ai' },
    { contractId: 2, documentId: 2, origin: 'ai' },
  ])
  expect(allContracts(f)).toMatchObject([
    { id: 1, category: 'bank', contractNumber: 'HR-998871' },
    { id: 2, category: 'versicherung', contractNumber: 'HR-998871' },
  ])
})

it('keeps a letter with its contract marked as no insurance when it is analysed again', async () => {
  const f = analysisFixture()
  const numberedPolicy: Extraction = {
    ...policy,
    contract_number: 'HR-998871',
    contract: {
      ...contract,
      kind: 'versicherung',
      contract_number: 'HR-998871',
    },
  }
  const first = f.seed(letters.versicherung)
  await analyse(f, numberedPolicy)
  const [created] = allContracts(f)
  expect(updateContract(f.sqlite, created!.id, { category: 'bank' })).toBe('ok')
  f.seed(letters.versicherung)
  await analyse(f, numberedPolicy)
  await analyse(f, numberedPolicy, first.id)

  expect(allLinks(f)).toEqual([
    { contractId: 1, documentId: 1, origin: 'ai' },
    { contractId: 2, documentId: 2, origin: 'ai' },
  ])
})

it('matches a contract by number across kinds when its category was not set by hand', async () => {
  const f = analysisFixture()
  f.seed(letters.versicherung)
  await analyse(f, { ...policy, letter_date: '2026-11-01' })
  f.seed(letters.versicherung)
  await analyse(f, {
    ...policy,
    letter_date: '2026-11-02',
    contract: { ...contract, kind: 'vertrag', category: 'bank' },
  })

  expect(allLinks(f)).toEqual([
    { contractId: 1, documentId: 1, origin: 'ai' },
    { contractId: 1, documentId: 2, origin: 'ai' },
  ])
  expect(allContracts(f)).toMatchObject([
    { id: 1, category: 'bank', contractNumber: 'HR-998877', userFields: [] },
  ])
})

it('keeps a letter with the provider the user corrected', async () => {
  const f = analysisFixture()
  const letter = f.seed(letters.versicherung)
  await analyse(f, policy)
  const [created] = allContracts(f)
  updateContract(f.sqlite, created!.id, {
    providerName: 'Echte Fantasie Versicherung',
  })
  await analyse(f, policy, letter.id)
  expect(allContracts(f)).toMatchObject([{ id: created!.id }])
  expect(allLinks(f)).toMatchObject([
    { contractId: created!.id, documentId: letter.id },
  ])
})

it('finds a contract by its hand-set category even if the kind read differs', async () => {
  const f = analysisFixture()
  const withoutNumber: Extraction = {
    ...policy,
    contract_number: null,
    contract: { ...contract, contract_number: null },
  }
  f.seed(letters.versicherung)
  await analyse(f, withoutNumber)
  const [created] = allContracts(f)
  updateContract(f.sqlite, created!.id, { category: 'bank' })
  f.seed(letters.versicherung)
  await analyse(f, {
    ...withoutNumber,
    contract: { ...withoutNumber.contract!, kind: 'vertrag', category: 'bank' },
  })
  expect(allContracts(f)).toMatchObject([{ id: created!.id, category: 'bank' }])
  expect(allLinks(f)).toHaveLength(2)
})

it('takes a deadline from an older letter when no newer letter states one', async () => {
  const f = analysisFixture()
  f.seed(letters.versicherung)
  await analyse(f, { ...policy, letter_date: '2026-06-01' })
  f.seed(letters.versicherung)
  await analyse(f, {
    ...policy,
    letter_date: '2025-01-01',
    contract: {
      ...contract,
      premium_amount: '8.00',
      notice_period: '3 Monate zum Ablauf',
      end_date: '2027-12-31',
    },
  })
  expect(allContracts(f)).toMatchObject([
    {
      premiumCents: 990,
      noticePeriod: '3 Monate zum Ablauf',
      endDate: '2027-12-31',
    },
  ])
})
