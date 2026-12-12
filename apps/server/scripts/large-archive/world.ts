import type {
  ContractCategory,
  DocumentSource,
  FolderCreate,
} from '@postfuchs/shared'
import type { Extraction } from '../../src/analysis/extraction-schema.js'
import { forms, subjectOf, type LetterForm } from './letter-forms.js'

export interface WorldOptions {
  briefe: number
  absender: number
  jahre: number
  zahlungen: number
  vertraege: number
  seed: number
  bis: string
}

type Payment = NonNullable<Extraction['payment']>
type Contract = NonNullable<Extraction['contract']>
type Task = NonNullable<Extraction['tasks']>[number]
type Subject = ReturnType<typeof subjectOf>

interface Profile {
  name: (place: string) => string
  kind: NonNullable<Extraction['sender_kind']>
  folder: string
  topic: string
  cycle?: number
  baseCents?: number
  contract?: {
    category: ContractCategory
    title: string
    interval: NonNullable<Contract['premium_interval']>
  }
  bills?: readonly LetterForm[]
  news: readonly LetterForm[]
  requests?: readonly LetterForm[]
}

const profile = (value: Profile) => value

function utility(
  name: Profile['name'],
  resource: 'Strom' | 'Gas' | 'Wasser',
  baseCents: number,
): Profile {
  return {
    name,
    kind: 'firma',
    folder: 'Haus und Wohnen',
    topic: resource,
    cycle: 12,
    baseCents,
    contract: {
      category: resource === 'Wasser' ? 'sonstiges' : 'energie',
      title: `${resource}lieferung`,
      interval: 'monatlich',
    },
    bills: [forms.utilityBill],
    news: [
      forms.utilityCredit,
      forms.utilityRate,
      forms.utilityPrice,
      forms.utilityRenewal,
    ],
    requests: [forms.meterReading],
  }
}

const profiles = {
  energy: utility((place) => `Stadtwerke ${place}`, 'Strom', 8_900),
  gas: utility((place) => `Gasversorgung ${place}er Wärmering`, 'Gas', 10_400),
  water: utility(
    (place) => `Wasserverband ${place}er Quellbogen`,
    'Wasser',
    4_870,
  ),
  telecom: profile({
    name: (place) => `Funkbogen ${place}`,
    kind: 'firma',
    folder: 'Verträge und Abos',
    topic: 'Internet',
    cycle: 1,
    baseCents: 3_690,
    contract: {
      category: 'telekommunikation',
      title: 'Internetanschluss',
      interval: 'monatlich',
    },
    bills: [forms.internetBill],
    news: [forms.internetDebit, forms.internetUpdate],
  }),
  insurer: profile({
    name: (place) => `${place}er Versicherung AG`,
    kind: 'versicherung',
    folder: 'Versicherungen',
    topic: 'Versicherung',
    cycle: 3,
    baseCents: 7_490,
    contract: {
      category: 'versicherung',
      title: 'Hausratversicherung',
      interval: 'vierteljährlich',
    },
    bills: [forms.insuranceBill],
    news: [
      forms.insuranceRate,
      forms.insuranceEndorsement,
      forms.insuranceClaim,
    ],
    requests: [forms.insuranceEvidence],
  }),
  health: profile({
    name: (place) => `Gesundheitskasse ${place}`,
    kind: 'versicherung',
    folder: 'Gesundheit',
    topic: 'Krankenkasse',
    cycle: 12,
    news: [forms.healthNotice],
    requests: [forms.healthEvidence],
  }),
  tax: profile({
    name: (place) => `Finanzamt ${place}`,
    kind: 'behoerde',
    folder: 'Steuer',
    topic: 'Steuer',
    cycle: 12,
    baseCents: 18_940,
    bills: [forms.taxBill, forms.taxAdvance],
    news: [forms.taxNotice],
    requests: [forms.taxEvidence],
  }),
  authority: profile({
    name: (place) => `Gemeindekasse ${place}`,
    kind: 'behoerde',
    folder: 'Behörden',
    topic: 'Gebühren',
    cycle: 12,
    baseCents: 5_750,
    bills: [forms.authorityBill],
    news: [forms.authorityNotice],
    requests: [forms.authorityDeadline],
  }),
  rent: profile({
    name: (place) => `Hausverwaltung ${place}`,
    kind: 'firma',
    folder: 'Haus und Wohnen',
    topic: 'Nebenkosten',
    cycle: 12,
    baseCents: 15_320,
    contract: {
      category: 'miete',
      title: 'Mietvertrag für Wohnraum',
      interval: 'monatlich',
    },
    bills: [forms.rentBill],
    news: [forms.rentCredit, forms.rentNotice],
  }),
  doctor: profile({
    name: (place) => `Praxis am ${place}er Bogen`,
    kind: 'firma',
    folder: 'Gesundheit',
    topic: 'Arztbesuch',
    baseCents: 6_450,
    bills: [forms.doctorBill],
    news: [forms.doctorNotice],
    requests: [forms.doctorAppointment],
  }),
  dentist: profile({
    name: (place) => `Zahnarzt am ${place}er Bogen`,
    kind: 'firma',
    folder: 'Gesundheit',
    topic: 'Zahnarzt',
    baseCents: 9_750,
    bills: [forms.dentistBill],
    news: [forms.dentistNotice],
    requests: [forms.dentistAppointment],
  }),
  repair: profile({
    name: (place) => `Werkstatt ${place}er Zunftbogen`,
    kind: 'firma',
    folder: 'Haus und Wohnen',
    topic: 'Reparatur',
    baseCents: 19_500,
    bills: [forms.repairBill],
    news: [forms.repairNotice],
  }),
  retail: profile({
    name: (place) => `Faltkistenversand ${place}`,
    kind: 'firma',
    folder: 'Sonstiges',
    topic: 'Bestellung',
    baseCents: 4_580,
    bills: [forms.retailBill],
    news: [forms.retailCredit, forms.retailNotice],
  }),
  bank: profile({
    name: (place) => `Sparbogenbank ${place}`,
    kind: 'bank',
    folder: 'Bank und Finanzen',
    topic: 'Konto',
    cycle: 12,
    news: [forms.bankNotice],
    requests: [forms.bankEvidence],
  }),
  club: profile({
    name: (place) => `Freizeitverein ${place}er Wiesenring`,
    kind: 'sonstiges',
    folder: 'Verträge und Abos',
    topic: 'Mitgliedschaft',
    cycle: 12,
    baseCents: 5_200,
    contract: {
      category: 'sonstiges',
      title: 'Familienmitgliedschaft',
      interval: 'jährlich',
    },
    bills: [forms.clubBill],
    news: [forms.clubNotice],
  }),
  vehicle: profile({
    name: (place) => `Zollstelle ${place}`,
    kind: 'behoerde',
    folder: 'Auto und Verkehr',
    topic: 'Kfz-Steuer',
    cycle: 12,
    baseCents: 10_400,
    bills: [forms.vehicleBill],
    news: [forms.vehicleNotice],
  }),
  collector: profile({
    name: (place) => `Forderungsbüro ${place}er Schreibbogen`,
    kind: 'inkasso_anwalt',
    folder: 'Bank und Finanzen',
    topic: 'Inkasso',
    news: [forms.collection],
  }),
}

