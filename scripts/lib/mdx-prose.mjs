/**
 * FILE: scripts/lib/mdx-prose.mjs
 * PURPOSE: Turn a docs `.mdx` page into plain Markdown for the generated LLM
 *          surfaces (llms-full.txt, llms-ctx.txt, public/llm-md/**).
 *
 * Fenced code is copied verbatim (see mapOutsideCodeFences). The prose between
 * fences loses its MDX-only syntax:
 *   - `import … from '…'` / `export …` statements, including multi-line
 *     `import {\n  A,\n  B,\n} from '…'` blocks that a one-line regex missed;
 *   - `{/* … *\/}` comments;
 *   - `<CheckOffer>` with its words: the free check may be off;
 *   - lines that are only a shared sentence, such as `{QUICKSTART_ONE_KEY_CALLOUT}`
 *     or `<Lede>{QUICKSTART_HUB_LEDE}</Lede>`, become that sentence when the
 *     caller passes it (sharedSentences);
 *   - other lines that are only an expression, such as `{CLOUD_INTRO.lead}`, go:
 *     the braces are all an agent would see;
 *   - JSX tags, removed to a fixpoint (strip-markup.mjs);
 *   - lines left holding only brackets and punctuation (`)}`, `]}`, `},`)
 *     once a multi-line JSX prop or `.map()` has lost its tags.
 */

import { mapOutsideCodeFences, stripMarkupToFixpoint } from './strip-markup.mjs'

/** `import …` through its `from '…'` clause; never crosses a blank line. */
const IMPORT_STATEMENT = /^import\s(?:[^;\n]|\n(?!\s*\n))*?\sfrom\s+['"][^'"\n]+['"][ \t]*;?[ \t]*$/gm
/** Side-effect import: `import './x.css'`. */
const BARE_IMPORT = /^import\s+['"][^'"\n]+['"][ \t]*;?[ \t]*$/gm
const EXPORT_LINE = /^export\s+(?:default\s+)?(?:const|function|class)\s.*$/gm
/**
 * Words about the free check, which the site shows only while that check is on
 * (apps/docs/lib/check-offer.ts). These files cannot ask, so they leave them out.
 */
const CHECK_OFFER = /[ \t]*<CheckOffer>[\s\S]*?<\/CheckOffer>/g
const MDX_COMMENT = /\{\/\*[\s\S]*?\*\/\}/g
/** A line that is nothing but `{expr}` groups — identifiers and member access only. */
const EXPRESSION_ONLY_LINE = /^[ \t]*\{[A-Za-z_$][\w$.]*\}(?:[ \t]+\{[A-Za-z_$][\w$.]*\})*[ \t]*$/gm
/** A line that is one shared sentence: `{NAME}` or `<Lede>{NAME}</Lede>`. */
const SENTENCE_LINE = /^([ \t]*)(<Lede>)?\{([A-Z][A-Z0-9_]*)\}(?:<\/Lede>)?[ \t]*$/gm
/** `export const NAME = 'one plain string'` in a copy module. */
const SENTENCE_CONST = /^export const ([A-Z][A-Z0-9_]*) =\s*'((?:[^'\\\n]|\\.)*)'/gm

/**
 * The plain-string constants of a copy module (apps/docs/lib/public-copy.ts),
 * by name. Pages show them as `{NAME}`.
 *
 * @param {string} tsSource
 * @returns {Map<string, string>}
 */
export function sharedSentences(tsSource) {
  return new Map([...tsSource.matchAll(SENTENCE_CONST)].map((m) => [m[1], m[2].replace(/\\(.)/g, '$1')]))
}

/**
 * A line of nothing but brackets, commas and semicolons: residue of a stripped
 * multi-line JSX expression. Markdown never needs one (`|---|`, `---` and a
 * bare blockquote `>` are deliberately outside the class).
 */
const PUNCTUATION_ONLY_LINE = /^[ \t]*[{}()[\],;]+[ \t]*$/gm
/**
 * A `{ident.map(...)}` (or similar) that starts a line and runs to EOF.
 * Changelog-style MDX leaves this after JSX tags are stripped.
 */
const MAP_EXPRESSION_TAIL = /\n[ \t]*\{[A-Za-z_$][\w$.]*\.map\([\s\S]*$/

/**
 * An inline code span on one line: a run of backticks, text, the same run.
 * Docs write placeholders there (`Mushi report: <id>`), and the tag stripper
 * read `<id>` as a tag and dropped it, so the generated page told an agent to
 * write "Mushi report: " with nothing after it.
 */
const INLINE_CODE = /(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/g
/** Stand-in for a held inline code span; NUL never appears in docs source. */
const HELD = /\u0000(\d+)\u0000/g

/**
 * Apply `transform` to prose with every inline code span held out, then put
 * the spans back verbatim, as mapOutsideCodeFences does for fenced blocks.
 *
 * @param {string} prose
 * @param {(s: string) => string} transform
 */
function mapOutsideInlineCode(prose, transform) {
  const spans = []
  const held = prose.replace(INLINE_CODE, (span) => `\u0000${spans.push(span) - 1}\u0000`)
  return transform(held).replace(HELD, (_, i) => spans[Number(i)])
}

/**
 * Plain-Markdown body of an MDX page. Keeps front matter (agents read `title`
 * and `description` from it), code fences and inline code; strips MDX syntax
 * from prose.
 *
 * @param {string} src
 * @param {Map<string, string>} [sentences] from sharedSentences
 * @returns {string}
 */
export function mdxToPlainMarkdown(src, sentences = new Map()) {
  return mapOutsideCodeFences(src, (text) => mapOutsideInlineCode(text, (prose) =>
    stripMarkupToFixpoint(
      prose
        .replace(MDX_COMMENT, '')
        .replace(CHECK_OFFER, '')
        .replace(IMPORT_STATEMENT, '')
        .replace(BARE_IMPORT, '')
        .replace(EXPORT_LINE, '')
        .replace(SENTENCE_LINE, (line, indent, lede, name) => {
          if (sentences.has(name)) return indent + sentences.get(name)
          if (lede) throw new Error(`<Lede>{${name}}</Lede>: no plain string with that name`)
          return line
        })
        .replace(EXPRESSION_ONLY_LINE, ''),
    ).replace(PUNCTUATION_ONLY_LINE, '')
      .replace(MAP_EXPRESSION_TAIL, ''),
  ))
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
