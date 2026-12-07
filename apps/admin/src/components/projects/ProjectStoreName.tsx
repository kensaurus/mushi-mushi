/**
 * The app's name as its store listings give it, under the name on Your apps
 * (ADR 0126). Owner, 2026-12-06: "shouldnt mushi console have the feature or
 * option to update the name automaticaly?" after "help her take photo" became
 * "Cheezu" in the stores.
 *
 * Shows nothing until a store title is known (the daily icon lookup reads
 * them). "Use <name>" renames now through the same PATCH as Rename; "Follow
 * the store name" renames on the next store title change. Off by default, and
 * owners and admins only (the server answers 403 to anyone else).
 */

import { Btn, Toggle } from '../ui'
import { useUpdateProject } from '../../lib/useUpdateProject'
import { canDeleteProject, type Project } from './project-models'

const STORE_LABEL = { google_play: 'Google Play', app_store: 'App Store' } as const

export function ProjectStoreName({ project, onChanged }: { project: Project; onChanged: () => void }) {
  const { update, setFollowsStore, updating } = useUpdateProject({ onUpdated: onChanged })
  const titles = project.store_names ?? {}
  const seen = (['google_play', 'app_store'] as const).filter((s) => titles[s])
  if (seen.length === 0 || !canDeleteProject(project)) return null
  const suggestions = project.store_name_suggestions ?? []
  const follows = project.name_follows_store === true
  const where = seen.map((s) => `${STORE_LABEL[s]}: ${titles[s]}`).join('\n')

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-fg-secondary" data-testid={`project-store-name-${project.id}`}>
      {suggestions.length > 0 && (
        <span className="inline-flex flex-wrap items-center gap-1.5" title={where}>
          <span>The store calls it</span>
          {suggestions.map((name) => (
            <Btn kind="save"
              key={name}
              size="sm"
              variant="ghost"
              disabled={updating}
              onClick={() => void update(project.id, name)}
              aria-label={`Rename ${project.name} to ${name}`}
              title={`Rename to ${name}. The slug and URLs stay the same.`}
            >
              Use {name}
            </Btn>
          ))}
        </span>
      )}
      <span title={where}>
        <Toggle
          label="Follow the store name"
          ariaLabel={`Follow the store name for ${project.name}`}
          checked={follows}
          disabled={updating}
          onChange={(next) => void setFollowsStore(project.id, next)}
          tooltip="When a store title changes, this app is renamed to it. Nothing changes until then."
        />
      </span>
    </div>
  )
}
