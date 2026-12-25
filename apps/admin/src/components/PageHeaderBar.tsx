/**
 * FILE: apps/admin/src/components/PageHeaderBar.tsx
 * PURPOSE: Compact, Supabase/AWS-grade page header that merges the old
 *          PageHeader + PageHelp combo into a single component.
 *
 * DESIGN:
 *   Row one: section chip · title [· project scope] ........ [actions] · help · copy-link
 *   Row two: the purpose, across the full width (ADR 0081).
 *
 *   When helpTitle/helpWhatIsIt are supplied, a "How this page works" button
 *   at the header's right edge opens them as a popover. They are also
 *   opened in the help panel (Drawer, 2026-12-06); the old under-page RoutePageHelp showed them expanded
 *   under the content only while the page is empty (a PageFirstStep card is
 *   on screen) or the user keeps tips open.
 *
 * MIGRATION from PageHeader + PageHelp:
 *   Before:
 *     <PageHeader title="X" projectScope={name}><FreshnessPill/></PageHeader>
 *     <PageHelp title="About X" whatIsIt="..." useCases={[...]} />
 *
 *   After:
 *     <PageHeaderBar
 *       title="X"
 *       projectScope={name}
 *       helpTitle="About X"
 *       helpWhatIsIt="..."
 *       helpUseCases={[...]}
 *     >
 *       <FreshnessPill />
 *     </PageHeaderBar>
 *
 *   Remove the <PageHelp> call once migrated.
 */

import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { CopyViewLinkButton } from './CopyViewLinkButton'
import { isDevFacingHint } from '../lib/devHintCopy'
import { useLocationChrome } from '../lib/locationChrome'
import { usePageHelpRegister } from '../lib/pageHelpContext'
import type { PageFlowLink } from '../lib/pageLinks'
import { Tooltip } from './ui'
import { hasPageIcon, PageIcon } from './ui/titleIcons'
import { PDCA_STAGES, PDCA_OVERVIEW_CHIP, chipForPath, type PdcaStageId } from '../lib/pdca'
import { stageChipCopy } from '../lib/navRegistry'
import { PageHelpPopover } from './ui/help-popover'
import { useClaimedHeaderTabs } from './PageHeaderTabs'
import { PhoneLeadSlot, usePhoneOpen, usePhoneTitle } from './phone/PhoneBar'
import { pageFrameForPath, PHONE_VIEWS, TOP_LINE_CLASS } from '../lib/pageLayout'

/* ── Inline PDCA chip ─────────────────────────────────────────────────── */

function HeaderPdcaChip({ chip, title }: { chip: string; title?: unknown }) {
  const meta = chip === 'overview' ? PDCA_OVERVIEW_CHIP : PDCA_STAGES[chip as keyof typeof PDCA_STAGES]
  if (!meta) return null
  // Colours from the stage; words from the cycle step the sidebar shows (ADR 0027).
  const copy = stageChipCopy(chip as 'overview' | PdcaStageId)
  // A tag that repeats the heading ("Home" over Home, "Bugs" over Bugs) says nothing (round 3, 2026-11-19).
  if (typeof title === 'string' && title.trim().toLowerCase() === copy.label.trim().toLowerCase()) return null
  return (
    // The chip must be able to shrink: a long label is wider than the header
    // column at 390px, and a non-shrinking chip overflowed its row and sat
    // on top of the freshness pill. The tooltip and aria-label keep the
    // full wording.
    <Tooltip content={copy.hint} className="min-w-0 max-w-full">
      {/* A plain section tag (fresh-eyes 2026-11-18): four stage colours and a step number
          ("② Bugs" blue, "④ Verify" amber) read as statuses on a console where colour means state. */}
      <span
        className="inline-flex min-w-0 max-w-full items-center rounded-sm border border-edge-subtle px-1.5 py-px text-3xs text-fg-secondary cursor-help"
        aria-label={copy.ariaLabel}
        data-stage={chip}
      >
        <span className="truncate">{copy.label}</span>
      </span>
    </Tooltip>
  )
}

/* ── Props ────────────────────────────────────────────────────────────── */

