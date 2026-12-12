import type { PaymentDetail, PaymentRemove } from '@postfuchs/shared'
import { expect } from 'vitest'
import { localToday } from '../src/calendar.js'
import { getPayment } from '../src/payments/queries.js'
import type { apiClient } from './api-client.js'

export function withPaymentId({
  id,
  stamp,
}: Pick<PaymentDetail, 'id' | 'stamp'>) {
  return { id, stamp }
}

export function removalSeen({ stamp }: PaymentDetail): PaymentRemove {
  return { stamp }
}

/** Simulate the client fetching each payment before opening the dialog. */
export async function expectedFrom(
  send: (
    method: 'GET',
    url: string,
  ) => ReturnType<ReturnType<typeof apiClient>['send']>,
  ids: number[],
) {
  return Promise.all(
    ids.map(async (id) => {
      const response = await send('GET', `/api/payments/${id}`)
      expect(response.statusCode, response.body).toBe(200)
      return withPaymentId(response.json<PaymentDetail>())
    }),
  )
}

export function expectedFor(
  sqlite: Parameters<typeof getPayment>[0],
  ids: number[],
  now: Date,
) {
  return ids.map((id) => {
    const payment = getPayment(sqlite, id, localToday(now))
    expect(payment, `Zahlung ${id}`).toBeDefined()
    return withPaymentId(payment!)
  })
}