const firstPlaces = ['Lindenbrück', 'Erlenbogenau', 'Kesselweidenried']
const placeStarts = [
  'Ulmen',
  'Finken',
  'Birken',
  'Raben',
  'Wacholder',
  'Weiden',
  'Kiefern',
  'Eiben',
  'Drossel',
  'Moos',
]
const placeEnds = [
  'bogenhain',
  'quellried',
  'felsau',
  'wiesensteg',
  'sandquell',
  'rainbrück',
  'waldsiel',
  'tannried',
  'bruchquell',
  'hangmoor',
]
const profileMix = [
  profiles.energy,
  profiles.telecom,
  profiles.insurer,
  profiles.health,
  profiles.tax,
  profiles.authority,
  profiles.rent,
  profiles.doctor,
  profiles.repair,
  profiles.retail,
  profiles.bank,
  profiles.club,
  profiles.vehicle,
  profiles.gas,
  profiles.water,
  profiles.telecom,
  profiles.retail,
  profiles.repair,
  profiles.insurer,
  profiles.dentist,
  profiles.energy,
]

const customFolders = [
  { name: 'Haushaltskosten', color: 'orange', aiFiling: false },
  { name: 'Reparaturen und Wartung', color: 'blau', aiFiling: false },
  { name: 'Wichtige Fristen', color: 'rot', aiFiling: false },
  { name: 'Arzttermine und Befunde', color: 'tuerkis', aiFiling: false },
  { name: 'Schadenfälle', color: 'lila', aiFiling: false },
  { name: 'Steuerunterlagen', color: 'gruen', aiFiling: false },
  { name: 'Anschluss und Geräte', color: 'gelb', aiFiling: false },
  { name: 'Fahrzeugunterlagen', color: 'grau', aiFiling: false },
] as const satisfies readonly FolderCreate[]

export interface Sender {
  key: number
  name: string
  place: string
  street: string
  address: string
  phone: string
  email: string
  website: string
  iban: string
  customer: string
  profile: Profile
}

export interface Letter {
  key: string
  day: string
  source: DocumentSource
  pages: string[][]
  extraction: Extraction | null
}

type LetterAction =
  | {
      kind: 'settle'
      letters: string[]
      adjustment?: 'fee' | 'rounding'
    }
  | {
      kind:
        | 'defer-payment'
        | 'undefer-payment'
        | 'finish-task'
        | 'defer-task'
        | 'trash'
        | 'private'
        | 'tag'
        | 'note'
      letter: string
    }
  | { kind: 'file' | 'rule'; letter: string; folder: string }
  | { kind: 'case'; letter: string; related: string }
  | { kind: 'contract'; letter: string; end: boolean }
export type Action =
  LetterAction | { kind: 'folders'; folders: readonly FolderCreate[] }

export interface Day {
  date: string
  letters: Letter[]
  actions: Action[]
}

const dayMs = 86_400_000
export function addDays(day: string, count: number) {
  return new Date(Date.parse(day) + count * dayMs).toISOString().slice(0, 10)
}

function daysBetween(first: string, last: string) {
  return (Date.parse(last) - Date.parse(first)) / dayMs
}

function addMonths(day: string, count: number) {
  const date = new Date(day)
  const dayOfMonth = date.getUTCDate()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() + count + 1, 0)
  date.setUTCDate(Math.min(dayOfMonth, date.getUTCDate()))
  return date.toISOString().slice(0, 10)
}

