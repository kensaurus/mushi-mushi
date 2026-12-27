/**
 * FILE: packages/server/supabase/functions/_shared/voice-session-reason.ts
 * PURPOSE: Why a voice request was refused or failed, as one plain sentence for the console's voice
 *          list and the voice API (`reason`). voice_intake_sessions.refusal_reason holds a code, a
 *          storage error, a dispatch code or the words that matched in the transcript, so the stored
 *          text itself never leaves the server.
 *
 * Pure: no imports. voice-session-reason.test.ts checks that every code voice-intake.ts stores has a
 * sentence here.
 */

const REFUSED = 'Voice requests never merge, deploy or delete, and never touch production or secrets. This one mentions one of these, so use the console for it.'
const FAILED = 'The request could not be completed. Send it again.'

const FAILED_BY_CODE: ReadonlyMap<string, string> = new Map([
  ['no_input', 'The request held no recording and no text.'],
  ['empty_transcript', 'No speech was heard in the recording.'],
  ['audio_too_large', 'The recording is too large (25 MB at most).'],
  ['audio_too_long', 'The recording is too long. Send a shorter one.'],
  ['unsupported_mime', 'This audio format is not supported. Use ogg, m4a, mp3, webm or wav.'],
  ['stt_failed', 'The recording could not be turned into text. Check the OpenAI key in Settings → AI keys, then send it again.'],
  // Stored as "storage: <error>".
  ['storage', 'The uploaded recording could not be read. Send it again.'],
  ['daily_minutes_cap', "The app's voice minutes for today are used up. Try again tomorrow."],
  ['report_insert_failed', 'The report could not be saved. Send the request again.'],
  ['missing_report', 'The request has no report, so no fix could start. Send it again.'],
  ['autofix_disabled', 'Fixes are turned off for this app. Turn them on in Settings → General, then send the request again.'],
  ['internal_error', 'Something went wrong while the request was handled. Send it again.'],
])

/** Stored as "dispatch:<code>": why the confirmed request started no fix (dispatch.ts, safety-stops.ts, fix-report-truth.ts). */
const NO_FIX = 'The fix could not be started. Open the report to see where it stands.'
const NO_FIX_BY_CODE: ReadonlyMap<string, string> = new Map([
  ['SIGNAL_NOT_PROMOTED', 'No fix was started, because no person reported this problem. Promote it to a bug first.'],
  ['FEATURE_REQUEST', 'No fix was started, because the report is a feature request. Change its category if it is a bug.'],
  ['DRIFT_CONFIRM_FIRST', 'No fix was started, because the removals this finding saved are not confirmed yet. Confirm them on the page "Is it safe to ship?" first.'],
  ['UPKEEP_FIX', 'No fix was started, because this is an upkeep pull request, and no agent changes it. Change its branch on GitHub, or close it.'],
  ['REPORT_DISMISSED', 'No fix was started, because the report was dismissed. Reopen it to start one.'],
  ['ALREADY_FIXED', 'No fix was started, because the report is already fixed. Reopen it to start another.'],
  ['PROJECT_PAUSED', 'No fix was started, because fixes are paused for this app.'],
  ['PLATFORM_PAUSED', 'No fix was started, because Mushi Mushi has paused fixes for every app.'],
  ['SAFETY_STOP', 'No fix was started, because a safety stop is on for this app.'],
  ['SAFETY_UNAVAILABLE', 'No fix was started, because the safety stops could not be checked. Try again in a few minutes.'],
])

function voiceSessionReason(status: string, stored: string | null | undefined): string | null {
  if (status === 'refused') return REFUSED
  if (status !== 'failed') return null
  const [code, dispatchCode] = (stored ?? '').split(':').map((part) => part.trim())
  if (code === 'dispatch') return NO_FIX_BY_CODE.get(dispatchCode ?? '') ?? NO_FIX
  return FAILED_BY_CODE.get(code ?? '') ?? FAILED
}

type Session = Record<string, unknown> & { id: string; status: string }
export type VoiceSessionRow = Session & { refusal_reason: string | null }

/** A session row as the API answers it: `reason` in place of the stored `refusal_reason`. */
export function voiceSessionForClient(row: VoiceSessionRow): Session & { reason: string | null } {
  const { refusal_reason, ...session } = row
  return { ...session, reason: voiceSessionReason(row.status, refusal_reason) }
}
