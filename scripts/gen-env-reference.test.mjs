// Tests for the self-host environment-variable reference generator.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { defaultOf, driftProblems, mdxCell, parseTemplate, renderPage, templateNames } from './gen-env-reference.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// Same three templates scripts/gen-env-reference.mjs renders into the page.
const TEMPLATES = {
  functions: 'packages/server/.env.example',
  compose: 'deploy/.env.example',
  console: 'apps/admin/.env.example',
}
const ENV_PAGE = join(ROOT, 'apps/docs/content/self-hosting/environment.mdx')

/**
 * Anchor targets from the docs compiler (nextra's compileMdx, the pipeline
 * apps/docs/next.config.mjs runs on this .mdx page). remark-gfm has already
 * turned bare URLs into links by the time rehype sees the tree. Syntax
 * highlighting runs after this plugin and does not change those anchors.
 */
async function docsLinkTargets(markdown) {
  const requireFromDocs = createRequire(join(ROOT, 'apps/docs/package.json'))
  const compileJs = join(dirname(requireFromDocs.resolve('nextra/package.json')), 'dist/server/compile.js')
  const { compileMdx } = await import(pathToFileURL(compileJs).href)
  const hrefs = []
  await compileMdx(markdown, {
    defaultShowCopyCode: true,
    search: { codeblocks: false },
    staticImage: true,
    codeHighlight: false,
    filePath: ENV_PAGE,
    mdxOptions: {
      jsx: true,
      outputFormat: 'program',
      rehypePlugins: [() => (tree) => collectAnchors(tree, hrefs)],
    },
  })
  return hrefs
}

function collectAnchors(node, hrefs) {
  if (!node || typeof node !== 'object') return
  if (node.type === 'element' && node.tagName === 'a' && typeof node.properties?.href === 'string') hrefs.push(node.properties.href)
  if (Array.isArray(node.children)) for (const child of node.children) collectAnchors(child, hrefs)
}

function renderedEnvPage() {
  const parsed = {}
  for (const [id, file] of Object.entries(TEMPLATES)) parsed[id] = parseTemplate(readFileSync(join(ROOT, file), 'utf8'))
  return renderPage(parsed)
}

const TEMPLATE = `# =====
# Intro that is not a note
# =====

# --- Core ---
# MUSHI_INTERNAL_CALLER_SECRET=…   # Lets pg_cron call your functions
ANTHROPIC_API_KEY=sk-ant-x

# --- Code index (optional) ---
# Files one sweep fetches. Default: 300
# MUSHI_REPO_INDEX_SWEEP_RUN_FILES=300
`

describe('parseTemplate', () => {
  it('reads sections, notes, inline comments and optional (commented) variables', () => {
    const { sections } = parseTemplate(TEMPLATE)
    assert.deepEqual(sections.map((s) => s.title), ['Core', 'Code index (optional)'])
    const core = sections[0].groups[0].vars
    assert.deepEqual(core.map((v) => [v.name, v.optional, v.inline]), [
      ['MUSHI_INTERNAL_CALLER_SECRET', true, 'Lets pg_cron call your functions'],
      ['ANTHROPIC_API_KEY', false, ''],
    ])
    assert.deepEqual(sections[1].groups[0].note, ['Files one sweep fetches. Default: 300'])
    assert.deepEqual([...templateNames(TEMPLATE)], ['MUSHI_INTERNAL_CALLER_SECRET', 'ANTHROPIC_API_KEY', 'MUSHI_REPO_INDEX_SWEEP_RUN_FILES'])
  })
})

describe('defaultOf and mdxCell', () => {
  it('finds a stated default', () => {
    assert.equal(defaultOf('Files one sweep fetches. Default: 300'), '300')
    assert.equal(defaultOf('where they go (default: this project’s own api)'), 'this project’s own api')
    assert.equal(defaultOf('Default. Absent means sales'), null)
  })
  it('escapes MDX and table syntax outside code spans only', () => {
    assert.equal(mdxCell('a|b <x> {y} *z*'), 'a\\|b &lt;x&gt; &#123;y&#125; \\*z\\*')
    assert.equal(mdxCell('see `a|<b>`'), 'see `a\\|<b>`')
  })
})

describe('driftProblems', () => {
  const names = {
    functions: new Set(['ANTHROPIC_API_KEY', 'STALE_NAME']),
    compose: new Set(['JWT_SECRET']),
    console: new Set(['VITE_SUPABASE_URL']),
  }
  it('flags a read nobody documented, a documented name nobody reads, and skips platform builtins', () => {
    const problems = driftProblems(
      {
        fnReads: new Set(['ANTHROPIC_API_KEY', 'NEW_SECRET', 'SUPABASE_URL', 'NODE_ENV']),
        fnLiterals: new Set(['ANTHROPIC_API_KEY', 'NEW_SECRET']),
        adminReads: new Set(['VITE_SUPABASE_URL', 'VITE_NEW']),
        composeVars: new Set(['JWT_SECRET', 'EXTRA']),
      },
      names,
    )
    assert.deepEqual(problems, [
      'functions read NEW_SECRET but packages/server/.env.example does not list it',
      'packages/server/.env.example lists STALE_NAME but no function reads it',
      'the console reads VITE_NEW but apps/admin/.env.example does not list it',
      'deploy/docker-compose.yml reads ${EXTRA} but deploy/.env.example does not list it',
    ])
  })
})

describe('environment page links', () => {
  it('does not publish the private model server or the example domain as links', async () => {
    const page = renderedEnvPage()
    const hrefs = await docsLinkTargets(page)
    assert.equal(hrefs.some((href) => href.includes('ollama:11434')), false)
    assert.equal(hrefs.some((href) => href.includes('mushi.example.com')), false)
    assert.match(page, /`http:\/\/ollama:11434\/v1`/)
    assert.match(page, /`https:\/\/mushi\.example\.com`/)
  })

  it('the docs compiler links those urls when a table cell leaves them in prose', async () => {
    const hrefs = await docsLinkTargets('| What |\n| --- |\n| http://ollama:11434/v1 |\n| https://mushi.example.com/ |\n')
    assert.ok(hrefs.some((href) => href.startsWith('http://ollama:11434/v1')))
    assert.ok(hrefs.some((href) => href.includes('mushi.example.com')))
  })
})
