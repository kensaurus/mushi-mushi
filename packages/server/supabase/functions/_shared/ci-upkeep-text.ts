/**
 * FILE: packages/server/supabase/functions/_shared/ci-upkeep-text.ts
 * PURPOSE: A find of ci_upkeep in plain English (ADR 0162): what was seen, and what to do about it. The console and
 *          the stored list use the same words.
 *
 * TRUST: names of jobs and workflows come from somebody's repository. They are plain text here, never instructions.
 *
 * Pure: no database, no network.
 */

import type { CiFind } from './ci-upkeep-rules.ts'

interface CiFindText {
  title: string
  facts: string[]
  advice: string
}

/** Green runs this close to the limit are why it stops them. */
const NEAR_LIMIT = 0.8

/** A green run this much longer than the limit had another limit, or there is none. */
const OVER_LIMIT = 1.05
/** This many green runs in a row at the end: somebody may have repaired it. */
const GREEN_AGAIN = 5

const times = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`
export const took = (seconds: number) => (seconds < 90 ? times(Math.round(seconds), 'second') : times(Math.round(seconds / 60), 'minute'))
export const ciHours = (h: number) => (h < 0.1 ? 'less than 0.1 hours' : `${h.toFixed(1)} hours`)

export function ciFindText(f: CiFind): CiFindText {
  switch (f.rule) {
    case 'tiny_job':
      return {
        title: `“${f.job}” is a very short job of its own`,
        facts: [`It takes about ${took(f.medianSeconds ?? 0)} and is green about ${times(Math.round(f.runsPerWeek ?? 0), 'time')} a week. Each time it needs a machine of its own.`],
        advice: `Move its steps into “${f.partner}”, which runs at the same time on the same kind of machine. If one of these steps fails, that job is red instead.`,
      }
    case 'repeated_on_main': {
      const facts = [`${f.repeats} of its ${times(f.mainRuns ?? 0, 'run')} on the default branch in two weeks checked files that were already green in a pull request.`]
      if (f.redOnMain) facts.push(`${f.redOnMain} of them ${f.redOnMain === 1 ? 'was' : 'were'} red, with the same files.`)
      if (f.stores?.length) facts.push(`It also keeps something for later runs (${f.stores.join(', ')}).`)
      return {
        title: `“${f.job}” runs again after the merge, on the same files`,
        facts,
        advice: f.redOnMain
          ? 'Look at the red runs first: a job that gives two answers for the same files is not reliable, or depends on something outside the files.'
          : f.stores?.length
            ? 'Skip the check after the merge when the files are the same, but still let it save what later runs use.'
            : 'Skip it after the merge when the files are the same. Keep it for direct pushes, tags and manual starts.',
      }
    }
    case 'often_red': {
      if (f.scheduled) {
        return {
          title: `“${f.job}” was red in every scheduled run`,
          facts: [`All ${times(f.finished ?? 0, 'scheduled run')} in two weeks were red.`],
          advice: 'Find out why it is red and repair it. A check that is always red tells nobody when something new breaks. If nobody needs it any more, whether it goes is your decision.',
        }
      }
      const facts = [`${f.red} of ${times(f.finished ?? 0, 'run')} in two weeks were red, and no required check waits for it.`]
      const since = f.drawn ? f.drawn.length - 1 - f.drawn.map((r) => r.is).lastIndexOf('red') : 0
      if (since >= GREEN_AGAIN) facts.push(`The last ${since} runs were green, so it may be repaired already.`)
      if (f.mergedRed) facts.push(`At least ${times(f.mergedRed, 'pull request was', 'pull requests were')} merged while it was red.`)
      return { title: `“${f.job}” is often red and stops nothing`, facts, advice: 'Find out why it is red and repair it. Then make it a required check, so that red stops a merge. If nobody needs it any more, whether it goes is your decision.' }
    }
    case 'time_limit': {
      const limit = f.limitMinutes ?? 0
      const facts = [
        f.limitSeen === 'same_length'
          ? `It stopped ${times(f.atLimit ?? 0, 'time')} in two weeks after the same time, ${times(limit, 'minute')}. That looks like a time limit, but GitHub did not say so.`
          : `It was stopped ${times(f.atLimit ?? 0, 'time')} in two weeks at the limit of ${times(limit, 'minute')}.`,
      ]
      if (f.medianSeconds === undefined) facts.push('No run was green in these two weeks.')
      else facts.push(`A typical green run takes ${took(f.medianSeconds)}, and nine of ten take ${took(f.p90Seconds ?? f.medianSeconds)} or less.`)
      const longest = Math.max(0, ...(f.drawn ?? []).map((r) => (r.is === 'green' ? r.seconds ?? 0 : 0)))
      if (longest > limit * 60 * OVER_LIMIT) facts.push(`A green run took ${took(longest)}, which is longer: the limit was changed, or something else stopped the others.`)
      if (f.before !== undefined && f.after !== undefined) facts.push(`It was ${took(f.before)} in the week before and ${took(f.after)} in the last week.`)
      const by = f.stoppedBy
      const early = by ? [by.newer_commit > 0 && `${ciHours(by.newer_commit)} a week by a newer commit`, by.red_job > 0 && `${ciHours(by.red_job)} a week after another job was red`].filter(Boolean) : []
      if (early.length) facts.push(`Other runs were stopped early too: ${early.join(', ')}.`)
      const near = Math.max(f.p90Seconds ?? 0, f.after ?? 0) >= limit * 60 * NEAR_LIMIT
      return {
        title: f.limitSeen === 'same_length' ? `“${f.job}” probably runs into a time limit` : `“${f.job}” was stopped at its time limit`,
        facts,
        advice: f.medianSeconds === undefined
          ? 'Open one of the stopped runs and see which step it was in. Raise the limit only if that step was still working.'
          : near
            ? 'Green runs come close to the limit. Find the step that takes the time first; a higher limit alone only moves the problem.'
            : 'Green runs are far from the limit, so the stopped ones probably hung. A higher limit only makes them hang longer. Open one and see which step it was in.',
      }
    }
  }
}
