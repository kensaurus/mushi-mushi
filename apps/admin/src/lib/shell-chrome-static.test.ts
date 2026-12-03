import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')

describe('shell chrome static contract', () => {
  it('Layout uses chrome-top-row on desktop sub-header without legacy py-1.5-only chrome', () => {
    const layout = readFileSync(resolve(root, 'components/Layout.tsx'), 'utf8')
    expect(layout).toContain('chrome-top-row')
    expect(layout).toMatch(/hidden md:flex chrome-top-row items-center/)
    expect(layout).not.toMatch(/hidden md:flex items-center gap-3 px-5 py-1\.5 border-b/)
  })

  it('TesterLayout mirrors chrome-top-row on sidebar brand and sub-header', () => {
    const tester = readFileSync(resolve(root, 'components/tester/TesterLayout.tsx'), 'utf8')
    expect(tester).toContain('chrome-top-row')
    expect(tester).toMatch(/hidden chrome-top-row items-center/)
  })

  it('ProjectSwitcher keeps status chips inline beside the trigger', () => {
    const project = readFileSync(resolve(root, 'components/ProjectSwitcher.tsx'), 'utf8')
    expect(project).toContain('HeaderContextChip')
    expect(project).toMatch(/inline-flex min-w-0 max-w-full items-center gap-1/)
    expect(project).not.toMatch(/flex-col items-end/)
    // The header carries no per-project status chips any more (console audit
    // 2026-10-20): "24 disagree" and "SDK" beside the project name meant
    // nothing to a newcomer; those numbers live on Home and Checks.
    expect(project).not.toMatch(/ActiveProjectStatusChip/)
  })

  it('OrgSwitcher uses HeaderContextChip with responsive density props', () => {
    const org = readFileSync(resolve(root, 'components/OrgSwitcher.tsx'), 'utf8')
    expect(org).toContain('HeaderContextChip')
    // Density is now carried by a constant-width icon rather than a kicker
    // word that had to be hidden below `lg` — strictly narrower at every
    // breakpoint, so the responsive-hide prop is no longer the mechanism.
    expect(org).toMatch(/icon=\{\s*<IconMembers\s*\/>\s*\}/)
    expect(org).toContain('badgeHiddenBelowXl')
  })

  it('header switchers spend no width on kicker words that force truncation', () => {
    const project = readFileSync(resolve(root, 'components/ProjectSwitcher.tsx'), 'utf8')
    // The favicon already conveys "project"; the word belongs in the tooltip.
    expect(project).not.toContain('kicker="Project"')
    // One app: the tooltip names it as an app (all-apps modes have their
    // own titles, so the chip takes a precomputed `chipTitle`). The words
    // live in `scopeChipTitle` (lib/projectScope.ts), which the switcher
    // feeds the open app's name.
    expect(project).toContain('title={chipTitle}')
    expect(project).toMatch(/scopeChipTitle\([^)]*active\.project_name\)/)
    const scope = readFileSync(resolve(root, 'lib/projectScope.ts'), 'utf8')
    expect(scope).toMatch(/return \{ name: appName, title: `App: \$\{appName\}` \}/)
  })

  it('chrome-top-row lives in @layer components so hidden md:flex wins on mobile', () => {
    const css = readFileSync(resolve(root, 'styles/components.css'), 'utf8')
    expect(css).toMatch(/@layer components\s*\{[^}]*\.chrome-top-row\s*\{/)
  })

  it('sidebar micro labels use text-2xs floor', () => {
    const micro = readFileSync(resolve(root, 'components/sidebar/SidebarMicroChrome.ts'), 'utf8')
    expect(micro).toContain('text-2xs')
    expect(micro).not.toContain('text-3xs')
  })

  it('privacy posture BYOK links use the SettingsPage tab query contract', () => {
    const posture = readFileSync(resolve(root, 'components/PrivacyPostureBadge.tsx'), 'utf8')
    expect(posture.match(/\/settings\?tab=byok/g)).toHaveLength(2)
    expect(posture).not.toContain('/settings?panel=byok')
  })

  // QA item 228: a <button> inside an <a> is invalid HTML and two tab stops.
  // Btn takes `to=` and renders a single styled link instead.
  it('chrome CTAs never nest a Btn inside a Link', () => {
    for (const file of ['components/FeedbackModal.tsx', 'components/hero-flow/HeroDetailPanel.tsx']) {
      const text = readFileSync(resolve(root, file), 'utf8')
      expect(text, file).not.toMatch(/<Link\b[^>]*>\s*<Btn\b/)
    }
  })

  it('sticky lead table columns unpin on phones so sort headers stay reachable', () => {
    const css = readFileSync(resolve(root, 'styles/components.css'), 'utf8')
    // Report 4e0c495a: a 34rem pinned summary covered Status/Severity/Conf./Action at 390px.
    expect(css).toMatch(
      /@media \(max-width: 639\.98px\)\s*\{\s*\.responsive-table\[data-sticky-lead="3"\] table thead th:nth-child\(-n\+3\),\s*\.responsive-table\[data-sticky-lead="3"\] table tbody td:nth-child\(-n\+3\)\s*\{\s*position: static;/,
    )
  })

  // QA item 227: the DAV evidence note linked a repo and section that do not exist.
  it('hero detail panel links no unknown GitHub org', () => {
    const panel = readFileSync(resolve(root, 'components/hero-flow/HeroDetailPanel.tsx'), 'utf8')
    expect(panel).not.toContain('github.com/kensa-dev')
  })
})
