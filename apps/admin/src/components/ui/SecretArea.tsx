/**
 * FILE: apps/admin/src/components/ui/SecretArea.tsx
 * PURPOSE: Wrap every secret the console shows. The console's own Mushi Mushi
 *          widget leaves `[data-auth-token]` out of bug-report screenshots and
 *          click text (lib/mushi-self.ts, privacy.blockSelectors).
 */
import type { ReactNode } from 'react'

export function SecretArea({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-auth-token="" className={className}>
      {children}
    </div>
  )
}
