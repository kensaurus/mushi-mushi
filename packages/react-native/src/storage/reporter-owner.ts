/**
 * FILE: packages/react-native/src/storage/reporter-owner.ts
 * PURPOSE: The device's reporter token opens one person's reports. It is
 *          replaced on sign-out and when a different person signs in, also
 *          after a restart: a short mark of the last person is kept (never the
 *          id). Somebody signing in for the first time keeps the token, so the
 *          reports they sent before stay theirs.
 */
import { personMark } from '@mushi-mushi/core'
import { readReporterFlag, writeReporterFlag } from './reporter-flags'
import { saveReporterToken } from './secure-storage'

export interface ReporterOwnerOptions {
  projectId: string
  secureStorage: boolean
  /** The token every reporter call reads, after awaiting `ready`. */
  token: { current: string }
  ready: { current: Promise<void> }
  newToken: () => string
  /** Clear what is held in memory for the last person. */
  onForget: () => void
}

export interface ReporterOwner {
  /** `kind`: how the app named them (`i` identify, `t` token); an app may use both, with different ids. */
  claim(kind: 'i' | 't', id: string): void
  forget(): void
}

export function createReporterOwner(opts: ReporterOwnerOptions): ReporterOwner {
  const { projectId, token, ready } = opts
  let known: { i?: string; t?: string } = {}
  const then = (work: () => Promise<void>) => {
    ready.current = ready.current.then(work).catch(() => {})
  }

  function forget(): void {
    known = {}
    const fresh = opts.newToken()
    token.current = fresh
    // Again once the stored token has loaded: loading puts the old one back.
    then(async () => {
      token.current = fresh
      await saveReporterToken(fresh, opts.secureStorage)
      for (const flag of ['owner_i', 'owner_t', 'has_reports'] as const) await writeReporterFlag(projectId, flag, '')
    })
    opts.onForget()
  }

  function claim(kind: 'i' | 't', id: string): void {
    const last = known[kind]
    if (last === id) return
    if (last) forget()
    known[kind] = id
    then(async () => {
      const mark = personMark(id)
      const before = last ? null : await readReporterFlag(projectId, `owner_${kind}`)
      if (before && before !== mark) {
        token.current = opts.newToken()
        await saveReporterToken(token.current, opts.secureStorage)
      }
      await writeReporterFlag(projectId, `owner_${kind}`, mark)
    })
  }

  return { claim, forget }
}
