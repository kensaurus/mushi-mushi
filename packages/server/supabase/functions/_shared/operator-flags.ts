/**
 * FILE: packages/server/supabase/functions/_shared/operator-flags.ts
 * PURPOSE: Features that stay with Mushi Mushi's operators (ADR 0122, amendment 2026-12-24).
 *
 *          A release flag (rollout-flags.ts) lives at most 30 days and then goes to everyone or is
 *          deleted. A feature here has no end date: it lets something through, spends money, writes or
 *          closes by itself, and has not yet shown on live work that it does so rightly. Each entry says
 *          why it stays and what would open it to everyone.
 *
 *          Reach: only an app in ring 0 whose owner is a Mushi operator. Being on this list is the rule;
 *          there is no field to forget. The operator turns one off without a deploy (a release_flags row
 *          with stage off, Health > Safety stops). A row can never open one to everyone: that takes a
 *          reviewed PR that deletes the entry and the branch behind it.
 *
 *          Keep each entry in this exact shape: scripts/check-ring-flags.mjs reads this file as text.
 *          The texts are public: no app names, no counts, no security gaps.
 */

export interface OperatorFlag {
  /** Lower snake case; the release_flags row uses the same name. */
  name: string
  /** What the feature does, in plain words (shown in the console). */
  description: string
  /** Why it stays with operators. */
  why: string
  /** What has to be true before it goes to everyone. */
  opensWhen: string
}

