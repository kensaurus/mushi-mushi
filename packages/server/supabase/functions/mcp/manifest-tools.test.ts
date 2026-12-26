import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts';

import { buildManifestTools, manifestToolRequiresProject } from './manifest-tools.ts';

class TestMcpError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

Deno.test('hosted add_byok_key preserves numeric priority and numeric defaults', async () => {
  const calls: Array<{ path: string; init: RequestInit }> = [];
  const tools = buildManifestTools({
    apiCall: (path, init) => {
      calls.push({ path, init });
      return Promise.resolve({ ok: true });
    },
    requireString: (value, name) => {
      if (typeof value !== 'string' || !value) throw new Error(`${name} is required`);
    },
    McpError: TestMcpError,
    ERR_INVALID_PARAMS: -32602,
    ERR_INVALID_REQUEST: -32600,
  });
  const context = {
    authHeaders: { Authorization: 'Bearer redacted' },
    projectIdHint: '3a1763bf-5a64-4e42-abde-85dc0219787d',
  };

  await tools.add_byok_key.handler(
    {
      projectId: context.projectIdHint,
      provider: 'firecrawl',
      key: 'fc-redacted-test-key',
      priority: 25,
    },
    context,
  );
  await tools.add_byok_key.handler(
    {
      projectId: context.projectIdHint,
      provider: 'browserbase',
      key: 'bb-redacted-test-key',
    },
    context,
  );

  const explicitBody = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
  const defaultBody = JSON.parse(String(calls[1]?.init.body)) as Record<string, unknown>;
  assertEquals(explicitBody.priority, 25);
  assertEquals(typeof explicitBody.priority, 'number');
  assertEquals(defaultBody.priority, 100);
  assertEquals(typeof defaultBody.priority, 'number');
});

Deno.test('manifest tools advertise the canonical input schema, title and hints', async () => {
  const { MCP_DISCOVERY } = await import('../_shared/mcp-server-card.ts');
  const manifest = (await import('../_shared/mcp-hosted-tool-manifest.json', { with: { type: 'json' } })).default as Record<
    string,
    { scope: string; required?: string[] }
  >;
  const tools = buildManifestTools({
    apiCall: () => Promise.resolve({}),
    requireString: () => {},
    McpError: TestMcpError,
    ERR_INVALID_PARAMS: -32602,
    ERR_INVALID_REQUEST: -32600,
  });
  let withCanonical = 0;
  for (const [name, def] of Object.entries(tools)) {
    const canonical = MCP_DISCOVERY.tools[name];
    if (!canonical) continue;
    withCanonical++;
    assertEquals(def.inputSchema, canonical.inputSchema, `${name} inputSchema`);
    assertEquals(def.title, canonical.title, `${name} title`);
    assertEquals(def.description, canonical.description, `${name} description`);
    // The handler enforces spec.required; the advertised schema must declare them.
    const properties = Object.keys((def.inputSchema.properties ?? {}) as Record<string, unknown>);
    for (const req of manifest[name]?.required ?? []) {
      assertEquals(properties.includes(req), true, `${name} advertises required parameter ${req}`);
    }
    // A write tool without an explicit destructiveHint reads as destructive in clients.
    if (def.scope === 'mcp:write') {
      assertEquals(typeof def.annotations?.destructiveHint, 'boolean', `${name} destructiveHint`);
    }
  }
  assertEquals(withCanonical > 40, true, `only ${withCanonical} manifest tools matched the catalog`);
});

// ── Casing, wire mapping and output shapes (2026-09-22) ──────────────────────
// Handlers read the catalog's camelCase names (handleToolsCall renames
// snake_case aliases first) and map them to the field names each route reads;
// results match the catalog outputSchema the tool now advertises.

function recordingTools(respond: (path: string) => unknown = () => ({})) {
  const calls: Array<{ path: string; init: RequestInit & { headers: Record<string, string> } }> = [];
  const tools = buildManifestTools({
    apiCall: (path, init) => {
      calls.push({ path, init });
      return Promise.resolve(respond(path));
    },
    requireString: (value, name) => {
      if (typeof value !== 'string' || !value) throw new TestMcpError(-32602, `${name} is required`);
    },
    McpError: TestMcpError,
    ERR_INVALID_PARAMS: -32602,
    ERR_INVALID_REQUEST: -32600,
  });
  return { tools, calls };
}

