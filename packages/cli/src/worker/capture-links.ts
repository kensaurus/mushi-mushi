/**
 * FILE: packages/cli/src/worker/capture-links.ts
 * PURPOSE: Walk an app with no web view by its own links (ADR 0113): the
 *          launch screen, then each route opened with
 *          `am start -a android.intent.action.VIEW -d <scheme>://<route> <app>`,
 *          a picture and the screen's dump each. A screen that shows the same
 *          words as one already taken (a sign-in or onboarding gate) keeps its
 *          picture and is marked "not checked", with the screen it showed. A
 *          route with no link (a variable part) or a link the app did not
 *          open is left out and said in the log.
 *
 *          Every device and file step is passed in, so tests run it with fakes.
 */

import { deepLinkUrl, NOT_CHECKED_FILE, sameScreenReason, screenSignature } from './capture-routes.js'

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
}

interface LinkWalkResult {
  taken: number
  notChecked: number
  /** Routes never opened: no link for them, or the app refused it. */
  skipped: number
}

/** Pure in its decisions: open, picture, compare. The caller owns the device and the folder. */
export async function walkLinks(d: LinkWalkDeps): Promise<LinkWalkResult> {
  const seen = new Map<string, string>()
  const res: LinkWalkResult = { taken: 0, notChecked: 0, skipped: 0 }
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
    const folder = d.folderFor(p, i)
    await d.shoot(folder)
    const xml = await d.dump()
    d.writeFile(d.join(folder, 'facts.json'), JSON.stringify({ key: p.key, path: p.path ?? '/', label: p.label }))
    if (xml) d.writeFile(d.join(folder, 'window.xml'), xml)
    res.taken++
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
