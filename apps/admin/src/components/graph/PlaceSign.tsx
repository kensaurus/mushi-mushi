/**
 * FILE: apps/admin/src/components/graph/PlaceSign.tsx
 * PURPOSE: The sign for a place a report names, the same beside one group, on the map and in its key.
 */

import type { GroupPlace } from '../../lib/bugGroups'
import { IconCatalog, IconGlobe } from '../icons'

export const PLACE_WORD: Record<GroupPlace['kind'], string> = { part: 'Part of the app', page: 'Page' }

export function PlaceSign({ kind }: { kind: GroupPlace['kind'] }) {
  return kind === 'part'
    ? <IconCatalog size={14} className="shrink-0 text-accent-foreground" />
    : <IconGlobe size={14} className="shrink-0 text-ok-foreground" />
}
