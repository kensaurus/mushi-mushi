import { describe, expect, it } from 'vitest'

import { codeBox, collapsed, contextLine, linked, plain, richList, simplerBlocks, tableBlock } from '../../supabase/functions/_shared/slack-rich.ts'

describe('the plain version of a rich card', () => {
  it('is null when every Slack already knows the blocks', () => {
    expect(simplerBlocks([contextLine('x'), richList('New', [[plain('a')]]), codeBox('TypeError')])).toBeNull()
  })

  it('a table becomes lines with its links, a closed part is opened, a chart is left out, the rest stays', () => {
    const list = richList(null, [[plain('old')]])
    const out = simplerBlocks([
      contextLine('x'),
      tableBlock(['To look at', 'Seen'], [[linked('Slow <page> & co', 'https://s.test/1'), '5×'], ['Boom', '1×']]),
      { type: 'data_visualization' },
      collapsed('Cleared (1)', [list]),
    ]) as Array<Record<string, any>>
    expect(out.map((b) => b.type)).toEqual(['context', 'section', 'section', 'rich_text'])
    expect(out[1].text.text).toBe('*To look at  ·  Seen*\n<https://s.test/1|Slow &lt;page&gt; &amp; co>  ·  5×\nBoom  ·  1×')
    expect(out[2].text.text).toBe('*Cleared (1)*')
    expect(out[3]).toBe(list)
  })

  it('a long table becomes several sections and keeps every row', () => {
    const rows = Array.from({ length: 90 }, (_, i) => [linked(`Row ${i} ${'x'.repeat(60)}`, `https://s.test/${i}`), '1×'])
    const texts = (simplerBlocks([tableBlock(['A', 'B'], rows)]) as any[]).map((b) => b.text.text as string)
    expect(texts.length).toBeGreaterThan(1)
    expect(texts.every((t) => t.length <= 3000 && t.endsWith('  ·  1×'))).toBe(true)
    expect(texts.join('\n').split('\n')).toHaveLength(91)
  })
})

describe('tables and links', () => {
  it('lines numbers up on the right, never the first column or words', () => {
    const t = tableBlock(['App', 'Cost', 'When', 'Calls'], [['12', '<$0.01', 'Monday', '1,130'], ['b', '–', '3', '7×']]) as any
    expect(t.column_settings.map((c: any) => c.align)).toEqual([undefined, 'right', undefined, 'right'])
  })

  it('links only a web address, and an empty cell shows a dash', () => {
    expect(linked('x', 'javascript:alert(1)')).toEqual({ type: 'text', text: 'x' })
    expect(linked('x', null)).toEqual({ type: 'text', text: 'x' })
    expect((tableBlock(['A', 'B'], [['a', '']]) as any).rows[1][1].text).toBe('–')
  })
})
