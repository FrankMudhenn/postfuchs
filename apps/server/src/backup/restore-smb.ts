import {
  listRemoteStands,
  restoreFromRemote,
  type RemoteSource,
} from './restore-remote.js'
import type { RestoreOptions } from './restore.js'
import { smbTarget, type SmbTargetOptions } from './smb-target.js'

export {
  allocationUnit,
  planRestoreSpace,
  skipDamagedRemote as skipDamagedSmb,
} from './restore-remote.js'

const connectionErrors: RemoteSource['connectionErrors'] = {
  'encryption-unavailable':
    'Das NAS bietet keine verschlüsselte Verbindung (SMB 3). Schalte die Verschlüsselung am NAS ein oder erlaube die Übertragung mit --unverschluesselt.',
  'login-failed':
    'Die Anmeldung am NAS ist fehlgeschlagen. Prüfe Benutzername und Passwort.',
  'share-missing': 'Auf dem NAS gibt es keine Freigabe mit diesem Namen.',
  'target-missing': 'Den angegebenen Ordner gibt es auf dem NAS nicht.',
  unreachable:
    'Das NAS ist nicht erreichbar. Prüfe die Adresse und ob es läuft.',
  'not-home-network': 'Die Adresse des NAS liegt außerhalb deines Heimnetzes.',
  timeout: 'Das NAS hat zu lange nicht geantwortet. Versuche es noch einmal.',
  'negotiation-failed':
    'PostFuchs und das NAS konnten sich nicht sicher verbinden.',
  'target-not-writable':
    'Dieser Benutzer darf die Sicherung auf dem NAS nicht lesen.',
}

export function smbSource(options: SmbTargetOptions): RemoteSource {
  return { open: (signal) => smbTarget(options).open(signal), connectionErrors }
}

export function listSmbStands(options: SmbTargetOptions) {
  return listRemoteStands(smbSource(options))
}

export function restoreFromSmb(
  smb: SmbTargetOptions,
  options: Omit<RestoreOptions, 'source'>,
  onDownloadProgress: (done: number, total: number) => void,
  signal?: AbortSignal,
) {
  return restoreFromRemote(smbSource(smb), options, onDownloadProgress, signal)
}
