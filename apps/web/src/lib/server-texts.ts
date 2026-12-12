import {
  analysisMaxPdfBytes,
  apiErrorKinds,
  apiErrorParamsSchema,
  type AnalysisErrorDetails,
} from '@postfuchs/shared'
import i18n from 'i18next'

const kinds: readonly string[] = apiErrorKinds

function field(body: object, name: string): string | undefined {
  const value: unknown = (body as Record<string, unknown>)[name]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * The text for an error answer of the server, in the user's language (#133).
 * The server names each text with a code: `messageCode` where `code` is one
 * the app acts on (e.g. 'seen-changed'), otherwise `code` itself. A text code
 * this page does not know (a server newer than the page, a proxy) and an
 * answer without a text code (a server before #133, which sent an action
 * code alone) fall back to the answer's own `message`: an exact sentence in
 * another language helps more than a general one. A text code this page
 * knows always gets its translation. Undefined only for an answer without
 * a known text code and without a message.
 */
export function serverErrorText(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const code = field(body, 'code')
  const textCode =
    field(body, 'messageCode') ??
    (code !== undefined && !kinds.includes(code) ? code : undefined)
  if (textCode === undefined) return field(body, 'message')
  const message = field(body, 'message')
  const params = apiErrorParamsSchema.safeParse(
    (body as Record<string, unknown>).params ?? {},
  )
  const key = `errors:${textCode}`
  if (params.success && i18n.exists(key)) {
    // Values go in `replace` only, so none of them is read as an option.
    const text = i18n.t(key as never, { replace: params.data })
    // A value the text needs is missing: the server's own sentence is whole.
    if (!/\{\{/u.test(text)) return text
  }
  return message ?? i18n.t('api.requestFailed')
}

export function processingErrorText(detail: {
  processingError: string | null
  processingErrorCode?: string | null
}): string | null {
  const { processingError, processingErrorCode } = detail
  const key = `errors:${processingErrorCode}`
  return processingErrorCode && i18n.exists(key)
    ? i18n.t(key as never)
    : processingError
}

export function analysisErrorText(
  details: AnalysisErrorDetails | null | undefined,
  fallback: string | null,
): string | null {
  if (!details) return fallback
  const manual = `analysisErrors:message.${details.code}.text`
  if (!i18n.exists(manual)) return fallback
  const automatic = `${manual}_automatic`
  const key = details.automatic && i18n.exists(automatic) ? automatic : manual
  return i18n.t(key as never, {
    replace: {
      earlier: details.sentBefore ? i18n.t('analysisErrors:earlier') : '',
      maxMb: analysisMaxPdfBytes / (1024 * 1024),
    },
  })
}

export function keyCheckText(check: {
  result?: string | null
  message: string
  model?: string
}): string {
  const { result, message, model } = check
  // Without a model name the sentence would name none: the server's stands.
  if ((result === 'ok' || result === 'model_missing') && !model) return message
  const key = `settings:keyCheck.${result}`
  return i18n.exists(key)
    ? i18n.t(key as never, { replace: { model } })
    : message
}
