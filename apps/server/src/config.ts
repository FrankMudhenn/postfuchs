import proxyAddr from '@fastify/proxy-addr'
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { BlockList, isIP } from 'node:net'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path'
import { inspect } from 'node:util'
import { setupCodeSchema, sourceUrlSchema } from '@postfuchs/shared'
import { z } from 'zod'
import { defaultTimeZone, knownTimeZone } from './calendar.js'

export class Secret {
  readonly #value: string

  constructor(value: string) {
    this.#value = value
    Object.freeze(this)
  }

  reveal() {
    return this.#value
  }

  toString() {
    return '[redacted]'
  }

  toJSON() {
    return this.toString()
  }

  [inspect.custom]() {
    return this.toString()
  }
}

const entryPattern = /^([^/]+)(?:\/(0|[1-9]\d{0,2}))?$/u

/** IPv4 written as IPv6 (::ffff:a.b.c.d); proxy-addr matches it as IPv4. */
const ipv4Mapped = new BlockList()
ipv4Mapped.addSubnet('::ffff:0:0', 96, 'ipv6')

/** Whether an IPv6 entry touches the IPv4-mapped range in any way. */
function touchesIpv4Mapped(address: string, prefix: number | undefined) {
  if (prefix === undefined || prefix >= 96)
    return ipv4Mapped.check(address, 'ipv6')
  const network = new BlockList()
  network.addSubnet(address, prefix, 'ipv6')
  return network.check('::ffff:0:0', 'ipv6')
}

/**
 * Parses POSTFUCHS_TRUSTED_PROXIES: fixed IPv4/IPv6 addresses or networks with
 * a prefix length, separated by commas. Returns undefined for anything else,
 * including names ("loopback"), "true", "*", netmasks, zone IDs and /0, so a
 * typo never trusts every sender by a wildcard (a too broad network is still
 * possible; the documentation warns about it). IPv4 must be written as IPv4:
 * proxy-addr reads IPv6 with an embedded IPv4 (::a.b.c.d, ::ffff:a.b.c.d) as
 * IPv4, so ::0.0.0.0/96 or ::ffff:0:0/96 would trust every IPv4 sender.
 */
export function parseTrustedProxies(value: string): string[] | undefined {
  if (value.trim() === '') return []
  const entries = value.split(',').map((entry) => entry.trim())
  for (const entry of entries) {
    const match = entryPattern.exec(entry)
    if (!match) return undefined
    const [, address = '', prefix] = match
    const version = isIP(address)
    if (version === 0 || address.includes('%')) return undefined
    const length = prefix === undefined ? undefined : Number(prefix)
    if (
      length !== undefined &&
      (length < 1 || length > (version === 4 ? 32 : 128))
    )
      return undefined
    if (
      version === 6 &&
      (address.includes('.') || touchesIpv4Mapped(address, length))
    )
      return undefined
  }
  try {
    proxyAddr.compile(entries)
  } catch {
    return undefined
  }
  return entries
}

const directorySchema = z
  .string()
  .refine((path) => path.trim() !== '' && !path.includes('\0'))

const defaultSourceUrl = 'https://github.com/FrankMudhenn/postfuchs'

const environmentSchema = z.object({
  POSTFUCHS_SOURCE_URL: sourceUrlSchema.default(defaultSourceUrl),
  POSTFUCHS_SCAN_DIR: directorySchema,
  POSTFUCHS_SCAN_PRIVATE_DIR: directorySchema,
  // Optional third scan folder for old letters ("Altbestand", #15).
  POSTFUCHS_SCAN_LEGACY_DIR: directorySchema.optional(),
  POSTFUCHS_ARCHIVE_DIR: directorySchema,
  POSTFUCHS_DATA_DIR: directorySchema,
  POSTFUCHS_BACKUP_DIR: directorySchema.optional(),
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  ANTHROPIC_API_KEY: z.string().regex(/^\S+$/u).optional(),
  POSTFUCHS_PORT: z
    .string()
    .regex(/^\d+$/u)
    .transform(Number)
    .pipe(z.int().min(1).max(65535))
    .default(3000),
  POSTFUCHS_HOST: z
    .string()
    .refine(
      (host) =>
        isIP(host) !== 0 ||
        /^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)*[a-z\d](?:[a-z\d-]*[a-z\d])?\.?$/iu.test(
          host,
        ),
    )
    .default('127.0.0.1'),
  // 2222 by default in production; elsewhere off unless set. "aus" turns it off.
  POSTFUCHS_SFTP_PORT: z
    .union([
      z.literal('aus'),
      z
        .string()
        .regex(/^\d+$/u)
        .transform(Number)
        .pipe(z.int().min(0).max(65535)),
    ])
    .optional(),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  // The time zone of all business days (#84): overdue, dated before or after
  // a payment, the arrival day. Independent of the process time zone (TZ).
  POSTFUCHS_TIME_ZONE: z
    .string()
    .transform((name, context) => {
      const known = knownTimeZone(name)
      if (known === undefined) {
        context.addIssue({ code: 'custom', message: 'unknown time zone' })
        return z.NEVER
      }
      return known
    })
    .default(defaultTimeZone),
  // Reverse proxies whose X-Forwarded-* headers PostFuchs believes (#132):
  // fixed addresses or networks, separated by commas. Empty: none.
  POSTFUCHS_TRUSTED_PROXIES: z
    .string()
    .transform((value, context) => {
      const proxies = parseTrustedProxies(value)
      if (proxies === undefined) {
        context.addIssue({ code: 'custom', message: 'invalid proxy list' })
        return z.NEVER
      }
      return proxies
    })
    .default([]),
  // Only HTTPS through a trusted proxy (#132). Default: on as soon as a
  // trusted proxy is set, otherwise off.
  POSTFUCHS_HTTPS_ONLY: z.enum(['an', 'aus']).optional(),
  POSTFUCHS_SETUP_CODE: setupCodeSchema.optional(),
})

