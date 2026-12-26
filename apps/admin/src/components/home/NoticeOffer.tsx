/**
 * FILE: apps/admin/src/components/home/NoticeOffer.tsx
 * PURPOSE: One line on Home that offers notices on this device (lib/noticeOffer.ts): on a phone once the app
 *          has a fix, and on any device that signed up before notices followed the bug. Closed once, it
 *          stays closed; the switches stay in Settings, Display & sidebar.
 */

import { useEffect, useState } from 'react'
import { closeNoticeOffer, noticeOfferClosed, readNoticeOffer, type NoticeOffer as Offer } from '../../lib/noticeOffer'
import { ensureNoticeSettings } from '../../lib/noticeSettings'
import { subscribeToPush } from '../../lib/pwa'
import { NOTICES_HREF } from '../../lib/settingsTabs'
import { useToast } from '../../lib/toast'
import { useNavigate } from 'react-router-dom'
import { IconBell } from '../icons'
import { Btn, ResultChip } from '../ui'

const WORDS: Record<Offer, { title: string; line: string }> = {
  device: { title: 'Get a notice when a fix is ready', line: 'Also when a serious bug comes in or a fix is stuck. Quiet from 22:00 to 08:00.' },
  settings: { title: 'Get a notice when a fix is ready', line: 'This device is signed up, but not for bugs yet. Quiet from 22:00 to 08:00.' },
  install: { title: 'Get a notice when a fix is ready', line: 'Tap Share, then Add to Home Screen, and open Mushi Mushi from there.' },
}

export function NoticeOffer({ userId, newDevice }: { userId: string; newDevice: boolean }) {
  const toast = useToast()
  const navigate = useNavigate()
  const [offer, setOffer] = useState<Offer | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    if (noticeOfferClosed(userId)) return
    let gone = false
    void readNoticeOffer(newDevice).then((o) => {
      if (!gone) setOffer(o)
    })
    return () => {
      gone = true
    }
  }, [userId, newDevice])

  if (!offer) return null

  async function turnOn() {
    setBusy(true)
    setProblem(null)
    // The browser asks only while the tap is fresh: nothing is awaited before this.
    const device = offer === 'device' ? await subscribeToPush() : null
    const settings = device && !device.ok ? null : await ensureNoticeSettings()
    setBusy(false)
    if (device && !device.ok) return setProblem(device.message)
    if (!settings?.ok) return setProblem(settings?.message ?? 'Your notice settings could not be saved.')
    setOffer(null)
    toast.success('Notices are on', 'You choose which ones, and your quiet hours, in Settings.', { label: 'Open Settings', onClick: () => navigate(NOTICES_HREF) })
  }

  return (
    <section aria-label="Notices" className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="home-notice-offer">
      <IconBell className="h-4 w-4 shrink-0 text-fg-secondary" />
      <div className="min-w-0 flex-1 basis-40">
        <p className="text-sm font-medium text-fg">{WORDS[offer].title}</p>
        <p className="text-sm text-fg-faint">{WORDS[offer].line}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2 max-sm:ml-auto">
        <Btn
          kind="quiet"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            closeNoticeOffer(userId)
            setOffer(null)
          }}
        >
          Not now
        </Btn>
        {offer === 'install' ? null : (
          <Btn kind="save" size="sm" variant="ghost" loading={busy} disabled={busy} onClick={() => void turnOn()}>
            Turn on
          </Btn>
        )}
      </div>
      {problem ? <ResultChip tone="error">{problem}</ResultChip> : null}
    </section>
  )
}
