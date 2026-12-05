/**
 * FILE: packages/server/supabase/functions/_shared/sdk-lockfile-helper-pr.ts
 * PURPOSE: The console's one-click "Add the lockfile workflow" (ADR 0108).
 *
 * OVERVIEW:
 * - ADR 0019: a host with .github/workflows/mushi-sdk-lockfile.yml gets upgrade
 *   PRs whose lockfile is already refreshed, so a frozen install passes. No
 *   host had added it: the console only showed a YAML block to copy.
 * - This opens one PR that adds the file, for the owner to review and merge.
 *   Mushi never pushes it to the default branch. A second click reuses the
 *   open PR; a repo that already has the file says so.
 *
 * The template must equal docs/templates/mushi-sdk-lockfile.yml byte for byte
 * (sdk-lockfile-helper-pr.test.ts), as the console's copy block does.
 */

import { createPrFromFiles, findOpenPrByHeadPrefix } from './github-pr.ts'
import { hasLockfileHelper, LOCKFILE_HELPER_DOCS_URL, LOCKFILE_HELPER_WORKFLOW_PATH } from './sdk-upgrade-pr.ts'

export const LOCKFILE_HELPER_BRANCH_PREFIX = 'mushi/sdk-lockfile-helper'

export const LOCKFILE_HELPER_WORKFLOW_YAML = [
  "# Mushi SDK lockfile helper. Save as .github/workflows/mushi-sdk-lockfile.yml",
  "# on your default branch. Mushi then pushes each @mushi-mushi/* bump first,",
  "# this workflow refreshes the lockfile, and the upgrade PR opens after it.",
  "# Docs: https://kensaur.us/mushi-mushi/docs/admin/sdk-upgrade-lockfile",
  "name: Mushi SDK lockfile",
  "",
  "on:",
  "  push:",
  "    branches: ['mushi/sdk-upgrade-**']",
  "",
  "permissions:",
  "  contents: write",
  "",
  "concurrency:",
  "  group: mushi-lockfile-${{ github.ref }}",
  "  cancel-in-progress: true",
  "",
  "jobs:",
  "  lockfile:",
  "    # Never react to this workflow's own lockfile commit.",
  "    if: github.actor != 'github-actions[bot]'",
  "    # Your own runner? Set the repository variable LINUX_RUNNER to its label.",
  "    runs-on: ${{ vars.LINUX_RUNNER || 'ubuntu-latest' }}",
  "    timeout-minutes: 10",
  "    steps:",
  "      - uses: actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5  # v4.3.1",
  "        with:",
  "          fetch-depth: 2",
  "      - uses: actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e  # v6.4.0",
  "        with:",
  "          # No version file? Replace with  node-version: 22",
  "          node-version-file: .nvmrc  # or .node-version / package.json",
  "          # Nothing is installed here; auto-caching also fails without a root lockfile.",
  "          package-manager-cache: false",
  "      # Private registry? Write ~/.npmrc auth from a secret before this step, e.g.",
  "      #   - run: echo \"//npm.pkg.github.com/:_authToken=${NPM_TOKEN}\" >> ~/.npmrc",
  "      #     env:",
  "      #       NPM_TOKEN: ${{ secrets.NPM_TOKEN }}",
  "      - uses: kensaurus/mushi-mushi/.github/actions/sdk-lockfile-refresh@master",
  "",
].join('\n')

export const LOCKFILE_HELPER_PR_TITLE = 'ci: add the Mushi Mushi SDK lockfile workflow'

export type LockfileHelperState =
  | { state: 'present' }
  | { state: 'pr_open'; prUrl: string; prNumber: number }
  | { state: 'missing' }

export type LockfileHelperOpenResult = LockfileHelperState | { state: 'pr_opened'; prUrl: string; prNumber: number }

export interface LockfileHelperDeps {
  hasLockfileHelper: typeof hasLockfileHelper
  findOpenPrByHeadPrefix: typeof findOpenPrByHeadPrefix
  createPrFromFiles: typeof createPrFromFiles
}

const defaultDeps: LockfileHelperDeps = { hasLockfileHelper, findOpenPrByHeadPrefix, createPrFromFiles }

function ghHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

/** Whether the repo has the workflow, has an open PR adding it, or neither. */
export async function lockfileHelperState(
  token: string,
  owner: string,
  repo: string,
  defaultBranch: string,
  deps: LockfileHelperDeps = defaultDeps,
): Promise<LockfileHelperState> {
  if (await deps.hasLockfileHelper(owner, repo, defaultBranch, ghHeaders(token))) return { state: 'present' }
  const open = await deps.findOpenPrByHeadPrefix(token, owner, repo, LOCKFILE_HELPER_BRANCH_PREFIX)
  return open ? { state: 'pr_open', prUrl: open.url, prNumber: open.number } : { state: 'missing' }
}

export function lockfileHelperPrBody(): string {
  return [
    '## Mushi Mushi: SDK lockfile workflow',
    '',
    `This PR adds \`${LOCKFILE_HELPER_WORKFLOW_PATH}\`. It was opened from the Mushi Mushi console.`,
    '',
    'With it on your default branch, an SDK upgrade from the console pushes the version bump first,',
    'this workflow refreshes your lockfile with your own package manager (`--ignore-scripts`), and',
    'the upgrade PR opens after that, so a frozen install (`npm ci`) passes.',
    '',
    '- It runs only on pushes to `mushi/sdk-upgrade-**` branches, with `contents: write` and a 10-minute timeout.',
    '- It installs no dependencies and runs no package scripts.',
    "- It runs on GitHub's runner unless the repository variable `LINUX_RUNNER` names your own runner.",
    '',
    `Docs: ${LOCKFILE_HELPER_DOCS_URL}`,
  ].join('\n')
}

/** Open the PR, or answer with the file or the PR that is already there. */
export async function openLockfileHelperPr(
  opts: { token: string; owner: string; repo: string; defaultBranch: string },
  deps: LockfileHelperDeps = defaultDeps,
): Promise<LockfileHelperOpenResult> {
  const { token, owner, repo, defaultBranch } = opts
  const current = await lockfileHelperState(token, owner, repo, defaultBranch, deps)
  if (current.state !== 'missing') return current
  const pr = await deps.createPrFromFiles({
    token,
    owner,
    repo,
    defaultBranch,
    branch: `${LOCKFILE_HELPER_BRANCH_PREFIX}-${Date.now().toString(36)}`,
    title: LOCKFILE_HELPER_PR_TITLE,
    body: lockfileHelperPrBody(),
    files: [{ path: LOCKFILE_HELPER_WORKFLOW_PATH, contents: LOCKFILE_HELPER_WORKFLOW_YAML, reason: 'add the SDK lockfile workflow' }],
    labels: ['mushi-sdk-upgrade'],
  })
  return { state: 'pr_opened', prUrl: pr.url, prNumber: pr.number }
}
