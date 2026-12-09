# Screenshots — full admin tour

The README stays short; the pictures live here. First the ten pages people open most, then every
console page.

## Page by page

Ten pages of the console, recorded on the maker's own apps (glot.it, tsumagoi, Cheezu, yen-yen and more). Real data, nothing staged; other people's emails and keys are masked. Each page has a longer write-up in the [console guide](https://kensaur.us/mushi-mushi/docs/admin).

### Find out what broke

**Home: the coffee-length check**  
*Open it when* you just woke up and want to know whether your app survived the night.  
Is the site up, what broke, which pull requests wait for you and what ships next, on one screen per app.

<img src="./media/tour/dashboard.gif" alt="Home for one app: site status, what needs you, the release train, pages with bugs and who can reach the repo" width="800" />

**Bugs: every report, already sorted**  
*Open it when* a user wrote “it's broken” and you need to know how bad, how many and where.  
Reports from your users, Sentry and your own checks land in one list. “Fix first” ranks open bugs by how the experience broke (numbers that don’t agree first, then lost or doubled money or data) and then by how many people they reached, with severity beside each.

<img src="./media/tour/reports.gif" alt="The Bugs list across all apps: severity tiles with week sparklines, Fix first, and reports from users and Sentry with their status" width="800" />

**Bug detail: the cause in plain English**  
*Open it when* you don't fully understand the code your AI wrote, and now you need to.  
Each report gets a diagnosis: what the person saw, why it broke, the file at fault, and a fix prompt to paste into Claude Code, Cursor or any MCP client.

<img src="./media/tour/report-detail.gif" alt="One bug report: its plain-English classification, the fix prompt for your coding agent, and the evidence behind it" width="800" />

**Apps: every app on one table**  
*Open it when* you run several apps and want the worst one first.  
One row per app, one column per signal (open bugs, risks, SDK, release age, CI failures, last check-in), darker where it is worse. Problems open in several apps become one "Fix once" item.

<img src="./media/tour/portfolio.gif" alt="Apps: alert cards for the apps that need you, the apps-by-signal heat table, and Fix once items shared across apps" width="800" />

### Get it fixed

**Fixes: what your agent tried**  
*Open it when* you sent a few bugs to an agent and want to know which fixes are safe to merge.  
Every attempt with its pull request, review verdict and CI. A train of counts shows where fixes are, ready ones sit at the top, and the ones that stopped say why.

<img src="./media/tour/fixes.gif" alt="Fixes: ready, stopped and fixed counts, the release train, pull requests ready to merge with their review and CI state, then every attempt with its outcome" width="800" />

**Pipeline: where fixes get stuck**  
*Open it when* bugs go in, but nothing seems to come out the other end.  
Every stage from report to deploy, with the bottleneck in red, a bar of how long stuck work has waited, and the one action for each stuck group (re-run CI, re-run the review, close the PR) right beside it.

<img src="./media/tour/pipeline.gif" alt="Pipeline: stage cards from reported to deployed with the bottleneck marked, age bars for stuck work, then the stuck groups with one action button each" width="800" />

**CI runners: why the merge is still waiting**  
*Open it when* a fix is done but its tests haven't run, or your Actions bill jumped.  
Which jobs wait for which machine and for how long, what every machine is running, and how long each job usually takes. On a big screen it uses the whole width.

<img src="./media/tour/ci.gif" alt="CI runners: alert cards for what needs a look, the machines running now, the week as a heatmap, and every check with its result" width="800" />

### Keep it from coming back

**Lessons: never the same bug a fourth time**  
*Open it when* you have fixed the same kind of bug twice and you're tired of it.  
Bugs that keep coming back become rules, and your editor reads them over MCP before it writes the next fix.

<img src="./media/tour/lessons.gif" alt="Lessons: rules learned from repeated bugs, each with how often it was seen and where it came from" width="800" />

**Checks: is my app OK?**  
*Open it when* you want one answer before you ship.  
Every automatic check in one grid (the full-stack audit, scheduled browser tests, triage grading and more), failing ones first.

<img src="./media/tour/checks.gif" alt="Checks: alert cards for failing checks, then every automatic check for one app in a grid with its state" width="800" />

**Connect: Mushi Mushi inside your editor**  
*Open it when* you'd rather ask your editor than open another dashboard.  
Pick your AI client and run one command; your editor can then ask what broke and pull the fix context. The SDK, GitHub and upgrade PRs live here too.

<img src="./media/tour/connect.gif" alt="Connect: pick an AI client, the one-command MCP setup, GitHub, SDK keys and the install snippet" width="800" />

## Every page

Click any image to open the same page in the live admin demo.

<div align="center">

<a href="https://mushi.kensaur.us/" title="Open the live admin demo — animated guided tour">
  <img src="./screenshots/tour-console-v2.gif" alt="Animated guided tour through the logged-in admin console — dashboard, reports, fixes, and Connect hub." width="100%" />
</a>

<sub>↑ animated 4-stop tour · free signup · dashboard → reports → fixes → Connect</sub>

<a href="https://kensaur.us/glot-it" title="glot.it dogfood — Mushi SDK in production">
  <img src="./screenshots/glotit-report-flow.gif" alt="glot.it live app — Mushi web SDK feedback flow (dogfood project)" width="100%" />
</a>

<sub>↑ SDK on <a href="https://kensaur.us/glot-it">glot.it</a> · reports land in the admin console above</sub>

<a href="https://mushi.kensaur.us/" title="Open the live admin demo">
  <img src="./screenshots/report-detail-dark.png" alt="A real classified user-felt bug inside Mushi Mushi — 4-stamp PDCA receipt strip, live Branch & PR timeline, Langfuse trace deeplink." width="100%" />
</a>

<sub>↑ a real bug, end-to-end · the admin is dark-only by design</sub>

</div>

## Tour

A walk through the rooms inside. Click any panel to land on it in the live demo.

<table width="100%">
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/"><img src="./screenshots/quickstart-dark.png" alt="Home — nine-page sidebar (Home, Bugs, Fixes, Apps, Connect, Integrations, Checks, Team, Settings) and the one next step." /></a>
    <p align="center"><b>One sidebar</b> · <sub>Nine pages for every account; extra pages are Labs you switch on in Settings. Screenshot predates the 2026-10-20 navigation change.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/"><img src="./screenshots/first-run-tour-dark.png" alt="First-run interactive tour — spotlight cutout around the Plan tile, dark backdrop, coach-mark panel with Next button." /></a>
    <p align="center"><b>First-run tour</b> · <sub>5-stop spotlight tour, no <code>react-joyride</code> dep so it inherits dark theme tokens. Stops that need real data silently skip until the first report lands.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/onboarding"><img src="./screenshots/onboarding-dark.png" alt="Plug-n-play onboarding wizard with PDCA storyboard." /></a>
    <p align="center"><b>Plug-n-play onboarding</b> · <sub>opens with a Plan→Do→Check→Act storyboard so you see the loop before the checklist. Required steps drive the green progress bar; optional steps stay tagged.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/judge"><img src="./screenshots/judge-runresult-dark.png" alt="Judge scores page right after clicking 'Run judge now' — sticky ResultChip beside the button reads 'Dispatched 3 projects'." /></a>
    <p align="center"><b>Sticky run receipts</b> · <sub>every Run / Generate / Dispatch button leaves a persistent <code>ResultChip</code> next to it, so you never have to wonder "did it actually work?" after the toast fades.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/"><img src="./screenshots/dashboard-dark.png" alt="Advanced-mode dashboard with PDCA cockpit — 24-page sidebar grouped by Plan / Do / Check / Act, Next-Best-Action strip, four PDCA tiles on a React Flow canvas with the Do node marked CURRENT FOCUS." /></a>
    <p align="center"><b>Dashboard (Advanced)</b> · <sub>one living number per stage, bottleneck ring, Next-Best-Action strip, 14d severity-stacked histogram, LLM tokens & calls sparklines.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/reports"><img src="./screenshots/reports-dark.png" alt="Triage queue — 4 px severity stripe per row, 14d KPI strip, filter row, 60 real reports with status pills, severity pills, and 'Dispatch fix →' primary action per row." /></a>
    <p align="center"><b>Reports</b> · <sub>triage queue with 4 px severity stripe, 14d severity KPIs with sparklines, blast-radius dedup, Save view preset, single primary action per row.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/fixes"><img src="./screenshots/fixes-dark.png" alt="Auto-fix pipeline — KPI cards with sparklines, '9 PRs are ready for review' banner, per-attempt PDCA cards." /></a>
    <p align="center"><b>Fixes</b> · <sub>per-attempt PDCA cards, 30d KPI sparklines, Langfuse trace per run, real PR links, retry-failed CTA.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/judge"><img src="./screenshots/judge-dark.png" alt="Judge scores with Decide/Act/Verify hero, 12-week score trend with per-dimension lines, score distribution histogram, prompt leaderboard." /></a>
    <p align="center"><b>Judge</b> · <sub>Decide/Act/Verify hero over the charts. Live KPIs, 12w score trend, distribution histogram, prompt leaderboard, one-click re-run.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/repo"><img src="./screenshots/repo-dark.png" alt="Repo graph page — KPI row, filter tabs, per-branch cards, live REPO ACTIVITY stream on the right." /></a>
    <p align="center"><b>Repo</b> · <sub>one branch per auto-fix attempt, grouped by CI status. Live event stream via Supabase Realtime on <code>fix_events</code>.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/intelligence"><img src="./screenshots/intelligence-dark.png" alt="Bug intelligence page with Decide/Act/Verify hero, weekly digest card, recent generation jobs table." /></a>
    <p align="center"><b>Intelligence</b> · <sub>the 3-tile hero pattern in action — Decide surfaces the one-liner that matters, Act collapses to "All clear" when there's nothing to do, Verify deeplinks to the evidence.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/health"><img src="./screenshots/health-dark.png" alt="LLM health with Decide/Act/Verify hero, 24h KPI row, per-function and per-model breakdown, provider probes." /></a>
    <p align="center"><b>Health</b> · <sub>real <code>cost_usd</code> per call, per-function / per-model breakdown, p50/p95 latency, fallback rate, cron triggers, Langfuse deeplinks.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/prompt-lab"><img src="./screenshots/prompt-lab-dark.png" alt="Prompt Lab — KPIs, Stage 1 fast-filter and Stage 2 classify version tables, two pending fine-tuning jobs." /></a>
    <p align="center"><b>Prompt Lab</b> · <sub>A/B traffic split between active and candidate prompts per stage, eval dataset preview, synthetic report generator, fine-tuning jobs queue.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/graph"><img src="./screenshots/graph-dark.png" alt="Knowledge graph — Bug graph view with PLAN/DO/CHECK/ACT pills along the top, quick-view filters (All / Regressions / Fragile components / Fix coverage), 12 node types and 19 edge types listed below the search, and Graph / Surface / Table tabs in the upper-right." /></a>
    <p align="center"><b>Knowledge graph (v2)</b> · <sub>component / page / release adjacency weighted by bug incidence. <b>Graph</b> tab is the React Flow canvas; <b>Surface</b> overlays the positive inventory; <b>Table</b> is for grepping. Apache AGE backed when installed, falls back to plain SQL adjacency otherwise.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/graph"><img src="./screenshots/graph-surface-dark.png" alt="Graph in Surface mode — same canvas but the orange Surface pill is selected and the subtitle reads SURFACE - INVENTORY OVERLAY · 83/119 nodes · 110/114 edges. The node-type legend now includes Page (inventory), Element, Action, User story, App." /></a>
    <p align="center"><b>Graph · Surface mode (v2)</b> · <sub>flips the same canvas to overlay <code>inventory.yaml</code> on the live knowledge graph. Pages, Elements, Actions, and User stories from the inventory render alongside the bug-incidence weights — the dead corners (unwired actions, regressed elements) light up against the working ones.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/inventory"><img src="./screenshots/inventory-dark.png" alt="User stories · Inventory — the new v2 positive-side surface. Truth-layer hero across the top with three cards (Decide: stories/elements/actions tied to gates, Act: 25 actions still unknown or unwired, Verify: latest ingest snapshot). Below: per-story cards each with verified / regressed counts, action rows, and Run gates / Run crawler buttons." /></a>
    <p align="center"><b>User stories · Inventory (v2)</b> · <sub>the headline new surface. Every user-facing action grouped under its story, with verified / unwired / regressed counts and one-click <code>Run gates</code> / <code>Run crawler</code> from the row. Ships with a YAML drop-zone, an SDK-driven Discovery feed, and an LLM proposer that writes the first <code>inventory.yaml</code> for you.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/compliance"><img src="./screenshots/compliance-dark.png" alt="Compliance dashboard — Latest control evidence table with PASS / WARN pills, Data residency table." /></a>
    <p align="center"><b>Compliance</b> · <sub>SOC 2 control evidence pack with PASS / WARN pills and inline JSON, region pinning per project, print-styled Export PDF, DSAR workflow tracking.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/marketplace"><img src="./screenshots/marketplace-dark.png" alt="Plugin marketplace — Available plugins, Installed section, Recent deliveries." /></a>
    <p align="center"><b>Marketplace</b> · <sub>toggleable extension layer for the loop. Each plugin declares the events it subscribes to and ships with HMAC-signed webhooks.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/inbox"><img src="./screenshots/inbox-dark.png" alt="Action inbox grouped by PDCA stage — KPI strip, sections per stage with one CTA per group." /></a>
    <p align="center"><b>Action inbox</b> · <sub>open actions across the PDCA loop, grouped by stage with one CTA per group. Empty groups skip — the page only renders what's actually waiting on you.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/anti-gaming"><img src="./screenshots/anti-gaming-dark.png" alt="Anti-gaming dashboard — Decide/Act/Verify hero, KPI strip, Flagged devices table." /></a>
    <p align="center"><b>Anti-gaming</b> · <sub>per-device fingerprint tracker that throttles bad-faith reporters and surfaces multi-account abuse. Every enforcement action lands in the audit trail.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/queue"><img src="./screenshots/queue-dark.png" alt="Processing queue (DLQ) — Decide/Act/Verify hero, KPI cards, 14d daily throughput histogram, per-stage backlog bar." /></a>
    <p align="center"><b>Processing queue (DLQ)</b> · <sub><code>worker_jobs</code> viewer with 14d throughput histogram, per-stage backlog bar, and per-job <code>Retry</code> action.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/query"><img src="./screenshots/query-dark.png" alt="Ask Your Data — natural-language SQL, quick-prompt chips, SQL HINTS panel, Saved queries + History sidebar." /></a>
    <p align="center"><b>Ask Your Data</b> · <sub>ad-hoc natural-language SQL over the bug data — read-only Postgres, pre-canned chip prompts, Saved queries + History sidebar.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/research"><img src="./screenshots/research-dark.png" alt="Research notes page — long-form notes from QA and product research, search section with chip topics." /></a>
    <p align="center"><b>Research</b> · <sub>pin QA + product findings here so the next loop iteration starts smarter.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/connect"><img src="./screenshots/connect-dark.png" alt="Connect & Update — GitHub status, SDK install card with framework tabs and live banner preview, MCP Add to Cursor, CLI copy, Create Upgrade PR." /></a>
    <p align="center"><b>Connect & Update</b> · <sub>June 2026 hub — GitHub link, SDK snippet, MCP deeplinks, CLI install, and semver-only upgrade PRs via <code>sdk-upgrade-worker</code></sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/skills"><img src="./screenshots/skills-dark.png" alt="Skill Pipelines — 85-skill catalog from kenji skills, workflow bundles, pipeline runs tab." /></a>
    <p align="center"><b>Skill Pipelines</b> · <sub>skills.sh-compatible catalog synced daily; attach a skill chain to a report and stream step status over Realtime — handoff or Cursor Cloud mode</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/mcp"><img src="./screenshots/mcp-dark.png" alt="MCP — Model Context Protocol page with Add to Cursor deeplink, feature-group selector, and 158-tool catalog synced from packages/mcp/src/catalog.ts." /></a>
    <p align="center"><b>MCP — Model Context Protocol</b> · <sub>lean default (<code>triage,fixes,inventory,setup,docs</code>), one-click Cursor deeplink, hosted Streamable HTTP at <code>/functions/v1/mcp</code>, catalog parity guarded by <code>pnpm check:catalog-sync</code>. The same install block also lives on <a href="https://mushi.kensaur.us/connect">Connect & Update</a>.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/integrations"><img src="./screenshots/integrations-dark.png" alt="Integrations page — Sentry / Langfuse / GitHub health-checked probes, Codebase indexing card, ROUTING DESTINATIONS." /></a>
    <p align="center"><b>Integrations</b> · <sub><code>Sentry / Langfuse / GitHub</code> health-checked probes with last-probe latency + HTTP code + sparkline, codebase indexing status, routing-destination CRUD.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/notifications"><img src="./screenshots/notifications-dark.png" alt="Reporter Notifications page — outbound messages sent to bug reporters, table with timestamp, type, and per-row actions." /></a>
    <p align="center"><b>Reporter notifications</b> · <sub>outbound messages sent to the people who reported each bug. <code>Show payload</code> reveals the exact JSON the SDK delivered.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/settings"><img src="./screenshots/settings-dark.png" alt="Settings page — 5-tab nav, NOTIFICATIONS card, SENTRY INTEGRATION card, LLM PIPELINE card, DEDUPLICATION card." /></a>
    <p align="center"><b>Workspace settings</b> · <sub>5 tabs covering Slack webhook, Sentry DSN, Stage-2 model picker, Stage-1 confidence threshold, dedup similarity threshold.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/sso"><img src="./screenshots/sso-dark.png" alt="SSO Configuration page — SAML 2.0 + OIDC form, ADD IDENTITY PROVIDER card." /></a>
    <p align="center"><b>SSO config</b> · <sub>SAML 2.0 + OIDC form, calls the Supabase Auth Admin API on submit, surfaces the resulting ACS URL + Entity ID for IdP setup. JIT provisioning on first login is the default.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/audit"><img src="./screenshots/audit-dark.png" alt="Audit Log page — Decide/Act/Verify hero, filter row, table with Time / Action / Actor / Resource columns." /></a>
    <p align="center"><b>Audit log</b> · <sub>append-only history of every mutation, filterable by actor / action / resource / time. <code>Export CSV</code> for the next SOC 2 review.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/storage"><img src="./screenshots/storage-dark.png" alt="Storage page — Decide/Act/Verify hero, PER-PROJECT USAGE table, per-project bucket form." /></a>
    <p align="center"><b>BYO storage</b> · <sub>per-project bucket form (Supabase / S3 / R2), region pinning, presigned-URL TTL editor, vault-ref'd access keys (never plaintext).</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/projects"><img src="./screenshots/projects-dark.png" alt="Projects page — 3 per-project cards with Active pill, slug, last report timestamp, key/report/member counts." /></a>
    <p align="center"><b>Multi-project workspace</b> · <sub>per-project cards with active-key count, reports count, member count, plus inline CTAs to mint a fresh key, send a test report, or open project-scoped Integrations / Settings.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/billing"><img src="./screenshots/billing-dark.png" alt="Billing page — Plans at a glance card with 4-column comparison table." /></a>
    <p align="center"><b>Billing</b> · <sub>plan comparison (Hobby Free / Starter $19 / Pro $99 / Enterprise), per-plan reports/month + overage cents/report + retention days + admin seats, Stripe-metered LLM $ per day, in-app support form.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/rewards"><img src="./screenshots/rewards-dark.png" alt="Rewards program — point rules, tier ladder with host_credit_payload grants, and contributor leaderboard." /></a>
    <p align="center"><b>Rewards</b> · <sub>automatic <code>report.submitted</code> / <code>report.triaged</code> point awards, one-click preset install, vault-backed reward webhooks, and <code>@mushi-mushi/node</code> HMAC receiver for host-side tier grants.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/"><img src="./screenshots/report-detail-dark.png" alt="Report detail — DiagnosisFixHero, PDCA receipt strip, Branch and PR timeline." /></a>
    <p align="center"><b>Report detail</b> · <sub><code>DiagnosisFixHero</code> at the fold — plain-English root cause, confidence chip, paste-ready Cursor fix prompt, plus 4-stamp PDCA receipt and live Branch &amp; PR timeline.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/qa-coverage"><img src="./screenshots/qa-coverage-dark.png" alt="QA Coverage — scheduled user-story tests with Firecrawl / Browserbase / local Playwright providers." /></a>
    <p align="center"><b>QA Coverage Suite</b> · <sub>NL prompts or Playwright scripts on cron — Firecrawl Actions default, Browserbase BYOK, local CLI — pass/fail history and Slack failure threading.</sub></p>
  </td>
</tr>
<tr>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/explore"><img src="./screenshots/explore-dark.png" alt="Codebase Atlas (/explore) — Graph view with nodes coloured by architectural layer, directed import arrows, layer legend." /></a>
    <p align="center"><b>Codebase Atlas — Graph</b> · <sub>every indexed source file as a node, coloured by layer (UI / Library / Backend / Tests / Config). Directed import arrows show module dependencies. Semantic search tab ranks pgvector chunks by similarity.</sub></p>
  </td>
  <td width="50%" valign="top">
    <a href="https://mushi.kensaur.us/skills"><img src="./screenshots/skills-dark.png" alt="Skill Pipelines — skills.sh catalog synced daily, attach skill chains to reports, handoff or Cursor Cloud mode." /></a>
    <p align="center"><b>Skill Pipelines</b> · <sub>skills.sh-compatible catalog synced daily; attach a skill chain to a report and stream step status over Realtime — handoff or Cursor Cloud mode.</sub></p>
  </td>
</tr>
</table>
