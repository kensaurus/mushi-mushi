import type { Command } from 'commander';
import { MUSHI_CLI_VERSION } from '../version.js';
import { runSourcemapsUpload } from '../sourcemaps.js';
import { apiCall, die, outputIsJson, printResult, requireConfig } from '../cli-shared.js';
import { reportsUrl, resolveConsoleUrlSync } from '../console-url.js';
import { printErrText, printLine, printText } from '../print.js';
import { formerIndexedPath, indexedPath, repoPrefix } from '../lib/repo-prefix.js';

export function registerDiagnosticsCommands(program: Command): void {
// ─── test ─────────────────────────────────────────────────────────────────────
program
  .command('test')
  .description('Submit a synthetic test report to verify the ingestion pipeline end-to-end')
  .option('--json', 'Machine-readable JSON output (alias for -o json)')
  .action(async (opts: { json?: boolean }) => {
    const config = requireConfig()
    const result = await apiCall<{ reportId: string; status: string }>('/v1/reports', config, {
      method: 'POST',
      body: JSON.stringify({
        projectId: config.projectId,
        description: 'CLI test report — verifying ingestion pipeline',
        category: 'other',
        // The server's mark for a canned CLI report: never the app's first one (first-report.ts).
        metadata: { source: 'cli_wizard' },
        reporterToken: `cli-test-${Date.now()}`,
        createdAt: new Date().toISOString(),
        environment: {
          url: 'cli://test',
          userAgent: `mushi-cli/${MUSHI_CLI_VERSION}`,
          platform: process.platform,
          language: 'en',
          viewport: { width: 0, height: 0 },
          referrer: '',
          timestamp: new Date().toISOString(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      }),
    })
    if (!result.ok) die(result)
    printResult(result.data, {
      json: opts.json,
      render(d) {
        printLine(`✓ Test report submitted`)
        printLine(`  ID:     ${d.reportId}`)
        printLine(`  Status: ${d.status}`)
        printLine(`  View:   ${reportsUrl(resolveConsoleUrlSync(), d.reportId)}`)
      },
    })
  })

// ─── index ────────────────────────────────────────────────────────────────────
program
  .command('index <path>')
  .description('Walk a local repo and upload code chunks to the Mushi RAG indexer')
  .option('--language <lang>', 'Limit to one language: ts, tsx, js, py, go, rs')
  .option('--dry-run', 'Show what would be uploaded without sending')
  .option('--json', 'Machine-readable summary: { files, bytes } (alias for -o json)')
  .addHelpText('after', `
Uploads source code, so that diagnoses and fix prompts read it. Only needed
for an app without a connected GitHub repo: a connected one is read by itself.
Run it again after bigger changes.

Paths are stored from the top folder of the git repo, whichever folder you
name: ./src gives src/app.ts. Outside a git repo they start at that folder.

Folders named node_modules, .git, dist, build, .next, .turbo and coverage are
skipped, unless the path you name is one of them or lies inside one.

Examples:
  npx mushi-mushi index ./src
  npx mushi-mushi index ./src --language ts --dry-run`)
  .action(async (path: string, opts: { language?: string; dryRun?: boolean; json?: boolean }) => {
    const config = requireConfig({ needsProject: true })

    const { open, readdir } = await import('node:fs/promises')
    const nodePath = await import('node:path')

    // Whole folder names, only inside the folder the command names: `mushi index ./build` reads build.
    const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.turbo', 'coverage'])
    const EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.rs'])
    const MAX_FILE_BYTES = 500_000

    const root = nodePath.resolve(path)
    const prefix = repoPrefix(root)
    if (prefix === null) {
      printErrText(`Note: no git repo found for ${root}. Paths are stored from that folder; run this inside the repo so that they match it.\n`)
    }

    async function* walk(dir: string): AsyncGenerator<string> {
      const entries = await readdir(dir, { withFileTypes: true })
      for (const e of entries) {
        const full = nodePath.join(dir, e.name)
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) yield* walk(full)
        } else if (EXTS.has(nodePath.extname(e.name))) yield full
      }
    }

    let count = 0; let bytes = 0; let errors = 0
    // New files the server had no room for, and its own sentence about the limit.
    let notTaken = 0; let full: string | undefined
    // Whether the server's diagnoses read the files; an older server does not say.
    let index: string | undefined
    for await (const file of walk(root)) {
      const lang = nodePath.extname(file).slice(1)
      if (opts.language && opts.language !== lang) continue
      // One open file: the size that is checked belongs to the text that is read.
      const handle = await open(file)
      let source: string | null
      try {
        source = (await handle.stat()).size > MAX_FILE_BYTES ? null : await handle.readFile('utf8')
      } finally {
        await handle.close()
      }
      if (source === null) {
        if (!opts.json) printText(`  skip  ${indexedPath(prefix, nodePath.relative(root, file))} (>${MAX_FILE_BYTES / 1000}KB)\n`)
        continue
      }
      const relative = indexedPath(prefix, nodePath.relative(root, file))
      count++; bytes += source.length
      if (opts.dryRun) {
        if (!opts.json) printText(`  ${relative} (${source.length} bytes)\n`)
        continue
      }
      const formerPath = formerIndexedPath(root, prefix, nodePath.relative(root, file))
      const result = await apiCall<{ chunks: number; index?: string; chunk_errors?: string[]; skipped?: string }>('/v1/sync/codebase/upload', config, {
        method: 'POST',
        body: JSON.stringify({ projectId: config.projectId, filePath: relative, source, ...(formerPath ? { formerPath } : {}) }),
      })
      if (!result.ok) {
        errors++
        printErrText(`  FAIL  ${relative}: ${result.error.message}\n`)
      } else if (result.data.skipped === 'file_limit') {
        notTaken++
        const why = result.data.chunk_errors?.[0]?.replace(/^Not taken: /, '')
        full ??= why && why[0]!.toUpperCase() + why.slice(1)
      } else if (result.data.chunk_errors?.length) {
        // Not all of the file was stored, for example without an OpenAI key for the index.
        errors++
        printErrText(`  FAIL  ${relative}: ${result.data.chunk_errors[0]}\n`)
      } else {
        index = result.data.index ?? index
        if (!opts.json) printText(`  ok    ${relative} → ${result.data.chunks} chunks\n`)
      }
    }

    const summary = { ok: errors === 0, files: count, bytes, errors, ...(notTaken ? { not_taken: notTaken, reason: full } : {}), ...(index ? { index } : {}) }
    if (outputIsJson(opts.json)) {
      console.log(JSON.stringify(summary, null, 2))
    } else {
      const kb = (bytes / 1024).toFixed(1)
      const done = count - errors - notTaken
      printLine(opts.dryRun
        ? `\n${count} files (${kb} KB) would be sent to project ${config.projectId}`
        : `\nIndexed ${done} files (${kb} KB read) into project ${config.projectId}${errors ? ` — ${errors} failed` : ''}`)
      if (notTaken) printLine(`${done} of ${count} files were taken, ${notTaken} ${notTaken === 1 ? 'was' : 'were'} not. ${full ?? 'The index of this app is full.'}`)
      if (index === 'upload' || index === 'repo') printLine(`${done === 1 ? '1 file is' : `${done} files are`} indexed. The next diagnosis reads ${done === 1 ? 'it' : 'them'}.`)
      if (index === 'off') printLine('Indexing is switched off for this app, so no diagnosis reads them. Switch it on in the console: Integrations → Codebase indexing.')
    }
    if (errors > 0) process.exit(1)
  })

// ─── sourcemaps ───────────────────────────────────────────────────────────────
const sourcemaps = program.command('sourcemaps').description('Record which source maps a release has')

sourcemaps
  .command('upload')
  .description('Record the source maps of a release: file name, SHA-256 and size. Mushi Mushi does not turn stack traces into readable code')
  .requiredOption('--release <version>', 'Release identifier, e.g. 1.0.0 or a git SHA')
  .option('--dir <path>', 'Directory containing .map files', './dist')
  .option('--inject', 'Write a Debug ID (UUID) into each .js and .map file and record it')
  .option('--dry-run', 'List the files without sending anything')
  .option('-e, --endpoint <url>', 'API endpoint (overrides MUSHI_API_ENDPOINT)')
  .option('--api-key <key>', 'API key (overrides MUSHI_API_KEY)')
  .option('--silent', 'Suppress progress output')
  .addHelpText('after', `
Examples:
  npx mushi-mushi sourcemaps upload --release 1.0.0
  npx mushi-mushi sourcemaps upload --release $(git rev-parse --short HEAD) --dir ./dist

Sends each file's path and release, its hash and size (and its Debug ID with
--inject), never its content.
For readable stack traces, upload the maps to Sentry as well.`)
  .action(async (opts: {
    release: string; dir: string; inject?: boolean; dryRun?: boolean
    endpoint?: string; apiKey?: string; silent?: boolean
  }) => {
    await runSourcemapsUpload({
      release: opts.release, dir: opts.dir, inject: opts.inject, dryRun: opts.dryRun,
      endpoint: opts.endpoint, apiKey: opts.apiKey, silent: opts.silent,
    })
  })

}
