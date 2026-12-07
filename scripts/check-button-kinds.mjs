#!/usr/bin/env node
/**
 * Every console `Btn` says what KIND of action it is (ADR 0130; owner, 2026-12-07: "every button is
 * in same color and same style"): `kind="save|fix|triage|run|send|bring|open|destructive|quiet"`,
 * or an `intent` that already names one. A button that only navigates (`to`, `href`) is `open`:
 * merging, messaging people or spending must never look like opening a page, or the reverse.
 *
 * A Btn whose own handler calls `window.open` or sets `window.location.href` leaves Mushi, so it says
 * `external` (the external-link icon); an `href` Btn gets the icon by itself.
 *
 * A ConfirmDialog with `tone="danger"` names its `confirmKind`: danger is not always a delete.
 *
 * HELD: screens being rewritten in r14. Anything goes there until their branches land.
 * KNOWN: buttons that are really rows, chips or inline links. A file's count may only go down.
 *
 * Run: pnpm check:button-kinds. check-button-kinds.test.mjs keeps it honest.
 */

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { elements, lineAt, listTsx, read } from './ia-guards-lib.mjs'

/** Path prefixes under apps/admin/src/ whose buttons get their kinds with the r14 rewrites. */
export const HELD = [
  'components/Layout.tsx',
  'components/credits/',
  'components/fixes/AgentVerdictChoices.tsx',
  'components/fixes/AskForChanges.tsx',
  'components/fixes/FixRowView.tsx',
  'components/fixes/WhoPays',
  'components/fullstack-audit/',
  'components/report-detail/',
  'components/reports/DispatchFix',
  'components/reports/FixTogether',
  'components/screens/',
  'components/security/',
  'components/settings/',
  'components/ux-runs/',
  'pages/CreditsPage.tsx',
  'pages/FixesPage.tsx',
  'pages/FullStackAuditPage.tsx',
  'pages/ReportDetailPage.tsx',
  'pages/ScreensPage.tsx',
  'pages/SecurityPage.tsx',
  'pages/SettingsPage.tsx',
]

export const KNOWN = new Map([
  ['components/AskMushiSidebar.tsx', 4],
  ['components/ci/CiPlacementSection.tsx', 1],
  ['components/integrations/PlatformIntegrationCard.tsx', 2],
  ['components/inventory/UserStoryMap.tsx', 1],
  ['components/mcp/McpSetupPanel.tsx', 1],
  ['components/onboarding/FirstDiagnosisScreen.tsx', 1],
  ['components/prompt-lab/PromptLabSnapshotStrip.tsx', 1],
  ['components/reports/DispatchPreflightBanner.tsx', 1],
  ['components/tester/TesterLayout.tsx', 1],
  ['components/timeline/TimelineControls.tsx', 1],
  ['components/ui/misc.tsx', 1],
  ['components/ui/page-first-step.tsx', 1],
  ['components/voice/VoiceRecorderCard.tsx', 1],
  ['pages/AntiGamingPage.tsx', 2],
  ['pages/ContentQualityPage.tsx', 1],
  ['pages/ExplorePage.tsx', 2],
  ['pages/FeatureBoardPage.tsx', 2],
  ['pages/FeedbackPage.tsx', 1],
  ['pages/JudgePage.tsx', 5],
  ['pages/LoginPage.tsx', 5],
  ['pages/MarketplacePage.tsx', 2],
  ['pages/OnboardingPage.tsx', 4],
  ['pages/OrganizationSettingsPage.tsx', 2],
  ['pages/PublicIntegrationsPage.tsx', 2],
  ['pages/QaCoveragePage.tsx', 2],
  ['pages/QueryPage.tsx', 4],
  ['pages/RepoPage.tsx', 1],
  ['pages/ReporterEmailLinkPage.tsx', 1],
  ['pages/SetupCopilotPage.tsx', 1],
  ['pages/SkillPipelinesPage.tsx', 3],
  ['pages/StoragePage.tsx', 1],
  ['pages/tester/TesterAppsPage.tsx', 1],
  ['pages/tester/TesterSettingsPage.tsx', 1],
  ['pages/tester/TesterSubmissionsPage.tsx', 1],
])

