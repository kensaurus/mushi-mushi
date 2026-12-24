/**
 * FILE: packages/server/supabase/functions/_shared/no-answer.ts
 * PURPOSE: What a person reads, and what a table keeps, when a request to another service got no
 *          answer. The error itself holds the whole address, and the address of a chat webhook is
 *          its key: it goes to the log only, where clean-text.ts cuts it to the host.
 */

/** `address`: whether the person chose the address, so they can check it. */
export function noAnswer(service: string, err: unknown, opts: { address: boolean }): string {
  const name = err instanceof Error ? err.name : ''
  if (name === 'TimeoutError' || name === 'AbortError') return `${service} did not answer in time. Try again in a few minutes.`
  return `${service} did not answer. ${opts.address ? 'Check the address and try again.' : 'Try again in a few minutes.'}`
}

/**
 * Why a connection check has no result. `httpStatus` 0: no answer came. An error that is no failed
 * request (a stored key that could not be read) is ours, so it does not blame the service.
 */
export function checkFailed(service: string, err: unknown, httpStatus: number, opts: { address: boolean }): string {
  if (httpStatus > 0) return `${service} answered with something Mushi Mushi could not read (HTTP ${httpStatus}).`
  const name = err instanceof Error ? err.name : ''
  if (name === 'TypeError' || name === 'TimeoutError' || name === 'AbortError') return noAnswer(service, err, opts)
  return `Mushi Mushi could not run the ${service} check. Try again in a few minutes.`
}
