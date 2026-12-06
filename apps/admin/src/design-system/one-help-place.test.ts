/**
 * One place for page help (owner, 2026-12-06).
 *
 * The owner, on /skills: the "How to run a skill on a bug · Details" block and the "Related: …" line
 * at the bottom of the page were help out of context, under an unrelated tab. Page help now lives
 * in one place: "How this page works" in the page header opens the help panel (What it is / How to
 * use it / the page's longer guide / Related pages). Read from the source:
 *
 *  1. Layout draws no page help under the content (the old RoutePageHelp is gone).
 *  2. The help body pieces (HelpSection, PageHelpBanner, relatedPageLinks) are used only by the
 *     help modules, plus the standalone reset-password screen, which has no console header.
 *  3. Every page guide (a component built on FeatureExplainPanel) is placed one of three ways:
 *     in the help panel (`helpExtra=`), as a top-of-page posture slot that shows only when the page
 *     needs it (`children:` in PagePosture), or beside the control it explains, listed below with
 *     its reason. A guide dropped at the foot of a page fails here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..')

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

const files = sourceFiles(SRC).map((p) => ({ path: relative(SRC, p).split(sep).join('/'), source: readFileSync(p, 'utf8') }))
const read = (path: string) => files.find((f) => f.path === path)!.source

/** The modules that make up the help panel and its body. */
const HELP_MODULES = new Set(['components/ui/help-popover.tsx', 'components/ui/page-help.tsx', 'components/PageHelpPanel.tsx', 'components/HelpSection.tsx'])

/** Outside the console shell: no page header, so its help stays on the screen. */
const STANDALONE: Record<string, string> = {
  'pages/ResetPasswordPage.tsx': 'the reset-password screen has no console header to open help from',
}

/** Guides kept beside the control they explain, with the reason. The list only shrinks. */
const IN_CONTEXT: Record<string, string> = {
  BillingSeatFaqCallout: 'on the Plans tab, under the seat meter it explains',
  OrgRoleGuideCard: 'on the Roster tab, above the member list whose roles it explains',
  QaProviderGuideCard: 'under "+ New test" on an empty Scheduled tests page: which runner to pick',
  FixesPipelineGuide: "inside the Fixes start card, beside the autofix choice it explains",
}

/** Components that render a FeatureExplainPanel: the page guides. */
const GUIDES = files
  .filter((f) => /<FeatureExplainPanel\b/.test(f.source) && f.path !== 'components/FeatureExplainPanel.tsx')
  .flatMap((f) => [...f.source.matchAll(/export function (\w+)/g)].map((m) => m[1]!))

describe('one place for page help (owner, 2026-12-06)', () => {
  it('Layout draws no page help under the content', () => {
    const layout = read('components/Layout.tsx')
    expect(layout).not.toMatch(/RoutePageHelp|PageRelatedRow|PageHelpBanner|<HelpSection\b/)
    expect(files.some((f) => f.path === 'components/RoutePageHelp.tsx')).toBe(false)
  })

  it('the help body pieces are used only by the help panel', () => {
    const users = (name: RegExp) =>
      files.filter((f) => !HELP_MODULES.has(f.path) && name.test(f.source)).map((f) => f.path)
    expect(users(/\bimport\b[^;]*\bHelpSection\b/)).toEqual([])
    expect(users(/\brelatedPageLinks\b/)).toEqual([])
    expect(users(/<PageHelpBanner\b/).filter((p) => !(p in STANDALONE))).toEqual([])
  })

  it('every page guide sits in the help panel, a top posture slot, or beside what it explains', () => {
    expect(GUIDES.length).toBeGreaterThan(10)
    const misplaced: string[] = []
    for (const f of files) {
      f.source.split('\n').forEach((line, i) => {
        for (const g of GUIDES) {
          if (!new RegExp(`<${g}\\b`).test(line)) continue
          if (f.path.startsWith('components/') && f.source.includes(`export function ${g}`)) continue
          const placed = /helpExtra=\{?\s*<|children:\s*\(?\s*<|autofixGuide=/.test(line) || /helpExtra=\{?\s*$|autofixGuide=\{?\s*$|children:\s*\(?\s*$/.test(f.source.split('\n')[i - 1] ?? '')
          if (!placed && !(g in IN_CONTEXT)) misplaced.push(`${f.path}:${i + 1} ${g}`)
        }
      })
    }
    expect(misplaced).toEqual([])
  })

  it('every guide kept in context still exists (the list only shrinks)', () => {
    for (const g of Object.keys(IN_CONTEXT)) expect(GUIDES, g).toContain(g)
  })
})
