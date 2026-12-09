<div align="center">

<img src="./apps/docs/public/icon-192.png" width="88" height="88" alt="Mushi Mushi icon: a ladybug under a magnifying glass">

# Mushi Mushi

**The bug button for apps built with AI.**

A user taps it; you get the cause in plain English with the file and line, and a fix prompt in your editor. Open source.

<img src="./docs/media/before-after.gif" alt="Without Mushi Mushi: a user says it is broken, you ask which page, days are lost, you guess at a fix, and they leave. With Mushi Mushi: they tap the button, a screenshot and logs come with their words, the cause is found at cart.tsx line 42, your AI fixes it, and you can tell them it is fixed." width="720" />

In your app's folder:

```bash
npx mushi-mushi
```

One command. It signs you in through your browser, installs the report button and shows the few lines to paste. Free for 3 apps and 300 diagnoses a month, no card.

**[Check your live app free](https://kensaur.us/mushi-mushi/docs/check?src=github-readme)** (no sign-up) · **[Add it to Lovable or Bolt with one prompt](https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt?src=github-readme)** · **[See a sample diagnosis](https://kensaur.us/mushi-mushi/docs/demo/diagnosis?src=github-readme)**

Made for the solo builder who ships with Cursor, Claude Code, Lovable or Bolt.<br/>
Sentry starts from the errors your code throws. Mushi Mushi starts from what a user saw, so it also catches the button that does nothing. You don't need Sentry or an AI key.

[![npm](https://img.shields.io/npm/v/mushi-mushi?label=mushi-mushi&color=cb3837)](https://www.npmjs.com/package/mushi-mushi)
[![Server licence: AGPL-3.0](https://img.shields.io/badge/server-AGPL--3.0-brightgreen.svg)](./packages/server/LICENSE)
[![npm provenance](https://img.shields.io/badge/npm-provenance-2ea44f?logo=npm)](./.github/SECURITY.md#verifying-a-mushi-mushi-tarball-before-installing)

</div>

## Before and after

| | Without Mushi Mushi | With Mushi Mushi |
| --- | --- | --- |
| **Someone hits a bug** | They write "it's broken" somewhere, or just leave | They tap the button and write one sentence. Mushi Mushi adds a screenshot, the page, and the console and network log |
| **You hear about it** | Days later, or never | Right away. Twenty reports of one bug are one row |
| **You find the cause** | Guess, add logs, ask them for steps | Read it in plain English, with the file and line. It is worked out from that evidence and your code, so it finds bugs that never throw an error |
| **You fix it** | Explain it to your AI editor again | Your editor reads the diagnosis and fixes it. Or an agent opens a draft pull request you review |
| **The person who reported it** | Never hears back | Can be told when it is fixed |

<sub>Connect your GitHub repository so the diagnosis can name your files. It is an AI's reading and can be wrong, so check the fix before you ship it.</sub>

## Which one are you?

- **You build with Cursor or Claude Code.** Run `npx mushi-mushi`, then [connect your editor](#connect-your-editor).
- **You build in Lovable, Bolt or Replit, with no terminal.** Paste one prompt: [Lovable or Bolt](https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt?src=github-readme), [Replit](https://kensaur.us/mushi-mushi/docs/quickstart/replit?src=github-readme).
- **You run several apps.** See [one list for all of them](https://kensaur.us/mushi-mushi/docs/admin/portfolio?src=github-readme). The free plan covers three.
- **You already have Sentry.** Keep it. [Its errors join the same list](https://kensaur.us/mushi-mushi/docs/plugins/sentry?src=github-readme).
- **Your data must stay with you.** [Run it on your own server](#run-it-yourself), free.
- **Your app is not JavaScript.** Use [React Native, Capacitor or the native previews](https://kensaur.us/mushi-mushi/docs/quickstart?src=github-readme), or [send reports over HTTP](https://kensaur.us/mushi-mushi/docs/quickstart/http-api?src=github-readme).

Small team or agency? Start at [who it's for](https://kensaur.us/mushi-mushi/docs/who-its-for?src=github-readme).

## Connect your editor

You sign in once in your browser. There is no key to paste.

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=mushi&config=eyJ1cmwiOiJodHRwczovL2tlbnNhdXIudXMvbXVzaGktbXVzaGkvaG9zdGVkLW1jcC8ifQ%3D%3D)
[![Add to VS Code](https://img.shields.io/badge/VS_Code-Add_Mushi_Mushi-0098FF?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%7B%22name%22%3A%22mushi%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fkensaur.us%2Fmushi-mushi%2Fhosted-mcp%2F%22%7D)

```bash
claude mcp add --transport http mushi https://kensaur.us/mushi-mushi/hosted-mcp/
```

Then ask it: *"Get the latest Mushi Mushi report and fix it."* Other editors: [Connect](https://kensaur.us/mushi-mushi/docs/connect?src=github-readme).

## Where it plugs in

<img src="./docs/media/plug-in.gif" width="720" alt="Reports come into Mushi Mushi from your users, and optionally from Sentry and Slack. Mushi Mushi keeps one list, each bug with its cause. The fix goes to your AI editor, then to a draft pull request on GitHub, then it is released and the user can be told.">

Nothing gets ripped out: Sentry, Linear, Jira, GitHub Issues and Slack stay.

## Built on the experience promise

*Never take the user's flow away from their intent; when it happens, make it visible and recoverable.* So each bug says how much evidence its diagnosis has and, as it rolls out, how your user's experience broke. A fix reads **Live** once it is in production and **Confirmed** only once something proves it works: the reporter, a check that passes again, or a signal that stopped. [After the fix: Live, then Confirmed](https://kensaur.us/mushi-mushi/docs/quickstart/live-to-confirmed?src=github-readme) · [The promise](https://kensaur.us/mushi-mushi/docs/concepts/experience-promise?src=github-readme) · [How it broke](https://kensaur.us/mushi-mushi/docs/concepts/how-it-broke?src=github-readme) · [Evidence, not confidence](https://kensaur.us/mushi-mushi/docs/concepts/evidence-not-confidence?src=github-readme)

## How it compares

<!-- comparison:start (generated: pnpm gen:readme-comparison) -->
|  | Mushi Mushi | Sentry | Jam | Marker.io, BugHerd, Userback |
| --- | --- | --- | --- | --- |
| **Who presses the button** | Your users, in your live app | Nobody has to: it catches the errors your code throws | A teammate or tester with the extension, or anyone you send a Recording Link | Mostly your client and your team, reviewing a site |
| **What you get** | The likely cause in plain English, and a fix prompt | Errors, performance traces and releases | A video with console and network logs | A comment pinned to the page, with a screenshot |
| **Help with the fix** | Your AI editor reads the diagnosis; an agent can draft the pull request | Seer, a paid add-on: $40 per active contributor a month | Your agent can read the recording's logs over MCP | Your agent can read the feedback over MCP (Userback: from its Team plan) |
| **Free plan** | 3 apps, 300 diagnoses a month, no card | 5k errors, one user | 30 Jams a month, 5 creator seats | Userback only: 2 sites, feedback viewable for 7 days |
| **Run it yourself** | Yes, free | Yes, without Seer | Not on its pricing page | Not on their pricing pages |

Pick another tool when it fits better: [Sentry](https://kensaur.us/mushi-mushi/docs/compare/sentry-vs-mushi?src=github-readme) if you want performance traces and release health, and you read stack traces. It also works alongside Mushi Mushi; [Jam](https://kensaur.us/mushi-mushi/docs/compare/jam-vs-mushi?src=github-readme) if your own testers record bugs on video; [Marker.io, BugHerd or Userback](https://kensaur.us/mushi-mushi/docs/compare/agency-feedback-tools?src=github-readme) if clients review a site you are building for them.

<sub>Facts checked 2026-10-29 (Marker.io, BugHerd and Userback: 2026-11-11) on each vendor's own pages. Every source is on the [comparison pages](https://kensaur.us/mushi-mushi/docs/compare?src=github-readme).</sub>
<!-- comparison:end -->

## What's next

- **Early access now:** bug guards, where a fixed bug keeps a test so it can't come back unnoticed. Also a trial of local AI models on one small job. [How to switch on early access](https://kensaur.us/mushi-mushi/docs/admin/safety-stops?src=github-readme#widget-on-your-sites-and-early-access).
- **Being built:** simpler console pages with one job each, lighter page loads, and a report button on every console page.
- **Planned:** a router that picks the AI model for each job, and a view of what each job costs.

What has shipped: [changelog](https://kensaur.us/mushi-mushi/docs/changelog?src=github-readme). Want something else? [Start a discussion](https://github.com/kensaurus/mushi-mushi/discussions).

## More

**Labs, off until you switch them on.** Mushi Mushi can also look for bugs nobody reported, check pull requests and scan for security holes. Some need your own key. [What else it does](https://kensaur.us/mushi-mushi/docs/what-it-does?src=github-readme) · [Every console page, in pictures](./docs/SCREENSHOTS.md#page-by-page) · [REST API](https://kensaur.us/mushi-mushi/docs/reference/rest-api?src=github-readme) · [All packages](https://kensaur.us/mushi-mushi/docs/sdks?src=github-readme)

<details>
<summary><b>Set it up by hand, or let your AI editor do it</b></summary>

Paste this into Cursor or Claude Code:

```text
Add Mushi Mushi to this app. In the project folder, first run
`npx mushi-mushi --dry-run` and tell me what it will change. Then run
`npx mushi-mushi --yes`. It prints a sign-in link: show it to me and wait while
I approve it in my browser. It sends a test report at the end. If it prints
code and names a file, add the code there. Then run `npx mushi-mushi doctor`
and tell me which file you changed and what doctor says.
```

Or by hand (`npm install mushi-mushi`; React Native: `npm install @mushi-mushi/react-native`):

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

Vue, Svelte, Angular, Node, mobile and plain JavaScript: [quickstarts](https://kensaur.us/mushi-mushi/docs/quickstart?src=github-readme). iOS, Android and Flutter SDKs are previews.

**Before you deploy:** the command writes two settings to `.env.local`, which never reaches your host. Add them where your site is built (Vercel, Netlify and so on) and redeploy, or the button won't appear on the live site.

</details>

### Run it yourself

Everything in Docker on one Linux or macOS server:

```bash
curl -fsSL https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/deploy/selfhost/install.sh -o install.sh
sh install.sh --email you@example.com
```

Every feature is on, with no plan limits. You bring your own AI key or model server. Your own Supabase project works too: [self-hosting guide](https://kensaur.us/mushi-mushi/docs/self-hosting?src=github-readme).

### Where it stops

| Area | Still partial |
| --- | --- |
| Track record | Mushi Mushi is young. Most of its use so far is on the maker's own apps, and people reported only a small share of the bugs there. [Live numbers](https://kensaur.us/mushi-mushi/docs/proof?src=github-readme) |
| Native SDKs | iOS, Android and Flutter are previews, not yet in the package stores |
| Region | Hosted data is in Tokyo only. Run it yourself for another region |
| Busy times | Scans and bulk re-runs can pause when the hosted database is under strain, and say so |

### Contributing and licence

Questions: [Discussions](https://github.com/kensaurus/mushi-mushi/discussions). Bugs: [Issues](https://github.com/kensaurus/mushi-mushi/issues). Security: [SECURITY.md](./.github/SECURITY.md). Code: [CONTRIBUTING.md](./.github/CONTRIBUTING.md) (`pnpm install && pnpm dev`, Node ≥ 22, pnpm ≥ 10).

SDKs, CLI, MCP server and plugins are [MIT](./LICENSE). The server and console are [AGPLv3](./packages/server/LICENSE): run and change them freely. If you offer a changed version as a service, publish your changes or get a [commercial license](./docs/legal/COMMERCIAL-LICENSE.md). [Enterprise features](./packages/server/ee/LICENSE) are paid for production use. The name and logo follow the [trademark policy](./docs/legal/TRADEMARK.md). [Why it is set up this way](./docs/adr/0036-licensing-posture.md) · [Vision](./docs/VISION.md)

<sub>Repo at a glance (run `pnpm docs-stats`): ~840K TS lines · ~3,600 source files · 45 workspace / 37 npm packages · 83 edge functions · 737 SQL migrations · 19 pipeline agents.</sub>

### More apps from the same maker

<!-- apps:start (generated from kensaur.us/apps.json: node scripts/gen-readme-apps.mjs) -->
| | |
| --- | --- |
| <img src="https://tsumagoi.kensaur.us/apple-touch-icon.png" width="20" height="20" alt="Tsumagoi Work&Camp icon"> **[Tsumagoi Work&Camp](https://tsumagoi.kensaur.us/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: A 24-hour mountain lounge, run by us | <img src="https://raw.githubusercontent.com/kensaurus/lazycow-studio/main/server/brand/icon-192.png" width="20" height="20" alt="Lazycow Studio icon"> **[Lazycow Studio](https://github.com/kensaurus/lazycow-studio?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: Turns your own footage into reels and books the posts; you only approve |
| <img src="https://solo-boss.kensaur.us/apple-touch-icon.png" width="20" height="20" alt="Solo Boss icon"> **[Solo Boss](https://solo-boss.kensaur.us/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: Bookkeeping through to tax filing, for one-person companies | <img src="https://kensaurus.github.io/skills/logo.png" width="20" height="20" alt="kenji skills icon"> **[kenji skills](https://github.com/kensaurus/skills?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: Step-by-step playbooks that keep AI coding assistants on track |
| <img src="https://kensaur.us/tsumagoi-plan/cabbage-icon.svg" width="20" height="20" alt="Ranch Plan icon"> **[Ranch Plan](https://kensaur.us/tsumagoi-plan/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: The business plan behind Tsumagoi Work&Camp | <img src="https://kensaur.us/daily-reports/favicon.svg" width="20" height="20" alt="Project Ledger icon"> **[Project Ledger](https://kensaur.us/daily-reports/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: A daily work log for a team’s projects |
| <img src="https://kensaur.us/skin-analysis/apple-touch-icon.png" width="20" height="20" alt="Skin Analysis icon"> **[Skin Analysis](https://kensaur.us/skin-analysis/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: Skin scores and care tips from one selfie | <img src="https://kensaur.us/project-flow/favicon.svg" width="20" height="20" alt="ProjectFlow icon"> **[ProjectFlow](https://kensaur.us/project-flow/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: Projects, estimates, invoices and delivery in one place |
| <img src="https://kensaur.us/glot-it/icon-512.png" width="20" height="20" alt="glot.it icon"> **[glot.it](https://kensaur.us/glot-it/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: A Thai learning app with an AI tutor | <img src="https://kensaur.us/cheezu/assets/apple-touch-icon.png" width="20" height="20" alt="Cheezu icon"> **[Cheezu](https://kensaur.us/cheezu/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: Every guest gets a disposable camera |
| <img src="https://kensaur.us/yen-yen/apple-icon.png" width="20" height="20" alt="yen-yen icon"> **[yen-yen](https://kensaur.us/yen-yen/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: A shared household money book, no bank login | <img src="https://kensaur.us/the-wanting-mind/pwa-512x512.png" width="20" height="20" alt="the wanting mind icon"> **[the wanting mind](https://kensaur.us/the-wanting-mind/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: A book about why we want, free to read online |
| <img src="https://talk.kensaur.us/pwa-192.png" width="20" height="20" alt="lets-talk icon"> **[lets-talk](https://talk.kensaur.us/?utm_source=mushi-mushi&utm_medium=referral&utm_campaign=kensaurus-family)**: Score a tense text before you send |  |
<!-- apps:end -->
