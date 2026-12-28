/**
 * FILE: apps/admin/src/components/bug/Story.tsx
 * PURPOSE: "What is going on", for a bug nobody has put into Tried, Should and Got: the report's own words that
 *          the title leaves out, with their paragraphs and code. The same in the panel and on the bug's page.
 */

import { inlineMarkdown } from '../../lib/inlineMarkdown'
import { storyParts } from '../reports/bugStory'
import { CodeBlock } from '../ui/CodeBlock'
import { Clamped } from './ClampedText'

export function Story({ story, as: Heading = 'h4' }: { story: string; as?: 'h3' | 'h4' }) {
  return (
    <section className="border-b border-rule-subtle px-(--pane-side) py-3">
      <Heading className="ground-word">What is going on</Heading>
      {/* Six lines, so the next step is still in view. */}
      <Clamped shut="max-h-36 overflow-hidden" className="mt-1 max-w-3xl space-y-2 text-base text-fg text-pretty wrap-break-word" testId="bug-story">
        {storyParts(story).map((part, i) => part.code != null
          ? <CodeBlock key={i} title="View the code" code={part.code} language={part.language} />
          : <p key={i}>{inlineMarkdown(part.text)}</p>)}
      </Clamped>
    </section>
  )
}
