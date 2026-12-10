/**
 * FILE: scripts/prompt-eval-inputs.mjs
 * PURPOSE: What the prompt eval record covers (ADR 0089), shared by
 *          scripts/check-prompt-evals.mjs (Node, CI, no secrets) and
 *          scripts/prompts-eval.ts (Deno, a developer's key) so the two
 *          always hash the same things the same way.
 *
 * A change to any guarded file, to a stage's default or fallback model, or
 * to a golden set needs a new eval record: `pnpm prompts:eval`.
 *
 * Plain ES module, no imports: Node and Deno load it as is.
 */

const FN = 'packages/server/supabase/functions/_shared'

/** Files whose text reaches a stage1, stage2 or judge prompt, or decides its score. */
export const GUARDED_PROMPT_FILES = [
  `${FN}/stage1-prompt.ts`,
  `${FN}/stage2-prompt.ts`,
  `${FN}/classify-stage2-schema.ts`,
  `${FN}/judge-prompt.ts`,
  `${FN}/plain-writing.ts`,
  `${FN}/untrusted-fence.ts`,
  // Called by the shared user-prompt builders, so their text reaches the prompts too.
  `${FN}/report-category.ts`,
  `${FN}/host-diagnostics.ts`,
  `${FN}/sentry-frames.ts`,
  `${FN}/sanitize.ts`,
  // D27's monitoring rule goes into Stage 1, Stage 2 and the grader word for word.
  `${FN}/monitoring-impact.ts`,
  `${FN}/pii-scrubber.ts`,
  `${FN}/prompt-golden.ts`,
  `${FN}/prompt-eval.ts`,
  // The experience breakdown codes and reporter choices (ADR 0131) reach the stage 2 and judge prompts.
  `${FN}/experience-breakdown.ts`,
]

export const GOLDEN_SET_FILES = {
  stage1: `${FN}/prompt-golden/stage1.json`,
  stage2: `${FN}/prompt-golden/stage2.json`,
  judge: `${FN}/prompt-golden/judge.json`,
}

export const EVAL_RECORD_FILE = `${FN}/prompt-golden/eval-record.json`
export const MODELS_FILE = `${FN}/models.ts`

/** Stage defaults and fallbacks in models.ts, resolved to literal ids. */
export const GUARDED_MODEL_CONSTANTS = [
  'STAGE1_MODEL',
  'STAGE1_FALLBACK',
  'STAGE2_MODEL',
  'STAGE2_FALLBACK',
  'STAGE2_EFFORT',
  'JUDGE_MODEL',
  'JUDGE_FALLBACK',
  'JUDGE_EFFORT',
]

/** The stage's default model constant. */
export const STAGE_MODEL_CONSTANT = { stage1: 'STAGE1_MODEL', stage2: 'STAGE2_MODEL', judge: 'JUDGE_MODEL' }

/** A re-run of the same prompt moves a few points; a drop past this needs a written reason. */
export const SCORE_TOLERANCE = 0.05

/**
 * Resolve `export const NAME = 'literal'` / `= OTHER` / `= 'x' as const`
 * chains in models.ts. Throws when a guarded name does not resolve to a
 * string literal, so an alias change can never slip past the hash.
 */
export function resolveModelConstants(source) {
  const raw = new Map()
  const re = /^export const ([A-Z0-9_]+)\s*=\s*(?:'([^'\n]*)'|"([^"\n]*)"|([A-Z0-9_]+))(?:\s+as\s+const)?\s*;?\s*$/gm
  for (const m of source.matchAll(re)) {
    raw.set(m[1], m[2] ?? m[3] ?? { ref: m[4] })
  }
  const resolve = (name, seen = new Set()) => {
    if (seen.has(name)) throw new Error(`models.ts: ${name} refers to itself`)
    seen.add(name)
    const v = raw.get(name)
    if (v === undefined) throw new Error(`models.ts: ${name} is not a string constant`)
    return typeof v === 'string' ? v : resolve(v.ref, seen)
  }
  const out = {}
  for (const name of GUARDED_MODEL_CONSTANTS) out[name] = resolve(name)
  return out
}

