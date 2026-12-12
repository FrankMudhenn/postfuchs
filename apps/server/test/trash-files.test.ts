// Issue #81: deleting a letter for good removes only its own files, inside
// its own archive folder, and never follows a link; a deletion that stops
// halfway leaves no half-deleted letter and is finished later.
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { openDatabase } from '../src/database.js'
import { letterFolder, removeLetterFiles } from '../src/trash/files.js'
import { sweepTrash } from '../src/trash/trash.js'
import { tempEnvironment } from './fixtures.js'
import { loadConfig } from '../src/config.js'
import { startTrashApp, type TrashApp } from './trash-fixture.js'

// When the user last saw the trash before deleting for good: the test clock.
const seen = '2026-11-22T11:00:00.000Z'

const sha = 'ab'.repeat(32)
const otherSha = 'cd'.repeat(32)

describe('the archive folder of a letter', () => {
  it('is taken only from a stored path PostFuchs could have written for this letter', () => {
    expect(letterFolder(sha, `2026/11/${sha}/original.pdf`)).toBe(
      `2026/11/${sha}`,
    )
    expect(letterFolder(sha, `2025/01/${sha}/original.tar`)).toBe(
      `2025/01/${sha}`,
    )
    for (const stored of [
      `2026/11/${otherSha}/original.pdf`,
      `../2026/11/${sha}/original.pdf`,
      `/2026/11/${sha}/original.pdf`,
      `2026/11/${sha}/../../../original.pdf`,
      `2026/11/${sha}/durchsuchbar.pdf`,
      `2026/11/${sha}/original.exe`,
      `2026/13/${sha}/original.pdf`,
      `2026/00/${sha}/original.pdf`,
      `2026/11/${sha}`,
      `2026/11/${sha}/seiten/original.pdf`,
      `2026//11/${sha}/original.pdf`,
      `2026/11/${sha.toUpperCase()}/original.pdf`,
    ])
      expect({ stored, folder: letterFolder(sha, stored) }).toEqual({
        stored,
        folder: undefined,
      })
  })
})

/** An archive and a folder outside it, both with invented files. */
function archiveWithOutside() {
  const config = loadConfig(tempEnvironment())
  const archive = config.archiveDir
  const outside = join(dirname(archive), 'ausserhalb')
  mkdirSync(join(outside, 'seiten'), { recursive: true })
  writeFileSync(join(outside, 'original.pdf'), 'fremde Datei')
  writeFileSync(join(outside, 'durchsuchbar.pdf'), 'fremde Datei')
  writeFileSync(join(outside, 'seiten', 'seite-001.jpg'), 'fremdes Bild')
  onTestFinished(() => {
    chmodSync(archive, 0o700)
  })
  return { archive, outside }
}

function outsideIntact(outside: string) {
  return {
    original: readFileSync(join(outside, 'original.pdf'), 'utf8'),
    searchable: readFileSync(join(outside, 'durchsuchbar.pdf'), 'utf8'),
    page: readFileSync(join(outside, 'seiten', 'seite-001.jpg'), 'utf8'),
  }
}
const untouched = {
  original: 'fremde Datei',
  searchable: 'fremde Datei',
  page: 'fremdes Bild',
}

function letterFiles(archive: string, folder: string) {
  const directory = join(archive, folder)
  mkdirSync(join(directory, 'seiten'), { recursive: true })
  writeFileSync(join(directory, 'original.pdf'), 'erfundenes Original')
  chmodSync(join(directory, 'original.pdf'), 0o400)
  writeFileSync(join(directory, 'durchsuchbar.pdf'), 'erfundene Fassung')
  writeFileSync(join(directory, 'seiten', 'seite-001.jpg'), 'Seite 1')
  writeFileSync(join(directory, 'seiten', 'seite-002.jpg'), 'Seite 2')
  return directory
}

