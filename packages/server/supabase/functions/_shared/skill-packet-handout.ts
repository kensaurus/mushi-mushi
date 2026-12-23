/**
 * FILE: packages/server/supabase/functions/_shared/skill-packet-handout.ts
 * PURPOSE: The run packet as it may be given out now. A run stores its skills'
 *          text when it starts (skill-packet.ts); a skill can be paused after
 *          that. Every place that gives a stored packet to a person or an
 *          agent reads it through here: a step that is not done and whose
 *          skill is paused keeps its heading, and one sentence says why its
 *          text is missing. Finished steps stay readable. The stored packet
 *          itself is never changed, so a cleared skill is given again.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { skillScope } from './skill-catalog.ts'
import { truncateBody } from './skill-packet.ts'

const hlog = log.child('skill-packet-handout')

export interface HandoutStep {
  step_index: number
  skill_slug: string
  status: string
}

/** A catalog row of any state, from the sources this app may read. */
interface SkillTextRow {
  slug: string
  is_active: boolean
  body_md: string | null
}

export function stepNotGiven(step: { step_index: number; skill_slug: string }): string {
  return `Step ${step.step_index + 1} (\`${step.skill_slug}\`) is not given because its skill is paused or was removed; the Skill Pipelines page in the console says why.`
}

/** Where a slug's section starts, as skill-packet.ts writes its heading. */
function headingsOf(packet: string, slug: string, from: number): Array<{ start: number; end: number }> {
  const name = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...packet.matchAll(new RegExp(`^### .*\\(\`${name}\`\\)\\n\\n`, 'gm'))]
    .map((m) => ({ start: m.index, end: m.index + m[0].length }))
    .filter((h) => h.start >= from)
}

/** Where the skills' own text begins: after the report, which other people wrote. */
function skillsStart(packet: string): number {
  const afterReport = Math.max(0, packet.indexOf('</mushi_report>'))
  return packet.indexOf('\n## Skill Instructions\n', afterReport)
}

/** The packet without the text of the steps that must not be given now. */
function withoutPaused(packet: string, steps: readonly HandoutStep[], rows: readonly SkillTextRow[]): string {
  const ordered = [...steps].sort((a, b) => a.step_index - b.step_index)
  let out = packet
  for (const step of ordered) {
    if (step.status === 'passed') continue
    const from = skillsStart(out)
    if (from < 0) return out
    const own = rows.filter((r) => r.slug === step.skill_slug)
    const headings = headingsOf(out, step.skill_slug, from)
    /** The stored section that is exactly this row's text. */
    const sectionOf = (r: SkillTextRow) => {
      const text = truncateBody(r.body_md ?? '')
      const at = text ? headings.find((h) => out.startsWith(text, h.end)) : undefined
      return at ? { start: at.end, end: at.end + text.length } : null
    }
    const active = own.filter((r) => r.is_active)
    const paused = own.filter((r) => !r.is_active).map(sectionOf).find(Boolean) ?? null
    if (active.length > 0 && (!paused || active.some(sectionOf))) continue
    const first = headings[0]
    if (!first) continue
    let cut = paused
    if (!cut) {
      // The catalog has another text by now. Cut up to the last heading of the next step: a heading
      // inside a skill's own text can make the cut too long, never too short.
      const next = ordered.filter((s) => s.step_index > step.step_index).map((s) => headingsOf(out, s.skill_slug, first.end).at(-1)).find(Boolean)
      const checklist = out.lastIndexOf('\n---\n\n## Execution Checklist')
      cut = { start: first.end, end: next?.start ?? (checklist > first.end ? checklist : out.length) }
    }
    const after = out.slice(cut.end)
    out = `${out.slice(0, cut.start)}_${stepNotGiven(step)}_${after && !after.startsWith('\n') ? '\n\n' : ''}${after}`
  }
  return out
}

/** Every catalog row, active or not, of these slugs in the sources this app may read. Throws when a read fails. */
async function skillRows(db: SupabaseClient, projectId: string, slugs: readonly string[]): Promise<SkillTextRow[]> {
  const { visible } = await skillScope(db as never, [projectId])
  if (slugs.length === 0 || visible.length === 0) return []
  const { data, error } = await db.from('agent_skills').select('slug, is_active, body_md').in('slug', [...slugs]).in('source_id', visible)
  if (error) throw new Error(`skills not read: ${error.message}`)
  return (data ?? []) as SkillTextRow[]
}

const openSlugs = (steps: readonly HandoutStep[]) => steps.filter((s) => s.status !== 'passed').map((s) => s.skill_slug)

/**
 * The stored packets of one app's runs, as they may be given out now. When the
 * catalog cannot be read, no packet with an open step is given (null).
 */
export async function packetsForHandout(
  db: SupabaseClient,
  projectId: string,
  runs: ReadonlyArray<{ packet: string | null; steps: readonly HandoutStep[] }>,
): Promise<Array<string | null>> {
  const slugs = [...new Set(runs.flatMap((r) => (r.packet ? openSlugs(r.steps) : [])))]
  if (slugs.length === 0) return runs.map((r) => r.packet)
  try {
    const rows = await skillRows(db, projectId, slugs)
    return runs.map((r) => (r.packet ? withoutPaused(r.packet, r.steps, rows) : r.packet))
  } catch (err) {
    hlog.warn('packets not given: the catalog could not be read', { projectId, err: err instanceof Error ? err.message : String(err) })
    return runs.map((r) => (openSlugs(r.steps).length > 0 ? null : r.packet))
  }
}

/**
 * The packet for one step that is about to start, or why the step must not
 * start: its skill has no active row for this app any more.
 */
export async function packetForStep(
  db: SupabaseClient,
  run: { id: string; project_id: string; packet: string | null },
  stepIndex: number,
): Promise<{ ok: true; packet: string } | { ok: false; why: string }> {
  try {
    const { data, error } = await db.from('skill_pipeline_step_runs').select('step_index, skill_slug, status').eq('run_id', run.id)
    if (error) throw new Error(`steps not read: ${error.message}`)
    const steps = (data ?? []) as HandoutStep[]
    const rows = await skillRows(db, run.project_id, [...new Set(openSlugs(steps))])
    const step = steps.find((s) => s.step_index === stepIndex)
    if (step && !rows.some((r) => r.slug === step.skill_slug && r.is_active)) return { ok: false, why: stepNotGiven(step) }
    return { ok: true, packet: run.packet ? withoutPaused(run.packet, steps, rows) : '' }
  } catch (err) {
    hlog.warn('step not started: the catalog could not be read', { runId: run.id, err: err instanceof Error ? err.message : String(err) })
    return { ok: false, why: `Step ${stepIndex + 1} was not started because its skill could not be checked just now. Start the run again.` }
  }
}
