// test-gen-from-report — report → Playwright spec + draft PR (whitepaper §4.5)
// With mode `acceptance`: report's acceptance criteria → a cloud QA story, no PR (acceptance.ts, D20).
//
// Invoked from `api` POST …/test-gen/from-report/:reportId with the service-role
// bearer. Loads the report + GitHub repo settings, asks the project BYOK LLM for
// a single new Playwright test file, then opens a draft PR via GitHub REST
// (same transport pattern as fix-worker — no Octokit in Deno).

import { generateObject } from 'npm:ai@4'
import { reportForModel } from '../_shared/report-for-model.ts'
import { openAiProvider } from '../_shared/openai-compat.ts'
import { z } from 'npm:zod@3'

import { getServiceClient } from '../_shared/db.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { withSentry } from '../_shared/sentry.ts'
import { safeErrorResponse } from '../_shared/safe-error.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { withAnthropicOrOpenAi, LlmFailoverError } from '../_shared/llm-failover.ts'
import { STAGE2_FALLBACK, STAGE2_MODEL, TEST_GEN_EFFORT } from '../_shared/models.ts'
import { claudeGenerateObject } from '../_shared/claude-messages.ts'
import { withLlmUsage } from '../_shared/llm-usage.ts'
import { resolveClaudeModel } from '../_shared/claude-request.ts'
import { logAudit } from '../_shared/audit.ts'
import { reportQaStoryRow } from './story-row.ts'
import { createTrace } from '../_shared/observability.ts'
import { tagLangfuseTrace } from '../_shared/sentry.ts'
import { platformGithubTokenFor } from '../_shared/github.ts'
import { projectOrgRow } from '../_shared/project-org.ts'
import { withAiGeneratedLabel, withAiGeneratedLine, withAiGeneratedTrailer } from '../_shared/ai-disclosure.ts'
import { timelineSteps } from '../_shared/repro-timeline.ts'
import { acceptanceCheckHandler } from './acceptance.ts'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
  env: { get(name: string): string | undefined }
}

const log = rootLog.child('test-gen-from-report')

const testGenSchema = z.object({
  path: z.string().describe('Repo-relative path for the new test file, under tests/ or e2e/'),
  contents: z.string().describe('Full TypeScript source for a Playwright test'),
  summary: z.string().max(200).describe('One-line PR title fragment'),
  rationale: z.string().describe('Why this test covers the report'),
  needsHumanReview: z.boolean().describe('True when selectors or flow are uncertain'),
})

type TestGenOutput = z.infer<typeof testGenSchema>

const SYSTEM_PROMPT = `You are a senior test engineer writing a Playwright regression test from a bug report.

Rules:
1. Output exactly ONE test file in TypeScript using @playwright/test.
2. Prefer role- and text-based selectors; use data-testid only when the report's environment provides nearest_testid.
3. The test should fail on the reported bug and pass once the product is fixed — assert something concrete (visible copy, URL, or network).
4. Never hardcode secrets, tokens, or production passwords. Use test.only / .skip only if the user must supply credentials — default to a normal test.
5. Keep the file self-contained: import test, expect from '@playwright/test', use a relative baseURL pattern or process.env.BASE_URL if needed.
6. Do NOT emit placeholders like "TODO" as the entire test body — write a real flow or set needsHumanReview=true with a minimal skeleton.
7. This test guards the bug from coming back (a "bug guard"). Put the comment \`// mushi-report: <report id>\` on the line above it, pass \`{ tag: '@mushi-guard', annotation: { type: 'mushi-report', description: '<report id>' } }\` as its details, and name it for the behaviour it protects ("keeps the draft when the sheet closes"), never "regression for <id>". When the report lists a recorded path, follow those steps.`

const SECRET_PATTERNS = [
  /sk-(ant-|or-|proj-|live-)?[a-zA-Z0-9_-]{20,}/,
  /ghp_[a-zA-Z0-9]{36}/,
  /AIza[a-zA-Z0-9_-]{35}/,
  /AKIA[A-Z0-9]{16}/,
]

