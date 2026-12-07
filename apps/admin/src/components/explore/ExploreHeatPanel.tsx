/**
 * Map → Heat on /explore: where the bugs are (2026-12-02, B5). A treemap of
 * one folder at a time: area = lines of code, colour = open bug reports that
 * point inside it (stack frames and fix files), on the shared red badness
 * ramp. Click a folder to open it; click a file to list its reports.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../../lib/supabase'
import {
  heatTiles,
  hottestFiles,
  reportsForFile,
  squarify,
  type CodebaseHeatResponse,
  type HeatTile,
} from '../../lib/codebaseHeat'
import { badnessClass } from '../signal/scale'
import { EmptySectionMessage, ErrorAlert } from '../ui'
import { githubFileUrl } from './exploreGithub'

interface Props {
  projectId: string
  repoUrl?: string | null
}

/** Below this a tile shows colour only; the name is in its tooltip. */
const LABEL_MIN_W = 56
const LABEL_MIN_H = 22

function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`
}

function tileTitle(t: HeatTile): string {
  const bits = [
    t.kind === 'more' ? t.name : t.path,
    plural(t.lines, 'line'),
    t.kind === 'file' ? null : plural(t.files, 'file'),
    plural(t.reports, 'open report'),
    t.fixes > 0 ? `${plural(t.fixes, 'fix', 'fixes')} changed it` : null,
    t.findings > 0 ? plural(t.findings, 'finding') : null,
  ]
  return bits.filter(Boolean).join(' · ')
}

/** The treemap box's pixel size, so tiles stay square-ish at 390 px and at 1280. */
function useBoxSize(ref: RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState({ w: 960, h: 560 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) setSize({ w: r.width, h: r.height })
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return size
}

export function ExploreHeatPanel({ projectId, repoUrl = null }: Props) {
  const [heat, setHeat] = useState<CodebaseHeatResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [prefix, setPrefix] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const size = useBoxSize(boxRef)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void apiFetch<CodebaseHeatResponse>(`/v1/admin/projects/${projectId}/codebase/heat`, { cache: 'no-store', ...(reloadKey > 0 ? { userRetry: true } : {}) }).then((res) => {
      if (cancelled) return
      setLoading(false)
      if (res.ok && res.data) setHeat(res.data)
      else setError(res.error?.message ?? 'Could not load where the bugs are')
    })
    return () => {
      cancelled = true
    }
  }, [projectId, reloadKey])

  const view = useMemo(() => (heat ? heatTiles(heat, prefix) : null), [heat, prefix])
  const rects = useMemo(
    () => (view ? squarify(view.tiles.map((t) => t.lines), size.w, size.h) : []),
    [view, size.w, size.h],
  )
  const top = useMemo(() => Math.max(1, ...(view?.tiles.map((t) => t.reports) ?? [0])), [view])
  const hot = useMemo(() => (heat && view ? hottestFiles(heat, view.prefix) : []), [heat, view])
  const fileReports = useMemo(() => (heat && selected ? reportsForFile(heat, selected) : []), [heat, selected])

  if (error) {
    return (
      <ErrorAlert
        title="Could not load the heat map"
        message={error}
        onRetry={() => setReloadKey((k) => k + 1)}
      />
    )
  }
  if (!loading && heat && heat.paths.length === 0) {
    return (
      <EmptySectionMessage
        text="Nothing indexed yet"
        hint="The heat map sizes every indexed file by its lines. Index the repo from the Index tab first."
      />
    )
  }

  const shown = view?.prefix ?? ''
  const crumbs = shown ? shown.split('/') : []
  const placed = heat?.report_list.length ?? 0

  return (
    <div className="space-y-1.5" data-testid="explore-heat">
      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-fg-secondary">
        <nav className="flex min-w-0 flex-wrap items-center gap-1" aria-label="Folder">
          <button
            type="button"
            className={crumbs.length ? 'text-fg-muted underline hover:text-fg' : 'font-semibold text-fg'}
            onClick={() => {
              setPrefix('')
              setSelected(null)
            }}
          >
            All files
          </button>
          {crumbs.map((seg, i) => {
            const path = crumbs.slice(0, i + 1).join('/')
            const last = i === crumbs.length - 1
            return (
              <span key={path} className="flex items-center gap-1">
                <span className="text-fg-faint" aria-hidden="true">/</span>
                {last ? (
                  <span className="font-mono font-semibold text-fg">{seg}</span>
                ) : (
                  <button
                    type="button"
                    className="font-mono text-fg-muted underline hover:text-fg"
                    onClick={() => {
                      setPrefix(path)
                      setSelected(null)
                    }}
                  >
                    {seg}
                  </button>
                )}
              </span>
            )
          })}
        </nav>
        {heat && (
          <span className="text-fg-faint tabular-nums">
            · {plural(placed, 'open report')} on files
            {heat.unplaced_reports > 0 ? `, ${heat.unplaced_reports} not on any file` : ''} · area = lines
            {heat.partial ? ' · some files missing until the next Analyze' : ''}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1 text-fg-faint" aria-hidden="true">
          0
          <span className="ci-cell-0 inline-block h-2.5 w-3 rounded-xs" />
          {[1, 2, 3, 4, 5].map((s) => (
            <span key={s} className={`ci-fail-${s} inline-block h-2.5 w-3 rounded-xs`} />
          ))}
          {top}
        </span>
      </div>

      <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div
          ref={boxRef}
          className="relative h-[420px] w-full overflow-hidden rounded-md border border-edge-subtle bg-surface sm:h-[560px]"
          data-testid="explore-heat-map"
        >
          {loading && !heat && <p className="p-3 text-2xs text-fg-faint">Loading where the bugs are…</p>}
          {view?.tiles.map((t, i) => {
            const r = rects[i]
            if (!r || r.w < 1 || r.h < 1) return null
            const style = { left: r.x, top: r.y, width: r.w, height: r.h }
            const tone = badnessClass(t.reports, top)
            const label = r.w >= LABEL_MIN_W && r.h >= LABEL_MIN_H
            const body = label ? (
              <span className="block truncate px-1 py-0.5 text-left text-3xs leading-tight">
                <span className={t.kind === 'folder' ? 'font-semibold' : ''}>
                  {t.name}
                  {t.kind === 'folder' ? '/' : ''}
                </span>
                {t.reports > 0 && <span className="ml-1 tabular-nums">{t.reports}</span>}
              </span>
            ) : null
            const cls = `absolute overflow-hidden border border-surface ${tone}`
            if (t.kind === 'more') {
              return (
                <div key={t.key} className={`${cls} opacity-80`} style={style} title={tileTitle(t)}>
                  {body}
                </div>
              )
            }
            return (
              <button
                key={t.key}
                type="button"
                className={`${cls} hover:outline hover:outline-2 hover:-outline-offset-2 hover:outline-brand focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand ${
                  selected === t.path ? 'outline outline-2 -outline-offset-2 outline-brand' : ''
                }`}
                style={style}
                title={tileTitle(t)}
                aria-label={tileTitle(t)}
                data-testid={`heat-tile-${t.kind}`}
                onClick={() => {
                  if (t.kind === 'folder') {
                    setPrefix(t.path)
                    setSelected(null)
                  } else {
                    setSelected(selected === t.path ? null : t.path)
                  }
                }}
              >
                {body}
              </button>
            )
          })}
        </div>

        <aside className="min-w-0 space-y-2 text-2xs" aria-label="Hottest files">
          {selected ? (
            <section className="space-y-1" data-testid="explore-heat-file">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono font-semibold text-fg" title={selected}>
                  {selected}
                </span>
                <button type="button" className="text-fg-muted underline hover:text-fg" onClick={() => setSelected(null)}>
                  Close
                </button>
              </div>
              {githubFileUrl(repoUrl, selected) && (
                <a className="text-fg-muted underline hover:text-fg" href={githubFileUrl(repoUrl, selected)!} target="_blank" rel="noreferrer">
                  Open on GitHub
                </a>
              )}
              {fileReports.length === 0 ? (
                <p className="text-fg-faint">No open bug reports point at this file.</p>
              ) : (
                <ul className="divide-y divide-edge-subtle border-y border-edge-subtle">
                  {fileReports.map((r) => (
                    <li key={r.id} className="py-1">
                      <Link to={`/reports/${r.id}`} className="block truncate text-fg hover:underline" title={r.summary ?? r.id}>
                        {r.summary || 'Untitled report'}
                      </Link>
                      <span className="text-fg-faint">{[r.severity, r.status].filter(Boolean).join(' · ')}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : (
            <section className="space-y-1">
              <h3 className="font-semibold text-fg-secondary">Hottest files here</h3>
              {hot.length === 0 ? (
                <p className="text-fg-faint">
                  {heat ? 'No open reports, fixes or findings point at a file in this folder.' : '…'}
                </p>
              ) : (
                <ol className="divide-y divide-edge-subtle border-y border-edge-subtle" data-testid="explore-heat-hot">
                  {hot.map((f) => (
                    <li key={f.path}>
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 py-1 text-left hover:bg-surface-raised"
                        onClick={() => setSelected(f.path)}
                        title={f.path}
                      >
                        <span className="min-w-0 flex-1 truncate font-mono text-fg">{f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
                        <span className="shrink-0 tabular-nums text-fg-faint">
                          {f.reports > 0 && <span className="text-danger">{plural(f.reports, 'bug')}</span>}
                          {f.fixes > 0 && <span className="ml-1">{plural(f.fixes, 'fix', 'fixes')}</span>}
                          {f.findings > 0 && <span className="ml-1">{plural(f.findings, 'finding')}</span>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              {heat && (
                <p className="text-fg-faint">
                  Fixes and findings from the last {heat.window_days} days.
                </p>
              )}
            </section>
          )}
        </aside>
      </div>
    </div>
  )
}
