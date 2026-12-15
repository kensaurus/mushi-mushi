/**
 * FILE: apps/admin/src/components/settings/StartingPointSettings.tsx
 * PURPOSE: Settings › Display "Starting point" (ADR 0128 decision 6): the answer to "What do you
 *          want Mushi to do first?", and the same question to change it. Shown where the starting
 *          point applies (the flag is on for this app, or for every new account) or once the
 *          person has picked one. A change resets nothing: First steps are recomputed from what
 *          is already done.
 */

import { useState } from 'react'
import { Btn, Card, InfoHint } from '../ui'
import { StartingPointPicker } from '../onboarding/StartingPointPicker'
import { GOAL_OPTIONS, setStartingPoint, useStartingPoint } from '../../lib/startingPoint'
import { SETTINGS_SECTION_IDS } from '../../lib/settingsTabs'

export function StartingPointSettings({ applies }: { applies: boolean }) {
  const goal = useStartingPoint()
  const [changing, setChanging] = useState(false)
  if (!applies && !goal) return null
  const current = GOAL_OPTIONS.find((o) => o.id === goal)
  return (
    <Card className="px-4 py-3" id={SETTINGS_SECTION_IDS.startingPoint} data-testid="settings-starting-point">
      <h2 className="text-sm font-semibold text-fg">Starting point</h2>
      {changing ? (
        <div className="mt-2">
          <StartingPointPicker
            compact
            initial={goal}
            submitLabel="Save"
            testId="settings-starting-point-picker"
            onCancel={() => setChanging(false)}
            onChoose={async (g) => {
              await setStartingPoint(g, 'settings')
              setChanging(false)
            }}
          />
        </div>
      ) : (
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <p className="flex items-center gap-1 text-xs text-fg-muted" data-testid="settings-starting-point-current">
            {current ? current.label : 'Not picked yet.'}
            <InfoHint content="First steps on Home follow it; pages and the sidebar stay the same." />
          </p>
          <Btn kind="open" size="sm" variant="ghost" onClick={() => setChanging(true)} data-testid="settings-starting-point-change">
            {current ? 'Change' : 'Pick one'}
          </Btn>
        </div>
      )}
    </Card>
  )
}
