import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { eq } from 'drizzle-orm'
import { aiProviderSchema } from '@postfuchs/shared'
import {
  createAnalysisWorker,
  createExtractor,
  defaultModels,
} from '../src/analysis/index.js'
import { runCost } from '../src/analysis/prices.js'
import type { ExtractionOutcome, Extractor } from '../src/analysis/provider.js'
import { loadConfig, Secret } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import {
  analysisRuns,
  cases,
  contractDocuments,
  contracts,
  documents,
  payments,
} from '../src/db/schema.js'
import { letters } from '../test/letters/letters.js'
import { createTextPdf } from '../test/letters/pdf.js'

const usd = new Intl.NumberFormat('de-DE', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 5,
  maximumFractionDigits: 5,
})
const diagnosticFields = new Set(['subject', 'summary', 'keywords'])

function compareFields(expected: object, actual: object, prefix = '') {
  const actualFields = actual as Record<string, unknown>
  let matches = true
  for (const [key, expectedValue] of Object.entries(expected)) {
    const actualValue = actualFields[key]
    const field = prefix + key
    if (
      expectedValue &&
      typeof expectedValue === 'object' &&
      !Array.isArray(expectedValue) &&
      actualValue &&
      typeof actualValue === 'object' &&
      !Array.isArray(actualValue)
    ) {
      if (!compareFields(expectedValue, actualValue, `${field}.`))
        matches = false
    } else {
      const equal = isDeepStrictEqual(actualValue, expectedValue)
      const diagnostic = diagnosticFields.has(field)
      console.log(
        `  ${field}: ${equal ? 'OK' : diagnostic ? 'abweichend (Hinweis)' : 'abweichend'}`,
      )
      if (!equal && !diagnostic) matches = false
    }
  }
  return matches
}

async function main() {
  const providerArgument = process.argv
    .find((argument) => argument.startsWith('--anbieter='))
    ?.slice('--anbieter='.length)
  const parsedProvider = aiProviderSchema.safeParse(
    providerArgument ?? 'anthropic',
  )
  const provider = parsedProvider.success ? parsedProvider.data : undefined
  const variable =
    provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'
  const message = `Der Live-Test kostet Geld. Bitte ${variable} setzen und --ich-zahle übergeben (Anbieter wählen mit --anbieter=anthropic oder --anbieter=openai).`
  if (!provider || !process.argv.includes('--ich-zahle')) {
    console.error(message)
    process.exitCode = 1
    return
  }
  const rawKey = process.env[variable]
  const apiKey = rawKey ? new Secret(rawKey) : undefined
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.OPENAI_API_KEY
  if (!apiKey) {
    console.error(message)
    process.exitCode = 1
    return
  }

  process.exitCode = await runLiveAnalysis(
    createExtractor(provider, { apiKey, model: defaultModels[provider] }),
  )
}

