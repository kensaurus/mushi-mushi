/**
 * FILE: apps/admin/src/lib/claudeModels.ts
 * PURPOSE: The words around every Claude model picker: what each line of models
 *          is for, what each LLM job uses by default (the server's fallback
 *          when nothing is set), and which line we recommend for that job,
 *          with the reason and its sources. The models themselves, and their
 *          prices, come from the server (GET /v1/admin/byok/anthropic/models:
 *          `catalog` from the model registry and the price list, `models` from
 *          the app's own key), so a new release appears in the pickers, and
 *          becomes the recommendation when it costs no more, with no edit here
 *          (ADR 0039, amendment 2026-12-23).
 *
 *          Facts read 2026-10-22 from
 *          https://platform.claude.com/docs/en/models/overview and
 *          https://platform.claude.com/docs/en/about-claude/models/choosing-a-model.
 */

import { modelName } from './displayName'

/** Anthropic's positioning of each line, shortened. A line without words is listed only when the app's own key has it. */
const LINE_WORDS: Record<string, string> = {
  fable: 'most capable; demanding reasoning, long agent runs',
  opus: 'agentic coding and knowledge work',
  sonnet: 'speed and intelligence',
  haiku: 'fastest, cheapest; classification and routing',
}
const LINE_ORDER = Object.keys(LINE_WORDS)

/** One model of the server's catalogue (_shared/claude-catalog.ts), newest first within its line. @internal Exported for tests only. */
export interface CatalogModel {
  id: string
  line: string
  /** The newest release of its line. */
  current: boolean
  /** USD per million tokens; null when the price list does not have it. */
  price: { input: number; output: number } | null
  /** Earlier releases it can stand in for: same line, no dearer, no smaller context. */
  follows: string[]
}

/** The LLM jobs a project can pick a Claude model for. */
export type ModelRole = 'quick_check' | 'diagnosis' | 'judge' | 'fix' | 'pr_review'

interface ModelSource {
  label: string
  href: string
  /** Date the source was read. */
  checked: string
}

export interface ModelRecommendation {
  id: string
  why: string
  sources: readonly ModelSource[]
}

const MODELS_OVERVIEW: ModelSource = {
  label: 'Anthropic: Models overview',
  href: 'https://platform.claude.com/docs/en/models/overview',
  checked: '2026-10-22',
}
const CHOOSING_A_MODEL: ModelSource = {
  label: 'Anthropic: Choosing a model',
  href: 'https://platform.claude.com/docs/en/about-claude/models/choosing-a-model',
  checked: '2026-10-22',
}

/**
 * What the server uses when the project sets nothing (`_shared/models.ts`
 * and `resolveClaudeModel`). "Reset to default" writes this.
 */
export const ROLE_DEFAULTS: Record<ModelRole, string> = {
  quick_check: 'claude-haiku-4-5',
  diagnosis: 'claude-sonnet-5-5',
  judge: 'claude-sonnet-5-5',
  fix: 'claude-sonnet-5-5',
  pr_review: 'claude-opus-5-5',
}

/**
 * The line we recommend per job, named by the release the reason was written
 * for. `recommendedModel` moves it to the newest release that stands in for it.
 * @internal Exported for tests only.
 */
export const ROLE_RECOMMENDED: Record<ModelRole, ModelRecommendation> = {
  quick_check: {
    id: 'claude-haiku-5-5',
    why: 'The quick check sorts every report, so it is high-volume classification: what Anthropic positions Haiku for.',
    sources: [MODELS_OVERVIEW, CHOOSING_A_MODEL],
  },
  diagnosis: {
    id: 'claude-opus-5-5',
    why: 'The diagnosis reads code and logs to find a root cause, which is the agentic coding and knowledge work Opus is built for. Anthropic suggests starting most workloads on Opus. It costs more than Sonnet, once per report that reaches diagnosis.',
    sources: [MODELS_OVERVIEW, CHOOSING_A_MODEL],
  },
  judge: {
    id: 'claude-sonnet-5-5',
    why: 'Review should not run on the model it checks: a model scores text it finds more probable higher (self-preference). With diagnosis on Opus, Sonnet checks it from outside at a lower price.',
    sources: [
      { label: 'Adaline: LLM-as-a-judge reliability and bias (2026-04-08)', href: 'https://www.adaline.ai/blog/llm-as-a-judge-reliability-bias', checked: '2026-10-22' },
      { label: 'Future AGI: Evaluating LLM judge bias mitigation (2026)', href: 'https://futureagi.com/blog/evaluating-llm-judge-bias-mitigation-2026/', checked: '2026-10-22' },
    ],
  },
  fix: {
    id: 'claude-opus-5-5',
    why: 'Writing a fix is agentic coding, the job Anthropic recommends Opus for. A fix that fails review costs a second run, so the stronger model is usually cheaper per merged fix.',
    sources: [CHOOSING_A_MODEL],
  },
  pr_review: {
    id: 'claude-opus-5-5',
    why: 'The review grades another model\'s code before it can merge. Opus is the default; move to Fable only if reviews miss problems that a stronger reviewer would catch, as Anthropic advises for work Opus still falls short on.',
    sources: [CHOOSING_A_MODEL],
  },
}

