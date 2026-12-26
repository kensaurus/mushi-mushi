/**
 * FILE: apps/admin/src/components/screens/ScreensMap.tsx
 * PURPOSE: Every screen of one run, worst score first, grouped by status
 *          (needs work, OK, good, not scored). Clicking
 *          one opens it beside Claude's review of it: the picture and what
 *          is wrong with it are read together, never on two tabs (NN/g).
 *          A screen that is the same as another is shown greyed and not
 *          counted. Problems read "N serious, M other" on the tile, the
 *          card and the panel alike (serious = high impact seen on screen).
 *
 *          ADR 0078 (owner 2026-12-01: "the screen thumbnails are tiny and
 *          unreadable"): about four pictures a row at 1280–1440 px, each box
 *          in the pictures' own shape (a desktop capture forced into a 9:16
 *          box showed a thin slice of the page), the score pill always in the
 *          top-right corner, the name and problems legible under it.
 */

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Btn, Card, ScoreBadge } from '../ui'
import { GLYPH_TONE } from '../../lib/chipTone'
import { StatusGlyph } from '../signal/StatusGlyph'
import { causeIsSerious, lookLine, problemsLabel, screenDimensions, screenProblems, UX_DIMENSION_LABEL, UX_LOOK_SIGN_LABEL, type SitePageTag, type UxScorecardCause, type UxScorecardRow } from '../../lib/uxScorecard'
import { markLine, ScreensFindingActions } from './ScreensFindingActions'
import { ScreensGrid } from './ScreensGrid'
import { HelpNote } from '../ui/HelpNote'
import { IconAlertTriangle, IconCheck } from '../icons'
import type { ScreenGroupId } from '../../lib/screensOverview'

/** Where a verdict on a finding is saved (R5): the app, the check shown, the causes, what to do after. */
interface MapVerdicts {
  projectId: string
  runId: string
  /** When the check shown started. */
  checkedAt?: string | null
  causes: readonly UxScorecardCause[]
  onChanged: () => void
}

export interface MapScreen {
  key: string
  label: string
  url: string | null
  row: UxScorecardRow | null
  /** The page did not finish loading (the server's unscored[].notLoaded): shown, never scored or counted. */
  notLoaded?: boolean
  /** The address showed the site's not-found page (unscored[].notFound): shown, never scored or counted. */
  notFound?: boolean
  /** A phone screen its link did not reach (unscored[].notChecked, ADR 0113): why, in the capture's words. Shown, never scored or counted. */
  notChecked?: string | null
  /** The check's AI budget ran out before this screen (unscored[].budgetLeft, g17): "Score the rest" reviews it. */
  budgetLeft?: boolean
  /** The deep link the capture tried. '' when the link was not stored. Null when this is not that case. */
  notReached?: string | null
  /** The launch screen's picture with no words to compare (unscored[].looksLikeHome): not scored until a person presses Score it anyway. */
  looksLikeHome?: boolean
  /** A website check's tag for this page (siteCheck.pages): a public page, signed out, a redirect, look-alikes. */
  site?: SitePageTag | null
}

type Shape = 'landscape' | 'portrait'

/** Pure: the grid's shape from its pictures: most wider than tall reads as landscape. @internal Exported for tests. */
export function mapShape(ratios: readonly number[], fallback: Shape): Shape {
  if (!ratios.length) return fallback
  const wide = ratios.filter((r) => r > 1.05).length
  return wide * 2 >= ratios.length ? 'landscape' : 'portrait'
}

/** By the room the map has, not the window's: it sits beside a pane. */
const GRID: Record<Shape, string> = {
  landscape: 'grid-cols-1 @md:grid-cols-2 @2xl:grid-cols-3 @5xl:grid-cols-4',
  portrait: 'grid-cols-2 @md:grid-cols-3 @2xl:grid-cols-4 @5xl:grid-cols-5',
}

