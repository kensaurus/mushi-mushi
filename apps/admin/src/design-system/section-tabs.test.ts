/**
 * A page's sections are underline tabs (owner 2026-12-06: "Apply batch 2's underline TabbedSubNav
 * to every page that still uses the boxed segmented control. /fixes still has it."). The boxed
 * track stays for picking an option (7 days / 30 days, which apps); moving between a page's
 * sections or a hub's views (Fixes, Apps, Health, Team) uses SegmentedControl appearance="tabs",
 * which shares TabbedSubNav's classes (lib/appChrome TAB_*).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..')

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (name.endsWith('.tsx') && !/\.test\.tsx$/.test(name)) out.push(p)
  }
  return out
}

const rel = (p: string) => relative(SRC, p).split(sep).join('/')
const SEGMENTED = /<SegmentedControl(?:<[^>]*>)?([\s\S]*?)\/>/g

describe('section tabs (owner, 2026-12-06)', () => {
  it('draws every "… sections" control as underline tabs, not a boxed track', () => {
    const boxed: string[] = []
    for (const file of sourceFiles(SRC)) {
      const source = readFileSync(file, 'utf8')
      for (const m of source.matchAll(SEGMENTED)) {
        const attrs = m[1] ?? ''
        const label = /ariaLabel="([^"]*)"/.exec(attrs)?.[1] ?? ''
        if (label.endsWith(' sections') && !attrs.includes('appearance="tabs"')) boxed.push(`${rel(file)}: ${label}`)
      }
    }
    expect(boxed.sort()).toEqual([])
  })

  it('draws the hub views (/fixes, Apps, Health, Team) as underline tabs', () => {
    const source = readFileSync(join(SRC, 'components/PageHubView.tsx'), 'utf8')
    const controls = [...source.matchAll(SEGMENTED)].map((m) => m[1] ?? '')
    expect(controls.length).toBeGreaterThan(0)
    expect(controls.every((a) => a.includes('appearance="tabs"'))).toBe(true)
  })
})
