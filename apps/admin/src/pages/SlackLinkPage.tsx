/**
 * FILE: apps/admin/src/pages/SlackLinkPage.tsx
 * PURPOSE: Finish linking a Slack user to your Mushi account (ADR 0093). The
 *          Slack user got this one-time link by pressing a Mushi button.
 *          Nothing links until you confirm, and the page says exactly which
 *          Slack user will act as you.
 */
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Btn, Card, Loading } from '../components/ui'
import { useAuth } from '../lib/auth'
import { HelpNote } from '../components/ui/HelpNote'
import { confirmSlackLink, previewSlackLink, SLACK_LINK_INVALID, type SlackLinkPreview } from '../lib/slackLink'

export function SlackLinkPage() {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const { session } = useAuth()
  const [preview, setPreview] = useState<SlackLinkPreview | null>(null)
  const [error, setError] = useState<string | null>(token ? null : SLACK_LINK_INVALID)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    void previewSlackLink(token).then((res) => {
      if (cancelled) return
      if (res.ok) setPreview(res.preview)
      else setError(res.message)
    })
    return () => {
      cancelled = true
    }
  }, [token])

  const confirm = async () => {
    setBusy(true)
    const res = await confirmSlackLink(token)
    setBusy(false)
    if (res.ok) setDone(true)
    else setError(res.message)
  }

  if (!error && !preview && !done) return <Loading text="Checking the link…" />

  return (
    <main className="mx-auto max-w-md p-6">
      <Card className="space-y-3 p-5" data-testid="slack-link-page">
        <h1 className="text-sm font-semibold text-fg">Link your Slack account</h1>
        {done ? (
          <>
            <p className="text-xs text-fg-secondary">Linked. Go back to Slack and press the button again.</p>
            <Link to="/settings?tab=general#slack-links" className="text-xs text-brand underline">
              See linked Slack accounts
            </Link>
          </>
        ) : error ? (
          <p className="text-xs text-fg-secondary">{error}</p>
        ) : preview ? (
          <>
            <HelpNote>
              Slack user <code>{preview.slackUserId}</code> in workspace <code>{preview.slackTeamId}</code> will act as you
              {session?.user?.email ? <> ({session.user.email})</> : null} when it presses Mushi buttons, on the apps where
              your role allows it.
            </HelpNote>
            <p className="text-xs font-medium text-fg">Only link it if this is your own Slack account.</p>
            <div className="flex gap-2">
              <Btn kind="save" glyph="link" size="sm" onClick={() => void confirm()} disabled={busy}>
                Link my Slack account
              </Btn>
              <Link to="/dashboard" className="self-center text-xs text-fg-muted underline">
                Cancel
              </Link>
            </div>
          </>
        ) : null}
      </Card>
    </main>
  )
}
