/**
 * FILE: apps/admin/src/lib/copyText.ts
 * PURPOSE: Copy a text that has to be read or built first, still within the click that asked for it.
 */

/** Copy text from an async source without losing the click's user activation. */
export async function copyTextFrom(load: () => Promise<string>): Promise<void> {
  const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
  if (!clip) throw new Error('Clipboard is not available in this browser')
  // ClipboardItem with a promise keeps the click's permission while the
  // digest is built (that can take a few seconds); writeText after an await
  // is refused by some browsers.
  if (typeof ClipboardItem !== 'undefined' && typeof clip.write === 'function') {
    const blob = load().then((text) => new Blob([text], { type: 'text/plain' }))
    try {
      await clip.write([new ClipboardItem({ 'text/plain': blob })])
      return
    } catch (err) {
      // A browser without promise support in ClipboardItem: fall through once
      // the text is ready. A failed load re-throws here.
      const text = await blob.then((b) => b.text())
      if (!text) throw err
      await clip.writeText(text)
      return
    }
  }
  await clip.writeText(await load())
}
