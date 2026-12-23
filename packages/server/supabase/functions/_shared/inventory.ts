/**
 * Deno-runtime mirror of `@mushi-mushi/inventory-schema`.
 *
 * Why a mirror?
 *   Supabase Edge Functions resolve dependencies via `npm:` specifier or
 *   raw URL imports — they do not see the workspace's TypeScript sources
 *   directly. Until the schema package is published to npm we keep this
 *   inline copy. The Node-side package and this file MUST stay in lockstep;
 *   `inventory-schema/src/index.test.ts` and the matching test in
 *   `_shared/__tests__/inventory.test.ts` round-trip the same fixtures
 *   against both validators to catch drift.
 *
 * Anything new the admin/CLI consumes from `@mushi-mushi/inventory-schema`
 * MUST also be added here, otherwise the server will silently reject
 * inventories that the admin's preflight just validated.
 */

import { z } from 'npm:zod@3'
import { boundedArray } from './bounded-array.ts'
import { Lexer, LineCounter, parseDocument, Parser } from 'npm:yaml@2'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

import { findOrCreateNode, createEdge } from './knowledge-graph.ts'

// ---- enums --------------------------------------------------------------

export const STATUSES = [
  'stub',
  'mocked',
  'wired',
  'verified',
  'regressed',
  'unknown',
] as const
export type Status = (typeof STATUSES)[number]

export const STATUS_GLYPHS: Record<Status, string> = {
  stub: '🔴',
  mocked: '🟠',
  wired: '🟡',
  verified: '🟢',
  regressed: '⚫',
  unknown: '⚪',
}

export const STATUS_PRIORITY: Record<Status, number> = {
  stub: 0,
  unknown: 1,
  mocked: 2,
  wired: 3,
  verified: 4,
  regressed: 5,
}

export const ELEMENT_TYPES = [
  'button',
  'link',
  'form',
  'input',
  'list',
  'toggle',
  'menu',
  'image',
  'media',
  'other',
] as const
export const HTTP_METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const
export const DB_OPERATIONS = ['insert', 'update', 'delete', 'upsert', 'select'] as const

// ---- helpers ------------------------------------------------------------

const slug = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9-_]*$/i, 'must be a slug (a-z, 0-9, dash, underscore)')

const path = z
  .string()
  .min(1)
  .max(200)
  .startsWith('/', 'must start with "/"')

// ---- schemas ------------------------------------------------------------

export const apiDepSchema = z.object({
  method: z.enum(HTTP_METHODS),
  path: z.string().min(1).max(300),
})

export const dbDepSchema = z.object({
  table: z.string().min(1).max(120),
  schema: z.string().min(1).max(80).optional().default('public'),
  operation: z.enum(DB_OPERATIONS).optional(),
  rpc: z.string().optional(),
})

export const testRefSchema = z.object({
  file: z.string().min(1),
  name: z.string().min(1),
  framework: z.enum(['playwright', 'vitest', 'jest', 'cypress', 'other']).optional(),
})

// Mirrors expectedOutcomeSchema in packages/inventory-schema: the synthetic
// monitor, fix-worker and spec validation read it as an object.
const expectedOutcomeSchema = z.object({
  summary: z.string().max(400).optional(),
  response: z.object({
    status_in: boundedArray(z.number().int().min(100).max(599), 50).optional(),
    json_path: boundedArray(z.object({
      path: z.string().min(1).max(200),
      op: z.enum(['exists', 'equals', 'not_equals', 'contains', 'gt', 'gte', 'lt', 'lte', 'matches']),
      value: z.unknown().optional(),
    }), 50).optional(),
  }).optional(),
  database: z.object({
    table: z.string().min(1).max(120),
    schema: z.string().min(1).max(80).optional().default('public'),
    where: z.record(z.string(), z.unknown()).optional(),
    expect: z.enum(['row_exists', 'row_absent', 'row_count_at_least']).optional().default('row_exists'),
    min_count: z.number().int().min(1).optional(),
  }).optional(),
  ui: z.object({
    visible_text: z.string().max(400).optional(),
    route_change_to: z.string().max(200).optional(),
  }).optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
})

