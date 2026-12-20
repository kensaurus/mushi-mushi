<img src="https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/apps/docs/public/icon-192.png" width="88" height="88" alt="Mushi Mushi icon: a ladybug under a magnifying glass">

# Mushi Mushi

**The bug button for apps built with AI.**

A user taps it; you get the cause in plain English with the file and line, and a fix prompt in your editor. Open source.

<img src="https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/docs/media/before-after.gif" alt="Without Mushi Mushi: a user says it is broken, you ask which page, days are lost, you guess at a fix, and they leave. With Mushi Mushi: they tap the button, a screenshot and logs come with their words, the cause is found at cart.tsx line 42, your AI fixes it, and you can tell them it is fixed." width="720" />

In your app's folder:

```bash
npx mushi-mushi
```

One command. It signs you in through your browser, installs the report button and shows the few lines to paste. Free for 3 apps and 300 diagnoses a month, no card.

**[Check your live app free](https://kensaur.us/mushi-mushi/docs/check?src=npm-readme)** (no sign-up) · **[Add it to Lovable or Bolt with one prompt](https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt?src=npm-readme)** · **[See a sample diagnosis](https://kensaur.us/mushi-mushi/docs/demo/diagnosis?src=npm-readme)**

Made for the solo builder who ships with Cursor, Claude Code, Lovable or Bolt. Sentry starts from the errors your code throws, and can take user feedback too. Mushi Mushi starts from what a user saw, even if nothing crashed. You don't need Sentry or an AI key.

[![npm](https://img.shields.io/npm/v/mushi-mushi?color=cb3837&label=mushi-mushi)](https://www.npmjs.com/package/mushi-mushi)
[![Licence](https://img.shields.io/npm/l/mushi-mushi?color=blue)](https://github.com/kensaurus/mushi-mushi/blob/master/LICENSE)
[![Provenance](https://img.shields.io/badge/npm-provenance-2ea44f?logo=npm)](https://docs.npmjs.com/generating-provenance-statements)

## Before and after

| | Without Mushi Mushi | With Mushi Mushi |
| --- | --- | --- |
| **Someone hits a bug** | They write "it's broken" somewhere, or just leave | They tap the button and write one sentence. Mushi Mushi adds a screenshot, the page, and the console and network log |
| **You hear about it** | Days later, or never | Right away. Twenty reports of one bug are one row |
| **You find the cause** | Guess, add logs, ask them for steps | Read it in plain English, with the file and line. It is worked out from that evidence and your code, so it finds bugs that never throw an error |
| **You fix it** | Explain it to your AI editor again | Your editor reads the diagnosis and fixes it. Or an agent opens a draft pull request you review |
| **The person who reported it** | Never hears back | Can be told when it is fixed |

Connect your GitHub repository so the diagnosis can name your files. It is an AI's reading and can be wrong, so check the fix before you ship it.

## Which one are you?

- **You build with Cursor or Claude Code.** Run `npx mushi-mushi`, then `npx mushi-mushi setup --ide cursor` (or `claude`). Ask your editor: *"Get the latest Mushi Mushi report and fix it."*
- **You build in Lovable, Bolt or Replit, with no terminal.** Paste one prompt: [Lovable or Bolt](https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt?src=npm-readme), [Replit](https://kensaur.us/mushi-mushi/docs/quickstart/replit?src=npm-readme).
- **You run several apps.** See [one list for all of them](https://kensaur.us/mushi-mushi/docs/admin/portfolio?src=npm-readme). The free plan covers three.
- **You already have Sentry.** Keep it. [Its errors join the same list](https://kensaur.us/mushi-mushi/docs/plugins/sentry?src=npm-readme).
- **Your data must stay with you.** [Run it on your own server](https://kensaur.us/mushi-mushi/docs/self-hosting?src=npm-readme), free.
- **Your app is not JavaScript.** Use the table below, or [send reports over HTTP](https://kensaur.us/mushi-mushi/docs/quickstart/http-api?src=npm-readme).

## What the command changes

It adds `mushi-mushi` to your `package.json` and writes two settings to `.env.local` (`.env` for a Node server). It doesn't change your app's code, except in a plain JavaScript app, where it offers to and asks first. With `--yes`, or where nobody can answer, such as an AI editor's terminal, it makes that edit and replaces old Mushi Mushi settings without asking. `npx mushi-mushi --dry-run --yes` lists what `--yes` does and changes nothing.

**Before you deploy:** `.env.local` never reaches your host. Add the two settings where your site is built (Vercel, Netlify and so on) and redeploy, or the button won't appear on the live site.

## Set it up by hand

Your project ID and key are on the console's **Set up** page.

| Your app | Install | Import from |
| --- | --- | --- |
| React, Next.js, Remix | `mushi-mushi` | `mushi-mushi/react` |
| Vue, Nuxt | `mushi-mushi` | `mushi-mushi/vue` |
| Svelte, SvelteKit | `mushi-mushi` | `mushi-mushi/svelte` |
| Angular 17+ | `mushi-mushi` | `mushi-mushi/angular` |
| Astro, Solid, plain JavaScript | `mushi-mushi` | `mushi-mushi` |
| Node (Express, Fastify, Hono, or none) | `mushi-mushi` | `mushi-mushi/node` |
| React Native, Expo | `@mushi-mushi/react-native` | `@mushi-mushi/react-native` |
| Capacitor, Ionic | `@mushi-mushi/capacitor` | `@mushi-mushi/capacitor` |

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

**If people sign in to your app,** call Mushi Mushi's `reset()` in your sign-out code (in React, on `useMushiSdk()`). It is required, so the next person on that browser never sees the last one's reports ([example](https://kensaur.us/mushi-mushi/docs/sdks/react?src=npm-readme#identifying-users)). Each framework, step by step: [quickstarts](https://kensaur.us/mushi-mushi/docs/quickstart?src=npm-readme). Already on an `@mushi-mushi/*` package? It keeps working and getting updates.

## How it compares

<!-- comparison:start (generated: pnpm gen:readme-comparison) -->
|  | Mushi Mushi | Sentry | Jam | Marker.io, BugHerd, Userback |
| --- | --- | --- | --- | --- |
| **Who presses the button** | Your users, in your live app | Nobody has to: it catches thrown errors. Users can send feedback too | A teammate or tester with the extension, or anyone you send a Recording Link | Mostly your client and your team, reviewing a site |
| **What you get** | The likely cause in plain English, and a fix prompt | Errors, performance traces and releases | A video with console and network logs | A comment pinned to the page, with a screenshot |
| **Help with the fix** | Your AI editor reads the diagnosis; an agent can draft the pull request | Seer, on paid plans: billed by use, $5 per billing cycle included | Your agent can read the recording's logs over MCP | Your agent can read the feedback over MCP (Userback: from its Team plan) |
| **Free plan** | 3 apps, 300 diagnoses a month, no card | 5k errors, one user | 30 Jams a month, 5 creator seats | Userback only: 2 sites, feedback viewable for 7 days |
| **Run it yourself** | Yes, free | Yes, without Seer | Not on its pricing page | Not on their pricing pages |

Pick another tool when it fits better: [Sentry](https://kensaur.us/mushi-mushi/docs/compare/sentry-vs-mushi?src=npm-readme) if you want performance traces and release health, and you read stack traces. It also works alongside Mushi Mushi; [Jam](https://kensaur.us/mushi-mushi/docs/compare/jam-vs-mushi?src=npm-readme) if your own testers record bugs on video; [Marker.io, BugHerd or Userback](https://kensaur.us/mushi-mushi/docs/compare/agency-feedback-tools?src=npm-readme) if clients review a site you are building for them.

<sub>Facts checked 2026-10-29 (Sentry: 2026-12-20; Marker.io, BugHerd and Userback: 2026-11-11) on each vendor's own pages. Every source is on the [comparison pages](https://kensaur.us/mushi-mushi/docs/compare?src=npm-readme).</sub>
<!-- comparison:end -->

## More

- [Every flag, CI use and troubleshooting](https://kensaur.us/mushi-mushi/docs/sdks/launcher?src=npm-readme) and [the full CLI](https://kensaur.us/mushi-mushi/docs/sdks/cli?src=npm-readme). It needs Node 20.19 or newer.
- [Starter apps](https://kensaur.us/mushi-mushi/docs/sdks/launcher?src=npm-readme) (`npx mushi-mushi --template vue my-app`; also `svelte`, `node`) and [lint rules](https://kensaur.us/mushi-mushi/docs/sdks/eslint-plugin?src=npm-readme) for empty buttons and fake data (`mushi-mushi/eslint`).
- [What else it does](https://kensaur.us/mushi-mushi/docs/what-it-does?src=npm-readme): Labs, off until you switch them on.
- [Live numbers](https://kensaur.us/mushi-mushi/docs/proof?src=npm-readme) from the maker's own apps, the [source code](https://github.com/kensaurus/mushi-mushi) and [issues](https://github.com/kensaurus/mushi-mushi/issues).

MIT © [Kenji Sakuramoto](https://github.com/kensaurus). The server is [AGPLv3](https://github.com/kensaurus/mushi-mushi/blob/master/packages/server/LICENSE).

## More apps from the same maker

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
