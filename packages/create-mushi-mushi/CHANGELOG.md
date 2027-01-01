# create-mushi-mushi

## 0.6.35

### Patch Changes

- Updated dependencies [3468194]
- Updated dependencies [3468194]
- Updated dependencies [3468194]
- Updated dependencies [3468194]
- Updated dependencies [3468194]
  - @mushi-mushi/cli@0.58.0

## 0.6.34

### Patch Changes

- Updated dependencies [17daae7]
- Updated dependencies [17daae7]
- Updated dependencies [17daae7]
  - @mushi-mushi/cli@0.57.0

## 0.6.33

### Patch Changes

- 2a0ccf6: The terminal says what to do next.

  - An error from the server ends with one line to run: sign in again, make a key that may change things, check the connection. A web page from a gateway is no longer printed as text.
  - `mushi reports list` fits the terminal: two lines per bug with the whole id. In a pipe it is the same table as before. `--status resolved` finds fixed reports, and a status nobody knows is refused instead of finding nothing.
  - An Expo app with Expo Router is told to edit `app/_layout.tsx`. Before, it was `App.tsx`, which such an app never runs.
  - `mushi setup` without `--ide` sets up Claude Code when the folder or the terminal is Claude Code's and has no `.cursor` folder.
  - `mushi connect` after the setup uses the project and server that were saved; `--project-id` and `--endpoint` are only for another one.
  - `mushi login --project-id` tells the approval page which app it is for, and the page warns when the account in the browser cannot make a key for it.
  - `mushi ping --json` ends with exit code 1 when the server answers that it is not well.
  - The setup says what to do about a key it cannot use. Before, it asked you to report a bug. `mushi init` then ends with exit code 2 (or 3 when the server cannot be reached), where it was 1; `npx mushi-mushi` still ends with 1.

- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
  - @mushi-mushi/cli@0.56.0

## 0.6.32

### Patch Changes

- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
  - @mushi-mushi/cli@0.55.0

## 0.6.31

### Patch Changes

- Updated dependencies [9b16f0a]
- Updated dependencies [1d5f90c]
- Updated dependencies [88e8778]
- Updated dependencies [6940369]
- Updated dependencies [39ae4d1]
- Updated dependencies [41a9abf]
- Updated dependencies [9b16f0a]
- Updated dependencies [9b16f0a]
- Updated dependencies [9b16f0a]
- Updated dependencies [6940369]
- Updated dependencies [88e8778]
- Updated dependencies [6940369]
- Updated dependencies [d352ea7]
- Updated dependencies [9b16f0a]
- Updated dependencies [d352ea7]
- Updated dependencies [36078cf]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [8c411d2]
- Updated dependencies [bd315f2]
- Updated dependencies [427a786]
- Updated dependencies [9b16f0a]
- Updated dependencies [41a9abf]
- Updated dependencies [88e8778]
- Updated dependencies [39ae4d1]
- Updated dependencies [8fcb3f0]
- Updated dependencies [07d7380]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [427a786]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [d352ea7]
- Updated dependencies [9b16f0a]
- Updated dependencies [6940369]
- Updated dependencies [88e8778]
- Updated dependencies [9b16f0a]
- Updated dependencies [427a786]
- Updated dependencies [205aa8f]
- Updated dependencies [9b16f0a]
- Updated dependencies [41a9abf]
  - @mushi-mushi/cli@0.54.0

## 0.6.30

### Patch Changes

- Updated dependencies [42af6bb]
- Updated dependencies [731e67c]
  - @mushi-mushi/cli@0.53.0

## 0.6.29

### Patch Changes

- Updated dependencies [6c37984]
- Updated dependencies [a22e9a6]
- Updated dependencies [6c37984]
  - @mushi-mushi/cli@0.52.0

## 0.6.28

### Patch Changes

- Updated dependencies [689485f]
- Updated dependencies [689485f]
- Updated dependencies [928c496]
- Updated dependencies [0c9cdb0]
- Updated dependencies [689485f]
- Updated dependencies [689485f]
- Updated dependencies [689485f]
  - @mushi-mushi/cli@0.51.0

## 0.6.27

### Patch Changes

- Updated dependencies [e9a545a]
  - @mushi-mushi/cli@0.50.0

## 0.6.26

### Patch Changes

- Updated dependencies [b227284]
- Updated dependencies [b227284]
  - @mushi-mushi/cli@0.49.0

## 0.6.25

### Patch Changes