function randomGenerator(seed: number) {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let bits = Math.imul(state ^ (state >>> 15), state | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return ((bits ^ (bits >>> 14)) >>> 0) / 4_294_967_296
  }
}

function sender(key: number, entry: Profile): Sender {
  const index = key - 1
  const place =
    firstPlaces[index] ??
    placeStarts[index % placeStarts.length]! +
      placeEnds[Math.floor(index / placeStarts.length) % placeEnds.length]! +
      (index >= 100
        ? [' am Kiesbogen', ' am Fichtenrain', ' am Moossteg', ' am Hohlquell'][
            Math.floor(index / 100 - 1) % 4
          ]
        : '') +
      (index >= 500 ? ` Bezirk ${Math.floor(index / 100) + 1}` : '')
  const street = `Musterbogen ${1 + ((key * 7) % 90)}`
  const bban = `00000000${String(key).padStart(10, '0')}`
  const check = 98n - (BigInt(`${bban}131400`) % 97n)
  return {
    key,
    name:
      entry === profiles.collector && key % 2 === 0
        ? `Kanzlei am ${place}er Schreibbogen`
        : entry.name(place),
    place,
    street,
    address: `${street}, 00000 ${place}`,
    phone: `0123 000${String(key).padStart(4, '0')}`,
    email: `post-${key}@example.org`,
    website: `https://brief-${key}.example.org`,
    iban: `DE${String(check).padStart(2, '0')}${bban}`,
    customer: `KD-${String(key).padStart(6, '0')}`,
    profile: entry,
  }
}

const dateText = (date: string) => date.split('-').reverse().join('.')
const euro = (cents: number) =>
  `${(cents / 100).toFixed(2).replace('.', ',')} €`

type LetterDraft = {
  key: string
  day: string
  sender: Sender
  subject: Subject
  invoice?: string
  customer?: string
  file?: string
  contractNumber?: string
  contract?: Contract
  task?: Task
  payment?: Payment
  creditor?: Sender
  uncertain?: Extraction['uncertain_fields']
  creditCents?: number
  debitCents?: number
  rateCents?: number
  pages?: number
  source?: DocumentSource
  waiting?: boolean
}

