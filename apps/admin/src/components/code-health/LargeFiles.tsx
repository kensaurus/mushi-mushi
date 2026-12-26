/**
 * FILE: apps/admin/src/components/code-health/LargeFiles.tsx
 * PURPOSE: The large files, longest first, as bars against one budget line. A row opens to how to split that
 *          file and a prompt for the editor. Only files past the budget have a colour. The bars and
 *          the "How to split each file" list were two lists of the same files until 2026-12-25.
 */

import { useState } from 'react'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'
import { Btn, FindingSeverityBadge } from '../ui'
import type { GodFileFinding } from './codeSizes'

const LINE_BUDGET = 2000
/** Rows before "Show all". */
const FIRST_ROWS = 12

const SEVERITY_ORDER = { error: 0, warn: 1, info: 2 } as const

/** Over budget first, then the longest; a finding without a length comes last in its group. */
export function largestFirst(files: readonly GodFileFinding[]): GodFileFinding[] {
  return [...files].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (b.line ?? 0) - (a.line ?? 0))
}

/** The facts and the task, for the editor. */
function splitPrompt(f: GodFileFinding): string {
  const size = f.line != null ? `${f.file_path ?? f.rule_id} has ${f.line.toLocaleString('en-US')} lines; the budget is ${LINE_BUDGET.toLocaleString('en-US')}.` : `${f.file_path ?? f.rule_id}: ${f.message}`
  const hint = f.suggested_fix?.hint != null ? ` ${String(f.suggested_fix.hint)}` : ''
  return `${size}${hint}\n\nSplit it into smaller files without changing what the app does, then run the tests.`
}

function splitPath(path: string): [folder: string, name: string] {
  const at = path.lastIndexOf('/') + 1
  return [path.slice(0, at), path.slice(at) || path]
}

const NAME = 'w-80 min-w-0 shrink-0 max-lg:w-56 phone:w-auto phone:flex-1'
const BAR = 'relative min-w-0 flex-1 self-stretch phone:order-last phone:h-3 phone:basis-full phone:self-auto'
const LINES = 'w-24 shrink-0 text-right tabular-nums'

export function LargeFiles({ files, openId, onOpen }: { files: readonly GodFileFinding[]; openId: string | null; onOpen: (id: string | null) => void }) {
  const [all, setAll] = useState(false)
  if (files.length === 0) return <p className="text-sm text-fg-secondary">No file is over its budget in the latest push.</p>
  const sorted = largestFirst(files)
  const shown = all ? sorted : sorted.slice(0, FIRST_ROWS)
  const max = Math.max(LINE_BUDGET * 1.25, ...files.map((f) => f.line ?? 0))
  const budgetLeft = { left: `${(LINE_BUDGET / max) * 100}%` }
  return (
    <div data-testid="large-files">
      <div className="flex gap-3 text-xs text-fg-secondary" aria-hidden="true">
        <span className={NAME}>File</span>
        <span className="relative h-5 min-w-0 flex-1">
          <span className="absolute -translate-x-1/2 whitespace-nowrap phone:static phone:block phone:translate-x-0 phone:text-right" style={budgetLeft}>Budget: {LINE_BUDGET.toLocaleString('en-US')} lines</span>
        </span>
        <span className={`${LINES} phone:hidden`}>Lines</span>
      </div>
      <ul className="border-t border-rule-subtle">
        {shown.map((f, i) => {
          const [folder, name] = splitPath(f.file_path ?? f.rule_id)
          const over = f.severity === 'error'
          const open = openId === f.id
          return (
            <li key={f.id} data-severity={f.severity}>
              <details open={open}>
                <summary
                  className="flex min-h-9 cursor-pointer list-none flex-wrap items-center gap-x-3 text-sm hover:bg-surface-hover phone:gap-y-1 phone:py-2"
                  onClick={(e) => {
                    e.preventDefault()
                    onOpen(open ? null : f.id)
                  }}
                >
                  <span className={`${NAME} truncate`} title={f.file_path ?? undefined}>
                    <span className="font-medium text-fg">{name}</span>
                    {folder ? <span className="ml-2 text-fg-secondary">{folder}</span> : null}
                  </span>
                  <span className={BAR} aria-hidden="true">
                    {f.line != null ? <span className={`absolute inset-y-0 left-0 my-auto h-3 rounded-r-sm ${over ? 'bg-danger' : 'bg-fg-muted'}`} style={{ width: `${(f.line / max) * 100}%` }} /> : null}
                    <span className="absolute inset-y-0 border-l border-dashed border-fg" style={budgetLeft} />
                  </span>
                  <span className={`${LINES} font-medium ${over ? 'text-danger' : 'text-fg'}`}>{f.line != null ? f.line.toLocaleString('en-US') : 'Not counted'}</span>
                  <span className="sr-only">{f.line != null ? 'lines' : ''}</span>
                </summary>
                <div className="flex flex-col items-start gap-2 pt-1 pb-4 text-sm" data-testid="large-file-detail">
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {over ? <FindingSeverityBadge severity={f.severity} /> : null}
                    <span className="wrap-anywhere text-fg-secondary">{f.message}</span>
                  </p>
                  {f.suggested_fix?.hint != null ? <p className="max-w-reading text-base text-fg">{String(f.suggested_fix.hint)}</p> : null}
                  <CopyPromptButton text={splitPrompt(f)} label="Copy split prompt" variant={i === 0 ? 'primary' : 'tonal'} testId="copy-split-prompt" />
                </div>
              </details>
            </li>
          )
        })}
      </ul>
      {sorted.length > FIRST_ROWS && !all ? (
        <Btn kind="open" size="sm" variant="ghost" className="mt-2" onClick={() => setAll(true)}>
          Show all {sorted.length} files
        </Btn>
      ) : null}
    </div>
  )
}
