/**
 * FILE: apps/admin/src/components/EditorialErrorState.tsx
 * PURPOSE: Brand-aligned fallback UI for 404, ErrorBoundary, and feature-level error surfaces.
 */

import type { ReactNode } from 'react'
import { withBasePath } from '../lib/appPath'
import type { GuideLine } from '../lib/fieldGuide'
import { Mascot } from './mascot/Mascot'
import { Btn } from './ui'

interface EditorialErrorStateProps {
  /**
   * Mono caps eyebrow displayed above the headline. Use plain English
   * context (e.g. `"404 · not found"`, `"Error · render"`, `"404 · users"`)
   * — the project's Japanese budget per page is one phrase max in body
   * copy, never in eyebrows or headlines (see docs/marketing/VOICE.md).
   */
  eyebrow: string
  /**
   * Headline. The component renders any embedded `<em>` in the
   * vermillion accent so callers can lean on the brand's "one focal
   * vermillion word per editorial unit" pattern (see Hero.tsx).
   */
  headline: ReactNode
  /** Lead copy. Plain text or React for inline `<code>` etc. */
  lead: ReactNode
  /** Optional structured detail (e.g. the path the user typed). */
  detail?: ReactNode
  /**
   * Primary action — defaults to home. Pass `{ to: '/dashboard',
   * label: 'Back to Dashboard' }` for authenticated contexts.
   */
  primary: ActionProps
  /**
   * Secondary action — defaults to opening docs. Optional; pass `null`
   * for boundaries that should only show the primary recovery path.
   */
  secondary?: ActionProps | null
  /**
   * Wrapper element for the editorial layout. Defaults to `'section'`
   * because the most common callers (UsersPage, ReportDetailPage) render
   * this component INSIDE Layout's `<main id="main-content">` — a nested
   * `<main>` would double the page landmark and confuse assistive tech.
   *
   * Pass `'main'` ONLY when the component is the *page-level* root, e.g.
   * the top-level ErrorBoundary fallback (renders before Layout has
   * mounted) or the App.tsx `NotFoundPage` (rendered above the Layout
   * gate for unauthenticated 404s). Doing so makes EditorialErrorState
   * itself the single page landmark in those cases.
   */
  as?: 'main' | 'section'
  /**
   * The field guide's pose and line (lib/fieldGuide.ts). The line may only
   * mention the actions this screen renders.
   */
  mascot?: GuideLine
}

interface ActionProps {
  /** Link target. Same-origin paths render through `<a>` (the boundary
   * does not depend on react-router being mounted, since this component
   * has to work when the app itself crashed). */
  href: string
  label: string
  /** When true, opens in a new tab with safe `rel`. Use for outbound
   * docs / repo links so the visitor's recovery context is preserved. */
  external?: boolean
  /** Renders a button that runs this instead of a link (e.g. "Try again" reloads the page). */
  onClick?: () => void
}

/**
 * Resolve a caller-provided href against the SPA's `BASE_URL` so internal
 * recovery links keep working under a non-root deploy (e.g. the production
 * build at `/mushi-mushi/admin/`).
 *
 * Why: this component intentionally renders `<a>` tags rather than
 * react-router `<Link>`s so it can be used by the top-level error
 * boundary even when the router itself failed to mount. Raw `<a>` tags,
 * however, do NOT respect `BrowserRouter basename={BASE_URL}` — they
 * resolve relative to the document origin. So a "Back to reports" with
 * `href="/reports"` from `https://kensaur.us/mushi-mushi/admin/reports/x`
 * was navigating the visitor to `https://kensaur.us/reports` — a 404 at
 * the apex domain. Vite injects `BASE_URL` as a build-time string so we
 * can prepend it without depending on any runtime React context.
 *
 * Absolute `https://…` URLs (and any caller marked `external`) are
 * passed through untouched.
 */
function resolveHref(href: string, external?: boolean): string {
  return external ? href : withBasePath(href)
}

function Action({ href, label, external, onClick, kind }: ActionProps & { kind: 'primary' | 'secondary' }) {
  const variant = kind === 'primary' ? 'primary' : 'ghost'
  if (onClick) return <Btn kind="open" glyph="none" variant={variant} onClick={onClick}>{label}</Btn>
  return <Btn kind="open" glyph="none" variant={variant} href={resolveHref(href, external)} external={external ?? false}>{label}</Btn>
}

export function EditorialErrorState({
  eyebrow,
  headline,
  lead,
  detail,
  primary,
  secondary,
  as = 'section',
  mascot,
}: EditorialErrorStateProps) {
  const Wrapper = as
  return (
    <Wrapper className={as === 'main' ? 'grid min-h-dvh place-items-center bg-surface-root p-4' : 'sm:pt-12'}>
      <article className={as === 'main' ? 'w-full max-w-xl' : 'page-block sm:mx-auto sm:max-w-xl'}>
        {mascot ? <Mascot {...mascot} size="md" className="mb-4" data-testid="error-state-mascot" /> : null}
        <p aria-hidden="true" className="text-xs font-medium text-fg-secondary">{eyebrow}</p>
        <h1 className="mt-1 text-xl font-semibold text-fg [&_em]:not-italic">{headline}</h1>
        <p className="mt-2 text-sm text-fg-secondary">{lead}</p>
        {detail ? <div className="mt-2 text-xs text-fg-secondary">{detail}</div> : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <Action {...primary} kind="primary" />
          {secondary ? <Action {...secondary} kind="secondary" /> : null}
        </div>
      </article>
    </Wrapper>
  )
}
