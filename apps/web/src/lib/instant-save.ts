import type {
  FetchQueryOptions,
  QueryClient,
  QueryKey,
} from '@tanstack/react-query'
import i18n from 'i18next'
import { useLayoutEffect, useRef, useState } from 'react'
import { useSaveNotice } from '@/components/save-notice'
import { ApiError, errorMessage } from './api'

type InstantSaveOptions<T> = {
  saved: T
  save: (next: T) => Promise<unknown>
  reload: () => Promise<unknown>
  successText: (next: T) => string
  keptText: (saved: T) => string
  handleRejection?: (error: ApiError, next: T) => boolean
}

type SaveState<T> =
  | { status: 'idle' | 'failed' | 'unknown' }
  | { status: 'pending' | 'checking'; next: T }

export async function reloadSavedQuery<T, TKey extends QueryKey>(
  client: QueryClient,
  options: FetchQueryOptions<T, Error, T, TKey>,
) {
  // An earlier GET may predate the write. Try a new one even if the browser
  // reports that it is offline, so a failed check can be shown immediately.
  await client.cancelQueries({ queryKey: options.queryKey, exact: true })
  return client.fetchQuery({ ...options, staleTime: 0, networkMode: 'always' })
}

/** Use aria-disabled and aria-busy while pending to keep the control focused. */
export function useInstantSave<T>({
  saved,
  save,
  reload,
  successText,
  keptText,
  handleRejection,
}: InstantSaveOptions<T>) {
  const { notify } = useSaveNotice()
  const [state, setState] = useState<SaveState<T>>({ status: 'idle' })
  const locked = useRef(false)
  const latestSaved = useRef(saved)

  useLayoutEffect(() => {
    latestSaved.current = saved
  }, [saved])

  async function change(next: T, anchor = document.activeElement) {
    if (locked.current) return
    locked.current = true
    setState({ status: 'pending', next })
    let keepLocked = false

    try {
      await save(next)
    } catch (error) {
      // ApiError also covers local refusals (status 0) before a write is sent.
      if (!(error instanceof ApiError)) {
        setState({ status: 'checking', next })
        try {
          await reload()
        } catch {
          keepLocked = true
          setState({ status: 'unknown' })
          return
        }
        setState({ status: 'idle' })
        notify('error', i18n.t('saveNotice.reloaded'), anchor)
        return
      }
      if (handleRejection?.(error, next)) {
        setState({ status: 'idle' })
        return
      }
      setState({ status: 'failed' })
      notify(
        'error',
        i18n.t('saveNotice.rejected', {
          error: errorMessage(error),
          kept: keptText(latestSaved.current),
        }),
        anchor,
      )
      return
    } finally {
      locked.current = keepLocked
    }

    setState({ status: 'idle' })
    notify('ok', successText(next), anchor)
  }

  const pending = state.status === 'pending' || state.status === 'checking'
  return {
    value: 'next' in state ? state.next : saved,
    pending,
    blocked: pending || state.status === 'unknown',
    checking: state.status === 'checking',
    unknown: state.status === 'unknown',
    failed: state.status === 'failed',
    change,
  }
}
