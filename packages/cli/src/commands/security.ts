import type { Command } from 'commander'
import { apiCall, die, outputIsJson, requireConfig, requireUuid } from '../cli-shared.js'
import { AI_RULES, type AiFinding, type AiScanSeverity } from '../ai-scan/core.js'
import {
  headSha,
  listConfiguredTools,
  readLocalPins,
  scanRepo,
  scanUserConfigs,
  toolFindings,
  toolHashes,
  toPushBody,
  writeLocalPins,
  type ListedServer,
} from '../ai-scan/scan.js'
import { printErrText, printLine } from '../print.js'

const ORDER: AiScanSeverity[] = ['high', 'medium', 'low', 'info']
const FAIL_ON = ['high', 'medium', 'none'] as const

function isFact(f: AiFinding): boolean {
  return !AI_RULES[f.ruleId].guess && (f.severity === 'high' || f.severity === 'medium')
}

function printFindings(title: string, findings: AiFinding[]): void {
  const facts = findings.filter(isFact)
  const worth = findings.filter((f) => !isFact(f))
  printLine(`${title}: ${facts.length} to fix${worth.length ? `, ${worth.length} worth a look` : ''}.`)
  for (const f of facts) printLine(`  ${f.severity.toUpperCase().padEnd(6)} ${AI_RULES[f.ruleId].title}\n         ${f.message}\n         Fix: ${AI_RULES[f.ruleId].fix}`)
  for (const f of worth) printLine(`  ${(AI_RULES[f.ruleId].guess ? 'CHECK' : f.severity.toUpperCase()).padEnd(6)} ${f.message}`)
}

