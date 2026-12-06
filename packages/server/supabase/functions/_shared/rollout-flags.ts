/**
 * FILE: packages/server/supabase/functions/_shared/rollout-flags.ts
 * PURPOSE: Every release flag (ADR 0122), in one list. A change to how Mushi
 *          dispatches, holds, merges or reverts fixes, or to what the SDK
 *          config tells installed widgets, ships behind one of these:
 *            ring0     only apps whose owner chose "Get Mushi changes first";
 *            everyone  every app (the step before the flag is removed);
 *            off       nobody (today's behaviour everywhere).
 *          Ring 0 soaks for at least 24 hours before a reviewed PR moves the
 *          flag to everyone. The operator can pull a flag back without a deploy
 *          (release_flags row). Each flag is removed by its removeBy date:
 *          scripts/check-ring-flags.mjs fails CI once it is overdue.
 *
 *          Keep one entry per line pair in this exact shape; the CI check
 *          reads this file as text.
 */

export type ReleaseStage = 'off' | 'ring0' | 'everyone'

export interface ReleaseFlag {
  /** Lower snake case; the release_flags row uses the same name. */
  name: string
  /** What changes for an app in the ring, in plain words (shown in the console). */
  description: string
  stage: ReleaseStage
  /** YYYY-MM-DD: the flag and its old branch are deleted by then (at most 30 days after it was added). */
  added: string
  removeBy: string
}

export const RELEASE_FLAGS: readonly ReleaseFlag[] = [
  {
    name: 'rls_blast_radius',
    description: "When a pull request changes database permissions, Mushi's check names the other tables whose access rules read what changed, and holds it until a person checks them.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2026-12-31',
  },
  {
    name: 'public_reports_wait',
    description: "A report sent through your app's public widget goes to a coding agent only when someone on your team clicks Fix it or queues it.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2026-12-31',
  },
  {
    name: 'pairwise_screen_hold',
    description: 'When a fix seems to make a screen worse, Mushi also compares the old and new screen side by side 3 times, swapping their order, before it says the fix is worse.',
    // The side-by-side check runs in the ci-sync sweep (screen-pairwise-db.ts, ADR 0122 decision 7).
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2026-12-31',
  },
  {
    name: 'date_stamp_autopass',
    description: 'Mushi check passes a "last updated" date moved to the day of the latest commit, with nothing else on its line changed, instead of holding it as a changed fact. It still lists the change.',
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'override_carry_forward',
    description: "When a new commit on a pull request leaves every line Mushi check flagged exactly as it was, a person's override of the earlier commit carries to it, and the check says so.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'setup_gap_off_pr',
    description: "A gap in your app's setup is not a problem with the pull request: with no serve command set, or no recent Security scan when the change touches permissions, that item of Mushi check says Not checked, why, and links to the setup step. It never reads OK, it does not stop a merge, and it counts in the app's screens and policies coverage.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'pr_check_deleted_copy_note',
    description: "When a pull request deletes a whole screen or copy file (a feature removed), the facts in its words are listed as a note in Mushi check, not held. Legal and plan files deleted whole still hold.",
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-06',
  },
  {
    name: 'pr_check_rules_advisory',
    description: "Mushi check's design rules, destructive actions and easy-to-understand findings, and a CI change that only bumps pinned action versions, are shown and counted but never hold a pull request, until a new sample shows those rules are right far more often than not.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'fix_pr_expectation_contract',
    description: "Pull requests a Mushi fix opened say what they ask of you (the kind of change, its size and risk, about how long a review takes, and what Mushi did not check), at the end of their description and at the top of the Mushi check.",
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-05',
  },
  {
    name: 'verdict_auto_close',
    description: "When the coding agent finds nothing in the code to change, or says the code lives in another repository, the bug closes with the agent's notes kept, instead of waiting in Needs you. Reopen it to send it again.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'pr_check_migration_safety',
    description: "Mushi's check reads the SQL a pull request adds to a migration and holds it when it drops a policy, a column or a table, takes a permission away, turns row level security off, adds a required column with no default or changes a column type. Missing lock timeouts and plain index builds are shown as notes.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'needs_you_one_row_per_pr',
    description: 'Fixes → Needs you shows a pull request that fixes several reports together once, as "N fixes in this PR", and counts it once, instead of one row per report.',
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'pr_check_test_weakening',
    description: "Mushi's check holds a pull request a Mushi fix opened when it deletes a test file, skips a test, removes more assertions than it adds or changes a snapshot with no code change. On anyone else's pull request these are notes.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'pr_check_api_contract',
    description: "When a pull request changes an API route or OpenAPI spec, Mushi's check reads your CI's spec check (mcp-ci spec-drift) for that exact commit and holds the pull request when it breaks the API. With no result for the commit it says Not checked, without stopping the merge.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'ask_cap_and_source_floor',
    description: "Mushi drafts a fix on its own only while fewer than 2 of the fixes it started on its own wait for you, across your apps, and never for a source whose fixes rarely ship (Sentry, library upgrades, AI scans). Your own reports, security findings and Fix it are never held.",
    // Counts only asks opened on or after `added` (ask-cap-db.ts), so the backlog before it never holds an app.
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'outside_fix_pr_adopt',
    description: 'A same-repo pull request with "Mushi report: <id>" for an open report with no fix running becomes its fix.',
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'drift_attribution_v2',
    description: "On a Supabase project several of your apps share, each policy or function made outside migrations shows on one app only: the app whose migrations or table names made it, or, when no connected app made it, once on the first app connected to that database. A Security report whose objects move there closes as moved, never as fixed.",
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-06',
  },
  {
    name: 'pr_check_fold_quality',
    description: "Mushi's check on a pull request that folds in Mushi fixes holds it while any folded fix's quality check said hold or asked a person and no owner approved it, the same check a fix gets when it merges on its own.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'local_model_shadow',
    description: 'Your worker tries a local model on a small AI task you picked, to compare only.',
    // Needs both the ring and a per-app policy (project_settings.ai_task_policies); an empty policy runs nothing.
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
]
