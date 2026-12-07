# Mushi Mushi

**The bug button for apps built with AI.**

A user taps it; you get the cause in plain English with the file and line, and a fix prompt in your editor. Open source.

<img src="https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/docs/media/before-after.gif" alt="Without Mushi Mushi: a user says 'It's broken', you ask which page and when, spend days guessing, explain it to your AI, and they have left your app. With Mushi Mushi: a user taps the button and sends a sentence with a screenshot, you get the cause at checkout.tsx line 42, your AI editor fixes it, and the user hears it is fixed." width="720" />

In your app's folder:

```bash
npx mushi-mushi
```

One command. It signs you in through your browser, installs the report button and shows the few lines to paste.

**[Check your live app free](https://kensaur.us/mushi-mushi/docs/check?src=npm-readme)** (no sign-up) · **[Add it to Lovable or Bolt with one prompt](https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt?src=npm-readme)** · **[See a sample diagnosis](https://kensaur.us/mushi-mushi/docs/demo/diagnosis?src=npm-readme)**

Made for the solo builder who ships with Cursor, Claude Code, Lovable or Bolt. Sentry starts from the errors your code throws. Mushi Mushi starts from what a user saw, so it also catches the button that does nothing. You don't need Sentry or an AI key.

[![npm](https://img.shields.io/npm/v/mushi-mushi?color=cb3837&label=mushi-mushi)](https://www.npmjs.com/package/mushi-mushi)
[![Licence](https://img.shields.io/npm/l/mushi-mushi?color=blue)](https://github.com/kensaurus/mushi-mushi/blob/master/LICENSE)
[![Provenance](https://img.shields.io/badge/npm-provenance-2ea44f?logo=npm)](https://docs.npmjs.com/generating-provenance-statements)

## Before and after

| | Without Mushi Mushi | With Mushi Mushi |
| --- | --- | --- |
| **Someone hits a bug** | They write "it's broken" somewhere, or just leave | They tap the button and write one sentence. Mushi Mushi adds a screenshot, the page and the error log |
| **You hear about it** | Days later, or never | Right away. Twenty reports of one bug are one row |
| **You find the cause** | Guess, add logs, ask them for steps | Read it in plain English, with the file and line |
| **You fix it** | Explain it to your AI editor again | Your editor reads the diagnosis and fixes it. Or an agent opens a draft pull request you review |
| **The person who reported it** | Never hears back | Can be told when it is fixed |

Connect your GitHub repository so the diagnosis can name your files. It is an AI's reading and can be wrong, so check the fix before you ship it.

## Which one are you?

- **You build with Cursor or Claude Code.** Run `npx mushi-mushi`, then `npx mushi-mushi setup --ide cursor` (or `claude`). Ask your editor: *"Get the latest Mushi Mushi report and fix it."*
- **You build in Lovable, Bolt or Replit, with no terminal.** Paste one prompt: [Lovable or Bolt](https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt?src=npm-readme), [Replit](https://kensaur.us/mushi-mushi/docs/quickstart/replit?src=npm-readme).
- **You run several apps.** See [one list for all of them](https://kensaur.us/mushi-mushi/docs/admin/portfolio?src=npm-readme). The free plan covers three.
- **You already have Sentry.** Keep it. [Its errors join the same list](https://kensaur.us/mushi-mushi/docs/plugins/sentry?src=npm-readme).
- **Your data must stay with you.** [Run it on your own server](https://kensaur.us/mushi-mushi/docs/self-hosting?src=npm-readme), free.

## What the command changes

It adds `mushi-mushi` to your `package.json` and writes two settings to `.env.local`. It doesn't change your app's code (for a plain JavaScript app it offers to, and asks first). `npx mushi-mushi --dry-run` shows the list and changes nothing.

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
| Node (Express, Fastify, Hono) | `mushi-mushi` | `mushi-mushi/node` |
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

Each framework, step by step: [quickstarts](https://kensaur.us/mushi-mushi/docs/quickstart?src=npm-readme). Already on an `@mushi-mushi/*` package? It keeps working and getting updates.

## How it compares

<!-- comparison:start (generated: pnpm gen:readme-comparison) -->
|  | Mushi Mushi | Sentry | Jam | Marker.io, BugHerd, Userback |
| --- | --- | --- | --- | --- |
| **Who presses the button** | Your users, in your live app | Nobody has to: it catches the errors your code throws | A teammate or tester with the extension, or anyone you send a Recording Link | Mostly your client and your team, reviewing a site |
| **What you get** | The likely cause in plain English, and a fix prompt | Errors, performance traces and releases | A video with console and network logs | A comment pinned to the page, with a screenshot |
| **Help with the fix** | Your AI editor reads the diagnosis; an agent can draft the pull request | Seer, a paid add-on: $40 per active contributor a month | Your agent can read the recording's logs over MCP | Your agent can read the feedback over MCP (Userback: from its Team plan) |
| **Free plan** | 3 apps, 300 diagnoses a month, no card | 5k errors, one user | 30 Jams a month, 5 creator seats | Userback only: 2 sites, feedback viewable for 7 days |
| **Run it yourself** | Yes, free | Yes, without Seer | Not on its pricing page | Not on their pricing pages |

Pick another tool when it fits better: [Sentry](https://kensaur.us/mushi-mushi/docs/compare/sentry-vs-mushi?src=npm-readme) if you want performance traces and release health, and you read stack traces. It also works alongside Mushi Mushi; [Jam](https://kensaur.us/mushi-mushi/docs/compare/jam-vs-mushi?src=npm-readme) if your own testers record bugs on video; [Marker.io, BugHerd or Userback](https://kensaur.us/mushi-mushi/docs/compare/agency-feedback-tools?src=npm-readme) if clients review a site you are building for them.

<sub>Facts checked 2026-10-29 (Marker.io, BugHerd and Userback: 2026-11-11) on each vendor's own pages. Every source is on the [comparison pages](https://kensaur.us/mushi-mushi/docs/compare?src=npm-readme).</sub>
<!-- comparison:end -->

## More

- [Every flag, CI use and troubleshooting](https://kensaur.us/mushi-mushi/docs/sdks/launcher?src=npm-readme) and [the full CLI](https://kensaur.us/mushi-mushi/docs/sdks/cli?src=npm-readme). It needs Node 20.19 or newer.
- [Starter apps](https://kensaur.us/mushi-mushi/docs/sdks/launcher?src=npm-readme) (`npx mushi-mushi --template vue my-app`; also `svelte`, `node`) and [lint rules](https://kensaur.us/mushi-mushi/docs/sdks/eslint-plugin?src=npm-readme) for empty buttons and fake data (`mushi-mushi/eslint`).
- [Pricing](https://kensaur.us/mushi-mushi/docs/pricing?src=npm-readme): free for three apps and 300 diagnoses a month, with no card.
- [What else it does](https://kensaur.us/mushi-mushi/docs/what-it-does?src=npm-readme): Labs, off until you switch them on.
- [Live numbers](https://kensaur.us/mushi-mushi/docs/proof?src=npm-readme) from the maker's own apps, the [source code](https://github.com/kensaurus/mushi-mushi) and [issues](https://github.com/kensaurus/mushi-mushi/issues).

MIT © [Kenji Sakuramoto](https://github.com/kensaurus). The server is [AGPLv3](https://github.com/kensaurus/mushi-mushi/blob/master/packages/server/LICENSE). More from the same maker: [kensaur.us](https://kensaur.us/?utm_source=npm&utm_medium=readme).
