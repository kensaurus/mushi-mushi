/**
 * FILE: apps/admin/src/components/home/SignOffHero.tsx
 * PURPOSE: Home's second tile (spec §3.6 item 1; a tile since ADR 0147): the fixes that shipped past a
 *          hold and that nobody has read, as many as the menu and the list say, how many of them are high
 *          risk, how long those take, and the way to Sign-offs. Only a person can clear these. Words: lib/signOffs.ts.
 */

import { KpiTile, KpiTilePlaceholder } from '../ui'
import { StackedShareBar } from '../charts/StackedShareBar'
import { StatusGlyph } from '../signal/StatusGlyph'
import { leadCount, SIGN_OFFS_PATH, signOffDetail, signOffHeadline, signOffProgress, type SignOffCountsState } from '../../lib/signOffs'
import { factAttrs, heldReadLeast } from '../../lib/facts'

const LABEL = 'Changes to read'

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
  // The risky ones, as the headline in the (i) counts them. A fix that only changes a check's own baseline
  // is not among them: it can wait, and the (i) says it once (signOffDetail).
  const lead = leadCount(counts)
  const later = Math.max(0, counts.unreviewed - lead)
  const unknown = Math.min(lead, counts.riskUnknownUnreviewed ?? 0)
  const { time } = signOffProgress(counts)
  return (
    <KpiTile
      mark={<StatusGlyph tone={lead > 0 ? 'warn' : later > 0 ? 'info' : 'ok'} />}
      label={LABEL}
      help={lead > 0 ? [signOffHeadline(counts), signOffDetail(counts)].filter(Boolean).join('. ') : undefined}
      value={counts.unreviewed.toLocaleString('en-US')}
      unit={counts.unreviewed > 0 ? `${(lead - unknown).toLocaleString('en-US')} of them high risk` : undefined}
      to={`${SIGN_OFFS_PATH}?project=${encodeURIComponent(projectId)}`}
      linkLabel="Read"
      data-testid="home-sign-off-hero"
    >
      {/* Its own line, never broken inside "at least 35½ hours" (console review 2026-12-18, G6): the
          fact keeps its one wording (lib/facts.ts), so the time is never shortened to "35½ h". */}
      {time ? (
        <p className="text-sm text-fg-secondary" data-testid="home-sign-off-time" {...factAttrs('held.read_least_minutes', heldReadLeast(counts))}>
          <span className="whitespace-nowrap">{time}</span> for {unknown === lead ? 'the ones of unknown risk' : 'the risky ones'}
        </p>
      ) : null}
      {counts.unreviewed > 0 ? (
        <StackedShareBar
          ariaLabel="Changes to read"
          segments={[
            // The parts of the number above.
            { key: 'high', label: 'high risk', value: lead - unknown, barClass: 'bg-sev-high', textClass: 'text-part-amber-1', glyph: '◆' },
            ...(unknown > 0 ? [{ key: 'unknown', label: 'risk unknown', value: unknown, barClass: 'bg-sev-high', textClass: 'text-part-amber-1', glyph: '◇', unsure: true }] : []),
            { key: 'later', label: 'can wait', value: later, barClass: 'bg-surface-raised', textClass: 'text-fg', glyph: '○' },
          ]}
        />
      ) : (
        <p className="text-sm text-fg-secondary">You have read every change that went live without your OK.</p>
      )}
    </KpiTile>
  )
}