const CTX = { authHeaders: { Authorization: 'Bearer redacted' }, projectIdHint: '3a1763bf-5a64-4e42-abde-85dc0219787d' };
const bodyOf = (init: RequestInit) => JSON.parse(String(init.body)) as Record<string, unknown>;

Deno.test('manifest tools send the wire field names their routes read', async () => {
  const { tools, calls } = recordingTools();
  await tools.award_bonus_points.handler({ externalUserId: 'u1', points: 500, reason: 'found a P0' }, CTX);
  assertEquals(bodyOf(calls[0].init), { external_user_id: 'u1', points: 500, reason: 'found a P0' });
  await tools.set_tier.handler({ externalUserId: 'u1', tierSlug: 'champion' }, CTX);
  assertEquals(bodyOf(calls[1].init), { external_user_id: 'u1', tier_slug: 'champion' });
  await tools.checkin_pipeline_step.handler({ runId: 'run-1', stepIndex: 0, status: 'passed', prUrl: 'https://gh/pr/1' }, CTX);
  assertEquals(calls[2].path, '/v1/admin/skills/pipelines/run-1/steps/0/checkin');
  assertEquals(bodyOf(calls[2].init), { status: 'passed', pr_url: 'https://gh/pr/1' });
  await tools.start_skill_pipeline.handler({ rootSkillSlug: 'workflow-fix-and-ship', reportId: 'r1' }, CTX);
  assertEquals(bodyOf(calls[3].init), { root_skill_slug: 'workflow-fix-and-ship', report_id: 'r1', project_id: CTX.projectIdHint });
});

Deno.test('a required number is checked for presence, not as a string', async () => {
  const { tools } = recordingTools();
  // points=500 used to fail requireString; stepIndex=0 is falsy but present.
  await tools.award_bonus_points.handler({ externalUserId: 'u1', points: 500, reason: 'r' }, CTX);
  await tools.checkin_pipeline_step.handler({ runId: 'run-1', stepIndex: 0, status: 'passed' }, CTX);
  let threw = false;
  try {
    await tools.award_bonus_points.handler({ externalUserId: 'u1', reason: 'r' }, CTX);
  } catch (err) {
    threw = err instanceof TestMcpError && /points is required/.test(err.message);
  }
  assertEquals(threw, true);
});

Deno.test('optional query parameters are dropped when unset; booleans are flags', async () => {
  const { tools, calls } = recordingTools(() => ({}));
  await tools.get_file_summary.handler({ filePath: 'src/app.ts' }, CTX);
  assertEquals(calls[0].path, `/v1/admin/projects/${CTX.projectIdHint}/codebase/summary?file_path=src%2Fapp.ts`);
  await tools.get_file_summary.handler({ filePath: 'src/app.ts', symbolName: 'main', force: true }, CTX);
  assertEquals(calls[1].path, `/v1/admin/projects/${CTX.projectIdHint}/codebase/summary?file_path=src%2Fapp.ts&symbol_name=main&force=1`);
  await tools.analyze_codebase_impact.handler({ paths: ['a.ts', 'b.ts'], fixId: 'f1' }, CTX);
  assertEquals(calls[2].path, `/v1/admin/projects/${CTX.projectIdHint}/codebase/impact?paths=a.ts%2Cb.ts&fix_id=f1`);
  await tools.get_codebase_tour.handler({ force: false }, CTX);
  assertEquals(calls[3].path, `/v1/admin/projects/${CTX.projectIdHint}/codebase/tour`);
});

Deno.test('get_repo_digest maps the catalog arguments onto the digest route', async () => {
  const { tools, calls } = recordingTools(() => ({}));
  await tools.get_repo_digest.handler({}, CTX);
  assertEquals(calls[0].path, `/v1/admin/projects/${CTX.projectIdHint}/codebase/digest`);
  await tools.get_repo_digest.handler(
    { reportId: 'r-1', budgetTokens: 20000, include: ['src/**', '*.md'], exclude: ['tests/'], ref: 'main' },
    CTX,
  );
  assertEquals(
    calls[1].path,
    `/v1/admin/projects/${CTX.projectIdHint}/codebase/digest?budget=20000&report_id=r-1&include=src%2F**%2C*.md&exclude=tests%2F&ref=main`,
  );
  assertEquals(tools.get_repo_digest.scope, 'mcp:read');
  assertEquals(tools.get_repo_digest.annotations?.readOnlyHint, true);
});

