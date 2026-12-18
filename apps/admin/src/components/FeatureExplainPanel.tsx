/**
 * Collapsible plain-language explainer for a page section or feature group.
 * A panel on the page, plain inside a card (ADR 0147: one level of panel).
 */

import { useContext, type ReactNode } from 'react'
import { InHelpPanelContext } from './ui/help-popover'
import {
  IconBilling,
  IconChevronDown,
  IconInfo,
  IconShield,
  IconTerminal,
  IconUser,
} from './icons'
import { GUIDE_EXPAND_HINT } from '../lib/guideCopy'
import { InsideCardContext, useInsideCard } from '../lib/insideCard'

type GuideCategory = 'guide' | 'roles' | 'billing' | 'security' | 'workflow'

const CATEGORY_ICON: Record<GuideCategory, typeof IconInfo> = {
  guide: IconInfo,
  roles: IconUser,
  billing: IconBilling,
  security: IconShield,
  workflow: IconTerminal,
}

interface FeatureExplainPanelProps {
  title: string
  summary: string
  children?: ReactNode
  /** Start expanded when the user likely needs guidance (warn/danger context). */
  defaultOpen?: boolean
  /** Semantic icon — replaces generic "i" badge. */
  category?: GuideCategory
}

export function FeatureExplainPanel({
  title,
  summary,
  children,
  defaultOpen = false,
  category = 'guide',
}: FeatureExplainPanelProps) {
  const Icon = CATEGORY_ICON[category]
  const nested = useInsideCard()
  // In the help panel the guide is plain headed text, open: the panel is the one surface.
  const inHelpPanel = useContext(InHelpPanelContext)
  if (inHelpPanel) {
    return (
      <section className="space-y-2" data-guide-plain="">
        <h3 className="text-xs font-semibold text-fg">{title}</h3>
        <p className="text-xs leading-relaxed text-fg-muted">{summary}</p>
        {children}
      </section>
    )
  }

  return (
    <details open={defaultOpen} className={`group ${nested ? 'layout-nested' : 'layout-section'}`}>
      <summary className="cursor-pointer select-none list-none text-sm font-medium text-fg [&::-webkit-details-marker]:hidden">
        <span className="flex min-h-6 min-w-0 items-center gap-2 max-sm:min-h-10">
          <span
            aria-hidden
            className="inline-flex shrink-0 text-fg-muted"
          >
            <Icon size={16} />
          </span>
          <span className="min-w-0 truncate">{title}</span>
          <span className="ml-auto flex items-center gap-1 text-fg-faint font-normal text-2xs shrink-0 group-open:hidden">
            {GUIDE_EXPAND_HINT}
            <IconChevronDown size={12} />
          </span>
          <IconChevronDown
            size={12}
            className="ml-auto hidden shrink-0 rotate-180 text-fg-faint group-open:inline"
            aria-hidden
          />
        </span>
      </summary>
      <div className="mt-3 space-y-2 border-t border-rule-subtle pt-3">
        <p className="max-w-reading text-sm leading-relaxed text-fg-secondary">{summary}</p>
        <InsideCardContext.Provider value>{children}</InsideCardContext.Provider>
      </div>
    </details>
  )
}
