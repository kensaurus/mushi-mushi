#!/usr/bin/env node
/**
 * FILE: scripts/check-first-load.mjs
 * PURPOSE: Console-wide first-load rule (report 24622a75). A page fails when it
 *          renders an open details panel, a code block over 20 lines, or a
 *          setup form outside Settings or a drawer.
 *
 * Security and Screens are enforced with no ratchet. Other pages that already
 * open a guide stay on KNOWN until their own pass. A count may only go down.
 *
 * Run: pnpm check:first-load. check-first-load.test.mjs keeps it honest.
 */

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { elements, lineAt, listTsx, read } from './ia-guards-lib.mjs'
import { checkStatusForms } from './check-status-forms.mjs'

const CODE_LINES = 20
const SKIP = /\/components\/ui\/|\/components\/CodePanel\.tsx$|\/components\/FeatureExplainPanel\.tsx$/
const ENFORCED = [
  'apps/admin/src/pages/SecurityPage.tsx',
  'apps/admin/src/pages/ScreensPage.tsx',
  'apps/admin/src/components/security/',
  'apps/admin/src/components/screens/',
]

/** Open panels that were already there. Not a pass for Security or Screens. */
export const OPEN_KNOWN = new Map([
  ['apps/admin/src/components/anomalies/AnomaliesDetectionGuide.tsx', 1],
  ['apps/admin/src/components/billing/BillingSeatFaqCallout.tsx', 1],
  ['apps/admin/src/components/ci/CiStatusBoard.tsx', 1],
  ['apps/admin/src/components/code-health/CodeHealthGuide.tsx', 1],
  ['apps/admin/src/components/compliance/ComplianceGuide.tsx', 1],
  ['apps/admin/src/components/cost/CostStageGuide.tsx', 1],
  ['apps/admin/src/components/drift/DriftSchemaGuide.tsx', 1],
  ['apps/admin/src/components/explore/ExploreAtlasGuide.tsx', 1],
  ['apps/admin/src/components/fixes/FixesPipelineGuide.tsx', 1],
  ['apps/admin/src/components/health/HealthProbesGuide.tsx', 1],
  ['apps/admin/src/components/home/HowThisWorks.tsx', 1],
  ['apps/admin/src/components/judge/JudgePipelineGuide.tsx', 1],
  ['apps/admin/src/components/mcp/McpConnectGuide.tsx', 1],
  ['apps/admin/src/components/pipeline/WhoPaysSection.tsx', 1],
  ['apps/admin/src/components/projects/ProjectsHubGuide.tsx', 1],
  ['apps/admin/src/components/prompt-lab/PromptLabGuide.tsx', 1],
  ['apps/admin/src/components/rewards/RewardsEconomyGuide.tsx', 1],
  ['apps/admin/src/components/sso/SsoProtocolGuide.tsx', 1],
  ['apps/admin/src/components/ux-runs/UxStartRunCard.tsx', 1],
  ['apps/admin/src/pages/DashboardPage.tsx', 1],
  ['apps/admin/src/pages/DesignPage.tsx', 1],
  ['apps/admin/src/pages/ExplorePage.tsx', 2],
  ['apps/admin/src/pages/RepoPage.tsx', 2],
  ['apps/admin/src/pages/tester/TesterLearnPage.tsx', 1],
])

/** Literal <pre> blocks over 20 lines that were already there. */
export const CODE_KNOWN = new Map([
  ['apps/admin/src/components/sdk-install/SdkInstallSnippetColumn.tsx', 1],
])

const BARE_OPEN = /(^|\s)open(?!\s*=)(?=[\s/>]|$)/
const OPEN_TRUE = /(^|\s)open\s*=\s*(?:\{\s*true\s*\}|"true"|'true'|"")/
const DEFAULT_OPEN = /(^|\s)defaultOpen(?!\s*=\s*\{\s*false\s*\})(?=[\s/>=]|$)/

export const enforced = (file) => ENFORCED.some((p) => file === p || file.startsWith(p))

