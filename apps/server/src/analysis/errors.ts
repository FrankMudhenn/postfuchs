/** Reading the letter's PDF failed, before anything was sent. */
export const fileErrorCodes = [
  'file_too_large',
  'file_invalid',
  'file_missing',
  'file_path_rejected',
  'file_protected',
  'file_integrity',
] as const
export type FileErrorCode = (typeof fileErrorCodes)[number]

/** Every reason a letter's analysis can fail with. */
export const analysisErrorCodes = [
  ...fileErrorCodes,
  'refusal',
  'apply_failed',
  'preflight_failed',
  'request_interrupted',
  'receipt_unknown',
  'response_failed',
  'aborted',
  'max_tokens',
  'invalid_output',
  'timeout',
  'network',
  'unreachable',
  'overloaded',
  'rate_limit',
  'auth',
  'billing',
  'bad_request',
  'request_format',
  'server_error',
  'model_unavailable',
  'unknown',
] as const
export type AnalysisErrorCode = (typeof analysisErrorCodes)[number]

/**
 * The analysis cannot work with the letter's PDF: there is no searchable
 * copy (signed or rights-protected original) or it is too large. Such a
 * letter can be filed without an analysis (#49).
 */
export const unanalyzableErrors = [
  'file_protected',
  'file_too_large',
] as const satisfies readonly FileErrorCode[]
