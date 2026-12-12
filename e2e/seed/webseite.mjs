import {
  archiveFixtureLetter,
  normalizeSeedName,
} from '../support/seed-helpers.mjs'
import { seedTestAccount } from './konten.mjs'

export const webseiteTime = '2026-12-07T09:00:00Z'
export const webseiteAccount = 'Webseite.Bilder'

const websiteSeed = (language) => ({
  name: language === 'en' ? 'webseite-en' : 'webseite',
  run(sqlite, { archiveDir }) {
    const text = (de, en) => (language === 'en' ? en : de)
    const insertSender = sqlite
      .prepare(
        'INSERT INTO sender (name, normalized_name, kind) VALUES (?, ?, ?) RETURNING id',
      )
      .pluck()
    const sender = (name, kind = 'firma') => ({
      name,
      id: insertSender.get(
        name,
        normalizeSeedName(name).replace(/ (ag|gmbh)$/u, ''),
        kind,
      ),
    })
    const insertTag = sqlite
      .prepare(
        `INSERT INTO tag (name, color, shelf_position, origin)
         VALUES (?, ?, ?, 'user') RETURNING id`,
      )
      .pluck()
    const linkTag = sqlite.prepare(
      'INSERT INTO document_tag (document_id, tag_id, origin) VALUES (?, ?, ?)',
    )
    const insertCase = sqlite
      .prepare(
        `INSERT INTO "case" (title, sender_id, status, dunning_level)
         VALUES (?, ?, ?, ?) RETURNING id`,
      )
      .pluck()
    const insertLetter = sqlite
      .prepare(
        `INSERT INTO document (sha256, source, original_file_name, original_path,
           page_count, received_at, letter_date, doc_type, sender_id, sender_name_read,
           case_id, summary, customer_number, contract_number, ocr_status,
           analysis_status, analyzed_at, origin, user_fields)
         VALUES (@sha256, @source, @fileName, @originalPath,
           1, @receivedAt, @date, @type, @senderId, @senderNameRead,
           @caseId, @title, @customerNumber, @contractNumber, 'complete',
           @analysisStatus, @analyzedAt, @origin, @userFields)
         RETURNING id`,
      )
      .pluck()
    const insertPayment = sqlite.prepare(
      `INSERT INTO payment (case_id, document_id, amount_cents, principal_cents,
         recipient, iban, reference_text, due_date, dunning_level, status,
         paid_at, settled_at)
       VALUES (@caseId, @documentId, @amount, @principal, @recipient, @iban,
         @reference, @dueDate, @dunningLevel, @status, @paidAt, @settledAt)`,
    )
    const insertContract = sqlite
      .prepare(
        `INSERT INTO contract (kind, category, provider_id, title,
           contract_number, premium_cents, premium_interval)
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .pluck()
    const linkContract = sqlite.prepare(
      'INSERT INTO contract_document (contract_id, document_id) VALUES (?, ?)',
    )
    const insertTask = sqlite.prepare(
      `INSERT INTO task (document_id, source, kind, title, due_on, due_time, created_at)
       VALUES (?, 'ki', ?, ?, ?, ?, ?)`,
    )

    const letter = (
      from,
      date,
      title,
      type,
      tag,
      {
        caseId = null,
        customerNumber = null,
        contractNumber = null,
        fixture,
        privateMail = false,
      } = {},
    ) => {
      const { sha256, originalPath } = archiveFixtureLetter(
        archiveDir,
        date.slice(0, 7).replace('-', '/'),
        `webseite-${date}-${title}`,
        fixture,
      )
      const receivedAt = `${date}T09:00:00Z`
      const origin = privateMail ? 'user' : 'ai'
      const documentId = insertLetter.get({
        sha256,
        originalPath,
        source: privateMail ? 'privat' : 'scan',
        fileName: `${title.replaceAll(',', '')}.pdf`,
        receivedAt,
        date,
        type,
        senderId: from.id,
        senderNameRead: privateMail ? null : from.name,
        caseId,
        title,
        customerNumber,
        contractNumber,
        analysisStatus: privateMail ? 'skipped' : 'complete',
        analyzedAt: privateMail ? null : receivedAt,
        origin,
        userFields: privateMail
          ? '["sender","letter_date","summary","tags"]'
          : '[]',
      })
      if (tag) linkTag.run(documentId, tag, origin)
      return documentId
    }
    const payment = (from, caseId, documentId, amount, fields) =>
      insertPayment.run({
        caseId,
        documentId,
        amount,
        principal: null,
        recipient: from.name,
        iban: null,
        reference: null,
        dueDate: null,
        dunningLevel: 0,
        status: 'offen',
        paidAt: null,
        settledAt: null,
        ...fields,
      })
    const invoice = (
      from,
      date,
      title,
      tag,
      amount,
      paymentFields,
      letterFields = {},
    ) => {
      const status = paymentFields.paidAt ? 'erledigt' : 'offen'
      const caseId = insertCase.get(title, from.id, status, 0)
      const documentId = letter(from, date, title, 'rechnung', tag, {
        caseId,
        ...letterFields,
      })
      payment(from, caseId, documentId, amount, paymentFields)
      return documentId
    }
    const contract = (
      provider,
      category,
      title,
      number,
      premium,
      interval,
      ...letters
    ) => {
      const kind = category === 'versicherung' ? 'versicherung' : 'vertrag'
      const id = insertContract.get(
        kind,
        category,
        provider.id,
        title,
        number,
        premium,
        interval,
      )
      for (const documentId of letters) linkContract.run(id, documentId)
    }

    sqlite.transaction(() => {
      const accountId = seedTestAccount(sqlite, webseiteAccount, 'Kim')
      sqlite
        .prepare('INSERT INTO shelf (id, set_up_at) VALUES (1, ?)')
        .run('2026-10-02T08:30:00Z')
      const electricity = text('Strom', 'Electricity')
      const energyTag = insertTag.get(electricity, 'gelb', 1)
      const phone = insertTag.get(text('Handy', 'Mobile'), 'blau', 2)
      const insurance = insertTag.get(
        text('Versicherung', 'Insurance'),
        'lila',
        3,
      )
      const health = insertTag.get(text('Gesundheit', 'Health'), 'gruen', 4)
      const waste = insertTag.get(text('Abfall', 'Waste'), 'orange', 5)
      const tax = insertTag.get(text('Steuer', 'Tax'), 'tuerkis', 6)
      const car = insertTag.get(text('Auto', 'Car'), 'grau', 7)

      const utility = sender(
        text('Stadtwerke Musterstadt', 'Meadowbrook Energy'),
      )
      const utilityIban = 'DE89370400440532013000'
      const advance = invoice(
        utility,
        '2026-10-02',
        text('Abschlag Strom Oktober', 'October electricity payment'),
        energyTag,
        7200,
        {
          iban: utilityIban,
          reference: text(
            'Kd-Nr. 104 2287 Abschlag Oktober 2026',
            '104 2287 October 2026',
          ),
          status: 'bezahlt',
          paidAt: '2026-10-12',
          settledAt: '2026-10-12T10:00:00Z',
        },
        { customerNumber: '104 2287' },
      )
      // The first letter from this sender already showed the same IBAN.
      const annualBill = invoice(
        utility,
        '2026-11-24',
        text('Jahresabrechnung Strom 2026', '2026 annual electricity bill'),
        energyTag,
        8640,
        {
          iban: utilityIban,
          reference: text(
            'Kd-Nr. 104 2287 Jahresabrechnung 2026',
            '104 2287 Annual bill 2026',
          ),
          dueDate: '2026-12-15',
        },
        {
          customerNumber: '104 2287',
          fixture: text(
            'erfundene-jahresabrechnung',
            'erfundene-jahresabrechnung-en',
          ),
        },
      )

      const mobile = sender(text('Funkwerk Mobil GmbH', 'Fernwick Mobile'))
      const mobileTitle = text('Mobilfunk November', 'November mobile bill')
      const mobileCase = insertCase.get(mobileTitle, mobile.id, 'offen', 1)
      const mobileBill = letter(
        mobile,
        '2026-11-03',
        mobileTitle,
        'rechnung',
        phone,
        {
          caseId: mobileCase,
          contractNumber: 'FM-20 99 71',
        },
      )
      const mobileReminder = letter(
        mobile,
        '2026-11-28',
        text('1. Mahnung', 'First payment reminder'),
        'mahnung',
        phone,
        {
          caseId: mobileCase,
          contractNumber: 'FM-20 99 71',
        },
      )
      const mobileTransfer = {
        iban: 'DE02120300000000202051',
        reference: text(
          'FM-20 99 71 Mobilfunk November 2026',
          'FM-20 99 71 November 2026',
        ),
      }
      payment(mobile, mobileCase, mobileBill, 2499, {
        ...mobileTransfer,
        dueDate: '2026-11-17',
        status: 'ersetzt',
      })
      payment(mobile, mobileCase, mobileReminder, 2749, {
        ...mobileTransfer,
        principal: 2499,
        dueDate: '2026-12-10',
        dunningLevel: 1,
      })
      sqlite
        .prepare(
          `INSERT INTO note (document_id, kind, text, occurred_at, created_at, created_by_account_id)
         VALUES (?, 'notiz', ?, ?, ?, ?)`,
        )
        .run(
          mobileBill,
          text(
            'Am 1.12. angerufen, Lastschrift war geplatzt. Zahle per Überweisung.',
            'Called on 1 December. The direct debit failed, so I’ll pay by bank transfer.',
          ),
          '2026-12-01T10:00:00Z',
          '2026-12-01T10:00:00Z',
          accountId,
        )

      const insurer = sender(
        text('Musterversicherung AG', 'Briarwood Insurance'),
        'versicherung',
      )
      const householdBill = invoice(
        insurer,
        '2026-12-01',
        text(
          'Beitrag Hausratversicherung 2027',
          '2027 contents insurance premium',
        ),
        insurance,
        6480,
        { dueDate: '2027-01-02' },
        { contractNumber: 'HR-558 201' },
      )
      const practice = sender(
        text('Hausarztpraxis Sonnenweg', 'Sunfield Medical Centre'),
      )
      invoice(
        practice,
        '2026-11-26',
        text('Privatrechnung Vorsorge', 'Health check invoice'),
        health,
        3850,
        {
          dueDate: '2026-12-20',
        },
      )
      const city = sender(
        text('Stadt Musterstadt', 'Meadowbrook Council'),
        'behoerde',
      )
      const wasteTitle = text(
        'Abfallgebühren 2027',
        '2027 waste collection fees',
      )
      const wasteCase = insertCase.get(wasteTitle, city.id, 'offen', 0)
      const wasteBill = letter(
        city,
        '2026-11-30',
        wasteTitle,
        'bescheid',
        waste,
        { caseId: wasteCase },
      )
      payment(city, wasteCase, wasteBill, 12400, { dueDate: '2027-02-15' })

      const taxOffice = sender(
        text('Finanzamt Beispielstadt', 'Meadowbrook Tax Office'),
        'behoerde',
      )
      const taxNotice = letter(
        taxOffice,
        '2026-11-25',
        text('Einkommensteuer 2025', '2025 income tax assessment'),
        'bescheid',
        tax,
      )
      insertTask.run(
        taxNotice,
        'frist',
        text(
          'Bescheid prüfen, Einspruch bis 28.12.2026 möglich',
          'Check the tax assessment and appeal by 28 December if needed',
        ),
        '2026-12-28',
        null,
        '2026-11-25T09:00:00Z',
      )
      const dentist = sender(
        text('Zahnarztpraxis Lindenhof', 'Linden Court Dental Practice'),
      )
      const appointment = letter(
        dentist,
        '2026-12-01',
        text('Erinnerung Vorsorgetermin', 'Dental check-up reminder'),
        'info',
        health,
      )
      insertTask.run(
        appointment,
        'termin',
        text('Vorsorgetermin', 'Dental check-up'),
        '2026-12-17',
        '10:30',
        '2026-12-01T09:00:00Z',
      )

      const autoInsurer = sender(
        text('Beispiel Autoversicherung', 'Oakfen Motor Insurance'),
        'versicherung',
      )
      const autoPolicy = letter(
        autoInsurer,
        '2026-11-20',
        text(
          'Kfz-Haftpflicht, Beitragsübersicht 2027',
          '2027 third-party car insurance premium',
        ),
        'vertrag',
        car,
        {
          contractNumber: 'KH-77 3410',
        },
      )
      letter(
        sender(text('Möbelhaus Beispiel', 'Elmstead Furniture')),
        '2026-12-02',
        text('Winterangebote', 'Winter sale'),
        'werbung',
      )
      letter(
        practice,
        '2026-11-27',
        text('Laborbefund', 'Lab results'),
        null,
        health,
        {
          privateMail: true,
        },
      )

      contract(
        insurer,
        'versicherung',
        text('Hausratversicherung', 'Contents insurance'),
        'HR-558 201',
        6480,
        'jährlich',
        householdBill,
      )
      contract(
        autoInsurer,
        'versicherung',
        text('Kfz-Haftpflicht', 'Third-party car insurance'),
        'KH-77 3410',
        41200,
        'jährlich',
        autoPolicy,
      )
      contract(
        mobile,
        'telekommunikation',
        text('Mobilfunk', 'Mobile phone plan'),
        'FM-20 99 71',
        2499,
        'monatlich',
        mobileBill,
      )
      contract(
        utility,
        'energie',
        electricity,
        '104 2287',
        7200,
        'monatlich',
        annualBill,
        advance,
      )
    })()
  },
})

export const webseite = websiteSeed('de')
export const webseiteEn = websiteSeed('en')
