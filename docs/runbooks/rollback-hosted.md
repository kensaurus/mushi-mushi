# Roll back a Mushi Mushi release

Use this when a release harms people: the console or the API fails, agents act
wrongly on customers' repositories, or the SDK misbehaves on customers' sites.
Stop the harm first (step 1). Then put the previous code back (steps 2 to 6).
Fix forward only when the rollback is done.

Every release PR carries a rollback note (template at the end). It names the
previous good commit of each surface, so you do not have to look it up while
something is on fire.

## 1. Stop the harm (console, about a minute)

Console: **Mushi Mushi health > Safety stops** (ADR 0092). Each switch needs a reason and
is audited.

| What is going wrong | Switch | Who |
|---|---|---|
| Agents write bad fixes | Coding agents (and New fixes) | the app's owner or admin |
| Mushi merges or reverts wrongly | Merges | the app's owner or admin |
| AI calls run away or misbehave | AI calls | the app's owner or admin |
| Any of these on every app | the same switches under **Platform** | the Mushi operator only |
| The SDK widget breaks customers' sites | **Widget on your sites** (this app, or every app for the operator) | owner/admin; operator for every app |

The widget switch (ADR 0122) reaches a site on its next page load, after at
most about 6 minutes: `/v1/sdk/config` may be cached for 60 s, plus
stale-while-revalidate for 300 s. It works only in SDK versions that know the
switch (`@mushi-mushi/web` 1.42.0 and later, whose CHANGELOG says "Widget
switch"). Older versions keep running: move the npm tag back instead (step 4).

If the console itself is down, these SQL fallbacks do the same thing. Run them
in the Supabase SQL editor as an operator, and write the reason:

```sql
select public.safety_set_switches(null, '<operator user id>', true, true, true, false, '<reason>');  -- platform: fix, dispatch, merge
select public.safety_set_widget_switch(null, '<operator user id>', true, null, '<reason>');          -- platform: widget off, all versions
```

## 2. Edge functions (the API and every worker)

1. Find the last good commit. Use the release PR's rollback note, or the
   deploy history:
   ```bash
   gh run list -R kensaurus/mushi-mushi --workflow deploy-edge-functions.yml --status success --limit 5 --json headSha,createdAt
   ```
   A run that skipped itself as stale also shows as success but deployed
   nothing: its log says "Skipping the deploy". Check the run before you trust
   its commit.
2. Hold the nightly full deploy, so it does not put master back tonight:
   ```bash
   gh variable set EDGE_DEPLOY_HOLD --body true -R kensaurus/mushi-mushi
   ```
3. Deploy every function from that commit:
   ```bash
   gh workflow run deploy-edge-functions.yml -R kensaurus/mushi-mushi --ref master -f ref=<good sha>
   ```
   With `ref` set, the run deploys `api` first and `api-repo` last. A release
   goes the other way round. The older `api` serves the routes that a later
   release moved out of it, and the older `api-repo` does not have them: put
   back in the release order, those routes answer 404 until `api` is back (73
   seconds in the full deploy of 2026-12-23). `api-more` comes back before
   `api-work`, which serves the local workers and upkeep since 2026-12-25. A
   commit from before that has no `api-work`: the live one stays and gets no
   more requests once `api` and `api-more` are back. If `api` fails, the run stops and
   has changed no other function: fix the cause and run it again.

   Fallback, if the run's "Deploy order" notice does not start with `api`:
   cancel it, deploy `api` alone, wait until that run is green, then deploy the
   rest.
   ```bash
   gh workflow run deploy-edge-functions.yml -R kensaurus/mushi-mushi --ref master -f ref=<good sha> -f function_name=api
   ```
4. Check: the run is green (its `/health` smoke fails the job on a non-200),
   and `/health` reports the good commit:
   ```bash
   curl -s https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api/health   # "version": "<good sha>"
   ```
5. Make it durable: open and merge a revert PR on master. After the next push
   deploy is green, remove the hold:
   `gh variable delete EDGE_DEPLOY_HOLD -R kensaurus/mushi-mushi`.

Supabase keeps no earlier function versions. A rollback redeploys a commit from
git, so the old code must still work with the database as it is now.
Migrations are additive first for that reason (step 5).

## 3. Console (mushi.kensaur.us)

```bash
gh workflow run deploy-admin.yml -R kensaurus/mushi-mushi --ref master -f ref=<good sha>
curl -s "https://mushi.kensaur.us/version.json?ts=$(date +%s)"   # the build of <good sha>
```

The console rebuilds from that commit. Its build number is lower than the bad
build's, which is expected. Then merge the revert PR on master, as in step 2.5.

## 4. npm packages (CLI, SDK, MCP)

Releases run 48 h as `X.Y.Z-next.<datetime>` builds on `next` and move to
`latest` after that soak (DEPLOYMENT.md, "Staged npm release"). A bad `-next`
build needs no rollback: the next soak build replaces it. To undo a promoted
version, a maintainer logged in to npm runs (CI has no dist-tag access under
trusted publishing):

```bash
npm view @mushi-mushi/<package> dist-tags
npm dist-tag add @mushi-mushi/<package>@<previous> latest
```

The script tag on customers' sites loads `@mushi-mushi/web@1` from jsDelivr,
which caches for up to 12 hours. After moving the tag, purge that file:
`curl -s https://purge.jsdelivr.net/npm/@mushi-mushi/web@1/dist/mushi.loader.global.js`.
Check which version it serves (`curl -sI` the same URL, header `x-jsd-version`).
If it still serves the bad version (jsDelivr may resolve `@1` to the highest
stable version, not to `latest`), publish a patch that reverts the change.

## 5. Database migrations

Each migration's header says whether it is additive and gives its down-path.
A correction migration (one that rewrites rows) keeps a snapshot table of the
rows it changed (for example `fix_attempts_pre_20261205300200`) and names the
restore statement in its header. Never drop a column in the same release that
stops using it. That is what keeps step 2 safe.

## 6. Self-host images

`publish-selfhost-images.yml` runs only when a release reaches `latest`. Move
`latest` back by dispatching it with the previous version:
`gh workflow run publish-selfhost-images.yml --ref master -f version=<previous>`.

## 7. After the rollback

- Turn the step 1 switches back off in the console, one at a time, with a
  reason, and watch Mushi Mushi health > Safety stops for an hour.
- Write what happened in the release PR, and in a changeset for each package
  that changed (`docs/CHANGELOG.md` is generated from them).

## Rollback note (paste into every release PR)

```markdown
### Rollback
- Edge functions: previous good <sha> (`gh workflow run deploy-edge-functions.yml --ref master -f ref=<sha>`, hold the nightly)
- Console: previous good <sha> (`gh workflow run deploy-admin.yml --ref master -f ref=<sha>`)
- Migrations in this release: <file>: additive / down-path <statement>
- npm: <package>@<previous> (`npm dist-tag add ... latest`), or "none, still on next"
- Customer-visible switches added: <name, default>; off by default / safer by default
```
