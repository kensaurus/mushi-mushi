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
/**
 * Who set the breakdown: the stage 2 model, a Signals rule, the reporter's choice, a person,
 * Stage 1's quick sort (a provisional first read, at most E1, that stage 2 refines when it runs),
 * or the fixed rule for Mushi Mushi's own check findings (breakdownForCheckFinding).
 */
export const EB_SOURCES = ['stage2', 'signal_rule', 'reporter', 'person', 'stage1', 'check_rule'] as const
export type EbSource = (typeof EB_SOURCES)[number]

/**
 * What a Stage 1 first read was made from (review r3 P0-1, 2026-12-10): the report itself
 * (`body`: live Stage 1, and the backfill from 2026-12-10), or only the stored Stage 1 extract
 * (`extract`: the backfill before that, κ 0.52 against the consensus where the body read is 0.69).
 * Stored as `experience.first_read_input` on first reads only. Rows written before the marker
 * have none: the backfill's own llm_invocations line tells them apart
 * (stage1-breakdown-backfill.ts STAGE1_EXTRACT_BACKFILL_FUNCTION).
 */
export const FIRST_READ_INPUTS = ['body', 'extract'] as const
export type FirstReadInput = (typeof FIRST_READ_INPUTS)[number]

/**
 * The codes that move a bug up Fix first (ADR 0139 §5): `mis` goes first, `reg` and `dup` next
 * when money or data is at risk. The console copy is apps/admin/src/lib/fixFirst.ts.
 */
export const FIX_FIRST_CODES = ['mis', 'reg', 'dup'] as const satisfies readonly EbCode[]

/**
 * Whether Stage 1's first read must go on to Stage 2 whatever its confidence (P1-B.3, owner
 * review 2026-12-09): it names a code that moves the bug up Fix first, and that first read is the
 * breakdown the report carries (none stored yet, or an earlier Stage 1 read). A high Stage 1
 * confidence is about how clear the report was, not about the breakdown, so it cannot skip the
 * check. A breakdown a person, a rule or the reporter set is not a first read: no.
 */
export function firstReadNeedsCheck(
  stage1: unknown,
  report: { eb_primary?: unknown; experience?: unknown },
): boolean {
  const s = stage1 && typeof stage1 === 'object' ? (stage1 as { eb_primary?: unknown; eb_secondary?: unknown; eb_workaround?: unknown }) : {}
  // The code that will be stored: R1 may have replaced a `dead` with its secondary (stage1ExperienceColumns).
  const code = isCode(s.eb_primary)
    ? refuseDeadWithWorkaround(s.eb_primary, isCode(s.eb_secondary) && s.eb_primary !== 'none' ? s.eb_secondary : null, s.eb_workaround).primary
    : null
  if (!(FIX_FIRST_CODES as readonly unknown[]).includes(code)) return false
  if (report.eb_primary == null || report.eb_primary === '') return true
  const exp = report.experience && typeof report.experience === 'object' ? (report.experience as { source?: unknown }) : null
  return exp?.source === 'stage1'
}

export const EXPERIENCE_VERSION = 'ebt-v1'

/**
 * docs/experience/breakdowns.md "Border rules" R1 to R5 in the short words every prompt uses:
 * Stage 1 (STAGE1_EXPERIENCE_BLOCK), Stage 2 (STAGE2_EXPERIENCE_BLOCK) and the grader
 * (judge-prompt.ts BREAKDOWN_ASK). One constant, so the three cannot drift apart (review r4 R4-1,
 * 2026-12-10, lead, on the owner's delegation: the grader had only R1 and R5).
 * experience-border-rules.test.ts checks all three prompts carry it word for word.
 */
export const EB_BORDER_RULES =
  'R1 a workaround: not dead. R2 a false status word: mis. R3 missing in one locale: void, lang. R4 layout blocks progress: dead, body. R5 an error the person can act on: not dead (exp if surprising).'

/**
 * breakdowns.md's plain border lines ("Shown as saved but not actually saved", "Missing translation
 * or raw i18n keys", "Clipped or overflowing text") in one sentence. The grader gets it after
 * EB_BORDER_RULES; the stages' code line already says raw keys are lang.
 */
export const EB_BORDER_PLAIN = 'Shown as saved but not saved: mis, reg; missing translation or raw keys: lang; clipped text: body.'

/**
 * sha256 of breakdowns.md's R1 to R5 bullets (each bullet on one line, LF, trailing spaces
 * trimmed) at the time EB_BORDER_RULES was last checked against them. When the doc's rules change,
 * experience-border-rules.test.ts fails until EB_BORDER_RULES says the same and this is updated.
 * @internal Exported for that test.
 */
