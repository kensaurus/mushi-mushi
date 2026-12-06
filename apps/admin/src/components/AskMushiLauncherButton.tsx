/**
 * FILE: apps/admin/src/components/AskMushiLauncherButton.tsx
 * PURPOSE: Ask Mushi launcher: a borderless 32 px icon button in the header (owner 2026-12-06,
 *          no boxes and no words in the header). "Ask Mushi" is its accessible name and its
 *          tooltip, with the Cmd/Ctrl+J shortcut; it shows its open state while the panel is open.
 */

import { useSyncExternalStore } from 'react'
import { IconChat } from './icons'
import { Tooltip } from './ui'
import {
  isAskMushiIntroSeen,
  markAskMushiIntroSeen,
  subscribeAskMushiIntro,
} from '../lib/askMushiIntro'

interface AskMushiLauncherButtonProps {
  onClick: () => void
  panelOpen?: boolean
}

function readIntroSeen(): boolean {
  return isAskMushiIntroSeen()
}

export function AskMushiLauncherButton({ onClick, panelOpen = false }: AskMushiLauncherButtonProps) {
  const introSeen = useSyncExternalStore(subscribeAskMushiIntro, readIntroSeen, readIntroSeen)
  const showPulse = !introSeen && !panelOpen

  return (
    <Tooltip
      content={showPulse ? 'Ask Mushi — your AI guide (Cmd/Ctrl+J)' : 'Ask Mushi (Cmd/Ctrl+J)'}
      side="auto"
      nowrap={false}
    >
      <button
        type="button"
        data-tour-id="ask-mushi-launcher"
        onClick={() => {
          markAskMushiIntroSeen()
          onClick()
        }}
        aria-label="Ask Mushi"
        aria-expanded={panelOpen}
        data-testid="header-ask-mushi"
        className={[
          // Icon only, no box (owner 2026-12-06); the name and Cmd/Ctrl+J are in the tooltip.
          'relative inline-flex shrink-0 items-center justify-center h-8 w-8 rounded-sm',
          showPulse ? 'text-brand' : 'text-fg-muted hover:text-fg hover:bg-surface-overlay',
          'aria-expanded:bg-surface-overlay aria-expanded:text-fg',
          'motion-safe:transition-opacity',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50',
        ].join(' ')}
      >
        <IconChat className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {showPulse ? (
          <span
            aria-hidden
            className="pointer-events-none absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-brand motion-safe:animate-pulse"
          />
        ) : null}
      </button>
    </Tooltip>
  )
}