export const OPERATOR_FLAGS: readonly OperatorFlag[] = [
  {
    name: 'pairwise_screen_hold',
    description: 'When a fix seems to make a screen worse, Mushi Mushi also compares the old and new screen side by side 3 times, swapping their order, before it says the fix is worse.',
    why: 'A comparison that disagrees turns a hold into "Not conclusive", and it has not yet done that on a real change.',
    opensWhen: 'It has compared real changes, and a person agreed each time it kept a hold or called one not conclusive.',
  },
  {
    name: 'override_carry_forward',
    description: "When a new commit on a pull request leaves every line Mushi check flagged exactly as it was, a person's override of the earlier commit carries to it, and the check says so.",
    why: 'It lets a commit through on an earlier override, and it has not yet done that on a real change.',
    opensWhen: 'It has carried real overrides, and a person agreed each time that nothing the check flagged had changed.',
  },
  {
    name: 'pr_check_api_contract',
    description: "When a pull request changes an API route or OpenAPI spec, Mushi Mushi's check reads your CI's spec check (mcp-ci spec-drift) for that exact commit and holds the pull request when it breaks the API. With no result for the commit it says Not checked, without stopping the merge.",
    why: 'No real change that breaks an API has gone through it yet.',
    opensWhen: "It is connected in Mushi Mushi's own CI, and it held a change made up to break the API.",
  },
  {
    name: 'bug_guard_registry',
    description: "When a fix ships, the tests Mushi verify saw fail without it and pass with it become that bug's guards, and Fixes shows how many fixed bugs a test guards.",
    why: 'It records which tests guard a fixed bug, and few fixes have come with a test that proves it so far.',
    opensWhen: 'The guards it recorded on real fixes are right, and enough fixes come with one to be worth showing.',
  },
  {
    name: 'pr_check_bug_guards',
    description: "Mushi Mushi's check holds a pull request an agent or Mushi Mushi opened when it deletes, skips or weakens a test that guards a fixed bug. On a person's pull request it is a note that names the guard and the bug it protects.",
    why: 'It holds pull requests, and it has held none yet, so how often it is wrong is not measured.',
    opensWhen: 'It has held at least 10 real pull requests, and people overrode fewer than 1 in 10.',
  },
  {
    name: 'fix_guard_gate',
    description: 'The quality gate shows whether a fix comes with a test proven to fail without it. It holds the fix only when the app chose "Require a guard"; by default it is shown, never a stop.',
    why: 'It can hold a fix when an app requires a guard, and it has held none yet.',
    opensWhen: 'Its answer was right on real fixes that came with a guard and on real fixes that came without one.',
  },
  {
    name: 'guard_recurrence_link',
    description: "When a fixed bug comes back by the same Sentry issue or CloudWatch alarm, Mushi Mushi marks its guard test as too lax and records the recurrence on the fix; the same error in a new report is shown as a possible regression, never reopened. A merge or release never marks a security or AI scan finding fixed while the scan still finds it: it reads Merged, not live yet.",
    why: 'It marks reports and tests by itself when a fixed bug comes back, and that has not happened yet.',
    opensWhen: 'It has linked real recurrences, and a person agreed with each link.',
  },
  {
    name: 'verdict_auto_close',
    description: "When the coding agent finds nothing in the code to change, the bug closes with the agent's notes kept, instead of waiting in Needs you. Reopen it to send it again.",
    why: 'It closes bugs by itself, and it has closed some that were still there.',
    opensWhen: 'Since it asks for evidence, no bug it closed had to be reopened for 30 days.',
  },
  {
    name: 'outside_fix_pr_adopt',
    description: 'A same-repo pull request with "Mushi report: <id>" for an open report with no fix running becomes its fix.',
    why: "It makes a person's own pull request a fix, which Mushi Mushi's automation then acts on.",
    opensWhen: 'It has adopted real pull requests, and nobody had to undo one.',
  },
  {
    name: 'scan_closes_advisory',
    description: 'When the dependency scan reads every lockfile and finds each package of a known-hole report upgraded past the hole, Mushi Mushi closes the report and says which version it found. A report reopens when the hole comes back.',
    why: 'It closes reports about known holes by itself.',
    opensWhen: 'It also counts a copy as fixed when its version is outside the affected range, and its closes were checked against the lockfiles.',
  },
  {
    name: 'screens_explore',
    description: "Screen scores can explore your app on your own computer as one of your test people: it signs in with a test account, opens every page it can reach and the tabs, dialogs, menus and sections each page opens, and shows which of your app's routes it reached, which need a sign-in or a role, and which were not found.",
    why: 'It signs in and clicks through a live app by itself, and a click can reach a page that writes.',
    opensWhen: 'It has explored real apps without changing anything in them, and a person can name the pages it must leave alone.',
  },
  {
    name: 'fix_role_router',
    description: "For each Cursor fix, Mushi Mushi picks the model that plans, the one that writes and the one that reviews by what has shipped and by what each account's credit is worth before it resets. A read-only agent plans first, and the pull request is reviewed on Cursor credit; the paid AI review answers if that fails.",
    why: "It starts extra agents, a plan and a review for each fix, on the app's Cursor accounts.",
    opensWhen: 'Its choices shipped at least as many fixes for the same credit as the plain setting did.',
  },
  {
    name: 'held_prs_do_not_count',
    description: "The limit on open fixes leaves out a fix that only waits for you to read it: its CI is green, and the AI review holds it or the quality gate wants a person. Fixes still being worked on count as before.",
    why: 'It lets more fixes start by themselves while others still wait for a person.',
    opensWhen: 'The number of fixes waiting for a person stayed level while it was on.',
  },
  {
    name: 'low_risk_holds_to_agent',
    description: "When the AI review holds a low-risk fix, a coding agent gets up to two tries to make the changes it asked for, instead of the fix waiting for you. If the review still holds it, Decide for me closes the pull request and puts the bug back in line. High-risk fixes always wait for you.",
    why: 'It starts agents the app pays for.',
    opensWhen: 'Most of the fixes it sent back then passed the review, at a cost worth it.',
  },
  {
    name: 'starting_point',
    description: "Home's first steps follow the starting point the person picked (web app, pull request checks, mobile, coding agent, own server, or just looking), Connect's steps come in that order, and the click-through tour is gone (ADR 0128).",
    why: 'It changes the first steps of every account, and not all six starting points have been walked end to end.',
    opensWhen: 'A person has walked all six, and Home shows no new errors with it on.',
  },
  {
    name: 'attention_budget',
    description: "Once you set how many minutes a week you can read fixes, Mushi Mushi starts on its own only as many fixes likely to need you as you can read in a week. While fixes already wait for you, half of that time is kept for them. The rest waits as \"Waiting for your time\". Your own Fix it, and fixes unlikely to need you, never wait. A checked high or critical security fix may start in a full week, two open at most.",
    why: 'The decision it follows (ADR 0142) is still a proposal.',
    opensWhen: 'A person has accepted ADR 0142.',
  },
  {
    name: 'ask_continues_pr',
    description: "Ask for changes adds to a fix's open pull request, on its own branch, instead of closing it and starting again. Starting over is a separate choice.",
    why: 'What people ask for is kept, and the Privacy policy does not say for how long yet.',
    opensWhen: 'The Privacy policy says how long it is kept.',
  },
  {
    name: 'ebt_v1',
    description: 'Each diagnosis also says how the experience broke for the person (for example "Nothing happened" or "Numbers don\'t agree"), and Signals such as rage clicks get one by a fixed rule (ADR 0131).',
    why: 'An app with its own Anthropic key would pay about $0.0034 more for each diagnosis, and the golden set has not run on the models that do the work live.',
    opensWhen: 'It costs at most $0.002 more per diagnosis on every supported route, and the golden set has run on the live models.',
  },
]
