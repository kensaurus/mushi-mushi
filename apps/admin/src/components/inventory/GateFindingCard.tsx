import type { ReactNode } from 'react'
import { Btn, ListRow, ROW_SUB_CUT } from '../ui'
import { Card } from '../../components/ui'
import { gateLabel, ruleLabel } from '../../lib/gateLabels'
import { isSuspected, SUSPECTED_HINT } from '../../lib/findingEvidence'

export interface GateFinding {
  id: string
  message: string
  severity?: string
  /** `suspected`: inferred from text or a missing declaration, never drawn red. Absent on an older server (then checked). */
  evidence?: 'checked' | 'suspected'
  file_path?: string | null
  line?: number | null
  rule_id?: string | null
  gate?: string
}

/** A suspected finding is quiet whatever its severity (lib/findingEvidence.ts). */
function inkFor(f: GateFinding): string {
  return isSuspected(f) || f.severity === 'info' ? 'text-fg-muted' : f.severity === 'error' ? 'text-danger' : 'text-warn'
}

/** The severity as a word that starts a line: "Suspected", "Warn". */
function severityWord(f: GateFinding): string {
  const w = isSuspected(f) ? 'suspected' : f.severity ?? 'info'
  return w.charAt(0).toUpperCase() + w.slice(1)
}

export function GateFindingCard({
  f,
  onOpenFile,
  action,
  inGroup = false,
}: {
  f: GateFinding
  onOpenFile?: (path: string, line?: number | null) => void
  /** An extra control for this finding, e.g. a one-click fix. */
  action?: ReactNode
  /**
   * The finding sits under its check's own header (fresh-eyes 2026-11-18): draw it as a
   * hairline row, not a card in a card, and don't repeat the check's name on every finding.
   */
  inGroup?: boolean
}) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className={inkFor(f)}>
          {inGroup ? null : <>{f.gate ? gateLabel(f.gate) : 'gate'} · </>}
          {severityWord(f)}
          {f.rule_id ? (
            <span title={f.rule_id}> · {ruleLabel(f.rule_id)}</span>
          ) : null}
        </span>
        {f.file_path && onOpenFile && (
          <Btn external kind="open"
            size="sm"
            variant="ghost"
            type="button"
            onClick={() => onOpenFile(f.file_path!, f.line ?? null)}
            className="!text-2xs"
          >
            Open file
          </Btn>
        )}
      </div>
      <p className="text-fg-secondary leading-snug">{f.message}</p>
      {f.file_path && (
        <p className="text-fg-faint truncate">
          {f.file_path}
          {f.line != null ? `:${f.line}` : ''}
        </p>
      )}
      {action && <div className="flex flex-wrap items-center gap-2 pt-1">{action}</div>}
    </>
  )
  if (inGroup) {
    // One line, the ListRow every console list uses (2026-12-10; four lines a finding made the audit a
    // tall left column): severity and rule, the message with its file under it, the actions at the
    // right edge. The row opens on click: the whole message and file, and the check and rule behind it.
    const where = f.file_path ? `${f.file_path}${f.line != null ? `:${f.line}` : ''}` : null
    return (
      <ListRow
        data-testid="gate-finding-row"
        toggleLabel={`More on: ${f.message}`}
        mark={
          <span
            className={`max-w-40 truncate text-2xs sm:max-w-52 ${inkFor(f)}`}
            title={isSuspected(f) ? SUSPECTED_HINT : f.rule_id ?? undefined}
          >
            {severityWord(f)}
            {f.rule_id ? ` · ${ruleLabel(f.rule_id)}` : ''}
          </span>
        }
        title={<p className={`text-xs font-normal ${ROW_SUB_CUT}`} title={f.message}>{f.message}</p>}
        sub={where ? <span className="text-2xs text-fg-muted" title={where}>{where}</span> : null}
        actions={
          <>
            {f.file_path && onOpenFile && (
              <Btn external kind="open" size="sm" variant="ghost" type="button" onClick={() => onOpenFile(f.file_path!, f.line ?? null)} className="!text-2xs">
                Open file
              </Btn>
            )}
            {action}
          </>
        }
        detail={
          <p className="text-xs text-fg-muted">
            {f.gate ? gateLabel(f.gate) : 'Check'}
            {f.rule_id ? ` · rule ${f.rule_id}` : ''}
          </p>
        }
      />
    )
  }
  return <Card className="p-3 text-2xs space-y-1">{body}</Card>
}
