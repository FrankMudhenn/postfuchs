import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { errorCode } from './errors.js'

/**
 * Hidden folder inside each scan folder. A scan is first moved (renamed) in
 * here and archived from here, so its name in the scan folder is free again
 * before anything is deleted. It must live inside the scan folder itself:
 * only a rename within one file system (and one mount) is atomic.
 */
export const handoverDirectoryName = '.postfuchs-uebergabe'

type ScanDirectoryVariable =
  | 'POSTFUCHS_SCAN_DIR'
  | 'POSTFUCHS_SCAN_PRIVATE_DIR'
  | 'POSTFUCHS_SCAN_LEGACY_DIR'

export class HandoverError extends Error {
  /** Whether no handover folder exists, because creating it failed. */
  readonly missing: boolean

  constructor(
    readonly variable: ScanDirectoryVariable,
    reason: 'other-file-system' | 'unusable' | 'not-created',
    options?: ErrorOptions,
  ) {
    super(
      reason === 'other-file-system'
        ? `Der Übergabebereich „${handoverDirectoryName}“ in ${variable} liegt auf einem anderen Dateisystem als der Scan-Ordner. PostFuchs kann Scans so nicht sicher übernehmen. Bitte unter „${handoverDirectoryName}“ nichts einhängen.`
        : `Der Übergabebereich „${handoverDirectoryName}“ in ${variable} konnte nicht eingerichtet werden. PostFuchs übernimmt aus diesem Ordner keine Scans, bis das behoben ist. Bitte prüfen, ob PostFuchs im Scan-Ordner Ordner anlegen darf und ob dort schon eine fremde Datei, ein fremder Ordner oder eine Verknüpfung mit diesem Namen liegt. Der Scan-Ordner muss auf einem Dateisystem mit echten Benutzerrechten liegen, zum Beispiel auf der lokalen Platte; ein Netzlaufwerk mit fest eingestellten Rechten genügt nicht.`,
      options,
    )
    this.missing = reason === 'not-created'
  }
}

/**
 * A usable handover folder is a real directory created by PostFuchs: owned
 * by this process's user and closed to everyone else. Another account (e.g.
 * the scanner's) can neither create such a folder nor change its contents.
 */
export function isUsableHandoverDirectory(stat: BigIntStats) {
  const uid = process.getuid?.()
  return (
    stat.isDirectory() &&
    (uid === undefined || stat.uid === BigInt(uid)) &&
    (stat.mode & 0o077n) === 0n
  )
}

/**
 * Creates the handover folders at startup and proves that a scan can be
 * renamed into them. A folder on a different file system can only be the
 * result of a mount set up by an administrator and stops the start. Any
 * other problem is returned instead: the scanner's account could cause it
 * (e.g. by replacing an empty handover folder), so it must not take down the
 * whole server; taking scans from that folder pauses until it is fixed.
 */
export function prepareHandover(
  directories: readonly { variable: ScanDirectoryVariable; path: string }[],
) {
  const problems: HandoverError[] = []
  for (const { variable, path } of directories) {
    const handover = join(path, handoverDirectoryName)
    try {
      mkdirSync(handover, { mode: 0o700 })
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') {
        problems.push(
          new HandoverError(variable, 'not-created', { cause: error }),
        )
        continue
      }
    }
    let folder: number
    try {
      // A folder that was open to others may hold entries PostFuchs did not
      // create; it is refused like at runtime, never silently repaired. The
      // checked folder stays open: the probe goes into exactly this folder,
      // even if its name is replaced meanwhile.
      folder = openSync(
        handover,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      )
    } catch (error) {
      problems.push(new HandoverError(variable, 'unusable', { cause: error }))
      continue
    }
    // Any failure here is reported for this folder only, like the checks
    // above; only a confirmed other device stops the start.
    let problem: HandoverError | undefined
    let otherDevice = false
    try {
      const stat = fstatSync(folder, { bigint: true })
      if (!isUsableHandoverDirectory(stat))
        problem = new HandoverError(variable, 'unusable')
      // Only a real folder of PostFuchs on another device stops the start:
      // that takes a mount by an administrator. The scanner's account cannot
      // create such a folder, so it cannot use this to stop the server.
      else if (stat.dev !== lstatSync(path, { bigint: true }).dev)
        otherDevice = true
      else problem = probe(variable, path, `/proc/self/fd/${folder}`)
    } catch (error) {
      problem = new HandoverError(variable, 'unusable', { cause: error })
    } finally {
      // Closed exactly once, whatever happened above.
      try {
        closeSync(folder)
      } catch (error) {
        problem ??= new HandoverError(variable, 'unusable', { cause: error })
      }
    }
    if (otherDevice) throw new HandoverError(variable, 'other-file-system')
    if (problem) problems.push(problem)
  }
  return problems
}

/**
 * Proves that a scan can be renamed from the scan folder `path` into the
 * opened handover folder `opened` (a /proc path of its handle).
 */
function probe(variable: ScanDirectoryVariable, path: string, opened: string) {
  // Hidden names are never picked up as scans.
  const id = randomUUID()
  const source = join(path, `.postfuchs-pruefung-${id}`)
  const target = join(opened, `pruefung-${id}`)
  let created = false
  let renamed = false
  try {
    writeFileSync(source, '', { flag: 'wx', mode: 0o600 })
    created = true
    renameSync(source, target)
    renamed = true
    return undefined
  } catch (error) {
    // Here EXDEV can also come from a folder swapped in after the check
    // above, so it is reported without stopping the server.
    return new HandoverError(
      variable,
      errorCode(error) === 'EXDEV' ? 'other-file-system' : 'unusable',
      { cause: error },
    )
  } finally {
    // Only remove what PostFuchs created itself, never anything else.
    try {
      if (renamed) rmSync(target)
      else if (created) rmSync(source)
    } catch {
      // A leftover hidden probe file is harmless.
    }
  }
}
