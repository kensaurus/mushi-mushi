# 0128. First steps follow the starting point you pick

Status: Accepted (2026-12-07, lead, owner-delegated). The owner asked for use-case-led onboarding: "check and confirm
with the user their use case and scenario, then guide them step by step on how to use the
console for their use case and scenario." The lead assigned it for r12. Amends
[0069](0069-builder-console-is-the-fix-loop.md) and
[0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md) §10.
Date: 2026-12-07

## Context

- Every account gets the same web-SDK-first path. `sdk_installed` and `first_report_received`
  are required for everyone, the first-run wizard holds until a report arrives, and Connect
  always runs report button → editor → GitHub. A developer who only wants pull request checks,
  an MCP user or a self-hoster never gets a path that fits.
- Nothing asks why the developer came. The only sign-up question is "How did you hear about us?"
  (`signup_source`).
- The database already records a first win for most of these jobs: `pr_checks`,
  `mcp_tool_invocations`, `project_api_key_origins.origin_kind = 'native'`, `work_hosts`,
  `byok_keys`, and the A1–A3 steps (`_shared/activation-steps.ts`). No onboarding surface reads
  the first four.
- Guidance overlaps. Home has the setup banner, `FirstReportHero`, First steps and
  `HowThisWorks`. A four-stop coach-mark tour (`FirstRunTour`) still ships, which 0069 rejects.
- Sources (2026-12-06), detailed in the research note:
  - PostHog asks which product to set up first and measures activation per product.
  - Sentry's new project starts with "Choose your platform".
  - Stripe's Get started routes by job.
  - Clerk detects the framework instead of asking.
  - NN/g prefers contextual help to tours, and at most two disclosure levels.
  - WAI-ARIA APG gives the radio group's keyboard rules.

## Decision

1. **One question, once.** "What do you want Mushi to do first?" is step 0 of the first-run
   wizard, above "Name your app". It has six answers:
   - `web`: turn my users' bug reports into fixes;
   - `pr_check`: check my pull requests before merge;
   - `mobile`: Expo, React Native, Capacitor;
   - `agent`: let my coding agent read my bugs (MCP);
   - `self_host`: run it on my own server or my own models;
   - `explore`: just looking.

   It renders as a native `fieldset` of radios plus Continue: 7 controls, under 60 words.
   - Arrow keys change the choice; nothing advances until Continue or Enter.
   - It is prefilled from `signup_source` (`claude_code` / `cursor_directory` → agent,
     `lovable_bolt` → web) and from a claimed site check (→ web). The prefill never auto-picks.
   - Platform is not a second question: the SDK tabs and `origin_kind` detect it.
2. **It is stored per person, in auth user metadata,** as
   `mushi_goal = { id, at, from: 'first_run' | 'home' | 'settings', v: 1 }`. It is written with
   `supabase.auth.updateUser`, as `mushi_labs` is.
   - No migration and no write route.
   - User metadata is client-writable, so `mushi_goal` is a preference only. The server validates
     it before use, and it is never read for access, roles, plan or billing decisions.
   - The server does not trust the token's copy, because claims lag until the next refresh. The
     client sends `?goal=<id>` on the Home read; the server validates it against `GOAL_IDS`, and
     an unknown or missing goal reads as `web`.
3. **The answer changes only the steps around the pages, never the pages** (amends 0069). It
   changes:
   - the First steps rows and their one button;
   - step 2 of the first-run wizard (`pr_check`: the GitHub card; `self_host`: the
     self-hosting doc and Settings › Backend);
   - when the wizard lets go (`pr_check`: once GitHub is connected);
   - the order of Connect's three steps (`agent`: editor first; `pr_check`: GitHub first);
   - the default install tab (`mobile`, when nothing is detected);
   - one link to the goal's guide in the docs, under its steps;
   - the empty-state sentence on Bugs, Pull requests and Editor agents.

   The sidebar, More pages, ⌘K, and every page and URL stay the same for every answer. An answer
   that hides or reorders pages would be the mode 0069 rejected.
4. **Steps are read from rows Mushi already keeps,** at most five per goal. They are computed on
   the server by one pure module, `_shared/goal-steps.ts`, returned on the existing
   `/v1/admin/projects/:id/home` read, with no new poll. Each step names the control it opens and
   lands on that control's anchor.

   | Goal | Steps (done when) |
   |---|---|
   | web | report button (`sdk_installed`) · own bug diagnosed (A1) · GitHub (`github_connected`) · a user's report (A2) · first merged fix (A3) |
   | pr_check | GitHub · Mushi check on (`pr_check_mode <> 'off'`) · first posted check (`pr_checks` done with a `check_run_id`) · *optional:* screens in the check · *optional:* Block |
   | mobile | SDK · A1 from a dev build · a report from a phone (`origin_kind = 'native'`) · A2 · A3 |
   | agent | editor connected (first `mcp_tool_invocations` ok) · report button · A1 · the agent pulls fix context (`get_fix_context` / `get_report_detail` ok) · A3 |
   | self_host | model key or local URL (`byok_keys`) · a worker on your machine (`work_hosts` heartbeat) · A1 · A3; "Run your own server" is a docs link, never a row |
   | explore | today's A1–A3 rows and the labelled sample |

   - Optional rows and link-only items never count toward "next" or "done". So a step that hosted
     Mushi cannot see never pins the card.
   - Nothing is faked: a native origin cannot tell a dev build from a store build, and the row
     says no more than that.
