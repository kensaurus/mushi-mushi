/**
 * FILE: apps/admin/src/components/inventory/CrawlerSettingsCard.tsx
 * PURPOSE: How the crawler and the live probes reach the app: the address, the sign-in, and whether probes
 *          run and may change data. Reads only; CrawlerSettingsDrawer changes it.
 *
 * Data: GET /v1/admin/inventory/:pid/settings. A stored cookie or token never comes back, only its kind.
 */

import { useState } from 'react'
import { usePageData } from '../../lib/usePageData'
import { StatusPill } from '../signal/StatusMark'
import { Btn, ErrorAlert, Loading, Section } from '../ui'
import { HelpNote } from '../ui/HelpNote'
import { authWords, CrawlerSettingsDrawer, type CrawlerSettings } from './CrawlerSettingsDrawer'

export function CrawlerSettingsCard({ projectId, locked, className }: { projectId: string; /** Why nothing can be changed here; null when it can. */ locked: string | null; className?: string }) {
  const path = `/v1/admin/inventory/${projectId}/settings`
  const { data, error, reload } = usePageData<CrawlerSettings>(path, { deps: [projectId] })
  const [editing, setEditing] = useState(false)
  const auth = data?.crawler_auth
  return (
    <Section
      title="Crawler and live probes"
      className={className}
      action={data ? (
        <Btn kind="save" glyph="edit" size="sm" variant="ghost" disabled={locked !== null} title={locked ?? undefined} onClick={() => setEditing(true)}>
          {data.crawler_base_url ? 'Edit' : 'Set up'}
        </Btn>
      ) : undefined}
    >
      {!data ? (
        error ? <ErrorAlert message={error} onRetry={reload} /> : <Loading text="Loading crawler settings…" />
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          <dl
            // mushi-mushi-allowlist: label column / value column, so the values start at one x
            className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5" data-testid="crawler-settings">
            <dt className="text-fg-secondary">Address</dt>
            <dd className="text-fg wrap-anywhere">{data.crawler_base_url ?? 'The one in your map file'}</dd>
            <dt className="text-fg-secondary">Sign-in</dt>
            <dd className="text-fg">
              {!auth ? 'None: only public pages can be read' : (
                <>
                  {authWords(auth)}
                  {auth.config.has_token || auth.config.has_value ? <span className="text-fg-secondary"> (secret stored)</span> : null}
                </>
              )}
            </dd>
            <dt className="text-fg-secondary">Live probes</dt>
            <dd>
              {data.synthetic_monitor_enabled
                ? <StatusPill status="passed" label={`On, every ${data.synthetic_monitor_cadence_minutes} minutes`} />
                : <StatusPill status="idle" label="Off" />}
            </dd>
            {data.synthetic_monitor_enabled ? (
              <>
                <dt className="text-fg-secondary">Probes call</dt>
                <dd className="text-fg wrap-anywhere">{data.synthetic_monitor_target_url ?? 'The same address as the crawler'}</dd>
                <dt className="text-fg-secondary">Changing data</dt>
                <dd>
                  {data.synthetic_monitor_allow_mutations
                    ? <StatusPill status="slow" label="Allowed: probes also send POST, PUT, PATCH and DELETE" />
                    : <span className="text-fg">Not allowed: probes only read</span>}
                </dd>
              </>
            ) : null}
          </dl>
          <HelpNote label="What they do">
            Crawl the app opens each page of the map at this address and compares it with the map. Live probes call the API of each action on a
            timer, and an action whose probe fails counts as stopped working.
          </HelpNote>
        </div>
      )}
      {editing && data ? (
        <CrawlerSettingsDrawer
          path={path}
          settings={data}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false)
            reload()
          }}
        />
      ) : null}
    </Section>
  )
}
