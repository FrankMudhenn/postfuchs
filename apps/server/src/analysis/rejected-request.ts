import type { AnalysisErrorCode } from './errors.js'

// Parts of the request that PostFuchs builds itself, the same for every
// letter and unrelated to its length or content: Anthropic names them in its
// messages ("output_config.format.schema: …", "Schema is too complex for
// compilation."), OpenAI in its `param` field ("text.format.schema"). Words
// that also describe a too long letter (max_tokens, context) are left out on
// purpose.
const requestFormat =
  /\b(?:output_config|output_format|response_format|json_schema|schema|fallbacks?|anthropic-beta|betas?|effort)\b|\btext\.format\b/iu

// Parts that carry the letter itself: a rejection there is about this letter.
const letterPart =
  /\b(?:document|pdf|files?|input_file|file_data|base64|source\.data|pages?|image)\b/iu

// OpenAI names the rejected parameter in a field of its own. These are
// parameters PostFuchs sets the same way for every letter.
const formatParameter =
  /^(?:text\.format|reasoning|store|max_output_tokens|instructions)(?:\.|$)/u
const letterParameter = /^input(?:\.|\[|$)/u

/**
 * Sorts a request the provider rejected as invalid (HTTP 400 or 422) into
 * a fixed kind. The provider's own text is only read here, in memory: it is
 * never stored, logged or shown, because nothing guarantees it cannot quote
 * a part of the request. Its wording may change; anything unrecognised stays
 * a plain bad request, as before.
 */
export function rejectedRequestCode(
  text: string | null | undefined,
  parameter?: string | null,
): AnalysisErrorCode {
  if (parameter && letterParameter.test(parameter)) return 'bad_request'
  if (parameter && formatParameter.test(parameter)) return 'request_format'
  if (!text || letterPart.test(text)) return 'bad_request'
  return requestFormat.test(text) ? 'request_format' : 'bad_request'
}