- Updated dependencies [bc8b169]
- Updated dependencies [bc8b169]
- Updated dependencies [f2c3edb]
  - @mushi-mushi/cli@0.48.0

## 0.6.24

### Patch Changes

- Updated dependencies [f1a80bc]
- Updated dependencies [ea0bea3]
- Updated dependencies [8803011]
- Updated dependencies [ea0bea3]
- Updated dependencies [8803011]
- Updated dependencies [0aa4edc]
- Updated dependencies [0aa4edc]
- Updated dependencies [0aa4edc]
- Updated dependencies [0aa4edc]
- Updated dependencies [0aa4edc]
- Updated dependencies [0aa4edc]
- Updated dependencies [ab7069a]
- Updated dependencies [ecbfc85]
- Updated dependencies [f1a80bc]
- Updated dependencies [ea0bea3]
- Updated dependencies [0aa4edc]
- Updated dependencies [436fc9e]
- Updated dependencies [460efc2]
- Updated dependencies [436fc9e]
- Updated dependencies [c06a552]
  - @mushi-mushi/cli@0.47.0

## 0.6.23

### Patch Changes

- Updated dependencies [158e090]
- Updated dependencies [158e090]
- Updated dependencies [158e090]
- Updated dependencies [158e090]
  - @mushi-mushi/cli@0.46.0

## 0.6.22

### Patch Changes

- Updated dependencies [7fd8348]
- Updated dependencies [7fd8348]
- Updated dependencies [7fd8348]
- Updated dependencies [7fd8348]
- Updated dependencies [7fd8348]
- Updated dependencies [7fd8348]
  - @mushi-mushi/cli@0.45.0

## 0.6.21

### Patch Changes

- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- Updated dependencies [e0b44d8]
- Updated dependencies [7e89bcc]
- Updated dependencies [fa57067]
- Updated dependencies [d91f4b2]
- Updated dependencies [fa57067]
- Updated dependencies [d91f4b2]
- Updated dependencies [2ff6f6f]
- Updated dependencies [fa57067]
- Updated dependencies [bbe9af2]
- Updated dependencies [366fe80]
- Updated dependencies [366fe80]
- Updated dependencies [e0b44d8]
- Updated dependencies [fa57067]
- Updated dependencies [d91f4b2]
- Updated dependencies [d91f4b2]
- Updated dependencies [d91f4b2]
- Updated dependencies [d91f4b2]
- Updated dependencies [d91f4b2]
- Updated dependencies [d91f4b2]
- Updated dependencies [0a111be]
- Updated dependencies [2ff6f6f]
- Updated dependencies [e63c3b1]
- Updated dependencies [fa57067]
- Updated dependencies [032713a]
- Updated dependencies [5d4bd0e]
- Updated dependencies [0a111be]
- Updated dependencies [d91f4b2]
  - @mushi-mushi/cli@0.44.0

## 0.6.20

### Patch Changes

- Updated dependencies [ec62b78]
- Updated dependencies [ec62b78]
  - @mushi-mushi/cli@0.43.0

## 0.6.19

### Patch Changes

- Updated dependencies [ef79529]
- Updated dependencies [bdaa2dd]
  - @mushi-mushi/cli@0.42.0

## 0.6.18

### Patch Changes

- Updated dependencies [11c99a5]
- Updated dependencies [e5f813d]
  - @mushi-mushi/cli@0.41.0

## 0.6.17

### Patch Changes

- 0ce3357: One package for users, continued (ADR 0060 Phase 1b).

  - `mushi-mushi/eslint`: the Mushi Mushi ESLint rules (`no-dead-handler`,
    `no-mock-leak`) now ship inside `mushi-mushi`. Use
    `import mushi from 'mushi-mushi/eslint'` and `mushi.configs.recommended`
    (or `import { recommended } from 'mushi-mushi/eslint'`) in a flat config.
    `eslint` is an optional peer. `eslint-plugin-mushi-mushi` is no longer
    published; 0.3.7 is its last version.
  - `npx mushi-mushi --template <vue|svelte|node> [dir]` scaffolds a starter app.
    The starters moved from `create-mushi-mushi` into `@mushi-mushi/cli`, and
    they now install `mushi-mushi` and import from `mushi-mushi/vue`,
    `mushi-mushi/svelte` and `mushi-mushi/node`, the same as the docs.
  - `create-mushi-mushi` is now an alias of `npx mushi-mushi`: it forwards every
    argument to the same code, so `npm create mushi-mushi` also forwards `mushi`
    commands (`npm create mushi-mushi setup`). A bare word that is not a command
    (`npm create mushi-mushi my-app`) still runs the wizard, after one hint line
    about `--template`. Errors from both bins now start with the bin name.

