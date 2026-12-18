/**
 * FILE: apps/admin/src/components/security/SlackLinksCard.tsx
 * PURPOSE: The Slack accounts that act as you (ADR 0093): one status line,
 *          and Unlink on each. Linking starts in Slack (any Mushi button), so
 *          with nothing linked there is nothing to manage here and the card
 *          stays away (ADR 0069's control budget).
 */
import { useCallback, useEffect, useState } from 'react'
import { Btn } from '../ui'
import { SettingsRow } from '../settings/SettingsRow'
import { listSlackLinks, removeSlackLink, SLACK_LINKS_EMPTY, type SlackLink } from '../../lib/slackLink'
import { useToast } from '../../lib/toast'

export function SlackLinksCard({ id }: { id?: string }) {
  const [links, setLinks] = useState<SlackLink[] | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [hadLinks, setHadLinks] = useState(false)
  const toast = useToast()

  const refresh = useCallback(() => {
    void listSlackLinks().then(
      (rows) => {
        setReadFailed(false)
        setLinks(rows)
        if (rows.length > 0) setHadLinks(true)
      },
      () => setReadFailed(true),
    )
  }, [])
  useEffect(refresh, [refresh])

  const unlink = async (link: SlackLink) => {
    setBusyId(link.id)
    const res = await removeSlackLink(link.id)
    setBusyId(null)
    if (!res.ok) toast.error('Could not unlink', res.message)
    refresh()
  }

  const line = readFailed
    ? 'Could not read your linked Slack accounts. Reload to try again.'
    : links?.length === 0
      ? SLACK_LINKS_EMPTY
      : 'Buttons in Slack act as you when these Slack accounts press them.'

  // A read error always shows: a linked account could be acting as you.
  if (!readFailed && (!links || (links.length === 0 && !hadLinks))) return null

  return (
    <div data-testid="slack-links-card">
      <SettingsRow
        id={id}
        title="Slack buttons"
        purpose={<>{line}</>}
        below={
          links && links.length > 0 ? (
            <ul className="space-y-1">
              {links.map((link) => (
                <li key={link.id} className="flex flex-wrap items-center justify-between gap-2 text-sm text-fg-secondary">
                  <span>
                    Slack user <code>{link.slackUserId}</code> in workspace <code>{link.slackTeamId}</code>
                  </span>
                  <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" disabled={busyId === link.id} onClick={() => void unlink(link)}>
                    Unlink
                  </Btn>
                </li>
              ))}
            </ul>
          ) : undefined
        }
      />
    </div>
  )
}
