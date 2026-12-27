/**
 * FILE: apps/admin/src/components/upkeep/CiUpkeepSection.tsx
 * PURPOSE: What upkeep finds in the app's CI (ADR 0162): "Check now" with what the look is doing and how it ended,
 *          the switch for a look every day, the list worth most first, "Useful" or "Not useful" for each find, and a rule
 *          that switched itself off because of those.
 *          A server without it shows nothing here.
 */

import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn, Section } from '../ui'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'
import { ListRow, ListRows } from '../ui/page-layout'
import { CiFindPicture } from './CiFindPicture'
import { CiLookTime, useStillToCome } from './CiLookRunning'
import { StatusGlyph } from '../signal/StatusGlyph'
import { answerCiFind, connectGithubPage, endedSince, findKey, findNumber, findTitle, LOOK_FAILED, LOOK_POLL_MS, lookComesIn, lookResult, moreNumbers, pictureWords, RULE_LABEL, saveCiUpkeep, startCiLook, switchCiRuleOn, unjudgedLines, type CiAnswer, type CiFindEntry, type CiUpkeepView } from '../../lib/ciUpkeep'
import { LINK_ACCENT } from '../../lib/chipTone'
import { consoleClock, consoleDate, pluralize, pluralizeWithCount } from '../../lib/format'
import { useToast } from '../../lib/toast'
import { isOlderServer } from '../../lib/upkeep'
import { useIdleGatedReload } from '../../lib/userIdle'

const TITLE = 'Checks that waste time'
const FIRST = 10
/** Letters of a job's name in a line: on a phone, where two lines have to hold the verdict too, and on wider pages. */
const SHORT_NAME = 28
const LONG_NAME = 40
const ANSWERS: ReadonlyArray<{ id: CiAnswer; label: string }> = [{ id: 'useful', label: 'Useful' }, { id: 'not_useful', label: 'Not useful' }]

/** Inside an open row: tells the list that it is open, and when it closes. */
function RowIsOpen({ id, onChange }: { id: string; onChange: (id: string, open: boolean) => void }) {
  useLayoutEffect(() => {
    onChange(id, true)
    return () => onChange(id, false)
  }, [id, onChange])
  return null
}

