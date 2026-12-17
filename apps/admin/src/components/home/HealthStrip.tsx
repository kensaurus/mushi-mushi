/**
 * FILE: apps/admin/src/components/home/HealthStrip.tsx
 * PURPOSE: Four traffic lights for the app: is the site up, is it
 *          erroring, is the SDK sending, is CI on main green. Each light has
 *          a word beside its colour and links to where its number came from;
 *          one that is not connected says how to connect it.
 */

import { isSdkSetupHref } from '../../lib/homeSetupFocus'
import { Link } from 'react-router-dom'
import { Btn, PanelHeader, RelativeTime } from '../ui'
import type { HealthSignal, HomeSection } from '../../lib/projectHome'
import { StatusGlyph, TONE_INK } from '../signal/StatusGlyph'
import { healthDisplayTone, healthLightWord } from '../../lib/homeView'
import { HomeSectionBody } from './HomeSectionBody'
import { homeConnectHref } from '../../lib/homeConnectHref'
import { DayBars } from '../charts/DayBars'
import { useState } from 'react'
import { apiFetchMutate } from '../../lib/supabase'

export function HealthStrip({
  section,
  hideSetupConnect = false,
  reportsDaily,
  projectId = null,
  onChanged,
}: {
  section: HomeSection<HealthSignal[]>
  /** The open app, for the site light's "No live site" choice (J7). */
  projectId?: string | null
  /** Re-reads Home after that choice. */
  onChanged?: () => void
  /** The setup checklist shows the report-button step: tiles keep their status, not a second button for it. */
  hideSetupConnect?: boolean
  /** Bug reports per day, oldest first, ending today (Home's week series): drawn beside "Bugs today". */
  reportsDaily?: readonly number[] | null
}) {
  return (
    // ADR 0099: the lights are rows of one ruled table (label, mark and value,
    // when), not a grid of boxed tiles.
    <section aria-label="App health" data-testid="home-health" className="layout-section min-w-0">
      <PanelHeader title="Health" uppercase={false} level="section" as="h2" />
      <HomeSectionBody section={section} what="the app's health" notConnectedText="No health signals yet.">
        {(signals) => (
          <ul className="divide-y divide-rule-subtle">
            {signals.map((s) => (
              <li key={s.id} className="min-w-0">
                <HealthTile
                  signal={hideSetupConnect && isSdkSetupHref(s.connect?.to) ? { ...s, connect: null } : s}
                  daily={s.id === 'errors' && reportsDaily && reportsDaily.length > 1 ? reportsDaily : null}
                  projectId={projectId}
                  onChanged={onChanged}
                />
              </li>
            ))}
          </ul>
        )}
      </HomeSectionBody>
    </section>
  )
}

/**
 * What each light's time is: "Up · yesterday" read as if the site was up
 * yesterday, when it was the last check (UX review 2026-11-22).
 */
const AT_LABEL: Record<string, string> = {
  site: 'Checked',
  errors: 'Last report',
  sdk: 'Last check-in',
  ci: 'Last run',
  setup: 'Last test',
}

/**
 * @internal Exported for tests. Review r4 P2-12 (2026-12-15): beside "Last check did not run" the time
 * read "Checked 3 days ago", which says the opposite. A check that did not run was only tried.
 */
export function healthAtLabel(id: string, headline?: string | null): string {
  if (headline && /did not run/i.test(headline)) return 'Last tried'
  return AT_LABEL[id] ?? 'Updated'
}

/**
 * The lights in a builder's words (console audit 2026-11-11): the server
 * names them "SDK sending" and "CI", and its connect buttons "Install the
 * SDK" / "Set up the SDK". Unknown ids keep the server's words.
 */
const PLAIN_LABEL: Record<string, string> = {
  site: 'Is my site up?',
  errors: 'Bugs today',
  // What the light measures is the button checking in, not reports accepted: "working" beside "the server refused
  // 8 reports" read as untrue (Screens check 2026-12-05); the value says "Sending". Refused reports have their own
  // line in Needs you. Short enough for the 144 px label column ("Report button conne…" on the local check).
  sdk: 'Report button',
  ci: 'Tests on your code',
}
const PLAIN_CONNECT: Record<string, string> = {
  'Install the SDK': 'Add the report button',
  'Set up the SDK': 'Add the report button',
}

