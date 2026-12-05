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
 * Anchor targets after the public MDX compiler runs with GFM enabled.
 * remark-gfm is the pass that turns a bare URL into a link; a URL inside a
 * code span stays text. Syntax highlighting is not part of this pass.
 * Packages resolve from the docs site's Nextra install, through each
 * package's own export, so a moved Nextra build file does not break the test.
 */
async function mdxCompiler() {
  const requireFromDocs = createRequire(join(ROOT, 'apps/docs/package.json'))
  const requireFromNextra = createRequire(requireFromDocs.resolve('nextra/package.json'))
  const mdxEntry = requireFromNextra.resolve('@mdx-js/mdx')
  const gfmEntry = requireFromNextra.resolve('remark-gfm')
  const { compile } = await import(pathToFileURL(mdxEntry).href)
  const remarkGfm = (await import(pathToFileURL(gfmEntry).href)).default
  return { compile, remarkGfm, mdxEntry, gfmEntry }
}

async function docsLinkTargets(markdown) {
  const { compile, remarkGfm } = await mdxCompiler()
  const hrefs = []
  await compile(markdown, {
    format: 'mdx',
    remarkPlugins: [remarkGfm],
    rehypePlugins: [() => (tree) => collectAnchors(tree, hrefs)],
  })
  return hrefs
}

function packageNameOf(entry) {
  let dir = dirname(entry)
  for (;;) {
    try {
      return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name
    } catch {
      const parent = dirname(dir)
      if (parent === dir) throw new Error(`no package.json above ${entry}`)
      dir = parent
    }
  }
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

/** A link's host name, or '' for a relative or malformed href. */
function hostOf(href) {
  try {
    return new URL(href).hostname
  } catch {
    return ''
  }
}

describe('environment page links', () => {
  it('does not publish the private model server or the example domain as links', async () => {
    const generated = renderedEnvPage()
    const checkedIn = readFileSync(ENV_PAGE, 'utf8').replace(/\r\n/g, '\n')
    assert.equal(checkedIn, generated)
    const hrefs = await docsLinkTargets(checkedIn)
    assert.equal(hrefs.some((href) => href.includes('ollama:11434')), false)
    assert.equal(hrefs.some((href) => hostOf(href) === 'mushi.example.com'), false)
    assert.match(checkedIn, /`http:\/\/ollama:11434\/v1`/)
    assert.match(checkedIn, /`https:\/\/mushi\.example\.com`/)
  })

  it('the docs compiler links those urls when a table cell leaves them in prose', async () => {
    const hrefs = await docsLinkTargets('| What |\n| --- |\n| http://ollama:11434/v1 |\n| https://mushi.example.com/ |\n')
    assert.ok(hrefs.some((href) => href.startsWith('http://ollama:11434/v1')))
    assert.ok(hrefs.some((href) => hostOf(href) === 'mushi.example.com'))
  })

  it('resolves the MDX compiler and the GFM plugin from their package exports', async () => {
    const { mdxEntry, gfmEntry } = await mdxCompiler()
    assert.equal(packageNameOf(mdxEntry), '@mdx-js/mdx')
    assert.equal(packageNameOf(gfmEntry), 'remark-gfm')
    const source = readFileSync(fileURLToPath(import.meta.url), 'utf8')
    assert.equal(source.includes(['dist', 'server', 'compile.js'].join('/')), false)
  })
})
