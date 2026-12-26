/**
 * FILE: apps/admin/src/components/design/DesignFilePane.tsx
 * PURPOSE: The file in hand (Design system): every hard-coded style the newest scan stored for it, under
 *          the rule it breaks, with its line, the value and the token to use instead, and one fix prompt
 *          for the file.
 */

import { pluralizeWithCount } from '../../lib/format'
import type { DevianceFinding } from '../../lib/recipeTypes'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { PanePart } from '../split/PanePart'
import { fileFixPrompt, type FileGroup } from './designFindings'
import { ruleLabel, swatchColor } from './designTokens'

const SEVERITY: Record<DevianceFinding['severity'], { status: RunStatus; word: string }> = {
  error: { status: 'failed', word: 'Error' },
  warn: { status: 'waiting', word: 'Warning' },
  info: { status: 'idle', word: 'Note' },
}

/** The worst finding's mark stands for the file. */
export function fileMark(g: FileGroup): { status: RunStatus; word: string } {
  return SEVERITY[g.errors > 0 ? 'error' : g.findings.some((f) => f.severity === 'warn') ? 'warn' : 'info']
}

export function DesignFilePane({ group: g }: { group: FileGroup }) {
  const mark = fileMark(g)
  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="design-file">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={mark.status} label={mark.word} />
          <span>{pluralizeWithCount(g.findings.length, 'hard-coded style')}</span>
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-anywhere">{g.file}</h3>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <CopyPromptButton variant="primary" text={fileFixPrompt(g)} label="Copy fix prompt" testId="design-file-fix" />
      </div>
      {g.rules.map(({ rule, count }) => (
        <PanePart key={rule} title={`${ruleLabel(rule)} (${count})`}>
          <ul className="flex flex-col">
            {g.findings.filter((f) => f.rule_id === rule).map((f, i) => (
              <Finding key={f.id ?? `${f.line}:${i}`} finding={f} />
            ))}
          </ul>
        </PanePart>
      ))}
    </article>
  )
}

function Finding({ finding: f }: { finding: DevianceFinding }) {
  const use = f.suggestion
  return (
    <li className="flex min-w-0 items-baseline gap-x-4 border-b border-rule-subtle py-2 text-sm last:border-b-0" title={f.message}>
      <span className="w-16 shrink-0 tabular-nums text-fg-secondary">{f.line === null ? 'No line' : `Line ${f.line}`}</span>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 gap-y-0.5">
        <span className="flex min-w-0 items-baseline gap-2 text-fg">
          <Swatch value={f.value} />
          <code className="wrap-anywhere">{f.value || f.message}</code>
        </span>
        {use ? (
          <span className="flex min-w-0 items-baseline gap-2 text-fg-secondary">
            use
            <Swatch value={use.value} />
            <span className="min-w-0 wrap-anywhere"><code className="text-fg">{use.cssVar ?? use.token}</code>{use.value ? ` (${use.value})` : ''}</span>
          </span>
        ) : f.value ? (
          <span className="min-w-0 text-fg-secondary">{f.message}</span>
        ) : null}
      </span>
    </li>
  )
}

/** A colour beside its name. Nothing for a size or a font. */
function Swatch({ value }: { value: string }) {
  const color = /^#[0-9a-f]{3,8}$/i.test(value) ? value : swatchColor({ hex: null, display: value })
  return color ? <span aria-hidden="true" className="size-4 shrink-0 self-center rounded-sm border border-edge" style={{ background: color }} /> : null
}