describe('removing the files of a letter', () => {
  it('removes original, searchable PDF, page images and the folder, and leaves the neighbours', async () => {
    const { archive } = archiveWithOutside()
    const directory = letterFiles(archive, `2026/11/${sha}`)
    const neighbour = letterFiles(archive, `2026/11/${otherSha}`)
    expect(await removeLetterFiles(archive, `2026/11/${sha}`)).toEqual({
      removed: 4,
      left: 0,
    })
    expect(existsSync(directory)).toBe(false)
    expect(readdirSync(neighbour).sort()).toEqual([
      'durchsuchbar.pdf',
      'original.pdf',
      'seiten',
    ])
    expect(readdirSync(join(archive, '2026', '11'))).toEqual([otherSha])
    // Repeating it is harmless.
    expect(await removeLetterFiles(archive, `2026/11/${sha}`)).toEqual({
      removed: 0,
      left: 0,
    })
  })

  it('refuses folders that are not a letter folder inside the archive', async () => {
    const { archive, outside } = archiveWithOutside()
    for (const folder of [
      '..',
      `../ausserhalb`,
      `2026/11/../../../ausserhalb`,
      `2026/11`,
      `/tmp/${sha}`,
      `2026/11/${sha}/seiten`,
    ])
      await expect(removeLetterFiles(archive, folder)).rejects.toThrow()
    expect(outsideIntact(outside)).toEqual(untouched)
  })

  it('deletes nothing once the archive itself was replaced by a link', async () => {
    const { archive } = archiveWithOutside()
    // The archive as configured now leads to another folder with letters
    // (e.g. a backup) through a link.
    const backup = join(dirname(archive), 'sicherung')
    const directory = letterFiles(backup, `2026/11/${sha}`)
    const linked = join(dirname(archive), 'archiv-link')
    symlinkSync(backup, linked)
    await expect(removeLetterFiles(linked, `2026/11/${sha}`)).rejects.toThrow()
    expect(readdirSync(directory).sort()).toEqual([
      'durchsuchbar.pdf',
      'original.pdf',
      'seiten',
    ])
  })

  it('never follows a letter folder that is a link to elsewhere', async () => {
    const { archive, outside } = archiveWithOutside()
    mkdirSync(join(archive, '2026', '11'), { recursive: true })
    symlinkSync(outside, join(archive, '2026', '11', sha))
    await expect(removeLetterFiles(archive, `2026/11/${sha}`)).rejects.toThrow()
    expect(outsideIntact(outside)).toEqual(untouched)
  })

  it('never follows a month folder that is a link to elsewhere', async () => {
    const { archive, outside } = archiveWithOutside()
    mkdirSync(join(outside, sha), { recursive: true })
    writeFileSync(join(outside, sha, 'original.pdf'), 'fremde Datei')
    mkdirSync(join(archive, '2026'), { recursive: true })
    symlinkSync(outside, join(archive, '2026', '11'))
    await expect(removeLetterFiles(archive, `2026/11/${sha}`)).rejects.toThrow()
    expect(readFileSync(join(outside, sha, 'original.pdf'), 'utf8')).toBe(
      'fremde Datei',
    )
  })

  it('leaves links inside the folder alone, and what they point to', async () => {
    const { archive, outside } = archiveWithOutside()
    const directory = join(archive, '2026', '11', sha)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'original.pdf'), 'erfundenes Original')
    symlinkSync(
      join(outside, 'durchsuchbar.pdf'),
      join(directory, 'durchsuchbar.pdf'),
    )
    symlinkSync(join(outside, 'seiten'), join(directory, 'seiten'))
    expect(await removeLetterFiles(archive, `2026/11/${sha}`)).toEqual({
      removed: 1,
      left: 2,
    })
    expect(outsideIntact(outside)).toEqual(untouched)
    expect(readdirSync(directory).sort()).toEqual([
      'durchsuchbar.pdf',
      'seiten',
    ])
  })

  it('leaves a page link to a file elsewhere and keeps the page folder', async () => {
    const { archive, outside } = archiveWithOutside()
    const directory = letterFiles(archive, `2026/11/${sha}`)
    symlinkSync(
      join(outside, 'seiten', 'seite-001.jpg'),
      join(directory, 'seiten', 'seite-003.jpg'),
    )
    expect(await removeLetterFiles(archive, `2026/11/${sha}`)).toEqual({
      removed: 4,
      left: 1,
    })
    expect(outsideIntact(outside)).toEqual(untouched)
    expect(readdirSync(join(directory, 'seiten'))).toEqual(['seite-003.jpg'])
  })

  it('keeps files PostFuchs did not make, and the folder with them', async () => {
    const { archive } = archiveWithOutside()
    const directory = letterFiles(archive, `2026/11/${sha}`)
    writeFileSync(join(directory, 'notiz.txt'), 'von Hand abgelegt')
    writeFileSync(join(directory, 'seiten', 'vorschau.png'), 'fremd')
    expect(await removeLetterFiles(archive, `2026/11/${sha}`)).toEqual({
      removed: 4,
      left: 2,
    })
    expect(readdirSync(directory).sort()).toEqual(['notiz.txt', 'seiten'])
    expect(readdirSync(join(directory, 'seiten'))).toEqual(['vorschau.png'])
  })

  it('removes only the archive name of a file that has a second link elsewhere', async () => {
    const { archive, outside } = archiveWithOutside()
    const directory = letterFiles(archive, `2026/11/${sha}`)
    // E.g. a backup that hard-links files from the archive.
    linkSync(join(directory, 'original.pdf'), join(outside, 'sicherung.pdf'))
    await removeLetterFiles(archive, `2026/11/${sha}`)
    expect(existsSync(directory)).toBe(false)
    expect(readFileSync(join(outside, 'sicherung.pdf'), 'utf8')).toBe(
      'erfundenes Original',
    )
  })
})

