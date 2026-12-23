/**
 * FILE: rewards.ts
 * PURPOSE: Rewards on React Native: the person's answer and the activity
 *          queue. The host app asks (`setRewardsConsent`); nothing is queued
 *          or sent before their yes. The last answer stays on the device
 *          under a one-way mark of the person's id, so it also counts after a
 *          restart. Without AsyncStorage it counts for this run.
 */
import { consentTextVersion, personMark, type MushiApiClient } from '@mushi-mushi/core'
import { readReporterFlag, writeReporterFlag } from './storage/reporter-flags'

interface Person {
  id: string
  email?: string
  name?: string
  provider?: string
}

/**
 * `who`: '' when they answered before anybody signed in. `v`: the version of the
 * text they said yes to, absent after a no. `u`: the server has not got it.
 */
interface Answer {
  who: string
  v?: string
  u?: 1
}

export interface RNRewardsOptions {
  projectId: string
  person: () => Person | null
  client: () => MushiApiClient | null
  /** The host's token that proves who the person is, when it has one. */
  hostToken: () => Promise<string | null> | undefined
}

export function createRNRewards({ projectId, person, client, hostToken }: RNRewardsOptions) {
  let queue: Array<{ action: string; metadata?: Record<string, unknown> }> = []
  let stored: Answer | null | undefined
  let written = Promise.resolve()
  /** Somebody signed out before the stored answer was read. */
  let signedOut = false

  const save = (answer: Answer | null) => {
    stored = answer
    const value = answer ? JSON.stringify(answer) : ''
    // One after the other: the last answer is the one that stays.
    written = written.then(() => writeReporterFlag(projectId, 'rewards', value))
  }
  const load = async () => {
    if (stored !== undefined) return stored
    const raw = await readReporterFlag(projectId, 'rewards')
    // An answer given while this was read wins.
    if (stored === undefined) {
      try {
        stored = raw ? (JSON.parse(raw) as Answer) : null
      } catch {
        stored = null
      }
      if (signedOut && stored?.v) save(null)
    }
    return stored
  }
  /** What the signed-in person answered; null when nothing, or when somebody else did. */
  const mine = async (id: string) => {
    const answer = await load()
    if (person()?.id !== id || !answer) return null
    // Answered before the sign-in: it is theirs now.
    if (!answer.who) save({ ...answer, who: personMark(id) })
    return stored?.who === personMark(id) ? stored : null
  }

  const proof = async () => (await hostToken()?.catch(() => null)) ?? undefined

  /** Brings the answer to the server. It takes one only with proof of the person. */
  const send = async (id: string) => {
    const hostJwt = await proof()
    const answer = await mine(id)
    if (!answer?.u) return
    const res = await client()?.sendRewardsConsent(id, !!answer.v, {
      consent: answer.v ? { textVersion: answer.v, how: 'app' } : undefined,
      hostJwt,
    })
    const status = res?.error?.status ?? 0
    const final = res?.ok || res?.error?.code === 'NO_IDENTITY_PROOF' || (status >= 400 && status < 500 && status !== 429)
    if (final && stored === answer) save({ who: answer.who, v: answer.v })
  }

  return {
    record(action: string, metadata?: Record<string, unknown>) {
      const id = person()?.id
      if (id) void mine(id).then((answer) => answer?.v && queue.push({ action, metadata }))
    },
    answer(yes: boolean, textVersion?: string) {
      const id = person()?.id
      const v = consentTextVersion(yes, textVersion)
      if (yes && !v) return
      if (!yes) queue = []
      save({ who: id ? personMark(id) : '', v: yes ? v : undefined, u: 1 })
      if (id) void send(id).catch(() => {})
    },
    /** Their no, or one given before anybody signed in: it goes with each report, which then earns nothing. */
    async saidNo() {
      const answer = await load()
      const id = person()?.id
      return !!answer && !answer.v && (!answer.who || (!!id && answer.who === personMark(id)))
    },
    /** The timer: an answer the server missed, then the activity. */
    async flush(activity: boolean) {
      const who = person()
      if (!who) return
      await send(who.id).catch(() => {})
      if (!activity || !queue.length) return
      const hostJwt = await proof()
      const answer = await mine(who.id)
      const api = client()
      if (!api || !answer?.v) return
      const batch = queue.splice(0, 100)
      const res = await api
        .submitActivity(who.id, batch, { userTraits: who, optedIn: true, consent: { textVersion: answer.v, how: 'app' }, hostJwt })
        .catch(() => null)
      if (stored !== answer) return
      const status = res?.error?.status ?? 0
      if (!res?.ok && (status < 400 || status >= 500 || status === 429)) queue.unshift(...batch.slice(0, 50))
      // They said no on another device.
      if (res?.data?.reason === 'declined') {
        queue = []
        save({ who: answer.who })
      }
    },
    /** They signed out: what waited and a yes go, a no stays. */
    forget() {
      queue = []
      signedOut = true
      // At once when it is loaded: the next person may answer in the same moment.
      if (stored === undefined) void load()
      else if (stored?.v) save(null)
    },
  }
}

export type RNRewards = ReturnType<typeof createRNRewards>