type Environment = z.infer<typeof environmentSchema>
type DirectoryVariable = Extract<keyof Environment, `POSTFUCHS_${string}_DIR`>

export type Config = Readonly<{
  scanDir: string
  scanPrivateDir: string
  /** Scan folder for old letters ("Altbestand", #15); optional. */
  scanLegacyDir?: string
  archiveDir: string
  dataDir: string
  /**
   * Folder for backups (#69), e.g. a share of the NAS mounted on the
   * server; optional.
   */
  backupDir?: string
  nodeEnv: Environment['NODE_ENV']
  anthropicApiKey?: Secret
  port: number
  host: string
  /**
   * Port of the built-in SFTP receiver for scanners (#68); 0 picks a free
   * one (tests). Undefined: the receiver is off.
   */
  sftpPort?: number
  logLevel: Environment['LOG_LEVEL']
  /** Time zone of all business days, e.g. "Europe/Berlin" (calendar.ts). */
  timeZone: string
  /**
   * Addresses and networks of trusted reverse proxies (#132), e.g.
   * "192.0.2.5" or "198.51.100.0/28". Empty: no X-Forwarded-* header counts.
   */
  trustedProxies: readonly string[]
  /** Answer only requests that reached the proxy over HTTPS (#132). */
  httpsOnly: boolean
  setupCode?: Secret
  sourceUrl: string
}>

const directoryVariables = {
  POSTFUCHS_SCAN_DIR: 'existing',
  POSTFUCHS_SCAN_PRIVATE_DIR: 'existing',
  POSTFUCHS_SCAN_LEGACY_DIR: 'existing',
  POSTFUCHS_ARCHIVE_DIR: 'writable',
  POSTFUCHS_DATA_DIR: 'writable',
  POSTFUCHS_BACKUP_DIR: 'existing',
} as const satisfies Record<DirectoryVariable, 'existing' | 'writable'>

/** Folders that may be left out; an empty value counts as not set. */
const optionalDirectories = new Set<DirectoryVariable>([
  'POSTFUCHS_SCAN_LEGACY_DIR',
  'POSTFUCHS_BACKUP_DIR',
])

const directoryNames = Object.keys(directoryVariables) as DirectoryVariable[]

export class ConfigError extends Error {
  constructor(issues: string[]) {
    super(
      [
        'Ungültige PostFuchs-Konfiguration.',
        ...issues.map((issue) => `- ${issue}`),
      ].join('\n'),
    )
  }
}

function isMissing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function canonicalPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch (error) {
    if (!isMissing(error) || path === dirname(path)) throw error
  }

  // If a link exists but its target is missing, reject it instead of treating it as a new directory.
  try {
    lstatSync(path)
  } catch (error) {
    if (!isMissing(error)) throw error
    return join(canonicalPath(dirname(path)), basename(path))
  }
  throw new Error('Ein Verzeichnislink hat kein erreichbares Ziel.')
}

export function contains(parent: string, child: string) {
  const subpath = relative(parent, child)
  return (
    subpath === '' ||
    (subpath !== '..' &&
      !subpath.startsWith(`..${sep}`) &&
      !isAbsolute(subpath))
  )
}

