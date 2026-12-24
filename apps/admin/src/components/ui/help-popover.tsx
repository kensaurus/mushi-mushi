/**
 * FILE: apps/admin/src/components/ui/help-popover.tsx
 * PURPOSE: "How this page works" at the edge of a page header (pattern P2,
 *          console journeys 2026-10-27). The "What it is / When to use it /
 *          How to use it" explainers used to sit in the page's flow, above
 *          or between the real content; now they open from one small button
 *          and the page leads with its data.
 *
 *          - <HelpPopover> takes any content (Home can put its "How Mushi
 *            works" loop in one).
 *          - <PageHelpPopover> renders a page's registered help (the same
 *            props PageHeaderBar takes) and marks it read when opened. Until
 *            then the trigger carries a small dot: the first-use cue, from
 *            the existing per-route read store (lib/pageHelpRead).
 *          - <PageHelpSections> is the body, shared with the inline panel
 *            Layout shows on an empty page.
 */

import { createContext, useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Drawer } from '../Drawer'
import { relatedPageLinks } from './page-help'
import { askMushiPanel, useAskMushiPanel } from '../../lib/useAskMushiPanel'
import { HelpBulletList, HelpRichText } from '../HelpRichText'
import { HelpSection } from '../HelpSection'
import { markPageHelpRead } from '../../lib/pageHelpRead'
import { flowLinkBlurb, resolveFlowPath, type PageFlowLink } from '../../lib/pageLinks'
import { CONFIG_HELP_POPOVER_SHELL } from '../../lib/pageHelpSurfaces'
import { AnchoredPopoverPanel, useAnchoredPopover } from './anchored-popover'
import { docsUrl } from '../../lib/docsUrl'

/** The public page on the framework every console page serves (ADR 0131). */
const EXPERIENCE_PROMISE_DOCS_PATH = '/concepts/experience-promise'

const HELP_POPOVER_WIDTH = 400

/** @public Shared with Home's "How Mushi works" (wave 2, feat/project-home). */
export interface HelpPopoverProps {
  /** Visible trigger text next to the "?" glyph; hidden below `sm` unless `labelOnPhone`. */
  label?: string
  /**
   * Show the label on phones too. A page header has the room and says what the "?" does
   * (PageHelpPopover); other callers keep the compact "?" on phones.
   */
  labelOnPhone?: boolean
  /** Heading inside the popover. */
  title: string
  children: ReactNode
  /** Shows a dot on the trigger: help the user has not opened yet. */
  unread?: boolean
  onOpenChange?: (open: boolean) => void
  /** Which trigger edge the popover lines up with. Header corners use `end`. */
  align?: 'start' | 'end'
}

/** @public A help popover for any content, e.g. Home's "How Mushi works" loop. */
export function HelpPopover({
  label = 'How this page works',
  title,
  children,
  unread = false,
  onOpenChange,
  align = 'end',
  labelOnPhone = false,
}: HelpPopoverProps) {
  const popover = useAnchoredPopover({ width: HELP_POPOVER_WIDTH, align, onOpenChange })
  const { open, setOpen, close, triggerRef, popoverId, titleId } = popover
  return (
    <span className="relative inline-flex shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-haspopup="dialog"
        data-testid="help-popover-trigger"
        onClick={() => setOpen((v) => !v)}
        className="relative inline-flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md border border-edge-subtle px-2 text-xs text-fg-secondary max-sm:h-10 max-sm:min-w-10 motion-safe:transition-opacity hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 aria-expanded:bg-surface-hover aria-expanded:text-fg"
      >
        <span
          aria-hidden="true"
          className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border border-current text-3xs font-semibold leading-none"
        >
          ?
        </span>
        <span className={labelOnPhone ? 'whitespace-nowrap' : 'hidden whitespace-nowrap sm:inline'}>{label}</span>
        {unread ? (
          <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-brand" />
        ) : null}
      </button>
      <AnchoredPopoverPanel state={popover} className={`text-xs text-fg-secondary text-pretty ${CONFIG_HELP_POPOVER_SHELL}`}>
        <header className="flex shrink-0 items-start justify-between gap-2 border-b border-edge-subtle px-3.5 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="mb-1 text-2xs font-semibold leading-none text-brand/80">{label}</p>
            <h3 id={titleId} className="text-sm font-semibold leading-snug text-fg">
              {title}
            </h3>
          </div>
          <button
            type="button"
            aria-label="Close help"
            onClick={close}
            className="-mr-1 -mt-0.5 inline-flex h-6 w-6 items-center justify-center rounded-sm text-fg-faint hover:bg-surface-raised hover:text-fg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
          >
            <svg width="9" height="9" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M2 2l8 8M10 2l-8 8" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className="min-h-0 overflow-y-auto px-3.5 py-3">{children}</div>
      </AnchoredPopoverPanel>
    </span>
  )
}

export interface PageHelpContent {
  title: string
  whatIsIt: string
  useCases?: readonly string[]
  howToUse?: string
}

/**
 * Inside the help panel: one surface, no box in a box (owner 2026-12-06, overlays). A guide or
 * section rendered here draws as plain headed text.
 */
export const InHelpPanelContext = createContext(false)

