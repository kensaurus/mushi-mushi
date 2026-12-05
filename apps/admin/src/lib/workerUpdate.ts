/**
 * FILE: apps/admin/src/lib/workerUpdate.ts
 * PURPOSE: How the console tells you to update the Mushi Mushi CLI on a worker machine, in one place.
 *
 * A plain `npm i -g` installs into npm's current prefix. On a Linux or WSL2 worker that can be another
 * folder than the copy the systemd service runs, so the update lands beside it and the service keeps
 * the old version (host overseas-ci, 2026-12-05: npm's prefix was /usr/local, the service ran
 * ~/.npm-global). There the command reads the prefix from the service's ExecStart, updates that copy
 * and restarts the service. Elsewhere (Windows, macOS, or a platform the page does not know) it is the
 * plain update, then a restart. Every hint links to "Updating a worker" in the CLI docs.
 */
import { docsUrl } from './docsUrl'

const CLI_DIR = '/lib/node_modules/@mushi-mushi/cli'

/** Linux and WSL2: update the copy mushi-worker.service runs, then restart it. @internal Exported for tests. */
export const WORKER_UPDATE_SYSTEMD =
  `P=$(systemctl --user show -p ExecStart --value mushi-worker | grep -o '[^ ]*${CLI_DIR}' | head -1) && [ -n "$P" ] && ` +
  `npm i -g --prefix "\${P%${CLI_DIR}}" @mushi-mushi/cli@latest && systemctl --user restart mushi-worker`

/** @internal Exported for tests. */
export const WORKER_UPDATE_NPM = 'npm i -g @mushi-mushi/cli@latest'

const WORKER_UPDATE_DOCS_LABEL = 'How to update a worker'

interface WorkerUpdate {
  /** The command to copy and run on the machine. */
  command: string
  /** True when the command restarts the worker itself (the systemd service). */
  restarts: boolean
  /** How to finish a sentence that starts "Update the CLI": the command, and the restart when it does not do it. */
  howTo: string
  docsHref: string
  docsLabel: string
}

/** The update for a machine whose heartbeat says `platform` ('linux' | 'wsl2' | 'macos' | 'windows'), or null when unknown. */
export function workerUpdate(platform?: string | null): WorkerUpdate {
  const systemd = platform === 'linux' || platform === 'wsl2'
  return {
    command: systemd ? WORKER_UPDATE_SYSTEMD : WORKER_UPDATE_NPM,
    restarts: systemd,
    howTo: systemd ? 'with this command, which updates the copy the worker service runs and restarts it' : 'with this command, then restart the worker',
    docsHref: docsUrl('/sdks/cli#updating-a-worker'),
    docsLabel: WORKER_UPDATE_DOCS_LABEL,
  }
}
