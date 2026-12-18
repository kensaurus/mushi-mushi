/**
 * FILE: packages/react-native/src/storage/reporter-owner.ts
 * PURPOSE: The device's reporter token opens one person's reports. A run
 *          starts not confirmed while a mark of the last person is stored:
 *          until a sign-in names that person, every call gets a token for this
 *          run only. The token is replaced on sign-out and when a different
 *          person signs in, also after a restart. Marks are `s2:` + SHA-256 of
 *          a per-device salt and the id (old djb2 marks still compare), one per
 *          way of naming a person. Somebody signing in for the first time keeps
 *          the token, so the reports they sent before stay theirs.
 */
import { personMark, sha256Hex } from '@mushi-mushi/core'
import { readReporterFlag, writeReporterFlag } from './reporter-flags'
import { saveReporterToken } from './secure-storage'

type Kind = 'i' | 't'

export interface ReporterOwnerOptions {
  projectId: string
  secureStorage: boolean
  /** The stored token, once `ready` resolves. Read it only through `token()`. */
  token: { current: string }
  ready: { current: Promise<void> }
  newToken: () => string
  /** Clear what is held in memory for the last person. */
  onForget: () => void
  /** A report sent before signing in, then the same person signed in (a count only). */
  onSameAfterReport?: () => void
  /** The reports opened or closed (the sheet says "Sign in to see your reports" while closed). */
  onChange?: (confirmed: boolean) => void
}

export interface ReporterOwner {
  /** `kind`: how the app named them (`i` identify, `t` token); an app may use both, with different ids. */
  claim(kind: Kind, id: string): void
  forget(): void
  /** A null identity token (a failed refresh or a sign-out): close the reports, forget nothing. */
  unconfirm(): void
  /** The one token every person-scoped call uses. */
  token(): Promise<string>
  /** False while the last person's reports stay closed. */
  confirmed(): boolean
  /** A report was sent. */
  sent(): void
}

export function createReporterOwner(opts: ReporterOwnerOptions): ReporterOwner {
  const { projectId, token, ready } = opts
  let confirmed = false
  let marked = true
  let out = false
  let sentBefore = false
  let runToken: string | undefined
  let who: Partial<Record<Kind, string>> = {}
  let ok: Partial<Record<Kind, boolean>> = {}
  const note = () => opts.onChange?.(confirmed)
  const then = (work: () => Promise<void>) => {
    ready.current = ready.current.then(work).catch(() => {}).then(note)
  }
  /** The stored mark: null when none, undefined when it can't be read (counts as another person's). */
  const read = (kind: Kind) => readReporterFlag(projectId, `owner_${kind}`)
  const markOf = async (id: string) => {
    let salt = await readReporterFlag(projectId, 'salt')
    if (!salt) await writeReporterFlag(projectId, 'salt', (salt = opts.newToken()))
    return 's2:' + (await sha256Hex(salt + id))
  }

  // Start: open only when no mark is stored.
  then(async () => {
    const [i, t] = await Promise.all([read('i'), read('t')])
    marked = i !== null || t !== null
    confirmed ||= !marked
  })

  async function replace(): Promise<void> {
    token.current = opts.newToken()
    await saveReporterToken(token.current, opts.secureStorage)
    for (const flag of ['owner_i', 'owner_t', 'has_reports'] as const) await writeReporterFlag(projectId, flag, '')
  }

  function forget(): void {
    who = {}
    ok = {}
    confirmed = true
    marked = out = sentBefore = false
    runToken = undefined
    const fresh = opts.newToken()
    token.current = fresh
    // Again once the stored token has loaded: loading puts the old one back.
    then(async () => {
      token.current = fresh
      await saveReporterToken(fresh, opts.secureStorage)
      for (const flag of ['owner_i', 'owner_t', 'has_reports'] as const) await writeReporterFlag(projectId, flag, '')
    })
    opts.onForget()
    note()
  }

  function claim(kind: Kind, id: string): void {
    if (who[kind] === id) {
      if (ok[kind]) confirmed = !(out = false)
      return note()
    }
    if (who[kind] !== undefined) forget()
    who[kind] = id
    ok[kind] = false
    const other: Kind = kind === 'i' ? 't' : 'i'
    const sameRun = ok[other] && !out
    then(async () => {
      if (who[kind] !== id) return
      const own = await read(kind)
      // A mark that can't be read: stay closed, change nothing (never forget on a read error).
      if (own === undefined) return void (confirmed = false)
      // No mark of this kind while the other kind's is unmatched: it can't tell who this is.
      if (own === null && !sameRun && (await read(other)) !== null) return void (confirmed = false)
      const mark = await markOf(id)
      if (who[kind] !== id) return
      const same = own === null || own === mark || own === personMark(id)
      if (!same) {
        await replace()
        ok = {}
        who = { [kind]: id }
      }
      await writeReporterFlag(projectId, `owner_${kind}`, mark)
      const kept = (await read(kind)) === mark
      if (who[kind] !== id) return
      ok[kind] = kept
      confirmed = kept || (!!sameRun && confirmed)
      if (kept) out = false
      marked ||= kept
      if (kept && same && own !== null && sentBefore) opts.onSameAfterReport?.()
      // The other kind waited for this one: now it is this person's too.
      const o = who[other]
      if (kept && o !== undefined && !ok[other] && (await read(other)) === null) {
        delete who[other]
        claim(other, o)
      }
    })
  }

  return {
    claim,
    forget,
    unconfirm() {
      if (!marked && who.i === undefined && who.t === undefined) return
      confirmed = false
      out = true
      for (const k of ['i', 't'] as const) if (!ok[k]) delete who[k]
      note()
    },
    async token() {
      await ready.current
      return confirmed ? token.current : (runToken ??= opts.newToken())
    },
    confirmed: () => confirmed,
    sent() {
      if (!confirmed) sentBefore = true
    },
  }
}
