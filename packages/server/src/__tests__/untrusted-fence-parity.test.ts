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
const SOURCE = join(packages, 'server', 'supabase', 'functions', '_shared', 'untrusted-fence.ts')
const COPIES = [join(packages, 'cli', 'src', 'commands', 'untrusted-fence.ts'), join(packages, 'mcp', 'src', 'untrusted-fence.ts')]

describe('untrusted-fence.ts copies', () => {
  const source = readFileSync(SOURCE, 'utf8')

  it.each(COPIES)('%s matches the server helper byte for byte', (copy) => {
    expect(readFileSync(copy, 'utf8')).toBe(source)
  })

  it('names both copies in its header, so whoever edits it finds them', () => {
    expect(source).toContain('packages/cli/src/commands/untrusted-fence.ts')
    expect(source).toContain('packages/mcp/src/untrusted-fence.ts')
  })
})
