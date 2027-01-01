/**
 * FILE: apps/admin/src/components/ground/places/ReleasesGround.tsx
 * PURPOSE: The picture over What went live: one flag per listed deploy, oldest on the left, a tall one where the
 *          deploy carried a fix, a fallen one where it failed, and the version people have now on the hill.
 *          The server lists the newest deploys only; what it left out is said on the soil, never drawn.
 */

import type { ReactNode } from 'react'
import { consoleDate } from '../../../lib/format'
import { appVersionLabel } from '../../../lib/projectHome'
import { RelativeTime } from '../../ui'
import type { DeployRow, DeployTimelineData } from '../../releases/DeployTimeline'
import { DeployAgeText } from '../../release/DeployAgeText'
import { DeployFlag } from '../placeMarks'
import type { GroundScene } from '../GroundBand'
import { PlaceGround } from '../PlaceGround'

const GAP = 15
const HILL = 210

/** The hill on the right, where the version people have now stands. */
const hillOf = (w: number) => (w < 640 ? 96 : HILL)
const placesIn = (deploys: readonly DeployRow[], w: number) => flagPlaces(deploys, 22, w - hillOf(w) - 40)

const fixesIn = (d: DeployRow) => d.fixes.length + d.moreFixes

/** @internal Exported for tests. The deploys that fit, oldest first, and where each stands: days stand apart. */
export function flagPlaces(deploys: readonly DeployRow[], from: number, to: number): Array<{ row: DeployRow; x: number; day: string | null }> {
  const out: Array<{ row: DeployRow; x: number; day: string | null }> = []
  let x = to
  for (let i = 0; i < deploys.length; i++) {
    const row = deploys[i]!
    const day = consoleDate(row.at)
    if (i > 0 && consoleDate(deploys[i - 1]!.at) !== day) x -= GAP * 1.6
    // A fallen flag lies across the ground: it has the room of two.
    if (!row.ok || (i > 0 && !deploys[i - 1]!.ok)) x -= GAP * 0.7
    if (x < from) break
    // The day's name stands under its first deploy, which is the last one met on the way back.
    const older = deploys[i + 1]
    out.unshift({ row, x, day: !older || consoleDate(older.at) !== day ? day : null })
    x -= GAP
  }
  return out
}

/** @internal Exported for tests. The days that are written out: the newest first, each one clear of the next ("30 Dec" and "1 Jan" lay over each other). */
export function dayLabels(places: ReadonlyArray<{ x: number; day: string | null }>): Array<{ x: number; day: string }> {
  const out: Array<{ x: number; day: string }> = []
  for (const { x, day: full } of [...places].reverse()) {
    // From 1 January the days before it carry their year ("30 Dec 2026"): a picture of 30 days does not need it.
    const day = full?.replace(/ \d{4}$/, '')
    // About 7.5 px a letter in the scene's small bold type, and a gap.
    if (day && (out.length === 0 || out[0]!.x - x >= day.length * 7.5 + 10)) out.unshift({ x, day })
  }
  return out
}

export function ReleasesGround({ data }: { data: DeployTimelineData }) {
  const { deploys, live, seenInApp } = data
  // The server names what it could not read: without the failed runs, no failure is not known to be none.
  const failuresUnread = data.unread?.includes('failed deploy runs') ?? false
  const failed = deploys.filter((d) => !d.ok).length
  const fixes = deploys.reduce((n, d) => n + (d.ok ? fixesIn(d) : 0), 0)
  const liveIs = live ? (live.version ? appVersionLabel(live.version) : 'an earlier one') : null
  // A commit code is no name: it stands in the small line, for whoever needs it.
  const code = live && !live.version && live.commit ? ` (${live.commit.slice(0, 7)})` : ''
  const newestFailed = deploys[0]?.ok === false
  const title: ReactNode = newestFailed ? 'The newest deploy failed' : liveIs ? `${live!.version ? liveIs : 'Your newest deploy'} is live` : data.noLiveSite ? 'This app has no live site' : deploys.length > 0 ? 'What is live is not known' : 'No deploy seen yet'
  const waiting = data.notLiveYet.length
  return (
    <PlaceGround
      id="releases"
      label="Deploys, oldest first"
      ready
      testId="releases-ground"
      title={title}
      facts={
        <>
          {live ? <>{newestFailed ? `People still have ${liveIs}, deployed ` : 'Deployed '}<DeployAgeText at={live.at} />{code}. </> : null}
          {deploys.length === 0 && !live ? 'Each deploy of your app plants a flag here.' : null}
          {!live && data.noLiveSite ? 'A merged fix is done. ' : null}
          {data.moreDeploys > 0 ? `Shown: the newest ${deploys.length} of ${deploys.length + data.moreDeploys} in ${data.windowDays} days.` : deploys.length > 0 ? `Shown: the last ${data.windowDays} days.` : null}
          {seenInApp && seenInApp.version !== live?.version ? <span data-testid="release-seen-in-app"> {appVersionLabel(seenInApp.version)} seen in a bug report <span className="whitespace-nowrap"><RelativeTime value={seenInApp.at} />.</span></span> : null}
        </>
      }
      scene={({ w, h, ground }) => {
        const hill = hillOf(w)
        const points: GroundScene['points'] = [[0, h - 52], [w * 0.3, h - 46], [w - hill - 60, h - 52], [w - hill + 20, h - 84], [w, h - 88]]
        const y = ground(points)
        const at = placesIn(deploys, w)
        const flagX = w - hill / 2 + (w < 640 ? -14 : 8)
        return {
          points,
          kenji: live && w >= 640 && (newestFailed || !failuresUnread) ? { at: flagX - 58, pose: newestFailed ? 'oops' : 'allclear', small: true } : null,
          marks: (
            <>
              {at.map(({ row, x }, i) => <DeployFlag key={`${row.commit}${row.at}`} x={x} y={y(x)} ok={row.ok} tall={fixesIn(row) > 0} i={i} />)}
              {live ? <DeployFlag x={flagX} y={y(flagX)} ok tall live i={26} /> : null}
            </>
          ),
          over: dayLabels(at).map((p) => (
            <span key={p.day} className="ground-day" style={{ left: p.x - 6 }} aria-hidden="true">{p.day}</span>
          )),
        }
      }}
      numbers={[
        { n: deploys.length - failed, label: 'went live', mark: <DeployFlag x={-4} y={0} ok tall={false} i={0} /> },
        ...(deploys.length === 0 ? [] : [{ n: failuresUnread ? null : failed, label: failuresUnread ? 'failed: not read' : 'failed', mark: <g transform="translate(0 -2) scale(.74)"><DeployFlag x={0} y={0} ok={false} tall={false} i={0} /></g>, tone: failed > 0 && !failuresUnread ? 'bad' as const : 'plain' as const },
        { n: fixes, label: fixes === 1 ? 'fix in them' : 'fixes in them', mark: <g transform="scale(.72)"><DeployFlag x={-7} y={0} ok tall i={0} /></g> }]),
        ...(waiting > 0 ? [{ n: waiting, label: 'merged, not live yet' }] : []),
      ]}
      left={(w) => {
        const n = w > 0 ? deploys.length - placesIn(deploys, w).length : 0
        return n > 0 ? `${n} older ${n === 1 ? 'flag does' : 'flags do'} not fit here` : null
      }}
    />
  )
}