export const elementSchema = z.object({
  id: slug,
  type: z.enum(ELEMENT_TYPES),
  action: z.string().min(1).max(300),
  backend: boundedArray(apiDepSchema, 100).optional().default([]),
  db_writes: boundedArray(dbDepSchema, 100).optional().default([]),
  db_reads: boundedArray(dbDepSchema, 100).optional().default([]),
  crud: z.enum(['C', 'R', 'U', 'D', 'none']).optional().default('none'),
  verified_by: boundedArray(testRefSchema, 100).optional().default([]),
  user_story: z.string().max(400).optional(),
  status: z.enum(STATUSES).optional(),
  last_verified: z.string().optional(),
  notes: z.string().max(1000).optional(),
  owner_team: z.string().max(80).optional(),
  testid: z.string().max(120).optional(),
  expected_outcome: expectedOutcomeSchema.optional(),
})
export type Element = z.infer<typeof elementSchema>

export const pageSchema = z.object({
  id: slug,
  path,
  title: z.string().max(200).optional(),
  user_story: z.string().max(400).optional(),
  auth_required: z.boolean().optional().default(true),
  elements: boundedArray(elementSchema, 500).optional().default([]),
  notes: z.string().max(1000).optional(),
})
export type Page = z.infer<typeof pageSchema>

export const userStorySchema = z.object({
  id: slug,
  title: z.string().min(1).max(200),
  persona: z.string().max(120).optional(),
  description: z.string().max(2000).optional(),
  goal: z.string().max(400).optional(),
  pages: boundedArray(slug, 1000).optional().default([]),
  tags: boundedArray(z.string().max(40), 50).optional().default([]),
})
export type UserStory = z.infer<typeof userStorySchema>

const cookieAuth = z.object({
  type: z.literal('cookie'),
  config: z.object({
    name: z.string(),
    value_env: z.string().optional(),
    domain: z.string().optional(),
  }),
})
const bearerAuth = z.object({
  type: z.literal('bearer'),
  config: z.object({ token_env: z.string() }),
})
const oauthAuth = z.object({
  type: z.literal('oauth'),
  config: z.object({
    client_id_env: z.string(),
    client_secret_env: z.string(),
    token_url: z.string().url().optional(),
  }),
})
const scriptedAuth = z.object({
  type: z.literal('scripted'),
  config: z.object({
    login_path: path,
    script: z.string().min(1),
  }),
})

export const authConfigSchema = z.discriminatedUnion('type', [
  cookieAuth,
  bearerAuth,
  oauthAuth,
  scriptedAuth,
])

export const appSchema = z.object({
  id: slug,
  name: z.string().min(1).max(120),
  base_url: z.string().url(),
  preview_url: z.string().url().optional(),
  staging_url: z.string().url().optional(),
  auth: authConfigSchema.optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
})

export const inventorySchema = z.object({
  schema_version: z
    .string()
    .refine(
      (v) => /^2(\.\d+)*$/.test(v),
      'schema_version must start with "2." (this validator targets v2)',
    ),
  app: appSchema,
  user_stories: boundedArray(userStorySchema, 1000).optional().default([]),
  pages: boundedArray(pageSchema, 1000, { min: 1, minMessage: 'inventory.yaml must declare at least one page' }),
  dependencies: z
    .object({
      apis: boundedArray(z.unknown(), 500).optional().default([]),
      databases: boundedArray(z.unknown(), 500).optional().default([]),
    })
    .optional()
    .default({ apis: [], databases: [] }),
  extensions: z.record(z.string(), z.unknown()).optional(),
})

export type Inventory = z.infer<typeof inventorySchema>

// ---- public API ---------------------------------------------------------

export interface ValidationIssue {
  path: string
  message: string
  code: string
}
export interface ParseResult {
  ok: boolean
  inventory?: Inventory
  issues: ValidationIssue[]
}

function formatSegment(seg: string | number, idx: number): string {
  if (typeof seg === 'number') return `[${seg}]`
  return idx === 0 ? seg : `.${seg}`
}

/**
 * Stored inventories are at most 13,328 characters (2026-12-23); design partners had about 80 KB.
 * The slowest text of this length takes about 1.3 s, and a function gets 2 s of CPU time a request.
 * packages/inventory-schema has a copy of the three limits; inventory-yaml-limits.test.ts compares both.
 */
export const MAX_INVENTORY_YAML_CHARS = 100_000
/** An inventory goes about ten levels deep. */
const MAX_YAML_LEVELS = 50
/** The names in one group; lists have their own limits in the schema. */
const MAX_YAML_NAMES = 1_000

