/**
 * FILE: apps/admin/src/components/settings/telegramStatus.ts
 * PURPOSE: The Telegram bot row's verdict on Settings → Report by voice. The webhook
 *          counts as connected only when the server says it registered one
 *          (`webhook_registered`); `webhook_url` is where it would point and
 *          is always returned, so it proves nothing.
 */

import type { RowStatusValue } from './SettingsRow'

export interface TelegramStatusData {
  configured?: boolean
  webhook_registered?: boolean
  bindings?: unknown[]
}

/** `read` is how the server's answer stands: a webhook that was not read is not a webhook that is missing. */
export function telegramRowStatus(tokenSaved: boolean, data: TelegramStatusData | null | undefined, read: 'ok' | 'loading' | 'failed' = 'ok'): RowStatusValue {
  if (!data && read === 'failed') return { state: 'checking', label: 'Could not be read', detail: 'Whether Telegram is connected could not be read.' }
  if (!data && read === 'loading' && tokenSaved) return { state: 'checking', label: 'Checking…' }
  if (!tokenSaved) return { state: 'not_connected' }
  if (data?.webhook_registered !== true) {
    return { state: 'attention', detail: 'Connect the webhook so Telegram can deliver voice notes to Mushi Mushi.' }
  }
  const linked = data.bindings?.length ?? 0
  if (linked === 0) return { state: 'attention', detail: 'No chat linked yet. Make a link code and send it to the bot.' }
  return { state: 'working', detail: `Webhook connected · ${linked} chat${linked === 1 ? '' : 's'} linked.` }
}
