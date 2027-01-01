#!/usr/bin/env node
/**
 * FILE: scripts/check-install-size.mjs
 * PURPOSE: Size budget for the packages people run through `npx`, where every
 *          byte is downloaded on each cold start: @mushi-mushi/mcp (spawned by
 *          the editor), @mushi-mushi/cli (behind `npx mushi-mushi`) and
 *          `mushi-mushi` itself (the launcher and the one SDK package).
 *
 * Packs each package with `pnpm pack` (the release's own packer) and fails
 * when the tarball (download) or its unpacked contents (node_modules) exceed
 * the budget. Run after the packages are built.
 *
 * Budgets are the measured size on 2026-09-22 plus ~15%. When a real feature
 * needs more, raise the number in the same PR and say why; do not raise it to
 * make an accidental regression (a bundled dependency, a source map, a test
 * fixture in `files`) pass.
 *
 *   package              measured packed / unpacked     budget packed / unpacked
 *   @mushi-mushi/mcp     190,211 B / 715,773 B (21 f)   220,000 B / 825,000 B
 *   @mushi-mushi/cli     143,155 B / 532,771 B (34 f)   165,000 B / 615,000 B
 *
 * Usage: node scripts/check-install-size.mjs
 */

import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { packPackage, tarballFileSizes } from './lib/pack.mjs'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')

