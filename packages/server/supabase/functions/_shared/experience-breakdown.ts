/**
 * FILE: packages/server/supabase/functions/_shared/experience-breakdown.ts
 * PURPOSE: The Experience Breakdown Taxonomy (ADR 0131, docs/experience/breakdowns.md) as code:
 *          the 13 codes plus `none`, their families and plain labels, the reporter's optional
 *          "what happened?" choices, rule-based codes for Signals, the severity hint, and the
 *          one normaliser every writer of `reports.experience` goes through.
 *
 *          Codes are for code, prompts and tools. People see `EB_LABEL` (ADR 0084, 0118).
 *          The admin console mirrors the labels in apps/admin/src/lib/experienceBreakdown.ts;
 *          experience-breakdown.test.ts keeps the two in step.
 *
 * WHY: "how the experience broke" had no shared word, only which code threw. Four models from
 * four vendors applied these codes with Fleiss κ 0.82 (docs/experience/validation.md), so they
 * are reliable enough to rank and route on.
 *
 * Pure: no Deno, database or zod imports. vitest and the permission-less Deno CI import it.
 */

export const EB_CODES = [
  'ack', 'wait', 'con',
  'reg', 'dup', 'exp', 'mis',
  'dead', 'void',
  'lang',
  'hab', 'body',
  'other',
  'none',
] as const
export type EbCode = (typeof EB_CODES)[number]

export const EB_FAMILIES = ['T', 'R', 'F', 'W', 'B', 'O', 'N'] as const
export type EbFamily = (typeof EB_FAMILIES)[number]

export const EB_FAMILY: Readonly<Record<EbCode, EbFamily>> = {
  ack: 'T', wait: 'T', con: 'T',
  reg: 'R', dup: 'R', exp: 'R', mis: 'R',
  dead: 'F', void: 'F',
  lang: 'W',
  hab: 'B', body: 'B',
  other: 'O',
  none: 'N',
}

/** What a person reads. Never show the code. */
export const EB_LABEL: Readonly<Record<EbCode, string>> = {
  ack: 'Nothing happened',
  wait: 'Kept waiting',
  con: 'Lost my place',
  reg: 'It went back',
  dup: 'It happened twice',
  exp: 'Not what I expected',
  mis: "Numbers don't agree",
  dead: 'Stuck, no way forward',
  void: 'Empty, no idea why',
  lang: "Doesn't speak my language",
  hab: 'Moved what I knew',
  body: 'Hard to use',
  other: 'Something acted behind my back',
  none: 'No experience impact',
}

export const EB_FAMILY_LABEL: Readonly<Record<EbFamily, string>> = {
  T: 'Time',
  R: 'Reality',
  F: 'Failure',
  W: 'Words',
  B: 'Body and habit',
  O: 'Others',
  N: 'No impact',
}

/** The widget's optional "What happened?" choices (docs/experience/breakdowns.md, plan §9.3). */
export const REPORTER_FEELINGS = [
  'nothing_happened',
  'lost_or_reverted',
  'not_expected',
  'stuck_after_error',
  'dont_know_what_to_do',
  'changed_on_its_own',
  'numbers_dont_add_up',
] as const
export type ReporterFeeling = (typeof REPORTER_FEELINGS)[number]

/** The codes each choice points to; strong evidence for stage 2, never a classification on its own. */
export const FEELING_CODES: Readonly<Record<ReporterFeeling, readonly EbCode[]>> = {
  nothing_happened: ['ack', 'wait'],
  lost_or_reverted: ['con', 'reg', 'dup'],
  not_expected: ['exp'],
  stuck_after_error: ['dead'],
  dont_know_what_to_do: ['void', 'lang', 'hab'],
  changed_on_its_own: ['other'],
  numbers_dont_add_up: ['mis'],
}

