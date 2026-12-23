/**
 * FILE: packages/cli/src/auth-ui.ts
 * PURPOSE: Shared browser sign-in UX helpers for the RFC 8628 device-auth anti-paste banner.
 */

/** Character-safe box top/bottom line (58 chars wide). */
import { printErrLine, printLine } from './print.js'

const LINE = '─'.repeat(58)

/**
 * Print the numbered browser sign-in banner.
 *
 * Always call this right after opening (or printing) the browser URL, before
 * starting the poll spinner. The banner explicitly tells the user to look at
 * the browser tab — not to type anything in the terminal.
 *
 * @param userCode       The XXXX-XXXX code shown in both terminal and browser.
 * @param verificationUri The full URL the CLI opened (or the user should open).
 */
export function printAuthBanner(userCode: string, verificationUri: string): void {
  printLine('')
  printLine(`  ┌${LINE}┐`)
  printLine(`  │  Browser sign-in — follow these 3 steps              │`)
  printLine(`  ├${LINE}┤`)
  printLine(`  │                                                        │`)
  printLine(`  │  1. A browser tab will open (or visit the URL below)  │`)
  printLine(`  │  2. Sign in if prompted, then click "Approve"         │`)
  printLine(`  │  3. Come back here — setup continues automatically    │`)
  printLine(`  │                                                        │`)
  printLine(`  ├${LINE}┤`)
  printLine(`  │  Verification code (show in browser — NOT terminal):  │`)
  printLine(`  │                                                        │`)
  printLine(`  │    ${userCode.padEnd(52)}│`)
  printLine(`  │                                                        │`)
  printLine(`  │  ⚠  Do NOT paste or type this code in your terminal   │`)
  printLine(`  └${LINE}┘`)
  printLine('')
  // Print the verification URL in full on its own line — never truncate it.
  // The code is embedded as a query param, so a clipped URL would drop the
  // code and leave the manual-fallback link broken.
  printLine(`  If the browser didn't open, visit this URL and approve:`)
  printLine(`    ${verificationUri}`)
  printLine('')
  printLine('  ⏳ Waiting for browser approval… (Ctrl+C to cancel)')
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
    printErrLine('    If that was a mistake, run mushi login again.')
  } else if (reason === 'timeout') {
    printErrLine('  ✗ Browser sign-in timed out (10 minutes elapsed).')
    printErrLine('    Run mushi login again — a new code will be generated.')
  } else {
    printErrLine(`  ✗ Browser sign-in failed: ${detail ?? 'unknown error'}`)
    printErrLine('    Run mushi login again, or use:')
    printErrLine('      mushi login --api-key <key> --project-id <uuid>')
  }
  printLine('')
}
