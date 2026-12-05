/**
 * FILE: packages/cli/src/worker/capture-links.ts
 * PURPOSE: Walk an app with no web view by its own links (ADR 0113): the
 *          launch screen, then each route opened with
 *          `am start -a android.intent.action.VIEW -d <scheme>://<route> <app>`,
 *          a picture and the screen's dump each. A screen that shows the same
 *          words as one already taken (a sign-in or onboarding gate) keeps its
 *          picture and is marked "not checked", with the screen it showed. A
 *          route with no link (a variable part) or a link the app did not
 *          open is left out and said in the log. A system dialog over the
 *          app ("System UI isn't responding") is pressed away first; a screen
 *          it stays over is never photographed (clearSystemDialogs).
 *          A screen with no words or labels from the app gets one longer
 *          wait and a second picture; one still blank is kept, marked not
 *          captured (BLANK_SCREEN_REASON) and never scored.
 *
 *          Every device and file step is passed in, so tests run it with fakes.
 */

import { BLANK_SCREEN_REASON, deepLinkUrl, isBlankScreen, NOT_CHECKED_FILE, sameScreenReason, screenSignature, systemDialogIn } from './capture-routes.js'

/** @internal Exported for tests only. */
export interface LinkPage {
  key: string
  path: string | null
  label: string
}

interface LinkWalkDeps {
  appId: string
  scheme: string
  pages: readonly LinkPage[]
  /** The folder this screen's files go in (created by the caller's writeFile). */
  folderFor: (page: LinkPage, index: number) => string
  /** `adb shell am start -W -a android.intent.action.VIEW -d <url> <app>`: its output. */
  openLink: (url: string) => Promise<{ code: number | null; stdout: string; stderr: string }>
  /** Wait for the screen to settle (the launch screen gets longer). */
  settle: (launch: boolean) => Promise<void>
  /** Take the picture into <folder>/settled.png. */
  shoot: (folder: string) => Promise<void>
  /** `uiautomator dump`: the window's XML, or null. */
  dump: () => Promise<string | null>
  writeFile: (file: string, body: string) => void
  join: (...parts: string[]) => string
  log: (line: string) => void
  /** True once the capture must stop (aborted or out of time). */
  stop: () => boolean
  /** Clear a system dialog over the app before the picture (clearSystemDialogs): the title of one that stayed, else null. */
  clearDialogs?: () => Promise<string | null>
  /** The second, longer wait for a screen that came out blank (default: settle again). */
  contentWait?: () => Promise<void>
}

interface LinkWalkResult {
  taken: number
  notChecked: number
  /** Routes never opened: no link for them, or the app refused it. */
  skipped: number
  /** Screens a system dialog stayed over: never photographed. */
  blocked: number
  /** Screens still blank after the second wait: kept, marked not captured, never scored. */
  blank: number
  /** The last such dialog's title, for the run's message when nothing was taken. */
  dialog: string | null
}

/** Pure in its decisions: open, picture, compare. The caller owns the device and the folder. */
export async function walkLinks(d: LinkWalkDeps): Promise<LinkWalkResult> {
  const seen = new Map<string, string>()
  const res: LinkWalkResult = { taken: 0, notChecked: 0, skipped: 0, blocked: 0, blank: 0, dialog: null }
  for (const [i, p] of d.pages.entries()) {
    if (d.stop()) break
    if (p.path !== null) {
      const url = deepLinkUrl(d.scheme, p.path)
      if (!url) {
        d.log(`  ${p.path}: no link opens it (a route with a variable part), left out`)
        res.skipped++
        continue
      }
      const r = await d.openLink(url)
      if (r.code !== 0 || /Error:|unable to resolve|does not exist/i.test(`${r.stdout}\n${r.stderr}`)) {
        d.log(`  ${url}: the app did not open this link, left out`)
        res.skipped++
        continue
      }
      d.log(`  ${url} (link)`)
    }
    await d.settle(p.path === null)
    // A system dialog ("System UI isn't responding") is never photographed as the app's screen.
    const dialog = d.clearDialogs ? await d.clearDialogs() : null
    if (dialog) {
      d.log(`  ${p.label}: a system dialog ("${dialog}") stayed over the app, not photographed`)
      res.blocked++
      res.dialog = dialog
      continue
    }
    const folder = d.folderFor(p, i)
    await d.shoot(folder)
    let xml = await d.dump()
    // A blank screen (no words or labels from the app) gets one longer wait and a second picture;
    // one still blank is kept but never scored (2026-12-05: blank screens were scored 3).
    let blank = isBlankScreen(xml, d.appId)
    if (blank && !d.stop()) {
      d.log(`  ${p.label}: blank, waiting once more`)
      await (d.contentWait ? d.contentWait() : d.settle(false))
      await d.shoot(folder)
      xml = await d.dump()
      blank = isBlankScreen(xml, d.appId)
    }
    d.writeFile(d.join(folder, 'facts.json'), JSON.stringify({ key: p.key, path: p.path ?? '/', label: p.label }))
    if (xml) d.writeFile(d.join(folder, 'window.xml'), xml)
    res.taken++
    if (blank) {
      d.writeFile(d.join(folder, NOT_CHECKED_FILE), BLANK_SCREEN_REASON)
      d.log(`  ${p.label}: still blank, not captured`)
      res.blank++
      continue
    }
    const sig = xml ? screenSignature(xml, d.appId) : null
    const shown = sig ? seen.get(sig) : undefined
    if (shown !== undefined) {
      d.writeFile(d.join(folder, NOT_CHECKED_FILE), sameScreenReason(shown))
      d.log(`  ${p.label}: showed ${shown} instead, not checked`)
      res.notChecked++
    } else if (sig) seen.set(sig, p.label)
  }
  return res
}

interface DialogDeps {
  /** `uiautomator dump`: the window's XML, or null. */
  dump: () => Promise<string | null>
  /** `adb shell input tap x y`. */
  tap: (x: number, y: number) => Promise<void>
  /** `adb shell input keyevent BACK`. */
  back: () => Promise<void>
  /** Wait after a press, for the dialog to go and the screen under it to draw. */
  wait: () => Promise<void>
  log: (line: string) => void
}

/**
 * Clear a system dialog over the app: press Wait (or Close app, or Back), wait,
 * and look again, at most `tries` times. Null when the screen is clear; else
 * the title of the dialog that stayed. A dump that fails counts as clear: the
 * picture is still taken, as before.
 */
export async function clearSystemDialogs(d: DialogDeps, tries = 3): Promise<string | null> {
  let last: string | null = null
  for (let i = 0; i <= tries; i++) {
    const xml = await d.dump()
    const dialog = xml ? systemDialogIn(xml) : null
    if (!dialog) return null
    last = dialog.title
    if (i === tries) break
    d.log(`  a system dialog ("${dialog.title}") is over the app: pressing ${dialog.tap ? 'its button' : 'Back'}`)
    if (dialog.tap) await d.tap(dialog.tap.x, dialog.tap.y)
    else await d.back()
    await d.wait()
  }
  return last
}
