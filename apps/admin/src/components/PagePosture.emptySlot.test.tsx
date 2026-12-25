/** @vitest-environment jsdom */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PagePosture } from './PagePosture'

const Nothing = () => null

describe('PagePosture with a slot that draws nothing', () => {
  it('hides the empty wrapper, so it takes no gap under the filled one', () => {
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(
      <PagePosture slots={[{ priority: 20, children: <p>Numbers</p> }, { priority: 30, children: <Nothing /> }]} />,
    )
    const posture = host.querySelector('[data-page-posture]')
    expect(posture?.textContent).toBe('Numbers')
    // The rule matches `:empty`: the wrapper of a slot that draws nothing must hold nothing at all.
    expect(posture?.className).toContain('[&>:empty]:hidden')
    expect(posture?.children).toHaveLength(2)
    expect(posture?.children[1]?.childNodes).toHaveLength(0)
  })
})
