// SPDX-License-Identifier: MIT
/**
 * Sign in to a web app with a test account, the same way every time, so a
 * Screens capture sees the pages a signed-in person sees. No model: code
 * finds the password form, fills it and submits it.
 *
 *   1. Open the app. No password field? Press the first visible "Sign in" /
 *      "Log in" link or button. An email-first form (email, then Continue,
 *      then the password) is filled one step at a time.
 *   2. Fill the email or user name field and the password, then submit the
 *      form (its submit button, else Enter).
 *   3. Signed in = no visible password field within 20 s, still on the app's
 *      own address.
 *
 * The account never reaches a log, an error or the page facts. A failure
 * says what the page showed, in plain words.
 */

import type { Locator, Page } from 'playwright'
import { gotoPatiently, settle } from './capture.js'
import type { GuardLog } from './guard.js'

/** A sign-in that did not work, with the reason a person can act on. */
export class SignInError extends Error {}

const SIGN_IN_TEXT_RE = /(^|[^a-z])(sign[\s-]?in|log[\s-]?in)([^a-z]|$)|ログイン|サインイン/i
const SIGNED_IN_WAIT_MS = 20_000

/** @internal Exported for tests. Pure: is this the text of a control that opens a sign-in form? Short labels only, never a sentence. */
export function isSignInControlText(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > 0 && t.length <= 40 && SIGN_IN_TEXT_RE.test(t) && !/sign\s?up|register|create/i.test(t)
}

/** What the page says about one visible text-like input. */
interface InputFacts {
  type: string
  autocomplete: string
  name: string
  id: string
}

/**
 * @internal Exported for tests. Pure: which input takes the account's email
 * or user name, or -1. An email field first, then an autocomplete hint, then
 * a name or id that says so, then the only plain text field.
 */
export function pickIdentifierField(inputs: readonly InputFacts[]): number {
  const lower = inputs.map((i) => ({ type: i.type.toLowerCase(), auto: i.autocomplete.toLowerCase(), named: `${i.name} ${i.id}`.toLowerCase() }))
  const byType = lower.findIndex((i) => i.type === 'email')
  if (byType >= 0) return byType
  const byAuto = lower.findIndex((i) => /\b(username|email)\b/.test(i.auto))
  if (byAuto >= 0) return byAuto
  const textLike = (t: string) => t === 'text' || t === '' || t === 'tel'
  const byName = lower.findIndex((i) => textLike(i.type) && /email|user|login|identifier|account/.test(i.named))
  if (byName >= 0) return byName
  const plain = lower.map((i, n) => (textLike(i.type) ? n : -1)).filter((n) => n >= 0)
  return plain.length === 1 ? plain[0]! : -1
}

const TEXT_INPUTS = 'input:not([type=hidden]):not([type=password]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=search])'

const visiblePassword = (page: Page): Locator => page.locator('input[type="password"]:visible')

async function identifierField(page: Page): Promise<Locator | null> {
  const fields = page.locator(`${TEXT_INPUTS}:visible`)
  const facts: InputFacts[] = []
  for (const el of await fields.all()) {
    facts.push(
      await el.evaluate((n) => {
        const i = n as HTMLInputElement
        return { type: i.getAttribute('type') ?? '', autocomplete: i.getAttribute('autocomplete') ?? '', name: i.getAttribute('name') ?? '', id: i.id ?? '' }
      }),
    )
  }
  const at = pickIdentifierField(facts)
  return at >= 0 ? fields.nth(at) : null
}

/** Submit the form `field` is in: its submit button, else a sign-in button, else Enter. */
async function submitFrom(page: Page, field: Locator): Promise<void> {
  const formSubmit = field.locator('xpath=ancestor::form[1]').locator('button[type=submit]:visible, input[type=submit]:visible, button:not([type]):visible')
  if ((await formSubmit.count()) > 0) {
    await formSubmit.first().click({ timeout: 5000 })
    return
  }
  for (const b of await page.locator('button:visible, [role=button]:visible').all()) {
    const text = (await b.innerText().catch(() => '')) || ''
    if (isSignInControlText(text) || /^(continue|next|submit|続ける|次へ)$/i.test(text.trim())) {
      await b.click({ timeout: 5000 })
      return
    }
  }
  await field.press('Enter')
}