const count = (n: number): string => n.toLocaleString('en-US')

/**
 * Why this text is not handed to the YAML parser, or null. It is read token by
 * token and reading stops at the first limit, so nothing deep is ever built.
 */
function yamlOverLimit(raw: string): string | null {
  if (raw.length > MAX_INVENTORY_YAML_CHARS) return `This inventory is too long: ${count(raw.length)} characters. At most ${count(MAX_INVENTORY_YAML_CHARS)} are read.`
  const parser = new Parser()
  for (const lexeme of new Lexer().lex(raw)) {
    for (const _ of parser.next(lexeme)) { /* only the open groups matter here */ }
    if (parser.stack.length > MAX_YAML_LEVELS) return `This inventory is nested too deeply. At most ${MAX_YAML_LEVELS} levels are read.`
    const open = parser.stack.at(-1)
    const names = open?.type === 'block-map' || (open?.type === 'flow-collection' && open.start.source === '{') ? open.items.length : 0
    if (names > MAX_YAML_NAMES) return `One group of this inventory holds too many names. At most ${count(MAX_YAML_NAMES)} are read.`
  }
  return null
}

/** The parsed YAML. Throws the first error with its line and column; the parser's own excerpts take minutes on a long line. */
function readYaml(raw: string): unknown {
  const lineCounter = new LineCounter()
  const doc = parseDocument(raw, { prettyErrors: false, lineCounter })
  const first = doc.errors[0]
  if (first) {
    const { line, col } = lineCounter.linePos(first.pos[0])
    throw new Error(`${first.message} at line ${line}, column ${col}`)
  }
  return doc.toJS()
}

export function parseInventoryYaml(raw: string): ParseResult {
  const issue = (code: string, message: string): ParseResult => ({ ok: false, issues: [{ path: '$', code, message }] })
  let json: unknown
  try {
    const over = yamlOverLimit(raw)
    if (over) return issue('YAML_TOO_LARGE', over)
    json = readYaml(raw)
  } catch (err) {
    return issue('YAML_PARSE', err instanceof Error ? err.message : 'invalid yaml')
  }
  return validateInventoryObject(json)
}

export function validateInventoryObject(value: unknown): ParseResult {
  const result = inventorySchema.safeParse(value)
  if (!result.success) {
    return {
      ok: false,
      issues: result.error.issues.map((i) => ({
        path: i.path.length === 0 ? '$' : i.path.map(formatSegment).join(''),
        code: i.code,
        message: i.message,
      })),
    }
  }
  return { ok: true, inventory: result.data, issues: [] }
}

// ---- stats --------------------------------------------------------------

export interface InventoryStats {
  pages: number
  elements: number
  actions: number
  user_stories: number
  api_deps: number
  db_deps: number
  tests: number
  claimed_status: Record<Status, number>
}

export function computeStats(inv: Inventory): InventoryStats {
  const apiSet = new Set<string>()
  const dbSet = new Set<string>()
  const testSet = new Set<string>()
  const claimed: Record<Status, number> = {
    stub: 0,
    mocked: 0,
    wired: 0,
    verified: 0,
    regressed: 0,
    unknown: 0,
  }
  let elementCount = 0
  let actionCount = 0

  for (const p of inv.pages) {
    for (const e of p.elements) {
      elementCount += 1
      if (e.action) actionCount += 1
      const status = (e.status ?? 'unknown') as Status
      claimed[status] += 1
      for (const a of e.backend ?? []) apiSet.add(`${a.method}:${a.path}`)
      for (const d of e.db_writes ?? []) dbSet.add(`${d.schema ?? 'public'}.${d.table}`)
      for (const d of e.db_reads ?? []) dbSet.add(`${d.schema ?? 'public'}.${d.table}`)
      for (const t of e.verified_by ?? []) testSet.add(`${t.file}::${t.name}`)
    }
  }
  return {
    pages: inv.pages.length,
    elements: elementCount,
    actions: actionCount,
    user_stories: inv.user_stories?.length ?? 0,
    api_deps: apiSet.size,
    db_deps: dbSet.size,
    tests: testSet.size,
    claimed_status: claimed,
  }
}

