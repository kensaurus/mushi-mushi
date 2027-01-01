/**
 * FILE: packages/cli/src/auth-ui.ts
 * PURPOSE: Shared browser sign-in UX helpers for the RFC 8628 device-auth anti-paste banner.
 */

import { printErrLine, printLine } from './print.js'

/**
 * Print the browser sign-in steps.
 *
 * Always call this right after opening (or printing) the browser URL, before
 * starting the poll spinner. It says to look at the browser and not to type
 * anything in the terminal. Plain lines on purpose: the drawn box did not close
 * on the right and broke in a narrow terminal.
 *
 * @param userCode       The XXXX-XXXX code shown in both terminal and browser.
 * @param verificationUri The full URL the CLI opened (or the user should open).
 * @param opened         False when the CLI did not open a browser (`--no-browser`).
 */
export function printAuthBanner(userCode: string, verificationUri: string, opened = true): void {
  printLine('')
  printLine('  Sign in with your browser')
  printLine('')
  printLine(opened ? '  1. A browser tab opens. If it does not, open this address:' : '  1. Open this address in a browser:')
  // In full on its own line, never cut: the code is part of it.
  printLine(`     ${verificationUri}`)
  printLine('  2. Sign in, check that the page shows this code, and click "Approve":')
  printLine('')
  printLine(`       ${userCode}`)
  printLine('')
  printLine('  3. Come back here. It goes on by itself; do not type the code here.')
  printLine('')
  printLine('  ⏳ Waiting for your approval in the browser… (Ctrl+C to stop)')
  printLine('')
}

/**
 * Print a brief "Approved — return to terminal" confirmation line.
 * Replaces the spinner-stop message so the user knows the browser step is done.
 */
export function printAuthApproved(): void {
  printLine('')
  printLine('  ✓ Approved! Continuing setup in this terminal…')
  printLine('')
}

/**
 * Print the denied / timed-out error with a recovery hint.
 */
export function printAuthFailed(reason: 'denied' | 'timeout' | 'error', detail?: string): void {
  printLine('')
  if (reason === 'denied') {
    printErrLine('  ✗ Browser sign-in was denied.')
    printErrLine('    If that was a mistake, run npx mushi-mushi login again.')
  } else if (reason === 'timeout') {
    printErrLine('  ✗ Browser sign-in timed out (10 minutes elapsed).')
    printErrLine('    Run npx mushi-mushi login again — a new code will be generated.')
  } else {
    printErrLine(`  ✗ Browser sign-in failed: ${detail ?? 'unknown error'}`)
    printErrLine('    Run npx mushi-mushi login again, or use:')
    printErrLine('      npx mushi-mushi login --api-key <key> --project-id <uuid>')
  }
  printLine('')
}
