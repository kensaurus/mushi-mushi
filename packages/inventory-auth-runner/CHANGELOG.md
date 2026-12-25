# @mushi-mushi/inventory-auth-runner

## 0.1.12

### Patch Changes

- 88e8778: A request whose plain JSON is not accepted on the way to the server is sent once more in the encoded form, as the CLI and the SDKs do. If that is not accepted either, the message says that your key is not the problem.

## 0.1.11

### Patch Changes

- 283ba4b: Republish: the 0.1.10 release never reached npm (the publish reported success, the registry answered 404). 0.1.11 carries the same code.

## 0.1.10

### Patch Changes

- bc8b169: The commands we show now name the package npx should fetch. The sign-in runner is `npx -p @mushi-mushi/inventory-auth-runner mushi-mushi-auth refresh`, and the CLI's upgrade note says `npx @mushi-mushi/cli@latest`.

## 0.1.9

### Patch Changes

- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.

## 0.1.8

### Patch Changes

- f318574: npm descriptions and READMEs now say who each package is for. To add Mushi Mushi to an app, install `mushi-mushi`; the integration and tooling packages say when you need them, and the SDK READMEs show the matching `mushi-mushi/<framework>` import. No code changes.

## 0.1.7

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.

## 0.1.6

### Patch Changes

- 15ba9ce: `refresh` now finds the scripted login where the inventory schema puts it, `app.auth`. It read a top-level `auth` that the schema never produces, so every real `inventory.yaml` failed with "no auth.scripted block". The README and docs examples now show `auth` inside `app`.
- 15ba9ce: A `js:./scripts/login.js` login script now loads from your project. The path was imported relative to the runner's own file inside `node_modules`, so it was never found. It now resolves against the folder of your local `inventory.yaml`: `--inventory <path>` or `MUSHI_INVENTORY_FILE`, default `./inventory.yaml` (the working directory). `refresh()` takes the same `inventoryFile` option.
- 271abb8: The npm pages link to each package's docs page, and their commands, flags and rule names match the current release. The eslint plugin and inventory packages describe what you get instead of internal pipeline names.

## 0.1.5

### Patch Changes

- 8378a94: - `auth-bootstrap` now reads the inventory from the API's `{ snapshot }` envelope, so it no longer always fails with "no `auth.scripted` block"; a project without a current inventory gets a clear error instead.

## 0.1.4

### Patch Changes

- f5e94ce: npm metadata. The author link on the npm page now points at an account that exists: the maintainer's GitHub profile, instead of a Bluesky handle that was never registered. The Node floor is `>=20.19.0`, the same as `@mushi-mushi/core`. The `funding` field is gone, because it pointed at a GitHub Sponsors page that is not enabled and `npm fund` listed a dead link.

## 0.1.3

### Patch Changes

- 4af54f0: Broaden npm keywords on the packages that had the thinnest discovery surface.

  The flagship packages carry 18–32 keywords; these twelve carried 4–9, which is
  what npm ranks package search on. Each now also carries the tail the
  well-indexed plugins already use (`bug-reporting`, `integration`) plus the
  category terms a reader would actually search for — `error-monitoring` and
  `crash-reporting` on the crash plugins, `chatops` and `alerting` on the chat
  plugins, `issue-tracker` and `issue-sync` on the tracker plugins.

  Metadata only; no runtime change. Keywords reach npm only on publish, so this
  needs a release to take effect.

## 0.1.2

### Patch Changes

- 8544e22: Publish these packages with npm provenance attestations. They were the last four published packages still missing `publishConfig.provenance: true`, so their tarballs shipped without the Sigstore build-provenance signature every other `@mushi-mushi/*` package carries. Adding it brings them in line with the rest of the workspace and lets consumers verify them via `npm audit signatures`. No runtime or API changes.

## 0.1.1

### Patch Changes

- 0c66aa9: Security hardening for the scripted-auth crawler runner.
  - Inline auth scripts now run a `validateInlineAuthScript` deny-list
    before reaching `new Function()`. Blocks `require(`, `import(`,
    `process.`, `eval(`, `Function(`, `child_process`, `fs.`, `net.`,
    `dns.`, `globalThis.process`, and dynamic-property access of these
    globals. Closes a sandbox-escape hole where a customer-supplied script
    could break out of the runner and read service-role secrets from
    `process.env`.
  - `pickSessionCookie` now filters analytics cookies (`_ga`, `_gid`,
    `_fbp`, `_gclid`, `__hssc`, `__hstc`, `__utm*`, `_pin_*`, `_pk_*`)
    from the candidate pool and prefers `httpOnly + secure`. Returns
    `null` when only ambiguous candidates exist (was: silently picked
    the first match), so the runner now declares “no session cookie
    detected” instead of pinning a tracking cookie as the auth proof.

  Adds the first vitest suite for this package (cookie-scoring matrix +
  five sandbox patterns).
