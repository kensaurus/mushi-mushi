/**
 * FILE: apps/admin/src/components/members/AccessChangeList.tsx
 * PURPOSE: MB-106. What removing a teammate (or lowering their role to member or viewer) takes
 *          with it, read from GET /v1/org/:id/members/:userId/access-plan before the click:
 *          apps that move to the team's owner, keys they made that stop working, keys they made
 *          that also send reports (narrowed to sending reports and handed to the owner), and keys
 *          whose maker Mushi never recorded, each with its own revoke box (never revoked in bulk).
 */

import { usePageData } from '../../lib/usePageData'
import { consoleDate, pluralizeWithCount } from '../../lib/format'
import { HelpNote } from '../ui/HelpNote'
import { Checkbox } from '../ui/forms'

interface PlanKey {
  id: string
  label: string
  scopes: string[]
  last_used: string | null
  app: string | null
  also_sends_reports: boolean
}

export interface AccessPlan {
  available: boolean
  heir?: string | null
  apps_moving?: Array<{ id: string; name: string }>
  keys_revoked?: PlanKey[]
  keys_narrowed?: PlanKey[]
  keys_maker_unknown?: PlanKey[]
  keys_moving?: number
  app_rows_deleted?: Array<{ app: string; role: string }>
  appNames?: Record<string, string>
}

/** What a key does, in words, from its scopes. */
function keyUse(k: PlanKey): string {
  if (k.scopes.length > 0 && k.scopes.every((s) => s === 'videos:write')) return 'sends app videos from Lazycow'
  const writes = k.scopes.some((s) => s === 'mcp:write' || s === 'fixes:dispatch' || s === 'ops:write')
  const base = writes ? 'reads and changes reports from an editor, CLI or CI' : 'reads reports from an editor, CLI or CI'
  return k.also_sends_reports ? `${base}; also sends bug reports, which stop` : base
}

function KeyLine({ k, appNames }: { k: PlanKey; appNames: Record<string, string> }) {
  const app = k.app ? appNames[k.app] ?? 'an app' : 'every app it was limited to'
  // Only an app's check-in is recorded as a use, and these keys are for editors, the CLI and CI.
  const used = k.last_used ? `last used by an app ${consoleDate(k.last_used)}` : 'use not recorded'
  return (
    <span>
      <span className="text-fg">{k.label}</span> on {app}, {used}. It {keyUse(k)}.
    </span>
  )
}

export function AccessChangeList({
  orgId,
  userId,
  change,
  selfLeaving = false,
  ticked = [],
  onTickedChange,
}: {
  orgId: string
  userId: string
  change: 'remove' | 'demote'
  selfLeaving?: boolean
  /** Omitted when someone leaves: they are not asked about keys others may have made. */
  ticked?: string[]
  onTickedChange?: (ids: string[]) => void
}) {
  const { data, loading, error } = usePageData<AccessPlan>(
    `/v1/org/${orgId}/members/${userId}/access-plan?change=${change}`,
    { scope: 'none' },
  )
  if (loading && !data) return <p className="text-xs text-fg-muted">Checking what this changes…</p>
  if (error) return <p className="text-xs text-fg-muted">Mushi Mushi could not list what this changes. Keys this person made still stop working.</p>
  if (!data?.available) return null

  const names = data.appNames ?? {}
  const apps = data.apps_moving ?? []
  const revoked = data.keys_revoked ?? []
  const narrowed = data.keys_narrowed ?? []
  const unknown = selfLeaving || !onTickedChange ? [] : (data.keys_maker_unknown ?? [])
  const rows = data.app_rows_deleted ?? []
  const moving = data.keys_moving ?? 0
  const toggle = (id: string, on: boolean) =>
    onTickedChange?.(on ? [...new Set([...ticked, id])] : ticked.filter((x) => x !== id))

  const nothing = apps.length === 0 && revoked.length === 0 && narrowed.length === 0 && unknown.length === 0 && rows.length === 0 && moving === 0
  if (nothing) return <p className="text-xs text-fg-muted">No apps or keys change hands.</p>

  return (
    <div className="space-y-2 text-2xs text-fg-secondary">
      {apps.length > 0 && (
        <p>
          {pluralizeWithCount(apps.length, 'app')} they created ({apps.map((a) => a.name).join(', ')}) now belong
          {apps.length === 1 ? 's' : ''} to the team's owner.
        </p>
      )}
      {moving > 0 && (
        <p>
          {pluralizeWithCount(moving, 'key')} that acted as them now act{moving === 1 ? 's' : ''} as the team's owner, so
          bug reports keep arriving.
        </p>
      )}
      {revoked.length > 0 && (
        <div>
          <p>These keys they made stop working, with any editor sign-ins on them. Whatever uses them may stop:</p>
          <ul className="mt-1 list-disc pl-4 space-y-0.5">
            {revoked.map((k) => (
              <li key={k.id}><KeyLine k={k} appNames={names} /></li>
            ))}
          </ul>
        </div>
      )}
      {narrowed.length > 0 && (
        <div>
          <HelpNote>
            These keys they made also send bug reports. They keep sending reports, now as the team's owner, and can
            do nothing else:
          </HelpNote>
          <ul className="mt-1 list-disc pl-4 space-y-0.5">
            {narrowed.map((k) => (
              <li key={k.id}>
                <span className="text-fg">{k.label}</span> on {k.app ? names[k.app] ?? 'an app' : 'an app'},{' '}
                {k.last_used ? `last used by an app ${consoleDate(k.last_used)}` : 'not used by an app yet'}.
              </li>
            ))}
          </ul>
        </div>
      )}
      {rows.length > 0 && <p>Their own access to {pluralizeWithCount(rows.length, 'app')} in this team is removed.</p>}
      {unknown.length > 0 && (
        <div>
          <HelpNote>
            Mushi Mushi does not know who made these keys, so they keep working unless you tick them. Tick any this person
            may hold:
          </HelpNote>
          <div className="mt-1 space-y-1">
            {unknown.map((k) => (
              <div key={k.id} className="space-y-0.5">
                <Checkbox label={`Revoke ${k.label}`} checked={ticked.includes(k.id)} onChange={(on) => toggle(k.id, on)} />
                <p className="pl-5 text-fg-muted"><KeyLine k={k} appNames={names} /></p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
