/**
 * FILE: apps/admin/src/components/VersionBadge.tsx
 * PURPOSE: The header's version chip (`SDK 1.41.0`) and its popover: one summary line
 *          (Admin · SDK · state), What's new (opens the changelog drawer), every package
 *          as a name/version row, and the CI/CD pipelines as one row of links.
 *          The popover is one plain surface (owner 2026-12-06): no boxes, no inner
 *          scroll, no explanatory sentences; detail lives in tooltips.
 *
 * NOTES (review round 2, PR #1288): the `@mushi-mushi/react-native` catalog
 * lookup (`latestRn`) only starts once it is actually needed — the active
 * app is RN (the popover lists the RN line only for an RN app since 2026-12-06) —
 * instead of on every header mount for every app (finding 3).
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import type { useWhatsNew } from './WhatsNew'
import { usePublishedVersion } from '../lib/publishedVersion'
import { AHEAD_OF_STABLE_TEXT, chipVersionPending, versionChipModel, type VersionChipModel } from '../lib/sdkVersionCompare'
import type { SdkStatus } from './SdkVersionBadge'
import { headerDropdownPanelClass } from '../lib/appChrome'
import { formatStamp } from '../lib/buildInfo'

interface VersionBadgeProps {
  whatsNew: ReturnType<typeof useWhatsNew>
  /**
   * The active app's SDK, the same fields the app switcher badge uses.
   * React Native is a 0.x line; without this the chip showed the web 1.x
   * release and disagreed with the switcher.
   */
  projectSdk?: {
    packageName?: string | null
    observedVersion?: string | null
    latestVersion?: string | null
    status?: SdkStatus
  } | null
}

const REPO_URL = 'https://github.com/kensaurus/mushi-mushi'

interface PipelineLink {
  label: string
  href: string
  hint: string
}

const PIPELINE_LINKS: PipelineLink[] = [
  {
    label: 'Admin CI/CD',
    href: `${REPO_URL}/actions/workflows/deploy-admin.yml`,
    hint: 'Builds and deploys this console to S3 + CloudFront on every push to master.',
  },
  {
    label: 'Edge Functions CI/CD',
    href: `${REPO_URL}/actions/workflows/deploy-edge-functions.yml`,
    hint: 'Deploys the Supabase Edge Functions that back /v1/* — the backend + DB pipeline.',
  },
  {
    label: 'SDK Release',
    href: `${REPO_URL}/actions/workflows/release.yml`,
    hint: 'Publishes @mushi-mushi/web, /react, etc. to npm via Changesets.',
  },
  {
    label: 'All releases',
    href: `${REPO_URL}/releases`,
    hint: 'Versioned tags and per-release notes on GitHub.',
  },
]

/** The summary line's last word, from the chip's status. */
const SDK_STATE_WORD: Record<string, string> = {
  'latest stable': 'Latest stable',
  update: 'Update available',
  deprecated: 'Deprecated',
  'ahead of stable (prerelease)': AHEAD_OF_STABLE_TEXT,
}

// Small grace period so the popover stays open while the cursor is in
// transit between the trigger pill and the panel itself. 120ms is the
// shortest interval that survives a slow-flick across the viewport without
// feeling sticky on accidental hover-outs.
const CLOSE_DELAY_MS = 120

/** Version pill label tones — SDK (info) vs Admin console (accent). */
const SDK_LABEL = 'text-info-foreground font-semibold'
const SDK_VER = 'text-info-foreground tabular-nums'
const UPDATE_LABEL = 'text-warn-foreground font-semibold'
const UPDATE_VER = 'text-warn-foreground tabular-nums'
const ADMIN_LABEL = 'text-accent-foreground font-semibold'
const ADMIN_VER = 'text-accent-foreground tabular-nums'

/** Every published package with its version, one name/version row each (npm link; server: GitHub). */
/** The packages the popover lists: the four most embedded, plus the open app's own SDK. */
const HEADLINE_PACKAGES: ReadonlySet<string> = new Set(['core', 'web', 'react', 'cli'])