/** `ci` is the reading of ciUpkeepPath: the page has it, because finds change what stands first. */
export function CiUpkeepSection({ projectId, mayChange, ci, filled }: { projectId: string; mayChange: boolean; /** The page has no filled button of its own, so the one in an open find is. */ filled: boolean; ci: { data: CiUpkeepView | null; error: string | null; reload: () => void } }) {
  const toast = useToast()
  const { data, error, reload } = ci
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState(false)
  // In the order they were opened: at most one button of the page is filled, the one in the row opened last.
  const [opened, setOpened] = useState<readonly string[]>([])
  const onRow = useCallback((id: string, open: boolean) => setOpened((o) => [...o.filter((x) => x !== id), ...(open ? [id] : [])]), [])

  const [starting, setStarting] = useState(false)
  // The look this person started, until a reading of the page knows it.
  const [started, setStarted] = useState<string | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  // The list as it was at the press, so the end can say what is new in it. Null: there was no list yet.
  const [before, setBefore] = useState<readonly string[] | null>(null)
  const seen = Boolean(started && data && (data.running || endedSince(started, [data.look?.at, data.failedAt])))
  const startedAt = data?.running?.startedAt ?? (seen ? null : started)
  const running = startedAt !== null
  const resting = useStillToCome(data?.restUntil)
  const poll = useIdleGatedReload(reload)
  useEffect(() => {
    if (!running) return
    const t = window.setInterval(poll, LOOK_POLL_MS)
    return () => window.clearInterval(t)
  }, [running, poll])

  if (!data) return error && !isOlderServer(error) ? <Section title={TITLE}><p className="text-sm text-fg-secondary">This could not be loaded. <Btn kind="quiet" size="sm" variant="ghost" onClick={reload}>Try again</Btn></p></Section> : null

  const { look, finds } = data
  const change = async (send: () => Promise<{ ok: boolean; error?: { message?: string } | null }>, done: string) => {
    setBusy(true)
    const res = await send()
    setBusy(false)
    if (!res.ok) return toast.error('Not saved', res.error?.message ?? 'Try again.')
    toast.success(done)
    reload()
  }
  const answer = async (find: CiFindEntry, said: CiAnswer) => {
    setBusy(true)
    const res = await answerCiFind(projectId, find.findingId, said)
    setBusy(false)
    if (!res.ok) return toast.error('Not saved', res.error?.message ?? 'Try again.')
    if (res.data?.rule?.off) toast.success('Thank you', `"${RULE_LABEL[find.rule]}" is off now, because too many of its finds were not useful.`)
    else toast.success('Thank you')
    reload()
  }
  const check = async () => {
    setStarting(true)
    setRefused(null)
    setBefore(look ? finds.map(findKey) : null)
    const res = await startCiLook(projectId)
    setStarting(false)
    if (res.ok) setStarted(res.data?.running.startedAt ?? null)
    // Another person or the daily look was faster: the page shows that one.
    else if (res.error?.code !== 'TASK_ALREADY_RUNNING') setRefused(res.error?.message ?? 'Try again.')
    reload()
  }
  // Whoever switches it on wants to see what it does, not to wait for tomorrow.
  const switchOn = async () => {
    setBusy(true)
    const res = await saveCiUpkeep(projectId, true)
    setBusy(false)
    if (!res.ok) return toast.error('Not saved', res.error?.message ?? 'Try again.')
    toast.success('Mushi Mushi looks at your CI every day')
    if (canCheck && !running && !resting) await check()
    else reload()
  }
  // A server from before "Check now" does not say whether there is a repository.
  const canCheck = mayChange && data.connected === true
  const several = new Set(finds.map((f) => f.repo)).size > 1
  const off = data.rules.filter((r) => r.off)

  const checkButton = canCheck ? (
    <Btn kind="run" glyph="refresh" size="sm" variant={filled && !look && !running ? 'primary' : 'ghost'} loading={starting} disabled={starting || running || resting} onClick={() => void check()}>
      {running ? 'Checking' : 'Check now'}
    </Btn>
  ) : null
  // The end of a look that this person started stands here until the page is left.
  const result = started && !running && endedSince(started, [look?.at]) ? lookResult(before, finds) : null
  const lookState = (
    <div role="status" className="max-w-prose text-sm text-fg-secondary empty:hidden" data-testid="ci-look-state">
      {running ? <p>Looking at your checks now <CiLookTime startedAt={startedAt} />. It usually takes about a minute. You can leave this page.</p> : null}
      {result ? <p className="flex items-baseline gap-1.5 font-medium text-fg" data-testid="ci-look-result"><StatusGlyph tone="ok" />{result}</p> : null}
      {refused && !running ? <p>Not started. {refused}</p> : null}
      {data.failedAt && !running ? <p>The look at {consoleDate(data.failedAt, { time: true })} does not count. {LOOK_FAILED[data.failedWhy ?? 'unknown']}{data.enabled ? ' It is also tried again within the hour.' : ''}</p> : null}
      {resting && !running && canCheck ? <p>You can check again from {consoleClock(data.restUntil)}.</p> : null}
      {data.connected === false ? <p>This app has no GitHub repository, so there is nothing to look at yet. <Link to={connectGithubPage(projectId)} className={LINK_ACCENT}>Connect GitHub</Link></p> : null}
    </div>
  )

  if (!data.enabled && !look) {
    return (
      <Section title={TITLE}>
        <p className="max-w-prose text-sm text-fg-secondary">
          Mushi Mushi can list which GitHub Actions jobs cost you time. It only reads. It uses no AI.
        </p>
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-fg-secondary" aria-label="What it looks for">
          {Object.values(RULE_LABEL).map((label) => <li key={label}>{label}</li>)}
        </ul>
        <div className="mt-3 flex flex-col items-start gap-2">
          {lookState}
          {mayChange ? (
            <div className="flex flex-wrap items-center gap-2">
              {checkButton}
              <Btn kind="save" size="sm" variant="ghost" loading={busy} disabled={busy || starting} onClick={() => void switchOn()}>
                Look every day
              </Btn>
            </div>
          ) : null}
        </div>
      </Section>
    )
  }

  return (
    <Section
      title={TITLE}
      hint="Mushi Mushi goes through your GitHub Actions jobs. It only reads. It uses no AI. Each line has a fix prompt for your coding agent."
      action={mayChange ? (
        <span className="flex flex-wrap items-center justify-end gap-2">
          {checkButton}
          <Btn kind="quiet" size="sm" variant="ghost" disabled={busy || starting} onClick={() => void (data.enabled ? change(() => saveCiUpkeep(projectId, false), 'The daily look is off') : switchOn())}>
            {data.enabled ? 'Stop looking every day' : 'Look every day'}
          </Btn>
        </span>
      ) : null}
    >
      {lookState}
      <p className="text-sm text-fg-secondary tabular-nums empty:hidden" data-testid="ci-upkeep-line">
        {!look
          ? running || data.connected === false ? '' : `The first daily look comes ${data.queue ? lookComesIn(data.queue.ahead) : 'within the hour'}.`
          : look.jobs === 0
            ? look.jobsLeftOut ? 'There was no job that counts yet.' : <>There were no GitHub Actions jobs to look at. Mushi Mushi reads them through the GitHub connection of this app. <Link to={connectGithubPage(projectId)} className={LINK_ACCENT}>Check the connection</Link></>
            : look.tooManyJobs
              ? `There were ${look.jobs.toLocaleString('en-US')} jobs in two weeks. That is more than one look can read, so none were judged.`
              : `${finds.length === 0 ? 'Nothing found' : `${finds.length} found`} in ${look.jobs.toLocaleString('en-US')} ${pluralize(look.jobs, 'job')} from ${pluralizeWithCount(look.days, 'day')}, ${consoleDate(look.at, { time: true })}.`}
        {look?.runs ? ` Checked ${look.runs.checked.toLocaleString('en-US')} of ${look.runs.of.toLocaleString('en-US')} runs so far.${data.enabled ? ' The rest follows with the next look.' : ''}` : ''}
        {look && !data.enabled ? ' The daily look is off.' : ''}
        {look && look.jobs > 0 && data.enabled && look.days < 14 ? ' It looks at 14 days, so more may show up later.' : ''}
      </p>
      {finds.length > 0 ? (
        <ListRows ordered className="mt-3" aria-label="What was found in your CI" data-testid="ci-upkeep-list">
          {(all ? finds : finds.slice(0, FIRST)).map((f, i) => (
            <ListRow
              key={f.findingId}
              mark={<StatusGlyph tone={f.answer === 'not_useful' ? 'off' : 'info'} />}
              title={<><span className="sm:hidden">{findTitle(f, SHORT_NAME)}</span><span className="max-sm:hidden">{findTitle(f, LONG_NAME)}</span></>}
              sub={f.answer === 'not_useful' ? 'You said: not useful' : <span className="tabular-nums">{findNumber(f)}</span>}
              meta={<CiFindPicture find={f} first={i === 0} />}
              toggleLabel={`More on ${f.title}`}
              detail={
                <div className="flex max-w-prose flex-col gap-2 wrap-anywhere text-sm text-fg-secondary">
                  <RowIsOpen id={f.findingId} onChange={onRow} />
                  <p>{[...f.facts, ...moreNumbers(f)].join(' ')}</p>
                  <p className="text-fg">{f.advice}</p>
                  {[...f.job].length > SHORT_NAME ? <p className={`text-xs ${[...f.job].length > LONG_NAME ? '' : 'sm:hidden'}`}>Job: {f.job}</p> : null}
                  <p className="text-xs">Workflow: {f.workflow}{several ? `, in ${f.repo}` : ''}</p>
                  {f.runs.length > 0 ? (
                    <p>
                      Runs that show it:{' '}
                      {f.runs.map(({ id, attempt, url }, i) => (
                        <span key={url}>
                          {i > 0 ? ', ' : ''}
                          <a href={url} target="_blank" rel="noreferrer" className={LINK_ACCENT}>{id}{attempt > 1 ? ` (attempt ${attempt})` : ''}</a>
                        </span>
                      ))}
                    </p>
                  ) : null}
                  <p className="text-xs empty:hidden">{pictureWords(f)?.key}</p>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <CopyPromptButton variant={filled && opened.at(-1) === f.findingId && f.answer !== 'not_useful' ? 'primary' : 'tonal'} text={f.fixPrompt} label="Copy the fix prompt" title="Paste it into your coding agent. It says what was seen, what is not proven, and what has to stay true." />
                    {mayChange ? (
                      <div className="flex flex-wrap gap-1" role="group" aria-label="Was this useful?">
                        {ANSWERS.map((a) => (
                          <Btn key={a.id} kind="quiet" size="sm" variant="invisible" aria-pressed={f.answer === a.id} disabled={busy} onClick={() => void answer(f, a.id)}>
                            {a.label}
                          </Btn>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              }
            />
          ))}
        </ListRows>
      ) : null}
      {finds.length > FIRST ? (
        <Btn kind="open" size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show ${finds.length - FIRST} more`}
        </Btn>
      ) : null}
      {off.map((r) => (
        <p key={r.rule} className="mt-2 text-sm text-fg-secondary">
          “{RULE_LABEL[r.rule]}” switched itself off: {r.notUseful} of {r.answers} answers in your organization were “Not useful”.{' '}
          {mayChange ? <Btn kind="quiet" size="sm" variant="ghost" disabled={busy} onClick={() => void change(() => switchCiRuleOn(projectId, r.rule), `"${RULE_LABEL[r.rule]}" is on again`)}>Switch it on again</Btn> : null}
        </p>
      ))}
      {look ? unjudgedLines(look).map((line) => <p key={line} className="mt-2 max-w-prose wrap-anywhere text-xs text-fg-secondary">{line}</p>) : null}
    </Section>
  )
}
