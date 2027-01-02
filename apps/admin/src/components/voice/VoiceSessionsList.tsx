/**
 * FILE: apps/admin/src/components/voice/VoiceSessionsList.tsx
 * PURPOSE: Recent voice intakes for the active project (plan C7 "activity
 *          card: last 20 intakes, status, PR link"): the state with its steps as marks
 *          on a line (lib/voiceSteps.ts), those that wait for a yes first, verbatim
 *          transcript excerpt, report / fix / PR links, and inline Confirm / Cancel
 *          for sessions still waiting on the gate.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, RelativeTime, Section } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import { useEntitlements } from '../../lib/useEntitlements'
import { fixesForReportPath } from '../../lib/fixDeepLink'
import { voiceSteps } from '../../lib/voiceSteps'
import { StepLine } from '../signal/StepLine'
import { BrandIcon } from '../ui/BrandIcon'
import { IconExternalLink, IconGlobe, IconMic, IconMobile, IconTerminal } from '../icons'
import {
  canConfirmVoiceSession,
  effectiveVoiceStatus,
  voiceActionLabel,
  voiceStatusLabel,
  voiceStatusTone,
  type VoiceSession,
} from '../../lib/voiceIntake'

const LINK = `inline-flex min-h-6 items-center gap-1 text-sm ${LINK_ACCENT}`

interface VoiceSessionsListProps {
  sessions: VoiceSession[]
  onConfirm: (session: VoiceSession) => void
  onCancel: (session: VoiceSession) => void
  /** Session id currently being confirmed / cancelled. */
  pendingId: string | null
  /** False while the project has voice intake off: the recorder is disabled. */
  intakeEnabled: boolean
}

/** Where a request came from (the server's VoiceSource), with its own sign. */
const SOURCE: Record<string, { label: string; icon: ReactNode }> = {
  ios_shortcut: { label: 'Phone', icon: <IconMobile size={14} /> },
  slack: { label: 'Slack', icon: <BrandIcon brand="slack" size={14} decorative /> },
  telegram: { label: 'Telegram', icon: <BrandIcon brand="telegram" size={14} decorative /> },
  pwa: { label: 'This console', icon: <IconGlobe size={14} /> },
  api: { label: 'API', icon: <IconTerminal size={14} /> },
}

function VoiceSource({ source }: { source: string }) {
  const known = SOURCE[source]
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      {known ? <span aria-hidden="true" className="inline-flex">{known.icon}</span> : null}
      <span className="sr-only">from </span>
      {known?.label ?? source}
    </span>
  )
}