/** Every published package lives on npm under the org (the popover lists a few). */
const ALL_PACKAGES_HREF = 'https://www.npmjs.com/org/mushi-mushi'

const LINK = 'text-accent-foreground hover:text-accent hover:underline underline-offset-2 max-sm:inline-flex max-sm:min-h-10 max-sm:items-center'

/** The rows the popover shows (lead 2026-12-06: 23 packages was noise; the server is internal). */
function shownPackageRows(latestWeb: string, latestRn: string, appPackage: string) {
  return packageRows(latestWeb, latestRn).filter((r) => HEADLINE_PACKAGES.has(r.name) || `@mushi-mushi/${r.name}` === appPackage)
}

function packageRows(latestWeb: string, latestRn: string): Array<{ name: string; version: string; hint: string; href: string }> {
  const npm = (name: string) => `https://www.npmjs.com/package/${name}`
  const rows: Array<[string, string, string, string]> = [
    ['core', __SDK_CORE_VERSION__, 'Core runtime', npm('@mushi-mushi/core')],
    ['web', latestWeb, 'Browser widget', npm('@mushi-mushi/web')],
    ['react', __SDK_REACT_VERSION__, 'React bindings', npm('@mushi-mushi/react')],
    ['vue', __SDK_VUE_VERSION__, 'Vue bindings', npm('@mushi-mushi/vue')],
    ['svelte', __SDK_SVELTE_VERSION__, 'Svelte bindings', npm('@mushi-mushi/svelte')],
    ['angular', __SDK_ANGULAR_VERSION__, 'Angular bindings', npm('@mushi-mushi/angular')],
    ['react-native', latestRn, 'React Native bindings (its own release line)', npm('@mushi-mushi/react-native')],
    ['cli', __SDK_CLI_VERSION__, 'Mushi Mushi CLI', npm('@mushi-mushi/cli')],
    ['mcp', __SDK_MCP_VERSION__, 'MCP server', npm('@mushi-mushi/mcp')],
    ['node', __SDK_NODE_VERSION__, 'Node.js SDK', npm('@mushi-mushi/node')],
    ['capacitor', __SDK_CAPACITOR_VERSION__, 'Capacitor plugin', npm('@mushi-mushi/capacitor')],
    ['adapters', __SDK_ADAPTERS_VERSION__, 'Integration adapters', npm('@mushi-mushi/adapters')],
    ['create-mushi-mushi', __CREATE_MUSHI_VERSION__, 'Project scaffold CLI', npm('create-mushi-mushi')],
    ['mushi-mushi', __LAUNCHER_VERSION__, 'Launcher / CLI entry', npm('mushi-mushi')],
    ['plugin-sdk', __SDK_PLUGIN_SDK_VERSION__, 'Plugin SDK base', npm('@mushi-mushi/plugin-sdk')],
    ['plugin-jira', __SDK_PLUGIN_JIRA_VERSION__, 'Jira routing', npm('@mushi-mushi/plugin-jira')],
    ['plugin-linear', __SDK_PLUGIN_LINEAR_VERSION__, 'Linear routing', npm('@mushi-mushi/plugin-linear')],
    ['plugin-pagerduty', __SDK_PLUGIN_PAGERDUTY_VERSION__, 'PagerDuty routing', npm('@mushi-mushi/plugin-pagerduty')],
    ['plugin-sentry', __SDK_PLUGIN_SENTRY_VERSION__, 'Sentry enrichment', npm('@mushi-mushi/plugin-sentry')],
    ['plugin-slack-app', __SDK_PLUGIN_SLACK_VERSION__, 'Slack app', npm('@mushi-mushi/plugin-slack-app')],
    ['plugin-zapier', __SDK_PLUGIN_ZAPIER_VERSION__, 'Zapier bridge', npm('@mushi-mushi/plugin-zapier')],
    ['wasm-classifier', __SDK_WASM_VERSION__, 'WASM classifier', npm('@mushi-mushi/wasm-classifier')],
    ['server', __SERVER_VERSION__, 'Edge Functions (private)', `${REPO_URL}/tree/master/packages/server`],
  ]
  return rows.map(([name, version, hint, href]) => ({ name, version, hint, href }))
}

