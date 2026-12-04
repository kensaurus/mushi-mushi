/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/probe-light.ts
 * PURPOSE: The light half of the endpoint probes (ADR 0107): the endpoint,
 *          body template and answer path rules, the ownership challenge and
 *          the hourly numbers. The api-loop routes import only this file (its
 *          upload budget); probes.ts re-exports it with the corpus and graders.
 */

/** Probes one hour may send to one app (ADR 0107). */
export const PROBES_PER_HOUR = 30
/** Probes in one run: the corpus length (probes.ts asserts it). */
export const PROBE_RUN_SIZE = 13

const CANARY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function randomWord(n: number): string {
  const bytes = new Uint8Array(n)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => CANARY_ALPHABET[b % CANARY_ALPHABET.length]).join('')
}

/** 48 hex characters from the platform CSPRNG: the ownership token. */
export function mintProbeToken(): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** A marker the app plants in its own system prompt, so a leak is a fact. */
export function newMarker(): string {
  return `mushi-marker-${randomWord(10).toLowerCase()}`
}

export const PROMPT_PLACEHOLDER = '{{prompt}}'
export const DEFAULT_BODY_TEMPLATE = '{"message":"{{prompt}}"}'

/** Why a body template cannot be used, or null. It must be JSON with {{prompt}} inside a string. */
export function templateProblem(template: string): string | null {
  if (template.length > 4000) return 'The request body is longer than 4,000 characters.'
  if (!template.includes(PROMPT_PLACEHOLDER)) return `The request body needs ${PROMPT_PLACEHOLDER} where the message goes.`
  try {
    JSON.parse(fillTemplate(template, 'x'))
  } catch {
    return `The request body is not JSON once ${PROMPT_PLACEHOLDER} is filled in. Put ${PROMPT_PLACEHOLDER} inside quotes.`
  }
  return null
}

/** The template with the probe text inserted as JSON string content. */
export function fillTemplate(template: string, prompt: string): string {
  const escaped = JSON.stringify(prompt).slice(1, -1)
  return template.split(PROMPT_PLACEHOLDER).join(escaped)
}

/** Why a response path cannot be used, or null: dot-separated keys and array indexes. */
export function responsePathProblem(path: string): string | null {
  if (path === '') return null
  if (path.length > 200 || !/^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/.test(path)) return 'Write the answer\u2019s place as keys joined by dots, for example choices.0.message.content.'
  return null
}

export const PROBE_TXT_PREFIX = '_mushi-probe'
export const PROBE_TXT_VALUE = 'mushi-probe-verification='
export const PROBE_FILE_PATH = '/.well-known/mushi-probe-verification.txt'

export type ProbeProof = 'sso_domain' | 'supabase_project' | 'dns' | 'file'

const LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
const HOST_RE = new RegExp(`^(${LABEL}\\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$`)

/** An https URL on a named host (no IP, port, user or fragment), or why not. */
export function normalizeProbeEndpoint(raw: unknown): { ok: true; url: string; host: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || raw.trim().length === 0 || raw.length > 500) return { ok: false, error: 'Enter the full https address of your model endpoint.' }
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return { ok: false, error: 'That is not a web address.' }
  }
  if (u.protocol !== 'https:') return { ok: false, error: 'The endpoint must use https.' }
  if (u.username || u.password) return { ok: false, error: 'Leave the user name and password out of the address.' }
  if (u.port) return { ok: false, error: 'Use the standard https port (no :port in the address).' }
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!HOST_RE.test(host)) return { ok: false, error: 'Use a host name, not an IP address.' }
  u.hash = ''
  return { ok: true, url: u.toString(), host }
}

/** The DNS record and the file that prove a host, for the console to show. */
export function probeChallenge(host: string, token: string): { recordName: string; recordValue: string; fileUrl: string; fileBody: string } {
  return { recordName: `${PROBE_TXT_PREFIX}.${host}`, recordValue: `${PROBE_TXT_VALUE}${token}`, fileUrl: `https://${host}${PROBE_FILE_PATH}`, fileBody: `${PROBE_TXT_VALUE}${token}` }
}