/** Type into a field; a failure says which field, never what was typed. */
async function fillField(field: Locator, value: string, what: string): Promise<void> {
  try {
    await field.fill(value, { timeout: 10_000 })
  } catch {
    throw new SignInError(`the ${what} field could not be filled in.`)
  }
}

async function waitFor(check: () => Promise<boolean>, ms: number, page: Page): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check().catch(() => false)) return true
    await page.waitForTimeout(400)
  }
  return check().catch(() => false)
}

/** The guard held a write the sign-in needed: say where, never the path's query. */
function heldNote(guard: GuardLog | undefined, from: number): string {
  const held = (guard?.blocked ?? []).slice(from).filter((b) => b.method.toUpperCase() !== 'GET')
  if (!held.length) return ''
  let origin = ''
  try {
    origin = new URL(held[0]!.url).origin
  } catch {
    origin = 'another address'
  }
  return ` The sign-in request to ${origin} was held: only the app's own address and its sign-in service may be written to while signing in.`
}

/**
 * Sign `page` in at `url` with the account. Throws SignInError with the
 * reason when the page has no password form, or still shows one after the
 * submit. `guard` is the session's guard log, read only to explain a held request.
 */
export async function signIn(page: Page, url: string, account: { email: string; password: string }, guard?: GuardLog): Promise<void> {
  const origin = new URL(url).origin
  const heldFrom = guard?.blocked.length ?? 0
  await gotoPatiently(page, url)
  await settle(page).catch(() => undefined)

  if ((await visiblePassword(page).count()) === 0) {
    // A start page with a "Sign in" link or button.
    for (const c of await page.locator('a:visible, button:visible, [role=button]:visible, [role=link]:visible').all()) {
      const text = (await c.innerText().catch(() => '')) || (await c.getAttribute('aria-label').catch(() => '')) || ''
      if (!isSignInControlText(text)) continue
      await c.click({ timeout: 5000 }).catch(() => undefined)
      await settle(page).catch(() => undefined)
      break
    }
  }

  if ((await visiblePassword(page).count()) === 0) {
    // An email-first form: the email, then Continue, then the password.
    const first = await identifierField(page)
    if (!first) throw new SignInError(`there is no sign-in form at ${url}: no password field and no email field.`)
    await fillField(first, account.email, 'email')
    await submitFrom(page, first)
    if (!(await waitFor(async () => (await visiblePassword(page).count()) > 0, 10_000, page))) {
      throw new SignInError(`no password field at ${url} after the email step: the app may sign in by email link or with another provider only.${heldNote(guard, heldFrom)}`)
    }
  } else {
    const id = await identifierField(page)
    if (!id) throw new SignInError(`the sign-in form at ${url} has a password field but no email or user name field Mushi can tell apart.`)
    await fillField(id, account.email, 'email')
  }

  const password = visiblePassword(page).first()
  await fillField(password, account.password, 'password')
  await submitFrom(page, password)

  const signedIn = await waitFor(async () => (await visiblePassword(page).count()) === 0, SIGNED_IN_WAIT_MS, page)
  if (!signedIn) {
    throw new SignInError(`the password field was still there after signing in: the account may be wrong or the app asks for more (a code, a captcha).${heldNote(guard, heldFrom)}`)
  }
  let now: string
  try {
    now = new URL(page.url()).origin
  } catch {
    now = ''
  }
  if (now !== origin) throw new SignInError(`signing in left the app for ${now || 'another address'}; Mushi only signs in on the app's own pages.`)
  await settle(page).catch(() => undefined)
}
