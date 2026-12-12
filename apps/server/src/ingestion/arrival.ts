import type { DocumentSource, Intake } from '@postfuchs/shared'

/**
 * How a scan came in, recorded with it in the handover folder: its source
 * ("privat" or not) and whether it is an old letter ("Altbestand", #15).
 * The mark belongs to the way in, not to a folder path, so every way in
 * (scan folders, uploads, later SFTP) records it at this one place.
 */
export type Arrival = { source: DocumentSource; legacy: boolean }

/** How a scan that came in this way arrives. */
export function arrivalOf(intake: Intake): Arrival {
  return {
    source: intake === 'privat' ? 'privat' : 'scan',
    legacy: intake === 'altbestand',
  }
}
