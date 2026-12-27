/**
 * FILE: apps/admin/src/components/ui/SafeMarkdown.tsx
 * PURPOSE: The one way the console renders Markdown it did not write itself:
 *          AI answers, report text, digests, release notes. What it lets through
 *          is decided in SafeMarkdownBody.tsx.
 *
 *          The engine is a third of the code of the whole start, and most pages
 *          show no Markdown, so it is fetched with the first text that needs it
 *          (lib/lateModule.ts). Until then the words stand there as plain text.
 */
import { lateModule } from '../../lib/lateModule'
import type { SafeMarkdownProps } from './SafeMarkdownBody'

const engine = lateModule(() => import('./SafeMarkdownBody'))

/** Fetch the engine before the first text arrives, for a place that is about to show one. @internal exported for the tests */
export const loadSafeMarkdown = engine.load

export function SafeMarkdown(props: SafeMarkdownProps) {
  const Body = engine.use()?.SafeMarkdownBody
  if (Body) return <Body {...props} />
  return <div className={`whitespace-pre-wrap ${props.className ?? ''}`}>{props.children}</div>
}
