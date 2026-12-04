/**
 * FILE: apps/admin/src/components/credits/WhoFixesSection.tsx
 * PURPOSE: /credits "Who fixes your bugs, and who pays" (owner, 2026-12-02:
 *          "make this easy to see from mushi console"). First the accounts
 *          that pay: Cursor keys (with Cursor's own answer where it was
 *          asked), each app's Integrations key, and your workers' sign-ins.
 *          Then one row per app: can it be fixed now, who fixes it in order,
 *          who pays for each, the review follow-up key, and the one next step.
 *
 *          Flat and ruled (ADR 0099): two tables, hairline rows, a mark and a
 *          word for every state. The rules live in lib/whoFixes.ts.
 */

import { Link } from 'react-router-dom'
import { StatusMark, StatusPill } from '../signal/StatusMark'
import { cloudAccounts, accountStateLine, workerLogins, whoFixesRows, type WhoFixesData } from '../../lib/whoFixes'
import type { WorkLanesData } from '../../lib/workers'

interface Props {
  data: WhoFixesData
  lanes: WorkLanesData | null | undefined
  now: Date
}

const KIND_WORD: Record<WhoFixesData['accounts'][number]['kind'], string> = {
  app: 'Cursor key, one app',
  shared: 'Cursor key, shared',
  universal: 'Cursor key, every app',
  integrations: 'Integrations key',
  server: 'Server key',
}

const linkClass = 'font-medium text-brand underline underline-offset-2 max-sm:inline-flex max-sm:min-h-10 max-sm:items-center'

export function WhoFixesSection({ data, lanes, now }: Props) {
  const rows = whoFixesRows(data, lanes, now.getTime())
  const keys = cloudAccounts(data)
  const logins = workerLogins(lanes)
  const blocked = rows.filter((r) => !r.canFix).length
  if (rows.length === 0) return <p className="text-xs text-fg-muted">No app yet. Add one, and this shows who fixes its bugs.</p>
  return (
    <div className="space-y-4" data-testid="who-fixes">
      <p className="flex items-center gap-2 text-sm font-medium text-fg" data-testid="who-fixes-status">
        <StatusMark status={blocked > 0 ? 'failed' : 'passed'} />
        {blocked > 0
          ? `${blocked} of ${rows.length} ${rows.length === 1 ? 'app' : 'apps'} cannot be fixed now.`
          : `Every app can be fixed now (${rows.length}).`}
      </p>

      <div className="overflow-x-auto">
        <table className="w-full min-w-160 text-left text-xs" data-testid="who-fixes-accounts">
          <caption className="pb-1 text-left text-2xs font-semibold tracking-wide text-fg-muted uppercase">Accounts that pay</caption>
          <thead className="text-2xs text-fg-muted">
            <tr className="border-b border-rule">
              <th className="py-1 pr-3 font-medium">Account</th>
              <th className="py-1 pr-3 font-medium">Kind</th>
              <th className="py-1 pr-3 font-medium">State</th>
              <th className="py-1 pr-3 font-medium">Pays for, when you press Fix it</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule-subtle">
            {keys.map(({ account, name, paysFor, skippedBy }) => {
              const st = accountStateLine(account, now)
              return (
                <tr key={account.id} data-testid={`who-fixes-account-${account.id}`}>
                  <td className="py-1.5 pr-3 font-medium text-fg">{name}</td>
                  <td className="py-1.5 pr-3 text-fg-secondary">
                    {KIND_WORD[account.kind]}
                    {account.spendDown ? ', spending credits' : ''}
                  </td>
                  <td className="py-1.5 pr-3">
                    <StatusPill status={st.status} label={st.text} strike={false} />
                  </td>
                  <td className="py-1.5 pr-3 text-fg-secondary">
                    {paysFor.length > 0 ? paysFor.join(', ') : skippedBy.length > 0 ? `Skipped for ${skippedBy.join(', ')}` : 'No app now'}
                  </td>
                </tr>
              )
            })}
            {logins.map((w) => (
              <tr key={w.hostId} data-testid={`who-fixes-login-${w.hostId}`}>
                <td className="py-1.5 pr-3 font-medium text-fg">
                  {w.signIn.account ?? `${w.agent} sign-in`} on {w.hostname}
                </td>
                <td className="py-1.5 pr-3 text-fg-secondary">{w.agent} sign-in, your worker</td>
                <td className="py-1.5 pr-3">
                  <StatusPill
                    status={!w.online ? 'idle' : w.signIn.ok ? 'passed' : w.signIn.ok === false ? 'failed' : 'idle'}
                    label={w.online ? w.signIn.words : `offline; last said ${w.signIn.words}`}
                    strike={false}
                  />
                </td>
                <td className="py-1.5 pr-3 text-fg-secondary">The apps this worker fixes</td>
              </tr>
            ))}
            {keys.length === 0 && logins.length === 0 && (
              <tr>
                <td colSpan={4} className="py-1.5 text-fg-muted">
                  No Cursor key and no worker yet.{' '}
                  <Link className={linkClass} to="/settings?tab=byok">
                    Add a Cursor key
                  </Link>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-200 text-left text-xs" data-testid="who-fixes-apps">
          <caption className="pb-1 text-left text-2xs font-semibold tracking-wide text-fg-muted uppercase">Your apps</caption>
          <thead className="text-2xs text-fg-muted">
            <tr className="border-b border-rule">
              <th className="py-1 pr-3 font-medium">App</th>
              <th className="py-1 pr-3 font-medium">Can it be fixed now</th>
              <th className="py-1 pr-3 font-medium">Who fixes it, in order</th>
              <th className="py-1 pr-3 font-medium">Who pays</th>
              <th className="py-1 pr-3 font-medium">Answers review findings</th>
              <th className="py-1 pr-3 font-medium">Next step</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule-subtle">
            {rows.map((r) => (
              <tr key={r.projectId} className="align-top" data-testid={`who-fixes-app-${r.projectId}`}>
                <td className="py-1.5 pr-3 font-medium text-fg">{r.name}</td>
                <td className="py-1.5 pr-3">
                  <StatusPill status={r.canFix ? 'passed' : 'failed'} label={r.canFix ? 'Yes' : 'No'} />
                  {r.why && <span className="block text-2xs text-fg-secondary" data-testid={`who-fixes-app-${r.projectId}-why`}>{r.why}</span>}
                </td>
                <td className="py-1.5 pr-3">
                  <ol className="space-y-0.5">
                    {r.fixers.map((f, i) => (
                      <li key={f.id} className="flex items-baseline gap-1.5">
                        <StatusMark status={f.status} />
                        <span className={f.status === 'cancelled' ? 'text-fg-muted' : 'text-fg'}>
                          {i + 1}. {f.who}
                          <span className="text-fg-muted">{f.when === 'own' ? ', on its own' : ', when you ask'}</span>
                          {f.note && <span className="text-fg-muted">: {f.note}</span>}
                        </span>
                      </li>
                    ))}
                  </ol>
                </td>
                <td className="py-1.5 pr-3 text-fg-secondary">
                  <ol className="space-y-0.5">
                    {r.fixers.map((f, i) => (
                      <li key={f.id} className={f.status === 'cancelled' ? 'text-fg-muted line-through decoration-1' : ''}>
                        {i + 1}. {f.pays}
                      </li>
                    ))}
                  </ol>
                </td>
                <td className="py-1.5 pr-3 text-fg-secondary">{r.followups}</td>
                <td className="py-1.5 pr-3">
                  <Link className={linkClass} to={r.action.to} data-testid={`who-fixes-app-${r.projectId}-action`}>
                    {r.action.label} →
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
