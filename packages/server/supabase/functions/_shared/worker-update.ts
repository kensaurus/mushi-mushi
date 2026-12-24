/**
 * FILE: packages/server/supabase/functions/_shared/worker-update.ts
 * PURPOSE: How the server tells you to update the Mushi Mushi CLI on a worker machine. The same
 *          commands, link and words as the console's apps/admin/src/lib/workerUpdate.ts; a test
 *          (packages/server/src/__tests__/worker-update-parity.test.ts) keeps the two equal.
 *
 * A plain `npm i -g` can install into another npm prefix than the copy a Linux or WSL2 worker's
 * systemd service runs, so the service keeps the old version (2026-12-05). The Linux command reads
 * the prefix from the service's ExecStart. It is long, so server text that the console shows as
 * prose never carries it: the server says "update it" and sends the machine's platform, and the
 * console draws the command in a code block. Text that is the whole answer (an API error for the
 * CLI or MCP) carries the command on its own line.
 */

const CLI_DIR = '/lib/node_modules/@mushi-mushi/cli'

export const WORKER_UPDATE_SYSTEMD =
  `P=$(systemctl --user show -p ExecStart --value mushi-worker | grep -o '[^ ]*${CLI_DIR}' | head -1) && [ -n "$P" ] && ` +
  `npm i -g --prefix "\${P%${CLI_DIR}}" @mushi-mushi/cli@latest && systemctl --user restart mushi-worker`

export const WORKER_UPDATE_NPM = 'npm i -g @mushi-mushi/cli@latest'

/** The docs section, as a path under the docs site (the console builds its own origin). */
export const WORKER_UPDATE_DOCS_PATH = '/sdks/cli#updating-a-worker'
export const WORKER_UPDATE_DOCS_URL = `https://kensaur.us/mushi-mushi/docs${WORKER_UPDATE_DOCS_PATH}`
/** How a machine gets a new worker key. */
export const WORKER_KEY_DOCS_URL = 'https://kensaur.us/mushi-mushi/docs/admin/pipeline#when-a-worker-key-ends'
export const WORKER_UPDATE_DOCS_LABEL = 'How to update a worker'

/** True for the platforms whose worker runs as a systemd user service. */
export function workerUsesSystemd(platform?: string | null): boolean {
  return platform === 'linux' || platform === 'wsl2'
}

/** The command for a machine's platform ('linux' | 'wsl2' | 'macos' | 'windows'), or the plain update when unknown. */
export function workerUpdateCommand(platform?: string | null): string {
  return workerUsesSystemd(platform) ? WORKER_UPDATE_SYSTEMD : WORKER_UPDATE_NPM
}

/** The one sentence above the command: what running it does. */
export function workerUpdateSentence(platform?: string | null): string {
  return workerUsesSystemd(platform)
    ? 'This finds the copy of Mushi Mushi the worker service runs, updates it, and restarts the worker.'
    : 'Run this on the machine, then restart the worker.'
}

/**
 * Plain text for an answer that is read as text only (an API error shown by the CLI or an MCP
 * client): what to do, the command on its own line, and the docs.
 */
export function workerUpdateText(platform?: string | null): string {
  return `${workerUpdateSentence(platform)}\n${workerUpdateCommand(platform)}\n${WORKER_UPDATE_DOCS_LABEL}: ${WORKER_UPDATE_DOCS_URL}`
}
