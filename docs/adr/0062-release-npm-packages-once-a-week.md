# 0062. Release the npm packages once a week

Status: Accepted 2026-11-14 by the owner (delegated to the lead); the weekly release day and the
48 h wait were ended by the owner on 2026-12-30 (last amendment). Date: 2026-11-14

Related: `docs/DEPLOYMENT.md` §1.1, `.github/workflows/release.yml`
(unchanged by this ADR), ADR [0044](0044-release-trains-batch-approved-fixes.md)
(the same batching idea for the apps' fix PRs), ADR
[0060](0060-one-package-for-users.md) (one package for users), the owner's
CI-cost rule "release in big batches" (2026-10-01).

## Context

Every merged Changesets version PR publishes. In practice the version PR was
merged whenever a batch of fixes landed, often several times a day. From
2026-10-15 to 2026-11-13 (30 days, `npm view <pkg> time`):

| Package | Publishes |
| --- | --- |
| `@mushi-mushi/cli` | 26, on 16 different days, up to 4 in one day |
| `@mushi-mushi/mcp` | 19 |
| `mushi-mushi` | 13 |
| `@mushi-mushi/core`, `@mushi-mushi/web` | 10 each |
| `@mushi-mushi/react` | 5 |

What that costs:

- **Download counts stop meaning anything.** Each new version is fetched by
  registry mirrors, security scanners and our own CI, so weekly downloads
  rise with the publish rate, not with users. The growth audit of
  2026-11-14 could not use npm downloads as a signal for that reason.
- **The registries see churn.** Each `@mushi-mushi/mcp` release republishes
  `server.json` to the official MCP registry, and the directories that index
  from it (Glama, PulseMCP and others) re-index. Four versions in a day reads
  as an unstable server.
- **Users get nagged.** `mushi upgrade`, the console's SDK freshness chips
  and the "Create Upgrade PR" button all flag a new version. A host app that
  follows them opens an upgrade PR several times a week.
- **Each release runs the whole publish job** (build, provenance, smoke
  test, registry sync) and a version-PR CI run on the shared runner.

## Decision

1. **One release a week, on Thursday (JST).** Changesets keep landing with
   each feature PR, as now. The "chore: version packages" PR collects them
   all week and is merged once, on Thursday in Japan time. `release.yml`
   does not change: it publishes when the version PR merges, as it does now.
2. **An out-of-band patch release only for:**
   - a security fix;
   - a published version that breaks installs or setup (`npx mushi-mushi`,
     `mushi init`, the MCP server failing to start);
   - a widget or SDK bug that stops reports from being sent or crashes the
     host app.

   The version PR's body says which of these applies. Anything else waits for
   release day.
3. **Target:** at most 5 publishes of any one package in 30 days, outside the
   exceptions. Check it with `npm view @mushi-mushi/cli time`.

## Rejected

- **Publishing on every merge (the status quo).** It produces the numbers
  above.
- **A scheduled workflow that dispatches the release.** It changes CI, and
  merging the version PR stays a human step, as the version-PR CI and the
  bot-trigger quirks in DEPLOYMENT.md §1.1 already need one.
- **Monthly releases.** Fixes users report would wait up to a month. Weekly
  keeps the report-to-fix loop short enough to be the product's promise.
- **A `next` dist-tag for every merge.** It is useful later, but it doubles
  the publish count now, which is the problem being fixed.

## Consequences

- A non-urgent fix reaches npm up to a week after it merges. The changelog
  for each release is larger and easier to read.
- The MCP registry entry, the SDK version matrix and the docs version pins
  move once a week.
- DEPLOYMENT.md §1.1's "Release cadence" note states the Thursday (JST)
  release day.

## Amendment 2026-12-05: every version soaks 48 h as a `-next` prerelease

Owner, 2026-12-05: Mushi has public users, so a version must run on Mushi's own
machines before it reaches them, as a prerelease on `next`, for 48 hours, and
move to `latest` with the lead's sign-off.

- **Soak build.** While the version PR is open, a push to `master` that changes a
  published package or a changeset publishes that PR's versions as snapshots,
  `X.Y.Z-next.<datetime>` (`.changeset/config.json` `snapshot`:
  `useCalculatedVersion`, `{tag}.{datetime}`), with `changeset publish --tag
  next --no-git-tag`. Nothing is committed. A prerelease number is used, not a
  stable number under the `next` tag, because npm's `^` ranges and jsDelivr's
  `@1` URL (the console's script tag) never pick a prerelease.
- **Promotion** is still merging the version PR on release day. `release.yml`
  refuses to publish to `latest` unless the newest `-next` build of each version
  is 48 hours old (`scripts/npm-soak.mjs --check`). The repo variable
  `NPM_SOAK_OVERRIDE` (the reason) lets one urgent release through.
- **Pre mode was rejected.** `changeset pre enter next` commits prerelease
  versions, and `version-packages` then writes them into the root `.mcp.json`
  pin, the docs version pins and the SDK matrix, which public users copy and
  which would point at versions that exist only on `next`.
- This replaces "A `next` dist-tag for every merge" under Rejected: soak builds
  go only to `next`, and the 5-publishes-in-30-days target counts `latest`.
- **Rollback** of `latest` is `npm dist-tag add <pkg>@<previous> latest` by a
  maintainer (CI has no dist-tag access under trusted publishing).

## Amendment 2026-12-30: release on demand, no waiting time

Owner, 2026-12-30: "no need to wait for the 48 hours anymore - lets remove that rules", and:
"open source library like lazycow and mushi should release update on demand quickly. to increase
user reach and engagement please."

- **No release day and no 48 h wait.** The version PR merges as soon as something useful for users
  is ready and its checks are green. This replaces Decision 1 to 3 and the 2026-12-05 amendment's
  wait. `release.yml` no longer refuses a young version, and `NPM_SOAK_OVERRIDE` is gone.
- **Why.** People waited days for a fix that was finished: on 2026-12-30 a release that stops
  reports from being lost was held only by the clock.
- **The `-next` previews stay**, for trying a risky change in a real app. Nothing waits for them.
- **What still guards a release:** the version PR's checks, `release.yml`'s own build and tests
  before it publishes, and pointing `latest` back at the previous version.
- **What gets worse.** A fault no test sees reaches users without two days on our own machines
  first. Download counts rise with each version, so they say less about the number of users.
