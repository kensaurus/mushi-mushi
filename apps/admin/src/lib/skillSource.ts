/**
 * The skills repo the console suggests as a project's first skill source: the
 * kenji skills pack. Every console string that names it reads this constant.
 *
 * The server's copy is DEFAULT_SKILL_SOURCE in
 * packages/server/supabase/functions/_shared/skill-catalog.ts (this app's
 * tsconfig cannot import it); skillSource.test.ts fails when the two differ.
 *
 * No imports: scripts/build-console-knowledge.mjs loads navRegistry, which
 * reads this, under plain Node.
 */
export const DEFAULT_SKILL_SOURCE = 'kensaurus/skills'
