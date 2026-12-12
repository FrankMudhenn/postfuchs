import { parseArgs } from 'node:util'
import {
  backupCertificateConfirmSchema,
  backupDefaults,
  backupPasswordSchema,
  backupSettingsUpdateSchema,
  type BackupCertificateWay,
} from '@postfuchs/shared'
import { fetchFtpCertificate, ftpTarget } from './backup/ftp-target.js'
import {
  listRemoteStands,
  restoreFromRemote,
  skipDamagedRemote,
  type RemoteSource,
} from './backup/restore-remote.js'
import { smbSource } from './backup/restore-smb.js'
import { BackupError } from './backup/target.js'
import {
  fetchWebdavCertificate,
  webdavTarget,
  type WebDavTargetOptions,
} from './backup/webdav-target.js'
import { ConfigError, loadConfig } from './config.js'
import {
  emptyInstallation,
  listStands,
  RestoreError,
  restoreBackup,
  type RestoreOptions,
  setUpAgain,
  undoRestore,
} from './backup/restore.js'
import { nasPassword, readNasPassword } from './backup/restore-password.js'

const usage = `Aufruf: restore.js --quelle <Ordner der Sicherung> [--stand <Name>] [--ueberschreiben]
                  [--beschaedigte-auslassen]
       restore.js --quelle <Ordner der Sicherung> --liste
       restore.js --smb //<Adresse>/<Freigabe>[/<Unterordner>] --benutzer <Name>
                  [--stand <Name>] [--ueberschreiben] [--unverschluesselt]
       restore.js --smb //<Adresse>/<Freigabe>[/<Unterordner>] --benutzer <Name> --liste [--unverschluesselt]
       restore.js --webdav https://<Adresse>[:Port]/<Ordner> --benutzer <Name>
                  [--fingerabdruck <SHA-256>] [--liste | --stand <Name>] [--ueberschreiben]
       restore.js --webdav http://<Adresse>[:Port]/<Ordner> --benutzer <Name>
                  --unverschluesselt [--liste | --stand <Name>] [--ueberschreiben]
       restore.js --ftp ftp://<Adresse>[:Port]/<Ordner> --benutzer <Name>
                  [--fingerabdruck <SHA-256> | --unverschluesselt] [--liste | --stand <Name>] [--ueberschreiben]
       restore.js --hilfe
       restore.js --zuruecknehmen`

const smbLocationSchema = backupSettingsUpdateSchema.shape.smb.unwrap().pick({
  host: true,
  share: true,
  path: true,
  username: true,
})

const remoteLocationSchema = backupSettingsUpdateSchema.shape.webdav
  .unwrap()
  .unwrap()
  .omit({ password: true, allowUnencrypted: true })
const unencryptedWarning =
  'Ohne Verschlüsselung gehen deine Briefe sowie Benutzername und Passwort lesbar durchs Heimnetz.'

