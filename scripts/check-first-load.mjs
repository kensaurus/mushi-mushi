#!/usr/bin/env node
/**
 * FILE: scripts/check-first-load.mjs
 * PURPOSE: Console first-load rule (report 24622a75). A page fails when it
 *          renders an open details panel, more than 20 lines of visible code,
 *          or a setup form on a status route outside a drawer.
 *
 * Open panels: literal open attributes, and open state that starts true
 * (useState(true), a parameter default, a section's defaultOpen: true).
 * Code: rendered lines of a <pre> that is on screen. A block behind a closed
 * details or a view that starts closed does not count. A one-line {expr} is
 * measured when the route is rendered, not by how many lines the source has.
 * Setup forms: every status route. Settings and drawers are allowed. Each
 * allowance names one element, so a new one in the same file fails.
 * Security and Screens have no allowance.
 *
 * Run: pnpm check:first-load. check-first-load.test.mjs keeps it honest.
 */

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { elements, lineAt, listTsx, read } from './ia-guards-lib.mjs'
import { controlsIn, moduleGraph, navEntries, routeModules } from './check-status-forms.mjs'

export const CODE_LINES = 20
const SKIP = /\/components\/ui\/|\/components\/CodePanel\.tsx$|\/components\/FeatureExplainPanel\.tsx$/
const ENFORCED = [
  'apps/admin/src/pages/SecurityPage.tsx',
  'apps/admin/src/pages/ScreensPage.tsx',
  'apps/admin/src/components/security/',
  'apps/admin/src/components/screens/',
]
/** Status routes with no allowance, whatever the maps below say. */
const STRICT_ROUTES = new Set(['/security', '/screens'])
const SRC = 'apps/admin/src'

export const enforced = (file) => ENFORCED.some((p) => file === p || file.startsWith(p))

/**
 * Panels that already start open. The key is the element, so a different panel
 * in the same file fails. Security and Screens are not in this map.
 */
export const OPEN_ALLOWED = new Map([
  // The sidebar sections are the navigation, and they stay open.
  ['apps/admin/src/components/Layout.tsx <AnimatedDisclosure> open={isExpanded}', 1],
  // Design passes compact, so this breakdown is closed on the page. The component's own default is open.
  ['apps/admin/src/components/design/DeviancePanel.tsx <details> open={!compact} How the score is made, per rule', 1],
  // The first guide section starts open.
  ['apps/admin/src/pages/tester/TesterLearnPage.tsx <TesterGuideAccordion> defaultOpen={section.defaultOpen} {section.title}', 1],
])

/** Visible literal code blocks already over 20 lines, named by their first line. */
export const CODE_ALLOWED = new Map([])

/**
 * Setup forms already on a status route, named by route, file and the
 * attributes that tell one control from another. A new control fails.
 * The number is how many of that exact control were there (2026-12-09).
 */
