/**
 * Map → Bugs on /explore: where the bugs are (2026-12-02, B5). A treemap:
 * area = lines of code, colour = open bug reports that point inside
 * (stack frames and fix files), on the shared red badness ramp. A folder
 * with room shows what is in it, so a repo whose code all sits in `src/`
 * is not one red box (2026-12-25). Above it one line says which folder has
 * the most, and opens it. Click a file to list its reports.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../../lib/supabase'
import {
  MAX_HEAT_TILES,
  heatTiles,
  hottestFiles,
  hottestFolder,
  reportsForFile,
  squarify,
  type CodebaseHeatResponse,
  type HeatTile,
} from '../../lib/codebaseHeat'
import { badnessClass } from '../signal/scale'
import { Btn, EmptySectionMessage, ErrorAlert } from '../ui'
import { githubFileUrl } from './exploreGithub'

interface Props {
  projectId: string
  repoUrl?: string | null
}

/** Below this a tile shows colour only; the name is in its tooltip. */
const LABEL_MIN_W = 56
const LABEL_MIN_H = 22
/** A folder at least this big shows its own files and folders under a line with its name. */
const NEST_MIN_W = 120
const NEST_MIN_H = 88
const NEST_HEAD = 24
/** One inner tile per this many square pixels, so a small folder is not cut into slivers. */
const NEST_TILE_AREA = 2400
const nestTiles = (w: number, h: number) => Math.min(MAX_HEAT_TILES, Math.max(8, Math.floor((w * h) / NEST_TILE_AREA)))

interface Placed { tile: HeatTile; x: number; y: number; w: number; h: number; inner: Placed[] | null }

/** The tiles in their boxes, a big folder with its content drawn inside. */
function place(heat: CodebaseHeatResponse, prefix: string, w: number, h: number): Placed[] {
  const lay = (tiles: HeatTile[], x0: number, y0: number, bw: number, bh: number): Placed[] =>
    squarify(tiles.map((t) => t.lines), bw, bh).flatMap((r, i) => (r.w < 1 || r.h < 1 ? [] : [{ tile: tiles[i]!, x: x0 + r.x, y: y0 + r.y, w: r.w, h: r.h, inner: null }]))
  return lay(heatTiles(heat, prefix).tiles, 0, 0, w, h).map((p) =>
    p.tile.kind === 'folder' && p.w >= NEST_MIN_W && p.h >= NEST_MIN_H
      ? { ...p, inner: lay(heatTiles(heat, p.tile.path, nestTiles(p.w, p.h)).tiles, p.x, p.y + NEST_HEAD, p.w, p.h - NEST_HEAD) }
      : p,
  )
}