/** "Claude Opus 5.5", "Claude Haiku 4.5 (20251001)"; an id that is not Claude's stays as it is. */
export function modelLabel(id: string): string {
  if (!id.startsWith('claude-')) return id
  const [, base, date] = /^(.+?)(?:-(\d{8}))?$/.exec(id)!
  return date ? `${modelName(base)} (${date})` : modelName(base)
}

/** @internal Exported for tests only. */
export interface LiveModel {
  id: string
  displayName: string | null
  createdAt: string | null
  line: string | null
}

/** GET /v1/admin/byok/anthropic/models. `catalog` is absent from a server older than this console. */
export interface ClaudeModelLists {
  source: 'live' | 'none' | 'error'
  models: LiveModel[]
  catalog?: CatalogModel[]
  message?: string
}

export interface ModelOption {
  id: string
  label: string
  group: 'current' | 'older' | 'saved'
}

/** Until the server answers: the defaults and recommendations, with no price. */
function catalogOf(lists: ClaudeModelLists | null | undefined): readonly CatalogModel[] {
  if (lists?.catalog?.length) return lists.catalog
  const ids = new Set([...Object.values(ROLE_RECOMMENDED).map((r) => r.id), ...Object.values(ROLE_DEFAULTS)])
  return [...ids].map((id) => ({ id, line: id.split('-')[1], current: true, price: null, follows: [] }))
}

/** The recommendation for a job: the newest release that stands in for it and that the app's key can use. */
export function recommendedModel(role: ModelRole, lists: ClaudeModelLists | null | undefined): ModelRecommendation {
  const rec = ROLE_RECOMMENDED[role]
  const usable = new Set(lists?.models.map((m) => m.id))
  const next = catalogOf(lists).find((m) => m.follows.includes(rec.id) && (usable.size === 0 || usable.has(m.id)))
  return next ? { ...rec, id: next.id } : rec
}

const dollars = (n: number) => `$${Number(n.toFixed(3))}`

/** "Claude Opus 5.5 — agentic coding and knowledge work ($4 / $20)"; no price when the price list has none. */
function optionLabel(m: CatalogModel): string {
  const words = m.current ? LINE_WORDS[m.line] : null
  const price = m.price ? ` (${dollars(m.price.input)} / ${dollars(m.price.output)})` : ''
  return `${modelLabel(m.id)}${words ? ` — ${words}` : ''}${price}`
}

/**
 * Picker rows: the server's catalogue plus any model the app's key has that the
 * catalogue does not (one newer than the catalogue's current models lands under
 * "current", another under "older"). A saved value that is in neither comes
 * first as "saved", so the picker never shows a model the project is not using.
 */
export function modelOptions(lists: ClaudeModelLists | null | undefined, saved: string | null | undefined): ModelOption[] {
  const catalog = catalogOf(lists)
  const live = lists?.models ?? []
  const byId = new Map(catalog.map((m) => [m.id, m]))
  const liveIds = new Set(live.map((l) => l.id))
  const rows: Array<ModelOption & { line: string }> = []
  const currentCreatedFloor = live
    .filter((l) => byId.get(l.id)?.current)
    .map((l) => l.createdAt ?? '')
    .sort()[0]
  for (const l of live) {
    if (byId.has(l.id)) continue
    const isNew = currentCreatedFloor ? (l.createdAt ?? '') > currentCreatedFloor : false
    rows.push({ id: l.id, label: `${l.displayName ?? l.id}${isNew ? ' — new' : ''}`, group: isNew ? 'current' : 'older', line: l.line ?? '' })
  }
  for (const m of catalog) {
    // With a live list, an older model the key does not list is left out, and so is a line we have
    // no words for (some need the vendor's approval); the saved one always stays, under its own name.
    const offered = liveIds.has(m.id) || (LINE_WORDS[m.line] !== undefined && (m.current || live.length === 0))
    if (offered || m.id === saved) rows.push({ id: m.id, label: optionLabel(m), group: m.current ? 'current' : 'older', line: m.line })
  }
  if (saved && !rows.some((r) => r.id === saved)) rows.push({ id: saved, label: `${saved} (saved)`, group: 'saved', line: '' })
  const group = { saved: 0, current: 1, older: 2 }
  const place = (line: string) => (LINE_ORDER.includes(line) ? LINE_ORDER.indexOf(line) : LINE_ORDER.length)
  return rows
    .sort((a, b) => group[a.group] - group[b.group] || place(a.line) - place(b.line))
    .map(({ id, label, group: g }) => ({ id, label, group: g }))
}

/**
 * The model the server actually runs for a stored id, the way
 * `_shared/claude-request.ts` resolveClaudeModel maps it: empty, Claude 3.x
 * and Sonnet/Opus 4.0–4.5 (column defaults such as `claude-opus-4-1`) fall
 * back to the job's default; a dated Haiku 4.5 snapshot is the
 * `claude-haiku-4-5` alias. Anything else is shown as stored.
 */
export function effectiveModelId(stored: string | null | undefined, role: ModelRole): string {
  const id = (stored ?? '').trim()
  if (!id) return ROLE_DEFAULTS[role]
  if (/^claude-haiku-4-5-\d{8}$/.test(id)) return 'claude-haiku-4-5'
  if (/^claude-3/.test(id)) return ROLE_DEFAULTS[role]
  if (/^claude-(sonnet|opus)-4(-[0-5])?(-\d{8})?$/.test(id)) return ROLE_DEFAULTS[role]
  return id
}
