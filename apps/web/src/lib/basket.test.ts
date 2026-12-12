import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { sessionKey } from '@/lib/api'
import { clearFilingBasket, useFilingBasket } from './basket'

const storageKey = 'postfuchs.ablage.korb'

function renderBasket(
  accountId: number,
  client = new QueryClient(),
  generation = 'sitzung-1',
) {
  client.setQueryData(sessionKey, { account: { id: accountId }, generation })
  return {
    ...renderHook(useFilingBasket, {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client, children }),
    }),
    client,
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  clearFilingBasket()
})

it('stores ordered, distinct ids for the signed-in account on each change', () => {
  const first = renderBasket(7)
  act(() => {
    expect(first.result.current.add([8, 3, 8])).toBe(0)
    expect(first.result.current.add([5, 3])).toBe(0)
  })
  expect(first.result.current.ids).toEqual([8, 3, 5])
  expect(sessionStorage.getItem(storageKey)).toBe(
    '{"accountId":7,"session":"sitzung-1","ids":[8,3,5]}',
  )
  first.unmount()

  const second = renderBasket(7)
  expect(second.result.current.ids).toEqual([8, 3, 5])
  expect(second.result.current.has(3)).toBe(true)
  act(() => second.result.current.remove([3, 9]))
  expect(second.result.current.has(3)).toBe(false)
  expect(sessionStorage.getItem(storageKey)).toBe(
    '{"accountId":7,"session":"sitzung-1","ids":[8,5]}',
  )
  act(() => second.result.current.clear())
  expect(second.result.current.ids).toEqual([])
  expect(sessionStorage.getItem(storageKey)).toBe(
    '{"accountId":7,"session":"sitzung-1","ids":[]}',
  )
})

it('reads the basket only for the matching account', () => {
  sessionStorage.setItem(
    storageKey,
    '{"accountId":7,"session":"sitzung-1","ids":[8,3]}',
  )
  const { result, client } = renderBasket(9)
  expect(result.current.ids).toEqual([])
  act(() =>
    client.setQueryData(sessionKey, {
      account: { id: 7 },
      generation: 'sitzung-1',
    }),
  )
  expect(result.current.ids).toEqual([8, 3])
  act(() => client.setQueryData(sessionKey, { account: null }))
  expect(result.current.ids).toEqual([])
})

it.each([
  'kaputtes JSON',
  'null',
  '[]',
  '{"accountId":"7","ids":[3]}',
  '{"accountId":7}',
  '{"accountId":7,"session":"sitzung-1","ids":"3"}',
  '{"accountId":7,"session":"sitzung-1","ids":[0]}',
  '{"accountId":7,"session":"sitzung-1","ids":[-3]}',
  '{"accountId":7,"session":"sitzung-1","ids":[1.5]}',
  '{"accountId":7,"session":"sitzung-1","ids":["3"]}',
  '{"accountId":7,"session":"sitzung-1","ids":[1000000000000000]}',
  '{"accountId":7,"session":"sitzung-1","ids":[3,3]}',
  '{"accountId":7,"ids":[3]}',
  '{"accountId":7,"session":"","ids":[3]}',
  '{"accountId":7,"session":1,"ids":[3]}',
  JSON.stringify({
    accountId: 7,
    session: 'sitzung-1',
    ids: Array.from({ length: 501 }, (_, index) => index + 1),
  }),
])('starts empty when the stored basket is invalid', (stored) => {
  sessionStorage.setItem(storageKey, stored)
  const { result } = renderBasket(7)
  expect(result.current.ids).toEqual([])
  act(() => result.current.add([4]))
  expect(sessionStorage.getItem(storageKey)).toBe(
    '{"accountId":7,"session":"sitzung-1","ids":[4]}',
  )
})

it('admits at most 500 distinct ids and counts only new ids that do not fit', () => {
  const { result } = renderBasket(7)
  const first = Array.from({ length: 499 }, (_, index) => index + 1)
  act(() => {
    expect(result.current.add(first)).toBe(0)
    expect(result.current.add([499, 504, 503, 503, 502])).toBe(2)
  })
  expect(result.current.ids).toHaveLength(500)
  expect(result.current.ids.slice(-3)).toEqual([498, 499, 504])
  act(() => {
    expect(result.current.add([504, 501])).toBe(1)
  })
  expect(result.current.has(501)).toBe(false)
})

it('clears the stored entry and the mounted basket', () => {
  sessionStorage.setItem(
    storageKey,
    '{"accountId":7,"session":"sitzung-1","ids":[8,3]}',
  )
  const { result } = renderBasket(7)
  expect(result.current.ids).toEqual([8, 3])
  act(clearFilingBasket)
  expect(sessionStorage.getItem(storageKey)).toBeNull()
  expect(result.current.ids).toEqual([])
})

it('keeps using memory when access to session storage throws', () => {
  const access = vi
    .spyOn(window, 'sessionStorage', 'get')
    .mockImplementation(() => {
      throw new DOMException('Storage unavailable', 'SecurityError')
    })
  const first = renderBasket(7)
  act(() => first.result.current.add([8, 3]))
  first.unmount()
  const second = renderBasket(7, first.client)
  expect(second.result.current.ids).toEqual([8, 3])
  act(clearFilingBasket)
  expect(second.result.current.ids).toEqual([])
  access.mockRestore()
})

it('reads the basket only for the sign-in it was filled in', () => {
  sessionStorage.setItem(
    storageKey,
    '{"accountId":7,"session":"sitzung-1","ids":[8,3]}',
  )
  // The same account signed in again (e.g. after the session ran out).
  const { result } = renderBasket(7, new QueryClient(), 'sitzung-2')
  expect(result.current.ids).toEqual([])
  act(() => {
    expect(result.current.add([5])).toBe(0)
  })
  expect(result.current.ids).toEqual([5])
  expect(sessionStorage.getItem(storageKey)).toBe(
    '{"accountId":7,"session":"sitzung-2","ids":[5]}',
  )
})

it('keeps no basket without a session identifier', () => {
  const client = new QueryClient()
  client.setQueryData(sessionKey, { account: { id: 7 } })
  const { result } = renderHook(useFilingBasket, {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client, children }),
  })
  act(() => {
    result.current.add([5])
  })
  expect(result.current.ids).toEqual([])
  expect(sessionStorage.getItem(storageKey)).toBeNull()
})
