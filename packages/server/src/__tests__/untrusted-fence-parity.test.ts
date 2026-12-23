/**
 * untrusted-fence.ts is copied byte for byte into the CLI and the stdio MCP
 * server (each package ships on its own, with no shared runtime package).
 * A fix to one copy that misses the others would leave a prompt builder on
 * an older fence, so any difference fails here.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const packages = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SHARED = join(packages, 'server', 'supabase', 'functions', '_shared')

/** Server helper → its byte copies, as repo paths (the helper's header names each one). */
const HELPERS: Record<string, string[]> = {
  'untrusted-fence.ts': ['packages/cli/src/commands/untrusted-fence.ts', 'packages/mcp/src/untrusted-fence.ts'],
  // The structured copy of an MCP tool result: the same cleaning, plus its notice.
  'tool-result-data.ts': ['packages/mcp/src/tool-result-data.ts'],
  // The same idea for the AI-generated label, line and trailer.
  'ai-disclosure.ts': ['packages/cli/src/commands/ai-disclosure.ts'],
  // And for how a report's or a model's text is shown on other services.
  'outbound-text.ts': ['packages/cli/src/commands/outbound-text.ts', 'packages/ux/src/outbound-text.ts', 'packages/agents/src/outbound-text.ts'],
}

describe.each(Object.entries(HELPERS))('%s copies', (name, copies) => {
  const source = readFileSync(join(SHARED, name), 'utf8')

  it.each(copies)('%s matches the server helper byte for byte', (copy) => {
    expect(readFileSync(join(packages, '..', copy), 'utf8')).toBe(source)
  })

  it('names every copy in its header, so whoever edits it finds them', () => {
    for (const copy of copies) expect(source).toContain(copy)
  })
})
