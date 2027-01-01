/**
 * FILE: packages/server/supabase/functions/_shared/fix-packet.ts
 * PURPOSE: The first-class, reusable fix-prompt generator.
 *
 * `composeFixPacket()` turns a report's air-gapped Stage-2 diagnosis (plus
 * reproduction, suggested fix, relevant code files, and blast radius) into a
 * single self-contained, paste-ready markdown prompt tuned for Cursor /
 * Claude Code. It is the canonical version of the pattern that
 * `skill-packet.ts` (`composeRunPacket`) pioneered for skill pipelines, but
 * generalised so any surface can call it: the report-detail API (`fix_packet`
 * field), the MCP `get_fix_context` tool, the CLI `mushi fix`, and the
 * agentic `dispatch_fix` worker.
 *
 * Design notes:
 *   - PURE function — no DB calls, no I/O. The caller assembles the context
 *     (so this stays trivially testable and usable from edge functions, the
 *     MCP server, or the CLI).
 *   - Consumes the already air-gapped Stage-2 output, never raw user strings
 *     — mirrors the classify-report / skill-packet air-gap design.
 *   - "Lead with the fix" — the prompt asks the agent for the smallest patch
 *     that fixes the root cause, then tests, then a PR. No preamble.
 *   - Unsure-aware: when no model diagnosed the report (Stage 1's no-model
 *     fallback) or Stage 2 called it ambiguous, the diagnosis is framed as
 *     "what to check first" instead of a root cause (ADR 0134). The model's
 *     own number decides nothing: until 2026-12-08 a 0.7 cut on it did, and
 *     the number did not rank which fixes shipped.
 */


import { agentNoticesOf, agentNoticeText, type AiTextPlace } from './ai-addressed-text.ts'
import { FIX_AGENT_CONTRACT } from './fix-agent-contract.ts'
import { indexAgeLine } from './index-age.ts'
import { withPlainWriting } from './plain-writing.ts'
import { reportForModel, textForModel } from './report-for-model.ts'
import { sanitizeForLLM } from './sanitize.ts'
import { diagnosisMethodOf, modelSaidAmbiguous, type StrataReportRow } from './fix-outcome-strata.ts'
import { codeFenceFor, fenceUntrustedText, untrustedBlock, untrustedNote } from './untrusted-fence.ts'
import { timelineSteps } from './repro-timeline.ts'

export interface FixPacketFile {
  path: string
  snippet: string
  /** The last time the snippet was the file's text (withReadTimes). */
  readAt?: string
}

export interface FixPacketContext {
  /** Report UUID — embedded so no substitution is needed downstream. */
  id: string
  summary: string | null
  /**
   * What the reporter wrote, in full (capped at DESCRIPTION_MAX). `summary` is
   * the classifier's short clip; without this the agent saw only that clip.
   */
  description?: string | null
  severity: string | null
  category: string | null
  component: string | null
  /** The model's own number (0..1). Kept for callers; it decides nothing here (ADR 0134). */
  confidence?: number | null
  /** No model diagnosed the report, or Stage 2 called it ambiguous: hedge instead of asserting a cause. */
  diagnosisUnsure?: boolean
  rootCause: string | null
  reproductionSteps: string[] | null
  /**
   * The recorded path (repro_timeline as steps, bug-guards.ts timelineSteps): pages opened, clicks,
   * failed requests. Reporter data, so it stays inside the fence. A UI bug's guard follows it.
   */
  reproTimeline?: string[] | null
  suggestedFix: string | null
  /** RAG code hints (best-effort; may be empty). */
  ragFiles?: FixPacketFile[]
  /** No code was looked for (the reader may only view the app): the packet says so instead of naming files. */
  codeLeftOut?: boolean
  /** Blast-radius / inventory anchor label, when known. */
  blastRadius?: string | null
  /** The last production deploy before the first report (last-deploy.ts); null when none is known. */
  lastDeploy?: string | null
  bugOntologyTags?: string[] | null
  /** A known native SDK error's checks, an open native_config finding first (native-playbook.ts nativePlaybookForReport, ADR 0086). */
  nativePlaybook?: string | null
  /** What the agent is told before the report block (fixPacketNotice); '' when nothing was found. */
  agentNotice?: string
}

