/**
 * FILE: apps/admin/src/lib/withDeadline.ts
 * PURPOSE: Give any step of a console read the same deadline as the read.
 */

/**
 * `p`, or a rejection with the signal's reason (a TimeoutError for
 * AbortSignal.timeout) once `signal` aborts. Without a signal it is `p`.
 */
export function withDeadline<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e) => {
        signal.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
}
