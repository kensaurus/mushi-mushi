/**
 * FILE: apps/admin/src/components/inventory/SiteWatchDrawer.tsx
 * PURPOSE: What "Watch your live site" checks each day: the address and how many pages, with the Firecrawl
 *          credits it uses a month.
 */

import { useState } from 'react'
import { Drawer } from '../Drawer'
import { Btn, Input } from '../ui'
import { HelpNote } from '../ui/HelpNote'

/**
 * One credit per page per daily check, and up to twice that: Firecrawl
 * reserves a credit per page for checking changed pages (its own estimate
 * for 30 pages is 1,800 a month).
 */
export function creditRange(pages: number): string {
  return `${(pages * 30).toLocaleString()}–${(pages * 60).toLocaleString()}`
}

export function SiteWatchDrawer({ on, url: first, pages: firstPages, saving, onSave, onClose }: {
  /** The watch is on already: this changes it. */
  on: boolean
  url: string
  pages: number
  saving: boolean
  onSave: (values: { baseUrl: string; pageLimit: number }) => void
  onClose: () => void
}) {
  const [url, setUrl] = useState(first)
  // The raw field text: clamping on every keystroke turned "5" into "15".
  const [pagesText, setPagesText] = useState(String(firstPages))
  const pages = Number(pagesText)
  const valid = Number.isInteger(pages) && pages >= 1 && pages <= 100
  return (
    <Drawer padded open onClose={onClose} title="Watch your live site" width="md">
      <form
        className="flex flex-col gap-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault()
          if (url.trim() && valid) onSave({ baseUrl: url.trim(), pageLimit: pages })
        }}
      >
        <Input label="Live site address" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-app.com" autoFocus />
        <Input label="Pages per check" type="number" min={1} max={100} value={pagesText} onChange={(e) => setPagesText(e.target.value)} error={pagesText && !valid ? 'Between 1 and 100.' : undefined} />
        <HelpNote label="What it costs">
          Firecrawl loads the pages your site lists under this address, up to this many. About {creditRange(valid ? pages : 25)} credits a month on
          your Firecrawl key: one per page each day, plus one per changed page it checks for breakage.
        </HelpNote>
        <div>
          <Btn kind="save" type="submit" size="sm" variant="primary" loading={saving} disabled={saving || !url.trim() || !valid}>
            {on ? 'Save' : 'Turn on'}
          </Btn>
        </div>
      </form>
    </Drawer>
  )
}