// Raised 2026-10-03: the release added 24 MCP tools (117 in the catalog, which
// ships its descriptions and schemas) and CLI commands for accounts, spend,
// design, store reviews, recipe, radar, portfolio and releases, so every
// console page has a terminal and editor path. Same file count; the growth is
// that code, measured at mcp 223.3/877.7 kB and cli 176.5/680.4 kB packed/unpacked.
//
// Raised 2026-10-06 (Plan 021): `mushi ux`, `mushi ux-runs` and `mushi portfolio
// groups` give the new UX runs page and project groups their terminal path
// (surface parity). Playwright stays in @mushi-mushi/ux, not here; the growth is
// the command code, measured at cli 185.3/700.4 kB packed/unpacked.
//
// Raised 2026-10-21 (Plan 022, ADR 0033): `mushi runner status/heartbeat/hooks/
// key/add/audit` and `mushi fixes rerun-ci` give the CI runners page and the
// re-run route their terminal path (surface parity), with the runner setup plan
// builder, host probes and job hook scripts. No new dependencies; the growth is
// that code, measured at cli 204.0/776.3 kB packed/unpacked.
//
// Raised 2026-10-22 (Plan 024, ADR 0035): `mushi fixes verify` and `mushi
// verify workflow` give the verified-merge gates and the mushi-verify workflow
// their terminal path (surface parity). No new dependencies; the growth is the
// gate renderer and the workflow writer, measured at cli 205.7/782.1 kB.
//
// Raised 2026-10-22 (Plan 022 Phase 7b, ADR 0037): `mushi runner placement`
// gives "choose where CI runs" its terminal path (surface parity): the
// placement preview, request and status renderers. No new dependencies; the
// growth is that code, measured at cli 211.6/805.2 kB packed/unpacked.
//
// Raised 2026-10-26: `mushi work` registers its run when the agent starts and
// closes it on every exit, and CLI commands get SIGINT/SIGTERM cleanups
// (onInterrupt), so a local run shows in flight on the console and a stop
// never leaves it hanging. No new dependencies; the growth is that code and
// the mushi work changes since 2026-10-22, measured at cli 220.5/837.4 kB.
//
// Raised 2026-10-26 (npm listing housekeep): the docs index the MCP server
// ships (`search_mushi_docs`, one excerpt per docs page) gained the
// @mushi-mushi/ux page and rewritten descriptions for the SDK and plugin
// pages. No code or dependency change; measured at mcp 232.6/921.8 kB, where
// 0.29.1 already published at 920.0 kB unpacked.
//
// Raised 2026-10-27 (ADR 0047, ADR 0048): `mushi runner bill` and `mushi
// runner fix` give the real CI bill and the one-click cost fixes their
// terminal path, and `mushi work --daemon` with `mushi worker install/status/
// revoke` is the local worker the console steers (heartbeat, claims, guards,
// systemd unit and Windows task writers). No new dependencies, 32 files, no
// source maps; the growth is that code, measured at cli 235.5/902.7 kB.
//
// Raised 2026-10-27 (ADR 0049, ADR 0050, ADR 0042 amendment): `mushi work
// --daemon` runs conflicts lanes (merge the base in, check only conflicted
// files changed, push a plain merge) and audit lanes (propose, reproduce with
// a closed check, veto, file), parses claims by kind, and runProc no longer
// hangs on a child holding its pipes. No new dependencies, 32 files, no
// source maps; the growth is that code, measured at cli 249.7/935.6 kB.
//
// Raised 2026-10-27 (ADR 0047 amendment, "Apply to every app"): three MCP
// tools, preview_ci_cost_fix_rollout, apply_ci_cost_fix_rollout and
// get_ci_cost_fix_bundle, give one draft PR per repo its editor path (surface
// parity). Their catalog descriptions ship in every built entry. No code
// dependency change; measured at mcp 239.3/949.9 kB packed/unpacked.
//
// Raised 2026-10-28 (ADR 0053 amendment, ADR 0048 amendment): the local
// worker runs the first-time user tests the console queues (claim, mushi-ux
// on stdin, sync), sends what each run is doing in its heartbeat (stage, ages,
// cleaned log lines, agent spaces, the Cursor and gh checks) for the worker
// flags, and git commit/push stop after a time limit with their whole process
// group. No new dependencies, no source maps; the growth is that code,
// measured at cli 257.0/968.9 kB.
export const BUDGETS = [
  // 2026-10-28: 965 → 975 kB unpacked: the bundled docs index (search_mushi_docs)
  // now carries the Free/Builder/Studio pricing and Production Check pages.
  // 2026-11-03: 975 → 985 kB unpacked: the docs index gained the How it works
  // page, and every excerpt and the README spell the full product name
  // ("Mushi Mushi"). Text only, no code or dependency change; measured 976.0 kB.
  // 2026-11-11: 985 → 995 kB unpacked: the docs index gained the beginner pages
  // (what it is, glossary, three persona pages) and the client registry gained
  // Lovable (ADR 0056). Text only, no dependency change; measured 986.2 kB.
  // 2026-11-11 (round 2): packed 250 → 255 kB: the docs index gained the agency
  // compare page and the Japanese page. Text only; measured 250.2 kB packed.
  // 2026-11-13: packed 255 → 262 kB, unpacked 995 → 1,025 kB: the Journey
  // optimizer (ADR 0058): three tools (get_journeys, scan_site_journeys,
  // record_journeys) with their shaping in report-shapes.ts, and the docs index
  // gained the Journeys page plus the repositioned landing copy. No new
  // dependencies; measured 257.8 kB packed, 1,015.8 kB unpacked.
  // 2026-11-19: unpacked 1,025 → 1,035 kB: `--help` / `--version` text (stdio-args.ts) and the
  // docs index gained the curl, Bolt and Replit quickstarts and the reach-first pricing copy
  // (ADR 0063). Text only, no dependency change; measured 260.6 kB packed, 1,026.4 kB unpacked.
  // 2026-11-20: packed 262 → 265 kB: the docs index gained the "What leaves the browser"
  // security page (#1198). Text only, no code or dependency change; measured 262.1 kB packed.
  // 2026-11-22: unpacked 1,035 → 1,045 kB: two tools, get_widget_settings and
  // set_widget_settings (#1224, ADR 0068), their catalog text in every built entry,
  // and the docs index's widget/runtime-config copy. No new dependencies; measured
  // 264.9 kB packed, 1,042.9 kB unpacked. With the theming page (#1222) in the docs
  // index on the same day, packed 265 → 268 kB: text only; measured 265.2 kB packed,
  // 1,044.0 kB unpacked.
  // 2026-11-27: packed 268 → 290 kB, unpacked 1,045 → 1,120 kB: ten tools in one release
  // (ADR 0072 get_timeline, get_surface_history, get_ux_run, start_ux_run; ADR 0073
  // upload_ux_captures with its PNG reader ux-captures.ts, list_personas, start_fresh_eyes;
  // ADR 0074 get_security_proof, export_release_kit, request_store_media_upload), their
  // catalog text in every built entry, and the docs index's new admin pages (Timeline, Security proof,
  // Release kits). No new dependencies; measured 283.1 kB packed, 1,107.5 kB unpacked.
  // 2026-12-01: packed 290 → 300 kB, unpacked 1,120 → 1,150 kB: ADR 0075 batch 2: the
  // core toolset with find_tools and enable_toolset, project resolution from the git
  // remote, the upload_ux_captures build fields and typical-score summary, their catalog
  // text in every built entry, and the docs index's Signals, Fixes queue and Screens
  // pages. No new dependencies; measured 293.1 kB packed, 1,140.0 kB unpacked in CI (#1276).
  // 2026-12-02: unpacked 1,150 → 1,165 kB: every stdio tool result goes through the
  // shared untrusted-text fence (untrusted-fence.ts, a byte copy of the server's), and
  // the docs index's threat-model and Security for teams pages. No new dependencies;
  // measured 298.2 kB packed, 1,152.6 kB unpacked before the docs index grew.
  { name: '@mushi-mushi/mcp', dir: 'packages/mcp', packed: 300_000, unpacked: 1_165_000 },
  // 2026-10-28: packed 262 → 270 kB: release 5's version bump adds its CHANGELOG
  // entries (the changelog ships in the tarball), measured 265.4 kB packed.
  // 2026-10-29: 990 → 995 kB unpacked: `mushi doctor` reads the Health check
  // registry (ADR 0054, plan-simplicity Phase 1): one more check and its
  // warning rows. No new dependencies; measured at 990.0 kB unpacked in CI.
  // 2026-11-11: packed 270 → 275 kB, unpacked 995 → 1,010 kB: `mushi work
  // --agent claude` (work-agents.ts: the agent table, the out-of-usage stop) so
  // fixes run on Claude Code when Cursor credits are out. No new dependencies;
  // measured 270.3 kB packed, 1,001.3 kB unpacked in CI.
  // 2026-11-12: packed 275 → 280 kB, unpacked 1,010 → 1,020 kB: `mushi work`
  // rechecks a report for free before an agent run (work-recheck.ts, the
  // `gone` outcome, `--recheck` sweep; ADR 0048 amendment b), plus the 0.36.x
  // CHANGELOG entries. No new dependencies; measured 275.1 kB packed,
  // 1,013.9 kB unpacked in CI.
  // 2026-11-13: unpacked 1,020 → 1,030 kB: `mushi journeys` (show, scan,
  // record; ADR 0058). No new dependencies; measured 269.1 kB packed,
  // 1,022.9 kB unpacked.
  // 2026-11-13: packed 280 → 285 kB, unpacked 1,030 → 1,050 kB: the Vue,
  // Svelte and Node starters moved in from create-mushi-mushi (templates/,
  // 21 files) with `--template` and the shared `wizard-bin` entry both
  // unscoped bins now call (ADR 0060 Phase 1b); the rest of the growth since
  // the 1,022.9 kB figure includes the 0.39.0 CHANGELOG. No new dependencies;
  // measured 281.7 kB packed, 1,041.4 kB unpacked (57 files).
  // 2026-11-19: packed 285 → 300 kB, unpacked 1,050 → 1,100 kB: `mushi selfhost` that works
  // on a clean machine (selfhost.ts: compose secrets and signed anon/service keys, the runtime
  // config upsert, plan limits lifted, `selfhost secrets`) and the easier first run (init.ts:
  // `--dry-run`, the sample bug, the MCP key upgrade). No new dependencies; measured 294.4 kB
  // packed, 1,087.6 kB unpacked (59 files).
  // 2026-11-20: packed 300 → 310 kB, unpacked 1,100 → 1,130 kB: a Windows worker that runs
  // without administrator rights (the Startup-folder launcher when schtasks is refused), pnpm
  // found on PATH, the heartbeat naming its agent, and `mushi login` asking outside an app
  // folder. No new dependencies; measured 300.4 kB packed, 1,097.1 kB unpacked (59 files).
  // 2026-11-27: unpacked 1,130 → 1,140 kB: the worker forwards a fresh-eyes persona
  // (protocol.ts, `fresh_eyes_persona`, ADR 0073), `mushi ux` runs @mushi-mushi/ux@^0.5.0,
  // and MUSHI_PUBLIC_ORIGIN (ADR 0072). No new dependencies; measured 306.2 kB packed,
  // 1,130.4 kB unpacked (59 files).
  // 2026-12-01: packed 310 → 320 kB, unpacked 1,140 → 1,180 kB: the worker takes Screens
  // captures on its own Android emulator (worker/capture*.ts: adb and AVD detection, the
  // artifact zip reader, a small devtools WebSocket client; ADR 0079). No new dependencies;
  // measured 312.3 kB packed, 1,162.0 kB unpacked (56 files).
  // 2026-12-02: packed 320 → 330 kB, unpacked 1,180 → 1,220 kB, for two changes that
  // land together: `mushi work` checks each fix with its own tests (commands/red-green.ts,
  // ADR 0083) and writes plain PR bodies (lib/plain-writing.ts), measured 320.4 kB packed;
  // and it fences the report with the shared helper (untrusted-fence.ts, a byte copy of
  // the server's) and marks its PRs and commits as AI-generated (ai-disclosure.ts,
  // EU AI Act Art. 50(2)), measured 322.1 kB alone. No new dependencies.
  // 2026-12-04: packed 330 → 345 kB, unpacked 1,220 kB kept: `mushi security scan` (ADR 0101:
  // the agent skills, MCP config and model-call rules in ai-scan/, a byte copy of the server's)
  // and the sandbox run-folder cap (worker/sandbox.ts). No new dependencies; measured 335.1 kB
  // packed, 1,187.5 kB unpacked (50 files).
  // 2026-12-04 release 2: packed 345 → 360 kB, unpacked 1,220 → 1,260 kB (measured 344.9 / 1,224.4 kB):
  // the sandboxed worker's fixes (key file and endpoint on install, committer identity, the Cursor
  // key check), per-run Cursor accounts (ADR 0109), Screens uploads in parts and the scan's Cursor
  // key shapes. Runtime code, not assets.
  // 2026-12-06 release 8: unpacked 1,260 → 1,280 kB, packed 360 kB kept (measured 356.1 / 1,261.3 kB):
  // red-green runs a TypeScript node:test file with its script's own loader (tsx), and the scan
  // knows Mushi's own MCP as a toxic-flow source with the OWASP LLM 2026 ids. Runtime code; no new
  // dependencies.
  // 2026-12-09 (ADR 0137): packed 360 → 370 kB, unpacked 1,280 → 1,310 kB (measured 360.5 / 1,278.1 kB):
  // the worker explores an app as a persona (worker/web-capture.ts explore take, capture-protocol's
  // explore request, the daemon's screens_explore take). Runtime code; no new dependencies.
  // 2026-12-20: packed 370 → 380 kB, unpacked 1,310 → 1,340 kB (measured 373.4 / 1,322.7 kB): the setup
  // wizard ends with a checklist of what it saw happen, starts npm/pnpm/yarn/bun on Windows without a
  // shell, and sets up plain Node projects. Runtime code; no new dependencies.
  // 2026-12-23: packed 380 → 390 kB, unpacked 1,340 → 1,360 kB (measured 382.4 / 1,345.0 kB):
  // the scan's new rules for AI agents in CI, keys saved in agent settings and the scripts a skill
  // ships (ai-scan/core.ts), and one printer that shows other people's text without terminal control
  // characters (print.ts), used by every command. Runtime code; no new dependencies.
  // 2026-12-25: packed 390 → 400 kB, unpacked 1,360 → 1,390 kB (measured 393.5 / 1,379.2 kB): the
  // setup asks what is wrong in your app and whether to count visits, `mushi sentry policy`, push
  // keys and addresses for your own server, and settings for Angular apps. The local model runner
  // left. Runtime code; no source map, test file or second copy of a module; no new dependencies.
  // 2026-12-25 (upkeep): packed 400 → 435 kB, unpacked 1,390 → 1,515 kB (about 1 % over what is measured): `mushi upkeep`
  // (114 of the 123 kB of new code): the finder, the measuring run and the server's own rules for risk and limits, so both
  // sides decide the same. Runtime code; no new dependencies; the second copy of secret-patterns.ts is gone.
  // 2026-12-30: packed 435 → 440 kB, unpacked 1,515 → 1,530 kB (measured 435.9 / 1,515.1 kB, about 1 % of room): the
  // workflow scan reads what a job may write and which secrets it holds, and says what a stranger could do with it
  // (ai-scan/core.ts). Runtime code; no leftover file or second copy of a module; no new dependencies.
  // 2027-01-01: packed 440 → 450 kB, unpacked 1,530 → 1,555 kB: setup checks
  // whether a Next.js app really uses the provider and prints the second edit
  // (sdk-use.ts), and adds a short note for coding agents to AGENTS.md or
  // CLAUDE.md (agent-notes.ts). No new dependencies; measured 443.8/1,539.2 kB.
  { name: '@mushi-mushi/cli', dir: 'packages/cli', packed: 450_000, unpacked: 1_555_000 },
  // 2026-11-13 (ADR 0060): `mushi-mushi` is the one package users install and
  // the `npx mushi-mushi` launcher. Its own tarball is the bin plus thin
  // re-exports and the four small framework adapters bundled in; measured
  // 31.2 kB packed, 110.1 kB unpacked (60 files) before the README rewrite.
  // `npx mushi-mushi` now also downloads its SDK dependencies: with cli,
  // core, web and node the cold start is about 1,767 kB packed (web alone is
  // 979 kB, mostly source maps), up from about 300 kB (launcher + cli). This
  // budget guards what the umbrella itself adds; the SDK tarballs are not
  // budgeted here (their size-limit checks cover the shipped bundle, not the
  // tarball).
  // 2026-11-13 (ADR 0060 Phase 1b): packed 38 → 60 kB, unpacked 135 → 235 kB
  // for `mushi-mushi/eslint`, the ESLint rules bundled from the now-private
  // eslint-plugin-mushi-mushi (eslint.js 60.8 kB + eslint.cjs 61.8 kB +
  // 2 × 2.9 kB types = 128.3 kB unpacked, unminified like the other
  // entries). The rest of the growth is the README rewrite and the CHANGELOG.
  // No new dependencies (eslint is an optional peer); measured 54.8 kB
  // packed, 225.2 kB unpacked (64 files), with the README still being edited.
  // 2026-12-01: packed 60 → 62 kB, unpacked 235 → 245 kB: the bundled ESLint rules gained
  // `no-ad-hoc-tinted-chip` (ADR 0077), copied into both eslint.js and eslint.cjs like the
  // plugin's other rules. No new dependencies; measured 60.0 kB packed, 243.3 kB unpacked
  // (64 files) on the overseas PC.
  // 2026-12-03: packed 62 → 64 kB, unpacked 245 → 255 kB: the bundled ESLint rules gained
  // `no-layout-box` (ADR 0099, the console's flat-layout ratchet) with its linear className
  // scan, copied into both eslint.js and eslint.cjs like the plugin's other rules. No new
  // dependencies; measured 62.3 kB packed, 250.4 kB unpacked (64 files) on the overseas PC.
  { name: 'mushi-mushi', dir: 'packages/launcher', packed: 64_000, unpacked: 255_000 },
]

