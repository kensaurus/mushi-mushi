/**
 * FILE: packages/server/supabase/functions/test-gen-from-story/index.ts
 * PURPOSE: User story → Playwright spec + Firecrawl actions + qa_stories row + draft PR.
 *
 * Triggered via POST /v1/admin/inventory/:pid/stories/:storyId/generate-test
 *
 * Flow:
 *   1. Load the user story from the project's accepted inventory
 *   2. Ask Claude/GPT to write a Playwright TypeScript test and the same flow
 *      as Firecrawl actions
 *   3. Open a draft GitHub PR with the Playwright spec (same transport as fix-worker),
 *      or say in `prReason` why none was opened
 *   4. Insert a qa_stories row with source='test_gen_from_story'.
 *      Guest-reachable stories with usable actions and a public URL are stored
 *      as browser_provider firecrawl_actions, with the Playwright spec kept on
 *      that row (playwrightSource) so a missed PR does not drop it.
 *      approval_status follows the story's automation_mode.
 */

import { generateObject } from 'npm:ai@4'
import { openAiProvider } from '../_shared/openai-compat.ts'
import { z } from 'npm:zod@3'

import { getServiceClient } from '../_shared/db.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { withAnthropicOrOpenAi, LlmFailoverError } from '../_shared/llm-failover.ts'
import { TEST_GEN_EFFORT, TEST_GEN_MODEL, STAGE2_FALLBACK, THINKING_HEADROOM_TOKENS } from '../_shared/models.ts'
import { claudeGenerateObject } from '../_shared/claude-messages.ts'
import { withLlmUsage } from '../_shared/llm-usage.ts'
import { logAudit } from '../_shared/audit.ts'
import { createTrace } from '../_shared/observability.ts'
import { tagLangfuseTrace } from '../_shared/sentry.ts'
import { installationIdForRepo, parseGithubRepoUrl, projectReposWithInstallation, resolveProjectGithubToken, type GithubRepoRef } from '../_shared/github.ts'
import { GithubAppScopeError, githubJobScope } from '../_shared/github-job-scope.ts'
import { AI_GENERATED_LABEL, withAiGeneratedTrailer } from '../_shared/ai-disclosure.ts'
import { storyTestPrBody } from '../_shared/test-pr-body.ts'
import {
  pagesForAuthAndTarget,
  pagesForStory,
  qaStoryInsertRow,
  storedQaStoryScript,
  type StoryPageRef,
} from '../_shared/qa-story-script.ts'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
  env: { get(name: string): string | undefined }
}

const log = rootLog.child('test-gen-from-story')

const testGenSchema = z.object({
  path: z.string().describe('Repo-relative path for the test file, e.g. tests/user-story-name.spec.ts'),
  contents: z.string().describe('Full TypeScript Playwright test source'),
  firecrawl_actions: z
    .string()
    .optional()
    .describe(
      'YAML the cloud runner can execute: actions[{type,selector?}] plus optional assertContains. Omit when the story needs a signed-in user.',
    ),
  summary: z.string().max(200).describe('One-line PR title fragment'),
  rationale: z.string().describe('Why this test covers the user story'),
  needsHumanReview: z.boolean().describe('True when selectors or flow are uncertain'),
})

const SYSTEM_PROMPT = `You are a senior test engineer writing a Playwright TDD test from a user story.

User stories follow the inventory.yaml schema:
- id: slug identifier
- title: human title  
- goal: what the user wants to achieve
- persona: who the user is
- pages: list of routes in the app

Rules:
1. Write ONE test file in TypeScript using @playwright/test.
2. The test should verify the user story's goal end-to-end.
3. Use data-testid selectors where provided; fall back to role/text selectors.
4. Structure as: setup → navigate → interact → assert (AAA pattern).
5. Keep it executable: use process.env.BASE_URL or a configurable baseURL.
6. ALSO set firecrawl_actions to YAML the scheduled runner can execute, and omit it when the flow needs a signed-in user:
   actions:
     - { type: wait, milliseconds: 1000 }
     - { type: click, selector: "a[href='/pricing']" }
     - { type: screenshot }
   assertContains: ["text that must be visible"]
   Types: wait, click, write, press, scroll, screenshot, scrape. click needs a selector, write needs text, press needs a key.
7. Set needsHumanReview=true when the page routes or selectors are unknown.
8. Never hardcode passwords, tokens, or secrets.`