export function ScreensMap({
  screens,
  focusKey,
  onFocus,
  shape = 'landscape',
  verdicts = null,
  focusFinding = null,
  scoreAnyway,
  groupAction,
  beside = false,
}: {
  screens: MapScreen[]
  focusKey: string | null
  onFocus: (key: string | null) => void
  /** The shape to start with, before the pictures say their own (a website check is wide). */
  shape?: Shape
  verdicts?: MapVerdicts | null
  /** `?finding=<key>`: the finding to point at in the open screen's review. */
  focusFinding?: string | null
  /** "Score it anyway" for one screen that looks like the launch screen. */
  scoreAnyway?: (key: string) => ReactNode
  /** The one action under a closed group's header (ScreensGrid). */
  groupAction?: (id: ScreenGroupId) => ReactNode
  /** The page draws the open screen's review in its pane; else it opens here, above the map. */
  beside?: boolean
}) {
  const focused = screens.find((s) => s.key === focusKey) ?? null
  const [ratios, setRatios] = useState<Record<string, number>>({})
  const layout = mapShape(Object.values(ratios), shape)
  const onRatio = (key: string, r: number) => setRatios((m) => (m[key] === r ? m : { ...m, [key]: r }))
  // Closing the review puts the person back at the picture they opened.
  const opened = useRef<string | null>(null)
  useEffect(() => {
    const from = opened.current
    opened.current = focusKey
    if (beside || focusKey || !from) return
    document.querySelector(`[data-screen="${CSS.escape(from)}"]`)?.scrollIntoView({ block: 'center' })
  }, [beside, focusKey])
  return (
    <Card className="flex flex-col gap-4">
      {focused && !beside ? (
        <div className="border-b border-rule pb-4">
          <ScreenReview screen={focused} sameAsLabel={labelOf(screens, focused.row?.sameAs)} onClose={() => onFocus(null)} verdicts={verdicts} focusFinding={focusFinding} scoreAnyway={scoreAnyway} scrollTo />
        </div>
      ) : null}
      <div className="@container flex min-w-0 flex-col gap-8" data-testid="screens-map">
        <ScreensGrid
          screens={screens}
          focusKey={focusKey}
          focusFinding={focusFinding}
          gridClass={GRID[layout]}
          onFocus={onFocus}
          renderTile={(s) => (
            <ScreenTile
              screen={s}
              shape={layout}
              sameAsLabel={labelOf(screens, s.row?.sameAs)}
              active={s.key === focusKey}
              onClick={() => onFocus(s.key === focusKey ? null : s.key)}
              onRatio={(r) => onRatio(s.key, r)}
            />
          )}
          caption={(s) => (!s.row && s.budgetLeft ? 'Not scored' : tileStatus(s, labelOf(screens, s.row?.sameAs), s.row ? screenProblems(s.row) : { serious: 0, other: 0 }))}
          groupAction={groupAction}
        />
      </div>
    </Card>
  )
}

/** The label of the screen a duplicate is the same as. */
export function labelOf(screens: readonly MapScreen[], key: string | null | undefined): string | null {
  if (!key) return null
  return screens.find((s) => s.key === key)?.label ?? key
}

function statusClass(missed: boolean, serious: number): string {
  if (missed) return 'font-medium text-danger-foreground'
  if (serious > 0) return 'font-medium text-fg-secondary'
  return 'text-fg-muted'
}

