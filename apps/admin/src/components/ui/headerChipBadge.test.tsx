/**
 * Walk r9 NEW 7 (2026-12-11): at 1440 the header's team chip read "Studio · no charg". The badge
 * was capped at 6.5rem and truncated, a cap sized for "Studio · free" before r8 #6 renamed it.
 * The badge is a short fixed set of words, so it shows whole; the team name is what truncates.
 */
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { HeaderContextChip } from './chrome'
import { orgPillLabel, type OrganizationSummary } from '../OrgSwitcher'

const team: OrganizationSummary = { id: 'org-1', slug: 'kenji', name: 'kenji', plan_id: 'pro', role: 'owner', billing_mode: 'complimentary' } as OrganizationSummary

function badge(html: string): { cls: string; text: string } {
  const tag = /<span[^>]*data-chip-badge[^>]*>([^<]*)<\/span>/.exec(html)
  if (!tag) throw new Error(`no badge in ${html}`)
  const cls = /class="([^"]*)"/.exec(tag[0])?.[1] ?? ''
  return { cls, text: tag[1] }
}

describe('header chip badge', () => {
  const label = orgPillLabel(team, 'cloud')
  const html = renderToStaticMarkup(<HeaderContextChip label={team.name} badge={label} badgeHiddenBelowXl />)

  it('shows the whole plan words, never cut', () => {
    expect(label).toBe('Studio · no charge')
    const b = badge(html)
    expect(b.text).toBe('Studio · no charge')
    expect(b.cls).not.toMatch(/\btruncate\b/)
    expect(b.cls).not.toMatch(/max-w-/)
    expect(b.cls).toMatch(/\bwhitespace-nowrap\b/)
    expect(b.cls).toMatch(/\bshrink-0\b/)
  })

  it('still hides below xl, and the team name is the part that truncates', () => {
    expect(badge(html).cls).toMatch(/\bhidden xl:inline-flex\b/)
    expect(html).toMatch(/class="[^"]*min-w-0 truncate[^"]*">kenji<\/span>/)
  })
})