const SECRET_PATTERNS = [
  /sk-(ant-|or-|proj-|live-)?[a-zA-Z0-9_-]{20,}/,
  /ghp_[a-zA-Z0-9]{36}/,
  /AIza[a-zA-Z0-9_-]{35}/,
  /AKIA[A-Z0-9]{16}/,
]

function hasSecret(s: string) { return SECRET_PATTERNS.some((p) => p.test(s)) }

interface Body {
  project_id?: string
  story_node_id?: string   // inventory user_story.id slug
  automation_mode?: 'auto' | 'review' | 'approve'
  base_url?: string
  open_pr?: boolean
}

interface UserStory {
  id: string
  title: string
  goal: string
  persona?: string
  pages?: string[]
  actions?: string[]
  auth_required?: boolean
}

/** A test file by name. The model names the file, so no other file, and nothing in a dot folder or outside the repo, is written. */
const TEST_FILE = /^(?!\/)(?!.*(?:^|\/)\.)[\w@()[\] ./-]+\.(?:spec|test)\.[cm]?[jt]sx?$/

/** The pull request, or a plain sentence that says why there is none. */
type PrOutcome = { url: string } | { reason: string }

/** The app's repo: its primary connected one, else the one saved in its settings. */
async function repoForProject(db: ReturnType<typeof getServiceClient>, projectId: string): Promise<GithubRepoRef | null> {
  const primary = (await projectReposWithInstallation(db, projectId)).find((r) => r.is_primary)
  if (primary?.repo_url) return parseGithubRepoUrl(primary.repo_url)
  const { data } = await db
    .from('project_settings')
    .select('github_repo_url, codebase_repo_url')
    .eq('project_id', projectId)
    .maybeSingle()
  return parseGithubRepoUrl(data?.github_repo_url || data?.codebase_repo_url)
}

async function openStoryTestPr(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  test: { path: string; contents: string; title: string; summary: string; storyId: string },
): Promise<PrOutcome> {
  if (!TEST_FILE.test(test.path)) return { reason: 'The generated file name is not a test file, so nothing was written to the repo. Generate the test again.' }
  try {
    const ref = await repoForProject(db, projectId)
    if (!ref) return { reason: 'This app has no GitHub repo connected. Connect one under Integrations.' }
    const repo = `${ref.owner}/${ref.repo}`
    // The app's own access only, never the server's GITHUB_TOKEN. The same two
    // permissions as a fix: write a branch, open a pull request.
    const token = await resolveProjectGithubToken(db, projectId, await installationIdForRepo(db, projectId, repo), {
      allowEnvFallback: false,
      scope: githubJobScope('fix_worker', repo),
    })
    if (!token) return { reason: `Mushi Mushi has no GitHub access for ${repo}. Connect GitHub under Integrations.` }
    return await openGithubPr({ token, repo, ...test })
  } catch (err) {
    // Written for the person who connected the App: it names the missing permission.
    if (err instanceof GithubAppScopeError) return { reason: err.message }
    log.warn('PR creation failed (non-fatal)', { project_id: projectId, error: errorForLog(err) })
    return { reason: 'The pull request could not be opened because of an unexpected error. Try again later.' }
  }
}

