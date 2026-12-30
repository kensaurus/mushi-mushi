/**
 * FILE: apps/admin/src/components/rewards/tabs/activityMetadata.ts
 * PURPOSE: Readable labels for the Rewards activity feed. Event keys such as
 *   session_minute become words, a quest_completed:<uuid> action becomes the
 *   quest name, and a bare UUID is left out of the metadata line. The raw
 *   JSON stays in the contributor detail view only.
 */

export interface MetadataPair {
  key: string
  /** `minutes_today` → "minutes today", `pageUrl` → "page url". */
  label: string
  value: string
}

function humanizeMetadataKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function formatMetadataValue(value: unknown): string {
  if (value == null) return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(formatMetadataValue).join(', ')
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isBareUuid(value: unknown): boolean {
  return typeof value === 'string' && UUID_RE.test(value.trim())
}

/** Words for the keys the feed actually shows. Anything else is spaced out. */
const ACTION_LABELS: Record<string, string> = {
  session_minute: 'Session minute',
  screen_view_unique_per_day: 'New screen today',
  'report.submitted': 'Report submitted',
  'report.triaged': 'Report triaged',
  report_submit: 'Report submitted',
  report_confirmed: 'Report confirmed',
  report_fixed: 'Report fixed',
  report_dismissed: 'Report dismissed',
  comment_posted: 'Comment posted',
  app_launch: 'App opened',
  dom_screenshot_attached: 'Screenshot attached',
  element_selected: 'Element selected',
  element_select: 'Element selected',
  first_on_component: 'First on a component',
  first_on_component_sdk: 'First on a component',
  quest_completed: 'Quest completed',
  submit: 'Report submitted',
  confirmed: 'Confirmed',
  fixed: 'Fix is in the app',
  screenshot: 'Screenshot',
  dismissed: 'Dismissed',
}

function humanizeAction(action: string): string {
  const words = action.replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!words || isBareUuid(words)) return 'Activity'
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * The chip on a feed row. `quest_completed:<uuid>` uses the quest name from
 * metadata and never the id. The raw action stays on the element's title.
 */
export function activityActionLabel(
  action: string,
  metadata?: Record<string, unknown> | null,
): string {
  const raw = action.trim()
  if (/^quest_completed(?::[0-9a-f-]{36})?$/i.test(raw)) {
    const name = metadata?.quest_name
    const trimmed = typeof name === 'string' ? name.trim() : ''
    if (trimmed && !isBareUuid(trimmed)) return `Quest: ${trimmed}`
    return 'Quest completed'
  }
  const withoutId = raw.replace(/:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, '')
  // An app names its own actions, so `constructor` must not read a function off the table's prototype.
  const known = [withoutId, raw].find((k) => Object.hasOwn(ACTION_LABELS, k))
  return known ? ACTION_LABELS[known]! : humanizeAction(withoutId)
}

/** The bug report an activity is about, to open it; an id is no use to read. */
export function reportOfActivity(metadata: Record<string, unknown> | null | undefined): string | null {
  const id = metadata?.report_id ?? metadata?.reportId
  return typeof id === 'string' && isBareUuid(id) ? id.trim() : null
}

/** What a person can read in a feed row: no bare ids and not the channel it came by. The row's tooltip keeps both. */
export function readablePairs(metadata: Record<string, unknown> | null | undefined): MetadataPair[] {
  return metadataPairs(metadata).filter((p) => p.key !== 'source' && !isBareUuid(p.value))
}

export function metadataPairs(
  metadata: Record<string, unknown> | null | undefined,
): MetadataPair[] {
  if (!metadata || typeof metadata !== 'object') return []
  const pairs: MetadataPair[] = []
  const questName = metadata.quest_name
  const named = typeof questName === 'string' && questName.trim() !== '' && !isBareUuid(questName)
  for (const [key, value] of Object.entries(metadata)) {
    // The quest's name says what its id cannot. Any other id is the only thing the row has: it stays.
    if (key === 'quest_id' && named) continue
    pairs.push({
      key,
      label: humanizeMetadataKey(key),
      value: formatMetadataValue(value),
    })
  }
  return pairs
}
