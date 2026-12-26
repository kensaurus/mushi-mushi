/**
 * FILE: apps/admin/src/components/PanelErrorBoundary.tsx
 * PURPOSE: One part of a page breaks alone. The shared `Section` has it around its content, so its heading
 *          stays, the words and Retry stand where the content was, and the rest of the page goes on.
 *          Never a number and never "all clear" in that place: what could not be shown is said.
 */

import { Component, type ErrorInfo, type ReactNode } from 'react'
import * as Sentry from '@sentry/react'
import { isChunkLoadError } from '../lib/chunkReload'
import { asUserRetry } from '../lib/userRetry'
import { StatusGlyph } from './signal/StatusGlyph'
import { Btn } from './ui/forms'

interface Props {
  children: ReactNode
  /** The part's name: for the error report, and in the words where no heading stands above them. */
  label?: string
  /** The part has its own heading, or `label` is an id and no name: the words then leave it out. */
  headed?: boolean
  /** Optional custom fallback. */
  fallback?: ReactNode
}

interface State {
  error: Error | null
}

export class PanelErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    Sentry.captureException(error, {
      tags: { source: 'panel-error-boundary', panel: this.props.label ?? 'panel' },
      extra: { componentStack: info.componentStack },
    })
  }

  private handleRetry = () => asUserRetry(() => this.setState({ error: null }))

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    // Code that did not download is the page's to load again (ErrorBoundary), not a broken part.
    if (isChunkLoadError(error)) throw error
    if (this.props.fallback) return this.props.fallback
    const { label, headed } = this.props
    return (
      <div role="alert" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-sm text-fg" data-testid="part-not-shown">
        <span className="flex min-w-0 items-center gap-2 font-medium">
          <StatusGlyph tone="danger" />
          {label && !headed ? `Couldn't show ${label}.` : "Couldn't show this part."}
        </span>
        <span className="text-fg-secondary">The rest of the page still works.</span>
        <Btn kind="bring" glyph="refresh" variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); this.handleRetry() }}>Retry</Btn>
      </div>
    )
  }
}
