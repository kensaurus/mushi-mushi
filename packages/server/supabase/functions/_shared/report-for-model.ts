/**
 * FILE: report-for-model.ts
 * PURPOSE: The one door between a stored report and a model prompt.
 *
 * Every code path that puts report-derived text into a model call (Claude,
 * OpenAI, OpenRouter, embeddings, or a coding agent's task body) passes the
 * row through `reportForModel` first, and free text through `textForModel`.
 * The prompt builders then fence the result (untrusted-fence.ts): scrub first,
 * then fence. The guard test (src/__tests__/report-for-model-guard.test.ts)
 * lists every file that reads report data and calls a model, and fails when
 * one does not import this file.
 *
 * Ingest already scrubs description, user_intent, console messages and
 * network URLs (api/helpers.ts). This pass also covers rows stored before
 * that, rows written by other ingest paths, model output that quotes the
 * report (summary, stage 1 / stage 2), and the fields ingest leaves alone:
 * stacks, breadcrumbs, environment, custom metadata, the selected element and
 * the voice transcript.
 *
 * Two profiles:
 *   - prose (what a person wrote, or a model wrote about it): scrubPii, so
 *     emails, phones, card and ID numbers, IPs, keys and tokens go;
 *   - code (stacks, paths, selectors, user agents): scrubCode, so emails,
 *     keys and tokens go and line numbers, timestamps and versions stay.
 * Values under person-shaped keys (name, email, phone, address …) in
 * structured fields are replaced whole. Names inside free text are NOT
 * detected; the privacy page says so.
 *
 * Never throws, never mutates its input. No Deno or network imports.
 */
import { scrubCode, scrubPii } from './pii-scrubber.ts'

/** Keys whose values identify a person, in metadata, environment and element data. */
const PERSON_KEY_RE =
  /^(?:(?:first|last|full|given|family|middle|display|user|customer|contact|legal|real|nick)[_-]?)?name$|e-?mail|phone|^mobile$|^tel(?:ephone)?$|address|street|postcode|postal|zip(?:code)?$|birth|^dob$|ssn|passport|national[_-]?id|tax[_-]?id/i

const REDACTED = '[REDACTED]'
const MAX_DEPTH = 8

type Scrub = (text: string) => string

/** Prose profile. */
export const textForModel: Scrub = (text) => (typeof text === 'string' ? scrubPii(text) : text)
/** Code profile. */
export const codeForModel: Scrub = (text) => (typeof text === 'string' ? scrubCode(text) : text)

function urlForModel(raw: string): string {
  try {
    const u = new URL(raw)
    u.searchParams.forEach((_v, k) => u.searchParams.set(k, scrubPii(u.searchParams.get(k) ?? '')))
    if (u.username || u.password) {
      u.username = ''
      u.password = ''
    }
    u.hash = u.hash ? scrubPii(u.hash) : ''
    return scrubCode(u.toString())
  } catch {
    return scrubCode(raw)
  }
}

/** Walk any JSON value: strings through `scrub`, person-shaped keys replaced when `byKey`. */
function deep(value: unknown, scrub: Scrub, byKey: boolean, depth = 0): unknown {
  if (typeof value === 'string') return scrub(value)
  if (value === null || typeof value !== 'object' || depth >= MAX_DEPTH) return value
  if (Array.isArray(value)) return value.map((v) => deep(v, scrub, byKey, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (byKey && PERSON_KEY_RE.test(k) && v !== null && v !== undefined && typeof v !== 'boolean') {
      out[k] = REDACTED
    } else if (typeof v === 'string' && /^(?:url|href|page_url|pageUrl|referrer|src)$/.test(k)) {
      out[k] = urlForModel(v)
    } else {
      out[k] = deep(v, scrub, byKey, depth + 1)
    }
  }
  return out
}

/** Free-text keys inside log, breadcrumb and element objects. */
const PROSE_KEY_RE = /^(?:message|msg|text|textContent|innerText|label|title|value|placeholder|ariaLabel|aria-label|alt)$/

function logEntry(entry: unknown): unknown {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return deep(entry, codeForModel, true)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(entry as Record<string, unknown>)) {
    if (typeof v === 'string' && PROSE_KEY_RE.test(k)) out[k] = textForModel(v)
    else if (typeof v === 'string' && /^(?:url|href)$/.test(k)) out[k] = urlForModel(v)
    else if (/^(?:requestHeaders|responseHeaders|headers)$/.test(k) && v && typeof v === 'object') {
      const h: Record<string, unknown> = {}
      for (const [hk, hv] of Object.entries(v as Record<string, unknown>)) {
        h[hk] = /^(?:authorization|cookie|set-cookie|x-api-key|proxy-authorization)$/i.test(hk)
          ? REDACTED
          : deep(hv, codeForModel, false)
      }
      out[k] = h
    } else out[k] = deep(v, codeForModel, true)
  }
  return out
}

/** Report columns that hold prose (a person's words, or a model's words about them). */
const PROSE_COLUMNS = [
  'description', 'user_intent', 'summary', 'title', 'voice_transcript', 'transcript',
  'proactive_trigger', 'reproduction_steps', 'stage1_classification', 'stage2_analysis',
  'root_cause', 'suggested_fix', 'comment', 'body',
  'judge_reasoning', 'suggested_correction', 'disagreement_reason', 'reasoning', 'extracted_symptoms',
] as const

/** Columns that hold error text: code profile, so stack frames survive. */
const CODE_COLUMNS = ['error', 'error_message', 'stack', 'processing_error'] as const

/** Report columns that are lists of log-like entries. */
const LOG_COLUMNS = ['console_logs', 'network_logs', 'breadcrumbs', 'repro_timeline'] as const

/** Structured columns that may carry who the user is. */
const KEYED_COLUMNS = ['environment', 'custom_metadata', 'selected_element', 'metadata', 'tags'] as const

/**
 * A copy of a report row (or any row with report-shaped columns) that is safe
 * to put in a model prompt. Columns it does not know (ids, enums, numbers,
 * dates) pass through unchanged. Nested `reports` embeds are handled too.
 */
export function reportForModel<T>(report: T): T {
  if (report === null || typeof report !== 'object' || Array.isArray(report)) return report
  try {
    const r = { ...(report as Record<string, unknown>) }
    for (const col of PROSE_COLUMNS) if (col in r) r[col] = deep(r[col], textForModel, false)
    for (const col of LOG_COLUMNS) {
      if (Array.isArray(r[col])) r[col] = (r[col] as unknown[]).map(logEntry)
      else if (col in r) r[col] = deep(r[col], codeForModel, true)
    }
    for (const col of KEYED_COLUMNS) if (col in r) r[col] = deep(r[col], codeForModel, true)
    for (const col of CODE_COLUMNS) if (col in r) r[col] = deep(r[col], codeForModel, false)
    if (typeof r.url === 'string') r.url = urlForModel(r.url)
    if (r.reports && typeof r.reports === 'object') {
      r.reports = Array.isArray(r.reports) ? r.reports.map((x) => reportForModel(x)) : reportForModel(r.reports)
    }
    return r as T
  } catch {
    // A row we cannot walk never reaches a prompt as is: keep only its id.
    const id = (report as Record<string, unknown>).id
    return (id === undefined ? {} : { id }) as T
  }
}

/** reportForModel over a list. */
export function reportsForModel<T>(reports: readonly T[] | null | undefined): T[] {
  return (reports ?? []).map((r) => reportForModel(r))
}