export const EB_BORDER_RULES_DOC_SHA256 = '777f039107ef500665a9a94ae1183dff6b4e154064d724add4b959b3ee97a66d'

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
  /**
   * Who set the label that was replaced (stage 2, a Signals rule, Stage 1's first read). On a
   * person's relabel it is what "agreement with people" scores; on stage 2's, how often Stage 1's
   * first read held.
   */
  from_source?: EbSource
}

/** At most this many relabels are kept, the newest. */
const RELABELS_MAX = 20
export const RELABEL_REASON_MAX = 200

/**
 * A first read that a later first read replaced (review r7 S4, 2026-12-11, lead, on the owner's
 * delegation): Stage 1 run again, or the backfill's redo. Before this the old code was simply
 * overwritten: the 2026-12-10 redo changed 43 codes and kept none of them.
 */
export interface FirstReadChange {
  /** The code the replaced first read named. */
  code: EbCode
  /** When it was replaced. */
  at: string
  /** The replaced read's own reason (its evidence clause), or null when it gave none. */
  why: string | null
}

/** At most this many replaced first reads are kept, the newest. */
export const FIRST_READ_HISTORY_MAX = 5

/** Stored first-read history: unknown entries dropped, the newest FIRST_READ_HISTORY_MAX kept. */
export function normalizeFirstReadHistory(v: unknown): FirstReadChange[] {
  return (Array.isArray(v) ? v : [])
    .map((x): FirstReadChange | null => {
      const o = plainObj(x)
      const at = typeof o.at === 'string' && !Number.isNaN(Date.parse(o.at)) ? o.at : null
      if (!isCode(o.code) || !at) return null
      return { code: o.code, at, why: clip(o.why, 200) }
    })
    .filter((x): x is FirstReadChange => x !== null)
    .slice(-FIRST_READ_HISTORY_MAX)
}

/**
 * Border rule R1 as a rule after the model (review r7 S4, 2026-12-11, lead, on the owner's
 * delegation): "if a workaround exists (another action reaches the goal), it is not `dead`".
 * Stage 1 answers `eb_workaround` beside its code; when it says the goal is still reachable,
 * `dead` is refused whatever the model chose. R1 names no replacement, so this takes the read's
 * own next yes (its secondary) when that is a breakdown, else `exp`, the decision order's last
 * resort ("not as expected"). Anything other than a `dead` with `workaround === true` is unchanged.
 */
export function refuseDeadWithWorkaround(
  primary: EbCode,
  secondary: EbCode | null,
  workaround: unknown,
): { primary: EbCode; secondary: EbCode | null; refused: boolean } {
  if (primary !== 'dead' || workaround !== true) return { primary, secondary, refused: false }
  const next = secondary && secondary !== 'dead' && secondary !== 'none' ? secondary : 'exp'
  return { primary: next, secondary: null, refused: true }
}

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
  /** A first read's input (source `stage1` only): the report itself, or only the stored extract. */
  first_read_input?: FirstReadInput
  /** A first read's answer to "can the person still reach the goal another way?" (R1; source `stage1` only). */
  workaround?: boolean
  /** First reads this breakdown's first read replaced, oldest first. Kept when a diagnosis or a person takes over. */
  history?: FirstReadChange[]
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
      const fromSource = pick(o.from_source, EB_SOURCES)
      if (fromSource) out.from_source = fromSource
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
  if ('history' in r) {
    const history = normalizeFirstReadHistory(r.history)
    if (history.length) out.history = history
  }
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
  // Only a first read says what it was read from; any other writer's breakdown never carries it.
  const firstReadInput = source === 'stage1' ? pick(r.first_read_input, FIRST_READ_INPUTS) : null
  const workaround = source === 'stage1' && typeof r.workaround === 'boolean' ? r.workaround : null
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
      ...(firstReadInput ? { first_read_input: firstReadInput } : {}),
      ...(workaround !== null ? { workaround } : {}),
    },
  }
}

/** For `reg`, `dup` and `wait`, a diagnosis should look below the frontend (breakdowns.md). */
export const NEEDS_DEEP_LAYER: ReadonlySet<EbCode> = new Set(['reg', 'dup', 'wait'])
export function lacksDeepLayer(primary: EbCode | null, trace: readonly LayerHypothesis[]): boolean {
  return !!primary && NEEDS_DEEP_LAYER.has(primary) && !trace.some((h) => h.layer !== 'fe')
}

