/**
 * Media strip of the console docs: the report button on glot.it, then the page its fixes end up on.
 */

import { LANDING_MEDIA_CAPTIONS } from '@/lib/landing-copy'
import { DocScreenshot } from './DocScreenshot'
import { ADMIN_DEMO_BASE, GLOTIT_DEMO_URL } from '../data/admin-screenshots'

export function DocsMediaShowcase() {
  const { glotit, fixes } = LANDING_MEDIA_CAPTIONS

  return (
    <div className="docs-media-showcase not-prose">
      <DocScreenshot
        src="glotit-report-flow"
        alt={glotit.alt}
        caption={
          <>
            <strong>{glotit.captionStrong}</strong> {glotit.captionRest}
          </>
        }
        href={GLOTIT_DEMO_URL}
        animated
      />
      <DocScreenshot
        src="fixes-light.png"
        alt={fixes.alt}
        caption={
          <>
            <strong>{fixes.captionStrong}</strong> {fixes.captionRest}
          </>
        }
        href={`${ADMIN_DEMO_BASE}/fixes`}
      />
    </div>
  )
}
