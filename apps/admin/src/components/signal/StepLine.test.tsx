/**
 * @vitest-environment jsdom
 *
 * A step nobody has reached never looks done, and the line names the step it stands at.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import { reachedStep, StepLine, stepLineInWords, type LineStep } from './StepLine'

const doc = (el: ReactElement) => new DOMParser().parseFromString(renderToStaticMarkup(el), 'text/html')
const step = (id: string, status: LineStep['status'], word?: string): LineStep => ({ id, label: `Step ${id}`, status, word })

describe('StepLine', () => {
  const steps = [step('a', 'passed'), step('b', 'cancelled'), step('c', 'waiting', 'Waits for you'), step('d', 'idle')]

  it('names the step it has reached, past done and left-out steps', () => {
    expect(reachedStep(steps)).toBe(2)
    expect(stepLineInWords(steps)).toBe('step 3 of 4, Step c: Waits for you')
    expect(reachedStep([step('a', 'passed'), step('b', 'passed')])).toBe(1)
    expect(stepLineInWords([step('a', 'failed'), step('b', 'idle')])).toBe('step 1 of 2, Step a: Failed')
  })

  it('draws the line solid only up to that step', () => {
    const d = doc(<StepLine label="Fix and ship" steps={steps} />)
    expect([...d.querySelectorAll('[data-joint]')].map((j) => j.getAttribute('data-joint'))).toEqual(['done', 'done', 'ahead'])
    expect(d.querySelector('[data-testid="step-line"]')?.getAttribute('aria-label')).toBe('Fix and ship: step 3 of 4, Step c: Waits for you')
  })

  it('with names, marks the current step and gives every mark its word', () => {
    const d = doc(<StepLine label="Fix and ship" steps={steps} names />)
    expect(d.querySelectorAll('[aria-current="step"]')).toHaveLength(1)
    expect(d.querySelector('[aria-current="step"]')?.textContent).toBe('Step c')
    expect([...d.querySelectorAll('[role="img"]')].map((m) => m.getAttribute('aria-label'))).toEqual(['Passed', 'Cancelled', 'Waits for you', 'Idle'])
  })

  it('says when a step was reached, only where a time is known', () => {
    const at = new Date(Date.now() - 2 * 3_600_000).toISOString()
    const d = doc(<StepLine label="Report" names steps={[{ ...step('a', 'passed'), at }, step('b', 'waiting')]} />)
    const [sent, answered] = [...d.querySelectorAll('li')].map((li) => li.textContent)
    expect(sent).toMatch(/^Step a.*2/)
    expect(answered).toBe('Step b')
    const marks = doc(<StepLine label="Report" steps={[{ ...step('a', 'passed'), at }, step('b', 'waiting')]} />)
    expect([...marks.querySelectorAll('[data-status][title]')].map((m) => m.getAttribute('title')?.includes(','))).toEqual([true, false])
  })

  it('draws nothing without steps', () => {
    expect(renderToStaticMarkup(<StepLine label="Empty" steps={[]} />)).toBe('')
  })
})