- Updated dependencies [0ce3357]
  - @mushi-mushi/cli@0.40.0

## 0.6.16

### Patch Changes

- f318574: npm descriptions and READMEs now say who each package is for. To add Mushi Mushi to an app, install `mushi-mushi`; the integration and tooling packages say when you need them, and the SDK READMEs show the matching `mushi-mushi/<framework>` import. No code changes.
- Updated dependencies [f318574]
  - @mushi-mushi/cli@0.39.0

## 0.6.15

### Patch Changes

- Updated dependencies [d597fb0]
- Updated dependencies [d597fb0]
  - @mushi-mushi/cli@0.38.0

## 0.6.14

### Patch Changes

- Updated dependencies [59d7cd0]
  - @mushi-mushi/cli@0.37.0

## 0.6.13

### Patch Changes

- Updated dependencies [7f3dd9a]
- Updated dependencies [7f3dd9a]
  - @mushi-mushi/cli@0.36.0

## 0.6.12

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.
- Updated dependencies [184d4ea]
  - @mushi-mushi/cli@0.35.6

## 0.6.11

### Patch Changes

- Updated dependencies [e421853]
- Updated dependencies [2de87bf]
- Updated dependencies [0c93c23]
- Updated dependencies [0c93c23]
- Updated dependencies [c7ee4d6]
- Updated dependencies [0c93c23]
- Updated dependencies [2de87bf]
- Updated dependencies [c7ee4d6]
- Updated dependencies [e421853]
- Updated dependencies [346cc0e]
- Updated dependencies [0c93c23]
- Updated dependencies [0c93c23]
- Updated dependencies [2de87bf]
- Updated dependencies [0c93c23]
- Updated dependencies [0c93c23]
  - @mushi-mushi/cli@0.35.0

## 0.6.10

### Patch Changes

- 271abb8: The npm pages link to each package's docs page, and their commands, flags and rule names match the current release. The eslint plugin and inventory packages describe what you get instead of internal pipeline names.
- Updated dependencies [271abb8]
- Updated dependencies [15ba9ce]
- Updated dependencies [15ba9ce]
  - @mushi-mushi/cli@0.34.1

## 0.6.9

### Patch Changes

- Updated dependencies [af68d85]
- Updated dependencies [863ccf9]
- Updated dependencies [7314cc5]
- Updated dependencies [972ac1f]
- Updated dependencies [3d73196]
- Updated dependencies [2939281]
- Updated dependencies [863ccf9]
- Updated dependencies [11bca54]
- Updated dependencies [3d73196]
- Updated dependencies [60c5359]
- Updated dependencies [be9fb01]
- Updated dependencies [f10339f]
- Updated dependencies [2939281]
  - @mushi-mushi/cli@0.34.0

## 0.6.8

### Patch Changes

- Updated dependencies [148ba7f]
- Updated dependencies [6c0155f]
- Updated dependencies [897e79d]
- Updated dependencies [b9c7667]
- Updated dependencies [51407d0]
- Updated dependencies [9a492e4]
- Updated dependencies [32daae2]
  - @mushi-mushi/cli@0.33.0

## 0.6.7

### Patch Changes

- Updated dependencies [238acef]
  - @mushi-mushi/cli@0.32.0

## 0.6.6

### Patch Changes

- Updated dependencies [f80c828]
  - @mushi-mushi/cli@0.31.0

## 0.6.5

### Patch Changes

- 8378a94: - `--template` starters now include a `.gitignore` that ignores `.env` files, `node_modules` and `dist`, so the API key that `npx mushi-mushi` writes is not committed by accident.
  - The Node starter now declares `engines.node >= 20.6`, the first version with `--env-file`.
- Updated dependencies [8378a94]
- Updated dependencies [0829cc6]
  - @mushi-mushi/cli@0.30.4

## 0.6.4

### Patch Changes

- Updated dependencies [2b66be6]
- Updated dependencies [2b66be6]
- Updated dependencies [6f389a3]
- Updated dependencies [2b66be6]
  - @mushi-mushi/cli@0.30.0

## 0.6.3

### Patch Changes

- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
  - @mushi-mushi/cli@0.29.0

## 0.6.2

