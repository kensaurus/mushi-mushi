/**
 * FILE: apps/admin/src/components/Layout.tsx
 * PURPOSE: App shell — sectioned sidebar with SVG icons, active indicator bar,
 *          responsive mobile drawer, skip-nav a11y link.
 */

import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { Fragment, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconMenu, IconClose,
  IconSignOut, IconBell, IconChat, IconReleases, IconEye, IconChevronRight, IconSidebar,
} from './icons'
import { useNavCounts, toneForBacklog } from '../lib/useNavCounts'
import { navBadgeStatus, navSlicesForPaths, renderNavBadge, resolveNavBadge } from '../lib/navBadges'
import { NavRailFlyout } from './sidebar/NavRailFlyout'
import { NavRailLink, railBadgeText, railDescriptionId } from './sidebar/NavRailLink'
import { NavRailFamily } from './sidebar/NavRailFamily'
import { workspaceSectionAttention } from '../lib/workspaceNavMeta'
import { checkSectionAttention, actSectionAttention, doSectionAttention, planSectionAttention, startSectionAttention, workspaceSlicesAttention } from '../lib/extendedNavMeta'
import { useProjectSnapshots } from '../lib/useProjectSnapshots'
import { readJudgeStaleHours } from '../lib/judgeFreshness'
import { useEntitlements } from '../lib/useEntitlements'
import { useKnownSignOffCounts } from '../lib/useSignOffCounts'
import { signOffBadgeCount } from '../lib/signOffs'
import { UpgradePill } from './billing/UpgradeNudge'
import { ProjectSwitcher, useActiveProjectId } from './ProjectSwitcher'
import { AppNotOpen } from './AppNotOpen'
import { useUnopenableApp } from '../lib/unopenableApp'
import { useActiveGoal, useGoalFirstStepDone, useStartingPointOn } from '../lib/startingPoint'
import { OrgSwitcher } from './OrgSwitcher'
import { useMediaQuery } from '../lib/useMediaQuery'
import { stageForPath, type PdcaStageId } from '../lib/pdca'
import { NAV_ITEM_BY_PATH, buildOperatorNav, type BuiltNavItem, type BuiltNavSection } from '../lib/buildNav'
import { BUILDER_CORE_NAV_PATHS, JOURNEY_STEPS, NAV_BAND_STARTS, NAV_PARENTS, routeChromeLabel, type JourneyStepId } from '../lib/navRegistry'
import { journeyNow, lineWithPages } from '../lib/journeyNow'
import { JourneyStrip, type StepNow } from './nav/JourneyStrip'
import { AllPlaces, PlacePages, type MenuPlace } from './nav/PlaceMenu'
import { PageNote, PageNoteBack } from './guide/PageNote'
import { usePhone } from '../lib/phone'
import { PhoneBar, PhoneBarProvider } from './phone/PhoneBar'
import { useSidebarPages } from '../lib/sidebarPages'
import { activePlace, isSidebarRowCurrent, sidebarOperatorGroups, sidebarPlaces } from '../lib/sidebarTree'
import { Tooltip, Btn, Badge, CountBadge } from './ui'
import { RouteProgress } from './RouteProgress'
import { PAGE_FOOT_SLOT_ID } from './readout/ReadoutPanel'
import { ChromeBreadcrumb } from './ChromeBreadcrumb'
import { PageHeadSlotProvider, useHeadLines, type HeadLines } from '../lib/pageHeadSlot'
import { FirstRunTour } from './FirstRunTour'
import { CommandPalette } from './CommandPalette'
import { SearchButton } from './SearchButton'
import { HotkeysModal } from './HotkeysModal'
import { ActivityDrawer } from './ActivityDrawer'
import { DisplayPreferences } from './DisplayPreferences'
import { SidebarUserCard, SignOutAllDialog } from './SidebarUserCard'
import { SidebarBuildStamp } from './SidebarBuildStamp'
import { PrivacyPostureBadge } from './PrivacyPostureBadge'
import { DemoProjectHint } from './DemoProjectHint'
import { useSetupStatus } from '../lib/useSetupStatus'
import { WhatsNewModal, useWhatsNew } from './WhatsNew'
import { AskMushiLauncherButton } from './AskMushiLauncherButton'
import { useCommandPalette } from '../lib/useCommandPalette'
import { AskMushiSidebar } from './AskMushiSidebar'
import { useAskMushiPanel } from '../lib/useAskMushiPanel'
import { useHotkeys } from '../lib/useHotkeys'
import { useDocumentTitle } from '../lib/useDocumentTitle'
import { useFaviconBadge } from '../lib/favicon'
import { isCloudMode } from '../lib/env'
import { isConsentFocusPath, useFocusMode } from '../lib/focusMode'
import { useSidebarCollapsed } from '../lib/sidebarCollapsed'
import { PageHelpProvider } from '../lib/pageHelpContext'
import { appChromeHeaderClass, appChromeMainClass, mobileNavBelowAppChromeClass } from '../lib/appChrome'
import { PAGE_SHELL_CLASS, pageLayoutWidthForPath, pageFrameForPath, pageSurfaceForPath } from '../lib/pageLayout'
import { AnimatedDisclosure } from './motion/AnimatedDisclosure'
import { NavSectionStagger } from './motion/NavSectionStagger'
import { CHIP_TONE, COUNT_TONE } from '../lib/chipTone'
import { MUSHI_CANONICAL_URLS } from '@mushi-mushi/brand'
import brandMark from '../assets/brand/mushi-mark.webp'
import { isMushiSelfEnabled, reportMushiBug } from '../lib/mushi-self'

type NavItem = BuiltNavItem

/**
 * One menu for every account (ADR 0166): the strip names Home and the five steps, the menu beside the
 * page lists the pages of the place you are in, and, for operators only, the Operator section stands
 * under it. The icon rail has one icon for each place. The phone's menu lists every place.
 */
interface NavSection extends Omit<BuiltNavSection, 'id'> {
  id: BuiltNavSection['id'] | 'core' | 'operator'
}

// Sidebar follows the vibe-coding cycle (ADR 0027) — metadata from navRegistry.ts.
const NAV: NavSection[] = buildOperatorNav()

const SECTION_TO_STAGE: Record<string, PdcaStageId> = {
  plan: 'plan',
  do: 'do',
  check: 'check',
  act: 'act',
}

const STAGE_TONE: Record<NonNullable<NavSection['stage']>, string> = {
  P: CHIP_TONE.info,
  D: CHIP_TONE.brand,
  C: CHIP_TONE.warn,
  A: CHIP_TONE.ok,
}



/** Step number (1–5) / letter glyph for the icon-rail section picker. */
function railSectionGlyph(section: NavSection): string {
  if (section.step) return String(section.step)
  if (section.stage) return section.stage
  // Account (workspace) → "A"; Act is "5" now, so the letters no longer clash.
  return section.title.charAt(0).toUpperCase()
}

/**
 * Scroll to `#hash` once the destination page and any lazy chunk has mounted.
 * Runs on every location change. Retries up to ~500ms to handle Suspense
 * fallbacks resolving after the hash URL lands — the element we want to
 * scroll to may not exist on the first effect pass.
 */
function ScrollToHashAnchor() {
  const { hash } = useLocation()
  useEffect(() => {
    if (!hash) return
    const id = hash.slice(1)
    let cancelled = false
    let attempts = 0
    const MAX_ATTEMPTS = 10
    const tick = () => {
      if (cancelled) return
      const el = document.getElementById(id)
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' })
        return
      }
      if (++attempts < MAX_ATTEMPTS) setTimeout(tick, 50)
    }
    tick()
    return () => {
      cancelled = true
    }
  }, [hash])
  return null
}

/** Where the page's head stands in the top bar (lib/pageHeadSlot.tsx). `up` takes it apart: the tools go beside
 *  the name, the views have the next line alone. `stack` gives each a line. The measuring decides, never a width. */
