/**
 * FILE: packages/server/supabase/functions/_shared/skill-packet.ts
 * PURPOSE: Compose the "run packet" that binds a skill chain to a Mushi report.
 *
 * The packet is a self-contained markdown document a Cursor agent (local or
 * Cloud) can consume to execute the pipeline step-by-step. It includes:
 *   - The skill's full SKILL.md body (instructions)
 *   - Bodies of any chained sub-skills (for workflow bundles)
 *   - The report context: summary, severity, component, repro steps,
 *     suggested fix, evidence links, RAG code file hints
 *
 * The packet is stored as `skill_pipeline_runs.context_packet` so any
 * surface (CLI: mushi pipeline start, MCP: get_pipeline_run, console "Copy
 * packet") can retrieve it without re-composing.
 *
 * Security:
 *   - All skill content comes from agent_skills rows in the app's skillScope (allowlisted
 *     GitHub repos only — never raw user-submitted text).
 *   - Report context is Stage 2 output, which a model wrote from text a
 *     stranger sent. It goes in one marked data block (untrusted-fence.ts), so
 *     every reader of the packet (MCP, CLI, cloud agents, the console's Copy
 *     packet) gets the mark; the skill's instructions stay outside it.
 *   - Evidence URLs are included as references only (no content fetched here).
 */

import { getServiceClient } from './db.ts'
import { indexAgeLine } from './index-age.ts'
import { sanitizeForLLM } from './sanitize.ts'
import { dedupeSkillsBySlug, findActiveSkillBySlug, type SkillScope } from './skill-catalog.ts'
import { codeFenceFor, untrustedBlock, untrustedNote } from './untrusted-fence.ts'

export interface ReportContext {
  id: string
  summary: string | null
  severity: string | null
  category: string | null
  component: string | null
  rootCause: string | null
  reproductionSteps: string[] | null
  suggestedFix: string | null
  /** The report has a screenshot; the packet says so and never carries a link. */
  hasScreenshot: boolean
  ragFiles: Array<{ path: string; snippet: string; readAt?: string }>
  /** Mushi Mushi's warnings about the report's own text (agentNoticeForReports), before its block. '' = none. */
  agentNotice?: string
}

export interface PacketOptions {
  /** Max chars for each chained skill body to keep packet under budget. */
  maxBodyChars?: number
  /**
   * Max total packet chars. Enforced by slicing the fully-assembled packet
   * string from the end and appending a truncation notice. The last sections
   * (typically chained skill bodies and the checklist) are dropped first
   * because the packet is assembled in priority order: report context first,
   * then skill instructions, then chain steps.
   */
  maxTotalChars?: number
}

const DEFAULT_MAX_BODY = 8_000
const DEFAULT_MAX_TOTAL = 40_000
/** The report block's share of the packet: it comes first, so its closing mark and the skill after it survive the cut at the end. */
const REPORT_MAX = 16_000

/**
 * Compose a self-contained markdown run packet for a skill pipeline run.
 * Resolves the full chain of skills from the catalog and bundles them with
 * the report context into one document.
 */
