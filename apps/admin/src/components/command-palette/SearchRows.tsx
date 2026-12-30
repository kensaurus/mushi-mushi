/**
 * FILE: apps/admin/src/components/command-palette/SearchRows.tsx
 * PURPOSE: The rows of the search panel. Each says what it opens: its icon, its name with the matched words
 *          marked, and where it is ("What went live › App stores"). A bug says its app and where it stands.
 */

import { Command } from 'cmdk'
import type { ReactNode } from 'react'
import { consoleDate } from '../../lib/format'
import type { RecentEntity } from '../../lib/recentEntities'
import { markRanges } from '../../lib/searchIndex'
import type { SearchPlace } from '../../lib/searchPlaces'
import { severityLook } from '../../lib/severityTraffic'
import { BugStateWord } from '../bug/BugState'
import { IconBolt, IconChat, IconSliders, IconTerminal, IconUser } from '../icons'
import { SeverityMark } from '../signal/SeverityMark'
import { StatusMark, type RunStatus } from '../signal/StatusMark'
import { BrandIcon } from '../ui/BrandIcon'
import { PageIcon, panelIcon, tabIcons } from '../ui/titleIcons'
import type { LiveBug, LiveFix } from './useLiveSearch'

const ROW = 'cmdk-item search-row'

/** The name with the words that matched marked. */
function Marked({ text, words }: { text: string; words: readonly string[] }) {
  return (
    <>
      {markRanges(text, words).map((part, i) =>
        // mushi-mushi-allowlist: a search-match <mark> is meant to read as a highlighter
        part.hit ? <mark key={i} className="search-hit">{part.text}</mark> : <span key={i}>{part.text}</span>,
      )}
    </>
  )
}

const RUN_ICONS = { theme: IconSliders, 'sign-out': IconUser, hotkeys: IconTerminal, 'explain-page': IconChat } as const

const SERVICES = ['slack', 'sentry', 'supabase', 'firecrawl', 'browserbase', 'cursor'] as const

function placeIcon(place: SearchPlace): ReactNode {
  if (place.run) {
    const Icon = RUN_ICONS[place.run]
    return <Icon size={16} />
  }
  // "Connect Slack" and the settings of a service wear its logo.
  const service = place.kind === 'page' ? undefined : SERVICES.find((s) => place.label.toLowerCase().includes(s))
  if (service) return <BrandIcon brand={service} size={16} decorative />
  if (place.kind === 'setting') return panelIcon(place.label) ?? <PageIcon pathname={place.page} />
  if (place.kind === 'tab') return tabIcons([place.label])?.[0] ?? <PageIcon pathname={place.page} />
  return place.page ? <PageIcon pathname={place.page} /> : <IconBolt size={16} />
}

export function PlaceRow({ place, words = [], onSelect }: { place: SearchPlace; words?: readonly string[]; onSelect: () => void }) {
  const trail = place.trail.join(' › ')
  return (
    <Command.Item value={place.id} onSelect={onSelect} className={ROW} data-to={place.path ?? place.id}>
      <span className="search-icon" aria-hidden="true">{placeIcon(place)}</span>
      <span className="search-words">
        <span className="shrink-0 font-medium text-fg"><Marked text={place.label} words={words} /></span>{' '}
        {place.description ? <span className="search-about" title={place.description}>{place.description}</span> : null}
      </span>{' '}
      {trail ? <span className="search-trail">{trail}</span> : null}
    </Command.Item>
  )
}

const RECENT: Readonly<Record<RecentEntity['kind'], { word: string; page: string }>> = {
  report: { word: 'Bug', page: '/reports' },
  fix: { word: 'Fix', page: '/fixes' },
  project: { word: 'App', page: '/projects' },
}

/** A bug, fix or app that was open before, with when. */
export function RecentRow({ entity, onSelect }: { entity: RecentEntity; onSelect: () => void }) {
  const { word, page } = RECENT[entity.kind]
  return (
    <Command.Item value={`recent:${entity.kind}:${entity.id}`} onSelect={onSelect} className={ROW} data-to={entity.url}>
      <span className="search-icon" aria-hidden="true"><PageIcon pathname={page} /></span>
      <span className="search-words"><span className="min-w-0 truncate font-medium text-fg">{entity.label}</span></span>{' '}
      <span className="search-trail">{word} · {consoleDate(entity.at, { time: true })}</span>
    </Command.Item>
  )
}