Deno.test('get_repo_digest answers in pages under the 50,000-character inline limit of Claude Code, pinned to one commit', async () => {
  const sha = 'a'.repeat(40);
  // A default 50,000-token digest is about 200,000 characters, with quotes and newlines to escape.
  const line = 'export const value = "quoted";\tconsole.log(value)\n';
  const text = line.repeat(Math.ceil(200_000 / line.length));
  const files = Array.from({ length: 300 }, (_, i) => ({ path: `src/file-${i}.ts`, tokens: 500, truncated: false }));
  const { tools, calls } = recordingTools(() => ({ sha, ref: 'main', total_tokens: 50_000, budget_tokens: 50_000, files, dropped: files, text }));
  let page = (await tools.get_repo_digest.handler({}, CTX)) as { text: string; files?: unknown[]; dropped?: unknown; page: { next_cursor: string | null } };
  let collected = '';
  let pages = 0;
  for (;;) {
    pages++;
    const serialized = JSON.stringify(page, null, 2).length;
    if (serialized > 40_000) throw new Error(`page ${pages} is ${serialized} characters`);
    if (pages === 1) assertEquals(page.files?.length, 100);
    else assertEquals(page.files, undefined);
    assertEquals(page.dropped, undefined);
    collected += page.text;
    if (!page.page.next_cursor) break;
    page = (await tools.get_repo_digest.handler({ cursor: page.page.next_cursor }, CTX)) as typeof page;
    if (pages > 20) throw new Error('too many pages');
  }
  assertEquals(collected, text);
  // Every later page asks for the commit the first page pinned.
  for (const call of calls.slice(1)) assertEquals(new URL(call.path, 'https://x').searchParams.get('ref'), sha);
  await assertRejects(() => tools.get_repo_digest.handler({ cursor: 'not-a-cursor' }, CTX));
});

Deno.test('get_repo_digest declares anthropic/maxResultSizeChars in tools/list and honours pageChars', async () => {
  const sha = 'c'.repeat(40);
  const text = 'x'.repeat(120) + '\n';
  const big = text.repeat(2_000);
  const { tools } = recordingTools(() => ({ sha, ref: 'main', text: big }));
  assertEquals(tools.get_repo_digest._meta?.['anthropic/maxResultSizeChars'], 150_000);
  const page = (await tools.get_repo_digest.handler({ pageChars: 150_000 }, CTX)) as { text: string };
  const size = JSON.stringify(page, null, 2).length;
  if (size > 150_000 || size < 100_000) throw new Error(`page of ${size} characters`);
  // That the hosted tools/list passes a tool's _meta through is asserted on
  // mcp/index.ts in packages/server/src/__tests__/mcp-chat-connection.test.ts
  // (deno test runs without read permission).
});

Deno.test('run-now tools POST to their run routes for the hinted project', async () => {
  const { tools, calls } = recordingTools(() => ({ started: true }));
  await tools.run_radar.handler({}, CTX);
  await tools.refresh_recipe.handler({}, CTX);
  await tools.run_design_deviance.handler({}, CTX);
  await tools.run_store_review.handler({ projectId: 'p-2' }, CTX);
  assertEquals(
    calls.map((c) => [c.init.method, c.path]),
    [
      ['POST', `/v1/admin/projects/${CTX.projectIdHint}/radar/run`],
      ['POST', `/v1/admin/projects/${CTX.projectIdHint}/recipe/refresh`],
      ['POST', `/v1/admin/projects/${CTX.projectIdHint}/design/deviance/run`],
      ['POST', '/v1/admin/projects/p-2/store/review'],
    ],
  );
  for (const name of ['run_radar', 'refresh_recipe', 'run_design_deviance', 'run_store_review']) {
    assertEquals(tools[name].scope, 'mcp:write', `${name} scope`);
    assertEquals(tools[name].annotations?.destructiveHint, false, `${name} destructiveHint`);
  }
});