// ---- ingestion ---------------------------------------------------------
//
// `ingestInventory` expands a validated Inventory into the bidirectional
// graph: one App node, one Page node per page, one Element + Action node
// per element, and one ApiDep / DbDep / Test / UserStory node per
// dependency. Edges (`contains`, `triggers`, `calls`, `writes`, `reads`,
// `verified_by`, `implements`) wire them into the existing
// graph_nodes / graph_edges store.
//
// Idempotent — re-ingesting the same yaml just refreshes metadata.
// The previous current snapshot is marked is_current=false in a single
// transaction by the calling route; this helper itself only writes graph
// + the new snapshot row.

export interface IngestResult {
  inventoryId: string
  appNodeId: string
  nodeCount: number
  edgeCount: number
}

export async function ingestInventory(
  db: SupabaseClient,
  projectId: string,
  inv: Inventory,
  rawYaml: string,
  meta: {
    commitSha?: string | null
    source?: 'explicit' | 'crawler' | 'hybrid' | 'cli'
    ingestedBy?: string | null
    validationErrors?: ValidationIssue[]
  } = {},
): Promise<IngestResult> {
  // 1. Mark old snapshot as not-current.
  await db
    .from('inventories')
    .update({ is_current: false })
    .eq('project_id', projectId)
    .eq('is_current', true)

  // 2. Insert new snapshot row.
  const stats = computeStats(inv)
  const { data: snapshot, error: snapErr } = await db
    .from('inventories')
    .insert({
      project_id: projectId,
      commit_sha: meta.commitSha ?? null,
      schema_version: inv.schema_version,
      raw_yaml: rawYaml,
      parsed: inv as unknown as Record<string, unknown>,
      validation_errors: meta.validationErrors ?? [],
      source: meta.source ?? 'explicit',
      ingested_by: meta.ingestedBy ?? null,
      is_current: true,
      stats: stats as unknown as Record<string, unknown>,
    })
    .select('id')
    .single()
  if (snapErr || !snapshot) {
    throw new Error(`Failed to insert inventory snapshot: ${snapErr?.message ?? 'unknown'}`)
  }

  // 3. Expand into graph nodes + edges.
  let nodeCount = 0
  let edgeCount = 0
  const incNode = (n: number) => (nodeCount += n)
  const incEdge = (n: number) => (edgeCount += n)

  const appNodeId = await findOrCreateNode(db, projectId, 'app', inv.app.id, {
    name: inv.app.name,
    base_url: inv.app.base_url,
  })
  incNode(1)

  const storyNodeIds = new Map<string, string>()
  for (const story of inv.user_stories ?? []) {
    const id = await findOrCreateNode(db, projectId, 'user_story', story.id, {
      title: story.title,
      persona: story.persona,
      description: story.description,
      goal: story.goal,
      tags: story.tags,
    })
    storyNodeIds.set(story.id, id)
    incNode(1)
  }

  for (const page of inv.pages) {
    const pageNodeId = await findOrCreateNode(
      db,
      projectId,
      'page_v2',
      `${inv.app.id}/${page.id}`,
      {
        page_id: page.id,
        title: page.title,
        path: page.path,
        auth_required: page.auth_required,
        user_story: page.user_story,
      },
    )
    incNode(1)
    await createEdge(db, projectId, appNodeId, pageNodeId, 'contains')
    incEdge(1)

    if (page.user_story && storyNodeIds.has(page.user_story)) {
      // story → contains → page (so the User-Story Map can render
      // story → page → element → action without a join)
      await createEdge(
        db,
        projectId,
        storyNodeIds.get(page.user_story)!,
        pageNodeId,
        'contains',
      )
      incEdge(1)
    }

    for (const el of page.elements) {
      const elementNodeId = await findOrCreateNode(
        db,
        projectId,
        'element',
        `${inv.app.id}/${page.id}/${el.id}`,
        {
          element_id: el.id,
          type: el.type,
          testid: el.testid ?? el.id,
          owner_team: el.owner_team,
          notes: el.notes,
        },
      )
      incNode(1)
      await createEdge(db, projectId, pageNodeId, elementNodeId, 'contains')
      incEdge(1)

      const actionLabel = `${inv.app.id}/${page.id}/${el.id}#${el.type}`
      const actionNodeId = await findOrCreateNode(db, projectId, 'action', actionLabel, {
        action: el.action,
        crud: el.crud,
        // Status here is the customer's CLAIMED status (whitepaper §3.3).
        // The Status Reconciler is the only thing that should ever flip
        // this to a derived value — but we record the claim so the
        // disagreement log can render "claimed: verified, derived: wired".
        claimed_status: el.status ?? 'unknown',
        status: 'unknown',
        last_verified: el.last_verified,
        // Spec-traceability: persist the success contract on the Action node
        // metadata so:
        //   1. the fix-worker can recover it via reports_against → action and
        //      include it verbatim in the LLM prompt
        //   2. the synthetic monitor can assert against it on every probe
        //   3. the judge can score whether a merged fix still satisfies it
        // Optional — actions without an expected_outcome fall back to the
        // legacy "endpoint reachable" probe and the legacy fix prompt.
        expected_outcome: el.expected_outcome ?? null,
      })
      incNode(1)
      await createEdge(db, projectId, elementNodeId, actionNodeId, 'triggers')
      incEdge(1)

      const attachedStory = el.user_story ?? page.user_story
      if (attachedStory && storyNodeIds.has(attachedStory)) {
        await createEdge(
          db,
          projectId,
          actionNodeId,
          storyNodeIds.get(attachedStory)!,
          'implements',
        )
        incEdge(1)
      }

      for (const api of el.backend ?? []) {
        const apiNodeId = await findOrCreateNode(
          db,
          projectId,
          'api_dep',
          `${api.method}:${api.path}`,
          { method: api.method, path: api.path },
        )
        incNode(1)
        await createEdge(db, projectId, actionNodeId, apiNodeId, 'calls')
        incEdge(1)
      }

      for (const dw of el.db_writes ?? []) {
        const dbNodeId = await findOrCreateNode(
          db,
          projectId,
          'db_dep',
          `${dw.schema ?? 'public'}.${dw.table}`,
          { table: dw.table, schema: dw.schema ?? 'public' },
        )
        incNode(1)
        await createEdge(db, projectId, actionNodeId, dbNodeId, 'writes', 1, {
          operation: dw.operation,
        })
        incEdge(1)
      }

      for (const dr of el.db_reads ?? []) {
        const dbNodeId = await findOrCreateNode(
          db,
          projectId,
          'db_dep',
          `${dr.schema ?? 'public'}.${dr.table}`,
          { table: dr.table, schema: dr.schema ?? 'public' },
        )
        incNode(1)
        await createEdge(db, projectId, actionNodeId, dbNodeId, 'reads')
        incEdge(1)
      }

      for (const t of el.verified_by ?? []) {
        const testNodeId = await findOrCreateNode(
          db,
          projectId,
          'test',
          `${t.file}::${t.name}`,
          { file: t.file, name: t.name, framework: t.framework },
        )
        incNode(1)
        await createEdge(db, projectId, actionNodeId, testNodeId, 'verified_by')
        incEdge(1)
      }
    }
  }

  return { inventoryId: snapshot.id as string, appNodeId, nodeCount, edgeCount }
}