/** @public The "What it is / When to use it / How to use it" body. */
export function PageHelpSections({ whatIsIt, useCases, howToUse, columns = 1, plain = false }: PageHelpContent & { columns?: 1 | 2; plain?: boolean }) {
  if (plain) {
    const H = ({ children }: { children: ReactNode }) => <h3 className="mb-1 text-xs font-semibold text-fg">{children}</h3>
    return (
      <div className="space-y-4">
        <section>
          <H>What it is</H>
          <HelpRichText text={whatIsIt} />
        </section>
        {useCases && useCases.length > 0 ? (
          <section>
            <H>When to use it</H>
            <HelpBulletList items={useCases} />
          </section>
        ) : null}
        {howToUse ? (
          <section>
            <H>How to use it</H>
            <HelpRichText text={howToUse} />
          </section>
        ) : null}
      </div>
    )
  }
  return (
    <div className={`grid w-full min-w-0 grid-cols-1 gap-2.5 ${columns === 2 ? 'md:grid-cols-2' : ''}`}>
      <HelpSection tone="info" title="What it is" className={columns === 2 ? 'md:col-span-2' : ''}>
        <HelpRichText text={whatIsIt} />
      </HelpSection>
      {useCases && useCases.length > 0 ? (
        <HelpSection tone="tip" title="When to use it">
          <HelpBulletList items={useCases} />
        </HelpSection>
      ) : null}
      {howToUse ? (
        <HelpSection tone="steps" title="How to use it">
          <HelpRichText text={howToUse} />
        </HelpSection>
      ) : null}
    </div>
  )
}

/**
 * A page's help, opened from "How this page works" in the header (owner 2026-12-06: one place for
 * page help). It opens the right-side panel: What it is, When to use it, How to use it, the
 * page's longer guide when it has one, and Related pages. Nothing about the page's help sits under
 * its content any more. One right-side panel at a time: opening help closes Ask Mushi, and Ask
 * Mushi opening closes help. Marks the help read on open; the trigger draws no unread dot.
 */
export function PageHelpPopover({
  flowPath,
  relatedLinks,
  extra,
  iconOnly = false,
  worded = false,
  ...content
}: PageHelpContent & { flowPath?: string; relatedLinks?: PageFlowLink[]; extra?: ReactNode; /** One line of tabs and actions: the "?" alone, its words in the name and the hover. */ iconOnly?: boolean; /** A row with its words at every width, in the phone's "…". */ worded?: boolean }) {
  const { pathname } = useLocation()
  const routeKey = resolveFlowPath(flowPath ?? pathname)
  const [open, setOpen] = useState(false)
  const ask = useAskMushiPanel()

  // Ask Mushi takes the same right-hand slot: when it opens, help closes.
  useEffect(() => {
    if (ask.isOpen) setOpen(false)
  }, [ask.isOpen])

  // A new page closes the help of the last one.
  useEffect(() => {
    setOpen(false)
  }, [pathname])

  const toggle = () => {
    const next = !open
    setOpen(next)
    if (next) {
      askMushiPanel.close()
      markPageHelpRead(routeKey)
    }
  }
  const related = relatedPageLinks(relatedLinks, flowPath, pathname)

  return (
    <>
      <button
        type="button"
        aria-label="How this page works"
        title={iconOnly ? 'How this page works' : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="help-popover-trigger"
        onClick={toggle}
        className="relative inline-flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md px-2 text-xs text-fg-secondary max-sm:h-10 max-sm:min-w-10 motion-safe:transition-opacity hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 aria-expanded:bg-surface-hover aria-expanded:text-fg"
      >
        <span
          aria-hidden="true"
          className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border border-current text-3xs font-semibold leading-none"
        >
          ?
        </span>
        <span className={iconOnly ? 'sr-only' : worded ? 'whitespace-nowrap' : 'whitespace-nowrap max-sm:sr-only'}>How this page works</span>
        {/* No unread dot (owner 2026-12-06): above "How this page works" it read as a stray mark. */}
      </button>
      <Drawer open={open} onClose={() => setOpen(false)} title={content.title} ariaLabel="How this page works" dimmed={false}>
        <div className="space-y-5 px-4 py-4 text-xs text-fg-secondary text-pretty" data-testid="page-help-panel">
          <InHelpPanelContext.Provider value>
            <PageHelpSections {...content} plain />
            {extra ? <div data-testid="page-help-panel-guide">{extra}</div> : null}
          </InHelpPanelContext.Provider>
          {related.length > 0 ? (
            <section aria-label="Related pages" data-testid="page-help-related">
              <h3 className="mb-1.5 text-xs font-semibold text-fg">Related pages</h3>
              <ul className="space-y-1.5">
                {related.map((l) => (
                  <li key={l.to}>
                    <Link to={l.to} onClick={() => setOpen(false)} className="text-sm font-medium text-fg hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 rounded-sm">
                      {l.label}
                    </Link>
                    {flowLinkBlurb(l) ? <p className="text-2xs text-fg-muted">{flowLinkBlurb(l)}</p> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {/* Why every page works this way (ADR 0131), one line and a link on every page's help. */}
          <section aria-label="Why Mushi Mushi works this way" className="border-t border-edge-subtle pt-3" data-testid="page-help-promise">
            <p className="text-2xs text-fg-muted">
              Every page serves one promise: <span className="text-fg-secondary">never take the user’s flow away from their intent; when it happens, make it visible and recoverable.</span>
            </p>
            <a
              href={docsUrl(EXPERIENCE_PROMISE_DOCS_PATH)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-fg underline decoration-edge underline-offset-2 hover:decoration-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 rounded-sm"
            >
              The experience promise
              <span aria-hidden="true">↗</span>
            </a>
          </section>
        </div>
      </Drawer>
    </>
  )
}
