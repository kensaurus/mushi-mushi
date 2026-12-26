/**
 * FILE: apps/admin/src/components/home/AccessCard.tsx
 * PURPOSE: Who and what can reach this app: its repo, its people, the SDK
 *          version against the latest, its keys (label and last use only,
 *          never a key) and where its logs are.
 */

import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, RelativeTime, Section, type BadgeTone } from '../ui'
import { initialsOf, type HomeAccess, type HomeSection, type SdkFreshness } from '../../lib/projectHome'
import { HomeSectionBody } from './HomeSectionBody'
import { BrandIcon } from '../ui/BrandIcon'
import { groupHomeKeys, type GroupedKey } from '../../lib/homeView'
import { AHEAD_OF_STABLE_TEXT, aheadOfStable } from '../../lib/sdkVersionCompare'
import { appKeysHref, appMintKeyHref } from '../../lib/projectKeys'

const SDK_TONE: Record<SdkFreshness, { tone: BadgeTone; text: string }> = {
  'up-to-date': { tone: 'ok', text: 'Up to date' },
  outdated: { tone: 'warn', text: 'Update available' },
  deprecated: { tone: 'danger', text: 'No longer supported' },
  unknown: { tone: 'neutral', text: 'Version not seen yet' },
}

/** A version newer than the latest stable (a -next prerelease): never a bare "Up to date" (lead's walk, 2026-12-10). */
const AHEAD = { tone: 'ok' as BadgeTone, text: AHEAD_OF_STABLE_TEXT }

/** @internal Exported for tests. The SDK chip: ahead of stable wins over the server's verdict. */
export function sdkChip(sdk: Pick<HomeAccess['sdk'], 'version' | 'latest' | 'status'>): { tone: BadgeTone; text: string } {
  return sdk.status !== 'deprecated' && aheadOfStable(sdk.version, sdk.latest) ? AHEAD : SDK_TONE[sdk.status]
}

const KIND_LABEL = { sdk: 'SDK', mcp: 'Editor (MCP)', other: 'Other' } as const

interface Props {
  section: HomeSection<HomeAccess>
  /** The plan includes the audit log (enterprise). */
  auditLog: boolean
  /** False on an app with no fix yet: "Fix history" would open an empty list. */
  showFixHistory?: boolean
  /** False on an app with no visits yet: "User activity" would open an empty list. */
  showUserActivity?: boolean
  /** Needs you already has the button to Connect (an SDK update): the version chip stays a label. */
  sdkLinkElsewhere?: boolean
}