Deno.test('an upkeep job is taken, and finished with a commit or with a reason (ADR 0161)', async () => {
  const { tools, calls } = recordingTools();
  const [jobId, holdId, commit] = ['5000000a-0000-4000-8000-000000000001', '5000000a-0000-4000-8000-000000000002', 'c'.repeat(40)];
  await tools.get_next_upkeep_job.handler({}, CTX);
  await tools.finish_upkeep_job.handler({ jobId, holdId, commit }, CTX);
  await tools.finish_upkeep_job.handler({ jobId, holdId, reason: 'still_used', nothingToDo: true, detail: 'A script calls it.' }, CTX);
  const base = `/v1/admin/projects/${CTX.projectIdHint}/upkeep`;
  assertEquals(
    calls.map((c) => [c.init.method, c.path, JSON.parse(String(c.init.body))]),
    [
      ['POST', `${base}/next`, {}],
      ['POST', `${base}/jobs/${jobId}/send`, { holdId, commit }],
      ['POST', `${base}/jobs/${jobId}/give-back`, { holdId, reason: 'still_used', nothingToDo: true, detail: 'A script calls it.' }],
    ],
  );
  for (const both of [{ jobId, holdId }, { jobId, holdId, commit, reason: 'x' }]) {
    await assertRejects(() => tools.finish_upkeep_job.handler(both, CTX), TestMcpError, 'not both');
  }
});

Deno.test('get_release_calendar, get_code_health and explain_finding read their routes', async () => {
  const { tools, calls } = recordingTools(() => ({}));
  await tools.get_release_calendar.handler({}, CTX);
  await tools.get_release_calendar.handler({ organizationId: 'org-1' }, CTX);
  await tools.get_code_health.handler({}, CTX);
  await tools.get_code_health.handler({ days: 90 }, CTX);
  await tools.explain_finding.handler({ findingId: 'f-1' }, CTX);
  assertEquals(calls.map((c) => c.path), [
    '/v1/admin/orgs/current/releases',
    '/v1/admin/orgs/org-1/releases',
    `/v1/admin/code-health?project_id=${CTX.projectIdHint}&days=30`,
    `/v1/admin/code-health?project_id=${CTX.projectIdHint}&days=90`,
    '/v1/admin/findings/f-1',
  ]);
  let threw = false;
  try {
    await tools.explain_finding.handler({}, CTX);
  } catch (err) {
    threw = err instanceof TestMcpError && /findingId is required/.test(err.message);
  }
  assertEquals(threw, true);
});

Deno.test('get_repo_diagram adds the overlay only when asked and a diagram exists', async () => {
  const diagramPath = `/v1/admin/projects/${CTX.projectIdHint}/codebase/diagram`;
  const drawn = recordingTools((path) =>
    path.endsWith('/overlay') ? { nodes: { api: { reports: [] } } } : { diagram: { id: 'd1' }, publication: { published: false } },
  );
  assertEquals(await drawn.tools.get_repo_diagram.handler({}, CTX), { diagram: { id: 'd1' }, publication: { published: false } });
  assertEquals(await drawn.tools.get_repo_diagram.handler({ overlay: true }, CTX), {
    diagram: { id: 'd1' },
    publication: { published: false },
    overlay: { nodes: { api: { reports: [] } } },
  });
  assertEquals(drawn.calls.map((c) => c.path), [diagramPath, diagramPath, `${diagramPath}/overlay`]);

  const empty = recordingTools(() => ({ diagram: null, publication: { published: false } }));
  assertEquals(await empty.tools.get_repo_diagram.handler({ overlay: true }, CTX), {
    diagram: null,
    publication: { published: false },
    overlay: null,
  });
  assertEquals(empty.calls.length, 1);
});

Deno.test('ask_codebase sends the message list the chat route requires', async () => {
  const { tools, calls } = recordingTools();
  await tools.ask_codebase.handler({ question: 'where is auth?', filePath: 'src/auth.ts', threadId: 't-1' }, CTX);
  assertEquals(bodyOf(calls[0].init), {
    messages: [{ role: 'user', content: 'where is auth?' }],
    threadId: 't-1',
    fileFocus: { file_path: 'src/auth.ts', symbol_name: null },
  });
});

