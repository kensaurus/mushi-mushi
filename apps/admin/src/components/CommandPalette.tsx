/**
 * FILE: apps/admin/src/components/CommandPalette.tsx
 * PURPOSE: The header search (Cmd/Ctrl+K). One list of what the words lead to, best first: pages, their tabs,
 *          settings and jobs at once (lib/searchPlaces), then the bugs and fixes that match, below them, so an
 *          answer that arrives late never moves the row somebody is about to press.
 *
 *          Ask Mushi is a row like the others. It costs money, so it runs only when that row is picked, and it is
 *          first only for a question that no page answers. The @page / @project mentions and the / commands of
 *          the field are unchanged.
 */

import { Command } from 'cmdk'
import { AnimatePresence, motion } from 'framer-motion'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { overlayTween } from '../lib/motion-tokens'
import { useMotionTransition, useOverlayVariants } from '../lib/useMotionTransition'
import { useLocation, useNavigate } from 'react-router-dom'
import { useCommandPalette } from '../lib/useCommandPalette'
import { apiFetch } from '../lib/supabase'
import { NAME_MATCH, closestItems, rankSearch, visibleTo } from '../lib/searchIndex'
import { COMMON_JOB_IDS, SEARCH_PLACES, type SearchPlace } from '../lib/searchPlaces'
import { usePageContext } from '../lib/pageContext'
import { useRecentEntities } from '../lib/recentEntities'
import {
  isNavigateQuery,
  shouldRunPaletteLiveSearch,
} from '../lib/paletteNlDetect'
import { sendPaletteAssist } from '../lib/paletteAssist'
import { questionTooLong } from '../lib/questionLimit'
import { askMushiPanel } from '../lib/useAskMushiPanel'
import {
  detectComposerToken,
  filterSlashCommands,
  type SlashCommand,
} from '../lib/askMushiCommands'
import type { NavStep, NavTarget } from '../lib/askMushiTypes'
import { PaletteAssistView } from './PaletteAssistView'
import { fixDeepLinkPath } from '../lib/fixDeepLink'
import { isCloudMode } from '../lib/env'
import { useEntitlements } from '../lib/useEntitlements'
import { useAuth } from '../lib/auth'
import { useActiveProjectId } from './ProjectSwitcher'
import { toggleTheme } from '../lib/useTheme'
import { useStartingPoint, useStartingPointOn } from '../lib/startingPoint'
import { SignOutAllDialog } from './SidebarUserCard'
import { usePhone } from '../lib/phone'
import { AskRow, BugRow, FixRow, PlaceRow, RecentRow, TokenRow } from './command-palette/SearchRows'
import { useLiveSearch } from './command-palette/useLiveSearch'
import { useAboveKeyboard, usePanelFocus } from './command-palette/useSearchPanel'

interface MentionHit {
  kind: string
  id: string
  label: string
  sublabel?: string
}

const RECENTS_KEY = 'mushi:palette:recent:v1'
const MAX_RECENTS = 5
const MENTION_DEBOUNCE_MS = 200