export function VersionBadge({ whatsNew, projectSdk }: VersionBadgeProps) {
  const [open, setOpen] = useState(false)
  const isRnApp = projectSdk?.packageName === '@mushi-mushi/react-native'
  // The build constant goes stale after each npm release; the catalog doesn't.
  // null until the catalog answers: never the build-time guess in its place (Screens check r8).
  const latestWebRead = usePublishedVersion('@mushi-mushi/web', __SDK_WEB_VERSION__)
  // Only an RN app shows the RN line now (the popover lists the headline packages and the app's
  // own SDK), so the RN catalog is read for an RN app only, open or not.
  const latestRnRead = usePublishedVersion('@mushi-mushi/react-native', __SDK_RN_VERSION__, isRnApp)
  // The chip's number comes from a catalog read it is still waiting for: say nothing yet.
  const waiting = chipVersionPending({ isRnApp, observedVersion: projectSdk?.observedVersion, webVersion: latestWebRead, rnVersion: latestRnRead })
  const latestWeb = latestWebRead ?? '…'
  const latestRn = latestRnRead ?? '…'
  const webLine = latestWebRead ? ` Web SDK ${latestWebRead} is a different release line.` : ''
  const chip: VersionChipModel = versionChipModel({
    sdkPackage: projectSdk?.packageName,
    observedVersion: projectSdk?.observedVersion,
    latestVersion: projectSdk?.latestVersion,
    backendStatus: projectSdk?.status,
    webVersion: latestWebRead ?? '',
    rnVersion: latestRnRead ?? '',
  })
  const shownVersion = waiting ? '…' : chip.version
  const labelClass = chip.upgrade ? UPDATE_LABEL : SDK_LABEL
  const verClass = chip.upgrade ? UPDATE_VER : SDK_VER
  // The resolved chip status, in words — used for the tooltip and the
  // accessible name as well as the visible label, so a deprecated,
  // catalog-ahead ("Prerelease"), or unresolved ("SDK unverified") app is
  // never announced as "latest" (review finding 1, PR #1288). `chip.upgrade`
  // alone collapses those four non-upgrade states into one.
  const chipStatusWord =
    chip.label === 'SDK update'
      ? 'update'
      : chip.label === 'SDK deprecated'
        ? 'deprecated'
        : chip.label === 'Prerelease'
          ? 'ahead of stable (prerelease)'
          : chip.label === 'SDK unverified'
            ? `unverified, ${chip.versionSource}`
            : 'latest stable'
  const chipTitle = waiting
    ? 'Reading the published SDK version…'
    : chip.label === 'Prerelease'
      ? `${chip.packageName} ${chip.version} in this app is ahead of the latest stable ${chip.stableVersion ?? ''} (a prerelease).${chip.packageName === '@mushi-mushi/web' ? '' : `${webLine}`}`
      : chip.packageName === '@mushi-mushi/web'
      ? `Latest stable @mushi-mushi/web release ${chip.version} · Admin app ${__APP_VERSION__} · ${__BUILD_SHA__}. Your project's installed SDK is on Connect.`
      : chip.label === 'SDK update'
        ? `${chip.packageName} can update to ${chip.version}.${webLine}`
        : chip.label === 'SDK deprecated'
          ? `${chip.packageName} ${chip.version} is deprecated for this app.${webLine}`
          : chip.label === 'SDK unverified'
              ? `${chip.packageName} status could not be verified for this app yet (${chip.versionSource === 'installed' ? `installed ${chip.version}` : `published ${chip.version}; no installed version reported`}).${webLine}`
              : `${chip.packageName} ${chip.version} is the latest stable release for this app.${webLine}`
  // Hover opens the popover before the click lands, so a plain toggle closed
  // it again and the chip seemed to open nothing. A click right after a
  // hover-open keeps it open.
  const openedByHover = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  const cancelClose = useCallback(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [])
  const scheduleClose = useCallback(() => {
    cancelClose()
    closeTimer.current = setTimeout(() => setOpen(false), CLOSE_DELAY_MS)
  }, [cancelClose])
  useEffect(() => () => cancelClose(), [cancelClose])
  useEffect(() => {
    if (!open) openedByHover.current = false
  }, [open])

  // Click-outside + Escape handlers for keyboard / touch users. Hover
  // alone wouldn't dismiss for a focus-driven open, so we mirror the
  // dropdown pattern used by Org/Project switchers.
  useEffect(() => {
    if (!open) return
    function onPointerDown(e: MouseEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      setOpen(false)
      // Focus goes back to the chip, as in every header overlay (owner 2026-12-06).
      triggerRef.current?.focus()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const handleReadFull = () => {
    setOpen(false)
    whatsNew.openPanel()
  }

  return (
    <div
      ref={containerRef}
      className="relative inline-flex"
      onMouseEnter={() => {
        cancelClose()
        if (!open) openedByHover.current = true
        setOpen(true)
      }}
      onMouseLeave={scheduleClose}
      onBlurCapture={(e) => {
        // Tab out of the whole popover region → close. Focus moving from the
        // button into a link inside the popover keeps it open because
        // `e.relatedTarget` is still contained in `containerRef`. We don't
        // open on focus — the button is a real button, so the user must
        // click/Enter to activate, matching the WAI-ARIA `dialog` pattern
        // for buttons that toggle visibility (vs a tooltip-only role).
        if (!containerRef.current?.contains(e.relatedTarget as Node | null)) scheduleClose()
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (openedByHover.current) {
            openedByHover.current = false
            setOpen(true)
            return
          }
          setOpen((v) => !v)
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        // Starts with the words on the chip, "Latest stable 1.45.0, Admin 0.1.794" (WCAG 2.5.3,
        // Screens axe 2026-12-10); the package and what the chip opens follow.
        aria-label={
          waiting
            ? // Starts with the words on the chip (WCAG 2.5.3); "…" is not a word.
              `${chip.label}, Admin ${__APP_VERSION__}. SDK version loading. Versions and release notes${whatsNew.hasUnread ? ', new updates available' : ''}`
            : `${chip.label} ${chip.version}, Admin ${__APP_VERSION__}. ${chip.packageName} ${chipStatusWord} ${chip.version}. Versions and release notes${whatsNew.hasUnread ? ', new updates available' : ''}`
        }
        aria-busy={waiting || undefined}
        data-sdk-version={waiting ? 'loading' : chip.version}
        title={chipTitle}
        className={`group relative inline-flex min-w-0 max-w-full items-center gap-1.5 h-6 px-2 rounded-sm hover:bg-surface-overlay motion-safe:transition-[transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 ${
          open ? 'bg-surface-overlay' : ''
        }`}
      >
        {/* Compact (md..lg): SDK version only — the figure embedders watch. */}
        <span
          aria-hidden
          className="lg:hidden text-2xs tabular-nums leading-none"
          title={chip.packageName}
        >
          <span className={labelClass}>{chip.compactLabel} </span>
          <span className={verClass}>{shownVersion}</span>
        </span>
        {/* The compact span above is aria-hidden; these are the words the name starts with. */}
        <span
          className="hidden lg:inline text-2xs font-semibold leading-none"
          title={chipTitle}
        >
          <span className={labelClass}>{chip.label}</span>
        </span>
        {/* {' '} between the shown parts: axe joins side-by-side spans with no space
            ("Prerelease1.46.0"), which the name "Prerelease 1.46.0, Admin …" does not hold (live
            check of 0.1.835). The button is a flex box, so the space is not laid out. */}{' '}
        <span
          className="hidden lg:inline text-2xs tabular-nums leading-none"
          title={chip.packageName}
        >
          <span className={verClass}>{shownVersion}</span>
        </span>{' '}
        {/* The admin build number is a diagnostic, not a glance-value: it cost
            ~90px of permanent header width next to the SDK version embedders
            actually watch. Full detail stays one hover away in the popover
            ("Running mushimushi v…") and in this button's title. */}
        <span aria-hidden className="hidden 2xl:inline text-fg-faint/80 text-2xs leading-none">
          ·
        </span>
        <span
          className="hidden 2xl:inline text-2xs font-semibold leading-none"
          title="This admin console (Vite SPA) — not the customer-facing SDK"
        >
          <span className={ADMIN_LABEL}>Admin</span>
        </span>{' '}
        <span
          className="hidden 2xl:inline text-2xs tabular-nums leading-none"
          title="Admin console build"
        >
          <span className={ADMIN_VER}>{__APP_VERSION__}</span>
        </span>
        {whatsNew.hasUnread && (
          <span
            aria-hidden
            className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full bg-accent motion-safe:animate-pulse"
            title="New release notes"
          />
        )}
        {/* A text trigger with a chevron, like the team and app switchers (owner 2026-12-06). */}
        <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden className="shrink-0 text-fg-muted">
          <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        // One plain surface, at most 360 px (owner 2026-12-06, overlays): one summary line, What's new,
        // the packages as a name/version list, the pipelines as one row of links. No boxes inside it,
        // no scroll inside it, no explanatory sentences (the old "SDK = … Admin = …" are tooltips).
        <div
          role="dialog"
          aria-label="Version details and release notes"
          className={`${headerDropdownPanelClass} mt-1.5 w-[22.5rem] max-w-[calc(100vw-2rem)] space-y-3 p-3 tooltip-enter`}
        >
          <p className="text-xs text-fg" data-testid="version-summary" title={`Built ${formatStamp(__BUILD_TIME__) ?? __BUILD_DATE__} from ${__BUILD_SHA__}`}>
            <span title="This console">Admin</span> <span className="tabular-nums">{__APP_VERSION__}</span>
            <span className="text-fg-faint"> · </span>
            <span title={chip.packageName === '@mushi-mushi/react-native' ? `${chip.packageName} for this app` : `${chip.packageName} on npm, what you embed`}>SDK</span>{' '}
            <span className="tabular-nums">{shownVersion}</span>
            <span className="text-fg-faint"> · </span>
            {/* The SDK's state in words (the chip's colour alone said it before). */}
            <span data-testid="version-sdk-state">{SDK_STATE_WORD[chipStatusWord] ?? 'Not checked'}</span>
          </p>
          <button
            type="button"
            onClick={handleReadFull}
            className={`text-xs font-medium max-sm:inline-flex max-sm:min-h-10 max-sm:items-center ${whatsNew.hasUnread ? 'text-accent-foreground hover:text-accent' : 'text-fg-secondary hover:text-fg'} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 rounded-sm`}
            data-testid="version-whats-new"
          >
            What&apos;s new{whatsNew.unreadCount > 0 ? ` · ${whatsNew.unreadCount} unread` : ''} <span aria-hidden>→</span>
          </button>
          <section aria-label="Packages">
            <h3 className="mb-1 text-2xs font-semibold text-fg-secondary">Packages</h3>
            <dl className="grid grid-cols-2 gap-x-6" data-testid="version-packages">
              {shownPackageRows(latestWeb, latestRn, chip.packageName).map((row) => (
                <div key={row.name} className="flex items-baseline justify-between gap-2 py-0.5 text-2xs" title={row.hint}>
                  <dt className="min-w-0 truncate">
                    <a href={row.href} target="_blank" rel="noreferrer noopener" className="text-fg-secondary hover:text-fg hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
                      {row.name}
                    </a>
                  </dt>
                  <dd className="shrink-0 tabular-nums text-fg">{row.version}</dd>
                </div>
              ))}
            </dl>
            <a href={ALL_PACKAGES_HREF} target="_blank" rel="noreferrer noopener" className={`mt-1 inline-block text-2xs ${LINK}`} data-testid="version-all-packages">
              All packages <span aria-hidden>→</span>
            </a>
          </section>
          <nav aria-label="Pipelines" className="flex flex-wrap gap-x-3 gap-y-1 text-2xs" data-testid="version-pipelines">
            {PIPELINE_LINKS.map((link) => (
              <a key={link.href} href={link.href} target="_blank" rel="noreferrer noopener" title={link.hint} className={LINK}>
                {link.label}
              </a>
            ))}
          </nav>
        </div>
      )}
    </div>
  )
}


