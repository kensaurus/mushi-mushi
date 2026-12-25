/**
 * FILE: apps/admin/src/components/settings/StartingPointSettings.tsx
 * PURPOSE: Settings › Display & sidebar, "Starting point" (ADR 0128 decision 6): the answer to "What do you
 *          want Mushi to do first?", and the same question to change it. Shown where the starting
 *          point applies (the flag is on for this app, or for every new account) or once the
 *          person has picked one. A change resets nothing: First steps are recomputed from what
 *          is already done.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { SettingsList, SettingsRow } from './SettingsRow'
import { StartingPointPicker } from '../onboarding/StartingPointPicker'
import { GOAL_OPTIONS, setStartingPoint, useStartingPoint } from '../../lib/startingPoint'
import { SETTINGS_SECTION_IDS } from '../../lib/settingsTabs'

export function StartingPointSettings({ applies }: { applies: boolean }) {
  const goal = useStartingPoint()
  const [changing, setChanging] = useState(false)
  if (!applies && !goal) return null
  const current = GOAL_OPTIONS.find((o) => o.id === goal)
  return (
    <div data-testid="settings-starting-point">
      <SettingsList id={SETTINGS_SECTION_IDS.startingPoint} title="Starting point" description="First steps on Home follow it; pages and the sidebar stay the same.">
        <SettingsRow
          title="What Mushi Mushi should do first"
          purpose={<span data-testid="settings-starting-point-current">{current ? current.label : 'Not picked yet.'}</span>}
          action={
            changing ? null : (
              <Btn kind="open" size="sm" variant="ghost" onClick={() => setChanging(true)} data-testid="settings-starting-point-change">
                {current ? 'Change' : 'Pick one'}
              </Btn>
            )
          }
          below={
            changing ? (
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
            ) : undefined
          }
        />
      </SettingsList>
    </div>
  )
}