export function registerSecurityCommands(program: Command): void {
  const security = program
    .command('security')
    .description('Security checks for AI-built apps: agent skills and rules, MCP servers, and the code that calls a model')

  security
    .command('scan')
    .description('Scan this repo\'s agent skills, rules, MCP configs and model calls (no model, nothing leaves your machine without --push)')
    .option('--dir <path>', 'Repo root to scan', '.')
    .option('--user', 'Also scan your own configs outside the repo (~/.claude.json, ~/.cursor/mcp.json, ~/.claude/skills, ...); shown here, never sent')
    .option('--list-tools', 'Start the MCP servers in your own configs, list their tools, and check the descriptions and the pins')
    .option('--trust-repo-servers', 'With --list-tools, also start the servers this repo\'s MCP config names (only for a repo you trust)')
    .option('--approve-tools', 'With --list-tools, save the listed tools as approved (~/.mushi/mcp-pins.json); a later change is flagged')
    .option('--push', 'Send the results to Mushi (rule, file, line and a label; never file text). Needs a key with the mcp:write scope')
    .option('--fail-on <level>', 'Exit 1 when a finding to fix is at this level or above: high, medium or none', 'high')
    .option('--json', 'Machine-readable JSON output')
    .addHelpText('after', `
What it checks (fixed rules, no model; ADR 0101):
  Agent skills and rules   hidden characters, a download piped into a shell, reading
                           credentials and sending them out, prompt-injection wording,
                           permission bypass, broken or duplicate skills, skills
                           with no owner in CODEOWNERS
  MCP servers              secrets written into the config, unpinned packages,
                           plain-http remotes, whole-disk or shell access, auto-approve,
                           untrusted input + private data + a way out together;
                           with --list-tools: poisoned tool descriptions and tools
                           that changed since you approved them
  Model calls              a model key in browser code or in source, request text in
                           the system prompt, model output used as HTML, code or a query,
                           model tools that run commands, secrets in prompts

Guesses are shown as CHECK and are never filed as bugs. A run closes a finding in
Mushi only when it read the whole repo (run it at the repo root).

Add one step to your existing CI job (no new job needed):
  - run: npx mushi-mushi security scan --push
    env:
      MUSHI_API_KEY: \${{ secrets.MUSHI_AGENT_KEY }}   # a project key with mcp:write`)
    .action(async (opts: { dir: string; user?: boolean; listTools?: boolean; trustRepoServers?: boolean; approveTools?: boolean; push?: boolean; failOn: string; json?: boolean }) => {
      if (!(FAIL_ON as readonly string[]).includes(opts.failOn)) {
        printErrText('error: --fail-on must be high, medium or none\n')
        process.exitCode = 2
        return
      }
      let scan
      try {
        scan = scanRepo(opts.dir)
      } catch (err) {
        printErrText(`error: could not scan ${opts.dir}: ${(err as Error).message}\n`)
        process.exitCode = 1
        return
      }
      const user = opts.user || opts.listTools ? scanUserConfigs() : null
      let listed: ListedServer[] = []
      let repoListed: ListedServer[] = []
      if (opts.listTools) {
        if (!opts.json) printErrText('Starting your MCP servers to list their tools...\n')
        listed = await listConfiguredTools(user?.mcpFiles ?? [])
        if (opts.trustRepoServers) repoListed = await listConfiguredTools(scan.repoMcpFiles)
      }
      const localPins = readLocalPins()
      const allListed = [...listed, ...repoListed]
      const toolFound = opts.listTools ? toolFindings(allListed, localPins) : []
      if (opts.approveTools && opts.listTools) writeLocalPins({ ...localPins, ...toolHashes(allListed) })
      const repoFindings = scan.findings
      const userFindings = [...(opts.user ? user?.findings ?? [] : []), ...toolFound.filter((f) => !repoListed.some((s) => s.file === f.file))]
      const repoToolFindings = toolFound.filter((f) => repoListed.some((s) => s.file === f.file))
      const all = [...repoFindings, ...repoToolFindings, ...userFindings].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity))
      const level = opts.failOn as (typeof FAIL_ON)[number]
      const failing = level === 'none' ? [] : all.filter((f) => isFact(f) && (level === 'medium' || f.severity === 'high'))

      if (opts.push) {
        const config = requireConfig()
        // Only this repo's findings and the tools its own config names; your own configs stay here.
        const hashes = repoListed.length ? toolHashes(repoListed) : null
        const result = await apiCall<{ sentence: string; filed: number; closed: number; toolsToApprove: number }>(
          '/v1/ingest/ai-scan',
          config,
          { method: 'POST', body: JSON.stringify(toPushBody(scan, headSha(scan.root), repoToolFindings, hashes)) },
        )
        if (!result.ok) die(result)
        if (!opts.json) printLine(`Sent to Mushi: ${result.data.sentence} Filed ${result.data.filed}, closed ${result.data.closed}.${result.data.toolsToApprove ? ` ${result.data.toolsToApprove} MCP tools wait for approval on the page "Is it safe to ship?".` : ''}`)
      }

      if (opts.json) {
        console.log(JSON.stringify({
          root: scan.root,
          scanned: scan.scanned,
          modelCallFiles: scan.modelCallFiles,
          complete: scan.complete,
          notChecked: scan.notChecked,
          findings: repoFindings,
          user: user ? { read: user.read, findings: userFindings } : null,
          tools: opts.listTools ? allListed.map((s) => ({ server: s.server, file: s.file, tools: s.tools.length, error: s.error })) : null,
          failing: failing.length,
        }, null, 2))
      } else {
        printLine(`Read ${scan.scanned.agent_rules} agent files, ${scan.scanned.mcp_config} MCP configs and ${scan.scanned.llm_calls} source files (${scan.modelCallFiles} call a model).`)
        for (const n of scan.notChecked) printLine(`  Note: ${n}`)
        printFindings('This repo', [...repoFindings, ...repoToolFindings])
        if (user) {
          printLine(`\nYour own configs (not sent anywhere): read ${user.read.join(', ') || 'none found'}.`)
          printFindings('Your own configs', userFindings)
        }
        if (opts.listTools) {
          for (const s of allListed) printLine(`  MCP ${s.server}: ${s.error ? `not listed (${s.error})` : `${s.tools.length} tools`}`)
          if (opts.approveTools) printLine('Saved the listed tools as approved in ~/.mushi/mcp-pins.json.')
          else if (Object.keys(localPins).length === 0) printLine('No tools approved yet: run again with --approve-tools to pin them.')
        }
        if (all.length === 0) printLine('Nothing found in the checks that ran.')
      }
      if (failing.length > 0) process.exitCode = 1
    })

  security
    .command('show')
    .description('Show the AI and agents findings Mushi has for this project')
    .option('--project-id <id>', 'Project ID (defaults to the configured project)')
    .option('--json', 'Machine-readable JSON output')
    .action(async (opts: { projectId?: string; json?: boolean }) => {
      const config = requireConfig({ needsProject: !opts.projectId })
      const projectId = requireUuid(opts.projectId ?? config.projectId!, 'project id')
      const result = await apiCall<{ available: boolean; findings: Array<{ title: string; severity: string; state: string; file: string | null; line: number | null }>; lastRun: { summary?: { sentence?: string } } | null }>(`/v1/admin/projects/${projectId}/ai-scan`, config)
      if (!result.ok) die(result)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(result.data, null, 2))
        return
      }
      if (!result.data.available) {
        printLine('The AI and agents scan is not set up on this server yet.')
        return
      }
      printLine(result.data.lastRun?.summary?.sentence ?? 'No scan yet. Run `npx mushi-mushi security scan --push`.')
      for (const f of result.data.findings) printLine(`  ${f.severity.toUpperCase().padEnd(6)} ${f.state.padEnd(18)} ${f.title}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}`)
    })

  security
    .command('tokens')
    .description("Where this app's model tokens went per stage, and what would cut them (caching, trimming context, a smaller model to try)")
    .option('--project-id <id>', 'Project ID (defaults to the configured project)')
    .option('--days <n>', 'Window in days (1-90)', '30')
    .option('--json', 'Machine-readable JSON output')
    .action(async (opts: { projectId?: string; days: string; json?: boolean }) => {
      const config = requireConfig({ needsProject: !opts.projectId })
      const projectId = requireUuid(opts.projectId ?? config.projectId!, 'project id')
      const days = Math.min(90, Math.max(1, Number.parseInt(opts.days, 10) || 30))
      const result = await apiCall<{ days: number; sampled: boolean; calls: number; costUsd: number; stages: Array<{ stage: string; calls: number; costUsd: number; share: number; inputMedian: number; inputP95: number; cacheReadRate: number | null; models: string[] }>; suggestions: Array<{ text: string }> }>(`/v1/admin/projects/${projectId}/ai-scan/tokens?days=${days}`, config)
      if (!result.ok) die(result)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(result.data, null, 2))
        return
      }
      const d = result.data
      printLine(`${d.calls} model calls in ${d.days} days, $${d.costUsd.toFixed(2)}${d.sampled ? ' (newest 10,000 calls)' : ''}.`)
      for (const s of d.stages.slice(0, 10)) {
        printLine(`  ${s.stage.padEnd(28)} ${String(s.calls).padStart(6)} calls  $${s.costUsd.toFixed(2).padStart(8)}  input ${s.inputMedian}/${s.inputP95} (median/p95)  cache ${s.cacheReadRate === null ? 'n/a' : `${Math.round(s.cacheReadRate * 100)}%`}  ${s.models.join(', ')}`)
      }
      if (d.suggestions.length === 0) printLine('No suggestions from these calls.')
      for (const s of d.suggestions) printLine(`  - ${s.text}`)
    })
}