export const FORM_ALLOWED = new Map([
  ["/ci apps/admin/src/components/ci/CiCostFixRollout.tsx <input> type=\"checkbox\" aria-label={`${KIND_LABEL[i.kind] ?? i.kind} in ${i.workflowPath}`}", 1],
  ["/ci apps/admin/src/components/ci/CiCostFixRollout.tsx <input> type=\"checkbox\" aria-label={`All fixes in ${repo.repo}`}", 1],
  ["/ci apps/admin/src/components/ci/CiPlacementSection.tsx <Input> placeholder=\"my-runner\" label=\"Runner label\"", 1],
  ["/ci apps/admin/src/components/ci/CiPlacementSection.tsx <input> type=\"radio\" name={`${groupId}-choice`}", 3],
  ["/ci apps/admin/src/components/ci/CiPlacementSection.tsx <input> type=\"radio\" name={`${groupId}-profile`}", 1],
  ["/ci apps/admin/src/components/ci/CiPlacementSection.tsx <SelectField> label=\"Switch back after\"", 1],
  ["/ci apps/admin/src/components/ci/CiPlacementSection.tsx <SelectField> label=\"Variable\"", 1],
  ["/content apps/admin/src/pages/ContentQualityPage.tsx <input> type=\"checkbox\" aria-label=\"Select every row on this page\"", 1],
  ["/content apps/admin/src/pages/ContentQualityPage.tsx <input> type=\"checkbox\" aria-label={`Select ${label}`}", 1],
  ["/credits apps/admin/src/components/credits/CursorLevers.tsx <Toggle> label=\"Fix open bugs before the credits expire\"", 1],
  ["/credits apps/admin/src/components/credits/CursorLevers.tsx <Toggle> label=\"Send fix-first pull requests back to an agent\"", 1],
  ["/credits apps/admin/src/components/credits/FirecrawlLevers.tsx <Input> type=\"url\" placeholder=\"https://your-app.example\" label=\"Live site address\"", 1],
  ["/credits apps/admin/src/components/credits/FirecrawlLevers.tsx <Toggle> label=\"Watch the live site daily\"", 1],
  ["/credits apps/admin/src/components/credits/SearchRankControl.tsx <form>", 1],
  ["/credits apps/admin/src/components/credits/SearchRankControl.tsx <Textarea> id={`rank-keywords-${projectId}`} label=\"Keywords, one per line; add @JP, @TH … for another country (default US); at most 10\"", 1],
  ["/credits apps/admin/src/components/credits/SiteAuditControl.tsx <select> aria-label=\"Pages per audit\"", 1],
  ["/credits apps/admin/src/components/credits/SiteAuditControl.tsx <Toggle> label={ !on ? `Audit links, accessibility and translations ${cadencePhrase(audit?.cadence_days ?? 7)}` : 'Audit links, accessibility and translations' }", 1],
  ["/credits apps/admin/src/components/credits/SkillRunsCard.tsx <Input> placeholder=\"e.g. the /settings pages, the checkout flow, src/components/cards\" label=\"What to work on\"", 1],
  ["/credits apps/admin/src/components/credits/SkillRunsCard.tsx <SelectField> label=\"App\"", 1],
  ["/credits apps/admin/src/components/credits/SkillRunsCard.tsx <SelectField> label=\"Rounds at most\"", 1],
  ["/credits apps/admin/src/components/credits/SkillRunsCard.tsx <SelectField> label=\"Run on\"", 1],
  ["/credits apps/admin/src/components/credits/SkillRunsCard.tsx <SelectField> label=\"Skill\"", 1],
  ["/credits apps/admin/src/components/credits/SkillRunsCard.tsx <Toggle> label=\"Merge each round when the AI review approves and CI passes\"", 1],
  ["/design apps/admin/src/components/design/DesignActionsCard.tsx <input>", 1],
  ["/design apps/admin/src/components/design/DesignActionsCard.tsx <Toggle> label=\"Fail mushi recipe check --push above the threshold\"", 1],
  ["/design apps/admin/src/components/design/DesignActionsCard.tsx <Toggle> label=\"Start a fix for new drift above the threshold\"", 1],
  ["/design apps/admin/src/components/design/DesignRulesConfig.tsx <input> placeholder=\"button=Btn, a=Link\"", 1],
  ["/design apps/admin/src/components/design/DesignRulesConfig.tsx <input> placeholder=\"comma separated\" aria-label={`${ruleLabel(rule.id)} allowed values, comma separated`}", 1],
  ["/design apps/admin/src/components/design/DesignRulesConfig.tsx <input> placeholder=\"e.g. src/legacy/**\" aria-label={`${ruleLabel(rule.id)} skipped file globs, comma separated`}", 1],
  ["/design apps/admin/src/components/design/DesignRulesConfig.tsx <select> aria-label={`${ruleLabel(rule.id)} severity`}", 1],
  ["/design apps/admin/src/components/design/DesignRulesConfig.tsx <Toggle>", 1],
  ["/design apps/admin/src/components/design/DuplicateDirectionForm.tsx <form>", 1],
  ["/design apps/admin/src/components/design/DuplicateDirectionForm.tsx <Input> placeholder={`${source.displayName} v2`} id={`dup-display-${source.name}`} label=\"Display name (optional)\"", 1],
  ["/design apps/admin/src/components/design/DuplicateDirectionForm.tsx <Input> placeholder={`${source.name}-v2`} id={`dup-name-${source.name}`} label=\"New folder name\"", 1],
  ["/design apps/admin/src/components/design/TokenEditor.tsx <form>", 1],
  ["/design apps/admin/src/components/design/TokenEditor.tsx <Input> id={`token-edit-${token.path}`} label={`New value for ${token.path}`}", 1],
  ["/design apps/admin/src/components/design/TokenEditor.tsx <input> type=\"color\" aria-label={`Pick a colour for ${token.path}`}", 1],
  ["/first-user-test apps/admin/src/components/ux-runs/FreshEyesPanel.tsx <Input> placeholder=\"e.g. Your dashboard\" label=\"Done when the page shows (optional)\"", 1],
  ["/first-user-test apps/admin/src/components/ux-runs/FreshEyesPanel.tsx <Input> placeholder=\"https://your-app.com\" label=\"Start page\"", 1],
  ["/first-user-test apps/admin/src/components/ux-runs/FreshEyesPanel.tsx <Input> placeholder={DEFAULT_FRESH_EYES_GOAL} label=\"What a new visitor came to do\"", 1],
  ["/fullstack-audit apps/admin/src/components/code-health/KnownHolesCard.tsx <select>", 1],
  ["/inventory apps/admin/src/components/inventory/CrawlerSettingsCard.tsx <input> type=\"checkbox\"", 2],
  ["/inventory apps/admin/src/components/inventory/CrawlerSettingsCard.tsx <input> type=\"text\" placeholder=\".example.com\"", 1],
  ["/inventory apps/admin/src/components/inventory/CrawlerSettingsCard.tsx <input> type=\"text\" placeholder=\"sb-access-token\"", 1],
  ["/inventory apps/admin/src/components/inventory/CrawlerSettingsCard.tsx <input> type=\"url\" placeholder=\"https://prod.example.com\"", 1],
  ["/inventory apps/admin/src/components/inventory/CrawlerSettingsCard.tsx <input> type=\"url\" placeholder=\"https://your-app.example.com\"", 1],
  ["/inventory apps/admin/src/components/inventory/CrawlerSettingsCard.tsx <textarea> placeholder=\"eyJhbGciOi…\"", 2],
  ["/inventory apps/admin/src/components/inventory/DiscoveryTab.tsx <form>", 1],
  ["/inventory apps/admin/src/components/inventory/DiscoveryTab.tsx <input> type=\"checkbox\"", 1],
  ["/inventory apps/admin/src/components/inventory/DiscoveryTab.tsx <Input> type=\"number\"", 1],
  ["/inventory apps/admin/src/components/inventory/DiscoveryTab.tsx <Input> type=\"url\" placeholder=\"https://your-app.vercel.app\" id=\"map-live-url\"", 1],
  ["/inventory apps/admin/src/components/inventory/DiscoveryTab.tsx <select>", 1],
  ["/inventory apps/admin/src/components/inventory/InventoryYamlDropzone.tsx <input> type=\"file\" aria-label=\"inventory.yaml file\"", 1],
  ["/inventory apps/admin/src/components/inventory/SiteWatchCard.tsx <form>", 1],
  ["/inventory apps/admin/src/components/inventory/SiteWatchCard.tsx <Input> type=\"number\" label=\"Pages per check\"", 1],
  ["/inventory apps/admin/src/components/inventory/SiteWatchCard.tsx <Input> type=\"url\" placeholder=\"https://your-app.com\" label=\"Live site address\"", 1],
  ["/journeys apps/admin/src/components/journeys/JourneyControls.tsx <input> type=\"url\" placeholder=\"https://your-app.com\" aria-label=\"Your live site address\"", 1],
  ["/recipe apps/admin/src/components/recipe/RecipeChangeForms.tsx <Checkbox> label=\"GitHub Actions\"", 1],
  ["/recipe apps/admin/src/components/recipe/RecipeChangeForms.tsx <Checkbox> label=\"Runtime (not checked)\"", 1],
  ["/recipe apps/admin/src/components/recipe/RecipeChangeForms.tsx <Checkbox> label={`Also list the names in ${ENV_EXAMPLE_PATH}`}", 1],
  ["/recipe apps/admin/src/components/recipe/RecipeChangeForms.tsx <input> placeholder=\"300\" aria-label={`Budget ${i + 1} limit`}", 1],
  ["/recipe apps/admin/src/components/recipe/RecipeChangeForms.tsx <input> placeholder=\"bundle.web.gzip_kb\" aria-label={`Budget ${i + 1} metric`}", 1],
  ["/recipe apps/admin/src/components/recipe/RecipeChangeForms.tsx <input> placeholder=\"dead_handler\" aria-label={`Cadence ${i + 1} gate`}", 1],
  ["/recipe apps/admin/src/components/recipe/RecipeChangeForms.tsx <input> placeholder=\"GitHub environments, e.g. production, preview\" aria-label={`GitHub environments for ${row.name || `env name ${i + 1}`}`}", 1],
  ["/recipe apps/admin/src/components/recipe/RecipeChangeForms.tsx <input> placeholder=\"NEXT_PUBLIC_MUSHI_PROJECT_ID\" aria-label={`Env name ${i + 1}`}", 1],
  ["/recipe apps/admin/src/components/recipe/RecipeChangeForms.tsx <input> placeholder=\"P1D\" aria-label={`Cadence ${i + 1} duration`}", 1],
  ["/recipe apps/admin/src/components/recipe/RecipeChangeForms.tsx <textarea> placeholder={'schema_version: 2\\npages:\\n - id: home\\n path: /'} aria-label={path}", 1],
  ["/releases apps/admin/src/components/portfolio/StoreReviewsPanel.tsx <input> type=\"checkbox\"", 1],
  ["/releases apps/admin/src/components/portfolio/StoreReviewsPanel.tsx <select>", 1],
  ["/releases apps/admin/src/components/releases/AutoReleaseCard.tsx <Toggle>", 1],
  ["/releases apps/admin/src/components/releases/ReleaseKitBuilder.tsx <input> type=\"file\" aria-label=\"Choose a device recording\"", 1],
  ["/releases apps/admin/src/components/releases/ReleaseKitBuilder.tsx <Textarea> label=\"What the video says (one line each)\"", 1],
  ["/releases apps/admin/src/components/releases/ReleaseKitBuilder.tsx <Toggle> label=\"Record clips for release kits\"", 1],
  ["/releases apps/admin/src/components/releases/SecurityProofPanel.tsx <form>", 1],
  ["/releases apps/admin/src/components/releases/SecurityProofPanel.tsx <Input> placeholder=\"4d193533\" label=\"Release commit\"", 1],
  ["/releases apps/admin/src/components/releases/StoreUploadCards.tsx <Checkbox> label=\"Replace the images of this type for this language\"", 1],
  ["/releases apps/admin/src/components/releases/StoreUploadCards.tsx <Checkbox> label={`${KIND_LABEL[a.kind]} · ${a.label ?? a.storage_path.split('/').pop()}`}", 1],
  ["/releases apps/admin/src/components/releases/StoreUploadCards.tsx <Input> label=\"Language\"", 1],
  ["/releases apps/admin/src/components/releases/StoreUploadCards.tsx <Input> placeholder=\"https://www.youtube.com/watch?v=…\" label=\"YouTube URL of the published video\"", 1],
  ["/releases apps/admin/src/components/releases/StoreUploadCards.tsx <SelectField> label=\"What\"", 1],
  ["/releases apps/admin/src/components/releases/StoreUploadCards.tsx <SelectField> label={form.action === 'upload_listing_images' ? 'Image type' : 'Device'}", 1],
  ["/releases apps/admin/src/components/support/FulfilledTicketsPicker.tsx <input> type=\"checkbox\"", 1],
  ["/releases apps/admin/src/pages/ReleasesPage.tsx <Input> placeholder=\"1.2.3\" label=\"Version\"", 1],
  ["/releases apps/admin/src/pages/ReleasesPage.tsx <Input> placeholder=\"Performance update\" label=\"Title (optional)\"", 1],
  ["/releases apps/admin/src/pages/ReleasesPage.tsx <Input> type=\"number\" label=\"Report window (days)\"", 1],
])