Deno.test('submit_fix_result creates the attempt, completes it, and returns { ok, fixId }', async () => {
  const { tools, calls } = recordingTools((path) => (path === '/v1/admin/fixes' ? { fixId: 'fix-9' } : {}));
  const args = { reportId: 'r1', branch: 'fix/pay', prUrl: 'https://gh/pr/2', filesChanged: ['a.ts'], linesChanged: 4, summary: 'bind handler' };
  const result = await tools.submit_fix_result.handler(args, CTX);
  assertEquals(result, { ok: true, fixId: 'fix-9' });
  assertEquals(calls[0].init.method, 'POST');
  assertEquals(bodyOf(calls[0].init), { reportId: 'r1', agent: 'mcp' });
  assertEquals(calls[1].path, '/v1/admin/fixes/fix-9');
  assertEquals(calls[1].init.method, 'PATCH');
  const patch = bodyOf(calls[1].init);
  assertEquals([patch.status, patch.branch, patch.pr_url, patch.files_changed, patch.lines_changed], ['completed', 'fix/pay', 'https://gh/pr/2', ['a.ts'], 4]);
  // A retry with the same arguments derives the same Idempotency-Key.
  await tools.submit_fix_result.handler(args, CTX);
  const key = calls[0].init.headers['Idempotency-Key'];
  assertEquals(typeof key === 'string' && /^[0-9a-f-]{36}$/.test(key), true);
  assertEquals(calls[2].init.headers['Idempotency-Key'], key);
});

Deno.test('submit_fix_result with a verdict records a no-PR outcome (ADR 0076)', async () => {
  const { tools, calls } = recordingTools((path) => (path === '/v1/admin/fixes' ? { fixId: 'fix-10' } : {}));
  const result = await tools.submit_fix_result.handler({ reportId: 'r1', verdict: 'not_actionable', summary: 'The event has no stack.' }, CTX);
  assertEquals(result, { ok: true, fixId: 'fix-10' });
  const patch = bodyOf(calls[1].init);
  assertEquals([patch.status, patch.verdict, patch.verdict_reason, 'pr_url' in patch], ['failed', 'not_actionable', 'The event has no stack.', false]);
  // A fix without a verdict still needs its branch.
  let refused = false;
  try {
    await tools.submit_fix_result.handler({ reportId: 'r1', summary: 'x', filesChanged: [], linesChanged: 0 }, CTX);
  } catch {
    refused = true;
  }
  assertEquals(refused, true);
});

Deno.test('reopen_report, list_skills and get_account_overview return their catalog shapes', async () => {
  const { tools } = recordingTools((path) =>
    path.startsWith('/v1/admin/skills')
      ? [{ slug: 'a' }, { slug: 'b' }]
      : path === '/v1/admin/mcp/account-overview'
        ? { projects: [{ id: 'p1' }], total: 1, toolCount: 76 }
        : { id: 'r1', status: 'reopened' },
  );
  assertEquals(await tools.reopen_report.handler({ reportId: 'r1' }, CTX), { report: { id: 'r1', status: 'reopened' } });
  assertEquals(await tools.list_skills.handler({}, CTX), { skills: [{ slug: 'a' }, { slug: 'b' }], count: 2 });
  const overview = (await tools.get_account_overview.handler({}, CTX)) as Record<string, unknown>;
  assertEquals(overview.projects, [{ id: 'p1' }]);
  assertEquals(overview.active_project_id, CTX.projectIdHint);
  assertEquals(overview.toolCount, 76);
  assertEquals(typeof overview.multi_project_hint, 'string');
});

Deno.test('manifest tools advertise the catalog outputSchema', async () => {
  const { MCP_DISCOVERY } = await import('../_shared/mcp-server-card.ts');
  const { tools } = recordingTools();
  let withOutput = 0;
  for (const [name, def] of Object.entries(tools)) {
    assertEquals(def.outputSchema, MCP_DISCOVERY.tools[name]?.outputSchema, `${name} outputSchema`);
    if (def.outputSchema) withOutput++;
  }
  assertEquals(withOutput > 5, true, `only ${withOutput} manifest tools carry an outputSchema`);
});

