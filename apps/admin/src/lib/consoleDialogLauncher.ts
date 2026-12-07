/**
 * FILE: apps/admin/src/lib/consoleDialogLauncher.ts
 * PURPOSE: Hide the console bug launcher while a modal dialog is open.
 *
 * The launcher is the widget button on the page you are looking at. A modal
 * (`aria-modal="true"`, or a native `dialog`) covers the page, so the button
 * has to leave until that dialog closes. Help popovers set `aria-modal="false"`
 * and do not match. The widget panel lives in its shadow root, so opening the
 * report never counts as a host dialog.
 *
 * USAGE: `initMushiSelf` calls `watchConsoleModals` once the SDK exists.
 */

/** Modals that cover the console. A comma list, passed to querySelector. */
export const CONSOLE_MODAL_SELECTOR = '[aria-modal="true"], dialog[open]'

type Launcher = { hide(): void; show(): void }

const WATCH_KEY = '__mushi_console_modal_watch__'

function modalOpen(): boolean {
  try {
    return Boolean(document.querySelector(CONSOLE_MODAL_SELECTOR))
  } catch {
    return false
  }
}

/**
 * Hide `launcher` while a modal is in the document, and show it again when
 * the last one closes. A later call replaces the previous watch.
 */
export function watchConsoleModals(launcher: Launcher): void {
  const win = window as unknown as Record<string, unknown>
  const prev = win[WATCH_KEY]
  if (typeof prev === 'function') prev()

  if (typeof document === 'undefined' || !document.body || typeof MutationObserver === 'undefined') {
    delete win[WATCH_KEY]
    return
  }

  let hiddenForModal = false
  const apply = () => {
    const open = modalOpen()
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
    attributeFilter: ['aria-modal', 'open', 'role'],
  })
  const stop = () => {
    observer.disconnect()
    if (win[WATCH_KEY] === stop) delete win[WATCH_KEY]
  }
  win[WATCH_KEY] = stop
}