function readRecents(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(RECENTS_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function writeRecents(ids: string[]) {
  try {
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(ids.slice(0, MAX_RECENTS)))
  } catch {
    // non-fatal
  }
}

const MAX_NAME_RESULTS = 8
/** Only a description matched: a few, and only when no name did. */
const MAX_ABOUT_RESULTS = 4
const MAX_OPENED_LAST = 5
const MAX_PAGE_ACTIONS = 4
const CLOSEST = 4

/** One result per address: "Connect Slack" and the Slack setting open the same place. */
function oncePerAddress<T>(rows: readonly T[], pathOf: (row: T) => string | null): T[] {
  const seen = new Set<string>()
  return rows.filter((row) => {
    const path = pathOf(row)
    if (path === null) return true
    if (seen.has(path)) return false
    seen.add(path)
    return true
  })
}

function buildContextPayload(pageCtx: ReturnType<typeof usePageContext>) {
  if (!pageCtx) return null
  return {
    title: pageCtx.title,
    summary: pageCtx.summary ?? pageCtx.about,
    filters: pageCtx.filters,
    selection: pageCtx.selection ?? null,
  }
}

export function CommandPalette() {
  const { isOpen, close } = useCommandPalette()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const pageCtx = usePageContext()
  const recentEntities = useRecentEntities()
  // ADR 0128: "Change starting point" where the starting point applies or was picked.
  const startingPointOnHere = useStartingPointOn(useActiveProjectId())
  const pickedGoal = useStartingPoint()

  const [query, setQuery] = useState('')
  const [recents, setRecents] = useState<string[]>(() => readRecents())

  const [view, setView] = useState<'search' | 'assist'>('search')
  const [assistQuery, setAssistQuery] = useState('')
  const [assistLoading, setAssistLoading] = useState(false)
  const [assistError, setAssistError] = useState<string | null>(null)
  const [assistText, setAssistText] = useState('')
  const [assistSteps, setAssistSteps] = useState<NavStep[] | undefined>()
  const [assistNavTargets, setAssistNavTargets] = useState<NavTarget[] | undefined>()
  const [assistClarify, setAssistClarify] = useState<{ question: string; options: string[] } | null>(null)
  const [assistThreadId, setAssistThreadId] = useState<string | undefined>()
  const [assistLangfuseTraceId, setAssistLangfuseTraceId] = useState<string | null>(null)
  const assistAbortRef = useRef<AbortController | null>(null)

  const [signOutOpen, setSignOutOpen] = useState(false)
  const { signOut } = useAuth()
  const [mentionHits, setMentionHits] = useState<MentionHit[]>([])
  const [slashHits, setSlashHits] = useState<SlashCommand[]>([])
  const inputRef = useRef<HTMLInputElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)

  usePanelFocus(isOpen, panelRef)
  const { backdrop, panel } = useOverlayVariants()
  const overlayTransition = useMotionTransition(overlayTween)

  const onBackdropClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (e.target === e.currentTarget) close()
    },
    [close],
  )

  useEffect(() => {
    if (!isOpen) {
      setQuery('')
      setView('search')
      setAssistError(null)
      assistAbortRef.current?.abort()
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (view === 'assist') {
        e.preventDefault()
        e.stopPropagation()
        setView('search')
        return
      }
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [isOpen, close, view])

  // @mention typeahead
  useEffect(() => {
    const caret = query.length
    const token = detectComposerToken(query, caret)
    if (!token || token.kind !== 'mention') {
      setMentionHits([])
      return
    }
    if (token.query.length < 1) {
      setMentionHits([])
      return
    }
    const t = setTimeout(async () => {
      const res = await apiFetch<{ mentions: MentionHit[] }>(
        `/v1/admin/ask-mushi/mentions?q=${encodeURIComponent(token.query)}`,
      )
      setMentionHits(res.ok && res.data?.mentions ? res.data.mentions : [])
    }, MENTION_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [query])

  // / slash commands
  useEffect(() => {
    const caret = query.length
    const token = detectComposerToken(query, caret)
    if (token?.kind === 'slash') {
      // A local command belongs to the Ask Mushi panel; here it would do nothing.
      setSlashHits(filterSlashCommands('/' + token.query).filter((c) => c.effect.kind !== 'local'))
    } else {
      setSlashHits([])
    }
  }, [query])

  // Only what this viewer may open; operator and super-admin pages 403 for
  // everyone else (the sidebar hides them the same way).
  const { isSuperAdmin, isOperator, canEditProject } = useEntitlements()
  const startingPointApplies = startingPointOnHere || Boolean(pickedGoal)
  // What this page itself offers ("Triage next new bug") is found by its name, like the rest.
  const pageActions = pageCtx?.actions
  const places = useMemo((): SearchPlace[] => {
    const here = (pageActions ?? []).map((a): SearchPlace => ({
      id: `page:${a.id}`, kind: 'action', label: a.label, path: null, description: a.hint ?? '', keywords: [], trail: ['This page'], page: '',
    }))
    const visible = visibleTo({ isSuperAdmin, isOperator, canEditProject, isSelfHosted: !isCloudMode() }, SEARCH_PLACES)
    return [...here, ...visible.filter((p) => p.id !== 'action:starting-point' || startingPointApplies)]
  }, [pageActions, isSuperAdmin, isOperator, canEditProject, startingPointApplies])
  const placeById = useMemo(() => new Map(places.map((p) => [p.id, p])), [places])
  const byIds = (ids: readonly string[]) => ids.map((id) => placeById.get(id)).filter((p): p is SearchPlace => p !== undefined)

  const activeToken = useMemo(
    () => detectComposerToken(query, query.length),
    [query],
  )

  const trimmedQuery = query.trim()
  const searching = trimmedQuery.length > 0
  const live = useLiveSearch(trimmedQuery, isOpen && shouldRunPaletteLiveSearch(query, {
    composingMention: activeToken?.kind === 'mention',
    composingSlash: activeToken?.kind === 'slash',
  }))

  const hits = useMemo(() => {
    const ranked = oncePerAddress(rankSearch(trimmedQuery, places), (h) => h.item.path)
    const named = ranked.filter((h) => h.score >= NAME_MATCH)
    return named.length > 0 ? named.slice(0, MAX_NAME_RESULTS) : ranked.slice(0, MAX_ABOUT_RESULTS)
  }, [trimmedQuery, places])

  // The rows are in one order for one search: places, Ask for a question, then bugs and fixes. When no place
  // matches, Ask waits for the bugs, so Enter never lands on it by chance.
  const question = trimmedQuery.length >= 2 && !activeToken && isNavigateQuery(query)
  const settled = live.state !== 'looking'
  const foundLive = live.bugs.length + live.fixes.length > 0
  const nothing = searching && !activeToken && hits.length === 0 && settled && !foundLive
  const askFirst = question && (hits.length > 0 || live.state === 'off')
  const askLast = !askFirst && searching && !activeToken && trimmedQuery.length >= 2 && hits.length === 0 && settled
  const liveWords = trimmedQuery.toLowerCase().split(/\s+/)

  // Said above the rows and to a screen reader. The count is for a screen reader only: the rows show it.
  const shown = hits.length + live.bugs.length + live.fixes.length
  const note = activeToken ? (slashHits.length + mentionHits.length > 0 ? '' : activeToken.kind === 'slash' ? 'No command is called that.' : 'Type the name of an app, page or bug.')
    : !searching ? ''
    : live.failed ? 'Bugs and fixes could not be searched. Try again in a moment.'
    : !settled ? 'Looking through bugs and fixes…'
    : nothing && !askFirst ? `Nothing here matches “${trimmedQuery}”.` : ''

  const closest = nothing && !askFirst ? oncePerAddress(closestItems(trimmedQuery, places, CLOSEST * 2), (p) => p.path).slice(0, CLOSEST) : []

  const openedLast = searching ? [] : byIds(recents).slice(0, MAX_OPENED_LAST)
  const openedIds = new Set(openedLast.map((p) => p.id))
  const common = byIds(COMMON_JOB_IDS).filter((p) => !openedIds.has(p.id))

  function leaveFor(action: () => void) {
    close()
    setTimeout(action, 0)
  }

  function pick(place: SearchPlace) {
    if (place.path) {
      const next = [place.id, ...recents.filter((x) => x !== place.id)].slice(0, MAX_RECENTS)
      setRecents(next)
      writeRecents(next)
      const to = place.path
      leaveFor(() => {
        // Picked again while it is open: the address does not change, so nothing else would scroll to it.
        const again = to.includes('#') && window.location.href.endsWith(to)
        if (again) document.getElementById(to.slice(to.indexOf('#') + 1))?.scrollIntoView({ block: 'start' })
        else navigate(to)
      })
      return
    }
    switch (place.run) {
      case 'theme':
        leaveFor(toggleTheme)
        return
      case 'sign-out':
        close()
        setSignOutOpen(true)
        return
      case 'hotkeys':
        // The same "?" the header's shortcut button and the keyboard use.
        leaveFor(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true })))
        return
      case 'explain-page':
        void runAssist('What can I do on this page?')
        return
      default: {
        const action = pageActions?.find((a) => `page:${a.id}` === place.id)
        if (action) leaveFor(action.run)
      }
    }
  }

  const runAssist = useCallback(
    async (q: string) => {
      const trimmed = q.trim()
      if (!trimmed) return
      assistAbortRef.current?.abort()
      const ctrl = new AbortController()
      assistAbortRef.current = ctrl
      setAssistQuery(trimmed)
      setView('assist')
      setAssistLoading(true)
      setAssistError(null)
      setAssistText('')
      setAssistSteps(undefined)
      setAssistNavTargets(undefined)
      setAssistClarify(null)
      setAssistLangfuseTraceId(null)

      // Not sent. The words are still in the search field behind "Back".
      const tooLong = questionTooLong(trimmed)
      if (tooLong) {
        setAssistLoading(false)
        setAssistError(tooLong)
        return
      }

      const res = await sendPaletteAssist({
        query: trimmed,
        route: pathname,
        context: buildContextPayload(pageCtx),
        threadId: assistThreadId,
        signal: ctrl.signal,
      })

      if (ctrl.signal.aborted) return
      setAssistLoading(false)
      if (!res.ok) {
        setAssistError(res.error)
        return
      }
      setAssistThreadId(res.data.threadId)
      setAssistText(res.data.text)
      setAssistSteps(res.data.steps)
      setAssistNavTargets(res.data.navTargets)
      setAssistClarify(res.data.clarify ?? null)
      setAssistLangfuseTraceId(res.data.langfuseTraceId ?? null)
    },
    [pathname, pageCtx, assistThreadId],
  )

  function insertTokenReplacement(tokenStart: number, replacement: string) {
    const before = query.slice(0, tokenStart)
    const after = query.slice(query.length)
    setQuery(`${before}${replacement} ${after}`.replace(/\s+/g, ' ').trim() + ' ')
    inputRef.current?.focus()
  }

  function handleMentionPick(hit: MentionHit) {
    if (!activeToken || activeToken.kind !== 'mention') return
    insertTokenReplacement(activeToken.tokenStart, `@${hit.kind}:${hit.id}`)
    setMentionHits([])
  }

  function handleSlashPick(cmd: SlashCommand) {
    if (!activeToken || activeToken.kind !== 'slash') return
    if (cmd.effect.kind === 'local') return
    const rest = query.slice(activeToken.tokenStart + cmd.command.length).trim()
    const prefix =
      cmd.effect.kind === 'prepend'
        ? `${cmd.effect.text}${rest ? ` ${rest}` : ''}`
        : rest
    setQuery(prefix)
    setSlashHits([])
    inputRef.current?.focus()
    if (isNavigateQuery(prefix)) {
      void runAssist(prefix)
    }
  }

  const phone = usePhone()
  const aboveKeyboard = useAboveKeyboard(isOpen && phone)
  const paletteBackdropClass =
    'fixed inset-0 z-50 flex items-start justify-center pt-[10dvh] bg-overlay backdrop-blur-sm px-3 phone:p-0'
  const palettePanelClass =
    'w-full max-w-xl rounded-md border border-edge bg-surface-raised shadow-raised flex flex-col max-h-[70dvh] overflow-hidden phone:h-dvh phone:max-h-none phone:max-w-none phone:rounded-none phone:border-0 phone:pt-[var(--safe-top)] phone:pb-[var(--safe-bottom)]'

  return (
    <>
    {signOutOpen ? <SignOutAllDialog signOut={signOut} onClose={() => setSignOutOpen(false)} /> : null}
    <AnimatePresence mode="wait">
      {isOpen && view === 'assist' ? (
        <motion.div
          key="palette-assist"
          className={paletteBackdropClass}
          onClick={onBackdropClick}
          initial="hidden"
          animate="visible"
          exit="hidden"
          variants={backdrop}
          transition={overlayTransition}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label="Ask Mushi"
            className={palettePanelClass}
            onClick={(e) => e.stopPropagation()}
            initial="hidden"
            animate="visible"
            exit="hidden"
            variants={panel}
            transition={overlayTransition}
          >
            <PaletteAssistView
              query={assistQuery}
              loading={assistLoading}
              error={assistError}
              text={assistText}
              steps={assistSteps}
              navTargets={assistNavTargets}
              clarify={assistClarify}
              onNavigate={(path) => {
                close()
                setTimeout(() => navigate(path), 0)
              }}
              onBack={() => setView('search')}
              onContinueSidebar={() => {
                const q = assistQuery
                const tid = assistThreadId
                close()
                if (tid) {
                  askMushiPanel.openFromPalette(q, tid)
                } else {
                  askMushiPanel.open(q)
                }
              }}
              onClarifySelect={(opt) => {
                void runAssist(opt)
              }}
              langfuseTraceId={assistLangfuseTraceId}
            />
          </motion.div>
        </motion.div>
      ) : isOpen ? (
        <motion.div
          key="palette-search"
          className={paletteBackdropClass}
          onClick={onBackdropClick}
          initial="hidden"
          animate="visible"
          exit="hidden"
          variants={backdrop}
          transition={overlayTransition}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label="Search"
            style={aboveKeyboard}
            className={palettePanelClass}
            onClick={(e) => e.stopPropagation()}
            initial="hidden"
            animate="visible"
            exit="hidden"
            variants={panel}
            transition={overlayTransition}
          >
      <Command
        label="Search"
        className="flex flex-col flex-1 min-h-0"
        loop
        shouldFilter={false}
      >
        {/* The whole line is the field: its lower edge shows the focus, not a box inside the box. */}
        <div className="flex items-center gap-2 border-b-2 border-edge/60 px-3 py-2.5 focus-within:border-focus">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="h-4 w-4 text-fg-muted shrink-0"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3-3" strokeLinecap="round" />
          </svg>
          <Command.Input
            ref={inputRef}
            value={query}
            onValueChange={setQuery}
            placeholder={phone ? 'Search or ask' : 'Search pages, settings and bugs, or ask a question'}
            className="min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-fg-muted focus-visible:!outline-none sm:text-sm"
            autoFocus
          />
          {phone ? (
            <button type="button" onClick={close} className="tap -my-1 -mr-1 shrink-0 rounded-sm px-2 text-sm font-medium text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
              Cancel
            </button>
          ) : (
            <kbd className="rounded-sm px-1 py-px text-2xs text-fg-muted">Esc</kbd>
          )}
        </div>

        {nothing && !askFirst && <p aria-hidden="true" className="search-note">{note}</p>}
        <Command.List className="overflow-y-auto flex-1 min-h-0 py-1 cmdk-list">
          {activeToken ? slashHits.length + mentionHits.length > 0 && (
            <Command.Group heading={activeToken.kind === 'slash' ? 'Commands' : 'Name an app or page'} className="cmdk-group">
              {slashHits.map((cmd) => (
                <TokenRow key={cmd.command} value={cmd.command} label={cmd.command} about={cmd.hint} onSelect={() => handleSlashPick(cmd)} />
              ))}
              {mentionHits.map((hit) => (
                <TokenRow key={`${hit.kind}:${hit.id}`} value={`${hit.kind}:${hit.id}`} label={hit.label} about={hit.sublabel} onSelect={() => handleMentionPick(hit)} />
              ))}
            </Command.Group>
          ) : searching ? (
            <>
              {hits.length > 0 && (
                <Command.Group heading="Pages and settings" className="cmdk-group">
                  {hits.map(({ item, words }) => (
                    <PlaceRow key={item.id} place={item} words={words} onSelect={() => pick(item)} />
                  ))}
                </Command.Group>
              )}
              {askFirst && (
                <Command.Group heading="Ask" className="cmdk-group">
                  <AskRow question={trimmedQuery} onSelect={() => void runAssist(query)} />
                </Command.Group>
              )}
              {live.bugs.length > 0 && (
                <Command.Group heading="Bugs" className="cmdk-group">
                  {live.bugs.map((bug) => (
                    <BugRow key={bug.id} bug={bug} words={liveWords} onSelect={() => leaveFor(() => navigate(`/reports/${bug.id}`))} />
                  ))}
                </Command.Group>
              )}
              {live.fixes.length > 0 && (
                <Command.Group heading="Fixes" className="cmdk-group">
                  {live.fixes.map((fix) => (
                    <FixRow key={fix.id} fix={fix} words={liveWords} onSelect={() => leaveFor(() => navigate(fixDeepLinkPath(fix.id)))} />
                  ))}
                </Command.Group>
              )}
              {nothing && !askFirst && (
                <Command.Group heading={closest.length > 0 ? 'Closest' : 'What people do most'} className="cmdk-group">
                  {(closest.length > 0 ? closest : common.slice(0, CLOSEST)).map((p) => (
                    <PlaceRow key={p.id} place={p} onSelect={() => pick(p)} />
                  ))}
                </Command.Group>
              )}
              {askLast && (
                <Command.Group heading="Ask" className="cmdk-group">
                  <AskRow question={trimmedQuery} onSelect={() => void runAssist(query)} />
                </Command.Group>
              )}
            </>
          ) : (
            <>
              {openedLast.length + recentEntities.length > 0 && (
                <Command.Group heading="Opened last" className="cmdk-group">
                  {openedLast.map((p) => (
                    <PlaceRow key={p.id} place={p} onSelect={() => pick(p)} />
                  ))}
                  {recentEntities.slice(0, MAX_OPENED_LAST).map((entity) => (
                    <RecentRow key={`${entity.kind}:${entity.id}`} entity={entity} onSelect={() => leaveFor(() => navigate(entity.url))} />
                  ))}
                </Command.Group>
              )}
              {pageActions && pageActions.length > 0 && (
                <Command.Group heading="On this page" className="cmdk-group">
                  {byIds(pageActions.map((a) => `page:${a.id}`)).slice(0, MAX_PAGE_ACTIONS).map((p) => (
                    <PlaceRow key={p.id} place={p} onSelect={() => pick(p)} />
                  ))}
                </Command.Group>
              )}
              <Command.Group heading="What people do most" className="cmdk-group">
                {common.map((p) => (
                  <PlaceRow key={p.id} place={p} onSelect={() => pick(p)} />
                ))}
              </Command.Group>
            </>
          )}
        </Command.List>
        {note && !(nothing && !askFirst) && <p aria-hidden="true" className="search-note border-t border-edge/40">{note}</p>}
        <p role="status" className="sr-only">{note || (shown > 0 ? `${shown} ${shown === 1 ? 'result' : 'results'}` : '')}</p>

        {/* Keys only: a phone has none. */}
        <footer className="flex items-center justify-between border-t border-edge/60 px-3 py-1.5 text-2xs text-fg-muted phone:hidden">
          <span className="flex items-center gap-2">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            <span>move</span>
            <Kbd>↵</Kbd>
            <span>open</span>
          </span>
          <span className="flex items-center gap-2">
            <Kbd>@</Kbd>
            <span>name an app or page</span>
            <Kbd>/</Kbd>
            <span>commands</span>
          </span>
        </footer>
      </Command>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
    </>
  )
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="border border-edge-subtle px-1 py-0.5 rounded-sm font-sans">{children}</kbd>
  )
}
