<div align="center">

# Mushi Mushi

**The bug button for apps built with AI.**

A user taps it; you get the cause in plain English with the file and line, and a fix prompt in your editor. Open source.

Add the button to your app. When someone taps it to report a bug, Mushi Mushi reads the screenshot, console and network log, finds the cause in your code, and writes a fix prompt that Cursor, Claude Code, Lovable or Bolt can apply.

**[Check your live app free →](https://kensaur.us/mushi-mushi/docs/check?src=github-readme)** No sign-up, nothing to install.

<a href="https://kensaur.us/mushi-mushi/docs/check?src=github-readme" title="Check your live app free">
  <img src="./docs/media/walkthroughs/free-check.gif" alt="The free check in 30 seconds: an address is typed into 'Check your live app free' on the Mushi Mushi home page, Check my app is pressed, and the report lists what to fix soon, why it matters, and a prompt to paste into Lovable, Bolt or an AI editor" width="640" />
</a>

**[Add it to Lovable or Bolt with one prompt →](https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt)** No terminal, about five minutes, free for three apps.

Or, in your app's folder:

```bash
npx mushi-mushi
```

<sub>Built for the solo builder who ships with Cursor, Claude Code, Lovable or Bolt.</sub>

[![npm](https://img.shields.io/npm/v/mushi-mushi?label=mushi-mushi&color=cb3837)](https://www.npmjs.com/package/mushi-mushi)
[![Server](https://img.shields.io/badge/server-AGPL--3.0-brightgreen.svg)](./packages/server/LICENSE)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/kensaurus/mushi-mushi/badge)](https://scorecard.dev/viewer/?uri=github.com/kensaurus/mushi-mushi)
[![npm provenance](https://img.shields.io/badge/npm-provenance-2ea44f?logo=npm)](./.github/SECURITY.md#verifying-a-mushi-mushi-tarball-before-installing)
[![skills.sh](https://skills.sh/b/kensaurus/mushi-mushi)](https://skills.sh/kensaurus/mushi-mushi)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Docs](https://kensaur.us/mushi-mushi/docs/) · [Sample diagnosis](https://kensaur.us/mushi-mushi/docs/demo/diagnosis) · [Why not Sentry?](#why-not-just-sentry) · [Self-host with Docker](#self-host) · [Vision](./docs/VISION.md)

<a href="https://kensaur.us/mushi-mushi/docs/demo/diagnosis?src=github-readme" title="See a sample diagnosis: no signup">
  <img alt="A Mushi Mushi diagnosis of the report 'Pay now does nothing on my phone': the cause in plain English, why it broke, the two lines of code at fault, the suggested fix and the steps to reproduce." src="./docs/screenshots/sample-diagnosis.png" width="100%" />
</a>

<sub>↑ What comes back when a user writes "Checkout button does nothing on my phone". Click for the whole sample, from their words to the fix prompt, without signing up.</sub>

</div>

## How it works

<a href="https://kensaur.us/mushi-mushi/docs/how-it-works" title="Watch the walkthroughs">
  <img alt="Walkthrough video: a real bug report in the Mushi Mushi console, its plain-English diagnosis, the fix prompt for your editor and the pull request that fixed it." src="./apps/docs/public/walkthroughs/bug-to-fix.jpg" width="100%" />
</a>

<sub>↑ Short videos that show every click: a user reporting a bug, the diagnosis, connecting your editor, and the fix shipping. [Watch them on How it works](https://kensaur.us/mushi-mushi/docs/how-it-works).</sub>

```mermaid
flowchart LR
    U["Your users<br/>tap the bug widget"] --> M
    S["Your monitoring<br/>Sentry, Crashlytics… (optional)"] -.-> M
    M["Mushi Mushi<br/>one queue · diagnosis · fix"] --> E["Your editor or agent<br/>Cursor, Claude Code (MCP)"]
    E --> P["Draft PR<br/>you review it"]
    P --> R["Release<br/>report closes, user is told"]
```

1. **Capture.** A user taps the widget. Mushi Mushi records a screenshot, the route, their note, and the last console and network events.
2. **Diagnose.** Mushi Mushi writes the root cause in plain English with a fix prompt. Twenty reports of the same broken button become one row.
3. **Fix.** Your editor reads the diagnosis over MCP and makes the fix with its own model. If you prefer, an agent opens a **draft** PR that you review like any other. Each app chooses who writes its fixes: Mushi Mushi's fixer (on hosted Mushi Mushi it needs no key of your own), Cursor (your Cursor key) or GitHub's coding agent; or run fixes on your own computer with the Mushi Mushi worker. With your own Anthropic or OpenAI key, a second AI (Claude Opus, or GPT on an OpenAI key) reviews each agent PR first. Mushi Mushi will not merge a PR it says to hold unless you override it in the console and give a reason.

It catches the bugs that never throw an error: the pay button hidden under the keyboard, the Save button tapped twice because nothing happened, the dashboard that takes 12 seconds.

**Beyond bugs.** The same queue improves the rest of the app:

- **Journeys.** The Journey optimizer maps how people move from page to page, from real visits, and flags dead ends, loops, pages people leave from, and orphan or duplicate pages. Each finding has a plain suggestion and a prompt your coding agent can run. The map from visits needs no key; the crawl of your live site needs a Firecrawl key. A first-time user test shows where a new user gets stuck (it runs on your own coding agent).
- **Code.** Known security holes in your dependencies (once GitHub is connected), code audits run by your own agent, and clean-up of the branches and PRs Mushi Mushi made. Every change is a pull request you review.

## Page by page

Ten pages of the console, recorded on the maker's own apps (glot.it, tsumagoi, Cheezu, yen-yen and more). Real data, nothing staged; other people's emails and keys are masked. Each page has a longer write-up in the [console guide](https://kensaur.us/mushi-mushi/docs/admin).

### Find out what broke

**Home: the coffee-length check**  
*Open it when* you just woke up and want to know whether your app survived the night.  
Is the site up, what broke, which pull requests wait for you and what ships next, on one screen per app.

<img src="./docs/media/tour/dashboard.gif" alt="Home for one app: site status, what needs you, the release train, pages with bugs and who can reach the repo" width="800" />

**Bugs: every report, already sorted**  
*Open it when* a user wrote “it's broken” and you need to know how bad, how many and where.  
Reports from your users, Sentry and your own checks land in one list. “Fix first” ranks open bugs by severity and by how many people they reached.

<img src="./docs/media/tour/reports.gif" alt="The Bugs list across all apps: severity tiles with week sparklines, Fix first, and reports from users and Sentry with their status" width="800" />

**Bug detail: the cause in plain English**  
*Open it when* you don't fully understand the code your AI wrote, and now you need to.  
Each report gets a diagnosis: what the person saw, why it broke, the file at fault, and a fix prompt to paste into Claude Code, Cursor or any MCP client.

<img src="./docs/media/tour/report-detail.gif" alt="One bug report: its plain-English classification, the fix prompt for your coding agent, and the evidence behind it" width="800" />

**Apps: every app on one table**  
*Open it when* you run several apps and want the worst one first.  
One row per app, one column per signal (open bugs, risks, SDK, release age, CI failures, last check-in), darker where it is worse. Problems open in several apps become one "Fix once" item.

<img src="./docs/media/tour/portfolio.gif" alt="Apps: alert cards for the apps that need you, the apps-by-signal heat table, and Fix once items shared across apps" width="800" />

### Get it fixed

**Fixes: what your agent tried**  
*Open it when* you sent a few bugs to an agent and want to know which fixes are safe to merge.  
Every attempt with its pull request, review verdict and CI. A train of counts shows where fixes are, ready ones sit at the top, and the ones that stopped say why.

<img src="./docs/media/tour/fixes.gif" alt="Fixes: ready, stopped and fixed counts, the release train, pull requests ready to merge with their review and CI state, then every attempt with its outcome" width="800" />

**Pipeline: where fixes get stuck**  
*Open it when* bugs go in, but nothing seems to come out the other end.  
Every stage from report to deploy, with the bottleneck in red, a bar of how long stuck work has waited, and the one action for each stuck group (re-run CI, re-run the review, close the PR) right beside it.

<img src="./docs/media/tour/pipeline.gif" alt="Pipeline: stage cards from reported to deployed with the bottleneck marked, age bars for stuck work, then the stuck groups with one action button each" width="800" />

**CI runners: why the merge is still waiting**  
*Open it when* a fix is done but its tests haven't run, or your Actions bill jumped.  
Which jobs wait for which machine and for how long, what every machine is running, and how long each job usually takes. On a big screen it uses the whole width.

<img src="./docs/media/tour/ci.gif" alt="CI runners: alert cards for what needs a look, the machines running now, the week as a heatmap, and every check with its result" width="800" />

### Keep it from coming back

**Lessons: never the same bug a fourth time**  
*Open it when* you have fixed the same kind of bug twice and you're tired of it.  
Bugs that keep coming back become rules, and your editor reads them over MCP before it writes the next fix.

<img src="./docs/media/tour/lessons.gif" alt="Lessons: rules learned from repeated bugs, each with how often it was seen and where it came from" width="800" />

**Checks: is my app OK?**  
*Open it when* you want one answer before you ship.  
Every automatic check in one grid (the full-stack audit, scheduled browser tests, triage grading and more), failing ones first.

<img src="./docs/media/tour/checks.gif" alt="Checks: alert cards for failing checks, then every automatic check for one app in a grid with its state" width="800" />

**Connect: Mushi Mushi inside your editor**  
*Open it when* you'd rather ask your editor than open another dashboard.  
Pick your AI client and run one command; your editor can then ask what broke and pull the fix context. The SDK, GitHub and upgrade PRs live here too.

<img src="./docs/media/tour/connect.gif" alt="Connect: pick an AI client, the one-command MCP setup, GitHub, SDK keys and the install snippet" width="800" />

## Quick start

```bash
npx mushi-mushi
```

<img src="./docs/media/walkthroughs/install-wizard.gif" alt="Setup in a terminal: npx mushi-mushi --dry-run finds React and lists what a real run does (install one package, write two settings to .env.local, send a test report) without changing anything; then the report button appears in the corner of a demo shop and opens its feedback form" width="800" />

Run it in your app's folder. What happens next:

1. **You sign in through your browser.** Your free project and key are made for you. There is nothing to copy.
2. **It installs Mushi Mushi and shows you a few lines of code.** Add them to your app (or ask your AI editor to). They show a small report button.
3. **Your users tap the button when something is wrong** and write one sentence. Mushi Mushi adds a screenshot and what the app was doing.
4. **You get the cause in plain English, and a fix your AI editor can apply.**

Prefer to have your AI editor run it? Paste this into Cursor or Claude Code:

```text
Add Mushi Mushi to this app. In the project folder, first run
`npx mushi-mushi --dry-run` and tell me what it will change. Then run
`npx mushi-mushi --yes`. It prints a sign-in link: show it to me and wait while
I approve it in my browser. It sends a test report at the end. If it prints
code and names a file, add the code there. Then run `npx mushi-mushi doctor`
and tell me which file you changed and what doctor says.
```

Starting from nothing? `npx mushi-mushi --template vue my-app` (or `svelte`, `node`) makes a starter app with Mushi Mushi already in it. Want your linter to catch the buttons that do nothing and the fake data AI tools leave behind? Add [`mushi-mushi/eslint`](https://kensaur.us/mushi-mushi/docs/sdks/eslint-plugin) to `eslint.config.js`.

Then connect your editor so it can read diagnoses. You sign in once in your browser; there is no key to paste.

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=mushi&config=eyJ1cmwiOiJodHRwczovL2tlbnNhdXIudXMvbXVzaGktbXVzaGkvaG9zdGVkLW1jcC8ifQ%3D%3D)
[![Add to VS Code](https://img.shields.io/badge/VS_Code-Add_Mushi_Mushi-0098FF?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%7B%22name%22%3A%22mushi%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fkensaur.us%2Fmushi-mushi%2Fhosted-mcp%2F%22%7D)

```bash
claude mcp add --transport http mushi https://kensaur.us/mushi-mushi/hosted-mcp/
```

Other editors: the [Connect page](https://kensaur.us/mushi-mushi/docs/connect), or `npx mushi-mushi setup --ide cursor` (or `--ide claude`). Ask it: *"Get the latest Mushi Mushi report and fix it."*

No SDK for your stack? [File a report with one curl](https://kensaur.us/mushi-mushi/docs/quickstart/http-api) ([OpenAPI spec](https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api/openapi.json)). Every route an API key can call, generated from the code: [REST API reference](https://kensaur.us/mushi-mushi/docs/reference/rest-api). Every MCP tool with its parameters: [MCP tools reference](https://kensaur.us/mushi-mushi/docs/sdks/mcp-tools).

Building in Lovable, Bolt or Replit, with no terminal? Paste one script tag through your prompt instead: [Mushi Mushi in Lovable or Bolt](https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt), [in Replit](https://kensaur.us/mushi-mushi/docs/quickstart/replit).

The SDK needs two env vars (`VITE_MUSHI_PROJECT_ID` / `VITE_MUSHI_API_KEY`, or `NEXT_PUBLIC_MUSHI_*`; see [`examples/sdk.env.example`](./examples/sdk.env.example)). No Sentry, no LLM key, no monitoring stack.

**Before you deploy.** The wizard writes those two variables to `.env.local`, which never reaches your host. Add them where your site is built (Vercel: Project → Settings → Environment Variables, Production; Netlify: Project configuration → Environment variables), then redeploy. Without them the report button does not appear on the live site.

**Want a real diagnosis of your own code right away?** A test report is one made-up sentence, so its diagnosis is thin. Bring in a bug you already know about: `npx mushi-mushi sentry import` (your newest unresolved Sentry issues, once Sentry is connected under Integrations in the console) or `npx mushi-mushi reports file --title "…" --description "…"`. Connect your GitHub repository so the diagnosis can name your files.

The hosted free plan covers three apps and 300 diagnoses a month, with no card and no AI key of your own ([pricing](https://kensaur.us/mushi-mushi/docs/pricing)). Or you can [self-host](#self-host).

<details>
<summary><b>Let your AI editor do the setup</b></summary>

Paste this into Cursor or Claude Code:

> Install the Mushi Mushi skills from github.com/kensaurus/mushi-mushi (`npx skills add kensaurus/mushi-mushi`), then run the mushi-setup skill to wire the Mushi Mushi SDK and MCP server into this app and send a test report to verify the connection.

The skills also add `/mushi-triage` (evidence, diagnosis, then fix here or dispatch), `/mushi-debug` (a pass/fail health check, then why ingest or MCP fails), `/mushi-test` (generated tests and an end-to-end smoke test), `/mushi-sdk-upgrade` and `/mushi-check-live-app` (a free check of a live site). `/mushi-mushi` routes to the right one.

</details>

<details>
<summary><b>Add it by hand</b> (React shown; Vue, Svelte, Angular, React Native, vanilla JS, native)</summary>

```bash
npm install mushi-mushi        # React Native: npm install @mushi-mushi/react-native
```

```tsx
import { MushiProvider } from 'mushi-mushi/react';

export function App() {
  return (
    <MushiProvider config={{ projectId: 'proj_xxx', apiKey: 'mushi_xxx' }}>
      <YourApp />
    </MushiProvider>
  );
}
```

```ts
import { MushiPlugin } from 'mushi-mushi/vue';             // Vue 3 / Nuxt: app.use(MushiPlugin, { projectId, apiKey })
import { initMushi } from 'mushi-mushi/svelte';            // Svelte / SvelteKit: initMushi({ projectId, apiKey })
import { provideMushi } from 'mushi-mushi/angular';        // Angular 17+: providers: [provideMushi({ projectId, apiKey })]
import { MushiProvider } from '@mushi-mushi/react-native';  // React Native: its own package (native code)
import { Mushi } from 'mushi-mushi';                       // any framework: Mushi.init({ projectId, apiKey })
```

Native SDKs (iOS, Android, Flutter) are a preview and install from this repository: see [`packages/ios`](./packages/ios), [`packages/android`](./packages/android/README.md#install) and [`packages/flutter`](./packages/flutter/README.md#install). A runnable demo lives in [`examples/react-demo`](./examples/react-demo).

</details>

Already on `@mushi-mushi/react`, `@mushi-mushi/web` or another `@mushi-mushi/*` SDK? It keeps working and keeps getting updates. `mushi-mushi` ships the same code; switch when you like by changing the import path.

## Who it's for

- **You build apps with AI, mostly on your own.** You use Lovable, Bolt, Cursor or Claude Code, your app has real users, and you didn't write most of the code by hand. When someone says "it's broken", Mushi Mushi tells you the likely cause in plain English and gives your editor a fix prompt.
- **You're a developer and you own your code.** You read the diffs and may already run Sentry. User reports and Sentry errors land in one list with duplicates merged, and an agent's fix gets a second AI review before it can merge.
- **You run a team.** Reports arrive from the app, Sentry, store reviews and Slack, and nobody sees all of them. Here they share one list, each with a diagnosis, and they can go on to Linear, Jira or GitHub Issues.

The pains each group has, and where each should start: [who it's for](https://kensaur.us/mushi-mushi/docs/who-its-for).

## What's inside

| Package | For | What it does |
| --- | --- | --- |
| [`mushi-mushi`](https://www.npmjs.com/package/mushi-mushi) | Your app | The one package: the setup wizard (`npx mushi-mushi`), starter apps (`--template`), the bug widget for any site, and lint rules for what AI tools leave behind (`mushi-mushi/eslint`) |
| `mushi-mushi/react`, `/vue`, `/svelte`, `/angular` | Your app | The same widget wired into your framework |
| `mushi-mushi/node` | Your server | Reports backend errors into the same queue |
| [`@mushi-mushi/react-native`](./packages/react-native), [`@mushi-mushi/capacitor`](./packages/capacitor) | Your mobile app | The widget for native and hybrid apps (they ship native code, so they stay separate installs) |
| [`@mushi-mushi/mcp`](./packages/mcp) | Your editor | Gives Cursor and Claude Code the diagnosis and fix tools |
| [`@mushi-mushi/cli`](./packages/cli) | Your terminal | Setup, reports, fixes and health checks |
| [`@mushi-mushi/ux`](./packages/ux) | Your app's screens | Runs your coding agent over every screen and keeps only measured improvements |
| [`packages/server`](./packages/server) | Backend | Supabase edge functions + Postgres. Hosted for you, or self-host |

Full list and maturity: [SDK reference](https://kensaur.us/mushi-mushi/docs/sdks). Architecture: [how the pipeline fits together](https://kensaur.us/mushi-mushi/docs/concepts/architecture).

## What else it does

Most bugs never get reported. People just leave. So beyond the reports people send, Mushi Mushi can look for bugs itself and check the fixes. Each of these is off until you switch it on, and several need your own key.

| Feature | What it does | Needs |
| --- | --- | --- |
| [First-time user test](https://kensaur.us/mushi-mushi/docs/what-it-does#first-user-test) | An AI that has never seen your app tries one goal, such as signing up, and files the places it got stuck, with screenshots | The Mushi Mushi worker on a computer of yours, or one run of `mushi ux fresh-eyes` |
| [A second AI reviews every fix](https://kensaur.us/mushi-mushi/docs/what-it-does#ai-review) | Reads each agent PR next to the original report and says merge, fix first or hold, with its reasons | Your GitHub repo and your own Anthropic or OpenAI key |
| [Live-site watch](https://kensaur.us/mushi-mushi/docs/what-it-does#site-watch) | Checks your live pages every hour. A broken page is filed only after a second check confirms it | Your own Firecrawl key |
| [Weekly site audit](https://kensaur.us/mushi-mushi/docs/what-it-does#site-audit) | Reads every page once a week and files dead links, missing titles, text in the wrong language and images without a text description | Your own Firecrawl key |
| [Known security holes](https://kensaur.us/mushi-mushi/docs/what-it-does#vulnerabilities) | Checks your lockfiles daily against the public vulnerability database and says which package to update | Your GitHub repo |
| [CI bill and runners](https://kensaur.us/mushi-mushi/docs/what-it-does#ci-cost) | Shows which workflows cost the most and where minutes are wasted, and tells a code failure from a broken CI machine (`mushi runner status`) | Your GitHub repo. Reading the bill needs a token that can see billing |
| [Playbooks in rounds](https://kensaur.us/mushi-mushi/docs/what-it-does#skill-runs) | Runs a playbook such as "make it accessible" on part of your app, one fix PR per round, five rounds at most | Your own Cursor key, or the Mushi Mushi worker |
| [Store reviews](https://kensaur.us/mushi-mushi/docs/what-it-does#store-reviews) | Turns low-star App Store and Google Play reviews into bug reports | Your store accounts connected |
| [Phone reports](https://kensaur.us/mushi-mushi/docs/what-it-does#voice) | Say or type a bug into Telegram, Slack or an iPhone shortcut | One of those connected from the console |
| [Mushi check on every pull request](https://kensaur.us/mushi-mushi/docs/admin/fixes#mushi-check-on-every-pull-request) | A GitHub check named Mushi check on every pull request of your repo, not only Mushi Mushi's fixes. It compares the screens before and after, and checks design rules, destructive actions and CI changes; apps with early access also get migration, test and API-contract checks. It runs on Mushi Mushi's side, so it uses no Actions minutes | Your GitHub repo connected with the Mushi Mushi GitHub App; a worker that serves your app for the screen comparison |
| [Security check for Supabase apps](https://kensaur.us/mushi-mushi/docs/admin/security) | Tests what your app's public key can read on your own Supabase project, opens a migration PR to close it, and tests again to prove it closed | Your Supabase project connected with your own access token |
| [AI and agents scan](https://kensaur.us/mushi-mushi/docs/admin/security#ai-and-agents) | Reads your repo for risky agent setups, MCP servers and model calls; `mushi security scan` runs the same rules on your computer | Your GitHub repo, or the CLI |
| [Endpoint probes](https://kensaur.us/mushi-mushi/docs/admin/security#endpoint-probes) | Sends test prompts to your app's AI endpoint, such as hidden instructions, and shows which ones it followed | Proof that you own the host, and your consent in the console |
| [Screens](https://kensaur.us/mushi-mushi/docs/admin/screens) | Every screen of your app in one place, scored, so you can see what looks wrong and whether last week's fixes helped | Your site's address and a Firecrawl key, a capture workflow or the worker for signed-in pages, or a folder of screenshots |

A "fix first" review can go back to the agent with its findings, at most twice per PR. That is off by default and uses your organization's Cursor key ([agent PR review](https://kensaur.us/mushi-mushi/docs/concepts/agent-pr-review), [CI runners](https://kensaur.us/mushi-mushi/docs/operating/ci-runners)). Every feature, with what it solves: [what else it does](https://kensaur.us/mushi-mushi/docs/what-it-does).

## Why not just Sentry?

> **Sentry is built around what the code threw, with a User Feedback widget and
> replay alongside. Mushi Mushi starts from what the user reported, ingests Sentry's
> errors too, explains each one in plain English, and hands your agent a fix
> prompt to start from. One queue, with or without Sentry.**

| | Mushi Mushi | Sentry |
| --- | --- | --- |
| Catches | Thrown errors **and** silent UX bugs (dead clicks, slow screens, broken layouts) | Thrown errors, performance traces |
| You get | A plain-English root cause and a fix prompt, in your editor | A stack trace and breadcrumbs, in a dashboard |
| Auto-fix | Optional: an agent opens a draft PR, with the built-in fixer, your Cursor key, or the worker on your computer | Seer add-on (paid) |
| Setup | One command that signs you in through the browser; the sample diagnosis needs no account | SDK + DSN + dashboard |

**It works with what you already run.** Point a Sentry alert webhook at `/v1/webhooks/sentry?projectId=<id>` and errors land in the same queue. Once you add a Sentry auth token under Integrations → Sentry, merging a Mushi Mushi fix resolves the Sentry issue, and the reverse. Both work on every plan. Adapters also bring in Datadog, Bugsnag, Rollbar, Crashlytics and others. Plugins keep Linear, Jira, GitHub Issues, Slack, Discord, Teams and PagerDuty in sync. Nothing gets ripped out. Details: [Sentry vs Mushi Mushi](https://kensaur.us/mushi-mushi/docs/compare/sentry-vs-mushi).

## Self-host

Everything in Docker on one Linux or macOS server, no Supabase account:

```bash
curl -fsSL https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/deploy/selfhost/install.sh -o install.sh
sh install.sh --email you@example.com
```

Or on your own Supabase project (the free tier works):

```bash
git clone https://github.com/kensaurus/mushi-mushi.git && cd mushi-mushi
npx mushi-mushi@latest selfhost up --project-ref <your-supabase-ref>
```

The Docker installer runs Supabase's self-host kit plus Mushi's published images (amd64 and arm64), generates every secret, closes sign-up and keeps every port on `127.0.0.1`. `sh mushi.sh https your.domain` adds HTTPS; `backup`, `restore` and `update` are one command each; your own model server (Ollama, vLLM) works too.

Guides: [Self-hosting quickstart](https://kensaur.us/mushi-mushi/docs/self-hosting), [Docker (one command)](https://kensaur.us/mushi-mushi/docs/self-hosting/docker-compose) and [every environment variable](https://kensaur.us/mushi-mushi/docs/self-hosting/environment). Self-host turns every feature on, with no plan limits. Self-hosting is bring-your-own-key: you pay your LLM vendor at list price. The hosted service needs no key; it bills per diagnosis with a spend cap ([pricing](https://kensaur.us/mushi-mushi/docs/pricing)). Teams wiring Mushi Mushi into an existing stack (SSO, retention, region routing, Kubernetes) start at [`docs/operators/`](./docs/operators/). Only the public `api` function should face the internet: see [internal caller authentication](./packages/server/README.md#internal-caller-authentication-sec-1).

## Where it stops

| Area | Still partial |
| --- | --- |
| Track record | Mushi Mushi is young. Most of its use so far is on the maker's own apps. There, people reported only a small share of the bugs. The rest came from checks, Sentry errors and bugs the maker filed. The [live numbers](https://kensaur.us/mushi-mushi/docs/proof) count the two separately |
| Native SDKs | iOS, Android and Flutter are previews, not yet on CocoaPods, Maven Central or pub.dev |
| Fine-tuning | OpenAI and Bedrock work. Anthropic fine-tuning is not self-service, so its adapter links to the access form |
| Knowledge graph | SQL adjacency everywhere. Apache AGE only where the extension is installed (not managed Supabase) |
| Inventory and QA gates | Behind the `inventory_v2` plan flag; reachable from Checks |
| Multi-region | Hosted data is in one region, Tokyo; there is no region choice. Self-host for another region. Active/active write replication is not automated |
| Heavy work under load | When the hosted database is under strain, the operator can turn on a load freeze: scans, indexing retries and bulk re-runs pause and say so until it lifts ([safety stops](https://kensaur.us/mushi-mushi/docs/admin/safety-stops#load-freeze)) |

<sub>Repo at a glance (run `pnpm docs-stats`): ~810K TS lines · ~3,500 source files · 45 workspace / 37 npm packages · 83 edge functions · 707 SQL migrations · 19 pipeline agents. Full tour: [`docs/SCREENSHOTS.md`](./docs/SCREENSHOTS.md).</sub>

## Community and contributing

Questions and show-and-tell: [GitHub Discussions](https://github.com/kensaurus/mushi-mushi/discussions). Bugs: [Issues](https://github.com/kensaurus/mushi-mushi/issues) (first reply within 24 hours on weekdays). Security: [`.github/SECURITY.md`](./.github/SECURITY.md). Anything else private: kensaurus@gmail.com.

```bash
git clone https://github.com/kensaurus/mushi-mushi.git && cd mushi-mushi
pnpm install && pnpm dev   # Node ≥ 22, pnpm ≥ 10
```

See [`.github/CONTRIBUTING.md`](./.github/CONTRIBUTING.md) and [`docs/stats.md`](./docs/stats.md).

## License

Open core. Each package directory's own `LICENSE` governs that package; the [root `LICENSE`](./LICENSE) states the split.

| Part | License | In short |
| --- | --- | --- |
| SDKs, CLI, MCP, plugins, adapters | [MIT](./LICENSE) | Use anywhere, including closed-source products |
| Server (`server`, `agents`, `verify`) and console (`apps/admin`) | [AGPLv3](./packages/server/LICENSE) | Self-host and modify freely. Offer a modified server or console as a service: publish your changes or get a [commercial license](./docs/legal/COMMERCIAL-LICENSE.md) |
| Enterprise features (`packages/server/ee/`) | [EE license](./packages/server/ee/LICENSE) | SSO, audit ingest, retention, region pinning. Paid for production use |
| Name, logo, icons, mascot | [Trademark policy](./docs/legal/TRADEMARK.md) | All rights reserved. Link to Mushi Mushi with the unmodified logo; forks must rename |

Self-hosting is free and complete: the repo has every feature and working default prompts. Mushi Mushi Cloud runs the same code and keeps its own tuning data (prompt wording, evaluation sets and scoring weights tuned on live traffic) as configuration. Contributions come in under a [CLA](./docs/legal/CLA.md). Why it is set up this way: [ADR 0036](./docs/adr/0036-licensing-posture.md). Third-party notices: [NOTICE](./docs/legal/NOTICE).

## More apps from the same maker

| | App | What it is |
|---|---|---|
| <img src="https://kensaur.us/glot-it/icon-512.png" width="28" height="28" alt=""> | [glot.it](https://kensaur.us/glot-it/?utm_source=github&utm_medium=readme) | Learn Thai — bite-size lessons, smart flashcards, and an AI tutor |
| <img src="https://kensaur.us/yen-yen/icon.svg" width="28" height="28" alt=""> | [yen-yen](https://kensaur.us/yen-yen/?utm_source=github&utm_medium=readme) | Where did the money go? Now you'll know. A kakeibo for households |
| <img src="https://kensaur.us/the-wanting-mind/pwa-512x512.png" width="28" height="28" alt=""> | [the wanting mind](https://kensaur.us/the-wanting-mind/?utm_source=github&utm_medium=readme) | How the Battle Between Extraction and Generation Is Reshaping Our World — a 147,000-word interactive webbook with 268 concepts, 242 citations, and original illustrations |
| <img src="https://kensaur.us/cheezu/assets/apple-touch-icon.png" width="28" height="28" alt=""> | [Cheezu – Disposable Camera](https://kensaur.us/cheezu/?utm_source=github&utm_medium=readme) | Every guest gets a disposable camera; the photos develop together into one shared album |
| <img src="https://talk.kensaur.us/pwa-192.png" width="28" height="28" alt=""> | [lets-talk](https://talk.kensaur.us/?utm_source=github&utm_medium=readme) | Practice hard conversations before you have them |
| <img src="https://solo-boss.kensaur.us/apple-touch-icon.png" width="28" height="28" alt=""> | [一人社長 Solo Boss](https://solo-boss.kensaur.us/?utm_source=github&utm_medium=readme) | Bookkeeping and tax-filing co-pilot for one-person companies in Japan — [Free tools](https://solo-boss.kensaur.us/tools?utm_source=github&utm_medium=readme&utm_campaign=kensaurus-family) |
| <img src="https://tsumagoi.kensaur.us/apple-touch-icon.png" width="28" height="28" alt=""> | [Tsumagoi Work&Camp](https://tsumagoi.kensaur.us/?utm_source=github&utm_medium=readme) | A 24-hour mountain lounge at 1,444 m; guests sleep in their own car or tent — [Book a stay](https://tsumagoi.kensaur.us/reserve?utm_source=github&utm_medium=readme&utm_campaign=kensaurus-family) · [Instagram](https://www.instagram.com/tsumagoicamp/) · [Facebook](https://www.facebook.com/profile.php?id=61592113053042) · [Maps](https://maps.app.goo.gl/JCNnTfsdQVHCS1FA7) |
| <img src="https://github.com/kensaurus.png" width="28" height="28" alt=""> | [kenji skills](https://github.com/kensaurus/skills) | Agent skills and slash commands for Claude Code, Cursor, Codex, and Gemini — [Getting started](https://github.com/kensaurus/skills/blob/main/docs/GETTING-STARTED.md) |
| <img src="https://raw.githubusercontent.com/kensaurus/lazycow-studio/main/server/brand/icon-192.png" width="28" height="28" alt=""> | [Lazycow Studio](https://github.com/kensaurus/lazycow-studio) | Turns your own footage into reels and books the posts; you only approve. Open source — [npm `lazycow`](https://www.npmjs.com/package/lazycow) · [Connect your AI agent (MCP)](https://github.com/kensaurus/lazycow-studio/blob/main/docs/mcp.md) |
| <img src="https://kensaur.us/favicon.svg" width="28" height="28" alt=""> | [kensaur.us](https://kensaur.us/?utm_source=github&utm_medium=readme&utm_campaign=kensaurus-family) | All apps from the same maker |

The list comes from https://kensaur.us/apps.json (kensaurus/kensaur.us `src/data/family.json`).

---

<div align="center">
<sub>If Mushi Mushi helped, <a href="https://github.com/kensaurus/mushi-mushi/stargazers">star the repo</a> so the next vibe coder finds it. <a href="https://github.com/kensaurus/mushi-mushi/issues/new/choose">Open an issue</a> · <a href="https://bsky.app/profile/kensaur.us">Follow on Bluesky</a></sub>
</div>
