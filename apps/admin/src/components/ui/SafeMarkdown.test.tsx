// @vitest-environment jsdom
/**
 * FILE: apps/admin/src/components/ui/SafeMarkdown.test.tsx
 * PURPOSE: Markdown the console did not write loads nothing by itself, in every
 *          way we know to write a picture, and no page bypasses the component.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { loadSafeMarkdown, SafeMarkdown } from './SafeMarkdown'

const URL = 'https://pictures.example.com/p.png?d=secret'
const FORMS: Record<string, string> = {
  inline: `![a chart](${URL})`,
  'with a title': `![a chart](<${URL}> "t")`,
  reference: `![a chart][r]\n\n[r]: ${URL}`,
  shortcut: `![r]\n\n[r]: ${URL}`,
  'inside a link': `[![a chart](${URL})](https://kensaur.us)`,
  'HTML img': `<img src="${URL}" alt="a chart">`,
  'HTML img, srcset only': `<img srcset="${URL} 2x">`,
  picture: `<picture><source srcset="${URL}"><img src="${URL}"></picture>`,
  'protocol-relative': '![a chart](//pictures.example.com/p.png)',
  'our own path': '![a chart](/v1/anything?d=secret)',
  video: `<video src="${URL}" poster="${URL}" autoplay></video>`,
  audio: `<audio src="${URL}" autoplay></audio>`,
  'CSS background': `<div style="background-image:url(${URL})">x</div>`,
  'style element': `<style>body{background:url(${URL})}</style>`,
  svg: `<svg><image href="${URL}"/></svg>`,
  iframe: `<iframe src="${URL}"></iframe>`,
  'input image': `<input type="image" src="${URL}">`,
  'link element': `<link rel="stylesheet" href="${URL}">`,
  'table background': `<table background="${URL}"><tr><td background="${URL}">x</td></tr></table>`,
}

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
beforeAll(async () => {
  await loadSafeMarkdown()
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
})
async function show(text: string): Promise<HTMLElement> {
  const box = document.createElement('div')
  root = createRoot(box)
  await act(async () => root!.render(<SafeMarkdown>{text}</SafeMarkdown>))
  return box
}

describe('SafeMarkdown', () => {
  it.each(Object.entries(FORMS))('loads nothing: %s', async (_name, text) => {
    const container = await show(`Before.\n\n${text}\n\nAfter.`)
    expect(container.textContent).toContain('After.')
    expect(container.querySelectorAll('img, picture, source, video, audio, svg image, iframe, object, embed, input[type=image], link, style')).toHaveLength(0)
    const html = container.innerHTML
    expect(html).not.toMatch(/(src|srcset|poster|background|style)="[^"]*pictures\.example/i)
  })

  it('says that a picture was left out, with its description', async () => {
    const container = await show(`See ![a chart](${URL}) here`)
    expect(container.textContent).toContain('See [Picture not shown: a chart] here')
  })

  it('keeps text, lists and web links', async () => {
    const container = await show('**Bold** and [our site](https://kensaur.us)\n\n- one\n- two')
    expect(container.querySelectorAll('li')).toHaveLength(2)
    expect(container.textContent).toContain('our site')
  })

  it('is the only file that imports streamdown', () => {
    const src = join(process.cwd(), 'src')
    const users = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => /import (?!type)[^\n]*from 'streamdown'/.test(readFileSync(join(src, f), 'utf8')))
      .map((f) => f.replace(/\\/g, '/'))
    expect(users).toEqual(['components/ui/SafeMarkdownBody.tsx'])
  })

  it('is the only file that asks for the engine', () => {
    const src = join(process.cwd(), 'src')
    const users = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => /(import|from)[ (]+['"][^'"]*SafeMarkdownBody['"]/.test(readFileSync(join(src, f), 'utf8')))
      .map((f) => f.replace(/\\/g, '/'))
    expect(users).toEqual(['components/ui/SafeMarkdown.tsx'])
  })
})
