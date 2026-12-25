/**
 * FILE: apps/admin/src/components/WhatsNew.tsx
 * PURPOSE: "What's new" popover sourced from /changelog.json. Shows an
 *          unread dot when the newest entry is younger than the
 *          `lastSeenAt` timestamp in localStorage, and clears it on open.
 *
 *          Pattern choice: JSON file shipped with the admin bundle, not
 *          a database table. Changelog content is a release concern and
 *          lives in code so the person writing the release note (usually
 *          whoever merged the PR) gets to craft the copy in the same
 *          diff as the feature. Zero migrations, zero runtime cost.
 */

import { useCallback, useEffect, useState } from 'react'
import { Modal } from './Modal'
import { Badge } from './ui'
import { CHIP_TONE } from '../lib/chipTone'

interface ChangelogHighlight {
  tone: 'feature' | 'fix' | 'breaking' | 'note'
  text: string
}

/**
 * An upgrade note (scripts/check-behaviour-change-note.mjs): required when a
 * release changes what Mushi does to your apps, repos or sites.
 */
interface ChangelogUpgrade {
  change: string
  /** safer = a safer default for everyone; opt-in = off until you turn it on; unchanged = existing apps keep today's behaviour; applies = apps that use the feature already get the change too. */
  default: 'safer' | 'opt-in' | 'unchanged' | 'applies'
  turnOff: string
}

interface ChangelogEntry {
  id: string
  date: string
  title: string
  summary?: string
  highlights?: ChangelogHighlight[]
  upgrade?: ChangelogUpgrade
}

/** The upgrade note's default, in plain words. */
const UPGRADE_DEFAULT_LABEL: Record<ChangelogUpgrade['default'], string> = {
  safer: 'Safer by default',
  'opt-in': 'Off until you turn it on',
  unchanged: "Your apps keep today's behaviour",
  applies: 'Also changes apps that use it already',
}

interface ChangelogFile {
  entries: ChangelogEntry[]
}

const STORAGE_KEY = 'mushi:whats-new:last-seen:v1'

function readLastSeen(): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function writeLastSeen(date: string) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, date)
  } catch {
    // ignore
  }
}

const TONE_BADGE: Record<ChangelogHighlight['tone'], string> = {
  feature:  CHIP_TONE.brand,
  fix:      CHIP_TONE.ok,
  breaking: CHIP_TONE.danger,
  note:     CHIP_TONE.neutral,
}

const TONE_LABEL: Record<ChangelogHighlight['tone'], string> = {
  feature: 'New',
  fix: 'Fix',
  breaking: 'Breaking',
  note: 'Note',
}

/** @internal Exported for unit tests. Unread entries for a feed sorted newest first. */
export function unreadOf(entries: ReadonlyArray<{ date: string }>, lastSeen: string | null): { hasUnread: boolean; unreadCount: number } {
  const newest = entries[0]?.date ?? null
  const hasUnread = Boolean(newest && (!lastSeen || newest > lastSeen))
  return { hasUnread, unreadCount: hasUnread ? entries.filter((e) => !lastSeen || e.date > lastSeen).length : 0 }
}

/**
 * @internal Exported for unit tests. The last-seen date to keep once the feed has loaded. One
 * later than the newest entry was stored while the feed carried future dates (fixed 2026-12-06);
 * it is brought back to the newest entry, or the next releases would never show as unread.
 */
export function settledLastSeen(lastSeen: string | null, newest: string | null): string | null {
  return lastSeen && newest && lastSeen > newest ? newest : lastSeen
}

