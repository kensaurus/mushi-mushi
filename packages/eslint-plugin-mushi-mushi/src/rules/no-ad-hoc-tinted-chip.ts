/**
 * Rule: `mushi-mushi/no-ad-hoc-tinted-chip`
 *
 * A label in the console (a state, a severity, a tag, a count, a score) is
 * `<Badge>`, `<SeverityPill>`, `<StatusPill>`, `<CountBadge>` or
 * `<ScoreBadge>`, never a hand-rolled inline element that paints a tone
 * (ADR 0077, owner 2026-12-01: "weird text floating in background color").
 * The primitives draw a dot + word, an outlined tag or a numeric pill with
 * fixed padding; a hand-rolled tinted `<span>` hugs its text and reads as a
 * highlighter mark.
 *
 * Flags an inline text element (`span`, `code`, `kbd`, `small`, `strong`,
 * `em`, `abbr`, `time`, `mark`) whose `className`:
 *   - paints a tone recipe: `CHIP_TONE.<tone>` / `CHIP_TONE[...]`, a
 *     `*ChipTone(...)` helper, `STATUS_SOFT[...]`; or
 *     (`CHIP_TONE.neutral` is an outlined tag, not a tint, so a `<code>` or
 *     `<kbd>` may wear it); or
 *   - looks a tone up in a page map (`BUG_STATE_TONE[state]`,
 *     `STATUS_CHIP[s]`, `LEVEL_BADGE[l]`: an UPPER_CASE `*_TONE`, `*_BADGE`,
 *     `*_CHIP`, `*_PILL`, `*_CLS` or `*_STYLE` map) on a rounded, padded
 *     element; or
 *   - interpolates a tone variable (`${tone}`, `${chipCls}`, `${meta.pill}`,
 *     `${toneMap[s]}`: a name with tone / chip / pill / badge / cls) on a
 *     rounded, padded element at label size (`text-xs` and smaller). That is
 *     how 28 labels reached the tint past the checks above (2026-12-01); or
 *   - is a literal tint (`bg-<tone>-muted`, `bg-<tone>-subtle`,
 *     `bg-st-*-soft`, `bg-<tone>/<under 70>`) with a text colour at label
 *     size (`text-2xs` / `text-3xs`).
 *
 * Not flagged: icon wells and step numbers (a fixed square, `size-N`,
 * `w-N` + `h-N`), block banners (`div`, `p`), buttons, and anything with
 * `// mushi-mushi-allowlist: <reason>` on the line above.
 */

import type { Rule } from 'eslint'
import type { Node } from 'estree'

interface JSXName { type: string; name?: string }
interface JSXAttr { type: 'JSXAttribute'; name: JSXName; value: (Node & { value?: unknown }) | { type: 'JSXExpressionContainer'; expression: Node } | null }

const INLINE_TAGS = new Set(['span', 'code', 'kbd', 'small', 'strong', 'em', 'abbr', 'time', 'mark'])
const TONE_HELPER = /^(?:status|runStatus|severity|prState|confidence)ChipTone$/
const TONE_MAPS = new Set(['CHIP_TONE', 'STATUS_SOFT'])
/** A page-level map of class strings (`BUG_STATE_TONE`, `STATUS_CHIP`, `LEVEL_BADGE`). */
const PAGE_TONE_MAP = /^[A-Z][A-Z0-9_]*_(?:TONE|BADGE|CHIP|PILL|CLS|STYLE)S?$/
/** A variable that carries a tone's classes (`tone`, `chipCls`, `meta.pill`, `toneMap[s]`). */
const TONE_VAR = /tone|chip|pill|badge|cls/i
/** Label size, `text-xs` included (a variable-toned chip often uses it). */
const LABEL_SIZE_ANY = /(?:^|\s)text-(?:xs|2xs|3xs)(?=\s|$)/
/** Chip-shaped: rounded and side-padded. */
const ROUNDED = /(?:^|\s)rounded(?:-[a-z0-9]+)?(?=\s|$)/
const PADDED = /(?:^|\s)px-/

const TONES = 'ok|warn|danger|info|accent|brand|lime|rose|sev-medium'
const LITERAL_TINT = new RegExp(
  String.raw`(?:^|\s)bg-(?:(?:${TONES})-(?:muted|subtle)|st-[a-z]+-soft|(?:${TONES})\/[1-6]?\d(?:\.\d+)?)(?:\/[\d.]+)?(?=\s|$)`,
)
const TEXT_COLOUR = /(?:^|\s)text-(?!(?:2xs|3xs|xs|sm|base|lg|xl|\dxl|left|right|center|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)(?:\s|$))[a-z][\w-]*(?:\/[\d.]+)?(?=\s|$)/
const LABEL_SIZE = /(?:^|\s)text-(?:2xs|3xs)(?=\s|$)/
/** A fixed square: an icon well or a step number, not a label. */
// A fixed-size well (an icon box or avatar): `size-N`, or both `w-N` and `h-N`.
// Token checks rather than one regex with nested repetition (CodeQL
// js/polynomial-redos on class strings).
const SIZE_TOKEN = /^size-\d+(?:\.\d+)?$/
const W_TOKEN = /^w-\d/
const H_TOKEN = /^h-\d/
function isWell(classes: string): boolean {
  const tokens = classes.split(/\s+/).filter(Boolean)
  if (tokens.some((t) => SIZE_TOKEN.test(t))) return true
  return tokens.some((t) => W_TOKEN.test(t)) && tokens.some((t) => H_TOKEN.test(t))
}

