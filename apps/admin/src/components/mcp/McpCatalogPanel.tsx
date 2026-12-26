import { useState, type ReactNode } from 'react'
import { Badge, InfoHint, Input, Section, SegmentedControl } from '../ui'
import { PanelGroup } from '../ui/page-layout'
import { McpToolCard, scopeBadgeTone, toolLeadClause } from './McpToolCard'
import { SignalChip } from '../report-detail/ReportSurface'
import {
  TOOL_CATALOG,
  RESOURCE_CATALOG,
  PROMPT_CATALOG,
} from '../../lib/mcpCatalog'
import { CODEBASE_TOOL_CATALOG, TDD_TOOL_CATALOG } from '@mushi-mushi/mcp/catalog'
import { DEFAULT_FEATURE_GROUPS, FEATURE_GROUPS, PRESET_TOOLS, TOOL_FEATURE_MAP } from '@mushi-mushi/mcp/feature-groups'
import { MCP_USE_CASE_GROUPS, mcpToolCountLine } from '../../lib/mcpPageHelpers'
import type { CatalogTabId } from './types'
import { CHIP_TONE } from '../../lib/chipTone'

/**
 * Every tool the server has, the number the Catalog tab shows: the list used
 * to hold TOOL_CATALOG only (106) under a "147" tab (live walk 2026-12-01).
 */
const ALL_CATALOG_TOOLS = [...TOOL_CATALOG, ...TDD_TOOL_CATALOG, ...CODEBASE_TOOL_CATALOG]

/** The tools an editor gets without asking: the default preset. */
const ON_BY_DEFAULT_TOOLS: readonly string[] = DEFAULT_FEATURE_GROUPS.flatMap((g) => PRESET_TOOLS[g] ?? [])

/**
 * @internal Exported for tests. Tools whose name, title or description has
 * every word of the query. 133 cards stacked into a 7,000 px page with nothing
 * to narrow them (round-3 review 2026-11-19).
 */
