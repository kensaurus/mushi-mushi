import { describe, expect, it } from 'vitest'
import { bugStory, storyParts } from './bugStory'

const story = (title: string, summary: string | null, description = '') => bugStory({ title, summary, description }, title)

describe('what is going on, said once', () => {
  // Live on 2026-12-18: the panel said the deploy loop segfaulted twice, twice.
  it('drops the half of a summary that repeats the other half', () => {
    expect(
      story(
        'api-ext is at its upload budget (209 bytes of headroom)',
        'api-ext is nearly at its bundle-size budget and segfaulted during the local deploy loop twice. — The deploy loop segfaulted twice, with only 209 bytes of headroom left.',
      ),
    ).toBe('api-ext is nearly at its bundle-size budget and segfaulted during the local deploy loop twice.')
  })

  it('adds the description only when it says something new', () => {
    const summary = 'The pay button never submits when the cart holds a gift card.'
    expect(story('Pay button dead', summary, 'Pay button never submits with a gift card in the cart')).toBe(summary)
    expect(story('Pay button dead', summary, 'Console shows a timeout from Stripe after thirty seconds')).toBe(`${summary} Console shows a timeout from Stripe after thirty seconds.`)
  })

  it('says nothing when the title says it all, and keeps text with no spaces whole', () => {
    expect(story('Pay button dead', 'Pay button dead', 'The pay button is dead')).toBeNull()
    expect(story('Pay button dead', null)).toBeNull()
    expect(story('Pay button dead', '支払いボタンが反応しません')).toBe('支払いボタンが反応しません。')
  })

  it('starts with a capital when the title was cut off its front, and leaves a name as written', () => {
    expect(story('Checkout charges twice', 'Checkout charges twice — the second press sends another request')).toBe('The second press sends another request.')
    expect(story('Pay button dead', 'Pay button dead — useEffect runs again after every keystroke')).toBe('useEffect runs again after every keystroke.')
  })

  it('leaves the end of a code block closed', () => {
    const text = 'Take the right away in a migration:\n```sql\nrevoke execute on function f from anon;\n```'
    expect(story('Function open to everyone', null, text)).toBe(text)
  })
})

describe('a finding that opens with its title', () => {
  it('starts after it, and keeps a title that runs on in the same line', () => {
    expect(story('Reset deletes the chat', null, 'Reset deletes the chat\n\nThe crash screen calls the delete handler.')).toBe('The crash screen calls the delete handler.')
    expect(story('Reset deletes the chat', null, 'Reset deletes the chat when one message fails on a slow phone.')).toContain('when one message fails')
  })
})

describe('storyParts', () => {
  it('keeps paragraphs apart and takes the code out of the text', () => {
    expect(storyParts('Anyone can call it.\n\nHow to fix:\n```sql\nrevoke execute;\n```\nThen deploy.')).toEqual([
      { text: 'Anyone can call it.' }, { text: 'How to fix:' }, { code: 'revoke execute;', language: 'sql' }, { text: 'Then deploy.' },
    ])
  })

  it('leaves one paragraph, and code that was never closed, as text', () => {
    expect(storyParts('The pay button is dead.')).toEqual([{ text: 'The pay button is dead.' }])
    expect(storyParts('See ```sql\nselect 1')).toEqual([{ text: 'See' }, { text: 'sql\nselect 1' }])
  })
})