export const JOURNEY_STAGES = ['intend', 'act', 'await', 'verify', 'recover', 'return'] as const
export type JourneyStage = (typeof JOURNEY_STAGES)[number]
export const TRACE_LAYERS = ['fe', 'api', 'be', 'db', 'infra'] as const
export type TraceLayer = (typeof TRACE_LAYERS)[number]
export const HARMS = ['money', 'data', 'time', 'trust', 'privacy', 'access'] as const
export type Harm = (typeof HARMS)[number]
export const RELATIONS = ['embodiment', 'hermeneutic', 'alterity', 'background'] as const
export type Relation = (typeof RELATIONS)[number]
export const TEST_RESULTS = ['supports', 'refutes', 'inconclusive'] as const
export type TestResult = (typeof TEST_RESULTS)[number]
/** Who set the breakdown: the stage 2 model, a Signals rule, the reporter's choice, or a person. */
export const EB_SOURCES = ['stage2', 'signal_rule', 'reporter', 'person'] as const
export type EbSource = (typeof EB_SOURCES)[number]

export const EXPERIENCE_VERSION = 'ebt-v1'

export interface LayerHypothesis {
  layer: TraceLayer
  hypothesis: string
  evidence: string[]
  /** What we would see if the hypothesis is right. */
  predicts: string | null
  /** The check that would prove it wrong. */
  test: string | null
  test_result: TestResult | null
  confidence: number
}

// ---- Honest confidence envelope (ADR 0133, docs/experience/confidence.md) --------------------
// How likely, how much evidence and what to do are kept apart. The logic lives in assessment.ts;
// the stored shape and its normalising live here, beside the rest of `reports.experience`.

/** Kinds of sign (Peirce): a person's words, a picture, a trace that shows a failure. */
export const SIGN_KINDS = ['symbol', 'icon', 'index'] as const
export type SignKind = (typeof SIGN_KINDS)[number]
/** E0 guess · E1 one sign · E2 two kinds agree · E3 reproduced · E4 confirmed live. */
export const EVIDENCE_LEVELS = ['E0', 'E1', 'E2', 'E3', 'E4'] as const
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number]
/** known: a person said so. likely: Signals. predicted: a check or a contract says it will happen. */
const ASSESSMENT_STATUSES = ['known', 'likely', 'predicted'] as const
export type AssessmentStatus = (typeof ASSESSMENT_STATUSES)[number]
/** Where `p_raw` came from. */
const P_METHODS = ['self_report', 'sys1', 'vote', 'rule'] as const
export type PMethod = (typeof P_METHODS)[number]
const RELABEL_BY = ['person', 'stage2', 'sys1'] as const
type RelabelBy = (typeof RELABEL_BY)[number]

/** The evidence a judgement rests on. */
export interface Grade {
  level: EvidenceLevel
  signs: SignKind[]
  /** Two kinds of sign disagreed (the screen said saved, the log says failed): the level is one lower. */
  contradiction?: string
}

/** One change of the breakdown: who, from what, to what, why. Person relabels are calibration labels. */
export interface Relabel {
  from: EbCode | null
  to: EbCode
  by: RelabelBy
  reason: string | null
  at: string
  /** The model's own number for the label a person replaced: what calibration scores. */
  from_p_raw?: number
}

/** At most this many relabels are kept, the newest. */
const RELABELS_MAX = 20
export const RELABEL_REASON_MAX = 200

/** The shape stored in `reports.experience` (jsonb). The envelope fields are optional: older rows have none. */
export interface Experience {
  version: typeof EXPERIENCE_VERSION
  source: EbSource
  intent: string | null
  journey_stage: JourneyStage | null
  reversibility: 0 | 1 | 2 | null
  harmed: Harm[]
  relation: Relation | null
  /** The breakdown's confidence after the caps below. A model's own number: never shown (ADR 0133). */
  confidence: number
  evidence: string[]
  layer_trace: LayerHypothesis[]
  /** The number a model or rule gave, before any cap. Kept to calibrate, never shown. */
  p_raw?: number | null
  p_method?: PMethod | null
  /** A calibrated probability. Null until calibration exists (always null in this release). */
  p?: null
  grade?: Grade
  status?: AssessmentStatus | null
  /** True below E3: nothing has reproduced it yet. */
  provisional?: boolean
  relabels?: Relabel[]
}

const isCode = (v: unknown): v is EbCode => typeof v === 'string' && (EB_CODES as readonly string[]).includes(v)
export const isEbCode = isCode
export const isReporterFeeling = (v: unknown): v is ReporterFeeling =>
  typeof v === 'string' && (REPORTER_FEELINGS as readonly string[]).includes(v)
