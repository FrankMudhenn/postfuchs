import { z } from 'zod'

/**
 * How a backup lies on the NAS (#69):
 *
 *   postfuchs-sicherung/
 *     LIESMICH.txt
 *     objekte/<ab>/<sha256>           each file once, named by its content
 *     staende/<Zeitpunkt>/manifest.json
 *     staende/.unfertig-<Zeitpunkt>/  a run that has not finished (yet)
 *
 * A file is never changed once it has its name. A stand is a list of which
 * object goes where; it only gets its final name when everything it lists
 * is on the NAS. So an interrupted run never damages an earlier stand.
 */
export const layout = {
  root: 'postfuchs-sicherung',
  readme: 'postfuchs-sicherung/LIESMICH.txt',
  objects: 'postfuchs-sicherung/objekte',
  stands: 'postfuchs-sicherung/staende',
} as const

export const unfinishedPrefix = '.unfertig-'
export const manifestName = 'manifest.json'
/** Manifests are read back in full; this bounds what is read. */
export const maxManifestBytes = 64 * 1024 * 1024

export const standPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z(?:-\d{1,3})?$/u
export const shaPattern = /^[0-9a-f]{64}$/u

/** "2026-11-23T03:00:00.000Z" → "2026-11-23T03-00-00Z" */
export function standName(date: Date) {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/u, 'Z')
    .replaceAll(':', '-')
}

/** When a stand was begun, from its name; undefined for other names. */
export function standTime(name: string) {
  if (!standPattern.test(name)) return undefined
  const iso = `${name.slice(0, 10)}T${name.slice(11, 19).replaceAll('-', ':')}Z`
  const time = new Date(iso)
  // A date that does not exist (30 February) would roll over: refused.
  return Number.isNaN(time.getTime()) ||
    time.toISOString().slice(0, 19) !== iso.slice(0, 19)
    ? undefined
    : time
}

/** Sorts stand names newest first; a later suffix ("-2") is newer. */
export function newestFirst(first: string, second: string) {
  const time = (name: string) => standTime(name)?.getTime() ?? 0
  const suffix = (name: string) => Number(/Z-(\d+)$/u.exec(name)?.[1] ?? 1)
  return time(second) - time(first) || suffix(second) - suffix(first)
}

export function objectPath(sha256: string) {
  return `${layout.objects}/${sha256.slice(0, 2)}/${sha256}`
}

/**
 * Where a file lies in the archive: `<Jahr>/<Monat>/` and names PostFuchs
 * gives. Checked again on restore, so a changed manifest cannot write
 * outside the archive.
 */
export const archiveFilePathSchema = z
  .string()
  .max(300)
  .regex(
    /^\d{4}\/(?:0[1-9]|1[0-2])\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*){0,4}$/u,
  )

const maxManifestFiles = 2_000_000

const manifestFileSchema = z.strictObject({
  path: archiveFilePathSchema,
  sha256: z.string().regex(shaPattern),
  size: z.int().nonnegative(),
})

export const manifestSchema = z.strictObject({
  format: z.literal('postfuchs-sicherung'),
  version: z.literal(1),
  stand: z.string().regex(standPattern),
  createdAt: z.iso.datetime(),
  postfuchsVersion: z.string().max(40),
  database: z.strictObject({
    sha256: z.string().regex(shaPattern),
    size: z.int().nonnegative(),
  }),
  files: z.array(manifestFileSchema).max(maxManifestFiles),
})
export type Manifest = z.infer<typeof manifestSchema>
const manifestEnvelopeSchema = manifestSchema.omit({ files: true })

/**
 * Reads a stand list. The number of entries is checked first and the
 * entries one by one, so a list with many invalid entries stops at the
 * first and never collects an error for each of them.
 */
export function parseManifest(text: string): Manifest {
  const value: unknown = JSON.parse(text)
  const files =
    typeof value === 'object' && value !== null && 'files' in value
      ? value.files
      : undefined
  if (!Array.isArray(files) || files.length > maxManifestFiles)
    throw new Error('The stand list is invalid.')
  // Each entry is checked once, and the rest of the list on its own.
  const entries = files.map((file) => manifestFileSchema.parse(file))
  const envelope = { ...(value as Record<string, unknown>) }
  delete envelope.files
  return { ...manifestEnvelopeSchema.parse(envelope), files: entries }
}

export const readmeText = `PostFuchs – Sicherung
====================

Dieser Ordner ist die Sicherung von PostFuchs. PostFuchs schreibt ihn selbst;
bitte nichts darin ändern, umbenennen oder löschen.

Was hier liegt:
- „objekte“: alle Briefe aus dem Archiv (auch die aus „privat“) mit Texterkennung
  und Vorschaubildern sowie Kopien der Datenbank, jede Datei einmal, benannt nach
  ihrer Prüfsumme. Die Dateien sind nicht verschlüsselt: Wer diesen Ordner lesen
  kann, kann die Briefe lesen.
- „staende“: je Sicherungslauf eine Liste (manifest.json), welche Datei wohin
  gehört. Ein Ordner, der mit „.unfertig-“ beginnt, ist ein Lauf, der noch läuft
  oder abgebrochen wurde; er zählt nicht.

Nicht gesichert sind die Geheimnis-Dateien aus dem Datenordner. Nach dem
Wiederherstellen trägst du den KI-Schlüssel und den Zugang zum NAS neu ein,
alle melden sich neu an, und der Scanner braucht den neuen Server-Schlüssel des
Scanner-Empfangs.

Wiederherstellen: siehe docs/sicherung.md im PostFuchs-Projekt.
`
