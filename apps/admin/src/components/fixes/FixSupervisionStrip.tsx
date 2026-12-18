/**
 * FILE: apps/admin/src/components/fixes/FixSupervisionStrip.tsx
 * PURPOSE: How AI fixes were supervised over the last 30 days (ADR 0132,
 *          show only), as marks and bars, not sentences (DESIGN-SYSTEM.md,
 *          "Draw the state"):
 *            - shipped without a person reading the diff, out of shipped;
 *            - who decided each fix (person, fold agent, Mushi policy,
 *              external: ADR 0124's four kinds). R4-2 (the lead's decision, on the
 *              owner's delegation, 2026-12-10): "Person (verified)" counts only
 *              decisions a fresh check (authenticator app or passkey) proved; a
 *              console decision nobody proved is "Console (not verified)", taken
 *              out of External, where the server counts it (`consoleUnverified`);
 *              an AI agent's own account (the owner's decision, 2026-12-10) is
 *              "Agent (Claude)", its own count (`byKind.agent`), never a person;
 *            - shipped fixes the regression watch flagged (ADR 0035);
 *            - shipped fixes a person made themselves (a hand fix: their
 *              own pull request, fix_attempts.agent `outside`), out of shipped;
 *            - regressions of AI fixes against hand fixes, each over the
 *              fixes the regression watch followed. Under 10 watched, the
 *              cell says "few" beside the count; it never shows a percentage.
 *          Data: `supervision` on GET /v1/admin/fixes/queue. A number the
 *          server could not read is "Not checked yet", never 0.
 *
 * Console walk r9 (2026-12-11, NEW 4): the deciders bar summed 0+0+7+3+4+1+71 = 86 beside "Shipped
 * unread 78/78". The server's byKind counts every decision in the window (merges, folds, rejections,
 * closes: 15), while "No decision recorded" (71) counts shipped fixes; one bar mixed the two. Now the
 * bar holds the decisions only and says their total, and the shipped fixes with no decision are their
 * own cell over shipped. Each part adds up to the total it is drawn against.
 * Review r9 #2: "Shipped unread" read as Holds' "not read yet". This one counts a read BEFORE the
 * fix shipped; Holds counts a read AFTER it shipped. The label says "before".
 */

import { BarCell } from '../signal/BarCell'
import { BROKE_AFTER_MERGE, FACTS, factAttrs, factWords, shippedBeforeRead, shippedNoDecision, type FactId, type FactValue } from '../../lib/facts'
import { StackedShareBar, type ShareSegment } from '../charts/StackedShareBar'

export interface FixSupervision {
  days: number
  /** Every fix shipped in the window, batch ships included (r8 #2); an older server counts decided ones only. */
  shipped: number
  /** Of `shipped`, fixes with no merge or fold decision recorded (a batch ship, or a PR merged outside); absent from an older server. */
  noDecision?: number
  shippedUnread: number | null
  /** `agent`: an AI agent's own account (R4-2); absent from an older server. */
  byKind: { person: number; agent?: number; fold_agent: number; mushi_policy: number; external: number }
  /** Console decisions nobody proved (R4-2), counted inside byKind.external; absent from an older server. */
  consoleUnverified?: number
  regressed: number | null
  /** Absent from a server before the hand-fix split; null when the attempts could not be read. */
  byAuthor?: { hand: AuthorSide; ai: AuthorSide } | null
}

interface AuthorSide {
  shipped: number
  watched: number | null
  regressed: number | null
}

/** Fewer watched fixes than this and a rate is not worth comparing: the cell says "few". */
const SMALL_SAMPLE = 10

function ratio(n: number | null, of: number, tone: 'danger' | 'warn', label: string) {
  if (n === null) return <span className="text-2xs text-fg-muted">Not checked yet</span>
  return <BarCell value={n} max={Math.max(of, 1)} tone={n > 0 ? tone : 'ok'} text={`${n}/${of}`} label={label} widthClass="w-12" />
}

/** A registered fact's bar (lib/facts.ts): its one name, its one wording, and its tag. */
function factCell(id: FactId, v: FactValue | null, tone: 'danger' | 'warn') {
  if (v === null || v.of === undefined) return <span className="text-2xs text-fg-muted">Not checked yet</span>
  return <BarCell value={v.value} max={Math.max(v.of, 1)} tone={v.value > 0 ? tone : 'ok'} text={factWords(id, v)} label={FACTS[id].scope} widthClass="w-12" />
}

/** Regressions over the watched fixes of one side, with its sample size in view. */
function regressionCell(side: AuthorSide, label: string, testId: string) {
  let body
  if (side.watched === null || side.regressed === null) body = <span className="text-2xs text-fg-muted">Not checked yet</span>
  else if (side.watched === 0) body = <span className="text-2xs text-fg-muted">None watched</span>
  else
    body = (
      <>
        <BarCell value={side.regressed} max={side.watched} tone={side.regressed > 0 ? 'warn' : 'ok'} text={`${side.regressed}/${side.watched}`} label={`${label} fixes that broke something after merging`} widthClass="w-10" />
        {side.watched < SMALL_SAMPLE && (
          <span className="text-2xs text-fg-muted" title={`Only ${side.watched} watched: too few to compare`} data-testid={`${testId}-few`}>
            few
          </span>
        )}
      </>
    )
  return (
    <span className="inline-flex items-center gap-1.5" data-testid={testId}>
      <span className="text-fg-secondary">{label}</span>
      {body}
    </span>
  )
}