### Patch Changes

- f5e94ce: The README on npm describes what the command does: it adds Mushi to the app you already have, or scaffolds a Vue, Svelte or Node starter with `--template vue|svelte|node`. It used to open with "Scaffold a new app with Mushi pre-wired" and then say the opposite.
- f5e94ce: npm metadata. The author link on the npm page now points at an account that exists: the maintainer's GitHub profile, instead of a Bluesky handle that was never registered. The Node floor is `>=20.19.0`, the same as `@mushi-mushi/core`. The `funding` field is gone, because it pointed at a GitHub Sponsors page that is not enabled and `npm fund` listed a dead link.
- f5e94ce: Smaller install. The package no longer ships the repository's `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md` — 32 KB in every tarball, more than the code in some packages. They are still in the GitHub repository the npm page links to.
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
  - @mushi-mushi/cli@0.28.0

## 0.6.1

### Patch Changes

- Updated dependencies [b858f5d]
- Updated dependencies [b858f5d]
- Updated dependencies [b858f5d]
- Updated dependencies [76ec932]
  - @mushi-mushi/cli@0.27.0

## 0.6.0

### Minor Changes

- 0c1639b: `npx mushi-mushi` and `npm create mushi-mushi` now share one arg parser and say plainly what they do.

  - Arg parsing, the Node-version guard, and the flags help are consolidated into `@mushi-mushi/cli/wizard-args` — the two entry points can no longer drift apart.
  - Minimum Node version is now 20 for both (create-mushi-mushi previously allowed 18, below what the wizard actually needs).
  - Help text states up front that the wizard **adds Mushi to an existing project** — it does not scaffold a new app.

### Patch Changes

- Updated dependencies [0c1639b]
- Updated dependencies [3fb91ad]
  - @mushi-mushi/cli@0.26.0

## 0.5.22

### Patch Changes

- Updated dependencies [7533082]
  - @mushi-mushi/cli@0.25.0

## 0.5.21

### Patch Changes

- Updated dependencies [44b68c3]
  - @mushi-mushi/cli@0.24.0

## 0.5.20

### Patch Changes

- Updated dependencies [8544e22]
  - @mushi-mushi/cli@0.23.0

## 0.5.19

### Patch Changes

- Updated dependencies [90bc9d5]
  - @mushi-mushi/cli@0.22.0

## 0.5.18

### Patch Changes

- Updated dependencies [55e35a7]
  - @mushi-mushi/cli@0.21.0

## 0.5.17

### Patch Changes

- Updated dependencies [7b44c97]
- Updated dependencies [8a58313]
  - @mushi-mushi/cli@0.20.0

## 0.5.16

### Patch Changes

- 08108e6: Fix broken console URLs in CLI — setup wizard now opens the correct admin path

  The `npx mushi-mushi` setup wizard and `mushi login` were sending users to
  `https://kensaur.us/mushi-mushi/projects` (missing the `/admin` segment), which
  times out and does not resolve. All hardcoded console URLs in `cli-shared.ts`,
  `commands/diagnostics.ts`, `commands/project.ts`, and `index.ts` now route
  through the `consoleUrl()` / `resolveConsoleUrlSync()` helpers that include the
  correct `/admin` base path. The published dist previously predated this fix.

  Also corrects the `index.ts` help text: `MUSHI_API_KEY` is a `report:write`
  ingest key (from Onboarding → Verify), not a Settings → API Keys BYOK key.

- Updated dependencies [08108e6]
- Updated dependencies [08108e6]
  - @mushi-mushi/cli@0.19.0

## 0.5.15

### Patch Changes

- Updated dependencies [716573d]
  - @mushi-mushi/cli@0.18.0

## 0.5.14

### Patch Changes

- Updated dependencies [59d6fce]
  - @mushi-mushi/cli@0.17.0

## 0.5.13

### Patch Changes

- Updated dependencies [c0eb84b]
  - @mushi-mushi/cli@0.16.0

## 0.5.12

### Patch Changes

- Updated dependencies [ae878a1]
  - @mushi-mushi/cli@0.15.0

## 0.5.11

### Patch Changes

- Updated dependencies [144906a]
  - @mushi-mushi/cli@0.14.0

## 0.5.10

### Patch Changes

- Updated dependencies [be12eae]
  - @mushi-mushi/cli@0.13.0

## 0.5.9

### Patch Changes

- Updated dependencies [fe80cd2]
  - @mushi-mushi/cli@0.12.0

