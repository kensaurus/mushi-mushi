/**
 * FILE: packages/server/supabase/functions/_shared/same-commit.ts
 * PURPOSE: Whether two commit SHAs name the same commit, apart from the recipe's drift rules
 *          (recipe-drift.ts), which pass it on. A report's deploy state needs only this; importing it
 *          from there uploaded those rules with `api`. No imports here (edge-accidental-imports.test.ts).
 */

/** Two commit SHAs name the same commit (a short SHA of 7+ characters matches its full form). */
export function sameCommit(a: string, b: string): boolean {
  const x = a.trim().toLowerCase()
  const y = b.trim().toLowerCase()
  if (x.length < 7 || y.length < 7) return x === y
  return x.startsWith(y) || y.startsWith(x)
}
