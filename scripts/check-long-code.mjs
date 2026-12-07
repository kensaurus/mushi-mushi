#!/usr/bin/env node
/**
 * Console IA guard C3 (r13, "one job per view", rule 6): code is shown through a primitive that
 * collapses it (CodeBlock, CodePanel, CodeValue, LogBlock), never as a raw `<pre>` of dynamic
 * text. A raw block grows with its data: Security's proposed migration printed hundreds of SQL
 * lines inline (owner shots, 2026-12-07).
 *
 * A raw `<pre>` whose content has a `{...}` expression, outside the primitive files, is a finding.
 * The runtime half (C3b, page-layout harness) checks the rendered result: no visible code block
 * over 20 lines without a collapse, on every route.
 *
 * Run: pnpm check:long-code. check-long-code.test.mjs keeps it honest.
 */

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { elements, lineAt, listTsx, read } from './ia-guards-lib.mjs'

/** Where a raw `<pre>` is the implementation: the primitives themselves. */
export const PRIMITIVE_FILES = new Set([
  'apps/admin/src/components/ui/fields.tsx',
  'apps/admin/src/components/CodePanel.tsx',
  'apps/admin/src/components/ui/CodeBlock.tsx',
])

/**
 * The burndown, not exemptions: raw blocks that were already there when this guard landed
 * (2026-12-07), each with the release that moves it onto CodeBlock (r13: the Security exemplar;
 * r14: the rest, page by page with the audit table). A file's count may only go down.
 */
export const KNOWN = new Map([
  ['apps/admin/src/components/RevealedKeyCard.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/SdkNativeConnectivityCard.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/ci/CiJobDebug.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/ci/CiSections.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/design/DesignChangePreview.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/dlq/QueueItemCard.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/explore/ExploreSearchBar.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/fixes/FixErrorPanel.tsx', { count: 2, wave: 'r14' }],
  ['apps/admin/src/components/fixes/ProposedFix.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/integrations/ClaudeCodeSetupPanel.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/integrations/CodebaseIndexCard.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/integrations/DeploymentReadinessCard.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/inventory/ActionDetailDrawer.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/inventory/DiscoveryTab.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/journeys/JourneyFindings.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/marketplace/DispatchTable.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/mcp/McpSetupPanel.tsx', { count: 2, wave: 'r14' }],
  ['apps/admin/src/components/ops/OpsKeyRow.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/portfolio/ActionsCard.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/portfolio/ResourceCsvImport.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/prompt-lab/PromptDiffModal.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/query/QueryResultsTable.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/recipe/RecipeDetailValue.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/releases/StoreUploadCards.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/report-detail/FixWithAgentPanel.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/report-detail/ReportPdcaStory.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/report-detail/ReportPipelineStrip.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/report-detail/SentryContextPanel.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/rewards/tabs/panels.tsx', { count: 2, wave: 'r14' }],
  ['apps/admin/src/components/sdk-install/SdkInstallSnippetColumn.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/components/security/AiProbesSection.tsx', { count: 1, wave: 'r13' }],
  ['apps/admin/src/components/ux-runs/UxSurfaceDetail.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/pages/CompliancePage.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/pages/ContentQualityDetailPage.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/pages/DriftPage.tsx', { count: 2, wave: 'r14' }],
  ['apps/admin/src/pages/InventoryPage.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/pages/LessonsPage.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/pages/QaCoveragePage.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/pages/QueryPage.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/pages/ReleasesPage.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/pages/SecurityPage.tsx', { count: 1, wave: 'r13' }],
  ['apps/admin/src/pages/SetupGatePage.tsx', { count: 1, wave: 'r14' }],
  ['apps/admin/src/pages/SkillPipelinesPage.tsx', { count: 1, wave: 'r14' }],
])

/** Raw dynamic `<pre>` blocks in one file: their lines. */
export function scanFile(src) {
  return elements(src, 'pre').filter((e) => /\{/.test(e.inner)).map((e) => lineAt(src, e.start))
}

/** The release being built: its burndown lines are due, so they fail until moved onto CodeBlock. */
export const DUE = 'r13'

export function checkLongCode(root, known = KNOWN, due = DUE) {
  const files = listTsx(root)
  const found = new Map()
  for (const f of files) {
    if (PRIMITIVE_FILES.has(f)) continue
    const lines = scanFile(read(root, f))
    if (lines.length) found.set(f, lines)
  }
  const violations = []
  for (const [f, lines] of found) {
    if (lines.length > (known.get(f)?.count ?? 0)) violations.push(...lines.map((l) => `${f}:${l} raw <pre> of dynamic text`))
  }
  for (const [f, k] of known) if (k.wave === due && found.has(f)) violations.push(...found.get(f).map((l) => `${f}:${l} raw <pre> of dynamic text, due in ${due}`))
  const stale = [...known].filter(([f, k]) => (found.get(f)?.length ?? 0) < k.count).map(([f]) => f)
  return { files: files.length, found, violations, stale }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const r = checkLongCode(root)
  for (const v of r.violations) console.error(`✗ ${v}`)
  for (const f of r.stale) console.error(`✗ ${f}: fewer raw blocks than KNOWN allows. Lower or remove its line in KNOWN.`)
  if (r.violations.length || r.stale.length) {
    console.error('\nShow code with CodeBlock (collapsed, Copy, "Show all N lines"), not a raw <pre> (IA rule 6).')
    process.exit(1)
  }
  const left = [...r.found.values()].reduce((n, l) => n + l.length, 0)
  console.log(`✅ check-long-code: ${r.files} files; ${left} raw blocks left on the burndown.`)
}
