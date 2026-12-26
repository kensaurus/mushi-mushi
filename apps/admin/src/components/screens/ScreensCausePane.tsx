/**
 * FILE: apps/admin/src/components/screens/ScreensCausePane.tsx
 * PURPOSE: One problem of a check beside the list of problems: what is wrong, the fix, the pictures of
 *          the screens it was seen on, and your verdict. A picture opens that screen's review in its place.
 */

import { ScoreBadge } from '../ui'
import { BugFactsBeside, Fact } from '../reports/BugFacts'
import { causeScreenList, splitCauseTitle, UX_DIMENSION_LABEL, type UxScorecardCause } from '../../lib/uxScorecard'
import { CauseMark, type Verdicts } from './ScreensCauses'
import { ScreensFindingActions } from './ScreensFindingActions'
import type { MapScreen } from './ScreensMap'

export function ScreensCausePane({ cause: c, screens, verdicts, fixed, lead, onOpenScreen }: {
  cause: UxScorecardCause
  screens: readonly MapScreen[]
  verdicts: Verdicts
  fixed: boolean
  /** Its verdict is the page's filled button: nothing louder asks first. */
  lead: boolean
  onOpenScreen: (key: string) => void
}) {
  const { short, detail } = splitCauseTitle(c.title)
  const disagree = c.kind === 'contradiction'
  const seen = causeScreenList(c, screens.flatMap((s) => (s.row ? [s.row] : [])))
  return (
    <div className="@container flex min-w-0 flex-col gap-3" data-testid="screens-cause-pane" data-finding={c.patternKey}>
      <div className="flex min-w-0 flex-col gap-1">
        <CauseMark cause={c} fixed={fixed} />
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">{short}</h3>
      </div>
      <ScreensFindingActions projectId={verdicts.projectId} runId={verdicts.runId} cause={c} lead={lead} onChanged={verdicts.onChanged} checkedAt={verdicts.checkedAt ?? null} />
      <BugFactsBeside
        facts={
          <>
            <Fact label="About">{UX_DIMENSION_LABEL[c.dimension]}</Fact>
            <Fact label="Where">{detail}</Fact>
          </>
        }
      >
        {c.problem ? (
          <section>
            <h4 className="mb-1 text-sm font-semibold text-fg">What is wrong</h4>
            <p className="max-w-reading text-sm text-fg">{c.problem}</p>
          </section>
        ) : null}
        <section>
          <h4 className="mb-1 text-sm font-semibold text-fg">Fix</h4>
          <p className="max-w-reading text-sm text-fg">{c.fix}</p>
        </section>
      </BugFactsBeside>
      {seen.length > 0 ? (
        <section className="border-t border-rule-subtle pt-3">
          <h4 className="mb-1 text-sm font-semibold text-fg">
            {disagree ? 'Screens compared' : 'Seen on'} <span className="font-normal tabular-nums text-fg-muted">{seen.length}</span>
          </h4>
          {disagree ? <p className="mb-2 text-sm text-fg-secondary">These screens say different things about the same subject. The problem may show on only one of them.</p> : null}
          <ul className="grid grid-cols-2 gap-3 @lg:grid-cols-3" data-testid="screens-cause-screens">
            {seen.map((s) => {
              const screen = screens.find((x) => x.key === s.key)
              return (
                <li key={s.key} className="min-w-0">
                  <button type="button" onClick={() => onOpenScreen(s.key)} title={s.key} className="group flex w-full min-w-0 flex-col gap-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">
                    {screen?.url ? (
                      <img src={screen.url} alt="" loading="lazy" className="aspect-[16/10] w-full border border-rule bg-surface-overlay object-cover object-top group-hover:border-fg-muted" />
                    ) : null}
                    <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg group-hover:underline">
                      <span className="min-w-0 truncate">{s.label}</span>
                      {screen?.row && !screen.row.sameAs ? <ScoreBadge score={screen.row.overall} className="ml-auto shrink-0" /> : null}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