const CODE_LEFT_OUT = '## Relevant code\nSimilar code is left out here: a team member who may change the app gets it.'

export interface FixPacketOptions {
  /** Max chars for each code snippet. */
  maxSnippetChars?: number
  /** Max total packet chars. */
  maxTotalChars?: number
  /**
   * The closing ask. `hand_off` (default): the shared fix-agent contract
   * (fix-agent-contract.ts) plus how to open the PR, for an agent that gets
   * only the packet (MCP). `none`: no task, for a caller that wraps the
   * packet in its own prompt (a `mushi work` claim), so the agent never reads
   * two different tasks.
   */
  task?: 'hand_off' | 'none'
}

const DEFAULT_MAX_SNIPPET = 600
const DEFAULT_MAX_TOTAL = 40_000


/** Characters of the reporter's own text kept (same cap as fix-context.ts). */
const DESCRIPTION_MAX = 4_000

/** Characters of the fenced diagnosis; the cut happens inside the fence. */
const DIAG_MAX = 16_000

const TRUNCATED = '_[fix packet truncated at budget limit]_'

/**
 * Compose a self-contained, paste-ready fix prompt for a single report.
 * Returns markdown an agent in Cursor / Claude Code can act on directly.
 */
export function composeFixPacket(ctx: FixPacketContext, options: FixPacketOptions = {}): string {
  const maxSnippet = options.maxSnippetChars ?? DEFAULT_MAX_SNIPPET
  const maxTotal = options.maxTotalChars ?? DEFAULT_MAX_TOTAL

  const isConfident = !ctx.diagnosisUnsure && Boolean(ctx.rootCause || ctx.summary)

  // ── Diagnosis ──────────────────────────────────────────────────────────────
  // Every field below is the reporter's words or a model's words about them
  // (the SDK key is public), so the diagnosis sits in one <mushi_report>
  // fence. The packet is also copied by hand into Cursor or Claude Code, where
  // no other fence surrounds it.
  const diag: string[] = []
  const meta = [
    ctx.summary ? `What broke: ${ctx.summary}` : null,
    ctx.severity ? `Severity: ${ctx.severity}` : null,
    ctx.category ? `Category: ${ctx.category}` : null,
    ctx.component ? `Likely component: ${ctx.component}` : null,
    // ADR 0133: the model's own confidence is not a probability; it is never written out.
  ].filter((x): x is string => Boolean(x))
  if (meta.length > 0) diag.push(meta.join('\n'))

  // The summary is a ~200-character clip ending in "…"; the reporter's own
  // text often holds the part an agent needs ("Done when: …").
  const description = ctx.description?.trim() ?? ''
  if (description && description !== ctx.summary?.trim()) {
    const kept = description.length > DESCRIPTION_MAX ? `${description.slice(0, DESCRIPTION_MAX)}…` : description
    diag.push(`What the reporter wrote:\n${kept}`)
  }

  if (isConfident && ctx.rootCause) {
    diag.push(`Most likely cause:\n${ctx.rootCause}`)
  } else if (!isConfident) {
    const checks = [
      ctx.component ? `the ${ctx.component} component / page` : null,
      ctx.rootCause || null,
      ctx.summary || null,
    ].filter((x): x is string => Boolean(x))
    diag.push(
      `Not certain yet. Check these first:\n` +
        (checks.length > 0
          ? checks.map((c) => `- ${c}`).join('\n')
          : '- Reproduce it, then inspect the console + network evidence.'),
    )
  }

  if (ctx.reproductionSteps && ctx.reproductionSteps.length > 0) {
    diag.push(`Reproduction:\n${ctx.reproductionSteps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`)
  }

  if (ctx.reproTimeline && ctx.reproTimeline.length > 0) {
    diag.push(`Recorded path before the report (a Playwright guard can follow it):\n${ctx.reproTimeline.map((s) => `- ${s}`).join('\n')}`)
  }

  if (ctx.suggestedFix) {
    diag.push(`Suggested direction:\n${ctx.suggestedFix}`)
  }

  if (ctx.lastDeploy) {
    diag.push(ctx.lastDeploy)
  }

  if (ctx.blastRadius) {
    diag.push(`Blast radius:\n${ctx.blastRadius}`)
  }

  if (ctx.bugOntologyTags && ctx.bugOntologyTags.length > 0) {
    diag.push(`Tags: ${ctx.bugOntologyTags.join(', ')}`)
  }
  const diagText = diag.join('\n\n')

  // ── Repo context: the project's own code and Mushi's playbook ──────────────
  const rest: string[] = []
  if (ctx.ragFiles && ctx.ragFiles.length > 0) {
    const ragLines = ctx.ragFiles.map((f) => {
      const snippet = f.snippet.slice(0, maxSnippet)
      // A fence longer than any backtick run in the snippet: code cannot close it.
      const fence = codeFenceFor(snippet)
      const age = indexAgeLine(f.readAt)
      return `### ${fenceUntrustedText(f.path, { max: 300, kind: 'code' }).replace(/\s+/g, ' ')}\n${age ? `${age}\n` : ''}${fence}\n${snippet}\n${fence}`
    })
    rest.push(`## Relevant code\n${ragLines.join('\n\n')}`)
  } else if (ctx.codeLeftOut) {
    rest.push(CODE_LEFT_OUT)
  }

  if (ctx.nativePlaybook?.trim()) {
    rest.push(ctx.nativePlaybook.trim())
  }

  // ── The ask ─────────────────────────────────────────────────────────────────
  // One contract for every fix agent (fix-agent-contract.ts). Before
  // 2026-12-02 this said "run the project test suite before committing",
  // which contradicted the local worker's own prompt.
  const handOff = (options.task ?? 'hand_off') === 'hand_off'
  let task = ''
  if (handOff) {
    task =
      [
        `## Your task`,
        `Fix this bug in the repository, following the steps below. If the diagnosis above looks wrong, say what you checked and why.`,
        ``,
        FIX_AGENT_CONTRACT,
        ``,
        `## The pull request`,
        `Open one pull request. Put the line \`Mushi report: ${ctx.id}\` in its description, then say what broke, what you changed, and the evidence footer.`,
      ].join('\n')
  }

  // Only the context is cut, so the task is never truncated, and the
  // diagnosis is cut from inside its fence, so the closing tag always stays.
  // A handed-off packet ends with its task (the contract and the PR format),
  // with the shared writing rules right before it (ADR 0084). One embedded in
  // another prompt (`task: 'none'`) carries neither: that prompt adds them once.
  const room = handOff ? Math.max(0, maxTotal - task.length) : maxTotal
  const head = `# Fix this Mushi report: ${ctx.id}`
  const notice = ctx.agentNotice ?? ''
  const note = untrustedNote(['mushi_report'])
  const block = (max: number) => (diagText ? untrustedBlock('mushi_report', diagText, { max, scrub: (t) => sanitizeForLLM(t).text }) : '')
  const full = [head, notice, diagText ? note : '', block(DIAG_MAX), ...rest].filter(Boolean).join('\n\n')
  let fitted = full
  if (full.length > room) {
    const shell = head.length + notice.length + note.length + TRUNCATED.length + 120
    const diagMax = Math.min(DIAG_MAX, room - shell)
    if (!diagText || diagMax < 200) {
      fitted = [head, notice, TRUNCATED].filter(Boolean).join('\n\n')
    } else {
      let out = [head, notice, note, block(diagMax)].filter(Boolean).join('\n\n')
      // Whole sections only: a cut code block could leave its fence open.
      for (const section of rest) {
        if (out.length + section.length + TRUNCATED.length + 4 > room) break
        out += `\n\n${section}`
      }
      fitted = `${out}\n\n${TRUNCATED}`
    }
  }
  return handOff ? `${withPlainWriting(fitted)}\n\n${task}` : fitted
}

