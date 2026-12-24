/**
 * FILE: apps/testers/app/components/TestersPageShell.tsx
 * PURPOSE: Layout wrapper — nav, main content, footer for marketplace pages.
 */
import type { ReactNode } from 'react'
import { TestersNav } from './TestersNav'
import { TestersFooter } from './TestersFooter'

/** `redeemNote={false}`: the page already says, beside the points' value, that redeeming isn't open. */
export function TestersPageShell({ children, redeemNote = true }: { children: ReactNode; redeemNote?: boolean }) {
  return (
    <div className="testers-shell">
      <TestersNav />
      <main>{children}</main>
      <TestersFooter redeemNote={redeemNote} />
    </div>
  )
}
