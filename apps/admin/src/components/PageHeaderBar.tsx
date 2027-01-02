/**
 * FILE: apps/admin/src/components/PageHeaderBar.tsx
 * PURPOSE: Compact, Supabase/AWS-grade page header that merges the old
 *          PageHeader + PageHelp combo into a single component.
 *
 * One line for every page: its views, its actions, copy link and "How this page works". On a wide
 * screen it stands in the frame's top bar, beside the page's name (lib/pageHeadSlot.tsx); on a phone in
 * the phone's bar (components/phone/PhoneBar); without either, at the top of the page. A purpose line,
 * when the page has one, stands under it.
 */

import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { CopyViewLinkButton } from './CopyViewLinkButton'
import { isDevFacingHint } from '../lib/devHintCopy'
import { useLocationChrome } from '../lib/locationChrome'
import { notedPage } from '../lib/pageNotes'
import { usePageHelpRegister } from '../lib/pageHelpContext'
import type { PageFlowLink } from '../lib/pageLinks'
import { PageHelpPopover } from './ui/help-popover'
import { useClaimedHeaderTabs } from './PageHeaderTabs'
import { PhoneLeadSlot, usePhoneOpen, usePhoneTitle } from './phone/PhoneBar'
import { pageFrameForPath, PHONE_VIEWS, TOP_LINE_CLASS } from '../lib/pageLayout'
import { usePageHeadSlot } from '../lib/pageHeadSlot'

/* ── Props ────────────────────────────────────────────────────────────── */

export interface PageHeaderBarProps {
  title: string
  /** Secondary descriptor shown mid-title (e.g. project name). */
  projectScope?: string | null
  /** A mark beside the title (Beta, Read only). */
  contextChip?: ReactNode | null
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
  /** The page has nothing of its own on screen now (one bug fills it): the bar keeps only the way back. */
  away?: boolean
}

/**
 * Compact page header for all admin data pages. Replaces the PageHeader +
 * PageHelp combo with a single focused component.
 */