function ScreenTile({
  screen,
  shape,
  sameAsLabel,
  active,
  onClick,
  onRatio,
}: {
  screen: MapScreen
  shape: Shape
  sameAsLabel: string | null
  active: boolean
  onClick: () => void
  onRatio: (ratio: number) => void
}) {
  // A page that did not finish loading, or whose picture is another screen, is shown, never scored or counted.
  const missed = screen.notReached != null
  const notReady = missed || screen.notLoaded === true || screen.notFound === true || !!screen.notChecked
  const score = sameAsLabel || notReady ? null : (screen.row?.overall ?? null)
  const problems = screen.row && !sameAsLabel && !notReady ? screenProblems(screen.row) : { serious: 0, other: 0 }
  const status = tileStatus(screen, sameAsLabel, problems)
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={screen.key}
      data-screen={screen.key}
      // ADR 0099: a tile is the picture (with a hairline) and its caption on the page, not a card.
      className={`group flex w-full flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 ${active ? 'outline-2 outline-offset-2 outline-brand' : ''} ${sameAsLabel ? 'opacity-60' : ''}`}
    >
      <span className={`relative block w-full overflow-hidden border border-rule bg-surface-overlay group-hover:border-fg-muted ${shape === 'landscape' ? 'aspect-[16/10]' : 'aspect-[9/16]'}`}>
        {screen.url ? (
          <img
            src={screen.url}
            alt=""
            loading="lazy"
            onLoad={(e) => {
              const img = e.currentTarget
              if (img.naturalWidth && img.naturalHeight) onRatio(img.naturalWidth / img.naturalHeight)
            }}
            className="absolute inset-0 h-full w-full object-cover object-top"
          />
        ) : (
          <span className="absolute inset-0 grid place-items-center text-sm text-fg-muted">No picture</span>
        )}
        {score != null ? (
          <span className="absolute right-2 top-2">
            <ScoreBadge score={score} className="shadow-raised" />
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5 pt-1.5">
        <span className="truncate text-sm font-semibold text-fg">{screen.label}</span>
        <span className={`flex min-w-0 items-center gap-1.5 text-xs ${statusClass(missed, problems.serious)}`}>
          {missed || problems.serious > 0 ? <StatusGlyph tone="danger" /> : null}
          <span className="truncate">{status}</span>
        </span>
      </span>
    </button>
  )
}

/**
 * A phone screen that stayed blank after the capture's second wait: the capture's reason
 * starts with these words (BLANK_SCREEN_REASON in the CLI's capture-routes.ts). It is kept,
 * never scored (2026-12-05: 7 blank yen-yen screens were scored 3). @internal Exported for tests.
 */
const BLANK_SCREEN_PREFIX = 'Blank screen'

/** @internal Exported for tests. */
function isBlankCapture(notChecked: string | null | undefined): boolean {
  return !!notChecked && notChecked.startsWith(BLANK_SCREEN_PREFIX)
}

/**
 * The line under a screen's picture. A screen Claude never scored (no review row: the
 * scoring failed, or the capture is still running) says so; "Nothing to fix" is only for
 * a screen that was reviewed and had no problems (live re-score 2026-12-05: 23 unscored
 * screens read "Nothing to fix"). @internal Exported for tests.
 */
export function tileStatus(
  screen: Pick<MapScreen, 'row' | 'notChecked' | 'notFound' | 'notLoaded' | 'budgetLeft' | 'notReached' | 'looksLikeHome'> & Pick<Partial<MapScreen>, 'site'>,
  sameAsLabel: string | null,
  problems: { serious: number; other: number },
): string {
  const base = tileBaseStatus(screen, sameAsLabel, problems)
  const tags = siteTagWords(screen.site)
  return tags.length ? `${base} · ${tags.join(' · ')}` : base
}

/**
 * What a website check's tile adds about its page (glot.it 2026-12-09): it is
 * only on the site map, the check was signed out and the page showed a
 * sign-in or guest state, the address opened another page, or the tile
 * stands for look-alike pages. @internal Exported for tests.
 */
export function siteTagWords(tag: SitePageTag | null | undefined): string[] {
  if (!tag || tag.same) return []
  return [
    tag.kind === 'public' ? 'Public page' : null,
    tag.guest ? 'Signed out: needs a sign-in to show its real content' : null,
    tag.final ? `Opens ${tag.final}` : null,
    tag.like && tag.like > 1 ? `1 of ${tag.like} pages like this` : null,
  ].filter((w): w is string => !!w)
}

function tileBaseStatus(
  screen: Pick<MapScreen, 'row' | 'notChecked' | 'notFound' | 'notLoaded' | 'budgetLeft' | 'notReached' | 'looksLikeHome'> & Pick<Partial<MapScreen>, 'site'>,
  sameAsLabel: string | null,
  problems: { serious: number; other: number },
): string {
  if (screen.notReached != null) {
    const link = screen.notReached.trim()
    return link ? `Didn't reach this screen · ${link}` : "Didn't reach this screen"
  }
  if (screen.looksLikeHome) return 'Looks like the launch screen'
  if (isBlankCapture(screen.notChecked)) return 'Not captured: blank screen'
  if (screen.notChecked) return 'Not checked'
  if (screen.notFound) return 'Not found on your site'
  if (screen.notLoaded) return 'Did not finish loading'
  if (sameAsLabel) return `Same as ${sameAsLabel}`
  // Folded by the check: the same picture, or the page another address opens (shown, never scored).
  if (!screen.row && screen.site?.same) return `Same as ${screen.site.same}`
  if (!screen.row && screen.budgetLeft) return 'Not scored: budget ran out'
  if (!screen.row) return 'Not scored'
  const base = problemsLabel(problems) ?? 'Nothing to fix'
  // Its words could not be read (the app never idles): say the review saw the picture only.
  return screen.row.noText ? `${NO_TEXT_LINE} · ${base}` : base
}

/** A phone screen whose words could not be read: the app never went idle. @internal Exported for tests. */
const NO_TEXT_LINE = 'No screen text (app never idles)'

/** A score's band colour, the same bands as ScoreBadge (≤ 4 poor, ≤ 6 fair, else good). */
function bandBar(score: number): string {
  return score <= 4 ? 'bg-danger' : score <= 6 ? 'bg-warn' : 'bg-ok'
}

/** A public page's look, one line under its score (ADR 0067): not in the score, files nothing. The signs and the one change open under it. */
function PageLook({ look }: { look: UxScorecardRow['look'] }) {
  const line = lookLine(look)
  if (!look || !line) return null
  if (!look.plain) {
    return (
      <p className="flex items-center gap-2 text-sm text-fg-secondary" data-testid="screen-look">
        <IconCheck className={`shrink-0 ${GLYPH_TONE.ok}`} />
        {line}
      </p>
    )
  }
  return (
    <details data-testid="screen-look">
      <summary className="flex min-h-8 cursor-pointer items-center gap-2 text-sm font-medium text-fg hover:underline max-sm:min-h-10">
        <IconAlertTriangle className={`shrink-0 ${GLYPH_TONE.warn}`} />
        {line}
      </summary>
      <ul className="mt-2 flex flex-col gap-2 text-sm text-fg-secondary">
        {look.signs.map((s) => (
          <li key={s.sign} className="max-w-reading">
            <span className="font-semibold text-fg first-letter:uppercase">{UX_LOOK_SIGN_LABEL[s.sign]}:</span> {s.where}
          </li>
        ))}
        {look.change ? (
          <li className="max-w-reading text-fg">
            <span className="font-semibold">Change first: </span>
            {look.change}
          </li>
        ) : null}
      </ul>
    </details>
  )
}

export function ScreenReview({ screen, sameAsLabel, onClose, verdicts, focusFinding, scoreAnyway, scrollTo = false }: { screen: MapScreen; sameAsLabel: string | null; onClose: () => void; verdicts: MapVerdicts | null; focusFinding: string | null; scoreAnyway?: (key: string) => ReactNode; /** It opens in the page, not in a pane: bring it into view. */ scrollTo?: boolean }) {
  const [full, setFull] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setFull(false)
    // Opened from "Fix these first" above the map: bring the review into view.
    if (scrollTo) ref.current?.scrollIntoView({ block: 'start' })
  }, [screen.key, scrollTo])
  // Serious first (high impact seen on the screen), then by impact; a finding marked not a problem last.
  const issues = [...(screen.row?.issues ?? [])].sort((a, b) => Number(!!a.dismissed) - Number(!!b.dismissed) || Number(isSerious(b)) - Number(isSerious(a)) || rank(a.severity) - rank(b.severity))
  const causeOf = (key: string | null | undefined) => (key && verdicts ? (verdicts.causes.find((c) => c.patternKey === key) ?? null) : null)
  const counts = screen.row ? screenProblems(screen.row) : { serious: 0, other: 0 }
  const leftOut = (screen.row?.notCounted ?? []).map((d) => UX_DIMENSION_LABEL[d])
  const missed = screen.notReached != null
  const notReady = missed || screen.notLoaded === true || screen.notFound === true || !!screen.notChecked
  // The score per part of the rubric, so "4/10" says where the points went (live walk 2026-12-01).
  const dimensions = screen.row && !notReady ? screenDimensions(screen.row).filter((d) => d.score != null) : []
  const whys = dimensions.filter((d) => d.score! <= 6 && d.why)
  return (
    // ADR 0078: the review reads at 14 px; the scores are a two-column table with bars; each
    // problem is its own card, with the fix in its own paragraph.
    <div
      ref={ref}
      role="region"
      className="@container flex min-w-0 scroll-mt-4 flex-col gap-4"
      aria-label={`${screen.label}: review`}
      data-testid="screen-review"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold text-fg">{screen.label}</h2>
          <p className="truncate text-xs text-fg-muted">{screen.key}</p>
        </div>
        <Btn kind="quiet" variant="ghost" size="sm" onClick={onClose} aria-label="Close this screen" className="shrink-0">
          Close
        </Btn>
      </div>
      {screen.url ? (
        <button type="button" onClick={() => setFull((v) => !v)} className="block w-full overflow-hidden border border-rule" aria-label={full ? 'Show smaller' : 'Show full size'}>
          <img src={screen.url} alt={screen.label} className={full ? 'h-auto w-full' : 'h-auto max-h-72 w-full object-cover object-top'} />
        </button>
      ) : null}
      {missed ? (
        <p className="text-sm text-danger-foreground" data-testid="screen-not-reached">
          {screen.notReached?.trim()
            ? `Didn't reach this screen: the capture tried ${screen.notReached.trim()} and landed on another screen. It has no score and is not counted in the numbers above.`
            : "Didn't reach this screen. It has no score and is not counted in the numbers above."}
        </p>
      ) : screen.looksLikeHome ? (
        <div className="flex flex-col items-start gap-2" data-testid="screen-looks-like-home">
          <HelpNote>This picture looks like the launch screen, and there are no words to compare. It has no score and is not counted in the numbers above.</HelpNote>
          {scoreAnyway?.(screen.key)}
        </div>
      ) : notReady ? (
        <p className="text-sm text-fg-secondary" data-testid="screen-not-ready">
          {isBlankCapture(screen.notChecked)
            ? 'Not captured: blank screen. The app drew no words or labels, even after a second wait, so it has no score and is not counted in the numbers above.'
            : screen.notChecked
            ? `Not checked: ${screen.notChecked} It has no score and is not counted in the numbers above.`
            : screen.notFound
            ? "This address showed your site's not-found page, so it has no score and is not counted in the numbers above. Your site may not have this page; the check found it in visits or the site map."
            : 'This page did not finish loading when its picture was taken, so it has no score and is not counted in the numbers above.'}
        </p>
      ) : screen.row ? (
        <>
          {sameAsLabel ? <p className="text-sm text-fg-secondary">Same as {sameAsLabel}, so it is not counted in the numbers above.</p> : null}
          {screen.row.noText ? (
            <HelpNote>
              {NO_TEXT_LINE}: Android could not read this screen&apos;s words while its animation ran, so it was reviewed from its picture alone.
            </HelpNote>
          ) : null}
          <div className="flex items-center gap-3">
            <span className="text-3xl font-semibold leading-none tabular-nums text-fg">
              {screen.row.overall}
              <span className="text-base font-medium text-fg-muted">/10</span>
            </span>
            <p className="text-sm text-fg-secondary">{problemsLabel(counts) ?? 'Claude found nothing to fix here.'}</p>
          </div>
          <PageLook look={screen.row.look} />
          {dimensions.length ? (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-fg">Score by part</h3>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-2 @md:grid-cols-2" aria-label="Score by part" data-testid="screen-dimensions">
                {dimensions.map((d) => (
                  <div key={d.dimension} className="flex items-center gap-3" title={d.why ?? undefined}>
                    <dt className="w-24 shrink-0 truncate text-sm text-fg-secondary">{d.label}</dt>
                    <span aria-hidden="true" className="h-1.5 min-w-6 flex-1 overflow-hidden rounded-full bg-surface-overlay">
                      <span className={`block h-full rounded-full ${bandBar(d.score!)}`} style={{ width: `${Math.max(4, Math.min(100, d.score! * 10))}%` }} />
                    </span>
                    <dd className="w-11 shrink-0 text-right text-sm font-semibold tabular-nums text-fg">{d.score}/10</dd>
                  </div>
                ))}
              </dl>
              {leftOut.length ? <p className="mt-2 text-xs text-fg-muted">Not measured on this screen, so left out of its score: {leftOut.join(', ').toLowerCase()}.</p> : null}
            </div>
          ) : null}
          {/* Why the weakest parts lost points, in the reviewer's own words. */}
          {whys.length ? (
            <details data-testid="screen-dimension-why">
              <summary className="inline-flex min-h-8 cursor-pointer items-center text-sm font-medium text-accent-foreground hover:text-accent underline underline-offset-2 max-sm:min-h-10">
                Why these parts scored low ({whys.length})
              </summary>
              <ul className="mt-2 flex flex-col gap-2 text-sm text-fg-secondary">
                {whys.map((d) => (
                  <li key={d.dimension} className="max-w-reading">
                    <span className="font-semibold text-fg">{d.label}:</span> {d.why}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {issues.length ? (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-fg">Problems on this screen</h3>
              <ol className="flex flex-col gap-3">
                {issues.map((i, n) => (
                  <li
                    key={n}
                    className={`border-t border-rule-subtle py-2.5 first:border-t-0 ${i.causeKey && i.causeKey === focusFinding ? 'bg-surface-hover' : ''} ${i.dismissed ? 'opacity-60' : ''}`}
                    data-testid="screen-issue"
                    data-finding={i.causeKey ?? undefined}
                  >
                    <p className="flex items-start gap-2 text-sm font-semibold text-fg">
                      <StatusGlyph tone={i.dismissed ? 'off' : isSerious(i) ? 'danger' : 'warn'} className="mt-1" />
                      <span className="min-w-0">
                        <span className="sr-only">{isSerious(i) ? 'Serious: ' : 'Worth fixing: '}</span>
                        {i.title}
                      </span>
                    </p>
                    <p className="mt-1.5 pl-4 text-sm text-fg-secondary">{i.problem}</p>
                    {i.fix ? (
                      <p className="mt-2 pl-4 text-sm text-fg">
                        <span className="font-semibold">Fix: </span>
                        {i.fix}
                      </p>
                    ) : null}
                    {(() => {
                      // R5: the verdict is the cause's, so it holds on every screen the cause is on.
                      const cause = causeOf(i.causeKey)
                      if (cause && verdicts) {
                        return (
                          <div className="mt-2.5 pl-4">
                            <ScreensFindingActions projectId={verdicts.projectId} runId={verdicts.runId} cause={cause} screenKey={screen.key} onChanged={verdicts.onChanged} checkedAt={verdicts.checkedAt ?? null} />
                          </div>
                        )
                      }
                      return i.dismissed && cause?.mark ? <p className="mt-2 pl-4 text-xs text-fg-muted">{markLine(cause.mark)}</p> : null
                    })()}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-fg-muted">
          {screen.budgetLeft ? 'Not scored: the AI budget held for this check ran out before this screen. Score the rest, above, reviews it.' : 'Not reviewed yet.'}
        </p>
      )}
      {screen.url ? (
        <a href={screen.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center text-sm font-medium text-accent-foreground hover:text-accent underline underline-offset-2">
          Open the picture in a new tab
        </a>
      ) : null}
    </div>
  )
}

/** The server marks each issue with its cause's verdict (batch 4); the same rule otherwise. */
function isSerious(i: { serious?: boolean; severity: 'high' | 'medium' | 'low'; evidenceSeen: boolean }): boolean {
  return causeIsSerious(i)
}

function rank(s: 'high' | 'medium' | 'low'): number {
  return s === 'high' ? 0 : s === 'medium' ? 1 : 2
}
