# mushi-mushi (launcher)

Source: https://kensaur.us/mushi-mushi/docs/sdks/launcher

---
title: 'mushi-mushi (launcher)'
description: npx mushi-mushi signs you in, installs Mushi Mushi, writes your project ID and key to .env.local and shows the code to add. Plus flags and troubleshooting.
---

# `mushi-mushi`: one command to set it up

`mushi-mushi` is the one package you need. Run it once with `npx` and it adds
Mushi Mushi to your app. Install it with `npm install` and it is the SDK (the
code in your app that shows the report button).

- Run `npx mushi-mushi` in your app's folder.
- Approve the sign-in in your browser. Your free project and key are made for you.
- Add the few lines of code it shows you. Your app now has a report button.

## Try it

```bash
npx mushi-mushi
```

`npx` runs a tool from npm (the public library of JavaScript packages)
without installing it for good.

**You'll see:** a browser page asking you to approve the sign-in, then the code to add to your app, an offer to send a test report, and a checklist of what is done and what is left.

## What it does, step by step

1. **Finds your framework** from your `package.json` (React, Next.js, Vue, Svelte, Angular, Expo and more; the full list is [below](#what-it-detects)).
2. **Signs you in** through your browser, and makes a project and a key that can only send reports.
3. **Installs `mushi-mushi`** with the package manager your lockfile uses. React Native and Capacitor apps get their own package, `@mushi-mushi/react-native` or `@mushi-mushi/capacitor`.
4. **Writes two settings** (your project ID and key) to `.env.local`, or to `.env` if you already have one. Each name gets the prefix your framework needs, such as `VITE_` or `NEXT_PUBLIC_`. A Node server gets plain `MUSHI_` names in `.env`, or in the file your start script loads with `--env-file`.
5. **Shows the code to add.** For a plain JavaScript app it offers to add it for you and asks first (with `--yes` it adds it). For React, Next.js, Vue and the others it prints the code and one line naming the file to paste it into, because that code has to wrap your app and a wizard that rewrites your components can break them. Next.js needs a second edit, in `app/layout.tsx`, and it prints that too: the button does not show until you do it.
6. **Offers to send a test report**, so you see your first report in the [console](https://mushi.kensaur.us). It goes straight from your terminal: it checks your key and our server, not the code in your app.
7. **Ends with a checklist.** A line is ticked only when the wizard saw it happen, and each open line has its next step:
   - dependencies installed
   - settings written
   - SDK added to your app's code ("added, not yet used" means that the code is there, but nothing starts it)
   - app connected (your app itself has checked in)
   - test report received

"Setup complete." appears only when all five are ticked. On a first run the
app has not started yet, so that line stays open: start your app, then run
`npx mushi-mushi doctor`.

Apart from step 5, it doesn't change your app's code. It warns you if
the env file is not in `.gitignore`. Run again, it asks before replacing a
Mushi Mushi setting that is already there, except with `--yes`
([details](#running-it-again)).

  **`.env.local` stays on your computer.** Before you deploy, add the same two
  settings where your site is built (Vercel, Netlify), then redeploy. Without
  them the report button does not show on your live site. The
  names for each framework are [here](/concepts/credentials#environment-variable-names).

## Let your AI editor run it

Paste this into Cursor (now Grok Build), Claude Code or any AI editor that can run commands:

```text
Add Mushi Mushi to this app. In the project folder, first run
`npx mushi-mushi --dry-run --yes` and tell me what it will change. Then run
`npx mushi-mushi --yes`. It prints a sign-in link: show it to me and wait while
I approve it in my browser. If it prints code, add that code to the file it
names and make sure the app uses it. In Next.js, wrap {children} in
app/layout.tsx with the new <Providers>. Then run `npx mushi-mushi doctor` and
tell me which files you changed and what doctor says.
```

`--yes` takes the default answers, which an AI editor's terminal needs because
it cannot answer questions. It replaces Mushi Mushi settings already in your env
file, and adds the code to a plain JavaScript app, without asking.
`--dry-run --yes` lists those changes first. It still opens the browser sign-in
for you.

## Start a new app with Mushi Mushi in it

The commands above add Mushi Mushi to an app you already have. To start from
nothing, `--template` makes a small starter app with Mushi Mushi already wired in:

```bash
npx mushi-mushi --template vue my-app   # or: svelte, node
cd my-app
npm install
npx mushi-mushi                         # sign in and write your settings
npm run dev                             # npm start for the node starter
```

The folder must not exist yet. Without a folder name you get
`mushi-vue-app`, `mushi-svelte-app` or `mushi-node-app`.
`npm create mushi-mushi -- --template vue` does the same. npm and pnpm need
the `--` before the flags.

A folder name on its own, as in `npm create mushi-mushi my-app`, does not
make a new app. It runs the setup wizard in the folder you are in, after
this hint:

```text
To start a new app instead: npx mushi-mushi --template <vue|svelte|node> my-app
```

## Other ways to run the same wizard

```bash
npx mushi-mushi              # this package
npm create mushi-mushi       # the npm "create" convention
npx @mushi-mushi/cli init    # the full CLI
```

Any other command is passed to the full CLI, so
`npx mushi-mushi setup --ide cursor` and `npx mushi-mushi reports list` work
without a global install. Install [`@mushi-mushi/cli`](/sdks/cli) globally
(`npm install -g @mushi-mushi/cli`) when you use it every day and want the
short `mushi` command.

## Flags

```bash
npx mushi-mushi --dry-run                      # show what it would do: no sign-in, no install, no writes
npx mushi-mushi --dry-run --yes                # the same, for a run with --yes
npx mushi-mushi --framework next               # skip framework detection
npx mushi-mushi --project-id <project-uuid> --api-key mushi_xxx
npx mushi-mushi --skip-install                 # print the install command, don't run it
npx mushi-mushi --skip-test-report             # don't offer to send a test report
npx mushi-mushi --audit                        # health-check an existing install instead
npx mushi-mushi --cwd apps/web                 # run inside a monorepo package
npx mushi-mushi --endpoint https://mushi.your-company.com   # self-hosted
npx mushi-mushi -y                             # take the defaults (CI and AI-editor shells)
npx mushi-mushi -v                             # print the version
npx mushi-mushi --help
```

In CI, pass `--yes --project-id <project-uuid> --api-key mushi_xxx`. Without
a terminal to answer questions, the wizard exits with a clear error instead
of waiting.

The exit status is 1 when the install or the sign-in fails. When the install
fails, the wizard still writes your settings, leaves your code alone, and
prints the command to run.

## What it detects

The wizard reads the dependencies in your `package.json` first, in this
order, and takes the first match:

| Framework (`--framework` id) | Detected from |
| --- | --- |
| Next.js (`next`) | `next` dependency |
| Nuxt (`nuxt`) | `nuxt` dependency |
| SvelteKit (`sveltekit`) | `@sveltejs/kit` dependency |
| Angular (`angular`) | `@angular/core` dependency |
| Expo (`expo`) | `expo` dependency |
| React Native (`react-native`) | `react-native` dependency without Expo |
| Remix (`remix`) | `@remix-run/react`, `@remix-run/node` or `@remix-run/serve` |
| Astro (`astro`) | `astro` dependency |
| Solid (`solid`) | `solid-js` or `@solidjs/start` |
| Capacitor (`capacitor`) | `@capacitor/core` (with `react` it is treated as React) |
| Svelte (`svelte`) | `svelte` dependency |
| Vue (`vue`) | `vue` dependency |
| Create React App (`cra`) | `react-scripts` dependency |
| React (`react`) | `react` dependency |
| Express, Fastify, Hono (`express`, `fastify`, `hono`) | the server framework's dependency (`hono` or `@hono/hono` for Hono) |
| Node without a web framework (`node`) | a `start` or `dev` script that runs `node`, `tsx`, `ts-node` or `nodemon`, a `bin` entry, or NestJS, Koa or hapi, and no bundler or `index.html` |
| Vanilla (`vanilla`) | fallback |

With no matching dependency it falls back, before the last two rows, to config files
(`next.config.*`, `nuxt.config.*`, `svelte.config.js`, `angular.json`,
`remix.config.*`, `astro.config.*`).

The package manager comes from the lockfile (`bun.lockb` or `bun.lock`,
`pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`). Env-var prefixes come
from the framework: `NEXT_PUBLIC_…`, `NUXT_PUBLIC_…`, `EXPO_PUBLIC_…`,
`REACT_APP_…` (Create React App), `PUBLIC_…` (Astro) and `VITE_…` for the
other browser frameworks. Node servers, bare React Native and Remix get
plain `MUSHI_…` names.

## Running it again

Running the wizard a second time is safe:

- If your project ID, key or endpoint is already in the env file, the wizard
  asks before replacing it. With `--yes` (and in non-interactive shells) it
  replaces it and names what it replaced. Other `MUSHI_*` settings stay.
- If your code already uses Mushi Mushi, it is left alone. In a Next.js app whose layout does not
  use the provider yet, it prints that edit again.
- The install step runs again; pass `--skip-install` to print the install
  command instead. When Mushi Mushi is already a dependency, the wizard
  suggests `npx mushi-mushi --audit`, which runs health checks instead of the
  setup.

## Troubleshooting

- **The install failed?** Run the command the wizard prints, then run the wizard again.
- **"App connected" stays open?** Open your app and run `npx mushi-mushi doctor`. It can take 5 minutes to show.
- **Wrong framework detected?** Pass `--framework <id>` with an id from the table above.
- **Monorepo?** `cd` into the package first, or pass `--cwd apps/web`.
- **An old version runs?** `npx mushi-mushi@latest`, or clear the cache with `npm cache clean --force`.
- **Node version too old?** It needs Node 20.19 or newer. Get it at [nodejs.org](https://nodejs.org/).
- **Sign-in does not finish?** Run `npx mushi-mushi doctor --auth` to check the sign-in path.
- **Want the full error?** Run `DEBUG=mushi npx mushi-mushi`.

## Security notes

- A key passed with `--api-key` is visible to other users on the same machine
  (`ps -ef`). On a shared machine, use the browser sign-in or the prompt.
- The key the wizard writes into your app can only send reports. It cannot
  read them, so it is safe in your app's code.
- `~/.config/mushi/config.json`, where the CLI keeps your sign-in, is written
  with mode `0o600` on macOS and Linux.
- The wizard removes line breaks and other control characters from a pasted
  key, so a paste cannot add extra lines to your env file.
- Every release is published with
  [npm provenance](https://docs.npmjs.com/generating-provenance-statements):
  `npm audit signatures` checks that the package was built from this repo by
  its CI.

## What package scanners show

`mushi-mushi` is both a library (the SDK, imported from subpaths such as
`mushi-mushi/react`) and a command (`npx mushi-mushi`).

- **Socket.dev** flags `child_process`, `process.env` and URL strings. They
  come from the command: it runs `npm install` and passes other commands to
  `@mushi-mushi/cli`, reads `DEBUG` and npm settings, and prints links. The
  command's source is `packages/launcher/src/bin.ts`; the wizard it runs is
  `packages/cli/src/init.ts`.
- **Size.** The package itself is about 55 kB packed. A first
  `npx mushi-mushi` downloads about 1.8 MB, mostly the web SDK and its source
  maps. Your app's bundle gets only the subpath you import.

If something looks wrong, [open an issue](https://github.com/kensaurus/mushi-mushi/issues).
The source is public.