const HEAD_PLACE: Record<HeadLines['mode'], string> = {
  one: '@container min-w-0 flex-1 max-lg:order-last max-lg:basis-full',
  two: '@container order-last min-w-0 basis-full',
  stack: '@container order-last min-w-0 basis-full [&>[data-page-header]]:flex-wrap [&_[data-head-tools]]:max-w-full [&_[data-head-tools]]:shrink [&_[data-head-tools]]:flex-wrap [&_[data-head-tools]]:justify-end [&_[data-head-views]]:order-last [&_[data-head-views]]:basis-full',
  up: 'contents [&>[data-page-header]]:contents [&_[data-head-tools]]:order-1 [&_[data-head-tools]]:ml-auto [&_[data-head-views]]:order-last [&_[data-head-views]]:basis-full [&_[data-head-views]]:pt-1',
}

export function Layout({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth()
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const [mobileOpen, setMobileOpen] = useState(false)
  // The phone and desktop headers both stay in the DOM (CSS picks one), but
  // the team and project switchers mount only in the visible one: mounted in
  // both, each ran its hooks and data reads twice on every page.
  const isDesktopHeader = useMediaQuery('(min-width: 48rem)', true)
  const [pageHeadEl, setPageHeadEl] = useState<HTMLElement | null>(null)
  const headLines = useHeadLines(pageHeadEl)
  const phone = usePhone()
  const [menuTeamSlot, setMenuTeamSlot] = useState<HTMLElement | null>(null)
  const [railSignOutOpen, setRailSignOutOpen] = useState(false)
  const sidebarPages = useSidebarPages()
  const palette = useCommandPalette()
  const askPanel = useAskMushiPanel()
  const [hotkeysOpen, setHotkeysOpen] = useState(false)
  const [activityOpen, setActivityOpen] = useState(false)
  const [activityUnread, setActivityUnread] = useState(0)
  const whatsNew = useWhatsNew(user?.created_at)
  const projectSnapshots = useProjectSnapshots()
  const activeProjectId = useActiveProjectId()
  const setupStatus = useSetupStatus(activeProjectId)
  // A starting point that does not begin with the report button (ADR 0128 decision 5): "Set up"
  // leaves the sidebar once the goal's own first step is done.
  const activeGoal = useActiveGoal(activeProjectId)
  const startingPointOnHere = useStartingPointOn(activeProjectId)
  const goalFirstDone = useGoalFirstStepDone(activeProjectId)
  const setupOpen =
    setupStatus.resolved && setupStatus.activeProject != null && !setupStatus.selectors.done &&
    !((activeGoal === 'pr_check' || activeGoal === 'self_host') && goalFirstDone)
      ? setupStatus.selectors
      : null
  const activeProjectSnapshot = activeProjectId
    ? projectSnapshots.byId.get(activeProjectId)
    : undefined
  // Open critical bugs, any age (snapshot `open_critical`, server _shared/open-bugs.ts): the count Home's Needs you uses.
  const openCriticalBugs = activeProjectSnapshot?.open_critical ?? 0
  const { isSuperAdmin, isOperator, has, projectRole } = useEntitlements()
  const isSelfHosted = !isCloudMode()
  // Sign-offs' badge (spec §3.4): the counts Home or Sign-offs last read, never a read of its own
  // (lib/useSignOffCounts.ts). Members who can act only: a viewer never decides a held fix.
  const canDecideHeld = projectRole === 'owner' || projectRole === 'admin' || projectRole === 'member'
  const knownSignOffs = useKnownSignOffCounts(activeProjectId, canDecideHeld)
  const navExtras = useMemo(
    () => ({ openCriticalBugs, signOffsWaiting: signOffBadgeCount(knownSignOffs ? { kind: 'ready', counts: knownSignOffs } : { kind: 'not_asked' }) }),
    [openCriticalBugs, knownSignOffs],
  )
  const pageShellWidth = pageLayoutWidthForPath(pathname)
  const pageSurface = pageSurfaceForPath(pathname)
  const appNotOpen = useUnopenableApp()
  const pageFrame = appNotOpen ? 'page' : pageFrameForPath(pathname, search)
  const [focusModePreference, setFocusMode] = useFocusMode()
  /** Consent routes always hide chrome; preference still drives the toggle. */
  const focusMode = focusModePreference || isConsentFocusPath(pathname)
  const focusChosen = focusModePreference && !isConsentFocusPath(pathname)
  const [sidebarCollapsed, setSidebarCollapsed] = useSidebarCollapsed()

  // UIUX-2 (2026-04-23): keep the browser tab title + favicon in sync
  // with the page the user is on. Both hooks read from `pageContext` so
  // pages that publish live counts (e.g. "Reports · 12 new · 3 critical")
  // get a matching tab title and a red favicon dot when criticals > 0.
  useDocumentTitle()
  useFaviconBadge()

  useEffect(() => {
    document.documentElement.setAttribute('data-portal', 'admin')
    return () => {
      document.documentElement.removeAttribute('data-portal')
    }
  }, [])

  // Global Cmd/Ctrl+K opens the command palette. `allowInInputs: true`
  // because the shortcut's whole point is to be reachable while the user
  // is mid-type in a search box or filter field.
  // Global `?` opens the shortcut cheatsheet. We match on `shift: true`
  // because `?` requires Shift on US layouts but allow `e.key === '?'`
  // on AZERTY/non-shift layouts that produce the literal character.
  useHotkeys(
    [
      {
        key: 'k',
        description: 'Open command palette',
        handler: (e) => {
          e.preventDefault()
          palette.toggle()
        },
        meta: true,
        allowInInputs: true,
      },
      {
        key: 'k',
        description: 'Open command palette',
        handler: (e) => {
          e.preventDefault()
          palette.toggle()
        },
        ctrl: true,
        allowInInputs: true,
      },
      {
        key: '?',
        description: 'Toggle keyboard shortcuts',
        handler: (e) => {
          e.preventDefault()
          setHotkeysOpen((v) => !v)
        },
      },
      {
        key: 'j',
        description: 'Toggle Ask Mushi (scoped to current page)',
        handler: (e) => {
          e.preventDefault()
          if (!appNotOpen) askPanel.toggle()
        },
        meta: true,
      },
      {
        key: 'j',
        description: 'Toggle Ask Mushi (scoped to current page)',
        handler: (e) => {
          e.preventDefault()
          if (!appNotOpen) askPanel.toggle()
        },
        ctrl: true,
      },
      // Wave T (2026-04-23) — ⌘⇧I / Ctrl⇧I jumps to the global /inbox page.
      // `allowInInputs: true` because an operator deep in a search field
      // should still be able to hop to the inbox without clicking away.
      // SPA-nav via `useNavigate` rather than `window.location.assign` so
      // in-memory state (toast queue, scroll, focus) survives the jump.
      {
        key: 'i',
        description: 'Open Fixes',
        handler: (e) => {
          e.preventDefault()
          navigate('/fixes')
        },
        meta: true,
        shift: true,
        allowInInputs: true,
      },
      {
        key: 'i',
        description: 'Open Fixes',
        handler: (e) => {
          e.preventDefault()
          navigate('/fixes')
        },
        ctrl: true,
        shift: true,
        allowInInputs: true,
      },
      {
        key: '.',
        description: 'Toggle focus mode',
        handler: (e) => {
          e.preventDefault()
          setFocusMode((value) => !value)
        },
        meta: true,
        allowInInputs: true,
      },
      {
        key: '.',
        description: 'Toggle focus mode',
        handler: (e) => {
          e.preventDefault()
          setFocusMode((value) => !value)
        },
        ctrl: true,
        allowInInputs: true,
      },
      // ESC exits focus mode — escape hatch for users who entered focus
      // mode and now can't find the toggle (the in-sidebar button is
      // hidden in that mode by design). Without this + the floating exit
      // pill rendered below, the only way out was clearing localStorage.
      // Skipped when focus mode is OFF so we don't steal Escape from
      // modals / drawers / inputs that legitimately want it.
      {
        key: 'Escape',
        description: 'Exit focus mode',
        handler: (e) => {
          if (!focusMode) return
          e.preventDefault()
          setFocusMode(false)
        },
      },
      // `[` toggles the desktop sidebar between full (224px) and an
      // rail of icons with their names (72px). Mirrors Linear's collapsible-sidebar
      // hotkey so muscle memory transfers from there. Mobile is a
      // separate overlay (`mobileOpen`) and isn't touched.
      {
        key: '[',
        description: 'Toggle sidebar (collapse to icon rail)',
        handler: (e) => {
          e.preventDefault()
          setSidebarCollapsed((value) => !value)
        },
      },
    ],
  )

  const activeStage = stageForPath(pathname)

  // One sidebar for every account; role and plan gating still apply.
  const visibleByRole = (i: NavItem) =>
    (!i.superAdmin || isSuperAdmin) && (!i.operatorOnly || isOperator) && !(i.cloudOnly && isSelfHosted)
  // Nudge-not-hide: feature-gated items used to be filtered out for
  // unentitled users. That hid the upsell (the user couldn't *see* what
  // their plan was missing). Now we surface the item alongside an
  // `UpgradePill` so the click goes to the feature page (which renders
  // its own UpgradePrompt) and the plan signal is visible right in the
  // sidebar. We still hide them in beginner/quickstart modes — those
  // flows already trim the surface aggressively, and a Pro pill in
  // quickstart would be more confusing than helpful.
  const visibleByFeature = (i: NavItem) =>
    !i.requiresFeature || has(i.requiresFeature) || isSuperAdmin

  const visibleNav = useMemo((): NavSection[] => {
    const byPath = new Map(NAV.flatMap((s) => s.items).map((i) => [i.path, i]))
    const pick = (paths: readonly string[]): NavItem[] =>
      paths
        .map((path) => byPath.get(path))
        .filter((i): i is NavItem => i != null)
        .filter(visibleByRole)
        .filter(visibleByFeature)
    // Every account gets the same top level, the owner's too (ADR 0069, ADR 0148).
    const core = pick(BUILDER_CORE_NAV_PATHS)
    const sections: NavSection[] = [{ id: 'core', title: 'Pages', hint: 'The pages every account has.', items: core }]
    // Mushi Mushi's own machinery, for operators only (ADR 0148): empty for a builder, so no heading.
    const operatorItems = pick(
      sidebarOperatorGroups({ isOperator, isSuperAdmin, isSelfHosted }, sidebarPages.choices).flatMap((g) => g.entries.map((e) => e.path)),
    )
    if (operatorItems.length > 0) {
      sections.push({
        id: 'operator',
        title: 'Operator',
        hint: "Mushi Mushi's own machinery: its health, jobs, AI routes, grading and data. Only operators see this.",
        items: operatorItems,
      })
    }
    return sections
  }, [isSuperAdmin, isOperator, has, sidebarPages.choices])

  // One nav-meta request for the top level only. Sub-pages and the Operator
  // section read the base counts, as sub-pages always have (ADR 0148), so the
  // Operator section adds no read. The current pathname used to be unioned in so
  // `layoutHeroFromStats` could fill the route hero; that reader is gone,
  // and a page that is not in the sidebar does not read these slices.
  const navSlices = useMemo(
    () => navSlicesForPaths(visibleNav.filter((s) => s.id === 'core').flatMap((s) => s.items.map((i) => i.path))),
    [visibleNav],
  )
  const counts = useNavCounts({ live: true, slices: navSlices })
  // The numbers are an app's: with an app that can't be opened there are none to show.
  const navCounts = appNotOpen ? { ...counts, ready: false } : counts


  // Every place with the pages this viewer may open in it (lib/sidebarTree.ts).
  const places = useMemo((): MenuPlace[] =>
    sidebarPlaces({ isOperator, isSuperAdmin, isSelfHosted }, sidebarPages.choices).map((place) => ({
      id: place.id,
      groups: place.groups
        .map((g) => ({
          id: g.id,
          title: g.title,
          items: g.entries
            .map((e) => NAV_ITEM_BY_PATH.get(e.path))
            .filter((i): i is NavItem => i != null)
            .filter(visibleByFeature),
        }))
        .filter((g) => g.items.length > 0),
    })),
  [isOperator, isSuperAdmin, has, sidebarPages.choices])
  const here = activePlace(pathname, search)
  // Home's pages stand in for an address with no place of its own, and for a builder on an operator's link.
  const placeHere = places.find((p) => p.id === here) ?? places[0]!
  const isCurrent = (path: string) => isSidebarRowCurrent(pathname, search, path)
  const onOperatorPage = here === 'operator' && isOperator
  // The Operator section is folded until you open it or are on one of its pages.
  const [operatorOpenByHand, setOperatorOpenByHand] = useState(false)
  const operatorOpen = operatorOpenByHand || onOperatorPage
  /** What a place holds that needs you: its worst mark, one count when one page has it, else a dot with the pages named. */
  const placeHits = (place: MenuPlace) =>
    place.groups
      .flatMap((g) => g.items)
      .map((item) => ({ item, status: navBadgeStatus(resolveNavBadge(item.path, navCounts, navExtras)) }))
      .filter((h) => h.status && (h.status.tone === 'danger' || h.status.tone === 'warn'))
  const placeAttention = (place: MenuPlace) => {
    const hits = placeHits(place)
    if (!navCounts.ready || hits.length === 0) return null
    if (hits.length === 1 && hits[0]!.status!.count != null) return renderNavBadge(hits[0]!.item.path, navCounts, navExtras)
    const danger = hits.some((h) => h.status!.tone === 'danger')
    const label = `Something to look at under ${NAV_PARENTS[place.id].title}: ${hits.map((h) => h.item.label).join(', ')}`
    return (
      <span role="img" aria-label={label} title={label} className="inline-flex items-center" data-testid="nav-folded-attention">
        <span className={`inline-block size-2 rounded-full ${danger ? 'bg-danger' : 'bg-warn'}`} />
      </span>
    )
  }
  const lines = journeyNow(navCounts, navExtras)
  const stepsNow: Partial<Record<JourneyStepId, StepNow>> = {}
  for (const place of places) {
    const step = JOURNEY_STEPS.find((id) => id === place.id)
    if (step) stepsNow[step] = { line: navCounts.ready ? lineWithPages(lines[step], placeHits(place).map((h) => ({ label: h.item.label, count: h.status!.count ?? null }))) : null, mark: placeAttention(place) }
  }
  // The page you are on scrolls into view: a sub-page low under Health sat below the
  // fold, so the highlight was there but you could not see it.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      document
        .querySelectorAll<HTMLElement>('nav[aria-label="Main navigation"] [aria-current="page"]')
        .forEach((el) => el.scrollIntoView?.({ block: 'nearest' }))
    })
    return () => cancelAnimationFrame(frame)
  }, [pathname, search])

  function selectSection(id: string, options?: { expandSidebar?: boolean }) {
    if (options?.expandSidebar) {
      setSidebarCollapsed(false)
      requestAnimationFrame(() => {
        document.getElementById(`nav-section-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      })
    }
  }

  function selectRailSection(id: string) {
    selectSection(id, { expandSidebar: true })
  }


  function renderFullNavLink(item: NavItem) {
    const { label, path, icon: Icon, requiresFeature } = item
    const active = isCurrent(path)
    const gated = !!requiresFeature && !has(requiresFeature) && !isSuperAdmin
    return (
      <Link
        key={path}
        to={path}
        onClick={() => setMobileOpen(false)}
        aria-current={active ? 'page' : undefined}
        className={`nav-link ${gated ? 'opacity-80' : ''}`}
      >
        <Icon className="nav-link-icon" />
        <span>{label}</span>
        {gated && requiresFeature && <UpgradePill flag={requiresFeature} className="ml-auto" />}
        {renderNavBadge(path, navCounts, navExtras)}
      </Link>
    )
  }

  function renderRailLink(item: NavItem) {
    const place = places.find((p) => NAV_PARENTS[p.id].path === item.path)
    const { path, icon, description, requiresFeature } = item
    // The rail has one icon for each place, so it carries the place's name, not its first page's.
    const { title, about } = place ? NAV_PARENTS[place.id] : { title: item.label, about: description }
    const row = {
      to: path,
      label: title,
      description: about ?? description,
      icon,
      active: place ? here === place.id : isCurrent(path),
      gated: !!requiresFeature && !has(requiresFeature) && !isSuperAdmin,
      badge: resolveNavBadge(path, navCounts, navExtras),
      onNavigate: () => setMobileOpen(false),
    }
    if (!place) return <NavRailLink key={path} {...row} />
    return (
      <NavRailFamily
        key={path}
        {...row}
        groups={place.groups.map((g) => ({
          id: g.id,
          title: g.title,
          pages: g.items.map((page) => ({ path: page.path, label: page.label, icon: page.icon, current: isCurrent(page.path), badge: renderNavBadge(page.path, navCounts, navExtras) })),
        }))}
      />
    )
  }

  function renderNavLink(item: NavItem, compact: boolean) {
    return compact ? renderRailLink(item) : renderFullNavLink(item)
  }

  const placeRows = {
    isCurrent,
    onNavigate: () => setMobileOpen(false),
    after: (item: NavItem) => {
      const gated = !!item.requiresFeature && !has(item.requiresFeature) && !isSuperAdmin
      return (
        <>
          {renderNavBadge(item.path, navCounts, navExtras)}
          {gated && item.requiresFeature ? <UpgradePill flag={item.requiresFeature} /> : null}
        </>
      )
    },
  }
  // Where to hide or show the optional pages (ADR 0148). Plain words, never cut off.
  const choosePages = (
    <Link
      to="/settings?tab=display#sidebar-pages"
      onClick={() => setMobileOpen(false)}
      className="nav-link w-full justify-start text-sm text-fg-secondary"
      data-testid="nav-choose-sidebar-pages"
    >
      Choose sidebar pages
    </Link>
  )

  // Desktop collapse / expand toggle. It lives at the TOP of the sidebar, by
  // the brand, as in Linear, Notion and GitHub (owner, 2026-11-20: "collapse
  // and expand button is too near logout"). It used to be a full-width row
  // under the account card, about 60px below the red sign-out icon. Expanded,
  // it is an icon button at the right of the brand row; collapsed, it is the
  // first rail tile under the mark, so expanding stays one obvious click.
  // `[` toggles it from anywhere (the hotkey above).
  const renderSidebarToggle = (compact: boolean) => (
    <Tooltip
      side="right"
      portal
      content={
        <NavRailFlyout
          title={compact ? 'Expand sidebar' : 'Collapse sidebar'}
          description={
            compact
              ? 'Brings back the full nav with section names and labels.'
              : 'Shrinks the nav to icons with a word under each.'
          }
          hint="Press [ to toggle"
        />
      }
    >
      <button
        type="button"
        onClick={() => setSidebarCollapsed((value) => !value)}
        aria-expanded={!compact}
        aria-controls="desktop-sidebar"
        aria-keyshortcuts="["
        aria-label={compact ? 'Expand sidebar' : 'Collapse sidebar'}
        data-testid="sidebar-toggle"
        className={
          compact
            ? 'nav-rail-item'
            : 'ml-auto inline-flex size-7 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-overlay/40 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand'
        }
      >
        <IconSidebar className={compact ? 'nav-rail-icon' : 'h-4 w-4'} />
        {compact ? <span className="nav-rail-word">Expand</span> : null}
      </button>
    </Tooltip>
  )

  const renderBrand = (compact: boolean, desktop: boolean) => (
    // The mark and the wordmark lead to the landing page (owner, 2026-11-14): a different site, not a console
    // route, so a plain link. The compact rail keeps only the mark.
    <div className={`overflow-visible shrink-0 ${desktop ? '' : 'border-b border-edge/60'}`}>
      <div className={`chrome-top-row ${compact ? 'px-2 justify-center' : 'px-4'}`}>
        {compact ? (
          <h1 className="leading-none">
            <a
              href={MUSHI_CANONICAL_URLS.home}
              aria-label="Mushi Mushi home"
              title="Mushi Mushi home"
              data-testid="brand-home-link"
              className="flex rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <img src={brandMark} alt="" aria-hidden="true" width={28} height={28} className="size-7" draggable={false} />
            </a>
          </h1>
        ) : (
          <div className="flex w-full items-center gap-2">
            <h1 className="text-sm font-bold tracking-tight leading-none">
              <a
                href={MUSHI_CANONICAL_URLS.home}
                aria-label="Mushi Mushi home"
                data-testid="brand-home-link"
                className="flex items-center gap-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <img src={brandMark} alt="" aria-hidden="true" width={24} height={24} className="size-6 shrink-0" draggable={false} />
                {/* Two words to a screen reader and axe, one wordmark on screen: flex items drop
                    the space between them. As "mushimushi" the text was not in the link's
                    name, "Mushi Mushi home" (Screens axe label-content-name-mismatch, walk r9). */}
                <span className="inline-flex">
                  <span className="text-brand-mark">mushi</span>{' '}
                  <span className="text-fg-secondary">mushi</span>
                </span>
              </a>
            </h1>
            {/* Mushi Mushi is in beta (owner, 2026-11-07). The chip says so and
                asks for feedback in the same click: Help & support sends a bug
                to the dogfood widget and an idea to the team. */}
            <Link
              to="/feedback"
              title="Mushi Mushi is in beta. Tell us what broke or what's missing."
              aria-label="Beta: send feedback"
              className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <Badge tone="brand" className="hover:brightness-110">Beta</Badge>
            </Link>
            {desktop && renderSidebarToggle(false)}
          </div>
        )}
      </div>
    </div>
  )

  // `compact` collapses the sidebar to an icon rail (72px wide) — same
  // content tree, but section headers, item labels, mode toggle, and most
  // footer chrome are hidden in favour of `title` tooltips. Mobile always
  // gets `compact: false` because the mobile sidebar is a full overlay, and
  // `desktop: false` because the drawer has its own close button instead of
  // the collapse toggle.
  const renderSidebarContent = (compact: boolean, desktop = false) => (
    <>
      {desktop ? null : renderBrand(false, false)}
      {/* The rail has no room beside the mark, so Expand is its first tile. */}
      {desktop && compact ? <div className="shrink-0 px-1 pt-1">{renderSidebarToggle(true)}</div> : null}
      {/* The phone's header line shows no team, so the menu says which one this is. */}
      {phone && !desktop ? <div ref={setMenuTeamSlot} className="shrink-0 border-b border-edge/60 px-2 py-1" data-testid="menu-team" /> : null}
      {/* Navigation — ghost scrollbar at rest; thin bar on hover/focus only. */}
      <div className="sidebar-rail-nav-wrap relative flex min-h-0 flex-1 flex-col">
      <nav aria-label="Main navigation" className={`min-h-0 flex-1 overflow-y-auto ${compact ? 'px-1 py-2' : 'py-2 px-2'}`}>
        {/* The wide menu and the phone's: the places; the icon rail keeps one icon for each. */}
        {compact ? null : desktop ? (
          onOperatorPage ? null : (
            <>
              <PlacePages place={placeHere} {...placeRows} />
              {placeHere.id === 'settings' ? choosePages : null}
            </>
          )
        ) : (
          <AllPlaces places={places} here={here} marks={placeAttention} foot={(place) => (place.id === 'settings' ? choosePages : null)} {...placeRows} />
        )}
        {visibleNav.filter((section) => compact || section.id !== 'core').map((section) => {
          const stageId = SECTION_TO_STAGE[section.id]
          const isActiveStage = stageId !== undefined && stageId === activeStage
          const isOperatorSection = section.id === 'operator'
          // Operator folds (ADR 0148); the top level is always open.
          const isExpanded = isOperatorSection ? operatorOpen : true
          // Per-stage staleness — surfaced on the collapsed section header
          // so advanced users can still see at a glance which PDCA stage
          // needs their attention without expanding.
          const staleness = computeStaleness(section.id, navCounts)
          // The icon rail has no room for Operator's list: only the page you are on shows under its glyph.
          const items = isOperatorSection && compact ? section.items.filter((i) => isCurrent(i.path)) : section.items
          return (
            <div
              key={section.id}
              id={`nav-section-${section.id}`}
              className={compact ? 'nav-rail-group' : onOperatorPage && desktop ? '' : 'mt-3 border-t border-rule-subtle pt-2'}
            >
              {section.id === 'core' ? null : compact ? (
                <SectionRailHeader
                  section={section}
                  expanded={isExpanded}
                  isActiveStage={isActiveStage}
                  staleness={staleness}
                  onSelect={() => {
                    if (isOperatorSection) setOperatorOpenByHand(true)
                    selectRailSection(section.id)
                  }}
                />
              ) : isOperatorSection ? (
                // A plain disclosure, styled like the other section labels: no fill, no ring (ADR 0147).
                <button
                  type="button"
                  onClick={() => setOperatorOpenByHand((v) => !v)}
                  aria-expanded={isExpanded}
                  aria-controls="nav-operator-list"
                  title={section.hint}
                  data-testid="nav-operator-toggle"
                  className="nav-section flex w-full items-center gap-1.5 rounded-sm hover:text-fg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
                >
                  <span className="flex-1 text-left">{section.title}</span>
                  <IconChevronRight className={`h-2.5 w-2.5 shrink-0 text-fg-faint motion-safe:transition-transform ${isExpanded ? 'rotate-90' : ''}`} />
                </button>
              ) : (
                <SectionHeader
                  section={section}
                  isExpanded={isExpanded}
                  isActiveStage={isActiveStage}
                  staleness={staleness}
                  onToggle={() => selectSection(section.id)}
                />
              )}
              <div id={isOperatorSection ? 'nav-operator-list' : undefined}>
              <AnimatedDisclosure open={isExpanded || (compact && items.length > 0)} contentKey={section.id}>
                <NavSectionStagger
                  animate={!compact}
                  className={compact ? 'flex flex-col gap-1' : 'space-y-0.5'}
                >
                  {items.map((item) => (
                    <Fragment key={item.path}>
                      {/* One thin rule above each band of the job (ADR 0148): a rule, never a box (ADR 0147). */}
                      {section.id === 'core' && NAV_BAND_STARTS.includes(item.path) ? (
                        <div aria-hidden="true" className={`border-t border-rule-subtle ${compact ? 'mx-1.5 my-0.5' : 'mx-2 my-1'}`} data-testid="nav-band-rule" />
                      ) : null}
                      {renderNavLink(item, compact)}
                    </Fragment>
                  ))}
                </NavSectionStagger>
              </AnimatedDisclosure>
              </div>
            </div>
          )
        })}
      </nav>
      </div>

      {/* User footer — the identity card; its menu holds theme, density and
          focus mode (DisplayPreferences). In the rail this is the utility cluster, and it gets a full
          `border-edge` rule (not the /60 hairline the nav groups use) so
          "account + app chrome" reads as a different class of thing from the
          PDCA navigation above it. */}
      <div className={`${compact ? 'flex flex-col gap-1 px-1 py-2 border-t border-edge' : 'px-3 py-2.5 space-y-2 border-t border-edge/60'}`}>
        {!compact && setupOpen && (
          <Link
            to="/onboarding"
            className="nav-link w-full justify-start text-fg-secondary hover:text-fg"
            title="Finish setting up this app"
          >
            <span>Set up · {setupOpen.required_complete}/{setupOpen.required_total}</span>
          </Link>
        )}
        {/* The desktop header's bell, chat and release notes: a phone's one line has no room for them. */}
        {phone && !desktop ? (
          <div className="flex justify-between gap-1 border-b border-rule-subtle pb-1.5" data-testid="menu-utilities">
            {([
              { word: 'Activity', name: activityUnread > 0 ? `Activity, ${activityUnread} new` : 'Activity', Icon: IconBell, open: () => setActivityOpen(true), mark: activityUnread > 0 },
              ...(appNotOpen ? [] : [{ word: 'Ask', name: 'Ask Mushi', Icon: IconChat, open: () => askPanel.open(), mark: false }]),
              { word: 'New', name: "New: release notes", Icon: IconReleases, open: () => whatsNew.openPanel(), mark: whatsNew.hasUnread },
            ]).map(({ word, name, Icon, open, mark }) => (
              <button
                key={word}
                type="button"
                aria-label={name}
                onClick={() => {
                  setMobileOpen(false)
                  open()
                }}
                className="tap relative flex flex-1 items-center justify-center gap-1.5 rounded-sm text-xs font-medium text-fg-secondary hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                <Icon className="size-4" />
                {word}
                {mark ? <span aria-hidden className="size-1.5 rounded-full bg-brand" /> : null}
              </button>
            ))}
          </div>
        ) : null}
        {!compact && (
          // Two rows: on one line the two read as one long label.
          <div className="flex min-w-0 flex-col items-start whitespace-nowrap px-1 text-xs font-medium">
            <Link to="/feedback" className="inline-flex min-h-7 items-center gap-1.5 rounded-sm text-fg-secondary hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" title="Report a console bug, ask a question or request a feature">
              <IconChat className="size-4 shrink-0" />
              Help &amp; support
            </Link>
            {isMushiSelfEnabled() ? (
              // The launcher's place: in the frame, where it covers nothing (`data-report-in-frame`). On a phone the
              // frame is the menu, and its bar carries the mark: the tab at the edge lay over buttons and numbers.
              <button type="button" onClick={() => { setMobileOpen(false); reportMushiBug({ category: 'bug' }) }} data-report-in-frame="" className="inline-flex min-h-7 items-center gap-1.5 rounded-sm text-fg-secondary hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
                <img src={brandMark} alt="" width={16} height={16} className="size-4" draggable={false} />
                Report a bug
              </button>
            ) : null}
          </div>
        )}
        {compact ? <PrivacyPostureBadge compact /> : null}
        {compact ? <SidebarBuildStamp compact /> : null}
        {compact && (
          <Tooltip
            side="right"
            portal
            content={
              <NavRailFlyout
                title={focusMode ? 'Exit focus mode' : 'Focus mode'}
                description="Hides the sidebar and header so only the page content is left."
                hint="Cmd/Ctrl + . toggles it, Esc exits"
              />
            }
          >
            <Btn
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setFocusMode((value) => !value)}
              // `.nav-rail-item` draws its own inset focus outline; the
              // `nav-rail-item--btn` hook suppresses Btn's offset ring so the
              // two don't stack. Done in CSS rather than with
              // `focus-visible:ring-0`, which is emitted BEFORE `ring-2` in
              // @layer utilities at equal specificity and therefore loses.
              className="nav-rail-item nav-rail-item--btn border-0"
              aria-pressed={focusMode}
              aria-label={focusMode ? 'Exit focus mode' : 'Focus mode'}
            >
              <IconEye className="nav-rail-icon" />
              <span className="nav-rail-word">{focusMode ? 'Exit' : 'Focus'}</span>
            </Btn>
          </Tooltip>
        )}
        {!compact && (
          <SidebarUserCard
            user={user}
            signOut={signOut}
            menuTop={
              <>
                <DisplayPreferences focusMode={focusMode} onFocusChange={setFocusMode} />
                <div className="flex flex-col gap-1.5 border-y border-edge-subtle py-2">
                  <button type="button" onClick={() => whatsNew.openPanel()} className="flex min-h-6 items-center gap-1.5 rounded-sm px-2 text-left text-xs font-medium text-fg hover:underline">
                    What is new
                    {whatsNew.hasUnread ? <span aria-hidden className="size-1.5 rounded-full bg-accent" /> : null}
                    {activeProjectSnapshot?.sdk_version ? <span className="ml-auto font-normal tabular-nums text-fg-secondary">SDK {activeProjectSnapshot.sdk_version}</span> : null}
                  </button>
                  <PrivacyPostureBadge compact={false} />
                  <SidebarBuildStamp compact={false} />
                </div>
                <div className="flex items-center justify-between gap-2 px-2 pb-1 pt-1.5 text-2xs">
                  <Link to="/settings?tab=display" className="text-fg-muted underline-offset-2 hover:text-fg hover:underline">
                    All display settings
                  </Link>
                  <Link to="/tester" className="text-fg-muted underline-offset-2 hover:text-fg hover:underline">
                    Open the tester portal →
                  </Link>
                </div>
              </>
            }
          />
        )}
        {compact && (
          <Tooltip
            side="right"
            portal
            content={
              <NavRailFlyout
                title="Sign out"
                description={
                  user?.email
                    ? `Ends this session for ${user.email}.`
                    : 'Ends this session on this device.'
                }
              />
            }
          >
            <Btn
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setRailSignOutOpen(true)}
              // Colour comes from `.nav-rail-item--danger`; the utility form
              // (`text-rose hover:*`) sits in @layer utilities and loses to
              // unlayered `.nav-rail-item`, so it was dead code.
              className="nav-rail-item nav-rail-item--btn nav-rail-item--danger border-0"
              aria-label="Sign out"
            >
              <IconSignOut className="nav-rail-icon" />
              <span className="nav-rail-word">Sign out</span>
            </Btn>
          </Tooltip>
        )}
        {railSignOutOpen && (
          <SignOutAllDialog signOut={signOut} onClose={() => setRailSignOutOpen(false)} />
        )}
      </div>
    </>
  )

  return (
    <PhoneBarProvider>
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <RouteProgress />
      {/* Skip nav — a11y */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:top-2 focus:left-2 focus:bg-brand focus:text-brand-fg focus:px-3 focus:py-1.5 focus:rounded-sm focus:text-xs focus:font-medium"
      >
        Skip to main content
      </a>

      {/* The wide frame: the mark and the page's bar, then the five steps, then the menu beside the page. */}
      {!focusMode && !phone && (
        <>
          <div className="relative z-40 hidden shrink-0 md:flex">
            <div className={`shrink-0 border-r border-b border-edge/60 bg-surface-root motion-safe:transition-[width] motion-safe:duration-base ${sidebarCollapsed ? 'w-18' : 'w-60'}`}>{renderBrand(sidebarCollapsed, true)}</div>
            <header className={`hidden md:flex chrome-top-row items-center min-w-0 flex-1 gap-x-2 gap-y-0 px-4 xl:gap-x-3 xl:px-5 border-b border-edge/40 [&>*]:min-h-10 ${headLines.mode === 'up' ? '[&>*:last-child]:order-2 [&>*:last-child]:ml-0' : ''} ${appChromeHeaderClass}`}>
          <ChromeBreadcrumb />
          {appNotOpen ? null : <PageNoteBack />}
          {/* The page's views and actions stand here (lib/pageHeadSlot.tsx): one bar over every page. */}
          <div ref={setPageHeadEl} className={HEAD_PLACE[headLines.mode]} data-page-head-slot="" data-tight={headLines.tight ? '' : undefined} />
          <div className="ml-auto flex min-w-0 max-w-full shrink items-center justify-end gap-1 xl:gap-1.5 flex-wrap lg:pl-3">
            <SearchButton />
            {/* Header utilities (owner 2026-12-06: "rounded container outline at the header bar ... looks so
                clunky ... AI slop"): borderless icon buttons, no box around them, no words. Each keeps its
                name and shortcut in the tooltip and shows its open state while its panel is open. Shortcuts
                stays on "?", the command palette and Help; it is not a header item. */}
            <Tooltip content={activityUnread > 0 ? `Live activity, ${activityUnread} new` : 'Live activity'} side="bottom">
              <Btn
                type="button"
                variant="invisible"
                size="sm"
                onClick={() => setActivityOpen(true)}
                aria-label={activityUnread > 0 ? `Activity, ${activityUnread} unread` : 'Activity'}
                aria-expanded={activityOpen}
                className="relative h-8 w-8 shrink-0 p-0"
                data-testid="header-activity"
              >
                <IconBell className="h-3.5 w-3.5 shrink-0" />
                {activityUnread > 0 && (
                  <span aria-hidden className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-brand motion-safe:animate-pulse" />
                )}
              </Btn>
            </Tooltip>
            {appNotOpen ? null : (
              <AskMushiLauncherButton
                panelOpen={askPanel.isOpen}
                onClick={() => askPanel.open()}
              />
            )}
            <div className="flex min-w-0 items-center gap-1">
              {isDesktopHeader && (
                <>
                  <OrgSwitcher />
                  <ProjectSwitcher />
                </>
              )}
            </div>
          </div>
        </header>
          </div>
          <JourneyStrip place={here} now={stepsNow} full={pathname === '/dashboard' && !appNotOpen} />
        </>
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">

      {/* Desktop sidebar — `sidebarCollapsed` toggles between a 240px nav
          (w-60) and a 64px icon rail (w-16). The toggle sits at the top, in
          the brand area (renderSidebarToggle), so it survives both states
          and stays away from sign-out at the bottom. Hidden entirely in
          focus mode; the floating exit pill below replaces all sidebar
          affordances when focus mode is on. */}
      {!focusMode && !phone && (
        <aside
          id="desktop-sidebar"
          // Collapsed rail is w-16 (64px): a 44px hit area (WCAG 2.5.5) plus
          // 10px gutters either side. At the old w-14 the row cleared the rail
          // border by 6px, which is what made an otherwise fine icon column
          // read as squeezed against the edge.
          className={`hidden md:flex flex-shrink-0 min-h-0 border-r border-edge/60 bg-surface-root flex-col motion-safe:transition-[width] motion-safe:duration-base ${sidebarCollapsed ? 'w-18' : 'w-60'}`}
          data-collapsed={sidebarCollapsed ? 'true' : 'false'}
        >
          {renderSidebarContent(sidebarCollapsed, true)}
        </aside>
      )}

      {/* Mobile overlay */}
      {mobileOpen && (
        <div className={mobileNavBelowAppChromeClass}>
          <div
            className="absolute inset-0 bg-overlay backdrop-blur-sm motion-safe:animate-mushi-drawer-backdrop-in"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="phone-menu relative z-50 w-[calc(15rem+var(--safe-left))] h-full pt-[var(--safe-top)] pb-[var(--safe-bottom)] pl-[var(--safe-left)] bg-surface-root border-r border-edge/60 flex flex-col shadow-raised motion-safe:animate-mushi-drawer-in">
            <div className="absolute top-0.5 right-0.5">
              <Btn
                type="button"
                variant="invisible"
                size="sm"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation menu"
                className="size-11 p-0"
              >
                <IconClose size={16} />
              </Btn>
            </div>
            {renderSidebarContent(false)}
          </aside>
        </div>
      )}

      {/* Focus-mode exit pill — floating top-right escape hatch so users
          who entered focus mode can find their way back out. Critical
          because the in-sidebar "Exit focus mode" button is itself hidden
          in this state (the sidebar is hidden by `!focusMode &&` above).
          ESC also exits via the hotkey wired in useHotkeys. Render outside
          the sidebar so it's not affected by either focus-mode or
          sidebar-collapse state. */}
      {/* Focus mode hides the header, not its work: the switcher settles which app the address means. */}
      {focusChosen && (
        <div hidden>
          <ProjectSwitcher />
        </div>
      )}
      {/* An approval page is always alone, so there is nothing to leave there. */}
      {focusChosen && (
        <div className="fixed top-3 right-3 z-50 flex items-center gap-2 rounded-sm border border-edge bg-surface-raised px-2 py-1.5 shadow-raised">
          <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full bg-brand motion-safe:animate-pulse" />
          <span className="text-2xs text-fg-secondary font-medium">Focus mode</span>
          <Btn kind="quiet"
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setFocusMode(false)}
            className="text-2xs px-1.5 py-0.5 h-auto"
            aria-label="Exit focus mode"
            aria-keyshortcuts="Escape"
            title="Exit focus mode (Esc or Cmd/Ctrl+.)"
          >
            {/* The keycap is drawn by CSS: axe counts every word on screen, so a text "Esc" read
                "Exit Esc", which the name "Exit focus mode" does not hold (Screens run
                20261212-061113-ffvp). aria-keyshortcuts says the key instead. */}
            Exit <kbd aria-hidden="true" data-key="Esc" className="ml-1 px-1 py-0.5 rounded-xs border border-edge-subtle text-fg-faint font-mono before:content-[attr(data-key)]" />
          </Btn>
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Mobile header */}
        {/* Below 640 px the phone's one header line (ADR 0158), with the logo and the team in the menu.
            From there to 768 px, one row: menu, mark, team, project, search. This one paints over the
            drawer's brand row, so the mark (the home link) sits here, beside the menu button. */}
        {phone ? (
          <PhoneBar onMenu={() => setMobileOpen(true)} fallbackTitle={routeChromeLabel(pathname, search) ?? ''} menuTeamSlot={menuTeamSlot} />
        ) : (
        <header className={`md:hidden flex items-center gap-1.5 px-3 py-1.5 border-b border-edge/60 ${appChromeHeaderClass}`}>
          <Btn
            type="button"
            variant="invisible"
            size="sm"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation menu"
            className="shrink-0 h-8 w-8 p-0"
          >
            <IconMenu size={18} />
          </Btn>
          {/* The page's main heading, as the sidebar's wordmark is on a wide screen: with the sidebar shut a phone had none. */}
          <h1 className="shrink-0 leading-none">
            <a
              href={MUSHI_CANONICAL_URLS.home}
              aria-label="Mushi Mushi home"
              data-testid="brand-home-link-mobile"
              className="flex size-8 max-sm:size-10 shrink-0 items-center justify-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <img src={brandMark} alt="" aria-hidden="true" width={24} height={24} className="size-6" draggable={false} />
            </a>
          </h1>
          <div className="flex min-w-0 flex-1 items-center gap-1.5 [&>*]:min-w-0">
            {!isDesktopHeader && (
              <>
                <OrgSwitcher />
                <ProjectSwitcher />
              </>
            )}
          </div>
          <div className="shrink-0">
            <SearchButton />
          </div>
        </header>
        )}


        <PageHelpProvider>
          <PageHeadSlotProvider el={isDesktopHeader ? pageHeadEl : null}>
          <main
            id="main-content"
            data-page-surface={pageSurface}
            data-page-frame={pageFrame}
            // "Skip to main content" puts the keyboard here, not only the view.
            tabIndex={-1}
            className={`flex-1 min-h-0 outline-none ${pageFrame === 'panes' ? 'overflow-hidden' : 'overflow-y-auto overscroll-y-contain'} ${pageSurface === 'panels' ? '' : 'bg-surface '}${appChromeMainClass}`}
          >
            <div
              // Keeps the bottom-right corner free: the report launcher is 52px on a 24px gutter, so the
              // last control on a page can scroll clear of it (80px on a phone, 16px more air above that).
              // A page of panes (Bugs) fills the column to its edges; each pane has its own padding and foot.
              className={pageFrame === 'panes' ? 'flex h-full min-h-0 flex-col' : `${PAGE_SHELL_CLASS[pageShellWidth]} pb-20 sm:pb-24 motion-safe:transition-[transform,opacity] motion-safe:duration-base`}
              data-page-width={pageShellWidth}
            >
              <ScrollToHashAnchor />
              {appNotOpen ? null : <PageNote panes={pageFrame === 'panes'} />}
              {appNotOpen ? <AppNotOpen /> : children}
              {!focusMode && !appNotOpen && pageFrame === 'page' && <DemoProjectHint />}
              {/* No page help under the content (owner 2026-12-06): it lives in the header's
                  "How this page works" panel, with the page's related pages. */}
              {/* Developer details (components/readout/ReadoutPanel) portal here, so they close every page. */}
              {pageFrame === 'page' && <div id={PAGE_FOOT_SLOT_ID} className="mt-4 empty:hidden" />}
            </div>
          </main>
          </PageHeadSlotProvider>
        </PageHelpProvider>
      </div>
      </div>
      {/* Retired where the starting point applies (ADR 0128 decision 7): its steps guide instead. */}
      {!(startingPointOnHere || setupStatus.data?.starting_point_everyone) && <FirstRunTour />}
      <CommandPalette />
      <HotkeysModal open={hotkeysOpen} onClose={() => setHotkeysOpen(false)} />
      <ActivityDrawer
        open={activityOpen}
        onClose={() => setActivityOpen(false)}
        onUnreadChange={setActivityUnread}
      />
      <WhatsNewModal
        open={whatsNew.open}
        onClose={whatsNew.closePanel}
        entries={whatsNew.entries}
      />
      <AskMushiSidebar
        open={askPanel.isOpen && !appNotOpen}
        onClose={() => askPanel.close()}
        route={pathname}
        seedMessage={askPanel.seed}
        seedThreadId={askPanel.threadId}
      />
    </div>
    </PhoneBarProvider>
  )
}

interface SectionStaleness {
  count: number
  tone: 'ok' | 'warn' | 'danger'
  label: string
}

interface SectionHeaderProps {
  section: NavSection
  isExpanded: boolean
  isActiveStage: boolean
  staleness: SectionStaleness | null
  onToggle: () => void
}

/**
 * Compute a single "how stale is this stage" badge for the PDCA sections.
 * Plan + Do use `useNavCounts` backlog/fix counters. Check adds judge
 * disagreements + judge-batch staleness; Act surfaces integration health.
 */
function computeStaleness(
  sectionId: string,
  navCounts: ReturnType<typeof useNavCounts>,
): SectionStaleness | null {
  if (!navCounts.ready) return null
  switch (sectionId) {
    case 'start': {
      // 1 · Connect: setup, plus integration health (Integrations lives here
      // since ADR 0027, so its count moved from Act with it).
      const issues = navCounts.healthIssues
      const extended = startSectionAttention(navCounts.slices)
      if (issues === 0 && !extended) return null
      const parts: string[] = []
      if (issues > 0) parts.push(`${issues} integration${issues === 1 ? '' : 's'}`)
      if (extended) parts.push(extended.label)
      return {
        count: issues + (extended?.count ?? 0),
        tone: issues > 2 || extended?.tone === 'danger' ? 'danger' : 'warn',
        label: parts.join(' · '),
      }
    }
    case 'plan': {
      // 2 · Bugs: the untriaged backlog plus Home, which lives here since ADR 0027.
      const backlog = navCounts.untriagedBacklog
      const home = planSectionAttention(navCounts.slices)
      if (backlog === 0 && !home) return null
      const parts: string[] = []
      if (backlog > 0) parts.push(`${backlog} untriaged report${backlog === 1 ? '' : 's'} waiting`)
      if (home) parts.push(home.label)
      const backlogTone = backlog > 0 ? (toneForBacklog(backlog) as SectionStaleness['tone']) : 'warn'
      return {
        count: backlog + (home?.count ?? 0),
        tone: home?.tone === 'danger' ? 'danger' : backlogTone,
        label: parts.join(' · '),
      }
    }
    case 'do': {
      const active = navCounts.fixesFailed + navCounts.fixesInFlight
      const extended = doSectionAttention(navCounts.slices)
      if (active === 0 && !extended) return null
      const count = active + (extended?.count ?? 0)
      const tone =
        navCounts.fixesFailed > 0 || extended?.tone === 'danger' ? 'danger' : 'warn'
      const parts: string[] = []
      if (navCounts.fixesFailed > 0) {
        parts.push(`${navCounts.fixesFailed} failed fix${navCounts.fixesFailed === 1 ? '' : 'es'}`)
      } else if (navCounts.fixesInFlight > 0) {
        parts.push(`${navCounts.fixesInFlight} fix${navCounts.fixesInFlight === 1 ? '' : 'es'} in flight`)
      }
      if (extended) parts.push(extended.label)
      return {
        count,
        tone,
        label: parts.join(' · '),
      }
    }
    case 'check': {
      const disagreements = navCounts.judgeDisagreements
      const staleHours = readJudgeStaleHours()
      const base = checkSectionAttention(navCounts.slices)
      const reg = navCounts.regressedActions
      // Regressed User stories actions roll up here, where User stories now lives.
      const extended = reg > 0
        ? {
            count: reg + (base?.count ?? 0),
            tone: 'danger' as const,
            label: base ? `${reg} regressed user-story actions · ${base.label}` : `${reg} regressed user-story action${reg === 1 ? '' : 's'}`,
          }
        : base
      if (disagreements > 0) {
        return {
          count: disagreements + (extended?.count ?? 0),
          tone: disagreements > 3 ? 'danger' : 'warn',
          label: extended
            ? `${disagreements} Review disagreements · ${extended.label}`
            : `${disagreements} Review ${disagreements === 1 ? 'disagreement' : 'disagreements'} with the diagnosis`,
        }
      }
      if (extended) {
        return {
          count: extended.count,
          tone: extended.tone,
          label: extended.label,
        }
      }
      if (staleHours != null && staleHours > 48) {
        return {
          count: 0,
          tone: 'warn',
          label: 'Judge batch overdue — open Mushi Mushi health to refresh',
        }
      }
      return null
    }
    case 'act': {
      // 5 · Ship & watch: releases, research and weekly insights.
      const extended = actSectionAttention(navCounts.slices)
      if (!extended) return null
      return {
        count: extended.count,
        tone: extended.tone,
        label: extended.label,
      }
    }
    case 'workspace': {
      const attention = workspaceSectionAttention({
        projectsNeedingAttention: navCounts.projectsNeedingAttention,
        pendingInvites: navCounts.pendingInvites,
      })
      const billing = navCounts.slices.billing
      const billingAttention =
        (billing?.pastDueProjects ?? 0) +
        (billing?.unpaidProjects ?? 0) +
        (billing?.overQuota ? 1 : 0) +
        (billing?.approachingQuota ? 1 : 0)
      const rewards = navCounts.slices.rewards
      const rewardsAttention =
        (rewards?.openDisputesCount ?? 0) + (rewards?.webhooksFailing ?? 0)
      const sliceAttention = workspaceSlicesAttention(navCounts.slices)
      const total =
        (attention?.count ?? 0) +
        billingAttention +
        rewardsAttention +
        (sliceAttention?.count ?? 0)
      if (total === 0) return null
      const parts: string[] = []
      if (attention) parts.push(attention.label)
      if (billingAttention > 0) parts.push('billing')
      if (rewardsAttention > 0) parts.push('rewards')
      if (sliceAttention) parts.push(sliceAttention.label)
      return {
        count: total,
        tone:
          billing?.pastDueProjects ||
          billing?.overQuota ||
          rewards?.openDisputesCount ||
          sliceAttention?.tone === 'danger'
            ? 'danger'
            : attention?.tone ?? sliceAttention?.tone ?? 'warn',
        label: parts.join(' · '),
      }
    }
    default:
      return null
  }
}

interface SectionRailHeaderProps {
  section: NavSection
  expanded: boolean
  isActiveStage: boolean
  staleness: SectionStaleness | null
  onSelect: () => void
}

/**
 * Rail section picker (1 – 5 for the cycle steps, A for Account). Shares `.nav-rail-item`
 * geometry with the item rows so the whole rail sits on one 44px rhythm, and
 * shares the flyout so a section explains itself in the same shape an item
 * does — the section `hint` copy already reads as plain English.
 */
function SectionRailHeader({ section, expanded, isActiveStage, staleness, onSelect }: SectionRailHeaderProps) {
  const glyph = railSectionGlyph(section)
  const stageTone = section.stage
    ? STAGE_TONE[section.stage]
    : 'bg-surface-overlay text-fg-secondary border border-edge-subtle'
  const descId = railDescriptionId(`section-${section.id}`)
  return (
    <Tooltip
      side="right"
      portal
      content={
        <NavRailFlyout
          title={section.title}
          description={section.hint}
          status={staleness ? { tone: staleness.tone, label: staleness.label } : null}
          kicker={section.stage ? { label: glyph, className: stageTone } : null}
          hint={expanded ? undefined : 'Opens this group in the full sidebar'}
        />
      }
    >
      {/* mushi-ui: chrome icon button — Btn variant TBD (PDCA rail glyph + staleness badge layout) */}
      <button
        type="button"
        onClick={onSelect}
        aria-expanded={expanded}
        aria-current={expanded ? 'true' : undefined}
        aria-label={`${section.title}${expanded ? '' : ' — show navigation'}`}
        aria-describedby={descId}
        className={`nav-rail-item ${
          expanded
            ? 'bg-surface-overlay text-fg ring-1 ring-brand/40'
            : isActiveStage
              ? 'ring-1 ring-brand/25'
              : ''
        }`}
      >
        {/* Badge anchors to the GLYPH, not the button: anchoring it to the
            button pushed it into the rail's border and over the glyph itself.
            The ring separates the count from the glyph underneath it. */}
        <span className="nav-rail-glyph">
          <span className={`nav-rail-stamp ${stageTone}`} aria-hidden="true">
            {glyph}
          </span>
          {staleness && (
            <span
              aria-hidden="true"
              className={`nav-rail-badge ring-1 ring-surface-root ${COUNT_TONE[staleness.tone]}`}
            >
              {railBadgeText(staleness.count)}
            </span>
          )}
        </span>
        <span id={descId} className="sr-only">
          {section.hint}
          {staleness ? ` — ${staleness.label}` : ''}
        </span>
      </button>
    </Tooltip>
  )
}

function SectionHeader({ section, isExpanded, isActiveStage, staleness, onToggle }: SectionHeaderProps) {
  const showChevron = section.defaultCollapsed !== undefined || section.id === 'workspace'
  const inner = (
    <span className="flex items-center gap-1.5 min-w-0 w-full">
      {/* A numbered title ("2 · Bugs") already carries its step; the letter
          chip is only for sections without one. */}
      {section.stage && !section.step && (
        <span
          className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded-sm text-3xs font-bold leading-none shrink-0 ${STAGE_TONE[section.stage]}`}
          aria-hidden="true"
        >
          {section.stage}
        </span>
      )}
      <span className="truncate flex-1 text-left">{section.title}</span>
      {staleness && (
        <CountBadge count={staleness.count} tone={staleness.tone === 'ok' ? 'neutral' : staleness.tone} label={staleness.label} />
      )}
      {showChevron && (
        <svg
          className={`h-2.5 w-2.5 text-fg-faint shrink-0 motion-safe:transition-transform ${isExpanded ? 'rotate-90' : ''}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          aria-hidden="true"
        >
          <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  )

  return (
    // mushi-ui: chrome icon button — Btn variant TBD (nav section accordion row)
    <button
      type="button"
      onClick={onToggle}
      className={`nav-section flex items-center gap-1.5 w-full hover:text-fg-secondary motion-safe:transition-opacity focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40 rounded-sm ${
        isExpanded
          ? 'nav-section-expanded bg-surface-overlay/60 ring-1 ring-brand/30'
          : isActiveStage
            ? 'nav-section-stage-hint'
            : ''
      }`}
      title={section.hint}
      aria-expanded={isExpanded}
      aria-current={isExpanded ? 'true' : undefined}
    >
      {inner}
    </button>
  )
}
