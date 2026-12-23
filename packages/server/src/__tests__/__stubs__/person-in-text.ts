/**
 * FILE: person-in-text.ts
 * PURPOSE: A report text that repeats a made-up person's e-mail address and
 *          phone number, and the check that a prompt holds neither.
 */
import { expect } from 'vitest'

const EMAIL = 'jo@shop.example'
const PHONE = '+1 415-555-0134'

/** `text`, followed by the person's contact details. */
export const withPerson = (text: string) => `${text} Reported by ${EMAIL}, ${PHONE}.`

/** Each named text arrived, without the person's contact details. */
export function expectNoPerson(prompt: string, ...texts: string[]) {
  expect(prompt).not.toContain(EMAIL)
  expect(prompt).not.toContain('555-0134')
  for (const t of texts) expect(prompt).toContain(`${t} Reported by [REDACTED_EMAIL], [REDACTED_PHONE].`)
}
