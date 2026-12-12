import { QueryClient } from '@tanstack/react-query'

export const sessionKey = ['session'] as const

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: { mutations: { networkMode: 'always' } },
  })
}
