/**
 * FILE: apps/admin/src/components/personas/PersonaChips.tsx
 * PURPOSE: Who a persona is, in chips: device, language, how much they know and each need.
 */

import { Badge } from '../ui'
import { DEVICE_LABEL, EXPERTISE_SHORT, NEED_LABEL, sortNeeds, type PersonaFields } from '../../lib/personas'

export function PersonaChips({ persona, className = '' }: { persona: Pick<PersonaFields, 'device' | 'locale' | 'expertise' | 'accessibility'>; className?: string }) {
  return (
    <ul className={`flex flex-wrap gap-1 ${className}`} aria-label="Who they are">
      <li>
        <Badge tone="neutral">{DEVICE_LABEL[persona.device]}</Badge>
      </li>
      <li>
        <Badge tone="neutral">{persona.locale}</Badge>
      </li>
      <li>
        <Badge tone="neutral">{EXPERTISE_SHORT[persona.expertise]}</Badge>
      </li>
      {sortNeeds(persona.accessibility).map((n) => (
        <li key={n}>
          <Badge tone="accent">{NEED_LABEL[n]}</Badge>
        </li>
      ))}
    </ul>
  )
}
