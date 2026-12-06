#!/usr/bin/env node
/**
 * Generate the MCP tool reference from the running server's tools/list.
 *
 *   pnpm gen:mcp-tools-doc
 *   pnpm gen:mcp-tools-doc --check   # fail if a generated file is stale
 *
 * Builds the real server from packages/mcp/dist (build it first:
 * `pnpm --filter @mushi-mushi/mcp build`), connects an in-memory client and
 * asks it for tools/list, the same answer an editor gets. So the parameters
 * (inputSchema), the hints (annotations) and the output-schema flag come from
 * the code that serves them, never from prose. No network: the server's fetch
 * is a stub and no tool is called.
 *
 * Writes:
 *   apps/docs/content/sdks/mcp-tools.mdx   the page, grouped by toolset
 *   apps/docs/public/mcp-tools.json        the same data for machines
 *
 * Slug stays `/sdks/mcp-tools` (dot-free: a `.generated` slug 404'd on the docs CDN).
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const MCP = path.join(ROOT, 'packages/mcp')
const OUT_PAGE = path.join(ROOT, 'apps/docs/content/sdks/mcp-tools.mdx')
const OUT_JSON = path.join(ROOT, 'apps/docs/public/mcp-tools.json')
const CHECK_MODE = process.argv.includes('--check')

const fromDist = (file) => import(pathToFileURL(path.join(MCP, 'dist', file)).href)
const mcpRequire = createRequire(path.join(MCP, 'package.json'))
const fromSdk = (spec) => import(pathToFileURL(mcpRequire.resolve(spec)).href)

/** Every tool the server lists, with the catalog's scope and the toolset it belongs to. */
async function listTools() {
  const [{ createMushiServer }, catalog, groups, { Client }, { InMemoryTransport }] = await Promise.all([
    fromDist('server.js'),
    fromDist('catalog.js'),
    fromDist('feature-groups.js'),
    fromSdk('@modelcontextprotocol/sdk/client/index.js'),
    fromSdk('@modelcontextprotocol/sdk/inMemory.js'),
  ])
  const server = createMushiServer({
    version: '0.0.0-docs',
    apiEndpoint: 'https://api.invalid/functions/v1/api',
    apiKey: 'docs-generator-not-a-key',
    fetch: async () => new Response('{"ok":false}', { status: 503 }),
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'gen-mcp-tools-doc', version: '0.0.0' }, { capabilities: {} })
  await server.connect(serverSide)
  await client.connect(clientSide)
  const listed = []
  let cursor
  do {
    const page = await client.listTools(cursor ? { cursor } : {})
    listed.push(...page.tools)
    cursor = page.nextCursor
  } while (cursor)
  await client.close()

  const catalogTools = [...(catalog.TOOL_CATALOG ?? []), ...(catalog.TDD_TOOL_CATALOG ?? []), ...(catalog.CODEBASE_TOOL_CATALOG ?? [])]
  const scopeOf = new Map(catalogTools.map((t) => [t.name, t.scope ?? 'mcp:read']))
  const core = new Set(groups.PRESET_TOOLS?.core ?? [])
  const tools = listed
    .map((t) => ({
      name: t.name,
      title: t.title ?? t.annotations?.title ?? t.name,
      description: t.description ?? '',
      scope: scopeOf.get(t.name) ?? 'mcp:read',
      toolset: groups.TOOL_FEATURE_MAP[t.name] ?? 'other',
      inCore: core.has(t.name),
      annotations: {
        readOnlyHint: t.annotations?.readOnlyHint ?? null,
        destructiveHint: t.annotations?.destructiveHint ?? null,
        idempotentHint: t.annotations?.idempotentHint ?? null,
        openWorldHint: t.annotations?.openWorldHint ?? null,
      },
      inputSchema: t.inputSchema ?? { type: 'object' },
      hasOutputSchema: Boolean(t.outputSchema),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return {
    tools,
    resources: catalog.RESOURCE_CATALOG ?? [],
    prompts: catalog.PROMPT_CATALOG ?? [],
    defaultGroups: [...groups.DEFAULT_FEATURE_GROUPS],
    order: [...groups.ALL_FEATURE_GROUPS],
  }
}

/**
 * Escape a value for a Markdown/MDX table cell: one line, backslashes first, then
 * the pipe, `{` and `<` (MDX would read those as an expression or a JSX tag).
 */
function esc(cell) {
  return String(cell ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\{/g, '\\{')
    .replace(/</g, '\\<')
    .trim()
}

/** `reportId*`, `limit` — required parameters carry a `*`. */
function paramsCell(schema) {
  const props = Object.keys(schema?.properties ?? {})
  if (!props.length) return '—'
  const required = new Set(schema.required ?? [])
  return props.map((p) => `\`${p}${required.has(p) ? '*' : ''}\``).join(', ')
}

/** Plain words for the annotations an editor uses to decide whether to ask first. */
function hintsCell(a) {
  const words = []
  if (a.readOnlyHint === true) words.push('read-only')
  if (a.destructiveHint === true) words.push('destructive')
  if (a.idempotentHint === true) words.push('idempotent')
  if (a.openWorldHint === true) words.push('reaches outside Mushi Mushi')
  return words.join(', ') || '—'
}

function renderPage({ tools, resources, prompts, defaultGroups, order }) {
  const byToolset = new Map()
  for (const t of tools) {
    if (!byToolset.has(t.toolset)) byToolset.set(t.toolset, [])
    byToolset.get(t.toolset).push(t)
  }
  const sections = [...order, ...[...byToolset.keys()].filter((g) => !order.includes(g))].filter((g) => byToolset.has(g))
  const coreCount = tools.filter((t) => t.inCore).length
  let out = `---
title: MCP tools reference
description: Every tool, resource and prompt the Mushi Mushi MCP server exposes to Cursor, Claude Code and other editors, with its parameters, scope and hints.
---

import { Callout } from 'nextra/components'

# MCP tools reference

<Callout type="warning">
  Auto-generated from the server's own \`tools/list\` answer by \`scripts/gen-mcp-tools-doc.mjs\`. Do not edit by hand — run \`pnpm gen:mcp-tools-doc\`.
</Callout>

**${tools.length} tools** · **${resources.length} resources** · **${prompts.length} prompts**

A new connection starts with the \`${esc(defaultGroups.join(', '))}\` preset: the ${coreCount} tools marked **core** below. \`find_tools\` searches the rest and \`enable_toolset\` turns a toolset on. To choose toolsets yourself, set \`MUSHI_FEATURES\`, or \`?features=\` on the hosted server; \`all\` turns every one on.

Parameters marked \`*\` are required. A write tool needs an \`mcp:write\` key. Hints come from each tool's annotations, which an editor uses to decide whether to ask you first. The full input schema of every tool is in [mcp-tools.json](https://kensaur.us/mushi-mushi/docs/mcp-tools.json).
`
  for (const g of sections) {
    out += `\n## \`${esc(g)}\` toolset\n\n| Tool | Scope | What it does | Parameters | Hints |\n|------|-------|--------------|------------|-------|\n`
    for (const t of byToolset.get(g)) {
      const name = `\`${esc(t.name)}\`${t.inCore ? ' **core**' : ''}`
      out += `| ${name} | \`${esc(t.scope)}\` | ${esc(t.description)} | ${paramsCell(t.inputSchema)} | ${esc(hintsCell(t.annotations))} |\n`
    }
  }
  out += `
## Resources

| Name | URI | Description |
|------|-----|-------------|
${resources.map((r) => `| ${esc(r.name)} | \`${esc(r.uri)}\` | ${esc(r.description)} |`).join('\n')}

## Prompts

| Prompt | Description |
|--------|-------------|
${prompts.map((p) => `| \`${esc(p.name)}\` | ${esc(p.description)} |`).join('\n')}
`
  return out
}

function renderJson({ tools, resources, prompts, defaultGroups }) {
  return `${JSON.stringify(
    {
      $comment: 'Generated by scripts/gen-mcp-tools-doc.mjs from the MCP server tools/list. Do not edit by hand.',
      defaultToolsets: defaultGroups,
      tools,
      resources: resources.map((r) => ({ name: r.name, uri: r.uri, description: r.description })),
      prompts: prompts.map((p) => ({ name: p.name, description: p.description })),
    },
    null,
    2,
  )}\n`
}

async function main() {
  let data
  try {
    data = await listTools()
  } catch (err) {
    console.error(
      'gen-mcp-tools-doc: could not build the MCP server from packages/mcp/dist.\n' +
        'Build it first: pnpm --filter @mushi-mushi/mcp build\n' +
        String(err instanceof Error ? (err.stack ?? err.message) : err),
    )
    process.exit(1)
  }
  const outputs = [
    [OUT_PAGE, renderPage(data)],
    [OUT_JSON, renderJson(data)],
  ]
  if (CHECK_MODE) {
    const stale = outputs.filter(([file, text]) => !existsSync(file) || readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== text)
    if (stale.length) {
      for (const [file] of stale) console.error(`✗ ${path.relative(ROOT, file)} is stale vs the MCP server's tools/list`)
      console.error('  Run: pnpm --filter @mushi-mushi/mcp build && pnpm gen:mcp-tools-doc')
      process.exit(1)
    }
    console.log(`✓ MCP tools reference in sync (${data.tools.length} tools, ${data.resources.length} resources, ${data.prompts.length} prompts)`)
    return
  }
  for (const [file, text] of outputs) writeFileSync(file, text, 'utf8')
  console.log(`Wrote MCP tools reference (${data.tools.length} tools, ${data.resources.length} resources, ${data.prompts.length} prompts)`)
}

await main()