5. **One "do this next" on Home.** The goal's rows replace the First steps rows; they are never a
   second card. For `pr_check` and `self_host`, an open `sdk_installed` or
   `first_report_received` no longer claims Home: the setup checklist stays one click away, and
   the sidebar "Set up · x/y" hides once the goal's first step is done.
   - *Changed 2026-12-24, decided by the lead agent under delegation: `agent` is exempt too, until
     its editor is connected. The walk of all six goals showed why: someone who had picked "let my
     coding agent read my bugs" opened Home and was asked for the report button, and "Connect your
     editor", the first step of the goal they chose, was not on the page. Once the editor is
     connected, the report button is that goal's next step and holds Home again, and "Set up"
     stays in the sidebar throughout.*
6. **It can be changed later,** with the same radios, in three places: the First steps header
   ("Change"), Settings › Display ("Starting point") and ⌘K. A change resets nothing, because the
   rows are recomputed from live data.
7. **The coach-mark tour is retired.** `FirstRunTour` and its launchers go: the Set up footer,
   the Layout mount and the first diagnosis. The goal's rows and "How this page works" replace
   them. (DC2 already removed the company setup-funnel panel from Set up.)
8. **Activation (amends 0075 §10).**
   - A1–A3 and the headline, median minutes from sign-up to A1 with a target under 10, stay the
     account measure, unchanged.
   - Each goal adds a secondary first win: web A1, mobile the first `native` origin, pr_check
     the first posted check, agent the first ok tool call, self_host the first worker heartbeat.
   - The sign-up→A1 median gains a breakdown by `mushi_goal` on the operator Growth page.
   - A new event, `starting_point_chosen {goal, from, suggested}`, measures pick rate, the
     "Just looking" share and the change rate. A change rate above 25% within 7 days means the
     answers are worded wrong.
9. **Rollout (0122).**
   - *2026-12-24: `starting_point` stays with the operators (`operator-flags.ts`) until the first two
     conditions below are met. The third can only be measured once every new account sees the question,
     so the change rate is measured after it goes to everyone. Untested: nobody has used it. No date
     is promised.*
   - The flag is `starting_point`, stage `ring0`. For existing accounts, everything above
     applies only to ring-0 apps: the rows, the Home order, Connect's order, the empty states and
     the tour's removal. Every other app keeps today's A1–A3 rows and the tour.
   - A new account has no app, so it has no ring. It sees the question only once the flag
     reaches `everyone`. Before that, operator accounts see it so the first run can be walked. On a
     dev build only, `?starting-point=preview` lets a fresh test account walk it for one session;
     production builds ignore it.
   - The flag's removeBy is ≤ 30 days.
   - **Promotion from ring0 to everyone** (lead, 2026-12-07) needs all three:
     1. An operator walks all six goals end to end, with screenshots. The walk uses a local build
        and a fresh test account, never production during the load freeze.
     2. 72 hours at ring0 with no new errors on `/home` and no failed metadata writes.
     3. The `starting_point_chosen` change rate has been measured.

     Promotion then goes one stage at a time.

## Rejected

- **A second question (role, team size).** Each question costs an answer, and the role guide
  already covers team roles. Platform is detected.
- **Detection only, no question.** Mushi can detect the platform but not the job. An empty
  account has nothing to detect.
- **Hiding or reordering sidebar pages by goal.** It brings back the mode 0069 rejected.
- **Storing the goal per project, or in a new table.** The goal is the person's intent, and the
  per-app facts are detected. A migration and a write route are not needed while the load
  freeze holds.
- **Asking on the sign-up form.** OAuth sign-ups skip that form. The console first run sees
  everyone.
- **Keeping the tour beside the steps.** Two guides for one first run; 0069 already rejects a
  tour.
- **Redefining A1–A3 per goal.** The headline must stay comparable across months. The goal wins
  are secondary.

## Consequences

- One pure step module and its loader in `_shared` (api-ext's budget is checked before merge;
  if it is short, the read moves to api-more as `GET /v1/admin/projects/:id/first-steps`).
- Copy for each goal lives in one table (`apps/admin/src/lib/firstStepsCopy.ts`) and goes
  through `check-page-copy` and the ADR 0084 measure.
- The fresh-account walk targets stay 0069's, and the question adds its own: 7 controls, under 60
  words, answered in under 15 seconds by each of the five watched strangers (0075's gate).
