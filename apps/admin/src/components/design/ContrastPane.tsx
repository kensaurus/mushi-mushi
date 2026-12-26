/**
 * FILE: apps/admin/src/components/design/ContrastPane.tsx
 * PURPOSE: Declared text and background pairs (Design system), the ones that fail first: "Aa" in the text
 *          colour on the background (both from token data), the ratio, the ratio it needs, and a Pass or
 *          Fail said by a shape and a word. A pair that could not be judged gives the server's reason,
 *          never a verdict.
 */

import type { ContrastPairResult } from '../../lib/recipeTypes'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT } from '../../lib/statusWords'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { contrastState } from './designStates'
import { formatRatio } from './designTokens'

const VERDICT: Record<'pass' | 'fail' | 'unknown', { status: RunStatus; word: string }> = {
  pass: { status: 'passed', word: 'Pass' },
  fail: { status: 'failed', word: 'Fail' },
  unknown: { status: 'idle', word: 'Not judged' },
}

const verdictOf = (p: ContrastPairResult): keyof typeof VERDICT => (p.pass === true ? 'pass' : p.pass === false ? 'fail' : 'unknown')
const ORDER = { fail: 0, unknown: 1, pass: 2 }

export function ContrastPane({ pairs }: { pairs: readonly ContrastPairResult[] }) {
  const word = contrastState([...pairs])
  const sorted = [...pairs].sort((a, b) => ORDER[verdictOf(a)] - ORDER[verdictOf(b)])
  return (
    <article className="@container flex min-w-0 flex-col gap-4" data-testid="design-contrast">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={STATUS_WORD_MARK[word.state]} label={STATUS_WORD_TEXT[word.state]} />
          {pairs.length > 0 ? <span>{word.words}</span> : null}
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg">Contrast</h3>
        <p className="max-w-reading text-sm text-fg-secondary">
          {pairs.length > 0 ? 'Whether text can be read on the background you use it on.' : <>No text and background pairs are declared. Add them to <code>mushi.recipe.json</code> to have them checked.</>}
        </p>
      </header>
      {pairs.length > 0 ? (
        <ul className="grid grid-cols-1 gap-x-6 @lg:grid-cols-2">
          {sorted.map((p, i) => {
            const verdict = VERDICT[verdictOf(p)]
            return (
              <li key={`${p.fg}|${p.bg}|${i}`} className="flex min-w-0 items-start gap-4 border-t border-rule-subtle py-3 text-sm" data-testid="contrast-tile">
                {p.fgHex && p.bgHex ? (
                  <span className="flex h-14 w-20 shrink-0 items-center justify-center rounded-sm border border-edge-subtle text-2xl font-semibold" style={{ color: p.fgHex, background: p.bgHex }} role="img" aria-label={`Sample: ${p.fg} on ${p.bg}`}>
                    Aa
                  </span>
                ) : (
                  <span className="flex h-14 w-20 shrink-0 items-center justify-center rounded-sm border border-dashed border-edge text-sm text-fg-secondary">No sample</span>
                )}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    {p.use ? <span className="font-medium text-fg">{p.use}</span> : null}
                    <span className="font-semibold tabular-nums text-fg" data-testid="contrast-ratio">{formatRatio(p.ratio)}</span>
                    <span data-verdict={verdictOf(p)}><StatusPill status={verdict.status} label={verdict.word} /></span>
                  </span>
                  <span className="text-fg-secondary">Needs at least {p.min}:1</span>
                  <span className="text-fg-secondary wrap-anywhere">{p.fg}{p.fgHex ? ` (${p.fgHex})` : ''} on {p.bg}{p.bgHex ? ` (${p.bgHex})` : ''}</span>
                  {p.pass === null && p.problem ? <span className="text-fg wrap-anywhere">{p.problem}</span> : null}
                </span>
              </li>
            )
          })}
        </ul>
      ) : null}
    </article>
  )
}
