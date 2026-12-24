/**
 * FILE: apps/admin/src/components/personas/PresetGallery.tsx
 * PURPOSE: The persona presets (ADR 0073), one line each, to add in one click: its picture, its
 *          name, who it is and Add. Saved, a preset is an ordinary persona the app can change.
 */

import { Btn } from '../ui'
import { DEVICE_LABEL, EXPERTISE_SHORT, NEED_LABEL, sortNeeds, type PersonaPreset, type PersonaPresetId } from '../../lib/personas'
import { PersonaAvatar } from './PersonaAvatar'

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
    <ul className="divide-y divide-rule-subtle" aria-label="Presets">
      {presets.map((p) => (
        <li key={p.id} className="group flex min-w-0 items-center gap-3 py-2.5" data-testid="persona-preset">
          <PersonaAvatar persona={p} size="md" decorative />
          <div className="min-w-0 flex-1">
            <h4 className="text-sm font-semibold text-fg">{p.name}</h4>
            <p className="text-sm text-pretty text-fg-secondary">{p.blurb}</p>
            <p className="text-xs text-fg-secondary">{[DEVICE_LABEL[p.device], p.locale, EXPERTISE_SHORT[p.expertise], ...sortNeeds(p.accessibility).map((n) => NEED_LABEL[n])].join(' · ')}</p>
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
  )
}