export interface PageHeaderBarProps {
  title: string
  /** Leading glyph before the title. Default: the page's own sidebar icon; `null` for none. */
  icon?: ReactNode
  /** Secondary descriptor shown mid-title (e.g. project name). */
  projectScope?: string | null
  /** Override the URL-derived PDCA chip. Pass null to suppress entirely. */
  contextChip?: ReactNode | null
  /** Force-hide PDCA chip even on mobile (e.g. detail pages). */
  suppressContextChip?: boolean
  /** Short subtitle line below the title row. Keep under 120 chars. Hidden when the page has
   *  help (the help says it); use `purpose` for the line every visitor should read. */
  description?: string
  /** The page's one-line purpose (ADR 0078): always shown under the title, in plain words,
   *  under 100 characters ("Every screen of your app with Claude's review"). Wins over `description`. */
  purpose?: string
  /** Whether to show the copy-current-URL button. Default true. */
  showCopyLink?: boolean
  /** Right-side slot: freshness pills, count chips, toggle buttons. */
  children?: ReactNode

  /* ── Inline help panel (optional) ── */
  /** Title for the page guide — required to show the guide at all. */
  helpTitle?: string
  /** What this page is / does. Required if helpTitle is set. */
  helpWhatIsIt?: string
  helpUseCases?: string[]
  helpHowToUse?: string
  helpFlowPath?: string
  /**
   * Related pages, listed in the help panel. Leave undefined for the route's registry links;
   * pass [] to show none.
   */
  helpRelatedLinks?: PageFlowLink[]
  /** The page's longer guide, shown in the help panel under How to use it (never under the page). */
  helpExtra?: ReactNode
  /** Force-override help panel open state. Leave undefined for collapsed by default. */
  helpDefaultOpen?: boolean
  /**
   * Draw the header as one line: this (the page's tabs) between the title and the actions, for a page of
   * panes. Needs an `@container` parent. Under 56rem the tabs take a line of their own and the title
   * shows; on one line the sidebar and the breadcrumb already say it, and only screen readers hear it.
   * `null` (no tabs): the title shows at every width, so the line is never empty.
   * "hub": the views of the page's own hub (PageHubView).
   */
  strip?: ReactNode | 'hub'
  /** The strip is not tabs (a line of numbers), so the title stays in the line beside it. */
  keepTitle?: boolean
  /**
   * Id of a line that already exists above this content (the open bug's own line): the copy-link and the
   * "?" go there and the title is for screen readers, so the content starts with the thing itself.
   */
  toolbarSlotId?: string
}

/**
 * Compact page header for all admin data pages. Replaces the PageHeader +
 * PageHelp combo with a single focused component.
 */
