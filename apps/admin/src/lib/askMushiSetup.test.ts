/**
 * FILE: apps/admin/src/lib/askMushiSetup.test.ts
 * PURPOSE: Which messages Ask Mushi sends as a wish for the app's settings (ADR 0170), and what stays
 *          an ordinary question. A missed wish costs one line ("type /setup"); a question sent as a
 *          wish would lose its answer, so questions come first here.
 */
import { describe, expect, it } from 'vitest'
import type { AskMushiMessage } from './askMushiTypes'
import { readSetupMessage, setupOf } from './askMushiSetup'

const user = (content: string): AskMushiMessage => ({ id: content, role: 'user', content })
const said = (status: string, over: Partial<AskMushiMessage> = {}): AskMushiMessage => ({ id: status, role: 'assistant', content: 'x', setup: { status } as never, ...over })

describe('a wish', () => {
  it.each([
    'make the bug button green, on the left, and tell me on Slack when a fix is ready',
    'Make the button green',
    'can you move the widget to the top left?',
    'Please use a dark theme for the feedback button',
    'tell me when a fix is ready',
    'only tell me about serious bugs',
    'Stop the weekly summary',
    "don't send alerts for small bugs",
    'Change the text on the report button to "Need help?"',
    'I want the alerts only from high severity',
    'call the assistant Bo',
    'call the fix branches bugfix/number',
    "I'd like the button in blue",
    'The button is hard to see, make it green',
    'only alert us if a serious bug comes in',
  ])('%s', (text) => {
    expect(readSetupMessage(text, [])).toEqual({ wish: text, asked: false })
  })

  it('"/setup" in front always makes it one, whatever the words are', () => {
    expect(readSetupMessage('/setup ボタンを緑にして', [])).toEqual({ wish: 'ボタンを緑にして', asked: false })
    expect(readSetupMessage('/SETUP\nwarm look', [])).toEqual({ wish: 'warm look', asked: false })
  })

  it.each(['/setup', ' /setup ', 'set it up for me', 'Please set up my app', 'configure everything for me.', 'set this up'])('"%s" says nothing yet, so the choices come first', (text) => {
    expect(readSetupMessage(text, [])).toEqual({ wish: null, asked: false })
  })
})

describe('an ordinary question', () => {
  it.each([
    'Why is the button green for some people?',
    'How do I change the button colour?',
    'What alerts are on?',
    'Which reports mention the button on the left?',
    'Is Slack connected?',
    'Explain the alerts on this page',
    'tell me when this bug was reported',
    'Send this report to Slack',
    'What is new today?',
    'Summarize this page',
    'make a list of the open bugs',
    'I never get alerts',
    'The widget only shows on desktop',
    'My notifications never arrive',
    'We need help, the feedback button is on the left and covers the menu',
    "Slack doesn't tell me when a fix is ready",
    'I want to know which alerts are on',
    '/setupfoo',
    '/tldr make it short',
    '',
  ])('%s', (text) => {
    expect(readSetupMessage(text, [])).toBeNull()
  })
})

describe('the answer to our question', () => {
  it('goes back with the wish it belongs to, and no second question may follow', () => {
    expect(readSetupMessage('Green', [user('another colour'), said('ask')])).toEqual({ wish: 'another colour. Green', asked: true })
    expect(readSetupMessage('Green', [user('/setup another colour'), said('ask')])).toEqual({ wish: 'another colour. Green', asked: true })
  })

  it('after the choices it is the wish itself', () => {
    expect(readSetupMessage('warmer', [user('set it up for me'), said('start')])).toEqual({ wish: 'warmer', asked: false })
  })

  it('on top of a plan it changes that plan', () => {
    expect(readSetupMessage('actually blue', [user('make the button green'), said('plan')])).toEqual({ wish: 'actually blue', asked: false })
    expect(readSetupMessage('no, on the right', [user('x'), said('plan')])).toEqual({ wish: 'no, on the right', asked: false })
  })

  it('a question or thanks in between is no answer', () => {
    for (const text of ['What does severity mean?', 'why?']) expect(readSetupMessage(text, [user('another colour'), said('ask')])).toBeNull()
    for (const text of ['thanks', 'Thank you!', 'ok', 'great']) expect(readSetupMessage(text, [user('x'), said('plan')])).toBeNull()
    expect(readSetupMessage('hello', [user('x'), said('plan'), user('y'), { id: 'a', role: 'assistant', content: 'an ordinary answer' }])).toBeNull()
  })
})

describe('what came back', () => {
  it('reads the stored part of a message, and drops what it does not know', () => {
    expect(setupOf({ setup: { status: 'plan', approvalId: 'a1', already: ['Colour', 3], stays: ['members', 'gone'] } })).toEqual({ status: 'plan', approvalId: 'a1', already: ['Colour'], stays: ['members'] })
    expect(setupOf({ kind: 'answer' })).toBeNull()
    expect(setupOf(null)).toBeNull()
  })
})