export function filterTools<T extends { name: string; title: string; description: string }>(tools: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return [...tools]
  return tools.filter((t) => {
    const hay = `${t.name} ${t.title} ${t.description}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/**
 * @internal Exported for tests. Tools grouped by the toolset that turns them
 * on (TOOL_FEATURE_MAP), in FEATURE_GROUPS order; a tool with no toolset goes
 * last under "other". Text walls round 3: one heading per toolset instead of
 * two 80-card Read / Write walls.
 */
export function groupToolsByToolset<T extends { name: string }>(tools: readonly T[]): Array<{ toolset: string; tools: T[] }> {
  const byGroup = new Map<string, T[]>()
  for (const t of tools) {
    const g = TOOL_FEATURE_MAP[t.name] ?? 'other'
    byGroup.set(g, [...(byGroup.get(g) ?? []), t])
  }
  const order: string[] = [...FEATURE_GROUPS, 'other']
  return [...byGroup.entries()]
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([toolset, list]) => ({ toolset, tools: list }))
}

/** One-line catalog row for resources and prompts: the long text opens under it. */
function CatalogRow({ head, description, extra }: { head: ReactNode; description: string; extra?: ReactNode }) {
  return (
    <details className="group border-b border-edge-subtle last:border-b-0">
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-x-2 gap-y-0.5 py-1 pr-1 max-sm:flex-wrap hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 [&::-webkit-details-marker]:hidden">
        {head}
        <span className="line-clamp-1 min-w-0 flex-1 text-xs text-fg-secondary max-sm:order-last max-sm:basis-full" title={description}>
          {toolLeadClause(description)}
        </span>
        {extra}
        <span className="shrink-0 text-xs text-fg-secondary group-open:rotate-90 motion-safe:transition-transform" aria-hidden="true">
          ›
        </span>
      </summary>
      <p className="pb-2 pl-2.5 text-xs leading-snug text-fg-secondary [overflow-wrap:anywhere]">{description}</p>
    </details>
  )
}

export interface McpCatalogPanelProps {
  catalogTab: CatalogTabId
  catalogOptions: Array<{ id: CatalogTabId; label: string; count?: number }>
  onCatalogTab: (tab: CatalogTabId) => void
  toolCount: number
  coreToolCount?: number
}

export function McpCatalogPanel({
  catalogTab,
  catalogOptions,
  onCatalogTab,
  toolCount,
  coreToolCount = 0,
}: McpCatalogPanelProps) {
  const [query, setQuery] = useState('')
  const matches = filterTools(ALL_CATALOG_TOOLS, query)
  const countLine = mcpToolCountLine({ toolCount, coreToolCount })
  const searching = query.trim() !== ''
  const readTools = matches.filter((t) => t.scope === 'mcp:read')
  const writeTools = matches.filter((t) => t.scope === 'mcp:write')

  return (
    <PanelGroup><Section title="What can your editor do here?">
    <div className="space-y-4" data-dav-anchor="mcp:verify">
      <SegmentedControl appearance="tabs"
        value={catalogTab}
        onChange={onCatalogTab}
        options={catalogOptions}
        ariaLabel="MCP catalog sections"
      />

      {catalogTab === 'tools' && (
        <div className="space-y-4">
          <div className="max-w-sm">
            <Input
              type="search"
              aria-label="Search tools"
              placeholder="Search tools, e.g. fix or lessons"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-testid="mcp-tool-search"
            />
          </div>
          {searching && matches.length === 0 && (
            <p className="text-sm text-fg-secondary">No tool matches “{query.trim()}”.</p>
          )}
          {!searching && countLine && (
            <div data-testid="mcp-catalog-default-tools">
              <p className="mb-2 flex items-center gap-1 text-xs font-semibold text-fg">
                Tools: {countLine}
                <InfoHint content="These are on when your editor connects. Ask it to find or turn on the others when you need them." />
              </p>
              <div className="flex flex-wrap gap-1">
                {ON_BY_DEFAULT_TOOLS.map((name) => (
                  <Badge tone="neutral" key={name}>
                    {name}
                  </Badge>
                ))}
              </div>
            </div>
          )}
          {!searching && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-fg">By use-case</p>
            {MCP_USE_CASE_GROUPS.map((group) => {
              const groupTools = ALL_CATALOG_TOOLS.filter((t) => group.tools.includes(t.name))
              if (groupTools.length === 0) return null
              return (
                <div key={group.label} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {/* Text walls round 3: the group's one sentence is a tooltip on its name. */}
                  <p className="flex items-center gap-1 text-xs text-fg-secondary max-sm:basis-full sm:w-44">
                    {group.label}
                    <InfoHint content={group.description} />
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {groupTools.map((t) => (
                      <span
                        key={t.name}
                        className={`text-xs rounded-sm ${CHIP_TONE.neutral} px-1.5 py-px`}
                        title={t.useCase}
                      >
                        {t.name}
                      </span>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
          )}

          {matches.length > 0 && (
          <div className="space-y-3" data-testid="mcp-tool-catalog">
            <div className="flex flex-wrap items-center gap-1.5">
              <SignalChip tone="info" className="font-medium">
                Read only ({readTools.length})
              </SignalChip>
              <SignalChip tone="warn" className="font-medium">
                Read and change ({writeTools.length})
              </SignalChip>
              <InfoHint content="Read-only tools change nothing. Tools marked “changes” change your bugs and fixes and need a read and change key. Open a row for the full description." />
            </div>
            <div className="grid gap-x-6 gap-y-3 xl:grid-cols-2">
            {groupToolsByToolset(matches).map(({ toolset, tools }) => (
              <section key={toolset} aria-label={`${toolset} tools`} data-testid={`mcp-toolset-${toolset}`}>
                <h4 className="mb-0.5 flex items-baseline gap-1.5 border-b border-edge-subtle pb-0.5 text-xs font-semibold text-fg">
                  <code>{toolset}</code>
                  <span className="text-xs font-normal tabular-nums text-fg-secondary">{tools.length}</span>
                </h4>
                <div>
                  {tools.map((tool) => (
                    <McpToolCard key={tool.name} tool={tool} />
                  ))}
                </div>
              </section>
            ))}
            </div>
          </div>
          )}
        </div>
      )}

      {catalogTab === 'resources' && (
        <div data-testid="mcp-resource-catalog">
          {RESOURCE_CATALOG.map((r) => (
            <CatalogRow
              key={r.name}
              head={<code className="min-w-0 font-mono text-xs font-semibold text-fg wrap-break-word sm:shrink-0">{r.uri}</code>}
              description={r.description}
              extra={<Badge className={scopeBadgeTone(r.scope)}>{r.scope}</Badge>}
            />
          ))}
        </div>
      )}

      {catalogTab === 'prompts' && (
        <div data-testid="mcp-prompt-catalog">
          {PROMPT_CATALOG.map((p) => (
            <CatalogRow
              key={p.name}
              head={
                <>
                  <span className="shrink-0 text-xs font-semibold text-fg">{p.title}</span>
                  <code className="shrink-0 font-mono text-xs text-fg-secondary">/{p.name}</code>
                </>
              }
              description={p.description}
            />
          ))}
        </div>
      )}
    </div>
    </Section></PanelGroup>
  )
}
