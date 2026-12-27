#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
import * as core from '@actions/core'
import {
  capFindings,
  judgeGateRuns,
  lintFindingsFromEslintReport,
  missingLintReport,
  parseGatesInput,
  readGateRuns,
  type LintFinding,
} from './gates.js'
import { classifiedShare, parseMinCoverage } from './coverage.js'
import { REFUSED_BY_HOST, refusedByHost, sendJson } from './encoded-body.js'
import { insecureEndpointReason } from './endpoint-safety.js'

/**
 * Wave G2 — GitHub Action entrypoint.
 *
 * Intentionally NOT a full MCP client. The Action runs in a short-lived CI
 * job where spinning up an MCP server + stdio transport would add latency
 * for zero benefit. We hit the same REST endpoints the MCP tools call
 * (`/v1/admin/*`) directly, forward the result, and fail/pass the step.
 *
 * If a user wants the full MCP experience in CI, they install the
 * `@mushi-mushi/mcp` npm package and talk to it over stdio from their own
 * Claude Code / Codex CLI step. This Action is the 80% glue path: "hey CI,
 * block merging until Mushi finishes triaging my reports".
 */

interface ApiResp<T = unknown> { ok: boolean; data?: T; error?: { code: string; message: string } }

const API_TIMEOUT_MS = 30_000

