/**
 * FILE: apps/admin/src/components/ui/kpi-tile.tsx
 * PURPOSE: An overview page's lead numbers (ADR 0147): what it is, how many, and the parts it is made
 *          of, read in that order without a sentence.
 *
 *            ▲ Security findings                         Open ›
 *            32  open, 3 of them proven
 *            ███████████████████████████
 *            ■ 3 reproduced  ▲ 26 checked twice  ● 3 suspected
 *
 *          In a `KpiRow` the tiles are cells of one panel, told apart by a hairline, not a box each.
 *          The tiles sit in fixed places, so the same number is always in the same spot. A number that
 *          could not be read is an em dash with why, never 0 (docs/DESIGN-SYSTEM.md).
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Card } from './layout'
import { InfoHint } from './fields'

export interface KpiTileProps {
  /** The state, drawn (StatusGlyph). */
  mark?: ReactNode
  /** What the number counts, in two to four words. */
  label: string
  /** null: not read yet, or could not be read (`unread` says which). */
  value: number | string | null
  /** What the number is out of, or its one qualifier: "of 177 reports, 30 days". */
  unit?: string
  /** Why there is no number, shown in its place. */
  unread?: string
  /** The list the number opens; its words go after "Open" for a screen reader. */
  to?: string
  linkLabel?: string
  /** What the number leaves out, behind an (i): never the only place a warning is. */
  help?: string
  /** The parts: a StackedShareBar or a TargetMeter. */
  children?: ReactNode
  'data-testid'?: string
  /** Attributes that tie the number to its definition (lib/facts factAttrs). */
  fact?: Record<string, string | undefined>
}

export function KpiTile({ mark, label, value, unit, unread, to, linkLabel = 'Open', help, children, 'data-testid': testId, fact }: KpiTileProps) {
  return (
    <Card className="flex min-w-0 flex-col gap-1.5" data-testid={testId}>
      <div className="flex min-w-0 items-center gap-1.5">
        {mark}
        <h2 className="min-w-0 truncate text-nowrap text-sm font-medium text-fg-secondary group-data-pairs/kpis:max-sm:whitespace-normal group-data-pairs/kpis:max-sm:leading-tight">{label}</h2>
        {help ? <span className="relative z-10 inline-flex shrink-0 group-data-pairs/kpis:max-sm:hidden"><InfoHint content={help} /></span> : null}
        {to ? (
          // Two tiles side by side on a phone: the whole tile opens its list, so its words need no room.
          <Link to={to} className="ml-auto inline-flex min-h-6 shrink-0 items-center text-sm font-medium text-link hover:underline max-sm:min-h-10 group-data-pairs/kpis:max-sm:min-h-0 group-data-pairs/kpis:max-sm:after:absolute group-data-pairs/kpis:max-sm:after:inset-0 group-data-pairs/kpis:max-sm:after:content-['']">
            <span className="group-data-pairs/kpis:max-sm:sr-only">{linkLabel}</span>
            <span className="sr-only">: {label}</span>
            <span aria-hidden="true" className="ml-0.5">›</span>
          </Link>
        ) : null}
      </div>
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm text-fg-faint">
        <span className="text-3xl leading-8 font-semibold tracking-tight tabular-nums text-fg" {...fact}>
          {value ?? '—'}
        </span>
        <span className="min-w-0">{value == null ? unread : unit}</span>
      </p>
      {children ? <div className="flex min-w-0 flex-col gap-1.5 group-data-pairs/kpis:max-sm:hidden">{children}</div> : null}
    </Card>
  )
}

/** A tile's space while its number is read, so the row does not move when it arrives. */
export function KpiTilePlaceholder({ label }: { label: string }) {
  return (
    <Card className="flex min-h-28 min-w-0 flex-col gap-2">
      <div aria-busy="true" aria-label={`Reading: ${label}`} className="flex flex-col gap-3">
        <h2 className="text-sm font-medium text-fg-secondary">{label}</h2>
        <span className="block h-7 w-16 rounded-xs bg-surface-overlay motion-safe:animate-pulse" />
        <span className="block h-2 w-full rounded-xs bg-surface-overlay" />
      </div>
    </Card>
  )
}

/**
 * The tiles' row: four across on a desktop, two on a tablet, one on a phone. One panel with a hairline
 * between the cells: a tile inside it is nested, so it draws no box of its own (ADR 0147, one level of
 * panel). Each cell draws its left and top line and is pulled 1 px over the panel's edge, so no line
 * shows at the start of a row whatever the column count.
 *
 * `pairs`: two across on a phone too, each only its sign, name and number; the parts are one tap away,
 * in the list the tile opens. For a page whose work starts under the numbers (Home).
 */
export function KpiRow({ children, label, pairs = false, three = false }: { children: ReactNode; label: string; pairs?: boolean; /** Three tiles: three across from 1280 px, not three and a hole. */ three?: boolean }) {
  return (
    <section aria-label={label} data-testid="kpi-row" data-pairs={pairs || undefined} data-three={three || undefined} className="group/kpis">
      <Card className="overflow-hidden p-0">
        <div className="panel-bleed grid grid-cols-1 group-data-pairs/kpis:max-sm:grid-cols-2 sm:grid-cols-2 xl:grid-cols-4 group-data-three/kpis:xl:grid-cols-3 max-xl:[&>*:last-child:nth-child(odd)]:col-span-full [&>*]:-ml-px [&>*]:-mt-px [&>*]:min-w-0 [&>*]:border-l [&>*]:border-t [&>*]:border-rule-subtle [&>*]:px-4 [&>*]:py-3 xl:[&>*:first-child]:pl-0 xl:[&>*:last-child]:pr-0 group-data-pairs/kpis:max-sm:[&>*]:relative group-data-pairs/kpis:max-sm:[&>*]:px-3 group-data-pairs/kpis:max-sm:[&>*:nth-child(odd)]:pl-4 group-data-pairs/kpis:max-sm:[&>*]:py-2.5">
          {children}
        </div>
      </Card>
    </section>
  )
}

export interface TargetMeterProps {
  /** 0 to 1. */
  value: number
  /** 0 to 1: a tick on the track. Omit it when nothing was agreed; a bar never invents a target. */
  target?: number
  /** 0 to 1 each: thin ticks for a scale's steps or for several readings, beside the one target. Name them in `label`. */
  marks?: readonly number[]
  /** A bg-* token for the bar: the state's colour, or neutral when it cannot be judged. */
  barClass: string
  /** The whole reading in words: "88% agreed, target 80%". */
  label: string
}

/** One number against its target: a bar, a tick, and thin ticks for the steps of a scale. */
export function TargetMeter({ value, target, marks, barClass, label }: TargetMeterProps) {
  const pct = (v: number) => `${Number((Math.min(1, Math.max(0, v)) * 100).toFixed(1))}%`
  const at = (v: number, px: number) => ({ left: `min(${pct(v)}, calc(100% - ${px}px))` })
  return (
    <div role="img" aria-label={label} title={label} className="relative h-2 w-full min-w-16 rounded-xs bg-surface-overlay">
      <span className={`absolute inset-y-0 left-0 rounded-xs ${barClass}`} style={{ width: pct(value) }} />
      {marks?.map((m, i) => <span key={i} data-meter-mark="" className="absolute inset-y-0 w-px bg-fg-muted" style={at(m, 1)} />)}
      {target == null ? null : <span className="absolute -inset-y-0.5 w-0.5 bg-fg" style={at(target, 2)} />}
    </div>
  )
}
