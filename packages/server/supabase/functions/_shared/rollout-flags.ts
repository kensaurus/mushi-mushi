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
  /**
   * In ring 0, only apps a Mushi operator owns: any app's admin can opt into ring 0. For a change that
   * can spend Mushi's money, send data somewhere new, or merge, close or push by itself.
   */
  ownerOnly?: true
  /** YYYY-MM-DD: the flag and its old branch are deleted by then (at most 30 days after it was added). */
  added: string
  removeBy: string
}

export const RELEASE_FLAGS: readonly ReleaseFlag[] = [
  {
    name: 'attention_budget',
    description: "Once you set how many minutes a week you can read fixes, Mushi Mushi starts on its own only as many fixes likely to need you as you can read in a week. While fixes already wait for you, half of that time is kept for them. The rest waits as \"Waiting for your time\". Your own Fix it, and fixes unlikely to need you, never wait. A checked high or critical security fix may start in a full week, two open at most.",
    // attention-budget-db.ts (ADR 0142). It only holds fixes back.
    stage: 'ring0',
    added: '2026-12-16',
    removeBy: '2027-01-15',
  },
  {
    name: 'low_risk_holds_to_agent',
    description: "When the AI review holds a low-risk fix, a coding agent gets up to two tries to make the changes it asked for, instead of the fix waiting for you. If the review still holds it, Decide for me closes the pull request and puts the bug back in line. High-risk fixes always wait for you.",
    // review-followup (owner, 2026-12-17). It starts agents the app pays for, so it is never a silent default.
    stage: 'ring0',
    added: '2026-12-17',
    removeBy: '2027-01-16',
  },
  {
    name: 'held_prs_do_not_count',
    description: "The limit on open fixes leaves out a fix that only waits for you to read it: its CI is green, and the AI review holds it or the quality gate wants a person. Fixes still being worked on count as before.",
    // open-fix-prs-db.ts (owner, 2026-12-16). It lets more automatic fixes start, so it is never a silent default.
    stage: 'ring0',
    added: '2026-12-16',
    removeBy: '2027-01-15',
  },
  {
    name: 'scan_closes_advisory',
    description: 'When the dependency scan reads every lockfile and finds each package of a known-hole report upgraded past the hole, Mushi Mushi closes the report and says which version it found. A report reopens when the hole comes back.',
    // vuln-watch-db.ts (R11, lead 2026-12-07). It closes report status by itself, hence owner only.
    ownerOnly: true,
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-06',
  },
  {
    name: 'rls_blast_radius',
    description: "When a pull request changes database permissions, Mushi Mushi's check names the other tables whose access rules read what changed, and holds it until a person checks them.",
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
    description: 'When a fix seems to make a screen worse, Mushi Mushi also compares the old and new screen side by side 3 times, swapping their order, before it says the fix is worse.',
    // The side-by-side check runs in the ci-sync sweep (screen-pairwise-db.ts, ADR 0122 decision 7).
    // Its AI calls fall back to Mushi's own key.
    ownerOnly: true,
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
    name: 'ask_continues_pr',
    description: "Ask for changes adds to a fix's open pull request, on its own branch, instead of closing it and starting again. Starting over is a separate choice.",
    // Before any other app gets this, early access included, tell the Privacy policy's owner: it must
    // first say how long what people ask for is kept.
    ownerOnly: true,
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-06',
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
    description: "Pull requests a Mushi Mushi fix opened say what they ask of you (the kind of change, its size and risk, about how long a review takes, and what Mushi Mushi did not check), at the end of their description and at the top of the Mushi check.",
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-05',
  },
  {
    name: 'verdict_auto_close',
    description: "When the coding agent finds nothing in the code to change, the bug closes with the agent's notes kept, instead of waiting in Needs you. Reopen it to send it again.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'pr_check_migration_safety',
    description: "Mushi Mushi's check reads the SQL a pull request adds to a migration and holds it when it drops a policy, a column or a table, takes a permission away, turns row level security off, adds a required column with no default or changes a column type. Missing lock timeouts and plain index builds are shown as notes.",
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
    description: "Mushi Mushi's check holds a pull request a Mushi Mushi fix opened when it deletes a test file, skips a test, removes more assertions than it adds or changes a snapshot with no code change. On anyone else's pull request these are notes.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'pr_check_api_contract',
    description: "When a pull request changes an API route or OpenAPI spec, Mushi Mushi's check reads your CI's spec check (mcp-ci spec-drift) for that exact commit and holds the pull request when it breaks the API. With no result for the commit it says Not checked, without stopping the merge.",
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'ask_cap_and_source_floor',
    description: "Mushi Mushi drafts a fix on its own only while fewer than 2 of the fixes it started on its own wait for you, across your apps, and never for a source whose fixes rarely ship (Sentry, library upgrades, AI scans). Your own reports, security findings and Fix it are never held.",
    // Counts only asks opened on or after `added` (ask-cap-db.ts), so the backlog before it never holds an app.
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'outside_fix_pr_adopt',
    description: 'A same-repo pull request with "Mushi report: <id>" for an open report with no fix running becomes its fix.',
    // It makes a person's own pull request a fix, which Mushi's automation acts on.
    ownerOnly: true,
    stage: 'ring0',
    added: '2026-12-06',
    removeBy: '2027-01-05',
  },
  {
    name: 'drift_attribution_v2',
    description: 'On a Supabase project your apps share, each object made outside migrations shows on one app only: the app that made it, or the first app connected there. A report whose objects move closes as moved, not fixed.',
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-06',
  },
  {
    name: 'pr_check_fold_quality',
    description: "Mushi Mushi's check on a pull request that folds in Mushi Mushi fixes holds it while any folded fix's quality check said hold or asked a person and no owner approved it, the same check a fix gets when it merges on its own.",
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
  {
    name: 'bug_guard_registry',
    description: "When a fix ships, the tests Mushi verify saw fail without it and pass with it become that bug's guards, and Fixes shows how many fixed bugs a test guards.",
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-06',
  },
  {
    name: 'pr_check_bug_guards',
    description: "Mushi Mushi's check holds a pull request an agent or Mushi Mushi opened when it deletes, skips or weakens a test that guards a fixed bug. On a person's pull request it is a note that names the guard and the bug it protects.",
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-06',
  },
  {
    name: 'fix_guard_gate',
    description: 'The quality gate shows whether a fix comes with a test proven to fail without it. It holds the fix only when the app chose "Require a guard"; by default it is shown, never a stop.',
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-06',
  },
  {
    name: 'guard_recurrence_link',
    description: "When a fixed bug comes back by the same Sentry issue or CloudWatch alarm, Mushi Mushi marks its guard test as too lax and records the recurrence on the fix; the same error in a new report is shown as a possible regression, never reopened. A merge or release never marks a security or AI scan finding fixed while the scan still finds it: it reads Merged, not live yet.",
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-06',
  },
  {
    name: 'self_close_account',
    description: 'Anyone can close their own account under Settings → General → Advanced. Before that, only operators and the test accounts they mint can.',
    // A person has no app ring: ring0 here is operators and their synthetic test accounts (account-close-flag.ts).
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-06',
  },
  {
    name: 'starting_point',
    description: "Home's first steps follow the starting point the person picked (web app, pull request checks, mobile, coding agent, own server, or just looking), Connect's steps come in that order, and the click-through tour is gone (ADR 0128).",
    stage: 'ring0',
    added: '2026-12-07',
    removeBy: '2027-01-05',
  },
  {
    name: 'ebt_v1',
    description: 'Each diagnosis also says how the experience broke for the person (for example "Nothing happened" or "Numbers don\'t agree"), and Signals such as rage clicks get one by a fixed rule (ADR 0131).',
    // experience-writeback.ts. It lengthens every Stage 2 prompt, which can spend Mushi's money on apps
    // using Mushi's AI keys, hence owner only in ring 0.
    ownerOnly: true,
    stage: 'ring0',
    added: '2026-12-08',
    removeBy: '2027-01-07',
  },
  {
    name: 'ebt_sys1_shadow',
    description: "After each diagnosis, a fast decision model (Jev, through OpenRouter) also says how the experience broke. Its answer is stored to compare with the diagnosis only: it never changes the breakdown, the priority or the report's status.",
    // system-one-shadow.ts, after Stage 2 on waitUntil; needs ebt_v1 too. It sends report text to a
    // new upstream (TypeSafe, with data_collection deny) and Mushi's key pays on operator apps,
    // hence owner only.
    ownerOnly: true,
    stage: 'ring0',
    added: '2026-12-08',
    removeBy: '2027-01-07',
  },
  {
    name: 'pq_readiness',
    description: "Security › Encryption checks each layer of the app for the move to post-quantum encryption (the site's key exchange and certificate chain, Supabase sign-in keys and SSL, database connections, the server runtime, the mobile app, certificate pins, the app's own keys), says what to do in one sentence and gives a fix prompt. It changes nothing.",
    // pq-check/ (ADR 0136). It opens raw TLS connections to the app's declared hosts and reads up to 80
    // repo files, both new outbound traffic from Mushi's servers, hence owner only in ring 0
    // (2026-12-09 to 12-22). Everyone since: two handshakes a day per host the app declares itself.
    stage: 'everyone',
    added: '2026-12-09',
    removeBy: '2027-01-08',
  },
  {
    name: 'fix_role_router',
    description: "For each Cursor fix, Mushi Mushi picks the model that plans, the one that writes and the one that reviews by what has shipped and by what each account's credit is worth before it resets. A read-only agent plans first, and the pull request is reviewed on Cursor credit; the paid AI review answers if that fails.",
    // ADR 0140. It starts extra agents (a plan and a review per fix) on the app's Cursor accounts,
    // hence owner only in ring 0.
    ownerOnly: true,
    stage: 'ring0',
    added: '2026-12-15',
    removeBy: '2027-01-14',
  },
  {
    name: 'screens_explore',
    description: "Screens can explore your app on your own computer as one of your personas: it signs in with a test account, opens every page it can reach and the tabs, dialogs, menus and sections each page opens, and shows which of your app's routes it reached, which need a sign-in or a role, and which were not found.",
    // ADR 0137. It signs in with a test account the app's hook makes and clicks through the app on the
    // owner's computer; a click can still reach an app that writes on GET, hence owner only in ring 0.
    ownerOnly: true,
    stage: 'ring0',
    added: '2026-12-09',
    removeBy: '2027-01-08',
  },
]
