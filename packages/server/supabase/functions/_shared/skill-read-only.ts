// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/skill-read-only.ts
 * PURPOSE: Which skill-pipeline steps only read (skill-audit-steps.ts). Alone, so api-ext (skills.ts)
 *          bundles only this and not the audit prompt (upload budget). Pure.
 */

const READ_ONLY_PREFIXES = ['audit-', 'plan-'] as const
const READ_ONLY_CATEGORIES = new Set(['audit', 'plan'])

/** Does this skill only read? Its slug (audit-*, plan-*), its catalog category, or an explicit flag. */
export function isReadOnlySkill(slug: string, opts: { category?: string | null; readOnly?: boolean | null } = {}): boolean {
  if (opts.readOnly === true) return true
  const s = slug.trim().toLowerCase()
  if (READ_ONLY_PREFIXES.some((p) => s.startsWith(p))) return true
  return !!opts.category && READ_ONLY_CATEGORIES.has(opts.category.trim().toLowerCase())
}