function remoteLocation(
  kind: BackupCertificateWay,
  address: string,
  username: string | undefined,
  allowUnencrypted: boolean,
) {
  // Keep the original path so URL normalization cannot hide dot segments.
  const location =
    /^(https?|ftp):\/\/(\[[\da-f:]+\]|[a-z\d.-]+)(?::(\d+))?(\/[^?#\\]*)?$/iu.exec(
      address,
    )
  const scheme = location?.[1]?.toLowerCase()
  if (
    !location ||
    !username ||
    (kind === 'ftp' ? scheme !== 'ftp' : scheme === 'ftp')
  )
    throw new RestoreError(usage)

  if (scheme === 'http' && !allowUnencrypted)
    throw new RestoreError(
      `${unencryptedWarning} Wenn du das erlaubst, rufe den Befehl mit --unverschluesselt erneut auf.`,
    )
  if (scheme === 'https' && allowUnencrypted)
    throw new RestoreError(
      'HTTPS ist verschlüsselt. Lass --unverschluesselt weg.',
    )

  const encryption = allowUnencrypted ? 'none' : 'tls'
  const defaultPort =
    kind === 'webdav'
      ? backupDefaults.webdavPort[encryption]
      : backupDefaults.ftpPort
  let path: string
  try {
    // As in ftp:// addresses generally, the folder is relative to the login
    // folder; a second slash makes it absolute (ftp://host//Sicherung).
    const urlPath = location[4] ?? ''
    path = (kind === 'ftp' ? urlPath.replace(/^\//u, '') : urlPath)
      .replace(/\/$/u, '')
      .split('/')
      .map((part) => {
        const name = decodeURIComponent(part)
        if (name.includes('/')) throw new RestoreError(usage)
        return name
      })
      .join('/')
  } catch {
    throw new RestoreError(
      'Bitte prüfe die Schreibweise des Ordners auf dem NAS.',
    )
  }
  const parsed = remoteLocationSchema.safeParse({
    host: location[2]!.replace(/^\[|\]$/gu, ''),
    port: location[3] === undefined ? defaultPort : Number(location[3]),
    encryption,
    path,
    username,
  })
  if (!parsed.success) throw new RestoreError(parsed.error.issues[0]!.message)
  return parsed.data
}

function remoteSource(
  kind: BackupCertificateWay,
  options: WebDavTargetOptions,
): RemoteSource {
  const target = kind === 'webdav' ? webdavTarget(options) : ftpTarget(options)
  const fetchCertificate =
    kind === 'webdav' ? fetchWebdavCertificate : fetchFtpCertificate
  return {
    async open(signal) {
      try {
        return await target.open(signal)
      } catch (error) {
        if (
          !(error instanceof BackupError) ||
          error.kind !== 'certificate-unconfirmed'
        )
          throw error
        const { fingerprint } = await fetchCertificate({
          host: options.host,
          port: options.port,
          signal,
        })
        throw new RestoreError(
          `PostFuchs konnte das Zertifikat des NAS nicht prüfen. Sein Fingerabdruck ist ${fingerprint}. Vergleiche ihn mit dem Fingerabdruck am NAS. Stimmen beide überein, rufe den Befehl mit --fingerabdruck erneut auf.`,
        )
      }
    },
    connectionErrors: {
      'login-failed':
        'Die Anmeldung am NAS ist fehlgeschlagen. Prüfe Benutzername und Passwort.',
      'not-home-network':
        'Die Adresse des NAS liegt außerhalb deines Heimnetzes.',
      'target-missing': 'Den angegebenen Ordner gibt es auf dem NAS nicht.',
      'target-not-writable':
        'Dieser Benutzer darf die Sicherung auf dem NAS nicht lesen.',
      unreachable:
        'Das NAS ist nicht erreichbar. Prüfe die Adresse und ob es läuft.',
      timeout:
        'Das NAS hat zu lange nicht geantwortet. Versuche es noch einmal.',
      'negotiation-failed':
        'PostFuchs und das NAS konnten sich nicht sicher verbinden.',
      'certificate-changed':
        'Das NAS zeigt ein anderes Zertifikat. Vergleiche den Fingerabdruck mit dem Zertifikat am NAS.',
      'certificate-unconfirmed':
        'PostFuchs konnte das Zertifikat für die Übertragung vom NAS nicht prüfen.',
      ...(kind === 'webdav'
        ? {
            redirected:
              'Das NAS verweist auf eine andere Adresse. Prüfe die WebDAV-Adresse in den Einstellungen des NAS.',
          }
        : {
            'encryption-unavailable': `Das NAS bietet kein FTP mit Verschlüsselung (FTPS) an. Schalte die Verschlüsselung am NAS ein. ${unencryptedWarning} Wenn du das erlaubst, rufe den Befehl mit --unverschluesselt erneut auf.`,
          }),
    },
  }
}

type RestoreCommandOptions = {
  env?: NodeJS.ProcessEnv
  password?: string
  smbPort?: number
  smbclientPath?: string
  output?: (line: string) => void
  warning?: (line: string) => void
}

async function restoreNas(
  source: RemoteSource,
  options: Omit<RestoreOptions, 'source'>,
  output: (line: string) => void,
) {
  const controller = new AbortController()
  const interrupt = () => controller.abort()
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  try {
    return await restoreFromRemote(
      source,
      options,
      (done, total) => output(`Lade ${done} von ${total} Dateien …`),
      controller.signal,
    )
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
  }
}

/**
 * Restores a backup (#69) into the archive and data folder of the
 * configuration. PostFuchs must not be running.
 */
export async function runRestoreCommand(
  args: string[],
  {
    env = process.env,
    password,
    smbPort,
    smbclientPath,
    output = console.log,
    warning = console.error,
  }: RestoreCommandOptions = {},
) {
  const { values } = parseArgs({
    args,
    options: {
      quelle: { type: 'string' },
      smb: { type: 'string' },
      webdav: { type: 'string' },
      ftp: { type: 'string' },
      benutzer: { type: 'string' },
      fingerabdruck: { type: 'string' },
      unverschluesselt: { type: 'boolean', default: false },
      stand: { type: 'string' },
      ueberschreiben: { type: 'boolean', default: false },
      'beschaedigte-auslassen': { type: 'boolean', default: false },
      liste: { type: 'boolean', default: false },
      zuruecknehmen: { type: 'boolean', default: false },
      hilfe: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  })
  if (values.hilfe) {
    output(usage)
    return
  }
  const kind =
    values.webdav !== undefined
      ? 'webdav'
      : values.ftp !== undefined
        ? 'ftp'
        : undefined
  const hasNas = values.smb !== undefined || kind !== undefined
  const sources = [values.quelle, values.smb, values.webdav, values.ftp]
  if (
    sources.filter((source) => source !== undefined).length > 1 ||
    (hasNas && values.zuruecknehmen) ||
    (!hasNas && (values.benutzer !== undefined || values.unverschluesselt)) ||
    (kind === undefined && values.fingerabdruck !== undefined)
  )
    throw new RestoreError(usage)
  const skipDamaged = values['beschaedigte-auslassen']
  if (hasNas && skipDamaged) throw new RestoreError(skipDamagedRemote)
  const otherMode =
    values.ueberschreiben || values.zuruecknehmen || values.liste
  if (skipDamaged && otherMode) throw new RestoreError(emptyInstallation)
  if (values.zuruecknehmen) {
    const config = loadConfig(env)
    const { result } = await undoRestore(config)
    output(
      {
        'put-back':
          'Zurückgenommen: Die Datenbank von vorher ist wieder an ihrem Platz. Du kannst PostFuchs starten.',
        'in-place':
          'Zurückgenommen: Die Datenbank im Datenordner bleibt, wie sie ist. Du kannst PostFuchs starten.',
        none: 'Zurückgenommen. Im Datenordner liegt keine Datenbank; PostFuchs beginnt beim Start mit einer leeren.',
      }[result],
    )
    return
  }
  let source: RemoteSource | undefined
  if (values.smb !== undefined) {
    const location = /^\/\/([^/]+)\/([^/]+)(?:\/([^/].*))?$/u.exec(values.smb)
    if (!location || !values.benutzer) throw new RestoreError(usage)
    const parsed = smbLocationSchema.safeParse({
      host: location[1],
      share: location[2],
      path: location[3] ?? '',
      username: values.benutzer,
    })
    if (!parsed.success) throw new RestoreError(parsed.error.issues[0]!.message)
    if (values.unverschluesselt)
      warning(
        'Achtung: Ohne Verschlüsselung gehen deine Briefe lesbar durchs Heimnetz.',
      )
    source = smbSource({
      ...parsed.data,
      password:
        password === undefined
          ? await readNasPassword()
          : nasPassword(password),
      port: smbPort,
      smbclientPath,
      encryption: values.unverschluesselt ? 'allow-unencrypted' : 'required',
    })
  } else if (kind) {
    const location = remoteLocation(
      kind,
      values[kind]!,
      values.benutzer,
      values.unverschluesselt ?? false,
    )
    const pinned = values.fingerabdruck ?? null
    if (pinned !== null) {
      if (location.encryption === 'none')
        throw new RestoreError(
          'Ein Fingerabdruck ist nur mit Verschlüsselung möglich.',
        )
      if (
        !backupCertificateConfirmSchema.shape.fingerprint.safeParse(pinned)
          .success
      )
        throw new RestoreError(
          'Bitte gib den SHA-256-Fingerabdruck wie am NAS ein (AB:CD:…).',
        )
    }
    if (location.encryption === 'none')
      warning(`Achtung: ${unencryptedWarning}`)
    source = remoteSource(kind, {
      ...location,
      password:
        password === undefined
          ? await readNasPassword(undefined, backupPasswordSchema)
          : nasPassword(password, backupPasswordSchema),
      trust: { pinned },
    })
  } else if (!values.quelle) throw new RestoreError(usage)

  if (values.liste) {
    const stands = source
      ? await listRemoteStands(source)
      : await listStands(values.quelle!)
    output(
      stands.length === 0
        ? 'Die Sicherung enthält noch keinen fertigen Stand.'
        : `Fertige Stände (neueste zuerst):\n${stands.join('\n')}`,
    )
    return
  }
  const config = loadConfig(env, { createDirectories: !source && !skipDamaged })
  let shown = -1
  const restoreOptions: Omit<RestoreOptions, 'source'> = {
    stand: values.stand,
    archiveDir: config.archiveDir,
    dataDir: config.dataDir,
    skipDamaged,
    overwrite: values.ueberschreiben,
    onSkipped: (count) =>
      output(
        `Vorprüfung: ${count} ${count === 1 ? 'Archivdatei wird' : 'Archivdateien werden'} ausgelassen.`,
      ),
    onProgress: (done, total) => {
      const percent = Math.floor((done / total) * 10) * 10
      if (percent > shown) {
        shown = percent
        output(`… ${percent} %`)
      }
    },
  }
  const result = source
    ? await restoreNas(source, restoreOptions, output)
    : await restoreBackup({ ...restoreOptions, source: values.quelle! })
  output(
    [
      `Wiederhergestellt: Stand ${result.stand} mit ${result.files} Dateien.`,
      ...(result.missingOriginals === 0
        ? []
        : [
            `Achtung: In diesem Stand ${result.missingOriginals === 1 ? 'fehlt 1 Brief' : `fehlen ${result.missingOriginals} Briefe`} (${skipDamaged ? 'das Original fehlt im Stand oder ist beschädigt' : 'die Datei fehlte beim Sichern oder war beschädigt'}). Ein älterer Stand hat sie vielleicht noch; die Stände zeigt --liste.`,
          ]),
      ...(result.heldForClick > 0
        ? [
            `Nach dem Update ${result.heldForClick === 1 ? 'wartet 1 Brief' : `warten ${result.heldForClick} Briefe`} auf einen Klick auf „Erneut versuchen“.`,
          ]
        : []),
      'So richtest du PostFuchs wieder ein.',
      ...setUpAgain.map((item) => `- ${item}`),
    ].join('\n'),
  )
  const count = result.skippedFiles.length
  if (count && !source) {
    output(
      `${count} ${count === 1 ? 'Archivdatei' : 'Archivdateien'} ausgelassen:`,
    )
    for (const path of result.skippedFiles) output(path)
    for (const { id, sender, date, title } of result.affectedLetters) {
      const line = `Brief ${id} · ${sender ?? 'Absender unbekannt'} · ${date} · ${title}`
      output(line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' '))
    }
  }
}

if (import.meta.main) {
  process.umask(0o077)
  try {
    await runRestoreCommand(process.argv.slice(2))
  } catch (error) {
    console.error(
      error instanceof RestoreError || error instanceof ConfigError
        ? error.message
        : error instanceof TypeError && 'code' in error
          ? usage
          : 'Das Wiederherstellen ist fehlgeschlagen. Bitte prüfe die Angaben und die Rechte der Ordner.',
    )
    process.exitCode = 1
  }
}
