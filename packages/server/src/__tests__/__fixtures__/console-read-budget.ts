/**
 * FILE: console-read-budget.ts
 * PURPOSE: The MB-089 read budget for tests, from the one table in scripts/console-read-budget.json.
 *
 *   - shell-read-budget.test.ts measures the shell paths through the real handlers (fake database);
 *   - project-home-routes.test.ts pins Home (keep it equal to HOME_READS);
 *   - apps/admin/src/lib/realtimeBudget.test.ts multiplies Home reloads by the same number;
 *   - scripts/console-read-budget.mjs turns a page's API calls (check-page-layout's C5) into reads.
 * Counts are for one call on the test seed; a live load with more rows can cost more.
 */

import table from '../../../../../scripts/console-read-budget.json'

/** Shell paths every hard navigation loads (components/Layout.tsx), measured. */
export const SHELL_READS = {
  projects: table.shell['GET /v1/admin/projects'],
  setup: table.shell['GET /v1/admin/setup'],
  entitlements: table.shell['GET /v1/admin/entitlements'],
  org: table.shell['GET /v1/org'],
  activity: table.shell['GET /v1/admin/repo/activity'],
}

/** GET /v1/admin/projects/:id/home, measured in project-home-routes.test.ts (pipeline read mocked). */
export const HOME_READS = table.pages['GET /v1/admin/projects/:id/home']

/** nav-meta with the sidebar's slices: from the 2026-11-29 request logs, not run in a test. */
export const NAV_META_READS_RECORDED = table.shell['GET /v1/admin/workspace/nav-meta']

/** The MB-089 goal for one hard navigation, shell + page. Recorded, not yet met. */
export const READ_BUDGET_GOAL = table.goal
