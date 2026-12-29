/**
 * FILE: packages/react-native/src/storage/reporter-owner.ts
 * PURPOSE: Whose reports the device token opens. Same rules as core's
 *          reporter-token.ts; the tests in __tests__/person-change.test.ts.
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
  /** The reports opened or closed (the sheet says "Sign in to see your reports" while closed). */
  onChange?: (confirmed: boolean) => void
  /** This person's reports opened: once per person, a visitor at the start included. */
  onOpen?: () => void
  /** The person is gone (sign-out, null token, somebody else): nothing of theirs stays on screen. */
  onClose?: () => void
}

export interface ReporterOwner {
  /** `kind`: how the app named them (`i` identify, `t` token). */
  claim(kind: Kind, id: string): void
  forget(): void
  /** A null identity token: the run ends and the reports close; nothing is forgotten. */
  unconfirm(): void
  /** The one token every person-scoped call uses. */
  token(): Promise<string>
  /**
   * The token for a report. While the last person is not confirmed and nobody is `named`, it waits
   * for the sign-in: 3 s at most, and not once the app is left (Android stops its timers there).
   * `nobodys`: somebody else came meanwhile, and this is not theirs.
   */
  forReport(named: boolean, onAppState: (cb: (state: string) => void) => () => void): Promise<{ reporterToken: string; nobodys?: boolean }>
  /** False while the last person's reports stay closed. */
  confirmed(): boolean
}

const now = (): number | undefined => (typeof globalThis.performance?.now === 'function' ? performance.now() : undefined)

export function createReporterOwner(opts: ReporterOwnerOptions): ReporterOwner {
  const { projectId, token, ready } = opts
  let run = { n: 0, confirmed: false, who: {} as Partial<Record<Kind, string>>, at: undefined as number | undefined, linked: false, runToken: undefined as string | undefined, open: false }
  let wake: (() => void) | undefined
  const note = () => {
    if (run.confirmed) wake?.()
    opts.onChange?.(run.confirmed)
  }
  /** `work` resolves true when it checked who is here. */
  const then = (work: () => Promise<boolean | void>) => {
    ready.current = ready.current.then(work).catch(() => {}).then((checked) => {
      note()
      if (!checked || !run.confirmed || run.open) return
      run.open = true
      opts.onOpen?.()
    })
  }
  async function marks(): Promise<{ set: string[]; i?: string | null; t?: string | null } | undefined> {
    const [set, i, t] = await Promise.all([readReporterFlag(projectId, 'marks'), readReporterFlag(projectId, 'owner_i'), readReporterFlag(projectId, 'owner_t')])
    if (set === undefined || i === undefined || t === undefined) return undefined
    return { set: (set ?? '').split(' ').filter(Boolean), i, t }
  }
  async function writeMarks(set: string[]): Promise<boolean> {
    const value = [...new Set(set)].slice(-4).join(' ')
    for (const flag of ['owner_i', 'owner_t'] as const) await writeReporterFlag(projectId, flag, '')
    await writeReporterFlag(projectId, 'marks', value)
    return (await readReporterFlag(projectId, 'marks')) === value
  }
  const blank = (m: { set: string[]; i?: string | null; t?: string | null }) => !m.set.length && !m.i && !m.t
  async function dropStored(fresh = opts.newToken()): Promise<void> {
    token.current = fresh
    await saveReporterToken(fresh, opts.secureStorage)
    for (const flag of ['marks', 'owner_i', 'owner_t', 'has_reports', 'toast_answer_at'] as const) await writeReporterFlag(projectId, flag, '')
  }

  then(async () => {
    const m = await marks()
    return (run.confirmed = !!m && blank(m))
  })

  function newRun(confirmed: boolean): void {
    run = { n: run.n + 1, confirmed, who: {}, at: undefined, linked: false, runToken: undefined, open: false }
    opts.onClose?.()
  }

  function forget(): void {
    newRun(true)
    const fresh = opts.newToken()
    token.current = fresh
    then(() => dropStored(fresh))
    opts.onForget()
    note()
  }

  function claim(kind: Kind, id: string): void {
    const calledAt = now()
    if (run.who[kind] === id) return
    if (run.who[kind] !== undefined) forget()
    run.who[kind] = id
    const n = run.n
    const other: Kind = kind === 'i' ? 't' : 'i'
    then(async () => {
      let salt = await readReporterFlag(projectId, 'salt')
      if (!salt) await writeReporterFlag(projectId, 'salt', (salt = opts.newToken()))
      const mark = 's2:' + (await sha256Hex(salt + id))
      const m = await marks()
      if (run.n !== n || run.who[kind] !== id) return
      if (!m) return (run.confirmed = false)
      const old = personMark(id)
      const linkable =
        run.confirmed && !run.linked && run.who[other] !== undefined && run.at !== undefined &&
        calledAt !== undefined && calledAt - run.at <= 30_000
      let set = m.set
      if (set.includes(mark) || m.i === old || m.t === old || blank(m)) {
        run.at ??= calledAt
      } else if (linkable) {
        run.linked = true
      } else {
        run.open = false
        opts.onClose?.()
        await dropStored()
        set = []
        run.who = { [kind]: id }
        run.linked = false
        run.at = calledAt
      }
      run.confirmed = await writeMarks([...set, mark])
      return run.n === n
    })
  }

  return {
    claim,
    forget,
    unconfirm() {
      const signedIn = !!(run.who.i ?? run.who.t)
      // A visitor stays the visitor.
      if (run.confirmed && !signedIn) return
      newRun(false)
      const n = run.n
      then(async () => {
        const m = await marks()
        if (run.n === n && !signedIn && m && blank(m)) return (run.confirmed = true)
      })
      note()
    },
    async token() {
      await ready.current
      return run.confirmed ? token.current : (run.runToken ??= opts.newToken())
    },
    async forReport(named, onAppState) {
      await ready.current
      const stored = token.current // somebody else taking over replaces it
      if (!run.confirmed && !named) {
        let stop = () => {}
        await new Promise<void>((go) => {
          wake = go
          stop = onAppState((state) => state === 'active' || go())
          setTimeout(go, 3000)
        })
        stop()
      }
      const reporterToken = await this.token()
      return token.current === stored ? { reporterToken } : { reporterToken: opts.newToken(), nobodys: true }
    },
    confirmed: () => run.confirmed,
  }
}