/** `accountSince`: when the account was made; what came out before then is not news to it. */
export function useWhatsNew(accountSince?: string) {
  const [entries, setEntries] = useState<ChangelogEntry[]>([])
  const [lastSeen, setLastSeen] = useState<string | null>(() => readLastSeen())
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    // Resolve against Vite's BASE_URL so the demo, hosted under a
    // sub-path (e.g. https://kensaur.us/mushi-mushi/admin/), still finds the
    // file. A bare leading-slash path would 404 there because it would
    // resolve to https://kensaur.us/changelog.json instead of
    // https://kensaur.us/mushi-mushi/admin/changelog.json.
    const base = (import.meta.env.BASE_URL ?? '/').replace(/\/+$/, '')
    // Cache-bust with a short TTL query so a freshly-deployed bundle is
    // still fetched even if the browser aggressively caches static JSON.
    fetch(`${base}/changelog.json?ts=${Math.floor(Date.now() / 60000)}`, { cache: 'force-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: ChangelogFile | null) => {
        if (cancelled || !j || !Array.isArray(j.entries)) return
        // Sort newest-first defensively so "unread" detection and
        // the modal order stay correct even if the JSON file is
        // appended to in publish order instead of prepended.
        const sorted = [...j.entries].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
        setEntries(sorted)
        const newest = sorted[0]?.date ?? null
        const stored = readLastSeen()
        const settled = settledLastSeen(stored, newest)
        if (settled && settled !== stored) {
          writeLastSeen(settled)
          setLastSeen(settled)
        }
      })
      .catch(() => {
        // Changelog is purely informational — a failed fetch shouldn't
        // break the app shell. Dot just won't show.
      })
    return () => { cancelled = true }
  }, [])

  const newest = entries[0]?.date ?? null
  // Entries newer than the last one seen: the version popover says "What's new · 3 unread".
  const { hasUnread, unreadCount } = unreadOf(entries, lastSeen ?? accountSince?.slice(0, 10) ?? null)

  const openPanel = useCallback(() => {
    setOpen(true)
    if (newest) {
      writeLastSeen(newest)
      setLastSeen(newest)
    }
  }, [newest])

  const closePanel = useCallback(() => setOpen(false), [])

  return { entries, hasUnread, unreadCount, open, openPanel, closePanel, newest }
}

export function WhatsNewModal({
  open,
  onClose,
  entries,
}: {
  open: boolean
  onClose: () => void
  entries: ChangelogEntry[]
}) {
  return (
    <Modal open={open} onClose={onClose} title="What's new" size="lg">
      {entries.length === 0 ? (
        <p className="text-xs text-fg-muted">No release notes yet.</p>
      ) : (
        <div className="divide-y divide-rule-subtle">
          {entries.map((entry) => (
            <section key={entry.id} className="space-y-2 py-4 first:pt-0">
              <div className="flex items-baseline gap-2">
                <h3 className="text-sm font-semibold text-fg">{entry.title}</h3>
                <span className="shrink-0 text-xs text-fg-muted tabular-nums">{entry.date}</span>
              </div>
              {entry.summary && (
                <p className="text-sm text-fg-secondary">{entry.summary}</p>
              )}
              {entry.upgrade && (
                <dl className="space-y-1 text-sm" data-testid="whats-new-upgrade">
                  <div>
                    <dt className="inline font-medium text-fg">What changes for you: </dt>
                    <dd className="inline text-fg-secondary">
                      {entry.upgrade.change} ({UPGRADE_DEFAULT_LABEL[entry.upgrade.default] ?? entry.upgrade.default})
                    </dd>
                  </div>
                  <div>
                    <dt className="inline font-medium text-fg">How to turn it off: </dt>
                    <dd className="inline text-fg-secondary">{entry.upgrade.turnOff}</dd>
                  </div>
                </dl>
              )}
              {entry.highlights && entry.highlights.length > 0 && (
                <ul className="space-y-1.5">
                  {entry.highlights.map((h, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <Badge className={`${TONE_BADGE[h.tone]} shrink-0 text-2xs`}>
                        {TONE_LABEL[h.tone]}
                      </Badge>
                      <span className="text-sm text-fg-secondary">{h.text}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}
    </Modal>
  )
}
