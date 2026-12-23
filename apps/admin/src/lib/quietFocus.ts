/**
 * FILE: apps/admin/src/lib/quietFocus.ts
 * PURPOSE: Focus the page moves by itself (back to a row, along with j and k). A hover card that opens on
 *          keyboard focus stays shut for it, or it would cover the next rows on every step.
 */

let quiet = false

export function focusQuietly(el: HTMLElement, options?: FocusOptions): void {
  quiet = true
  try {
    el.focus(options)
  } finally {
    quiet = false
  }
}

/** Read inside a focus handler: this focus was moved by the page, not by the person. */
export const isQuietFocus = () => quiet
