/**
 * FILE: apps/admin/src/components/home/SignOffHero.tsx
 * PURPOSE: Home's second tile (spec §3.6 item 1; a tile since ADR 0147): the fixes that shipped past a
 *          hold and that nobody has read, the riskiest counted first, how long they take, and the way
 *          to Sign-offs. Only a person can clear these. Words: lib/signOffs.ts.
 */

import { KpiTile, KpiTilePlaceholder } from '../ui'
import { StackedShareBar } from '../charts/StackedShareBar'
import { StatusGlyph } from '../signal/StatusGlyph'
import { leadCount, SIGN_OFFS_PATH, signOffDetail, signOffHeadline, signOffProgress, type SignOffCountsState } from '../../lib/signOffs'
import { factAttrs, heldReadLeast } from '../../lib/facts'

const LABEL = 'Fixes nobody has read'

export function SignOffHero({ state, projectId }: { state: SignOffCountsState; projectId: string }) {
  if (state.kind === 'pending') return <KpiTilePlaceholder label={LABEL} />
  if (state.kind !== 'ready') {
    return (
      <KpiTile
        mark={<StatusGlyph tone="off" />}
        label={LABEL}
        value={null}
        unread={state.kind === 'failed' ? 'Could not be read just now.' : 'Owners and members read these.'}
        data-testid="home-sign-off-unread"
      />
    )
  }
  const { counts } = state
  // The number its headline says (console review 2026-12-18, N4a: the tile said 18 and the screen
  // reader 17). A fix that only changes a check's own baseline is not in it: it can wait, and the
  // (i) says it once, beside the reading time that covers it (signOffDetail).
  const lead = leadCount(counts)
  const later = Math.max(0, counts.unreviewed - lead)
  const unknown = Math.min(lead, counts.riskUnknownUnreviewed ?? 0)
  const { time } = signOffProgress(counts)
  // A fix with no file list leads too, and its risk is not known: "4 high-risk" stood beside "0 of them
  // high risk" on Fixes (walk of 2026-12-27).
  const unit = unknown > 0 ? 'to read first' : 'high-risk'
  return (
    <KpiTile
      mark={<StatusGlyph tone={lead > 0 ? 'warn' : later > 0 ? 'info' : 'ok'} />}
      label={LABEL}
      help={lead > 0 ? [signOffHeadline(counts), signOffDetail(counts)].filter(Boolean).join('. ') : undefined}
      value={lead.toLocaleString('en-US')}
      unit={unit}
      to={`${SIGN_OFFS_PATH}?project=${encodeURIComponent(projectId)}`}
      linkLabel="Read"
      data-testid="home-sign-off-hero"
    >
      {/* Its own line, never broken inside "at least 35½ hours" (console review 2026-12-18, G6): the
          fact keeps its one wording (lib/facts.ts), so the time is never shortened to "35½ h". */}
      {time ? (
        <p className="text-sm text-fg-secondary" data-testid="home-sign-off-time" {...factAttrs('held.read_least_minutes', heldReadLeast(counts))}>
          <span className="whitespace-nowrap">{time}</span> to read
        </p>
      ) : null}
      {counts.unreviewed > 0 ? (
        <StackedShareBar
          ariaLabel="Fixes that went live without an OK and nobody read"
          segments={[
            // The two parts of the number above, as the row of the list names them: 5 is 4 and 1.
            { key: 'high', label: 'high risk', value: lead - unknown, barClass: 'bg-sev-high', textClass: 'text-part-amber-1', glyph: '◆' },
            ...(unknown > 0 ? [{ key: 'unknown', label: 'risk unknown', value: unknown, barClass: 'bg-sev-high', textClass: 'text-part-amber-1', glyph: '◇', unsure: true }] : []),
            { key: 'later', label: 'can wait', value: later, barClass: 'bg-surface-raised', textClass: 'text-fg', glyph: '○' },
          ]}
        />
      ) : (
        <p className="text-sm text-fg-secondary">No fix that went live without an OK waits for you.</p>
      )}
    </KpiTile>
  )
}
