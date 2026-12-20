/**
 * FILE: apps/admin/src/lib/useForApp.ts
 * PURPOSE: State that belongs to one app, such as a key shown once. While
 *          another app is active it reads null, so one app's key is never shown
 *          under another app's name; it is back when its own app is active
 *          again (until the page is left).
 */
import { useCallback, useState } from 'react'

export function useForApp<T>(appId: string | null | undefined): [T | null, (value: T | null, madeFor?: string | null) => void] {
  const [held, setHeld] = useState<{ appId: string; value: T } | null>(null)
  /** `madeFor`: the app the value was made for, when the person may have switched since. */
  const set = useCallback(
    (value: T | null, madeFor: string | null | undefined = appId) => setHeld(value !== null && madeFor ? { appId: madeFor, value } : null),
    [appId],
  )
  return [held && held.appId === appId ? held.value : null, set]
}