async function api<T>(endpoint: string, apiKey: string, projectId: string, path: string, init?: Pick<RequestInit, 'method' | 'body'>): Promise<ApiResp<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS)
  try {
    const res = await sendJson(`${endpoint}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Mushi-Api-Key': apiKey,
        'X-Mushi-Project': projectId,
      },
    })
    if (refusedByHost(res)) return { ok: false, error: { code: 'HOST_REFUSED', message: `The request was ${REFUSED_BY_HOST}` } }
    const text = await res.text()
    let body: ApiResp<T>
    try { body = JSON.parse(text) as ApiResp<T> } catch { body = { ok: false, error: { code: `HTTP_${res.status}`, message: text.slice(0, 500) } } }
    return body
  } catch (err) {
    const message = err instanceof Error && err.name === 'AbortError'
      ? `Request timed out after ${API_TIMEOUT_MS}ms`
      : (err instanceof Error ? err.message : String(err))
    return { ok: false, error: { code: 'REQUEST_FAILED', message } }
  } finally {
    clearTimeout(timer)
  }
}

async function main(): Promise<void> {
  const apiKey = core.getInput('api-key', { required: true })
  const projectId = core.getInput('project-id', { required: true })
  const endpoint = core.getInput('api-endpoint').replace(/\/$/, '')
  // The key goes to this endpoint in every request below: never over plain http:// to another machine.
  const safety = insecureEndpointReason(endpoint)
  if (safety.reason) {
    core.setFailed(safety.reason)
    return
  }
  if (safety.warning) core.warning(safety.warning)
  const command = core.getInput('command', { required: true })
  const failOnQuota = core.getInput('fail-on-quota') !== 'false'

  switch (command) {
    case 'trigger-judge': {
      const res = await api(endpoint, apiKey, projectId, '/v1/admin/judge/run', {
        method: 'POST',
        body: JSON.stringify({ limit: 50, projectId }),
      })
      handleResult(res, failOnQuota)
      break
    }
    case 'dispatch-fix': {
      const reportId = core.getInput('report-id', { required: true })
      // Optional spec-traceability anchor (whitepaper §2.10). When provided
      // the worker skips the graph walk to recover the inventory Action and
      // includes its expected_outcome contract verbatim in the LLM prompt.
      const inventoryActionNodeId = core.getInput('inventory-action-node-id') || undefined
      const body: Record<string, unknown> = { reportId }
      if (inventoryActionNodeId) body.inventoryActionNodeId = inventoryActionNodeId
      const res = await api(endpoint, apiKey, projectId, '/v1/admin/fixes/dispatch', {
        method: 'POST',
        body: JSON.stringify(body),
      })
      handleResult(res, failOnQuota)
      break
    }
    case 'check-coverage': {
      const minCoverage = parseMinCoverage(core.getInput('min-coverage'))
      if (minCoverage === null) {
        core.setFailed('min-coverage must be a number from 0 to 1, for example 0.8')
        return
      }
      const res = await api<unknown>(endpoint, apiKey, projectId, '/v1/admin/stats')
      if (!res.ok || !res.data) {
        core.setFailed(`stats query failed: ${res.error?.message ?? 'unknown'}`)
        return
      }
      const ratio = classifiedShare(res.data)
      if (ratio === null) {
        core.setFailed('stats query answered without counts per status; nothing was checked.')
        return
      }
      core.setOutput('coverage', ratio.toFixed(3))
      core.setOutput('result', JSON.stringify(res.data))
      if (ratio < minCoverage) {
        core.setFailed(`classification coverage ${ratio.toFixed(3)} below threshold ${minCoverage}`)
      } else {
        core.info(`classification coverage ${ratio.toFixed(3)} >= ${minCoverage} ✓`)
      }
      break
    }
    case 'query': {
      const question = core.getInput('question', { required: true })
      const res = await api(endpoint, apiKey, projectId, '/v1/admin/query', {
        method: 'POST',
        body: JSON.stringify({ question }),
      })
      handleResult(res, failOnQuota)
      break
    }
    case 'discover-api': {
      // Mushi v2 Gate 3 helper — walk the customer repo for Next.js
      // route handlers + OpenAPI + (optionally) Supabase introspection
      // and POST the resulting `discovered_apis` to the inventory-gates
      // function. The next gates run consumes this blob to compute the
      // api_contract diff.
      const { discoverRoutes } = await import('./api-contract.js')
      const repoRoot = core.getInput('repo-root') || process.cwd()
      const openapiFile = core.getInput('openapi-file') || undefined
      const supabaseUrl = core.getInput('supabase-url') || undefined
      const supabaseAnonKey = core.getInput('supabase-anon-key') || undefined
      const routes = await discoverRoutes({
        repoRoot,
        openapiFile,
        supabaseUrl,
        supabaseAnonKey,
      })
      core.info(`Discovered ${routes.length} routes`)
      core.setOutput('result', JSON.stringify({ routes }))
      // Persist as a synthetic crawl summary so Gate 3 picks it up
      // without needing a real crawl run.
      const persist = await api(
        endpoint,
        apiKey,
        projectId,
        `/v1/admin/inventory/${projectId}/gates/run`,
        {
          method: 'POST',
          body: JSON.stringify({
            gates: ['api_contract'],
            findings: [],
            commit_sha: process.env.GITHUB_SHA,
            discovered_apis: routes,
          }),
        },
      )
      handleResult(persist, failOnQuota)
      break
    }
    case 'spec-drift': {
      // Mushi v2 Gate 6 — oasdiff spec drift detection.
      //
      // Downloads the oasdiff binary (Go static binary, cross-platform), runs
      // `oasdiff breaking <base> <head>` against two OpenAPI spec versions, and
      // POSTs the findings to the inventory-gates endpoint as a `spec_drift` gate run.
      //
      // Inputs:
      //   base-spec  — path or URL to the base OpenAPI spec (previous version).
      //   head-spec  — path or URL to the head OpenAPI spec (current PR version).
      //   fail-on-breaking — whether breaking changes fail the build (default: true).
      const baseSpec = core.getInput('base-spec', { required: true })
      const headSpec = core.getInput('head-spec', { required: true })
      const failOnBreaking = core.getInput('fail-on-breaking') !== 'false'
      const prNumber = core.getInput('pr-number') ? Number(core.getInput('pr-number')) : undefined

      const { runSpecDrift, defaultCommitSha } = await import('./spec-drift.js')
      // The pull request's head, not GitHub's test merge commit: Mushi check matches results by head.
      const commitSha = core.getInput('commit-sha') || defaultCommitSha(process.env)
      const diffFindings = await runSpecDrift({ baseSpec, headSpec })

      core.info(`oasdiff found ${diffFindings.length} change(s)`)
      core.setOutput('findings', JSON.stringify(diffFindings))

      const breaking = diffFindings.filter((f) => f.severity === 'error')
      const warnings = diffFindings.filter((f) => f.severity === 'warn')

      // Post findings to the gates API.
      const gateBody = {
        gates: ['spec_drift'],
        spec_diff_findings: diffFindings,
        commit_sha: commitSha,
        pr_number: prNumber,
      }
      await api(
        endpoint,
        apiKey,
        projectId,
        `/v1/admin/inventory/${projectId}/gates/run`,
        { method: 'POST', body: JSON.stringify(gateBody) },
      )

      if (breaking.length > 0 && failOnBreaking) {
        core.setFailed(
          `Mushi Gate 6 (spec_drift): ${breaking.length} breaking change(s) detected. ` +
          `Review in the admin console → What people can do → Code checks.`,
        )
      } else if (warnings.length > 0) {
        core.warning(`Mushi Gate 6 (spec_drift): ${warnings.length} potentially-breaking change(s).`)
      } else {
        core.info('Mushi Gate 6 (spec_drift): no breaking changes.')
      }
      break
    }
    case 'gates': {
      // Mushi v2: run the gates against the current commit and post a single
      // composite GitHub status.
      //
      // Gates 1 + 2 (dead_handler, mock_leak) are lint gates: their findings
      // come from the customer's ESLint JSON report (eslint-report input,
      // eslint-plugin-mushi-mushi rules). The other gates run server-side via
      // /v1/admin/inventory. The Action reads back the gate runs and sets a
      // single pass/fail on the calling workflow.
      const commitSha = core.getInput('commit-sha') || process.env.GITHUB_SHA || ''
      const prNumber = core.getInput('pr-number') || ''
      const parsed = parseGatesInput(core.getInput('gates') || 'all')
      if ('error' in parsed) {
        core.setFailed(parsed.error)
        break
      }
      const { gates } = parsed
      const reportPath = core.getInput('eslint-report') || undefined
      const missing = missingLintReport(gates, reportPath)
      if (missing) {
        core.setFailed(missing)
        break
      }
      let findings: LintFinding[] | undefined
      if (reportPath) {
        const { readFileSync } = await import('node:fs')
        try {
          const repoRoot = core.getInput('repo-root') || process.env.GITHUB_WORKSPACE || process.cwd()
          findings = lintFindingsFromEslintReport(JSON.parse(readFileSync(reportPath, 'utf8')), repoRoot)
        } catch (err) {
          core.setFailed(`could not read eslint-report ${reportPath}: ${(err as Error).message}`)
          break
        }
        core.info(`eslint-report: ${findings.length} dead-handler / mock-leak finding(s)`)
        const capped = capFindings(findings)
        if (capped.dropped > 0) core.warning(`eslint-report: sending the first ${capped.findings.length} findings (errors first); ${capped.dropped} left out.`)
        findings = capped.findings
      }

      const body = {
        commit_sha: commitSha || undefined,
        pr_number: prNumber ? Number(prNumber) : undefined,
        gates,
        ...(findings ? { findings } : {}),
      }
      const res = await api<unknown>(
        endpoint,
        apiKey,
        projectId,
        `/v1/admin/inventory/${projectId}/gates/run`,
        { method: 'POST', body: JSON.stringify(body) },
      )
      core.setOutput('result', JSON.stringify(res))
      if (!res.ok) {
        if (res.error?.code === 'QUOTA_EXCEEDED' && !failOnQuota) {
          core.warning(`quota exceeded, skipping: ${res.error?.message}`)
          break
        }
        core.setFailed(`gates run failed: ${res.error?.code ?? 'unknown'} ${res.error?.message ?? ''}`)
        break
      }
      const runs = readGateRuns(res.data)
      if (!runs) {
        core.setFailed('gates run answered without gate results; nothing was checked.')
        break
      }
      const verdict = judgeGateRuns(runs, gates)
      const summary = runs
        .map((r) => `${gateGlyph(r.status)} ${r.gate} (${r.findings_count})`)
        .join(' · ')
      core.info(`Mushi gates: ${summary}`)
      for (const s of verdict.skipped) core.warning(`Mushi gate ${s.gate} skipped: ${s.reason}`)
      if (verdict.failed.length > 0 || verdict.missing.length > 0) {
        core.setFailed(
          [
            verdict.failed.length > 0 ? `Mushi gate failures: ${verdict.failed.join(', ')}.` : '',
            verdict.missing.length > 0 ? `No result for: ${verdict.missing.join(', ')}.` : '',
            'View details on /inventory in the admin console.',
          ].filter(Boolean).join(' '),
        )
      } else if (verdict.warned.length > 0) {
        core.warning(`Mushi gate warnings: ${verdict.warned.join(', ')}.`)
      }
      break
    }
    case 'discovery-status': {
      // Mushi v2.1 — read out how much SDK passive-discovery data the
      // server has. Useful in CI to gate "should we propose yet?".
      const res = await api<{
        routes: unknown[]
        total_events: number
        ready_to_propose: boolean
      }>(endpoint, apiKey, projectId, `/v1/admin/inventory/${projectId}/discovery`)
      core.setOutput('result', JSON.stringify(res))
      if (!res.ok) {
        core.setFailed(`discovery-status failed: ${res.error?.code ?? 'unknown'}`)
        break
      }
      const ready = res.data?.ready_to_propose ?? false
      core.setOutput('ready_to_propose', String(ready))
      core.setOutput('total_events', String(res.data?.total_events ?? 0))
      core.setOutput('route_count', String((res.data?.routes ?? []).length))
      core.info(
        `Mushi discovery: ${res.data?.total_events ?? 0} events across ${(res.data?.routes ?? []).length} routes; ${ready ? 'ready to propose' : 'not yet ready'}.`,
      )
      break
    }
    case 'propose': {
      // Mushi v2.1 — kick off the LLM proposer. Synchronous: returns
      // the proposalId so a follow-up step can comment on the PR.
      const res = await api<{ proposalId: string; storyCount: number; pageCount: number }>(
        endpoint,
        apiKey,
        projectId,
        `/v1/admin/inventory/${projectId}/propose`,
        { method: 'POST', body: '{}' },
      )
      handleResult(res, failOnQuota)
      if (res.ok && res.data) {
        core.info(
          `Mushi proposed ${res.data.storyCount} stories / ${res.data.pageCount} pages — open /inventory ▸ Discovery to review.`,
        )
        core.setOutput('proposal_id', res.data.proposalId)
      }
      break
    }
    case 'auth-bootstrap': {
      // Mushi v2.1 — refresh the crawler cookie via the scripted-auth
      // runner. Playwright is not bundled into this Action; we invoke the
      // published @mushi-mushi/inventory-auth-runner via `npx`. The
      // runner PATCHes the session cookie to
      // /v1/admin/inventory/:projectId/settings; this Action just
      // orchestrates.
      //
      // `-p <package> <bin>` names the bin (`mushi-mushi-auth`)
      // explicitly. A bare `npx @mushi-mushi/inventory-auth-runner` would
      // also run it today, because npm runs a package's only bin whatever
      // its name; naming it keeps the call stable if the package ever
      // ships a second bin.
      const cmd = `npx --yes -p @mushi-mushi/inventory-auth-runner mushi-mushi-auth refresh`
      core.info(`mushi auth-bootstrap → ${cmd}`)
      const env = {
        ...process.env,
        MUSHI_API_KEY: apiKey,
        MUSHI_PROJECT: projectId,
        MUSHI_API_ENDPOINT: endpoint,
      }
      const { spawnSync } = await import('node:child_process')
      const res = spawnSync(cmd, { shell: true, env, stdio: 'inherit' })
      if ((res.status ?? 0) !== 0) {
        core.setFailed(`auth-bootstrap failed (exit ${res.status})`)
      } else {
        core.info('auth-bootstrap: cookie refreshed.')
      }
      break
    }
    default:
      core.setFailed(
        `unknown command: ${command}. Expected trigger-judge | dispatch-fix | check-coverage | query | gates | discover-api | spec-drift | discovery-status | propose | auth-bootstrap.`,
      )
  }
}

function gateGlyph(status: string): string {
  if (status === 'pass') return '✅'
  if (status === 'fail') return '❌'
  if (status === 'warn') return '⚠️'
  if (status === 'skipped') return '⏭️'
  return '⏺️'
}

function handleResult(res: ApiResp<unknown>, failOnQuota: boolean): void {
  core.setOutput('result', JSON.stringify(res))
  if (!res.ok) {
    if (res.error?.code === 'QUOTA_EXCEEDED' && !failOnQuota) {
      core.warning(`quota exceeded, skipping: ${res.error?.message}`)
      return
    }
    core.setFailed(`${res.error?.code ?? 'ERROR'}: ${res.error?.message ?? 'unknown'}`)
    return
  }
  core.info(`Mushi ok: ${JSON.stringify(res.data).slice(0, 500)}`)
}

main().catch((err) => {
  core.setFailed((err as Error).message)
})
