/**
 * FILE: apps/admin/src/components/upkeep/CiAllApps.tsx
 * PURPOSE: The look at the CI for all apps of a team (ADR 0162): one line for each app with its state, and one button
 *          for the ticked ones. Three run at a time and the others wait; a reload of the page goes on with them.
 *          A team with one app, and a server without the list, show nothing.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { appState, AT_ONCE, keepBatch, readBatch, refusedNow, type CiBatch } from '../../lib/ciAllApps'
import { ciAppsPath, ciChecksPage, connectGithubPage, endedSince, LOOK_POLL_MS, startCiLook, type CiAppLine } from '../../lib/ciUpkeep'
import { LINK_ACCENT } from '../../lib/chipTone'
import { consoleClock, pluralizeWithCount } from '../../lib/format'
import { isPublicDemo } from '../../lib/publicDemo'
import { isOlderServer } from '../../lib/upkeep'
import { usePageData } from '../../lib/usePageData'
import { useIdleGatedReload } from '../../lib/userIdle'
import { StatusGlyph } from '../signal/StatusGlyph'
import { Btn, Section } from '../ui'
import { ListRow, ListRows } from '../ui/page-layout'
import { CiLookTime, useStillToCome } from './CiLookRunning'

const TITLE = 'All your apps'

export function CiAllApps({ orgId, openApp, onStarted }: { orgId: string; openApp: string | null; /** A look at the open app has started. */ onStarted: () => void }) {
  const { data, error, reload } = usePageData<{ apps: CiAppLine[] }>(ciAppsPath(orgId), { deps: [orgId], scope: 'enumeration' })
  const apps = data?.apps
  const [ticks, setTicks] = useState<Record<string, boolean>>({})
  const [batch, setBatch] = useState<CiBatch | null>(() => readBatch(orgId))
  // Started from here, until a reading of the list knows it: app to the time the server gave it.
  const [started, setStarted] = useState<Record<string, string>>({})
  const asking = useRef(new Set<string>())

  useEffect(() => keepBatch(orgId, batch), [orgId, batch])

  const runningSince = useCallback((a: CiAppLine): string | null => {
    const mine = started[a.projectId]
    return a.running?.startedAt ?? (mine && !endedSince(mine, [a.look?.at, a.failed?.at]) ? mine : null)
  }, [started])
  const running = apps?.filter((a) => runningSince(a)).length ?? 0
  const waiting = batch?.waiting.length ?? 0
  const working = running + waiting > 0

  // The next app starts on a reading, so after a press here it goes on also for a person who only watches, or looks at
  // another tab. That ends by itself: the waiting ones get fewer, and the server gives up on a look after minutes.
  const gated = useIdleGatedReload(reload)
  const poll = batch ? reload : gated
  useEffect(() => {
    if (!working) return
    const t = window.setInterval(poll, LOOK_POLL_MS)
    return () => window.clearInterval(t)
  }, [working, poll])
  // Apps whose last look has only just ended: the server would refuse them.
  const resting = (a: CiAppLine) => a.restUntil !== null && Date.parse(a.restUntil) > Date.now()
  const soonest = apps?.filter((a) => a.mayChange && a.connected && resting(a)).map((a) => a.restUntil!).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
  useStillToCome(soonest)

  // The next ones start as soon as there is room.
  useEffect(() => {
    if (!apps || !batch) return
    const free = AT_ONCE - running - asking.current.size
    const next = batch.waiting.filter((id) => !asking.current.has(id)).slice(0, Math.max(0, free))
    for (const id of next) {
      asking.current.add(id)
      void startCiLook(id).then((res) => {
        asking.current.delete(id)
        const startedAt = res.data?.running.startedAt
        if (res.ok && startedAt) setStarted((s) => ({ ...s, [id]: startedAt }))
        const why = res.ok || res.error?.code === 'TASK_ALREADY_RUNNING' ? null : res.error?.message ?? 'Try again.'
        setBatch((b) => b && { ...b, waiting: b.waiting.filter((x) => x !== id), refused: why ? { ...b.refused, [id]: why } : b.refused })
        reload()
        if (id === openApp) onStarted()
      })
    }
  }, [apps, batch, running, reload, openApp, onStarted])

  if (!apps) return error && !isOlderServer(error) ? <Section title={TITLE}><p className="text-sm text-fg-secondary">Your apps could not be loaded. <Btn kind="quiet" size="sm" variant="ghost" onClick={reload}>Try again</Btn></p></Section> : null
  if (apps.length < 2) return null

  const may = (a: CiAppLine) => a.mayChange && a.connected
  const ticked = (a: CiAppLine) => may(a) && (ticks[a.projectId] ?? !isPublicDemo(a))
  const wanted = apps.filter(ticked)
  const chosen = wanted.filter((a) => !resting(a) && !runningSince(a))
  const checkAll = () => {
    const ids = chosen.map((a) => a.projectId)
    setBatch({ at: Date.now(), ids, waiting: ids, refused: {} })
  }
  const inBatch = apps.filter((a) => batch?.ids.includes(a.projectId))
  const notChecked = inBatch.filter((a) => a.failed || refusedNow(a, batch)).length

  return (
    <Section
      title={TITLE}
      hint="Tick the apps you want to check. Each app then has its own list of finds."
      action={apps.some(may) ? (
        <Btn kind="run" glyph="refresh" size="sm" variant="ghost" loading={working} disabled={working || chosen.length === 0} onClick={checkAll}>
          {working ? 'Checking' : chosen.length === 0 ? 'Check now' : `Check ${pluralizeWithCount(chosen.length, 'app')} now`}
        </Btn>
      ) : null}
    >
      <p role="status" className="max-w-prose text-sm text-fg-secondary empty:hidden" data-testid="ci-all-state">
        {working
          ? `Looking at ${pluralizeWithCount(running, 'app')} now${waiting > 0 ? `, and ${waiting} more ${waiting === 1 ? 'waits' : 'wait'}. Keep this page open until all have started` : ''}. One app usually takes about a minute.`
          : inBatch.length > 0
            ? notChecked === 0 ? `Done. ${pluralizeWithCount(inBatch.length, 'app')} checked.` : `Done. ${inBatch.length - notChecked} of ${pluralizeWithCount(inBatch.length, 'app')} checked. The lines below say what went wrong.`
            : ''}
      </p>
      {!working && wanted.length > 0 && chosen.length === 0 && soonest ? <p className="text-sm text-fg-secondary" data-testid="ci-all-rest">These apps were checked just now. You can check again from {consoleClock(soonest)}.</p> : null}
      <ListRows className="mt-3" aria-label="Your apps" data-testid="ci-all-apps">
        {apps.map((a) => {
          const since = runningSince(a)
          const state = appState(a, batch)
          const name = a.name || 'App without a name'
          // Without a repository there is nothing to look at, whatever the switch says.
          const daily = a.connected ? (a.enabled ? 'Every day' : 'Daily look off') : null
          return (
            <ListRow
              key={a.projectId}
              data={{ app: a.projectId }}
              mark={
                <>
                  <label className="grid size-6 shrink-0 place-items-center"><input type="checkbox" className="size-4 accent-brand" aria-label={`Check ${name}`} checked={ticked(a)} disabled={!may(a) || working} onChange={(e) => { const on = e.target.checked; setTicks((t) => ({ ...t, [a.projectId]: on })) }} /></label>
                  <StatusGlyph tone={since ? 'info' : state.tone} pulse={Boolean(since)} />
                </>
              }
              title={<Link to={ciChecksPage(a.projectId)} title={name} className={LINK_ACCENT}>{name}</Link>}
              // A phone has no hover for the rest of a cut line, so the whole of it shows there, with the daily look at its end.
              sub={
                <span className="tabular-nums max-sm:block max-sm:whitespace-normal" title={since ? undefined : state.text} data-testid="ci-app-state">
                  {since ? <>Looking now <CiLookTime startedAt={since} /></> : state.text}
                  {daily ? <span className="sm:hidden"> · {daily}</span> : null}
                </span>
              }
              meta={daily ? <span className="max-sm:hidden">{daily}</span> : undefined}
              actions={!a.connected && a.mayChange ? <Btn kind="open" size="sm" variant="ghost" to={connectGithubPage(a.projectId)}>Connect GitHub</Btn> : undefined}
            />
          )
        })}
      </ListRows>
    </Section>
  )
}
