/** The story mapper's prompt. What the crawled pages say is data in a marked block. */
import { sanitizeForLLM } from '../_shared/sanitize.ts'
import { untrustedBlock, untrustedNote } from '../_shared/untrusted-fence.ts'

export interface CrawledPage {
  url: string
  title: string | null
  markdown: string
  testids: string[]
  apis: string[]
}

/** One text at a time, never the joined list: what one entry opens must not swallow the entries after it. */
const clean = (text: unknown) => sanitizeForLLM(String(text ?? '')).text
/** JSON with every text in it cleaned by itself. */
const json = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === 'string' ? clean(v) : v), 2)

/** At most 200 pages, each with a preview of 500 characters, 20 test ids and 15 addresses. */
const PAGES_MAX = 160_000

export function storyMapPrompt(pages: CrawledPage[], appName: string, baseUrl: string): string {
  const pageLines = pages.map(p => {
    const parts = [`route: ${clean(new URL(p.url).pathname) || '/'}`]
    if (p.title) parts.push(`  title: ${json(p.title)}`)
    if (p.testids.length) parts.push(`  testids: ${JSON.stringify(p.testids.map(clean))}`)
    if (p.apis.length) parts.push(`  apis: ${JSON.stringify(p.apis.map(clean))}`)
    parts.push(`  content_preview: ${json(p.markdown.slice(0, 500))}`)
    return parts.join('\n')
  })

  return `App: ${appName}
Base URL: ${baseUrl}

${untrustedNote(['content'])}

CRAWLED PAGES (${pages.length} pages discovered via live crawl):

${untrustedBlock('content', pageLines.join('\n\n'), { max: PAGES_MAX })}

Produce a complete inventory.yaml as JSON. Requirements:
- schema_version: "2.0"
- app: { id (slug), name, base_url }
- pages: array of page objects, one per route (min 1)
- user_stories: array of user story objects with id (slug), title, goal, persona, pages[] (refs to page ids)
- dependencies: { external: [] }

Wrap output in JSON with keys "inventory" and "rationale_by_story" (story id → reasoning).
Return ONLY the JSON object, optionally fenced with \`\`\`json.`
}

/** The coding agent's task: refine the draft against the code. The draft was made from the crawled pages. */
export function refineInventoryPrompt(inventory: unknown): string {
  return `Review the drafted inventory.yaml for this project and refine the user_stories based on the actual codebase. Open a draft PR with your suggested improvements.

${untrustedNote(['pipeline_output'])}

Draft inventory:
${untrustedBlock('pipeline_output', json(inventory), { max: 4000 })}`
}
