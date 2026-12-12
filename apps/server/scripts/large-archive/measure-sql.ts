import Database from 'better-sqlite3'
import { registerCalendarFunctions } from '../../src/calendar.js'
import { errorCode } from '../../src/ingestion/errors.js'

type Binding = {
  type: string
  length?: number
  entries?: Binding[]
}

function describe(value: unknown): Binding {
  if (value === null) return { type: 'null' }
  if (typeof value === 'string')
    return { type: 'string', length: Buffer.byteLength(value) }
  if (Buffer.isBuffer(value)) return { type: 'blob', length: value.length }
  if (Array.isArray(value))
    return { type: 'array', length: value.length, entries: value.map(describe) }
  if (typeof value === 'object') {
    const entries = Object.values(value).map(describe)
    return { type: 'named', length: entries.length, entries }
  }
  return { type: typeof value }
}

type Execution = {
  sql: string
  method: 'run' | 'get' | 'all' | 'iterate'
  ms: number
  args: unknown[]
}

type Example = Execution & { request: string; repetition: number }
type Total = { calls: number; totalMs: number; example: Example }

const largeTables = new Set([
  'document',
  'payment',
  'case',
  'note',
  'task',
  'analysis_run',
  'document_tag',
  'contract_document',
])

function scannedTables(sql: string, detail: string) {
  const name = /^SCAN\s+["`[]?(\w+)/iu.exec(detail)?.[1]?.toLowerCase()
  if (!name || /\bUSING\b.*\bINDEX\b/iu.test(detail)) return []
  if (largeTables.has(name)) return [name]
  // SQLite emits the alias instead of the table name in many plan rows.
  const matches = sql.matchAll(
    /\b(?:FROM|JOIN)\s+["`[]?(\w+)["`\]]?\s+(?:AS\s+)?["`[]?(\w+)/giu,
  )
  return [
    ...new Set(
      [...matches]
        .filter(
          ([, table, alias]) =>
            table &&
            alias?.toLowerCase() === name &&
            largeTables.has(table.toLowerCase()),
        )
        .map(([, table]) => table!.toLowerCase()),
    ),
  ]
}

export function profileStatements() {
  const memory = new Database(':memory:')
  const prototype = Object.getPrototypeOf(
    memory.prepare('SELECT 1'),
  ) as Database.Statement
  memory.close()

  const methods = ['run', 'get', 'all', 'iterate'] as const
  const originals = methods.map((method) => ({
    method,
    descriptor: Object.getOwnPropertyDescriptor(prototype, method)!,
    call: prototype[method] as (
      this: Database.Statement,
      ...args: unknown[]
    ) => unknown,
  }))
  const totals = new Map<string, Total>()
  const sqlIds = new Map<string, number>()
  const slow: Example[] = []
  let active: Execution[] | undefined

  for (const { method, descriptor, call } of originals) {
    Object.defineProperty(prototype, method, {
      ...descriptor,
      value: function (this: Database.Statement, ...args: unknown[]) {
        if (!active) return call.apply(this, args)
        const execution: Execution = { sql: this.source, method, args, ms: 0 }
        active.push(execution)
        const started = performance.now()
        let result: unknown
        try {
          result = call.apply(this, args)
        } finally {
          execution.ms += performance.now() - started
        }
        if (method !== 'iterate') return result

        // Preparing an iterator does little work. Time each SQLite step and
        // close separately, so time spent consuming the rows stays outside it.
        const iterator = result as IterableIterator<unknown>
        function step(run: () => IteratorResult<unknown>) {
          const started = performance.now()
          try {
            return run()
          } finally {
            execution.ms += performance.now() - started
          }
        }
        const wrapped: IterableIterator<unknown> = {
          [Symbol.iterator]: () => wrapped,
          next: () => step(() => iterator.next()),
          return: () => step(() => iterator.return!()),
        }
        return wrapped
      },
    })
  }

  return {
    async capture<T>(
      request: string,
      repetition: number,
      run: () => Promise<T>,
    ) {
      const executions: Execution[] = []
      active = executions
      let result: T
      try {
        result = await run()
      } finally {
        active = undefined
      }
      const statements = executions.map((execution) => {
        const { sql, ms, method, args } = execution
        if (!sqlIds.has(sql)) sqlIds.set(sql, sqlIds.size + 1)
        const example = { ...execution, request, repetition }
        const total = totals.get(sql)
        if (total) {
          total.calls++
          total.totalMs += ms
          if (ms > total.example.ms) total.example = example
        } else {
          totals.set(sql, { calls: 1, totalMs: ms, example })
        }
        if (ms > 5) slow.push(example)
        return {
          sqlId: sqlIds.get(sql)!,
          method,
          ms,
          parameters: args.map(describe),
        }
      })
      return { result, statements }
    },

    explain(path: string) {
      const sqlite = new Database(path, { readonly: true, fileMustExist: true })
      try {
        registerCalendarFunctions(sqlite)
        sqlite.function('unicode_lower', { deterministic: true }, (value) =>
          typeof value === 'string' ? value.toLowerCase() : null,
        )
        function explain({ sql, request, repetition, ms, args }: Example) {
          const execution = {
            sqlId: sqlIds.get(sql)!,
            request,
            repetition,
            ms,
            parameters: args.map(describe),
          }
          try {
            const rows = sqlite
              .prepare<
                unknown[],
                { id: number; parent: number; detail: string }
              >(`EXPLAIN QUERY PLAN ${sql}`)
              .all(...args)
            return {
              ...execution,
              rows: rows.map((row) => ({
                ...row,
                scans: scannedTables(sql, row.detail),
                tempBTree: /\bUSE TEMP B-TREE\b/iu.test(row.detail),
                correlated: /\bCORRELATED\b/iu.test(row.detail),
              })),
            }
          } catch (error) {
            return { ...execution, error: errorCode(error) }
          }
        }

        return {
          statements: [...sqlIds].map(([sql, id]) => ({ id, sql })),
          top: [...totals.values()]
            .sort((a, b) => b.totalMs - a.totalMs)
            .slice(0, 30)
            .map(({ calls, totalMs, example }) => ({
              calls,
              totalMs,
              ...explain(example),
            })),
          over5ms: slow.map(explain),
        }
      } finally {
        sqlite.close()
      }
    },

    restore() {
      for (const { method, descriptor } of originals)
        Object.defineProperty(prototype, method, descriptor)
    },
  }
}