const FORM_ATTRS = ['type', 'name', 'placeholder', 'aria-label', 'id', 'role', 'label']
/** Tags whose `open` prop is a disclosure. Modal, Drawer, Tooltip and Button also take `open`. */
const PANEL_TAGS = new Set([
  'details',
  'Details',
  'DisclosurePanel',
  'FeatureExplainPanel',
  'AppGroupSection',
  'AnimatedDisclosure',
  'TesterGuideAccordion',
])

/** Block comments become spaces, so a tag in a comment is not an element. Line numbers stay. */
export function stripBlockComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
}

function isIdentChar(c) {
  return !!c && /[A-Za-z0-9_$]/.test(c)
}

function skipString(src, i) {
  const q = src[i]
  const start = i
  i += 1
  if (q === '`') {
    while (i < src.length) {
      if (src[i] === '\\') { i += 2; continue }
      if (src[i] === '`') return i + 1
      if (src[i] === '$' && src[i + 1] === '{') {
        const end = matchBracket(src, i + 1, '{', '}')
        i = end < 0 ? src.length : end + 1
        continue
      }
      i += 1
    }
    return src.length
  }
  while (i < src.length && src[i] !== q) {
    if (src[i] === '\\') { i += 2; continue }
    if (src[i] === '\n') return i
    i += 1
  }
  return Math.min(src.length, i + 1)
}

