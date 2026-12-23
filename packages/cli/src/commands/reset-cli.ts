import type { Command } from 'commander';
import { printResult } from '../cli-shared.js';
import { consoleUrl, resolveConsoleUrlSync } from '../console-url.js';
import { printErrLine } from '../print.js';

/**
 * There is no reset on the server: an app is deleted whole, by an owner or
 * admin who types its name in the console, and an API key cannot do that. The
 * command stays so that old scripts get this answer and an exit code of 1.
 */
export function registerResetCommand(program: Command): void {
  program
    .command('reset [projectId]')
    .description('Deletes nothing: says where an owner or admin deletes an app in the console')
    .option('--confirm', 'Accepted for old scripts; changes nothing')
    .option('--json', 'Machine-readable output')
    .action((_projectId: string | undefined, opts: { json?: boolean }) => {
      const message =
        'Nothing was deleted. The command line cannot reset or delete an app. ' +
        `An owner or admin deletes the whole app, with all its reports, in the console: ${consoleUrl(resolveConsoleUrlSync(), '/projects')}`
      printResult(
        { ok: false, error: { code: 'CONSOLE_ONLY', message } },
        { json: opts.json, render: () => printErrLine(message) },
      )
      process.exit(1)
    })
}