const KINDS = ['save', 'fix', 'triage', 'run', 'send', 'bring', 'open', 'destructive', 'quiet']
const SRC = 'apps/admin/src/'

/** Attributes written on the tag itself: text inside `{…}` values is blanked. */
function ownAttrs(attrs) {
  let depth = 0
  return [...attrs].map((c) => {
    if (c === '}') depth -= 1
    const out = depth > 0 ? ' ' : c
    if (c === '{') depth += 1
    return out
  }).join('')
}

/** Comments blanked, offsets kept: `<Btn>` in prose is not a button. */
const stripComments = (src) => src.replace(/\/\*[^]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, (m) => m.replace(/[^\n]/g, ' '))

/** Buttons with no kind, and links with a kind that does something, in one file. */
export function scanFile(source) {
  const src = stripComments(source)
  const plain = []
  const wrong = []
  for (const e of elements(src, 'Btn')) {
    const own = ownAttrs(e.attrs)
    const line = lineAt(src, e.start)
    const kind = own.match(/(?:^|\s)kind="([^"]*)"/)?.[1]
    if (!/(?:^|\s)(kind|intent)=/.test(own)) plain.push(line)
    if (kind !== undefined && !KINDS.includes(kind)) wrong.push(`${line} unknown kind "${kind}"`)
    // `_self` is a deeplink into the person's editor, not another site.
    if (/window\.open\((?![^)]*_self)|window\.location\.href\s*=/.test(e.attrs) && !/(?:^|\s)external(?:=|\s|$)/.test(own)) wrong.push(`${line} opens another site in its handler: add \`external\``)
    if (kind && kind !== 'open' && kind !== 'quiet' && /(?:^|\s)(to|href)=/.test(own)) wrong.push(`${line} kind="${kind}" on a link: it only opens something, so kind="open"`)
  }
  const danger = elements(src, 'ConfirmDialog').filter((e) => /(?:^|\s)tone=(?:"danger"|\{[^]*?'danger')/.test(e.attrs) && !/(?:^|\s)confirmKind=/.test(ownAttrs(e.attrs))).map((e) => lineAt(src, e.start))
  return { plain, wrong, danger }
}

export function checkButtonKinds(root, known = KNOWN, held = HELD) {
  const files = listTsx(root)
  const violations = []
  const lower = []
  let left = 0
  let waiting = 0
  for (const f of files) {
    const { plain, wrong, danger } = scanFile(read(root, f))
    violations.push(...wrong.map((w) => `${f}:${w}`))
    if (held.some((h) => f.startsWith(SRC + h))) { waiting += plain.length; continue }
    left += plain.length
    violations.push(...danger.map((l) => `${f}:${l} ConfirmDialog tone="danger" with no confirmKind`))
    const allowed = known.get(f.slice(SRC.length)) ?? 0
    if (plain.length > allowed) violations.push(...plain.map((l) => `${f}:${l} Btn with no kind (${plain.length}, allowed ${allowed})`))
    else if (plain.length < allowed) lower.push(`${f}: ${plain.length} left, KNOWN says ${allowed}`)
  }
  return { files: files.length, violations, lower, left, waiting }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = checkButtonKinds(resolve(dirname(fileURLToPath(import.meta.url)), '..'))
  for (const v of r.violations) console.error(`✗ ${v}`)
  if (r.violations.length) {
    console.error('\nGive the Btn a `kind` (apps/admin/src/lib/buttonKind.ts, ADR 0130): what it does, not how loud it is.')
    process.exit(1)
  }
  // A note, not a failure: a branch that removes a button must not go red for it.
  for (const l of r.lower) console.log(`note: ${l}. Lower its line.`)
  console.log(`✅ check-button-kinds: ${r.files} files; ${r.left} rows and inline links on the burndown, ${r.waiting} waiting for the r14 screens.`)
}