async function openGithubPr(opts: {
  token: string
  repo: string
  path: string
  contents: string
  title: string
  summary: string
  storyId: string
}): Promise<PrOutcome> {
  const { token, repo, path, contents, title, summary, storyId } = opts
  const refused = (step: string, res: Response): PrOutcome => ({ reason: `GitHub answered ${res.status} when Mushi Mushi tried to ${step} (${repo}). Check that its GitHub access covers this repo.` })
  const branch = `mushi/test-gen-story-${storyId}-${Date.now()}`
  const apiBase = `https://api.github.com/repos/${repo}`
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'mushi-mushi-test-gen-from-story/1.0',
  }

  // Resolve the repo's actual default branch — never assume 'main'. Repos on
  // 'master' (or any custom default) would otherwise 404 on the ref lookup.
  const repoRes = await fetch(apiBase, { headers })
  if (!repoRes.ok) return refused('read the repo', repoRes)
  const { default_branch: defaultBranch } = await repoRes.json() as { default_branch: string }

  // Resolve the default-branch tip SHA so we can branch from it.
  const refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(defaultBranch)}`, { headers })
  if (!refRes.ok) return refused(`read the branch ${defaultBranch}`, refRes)
  const { object: { sha: baseSha } } = await refRes.json() as { object: { sha: string } }

  // Create the working branch from the tip.
  const branchRes = await fetch(`${apiBase}/git/refs`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseSha }),
  })
  if (!branchRes.ok) return refused('create a branch', branchRes)

  // Commit the file via the Contents API (same transport as fix-worker). This
  // sidesteps the blob/tree/commit dance — and the base_tree-must-be-a-tree-SHA
  // pitfall — entirely. `content` must be base64 (utf-8 safe).
  //
  // The Contents API PUT requires the existing file's blob SHA when the path
  // already exists on the branch (e.g. the file was present on the default
  // branch and the new branch inherits it, or a retry runs against a branch
  // that already has the file). Without the SHA the request returns 422. We
  // GET first; a 404 means it's a create (no SHA needed), anything else means
  // it's an update and we include the SHA from the response.
  const encodedPath = path.split('/').map(encodeURIComponent).join('/')
  const existingRes = await fetch(`${apiBase}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`, { headers })
  let existingSha: string | undefined
  if (existingRes.ok) {
    const existingData = await existingRes.json() as { sha?: string }
    existingSha = existingData.sha
  } else if (existingRes.status !== 404) {
    // Transient or permission errors must not fall through to a PUT without sha.
    return refused('look for the file', existingRes)
  }

  const putRes = await fetch(`${apiBase}/contents/${encodedPath}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message: withAiGeneratedTrailer(`test: ${title}`, 'test-gen'),
      content: btoa(unescape(encodeURIComponent(contents))),
      branch,
      ...(existingSha ? { sha: existingSha } : {}),
    }),
  })
  if (!putRes.ok) return refused('save the test', putRes)

  // Open the draft PR against the resolved default branch.
  const prRes = await fetch(`${apiBase}/pulls`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title: `🧪 TDD: ${title}`,
      body: storyTestPrBody({ storyId, summary }),
      head: branch,
      base: defaultBranch,
      draft: true,
    }),
  })
  if (!prRes.ok) return refused(`open the pull request from the branch ${branch}`, prRes)
  const { html_url, number } = await prRes.json() as { html_url: string; number: number }
  // Marked AI-generated (EU AI Act Art. 50). Best effort.
  await fetch(`${apiBase}/issues/${number}/labels`, { method: 'POST', headers, body: JSON.stringify({ labels: [AI_GENERATED_LABEL] }) }).catch(() => undefined)
  return { url: html_url }
}