function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`
}

const TILE_FOCUS = 'hover:outline hover:outline-2 hover:-outline-offset-2 hover:outline-brand focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand'

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1) || 'the top folder'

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
  const boxes = useMemo(() => (heat ? place(heat, prefix, size.w, size.h) : []), [heat, prefix, size.w, size.h])
  const drawn = useMemo(() => boxes.flatMap((b) => b.inner ?? [b]), [boxes])
  // One scale for every coloured box; the folded small files are many places at once, so they stay uncoloured.
  const top = useMemo(() => Math.max(1, ...drawn.map((b) => (b.tile.kind === 'more' ? 0 : b.tile.reports))), [drawn])
  const worst = useMemo(() => (heat && view ? hottestFolder(heat, view.prefix) : null), [heat, view])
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
  const open = (t: HeatTile) => {
    if (t.kind === 'folder') {
      setPrefix(t.path)
      setSelected(null)
    } else setSelected(selected === t.path ? null : t.path)
  }
  const hotFile = hot[0]?.reports ? hot[0] : null
  // The folder with the most bugs, then inside it the file with the most, then that file's bugs in the list.
  const lead = !worst || selected ? null : worst.path !== shown
    ? { words: <><b>{worst.path || 'The top folder'}</b> has the most open bugs, {worst.reports} of {worst.of}.</>, action: `Open ${nameOf(worst.path)}`, go: () => { setPrefix(worst.path); setSelected(null) } }
    : hotFile ? { words: <><b>{nameOf(hotFile.path)}</b> has the most open bugs here, {hotFile.reports} of {worst.of}.</>, action: 'Show its bugs', go: () => setSelected(hotFile.path) } : null

  const tile = (p: Placed) => {
    const t = p.tile
    const style = { left: p.x, top: p.y, width: p.w, height: p.h }
    const body = p.w >= LABEL_MIN_W && p.h >= LABEL_MIN_H ? (
      <span className="block truncate px-1.5 py-1 text-left text-xs leading-tight">
        <span className={t.kind === 'folder' ? 'font-semibold' : ''}>{t.name}{t.kind === 'folder' ? '/' : ''}</span>
        {t.reports > 0 && <span className="ml-1 font-semibold tabular-nums">{t.reports}</span>}
      </span>
    ) : null
    const cls = `absolute overflow-hidden border border-surface ${t.kind === 'more' ? 'ci-nodata' : badnessClass(t.reports, top)}`
    if (t.kind === 'more') return <div key={t.key} className={cls} style={style} title={tileTitle(t)}>{body}</div>
    return (
      <button key={t.key} type="button" className={`${cls} ${TILE_FOCUS} ${selected === t.path ? 'outline outline-2 -outline-offset-2 outline-brand' : ''}`} style={style} title={tileTitle(t)} aria-label={tileTitle(t)} data-testid={`heat-tile-${t.kind}`} onClick={() => open(t)}>
        {body}
      </button>
    )
  }

  return (
    <div className="space-y-2" data-testid="explore-heat">
      {heat ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2" data-testid="explore-heat-lead">
          <p className="ground-word min-w-0 text-fg wrap-anywhere">
            {selected ? <><b>{nameOf(selected)}</b> has {plural(fileReports.length, 'open bug')}.</> : lead?.words ?? 'No open bug points at a file here.'}
          </p>
          {lead ? <Btn kind="open" variant="primary" onClick={lead.go}>{lead.action}</Btn> : null}
        </div>
      ) : null}
      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-secondary">
        <nav className="flex min-w-0 flex-wrap items-center gap-1" aria-label="Folder">
          <button
            type="button"
            className={crumbs.length ? 'text-fg-secondary underline hover:text-fg' : 'font-semibold text-fg'}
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
                <span className="text-fg-secondary" aria-hidden="true">/</span>
                {last ? (
                  <span className="font-semibold text-fg">{seg}</span>
                ) : (
                  <button
                    type="button"
                    className="text-fg-secondary underline hover:text-fg"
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
          <span className="text-fg-secondary tabular-nums">
            {heat.unplaced_reports > 0 ? `${plural(heat.unplaced_reports, 'more open bug')} on no file · ` : ''}bigger = more lines
            {heat.partial ? ' · some files missing until the next Analyze' : ''}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1 tabular-nums" aria-hidden="true">
          0
          <span className="ci-cell-0 inline-block h-2.5 w-3 rounded-xs" />
          {[1, 2, 3, 4, 5].map((s) => (
            <span key={s} className={`ci-fail-${s} inline-block h-2.5 w-3 rounded-xs`} />
          ))}
          {top} open {top === 1 ? 'bug' : 'bugs'}
        </span>
      </div>

      <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div
          ref={boxRef}
          className="relative h-[420px] w-full overflow-hidden bg-surface sm:h-[560px]"
          data-testid="explore-heat-map"
        >
          {loading && !heat && <p className="p-3 text-xs text-fg-secondary">Loading where the bugs are…</p>}
          {boxes.map((b) => b.inner ? (
            <div key={b.tile.key}>
              <button type="button" className={`absolute flex items-center gap-1 overflow-hidden border border-surface bg-surface-overlay px-1.5 text-left text-xs text-fg ${TILE_FOCUS}`} style={{ left: b.x, top: b.y, width: b.w, height: NEST_HEAD }} title={tileTitle(b.tile)} aria-label={tileTitle(b.tile)} data-testid="heat-tile-folder" onClick={() => open(b.tile)}>
                <span className="truncate font-semibold">{b.tile.name}/</span>
                {b.tile.reports > 0 && <span className="shrink-0 tabular-nums">{plural(b.tile.reports, 'bug')}</span>}
              </button>
              {b.inner.map(tile)}
            </div>
          ) : tile(b))}
        </div>

        <aside className="min-w-0 space-y-2 text-sm" aria-label="Files with the most bugs">
          {selected ? (
            <section className="space-y-1" data-testid="explore-heat-file">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-semibold text-fg" title={selected}>
                  {selected}
                </span>
                <button type="button" className="text-fg-secondary underline hover:text-fg" onClick={() => setSelected(null)}>
                  Close
                </button>
              </div>
              {githubFileUrl(repoUrl, selected) && (
                <a className="text-fg-secondary underline hover:text-fg" href={githubFileUrl(repoUrl, selected)!} target="_blank" rel="noreferrer">
                  Open on GitHub
                </a>
              )}
              {fileReports.length === 0 ? (
                <p className="text-fg-secondary">No open bug reports point at this file.</p>
              ) : (
                <ul className="divide-y divide-rule-subtle border-y border-rule-subtle">
                  {fileReports.map((r) => (
                    <li key={r.id} className="py-1">
                      <Link to={`/reports/${r.id}`} className="block truncate text-fg hover:underline" title={r.summary ?? r.id}>
                        {r.summary || 'Untitled report'}
                      </Link>
                      <span className="text-fg-secondary">{[r.severity, r.status].filter(Boolean).join(' · ')}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : (
            <section className="space-y-1">
              <h3 className="ground-word text-fg">Files with the most bugs</h3>
              {hot.length === 0 ? (
                <p className="text-fg-secondary">
                  {heat ? 'No open reports, fixes or findings point at a file in this folder.' : '…'}
                </p>
              ) : (
                <ol className="divide-y divide-rule-subtle border-y border-rule-subtle" data-testid="explore-heat-hot">
                  {hot.map((f) => (
                    <li key={f.path}>
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 py-1.5 text-left hover:bg-surface-overlay"
                        onClick={() => setSelected(f.path)}
                        title={f.path}
                      >
                        <span className="min-w-0 flex-1 truncate text-fg">{f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
                        <span className="shrink-0 tabular-nums text-fg-secondary">
                          {f.reports > 0 && <span className="font-semibold text-fg">{plural(f.reports, 'bug')}</span>}
                          {f.fixes > 0 && <span className="ml-1">{plural(f.fixes, 'fix', 'fixes')}</span>}
                          {f.findings > 0 && <span className="ml-1">{plural(f.findings, 'finding')}</span>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              {heat && (
                <p className="text-fg-secondary">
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
