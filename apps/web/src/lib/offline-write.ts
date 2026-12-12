import { onlineManager } from '@tanstack/react-query'
import i18n from 'i18next'
import { ApiError } from '@/lib/api'

export function offlineWriteMessage() {
  return i18n.t('api.writeOffline')
}

/**
 * Use with `networkMode: 'always'` so an offline request fails immediately
 * and cannot be sent later after the dialog closes.
 */
export function sendWhenOnline<T>(
  send: () => Promise<T>,
  message?: string,
): Promise<T> {
  if (!onlineManager.isOnline())
    return Promise.reject(new ApiError(0, message ?? offlineWriteMessage()))
  return send()
}
