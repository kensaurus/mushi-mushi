/**
 * FILE: apps/admin/src/lib/lateModule.ts
 * PURPOSE: A big module that most pages never need, fetched the first time something on screen uses it
 *          (the Markdown engine, the help texts of the settings). Until it is there `use()` is null and the
 *          caller shows its plain form; once it is there every later use has it on the first render. When it
 *          cannot be fetched the plain form stays, and the next use asks again.
 */
import { useEffect, useState } from 'react'

export interface LateModule<T> {
  load: () => Promise<T>
  use: () => T | null
}

export function lateModule<T>(fetchIt: () => Promise<T>): LateModule<T> {
  let got: T | null = null
  let pending: Promise<T> | null = null
  const load = () =>
    (pending ??= fetchIt().then(
      (m) => (got = m),
      (err: unknown) => {
        pending = null
        throw err
      },
    ))
  return {
    load,
    use: function useLateModule() {
      const [, arrived] = useState(got !== null)
      useEffect(() => {
        if (got) return
        let here = true
        load().then(
          () => here && arrived(true),
          () => {},
        )
        return () => {
          here = false
        }
      }, [])
      return got
    },
  }
}
