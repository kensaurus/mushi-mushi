/**
 * FILE: apps/admin/src/components/releases/ReleasePeopleTab.tsx
 * PURPOSE: Who reported this release's fixes and whether they were told: one
 *          row a person with an initial, how many fixes, and a mark. Below,
 *          the console feedback a draft can credit.
 */

import type { Person } from '../../lib/releaseDrawerView'
import { IconMembers } from '../icons'
import { StatusPill } from '../signal/StatusMark'

export function ReleasePeopleTab({ people, published }: { people: readonly Person[]; published: boolean }) {
  if (people.length === 0) {
    return (
      <p className="flex items-center gap-2 text-xs text-fg-muted">
        <IconMembers size={16} aria-hidden />
        No reporter to credit in this release.
      </p>
    )
  }
  return (
    <ul role="list" aria-label="People credited" className="divide-y divide-rule-subtle border-y border-rule-subtle" data-testid="release-people">
      {people.map((p, i) => (
        <li key={p.key} className="ci-rise flex items-center gap-2.5 py-2" style={{ animationDelay: `${i * 40}ms` }}>
          <span aria-hidden className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-overlay text-xs font-semibold text-fg">
            {p.name.trim().charAt(0).toUpperCase() || '?'}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-fg">{p.name}</span>
            <span className="block text-xs text-fg-secondary">{p.roles.join(' · ')}{p.count > 1 ? ` · ${p.count} fixes` : ''}</span>
          </span>
          <StatusPill
            status={p.told ? 'passed' : published ? 'waiting' : 'idle'}
            label={p.told ? 'Told' : published ? 'Not told yet' : 'Told when you publish'}
          />
        </li>
      ))}
    </ul>
  )
}
