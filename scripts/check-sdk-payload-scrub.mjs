#!/usr/bin/env node
/**
 * Every SDK payload that leaves a user's device is scrubbed (owner's SDK audit, S1/S2, 2026-12-17).
 *
 *   node scripts/check-sdk-payload-scrub.mjs
 *
 * 1. Only the choke points post a report or a page inventory to the ingest routes (`/v1/reports`,
 *    `/v1/reports/batch`, `/v1/sdk/discovery`): core's api-client and React Native's offline queue.
 *    Any other file that posts there must be listed in OTHER_POSTERS with the scrub calls it makes.
 * 2. The choke points scrub: `submitReport` calls `scrubReport`, `postDiscoveryEvent` calls
 *    `scrubDiscovery`, and each offline queue's `enqueue` calls `scrubReport` before it stores.
 * 3. The server scrubs again at ingest (older SDKs): report text and metadata (helpers.ts), and the
 *    page inventory's text (public.ts). A poster marked `knownGap` sends some text unscrubbed and
 *    relies on that; the pass line names them.
 *
 * A failure names the file and what is missing. To add a poster, route it through core's api-client,
 * or list it below with a reason and the scrub calls it must keep.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * An ingest route's address in SDK code: any string, template or concatenation that ends in it,
 * held in a variable or passed straight to fetch. Comment lines are skipped; only `packages/` (not
 * the server) is read, since only the SDK, CLI and MCP packages build payloads.
 */
