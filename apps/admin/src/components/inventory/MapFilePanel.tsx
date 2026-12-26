/**
 * FILE: apps/admin/src/components/inventory/MapFilePanel.tsx
 * PURPOSE: The map file (inventory.yaml) as it is saved, a way to save another, what the last check of it
 *          found, and the address for your own scripts. Beside it, how the crawler and the probes reach the app.
 *
 * Writes: POST /v1/admin/inventory/:pid { yaml, source }
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { LINK_ACCENT } from '../../lib/chipTone'
import { apiFetch } from '../../lib/supabase'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'
import { apiErrorMessage } from '../../lib/humanizeApiError'
import { useToast } from '../../lib/toast'
import { Btn, CodeValue, PageColumns, PanelGroup, Section } from '../ui'
import { CodeBlock } from '../ui/CodeBlock'
import { CrawlerSettingsCard } from './CrawlerSettingsCard'
import { MAP_LIVE } from './inventoryView'
import { InventoryYamlDropzone } from './InventoryYamlDropzone'
import { YamlIssues, type YamlIssue } from './YamlIssues'

export function MapFilePanel({ projectId, saved, issues, locked, onSaved }: {
  projectId: string
  /** The map file saved last. */
  saved: string | null
  /** What the check of the saved file found. */
  issues: readonly YamlIssue[]
  locked: string | null
  onSaved: () => void
}) {
  const toast = useToast()
  const [picked, setPicked] = useState<string | null>(null)
  const [refused, setRefused] = useState<readonly YamlIssue[] | null>(null)
  const [saving, setSaving] = useState(false)
  /** Counts the saves: the picker starts over after each. */
  const [saves, setSaves] = useState(0)

  const save = async (yaml: string) => {
    setSaving(true)
    setRefused(null)
    const res = await apiFetch(`/v1/admin/inventory/${projectId}`, { method: 'POST', body: JSON.stringify({ yaml, source: 'cli' }) })
    setSaving(false)
    if (res.ok) {
      toast.success('Map file saved')
      setPicked(null)
      setSaves((n) => n + 1)
      onSaved()
      return
    }
    const found = (res.error?.issues ?? []) as YamlIssue[]
    if (found.length > 0) setRefused(found)
    toast.push({
      tone: 'error',
      message: 'The map file was not saved',
      description: found.length > 0 ? `${found.length} ${found.length === 1 ? 'problem' : 'problems'} in the file.` : apiErrorMessage(res.error, 'Check that it is a valid inventory.yaml.'),
    })
  }

  return (
    <PanelGroup data-testid="inventory-map-file">
      <PageColumns
        asideLabel="Crawler and your own scripts"
        aside={
          <>
            <CrawlerSettingsCard projectId={projectId} locked={locked} className="@4xl:border-t-0 @4xl:pt-0" />
            <Section title="For your own scripts">
              <dl
                // mushi-mushi-allowlist: label column / value column, so the values start at one x
                className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-fg-secondary">API address</dt>
                <dd className="min-w-0"><CodeValue inline value={`${RESOLVED_EXTERNAL_API_URL}/v1/admin/inventory/${encodeURIComponent(projectId)}`} /></dd>
                <dt className="text-fg-secondary">Project</dt>
                <dd className="min-w-0"><CodeValue inline value={projectId} /></dd>
              </dl>
            </Section>
          </>
        }
      >
        <Section title="Map file" className="border-t-0 pt-0">
          <div className="flex flex-col gap-3 text-sm">
            <p className="max-w-reading text-fg-secondary">
              Your stories, pages and actions as one <code>inventory.yaml</code>. Accepting a draft writes it; you can also save your own.
            </p>
            {saved ? (
              <CodeBlock title="View the saved file" language="yaml" code={saved} data-testid="inventory-yaml-text" />
            ) : (
              <p className="text-fg" data-testid="inventory-yaml-none">No map file saved yet.{locked ? null : <> <Link to={MAP_LIVE} className={LINK_ACCENT}>Map my live site</Link></>}</p>
            )}
            {issues.length > 0 ? <YamlIssues title="Problems in the saved file" issues={issues} /> : null}
          </div>
        </Section>
        {locked ? null : <Section title={saved ? 'Replace it' : 'Save your own'}>
          <div className="flex flex-col gap-3 text-sm">
            <InventoryYamlDropzone
              key={saves}
              onParsed={(yaml) => {
                setPicked(yaml)
                setRefused(null)
              }}
              onCleared={() => {
                setPicked(null)
                setRefused(null)
              }}
            />
            {picked ? (
              <>
                <CodeBlock title="View the picked file" language="yaml" code={picked} data-testid="inventory-yaml-picked" />
                {refused ? <YamlIssues title="The file was not saved" issues={refused} /> : null}
                <div>
                  <Btn kind="save" size="sm" variant="primary" loading={saving} disabled={saving} onClick={() => void save(picked)}>
                    Save this map file
                  </Btn>
                </div>
              </>
            ) : null}
          </div>
        </Section>}
      </PageColumns>
    </PanelGroup>
  )
}