function containsObviousSecret(content: string): boolean {
  return SECRET_PATTERNS.some((p) => p.test(content))
}

interface Body {
  project_id?: string
  report_id?: string
  triggered_by?: string
  /** `acceptance`: an acceptance check from the report's criteria, no PR (acceptance.ts, D20). */
  mode?: string
  /** For mode acceptance: `console` (a person on the bug page) or `triage` (classify-report). */
  origin?: string
}

interface ResolvedRepo {
  owner: string
  repo: string
  defaultBranch: string
  scopeDirectory?: string
}

function parseGithubUrl(url: string): { owner: string; repo: string } | null {
  const cleaned = url.replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/')
  const match = cleaned.match(/github\.com\/([^/]+)\/([^/]+)/)
  if (!match) return null
  return { owner: match[1], repo: match[2] }
}

async function resolveRepo(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  settings: Record<string, unknown> | null,
): Promise<ResolvedRepo | null> {
  const { data: primaryRepo } = await db
    .from('project_repos')
    .select('repo_url, default_branch, path_globs')
    .eq('project_id', projectId)
    .eq('is_primary', true)
    .maybeSingle()

  const url =
    primaryRepo?.repo_url ??
    (settings?.github_repo_url as string | undefined) ??
    (settings?.codebase_repo_url as string | undefined) ??
    ''
  if (!url) return null
  const parsed = parseGithubUrl(url)
  if (!parsed) return null
  const globs = (primaryRepo?.path_globs as string[] | null) ?? null
  const scopeDirectory =
    globs && globs.length > 0 && typeof globs[0] === 'string'
      ? globs[0].replace(/\/\*\*?$/, '').replace(/^\.?\//, '')
      : undefined

  return {
    owner: parsed.owner,
    repo: parsed.repo,
    defaultBranch: primaryRepo?.default_branch ?? 'main',
    scopeDirectory,
  }
}

const TEST_PATH_PATTERNS = [/__tests__\//, /\.test\./, /\.spec\./, /^test\//, /^tests\//, /^e2e\//]

function isAllowedTestPath(filePath: string, scopeDir: string | undefined): boolean {
  const normalized = filePath.replace(/\\/g, '/')
  // Tests usually live at repo root (e2e/, tests/) — always allow recognized
  // test paths even when `path_globs` scopes app source to a subdirectory.
  if (TEST_PATH_PATTERNS.some((p) => p.test(normalized))) return true
  if (!scopeDir) return false
  return normalized.startsWith(scopeDir.replace(/\\/g, '/'))
}

async function resolveGithubToken(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
): Promise<string | null> {
  const resolveRef = async (ref: string): Promise<string | null> => {
    if (ref.startsWith('vault://')) {
      const id = ref.slice('vault://'.length)
      const { data: secret, error: vaultErr } = await db.rpc('vault_get_secret', { secret_id: id })
      return !vaultErr && typeof secret === 'string' && secret.length > 0 ? secret : null
    }
    return ref.length > 0 ? ref : null
  }

  // Project-level token.
  const { data, error } = await db
    .from('project_settings')
    .select('github_installation_token_ref')
    .eq('project_id', projectId)
    .maybeSingle()

  if (!error && data?.github_installation_token_ref) {
    const resolved = await resolveRef(String(data.github_installation_token_ref))
    if (resolved) return resolved
  }

  // Org-level default.
  const { data: projectRow } = await projectOrgRow(db, projectId)
  const orgId = (projectRow as { organization_id: string | null } | null)?.organization_id ?? null
  if (orgId) {
    const { data: orgRow } = await db
      .from('organization_integration_settings')
      .select('github_installation_token_ref')
      .eq('organization_id', orgId)
      .maybeSingle()
    if (orgRow?.github_installation_token_ref) {
      const resolved = await resolveRef(String(orgRow.github_installation_token_ref))
      if (resolved) return resolved
    }
  }

  return platformGithubTokenFor(db, projectId)
}

function buildUserPrompt(report: Record<string, unknown>, repo: ResolvedRepo): string {
  // ADR 0129: the recorded path as steps (paths only, no query values; bug-guards.ts timelineSteps).
  const recorded = timelineSteps(report.repro_timeline)
  report = reportForModel(report)
  const env = (report.environment ?? {}) as Record<string, unknown>
  const repro = (report.reproduction_steps ?? []) as string[]
  const classification = report.classification ?? null

  return `## Bug report
id: ${report.id}
summary: ${report.summary ?? '(none)'}
description: ${report.description ?? '(none)'}
category: ${report.category} | severity: ${report.severity ?? 'n/a'}
component: ${report.component ?? 'n/a'}

## Stage 2
${JSON.stringify(report.stage2_analysis ?? {}, null, 2)}

## Reproduction steps
${repro.length > 0 ? repro.map((s, i) => `${i + 1}. ${s}`).join('\n') : '(none)'}

## Recorded path before the report
${recorded.length > 0 ? recorded.map((s) => `- ${s}`).join('\n') : '(none)'}

## Capture environment (JSON)
${JSON.stringify(env, null, 2)}

## Classification (graph / triage hints)
${JSON.stringify(classification, null, 2)}

## Target repository
${repo.owner}/${repo.repo} (default: ${repo.defaultBranch})
${repo.scopeDirectory ? `Scope directory prefix for app code: ${repo.scopeDirectory} — place tests under tests/ or e2e/ at repo root unless the repo clearly uses another convention.` : ''}

## Task
Write one Playwright spec that reproduces this bug. Prefer stable selectors from nearest_testid or role-based queries.`
}

async function ghFetch(url: string, init: RequestInit): Promise<unknown> {
  const res = await fetch(url, init)
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`GitHub ${init.method ?? 'GET'} ${url} → ${res.status}: ${text.slice(0, 200)}`)
  }
  return res.json()
}

