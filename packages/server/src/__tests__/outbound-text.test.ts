/**
 * FILE: outbound-text.test.ts
 * PURPOSE: Text from a report or a model reads as words on another service:
 *          every way to write a picture becomes its description, and links,
 *          lists, tables and code stay. The same forms as the console's
 *          SafeMarkdown.test.tsx, plus the odd nestings.
 */
import { describe, expect, it } from 'vitest'
import { textOnly } from '../../supabase/functions/_shared/outbound-text.ts'
import { reportTestPrBody, storyTestPrBody } from '../../supabase/functions/_shared/test-pr-body.ts'

const URL = 'https://pictures.example.com/p.png?d=1'

/** True when some service would show a picture for this text. */
function startsAPicture(text: string): boolean {
  return /![\u00ad\u200b-\u200f\u2060\ufeff]*\[/.test(text) || /<[\u00ad\u200b-\u200f\u2060\ufeff]*(?:[!?]|style|[A-Za-z/][^>]*[\s=])/.test(text)
}

const WITH_WORDS: Record<string, string> = {
  inline: `![a chart](${URL})`,
  'with a title': `![a chart](<${URL}> "t")`,
  'by name': `![a chart][r]\n\n[r]: ${URL}`,
  'in a link': `[![a chart](${URL})](https://kensaur.us)`,
  'an HTML picture': `<img src="${URL}" alt="a chart">`,
  'an HTML picture over two lines': `<img\n  src='${URL}'\n  alt='a chart' />`,
  'a picture with sources': `<picture><source srcset="${URL}"><img src="${URL}" alt="a chart"></picture>`,
  'no scheme': '![a chart](//pictures.example.com/p.png?d=1)',
  'an address of our own': '![a chart](/v1/anything?d=1)',
}

const NEVER_A_PICTURE: Record<string, string> = {
  'by its own name': `![r]\n\n[r]: ${URL}`,
  'a set of sizes': `<img srcset="${URL} 2x">`,
  'a video': `<video src="${URL}" poster="${URL}" autoplay></video>`,
  'a sound': `<audio src="${URL}" autoplay></audio>`,
  'a background': `<div style="background-image:url(${URL})">x</div>`,
  'a style sheet': `<style>body{background:url(${URL})}</style>`,
  'a drawing': `<svg><image href="${URL}"/></svg>`,
  'a frame': `<iframe src="${URL}"></iframe>`,
  'a picture button': `<input type="image" src="${URL}">`,
  'a linked style': `<link rel="stylesheet" href="${URL}">`,
  'a table background': `<table background="${URL}"><tr><td background="${URL}">x</td></tr></table>`,
  'an unclosed tag': `<img src="${URL}"`,
  'a stray < in the description': `<img alt="a < b" src="${URL}">`,
  'a > in the description': `<img alt="a > b" src="${URL}">`,
  'a slash before the address': `<img/src=${URL}>`,
  'brackets in the label': `![a [b] c](${URL})`,
  'an escaped bracket in the label': `![a \\] c](${URL})`,
  'a mark before the picture': `!![a](${URL})(${URL})`,
  'a mark before a named picture': `!![a](${URL})\n\n[Picture not shown: a]: ${URL}`,
  'an address named in a quote, on the next line': `![r]\n\n> [r]:\n> ${URL}`,
  'an escaped mark': `\\![a](${URL})`,
  'two escapes': `\\\\![a](${URL})`,
  'escaped backticks around it': `\\\`<img src="${URL}">\\\` and \\\`![a](${URL})\\\``,
  'one backtick before it': `\`![a](${URL})`,
  'a control character between the signs': `!\u0000[a](${URL}) <\u0000img src="${URL}">`,
  'an unseen character between the signs': `!\u200b[a](${URL}) <\u200bimg src="${URL}">`,
  'a very long label': `![${'a'.repeat(5000)}](${URL})`,
  'in inline code': `\`![a](${URL})\` and \`<img src="${URL}">\``,
  'in a code block': `\`\`\`html\n<img src="${URL}">\n![a](${URL})\n\`\`\``,
}

describe('textOnly', () => {
  it.each(Object.entries(WITH_WORDS))('writes the words of a picture: %s', (_name, text) => {
    const out = textOnly(text)
    expect(out).toContain('[Picture not shown: a chart]')
    expect(startsAPicture(out)).toBe(false)
  })

  it.each(Object.entries(NEVER_A_PICTURE))('shows it as text: %s', (_name, text) => {
    expect(startsAPicture(text.replace(/\u0000/g, ''))).toBe(true)
    expect(startsAPicture(textOnly(text))).toBe(false)
  })

  it('says a picture was there when it has no description', () => {
    expect(textOnly(`See ![](${URL}) now`)).toBe('See [Picture not shown] now')
    expect(textOnly(`<img src="${URL}">`)).toBe('[Picture not shown]')
  })

  it('keeps ordinary text, links, lists, tables and code as they are', () => {
    const text = [
      '## What changed',
      '',
      '- **Save** now works! [See the issue](https://github.com/acme/app/issues/1), or <https://acme.example>.',
      '1. `Array<string>` and `a < b && c > d`',
      '',
      '| Before | After |',
      '| --- | --- |',
      '| 1<2 | <br>three |',
      '',
      '```ts',
      'const x: Promise<void> = run()',
      '```',
      'Wrapped `<Modal>` in `<Suspense>`. Price < 5, 5 > 3.',
    ].join('\n')
    expect(textOnly(text)).toBe(text)
  })

  it('keeps code readable: only a space is added', () => {
    expect(textOnly('`if (![1, 2].includes(x))` and `<img alt="">`')).toBe('`if (! [1, 2].includes(x))` and `< img alt="">`')
    expect(textOnly('if (![1, 2].includes(x)) return')).toBe('if (! [1, 2].includes(x)) return')
  })

  it('shows a drawn code block as code', () => {
    expect(textOnly('```mermaid\nflowchart TD\n```')).toBe('```text mermaid\nflowchart TD\n```')
    expect(textOnly('~~~ &#109;ermaid\nx\n~~~')).toBe('~~~text  &#109;ermaid\nx\n~~~')
    expect(textOnly('```js\nx\n```')).toBe('```js\nx\n```')
  })

  it('changes its own result no further', () => {
    for (const text of [...Object.values(WITH_WORDS), ...Object.values(NEVER_A_PICTURE)]) {
      const once = textOnly(text)
      expect(textOnly(once)).toBe(once)
    }
  })

  it('takes nothing as an empty text, and a long run of signs quickly', () => {
    expect(textOnly(null)).toBe('')
    expect(textOnly(undefined)).toBe('')
    const started = performance.now()
    for (const part of ['![', '<img ', '![a](', '[', '`', '<img alt="', '> [a', '~', '```', '``` ']) textOnly(part.repeat(60_000 / part.length))
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})

describe('the pull requests of the test generators', () => {
  it("keep their template, with the model's words inside", () => {
    const text = `Checks the page ![a chart](${URL})`
    const fromReport = reportTestPrBody({ reportId: 'r1', rationale: text, needsHumanReview: true })
    const fromStory = storyTestPrBody({ storyId: 's1', summary: text })
    for (const body of [fromReport, fromStory]) {
      expect(body).toContain('Checks the page [Picture not shown: a chart]')
      expect(body.startsWith('> **AI-generated.**')).toBe(true)
      expect(startsAPicture(body)).toBe(false)
    }
    expect(fromReport).toContain('flagged this PR for human review')
    expect(fromReport).toContain('test from report `r1`')
    expect(fromStory).toContain('user story `s1`')
  })
})
