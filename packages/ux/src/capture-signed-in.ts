// SPDX-License-Identifier: MIT
/**
 * `mushi-ux capture --request-stdin --out <dir>`: a local worker's Screens
 * capture of a web app, signed in when the app has test accounts on.
 *
 * Two browsers, one after the other:
 *   1. Signing in (only with an account): a clean browser whose guard lets
 *      the app's own address, and a password sign-in to its auth service
 *      (`POST /auth/v1/token?grant_type=password`), be written to. Payments,
 *      third-party sign-in and public sign-up stay refused (guard.ts).
 *   2. The captures: a clean, read-only browser that starts from the cookies
 *      and storage step 1 left. No page capture can write to the app.
 *
 * Each page goes in `<dir>/pages/<page>/` as the scorecard writes it, with
 * the account's email and password replaced by placeholders in its facts;
 * `<dir>/build.json` says which address and build the pages show. Then the
 * worker runs `mushi-ux upload <dir> --platform web --source playwright`.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext } from 'playwright'
import { AUDIT_DEFAULT_ALLOW } from './audit.js'
import { gotoPatiently, openSession } from './capture.js'
import type { CaptureRequest } from './capture-request.js'
import { redact } from './fresh-eyes.js'
import { capturePage, readWebBuild, writeCapture } from './scorecard.js'
import { SignInError, signIn } from './sign-in.js'
import { webBuild, type UploadBuild } from './build-info.js'

/** Password sign-in on a GoTrue-style auth service (Supabase and others), on top of the app's own address. */
const SIGN_IN_ALLOW = ['POST /auth/v1/token?grant_type=password', ...AUDIT_DEFAULT_ALLOW]

interface CaptureRunResult {
  taken: number
  total: number
  failed: Array<{ path: string; reason: string }>
}

/** Take every page of the request into `out`. Throws SignInError when the account could not sign in. */
export async function runCaptureRequest(req: CaptureRequest, out: string, progress: (m: string) => void): Promise<CaptureRunResult> {
  mkdirSync(out, { recursive: true })
  const origin = new URL(req.url).origin
  const identity = req.account ? { email: req.account.email, password: req.account.password } : null

  let storageState: Awaited<ReturnType<BrowserContext['storageState']>> | undefined
  if (req.account) {
    const signing = await openSession({ headless: true, allow: SIGN_IN_ALLOW, policy: { writes: 'same-origin', appOrigins: [origin] } })
    try {
      const page = await signing.context.newPage()
      await page.setViewportSize(req.viewport)
      progress('signing in with the test account')
      await signIn(page, req.url, req.account, signing.guard)
      storageState = await signing.context.storageState({ indexedDB: true })
      progress('signed in')
    } finally {
      await signing.close()
    }
  }

  const session = await openSession({ headless: true, allow: [...AUDIT_DEFAULT_ALLOW], storageState })
  const result: CaptureRunResult = { taken: 0, total: req.pages.length, failed: [] }
  let build: UploadBuild = webBuild({ url: req.url })
  try {
    await session.warmUp(req.url, [new URL(req.url).pathname])
    const probe = await session.context.newPage()
    try {
      await gotoPatiently(probe, req.url)
      await probe.waitForTimeout(1500)
      if (req.account && (await probe.locator('input[type="password"]:visible').count()) > 0) {
        throw new SignInError('the app showed its sign-in form again when the pages were opened: the session did not carry over.')
      }
      build = await readWebBuild(probe, req.url).catch(() => build)
    } finally {
      await probe.close()
    }
    progress(`${req.pages.length} page(s) to capture at ${req.viewport.width}x${req.viewport.height}`)
    for (const p of req.pages) {
      const ctx = await session.freshContext()
      const page = await ctx.newPage()
      try {
        const cap = await capturePage(page, { baseUrl: req.url, path: p.path, label: p.label, viewport: req.viewport, ignore: session.ignore })
        writeCapture(out, { ...cap, facts: redact({ ...cap.facts, key: p.key }, identity) })
        result.taken++
        progress(`captured ${p.path}`)
      } catch (err) {
        const reason = String((err as Error).message ?? err).split('\n')[0]!.slice(0, 300)
        result.failed.push({ path: p.path, reason: redact(reason, identity) })
        progress(`could not capture ${p.path}: ${redact(reason, identity)}`)
      } finally {
        await ctx.close()
      }
    }
  } finally {
    await session.close()
  }
  writeFileSync(join(out, 'build.json'), JSON.stringify({ ...build, envUrl: req.url, capturedAt: new Date().toISOString() }, null, 2))
  return result
}
