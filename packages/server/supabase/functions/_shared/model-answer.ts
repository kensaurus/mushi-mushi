/**
 * FILE: packages/server/supabase/functions/_shared/model-answer.ts
 * PURPOSE: What a log line says about an AI answer that did not fit: how long it was, which fields
 *          are wrong and by which rule. Never the answer: it can repeat what a person wrote, and
 *          the errors of the AI SDK carry it, the prompt and the vendor's whole reply along.
 */

export interface AnswerFault {
  /** Characters of the answer; null when the error does not carry it. */
  answerLength: number | null
  /** "severity:invalid_enum_value": the field and the rule. At most 10. */
  faults: string[]
}

export function answerFault(err: unknown): AnswerFault {
  const e = (err ?? {}) as { text?: unknown; cause?: unknown }
  const issues = (e.cause as { issues?: unknown } | null | undefined)?.issues ?? (e.cause as { cause?: { issues?: unknown } } | null | undefined)?.cause?.issues
  return {
    answerLength: typeof e.text === 'string' ? e.text.length : null,
    faults: (Array.isArray(issues) ? issues.slice(0, 10) : []).map((issue: { path?: unknown; code?: unknown }) => {
      const path = (Array.isArray(issue?.path) ? issue.path : []).map(fieldName).join('.')
      return `${path || '<root>'}:${fieldName(issue?.code)}`
    }),
  }
}

/** A name of ours stays; a key the model made up can be any text. */
function fieldName(part: unknown): string {
  return /^\w{1,40}$/.test(String(part)) ? String(part) : '?'
}

/** The own fields of an error that may be logged. An error of the AI SDK keeps its status, not its texts. */
export function loggableFields(err: Error): Record<string, unknown> {
  if (err.name === 'ZodError') return { faults: answerFault({ cause: err }).faults }
  if (!err.name.startsWith('AI_')) return { ...err }
  const { statusCode, isRetryable, finishReason } = err as Error & Record<string, unknown>
  const { answerLength, faults } = answerFault(err)
  return Object.fromEntries(Object.entries({ statusCode, isRetryable, finishReason, answerLength, faults: faults.length ? faults : undefined }).filter(([, v]) => v !== undefined && v !== null))
}

/** Why a provider refused a call: the body of a 4xx or 5xx. The body of a 200 is the answer itself, so never that one. */
export function refusalText(err: unknown): string | undefined {
  const { statusCode, responseBody } = (err ?? {}) as { statusCode?: unknown; responseBody?: unknown }
  return typeof statusCode === 'number' && statusCode >= 400 && typeof responseBody === 'string' ? responseBody.slice(0, 300) : undefined
}