/** Letters in the trash, as the trash route leaves them. */
async function trashed(context: TrashApp, count: number) {
  const letters = Array.from({ length: count }, () =>
    context.letter({ tags: [{ name: 'Wombat', origin: 'user' }] }),
  )
  await context.send('POST', '/api/trash', { ids: letters.map(({ id }) => id) })
  return letters
}

function state(context: TrashApp, id: number) {
  return context.sqlite
    .prepare(
      `SELECT deleted_at IS NOT NULL AS inTrash, purge_started_at IS NOT NULL AS purging,
         (SELECT count(*) FROM document_tag WHERE document_id = document.id) AS tags
       FROM document WHERE id = ?`,
    )
    .get(id)
}

describe('a deletion that stops halfway', () => {
  it('leaves the rows of a letter whose files cannot be removed, shows it as being deleted, and finishes once they can', async () => {
    const context = await startTrashApp()
    const [letter] = await trashed(context, 1)
    // The folder cannot be changed, so removing its files fails.
    chmodSync(letter!.directory, 0o500)
    onTestFinished(() => {
      if (existsSync(letter!.directory)) chmodSync(letter!.directory, 0o700)
    })

    const response = await context.send('POST', '/api/trash/purge', {
      ids: [letter!.id],
      seenAt: seen,
    })
    expect(response.statusCode).toBe(500)
    expect(state(context, letter!.id)).toEqual({
      inTrash: 1,
      purging: 1,
      tags: 1,
    })
    // The trash shows it as being deleted, and it cannot be restored.
    expect(
      (await context.send('GET', '/api/trash'))
        .json<{ items: { id: number; purgeStartedAt: string | null }[] }>()
        .items.map(({ id, purgeStartedAt }) => ({ id, purgeStartedAt })),
    ).toEqual([{ id: letter!.id, purgeStartedAt: '2026-11-22T11:00:00.000Z' }])
    expect(
      (await context.send('POST', '/api/trash/restore', { ids: [letter!.id] }))
        .statusCode,
    ).toBe(409)

    chmodSync(letter!.directory, 0o700)
    const database = openDatabase(context.config.dataDir)
    onTestFinished(() => {
      database.sqlite.close()
    })
    expect(
      await sweepTrash(
        database,
        context.config.archiveDir,
        new Date(),
        context.app.log,
      ),
    ).toBe(1)
    expect(existsSync(letter!.directory)).toBe(false)
    expect(state(context, letter!.id)).toBeUndefined()
  })

  it('keeps every row when removing them fails, and finishes on the next sweep', async () => {
    const context = await startTrashApp()
    const [letter] = await trashed(context, 1)
    // Removing rows fails after the files are gone (e.g. a full disk).
    context.sqlite.exec(`CREATE TRIGGER test_refuse BEFORE DELETE ON document
      BEGIN SELECT RAISE(ABORT, 'erfundener Fehler'); END`)

    expect(
      (
        await context.send('POST', '/api/trash/purge', {
          ids: [letter!.id],
          seenAt: seen,
        })
      ).statusCode,
    ).toBe(500)
    // The transaction took nothing with it: the tag is still there.
    expect(state(context, letter!.id)).toEqual({
      inTrash: 1,
      purging: 1,
      tags: 1,
    })
    expect(existsSync(letter!.directory)).toBe(false)

    context.sqlite.exec('DROP TRIGGER test_refuse')
    const database = openDatabase(context.config.dataDir)
    onTestFinished(() => {
      database.sqlite.close()
    })
    expect(
      await sweepTrash(
        database,
        context.config.archiveDir,
        new Date(),
        context.app.log,
      ),
    ).toBe(1)
    expect(state(context, letter!.id)).toBeUndefined()
  })

  it('finishes a deletion that was only marked when PostFuchs stopped', async () => {
    const context = await startTrashApp()
    const [first, second] = await trashed(context, 2)
    // As after a crash right after step 1.
    context.sqlite
      .prepare(
        `UPDATE document SET purge_started_at = '2026-11-22T11:00:00.000Z' WHERE id = ?`,
      )
      .run(first!.id)
    const database = openDatabase(context.config.dataDir)
    onTestFinished(() => {
      database.sqlite.close()
    })
    expect(
      await sweepTrash(
        database,
        context.config.archiveDir,
        new Date('2026-11-22T12:00:00.000Z'),
        context.app.log,
      ),
    ).toBe(1)
    expect(existsSync(first!.directory)).toBe(false)
    expect(state(context, first!.id)).toBeUndefined()
    // The other letter has its 30 days.
    expect(existsSync(second!.directory)).toBe(true)
    expect(state(context, second!.id)).toEqual({
      inTrash: 1,
      purging: 0,
      tags: 1,
    })
  })

  it('does not delete a letter while its text recognition runs', async () => {
    const context = await startTrashApp()
    const letter = context.letter({ ocrStatus: 'running' })
    await context.send('POST', '/api/trash', { ids: [letter.id] })
    const response = await context.send('POST', '/api/trash/purge', {
      ids: [letter.id],
      seenAt: seen,
    })
    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({
      code: 'trash-letter-processing',
      message:
        'Ein Brief wird gerade noch verarbeitet. Bitte versuch es in einer Minute noch einmal.',
    })
    expect(existsSync(letter.directory)).toBe(true)
    expect(state(context, letter.id)).toEqual({
      inTrash: 1,
      purging: 0,
      tags: 0,
    })
  })

  it('keeps the files while another entry still refers to the same folder', async () => {
    const context = await startTrashApp()
    const letter = context.letter()
    const sharing = context.letter()
    // Another entry whose searchable PDF lies in this letter's folder,
    // written with an extra "." as the archive would still read it.
    context.sqlite
      .prepare('UPDATE document SET ocr_path = ? WHERE id = ?')
      .run(`${letter.folder.replace('/', '/./')}/durchsuchbar.pdf`, sharing.id)
    await context.send('POST', '/api/trash', { ids: [letter.id] })
    await context.send('POST', '/api/trash/purge', {
      ids: [letter.id],
      seenAt: seen,
    })
    expect(readdirSync(letter.directory).sort()).toEqual([
      'durchsuchbar.pdf',
      'original.pdf',
      'seiten',
    ])
    expect(
      context.sqlite.prepare('SELECT id FROM document').pluck().all(),
    ).toEqual([sharing.id])
  })

  it('deletes no file for a stored path that is not the letter’s own, and leaves the other letter', async () => {
    const context = await startTrashApp()
    const victim = context.letter()
    const letter = context.letter()
    // A manipulated row pointing to the other letter's folder.
    context.sqlite
      .prepare('UPDATE document SET original_path = ? WHERE id = ?')
      .run(`${victim.folder}/original.pdf`, letter.id)
    const outsideLetter = context.letter()
    context.sqlite
      .prepare('UPDATE document SET original_path = ? WHERE id = ?')
      .run(`../${outsideLetter.folder}/original.pdf`, outsideLetter.id)
    await context.send('POST', '/api/trash', {
      ids: [letter.id, outsideLetter.id],
    })
    expect(
      (
        await context.send('POST', '/api/trash/purge', {
          ids: [letter.id, outsideLetter.id],
          seenAt: seen,
        })
      ).statusCode,
    ).toBe(200)
    expect(readdirSync(victim.directory).sort()).toEqual([
      'durchsuchbar.pdf',
      'original.pdf',
      'seiten',
    ])
    expect(existsSync(outsideLetter.directory)).toBe(true)
    // Their own folders stay too, since no stored path leads there.
    expect(existsSync(letter.directory)).toBe(true)
    rmSync(letter.directory, { recursive: true, force: true })
  })
})