export function PageHeaderBar({
  title,
  projectScope,
  contextChip,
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
  away = false,
}: PageHeaderBarProps) {
  const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => setToolbarSlot(toolbarSlotId ? document.getElementById(toolbarSlotId) : null), [toolbarSlotId])
  const { pathname, search } = useLocation()
  const inPhoneBar = usePhoneTitle(toolbarSlotId !== undefined)
  const openAlone = usePhoneOpen()
  const { el: barSlot, names } = usePageHeadSlot(toolbarSlotId === undefined && !away)
  const registerPageHelp = usePageHelpRegister()
  const locationChrome = useLocationChrome()
  // A hub's view tabs (Home, Team, Mushi health) sit under the title, not above it (ADR 0066).
  const { tabs: hubTabs, topLine } = useClaimedHeaderTabs()

  const Title = names && !away ? 'h1' : 'h2'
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

  // The page's one-line purpose, always shown when it is given (ADR 0078).
  // Kenji's note under the bar says what the page is (ADR 0166): the page's own line would say it twice.
  const note = notedPage(pathname, search)
  const subtitle = note ? null : purpose?.trim()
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
            {note || subtitle ? (
              <p className="border-b border-rule-subtle pb-2 text-sm text-fg-secondary" data-testid="page-header-description">
                {note ? <><span className="text-fg">{note.paletteDescription}</span> Come here when: {note.when!.charAt(0).toLowerCase() + note.when!.slice(1)}</> : subtitle}
              </p>
            ) : null}
            {children}
            {showCopyLink && <CopyViewLinkButton worded />}
            {hasHelp && helpTitle && helpWhatIsIt ? (
              <PageHelpPopover worded title={helpTitle} whatIsIt={helpWhatIsIt} useCases={helpUseCases} howToUse={helpHowToUse} flowPath={helpFlowPath} relatedLinks={helpRelatedLinks} extra={helpExtra} />
            ) : null}
          </>,
        )}
        {!line ? null : !panes ? <div data-phone-line="" data-views-stay="" className={PHONE_VIEWS}>{line}</div> : strip === undefined ? <div className={TOP_LINE_CLASS.panes}>{line}</div> : line}
        {keepTitle && own ? <div className={`border-b border-edge bg-surface-raised px-4 py-1.5 ${panes ? '' : '-mx-4 -mt-2'}`} data-phone-line="">{own}</div> : null}
        {toolbarSlotId || openAlone ? null : <PhoneLeadSlot className={panes ? 'border-b border-edge bg-surface-raised px-4 py-1' : ''} />}
      </>
    )
  }
  if (toolbarSlot) {
    return (
      <>
        <Title className="sr-only">{title}</Title>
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
  // One head for every page: the line of its views and its actions, to the window's edges (ADR 0153).
  const line0 = topLine ?? TOP_LINE_CLASS[pageFrameForPath(pathname, search)]
  const tabs = strip === undefined || strip === 'hub' ? hubTabs : strip
  const purposeLine = strip === undefined && subtitle ? <p className="mb-1 max-w-3xl text-sm text-pretty text-fg-secondary" data-testid="page-header-description">{subtitle}</p> : null
  // In the frame's one bar: the breadcrumb beside it is the page's name and its first-level heading
  // (ChromeBreadcrumb), so the head does not say it again. Where the views and the actions do not fit on one
  // line, the views take the next.
  if (barSlot) {
    return (
      <>
        {createPortal(
          <div className="flex w-full min-w-0 items-center justify-end gap-x-3" data-page-header="">
            {contextChip ? <span className="shrink-0">{contextChip}</span> : null}
            {tabs ? <div data-head-views="" className="min-w-0 flex-1 in-[[data-tight]]:[&_[role=tab]_svg]:hidden [&_[data-tabbed-sub-nav]]:border-b-0 [&_[role=tablist]]:border-b-0">{tabs}</div> : null}
            <div data-head-tools="" className="flex min-h-10 shrink-0 items-center gap-2">
              {children}
              {showCopyLink && <CopyViewLinkButton />}
              {hasHelp && helpTitle && helpWhatIsIt ? (
                <PageHelpPopover iconOnly title={helpTitle} whatIsIt={helpWhatIsIt} useCases={helpUseCases} howToUse={helpHowToUse} flowPath={helpFlowPath} relatedLinks={helpRelatedLinks} extra={helpExtra} />
              ) : null}
            </div>
          </div>,
          barSlot,
        )}
        {purposeLine}
      </>
    )
  }
  // With tabs the line is theirs and the title is heard only; a page without tabs has its title there.
  const line = (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 px-4 @max-4xl:justify-end @max-4xl:gap-x-1 @max-4xl:gap-y-1 @max-4xl:pt-1 @4xl:min-h-10 @4xl:flex-nowrap" {...(strip === undefined ? {} : { 'data-page-header': '' })}>
      <Title className={`flex min-h-10 items-center text-lg font-semibold tracking-tight text-fg @max-4xl:mr-auto ${tabs && !keepTitle ? '@4xl:sr-only' : 'sm:pl-1 xl:pl-2 @4xl:text-base'}`} {...(showProjectScope ? { 'aria-label': `${title} · ${projectScope}` } : {})}>
        {title}
        {showProjectScope ? <span className="ml-2 font-normal text-fg-secondary">{projectScope}</span> : null}
      </Title>
      {contextChip ? <span className="shrink-0">{contextChip}</span> : null}
      {/* The header's own line is the tabs' line. */}
      {tabs ? <div className="min-w-0 flex-1 @max-4xl:order-last @max-4xl:basis-full [&_[data-tabbed-sub-nav]]:border-b-0 [&_[role=tablist]]:border-b-0">{tabs}</div> : null}
      <div className="@max-4xl:contents @4xl:ml-auto @4xl:flex @4xl:shrink-0 @4xl:items-center @4xl:gap-2">
        {children}
        <span className="inline-flex shrink-0 items-center gap-2 @max-4xl:gap-0">
          {showCopyLink && <CopyViewLinkButton />}
          {hasHelp && helpTitle && helpWhatIsIt ? (
            <PageHelpPopover iconOnly={!!tabs} title={helpTitle} whatIsIt={helpWhatIsIt} useCases={helpUseCases} howToUse={helpHowToUse} flowPath={helpFlowPath} relatedLinks={helpRelatedLinks} extra={helpExtra} />
          ) : null}
        </span>
      </div>
    </div>
  )
  if (strip !== undefined) return line
  return (
    <>
      <div className={line0} data-page-header="">{line}</div>
      {purposeLine}
    </>
  )
}