const pick = <T extends string>(v: unknown, list: readonly T[]): T | null =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : null
const clamp01 = (v: unknown, fallback = 0): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return Math.max(0, Math.min(1, n))
}
const clip = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t.slice(0, max) : null
}
const strings = (v: unknown, maxItems: number, maxLen: number): string[] =>
  Array.isArray(v) ? v.map((x) => clip(x, maxLen)).filter((x): x is string => !!x).slice(0, maxItems) : []

const plainObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** A stored grade, or null when it has no known level. */
function normalizeGrade(v: unknown): Grade | null {
  const o = plainObj(v)
  const level = pick(o.level, EVIDENCE_LEVELS)
  if (!level) return null
  const signs = SIGN_KINDS.filter((k) => Array.isArray(o.signs) && o.signs.includes(k))
  const contradiction = clip(o.contradiction, 200)
  return contradiction ? { level, signs, contradiction } : { level, signs }
}

/** Below E3 a judgement is provisional: nothing has reproduced it yet. */
export const isProvisional = (level: EvidenceLevel): boolean => EVIDENCE_LEVELS.indexOf(level) < 3

/** Stored relabels: unknown entries dropped, the newest RELABELS_MAX kept. */
export function normalizeRelabels(v: unknown): Relabel[] {
  return (Array.isArray(v) ? v : [])
    .map((x): Relabel | null => {
      const o = plainObj(x)
      const to = isCode(o.to) ? o.to : null
      const by = pick(o.by, RELABEL_BY)
      const at = typeof o.at === 'string' && !Number.isNaN(Date.parse(o.at)) ? o.at : null
      if (!to || !by || !at) return null
      const out: Relabel = { from: isCode(o.from) ? o.from : null, to, by, reason: clip(o.reason, RELABEL_REASON_MAX), at }
      if (typeof o.from_p_raw === 'number' && Number.isFinite(o.from_p_raw)) out.from_p_raw = clamp01(o.from_p_raw)
      return out
    })
    .filter((x): x is Relabel => x !== null)
    .slice(-RELABELS_MAX)
}

/**
 * The envelope fields present on a raw breakdown, normalised. A key absent from `raw` stays
 * absent, so a row written before ADR 0133 reads back exactly as it was. `p` is always null:
 * nothing is calibrated yet, whatever a writer sends.
 */
function normalizeEnvelope(r: Record<string, unknown>): Partial<Experience> {
  const out: Partial<Experience> = {}
  if ('p_raw' in r) out.p_raw = typeof r.p_raw === 'number' && Number.isFinite(r.p_raw) ? clamp01(r.p_raw) : null
  if ('p_method' in r) out.p_method = pick(r.p_method, P_METHODS)
  if ('p' in r || 'p_raw' in r) out.p = null
  const grade = normalizeGrade(r.grade)
  if (grade) out.grade = grade
  if ('status' in r) out.status = pick(r.status, ASSESSMENT_STATUSES)
  if (grade) out.provisional = isProvisional(grade.level)
  else if (typeof r.provisional === 'boolean') out.provisional = r.provisional
  if ('relabels' in r) out.relabels = normalizeRelabels(r.relabels)
  return out
}

/** Hypotheses with no prediction or no test are guesses: their confidence is held at 0.3. */
export const UNTESTED_HYPOTHESIS_CAP = 0.3
/** A breakdown with no evidence at all is held at 0.3 too. */
export const NO_EVIDENCE_CAP = 0.3

/**
 * The one normaliser for anything written to `reports.experience`: model output, Signals rules,
 * the reporter's choice. Unknown values become null, text is clipped, the confidence caps above
 * are applied. Returns the codes separately because they live in their own columns.
 */
