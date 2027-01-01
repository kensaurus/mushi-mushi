/**
 * FILE: apps/admin/src/lib/useMenuNeeds.ts
 * PURPOSE: "Needs you" for the menu, the tab's dot and the icon rail. On Home it is Home's own list. On every other
 *          page it is the same list (lib/homeList) from a lighter form of Home's read (`?view=needs`), asked once per
 *          app and kept while you move between pages: it is read again only when it is over a minute old and you go
 *          somewhere or come back to the tab, or a moment after you changed something. The same answer carries the
 *          four numbers of the step line (lib/bugCounts).
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { bugCounts, type BugCounts, type ShippedBugs } from './bugCounts'
import { homeList, menuNeeds, setupLead, startsWithoutButton, type HomeList, type SetupLead } from './homeList'
import { onWrote } from './iconNumber'
import { knownNeeds, knownBugs, needsReadAt, publishNeeds, publishBugs, subscribeNeeds, type NeedsSummary } from './needsYouStore'
import { isMushiSelfProject } from './projectMushiEnv'
import type { HomeRelease, ProjectHome } from './projectHome'
import { securityLinePath, type SecurityLineData } from './securityLine'
import { useActiveGoal, useGoalFirstStepDone } from './startingPoint'
import { useEntitlements } from './useEntitlements'
import { useFocusRefresh } from './useFocusRefresh'
import { usePageData } from './usePageData'
import { useSetupStatus } from './useSetupStatus'
import { useSignOffCounts } from './useSignOffCounts'

/** Older than this, the next page or the way back to the tab asks again. */
const FRESH_MS = 60_000
/** A decision is several requests; they are counted once, together. */
const AFTER_A_CHANGE_MS = 3_000

const needsPath = (projectId: string) => `/v1/admin/projects/${projectId}/home?view=needs`

/** Null while the reads are still out: then nothing may be said yet. */
function summaryOf(list: HomeList, setup: SetupLead, homeFailed: boolean): NeedsSummary | null {
  const unread = homeFailed || (!!list.needsYou && list.needsYou.status !== 'ok')
  if (!list.settled && !homeFailed) return null
  return { needs: menuNeeds(list, setup), unread, partial: list.partial.length > 0, securityOpen: list.securityOpen }
}

/** Home gives the menu what it shows. */
export function usePublishNeeds(projectId: string | null, list: HomeList, setup: SetupLead, homeFailed: boolean): void {
  const summary = summaryOf(list, setup, homeFailed)
  useEffect(() => {
    if (projectId && summary) publishNeeds(projectId, summary)
  })
}

type NeedsAnswer = Pick<ProjectHome, 'needsYou' | 'fixFirst' | 'ownerGates' | 'partial'> & {
  /** Absent from an older server. */
  bugs?: { waiting: HomeRelease['waiting']; fixing: number | null; shipped?: ShippedBugs | null }
}

export interface MenuNeeds {
  /** Null: still reading. */
  summary: NeedsSummary | null
  /** Where the app's bugs are. Null: still counting. */
  way: BugCounts | null
  retry: () => void
}

/** `off`: no app to ask about, or one that cannot be opened. */
export function useMenuNeeds(projectId: string | null, { pathname, off = false }: { pathname: string; off?: boolean }): MenuNeeds {
  const onHome = pathname === '/dashboard'
  const here = off ? null : projectId
  const summary = useSyncExternalStore(subscribeNeeds, () => knownNeeds(here))
  const way = useSyncExternalStore(subscribeNeeds, () => knownBugs(here))
  // The app this hook reads itself: none on Home, and none while Home's answer is fresh.
  const [asked, setAsked] = useState<string | null>(null)
  const reads = !onHome && here !== null && asked === here
  const mine = reads ? here : null

  const home = usePageData<NeedsAnswer>(mine ? needsPath(mine) : null)
  const security = usePageData<SecurityLineData>(securityLinePath(mine))
  const ent = useEntitlements()
  const canAct = ent.projectRole === 'owner' || ent.projectRole === 'admin' || ent.projectRole === 'member'
  const held = useSignOffCounts(mine, canAct)
  const setup = useSetupStatus(projectId)
  const goal = useActiveGoal(projectId)
  const goalFirstDone = useGoalFirstStepDone(projectId)

  const first = setupLead(setup, { canEdit: ent.canEditProject, sdkFree: startsWithoutButton(goal, goalFirstDone) })
  const homeFailed = !!home.error && !home.data
  const list = homeList({
    projectId: mine,
    home: { data: home.data, failed: homeFailed },
    security: { data: security.data, failed: !!security.error && !security.data },
    held: held.state,
    role: { canAct, operator: ent.isOperator && isMushiSelfProject(mine), known: !(ent.loading && ent.projectRole == null), failed: !!ent.error },
    setup: first,
  })
  const own = mine ? summaryOf(list, first, homeFailed) : null
  // The read's own time, not the time of this drawing: a page change must not make an old list young.
  const readAt = home.lastFetchedAt
  useEffect(() => {
    if (mine && own) publishNeeds(mine, own, readAt ? Date.parse(readAt) : undefined)
  })
  const bugs = home.data?.bugs
  useEffect(() => {
    if (mine && (home.data || homeFailed) && (bugs || knownBugs(mine) === null)) publishBugs(mine, bugCounts(bugs?.waiting, bugs?.fixing, bugs?.shipped))
  })

  const reloads = [home.reload, security.reload, held.reload]
  const again = useRef<() => void>(() => undefined)
  again.current = () => {
    if (onHome || here === null) return
    if (reads) for (const reload of reloads) reload()
    else setAsked(here)
  }
  const asking = useRef(false)
  asking.current = home.isValidating
  const askIfOld = useCallback(() => {
    // Left before Home had counted: its list is fresh, the four numbers are missing.
    if (here !== null && !asking.current && (knownBugs(here) === null || Date.now() - needsReadAt(here) > FRESH_MS)) again.current()
  }, [here])

  // A new page or app. Home reads for itself, and its answer is good for the next page.
  useEffect(() => {
    if (onHome) setAsked(null)
    else askIfOld()
  }, [onHome, pathname, askIfOld])
  useFocusRefresh(askIfOld, { enabled: !onHome && here !== null })
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = onWrote(() => {
      clearTimeout(timer)
      timer = setTimeout(() => again.current(), AFTER_A_CHANGE_MS)
    })
    return () => {
      clearTimeout(timer)
      stop()
    }
  }, [])

  return { summary, way, retry: () => again.current() }
}