export function loadConfig(
  environment: NodeJS.ProcessEnv = process.env,
  { createDirectories = true } = {},
): Config {
  // An empty value (e.g. `ANTHROPIC_API_KEY=` copied from .env.example) counts as not set.
  const rawKey = environment.ANTHROPIC_API_KEY || undefined
  // Likewise, an empty folder for "Altbestand" means there is none.
  const legacyDir = environment.POSTFUCHS_SCAN_LEGACY_DIR || undefined
  // Empty means the default time zone, like a line copied from .env.example.
  const timeZone = environment.POSTFUCHS_TIME_ZONE || undefined
  const backupDir = environment.POSTFUCHS_BACKUP_DIR || undefined
  const httpsOnly = environment.POSTFUCHS_HTTPS_ONLY || undefined
  const setupCode = environment.POSTFUCHS_SETUP_CODE || undefined
  // Empty means the official repository.
  const sourceUrl = environment.POSTFUCHS_SOURCE_URL || undefined
  if (environment === process.env) {
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_AUTH_TOKEN
    delete process.env.POSTFUCHS_SETUP_CODE
    // Only the live test uses this one; the server takes the OpenAI key from
    // its settings, so a key left in .env never reaches helpers like ocrmypdf.
    delete process.env.OPENAI_API_KEY
    // Headers the SDKs would add to every request, including credentials.
    delete process.env.ANTHROPIC_CUSTOM_HEADERS
    delete process.env.OPENAI_CUSTOM_HEADERS
  }

  const result = environmentSchema.safeParse({
    ...environment,
    ANTHROPIC_API_KEY: rawKey,
    POSTFUCHS_SCAN_LEGACY_DIR: legacyDir,
    POSTFUCHS_TIME_ZONE: timeZone,
    POSTFUCHS_BACKUP_DIR: backupDir,
    POSTFUCHS_HTTPS_ONLY: httpsOnly,
    POSTFUCHS_SETUP_CODE: setupCode,
    POSTFUCHS_SOURCE_URL: sourceUrl,
  })
  const issues: string[] = []
  if (!result.success) {
    for (const { path } of result.error.issues) {
      issues.push(
        path[0] === 'POSTFUCHS_TIME_ZONE'
          ? 'POSTFUCHS_TIME_ZONE ist keine bekannte Zeitzone (zum Beispiel Europe/Berlin).'
          : path[0] === 'POSTFUCHS_TRUSTED_PROXIES'
            ? 'POSTFUCHS_TRUSTED_PROXIES muss eine Liste fester IP-Adressen oder Netze sein, durch Kommas getrennt (zum Beispiel 192.0.2.5 oder 198.51.100.0/28). Namen, „true“, „*“ und /0 sind nicht erlaubt.'
            : path[0] === 'POSTFUCHS_HTTPS_ONLY'
              ? 'POSTFUCHS_HTTPS_ONLY darf nur „an“ oder „aus“ sein.'
              : path[0] === 'POSTFUCHS_SOURCE_URL'
                ? 'POSTFUCHS_SOURCE_URL muss eine HTTP- oder HTTPS-Adresse sein.'
                : `${String(path[0])} fehlt oder hat einen ungültigen Wert.`,
      )
    }
  } else if (
    result.data.POSTFUCHS_HTTPS_ONLY === 'an' &&
    result.data.POSTFUCHS_TRUSTED_PROXIES.length === 0
  ) {
    // PostFuchs itself speaks plain HTTP: without a proxy nobody could sign in.
    issues.push(
      'POSTFUCHS_HTTPS_ONLY=an braucht einen Vorschalt-Dienst in POSTFUCHS_TRUSTED_PROXIES, weil PostFuchs selbst kein https anbietet.',
    )
  }

  const paths = new Map<
    DirectoryVariable,
    { absolute: string; canonical: string }
  >()
  for (const name of directoryNames) {
    const value =
      name === 'POSTFUCHS_SCAN_LEGACY_DIR'
        ? legacyDir
        : name === 'POSTFUCHS_BACKUP_DIR'
          ? backupDir
          : environment[name]
    if (value === undefined && optionalDirectories.has(name)) continue
    const directory = directorySchema.safeParse(value)
    if (!directory.success) continue

    try {
      const absolute = resolve(directory.data)
      paths.set(name, {
        absolute,
        // The backup folder is often a share of the NAS, which may hang or
        // be missing at start: PostFuchs does not touch it here; each backup
        // run checks it.
        canonical:
          name === 'POSTFUCHS_BACKUP_DIR' ? absolute : canonicalPath(absolute),
      })
    } catch {
      issues.push(`${name} kann nicht als Verzeichnis aufgelöst werden.`)
    }
  }

  const overlapping = new Set<DirectoryVariable>()
  for (const [index, [name, path]] of [...paths].entries()) {
    for (const [otherName, otherPath] of [...paths].slice(index + 1)) {
      if (
        contains(path.absolute, otherPath.absolute) ||
        contains(otherPath.absolute, path.absolute) ||
        contains(path.canonical, otherPath.canonical) ||
        contains(otherPath.canonical, path.canonical)
      ) {
        issues.push(
          `${name} und ${otherName} müssen getrennte Ordner sein und dürfen nicht ineinander liegen.`,
        )
        overlapping.add(name)
        overlapping.add(otherName)
      }
    }
  }

  const directories = Object.fromEntries(
    [...paths].map(([name, path]) => [name, path.canonical]),
  ) as Record<
    Exclude<
      DirectoryVariable,
      'POSTFUCHS_SCAN_LEGACY_DIR' | 'POSTFUCHS_BACKUP_DIR'
    >,
    string
  > &
    Partial<
      Record<'POSTFUCHS_SCAN_LEGACY_DIR' | 'POSTFUCHS_BACKUP_DIR', string>
    >

  for (const [name, { absolute, canonical }] of paths) {
    const canCreate = directoryVariables[name] === 'writable'
    // The backup folder is often a share of the NAS that is not mounted yet
    // (NAS asleep at boot): PostFuchs starts anyway, and each backup run
    // checks the folder and reports what is wrong.
    if (name === 'POSTFUCHS_BACKUP_DIR') continue
    try {
      if (canCreate && createDirectories && !overlapping.has(name))
        mkdirSync(canonical, { recursive: true })
      const folder =
        canCreate && !createDirectories
          ? lstatSync(absolute)
          : statSync(canonical)
      if (!folder.isDirectory()) throw new Error('Kein Verzeichnis vorhanden.')
      accessSync(canonical, constants.R_OK | constants.W_OK | constants.X_OK)
    } catch (error) {
      if (!createDirectories && canCreate && isMissing(error)) continue
      issues.push(
        canCreate
          ? `${name} muss ein les- und beschreibbarer Ordner sein oder angelegt werden können.`
          : `${name} muss ein vorhandener Ordner sein, den PostFuchs lesen und beschreiben darf.`,
      )
    }
  }

  // Two different paths can still point at the same directory (e.g. one host folder
  // bind-mounted twice into the container), so also compare device and inode.
  const identities = new Map<string, DirectoryVariable>()
  for (const [name, { canonical }] of paths) {
    if (overlapping.has(name) || name === 'POSTFUCHS_BACKUP_DIR') continue
    let identity: string
    try {
      const stats = statSync(canonical, { bigint: true })
      identity = `${stats.dev}:${stats.ino}`
    } catch {
      continue
    }
    const otherName = identities.get(identity)
    if (otherName === undefined) {
      identities.set(identity, name)
    } else {
      issues.push(
        `${otherName} und ${name} zeigen auf denselben Ordner und müssen getrennt sein.`,
      )
    }
  }

  if (!result.success || issues.length > 0) throw new ConfigError(issues)

  const {
    NODE_ENV,
    POSTFUCHS_PORT,
    POSTFUCHS_HOST,
    LOG_LEVEL,
    ANTHROPIC_API_KEY,
    POSTFUCHS_SFTP_PORT,
    POSTFUCHS_TIME_ZONE,
    POSTFUCHS_TRUSTED_PROXIES,
    POSTFUCHS_HTTPS_ONLY,
    POSTFUCHS_SETUP_CODE,
    POSTFUCHS_SOURCE_URL,
  } = result.data
  const sftpPort =
    POSTFUCHS_SFTP_PORT === 'aus'
      ? undefined
      : (POSTFUCHS_SFTP_PORT ?? (NODE_ENV === 'production' ? 2222 : undefined))
  return Object.freeze({
    scanDir: directories.POSTFUCHS_SCAN_DIR,
    scanPrivateDir: directories.POSTFUCHS_SCAN_PRIVATE_DIR,
    ...(directories.POSTFUCHS_SCAN_LEGACY_DIR !== undefined && {
      scanLegacyDir: directories.POSTFUCHS_SCAN_LEGACY_DIR,
    }),
    archiveDir: directories.POSTFUCHS_ARCHIVE_DIR,
    dataDir: directories.POSTFUCHS_DATA_DIR,
    ...(directories.POSTFUCHS_BACKUP_DIR !== undefined && {
      backupDir: directories.POSTFUCHS_BACKUP_DIR,
    }),
    nodeEnv: NODE_ENV,
    anthropicApiKey:
      ANTHROPIC_API_KEY === undefined
        ? undefined
        : new Secret(ANTHROPIC_API_KEY),
    port: POSTFUCHS_PORT,
    host: POSTFUCHS_HOST,
    sftpPort,
    logLevel: LOG_LEVEL,
    timeZone: POSTFUCHS_TIME_ZONE,
    trustedProxies: Object.freeze(POSTFUCHS_TRUSTED_PROXIES),
    httpsOnly:
      (POSTFUCHS_HTTPS_ONLY ??
        (POSTFUCHS_TRUSTED_PROXIES.length > 0 ? 'an' : 'aus')) === 'an',
    sourceUrl: POSTFUCHS_SOURCE_URL,
    ...(POSTFUCHS_SETUP_CODE !== undefined && {
      setupCode: new Secret(POSTFUCHS_SETUP_CODE),
    }),
  })
}
