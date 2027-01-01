/**
 * FILE: apps/admin/src/components/fullstack-audit/DatabaseHealthPane.tsx
 * PURPOSE: The app's Supabase project in hand (Full-stack audit): a grade, its size against the compute
 *          tier, cache hit, connections, what to do, the advisors' top issues with Supabase's fix links,
 *          and where time and space go (2026-10-31). Read live through the app's scoped read-only token
 *          (GET /v1/admin/projects/:id/db-advisors, _shared/db-health.ts; the page reads it). A project
 *          several apps share says so, so one project's health is not read as one app's.
 */

import type { ReactNode } from 'react'
import { LINK_ACCENT } from '../../lib/chipTone'
import { consoleDate, pluralizeWithCount } from '../../lib/format'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT, type StatusWordState } from '../../lib/statusWords'
import { StatusPill } from '../signal/StatusMark'
import { PanePart } from '../split/PanePart'
import { Btn, RelativeTime } from '../ui'
import { Details } from '../ui/Details'

type Grade = 'good' | 'watch' | 'act'

interface DbIssue {
  name: string
  title: string
  level: 'ERROR' | 'WARN' | 'INFO'
  category: 'security' | 'performance' | 'other'
  count: number
  remediation: string | null
}

export interface DbHealthPayload {
  projectRef: string | null
  /** Set instead of health when the app is not linked yet. */
  reason?: 'no_supabase_pat' | 'no_project_ref'
  /** The other apps on the same Supabase project. Null: that could not be read. */
  sharedWith?: string[] | null
  /** Why size, cache and connections are missing, when the stats read failed. */
  statsError?: string | null
  health?: {
    grade: Grade
    tier: { name: string; memoryGb: number; recommendedMaxGb: number; monthlyUsd: number } | null
    sizeMb: number | null
    sizePctOfRecommended: number | null
    cacheHitPct: number | null
    connections: number | null
    maxConnections: number | null
    statsReset: string | null
    counts: { error: number; warn: number; info: number }
    top: DbIssue[]
    advice: string[]
    /** Where time and space go; null when neither read worked. */
    hotspots?: {
      slow: Array<{ label?: string; query: string; calls: number; meanMs: number; pct: number }> | null
      slowSince: string | null
      tables: Array<{ name: string; bytes: number; rows: number; dead: number }>
      unusedIndexes: Array<{ name: string; table: string; bytes: number }>
    } | null
  }
}

type Hotspots = NonNullable<NonNullable<DbHealthPayload['health']>['hotspots']>

function bytes(n: number): string {
  return size(Math.round(n / 1_048_576))
}

const GRADE: Record<Grade, StatusWordState> = { good: 'ok', watch: 'needs_you', act: 'blocks' }

const LEVEL: Record<DbIssue['level'], { mark: 'failed' | 'waiting' | 'idle'; word: string }> = {
  ERROR: { mark: 'failed', word: 'Error' },
  WARN: { mark: 'waiting', word: 'Warning' },
  INFO: { mark: 'idle', word: 'Suggestion' },
}

