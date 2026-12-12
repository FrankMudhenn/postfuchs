import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// The compose files decide which host folders reach the container. Their
// effective lines (without comments) are pinned literally here, so that a
// change to a mount or a folder variable is a deliberate one.
function effectiveLines(name: string) {
  return readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => !/^\s*(?:#|$)/u.test(line))
}

it('keeps the setup without any entry in .env unchanged', () => {
  expect(effectiveLines('docker-compose.yml')).toEqual([
    'services:',
    '  postfuchs:',
    '    build: .',
    '    env_file: .env',
    '    environment:',
    '      POSTFUCHS_SCAN_DIR: /data/scan',
    '      POSTFUCHS_SCAN_PRIVATE_DIR: /data/scan-privat',
    '      POSTFUCHS_ARCHIVE_DIR: /data/archiv',
    '      POSTFUCHS_DATA_DIR: /data/db',
    "      POSTFUCHS_SCAN_LEGACY_DIR: ''",
    "      POSTFUCHS_BACKUP_DIR: ''",
    '      POSTFUCHS_HOST: 0.0.0.0',
    '      POSTFUCHS_PORT: 3000',
    '      POSTFUCHS_SFTP_PORT: 2222',
    '      POSTFUCHS_TIME_ZONE: ${POSTFUCHS_TIME_ZONE:-Europe/Berlin}',
    '      TZ: ${POSTFUCHS_TIME_ZONE:-Europe/Berlin}',
    '    volumes:',
    '      - type: bind',
    '        source: ./postfuchs-daten/scan',
    '        target: /data/scan',
    '        bind:',
    '          create_host_path: false',
    '      - type: bind',
    '        source: ./postfuchs-daten/scan-privat',
    '        target: /data/scan-privat',
    '        bind:',
    '          create_host_path: false',
    '      - type: bind',
    '        source: ./postfuchs-daten/archiv',
    '        target: /data/archiv',
    '        bind:',
    '          create_host_path: false',
    '      - type: bind',
    '        source: ./postfuchs-daten/db',
    '        target: /data/db',
    '        bind:',
    '          create_host_path: false',
    '    ports:',
    "      - '${POSTFUCHS_WEB_PUBLISH:-3000}:3000'",
    "      - '${POSTFUCHS_SFTP_PUBLISH:-2222}:2222'",
    '    restart: unless-stopped',
  ])
})

it('switches nothing on in the template for .env', () => {
  expect(effectiveLines('.env.example')).toEqual(['ANTHROPIC_API_KEY='])
})

it('adds only the folder for old letters with compose.altbestand.yml', () => {
  expect(effectiveLines('compose.altbestand.yml')).toEqual([
    'services:',
    '  postfuchs:',
    '    environment:',
    '      POSTFUCHS_SCAN_LEGACY_DIR: /data/scan-altbestand',
    '    volumes:',
    '      - type: bind',
    '        source: ${POSTFUCHS_LEGACY_HOST_FOLDER:-./postfuchs-daten/scan-altbestand}',
    '        target: /data/scan-altbestand',
    '        bind:',
    '          create_host_path: false',
  ])
})

it('adds only the backup folder with compose.sicherung.yml', () => {
  expect(effectiveLines('compose.sicherung.yml')).toEqual([
    'services:',
    '  postfuchs:',
    '    environment:',
    '      POSTFUCHS_BACKUP_DIR: /data/sicherung',
    '    volumes:',
    '      - type: bind',
    '        source: ${POSTFUCHS_BACKUP_HOST_FOLDER:-/mnt/nas-sicherung}',
    '        target: /data/sicherung',
    '        bind:',
    '          create_host_path: false',
    '          propagation: rslave',
  ])
})