/** A bug's short title, else the start of what the reporter wrote. */
function bugTitle(bug: LiveBug): string {
  const summary = bug.summary?.trim()
  if (summary) return summary
  const said = bug.description?.trim() ?? ''
  return said.length > 120 ? `${said.slice(0, 117)}…` : said || 'Untitled report'
}

export function BugRow({ bug, words, onSelect }: { bug: LiveBug; words: readonly string[]; onSelect: () => void }) {
  return (
    <Command.Item value={`report:${bug.id}`} onSelect={onSelect} className={ROW} data-to={`/reports/${bug.id}`}>
      <span className="search-icon" title={severityLook(bug.severity).label}><SeverityMark severity={bug.severity} /></span>
      <span className="search-words">
        <span className="min-w-0 truncate font-medium text-fg"><Marked text={bugTitle(bug)} words={words} /></span>
      </span>{' '}
      <span className="search-facts">
        {bug.project_name ? <span className="min-w-0 truncate text-xs text-fg-secondary">{bug.project_name}</span> : null}{' '}
        <BugStateWord row={bug} className="text-xs!" />
      </span>
    </Command.Item>
  )
}

function fixState(fix: LiveFix): { mark: RunStatus; word: string } {
  if (fix.merged_at || fix.pr_state === 'merged') return { mark: 'passed', word: 'Merged' }
  if (fix.pr_state === 'open' || fix.pr_state === 'draft') return { mark: 'waiting', word: 'To review' }
  if (fix.pr_state === 'closed') return { mark: 'cancelled', word: 'Closed' }
  if (fix.status === 'failed') return { mark: 'failed', word: 'Failed' }
  if (fix.pr_number) return { mark: 'idle', word: 'Pull request' }
  return ['queued', 'pending', 'running', 'dispatched', 'in_progress'].includes(fix.status) ? { mark: 'running', word: 'Being written' } : { mark: 'idle', word: 'No pull request' }
}

export function FixRow({ fix, words, onSelect }: { fix: LiveFix; words: readonly string[]; onSelect: () => void }) {
  const { mark, word } = fixState(fix)
  return (
    <Command.Item value={`fix:${fix.id}`} onSelect={onSelect} className={ROW} data-to={`/fixes/${fix.id}`}>
      <span className="search-icon"><StatusMark status={mark} /></span>
      <span className="search-words">
        <span className="min-w-0 truncate font-medium text-fg"><Marked text={fix.summary?.trim() || (fix.pr_number ? `Fix in pull request ${fix.pr_number}` : 'Fix without a summary yet')} words={words} /></span>
      </span>{' '}
      <span className="search-facts text-xs text-fg-secondary">{fix.pr_number ? <span>#{fix.pr_number}</span> : null} <span className="font-medium">{word}</span></span>
    </Command.Item>
  )
}

/** One choice after a typed @ or /. */
export function TokenRow({ value, label, about, onSelect }: { value: string; label: string; about?: string; onSelect: () => void }) {
  return (
    <Command.Item value={value} onSelect={onSelect} className={ROW}>
      <span className="search-words search-token"><span className="shrink-0 font-medium text-fg">{label}</span>{' '}{about && <span className="search-about">{about}</span>}</span>
    </Command.Item>
  )
}

/** Asks the AI, which costs money: it runs only when somebody picks this row. */
export function AskRow({ question, onSelect }: { question: string; onSelect: () => void }) {
  return (
    <Command.Item value="ask-mushi" onSelect={onSelect} className={ROW} data-to="ask-mushi">
      <span className="search-icon" aria-hidden="true"><IconChat size={16} /></span>
      <span className="search-words">
        <span className="shrink-0 font-medium text-fg">Ask Mushi:</span>{' '}
        <span className="min-w-0 truncate text-fg">{question}</span>
      </span>{' '}
      <span className="search-trail">AI answer</span>
    </Command.Item>
  )
}
