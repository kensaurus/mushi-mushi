/**
 * FILE: apps/admin/src/lib/consoleDialogLauncher.ts
 * PURPOSE: Hide the console bug launcher while a modal dialog is actually open.
 *
 * OVERVIEW:
 * - Finds visible ARIA and native modal dialogs in the document.
 * - Mirrors modal state to an `<html>` marker used by the SDK widget.
 * - Hides and restores the launcher as dialogs mount, mutate, or transition.
 *
 * DEPENDENCIES:
 * - Browser DOM APIs, `MutationObserver`, and computed styles.
 * - The Mushi web SDK supplies the launcher `hide()` and `show()` methods.
 *
 * USAGE:
 * - `initMushiSelf` passes `CONSOLE_MODAL_SELECTOR` as `hideOnSelector`.
 * - It calls `watchConsoleModals()` once the self-reporting SDK is ready.
 *
 * TECHNICAL DETAILS:
 * - Hidden elements and elements inside hidden ancestors are not open dialogs.
 * - Native dialogs count only while their `open` attribute is set.
 * - Visibility transition completion is observed because it has no DOM mutation.
 *
 * NOTES:
 * - The widget panel lives in a shadow root and never matches dialog candidates.
 * - A later watch replaces and disconnects the previous global watch.
 */

/** Present on `<html>` only while a console modal is actually open. */
export const CONSOLE_MODAL_SELECTOR = 'html[data-mushi-console-modal]'

const MODAL_MARK = 'data-mushi-console-modal'
const CANDIDATES = '[aria-modal="true"], dialog[open]'

type Launcher = { hide(): void; show(): void }

const WATCH_KEY = '__mushi_console_modal_watch__'

function isShown(el: Element): boolean {
  if (el instanceof HTMLDialogElement && !el.open) return false
  if (el.closest('[hidden], [aria-hidden="true"]')) return false
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (!(node instanceof HTMLElement)) continue
    const style = getComputedStyle(node)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    )
      return false
  }
  return true
}

/** True when a modal dialog is open on screen, not merely left in the document. */
function consoleModalOpen(root: ParentNode = document): boolean {
  try {
    for (const el of root.querySelectorAll(CANDIDATES)) {
      if (isShown(el)) return true
    }
    return false
  } catch {
    return false
  }
}

function syncMark(open: boolean): void {
  if (open) document.documentElement.setAttribute(MODAL_MARK, '')
  else document.documentElement.removeAttribute(MODAL_MARK)
}

/**
 * Hide `launcher` while a modal is actually open, and show it again when the
 * last one closes. A later call replaces the previous watch.
 */
export function watchConsoleModals(launcher: Launcher): void {
  const win = window as unknown as Record<string, unknown>
  const prev = win[WATCH_KEY]
  if (typeof prev === 'function') prev()

  if (
    typeof document === 'undefined' ||
    !document.body ||
    typeof MutationObserver === 'undefined'
  ) {
    delete win[WATCH_KEY]
    return
  }

  let hiddenForModal = false
  const apply = () => {
    const open = consoleModalOpen()
    syncMark(open)
    if (open === hiddenForModal) return
    hiddenForModal = open
    if (open) launcher.hide()
    else launcher.show()
  }

  apply()
  const observer = new MutationObserver(apply)
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-modal', 'aria-hidden', 'hidden', 'open', 'style', 'class'],
  })
  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.propertyName !== 'visibility' || !(event.target instanceof Element)) return
    const target = event.target
    if (!target.matches(CANDIDATES) && !target.querySelector(CANDIDATES)) return
    apply()
  }
  document.body.addEventListener('transitionend', onTransitionEnd)
  const stop = () => {
    observer.disconnect()
    document.body.removeEventListener('transitionend', onTransitionEnd)
    if (win[WATCH_KEY] === stop) delete win[WATCH_KEY]
  }
  win[WATCH_KEY] = stop
}