async function ghFetchOptional(url: string, init: RequestInit): Promise<unknown | null> {
  const res = await fetch(url, init)
  if (res.status === 404) return null
  if (!res.ok) return null
  try {
    return await res.json()
  } catch {
    return null
  }
}

interface PrResult {
  url: string
  number: number
  branch: string
}

async function createTestGenPr(input: {
  token: string
  owner: string
  repo: string
  defaultBranch: string
  reportId: string
  out: TestGenOutput
}): Promise<PrResult> {
  const { token, owner, repo, defaultBranch, reportId, out } = input
  const branch = `mushi/test-gen-${reportId.slice(0, 8)}-${Date.now().toString(36)}`

  const baseHeaders = {
    'Authorization': `Bearer ${token}`,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'mushi-mushi-test-gen/1.0',
  }

  const refRes = await ghFetch(
    `https://api.github.com/repos/${owner}/${repo}/git/refs/heads/${defaultBranch}`,
    { headers: baseHeaders },
  )
  const baseSha = (refRes as { object: { sha: string } }).object.sha

  await ghFetch(`https://api.github.com/repos/${owner}/${repo}/git/refs`, {
    method: 'POST',
    headers: baseHeaders,
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseSha }),
  })

  const existing = await ghFetchOptional(
    `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(out.path)}?ref=${encodeURIComponent(branch)}`,
    { headers: baseHeaders },
  )
  const existingSha =
    existing && typeof (existing as Record<string, unknown>).sha === 'string'
      ? (existing as { sha: string }).sha
      : undefined

  await ghFetch(
    `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(out.path)}`,
    {
      method: 'PUT',
      headers: baseHeaders,
      body: JSON.stringify({
        message: withAiGeneratedTrailer(`test: ${out.summary}`, 'test-gen'),
        content: btoa(unescape(encodeURIComponent(out.contents))),
        branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    },
  )

  const title = `test: ${out.summary.trim()}`.slice(0, 240)
  const reviewBanner = out.needsHumanReview
    ? '> ⚠️ **The test generator flagged this PR for human review** — verify selectors and assertions.\n\n'
    : ''
  const body = withAiGeneratedLine(
    `${reviewBanner}## Mushi Mushi — test from report \`${reportId}\`\n\n${out.rationale}\n\n---\n*Generated by Mushi Mushi test-gen-from-report. Review before merging.*`,
  )

  const prRes = await ghFetch(`https://api.github.com/repos/${owner}/${repo}/pulls`, {
    method: 'POST',
    headers: baseHeaders,
    body: JSON.stringify({
      title,
      head: branch,
      base: defaultBranch,
      draft: true,
      body,
    }),
  }) as { number: number; html_url: string }

  await ghFetchOptional(`https://api.github.com/repos/${owner}/${repo}/issues/${prRes.number}/labels`, {
    method: 'POST',
    headers: baseHeaders,
    body: JSON.stringify({ labels: withAiGeneratedLabel(['mushi-test-gen']) }),
  })

  return { url: prRes.html_url, number: prRes.number, branch }
}

async function handler(req: Request): Promise<Response> {
  const unauthorized = requireServiceRoleAuth(req)
  if (unauthorized) return unauthorized

  let body: Body
  try {
    const raw: unknown = await req.json()
    body = raw as Body
  } catch {
    return new Response(JSON.stringify({ ok: false, error: { code: 'BAD_JSON', message: 'Body must be JSON' } }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const projectId = typeof body.project_id === 'string' ? body.project_id : ''
  const reportId = typeof body.report_id === 'string' ? body.report_id : ''
  const triggeredBy = typeof body.triggered_by === 'string' ? body.triggered_by : 'system'

  if (!projectId || !reportId) {
    return new Response(
      JSON.stringify({ ok: false, error: { code: 'VALIDATION', message: 'project_id and report_id required' } }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const db = getServiceClient()

  if (body.mode === 'acceptance') {
    return acceptanceCheckHandler(db, { project_id: projectId, report_id: reportId, origin: body.origin === 'triage' ? 'triage' : 'console', triggered_by: triggeredBy })
  }

  const [{ data: report, error: reportErr }, { data: settings }] = await Promise.all([
    db
      .from('reports')
      .select(
        'id, project_id, description, summary, category, severity, component, classification, ' +
          'stage2_analysis, reproduction_steps, repro_timeline, environment',
      )
      .eq('id', reportId)
      .eq('project_id', projectId)
      .is('restricted_at', null)
      .maybeSingle(),
    db
      .from('project_settings')
      .select('github_repo_url, codebase_repo_url, stage2_model')
      .eq('project_id', projectId)
      .maybeSingle(),
  ])

  if (reportErr || !report) {
    return new Response(
      JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found for project' } }),
      { status: 404, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const repo = await resolveRepo(db, projectId, settings as Record<string, unknown> | null)
  if (!repo) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: { code: 'NO_REPO', message: 'No GitHub repository configured for this project' },
      }),
      { status: 422, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const token = await resolveGithubToken(db, projectId)
  if (!token) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: { code: 'NO_GITHUB_TOKEN', message: 'GitHub token not configured' },
      }),
      { status: 422, headers: { 'Content-Type': 'application/json' } },
    )
  }

  // Same per-project model as Stage 2, so it must use the Claude path that
  // works on Sonnet 5.5 (AI SDK v4 would 400 on its temperature / tool_choice).
  const modelId = resolveClaudeModel(
    typeof settings?.stage2_model === 'string' ? settings.stage2_model : null,
    STAGE2_MODEL,
  )

  let generated: TestGenOutput
  const trace = createTrace('test-gen-from-report', { projectId, reportId })
  tagLangfuseTrace(trace.id)
  const llmSpan = trace.span('generate-test')
  const usageCtx = {
    functionName: 'test-gen-from-report',
    stage: 'generate-test',
    projectId,
    reportId,
    primaryModel: modelId,
    langfuseTraceId: trace.id,
    // A test the user asked for; withAnthropicOrOpenAi checks the wallet first.
    billHosted: true,
  }
  try {
    const { result, model: routeModel, usedProvider } = await withAnthropicOrOpenAi(
      db,
      projectId,
      async (anthropicResolved) => {
        const { object } = await withLlmUsage(db, { ...usageCtx, model: anthropicResolved.model ?? modelId, keySource: anthropicResolved.source }, () => claudeGenerateObject({
          apiKey: anthropicResolved.key,
          model: anthropicResolved.model ?? modelId,
          schema: testGenSchema,
          effort: TEST_GEN_EFFORT,
          system: SYSTEM_PROMPT,
          prompt: buildUserPrompt(report as unknown as Record<string, unknown>, repo),
        }))
        return object
      },
      async (openaiResolved) => {
        const openai = openAiProvider({
          apiKey: openaiResolved.key,
          ...(openaiResolved.baseUrl ? { baseURL: openaiResolved.baseUrl } : {}),
        })
        const { object } = await withLlmUsage(db, { ...usageCtx, model: openaiResolved.model ?? STAGE2_FALLBACK, keySource: openaiResolved.source }, () => generateObject({
          model: openai(openaiResolved.model ?? STAGE2_FALLBACK),
          schema: testGenSchema,
          system: SYSTEM_PROMPT,
          prompt: buildUserPrompt(report as unknown as Record<string, unknown>, repo),
          maxRetries: 1,
        }))
        return object
      },
      { feature: 'test-gen-from-report', tier: 'standard' },
    )
    generated = result
    llmSpan.end({ model: routeModel ?? (usedProvider === 'openai' ? STAGE2_FALLBACK : modelId) })
    await trace.end()
  } catch (err) {
    llmSpan.end({ model: modelId, error: err instanceof Error ? err.message : String(err) })
    await trace.end().catch(() => {})
    // Capture the raw error for the logs, but return a static, non-revealing
    // message to the client (CodeQL js/stack-trace-exposure).
    const detail = err instanceof Error ? err.message : String(err)
    log.error('LLM test generation failed', { reportId, projectId, error: detail })
    const message = err instanceof LlmFailoverError
      ? 'All LLM keys exhausted. Add backup keys in Settings → API Key Pool.'
      : 'Test generation failed. See server logs for details.'
    return new Response(
      JSON.stringify({ ok: false, error: { code: 'LLM_FAILED', message } }),
      { status: 502, headers: { 'Content-Type': 'application/json' } },
    )
  }

  if (!isAllowedTestPath(generated.path, repo.scopeDirectory)) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: {
          code: 'PATH_REJECTED',
          message: 'Generated path must be a test file under tests/, e2e/, or **/*.(spec|test).ts',
        },
      }),
      { status: 422, headers: { 'Content-Type': 'application/json' } },
    )
  }

  if (containsObviousSecret(generated.contents)) {
    return new Response(
      JSON.stringify({ ok: false, error: { code: 'SECRET_PATTERN', message: 'Generated test matched secret heuristic' } }),
      { status: 422, headers: { 'Content-Type': 'application/json' } },
    )
  }

  try {
    const pr = await createTestGenPr({
      token,
      owner: repo.owner,
      repo: repo.repo,
      defaultBranch: repo.defaultBranch,
      reportId,
      out: generated,
    })

    await logAudit(db, projectId, triggeredBy, 'inventory.test_gen', 'report', reportId, {
      pr_url: pr.url,
      path: generated.path,
      branch: pr.branch,
    })

    // Also create a qa_stories row so the generated test surfaces in the
    // QA Coverage suite. This is fire-and-forget — a failure here does not
    // roll back the PR that was already opened.
    try {
      await db.from('qa_stories').insert(reportQaStoryRow({
        projectId,
        reportId,
        summary: (report as { summary?: string | null }).summary,
        prompt: buildUserPrompt(report as unknown as Record<string, unknown>, repo),
        script: generated.contents,
        prUrl: pr.url,
      }))
      log.info('qa_stories row created for generated test', { projectId, reportId })
    } catch (qaErr) {
      log.warn('Failed to create qa_stories row (non-fatal)', { projectId, reportId, err: String(qaErr) })
    }

    return new Response(
      JSON.stringify({
        ok: true,
        data: { prUrl: pr.url, prNumber: pr.number, branch: pr.branch, path: generated.path },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log.error('PR creation failed', { reportId, msg })
    return safeErrorResponse({ code: 'GITHUB_ERROR', status: 502 })
  }
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('test-gen-from-report', handler))
}
