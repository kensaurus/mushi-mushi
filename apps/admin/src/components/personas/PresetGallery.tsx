/**
 * FILE: apps/admin/src/components/personas/PresetGallery.tsx
 * PURPOSE: The persona presets (ADR 0073), one line each, to add in one click: its picture, its
 *          name, who it is, what it holds and needs, and Add; two to a line where there is room. Saved, a preset is an ordinary persona the app can change.
 */

import { Btn } from '../ui'
import type { PersonaPreset, PersonaPresetId } from '../../lib/personas'
import { PersonaAvatar, PersonaTraits } from './PersonaAvatar'

export function PresetGallery({
  presets,
  canAdd,
  adding,
  onAdd,
}: {
  presets: readonly PersonaPreset[]
  /** False for a viewer, or when the app keeps as many personas as it may. */
  canAdd: boolean
  /** The preset being added right now. */
  adding: PersonaPresetId | null
  onAdd: (id: PersonaPresetId) => void
}) {
  return (
    <div className="@container min-w-0">
    <ul className="grid grid-cols-1 gap-x-10 @4xl:grid-cols-2" aria-label="Presets">
      {presets.map((p) => (
        <li key={p.id} className="group flex min-w-0 items-center gap-3 border-b border-rule-subtle py-2.5" data-testid="persona-preset">
          <PersonaAvatar persona={p} size="md" decorative bare />
          <div className="min-w-0 flex-1">
            <h4 className="text-base font-semibold text-fg">{p.name}</h4>
            <p className="text-sm text-pretty text-fg-secondary">{p.blurb}</p>
            <PersonaTraits persona={p} />
          </div>
          {canAdd && (
            <Btn
              kind="save"
              glyph="plus"
              size="sm"
              variant="ghost"
              className="shrink-0 max-sm:min-h-11"
              onClick={() => onAdd(p.id)}
              loading={adding === p.id}
              disabled={adding != null && adding !== p.id}
              aria-label={`Add ${p.name}`}
            >
              Add
            </Btn>
          )}
        </li>
      ))}
    </ul>
    </div>
  )
}