describe('a scan arriving while a letter is deleted for good', () => {
  it('deletes nothing when the letter was scanned again after the user last saw the trash', async () => {
    const context = await startTrashApp()
    const [letter] = await trashed(context, 1)
    // The user saw the trash at 11:00; at 11:00:01 the same file was scanned
    // again (the scan holds the lock and has already set the mark).
    context.sqlite
      .prepare(
        `UPDATE document SET rescanned_at = '2026-11-22T11:00:01.000Z' WHERE id = ?`,
      )
      .run(letter!.id)
    const refused = await context.send('POST', '/api/trash/purge', {
      ids: [letter!.id],
      seenAt: '2026-11-22T11:00:00.000Z',
    })
    expect(refused.statusCode).toBe(409)
    expect(refused.json()).toEqual({
      code: 'trash-letter-rescanned',
      message:
        'Ein Brief wurde gerade erneut eingescannt. Sieh ihn dir im Papierkorb an und lösche dann noch einmal.',
    })
    expect(existsSync(letter!.directory)).toBe(true)
    expect(state(context, letter!.id)).toEqual({
      inTrash: 1,
      purging: 0,
      tags: 1,
    })
    // Seen in the trash afterwards, the user may delete it.
    expect(
      (
        await context.send('POST', '/api/trash/purge', {
          ids: [letter!.id],
          seenAt: '2026-11-22T11:00:02.000Z',
        })
      ).json(),
    ).toEqual({ count: 1 })
    expect(existsSync(letter!.directory)).toBe(false)
  })

  it('compares the times as points in time, also without milliseconds', async () => {
    const context = await startTrashApp()
    const [letter] = await trashed(context, 1)
    context.sqlite
      .prepare(
        `UPDATE document SET rescanned_at = '2026-11-22T11:00:00.400Z' WHERE id = ?`,
      )
      .run(letter!.id)
    // As text "…:00Z" sorts after "…:00.400Z"; as times it is before.
    const refused = await context.send('POST', '/api/trash/purge', {
      ids: [letter!.id],
      seenAt: '2026-11-22T11:00:00Z',
    })
    expect(refused.statusCode).toBe(409)
    expect(existsSync(letter!.directory)).toBe(true)
  })

  it('deletes nothing that went into the trash again after the user last saw it', async () => {
    const context = await startTrashApp()
    const [letter] = await trashed(context, 1)
    // In another tab: restored and moved into the trash again, later.
    context.sqlite
      .prepare(
        `UPDATE document SET deleted_at = '2026-11-22T11:05:00.000Z' WHERE id = ?`,
      )
      .run(letter!.id)
    const refused = await context.send('POST', '/api/trash/purge', {
      ids: [letter!.id],
      seenAt: '2026-11-22T11:00:00.000Z',
    })
    expect(refused.statusCode).toBe(409)
    expect(existsSync(letter!.directory)).toBe(true)
  })

  it('refuses deleting for good without saying when the trash was seen', async () => {
    const context = await startTrashApp()
    const [letter] = await trashed(context, 1)
    expect(
      (await context.send('POST', '/api/trash/purge', { ids: [letter!.id] }))
        .statusCode,
    ).toBe(400)
    expect(existsSync(letter!.directory)).toBe(true)
  })
})

