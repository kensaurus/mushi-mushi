/**
 * FILE: apps/admin/src/components/tester/tester-ui.tsx
 * PURPOSE: What the tester pages share beyond the console's own parts (components/ui): the page's
 *          name or heading, a bar with a mark on it, and a folded topic.
 */

import type { ReactNode } from 'react'
import { IconChevronRight } from '../icons'

/** The page's name for screen readers: on screen the top line says it already. */
export function TesterPageName({ children }: { children: string }) {
  return <h1 className="sr-only">{children}</h1>
}

/** The heading of a page the top line does not name: joining. */
export function TesterPageIntro({ title, description, actions }: { title: string; description: ReactNode; actions: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between" data-page-header="">
      <div className="min-w-0 space-y-1">
        <h1 className="text-xl font-semibold leading-snug text-fg wrap-anywhere">{title}</h1>
        <p className="max-w-reading text-sm leading-relaxed text-fg-secondary text-pretty">{description}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 max-sm:[&>*]:flex-1">{actions}</div>
    </div>
  )
}

/** How far along: a filled part, and a mark where something changes. The words around it say the numbers. */
export function TesterBar({ value, max, mark, needsYou = false }: {
  value: number
  max: number
  mark?: { at: number; title: string }
  needsYou?: boolean
}) {
  const share = (n: number) => `${max > 0 ? Math.min(100, Math.max(0, (n / max) * 100)) : 0}%`
  return (
    <div className="relative h-2 rounded-full bg-surface-overlay">
      <div className={`h-full rounded-full ${needsYou ? 'bg-warn' : 'bg-fg-secondary'}`} style={{ width: share(value) }} />
      {mark ? <div className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 bg-fg" style={{ left: share(mark.at) }} title={mark.title} /> : null}
    </div>
  )
}

/** One topic of the guide, or one part of an app: its name stays, the rest unfolds. */
export function TesterFold({ id, title, summary, open = false, children }: {
  id?: string
  title: ReactNode
  summary?: ReactNode
  open?: boolean
  children: ReactNode
}) {
  return (
    <details id={id} open={open} className="group scroll-mt-16">
      <summary className="flex cursor-pointer list-none items-start gap-2 rounded-sm py-2.5 hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="mt-0.5 inline-flex shrink-0 text-fg-secondary group-open:rotate-90 motion-safe:transition-transform">
          <IconChevronRight size={16} />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-fg">{title}</span>
          {summary ? <span className="block text-sm text-fg-secondary">{summary}</span> : null}
        </span>
      </summary>
      <div className="space-y-2 pb-3 pl-6 text-sm leading-relaxed text-fg-secondary">{children}</div>
    </details>
  )
}