/**
 * The packet's warnings about a report's own text, from the row as it is stored. The packet has the
 * description, and never the console, the full page address, the steps or the requests as they were
 * sent. The recorded path repeats pages, clicks and failed requests in short: a finding in it is shown.
 */
export function fixPacketNotice(row: Record<string, unknown>, notices = agentNoticesOf(row)): string {
  const path = timelineSteps(row.repro_timeline)
  const inPath = path.length > 0 && Object.values(agentNoticesOf({ description: path.join('\n') })).some(Boolean)
  const shows: readonly AiTextPlace[] = inPath ? ['description', 'page address', 'steps before the bug', 'network'] : ['description']
  const description = typeof row.description === 'string' ? textForModel(row.description).trim() : ''
  return agentNoticeText(notices, shows, description.length > DESCRIPTION_MAX ? { description: description.slice(0, DESCRIPTION_MAX) } : {})
}

/**
 * Build a FixPacketContext from a raw `reports` row. Centralises the
 * stage2_analysis field mapping so every caller reads it the same way, and
 * cleans the texts as a fix prompt does (report-for-model.ts). Pass the row as
 * it is stored: the warnings look at that one, and it needs
 * AGENT_NOTICE_COLUMNS too, or they miss a place.
 */
export function fixPacketContextFromReport(
  row: Record<string, unknown>,
  /** `agentNotice`: fixPacketNotice for this row, when the caller has it already. */
  extras: { ragFiles?: FixPacketFile[]; blastRadius?: string | null; lastDeploy?: string | null; nativePlaybook?: string | null; agentNotice?: string; codeLeftOut?: boolean } = {},
): FixPacketContext {
  const stored = (row.stage2_analysis as Record<string, unknown> | null) ?? {}
  // Only the texts the packet uses: the row also carries whole logs, for the warnings.
  const clean = reportForModel({
    summary: row.summary,
    description: row.description,
    reproduction_steps: row.reproduction_steps,
    repro_timeline: row.repro_timeline,
    stage2_analysis: { rootCause: stored.rootCause, reproductionSteps: stored.reproductionSteps, suggestedFix: stored.suggestedFix },
  })
  const s2 = clean.stage2_analysis
  return {
    id: String(row.id ?? ''),
    summary: (clean.summary as string | null) ?? null,
    description: (clean.description as string | null) ?? null,
    severity: (row.severity as string | null) ?? null,
    category: (row.category as string | null) ?? null,
    component: typeof row.component === 'string' ? textForModel(row.component) : null,
    confidence: (row.confidence as number | null) ?? null,
    // Only a recorded no-model fallback counts as "not diagnosed": a row read without the model
    // columns must not hedge a real diagnosis.
    diagnosisUnsure:
      (row.stage1_model === 'heuristic' && diagnosisMethodOf(row as StrataReportRow) === 'none') || modelSaidAmbiguous(row as StrataReportRow),
    rootCause: (s2.rootCause as string | null) ?? null,
    reproductionSteps:
      (s2.reproductionSteps as string[] | null) ?? (clean.reproduction_steps as string[] | null) ?? null,
    reproTimeline: timelineSteps(clean.repro_timeline),
    suggestedFix: (s2.suggestedFix as string | null) ?? null,
    ragFiles: extras.ragFiles ?? [],
    codeLeftOut: extras.codeLeftOut,
    blastRadius: extras.blastRadius ?? null,
    lastDeploy: extras.lastDeploy ?? null,
    bugOntologyTags: (row.bug_ontology_tags as string[] | null) ?? null,
    nativePlaybook: extras.nativePlaybook ?? null,
    agentNotice: extras.agentNotice ?? fixPacketNotice(row),
  }
}