Deno.test('a manifest tool scopes to the projectId the caller named (account-level key)', async () => {
  const calls: Array<{ path: string; init: RequestInit & { headers: Record<string, string> } }> = [];
  const tools = buildManifestTools({
    apiCall: (path, init) => {
      calls.push({ path, init: init as RequestInit & { headers: Record<string, string> } });
      return Promise.resolve({ keys: [] });
    },
    requireString: () => {},
    McpError: TestMcpError,
    ERR_INVALID_PARAMS: -32602,
    ERR_INVALID_REQUEST: -32600,
  });
  const context = { authHeaders: { Authorization: 'Bearer redacted' } };
  await tools.get_spend_down_status.handler({ projectId: '67a6453c-375d-41d7-833a-b33471159442' }, context);
  await tools.list_byok_keys.handler({}, context);
  assertEquals(calls[0].path, '/v1/admin/byok/spend-down');
  assertEquals(calls[0].init.headers['X-Mushi-Project-Id'], '67a6453c-375d-41d7-833a-b33471159442');
  assertEquals(calls[0].init.headers.Authorization, 'Bearer redacted');
  // No project named: the connection's own headers, unchanged.
  assertEquals(calls[1].init.headers['X-Mushi-Project-Id'], undefined);
});

Deno.test('QA run tools use the named project and the unwrapped runs list', async () => {
  const calls: Array<{ path: string; init: RequestInit & { headers: Record<string, string> } }> = [];
  const tools = buildManifestTools({
    apiCall: (path, init) => {
      calls.push({ path, init: init as RequestInit & { headers: Record<string, string> } });
      return Promise.resolve({ runs: [{ id: 'run-1', status: 'failed' }, { id: 'run-2', status: 'passed' }] });
    },
    requireString: (value, name) => {
      if (typeof value !== 'string' || !value) throw new Error(`${name} is required`);
    },
    McpError: TestMcpError,
    ERR_INVALID_PARAMS: -32602,
    ERR_INVALID_REQUEST: -32600,
  });
  const projectId = '67a6453c-375d-41d7-833a-b33471159442';
  const storyId = '11111111-1111-4111-8111-111111111111';
  const context = { authHeaders: { Authorization: 'Bearer redacted' } };

  await tools.list_qa_story_runs.handler({ projectId, storyId, limit: 5 }, context);
  assertEquals(calls[0].path, `/v1/admin/projects/${projectId}/qa-stories/${storyId}/runs?limit=5`);
  assertEquals(calls[0].init.headers['X-Mushi-Project-Id'], projectId);
  assertEquals(calls[0].init.headers.Authorization, 'Bearer redacted');

  const run = await tools.get_qa_story_run.handler({ projectId, storyId, runId: 'run-1' }, context);
  assertEquals(run, { id: 'run-1', status: 'failed' });
  assertEquals(calls[1].path, `/v1/admin/projects/${projectId}/qa-stories/${storyId}/runs?limit=50`);
  assertEquals(calls[1].init.headers['X-Mushi-Project-Id'], projectId);

  let missing = '';
  try {
    await tools.list_qa_story_runs.handler({ storyId }, context);
  } catch (err) {
    missing = err instanceof Error ? err.message : String(err);
  }
  assertEquals(missing, 'projectId is required');
  let missingRun = '';
  try {
    await tools.get_qa_story_run.handler({ storyId, runId: 'run-1' }, context);
  } catch (err) {
    missingRun = err instanceof Error ? err.message : String(err);
  }
  assertEquals(missingRun, 'projectId is required');
  assertEquals(calls.length, 2);
});

Deno.test('requiresProject is a spec flag, not a path shape', async () => {
  assertEquals(manifestToolRequiresProject({ requiresProject: true }), true);
  assertEquals(manifestToolRequiresProject({}), false);
  assertEquals(manifestToolRequiresProject({ requiresProject: false }), false);
  // The old guard treated any /qa-stories/…/runs path as requiring a project.
  assertEquals(
    manifestToolRequiresProject({
      path: '/v1/admin/projects/{projectId}/qa-stories/{storyId}/runs',
    } as { requiresProject?: boolean }),
    false,
  );

  const manifest = (await import('../_shared/mcp-hosted-tool-manifest.json', { with: { type: 'json' } })).default as Record<
    string,
    { requiresProject?: boolean }
  >;
  assertEquals(manifest.list_qa_story_runs?.requiresProject, true);
  assertEquals(manifest.get_qa_story_run?.requiresProject, true);
  assertEquals(manifestToolRequiresProject(manifest.list_qa_story_runs!), true);
  assertEquals(manifestToolRequiresProject(manifest.get_qa_story_run!), true);
  assertEquals(manifestToolRequiresProject(manifest.test_notification_channel!), false);
});