function size(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`
}

/**
 * "2.1 GB of 10 GB (Micro, about $10/mo)"
 *
 * @internal Exported for tests only.
 */
export function sizeLine(h: NonNullable<DbHealthPayload['health']>): string | null {
  if (h.sizeMb == null) return null
  if (!h.tier) return size(h.sizeMb)
  return `${size(h.sizeMb)} of ${h.tier.recommendedMaxGb} GB recommended (${h.tier.name}, ${h.tier.memoryGb} GB memory, about $${h.tier.monthlyUsd}/mo)`
}

/** "1 error, 12 warnings, 9 suggestions"; empty when the advisors found nothing. */
function advisorWords(c: NonNullable<DbHealthPayload['health']>['counts']): string {
  return [c.error ? pluralizeWithCount(c.error, 'error') : null, c.warn ? pluralizeWithCount(c.warn, 'warning') : null, c.info ? pluralizeWithCount(c.info, 'suggestion') : null].filter(Boolean).join(', ')
}

/** The database in the list: its state, and the one thing to know. */
export function databaseState(payload: DbHealthPayload | null): { state: StatusWordState; words: string } {
  if (!payload?.health) return { state: 'not_checked', words: payload?.reason === 'no_project_ref' ? 'No Supabase project is linked' : 'No Supabase token is saved' }
  const found = advisorWords(payload.health.counts) || 'The Supabase advisors found nothing'
  const others = payload.sharedWith?.length ?? 0
  return { state: GRADE[payload.health.grade], words: others > 0 ? `${found}. Shared with ${pluralizeWithCount(others, 'other app')}` : found }
}

/** "B and C use this database too …"; null when no other app does. */
function sharedLine(sharedWith: string[] | null | undefined): string | null {
  if (sharedWith === null) return 'Mushi Mushi could not read whether other apps use this database too.'
  if (!sharedWith?.length) return null
  const names = [sharedWith.slice(0, -1).join(', '), sharedWith[sharedWith.length - 1]].filter(Boolean).join(' and ')
  return `${names} ${sharedWith.length === 1 ? 'uses' : 'use'} this database too, with these same numbers.`
}

function Facts({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl
      // mushi-mushi-allowlist: label column / value column, so the values start at one x
      className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 text-sm" aria-label="Database facts">
      {rows.map(([k, v]) => [<dt key={k} className="text-fg-secondary">{k}</dt>, <dd key={`${k}:v`} className="text-fg tabular-nums wrap-anywhere">{v}</dd>])}
    </dl>
  )
}

export function DatabaseHealthPane({ payload, readAt }: { payload: DbHealthPayload | null; readAt: string | null }) {
  const h = payload?.health
  const state = databaseState(payload).state
  const unlinked = payload?.reason === 'no_project_ref'
  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="database-health">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={STATUS_WORD_MARK[state]} label={STATUS_WORD_TEXT[state]} />
          {h && readAt ? <span>Read from Supabase <RelativeTime value={readAt} /></span> : null}
        </p>
        <h3 className="ground-word text-xl leading-7 text-fg">Database health</h3>
        {h ? null : (
          <p className="max-w-reading text-sm text-fg">
            {unlinked ? 'Link this app to its Supabase project to see its health.' : 'Add a scoped, read-only Supabase token to see its health.'}
          </p>
        )}
      </header>
      {h ? (
        <HealthBody payload={payload} h={h} />
      ) : (
        <div>
          {unlinked ? (
            <Btn kind="open" size="sm" variant="primary" to="/settings?tab=general" title="Settings → General → Supabase project">Link the project</Btn>
          ) : (
            <Btn kind="open" size="sm" variant="primary" to="/settings?tab=byok" title="Settings → AI keys → Supabase">Add the token</Btn>
          )}
        </div>
      )}
    </article>
  )
}

function HealthBody({ payload, h }: { payload: DbHealthPayload; h: NonNullable<DbHealthPayload['health']> }) {
  const facts: Array<[string, ReactNode]> = [['Project', <code key="ref">{payload.projectRef ?? 'unknown'}</code>]]
  const shared = sharedLine(payload.sharedWith)
  const sizeWords = sizeLine(h)
  if (sizeWords) facts.push(['Size', sizeWords])
  if (h.cacheHitPct != null) facts.push(['Read from memory', `${h.cacheHitPct}% of reads`])
  if (h.connections != null && h.maxConnections != null) facts.push(['Connections', `${h.connections} of ${h.maxConnections} in use`])
  if (h.statsReset) facts.push(['Last restart', `${consoleDate(h.statsReset)}; reads are counted from then`])
  return (
    <>
      {shared ? <p className="max-w-reading text-sm text-fg" data-testid="database-shared">{shared}</p> : null}
      <Facts rows={facts} />
      {payload.statsError ? (
        <p className="max-w-reading text-sm text-fg-secondary">Size, cache and connections could not be read this time ({payload.statsError}). The advisors below are current.</p>
      ) : null}
      {h.advice.length > 0 ? (
        <PanePart title="What to do">
          <ul className="flex flex-col gap-2 text-sm">
            {h.advice.map((a) => {
              // "What is wrong: what to do about it" reads as two lines.
              const cut = a.split(/\s+/).length > 15 ? a.indexOf(': ') : -1
              return (
                <li key={a} className="max-w-reading text-fg">
                  {cut > 0 ? <><span className="block font-medium">{a.slice(0, cut)}</span><span className="block text-fg-secondary">{a.charAt(cut + 2).toUpperCase() + a.slice(cut + 3)}</span></> : a}
                </li>
              )
            })}
          </ul>
        </PanePart>
      ) : null}
      {h.top.length > 0 ? (
        <PanePart title="From the Supabase advisors">
          <p className="text-sm text-fg-secondary">{advisorWords(h.counts)}. The top ones:</p>
          <ul className="flex flex-col" aria-label="Top database issues">
            {h.top.map((i) => (
              <li key={i.name} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-rule-subtle py-2 text-sm last:border-b-0">
                <StatusPill status={LEVEL[i.level].mark} label={LEVEL[i.level].word} />
                <span className="min-w-0 flex-1 basis-52 text-fg">
                  {i.title} <span className="tabular-nums text-fg-secondary">({i.count}, {i.category})</span>
                </span>
                {i.remediation ? <a href={i.remediation} target="_blank" rel="noopener noreferrer" className={LINK_ACCENT}>How to fix ↗</a> : null}
              </li>
            ))}
          </ul>
        </PanePart>
      ) : null}
      {h.hotspots ? <HotspotLists hotspots={h.hotspots} /> : null}
    </>
  )
}

/**
 * Where the database spends its time and space, folded so the grade and the
 * advice stay the first read. Each list says why it is empty instead of
 * vanishing, so "nothing here" and "could not read" never look alike.
 */
function HotspotLists({ hotspots }: { hotspots: Hotspots }) {
  const unusedTotal = hotspots.unusedIndexes.reduce((n, i) => n + i.bytes, 0)
  const row = 'flex flex-col gap-0.5 border-b border-rule-subtle py-2 last:border-b-0'
  const small = 'tabular-nums text-fg-secondary'
  return (
    <PanePart title="Where time and space go">
      <div className="flex flex-col gap-2" data-testid="database-hotspots">
        <Details summary={`Busiest queries${hotspots.slowSince ? `, since ${consoleDate(hotspots.slowSince, { time: true })}` : ''}`}>
          {hotspots.slow == null ? (
            <p className={small}>Query timings could not be read (pg_stat_statements is off or not readable with this token).</p>
          ) : hotspots.slow.length === 0 ? (
            <p className={small}>No app queries counted yet; the counters start again after a restart.</p>
          ) : (
            <ul aria-label="Busiest queries">
              {hotspots.slow.map((q, i) => (
                <li key={`${i}-${q.query}`} className={row}>
                  <code className="line-clamp-2 text-fg wrap-anywhere" title={q.query}>{q.label ?? q.query}</code>
                  <span className={small}>{q.pct}% of time, {q.meanMs} ms on average, {q.calls.toLocaleString()} calls</span>
                </li>
              ))}
            </ul>
          )}
        </Details>
        <Details summary="Biggest tables">
          <ul aria-label="Biggest tables">
            {hotspots.tables.map((t) => (
              <li key={t.name} className={row}>
                <code className="text-fg wrap-anywhere">{t.name}</code>
                <span className={small}>{bytes(t.bytes)}, about {t.rows.toLocaleString()} rows{t.dead >= 10_000 ? `, ${t.dead.toLocaleString()} dead rows` : ''}</span>
              </li>
            ))}
          </ul>
        </Details>
        <Details summary={`Unused indexes${hotspots.unusedIndexes.length > 0 ? ` (${hotspots.unusedIndexes.length}, ${bytes(unusedTotal)})` : ''}`}>
          {hotspots.unusedIndexes.length === 0 ? (
            <p className={small}>Every index over 8 MB has been read at least once.</p>
          ) : (
            <ul aria-label="Unused indexes">
              {hotspots.unusedIndexes.map((i) => (
                <li key={i.name} className={row}>
                  <code className="text-fg wrap-anywhere">{i.name}</code>
                  <span className={small}>on {i.table}, {bytes(i.bytes)}</span>
                </li>
              ))}
            </ul>
          )}
        </Details>
      </div>
    </PanePart>
  )
}