function excerpt(text: string | null | undefined, max = 160): string {
  if (!text) return ''
  const t = text.trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

export function VoiceSessionsList({ sessions, onConfirm, onCancel, pendingId, intakeEnabled }: VoiceSessionsListProps) {
  // Only someone who may change the app starts or discards a request (intake-voice.ts).
  const { canEditProject } = useEntitlements()
  const waits = (s: VoiceSession) => effectiveVoiceStatus(s) === 'awaiting_confirm'
  const inOrder = [...sessions].sort((a, b) => Number(waits(b)) - Number(waits(a)))
  return (
    <Section title="Recent voice requests" icon={<IconMic className="h-4 w-4" />}>
      {sessions.length === 0 ? (
        // Plain lines in the section, not a dashed box inside the card.
        <div className="space-y-1" data-testid="voice-sessions-empty">
          <p className="text-sm text-fg-secondary">No voice requests yet.</p>
          <p className="text-xs text-fg-secondary">
            {!canEditProject
              ? 'What your team says to the app shows up here.'
              : intakeEnabled
              ? "Tap to talk above, share a voice memo into the app, or send a voice note to the project's Telegram bot. The first transcript shows up here with a Confirm button."
              : 'Tap to talk, share a voice memo into the app, or send a voice note to the Telegram bot.'}
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-edge-subtle" data-testid="voice-sessions">
          {inOrder.map((s) => {
            const status = effectiveVoiceStatus(s)
            const awaiting = canEditProject && canConfirmVoiceSession(s)
            const busy = pendingId === s.id
            return (
              // The state, what was asked with its answer, and where it went each keep a column of their own; below that they stack.
              <li key={s.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-2.5 text-sm first:pt-0 last:pb-0 lg:flex-nowrap">
                <span className="flex w-40 shrink-0 flex-col items-start gap-1 max-lg:w-auto">
                  <Badge tone={voiceStatusTone(status)}>{voiceStatusLabel(status)}</Badge>
                  <StepLine label="Voice request" steps={voiceSteps(s)} />
                </span>
                <div className="min-w-0 flex-1 max-lg:order-3 max-lg:basis-full">
                  {/* A refused request has no summary: what was asked is the title, never what it would have become. */}
                  <p className="font-medium text-fg" title={s.summary ? undefined : s.transcript ?? undefined}>
                    {s.summary || excerpt(s.transcript) || (s.action ? voiceActionLabel(s.action) : 'Voice request')}
                  </p>
                  {s.summary && s.transcript && s.transcript.trim() !== s.summary.trim() && (
                    <p className="text-fg-secondary" title={s.transcript}>
                      “{excerpt(s.transcript)}”
                    </p>
                  )}
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-secondary">
                    {(s.summary || s.transcript) && status !== 'refused' ? <span>{voiceActionLabel(s.action)}</span> : null}
                    {s.source ? <VoiceSource source={s.source} /> : null}
                  </p>
                  {s.reason ? (
                    <p className="mt-1 text-xs text-fg">{s.reason}</p>
                  ) : status === 'refused' ? (
                    // A server from before `reason`: every refusal has this one (refusesPrivilegedVerbs).
                    <p className="mt-1 text-xs text-fg">
                      {s.message || 'A voice request never merges, deploys, deletes or touches production. Do that in the console.'}
                    </p>
                  ) : s.message && !s.summary ? (
                    <p className="mt-1 text-xs text-fg">{s.message}</p>
                  ) : null}
                  {status === 'expired' && s.status === 'awaiting_confirm' && (
                    <p className="mt-1 text-xs text-fg-secondary">
                      The 10 minutes to confirm have passed and nothing was sent to an agent. Send the request again.
                    </p>
                  )}
                  {status === 'awaiting_confirm' && !awaiting && (
                    <p className="mt-1 text-xs text-fg-secondary">
                      You can&rsquo;t confirm this request from here. Ask someone with edit access to this project, or send it again.
                    </p>
                  )}
                  {/* Under what they answer, on every width: at the far edge of a wide screen nobody saw them together. */}
                  {awaiting && (
                    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 lg:mt-2">
                      <Btn kind="save" variant="ghost" size="sm" onClick={() => onConfirm(s)} loading={busy} disabled={busy} title="Start exactly what the transcript says">
                        Confirm
                      </Btn>
                      <Btn kind="quiet" variant="cancel" size="sm" onClick={() => onCancel(s)} disabled={busy} title="Discard this request">
                        Cancel
                      </Btn>
                    </div>
                  )}
                </div>
                {(s.report_id || s.pr_url) && (
                  <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 max-lg:order-4 max-lg:basis-full">
                    {s.report_id && (
                      <Link to={`/reports/${s.report_id}`} className={LINK}>
                        Report
                      </Link>
                    )}
                    {s.report_id && s.dispatch_id && (
                      <Link to={fixesForReportPath(s.report_id)} className={LINK}>
                        See fix attempt
                      </Link>
                    )}
                    {s.pr_url && (
                      <a href={s.pr_url} target="_blank" rel="noopener noreferrer" className={LINK}>
                        Draft PR <IconExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                )}
                {s.created_at && (
                  <span className="shrink-0 text-xs whitespace-nowrap text-fg-secondary max-lg:order-2 max-lg:ml-auto lg:min-w-24 lg:text-right">
                    <RelativeTime value={s.created_at} />
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}
