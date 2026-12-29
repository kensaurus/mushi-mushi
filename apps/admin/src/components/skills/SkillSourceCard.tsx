/**
 * FILE: apps/admin/src/components/skills/SkillSourceCard.tsx
 * PURPOSE: One repo skills come from, on the Sources tab: this app's own, or one another app owns (issue #1399).
 *          What it holds stands in figures; what the last sync did stands under them.
 *
 * The server decides what a caller may see (skillSharedSource.ts): another team's source comes without its repo.
 */

import type { ReactNode } from 'react'
import { Card, RelativeTime } from '../ui'
import { BrandIcon } from '../ui/BrandIcon'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { StatusGlyph } from '../signal/StatusGlyph'
import { consoleDate } from '../../lib/format'
import { sharedSourceGithubUrl, sourceFigures, syncStatsLine, type SkillSyncStats } from '../../lib/skillSharedSource'

interface SkillSourceCardProps {
  /** Null for another team's source: its repo is not shown. */
  repo: { slug: string; ref: string; sha: string | null } | null
  skills: number
  families?: number
  chains?: number
  enabled: boolean
  version: string | null
  syncedAt: string | null
  syncStats: SkillSyncStats | null | undefined
  error: string | null
  addedBy?: string | null
  actions?: ReactNode
  /** The picture over the page already says how many skills there are: this is the only source. */
  counted?: boolean
  'data-testid'?: string
}

/** "Synced" says that a sync ran, not that the repo has nothing newer. */
function syncState({ error, enabled, syncedAt, failed }: { error: string | null; enabled: boolean; syncedAt: string | null; failed: number }): { status: RunStatus; label: string } {
  if (error) return { status: 'failed', label: 'Last sync failed' }
  if (!enabled) return { status: 'paused', label: 'Sync turned off' }
  if (!syncedAt) return { status: 'idle', label: 'Not synced yet' }
  if (failed > 0) return { status: 'waiting', label: `Synced, ${failed.toLocaleString('en-US')} skipped with an error` }
  return { status: 'passed', label: 'Synced' }
}

export function SkillSourceCard({ repo, skills, families, chains, enabled, version, syncedAt, syncStats, error, addedBy, actions, counted = false, 'data-testid': testId }: SkillSourceCardProps) {
  const url = repo ? sharedSourceGithubUrl({ repo_slug: repo.slug, ref: repo.ref, last_synced_sha: repo.sha }) : null
  const stats = syncStatsLine(syncStats)
  const facts: Array<readonly [string, ReactNode] | null> = [
    ['Last sync', syncedAt ? <><RelativeTime value={syncedAt} />, {consoleDate(syncedAt, { time: true })}</> : 'Not synced yet'],
    stats ? ['Result', stats.replace(/^Last sync: /, '')] : null,
    version || repo?.sha
      ? ['Version', <>{version ?? 'none given'}{repo?.sha ? <> · commit <code className="font-mono">{repo.sha.slice(0, 7)}</code></> : null}</>]
      : null,
    repo ? ['Branch', repo.ref] : null,
    addedBy ? ['Added by', addedBy] : null,
  ]
  return (
    <Card data-testid={testId}>
      <div className="mb-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="section-title flex min-w-0 items-center gap-2 break-all">
          {repo ? <BrandIcon brand="github" size={18} decorative /> : null}
          {url ? (
            <a href={url} target="_blank" rel="noopener noreferrer" className="underline decoration-1 underline-offset-4 hover:decoration-2" title={`Open ${repo?.slug} on GitHub`}>
              {repo?.slug}
            </a>
          ) : (repo?.slug ?? 'Shared skill catalog')}
        </h2>
        <StatusPill {...syncState({ error, enabled, syncedAt, failed: syncStats?.failed ?? 0 })} />
        {actions ? <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1 phone:ml-0" data-testid="skill-source-actions">{actions}</div> : null}
      </div>
      {error ? (
        <p className="mb-3 flex items-start gap-1.5 text-sm text-danger-foreground"><StatusGlyph tone="danger" className="mt-1" />{error}</p>
      ) : null}
      {counted ? null : (
        <ul className="figure-row">
          {sourceFigures({ skills, families, chains }).map(([n, word]) => (
            <li key={word}><span className="ground-figure">{n}</span> {word}</li>
          ))}
        </ul>
      )}
      <dl className="fact-strip">
        {facts.filter((f): f is readonly [string, ReactNode] => f !== null).map(([name, value]) => (
          <div key={name}><dt>{name}</dt><dd>{value}</dd></div>
        ))}
      </dl>
    </Card>
  )
}