/** Line endings normalised so a Windows checkout hashes like CI. */
export function normaliseText(text) {
  return String(text).replace(/\r\n/g, '\n')
}

const CATEGORIES = new Set(['bug', 'slow', 'visual', 'confusing', 'other'])
const SEVERITIES = new Set(['critical', 'high', 'medium', 'low'])
/** EB_CODES in _shared/experience-breakdown.ts (ADR 0131); experience-stage2.test.ts keeps them equal. */
export const EB_CODE_LIST = ['ack', 'wait', 'con', 'reg', 'dup', 'exp', 'mis', 'dead', 'void', 'lang', 'hab', 'body', 'other', 'none']
const EB_CODE_SET = new Set(EB_CODE_LIST)
const SAFE_HOST = /(^|\.)(example\.(test|com|org|net)|invalid|localhost)$/i

/** Things that must never be in a committed golden set. Returns problems found. */
export function goldenSetProblems(stage, set) {
  const problems = []
  if (!set || typeof set !== 'object') return ['not a JSON object']
  if (set.stage !== stage) problems.push(`stage is ${JSON.stringify(set.stage)}, expected ${stage}`)
  if (set.synthetic !== true) problems.push('must say "synthetic": true (no real reports)')
  if (!(typeof set.minScore === 'number' && set.minScore > 0 && set.minScore <= 1)) problems.push('minScore must be in (0, 1]')
  if (!Array.isArray(set.cases) || set.cases.length < 10) problems.push('needs at least 10 cases')
  const ids = new Set()
  for (const c of set.cases ?? []) {
    const where = `case ${JSON.stringify(c?.id)}`
    if (!c?.id || ids.has(c.id)) problems.push(`${where}: missing or duplicate id`)
    ids.add(c?.id)
    const e = c?.expected ?? {}
    if (stage === 'judge') {
      if (typeof e.agreed !== 'boolean') problems.push(`${where}: expected.agreed must be true or false`)
    } else {
      if (!Array.isArray(e.category) || !e.category.length || !e.category.every((x) => CATEGORIES.has(x))) problems.push(`${where}: expected.category must list valid categories`)
      if (!Array.isArray(e.severity) || !e.severity.length || !e.severity.every((x) => SEVERITIES.has(x))) problems.push(`${where}: expected.severity must list valid severities`)
      if (e.eb_primary !== undefined && ((stage !== 'stage1' && stage !== 'stage2') || !Array.isArray(e.eb_primary) || !e.eb_primary.length || !e.eb_primary.every((x) => EB_CODE_SET.has(x)))) problems.push(`${where}: expected.eb_primary must list valid breakdown codes (stages 1 and 2 only)`)
    }
    problems.push(...privateDataProblems(JSON.stringify(c?.input ?? {})).map((p) => `${where}: ${p}`))
  }
  return problems
}

/** Personal or secret-looking data in a string. */
export function privateDataProblems(text) {
  const out = []
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)) out.push('looks like an email address')
  if (/(\+\d{1,3}[\s-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/.test(text)) out.push('looks like a phone number')
  if (/\b\d{13,19}\b/.test(text)) out.push('looks like a card or account number')
  if (/\b(sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|xox[bap]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_-]{10,}\.)/.test(text)) out.push('looks like a key or token')
  for (const m of text.matchAll(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g)) {
    const [a, b] = [Number(m[1]), Number(m[2])]
    const documentation = (a === 192 && b === 0) || (a === 198 && (b === 51 || b === 18 || b === 19)) || (a === 203 && b === 0) || a === 10 || a === 127
    if (!documentation) out.push(`IP address ${m[0]} is not a documentation range`)
  }
  for (const m of text.matchAll(/https?:\/\/([^/\s"'?#:]+)/gi)) {
    if (!SAFE_HOST.test(m[1])) out.push(`host ${m[1]} is not on example.test / example.com`)
  }
  return out
}
