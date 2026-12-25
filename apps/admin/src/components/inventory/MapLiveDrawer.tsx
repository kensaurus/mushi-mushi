/**
 * FILE: apps/admin/src/components/inventory/MapLiveDrawer.tsx
 * PURPOSE: What to crawl for "Map from live app": the address, how many pages, and whether an agent refines
 *          the draft in a pull request.
 */

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { LINK_ACCENT } from '../../lib/chipTone'
import { url as urlValidator } from '../../lib/validators'
import { Drawer } from '../Drawer'
import { Btn, Checkbox, Input } from '../ui'

export interface MapLiveValues {
  baseUrl: string
  maxPages: number
  refine: boolean
}

const MOST = 50

export function MapLiveDrawer({ knownUrl, pagesLeft, spent, onStart, onClose }: {
  /** The address Mushi Mushi already knows; it can arrive after the form opened. */
  knownUrl: string
  /** What today's budget still allows; null while unknown. */
  pagesLeft: number | null
  spent: boolean
  onStart: (values: MapLiveValues) => Promise<void>
  onClose: () => void
}) {
  const [url, setUrl] = useState(knownUrl)
  useEffect(() => {
    if (knownUrl) setUrl((now) => now || knownUrl)
  }, [knownUrl])
  // The typed text: clamping on every key turned "5" into "50" while a person typed.
  const [pagesText, setPagesText] = useState('20')
  const [refine, setRefine] = useState(false)
  const [busy, setBusy] = useState(false)
  const pages = Number(pagesText)
  const badUrl = url.trim() ? urlValidator({ optional: true })(url.trim()) : null
  const badPages = !Number.isInteger(pages) || pages < 1 || pages > MOST
    ? `Between 1 and ${MOST}.`
    : pagesLeft !== null && pages > pagesLeft && !spent ? `Today's budget has ${pagesLeft} left.` : null
  return (
    <Drawer padded open onClose={onClose} title="Map from live app" width="md">
      <form
        className="flex flex-col gap-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          void onStart({ baseUrl: url.trim(), maxPages: pages, refine }).finally(() => setBusy(false))
        }}
      >
        <Input label="Address of your live app" type="url" inputMode="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-app.com" error={badUrl?.message} autoFocus />
        <Input label="Pages to read, at most" type="number" min={1} max={MOST} value={pagesText} onChange={(e) => setPagesText(e.target.value)} error={badPages ?? undefined} />
        <p className="text-fg-secondary">
          Each page uses Firecrawl credits; one AI run writes the draft. See the cost on <Link to="/cost" className={LINK_ACCENT}>AI spend</Link>.
        </p>
        <Checkbox label="Refine with Cursor Cloud Agent (opens a draft PR in your repo)" checked={refine} onChange={setRefine} />
        <div className="flex flex-wrap items-center gap-3">
          <Btn kind="run" type="submit" size="sm" variant="primary" loading={busy} disabled={busy || spent || !url.trim() || badUrl !== null || badPages !== null}>
            Start mapping
          </Btn>
          <span className="text-fg-secondary">Takes 1 to 3 minutes</span>
        </div>
        {spent ? <p className="text-fg">Today’s crawl budget is used up. It starts again at 00:00 UTC.</p> : null}
      </form>
    </Drawer>
  )
}
