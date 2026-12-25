/**
 * FILE: apps/admin/src/lib/skillDisplay.ts
 * PURPOSE: Readable names for the skill pages. Catalog titles are often the
 *          hyphenated slug itself (`workflow-fix-and-ship`), and a run used
 *          to name its bug by the first characters of the id.
 *
 * OVERVIEW:
 * - `skillDisplayName` prefers a real title or the skill-run label.
 * - A title that is only the slug becomes words ("Workflow fix and ship").
 * - The slug stays available beside that name.
 * - `bugRunLabel` shows the bug's title; the short id goes in its hover text.
 *
 * DEPENDENCIES:
 * - `bugTitle` in ./plainTitle (the one-line bug title used on Fixes)
 *
 * USAGE:
 * - Skill catalog cards and the pipeline run list (SkillPipelinesPage)
 * - The running / last-run card (SkillsRunningNow)
 *
 * NOTES:
 * - Display only. Search, start, and links still use the slug and the full id.
 */

import { bugTitle } from './plainTitle'

/** A stored title that is the slug, not a name a person wrote. */
function isSkillIdentifier(value: string, slug: string): boolean {
  const text = value.trim()
  const id = slug.trim()
  if (!text || !id) return false
  if (text.toLowerCase() === id.toLowerCase()) return true
  if (/\s/.test(text)) return false
  const norm = (s: string) => s.toLowerCase().replace(/[\s_]+/g, '-')
  return norm(text) === norm(id)
}

/** "workflow-fix-and-ship" → "Workflow fix and ship". */
function humanizeSkillSlug(slug: string): string {
  const words = slug.trim().split(/[-_\s]+/).filter(Boolean)
  if (words.length === 0) return slug.trim()
  const sentence = words.join(' ')
  return sentence.charAt(0).toUpperCase() + sentence.slice(1)
}

/**
 * The name to show. A curated label or a title that is not the slug wins.
 * Otherwise the slug is read as words.
 */
export function skillDisplayName(skill: { slug: string; title?: string | null; label?: string | null }): string {
  const label = skill.label?.trim() ?? ''
  if (label && !isSkillIdentifier(label, skill.slug)) return label
  const title = skill.title?.trim() ?? ''
  if (title && !isSkillIdentifier(title, skill.slug)) return title
  return humanizeSkillSlug(skill.slug || title || label)
}

/**
 * True when the slug says something the name on screen does not, so it can sit beside it.
 * A name that is only the slug read as words ("Workflow fix and ship") does not repeat it in
 * mono underneath: that put the hyphenated id back on every card (design review of #1362).
 */
export function skillSlugIsSecondary(slug: string, name: string): boolean {
  const id = slug.trim()
  const shown = name.trim()
  if (!id || !shown) return false
  if (id.toLowerCase() === shown.toLowerCase()) return false
  return humanizeSkillSlug(id).toLowerCase() !== shown.toLowerCase()
}

/**
 * The bug link on a skill run. With a title, `shortId` is the secondary id.
 * With none, `label` is the old "Bug {8 chars}" text and `shortId` is empty
 * so the id is not printed twice.
 */
export function bugRunLabel(
  reportId: string,
  reportTitle: string | null | undefined,
  fallback?: string,
): { label: string; shortId: string } {
  const shortId = reportId.slice(0, 8)
  const title = bugTitle((reportTitle ?? '').replace(/\s+/g, ' ').trim())
  if (!title) return { label: fallback ?? `Bug ${shortId}`, shortId: '' }
  return { label: title, shortId }
}