// ---- diff ---------------------------------------------------------------

export interface InventoryDiffEntry {
  kind: 'added' | 'removed' | 'changed'
  type: 'page' | 'element' | 'action' | 'api_dep' | 'db_dep' | 'test' | 'user_story'
  id: string
  before?: unknown
  after?: unknown
}

export function diffInventories(before: Inventory | null, after: Inventory): InventoryDiffEntry[] {
  const out: InventoryDiffEntry[] = []
  const beforeKeys = new Set<string>()
  if (before) {
    for (const story of before.user_stories ?? []) beforeKeys.add(`user_story:${story.id}`)
    for (const p of before.pages) {
      beforeKeys.add(`page:${p.id}`)
      for (const e of p.elements) {
        beforeKeys.add(`element:${p.id}/${e.id}`)
      }
    }
  }
  const afterKeys = new Set<string>()
  for (const story of after.user_stories ?? []) afterKeys.add(`user_story:${story.id}`)
  for (const p of after.pages) {
    afterKeys.add(`page:${p.id}`)
    for (const e of p.elements) afterKeys.add(`element:${p.id}/${e.id}`)
  }

  for (const k of afterKeys) {
    if (!beforeKeys.has(k)) {
      const [type, id] = k.split(':') as [InventoryDiffEntry['type'], string]
      out.push({ kind: 'added', type, id })
    }
  }
  for (const k of beforeKeys) {
    if (!afterKeys.has(k)) {
      const [type, id] = k.split(':') as [InventoryDiffEntry['type'], string]
      out.push({ kind: 'removed', type, id })
    }
  }
  return out
}