const fmt = (n) => `${(n / 1000).toFixed(1)} kB`

/**
 * @param {{ name: string, packed: number, unpacked: number }} budget
 * @param {{ packed: number, unpacked: number }} actual
 * @returns {string[]} problems
 */
export function overBudget(budget, actual) {
  const problems = []
  for (const key of ['packed', 'unpacked']) {
    if (actual[key] > budget[key]) {
      problems.push(
        `${budget.name}: ${key} size ${fmt(actual[key])} exceeds the ${fmt(budget[key])} budget by ${fmt(actual[key] - budget[key])}`,
      )
    }
  }
  return problems
}

function main() {
  const dest = mkdtempSync(join(tmpdir(), 'mushi-install-size-'))
  const problems = []
  try {
    for (const budget of BUDGETS) {
      const tgz = packPackage(join(ROOT, budget.dir), dest)
      const actual = tarballFileSizes(tgz)
      console.log(
        `${budget.name}: packed ${fmt(actual.packed)} / ${fmt(budget.packed)}, ` +
          `unpacked ${fmt(actual.unpacked)} / ${fmt(budget.unpacked)}, ${actual.files} files`,
      )
      problems.push(...overBudget(budget, actual))
    }
  } finally {
    rmSync(dest, { recursive: true, force: true })
  }
  if (problems.length > 0) {
    console.error('\ncheck-install-size: over budget:')
    for (const p of problems) console.error(`  • ${p}`)
    console.error('\nFind what grew (`pnpm pack` then `tar -tvzf`), or raise the budget in scripts/check-install-size.mjs with a reason.')
    return 1
  }
  console.log('check-install-size: within budget ✓')
  return 0
}

function isEntryScript() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href
  }
}

if (isEntryScript()) process.exitCode = main()