export function PageHeaderBar({
  title,
  icon,
  projectScope,
  contextChip,
  suppressContextChip: suppressContextChipProp,
  description,
  purpose,
  showCopyLink = true,
  children,
  helpTitle,
  helpWhatIsIt,
  helpUseCases,
  helpHowToUse,
  helpFlowPath,
  helpRelatedLinks,
  helpExtra,
  helpDefaultOpen,
  strip,
  keepTitle = false,
  toolbarSlotId,
}: PageHeaderBarProps) {
  const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => setToolbarSlot(toolbarSlotId ? document.getElementById(toolbarSlotId) : null), [toolbarSlotId])
  const { pathname, search } = useLocation()
  const inPhoneBar = usePhoneTitle(toolbarSlotId !== undefined)
  const openAlone = usePhoneOpen()
  const glyph = icon !== undefined ? icon : hasPageIcon(pathname) ? <PageIcon pathname={pathname} /> : null
  const registerPageHelp = usePageHelpRegister()
  const locationChrome = useLocationChrome()
  // A hub's view tabs (Home, Team, Mushi health) sit under the title, not above it (ADR 0066).
  const { tabs: hubTabs, topLine } = useClaimedHeaderTabs()

  const chipKey =
    contextChip === undefined && !suppressContextChipProp && !locationChrome.suppressContextChip
      ? chipForPath(pathname)
      : null
  const hasHelp = Boolean(helpTitle && helpWhatIsIt)
  const showProjectScope = projectScope && !locationChrome.suppressProjectScope

  useLayoutEffect(() => {
    if (!hasHelp || !helpTitle || !helpWhatIsIt) {
      registerPageHelp(null)
      return
    }
    registerPageHelp({
      title: helpTitle,
      whatIsIt: helpWhatIsIt,
      useCases: helpUseCases,
      howToUse: helpHowToUse,
      flowPath: helpFlowPath,
      relatedLinks: helpRelatedLinks,
      defaultOpen: helpDefaultOpen,
    })
    return () => registerPageHelp(null)
  }, [
    hasHelp,
    helpTitle,
    helpWhatIsIt,
    helpUseCases,
    helpHowToUse,
    helpFlowPath,
    helpRelatedLinks,
    helpDefaultOpen,
    registerPageHelp,
  ])

  // One clear header (ADR 0078): the page title at display size, its one-line
  // purpose under it in readable ink, the page's actions at the right. The old
  // 14 px title was the same size and weight as the rows under it, so nothing
  // told the eye where the page began.
  const subtitle = purpose?.trim()
    ? purpose
    : description && !hasHelp && !isDevFacingHint(description)
      ? description
      : null
  // On a phone the console's one header line has the title and, behind "…", the actions (ADR 0158); the
  // page starts with its views, or with its content.
  if (inPhoneBar) {
    const own = toolbarSlotId || openAlone ? null : strip === undefined || strip === 'hub' ? hubTabs : strip
    // A line of numbers is content, not views: it scrolls away with the rest.
    const views = keepTitle ? null : own
    const panes = pageFrameForPath(pathname, search) === 'panes'
    const line = views ? (
      <div className="flex min-h-11 w-full min-w-0 items-center px-4 [&>*]:min-w-0 [&>*]:flex-1 [&_[data-tabbed-sub-nav]]:border-b-0 [&_[role=tablist]]:border-b-0" data-page-header="" data-phone-views="">{views}</div>
    ) : null
    return (
      <>
        {inPhoneBar(
          title,
          <>
            {subtitle ? <p className="border-b border-rule-subtle pb-2 text-sm text-fg-secondary" data-testid="page-header-description">{subtitle}</p> : null}
            {children}
            {showCopyLink && <CopyViewLinkButton worded />}
            {hasHelp && helpTitle && helpWhatIsIt ? (
              <PageHelpPopover worded title={helpTitle} whatIsIt={helpWhatIsIt} useCases={helpUseCases} howToUse={helpHowToUse} flowPath={helpFlowPath} relatedLinks={helpRelatedLinks} extra={helpExtra} />
            ) : null}
          </>,
        )}
        {!line ? null : !panes ? <div data-phone-line="" className={PHONE_VIEWS}>{line}</div> : strip === undefined ? <div className={TOP_LINE_CLASS.panes}>{line}</div> : line}
        {keepTitle && own ? <div className={`border-b border-edge bg-surface-raised px-4 py-1.5 ${panes ? '' : '-mx-4 -mt-2'}`} data-phone-line="">{own}</div> : null}
        {toolbarSlotId || openAlone ? null : <PhoneLeadSlot className={panes ? 'border-b border-edge bg-surface-raised px-4 py-1' : ''} />}
      </>
    )
  }
  if (toolbarSlot) {
    return (
      <>
        <h2 className="sr-only">{title}</h2>
        {createPortal(
          <>
            {children}
            {showCopyLink && <CopyViewLinkButton />}
            {hasHelp && helpTitle && helpWhatIsIt ? (
              <PageHelpPopover iconOnly title={helpTitle} whatIsIt={helpWhatIsIt} useCases={helpUseCases} howToUse={helpHowToUse} flowPath={helpFlowPath} relatedLinks={helpRelatedLinks} extra={helpExtra} />
            ) : null}
          </>,
          toolbarSlot,
        )}
      </>
    )
  }
  if (strip !== undefined || topLine) {
    const tabs = strip === undefined || strip === 'hub' ? hubTabs : strip
    // With tabs the line is theirs and the title is heard only; a page without tabs has its title there.
    const line = (
      <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 px-4 @max-4xl:justify-end @max-4xl:gap-x-1 @max-4xl:gap-y-1 @max-4xl:pt-1 @4xl:min-h-10 @4xl:flex-nowrap" {...(strip === undefined ? {} : { 'data-page-header': '' })}>
        <h2 className={`flex min-h-10 items-center text-lg font-semibold tracking-tight text-fg @max-4xl:mr-auto ${tabs && !keepTitle ? '@4xl:sr-only' : 'sm:pl-1 xl:pl-2 @4xl:text-base'}`} {...(showProjectScope ? { 'aria-label': `${title} · ${projectScope}` } : {})}>{title}</h2>
        {/* The header's own line is the tabs' line. */}
        {tabs ? <div className="min-w-0 flex-1 @max-4xl:order-last @max-4xl:basis-full [&_[data-tabbed-sub-nav]]:border-b-0 [&_[role=tablist]]:border-b-0">{tabs}</div> : null}
        <div className="@max-4xl:contents @4xl:ml-auto @4xl:flex @4xl:shrink-0 @4xl:items-center @4xl:gap-2">
          {children}
          <span className="inline-flex shrink-0 items-center gap-2 @max-4xl:gap-0">
            {showCopyLink && <CopyViewLinkButton />}
            {hasHelp && helpTitle && helpWhatIsIt ? (
              <PageHelpPopover iconOnly title={helpTitle} whatIsIt={helpWhatIsIt} useCases={helpUseCases} howToUse={helpHowToUse} flowPath={helpFlowPath} relatedLinks={helpRelatedLinks} extra={helpExtra} />
            ) : null}
          </span>
        </div>
      </div>
    )
    return strip === undefined ? <div className={topLine} data-page-header="">{line}</div> : line
  }
  return (
    <div className="mb-3 w-full min-w-0" data-page-header="">
      {/* Row one: the section tag, the title and the page's actions on one line
          (ADR 0081, 2026-12-02: the actions used to sit beside a narrow title
          column and squeezed the purpose to two or three lines). flex-wrap: on a
          phone the actions drop under the title instead of pushing past the
          column edge (they used to scroll <main> sideways on /explore and /mcp
          at 390px and squeeze the title to one word per line). With a hub's views
          under it the row has one height, so changing view never moves them. */}
      <div className={`flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 ${hubTabs ? 'min-h-11' : ''}`}>
        <div className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-x-2.5 gap-y-1">
          {contextChip === undefined && chipKey ? (
            <span className="flex min-w-0"><HeaderPdcaChip chip={chipKey} title={title} /></span>
          ) : contextChip ? (
            <span className="shrink-0">{contextChip}</span>
          ) : null}
          <div className="flex min-w-0 items-center gap-2.5">
            {glyph && (
              <span
                className="shrink-0 text-fg-muted [&>svg]:h-5 [&>svg]:w-5"
                aria-hidden="true"
              >
                {glyph}
              </span>
            )}

            {/* Title — aria-label includes the middot scope when present (dot is aria-hidden visually). */}
            <h2
              className="min-w-0 text-xl font-semibold leading-tight tracking-tight text-fg text-balance sm:text-2xl"
              {...(showProjectScope ? { 'aria-label': `${title} · ${projectScope}` } : {})}
            >
              {title}
              {showProjectScope && (
                <>
                  <span className="mx-2 text-fg-faint" aria-hidden="true">·</span>
                  <span className="text-base font-medium text-fg-secondary">{projectScope}</span>
                </>
              )}
            </h2>
            {/* Copy link: an icon button beside the title (owner 2026-12-06); its words are the tooltip. */}
            {showCopyLink && <CopyViewLinkButton />}
          </div>
        </div>

        {/* Right-side slot: the page's actions. "How this page works" sits at the edge (P2,
            console journeys 2026-10-27): the explainer no longer takes a row of the page. */}
        {(children || hasHelp) && (
          // Phone (2026-11-18 fresh-eyes): the actions take the full row, left to right, with
          // help and the link pinned to its end, instead of a right-aligned stack that wrapped
          // into ragged rows ("now" alone, then ?/link on a third line).
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 max-sm:order-2 sm:ml-auto sm:w-auto sm:max-w-full sm:shrink-0 sm:justify-end">
            {children}
            <span className="ml-auto inline-flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5 sm:ml-0">
              {hasHelp && helpTitle && helpWhatIsIt ? (
                <PageHelpPopover
                  title={helpTitle}
                  whatIsIt={helpWhatIsIt}
                  useCases={helpUseCases}
                  howToUse={helpHowToUse}
                  flowPath={helpFlowPath}
                  relatedLinks={helpRelatedLinks}
                  extra={helpExtra}
                />
              ) : null}
            </span>
          </div>
        )}

        {/* Row two: the purpose across the full width, one line where it fits. On a phone it
            comes straight under the title, before the actions that wrap there. */}
        {subtitle && (
          <p className="-mt-1 basis-full text-sm leading-relaxed text-fg-secondary text-pretty max-sm:order-1 max-sm:mt-0" data-testid="page-header-description">
            {subtitle}
          </p>
        )}
      </div>

      {hubTabs ? (
        <div className="mt-3 min-w-0" data-testid="page-header-hub-tabs">
          {hubTabs}
        </div>
      ) : null}
    </div>
  )
}