/** Block comments become spaces, so a `<code>` in a comment is not a block. Line numbers stay. */
export function stripBlockComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
}

/** Scored groups used to render as an always-open section. They are a closed details. */
export function scoredGroupsStartClosed(gridSrc) {
  const openLine = gridSrc.split('\n').find((l) => l.includes('open={filter'))
  if (!openLine || /!\s*g\.collapsed/.test(openLine)) return false
  if (/if\s*\(\s*!g\.collapsed\s*\)/.test(gridSrc)) return false
  return gridSrc.includes('<details')
}

/** Open-on-first-load panels in one file: { line, kind }. */
export function scanOpen(src) {
  const clean = stripBlockComments(src)
  const out = []
  for (const e of elements(clean, 'details')) {
    if (BARE_OPEN.test(e.attrs) || OPEN_TRUE.test(e.attrs)) out.push({ line: lineAt(clean, e.start), kind: 'details' })
  }
  if (!clean.includes('defaultOpen')) return out
  const tags = new Set([...clean.matchAll(/<([A-Z]\w*)\b/g)].map((m) => m[1]))
  for (const tag of tags) {
    for (const e of elements(clean, tag)) {
      if (DEFAULT_OPEN.test(e.attrs)) out.push({ line: lineAt(clean, e.start), kind: tag })
    }
  }
  return out
}

/** <pre> blocks whose source is over 20 lines: their lines. */
export function scanLongCode(src) {
  const clean = stripBlockComments(src)
  return elements(clean, 'pre')
    .filter((e) => e.inner.split('\n').length > CODE_LINES)
    .map((e) => lineAt(clean, e.start))
}

function over(found, known, label) {
  const violations = []
  const stale = []
  for (const [file, hits] of found) {
    const allowed = enforced(file) ? 0 : (known.get(file) ?? 0)
    if (hits.length > allowed) violations.push(...hits.map((h) => `${file}:${h.line ?? h} ${label}`))
  }
  for (const [file, count] of known) {
    if (enforced(file)) violations.push(`${file}: Security and Screens are not ratcheted`)
    else if ((found.get(file)?.length ?? 0) < count) stale.push(file)
  }
  return { violations, stale }
}

export function checkFirstLoad(root, { openKnown = OPEN_KNOWN, codeKnown = CODE_KNOWN } = {}) {
  const files = listTsx(root)
  const open = new Map()
  const code = new Map()
  for (const file of files) {
    if (SKIP.test(file)) continue
    const src = read(root, file)
    const panels = scanOpen(src)
    const pres = scanLongCode(src)
    if (panels.length) open.set(file, panels)
    if (pres.length) code.set(file, pres)
  }
  const a = over(open, openKnown, 'open on first load')
  const b = over(code, codeKnown, `code block over ${CODE_LINES} lines`)
  const forms = checkStatusForms(root)
  const formViolations = []
  for (const route of ['/security', '/screens']) {
    for (const hit of forms.found.get(route) ?? []) formViolations.push(`${route}: setup form ${hit}`)
  }
  const grid = 'apps/admin/src/components/screens/ScreensGrid.tsx'
  const groups = scoredGroupsStartClosed(read(root, grid))
    ? []
    : [`${grid}: scored groups render open on first load`]
  return {
    files: files.length,
    violations: [...a.violations, ...b.violations, ...formViolations, ...groups],
    stale: [...a.stale, ...b.stale],
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const r = checkFirstLoad(root)
  for (const v of r.violations) console.error(`✗ ${v}`)
  for (const f of r.stale) console.error(`✗ ${f}: fewer hits than KNOWN allows. Lower its count.`)
  if (r.violations.length || r.stale.length) {
    console.error('\nFirst load: details start closed, code over 20 lines sits behind View with Copy, setup forms sit in Settings or a drawer.')
    process.exit(1)
  }
  console.log(`✅ check-first-load: ${r.files} files. Security and Screens start closed.`)
}