describe('the hourly sweep', () => {
  it('marks a letter only while it is still due, as checked in the same step', async () => {
    const context = await startTrashApp()
    const [letter] = await trashed(context, 1)
    const { markForPurge } = await import('../src/trash/trash.js')
    // In the trash since 2026-10-01, scanned again on 2026-11-21.
    context.sqlite
      .prepare(
        `UPDATE document SET deleted_at = '2026-10-01T08:00:00.000Z',
           rescanned_at = '2026-11-21T08:00:00.000Z' WHERE id = ?`,
      )
      .run(letter!.id)
    const now = new Date('2026-11-22T12:00:00.000Z')
    // The cutoff of a sweep on 2026-11-22: 30 days earlier.
    expect(
      markForPurge(
        context.sqlite,
        [letter!.id],
        now,
        '2026-10-23T12:00:00.000Z',
      ),
    ).toBe('conflict')
    expect(state(context, letter!.id)).toEqual({
      inTrash: 1,
      purging: 0,
      tags: 1,
    })
    // On 2026-12-21 the 30 days since the new scan are over.
    expect(
      markForPurge(
        context.sqlite,
        [letter!.id],
        now,
        '2026-11-21T08:00:00.000Z',
      ),
    ).toBe('ok')
    expect(state(context, letter!.id)).toEqual({
      inTrash: 1,
      purging: 1,
      tags: 1,
    })
  })
})