/**
 * @internal Exported for tests.
 * The detail line only when it adds something the mark does not: a problem
 * to read. "Passing / 4 checks green on the latest commit" said one state
 * twice (fresh-eyes sweep 2026-11-18); a good or unconnected light keeps the
 * mark and the number, with the sentence as a tooltip.
 */
export function showHealthDetail(s: Pick<HealthSignal, 'light' | 'detail'>): boolean {
  return !!s.detail && (s.light === 'bad' || s.light === 'warn')
}

function HealthTile({
  signal: server,
  daily,
  projectId = null,
  onChanged,
}: {
  signal: HealthSignal
  daily: readonly number[] | null
  projectId?: string | null
  onChanged?: () => void
}) {
  const s: HealthSignal = {
    ...server,
    label: PLAIN_LABEL[server.id] ?? server.label,
    ...(server.connect ? { connect: { ...server.connect, label: PLAIN_CONNECT[server.connect.label] ?? server.connect.label } } : {}),
  }
  const tone = healthDisplayTone(s)
  return (
    <div
      className="flex min-h-8 min-w-0 items-center gap-x-3 py-1"
      data-testid={`home-health-${s.id}`}
    >
      <span className="w-36 shrink-0 truncate text-xs text-fg-secondary" data-meta>{s.label}</span>
      <div className="min-w-0 flex-1">
        {/* One link per light, on its value (ADR 0069). The state is the mark and its colour; the word stays for screen readers. */}
        <Link
          to={s.href}
          className={`inline-flex min-h-6 min-w-0 items-center gap-1.5 text-sm font-medium leading-tight max-sm:min-h-10 hover:underline ${TONE_INK[tone]}`}
          title={s.detail ?? undefined}
          data-tone={tone}
        >
          <StatusGlyph tone={tone} label={healthLightWord(s)} />
          <span className="min-w-0 truncate">{s.headline}</span>
        </Link>
        {showHealthDetail(s) && !daily && <p className="line-clamp-1 text-sm leading-snug text-fg-muted">{s.detail}</p>}
      </div>
      {/* ADR 0099: "55 new, rising" is drawn, not only said: reports per day, today in full ink. */}
      {daily ? (
        <span className={`hidden shrink-0 sm:inline-flex ${TONE_INK[tone]}`} title={s.detail ?? undefined}>
          <DayBars values={daily} label="Bug reports" data-testid="home-health-errors-days" />
        </span>
      ) : null}
      <div className="flex shrink-0 items-center justify-end gap-2 whitespace-nowrap">
        {s.at && (
          <span className="text-2xs tabular-nums text-fg-faint" data-meta>
            {healthAtLabel(s.id, s.headline)} <RelativeTime value={s.at} />
          </span>
        )}
        {s.liveSite && projectId ? (
          <LiveSiteChoice projectId={projectId} noLiveSite={s.liveSite === 'suggest'} label={s.liveSite === 'suggest' ? 'No live site' : 'It has a live site'} onChanged={onChanged} />
        ) : null}
        {s.connect && (
          <Btn kind="open" size="sm" variant="link" to={homeConnectHref(s.connect)}>
            {s.connect.label}
          </Btn>
        )}
      </div>
    </div>
  )
}

/**
 * The owner's explicit choice (J7): an app with no live site (a local or desktop app) stops being
 * asked to turn on the live-site watch. Home only suggests it; the owner decides, and can undo it.
 */
function LiveSiteChoice({ projectId, noLiveSite, label, onChanged }: { projectId: string; noLiveSite: boolean; label: string; onChanged?: () => void }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <Btn kind="save"
      size="sm"
      variant="link"
      loading={busy}
      title={failed ? 'Could not save. Try again.' : undefined}
      data-testid="home-health-site-choice"
      onClick={async () => {
        setBusy(true)
        const res = await apiFetchMutate(`/v1/admin/projects/${encodeURIComponent(projectId)}/home/live-site`, {
          method: 'POST',
          body: JSON.stringify({ noLiveSite }),
        })
        setBusy(false)
        setFailed(!res.ok)
        if (res.ok) onChanged?.()
      }}
    >
      {label}
    </Btn>
  )
}
