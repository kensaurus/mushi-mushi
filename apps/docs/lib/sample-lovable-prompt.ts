/**
 * The sample fix prompt for a chat builder (Lovable, Bolt), on /demo/diagnosis.
 *
 * It is the console builder's prompt (data/sample-fix-prompt.json, pinned by
 * apps/admin/.../fixPrompt.sample.test.ts) without what a chat builder cannot
 * do: the suggested test goes, and the closing says what a real prompt asks a
 * chat builder for. The notice at the top (a sample, change nothing) stays.
 * The pinned prompt itself is never changed here.
 */

const CLOSING = [
  '## When you are done',
  'Nothing to do: this is a sample. Do not change anything in this project.',
  'A real prompt ends by asking for the smallest fix, then for plain words about what changed, so you can check the preview before you publish.',
].join('\n')

export function lovableFixPrompt(fixPrompt: string): string {
  const cut = fixPrompt.indexOf('\n## When you are done')
  const body = (cut >= 0 ? fixPrompt.slice(0, cut) : fixPrompt)
    // "Add a test that …." as its own sentence in the suggested fix.
    .replace(/[^\S\n]*Add a test\b[^.\n]*\./g, '')
    .trimEnd()
  return `${body}\n\n${CLOSING}\n`
}
