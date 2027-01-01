'use client'

/** Copies `text`. The label says what is copied, then "Copied" for two seconds; a box with the text opens if the browser refuses. */
import { useState } from 'react'

export function CopyTextButton({ text, label, copiedLabel, ctaId, location }: { text: string; label: string; copiedLabel: string; ctaId: string; location: string }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      window.prompt(label, text)
    }
  }
  return (
    <button type="button" onClick={copy} className="landing-hero-cta landing-hero-cta--secondary landing-press" data-mushi-cta={ctaId} data-mushi-location={location}>
      <span aria-live="polite">{copied ? copiedLabel : label}</span>
    </button>
  )
}
