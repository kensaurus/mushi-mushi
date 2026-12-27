/**
 * FILE: apps/admin/src/components/ui/SafeMarkdownBody.tsx
 * PURPOSE: The Markdown engine behind SafeMarkdown.tsx, which fetches this file the first time
 *          a text needs it. Import SafeMarkdown, never this file.
 *
 * - No picture is ever loaded. A line that says a picture was left out stands
 *   in its place. Pictures the console shows on purpose have their own
 *   components; text never needs one.
 * - Links are limited to web and mail addresses (streamdownSafety.ts).
 * - streamdown is imported here only; SafeMarkdown.test.tsx checks that.
 */
import { Streamdown, type StreamdownProps } from 'streamdown'
import { STREAMDOWN_LINK_SAFETY, streamdownUrlTransform } from '../../lib/streamdownSafety'

function PictureLeftOut({ alt }: { alt?: string }) {
  const words = alt?.trim()
  return <span className="text-fg-muted">{words ? `[Picture not shown: ${words}]` : '[Picture not shown]'}</span>
}

const COMPONENTS: NonNullable<StreamdownProps['components']> = {
  img: ({ alt }) => <PictureLeftOut alt={typeof alt === 'string' ? alt : undefined} />,
  picture: ({ children }) => <>{children}</>,
  source: () => null,
}

export type SafeMarkdownProps = Pick<StreamdownProps, 'children' | 'className' | 'parseIncompleteMarkdown' | 'shikiTheme'>

export function SafeMarkdownBody(props: SafeMarkdownProps) {
  return <Streamdown {...props} components={COMPONENTS} linkSafety={STREAMDOWN_LINK_SAFETY} urlTransform={streamdownUrlTransform} />
}
