/**
 * FILE: packages/server/supabase/functions/_shared/check-config-paths.ts
 * PURPOSE: Which changed files configure the repo's own checks, shared by the
 *          verify gate (fix-verify.ts protectedGate) and the quality gate's
 *          risk list (quality-gate.ts). Pure, no imports.
 */

/**
 * Lint, type-check and ratchet config (2026-12-05): a PR that edits one can
 * silence the very check that would have failed it, by turning a rule off,
 * loosening `strict`, ignoring a file in knip or raising a stored baseline.
 * By name, at any depth. Screenshot baselines are images and stay with the
 * snapshot line limit.
 */
const CHECK_CONFIG_NAME_RE =
  /^(?:eslint\.config\.[^/]+|\.eslintrc(?:\.[^/]+)?|\.eslintignore|tsconfig(?:\.[^/]+)?\.json|jsconfig(?:\.[^/]+)?\.json|knip\.(?:json|jsonc|config\.[^/]+|ts|js)|\.knip\.jsonc?|biome\.jsonc?|\.stylelintrc(?:\.[^/]+)?|stylelint\.config\.[^/]+|oxlint(?:rc)?\.json|\.oxlintrc\.json|dependency-cruiser\.[^/]+|\.dependency-cruiser\.[^/]+|\.size-limit(?:\.[^/]+)?|[^/]*baseline[^/]*\.(?:json|jsonc|ya?ml|txt|toml))$/i

/** A lint, type-check or ratchet config file by its name (see CHECK_CONFIG_NAME_RE). */
export function isCheckConfigPath(path: string): boolean {
  const p = path.replaceAll('\\', '/')
  return CHECK_CONFIG_NAME_RE.test(p.slice(p.lastIndexOf('/') + 1))
}