export function AccessCard({ section, auditLog, sdkLinkElsewhere = false, showFixHistory = true, showUserActivity = true }: Props) {
  const mayMakeKeys = mayManageActiveOrg(useEntitlements().projectRole)
  return (
    <Section title="Access and details" id="home-access">
      <HomeSectionBody section={section} what="access and details" notConnectedText="No details yet.">
        {(a) => (
          <dl className="space-y-3 text-sm" data-testid="home-access">
            <Row term="Repo">
              {a.repo ? (
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <BrandIcon brand="github" size={14} decorative className="shrink-0 text-fg" />
                  <a href={a.repo.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-link hover:underline max-sm:leading-10">
                    {a.repo.url.replace(/^https?:\/\/(www\.)?github\.com\//, '')} ↗
                  </a>
                  {a.repo.branch && <Badge tone="neutral">{a.repo.branch}</Badge>}
                </span>
              ) : (
                // The CI light carries "Connect GitHub"; a second button here was the same place (ADR 0069).
                <span className="text-xs text-fg-muted">Not connected yet</span>
              )}
            </Row>
            <Row term="People">
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="flex -space-x-1.5">
                  {a.members.people.map((m, i) => (
                    <Avatar key={`${m.name}-${i}`} name={m.name} url={m.avatarUrl} role={m.role} />
                  ))}
                </span>
                <Link to="/team?view=members" className="text-xs text-link hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
                  {a.members.total} {a.members.total === 1 ? 'person' : 'people'}
                </Link>
              </span>
            </Row>
            <Row term="SDK">
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                {/* With no version yet the chip says it once ("Version not seen yet"). */}
                {a.sdk.version && <span className="font-mono text-xs text-fg">{`${a.sdk.package ?? 'SDK'} ${a.sdk.version}`}</span>}
                {a.sdk.latest && (a.sdk.status !== 'up-to-date' || aheadOfStable(a.sdk.version, a.sdk.latest)) && <span className="text-xs text-fg-muted">latest stable {a.sdk.latest}</span>}
                {sdkLinkElsewhere ? (
                  <Badge tone={sdkChip(a.sdk).tone}>{sdkChip(a.sdk).text}</Badge>
                ) : (
                  <Link to="/connect" className="max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
                    <Badge tone={sdkChip(a.sdk).tone}>{sdkChip(a.sdk).text}</Badge>
                  </Link>
                )}
              </span>
            </Row>
            <Row term="Keys">
              {!a.keysReadable ? (
                <span className="text-xs text-danger-foreground">Could not read the keys just now.</span>
              ) : a.keys.length === 0 ? (
                mayMakeKeys ? <Link to={appMintKeyHref(a.projectId)} className="text-link hover:underline">Create a key</Link> : <span className="text-xs text-fg-muted">None yet</span>
              ) : (
                <KeyList keys={a.keys} keysTotal={a.keysTotal} projectId={a.projectId} mayManage={mayMakeKeys} />
              )}
            </Row>
            {/* On a new app the logs are empty and the sidebar reaches them anyway (ADR 0069). */}
            {(showFixHistory || showUserActivity || auditLog) && (
              <Row term="Logs">
                <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  {showFixHistory && <Link to="/fixes" className="text-link hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">Fix history</Link>}
                  {showUserActivity && <Link to="/portfolio?view=users" className="text-link hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">User activity</Link>}
                  {auditLog && <Link to="/team?view=audit" className="text-link hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">Audit log</Link>}
                </span>
              </Row>
            )}
            <Row term="Created">
              <span className="text-xs text-fg-secondary">
                <RelativeTime value={a.createdAt} />
              </span>
            </Row>
          </dl>
        )}
      </HomeSectionBody>
    </Section>
  )
}

function namesOf(keys: readonly GroupedKey[]): string {
  return keys.map((k) => `${k.label}${k.count > 1 ? ` ×${k.count}` : ''}`).join(', ')
}

function KeyList({ keys, keysTotal, projectId, mayManage }: { keys: HomeAccess['keys']; keysTotal: number; projectId: string; mayManage: boolean }) {
  const g = groupHomeKeys(keys)
  return (
    <ul className="space-y-1">
      {g.used.map((k) => (
        <li key={`${k.label}-${k.kind}`} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs" data-meta>
          <span className="min-w-0 truncate text-fg">
            {k.label}
            {k.count > 1 && <span className="ml-1 text-fg-muted">×{k.count}</span>}
          </span>
          <Badge tone="neutral">{KIND_LABEL[k.kind]}</Badge>
          {k.lastUsedAt && (
            <span className="whitespace-nowrap text-fg-muted">
              used <RelativeTime value={k.lastUsedAt} />
            </span>
          )}
        </li>
      ))}
      {/* Never-used keys on one line: "never used" ×3 was one fact three times (round-2 sweep 2026-11-18). */}
      {g.unused.length > 0 && (
        <li className="text-xs text-fg-muted" data-meta data-testid="home-keys-unused">
          <span className="text-fg-secondary">{g.unused.length} never used:</span>{' '}
          {namesOf(g.unused)}
        </li>
      )}
      {g.unrecorded.length > 0 && (
        <li className="text-xs text-fg-muted" data-meta data-testid="home-keys-unrecorded">
          <span className="text-fg-secondary">Not for an app, use not recorded:</span>{' '}
          {namesOf(g.unrecorded)}
        </li>
      )}
      {/* A key is revoked in the app's key list, so the way there is always shown. */}
      {keysTotal > 0 && (
        <li>
          <Link to={appKeysHref(projectId)} className="text-xs text-link hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
            {keysTotal > keys.length ? `All ${keysTotal} keys →` : mayManage ? 'Revoke or replace a key →' : 'See the keys →'}
          </Link>
        </li>
      )}
    </ul>
  )
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1 sm:grid-cols-4 sm:gap-3">
      <dt className="text-2xs font-semibold text-fg-secondary sm:pt-0.5">{term}</dt>
      <dd className="min-w-0 sm:col-span-3">{children}</dd>
    </div>
  )
}

function Avatar({ name, url, role }: { name: string | null; url: string | null; role: string }) {
  const label = `${name ?? 'Someone'} (${role})`
  if (url) return <img src={url} alt={label} title={label} className="h-7 w-7 rounded-full border-2 border-surface-raised object-cover" loading="lazy" />
  return (
    <span title={label} aria-label={label} role="img" className="inline-flex h-7 w-7 items-center justify-center rounded-full border-2 border-surface-raised bg-surface-overlay text-2xs font-semibold text-fg-secondary">
      {initialsOf(name)}
    </span>
  )
}

