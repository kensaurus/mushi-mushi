#!/usr/bin/env node
/**
 * Console IA guard C2 (r13, "one job per view", rule 4): a disclosure that starts open holds no
 * form control and no code block. A setup form or a migration shown open by default buries the
 * page's next action under it (owner, 2026-12-07: "everything stacked on top of each other").
 *
 * Open by default: `<details open>` (any value but {false}), or any element given a `defaultOpen`
 * prop that is not {false} (Details, DisclosurePanel, FeatureExplainPanel, AppGroupSection, ...).
 * Inside it: CONTROL_TAGS or CODE_TAGS, directly or in this file's own components (one level).
 *
 * Run: pnpm check:disclosure-defaults. check-disclosure-defaults.test.mjs keeps it honest.
 */

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CODE_TAGS, CONTROL_TAGS, elements, lineAt, listTsx, localComponents, read, usesTags } from './ia-guards-lib.mjs'

/**
 * Open-by-default disclosures that held a form or code when this guard landed (2026-12-07). A
 * ratchet: a file's count may only go down, and each line says why it is still here.
 */
export const KNOWN = new Map([
  // Opens only after the person mints a key, to show it once; closed on every load.
  ['apps/admin/src/components/ops/OpsKeyRow.tsx', { count: 1, reason: 'opens after "Make a key" to show the new key once; closed on load' }],
  // Opens only while the person has unsaved edits in it, so the edits stay in view.
  ['apps/admin/src/components/pipeline/WhoPaysSection.tsx', { count: 1, reason: 'opens only while its own form has unsaved changes; closed on load' }],
  // Integrations is a setup page; when the Slack app install is unavailable, this webhook form is the only way in.
  ['apps/admin/src/components/integrations/SlackIntegrationCard.tsx', { count: 1, reason: 'the only setup path when the Slack app install is unavailable, on a setup page' }],
  // Rendered bare only after the fix row's own "Agent log" toggle asked for the log.
  ['apps/admin/src/components/fixes/ProposedFix.tsx', { count: 1, reason: 'bare body shows after the fix row "Agent log" toggle; the person asked for it' }],
  // Query is a workspace page: the SQL is the person's own query, and code is the job there.
  ['apps/admin/src/pages/QueryPage.tsx', { count: 1, reason: 'workspace page: a raw query shows its own SQL' }],
])

const OPEN_DETAILS = /(^|\s)open(\s*=\s*\{(?!\s*false\s*\})[^}]*\}|\s*=\s*["'][^"']*["']|(?=[\s/]|$))/
const DEFAULT_OPEN = /(^|\s)defaultOpen(\s*=\s*\{(?!\s*false\s*\})|\s*=\s*["']|(?=[\s/]|$))/

/**
 * A controlled `<details open={x} onToggle=…>` whose `x` starts as useState(false) is closed by
 * default: the person opens it.
 */
function startsClosed(src, attrs) {
  const id = attrs.match(/\bopen\s*=\s*\{\s*(\w+)\s*\}/)?.[1]
  if (!id || !/\bonToggle\b/.test(attrs)) return false
  return new RegExp(`\\[\\s*${id}\\s*,\\s*\\w+\\s*\\]\\s*=\\s*useState(<[^>]*>)?\\(\\s*false\\s*\\)`).test(src)
}

/** Every open-by-default disclosure in one file that holds a control or code: { line, holds }. */
export function scanFile(src) {
  const locals = localComponents(src)
  const out = []
  const candidates = [
    ...elements(src, 'details').filter((e) => OPEN_DETAILS.test(e.attrs) && !startsClosed(src, e.attrs)),
    ...[...new Set([...src.matchAll(/<([A-Z]\w*)(?=[\s>/][^>]*\bdefaultOpen\b)/g)].map((m) => m[1]))]
      .flatMap((tag) => elements(src, tag))
      .filter((e) => DEFAULT_OPEN.test(e.attrs)),
  ]
  for (const e of candidates) {
    const holds = [...usesTags(e.inner, [...CONTROL_TAGS, ...CODE_TAGS], locals)]
    if (e.tag === 'CodeBlock') holds.push('CodeBlock')
    if (holds.length) out.push({ line: lineAt(src, e.start), tag: e.tag, holds: holds.sort() })
  }
  return out.sort((a, b) => a.line - b.line)
}

/** The whole console: violations past the ratchet, and ratchet lines that no longer apply. */
export function checkDisclosureDefaults(root, known = KNOWN) {
  const files = listTsx(root)
  const found = new Map()
  for (const f of files) {
    const v = scanFile(read(root, f))
    if (v.length) found.set(f, v)
  }
  const violations = []
  for (const [f, v] of found) {
    const allowed = known.get(f)?.count ?? 0
    if (v.length > allowed) violations.push(...v.map((x) => `${f}:${x.line} <${x.tag}> open by default holds ${x.holds.join(', ')}`))
  }
  const stale = [...known].filter(([f, k]) => (found.get(f)?.length ?? 0) < k.count).map(([f]) => f)
  return { files: files.length, found, violations, stale }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const r = checkDisclosureDefaults(root)
  for (const v of r.violations) console.error(`✗ ${v}`)
  for (const f of r.stale) console.error(`✗ ${f}: fewer open disclosures than KNOWN allows. Lower its count in KNOWN.`)
  if (r.violations.length || r.stale.length) {
    console.error('\nA disclosure that starts open may not hold a form control or code (IA rule 4). Close it by default, or move the form to Settings / a drawer.')
    process.exit(1)
  }
  console.log(`✅ check-disclosure-defaults: ${r.files} files, no open-by-default form or code.`)
}