## 0.5.8

### Patch Changes

- Updated dependencies [a7d6ae8]
  - @mushi-mushi/cli@0.11.0

## 0.5.7

### Patch Changes

- Updated dependencies
- Updated dependencies [0c66aa9]
  - @mushi-mushi/cli@0.10.0

## 0.5.6

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @mushi-mushi/cli@0.9.0

## 0.5.5

### Patch Changes

- Updated dependencies [506df78]
- Updated dependencies [acdf1fe]
- Updated dependencies [acdf1fe]
- Updated dependencies [506df78]
  - @mushi-mushi/cli@0.8.0

## 0.5.4

### Patch Changes

- Updated dependencies [59627e2]
  - @mushi-mushi/cli@0.7.0

## 0.5.3

### Patch Changes

- Updated dependencies [b9666a7]
  - @mushi-mushi/cli@0.6.0

## 0.5.2

### Patch Changes

- d4d6933: Growth plan — storefronts pass (2026-04-24)

  Phase 0 of the zero-budget 90-day growth plan: polishing the npm pages and
  README so they convert attention into stars and installs. No behaviour changes;
  metadata only.
  - **npm keyword arrays expanded across all 14 publishable packages.** Added
    discoverability terms developers actually type into npm search:
    `user-report`, `feedback-widget`, `sentry-alternative`, `auto-fix`,
    `llm-ops`, `ai-agent`, plus framework-appropriate specifics (e.g.
    `claude-code`, `codex`, `copilot` on `@mushi-mushi/mcp`). Keyword counts
    after the pass: 14–32 per package.
  - **README star CTA footer.** Added the bilingual _"もしMushi-chanのお役に立てたら、
    ⭐ をひとつ"_ line with links to the stargazers page, issue tracker, and
    Bluesky handle. Research says a single explicit star ask converts 2–5% of
    lurkers.
  - **New `docs/marketing/` folder** with the full growth kit: `VOICE.md`,
    `STOREFRONTS.md`, `snippets.md` (drafted hooks, Show HN, Reddit, LinkedIn,
    dev.to, Product Hunt, YouTube Short), `launch-week.md`, `content-plan.md`
    (8 compounding blog post outlines), `drip-channels.md` (11 awesome-lists,
    9 newsletter targets, Discord / Slack etiquette), `social-cadence.md`
    (Bluesky / X weekly rhythm), and `measurement.md` (the 5 numbers to watch
    each Friday).

  No SDK surface or runtime changes — safe to land before any launch week.

- Updated dependencies [d4d6933]
  - @mushi-mushi/cli@0.5.2

## 0.5.1

### Patch Changes

- 6e01dc7: Ship `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md` inside every published tarball, and enable npm provenance (sigstore-signed build attestation) for every publishable package. Both changes target package-health signals surfaced by Snyk (`security.snyk.io/package/npm/<name>`) and Socket (`socket.dev/npm/package/<name>`):
  - **Community files in-tarball.** Snyk and Socket only credit community signals when the files are shipped inside the npm tarball, not when they live at the monorepo root. A pre-commit guard (`scripts/sync-community-files.mjs --check`) and the `pnpm release` script now auto-sync from the canonical root copies to prevent drift.
  - **`publishConfig.provenance: true` everywhere.** The Release workflow already set `NPM_CONFIG_PROVENANCE=true` at the job level, but per-package `publishConfig` is the explicit signal Socket reads for its Supply Chain score. `@mushi-mushi/cli`, `create-mushi-mushi`, and `mushi-mushi` already had it; the remaining 20 publishable packages now match.
  - **`.github/FUNDING.yml`** points at GitHub Sponsors so the repo exposes a funding signal to scanners and the GitHub UI.

  No runtime behaviour changes. No breaking changes for consumers.

- Updated dependencies [6e01dc7]
  - @mushi-mushi/cli@0.5.1

## 0.5.0

### Minor Changes