const POSTS_RE = /['"`][^'"`\n]*\/v1\/(?:reports(?:\/batch)?|sdk\/discovery)['"`?]/

/** The choke points: each function must call its scrub. */
export const CHOKE_POINTS = [
  { file: 'packages/core/src/api-client.ts', fn: 'submitReport', calls: 'scrubReport' },
  { file: 'packages/core/src/api-client.ts', fn: 'postDiscoveryEvent', calls: 'scrubDiscovery' },
  { file: 'packages/core/src/queue.ts', fn: 'enqueue', calls: 'scrubReport' },
  { file: 'packages/react-native/src/storage/async-storage-queue.ts', fn: 'enqueue', calls: 'scrubReport' },
]

/** Files allowed to post to an ingest route themselves, and the scrub calls each must keep. */
export const OTHER_POSTERS = {
  'packages/react-native/src/storage/async-storage-queue.ts': { mustCall: ['scrubReport'], reason: 'flushes reports its enqueue already put through scrubReport' },
  'packages/node/src/client.ts': { mustCall: ['scrubReport'], reason: "a host backend's report, built here in its own shape and put through core's scrubReport" },
  'packages/web/src/headless.ts': { mustCall: ['scrubReport'], reason: "headless capture from host code, put through core's scrubReport" },
  'packages/core/src/encoded-body.ts': { mustCall: [], reason: 'sendJson() sends the body its caller built and only compares the address; every caller that names an ingest route is checked itself' },
  'packages/cli/src/encoded-body.ts': { mustCall: [], reason: "the CLI's copy of core's encoded-body.ts" },
  'packages/mcp-ci/src/encoded-body.ts': { mustCall: [], reason: "the Action's copy of core's encoded-body.ts; the Action itself calls only /v1/admin/ routes, no ingest route" },
  'packages/inventory-auth-runner/src/encoded-body.ts': { mustCall: [], reason: "the runner's copy of core's encoded-body.ts; the runner itself calls only /v1/admin/inventory/ routes, no ingest route" },
  'packages/cli/src/init.ts': { mustCall: [], reason: "the setup wizard's test report: fixed text the CLI writes, no user data" },
  'packages/cli/src/commands/diagnostics.ts': { mustCall: [], reason: '`mushi test`: a synthetic report of fixed text, no user data' },
}

/** The server's own scrub at ingest. */
export const SERVER_SCRUBS = [
  { file: 'packages/server/supabase/functions/api/helpers.ts', mustContain: ['scrubSenderMetadata(', 'scrubHostFields(', 'scrubText(sanitizeText(report.description)'] },
  { file: 'packages/server/supabase/functions/api/routes/public.ts', mustContain: ['scrubText(event.page_title)', 'scrubText(event.dom_summary)'] },
]

const SDK_DIRS = ['packages']

function walk(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((n) => {
    if (['node_modules', 'dist', 'build', '.next', '__tests__', 'server'].includes(n)) return []
    const p = path.join(dir, n)
    if (statSync(p).isDirectory()) return walk(p)
    return /\.(ts|tsx|js|mjs)$/.test(n) && !/\.(test|spec)\./.test(n) && !n.endsWith('.d.ts') ? [p] : []
  })
}

const tsRequire = createRequire(new URL('../packages/server/package.json', import.meta.url))

/**
 * The body text of the first function called `name` that has one: a declaration, a method, or a
 * `name = (...) =>` / `name: (...) =>` member. Parsed with TypeScript, so a signature with no body
 * (an interface member) or a `{}` default argument is never taken for the body. Null when none.
 */
export function functionBody(source, name) {
  const ts = tsRequire('typescript')
  const sf = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let found = null
  const visit = (n) => {
    if (found) return
    let body = null
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name?.getText(sf) === name) body = n.body
    else if ((ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) && n.name.getText(sf) === name && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) body = n.initializer.body
    if (body) found = body.getText(sf)
    else ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

/** Every problem with the tree, or the sources given (`{ relPath: text }`), as lines. */
export function payloadScrubProblems(read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8'), files = null) {
  const problems = []
  const posters = files ?? SDK_DIRS.flatMap((d) => walk(path.join(ROOT, d))).map((f) => path.relative(ROOT, f).replace(/\\/g, '/'))
  const chokeFiles = new Set(['packages/core/src/api-client.ts'])
  const seen = new Set()
  for (const rel of posters) {
    const src = read(rel)
    if (!POSTS_RE.test(src.replace(/^\s*(?:\*|\/\/).*$/gm, ''))) continue
    seen.add(rel)
    if (chokeFiles.has(rel)) continue
    const listed = OTHER_POSTERS[rel]
    if (!listed) {
      problems.push(`${rel}: posts to an ingest route outside core's api-client. Send it through createApiClient().submitReport, or list it in OTHER_POSTERS with the scrub calls it makes.`)
      continue
    }
    for (const call of listed.mustCall) if (!new RegExp(`\\b${call}\\s*\\(`).test(src)) problems.push(`${rel}: no longer calls ${call}(), which it is listed as keeping`)
  }
  // A listed poster that no longer posts is a stale entry: the list stays the truth.
  if (!files) for (const rel of Object.keys(OTHER_POSTERS)) if (!seen.has(rel)) problems.push(`${rel}: listed in OTHER_POSTERS but no longer posts to an ingest route; remove the entry`)
  for (const { file, fn, calls } of CHOKE_POINTS) {
    const body = functionBody(read(file), fn)
    if (!body) problems.push(`${file}: ${fn} not found`)
    else if (!new RegExp(`\\b${calls}\\s*\\(`).test(body)) problems.push(`${file}: ${fn} no longer calls ${calls}()`)
  }
  for (const { file, mustContain } of SERVER_SCRUBS) {
    const src = read(file)
    for (const needle of mustContain) if (!src.includes(needle)) problems.push(`${file}: ingest no longer runs ${needle}`)
  }
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = payloadScrubProblems()
  if (problems.length) {
    console.error(`SDK payload scrub: ${problems.length} problem(s).\n${problems.map((p) => `  - ${p}`).join('\n')}`)
    process.exit(1)
  }
  const gaps = Object.entries(OTHER_POSTERS).filter(([, v]) => v.knownGap).map(([k]) => k)
  console.log(`SDK payload scrub check passed: ${CHOKE_POINTS.length} choke points scrub, ${Object.keys(OTHER_POSTERS).length} other posters listed; known gaps: ${gaps.length ? gaps.join(', ') : 'none'}.`)
}