/** Visit every node under `root` (not its parent). */
function walk(root: Node, visit: (n: Node) => boolean | void): void {
  const stack: Node[] = [root]
  while (stack.length) {
    const n = stack.pop()!
    if (visit(n) === true) return
    for (const [key, value] of Object.entries(n)) {
      if (key === 'parent' || key === 'loc' || key === 'range') continue
      if (Array.isArray(value)) {
        for (const v of value) if (v && typeof v === 'object' && 'type' in v) stack.push(v as Node)
      } else if (value && typeof value === 'object' && 'type' in (value as object)) {
        stack.push(value as Node)
      }
    }
  }
}

function looksUpPageToneMap(expr: Node): boolean {
  let hit = false
  walk(expr, (n) => {
    if (n.type === 'MemberExpression') {
      const m = n as unknown as { object: Node & { name?: string }; computed: boolean }
      if (m.computed && m.object.type === 'Identifier' && m.object.name && PAGE_TONE_MAP.test(m.object.name) && !TONE_MAPS.has(m.object.name)) hit = true
    }
    return hit
  })
  return hit
}

function interpolatesToneVariable(expr: Node): boolean {
  let hit = false
  const named = (n: Node & { name?: string }) => n.type === 'Identifier' && !!n.name && n.name !== 'className' && TONE_VAR.test(n.name)
  walk(expr, (n) => {
    if (n.type !== 'TemplateLiteral') return false
    for (const e of (n as unknown as { expressions: Array<Node & { name?: string }> }).expressions) {
      if (named(e)) hit = true
      else if (e.type === 'MemberExpression') {
        const m = e as unknown as { object: Node & { name?: string }; property: Node & { name?: string }; computed: boolean }
        if (m.object.type === 'Identifier' && m.object.name && TONE_MAPS.has(m.object.name)) continue
        if ((!m.computed && named(m.property)) || named(m.object)) hit = true
      }
    }
    return hit
  })
  return hit
}

function paintsToneRecipe(expr: Node): boolean {
  let hit = false
  walk(expr, (n) => {
    if (n.type === 'MemberExpression') {
      const m = n as unknown as { object: Node & { name?: string }; property: Node & { name?: string }; computed: boolean }
      const neutral = m.object.name === 'CHIP_TONE' && !m.computed && m.property.name === 'neutral'
      if (m.object.type === 'Identifier' && m.object.name && TONE_MAPS.has(m.object.name) && !neutral) hit = true
    } else if (n.type === 'CallExpression') {
      const callee = (n as unknown as { callee: Node & { name?: string } }).callee
      if (callee.type === 'Identifier' && callee.name && TONE_HELPER.test(callee.name)) hit = true
    }
    return hit
  })
  return hit
}

/** Static class text: string literals and template quasis, `${}` holes as spaces. */
function staticClasses(expr: Node): string {
  const parts: string[] = []
  walk(expr, (n) => {
    if (n.type === 'Literal' && typeof (n as { value?: unknown }).value === 'string') parts.push((n as { value: string }).value)
    else if (n.type === 'TemplateElement') parts.push((n as unknown as { value: { raw: string } }).value.raw)
  })
  return parts
    .join(' ')
    .split(/\s+/)
    .filter((c) => c && !/^[a-z0-9-]+:/.test(c) && !/^\[/.test(c))
    .join(' ')
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow hand-rolled tinted label chips; use Badge, SeverityPill, StatusPill, CountBadge or ScoreBadge (ADR 0077).',
    },
    messages: {
      adHocTintedChip:
        'A label is <Badge tone>, <SeverityPill>, <StatusPill>, <CountBadge> or <ScoreBadge> (ADR 0077), not a tinted <{{tag}}>: a tint hugging its text reads as a highlighter mark.',
    },
    schema: [],
  },

  create(context) {
    const filename = (context.filename ?? '').replace(/\\/g, '/')
    if (!filename.includes('apps/admin/src')) return {}
    const source = context.sourceCode

    function allowlisted(node: Node): boolean {
      const line = (node.loc?.start.line ?? 1) - 1
      const lines = source.lines
      return [lines[line] ?? '', lines[line - 1] ?? ''].some((l) => /mushi-mushi-allowlist:/.test(l))
    }

    return {
      JSXOpeningElement(node: Node) {
        const el = node as unknown as { name: JSXName; attributes: JSXAttr[] }
        if (el.name.type !== 'JSXIdentifier' || !el.name.name || !INLINE_TAGS.has(el.name.name)) return
        const attr = el.attributes.find((a) => a.type === 'JSXAttribute' && a.name?.name === 'className')
        if (!attr?.value) return
        const expr: Node =
          attr.value.type === 'JSXExpressionContainer'
            ? (attr.value as { expression: Node }).expression
            : (attr.value as Node)
        const classes = ` ${staticClasses(expr)} `
        if (isWell(classes)) return
        const chipShaped = ROUNDED.test(classes) && PADDED.test(classes)
        const recipe =
          paintsToneRecipe(expr) ||
          (looksUpPageToneMap(expr) && chipShaped) ||
          (interpolatesToneVariable(expr) && chipShaped && LABEL_SIZE_ANY.test(classes))
        const literal = LITERAL_TINT.test(classes) && TEXT_COLOUR.test(classes) && LABEL_SIZE.test(classes)
        if (!recipe && !literal) return
        if (allowlisted(node)) return
        context.report({ node, messageId: 'adHocTintedChip', data: { tag: el.name.name } })
      },
    }
  },
}

export default rule
