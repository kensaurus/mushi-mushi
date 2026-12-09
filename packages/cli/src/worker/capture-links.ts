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
import { uiautomatorXml } from './capture-protocol.js'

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
  /** Why the last dump read no words, when the app never went idle (stillDumper): written to the screen's facts. */
  noText?: () => 'never_idle' | null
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
    const noText = !xml && d.noText ? d.noText() : null
    const link = p.path !== null ? deepLinkUrl(d.scheme, p.path) : null
    d.writeFile(d.join(folder, 'facts.json'), JSON.stringify({ key: p.key, path: p.path ?? '/', label: p.label, ...(link ? { link } : {}), ...(noText ? { noText } : {}) }))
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

/** uiautomator's answer when the app never stops drawing (an animation that loops): no dump at all. */
const NEVER_IDLE = /could not get idle state/i

/** @internal Exported for tests. Android's three animation speeds; 0 stops them, so an app that loops an animation can go idle. */
export const ANIMATION_SCALES = ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale'] as const

interface StillDeps {
  /** `adb exec-out uiautomator dump /dev/tty`: its whole output (stdout and stderr). */
  dumpRaw: () => Promise<string>
  /** `adb shell <args>`: its output. */
  shell: (args: string[]) => Promise<string>
  /** Wait after the animations stop, before the second dump. */
  wait: () => Promise<void>
  log: (line: string) => void
}

/**
 * A dump that copes with an app that never goes idle (2026-12-05: hhtp's looping mascot made every dump
 * answer "could not get idle state", so no screen had words and a link that fell back to home read as
 * its own screen). On that answer the emulator's animation speeds are set to 0, once for the whole
 * capture, and the dump is tried once more. `restore()` puts the old speeds back (call it when the
 * capture ends, whatever happened); `neverIdle()` says the last dump still failed that way.
 */
export function stillDumper(d: StillDeps): { dump: () => Promise<string | null>; restore: () => Promise<void>; neverIdle: () => boolean } {
  let saved: Array<[string, string]> | null = null
  let lastNeverIdle = false
  const stillAnimations = async () => {
    if (saved) return
    saved = []
    for (const k of ANIMATION_SCALES) saved.push([k, (await d.shell(['settings', 'get', 'global', k])).trim()])
    for (const k of ANIMATION_SCALES) await d.shell(['settings', 'put', 'global', k, '0'])
    d.log('  the app never went idle: animations off for this capture')
  }
  return {
    async dump() {
      const first = await d.dumpRaw()
      const xml = uiautomatorXml(first)
      lastNeverIdle = false
      if (xml || !NEVER_IDLE.test(first)) return xml
      await stillAnimations()
      await d.wait()
      const second = await d.dumpRaw()
      const again = uiautomatorXml(second)
      lastNeverIdle = !again && NEVER_IDLE.test(second)
      return again
    },
    async restore() {
      if (!saved) return
      const old = saved
      saved = null
      // A speed that was never set reads "null": delete it again rather than write a value.
      for (const [k, v] of old) await d.shell(v && v !== 'null' ? ['settings', 'put', 'global', k, v] : ['settings', 'delete', 'global', k])
    },
    neverIdle: () => lastNeverIdle,
  }
}