function makeLetter(draft: LetterDraft): Letter {
  const {
    sender: from,
    day,
    subject,
    payment,
    contract,
    task,
    creditor,
  } = draft
  // The number of the outgoing letter is distinct from the invoice number.
  const heading = [
    from.name,
    from.street,
    `00000 ${from.place}`,
    `${from.phone} | ${from.email}`,
    from.website,
    '',
    'Familie Beispiel',
    'Musterweg 12',
    '00000 Erlenfarnbrück',
    '',
    `${from.place}, ${dateText(day)}`,
    `Schreiben ${draft.key}   Kundennummer ${draft.customer ?? from.customer}`,
  ]
  if (draft.invoice) heading.push(`Rechnungsnummer: ${draft.invoice}`)
  if (draft.file) heading.push(`Aktenzeichen: ${draft.file}`)
  if (draft.contractNumber)
    heading.push(`Vertragsnummer: ${draft.contractNumber}`)
  const body = [...subject.lines]
  if (creditor) body.push(`Ursprünglicher Gläubiger: ${creditor.name}`)
  if (payment) {
    if (payment.principal_amount !== null)
      body.push(
        `Hauptforderung: ${euro(Math.round(Number(payment.principal_amount) * 100))}`,
      )
    body.push(
      `Bitte überweisen Sie ${euro(Math.round(Number(payment.amount) * 100))} bis zum ${dateText(payment.due_date!)}.`,
      `Empfänger: ${payment.recipient}`,
      `IBAN: ${payment.iban}`,
      `Verwendungszweck: ${payment.reference}`,
    )
  }
  if (draft.creditCents !== undefined)
    body.push(`Ihr Guthaben beträgt ${euro(draft.creditCents)}.`)
  if (draft.debitCents !== undefined)
    body.push(`Der Einzug beträgt ${euro(draft.debitCents)}.`)
  if (draft.rateCents !== undefined)
    body.push(`Der neue Abschlag beträgt ${euro(draft.rateCents)} pro Monat.`)
  if (contract)
    body.push(
      `Beginn: ${dateText(day)}. Vereinbarter Beitrag: ${euro(Math.round(Number(contract.premium_amount) * 100))} ${contract.premium_interval}.`,
      `Die erste Laufzeit endet am ${dateText(contract.end_date!)}.`,
      `Kündigungsfrist: ${contract.notice_period}.`,
      `Die nächste Beitragsänderung ist am ${dateText(contract.next_premium_change!)} vorgesehen.`,
    )
  if (task) {
    const where = task.place ? ` (Ort: ${task.place})` : ''
    const time = task.due_time ? ` um ${task.due_time} Uhr` : ''
    body.push(`${task.title}: ${dateText(task.due_date!)}${time}${where}.`)
  }
  body.push('Bitte halten Sie bei Rückfragen die oben genannte Nummer bereit.')
  const pages = [
    [
      ...heading,
      '',
      subject.subject,
      '',
      'Guten Tag,',
      '',
      ...body,
      '',
      'Freundliche Grüße',
      from.name,
    ],
  ]
  const supplements = [
    [
      'Angaben zur Zuordnung',
      'Bitte bewahren Sie dieses Blatt zusammen mit dem Anschreiben auf.',
      'Die Bezugsnummer steht auf der ersten Seite.',
    ],
    [
      'Rückfragen und Berichtigung',
      'Falls sich Ihre Anschrift geändert hat, teilen Sie uns die neue Anschrift mit.',
      'Antworten auf dieses Schreiben ordnen wir anhand der Kundennummer zu.',
    ],
    [
      'Bearbeitungszeitraum',
      'Die Angaben beziehen sich auf den im Anschreiben genannten Zeitraum.',
      'Spätere Änderungen werden in einem gesonderten Schreiben mitgeteilt.',
    ],
    [
      'Belege und Kopien',
      'Auf Anfrage stellen wir eine Kopie der zugehörigen Unterlagen bereit.',
      'Bei einer schriftlichen Anfrage reicht eine Kopie des Anschreibens aus.',
    ],
    [
      'Anschrift und Erreichbarkeit',
      'Die zuständige Stelle erreichen Sie über die Nummer im Briefkopf.',
      'Bitte verwenden Sie für Antworten die dort genannte Postanschrift.',
    ],
    [
      'Hinweise zur Ablage',
      'Bei Rückfragen zu einer früheren Fassung nennen Sie bitte auch deren Datum.',
      'Dieses Blatt gehört zu dem auf Seite eins genannten Schreiben.',
    ],
    [
      'Ende der Erläuterungen',
      'Alle Beträge und Termine finden Sie im Anschreiben.',
    ],
  ]
  for (const [index, lines] of supplements
    .slice(0, (draft.pages ?? 1) - 1)
    .entries()) {
    pages.push([
      from.name,
      subject.subject,
      `Anlage ${index + 1} zum Schreiben ${draft.key}`,
      '',
      ...lines,
    ])
  }

  return {
    key: draft.key,
    day,
    pages,
    source: draft.source ?? 'scan',
    extraction:
      draft.waiting || draft.source === 'privat'
        ? null
        : {
            sender_name: from.name,
            sender_kind: from.profile.kind,
            sender_address: from.address,
            sender_phone: from.phone,
            sender_email: from.email,
            sender_website: from.website,
            creditor_name: creditor?.name ?? null,
            letter_date: day,
            document_type: subject.type,
            subject: subject.subject,
            summary: subject.lines[0]!,
            keywords: [
              from.profile.topic,
              payment ? 'Zahlung' : 'Korrespondenz',
              ...(task ? ['Frist'] : []),
              ...(contract ? ['Laufzeit'] : []),
            ],
            folder: from.profile.folder,
            customer_number: draft.customer ?? from.customer,
            contract_number: draft.contractNumber ?? null,
            file_number: draft.file ?? null,
            invoice_number: draft.invoice ?? null,
            payment: payment ?? null,
            contract: contract ?? null,
            tasks: task ? [task] : [],
            uncertain_fields: draft.uncertain ?? [],
          },
  }
}

function makePayment(
  from: Sender,
  invoice: string,
  day: string,
  cents: number,
  level = 0,
  principal?: number,
): Payment {
  return {
    amount: (cents / 100).toFixed(2),
    principal_amount:
      principal === undefined ? null : (principal / 100).toFixed(2),
    currency: 'EUR',
    recipient: from.name,
    iban: from.iban,
    reference: invoice,
    due_date: addDays(day, level === 0 ? 14 : 10),
    dunning_level: level,
  }
}

type ScheduledPayment = {
  from: Sender
  letter: string
  arrival: string
  payDay: string
}

function groupPayments(payable: ScheduledPayment[], remaining: number) {
  const bySender = new Map<Sender, ScheduledPayment[]>()
  for (const payment of payable) {
    const siblings = bySender.get(payment.from)
    if (siblings) siblings.push(payment)
    else bySender.set(payment.from, [payment])
  }
  const grouped = new Set<ScheduledPayment>()
  const groups: ScheduledPayment[][] = []
  for (const size of [4, 3, 2]) {
    // Most transfers cover two bills. Three or four occur when mail arrives
    // close together, as with consecutive installments or workshop visits.
    const limit =
      size === 2
        ? Math.floor(remaining / 2)
        : Math.floor(remaining / (size === 4 ? 24 : 12))
    if (limit === 0) continue
    const windows = []
    for (const siblings of bySender.values()) {
      for (let index = 0; index + size <= siblings.length; index++) {
        const distance = daysBetween(
          siblings[index]!.arrival,
          siblings[index + size - 1]!.arrival,
        )
        if (distance <= (size === 2 ? 75 : 60))
          windows.push({
            distance,
            payments: siblings.slice(index, index + size),
          })
      }
    }
    windows.sort((a, b) => a.distance - b.distance)
    let added = 0
    for (const { payments } of windows) {
      if (payments.some((payment) => grouped.has(payment))) continue
      groups.push(payments)
      for (const payment of payments) grouped.add(payment)
      remaining -= size
      if (++added === limit) break
    }
  }
  return { groups, grouped }
}

