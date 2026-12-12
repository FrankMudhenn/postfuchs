import { isIP } from 'node:net'
import type {
  ApiErrorCode,
  ApiErrorParams,
  BackupErrorKind,
  BackupSettingsUpdate,
  BackupStatus,
  BackupTargetKind,
} from '@postfuchs/shared'
import { fillPlaceholders, germanErrorMessages } from '../../api-errors.js'
import type { backupSettings } from '../../db/schema.js'
import { isHomeAddress } from '../home-network.js'
import type { BackupTarget } from '../target.js'

export type SettingsRow = typeof backupSettings.$inferSelect

export class BackupSettingsError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    readonly params?: ApiErrorParams,
  ) {
    super(fillPlaceholders(germanErrorMessages[code], params))
  }
}

export function validateHomeNetworkHost(host: string) {
  if (isIP(host) && !isHomeAddress(host))
    throw new BackupSettingsError('backup-outside-home-network', {
      exampleAddress: '192.168.x.y',
    })
}

export function missingNasSettings(): never {
  throw new BackupSettingsError('backup-nas-required')
}

export function validateStoredNas(
  host: string | null,
  ...details: (number | string | null)[]
) {
  if (host === null || details.includes(null)) missingNasSettings()
  validateHomeNetworkHost(host)
}

type SettingsChange = {
  accessChanged(): boolean
  /** Validate and prepare the saved values before the service writes them. */
  values(): Partial<SettingsRow>
  saved?(): void
}

export interface BackupWay {
  kind: BackupTargetKind
  defaults?: Partial<SettingsRow>
  targetId(settings: SettingsRow): string | null
  /** Builds the target, or throws a BackupError with the reason. */
  target(settings: SettingsRow): BackupTarget
  revokesAccess?(current: SettingsRow, next: SettingsRow): boolean
  notice?(
    settings: SettingsRow,
    lastRunError: () => BackupErrorKind | null,
  ): NonNullable<BackupStatus['notice']>['kind'] | undefined
  /** Shows saved settings even when this way is inactive. */
  status(settings: SettingsRow): Partial<BackupStatus>
  /** Apply the settings checks to the saved target before enabling it. */
  validateStoredTarget(settings: SettingsRow): void
  /** Check selection and collect changes, even for an inactive way. */
  prepareUpdate?(
    update: BackupSettingsUpdate,
    current: SettingsRow,
  ): SettingsChange | undefined
}
