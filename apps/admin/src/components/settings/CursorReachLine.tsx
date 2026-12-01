/**
 * FILE: apps/admin/src/components/settings/CursorReachLine.tsx
 * PURPOSE: On a Cursor key, which of your apps' repos its Cursor account can
 *          reach (owner, 2026-12-01). Cursor's key test passes for an account
 *          whose GitHub cannot see your repo, and every cloud fix then fails.
 *          One plain line, one button that fixes it (Cursor's own GitHub
 *          connection page), "Check again", and the other way to spend the
 *          credits: a worker, which pushes with its own GitHub access. Turn on
 *          stays available: a key that cannot reach a repo is skipped for that
 *          repo's fixes, never used for a fix that would fail.
 */

import { Link } from 'react-router-dom'
import type { CursorRepoReach } from './byokPool'

export const CURSOR_GITHUB_URL = 'https://cursor.com/dashboard?tab=integrations'
export const WORKERS_PATH = '/fixes?view=pipeline&tab=workers'

export interface ReachLine {
  tone: 'ok' | 'warn' | 'muted'
  text: string
  /** The one button: connect the Cursor account's GitHub. */
  connect: boolean
  /** Offer the worker path instead (the account reaches none of the repos). */
  worker: boolean
}

/** Pure: the line for a Cursor key's reach, or null when there is nothing to say. @internal Exported for tests. */
export function cursorReachLine(reach: CursorRepoReach | null | undefined): ReachLine | null {
  if (!reach) return null
  if (reach.error === 'rate_limited') return { tone: 'muted', text: 'Cursor asked Mushi to wait before listing repos again. Check again in a minute.', connect: false, worker: false }
  if (reach.error) return { tone: 'muted', text: "Cursor did not list this account's repos. Check again later.", connect: false, worker: false }
  const { reachable, unreachable } = reach
  if (unreachable.length === 0) return reachable.length ? { tone: 'ok', text: `Reaches ${reachable.length === 1 ? reachable[0] : `all ${reachable.length} of your repos`}.`, connect: false, worker: false } : null
  const more = unreachable.length > 1 ? ` and ${unreachable.length - 1} more` : ''
  return {
    tone: 'warn',
    text: `Can't reach ${unreachable[0]}${more}. Fixes for ${unreachable.length === 1 ? 'that repo' : 'those repos'} use another key.`,
    connect: true,
    worker: reachable.length === 0,
  }
}

export function CursorReachLine({ reach, onCheckAgain, checking }: { reach: CursorRepoReach | null | undefined; onCheckAgain: () => void; checking: boolean }) {
  const line = cursorReachLine(reach)
  if (!line) return null
  const tone = line.tone === 'warn' ? 'text-warn' : line.tone === 'ok' ? 'text-fg-secondary' : 'text-fg-muted'
  return (
    <div className="space-y-0.5 text-xs" data-testid="byok-cursor-reach">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={tone}>{line.text}</span>
        {line.connect ? (
          <a href={CURSOR_GITHUB_URL} target="_blank" rel="noreferrer" className="font-medium text-brand underline">
            Connect GitHub in Cursor
          </a>
        ) : null}
        <button type="button" className="text-fg-muted underline disabled:opacity-60" onClick={onCheckAgain} disabled={checking}>
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </p>
      {line.worker ? (
        <p className="text-fg-muted">
          Can't reach your repos through Cursor Cloud.{' '}
          <Link to={WORKERS_PATH} className="text-brand underline">
            Use these credits on your worker instead →
          </Link>
        </p>
      ) : null}
      {line.connect ? (
        <p className="text-2xs text-fg-faint">
          Old machines leave keys behind in Cursor.{' '}
          <a href={CURSOR_GITHUB_URL} target="_blank" rel="noreferrer" className="underline">
            Revoke keys for machines you no longer use
          </a>
          .
        </p>
      ) : null}
    </div>
  )
}
