/**
 * The proposal's prompt. Page titles, summaries and ids come from the app's SDK, so they are
 * data in a marked block; so is the current inventory, which was made from them.
 */
import type { Inventory } from '../_shared/inventory.ts'
import { sanitizeForLLM } from '../_shared/sanitize.ts'
import { untrustedBlock, untrustedNote } from '../_shared/untrusted-fence.ts'

export interface ObservedRoute {
  route: string
  latest_title: string | null
  latest_dom_summary: string | null
  observation_count: number
  observed_testids: string[]
  observed_apis: string[]
  observed_query_keys: string[]
  distinct_users: number
  last_seen_at: string
  first_seen_at: string
}

/** One text at a time, never the joined list: what one entry opens must not swallow the entries after it. */
const clean = (text: unknown) => sanitizeForLLM(String(text ?? '')).text
/** JSON with every text in it cleaned by itself. */
const json = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === 'string' ? clean(v) : v), 2)

/** 80 routes, each with a title, a summary, 30 test ids and 20 addresses. */
const OBSERVATIONS_MAX = 160_000

export function inventoryPrompt(observations: ObservedRoute[], current: Inventory | null, app: { id: string; name: string; baseUrl: string }): string {
  const obsLines = observations.map((o) => {
    const parts: string[] = []
    parts.push(`route: ${clean(o.route)}`)
    if (o.latest_title) parts.push(`  title: ${json(o.latest_title)}`)
    if (o.latest_dom_summary) parts.push(`  summary: ${json(o.latest_dom_summary)}`)
    if (o.observed_testids.length) parts.push(`  testids: ${JSON.stringify(o.observed_testids.slice(0, 30).map(clean))}`)
    if (o.observed_apis.length) parts.push(`  apis: ${JSON.stringify(o.observed_apis.slice(0, 20).map(clean))}`)
    if (o.distinct_users > 0) parts.push(`  users_seen: ${o.distinct_users}`)
    parts.push(`  observations: ${o.observation_count}`)
    return parts.join('\n')
  })

  const currentSection = current
    ? `\nCURRENT INVENTORY (preserve where compatible — don't drop existing user_story ids unless the route is no longer observed):\n${untrustedBlock('pipeline_output', json(current), { max: 8000 })}\n`
    : ''

  return `App: ${app.name} (${app.id})
Base URL: ${app.baseUrl}

${untrustedNote(current ? ['content', 'pipeline_output'] : ['content'])}

OBSERVATIONS (last 30 days, from @mushi-mushi/web SDK with discoverInventory: true):

${untrustedBlock('content', obsLines.join('\n\n'), { max: OBSERVATIONS_MAX })}
${currentSection}
Produce a complete inventory.yaml object as JSON. Wrap the inventory under \`inventory\` and the per-story rationale under \`rationale_by_story\` (keys are story ids).`
}