export function normalizeExperience(raw: unknown, source: EbSource): {
  primary: EbCode | null
  secondary: EbCode | null
  experience: Experience
} {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const primary = isCode(r.primary) ? r.primary : isCode(r.eb_primary) ? r.eb_primary : null
  let secondary = isCode(r.secondary) ? r.secondary : isCode(r.eb_secondary) ? r.eb_secondary : null
  if (secondary === primary) secondary = null
  const trace: LayerHypothesis[] = (Array.isArray(r.layer_trace) ? r.layer_trace : [])
    .slice(0, 6)
    .map((h): LayerHypothesis | null => {
      const o = (h && typeof h === 'object' ? h : {}) as Record<string, unknown>
      const layer = pick(o.layer, TRACE_LAYERS)
      const hypothesis = clip(o.hypothesis, 300)
      if (!layer || !hypothesis) return null
      const predicts = clip(o.predicts, 300)
      const test = clip(o.test, 300)
      const conf = clamp01(o.confidence, 0.5)
      return {
        layer,
        hypothesis,
        evidence: strings(o.evidence, 6, 300),
        predicts,
        test,
        test_result: pick(o.test_result, TEST_RESULTS),
        confidence: predicts && test ? conf : Math.min(conf, UNTESTED_HYPOTHESIS_CAP),
      }
    })
    .filter((h): h is LayerHypothesis => h !== null)
  const evidence = strings(r.evidence ?? r.eb_evidence, 8, 300)
  const rev = r.reversibility
  const reversibility = rev === 0 || rev === 1 || rev === 2 ? rev : null
  const confidence = clamp01(r.confidence ?? r.eb_confidence, 0.5)
  return {
    primary,
    secondary: primary ? secondary : null,
    experience: {
      version: EXPERIENCE_VERSION,
      source,
      intent: clip(r.intent ?? r.eb_intent, 300),
      journey_stage: pick(r.journey_stage, JOURNEY_STAGES),
      reversibility,
      harmed: [...new Set(strings(r.harmed, 6, 20).filter((h): h is Harm => (HARMS as readonly string[]).includes(h)))],
      relation: pick(r.relation ?? r.tech_relation, RELATIONS),
      confidence: evidence.length || trace.some((h) => h.evidence.length) ? confidence : Math.min(confidence, NO_EVIDENCE_CAP),
      evidence,
      layer_trace: trace,
      ...normalizeEnvelope(r),
    },
  }
}

/** For `reg`, `dup` and `wait`, a diagnosis should look below the frontend (breakdowns.md). */
export const NEEDS_DEEP_LAYER: ReadonlySet<EbCode> = new Set(['reg', 'dup', 'wait'])
export function lacksDeepLayer(primary: EbCode | null, trace: readonly LayerHypothesis[]): boolean {
  return !!primary && NEEDS_DEEP_LAYER.has(primary) && !trace.some((h) => h.layer !== 'fe')
}

/**
 * A rule-based code for a Signal, with no model (ADR 0075 §7: Signals are machine guesses).
 * Rage and dead clicks: nothing visibly happened. A slow interaction (INP and friends): waiting.
 * Anything else: no rule, leave it to stage 2 if it is promoted.
 */
export function breakdownForSignal(input: { description?: string | null; title?: string | null; signal_kind?: string | null }): EbCode | null {
  const text = `${input.signal_kind ?? ''} ${input.title ?? ''} ${input.description ?? ''}`.toLowerCase()
  if (/\b(rage|dead)[ _-]?(click|tap)s?\b/.test(text)) return 'ack'
  if (/\b(inp|interaction to next paint|long task|slow (page|interaction|response)|lcp|ttfb)\b/.test(text)) return 'wait'
  if (/\b(cls|layout shift)\b/.test(text)) return 'body'
  return null
}

const SEVERITY_BASE: Readonly<Record<EbCode, number>> = {
  dup: 3, reg: 3,
  mis: 2.5, dead: 2.5, other: 2.5,
  ack: 2, con: 2, exp: 2,
  wait: 1.5, void: 1.5, lang: 1.5, hab: 1.5, body: 1.5,
  none: 0,
}

/** A suggested severity to compare with the stored one, never a replacement (breakdowns.md). */
export function severityHint(code: EbCode, reversibility: 0 | 1 | 2 | null, harmed: readonly Harm[]): 'critical' | 'high' | 'medium' | 'low' {
  const rev = reversibility === 0 ? 0.5 : reversibility === 2 ? 2 : 1
  const harm = harmed.some((h) => h === 'money' || h === 'data' || h === 'privacy') ? 1.5 : 1
  const score = SEVERITY_BASE[code] * rev * harm
  return score >= 6 ? 'critical' : score >= 3 ? 'high' : score >= 1.5 ? 'medium' : 'low'
}
