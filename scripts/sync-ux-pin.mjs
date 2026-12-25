#!/usr/bin/env node
/**
 * FILE: scripts/sync-ux-pin.mjs
 * PURPOSE: `mushi ux` runs @mushi-mushi/ux through npx, on the range written in
 *          packages/cli/src/commands/ux.ts. This writes that range from the version in
 *          packages/ux/package.json, so a CLI always runs the ux it is released with:
 *            0.8.2                  -> ^0.8.0 (any 0.8.x; a 0.x caret stays in one minor)
 *            0.8.0-next.2026...     -> that build exactly (no plain range takes a prerelease)
 *
 *          Runs in `pnpm version-packages` and in `pnpm release:next`, right after
 *          `changeset version`. scripts/check-release-version.mjs runs it on every PR.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PIN_FILE = 'packages/cli/src/commands/ux.ts'
const PIN_LINE = /^(export const UX_PACKAGE = )'[^']*'$/gm

/** Pure. The npx spec for this ux version. */
export function uxPin(version) {
  const m = /^(\d+)\.(\d+)\.\d+(-[\w.]+)?$/.exec(version)
  if (!m) throw new Error(`packages/ux/package.json version "${version}" is not semver`)
  return `@mushi-mushi/ux@${m[3] ? version : `^${m[1]}.${m[2]}.0`}`
}

/** Pure. The source with the pin written; throws when it does not hold exactly one. */
export function withUxPin(source, pin) {
  const found = source.match(PIN_LINE)?.length ?? 0
  if (found !== 1) throw new Error(`${PIN_FILE}: expected one UX_PACKAGE line, found ${found}`)
  return source.replace(PIN_LINE, `$1'${pin}'`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const pin = uxPin(JSON.parse(readFileSync(resolve(ROOT, 'packages/ux/package.json'), 'utf8')).version)
  const path = resolve(ROOT, PIN_FILE)
  const source = readFileSync(path, 'utf8')
  const next = withUxPin(source, pin)
  if (next !== source) writeFileSync(path, next, 'utf8')
  console.log(`✓ ${PIN_FILE}: ${pin}${next === source ? ' (already)' : ''}`)
}
