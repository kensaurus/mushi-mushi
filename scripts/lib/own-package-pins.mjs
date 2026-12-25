/**
 * FILE: scripts/lib/own-package-pins.mjs
 * PURPOSE: Versions of our own packages written as text in what we ship (an npx spec, a
 *          template's package.json). pnpm keeps `workspace:` ranges right; nothing keeps these.
 *          On 2026-12-25 the version PR raised ux to 0.8.0 while the CLI still ran ^0.7.0.
 *          scripts/check-release-version.mjs asks this after the version step, on every PR.
 */

/** Shipped text: sources, templates and MCP configs under packages/, without tests and changelogs. */
export function holdsPins(file) {
  if (!/^packages\/[^/]+\/(?:src\/.+|templates\/.+|mcp\.json|README\.md)$/.test(file)) return false
  if (/(?:^|\/)__(?:tests|fixtures)__\//.test(file) || /\.test\.[cm]?[jt]sx?$/.test(file)) return false
  return /\.(?:[cm]?[jt]sx?|json|md)$/.test(file)
}

/** Pure. Does npm take `version` for this spec (`^1.2.3`, `^0.39`, `1.2.3`)? */
export function takes(spec, version) {
  const base = spec.replace(/^\^/, '')
  if (base === version) return true
  if (!spec.startsWith('^') || version.includes('-') || base.includes('-')) return false
  const [major, minor = 0, patch = 0] = base.split('.').map(Number)
  const [vMajor, vMinor, vPatch] = version.split('.').map(Number)
  if (vMajor !== major) return false
  if (major === 0) return vMinor === minor && vPatch >= patch
  return vMinor > minor || (vMinor === minor && vPatch >= patch)
}

const VERSION = String.raw`(\^?\d+\.\d+(?:\.\d+(?:-[\w.]+)?)?)`
// '@mushi-mushi/ux@^0.7.0' (an npx spec; one in backticks is prose about an old version), and "mushi-mushi": "^1.35.0" (a template's dependency).
const PINS = [
  new RegExp(String.raw`['"](@mushi-mushi\/[a-z0-9-]+|mushi-mushi)@${VERSION}['"]`, 'g'),
  new RegExp(String.raw`"(@mushi-mushi\/[a-z0-9-]+|mushi-mushi)"\s*:\s*"${VERSION}"`, 'g'),
]

/**
 * Pure. Pins that do not take the version the release makes.
 * @param {Array<{ file: string, text: string }>} files
 * @param {Record<string, string>} versions package name -> version
 */
export function stalePins(files, versions) {
  return files.flatMap(({ file, text }) =>
    PINS.flatMap((re) => [...text.matchAll(re)])
      .filter(([, name, spec]) => Object.hasOwn(versions, name) && !takes(spec, versions[name]))
      .map(([, name, spec]) => `${file}: ${name}@${spec}, but the release makes ${versions[name]}`),
  )
}