function matchBracket(src, open, left, right) {
  if (src[open] !== left) return -1
  let depth = 0
  for (let i = open; i < src.length; i += 1) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i)
      if (nl < 0) return -1
      i = nl
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end < 0 ? src.length : end + 1
      continue
    }
    if (c === '"' || c === "'" || c === '`') { i = skipString(src, i) - 1; continue }
    if (c === left) depth += 1
    else if (c === right && --depth === 0) return i
  }
  return -1
}

function stripLineComments(src) {
  let out = ''
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const n = skipString(src, i)
      out += src.slice(i, n)
      i = n - 1
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i)
      const end = nl < 0 ? src.length : nl
      out += ' '.repeat(end - i)
      i = end - 1
      continue
    }
    out += c
  }
  return out
}

function cleanSrc(src) {
  return stripLineComments(stripBlockComments(src))
}

/** Function bodies: the `{...}` range and the parameter text. */
export function functionScopes(src) {
  const scopes = []
  const stack = []
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 1; continue }
    if (c === '"' || c === "'" || c === '`') { i = skipString(src, i) - 1; continue }
    if (src.startsWith('function', i) && !isIdentChar(src[i - 1]) && !isIdentChar(src[i + 8])) {
      const paren = src.indexOf('(', i)
      if (paren < 0) continue
      const endParen = matchBracket(src, paren, '(', ')')
      if (endParen < 0) continue
      let j = endParen + 1
      while (/\s/.test(src[j] ?? '')) j += 1
      if (src[j] === ':') j = skipType(src, j + 1)
      while (/\s/.test(src[j] ?? '')) j += 1
      if (src[j] === '{') stack.push({ kind: 'fn', header: src.slice(paren + 1, endParen), bodyStart: j })
      i = j
      continue
    }
    if (c === '=' && src[i + 1] === '>') {
      let j = i + 2
      while (/\s/.test(src[j] ?? '')) j += 1
      if (src[j] === '{') {
        stack.push({ kind: 'fn', header: paramsBeforeArrow(src, i), bodyStart: j })
        i = j
      } else i += 1
      continue
    }
    if (c === '{') { stack.push({ kind: 'brace', bodyStart: i }); continue }
    if (c === '}') {
      const top = stack.pop()
      if (top?.kind === 'fn') scopes.push({ bodyStart: top.bodyStart, end: i + 1, header: top.header })
    }
  }
  return scopes
}

function skipType(src, i) {
  let angle = 0
  let paren = 0
  let brace = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') { i = skipString(src, i); continue }
    if (c === '<') angle += 1
    else if (c === '>') angle = Math.max(0, angle - 1)
    else if (c === '(') paren += 1
    else if (c === ')') paren = Math.max(0, paren - 1)
    else if (c === '{') {
      if (angle === 0 && paren === 0 && brace === 0) return i
      brace += 1
    } else if (c === '}') brace = Math.max(0, brace - 1)
    i += 1
  }
  return i
}

