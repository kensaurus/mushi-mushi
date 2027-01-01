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

/** The shell batch's reads (GET /v1/admin/workspace/shell), each sent alone, measured. */
export const SHELL_READS = {
  projects: table.shell['GET /v1/admin/projects?view=switcher'],
  setup: table.shell['GET /v1/admin/setup'],
  entitlements: table.shell['GET /v1/admin/entitlements'],
  org: table.shell['GET /v1/org'],
  privacy: table.shell['GET /v1/admin/privacy-status'],
  billing: table.shell['GET /v1/admin/billing?view=plan'],
}

/** GET /v1/admin/projects/:id/home, measured in project-home-routes.test.ts (pipeline read mocked). */
export const HOME_READS = table.pages['GET /v1/admin/projects/:id/home']

/** The same load for an owner or admin: also the reads behind the rows only they get. */
export const HOME_READS_OWNER = table.homeAsOwner

/** The same route's `?view=needs`: what the menu reads on every page but Home (ADR 0176). */
export const MENU_NEEDS_READS = { member: table.pages['GET /v1/admin/projects/:id/home?view=needs'], owner: table.menuNeedsAsOwner }

/** GET /v1/admin/projects/:id/experience/heat (Home's "Where flow breaks"), measured in experience-heat-route.test.ts. */
export const EXPERIENCE_HEAT_READS = table.pages['GET /v1/admin/projects/:id/experience/heat']

/** GET /v1/admin/projects/:id/held-fixes?view=counts (Home's "shipped past a hold" row, review r7 S5), measured in held-fixes-routes.test.ts. */
export const HELD_COUNTS_READS = table.pages['GET /v1/admin/projects/:id/held-fixes?view=counts']

/** One hard navigation, measured: the shell batch, the activity feed, Home. */
export const NAVIGATION = table.navigation

/** The MB-089 goal for one hard navigation, shell + page. Recorded, not yet met. */
export const READ_BUDGET_GOAL = table.goal
