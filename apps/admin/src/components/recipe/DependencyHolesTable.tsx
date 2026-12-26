/**
 * FILE: apps/admin/src/components/recipe/DependencyHolesTable.tsx
 * PURPOSE: Known holes in the app's dependencies as one compact table: per package its installed →
 *          fixed version and how many holes, and the row's own fix. "Fix in a PR" opens the bug
 *          report vuln-watch filed for that upgrade, where the Fix button opens the pull request; a
 *          row with no report yet copies its prompt. Rows past the first ten sit behind "Show N more".
 */

import { useState } from 'react'
import { pluralizeWithCount } from '../../lib/format'
import { Badge, Btn } from '../ui'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'
import { fixAllHolesPrompt, type HoleRow, type HoleSeverity } from './dependencyHoles'

const SHOWN = 10

const SEVERITY_TONE: Record<HoleSeverity, { glyph: SignalTone; word: string }> = {
  critical: { glyph: 'danger', word: 'Critical' },
  high: { glyph: 'danger', word: 'High' },
  medium: { glyph: 'warn', word: 'Medium' },
  low: { glyph: 'off', word: 'Low' },
  info: { glyph: 'off', word: 'Dev only' },
}

function VersionStep({ row }: { row: HoleRow }) {
  return (
    <>
      <span className="text-fg-secondary">{row.installed}</span>
      <span className="px-1 text-fg-muted" aria-hidden="true">→</span>
      <span className="sr-only"> fixed in </span>
      {row.target ? <span className="font-bold text-ok-foreground">{row.target}</span> : <span className="text-fg-secondary">no fix yet</span>}
    </>
  )
}

export function DependencyHolesTable({ rows }: { rows: readonly HoleRow[] }) {
  const [all, setAll] = useState(false)
  if (rows.length === 0) return null
  const shown = all ? rows : rows.slice(0, SHOWN)
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="dependency-holes-table">
      <div className="min-w-0 overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr className="text-left text-sm font-semibold text-fg-secondary">
              <th scope="col" className="py-1 pr-2">Package, and the version that fixes it</th>
              <th scope="col" className="py-1 text-right">
                <span className="sr-only">Fix</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const sev = SEVERITY_TONE[r.severity]
              return (
                <tr key={r.key} className={r.dev ? 'text-fg-secondary' : ''} data-testid="dependency-hole-row">
                  <th scope="row" className="w-full max-w-0 border-t border-edge-subtle py-2 pr-2 text-left font-normal">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <StatusGlyph tone={sev.glyph} label={sev.word} />
                      <span className="truncate font-bold text-fg" title={r.where.join(', ') || undefined}>{r.name}</span>
                      {r.exploited && (
                        <Badge tone="danger" className="shrink-0" title="On CISA's list of holes attackers already use">
                          Exploited
                        </Badge>
                      )}
                      {r.dev && <span className="shrink-0 text-fg-secondary">dev only</span>}
                    </span>
                    <span className="block text-fg-secondary tabular-nums"><VersionStep row={r} />, {pluralizeWithCount(r.holes, 'hole')}</span>
                  </th>
                  <td className="border-t border-edge-subtle py-2 text-right whitespace-nowrap">
                    {r.reportId ? (
                      <Btn kind="open" size="sm" variant="ghost" to={`/reports/${r.reportId}`} title="Open its bug report: the Fix button there opens a pull request with this upgrade">
                        Fix in a PR →
                      </Btn>
                    ) : r.target ? (
                      <CopyPromptButton text={fixAllHolesPrompt([r])} label="Copy prompt" title={`Copy a prompt that upgrades ${r.name} to ${r.target}`} testId="copy-hole-prompt" />
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {rows.length > SHOWN && (
        <Btn kind="open" glyph="none" size="sm" variant="ghost" className="self-start" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show ${rows.length - SHOWN} more`}
        </Btn>
      )}
    </div>
  )
}
