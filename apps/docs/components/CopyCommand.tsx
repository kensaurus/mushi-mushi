'use client'

/**
 * One command with a Copy button. Shared by the landing hero, the
 * three-step start strip and the quickstart framework picker, so every
 * command a newcomer is asked to run is one click away from the clipboard.
 */
import { useState } from 'react'
import { LANDING_UI, type LandingLang } from '@/lib/landing-copy-ja'

interface CopyCommandProps {
  cmd: string
  /** Small caption above the command. */
  label?: string
  /** `cta_click.cta_id` for <MushiSiteAnalytics />. */
  ctaId?: string
  location?: string
  /** A prompt for an AI editor, not a shell command: wraps, no `$`. */
  prompt?: boolean
  /** Button words; English unless the landing passes `ja`. */
  lang?: LandingLang
}

export function CopyCommand({ cmd, label, ctaId, location, prompt = false, lang = 'en' }: CopyCommandProps) {
  const ui = LANDING_UI[lang]
  const [copied, setCopied] = useState(false)
  function copy() {
    void navigator.clipboard?.writeText(cmd).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }
  const tracking = ctaId ? { 'data-mushi-cta': ctaId, 'data-mushi-location': location } : {}
  return (
    <div className="landing-oneclick__cmd">
      {label ? <span className="landing-oneclick__cmd-label">{label}</span> : null}
      <div className={prompt ? 'landing-oneclick__cmd-row landing-oneclick__cmd-row--prompt' : 'landing-oneclick__cmd-row'}>
        {prompt ? null : (
          <span className="landing-oneclick__prompt" aria-hidden="true">
            $
          </span>
        )}
        <code>{cmd}</code>
        <button
          type="button"
          onClick={copy}
          className="landing-oneclick__copy"
          aria-label={copied ? ui.copiedAria : prompt ? ui.copyPromptAria : ui.copyCmdAria(cmd)}
          {...tracking}
        >
          {copied ? ui.copied : ui.copy}
        </button>
      </div>
    </div>
  )
}