/**
 * The code a code-audit finding's fixed category (ADR 0063, audit-taxonomy.ts, stored as
 * `custom_metadata.category` when work-audit.ts files it) names, by the decision order in
 * breakdowns.md. Null: the category mixes several breakdowns, so no rule; stage 2 decides once
 * a person promotes it. experience-breakdown.test.ts checks every category has an entry here.
 */
export const AUDIT_CATEGORY_CODE: Readonly<Record<string, EbCode | null>> = {
  // A loading state screen readers never hear: an access problem (Q10), the screen shows it.
  'a11y-loading-silent': 'body',
  'offline-state': null,
  // Errors shown as empty, as done, or with no retry: void, mis or dead, the category can't tell.
  'error-state': null,
  // A blank or stuck loading screen (breakdowns.md: "An account page stays blank for 5 s").
  'loading-state': 'wait',
  untranslated: 'lang',
  contrast: 'body',
  overflow: 'body',
  'control-hard-to-use': 'body',
  // A control that does nothing gives no sign it was received (Q1), like a dead click.
  'control-does-nothing': 'ack',
  'a11y-name': 'body',
  'hydration-shift': 'body',
  'reduced-motion': 'body',
  'wrong-number': 'mis',
  // Its pattern matches any "day" or "week": too loose to name a breakdown.
  'date-time': null,
  // Shows old data after a change (breakdowns.md: "A deleted key stays in the list until reload").
  // Its pattern also takes "stays" and "keeps the": only a rule named stale gets the code.
  'stale-state': 'reg',
  other: null,
}

/** The fixed audit category stored on a code-audit report, when it is one AUDIT_CATEGORY_CODE knows. */
export function auditCategoryOf(customMetadata: unknown): string | null {
  const cat = plainObj(customMetadata).category
  return typeof cat === 'string' && Object.prototype.hasOwnProperty.call(AUDIT_CATEGORY_CODE, cat) ? cat : null
}

/** The code for a code-audit finding, or null when its category names none. */
export function breakdownForAuditFinding(customMetadata: unknown): EbCode | null {
  const cat = auditCategoryOf(customMetadata)
  const code = cat ? AUDIT_CATEGORY_CODE[cat] ?? null : null
  const rawRule = plainObj(customMetadata).rule
  const rule = typeof rawRule === 'string' ? rawRule.toLowerCase() : ''
  // A loading rule about a false empty ("false-empty"): void, or mis if the 0 was believed.
  if (cat === 'loading-state' && rule.includes('empty')) return null
  // A stale-state finding whose rule does not say stale ("button-stays-disabled"): not known to be reg.
  if (cat === 'stale-state' && !rule.includes('stale')) return null
  // A wrong plural ("1 words") is a word form, not a number that contradicts another.
  if (cat === 'wrong-number' && rule.includes('plural')) return 'lang'
  return code
}

/**
 * A rule-based code for a Signal, with no model (ADR 0075 §7: Signals are machine guesses).
 * A code-audit finding: by its fixed category (AUDIT_CATEGORY_CODE), never by its words.
 * Rage and dead clicks: nothing visibly happened. A slow interaction (INP and friends): waiting.
 * Anything else: no rule, leave it to stage 2 if it is promoted.
 */
export function breakdownForSignal(input: {
  description?: string | null
  title?: string | null
  signal_kind?: string | null
  source?: string | null
  custom_metadata?: unknown
}): EbCode | null {
  if (input.source === 'code_audit') return breakdownForAuditFinding(input.custom_metadata)
  const text = `${input.signal_kind ?? ''} ${input.title ?? ''} ${input.description ?? ''}`.toLowerCase()
  if (/\b(rage|dead)[ _-]?(click|tap)s?\b/.test(text)) return 'ack'
  if (/\b(inp|interaction to next paint|long task|slow (page|interaction|response)|lcp|ttfb)\b/.test(text)) return 'wait'
  if (/\b(cls|layout shift)\b/.test(text)) return 'body'
  return null
}

/**
 * Mushi Mushi's own check findings that describe the code, not a moment someone lived through: a
 * security check, a security advisory, a library update. Nobody's flow broke, so the fixed rule
 * names `none` (delegated decision D18, docs/experience/delegated-decisions.md). `ai_scan` is not
 * here: an AI scan can describe a real flow break, so it gets no code by rule.
 */
export const CHECK_RULE_SOURCES: ReadonlySet<string> = new Set(['security_check', 'security_advisory', 'library_modernizer'])

/** The fixed-rule code for a check finding, by `reports.source` alone, or null when no rule applies. */
export function breakdownForCheckFinding(source: string | null | undefined): EbCode | null {
  return typeof source === 'string' && CHECK_RULE_SOURCES.has(source) ? 'none' : null
}