function paramsBeforeArrow(src, arrow) {
  let j = arrow - 1
  while (j >= 0 && /\s/.test(src[j])) j -= 1
  if (src[j] === ')') {
    let depth = 0
    for (let i = j; i >= 0; i -= 1) {
      if (src[i] === ')') depth += 1
      else if (src[i] === '(' && --depth === 0) return src.slice(i + 1, j)
    }
  }
  return ''
}

function readExpr(src, i) {
  const start = i
  let depth = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') { i = skipString(src, i); continue }
    if (c === '(' || c === '{' || c === '[') depth += 1
    else if (c === ')' || c === '}' || c === ']') {
      if (depth === 0) break
      depth -= 1
    } else if (c === ',' && depth === 0) break
    else if (c === ';' && depth === 0) break
    else if (c === '\n' && depth === 0) {
      const sofar = src.slice(start, i).trim()
      const rest = src.slice(i + 1)
      if (!/(&&|\|\||[?:.=(,])$/.test(sofar) && !/^\s*(&&|\|\||[?:])/.test(rest)) break
    }
    i += 1
  }
  return src.slice(start, i).trim()
}

function foreignScope(scopes, index, at) {
  return scopes.some((s) => index >= s.bodyStart && index < s.end && !(at >= s.bodyStart && at < s.end))
}

function paramInit(header, name) {
  const re = new RegExp(`(?:^|[,{])\\s*${name}\\s*=\\s*`)
  const m = re.exec(header)
  if (!m) return null
  return readExpr(header, m.index + m[0].length)
}

/** The initializer text of `name` in scope at `at`, or null. */
export function bindingInit(src, name, at) {
  const scopes = functionScopes(src)
  const re = new RegExp(`(?:const|let|var)\\s+(?:\\[\\s*${name}\\s*,\\s*[A-Za-z_$][\\w$]*\\s*\\]\\s*=\\s*useState\\b|${name}\\s*=)`, 'g')
  let best = null
  let bestAt = -1
  for (const m of src.matchAll(re)) {
    if (m.index >= at || foreignScope(scopes, m.index, at)) continue
    if (m.index < bestAt) continue
    const from = src.slice(m.index)
    if (from.startsWith('const [') || from.startsWith('let [') || from.startsWith('var [')) {
      const us = /useState\b/.exec(from)
      if (!us) continue
      let i = us.index + us[0].length
      while (/\s/.test(from[i] ?? '')) i += 1
      if (from[i] === '<') {
        const end = matchBracket(from, i, '<', '>')
        i = end < 0 ? i : end + 1
      }
      while (/\s/.test(from[i] ?? '')) i += 1
      if (from[i] !== '(') continue
      best = readExpr(from, i + 1)
      bestAt = m.index
    } else {
      const eq = from.indexOf('=')
      best = readExpr(from, eq + 1)
      bestAt = m.index
    }
  }
  if (best != null) return best
  const chain = scopes.filter((s) => at >= s.bodyStart && at < s.end).sort((a, b) => (a.end - a.bodyStart) - (b.end - b.bodyStart))
  for (const s of chain) {
    const p = paramInit(s.header, name)
    if (p != null) return p
  }
  return null
}

function unwrap(expr) {
  let e = expr.trim().replace(/\s+as\s+[A-Za-z_$][\w$<>,\s|&]*$/, '').trim()
  while (e.startsWith('(') && e.endsWith(')')) {
    const end = matchBracket(e, 0, '(', ')')
    if (end !== e.length - 1) break
    e = e.slice(1, -1).trim()
  }
  return e
}

function splitTop(expr, op) {
  const parts = []
  let start = 0
  let depth = 0
  for (let i = 0; i < expr.length; i += 1) {
    const c = expr[i]
    if (c === '"' || c === "'" || c === '`') { i = skipString(expr, i) - 1; continue }
    if (c === '(' || c === '{' || c === '[') depth += 1
    else if (c === ')' || c === '}' || c === ']') depth = Math.max(0, depth - 1)
    else if (depth === 0 && expr.startsWith(op, i)) {
      const prev = expr[i - 1]
      const next = expr[i + op.length]
      if ((op === '===' || op === '!==' || op === '==' || op === '!=') && (prev === '=' || prev === '!' || next === '=')) continue
      parts.push(expr.slice(start, i))
      i += op.length - 1
      start = i + 1
    }
  }
  if (!parts.length) return null
  parts.push(expr.slice(start))
  return parts
}

