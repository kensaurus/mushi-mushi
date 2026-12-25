/**
 * FILE: apps/admin/src/lib/mailFailure.ts
 * PURPOSE: Tell us when a link that was asked for by mail could not be sent. The page gives the
 *          same answer either way (`mailRequestError`), so nobody would report it.
 */
import { Sentry } from './sentry'

type Mail = 'password reset' | 'sign-in link' | 'confirmation'

interface MailError {
  status?: number
  code?: string
  message?: string
}

/**
 * The sign-in server sent all the mail it may send for now. The pause between two mails to one address has
 * the same code and other words ("you can only request this after …"): anybody can cause that by pressing
 * twice, so it is not a fault.
 */
function serverMailLimit(error: MailError): boolean {
  return error.code === 'over_email_send_rate_limit' && /email rate limit exceeded/i.test(error.message ?? '')
}

/** Once per kind and page load: a fault that lasts must not use up the error quota. */
const noted = new Set<string>()

/** Names what was asked for, never who asked: the server's own words can hold the address. */
export function noteMailFailure(mail: Mail, error: MailError | null): void {
  if (!error) return
  const limit = serverMailLimit(error)
  if (!limit && (error.status ?? 0) < 500) return
  const title = `${limit ? 'Mail limit reached' : 'Mail not sent'}: ${mail}`
  if (noted.has(title)) return
  noted.add(title)
  Sentry.captureMessage(title, {
    level: limit ? 'warning' : 'error',
    tags: { surface: 'auth-mail' },
    extra: { status: error.status ?? null, code: error.code ?? null },
  })
}