/**
 * @internal Exported for tests. The deciders bar: every decision in the window by who made it, and
 * their total. Never the shipped fixes with no decision: those are not decisions (r9 NEW 4).
 */
export function deciderSegments(data: Pick<FixSupervision, 'byKind' | 'consoleUnverified'>): { segments: ShareSegment[]; total: number } {
  const k = data.byKind
  const unverified = data.consoleUnverified
  const segments: ShareSegment[] = [
    { key: 'person', label: 'Person (verified)', value: k.person, barClass: 'bg-ok', textClass: 'text-ok', glyph: '●' },
    // Its own count on the server, never inside Person or External.
    ...(k.agent === undefined ? [] : [{ key: 'agent', label: 'Agent (Claude)', value: k.agent, barClass: 'bg-brand', textClass: 'text-brand', glyph: '◇' }]),
    { key: 'fold_agent', label: 'Fold agent', value: k.fold_agent, barClass: 'bg-warn', textClass: 'text-warn', glyph: '■' },
    { key: 'mushi_policy', label: 'Mushi Mushi policy', value: k.mushi_policy, barClass: 'bg-info', textClass: 'text-info', glyph: '▲' },
    // Counted inside External by the server: shown apart, never twice.
    ...(unverified === undefined
      ? []
      : [{ key: 'console_unverified', label: 'Console (not verified)', value: unverified, barClass: 'bg-danger', textClass: 'text-danger', glyph: '▼' }]),
    { key: 'external', label: 'External', value: Math.max(0, k.external - (unverified ?? 0)), barClass: 'bg-fg-secondary', textClass: 'text-fg-secondary', glyph: '◆' },
  ]
  return { segments, total: segments.reduce((n, s) => n + s.value, 0) }
}

export function FixSupervisionStrip({ data }: { data: FixSupervision | null | undefined }) {
  if (!data) return null
  const { segments, total } = deciderSegments(data)
  return (
    <section aria-label={`Supervision, last ${data.days} days`} className="layout-section" data-testid="fix-supervision">
      <h2 className="mb-1 flex items-baseline gap-2 text-sm font-semibold text-fg">
        Supervision
        <span className="text-xs font-normal text-fg-muted">last {data.days} days</span>
      </h2>
      {/* One fact a line: its name on the left, its number and bar at the right edge (ADR 0147). */}
      <dl className="flex flex-col divide-y divide-rule-subtle text-xs [&>div]:py-2 [&>div:last-child]:pb-0">
        {/* One fact, one place (lib/facts.ts, review 2026-12-16): each name says whether it counts all fixes or held ones only. */}
        <div className="flex items-center justify-between gap-3">
          <dt className="text-fg-secondary">{FACTS['fixes.shipped_before_read_30d'].name}</dt>
          <dd data-testid="fix-supervision-unread" {...factAttrs('fixes.shipped_before_read_30d', shippedBeforeRead(data))}>
            {factCell('fixes.shipped_before_read_30d', shippedBeforeRead(data), 'danger')}
          </dd>
        </div>
        {data.noDecision !== undefined && (
          <div className="flex items-center justify-between gap-3">
            <dt className="text-fg-secondary">{FACTS['fixes.shipped_no_decision_30d'].name}</dt>
            <dd data-testid="fix-supervision-no-decision" {...factAttrs('fixes.shipped_no_decision_30d', shippedNoDecision(data))}>
              {factCell('fixes.shipped_no_decision_30d', shippedNoDecision(data), 'warn')}
            </dd>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <dt className="text-fg-secondary" data-testid="fix-supervision-deciders-label">
            {total === 1 ? '1 decision, by' : `${total} decisions, by`}
          </dt>
          <dd className="min-w-0" data-testid="fix-supervision-deciders">
            <StackedShareBar segments={segments} ariaLabel={`Who made the ${total} ${total === 1 ? 'decision' : 'decisions'} (merges, folds, rejections, closes)`} />
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-fg-secondary" title={BROKE_AFTER_MERGE.scope}>{BROKE_AFTER_MERGE.name}</dt>
          <dd data-testid="fix-supervision-regressed">{ratio(data.regressed, data.shipped, 'warn', BROKE_AFTER_MERGE.scope)}</dd>
        </div>
        {data.byAuthor !== undefined && (
          <>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-fg-secondary">Fixed by hand</dt>
              <dd data-testid="fix-supervision-hand">
                {data.byAuthor === null ? (
                  <span className="text-2xs text-fg-muted">Not checked yet</span>
                ) : (
                  <BarCell value={data.byAuthor.hand.shipped} max={Math.max(data.shipped, 1)} tone="info" text={`${data.byAuthor.hand.shipped}/${data.shipped}`} label="Shipped fixes a person made themselves" widthClass="w-12" />
                )}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-fg-secondary" title={BROKE_AFTER_MERGE.scope}>The same, by maker</dt>
              <dd className="flex flex-wrap items-center gap-x-3" data-testid="fix-supervision-by-maker">
                {data.byAuthor === null ? (
                  <span className="text-2xs text-fg-muted">Not checked yet</span>
                ) : (
                  <>
                    {regressionCell(data.byAuthor.ai, 'AI', 'fix-supervision-ai-regressed')}
                    {regressionCell(data.byAuthor.hand, 'Hand', 'fix-supervision-hand-regressed')}
                  </>
                )}
              </dd>
            </div>
          </>
        )}
      </dl>
    </section>
  )
}