function lit(expr) {
  if (expr === 'true') return { t: 'bool', v: true }
  if (expr === 'false') return { t: 'bool', v: false }
  if (expr === 'null') return { t: 'null' }
  if (expr === 'undefined') return { t: 'undef' }
  if (/^-?\d+(\.\d+)?$/.test(expr)) return { t: 'num', v: Number(expr) }
  const s = expr.match(/^(['"])([\s\S]*)\1$/)
  if (s) return { t: 'str', v: s[2] }
  return null
}

function truthy(v) {
  if (!v) return false
  if (v.t === 'bool') return v.v
  if (v.t === 'num') return v.v !== 0
  if (v.t === 'str') return v.v.length > 0
  return false
}

function falsy(v) {
  if (!v) return false
  if (v.t === 'bool') return !v.v
  if (v.t === 'null' || v.t === 'undef') return true
  if (v.t === 'num') return v.v === 0
  if (v.t === 'str') return v.v.length === 0
  return false
}

/**
 * What `expr` is on first render: a bool, null, a string or a number.
 * null means the expression is not known from the source.
 */
export function evalExpr(src, expr, at, seen = new Set()) {
  const e = unwrap(expr)
  if (!e) return null
  const literal = lit(e)
  if (literal) return literal
  if (e.startsWith('!')) {
    const inner = evalExpr(src, e.slice(1), at, seen)
    if (inner?.t !== 'bool') return null
    return { t: 'bool', v: !inner.v }
  }
  const tern = splitTop(e, '?')
  if (tern && tern.length === 2 && splitTop(tern[1], ':')) {
    const [a, rest] = tern
    const [b, c] = splitTop(rest, ':')
    const cond = evalExpr(src, a, at, seen)
    if (cond?.t !== 'bool') return null
    return evalExpr(src, cond.v ? b : c, at, seen)
  }
  for (const op of ['||', '&&']) {
    const parts = splitTop(e, op)
    if (!parts) continue
    if (op === '||') {
      let last = null
      for (const p of parts) {
        const v = evalExpr(src, p, at, seen)
        if (!v) return null
        if (truthy(v)) return v
        last = v
      }
      return last
    }
    let last = { t: 'bool', v: true }
    for (const p of parts) {
      const v = evalExpr(src, p, at, seen)
      if (!v) return null
      if (falsy(v)) return v.t === 'bool' ? v : { t: 'bool', v: false }
      last = v
    }
    return last
  }
  for (const op of ['===', '!==', '==', '!=']) {
    const parts = splitTop(e, op)
    if (!parts || parts.length !== 2) continue
    const l = evalExpr(src, parts[0], at, seen)
    const r = evalExpr(src, parts[1], at, seen)
    if (!l || !r) return null
    const lv = l.t === 'null' || l.t === 'undef' ? null : l.v
    const rv = r.t === 'null' || r.t === 'undef' ? null : r.v
    const same = lv === rv
    return { t: 'bool', v: op === '===' || op === '==' ? same : !same }
  }
  if (/^[A-Za-z_$][\w$]*$/.test(e)) {
    if (seen.has(e)) return null
    const init = bindingInit(src, e, at)
    if (init == null) return null
    return evalExpr(src, init, at, new Set([...seen, e]))
  }
  const mem = e.match(/^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/)
  if (mem) return memberValue(src, mem[2], at)
  return null
}

/** `obj.prop` is true when this file's data has `prop: true` before the element. */
function memberValue(src, prop, at) {
  const re = new RegExp(`(?:^|[,{])\\s*${prop}\\s*:\\s*(true|false)\\b`, 'g')
  let sawTrue = false
  let sawFalse = false
  for (const m of src.slice(0, at).matchAll(re)) {
    if (m[1] === 'true') sawTrue = true
    else sawFalse = true
  }
  if (sawTrue) return { t: 'bool', v: true }
  if (sawFalse) return { t: 'bool', v: false }
  return null
}

export function initialTrue(src, expr, at) {
  const v = evalExpr(src, expr, at)
  return v?.t === 'bool' && v.v === true
}

function readAttr(attrs, name) {
  let depth = 0
  for (let i = 0; i < attrs.length; i += 1) {
    const c = attrs[i]
    if (c === '"' || c === "'" || c === '`') { i = skipString(attrs, i) - 1; continue }
    if (c === '{') { depth += 1; continue }
    if (c === '}') { depth = Math.max(0, depth - 1); continue }
    if (depth !== 0) continue
    if (i > 0 && !/\s/.test(attrs[i - 1])) continue
    if (!attrs.startsWith(name, i) || isIdentChar(attrs[i + name.length])) continue
    let j = i + name.length
    while (/\s/.test(attrs[j] ?? '')) j += 1
    if (attrs[j] !== '=') return { kind: 'bare' }
    j += 1
    while (/\s/.test(attrs[j] ?? '')) j += 1
    if (attrs[j] === '{') {
      const end = matchBracket(attrs, j, '{', '}')
      if (end < 0) return { kind: 'value', raw: attrs.slice(j) }
      return { kind: 'value', raw: attrs.slice(j, end + 1), expr: attrs.slice(j + 1, end).trim() }
    }
    if (attrs[j] === '"' || attrs[j] === "'") {
      const end = skipString(attrs, j)
      const raw = attrs.slice(j, end)
      const inner = raw.slice(1, -1)
      return { kind: 'value', raw, expr: inner === 'true' || inner === '' ? 'true' : inner === 'false' ? 'false' : null }
    }
    return { kind: 'bare' }
  }
  return null
}

function attrStartsOpen(src, el, name) {
  const attr = readAttr(el.attrs, name)
  if (!attr) return null
  if (attr.kind === 'bare') return 'true'
  if (attr.expr == null) return null
  return initialTrue(src, attr.expr, el.start) ? attr.expr : null
}

function summaryOf(el) {
  const title = readAttr(el.attrs, 'title')
  const summary = readAttr(el.attrs, 'summary')
  const raw = title?.raw || summary?.raw || ''
  const inner = el.inner.match(/<summary\b[^>]*>([\s\S]{0,120}?)(?:<\/summary>|$)/)?.[1] ?? ''
  const text = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  return (raw || text).replace(/\s+/g, ' ').trim().slice(0, 80)
}

/** Open-on-first-load panels in one file: { line, kind, sig }. */
export function scanOpen(src) {
  const clean = cleanSrc(src)
  const tags = new Set(['details', ...[...clean.matchAll(/<([A-Z]\w*)\b/g)].map((m) => m[1])])
  const out = []
  for (const tag of tags) {
    for (const el of elements(clean, tag)) {
      // `open` on a modal, drawer or button is not a disclosure. `defaultOpen` is.
      const names = PANEL_TAGS.has(tag) ? ['open', 'defaultOpen'] : ['defaultOpen']
      for (const name of names) {
        const expr = attrStartsOpen(clean, el, name)
        if (!expr) continue
        const label = summaryOf(el)
        out.push({
          line: lineAt(clean, el.start),
          kind: tag,
          sig: `<${tag}> ${name}={${expr}}${label ? ` ${label}` : ''}`,
        })
        break
      }
    }
  }
  return out
}

function unclosedBraces(src, index) {
  const stack = []
  for (let i = 0; i < index; i += 1) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 1; continue }
    if (c === '"' || c === "'" || c === '`') { i = skipString(src, i) - 1; continue }
    if (c === '{') stack.push(i)
    else if (c === '}') stack.pop()
  }
  return stack
}

function jsxGuard(src, brace, index) {
  const head = src.slice(brace + 1, Math.min(index, brace + 400))
  const m = head.match(/^\s*([\s\S]*?)\s*(&&|\?)\s*(?=[<({\s])/)
  if (!m) return null
  const cond = m[1].trim()
  if (!cond || cond.length > 180) return null
  if (/[;]|^\s*(const|let|return|function|if|for)\b/.test(cond)) return null
  return cond
}

function insideClosedDetails(src, index) {
  for (const d of elements(src, 'details')) {
    if (index <= d.start || index >= d.end) continue
    const attr = readAttr(d.attrs, 'open')
    if (!attr) return true
    if (attr.kind === 'bare') continue
    if (attr.expr == null || !initialTrue(src, attr.expr, d.start)) return true
  }
  return false
}

/** 'visible' when the pre is on screen on first render, else 'hidden'. */
function codeVisibility(src, index) {
  if (insideClosedDetails(src, index)) return 'hidden'
  let unknown = false
  for (const p of unclosedBraces(src, index)) {
    const cond = jsxGuard(src, p, index)
    if (!cond) continue
    const v = evalExpr(src, cond, p)
    if (!v) unknown = true
    else if (falsy(v)) return 'hidden'
    else if (!truthy(v)) unknown = true
  }
  return unknown ? 'hidden' : 'visible'
}

function literalLines(inner) {
  const trimmed = inner.trim()
  const tmpl = trimmed.match(/^\{`([\s\S]*)`\}$/)
  if (tmpl) {
    if (tmpl[1].includes('${')) return null
    const text = tmpl[1]
    return text.length === 0 ? 0 : text.split('\n').length
  }
  const str = trimmed.match(/^\{(['"])([\s\S]*)\1\}$/)
  if (str) return str[2].length === 0 ? 0 : str[2].split('\n').length
  if (!trimmed.includes('{') && !trimmed.includes('<')) return trimmed.length === 0 ? 0 : trimmed.split('\n').length
  return null
}

/** Literal <pre> blocks that render more than 20 lines on first load. */
export function scanVisibleCode(src) {
  const clean = cleanSrc(src)
  const out = []
  for (const pre of elements(clean, 'pre')) {
    if (codeVisibility(clean, pre.start) !== 'visible') continue
    const lines = literalLines(pre.inner)
    if (lines == null || lines <= CODE_LINES) continue
    const first = pre.inner.replace(/[`{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
    out.push({ line: lineAt(clean, pre.start), lines, sig: `<pre> ${first} (${lines} lines)` })
  }
  return out
}

function nodeText(node) {
  if (!node) return ''
  if (node.tag === '#text') return node.text ?? ''
  return (node.children ?? []).map(nodeText).join('')
}

function detailsOpen(node) {
  const o = node.attrs?.open
  return o === true || o === '' || o === 'true' || o === 'open'
}

function nodeHidden(node) {
  if (node.attrs && Object.prototype.hasOwnProperty.call(node.attrs, 'hidden') && node.attrs.hidden !== false && node.attrs.hidden != null) return true
  const style = node.attrs?.style ?? ''
  return /display\s*:\s*none/i.test(style) || /visibility\s*:\s*hidden/i.test(style)
}

/**
 * Line counts of <pre> blocks that are on screen. A closed details, or a node
 * with hidden or display:none, does not count. `root` is a small tree
 * ({ tag, attrs, children, text }) or, from a render, a DOM node.
 */
export function visibleCodeLengths(root) {
  if (root && typeof root.querySelectorAll === 'function') return visibleCodeLengths(domTree(root))
  const out = []
  const walk = (node, closed) => {
    if (!node || node.tag === '#text') return
    if (nodeHidden(node)) return
    const nowClosed = closed || (node.tag === 'details' && !detailsOpen(node))
    if (node.tag === 'pre' && !nowClosed) {
      const text = nodeText(node)
      if (text.length) out.push(text.split('\n').length)
    }
    if (node.tag === 'details' && !detailsOpen(node)) return
    for (const child of node.children ?? []) walk(child, false)
  }
  walk(root, false)
  return out
}

function domTree(el) {
  if (el.nodeType === 3) return { tag: '#text', text: el.textContent ?? '', children: [] }
  const attrs = {}
  if (typeof el.hasAttribute === 'function') {
    if (el.hasAttribute('open')) attrs.open = el.getAttribute('open') ?? ''
    if (el.hasAttribute('hidden')) attrs.hidden = ''
    const style = el.getAttribute('style')
    if (style) attrs.style = style
  }
  const children = [...(el.childNodes ?? [])].map(domTree)
  return { tag: (el.tagName || 'div').toLowerCase(), attrs, children }
}

export function formSignature(file, control) {
  const bits = []
  for (const name of FORM_ATTRS) {
    const attr = readAttr(control.attrs, name)
    if (attr?.kind === 'value') bits.push(`${name}=${attr.raw.replace(/\s+/g, ' ')}`)
  }
  return `${file} <${control.tag}>${bits.length ? ` ${bits.join(' ')}` : ''}`
}

/** Every console route. Status routes carry the setup forms they render. Settings do not. */
export function setupFormEntries(root) {
  const nav = navEntries(read(root, `${SRC}/lib/navRegistry.ts`))
  const modules = routeModules(read(root, `${SRC}/App.tsx`))
  const seen = new Set()
  const entries = []
  for (const e of nav) {
    if (seen.has(e.path)) continue
    seen.add(e.path)
    let hits = []
    if (e.kind === 'status' && modules.has(e.path)) {
      hits = moduleGraph(root, modules.get(e.path)).flatMap((f) => controlsIn(read(root, f), f).map((c) => formSignature(f, c)))
    }
    entries.push({ path: e.path, kind: e.kind, hits })
  }
  return entries
}

/** Hits past their allowance, and allowances that name something no longer there. */
export function excess(found, allowed, capOf = (_sig, cap) => cap) {
  const counts = new Map()
  for (const sig of found) counts.set(sig, (counts.get(sig) ?? 0) + 1)
  const violations = []
  for (const [sig, n] of counts) {
    const cap = capOf(sig, allowed.get(sig) ?? 0)
    for (let i = cap; i < n; i += 1) violations.push(sig)
  }
  const stale = []
  for (const [sig, cap] of allowed) if ((counts.get(sig) ?? 0) < capOf(sig, cap)) stale.push(sig)
  return { violations, stale }
}

export function judgeSetupForms(entries, allowed = FORM_ALLOWED) {
  const found = []
  for (const e of entries) {
    if (e.kind !== 'status') continue
    for (const hit of e.hits) found.push(`${e.path} ${hit}`)
  }
  const capOf = (sig, cap) => (STRICT_ROUTES.has(sig.split(' ')[0]) ? 0 : cap)
  const r = excess(found, allowed, capOf)
  return {
    routes: entries.length,
    statusRoutes: entries.filter((e) => e.kind === 'status').length,
    violations: r.violations.map((sig) => {
      const sp = sig.indexOf(' ')
      return `${sig.slice(0, sp)}: setup form ${sig.slice(sp + 1)}`
    }),
    stale: r.stale,
  }
}

function fileOf(sig) {
  return sig.split(' ')[0]
}

export function checkFirstLoad(root, { openAllowed = OPEN_ALLOWED, codeAllowed = CODE_ALLOWED, formAllowed = FORM_ALLOWED } = {}) {
  const files = listTsx(root)
  const open = []
  const code = []
  for (const file of files) {
    if (SKIP.test(file)) continue
    const src = read(root, file)
    for (const hit of scanOpen(src)) open.push(`${file} ${hit.sig}`)
    for (const hit of scanVisibleCode(src)) code.push(`${file} ${hit.sig}`)
  }
  const capFile = (sig, cap) => (enforced(fileOf(sig)) ? 0 : cap)
  const a = excess(open, openAllowed, capFile)
  const b = excess(code, codeAllowed, capFile)
  const forms = judgeSetupForms(setupFormEntries(root), formAllowed)
  return {
    files: files.length,
    routes: forms.routes,
    statusRoutes: forms.statusRoutes,
    violations: [
      ...a.violations.map((s) => `${s} open on first load`),
      ...b.violations.map((s) => `${s} over ${CODE_LINES} lines`),
      ...forms.violations,
    ],
    stale: [...a.stale, ...b.stale, ...forms.stale],
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const r = checkFirstLoad(root)
  for (const v of r.violations) console.error(`✗ ${v}`)
  for (const f of r.stale) console.error(`✗ allowance names an element that is gone: ${f}`)
  if (r.violations.length || r.stale.length) {
    console.error('\nFirst load: details start closed, visible code stays within 20 lines, setup forms sit in Settings or a drawer.')
    process.exit(1)
  }
  console.log(`✅ check-first-load: ${r.files} files, ${r.statusRoutes} status routes. Security and Screens start closed.`)
}