const ruleFolder = new Map<Profile, (typeof customFolders)[number]>([
  [profiles.energy, customFolders[0]],
  [profiles.gas, customFolders[0]],
  [profiles.water, customFolders[0]],
  [profiles.rent, customFolders[0]],
  [profiles.repair, customFolders[1]],
  [profiles.authority, customFolders[2]],
  [profiles.doctor, customFolders[3]],
  [profiles.dentist, customFolders[3]],
  [profiles.health, customFolders[3]],
  [profiles.insurer, customFolders[4]],
  [profiles.tax, customFolders[5]],
  [profiles.telecom, customFolders[6]],
  [profiles.vehicle, customFolders[7]],
])

export function createWorld(options: WorldOptions) {
  const { briefe, absender, jahre, zahlungen, vertraege, seed, bis } = options
  const start = addMonths(bis, -12 * jahre)
  const span = daysBetween(start, bis)
  const year = Number(bis.slice(0, 4))
  const anchored = jahre >= 4 && briefe >= 50
  const chainAnchor = anchored && absender >= 2 && zahlungen >= 5
  const random = randomGenerator(seed)
  const roll = (min: number, max: number) =>
    min + Math.floor(random() * (max - min + 1))
  const choose = <T>(list: readonly T[]) => list[roll(0, list.length - 1)]!
  const dateIn = (from: number, to: number) => addDays(start, roll(from, to))
  const unusedVariants = new Map<LetterForm, number[]>()
  function render(form: LetterForm, from: Sender, variant?: number) {
    if (variant === undefined) {
      const available = unusedVariants.get(form) ?? []
      if (available.length === 0)
        available.push(...form.variants.map((_, index) => index))
      const [next] = available.splice(roll(0, available.length - 1), 1)
      variant = next!
      unusedVariants.set(form, available)
    }
    return subjectOf(form, variant, from.profile.topic)
  }
  const chainCount =
    chainAnchor || (absender >= 3 && briefe >= 20 && zahlungen >= 8)
      ? Math.min(
          Math.max(1, Math.round(briefe / 160)),
          Math.max(1, Math.floor(zahlungen / 8)),
        )
      : 0
  const collectorCount = chainCount
    ? Math.min(
        Math.max(1, Math.round(chainCount / 5)),
        Math.max(1, absender - 1),
      )
    : 0

  const regularSenders = Array.from(
    { length: Math.max(1, absender - collectorCount) },
    (_, index) => sender(index + 1, profileMix[index % profileMix.length]!),
  )
  const collectors = Array.from({ length: collectorCount }, (_, index) =>
    sender(regularSenders.length + index + 1, profiles.collector),
  )
  const allSenders = [...regularSenders, ...collectors]
  const city = regularSenders[0]!
  const trades =
    regularSenders.find((entry) => entry.profile === profiles.repair) ?? city
  const contractSenders = regularSenders.filter(
    (entry) => entry.profile.contract,
  )
  const billingSenders = regularSenders.filter((entry) => entry.profile.bills)
  const days = new Map<string, Day>()
  const dayEntry = (date: string) => {
    let entry = days.get(date)
    if (!entry) {
      entry = { date, letters: [], actions: [] }
      days.set(date, entry)
    }
    return entry
  }
  let letterCount = 0
  let paymentCount = 0
  const add = (
    data: Omit<LetterDraft, 'key'>,
    key = `B-${String(letterCount + 1).padStart(6, '0')}`,
  ) => {
    const letter = makeLetter({ ...data, key })
    dayEntry(data.day).letters.push(letter)
    letterCount++
    if (letter.extraction?.payment) paymentCount++
    return letter.key
  }
  function act(date: string, action: Action) {
    dayEntry(date).actions.push(action)
  }
  let paidCount = 0
  let bundledCount = 0
  function settle(
    date: string,
    letters: string[],
    adjustment?: 'fee' | 'rounding',
  ) {
    act(date, { kind: 'settle', letters, adjustment })
    paidCount += letters.length
    if (letters.length > 1) bundledCount += letters.length
  }
  const foldersDay = addDays(start, 35)
  const ownFolders = customFolders.slice(0, 3 + Math.round(briefe / 1000))
  act(foldersDay, { kind: 'folders', folders: ownFolders })

  if (anchored) {
    const april2023 = '2023-04-17'
    const day =
      start <= april2023 && april2023 <= bis
        ? april2023
        : `${String(year - 3).padStart(4, '0')}-04-17`
    const invoice = `SL-${day.slice(0, 4)}-0417`
    const key = add({
      day,
      sender: city,
      subject: render(forms.utilityBill, city, 0),
      invoice,
      payment:
        zahlungen > 0 ? makePayment(city, invoice, day, 9_486) : undefined,
      pages: 2,
    })
    if (zahlungen > 0) settle(addDays(day, 13), [key])
  }

  for (let index = 0; index < chainCount; index++) {
    // The first complete chain has its own date and reference in every world
    // with anchors. Other claims vary in how far they escalate.
    const anchor = chainAnchor && index === 0
    const day = anchor
      ? `${String(year - 2).padStart(4, '0')}-02-05`
      : dateIn(0, span - 112)
    const creditor = anchor ? trades : choose(billingSenders)
    const invoice = `MF-${day.slice(0, 4)}-${String(index + 1).padStart(4, '0')}`
    const cents = anchor
      ? 16_875
      : (creditor.profile.baseCents ?? 12_500) + roll(0, 2_500)
    let key = add(
      {
        day,
        sender: creditor,
        invoice,
        subject: render(choose(creditor.profile.bills!), creditor),
        payment: makePayment(creditor, invoice, day, cents),
      },
      anchor ? 'Mahnung-Anker-Rechnung' : undefined,
    )
    const levels = anchor || index % 5 === 0 ? 3 : index % 3 === 0 ? 2 : 1
    let current = day
    for (let level = 1; level <= levels; level++) {
      current = addDays(
        current,
        level === 1 ? (anchor ? 28 : roll(21, 35)) : 16,
      )
      const from =
        level === 3
          ? collectors[Math.floor(index / 5) % collectorCount]!
          : creditor
      const form =
        level === 3
          ? forms.collection
          : level === 2
            ? forms.lastReminder
            : forms.firstReminder
      key = add(
        {
          day: current,
          sender: from,
          invoice,
          customer: creditor.customer,
          subject: render(form, from, anchor ? 0 : undefined),
          creditor: level === 3 ? creditor : undefined,
          payment: makePayment(
            from,
            invoice,
            current,
            cents + [0, 0, 450, 2_950][level]!,
            level,
            level >= 2 ? cents : undefined,
          ),
          uncertain:
            level === 3 && !anchor && index % 10 === 5
              ? ['creditor_name']
              : undefined,
        },
        anchor && level === 3 ? 'Mahnung-Anker-Inkasso' : undefined,
      )
    }
    if (index % 7 !== 1) settle(addDays(current, 8), [key])
  }

  // Pending letters arrive within the final two days, after the delay grows.
  const tail = addDays(bis, -1)
  const reserve = (fraction: number, minimum: number) =>
    briefe >= minimum ? Math.max(1, Math.round(briefe * fraction)) : 0
  for (let index = 0; index < reserve(0.01, 20); index++) {
    const from = choose(regularSenders)
    add({
      sender: from,
      day: addDays(tail, index % 2),
      subject: render(choose(from.profile.news), from),
      waiting: true,
    })
  }
  for (let index = 0; index < reserve(0.001, 50); index++) {
    const from = choose(regularSenders)
    const key = add({
      sender: from,
      day: tail,
      subject: render(choose(from.profile.news), from),
      waiting: true,
    })
    act(tail, { kind: 'private', letter: key })
  }
  for (let index = 0; index < reserve(0.02, 10); index++) {
    const from =
      regularSenders.find((entry) => entry.profile === profiles.doctor) ?? city
    add({
      sender: from,
      day: dateIn(0, span),
      source: 'privat',
      subject: render(forms.privateNotice, from),
    })
  }
  for (let index = 0; index < reserve(0.01, 10); index++) {
    const from = choose(
      regularSenders.filter((entry) => entry.profile.kind === 'firma'),
    )
    const discarded = addDays(bis, -(index % 8))
    const day = dateIn(0, daysBetween(start, discarded) - 2)
    const key = add({
      sender: from,
      day,
      subject: render(forms.brochure, from),
    })
    act(discarded, { kind: 'trash', letter: key })
  }

  const firstContract = new Map<number, { date: string; number: string }>()
  const countContracts = Math.min(
    vertraege,
    Math.max(Number(anchored), briefe - letterCount),
  )
  for (let index = 0; index < countContracts; index++) {
    const anchor = anchored && index === 0
    const from = anchor
      ? city
      : contractSenders[index % contractSenders.length]!
    const terms = from.profile.contract!
    const day = anchor ? addMonths(bis, -10) : dateIn(0, span - 5)
    const end = anchor ? addDays(bis, 45) : addMonths(day, choose([12, 24, 36]))
    const contractNumber = `VT-${from.key}-${String(index + 1).padStart(5, '0')}`
    const recorded = firstContract.get(from.key)
    if (!recorded || recorded.date > day)
      firstContract.set(from.key, { date: day, number: contractNumber })
    const key = add(
      {
        sender: from,
        day,
        contractNumber,
        subject: subjectOf(forms.contract, roll(0, 3), terms.title),
        contract: {
          kind: terms.category === 'versicherung' ? 'versicherung' : 'vertrag',
          title: terms.title,
          contract_number: contractNumber,
          premium_amount: (
            (from.profile.baseCents! + (anchor ? 0 : roll(0, 2_000))) /
            100
          ).toFixed(2),
          premium_interval: terms.interval,
          category: terms.category,
          end_date: end,
          notice_period: anchor
            ? '30 Tage zum Laufzeitende'
            : '1 Monat zum Laufzeitende',
          next_premium_change: anchor ? end : addMonths(day, 12),
        },
        pages: index % 4 === 0 ? roll(5, 8) : roll(1, 3),
      },
      anchor ? 'Vertrag-Anker' : undefined,
    )
    if (!anchor && index % 6 === 0)
      act(addDays(day, 3), { kind: 'contract', letter: key, end: false })
    if (!anchor && index % 5 === 0 && end <= bis)
      act(end, { kind: 'contract', letter: key, end: true })
  }

  // Some bills are issued within days of each other for related visits or
  // orders. Reserve a few such groups even in a sparsely populated world.
  const groupedSenders = regularSenders.filter(
    ({ profile }) =>
      profile === profiles.repair ||
      profile === profiles.dentist ||
      profile === profiles.retail,
  )
  const groupBudget = Math.max(2, Math.round(zahlungen * 0.009))
  const scheduledGroups = Math.max(1, Math.round(briefe / 1000))
  for (let group = 0; group < scheduledGroups; group++) {
    const size = 2 + (group % 3)
    if (
      bundledCount + size > groupBudget ||
      briefe - letterCount < size + 6 ||
      zahlungen - paymentCount <= size
    )
      break
    const from =
      group === 0 || !groupedSenders.length ? trades : choose(groupedSenders)
    const day = dateIn(45, span - 55)
    const keys = Array.from({ length: size }, (_, index) => {
      const arrival = addDays(day, index * 2)
      const invoice = `SB-${day.slice(0, 4)}-${group + 1}-${index + 1}`
      return add({
        sender: from,
        day: arrival,
        subject: render(from.profile.bills![0]!, from, index),
        invoice,
        payment: makePayment(
          from,
          invoice,
          arrival,
          from.profile.baseCents! + roll(-1_500, 2_500),
        ),
      })
    })
    settle(addDays(day, 17), keys)
  }

  const remaining = briefe - letterCount
  const counts = new Map<Sender, number>()
  // Give each sender some correspondence, then give regular services a
  // larger share of mail than the occasional workshop or shop.
  const recurring = regularSenders.filter((entry) => entry.profile.cycle)
  for (let index = 0; index < remaining; index++) {
    const from =
      regularSenders[index] ??
      choose(index % 5 < 3 ? recurring : regularSenders)
    counts.set(from, (counts.get(from) ?? 0) + 1)
  }
  const candidates = [...counts]
    .flatMap(([from, count]) => {
      const monthCount = jahre * 12
      const cycle = from.profile.cycle
      const slots = cycle ? Math.floor(monthCount / cycle) : 0
      const firstCycle =
        cycle && count <= slots
          ? roll(0, slots - count) * cycle + roll(0, cycle - 1)
          : null
      const arrival = roll(2, 20)
      return Array.from({ length: count }, (_, index) => {
        const month =
          firstCycle !== null && cycle
            ? firstCycle + index * cycle
            : Math.floor(((index + random()) * monthCount) / count)
        const day = addDays(
          addMonths(start, month),
          firstCycle !== null ? arrival + roll(-2, 2) : roll(0, 24),
        )
        const weight =
          from.profile === profiles.telecom
            ? 0.35
            : from.profile === profiles.tax
              ? 0.55
              : 1
        return {
          from,
          day: day >= tail ? addDays(tail, -1) : day,
          priority: random() * weight,
          taskPriority: random(),
        }
      })
    })
    .sort((a, b) => a.day.localeCompare(b.day))

  // Make recent mail visible even in a short sample. Leave the last two days
  // to the policy's waiting letters.
  for (
    let index = 0;
    index <
    Math.min(candidates.length, Math.max(3, Math.round(remaining / 50)));
    index++
  ) {
    candidates[candidates.length - 1 - index]!.day = addDays(
      bis,
      -3 - (index % 24),
    )
  }
  candidates.sort((a, b) => a.day.localeCompare(b.day))
  const payable = candidates.filter(({ from }) => from.profile.bills)
  const selected = new Set(
    payable
      .sort((a, b) => b.priority - a.priority)
      .slice(0, Math.max(0, zahlungen - paymentCount)),
  )
  const taskLetters = new Set(
    candidates
      .filter((item) => !selected.has(item) && item.from.profile.requests)
      .sort((a, b) => b.taskPriority - a.taskPriority)
      .slice(0, Math.round(briefe * 0.09)),
  )
  const counters = new Map<
    Sender,
    { letters: number; bills: number; news: number }
  >()
  const previous = new Map<Sender, string>()
  const bills: ScheduledPayment[] = []
  const ruleLetters = new Map<
    Sender,
    { key: string; day: string; folder: string; priority: number }
  >()
  let handFiled = 0
  let manualCases = 0
  let deferredTasks = 0

  for (const [index, item] of candidates.entries()) {
    const { from, day } = item
    const entry = from.profile
    const distance = daysBetween(day, bis)
    const counter = counters.get(from) ?? {
      letters: 0,
      bills: roll(0, 11),
      news: roll(0, 11),
    }
    counters.set(from, counter)
    const sequence = ++counter.letters
    const numbered = `RE-${from.key}-${String(sequence).padStart(5, '0')}`
    const isPayment = selected.has(item)
    const form = isPayment
      ? entry.bills![counter.bills++ % entry.bills!.length]!
      : taskLetters.has(item)
        ? choose(entry.requests!)
        : entry.news[counter.news++ % entry.news.length]!
    const subject = render(form, from)
    const cents =
      (entry.baseCents ?? 3_900) +
      (Number(day.slice(0, 4)) - Number(start.slice(0, 4))) * 181 +
      roll(-850, 850)
    const invoice =
      isPayment || subject.type === 'rechnung' ? numbered : undefined
    const payment = isPayment
      ? makePayment(from, invoice!, day, cents)
      : undefined
    const file =
      subject.type === 'bescheid'
        ? `AZ-${from.key}-${day.slice(0, 4)}-${sequence}`
        : undefined
    const knownContract = firstContract.get(from.key)
    const contractNumber =
      knownContract && knownContract.date <= day
        ? knownContract.number
        : entry.contract
          ? `KD-${from.key}-A`
          : undefined
    const task: Task | undefined = form.task && {
      kind: form.task.kind,
      title: form.task.title,
      due_date: addDays(day, form.task.days),
      due_time:
        form.task.kind === 'termin'
          ? choose(['08:45', '10:30', '14:15', '16:00'])
          : null,
      place: form.task.kind === 'termin' ? from.name : null,
      due_date_uncertain: false,
    }
    const pageRoll = roll(1, 100)
    const key = add({
      day,
      sender: from,
      subject,
      invoice,
      file,
      contractNumber,
      task,
      payment,
      creditCents: form.amount === 'credit' ? roll(800, 9_500) : undefined,
      debitCents: form.amount === 'debit' ? cents : undefined,
      rateCents: form.amount === 'rate' ? cents : undefined,
      uncertain:
        index % 68 === 23
          ? ['sender_name', 'letter_date']
          : index % 47 === 12
            ? ['letter_date']
            : undefined,
      pages: pageRoll <= 2 ? roll(5, 8) : pageRoll <= 27 ? roll(2, 3) : 1,
    })

    if (payment) {
      bills.push({
        from,
        letter: key,
        arrival: day,
        payDay: addDays(payment.due_date!, roll(-4, 6)),
      })
    }
    if (task && distance > 30 && index % 31 !== 0) {
      act(addDays(task.due_date!, -1), { kind: 'finish-task', letter: key })
    } else if (
      task &&
      distance <= 30 &&
      (deferredTasks === 0 || index % 11 === 0)
    ) {
      act(addDays(bis, -1), { kind: 'defer-task', letter: key })
      deferredTasks++
    }

    if (!isPayment && index % 73 === 4) {
      act(addDays(day, 1), { kind: 'note', letter: key })
      act(addDays(day, 1), { kind: 'tag', letter: key })
    }
    if (day >= foldersDay && (handFiled === 0 || index % 33 === 5)) {
      act(addDays(day, 1), {
        kind: 'file',
        letter: key,
        folder: choose(ownFolders).name,
      })
      handFiled++
    }
    const folder = ruleFolder.get(entry)
    if (day >= foldersDay && folder && ownFolders.includes(folder)) {
      const priority = item.priority
      const previousRule = ruleLetters.get(from)
      if (!previousRule || previousRule.priority < priority) {
        ruleLetters.set(from, {
          key,
          day,
          folder: folder.name,
          priority,
        })
      }
    }
    const related = previous.get(from)
    if (
      related &&
      !isPayment &&
      entry.cycle &&
      (manualCases === 0 || index % 52 === 1)
    ) {
      act(addDays(day, 1), { kind: 'case', letter: key, related })
      manualCases++
    }
    if (!isPayment && !task && !file && contractNumber) previous.set(from, key)
  }
  const ruleCount = reserve(0.005, 20)
  for (const { key, day, folder } of [...ruleLetters.values()]
    .sort((a, b) => b.priority - a.priority)
    .slice(0, ruleCount)) {
    act(addDays(day, 1), { kind: 'rule', letter: key, folder })
  }

  // Put off recent bills first, including some that return to the open list.
  const deferredCount = Math.round(paymentCount * 0.01)
  const deferred = new Set(
    bills.slice(Math.max(0, bills.length - deferredCount)),
  )
  const liftDay = addDays(bis, -3)
  const liftable = bills.filter(
    (bill) => !deferred.has(bill) && bill.arrival <= liftDay,
  )
  const liftedCount = Math.max(
    Number(paymentCount >= 100),
    Math.round(paymentCount * 0.002),
  )
  const lifted = new Set(
    liftable.slice(Math.max(0, liftable.length - liftedCount)),
  )
  const payableBills = bills.filter((bill, index) => {
    if (deferred.has(bill)) {
      act(tail, { kind: 'defer-payment', letter: bill.letter })
      return false
    }
    if (lifted.has(bill)) {
      act(liftDay, { kind: 'defer-payment', letter: bill.letter })
      act(tail, { kind: 'undefer-payment', letter: bill.letter })
      return false
    }
    // A few older bills were forgotten. Recent ones can still be outstanding.
    return daysBetween(bill.arrival, bis) > 35 && index % 67 !== 9
  })
  const bundleBudget =
    Math.round((paidCount + payableBills.length) * 0.045) - bundledCount
  const { groups, grouped } = groupPayments(
    payableBills,
    Math.max(0, bundleBudget),
  )
  for (const [index, payments] of groups.entries()) {
    const day = payments
      .map(({ payDay }) => payDay)
      .reduce((a, b) => (a > b ? a : b))
    const adjustment =
      index % 10 === 5 ? (index % 20 === 5 ? 'fee' : 'rounding') : undefined
    settle(
      day,
      payments.map(({ letter }) => letter),
      adjustment,
    )
  }
  for (const bill of payableBills)
    if (!grouped.has(bill)) settle(bill.payDay, [bill.letter])

  return {
    start,
    tail,
    senders: allSenders.map(
      ({ key, name, address, phone, email, website, iban, customer }) => ({
        key,
        name,
        address,
        phone,
        email,
        website,
        iban,
        customer,
      }),
    ),
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  }
}
