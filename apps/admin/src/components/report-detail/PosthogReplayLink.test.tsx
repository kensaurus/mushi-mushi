/**
 * A report's metadata comes from whoever holds the app's public key, so only PostHog's own replay
 * address becomes a link (2026-12-26).
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { posthogReplayLink } from '../../lib/posthogReplayLink'
import { PosthogReplayLink } from './PosthogReplayLink'

const ID = '01a64ca8-1709-7093-8471-a1546dcc0001'
const LINK = `https://eu.posthog.com/project/phc_AbC123/replay/${ID}?t=95`

describe('posthogReplayLink', () => {
  it('finds the link under any key', () => {
    expect(posthogReplayLink({ plan: 'pro', posthogReplay: LINK })).toBe(LINK)
    const plain = `https://us.posthog.com/project/phc_AbC123/replay/${ID}`
    expect(posthogReplayLink({ replay: plain })).toBe(plain)
  })

  it('takes nothing else', () => {
    for (const bad of [
      '', ID, `http://eu.posthog.com/project/phc_a/replay/${ID}`, `https://eu.posthog.com.evil.example/project/phc_a/replay/${ID}`,
      `https://evilposthog.com/project/phc_a/replay/${ID}`, `https://eu.posthog.com@evil.example/project/phc_a/replay/${ID}`,
      `https://eu.posthog.com/project/phc_a/replay/${ID}?next=https://evil.example`, `javascript:alert(1)//${LINK}`, `${LINK}\n`, 7, null,
    ]) expect(posthogReplayLink({ posthogReplay: bad }), String(bad)).toBeNull()
    expect(posthogReplayLink(null)).toBeNull()
  })
})

describe('PosthogReplayLink', () => {
  it('opens in a new window and says the recording may be missing', () => {
    const html = renderToStaticMarkup(createElement(PosthogReplayLink, { href: LINK }))
    expect(html).toContain(`href="${LINK}"`)
    expect(html).toContain('noopener')
    expect(html).toContain('It may not be available')
  })
})
