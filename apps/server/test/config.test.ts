import { chmodSync, existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfigError, loadConfig } from '../src/config.js'
import { tempEnvironment } from './fixtures.js'

afterEach(() => vi.unstubAllEnvs())

describe('loadConfig', () => {
  it('uses the official source URL by default', () => {
    expect(loadConfig(tempEnvironment()).sourceUrl).toBe(
      'https://github.com/FrankMudhenn/postfuchs',
    )
  })

  it.each(['https://example.org/mein-fork', 'http://example.org/mein-fork'])(
    'accepts %s as the configured source URL',
    (sourceUrl) => {
      expect(
        loadConfig({ ...tempEnvironment(), POSTFUCHS_SOURCE_URL: sourceUrl })
          .sourceUrl,
      ).toBe(sourceUrl)
    },
  )

  it('uses the official source URL when the value is empty', () => {
    expect(
      loadConfig({ ...tempEnvironment(), POSTFUCHS_SOURCE_URL: '' }).sourceUrl,
    ).toBe('https://github.com/FrankMudhenn/postfuchs')
  })

  it.each([
    'ftp://x',
    'javascript:alert(1)',
    'kein-link',
    'https://token@git.example.org/fork',
    'https://user:geheim@git.example.org/fork',
  ])('rejects %s as a source URL', (sourceUrl) => {
    const environment = {
      ...tempEnvironment(),
      POSTFUCHS_SOURCE_URL: sourceUrl,
    }
    expect(() => loadConfig(environment)).toThrow(ConfigError)
    expect(() => loadConfig(environment)).toThrow(
      'POSTFUCHS_SOURCE_URL muss eine HTTP- oder HTTPS-Adresse sein.',
    )
  })

  it('lists all missing and invalid variables', () => {
    const environment = {
      ...tempEnvironment(),
      POSTFUCHS_SCAN_DIR: undefined,
      POSTFUCHS_SCAN_PRIVATE_DIR: '/nonexistent/postfuchs/scan',
      POSTFUCHS_PORT: '0',
      LOG_LEVEL: 'invalid',
    }
    expect(() => loadConfig(environment)).toThrow(
      /POSTFUCHS_SCAN_DIR[\s\S]*POSTFUCHS_PORT[\s\S]*LOG_LEVEL[\s\S]*POSTFUCHS_SCAN_PRIVATE_DIR/,
    )
  })

  it('starts without a key in production (the key can be set in the app)', () => {
    const config = loadConfig({
      ...tempEnvironment(),
      NODE_ENV: 'production',
    })
    expect(config.nodeEnv).toBe('production')
    expect(config.anthropicApiKey).toBeUndefined()
  })

  it('runs the scanner receiver on port 2222 in production and only on request elsewhere', () => {
    const environment = tempEnvironment()
    expect(
      loadConfig({ ...environment, NODE_ENV: 'production' }).sftpPort,
    ).toBe(2222)
    expect(loadConfig(environment).sftpPort).toBeUndefined()
    expect(
      loadConfig({ ...environment, POSTFUCHS_SFTP_PORT: '2022' }).sftpPort,
    ).toBe(2022)
    expect(
      loadConfig({
        ...environment,
        NODE_ENV: 'production',
        POSTFUCHS_SFTP_PORT: 'aus',
      }).sftpPort,
    ).toBeUndefined()
    for (const invalid of ['65536', 'ja', '-1', ''])
      expect(
        () => loadConfig({ ...environment, POSTFUCHS_SFTP_PORT: invalid }),
        invalid,
      ).toThrow('POSTFUCHS_SFTP_PORT fehlt oder hat einen ungültigen Wert.')
  })

  it('starts without trusted proxies and allows HTTP by default', () => {
    const config = loadConfig({ ...tempEnvironment() })
    expect(config.trustedProxies).toEqual([])
    expect(config.httpsOnly).toBe(false)
  })

  it('trims the addresses and networks and requires HTTPS by default with a proxy', () => {
    const config = loadConfig({
      ...tempEnvironment(),
      POSTFUCHS_TRUSTED_PROXIES: ' 192.0.2.5 , 198.51.100.0/28,2001:db8::1 ',
    })
    expect(config.trustedProxies).toEqual([
      '192.0.2.5',
      '198.51.100.0/28',
      '2001:db8::1',
    ])
    expect(config.httpsOnly).toBe(true)
  })

  it.each([
    { setting: 'aus', httpsOnly: false },
    { setting: '', httpsOnly: true },
    { setting: 'an', httpsOnly: true },
  ])(
    'uses httpsOnly=$httpsOnly for POSTFUCHS_HTTPS_ONLY="$setting" with a proxy',
    ({ setting, httpsOnly }) => {
      const config = loadConfig({
        ...tempEnvironment(),
        POSTFUCHS_TRUSTED_PROXIES: '192.0.2.5',
        POSTFUCHS_HTTPS_ONLY: setting,
      })
      expect(config.httpsOnly).toBe(httpsOnly)
    },
  )

  it('accepts IPv6 networks next to the IPv4-mapped range', () => {
    expect(
      loadConfig({
        ...tempEnvironment(),
        POSTFUCHS_TRUSTED_PROXIES: '2001:db8::/32,::1,::fffe:0:0/96',
      }).trustedProxies,
    ).toEqual(['2001:db8::/32', '::1', '::fffe:0:0/96'])
  })

  it('treats an empty proxy list like an unset one', () => {
    const config = loadConfig({
      ...tempEnvironment(),
      POSTFUCHS_TRUSTED_PROXIES: '',
    })
    expect(config.trustedProxies).toEqual([])
    expect(config.httpsOnly).toBe(false)
  })

  it.each([
    'true',
    '*',
    'loopback',
    'uniquelocal',
    'postfuchs.example',
    '192.0.2.0/0',
    '::/0',
    '192.0.2.0/33',
    '2001:db8::/129',
    '192.0.2.0/255.255.255.0',
    '192.0.2.0/024',
    '192.0.2.256',
    '192.0.2.5,',
    ',192.0.2.5',
    '192.0.2.5,,198.51.100.1',
    'fe80::1%eth0',
    '192.0.2.5 198.51.100.1',
    '1',
    // IPv4 written as IPv6: proxy-addr would trust every IPv4 sender.
    '::ffff:0:0/96',
    '::ffff:192.0.2.5',
    '::ffff:c000:205',
    '::ffff:192.0.2.0/120',
    '::/1',
    '::/64',
    // IPv6 with an embedded IPv4 (deprecated "IPv4-compatible" form).
    '::0.0.0.0/96',
    '::0.0.0.0/100',
    '::1.2.3.4',
    '::1.2.3.0/120',
  ])('rejects "%s" as a trusted proxy list', (value) => {
    expect(() =>
      loadConfig({ ...tempEnvironment(), POSTFUCHS_TRUSTED_PROXIES: value }),
    ).toThrow(
      new Error(
        'Ungültige PostFuchs-Konfiguration.\n- POSTFUCHS_TRUSTED_PROXIES muss eine Liste fester IP-Adressen oder Netze sein, durch Kommas getrennt (zum Beispiel 192.0.2.5 oder 198.51.100.0/28). Namen, „true“, „*“ und /0 sind nicht erlaubt.',
      ),
    )
  })

  it('rejects "ja" as an HTTPS-only setting', () => {
    expect(() =>
      loadConfig({
        ...tempEnvironment(),
        POSTFUCHS_TRUSTED_PROXIES: '192.0.2.5',
        POSTFUCHS_HTTPS_ONLY: 'ja',
      }),
    ).toThrow(
      new Error(
        'Ungültige PostFuchs-Konfiguration.\n- POSTFUCHS_HTTPS_ONLY darf nur „an“ oder „aus“ sein.',
      ),
    )
  })

  it('requires a trusted proxy when HTTPS-only is explicitly enabled', () => {
    expect(() =>
      loadConfig({ ...tempEnvironment(), POSTFUCHS_HTTPS_ONLY: 'an' }),
    ).toThrow(
      new Error(
        'Ungültige PostFuchs-Konfiguration.\n- POSTFUCHS_HTTPS_ONLY=an braucht einen Vorschalt-Dienst in POSTFUCHS_TRUSTED_PROXIES, weil PostFuchs selbst kein https anbietet.',
      ),
    )
  })

  it('treats an empty key as not set', () => {
    const environment = { ...tempEnvironment(), ANTHROPIC_API_KEY: '' }
    expect(loadConfig(environment).anthropicApiKey).toBeUndefined()
    expect(
      loadConfig({ ...environment, NODE_ENV: 'production' }).anthropicApiKey,
    ).toBeUndefined()
  })

  it('redacts the key and removes it from the process environment', () => {
    const key = 'dummy-not-real'
    for (const [name, value] of Object.entries(tempEnvironment())) {
      vi.stubEnv(name, value)
    }
    vi.stubEnv('ANTHROPIC_API_KEY', key)
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'dummy-token-not-real')

    const config = loadConfig()
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(process.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(Object.isFrozen(config)).toBe(true)
    expect(config.anthropicApiKey?.reveal()).toBe(key)
    for (const serialized of [
      JSON.stringify(config),
      String(config.anthropicApiKey),
      inspect(config),
    ]) {
      expect(serialized).toContain('[redacted]')
      expect(serialized).not.toContain(key)
    }
  })

  it('reports an invalid key without echoing it', () => {
    const key = 'invalid dummy key'
    const validate = () =>
      loadConfig({ ...tempEnvironment(), ANTHROPIC_API_KEY: key })
    expect(validate).toThrow('ANTHROPIC_API_KEY')
    expect(validate).not.toThrow(key)
  })

  it('rejects nested and identical directories before creating them', () => {
    const environment = tempEnvironment()
    const nestedArchive = join(environment.POSTFUCHS_SCAN_PRIVATE_DIR, 'nested')
    expect(() =>
      loadConfig({
        ...environment,
        POSTFUCHS_ARCHIVE_DIR: nestedArchive,
        POSTFUCHS_DATA_DIR: environment.POSTFUCHS_SCAN_DIR,
      }),
    ).toThrow(
      /POSTFUCHS_SCAN_DIR und POSTFUCHS_DATA_DIR[\s\S]*POSTFUCHS_SCAN_PRIVATE_DIR und POSTFUCHS_ARCHIVE_DIR/,
    )
    expect(existsSync(nestedArchive)).toBe(false)
  })

  it('checks overlap through symlinks, including missing child directories', () => {
    const environment = tempEnvironment()
    const alias = join(dirname(environment.POSTFUCHS_SCAN_DIR), 'alias')
    symlinkSync(environment.POSTFUCHS_SCAN_PRIVATE_DIR, alias)
    expect(() =>
      loadConfig({
        ...environment,
        POSTFUCHS_ARCHIVE_DIR: join(alias, 'nested'),
      }),
    ).toThrow(/POSTFUCHS_SCAN_PRIVATE_DIR und POSTFUCHS_ARCHIVE_DIR/)
    expect(existsSync(join(alias, 'nested'))).toBe(false)
  })

  it.skipIf(process.getuid?.() === 0)(
    'requires readable and writable scan directories',
    () => {
      const environment = tempEnvironment()
      try {
        for (const mode of [0o300, 0o500, 0o600]) {
          chmodSync(environment.POSTFUCHS_SCAN_PRIVATE_DIR, mode)
          expect(() => loadConfig(environment)).toThrow(
            'POSTFUCHS_SCAN_PRIVATE_DIR muss ein vorhandener Ordner sein, den PostFuchs lesen und beschreiben darf.',
          )
        }
      } finally {
        chmodSync(environment.POSTFUCHS_SCAN_PRIVATE_DIR, 0o755)
      }
    },
  )

  it.skipIf(process.getuid?.() === 0)(
    'requires a readable archive directory',
    () => {
      const environment = tempEnvironment()
      mkdirSync(environment.POSTFUCHS_ARCHIVE_DIR)
      try {
        chmodSync(environment.POSTFUCHS_ARCHIVE_DIR, 0o300)
        expect(() => loadConfig(environment)).toThrow(
          'POSTFUCHS_ARCHIVE_DIR muss ein les- und beschreibbarer Ordner sein oder angelegt werden können.',
        )
      } finally {
        chmodSync(environment.POSTFUCHS_ARCHIVE_DIR, 0o755)
      }
    },
  )

  it('starts without an "Altbestand" folder, also when it is empty', () => {
    expect(loadConfig(tempEnvironment()).scanLegacyDir).toBeUndefined()
    expect(
      loadConfig({ ...tempEnvironment(), POSTFUCHS_SCAN_LEGACY_DIR: '' })
        .scanLegacyDir,
    ).toBeUndefined()
  })

  it('takes an existing "Altbestand" folder', () => {
    const environment = tempEnvironment({ legacy: true })
    expect(loadConfig(environment).scanLegacyDir).toBe(
      environment.POSTFUCHS_SCAN_LEGACY_DIR,
    )
  })

  it('keeps the "Altbestand" folder apart from all other folders', () => {
    const environment = tempEnvironment()
    expect(() =>
      loadConfig({
        ...environment,
        POSTFUCHS_SCAN_LEGACY_DIR: environment.POSTFUCHS_SCAN_PRIVATE_DIR,
      }),
    ).toThrow(
      'POSTFUCHS_SCAN_PRIVATE_DIR und POSTFUCHS_SCAN_LEGACY_DIR müssen getrennte Ordner sein und dürfen nicht ineinander liegen.',
    )
    const nested = join(environment.POSTFUCHS_SCAN_DIR, 'alt')
    mkdirSync(nested)
    expect(() =>
      loadConfig({ ...environment, POSTFUCHS_SCAN_LEGACY_DIR: nested }),
    ).toThrow(
      'POSTFUCHS_SCAN_DIR und POSTFUCHS_SCAN_LEGACY_DIR müssen getrennte Ordner sein und dürfen nicht ineinander liegen.',
    )
    const alias = join(dirname(environment.POSTFUCHS_SCAN_DIR), 'privat-alias')
    symlinkSync(environment.POSTFUCHS_SCAN_PRIVATE_DIR, alias)
    expect(() =>
      loadConfig({ ...environment, POSTFUCHS_SCAN_LEGACY_DIR: alias }),
    ).toThrow(/POSTFUCHS_SCAN_PRIVATE_DIR und POSTFUCHS_SCAN_LEGACY_DIR/)
  })

  it('requires the "Altbestand" folder to exist instead of creating it', () => {
    const environment = tempEnvironment()
    const missing = join(dirname(environment.POSTFUCHS_SCAN_DIR), 'fehlt')
    expect(() =>
      loadConfig({ ...environment, POSTFUCHS_SCAN_LEGACY_DIR: missing }),
    ).toThrow(
      'POSTFUCHS_SCAN_LEGACY_DIR muss ein vorhandener Ordner sein, den PostFuchs lesen und beschreiben darf.',
    )
    expect(existsSync(missing)).toBe(false)
  })
})