export async function runLiveAnalysis(extractor: Extractor): Promise<number> {
  const root = mkdtempSync(join(tmpdir(), 'postfuchs-live-'))
  try {
    const scanDir = join(root, 'scan')
    const scanPrivateDir = join(root, 'scan-privat')
    mkdirSync(scanDir)
    mkdirSync(scanPrivateDir)
    const config = loadConfig({
      NODE_ENV: 'test',
      POSTFUCHS_SCAN_DIR: scanDir,
      POSTFUCHS_SCAN_PRIVATE_DIR: scanPrivateDir,
      POSTFUCHS_ARCHIVE_DIR: join(root, 'archiv'),
      POSTFUCHS_DATA_DIR: join(root, 'db'),
    })
    const { db, sqlite } = openDatabase(config.dataDir)
    try {
      const outcomes: ExtractionOutcome[] = []
      const recording: Extractor = {
        provider: extractor.provider,
        model: extractor.model,
        async extract(pdf, signal, folders) {
          const outcome = await extractor.extract(pdf, signal, folders)
          outcomes.push(outcome)
          return outcome
        },
      }
      const worker = createAnalysisWorker({
        db,
        config,
        getExtractor: () => recording,
        logger: { info() {} },
      })
      let totalMicroUsd = 0
      let unpriced = 0
      let exitCode = 0
      for (const letter of [
        letters.rechnung,
        letters.mahnung,
        letters.versicherung,
        letters.werbung,
      ]) {
        const pdf = createTextPdf(letter.lines)
        const sha256 = createHash('sha256').update(pdf).digest('hex')
        const directory = join('2026', '11', sha256)
        const originalPath = join(directory, 'original.pdf')
        const ocrPath = join(directory, 'durchsuchbar.pdf')
        mkdirSync(join(config.archiveDir, directory), { recursive: true })
        writeFileSync(join(config.archiveDir, originalPath), pdf)
        writeFileSync(join(config.archiveDir, ocrPath), pdf)
        const { id } = db
          .insert(documents)
          .values({
            sha256,
            source: 'scan',
            originalFileName: `${letter.key}.pdf`,
            originalPath,
            ocrPath,
            ocrSha256: sha256,
            ocrStatus: 'complete',
          })
          .returning({ id: documents.id })
          .get()

        await worker.analyzeDocument(id)

        const doc = db
          .select()
          .from(documents)
          .where(eq(documents.id, id))
          .get()
        const caseId = doc?.caseId ?? null
        const matchedCase =
          caseId === null
            ? null
            : db.select().from(cases).where(eq(cases.id, caseId)).get()
        const casePayments =
          caseId === null
            ? []
            : db
                .select()
                .from(payments)
                .where(eq(payments.caseId, caseId))
                .all()
        const linkedContracts = db
          .select({ contract: contracts })
          .from(contractDocuments)
          .innerJoin(contracts, eq(contracts.id, contractDocuments.contractId))
          .where(eq(contractDocuments.documentId, id))
          .all()
        const run = db
          .select()
          .from(analysisRuns)
          .where(eq(analysisRuns.documentId, id))
          .get()
        const extraction = outcomes.pop()?.result
        const cost = run ? runCost(run) : ({ kind: 'no_usage' } as const)
        let formattedCost = 'unbekannt'
        if (cost.kind === 'known') {
          totalMicroUsd += cost.microUsd
          formattedCost = usd.format(cost.microUsd / 1_000_000)
        } else {
          unpriced += 1
          if (cost.kind === 'no_usage')
            formattedCost = 'keine Verbrauchsangaben'
        }

        console.log(`\n${letter.key}`)
        console.log(
          'Extrahierte Angaben',
          JSON.stringify(extraction ?? null, null, 2),
        )
        console.log(
          'Datenbank',
          JSON.stringify(
            {
              zahlungen: casePayments,
              vorgang: matchedCase,
              vertraege: linkedContracts,
            },
            null,
            2,
          ),
        )
        console.log(
          `Token und Modell: ${run?.inputTokens ?? 0} Eingabe, ${run?.outputTokens ?? 0} Ausgabe, ${run?.model ?? 'unbekannt'}`,
        )
        console.log(`Geschätzte Kosten: ${formattedCost}`)
        if (extraction && doc?.analysisStatus === 'complete') {
          console.log('Vergleich mit den erwarteten Angaben')
          // These fixtures use an empty wire value for the absent folder.
          if (!compareFields({ ...letter.expected, folder: null }, extraction))
            exitCode = 1
        } else {
          console.log(
            `Analyse fehlgeschlagen (${doc?.analysisErrorCode ?? 'unbekannt'}).`,
          )
          exitCode = 1
        }
      }
      const total = usd.format(totalMicroUsd / 1_000_000)
      console.log(
        `\nGeschätzte Gesamtkosten: ${unpriced === 0 ? total : `mindestens ${total} (${unpriced} ohne Preis)`}`,
      )
      await worker.stop()
      return exitCode
    } finally {
      sqlite.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

if (import.meta.main)
  main().catch(() => {
    console.error('Der Live-Test konnte nicht abgeschlossen werden.')
    process.exitCode = 1
  })