Deno.serve(
  withSentry(async (req: Request) => {
    if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 })

    const authErr = requireServiceRoleAuth(req)
    if (authErr) return authErr

    const db = getServiceClient()
    const body = await req.json().catch(() => ({})) as Partial<Body>

    const {
      project_id,
      story_node_id,
      automation_mode = 'review',
      base_url,
      open_pr = true,
    } = body

    if (!project_id || !story_node_id) {
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'MISSING_PARAMS', message: 'project_id and story_node_id are required' } }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      )
    }

    log.info('test-gen-from-story started', { project_id, story_node_id, automation_mode })

    // Load the project's current inventory
    const { data: inventoryRow, error: inventoryErr } = await db
      .from('inventories')
      .select('parsed')
      .eq('project_id', project_id)
      .eq('is_current', true)
      .limit(1)
      .maybeSingle()

    if (inventoryErr) {
      log.error('inventory read failed', { project_id, error: errorForLog(inventoryErr) })
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'DB_ERROR', message: 'Could not read the inventory. Try again.' } }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const parsed = inventoryRow?.parsed as Record<string, unknown> | undefined
    const userStories = (parsed?.user_stories ?? []) as UserStory[]
    const story = userStories.find((s) => s.id === story_node_id)

    if (!story) {
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'STORY_NOT_FOUND', message: `No current inventory with story id '${story_node_id}'` } }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const pages = (Array.isArray(parsed?.pages) ? parsed.pages : []) as StoryPageRef[]
    // Prompt routes are only the story's own page ids. A user_story tag is
    // used for the sign-in check and the scheduled URL, not the prompt.
    const promptPages = pagesForStory(story, pages)
    const runPages = pagesForAuthAndTarget(story, pages)
    const app = parsed?.app as { base_url?: string; preview_url?: string; staging_url?: string } | undefined
    const appBaseUrl = base_url ?? app?.base_url ?? 'http://localhost:3000'

    const prompt = `User Story:
id: ${story.id}
title: ${story.title}
goal: ${story.goal}
persona: ${story.persona ?? 'end user'}
routes: ${promptPages.map((p) => `${p.path || p.route || ''} (${p.title ?? ''})`).join(', ') || 'see goal'}
base_url: ${appBaseUrl}
${story.actions?.length ? `actions: ${story.actions.join(', ')}` : ''}

Write a comprehensive Playwright TDD test for this user story.`

    let output: z.infer<typeof testGenSchema>
    const trace = createTrace('test-gen-from-story', { project_id, storyId: story.id })
    tagLangfuseTrace(trace.id)
    const llmSpan = trace.span('generate-test')
    const usageCtx = {
      functionName: 'test-gen-from-story',
      stage: 'generate-test',
      projectId: project_id,
      primaryModel: TEST_GEN_MODEL,
      langfuseTraceId: trace.id,
      // A test the user asked for; withAnthropicOrOpenAi checks the wallet first.
      billHosted: true,
    }
    try {
      // withAnthropicOrOpenAi takes TWO separate callbacks (anthropicFn,
      // openAiFn) and returns { result, usedProvider }. Each callback receives
      // exactly one ResolvedKey from its own provider pool.
      const { result, usedProvider, model: routeModel } = await withAnthropicOrOpenAi(
        db,
        project_id,
        async (anthropicKey) => {
          const { object } = await withLlmUsage(db, { ...usageCtx, model: anthropicKey.model ?? TEST_GEN_MODEL, keySource: anthropicKey.source }, () => claudeGenerateObject({
            apiKey: anthropicKey.key,
            model: anthropicKey.model ?? TEST_GEN_MODEL,
            effort: TEST_GEN_EFFORT,
            system: SYSTEM_PROMPT,
            prompt,
            schema: testGenSchema,
            // An 8k Playwright spec plus room for adaptive thinking.
            maxTokens: 8000 + THINKING_HEADROOM_TOKENS,
          }))
          return object
        },
        async (openaiKey) => {
          const { object } = await withLlmUsage(db, { ...usageCtx, model: openaiKey.model ?? STAGE2_FALLBACK, keySource: openaiKey.source }, () => generateObject({
            model: openAiProvider({ apiKey: openaiKey.key, baseURL: openaiKey.baseUrl })(openaiKey.model ?? STAGE2_FALLBACK, { structuredOutputs: false }),
            system: SYSTEM_PROMPT,
            prompt,
            schema: testGenSchema,
            maxTokens: 8000,
          }))
          return object
        },
        { feature: 'test-gen-from-story', tier: 'standard' },
      )
      output = result
      llmSpan.end({ model: routeModel ?? (usedProvider === 'openai' ? STAGE2_FALLBACK : TEST_GEN_MODEL) })
      await trace.end()
    } catch (err) {
      llmSpan.end({ model: TEST_GEN_MODEL, error: err instanceof Error ? err.message : String(err) })
      await trace.end().catch(() => {})
      // Log the raw error server-side, but never echo err.message to the
      // client — raw messages can leak internals (CodeQL js/stack-trace-exposure).
      log.error('test-gen-from-story LLM failed', { project_id, error: errorForLog(err) })
      const message = err instanceof LlmFailoverError
        ? 'All LLM keys exhausted. Add backup keys in Settings → AI keys.'
        : 'Test generation failed. See server logs for details.'
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'LLM_FAILED', message } }),
        { status: 503, headers: { 'Content-Type': 'application/json' } },
      )
    }

    // Scan BOTH the test source and the firecrawl_actions YAML — the latter
    // is returned to the caller and executed in Firecrawl cloud, so a leaked
    // secret there is just as dangerous as one in the test body.
    if (hasSecret(output.contents) || (output.firecrawl_actions ? hasSecret(output.firecrawl_actions) : false)) {
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'SECRET_DETECTED', message: 'LLM emitted a secret in generated code — aborted.' } }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      )
    }

    // Scheduled row is Firecrawl when the actions are runnable, the story is
    // not behind a login wall, and a public URL is known. The Playwright spec
    // is stored on that row as well (playwrightSource): the runner ignores it,
    // and a missed PR no longer drops the spec. Otherwise the row stays local
    // so the cron does not record no_target_url every tick.
    const approvalStatus = automation_mode === 'auto' ? 'approved' : 'pending_review'
    const stored = storedQaStoryScript({
      playwright: output.contents,
      firecrawlActions: output.firecrawl_actions,
      pages: runPages,
      baseUrls: [base_url, app?.base_url, app?.staging_url, app?.preview_url],
      story,
    })
    const row = qaStoryInsertRow({
      projectId: project_id,
      name: story.title,
      prompt: story.goal,
      stored,
      approvalStatus,
      automationMode: automation_mode,
      storyId: story.id,
      generationModel: TEST_GEN_MODEL,
    })
    const { data: qaStory, error: qaErr } = await db
      .from('qa_stories')
      .insert(row)
      .select('id')
      .single()

    // A failed insert must be fatal: without a qa_stories row the approval /
    // runner flows have nothing to act on, so returning ok:true (and possibly
    // opening a PR) would leave the system in an inconsistent state.
    if (qaErr || !qaStory) {
      log.error('Failed to insert qa_story', { project_id, story_node_id, error: qaErr ? errorForLog(qaErr) : undefined })
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'QA_STORY_INSERT_FAILED', message: 'Failed to persist the generated QA story.' } }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const qaStoryId = qaStory.id
    let prUrl: string | null = null
    let prReason: string | undefined

    // Open draft PR if requested
    if (open_pr) {
      const outcome = await openStoryTestPr(db, project_id, {
        path: output.path,
        contents: output.contents,
        title: story.title,
        summary: output.summary,
        storyId: story.id,
      })
      if ('url' in outcome) prUrl = outcome.url
      else prReason = outcome.reason
    }

    // Update qa_story with PR url if available. Await + inspect error rather
    // than chaining `.catch` (PostgREST builders have no `.catch`).
    if (qaStoryId && prUrl) {
      const { error: prUpdateErr } = await db.from('qa_stories').update({ generated_pr_url: prUrl }).eq('id', qaStoryId)
      if (prUpdateErr) log.warn('failed to attach PR url to qa_story', { qaStoryId, error: errorForLog(prUpdateErr) })
    }

    // System actor for automated (non-user) runs. actor_id is NOT NULL with no
    // FK, so a nil UUID is a safe sentinel that keeps these rows distinguishable
    // from real users when filtering the audit log.
    await logAudit(
      db,
      project_id,
      '00000000-0000-0000-0000-000000000000',
      'inventory.test_gen',
      'qa_story',
      qaStoryId ?? story_node_id,
      {
        story_node_id,
        automation_mode,
        approval_status: approvalStatus,
        pr_url: prUrl,
        ...(prReason ? { pr_reason: prReason } : {}),
        browser_provider: stored.browser_provider,
      },
      { actorType: 'agent' },
    )

    log.info('test-gen-from-story complete', {
      project_id,
      story_node_id,
      qaStoryId,
      prUrl,
      prReason,
      approvalStatus,
      browser_provider: stored.browser_provider,
    })

    return new Response(
      JSON.stringify({
        ok: true,
        data: {
          qaStoryId,
          prUrl,
          ...(prReason ? { prReason } : {}),
          approvalStatus,
          path: output.path,
          needsHumanReview: output.needsHumanReview,
          firecrawlActionsYaml: output.firecrawl_actions ?? null,
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }),
)
