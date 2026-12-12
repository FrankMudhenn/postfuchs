import { inputIssueCode } from '@postfuchs/shared'
import i18n from 'i18next'

/**
 * The text for a failed input check of a shared schema, in the user's
 * language (#133). The schemas carry the German text; its code from
 * `inputIssueMessages` picks the translation. A text without a code is
 * shown as it is, and no issue at all gives the fallback.
 */
export function inputIssueText(
  issue: { message: string } | undefined,
  fallback: string,
): string {
  if (!issue) return fallback
  const code = inputIssueCode(issue.message)
  return code ? i18n.t(`errors:${code}`) : issue.message
}
