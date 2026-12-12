import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import { ArchiveError, assertEmptyTarget, generateLargeArchive } from './run.js'

function todayInBerlin() {
  const parts = new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  return ['year', 'month', 'day']
    .map((type) => parts.find((part) => part.type === type)!.value)
    .join('-')
}

async function askPassword() {
  if (!process.stdin.isTTY)
    throw new ArchiveError(
      'Setze POSTFUCHS_BESTAND_PASSWORT oder starte den Befehl in einem Terminal.',
    )
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done()
    },
  })
  const prompt = createInterface({
    input: process.stdin,
    output: silent,
    terminal: true,
  })
  const controller = new AbortController()
  prompt.once('SIGINT', () => controller.abort())
  prompt.once('close', () => controller.abort())
  process.stderr.write('Passwort für das neue Konto (Eingabe verdeckt): ')
  try {
    return await prompt.question('', { signal: controller.signal })
  } catch {
    throw new ArchiveError('Die Passworteingabe wurde abgebrochen.')
  } finally {
    prompt.close()
    process.stderr.write('\n')
  }
}

async function main() {
  const passwordFromEnvironment = process.env.POSTFUCHS_BESTAND_PASSWORT
  delete process.env.POSTFUCHS_BESTAND_PASSWORT
  const defaults = {
    briefe: '3000',
    absender: '300',
    jahre: '5',
    zahlungen: '1500',
    vertraege: '200',
    seed: '223',
  }
  const args = (() => {
    try {
      return parseArgs({
        options: {
          ziel: { type: 'string' },
          briefe: { type: 'string', default: defaults.briefe },
          absender: { type: 'string', default: defaults.absender },
          jahre: { type: 'string', default: defaults.jahre },
          zahlungen: { type: 'string', default: defaults.zahlungen },
          vertraege: { type: 'string', default: defaults.vertraege },
          seed: { type: 'string', default: defaults.seed },
          bis: { type: 'string', default: todayInBerlin() },
          benutzer: { type: 'string', default: 'probe' },
          hilfe: { type: 'boolean' },
        },
      }).values
    } catch {
      throw new ArchiveError(
        'Die Optionen sind ungültig. Die verfügbaren Optionen zeigt --hilfe.',
      )
    }
  })()
  if (args.hilfe) {
    console.log(`npm run bestand:erzeugen -- --ziel <Ordner> [Optionen]

--briefe <Anzahl>       Briefe (${defaults.briefe})
--absender <Anzahl>     Absender (${defaults.absender})
--jahre <Anzahl>        Jahre (${defaults.jahre})
--zahlungen <Anzahl>    Briefe mit Zahlung (${defaults.zahlungen})
--vertraege <Anzahl>    Verträge (${defaults.vertraege})
--seed <Zahl>           Zahl für die Wiederholung (${defaults.seed})
--bis <JJJJ-MM-TT>      Letzter Tag (heute in Europe/Berlin)
--benutzer <Name>       Konto (probe)
--hilfe                 Diese Hilfe anzeigen`)
    return
  }
  if (!args.ziel?.trim())
    throw new ArchiveError('Gib mit --ziel ein Verzeichnis an.')
  const target = resolve(process.env.INIT_CWD ?? process.cwd(), args.ziel)
  await assertEmptyTarget(target)
  function readNumber(name: keyof typeof defaults) {
    const value = args[name]
    if (!/^\d+$/u.test(value))
      throw new ArchiveError(`Ungültiger Wert für --${name}.`)
    return Number(value)
  }

  const result = await generateLargeArchive({
    ziel: target,
    briefe: readNumber('briefe'),
    absender: readNumber('absender'),
    jahre: readNumber('jahre'),
    zahlungen: readNumber('zahlungen'),
    vertraege: readNumber('vertraege'),
    seed: readNumber('seed'),
    bis: args.bis,
    benutzer: args.benutzer,
    passwort: passwordFromEnvironment ?? (await askPassword()),
    onProgress: (day, count) => console.log(`Bis ${day} · ${count} Briefe`),
  })
  const number = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 })
  const mb = (bytes: number) => `${number.format(bytes / 1_000_000)} MB`
  console.log(`
Fertig nach ${number.format(result.laufzeitMs / 1000)} s.
Briefe · ${result.aktiv} aktiv, ${result.papierkorb} im Papierkorb, ${result.privat} privat, ${result.ohneAnalyse} warten auf Analyse
Absender · ${result.absender}
Vorgänge · ${result.vorgaenge}
Zahlungen · ${result.offen} offen, ${result.bezahlt} bezahlt, ${result.zurueckgestellt} zurückgestellt
Sammelüberweisungen · ${result.sammelueberweisungen}
Verträge · ${result.vertraege}
Aufgaben · ${result.aufgaben}
Ordner · ${result.ordner}
Ablage-Regeln · ${result.regeln}
Größe · archiv/ ${mb(result.archivBytes)}, db/ ${mb(result.dbBytes)}`)
}

main().catch((error: unknown) => {
  console.error(
    error instanceof ArchiveError
      ? error.message
      : 'Der Bestand konnte nicht vollständig erzeugt werden.',
  )
  process.exitCode = 1
})
