/**
 * FILE: outbound-text.ts
 * PURPOSE: Text from a report or a model, as words, before it goes into a
 *          Markdown message on another service (GitHub, Linear, Sentry,
 *          Teams). A picture in such text becomes "[Picture not shown: alt]".
 *          Links, lists, tables and code stay.
 *
 * Use it on the parts Mushi did not write, never on a whole message: Mushi's
 * own template keeps its tags and markers. Call it last, after every other
 * change to the text (masking, cutting, escaping).
 *
 * Two steps. The first writes the words. The second needs no parsing: it puts
 * a space into what is left of a picture or a tag ("! [", "< img"), also
 * inside code, so the result reads the same on every service.
 *
 * Dependency-free on purpose. It is copied byte for byte to
 * packages/cli/src/commands/outbound-text.ts, packages/ux/src/outbound-text.ts
 * and packages/agents/src/outbound-text.ts; the parity test
 * (packages/server/src/__tests__/untrusted-fence-parity.test.ts) fails when
 * the copies differ.
 */

/** Code as it usually looks: kept readable, so a snippet that names `<img>` still says so. */
const CODE_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/

/** Attributes of a tag, quoted values included. Bounded, so a long run of open tags stays cheap. */
const ATTRS = `(?:"[^"]{0,2000}"|'[^']{0,2000}'|[^'">]){0,1000}`
const PICTURE_TAG_RE = new RegExp(`<(?:img|image|input)(?=[\\s/>])(${ATTRS})>`, 'gi')
const WRAPPER_TAG_RE = new RegExp(`</?(?:picture|source)(?=[\\s/>])${ATTRS}>`, 'gi')
const ALT_RE = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i

/** Longest label or address read as one picture; anything longer is left to the second step. */
const MAX_PART = 2000

function pictureWords(alt: string | null | undefined): string {
  const words = String(alt ?? '')
    .replace(/[[\]<>`\\!]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
  return words ? `[Picture not shown: ${words}]` : '[Picture not shown]'
}

/** The index after the bracket that closes the one at `from`, or -1. Escaped characters are skipped. */
function closeOf(text: string, from: number, open: string, close: string): number {
  let depth = 0
  const end = Math.min(text.length, from + MAX_PART)
  for (let i = from; i < end; i++) {
    const c = text[i]
    if (c === '\\') i++
    else if (c === open) depth++
    else if (c === close && --depth === 0) return i + 1
  }
  return -1
}

/** Names the text gives an address to (`[name]: address`), lower case. */
function definedNames(text: string): Set<string> {
  return new Set([...text.matchAll(/^[ \t>]*\[([^\]\n]{1,200})\]:/gm)].map((m) => m[1]!.trim().toLowerCase()))
}

/** Markdown pictures as words: `![alt](address)`, `![alt][name]` and, for a name with an address, `![name]`. */
function markdownPictures(text: string, names: ReadonlySet<string>): string {
  let out = ''
  let at = 0
  for (;;) {
    const start = text.indexOf('![', at)
    if (start < 0) return out + text.slice(at)
    const label = closeOf(text, start + 1, '[', ']')
    const next = label < 0 ? '' : text[label]
    // `![1, 2].includes(x)` is code, not a picture: the second step spaces it.
    if (label < 0 || (next !== '(' && next !== '[' && !names.has(text.slice(start + 2, label - 1).trim().toLowerCase()))) {
      out += `${text.slice(at, start)}! [`
      at = start + 2
      continue
    }
    const target = next === '(' ? closeOf(text, label, '(', ')') : next === '[' ? closeOf(text, label, '[', ']') : -1
    out += text.slice(at, start) + pictureWords(text.slice(start + 2, label - 1))
    at = target < 0 ? label : target
  }
}

function writeWords(text: string): string {
  const names = definedNames(text)
  return text
    .split(CODE_RE)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : markdownPictures(
            part
              .replace(PICTURE_TAG_RE, (_tag, attrs: string) => {
                const alt = ALT_RE.exec(attrs)
                return pictureWords(alt?.[1] ?? alt?.[2] ?? alt?.[3])
              })
              .split(WRAPPER_TAG_RE)
              .join(''),
            names,
          ),
    )
    .join('')
}

/** Characters a reader does not see; some services drop them. */
const UNSEEN = '[\\u00ad\\u200b-\\u200f\\u2060\\ufeff]*'
const PICTURE_START_RE = new RegExp(`!(?=${UNSEEN}\\[)`, 'g')
const TAG_START_RE = new RegExp(`<(?=${UNSEEN}[A-Za-z/!?])`, 'g')
/** What may keep its `<`: a tag with no attributes (`<br>`, `<Button>`, `</b>`) and a plain web address. */
const PLAIN_TAG_RE = /^<\/?([A-Za-z][A-Za-z0-9.-]*)\s*\/?>/
const PLAIN_LINK_RE = /^<https?:\/\/[^\s<>]*>/i
/** Tags whose content is not text, so they never stay, even without attributes. */
const NOT_TEXT = new Set(['style', 'script', 'svg', 'math', 'iframe', 'template', 'textarea', 'title', 'xmp', 'noscript', 'noembed', 'noframes', 'plaintext'])
/** Code fences GitHub draws instead of showing as code. */
const DRAWN_FENCE_RE = /((?<!`)`{3,}(?!`)|(?<!~)~{3,}(?!~))(?=[^\S\n]*(?:(?:mermaid|geojson|topojson|stl|math)\b|[^\s`]{0,200}[&\\]))/gi

function breakStarts(text: string): string {
  return text
    .replace(DRAWN_FENCE_RE, '$1text ')
    .replace(PICTURE_START_RE, '! ')
    .replace(TAG_START_RE, (_lt, at: number, whole: string) => {
      const rest = whole.slice(at, at + MAX_PART)
      const tag = PLAIN_TAG_RE.exec(rest)
      return (tag && !NOT_TEXT.has(tag[1]!.toLowerCase())) || PLAIN_LINK_RE.test(rest) ? '<' : '< '
    })
}

/** `text` with every picture as words. Safe on text it has already changed. */
export function textOnly(text: string | null | undefined): string {
  // Control characters go first: some services drop them.
  return breakStarts(writeWords(String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')))
}
