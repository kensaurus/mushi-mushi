/**
 * @vitest-environment jsdom
 *
 * An agent's question is drawn (a quote and a Paused mark), not printed inside a stock sentence
 * (owner 2026-12-08: "text wall"). Answers that say what to do keep their sentence.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentQuestion, agentQuestionParts, REPEATED_NOTE, RepeatedAnswer, repeatedAnswerText } from './AgentQuestion'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const reason = 'The transactions list and the add screen are in this repo, and the report never names one control.'
const asked = `The coding agent needs your decision: "${reason}"`

describe('agentQuestionParts', () => {
  it('draws a plain question, and marks it paused once the same answer came twice', () => {
    expect(agentQuestionParts({ line: asked, agent_verdict: 'needs_human', agent_reason: reason })).toEqual({ quote: reason, paused: false })
    expect(agentQuestionParts({ line: `${asked} ${REPEATED_NOTE}`, agent_verdict: 'needs_human', agent_reason: reason, agent_repeated: true })).toEqual({ quote: reason, paused: true })
  })

  it('keeps the sentence when the answer says what to do, or when an older server sent no flag', () => {
    expect(agentQuestionParts({ line: 'The coding agent says this is already fixed. Check it, then close the bug.', agent_verdict: 'already_fixed', agent_reason: 'Done on main.' })).toBeNull()
    expect(agentQuestionParts({ line: `${asked} ${REPEATED_NOTE}`, agent_verdict: 'needs_human', agent_reason: reason })).toBeNull()
    expect(agentQuestionParts({ line: asked, agent_verdict: undefined, agent_reason: reason })).toBeNull()
  })
})

describe('repeatedAnswerText', () => {
  const done = 'The coding agent says this is already done. Check its notes, then close the bug with them as the evidence.'
  it('keeps an answer that says what to do, without the repeat sentence the Paused mark replaces', () => {
    expect(repeatedAnswerText({ line: `${done} ${REPEATED_NOTE}`, agent_verdict: 'needs_human', agent_repeated: true })).toBe(done)
  })
  it('is null when the answer was not repeated, or an older server sent no flag', () => {
    expect(repeatedAnswerText({ line: done, agent_verdict: 'needs_human', agent_repeated: false })).toBeNull()
    expect(repeatedAnswerText({ line: `${done} ${REPEATED_NOTE}`, agent_verdict: 'needs_human' })).toBeNull()
    expect(repeatedAnswerText({ line: `${done} ${REPEATED_NOTE}`, agent_verdict: undefined, agent_repeated: true })).toBeNull()
  })
})

describe('AgentQuestion', () => {
  let root: Root
  let host: HTMLDivElement
  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('shows the quote and the Paused mark, and keeps the whole sentence for screen readers', () => {
    const full = `${asked} ${REPEATED_NOTE}`
    act(() => root.render(<AgentQuestion quote={reason} paused fullLine={full} />))
    expect(host.querySelector('q')!.textContent).toBe(reason)
    expect(host.querySelector('[data-testid="agent-question-paused"]')!.textContent).toContain('Paused')
    expect(host.querySelector('.sr-only')!.textContent).toBe(full)
  })

  it('draws a repeated "already done" answer as its sentence plus the Paused mark', () => {
    const text = 'The coding agent says this is already done.'
    const full = `${text} ${REPEATED_NOTE}`
    act(() => root.render(<p><RepeatedAnswer text={text} fullLine={full} /></p>))
    expect(host.querySelector('[data-testid="agent-question-paused"]')).not.toBeNull()
    expect(host.querySelector('.sr-only')!.textContent).toBe(full)
    expect(host.querySelector('[aria-hidden="true"]')!.textContent).toBe(`${text} `)
  })
})
