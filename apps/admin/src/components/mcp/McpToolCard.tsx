import { CHIP_TONE } from '../../lib/chipTone'
import { type ToolSpec, type McpScope } from '../../lib/mcpCatalog'

export function scopeBadgeTone(scope: McpScope): string {
  return scope === 'mcp:write'
    ? CHIP_TONE.warn
    : CHIP_TONE.info
}

/**
 * The chips a row shows beyond its scope mark: only what differs from the
 * scope. The catalog was split into Read and Write sections, so "mcp:read", "read-only" and
 * "idempotent" on every read card said the section heading 61 times
 * (round-2 review 2026-11-18). A read tool that writes, a destructive tool,
 * and a write tool that is safe to retry still get a chip.
 * @internal Exported for tests.
 */
export function toolCardChips(spec: Pick<ToolSpec, 'scope' | 'hints'>): Array<{ label: string; tone: string; title: string }> {
  const chips: Array<{ label: string; tone: string; title: string }> = []
  if (spec.scope === 'mcp:read' && !spec.hints.readOnly) {
    chips.push({ label: 'writes', tone: CHIP_TONE.warn, title: 'Will mutate data. Your client should prompt for confirmation.' })
  }
  if (spec.scope === 'mcp:write' && spec.hints.readOnly) {
    chips.push({ label: 'read-only', tone: CHIP_TONE.neutral, title: 'Client can auto-approve. No side effects.' })
  }
  if (spec.hints.destructive) {
    chips.push({ label: 'destructive', tone: CHIP_TONE.danger, title: 'Can remove data from report queues. Confirm every call.' })
  }
  if (spec.scope === 'mcp:write' && spec.hints.idempotent) {
    chips.push({ label: 'safe to retry', tone: CHIP_TONE.neutral, title: 'Calling twice with the same args is safe.' })
  }
  return chips
}

/** The description's first sentence; the rest (the API detail) folds away. @internal Exported for tests. */
export function splitToolDescription(text: string): { lead: string; more: string | null } {
  const m = /^(.+?[.!?])\s+(.+)$/s.exec(text.trim())
  return m ? { lead: m[1], more: m[2] } : { lead: text.trim(), more: null }
}

/**
 * The first short clause of a description, for the one line a row shows
 * (text walls round 3): the catalog's first sentences run to 150 words, so
 * the row stops at the first "(", ":", ";", " — ", ", " or sentence end.
 */
export function toolLeadClause(text: string): string {
  const { lead } = splitToolDescription(text)
  // The first cut that leaves at least four words: "Open, extend or stop …" and
  // "Send (action=release) …" keep going; a comma after a lead-in ("For each …,")
  // is not a cut either. line-clamp-1 still holds the row to one line.
  const cuts = /\s\(|[:;]\s|\s[—–]\s|[.!?]\s|,\s/g
  let clause = lead
  for (let m = cuts.exec(lead); m; m = cuts.exec(lead)) {
    const head = lead.slice(0, m.index)
    if (head.trim().split(/\s+/).length < 4) continue
    if (m[0] === ', ' && /^(For|If|When|Once|Given|After|Before)\b/i.test(head)) continue
    clause = head
    break
  }
  return clause.replace(/[\s.,:;!?]+$/, '').trim()
}

/** Slim outlined chip (ADR 0077): a label is never a tinted box. */
const ROW_CHIP = 'shrink-0 rounded-sm border px-1 text-2xs'

function chipOutline(label: string): string {
  if (label === 'destructive') return 'border-danger/40 text-danger'
  if (label === 'writes') return 'border-warn/40 text-warn'
  return 'border-edge-subtle text-fg-secondary'
}

/**
 * One catalog row (text walls round 3): the tool's name and the first clause
 * of its description on one line, clamped, the full description as the
 * line's title; the title, use case and full description open under it. The
 * 158 cards each carried a quoted use case and a first sentence of up to 150
 * words: 7,252 words on one tab.
 */
export function McpToolCard({ tool }: { tool: ToolSpec }) {
  const writes = tool.scope === 'mcp:write'
  const chips = toolCardChips(tool)
  return (
    <details className="group border-b border-edge-subtle last:border-b-0" data-testid="mcp-tool-row">
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-x-2 gap-y-0.5 py-1 pr-1 max-sm:flex-wrap hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 [&::-webkit-details-marker]:hidden">
        <span className={`h-3.5 w-0.5 shrink-0 rounded-sm ${writes ? 'bg-warn' : 'bg-info'}`} aria-hidden="true" />
        <code className="min-w-0 font-mono text-xs font-semibold text-fg wrap-break-word sm:shrink-0">{tool.name}</code>
        <span className="line-clamp-1 min-w-0 flex-1 text-xs text-fg-muted max-sm:order-last max-sm:basis-full" title={tool.description}>
          {toolLeadClause(tool.description)}
        </span>
        {writes ? (
          <span className={`${ROW_CHIP} border-warn/40 text-warn`} title="Needs a read and change key">
            changes
          </span>
        ) : null}
        {chips.map((chip) => (
          <span key={chip.label} className={`${ROW_CHIP} ${chipOutline(chip.label)}`} title={chip.title}>
            {chip.label}
          </span>
        ))}
        <span className="shrink-0 text-2xs text-fg-faint group-open:rotate-90 motion-safe:transition-transform" aria-hidden="true">
          ›
        </span>
      </summary>
      <div className="space-y-1 pb-2 pl-2.5 text-xs leading-snug [overflow-wrap:anywhere]">
        <p className="font-medium text-fg">{tool.title}</p>
        <p className="text-fg-secondary">
          <span className="text-accent">“</span>
          {tool.useCase}
          <span className="text-accent">”</span>
        </p>
        <p className="text-fg-muted">{tool.description}</p>
      </div>
    </details>
  )
}