- 18572f7: **Security + UX hardening sweep for the installer trio.**

  Security:
  - `~/.mushirc` is now written with mode `0o600` on Unix. On load, existing files written with looser permissions are proactively chmod'd down so upgrading users are not exposed to other local users on a shared box.
  - Package-manager install no longer uses `shell: true`. We resolve the platform-specific executable (`npm.cmd` on Windows, `npm` elsewhere) and spawn with `shell: false`, closing the door on future shell-metacharacter injection if arbitrary arg forwarding is ever added.
  - Credentials pasted into the wizard are sanitized (stripped of surrounding quotes, whitespace, and CR/LF/NUL) and validated against `^proj_[A-Za-z0-9_-]{10,}$` / `^mushi_[A-Za-z0-9_-]{10,}$` before they're written to disk. Prevents `.env` injection via newlines in a pasted secret.
  - `--endpoint` URLs now require `https://` except for localhost / `.local` / link-local addresses. Typo'd `http://` endpoints are rejected instead of silently exfiltrating the API key.
  - All three published packages now declare `publishConfig.provenance: true` (belt-and-suspenders with the existing `NPM_CONFIG_PROVENANCE=true` in CI) so the npm page shows the verified-publisher badge on every release.
  - New `.github/workflows/security.yml` runs CodeQL (security-extended) + `pnpm audit --prod --audit-level=high` on every PR and weekly via cron.

  UX:
  - `mushi --version` now reports the real package version instead of the stale hardcoded `0.3.0`.
  - Launcher & create-mushi-mushi gained `--version`, `--cwd`, `--endpoint`, `--skip-test-report`, and a non-TTY bail-out that errors clearly instead of hanging on `@clack/prompts` in CI.
  - End-of-wizard "Send a test report now?" prompt closes the loop: the user sees their first classified bug in the console without leaving the terminal.
  - `.gitignore` detection now covers the common patterns (`.env*.local`, `.env.*.local`, `*.local`, `*.env*`) so the "not gitignored" warning stops crying wolf.
  - Monorepo / sub-package support via `--cwd <path>` forwarded from the shims.
  - Error handler on the shims now hints at `DEBUG=mushi` for stack traces and links to the issue tracker.
  - Dead `writeFileSync(readFileSync(...))` round-trip in `writeEnvFile` removed.

  Housekeeping:
  - `funding` field (`https://github.com/sponsors/kensaurus`) added to all three packages.
  - New `./version` subpath export on `@mushi-mushi/cli`.
  - Shared `FRAMEWORK_IDS` / `isFrameworkId` exported from `@mushi-mushi/cli/detect` so the three-file duplicate of the framework list no longer has to be kept in sync.
  - Integration tests for the shims (`--help`, `--version`, unknown framework, unknown flag, non-TTY bail-out) and permission-mode tests for `~/.mushirc`.

### Patch Changes

- Updated dependencies [18572f7]
  - @mushi-mushi/cli@0.5.0

## 0.4.0

### Minor Changes

- fc5c58e: **One-command setup wizard + npm discoverability sweep.**
  - **`@mushi-mushi/cli` `0.3.0`**: New `mushi init` command — interactive wizard built on `@clack/prompts` that auto-detects framework (Next, Nuxt, SvelteKit, Angular, Expo, Capacitor, plain React/Vue/Svelte, vanilla), package manager (npm/pnpm/yarn/bun), installs the right SDK, writes env vars with the right prefix (`NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `VITE_`), warns when `.env.local` isn't gitignored, and prints the framework-specific snippet. Idempotent: never overwrites existing `MUSHI_*` env vars. Exposes new `./init` and `./detect` subpath exports for downstream packages.
  - **`mushi-mushi` `0.3.0` (NEW, unscoped)**: One-command launcher — `npx mushi-mushi` runs the wizard. Gives the SDK a single brand entry point on npm so users don't have to know to look under `@mushi-mushi/*` first.
  - **`create-mushi-mushi` `0.3.0` (NEW)**: `npm create mushi-mushi` — same wizard via the standard npm-create convention.
  - **All 16 published packages**: keyword sweep — every package now ships `mushi-mushi` plus its framework-specific terms (`react`, `next.js`, `vue`, `nuxt`, `svelte`, `sveltekit`, `angular`, `react-native`, `expo`, `capacitor`, `ionic`, etc.) plus product terms (`session-replay`, `screenshot`, `shake-to-report`, `sentry-companion`, `error-tracking`, `ai-triage`) for npm search ranking.
  - **All SDK READMEs**: discoverability cross-link header at the top — points users to the wizard and to every other framework SDK so people who land on `@mushi-mushi/react` can find `@mushi-mushi/vue` and vice-versa.
  - **Root README**: quick-start now leads with `npx mushi-mushi`, with the manual install path documented as the fallback. Packages table gains a row for the launcher.

### Patch Changes

- Updated dependencies [fc5c58e]
  - @mushi-mushi/cli@0.4.0
