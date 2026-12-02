# 0086. Native config keys a plugin never reads are bugs, and native errors get a playbook

Status: Accepted 2026-12-02 by team-lead (Claude) under the owner's request
("make sure it can be fixed easily via mushi too please in the future").
Date: 2026-12-02

Related: ADR [0038](0038-known-vulnerability-findings-are-bugs.md) (known holes
are bugs; vuln-watch's daily pass, which this rides), ADR
[0039](0039-better-models-make-mushi-better.md) (facts are code, judgement is
the model's), ADR [0050](0050-code-read-audit.md) (the local code-audit lane,
not used here), ADR [0065](0065-code-audit-root-cause-identity.md) (one open
report per root cause), ADR [0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md)
(the diagnosis is the product). Code: `_shared/native-config/` (pure:
`config-parse.ts`, `plugin-facts.ts`, `tarball.ts`, `check.ts`),
`_shared/native-config-db.ts` (the run), `_shared/native-error-playbook.ts`,
`_shared/vuln-watch-db.ts` (the call), migration
`20261202190000_native_config_check.sql`. Tests:
`native-config.test.ts`, `native-config-run.test.ts`,
`native-error-playbook.test.ts`.

## Context

For three weeks before 2026-12-02, native Google Sign-In in glot.it's Android
app failed on every device: 22 tries, 11 users, 0 successes, `ApiException 10`
(`DEVELOPER_ERROR`). Mushi had the Sentry issue (GLOT-IT-EC, titled "Error:
Something went wrong"; the code sat only in the event's `extra.code`) and never
found the cause. An agent blamed the SHA-1 in Google Cloud, which was right all
along.

The cause was one line of `capacitor.config.ts`:
`plugins.GoogleAuth.serverClientId`. The installed
`@codetrix-studio/capacitor-google-auth@3.4.0-rc.4` reads, on Android,
`androidClientId`, then `clientId`, then a placeholder string resource. It
never reads `serverClientId` there. iOS does read it, so the key looked right.

Two gaps: nothing compared an app's native config with what the installed
plugin version reads, and nothing told the diagnosis that "ApiException 10"
has a short, ordered list of causes, with the code-side ones checked before
the cloud consoles.

## Decision

1. **A config key the installed native plugin never reads is a bug.** It is
   filed as a normal report, `source = 'native_config'` (kind `check`),
   status `classified`, confidence 1, no model call. The title says what is
   wrong in plain words. The body cites the config line, the keys the plugin
   reads with file:line at that version (unpkg links), and the fix.
2. **Facts from the published package, never from a clone's node_modules.**
   The run reads `registry.npmjs.org/<name>/<version>` and the tarball, checks
   its sha512 against `dist.integrity`, and keeps only the native sources,
   .d.ts and JS. The facts are cached in `native_plugin_facts` by
   name@version@facts_version and never refetched. Only package names and
   versions leave Mushi. A package that is not on the public registry is
   unknown.
3. **Static reads only.** The config is never run. A small scanner reads the
   `plugins` object literal, including keys inside conditional spreads.
   Plugin ids follow Capacitor's rules: `@CapacitorPlugin(name)`, else the
   class's simple name (PluginHandle), and `CAP_PLUGIN` / `jsName` on iOS.
   A config read is a literal key on `getConfig()`, on a variable or
   parameter holding it, on Kotlin's `config`, on `getConfigValue`, or on
   another plugin's block (`getPluginConfiguration("Keyboard")`, read by
   core's SystemBars). Plugin-call data (`call.getString`) is not config.
   @capacitor/android and @capacitor/ios are always read.
4. **Only confident findings; anything unsure is "unknown", never filed.**
   Not decidable: an opaque `plugins` block or plugin value; no package, or
   two, registering the id on a platform; a computed key or `getConfigJSON()`
   anywhere in that platform's plugin sources; a computed cross-plugin lookup
   in any package; the key appearing as a string literal anywhere in that
   platform's sources. Only a platform the app ships counts: a native project
   beside the config, or, when the repo keeps none, the installed
   @capacitor/android or @capacitor/ios. Two kinds of finding:
   - `unread_everywhere`: no platform reads the key, and the package's JS
     never names it (a typo, or a key from another plugin or version).
   - `unread_on_platform`: a platform ignores the key while reading another
     key with the same role (the same trailing words, at least three in all:
     `serverClientId` ~ `androidClientId`, `clientId`), another platform does
     read it, the key names no other platform (`ios…`), the plugin's own docs
     do not mark it for another platform only, and the config does not
     already set the same-role key. A key read on one platform by design
     (`PushNotifications.presentationOptions`) is never flagged.
5. **Home: vuln-watch's daily pass.** It already reads the tree and the
   lockfiles at the default-branch head for every app with a repo, holds a
   lease, and files classified reports under a daily cap. A second pass over
   the tree would double the GitHub reads. Rejected homes: the local
   code-audit lane (ADR 0050 is a model proposing and a check confirming; it
   only runs where someone runs a worker), setup gaps (status lines about
   Mushi's own setup, not bugs), and recipe-collector Phase 2 (gate findings,
   not reports, and a 60 s budget). The check's failure is logged and
   recorded on the run (`summary.native_config`), never a failed
   vulnerability run.
6. **Lifecycle.** One open report per app, plugin and key (`pattern_key =
   native_config:<plugin>:<key>`, a partial unique index); at most 5 new a
   day. A report a person dismissed is never filed again. A fixed one that
   comes back reopens. An open one closes as fixed, with the sha, when a run
   reads its config and decides the plugin: the key is gone, the config now
   sets the same-role key, or the installed plugin now reads it. A config
   that could not be read leaves it open.
7. **A known-error playbook, versioned, in code.** `native-error-playbook.ts`
   maps native SDK error signatures to their meaning and an ordered list of
   checks:
   - Google Sign-In ApiException 10, 8 and 7, and status 12500 and 12501;
   - Credential Manager;
   - Apple sign-in 1000 and 1001;
   - RevenueCat configuration and purchase-not-allowed, and the billing-config
     log from an old Play Store;
   - Firebase without its config file;
   - expo-secure-store's "User interaction is not allowed".

   Code-side checks come first: an open `native_config` finding for the
   plugin is step 1. Cloud-console checks come after, with the console's own
   URL and never an invented id. Each entry cites its sources and the date
   they were checked. A signature that is user behaviour or a device limit
   (sign-in cancelled, Play Store too old) says so. The diagnosis and fix
   stages call `nativeErrorPlaybookSection()`; the text is labelled as data,
   not instructions.

## Rejected

- Running `capacitor.config.ts` (or `npx cap config`) to read the final
  config: it executes repo code, and it reads `.env` files.
- A model reading the plugin source to decide: the facts are mechanical, and
  ADR 0039 keeps facts in code.
- Flagging every key one platform does not read: glot.it alone sets three
  platform-only keys by design.
- Expo config plugins (yen-yen, help-her-take-photo): their options are read
  by JavaScript at prebuild, a different mechanism. Not covered; a later ADR.