export async function composeRunPacket(opts: {
  rootSkillSlug: string
  chainSlugs: string[]
  reportContext: ReportContext
  options?: PacketOptions
  /** The skill sources this app may read (skillScope). */
  scope: SkillScope
}): Promise<string> {
  const { rootSkillSlug, chainSlugs, reportContext, options = {}, scope } = opts
  const maxBody = options.maxBodyChars ?? DEFAULT_MAX_BODY
  const maxTotal = options.maxTotalChars ?? DEFAULT_MAX_TOTAL

  const db = getServiceClient()

  // Fetch skill bodies for root + all chain steps
  const allSlugs = [rootSkillSlug, ...chainSlugs.filter((s) => s !== rootSkillSlug)]
  const { data: skills } = await db
    .from('agent_skills')
    .select('id, slug, source_id, updated_at, title, description, body_md, chain_slugs')
    .in('slug', allSlugs)
    .eq('is_active', true)
    .in('source_id', scope.visible)

  // One row per slug with the same rule as the skill detail (skill-catalog.ts),
  // so the packet carries the SKILL.md the console showed.
  const unique = dedupeSkillsBySlug(
    (skills ?? []) as Array<{ slug: string; source_id: string | null; updated_at: string | null; id: string }>,
    scope.own,
  )
  const skillMap = new Map(unique.map((s) => [s.slug as string, s as Record<string, unknown>]))

  const rootSkill = skillMap.get(rootSkillSlug)

  // Build packet sections
  const sections: string[] = []

  sections.push(`# Mushi Mushi Skill Pipeline Run Packet`)
  sections.push(`> **Skill:** ${rootSkill?.title ?? rootSkillSlug}  \n> **Generated:** ${new Date().toUTCString()}`)
  sections.push(`---`)

  // ── Report Context ────────────────────────────────────────────────────────
  sections.push(`## Report Context`)
  sections.push(`- **Report ID:** \`${reportContext.id}\``)
  if (reportContext.agentNotice) sections.push(reportContext.agentNotice)
  sections.push(untrustedNote(['mushi_report']))
  sections.push(untrustedBlock('mushi_report', reportText(reportContext), { max: Math.min(REPORT_MAX, Math.floor(maxTotal / 2)), scrub: (t) => sanitizeForLLM(t).text }))

  if (reportContext.hasScreenshot) {
    sections.push('### Evidence\n- The report has a screenshot. Open the report in the Mushi Mushi console to see it.')
  }

  sections.push(`---`)

  // ── Skill Instructions ────────────────────────────────────────────────────
  sections.push(`## Skill Instructions`)

  if (rootSkill) {
    const rootBody = rootSkill.body_md as string
    sections.push(`### ${rootSkill.title} (\`${rootSkillSlug}\`)\n\n${truncateBody(rootBody, maxBody)}`)
  } else {
    sections.push(`_Skill \`${rootSkillSlug}\` not found in catalog — sync may be needed._`)
  }

  // Chain steps
  if (chainSlugs.length > 0) {
    sections.push(`---`)
    sections.push(`## Chained Sub-Skills`)
    for (const slug of chainSlugs) {
      const skill = skillMap.get(slug)
      if (!skill) continue
      const body = skill.body_md as string
      sections.push(`### ${skill.title} (\`${slug}\`)\n\n${truncateBody(body, maxBody)}`)
    }
  }

  // ── Execution Checklist ───────────────────────────────────────────────────
  sections.push(`---`)
  sections.push(`## Execution Checklist`)
  sections.push(buildChecklist(rootSkillSlug, chainSlugs))

  const packet = sections.join('\n\n')

  // Enforce total budget — truncate from the end if needed
  if (packet.length > maxTotal) {
    return packet.slice(0, maxTotal) + '\n\n_[packet truncated at budget limit]_'
  }
  return packet
}

/** Everything in the packet that came from the report, or from a model that read it. Plain labels, not headings: the block is data, not a section. */
function reportText(r: ReportContext): string {
  const parts = [
    [
      `- **Summary:** ${r.summary ?? '(not classified yet)'}`,
      `- **Severity:** ${r.severity ?? 'unknown'}`,
      `- **Category:** ${r.category ?? 'unknown'}`,
      `- **Component:** ${r.component ?? 'unknown'}`,
    ].join('\n'),
  ]
  if (r.rootCause) parts.push(`**Root cause**\n${r.rootCause}`)
  if (r.reproductionSteps?.length) parts.push(`**Reproduction steps**\n${r.reproductionSteps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`)
  if (r.suggestedFix) parts.push(`**Suggested fix**\n${r.suggestedFix}`)
  if (r.ragFiles?.length) {
    const files = r.ragFiles.map((f) => {
      const snippet = f.snippet.slice(0, 400)
      const fence = codeFenceFor(snippet)
      const age = indexAgeLine(f.readAt)
      return `\`${f.path}\`\n${age ? `${age}\n` : ''}${fence}\n${snippet}\n${fence}`
    })
    parts.push(`**Relevant code files**\n${files.join('\n\n')}`)
  }
  return parts.join('\n\n')
}

export function truncateBody(body: string, maxChars = DEFAULT_MAX_BODY): string {
  if (body.length <= maxChars) return body
  return body.slice(0, maxChars) + '\n\n_[body truncated — use `mushi skills show <slug>` for full instructions]_'
}

function buildChecklist(rootSlug: string, chain: string[]): string {
  const steps = [rootSlug, ...chain]
  return steps.map((slug, i) => `- [ ] Step ${i + 1}: \`${slug}\` — update pipeline step status when complete`).join('\n')
}

/**
 * Resolve the full chain of slugs for a root skill by recursively following
 * chain_slugs from the agent_skills catalog. Max depth 5 to prevent cycles.
 */
export async function resolveChain(rootSlug: string, scope: SkillScope, maxDepth = 5): Promise<string[]> {
  const db = getServiceClient()
  const visited = new Set<string>()
  const chain: string[] = []

  async function walk(slug: string, depth: number): Promise<void> {
    if (depth >= maxDepth || visited.has(slug)) return
    visited.add(slug)

    // Several sources can carry the same slug; one row per slug (skill-catalog.ts).
    const { skill: data } = await findActiveSkillBySlug<{ slug: string; chain_slugs?: string[] | null }>(
      db,
      slug,
      'slug, chain_slugs',
      scope,
    )

    if (!data) return

    const subSlugs = (data.chain_slugs as string[]) ?? []
    for (const sub of subSlugs) {
      if (!visited.has(sub)) {
        chain.push(sub)
        await walk(sub, depth + 1)
      }
    }
  }

  await walk(rootSlug, 0)
  return chain
}
