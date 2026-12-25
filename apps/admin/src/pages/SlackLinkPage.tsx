/**
 * FILE: apps/admin/src/pages/SlackLinkPage.tsx
 * PURPOSE: Finish linking a Slack user to your Mushi account (ADR 0093). The
 *          Slack user got this one-time link by pressing a Mushi button.
 *          Nothing links until you confirm, and the page says exactly which
 *          Slack user will act as you.
 */
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { EntryFacts, EntryFoot, EntryPage, EntryWaiting } from '../components/entry/EntryPage'
import { Btn } from '../components/ui'
import { useAuth } from '../lib/auth'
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

  // Inside the console: its sidebar carries the name.
  const frame = { framed: true, brand: false, 'data-testid': 'slack-link-page' } as const

  if (done) {
    return (
      <EntryPage {...frame} mark="ok" announce="status" title="Slack account linked" lead="Go back to Slack and press the button again.">
        <Link to="/settings?tab=general#slack-links" className="text-sm text-brand underline">
          See linked Slack accounts
        </Link>
      </EntryPage>
    )
  }
  if (error) return <EntryPage {...frame} mark="no" announce="alert" title="Your Slack account is not linked" lead={error} />
  if (!preview) return <EntryWaiting framed brand={false} text="Checking the link…" />

  return (
    <EntryPage
      {...frame}
      title="Link your Slack account"
      lead={
        <>
          <p>This Slack user will act as you when it presses Mushi Mushi buttons.</p>
          <p>It can do that only on the apps where your role allows it.</p>
        </>
      }
    >
      <EntryFacts
        items={[
          { label: 'Slack user ID', value: <code className="font-mono">{preview.slackUserId}</code> },
          { label: 'Slack workspace ID', value: <code className="font-mono">{preview.slackTeamId}</code> },
          ...(session?.user?.email ? [{ label: 'Signed in as', value: session.user.email }] : []),
        ]}
      />
      <p className="text-sm font-semibold text-fg">Only link it if this is your own Slack account.</p>
      <EntryFoot afterText fill={false} className="sm:gap-4">
        <Btn kind="save" glyph="link" onClick={() => void confirm()} disabled={busy} loading={busy}>
          Link my Slack account
        </Btn>
        <Link to="/dashboard" className="text-sm text-fg-secondary underline max-sm:self-center max-sm:py-2">
          Cancel
        </Link>
      </EntryFoot>
    </EntryPage>
  )
}
