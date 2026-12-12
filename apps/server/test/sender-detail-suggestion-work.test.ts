import { expect, it, onTestFinished, vi } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { getSender } from '../src/senders/queries.js'
import { tempEnvironment } from './fixtures.js'

it('compares only names that could form a pair with the viewed sender', () => {
  const { sqlite } = openDatabase(loadConfig(tempEnvironment()).dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite.exec(`
    INSERT INTO sender (id, name, normalized_name, origin) VALUES
      (1, 'Muster-Werk', 'muster werk', 'user'),
      (2, 'Musterwerk', 'musterwerk', 'user'),
      (3, 'Musterwerk Nord', 'musterwerk nord', 'user'),
      (4, 'Musterwerk Süd', 'musterwerk süd', 'user');
    INSERT INTO sender_reference (sender_id, kind, value) VALUES
      (2, 'customer', 'MS 654321'), (3, 'contract', 'MS654321');
    INSERT INTO sender_suggestion_dismissed (sender_id, other_sender_id)
    VALUES (2, 4);
    WITH RECURSIVE ids(id) AS (VALUES (5) UNION ALL SELECT id+1 FROM ids WHERE id<104)
    INSERT INTO sender (id, name, normalized_name, origin)
    SELECT id, 'Testbetrieb' || id, 'testbetrieb' || id, 'user' FROM ids;
  `)
  let wordCountReads = 0
  const prepare = sqlite.prepare.bind(sqlite)
  const spy = vi.spyOn(sqlite, 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql)
    if (
      statement.reader &&
      statement
        .columns()
        .some(
          ({ table, name }) => table === 'sender' && name === 'normalizedName',
        )
    ) {
      const all = statement.all.bind(statement)
      vi.spyOn(statement, 'all').mockImplementation((...args) => {
        const rows = all(...args) as { normalizedName: string }[]
        return rows.map((row) => {
          const name = row.normalizedName
          return {
            ...row,
            normalizedName: {
              replaceAll: name.replaceAll.bind(name),
              split: (separator: string) =>
                new Proxy(name.split(separator), {
                  get(words, property, receiver) {
                    if (property === 'length') wordCountReads++
                    return Reflect.get(words, property, receiver)
                  },
                }),
            },
          }
        })
      })
    }
    return statement
  })
  onTestFinished(() => spy.mockRestore())

  expect(getSender(sqlite, 2, '2026-11-22')?.suggestions).toEqual([
    { other: { id: 1, name: 'Muster-Werk' }, reasons: ['name'] },
    {
      other: { id: 3, name: 'Musterwerk Nord' },
      reasons: ['name', 'reference'],
    },
  ])
  expect(wordCountReads).toBeGreaterThan(0)
  expect(wordCountReads).toBeLessThanOrEqual(500)
})
