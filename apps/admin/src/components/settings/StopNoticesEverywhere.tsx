/**
 * FILE: apps/admin/src/components/settings/StopNoticesEverywhere.tsx
 * PURPOSE: Ends this person's notices on all their devices at once, for one that is out of reach. There
 *          only when a device other than this one gets them: for this one, its own row has Stop.
 */

import { useEffect, useState } from 'react'
import { getCurrentPushSubscription, readNoticeDevices, stopNoticesEverywhere } from '../../lib/pwa'
import { useToast } from '../../lib/toast'
import { ConfirmDialog } from '../ConfirmDialog'
import { Btn } from '../ui'
import { SettingsRow } from './SettingsRow'

export function StopNoticesEverywhere({ onStopped }: { onStopped: () => void }) {
  const toast = useToast()
  const [count, setCount] = useState(0)
  const [asking, setAsking] = useState(false)
  const [stopping, setStopping] = useState(false)

  useEffect(() => {
    let gone = false
    void Promise.all([readNoticeDevices(), getCurrentPushSubscription()]).then(([devices, here]) => {
      if (!gone) setCount(devices?.some((d) => d !== here?.endpoint) ? devices.length : 0)
    })
    return () => {
      gone = true
    }
  }, [])

  if (count === 0) return null
  const devices = count === 1 ? '1 device' : `${count} devices`

  async function stop() {
    setStopping(true)
    const res = await stopNoticesEverywhere()
    setStopping(false)
    setAsking(false)
    if (!res.ok) {
      toast.error('Not stopped', res.message)
      return
    }
    toast.success(`Notices stopped on ${devices}`)
    onStopped()
  }

  return (
    <>
      <SettingsRow
        title="All your devices"
        purpose={`You get notices on ${devices}.`}
        action={
          <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" onClick={() => setAsking(true)}>
            Stop on all devices
          </Btn>
        }
      />
      {asking ? (
        <ConfirmDialog
          confirmKind="destructive"
          tone="danger"
          title={count === 1 ? 'Stop notices on your device?' : `Stop notices on all ${devices}?`}
          body="This helps for a phone you lost: it gets no more notices about your bugs. On a device you still use, press Notify this device to get them again."
          confirmLabel="Stop on all devices"
          cancelLabel="Keep them"
          loading={stopping}
          onConfirm={stop}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </>
  )
}
