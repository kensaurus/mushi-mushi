import { describe, expect, it } from 'vitest'
import {
  faviconSourceFromProject,
  faviconSourceFromRow,
  formatHeartbeatOrigin,
  heartbeatTone,
  sdkOriginFromSetupProject,
  summarizeProjectHeartbeat,
} from './resolveProjectDomain'
import type { SetupProject } from './useSetupStatus'

describe('faviconSourceFromProject', () => {
  it('merges setup sdk origin with snapshot repo url', () => {
    const source = faviconSourceFromProject(
      {
        project_id: 'p1',
        project_name: 'glot.it',
        project_slug: 'glot-it',
        steps: [
          {
            id: 'sdk_installed',
            diagnostic: { last_sdk_origin: 'https://kensaur.us/glot-it/' },
          },
        ],
      } as unknown as SetupProject,
      {
        primary_repo: { repo_url: 'https://github.com/kensaurus/glot.it' },
        api_keys: [],
      },
    )
    expect(source.sdk_origin).toBe('https://kensaur.us/glot-it/')
    expect(source.repo_url).toBe('https://github.com/kensaurus/glot.it')
  })

  it('falls back to api key origin when setup diagnostic is absent', () => {
    const source = faviconSourceFromProject(
      {
        project_id: 'p2',
        project_name: 'solo boss',
        project_slug: 'solo-boss-cloud',
        steps: [],
      } as unknown as SetupProject,
      {
        api_keys: [{ is_active: true, last_seen_origin: 'https://soloboss.cloud' }],
      },
    )
    expect(source.sdk_origin).toBe('https://soloboss.cloud')
  })
})

describe('faviconSourceFromRow', () => {
  const row = { id: 'p1', name: 'Solo Boss', slug: 'solo', api_keys: [{ is_active: true, last_seen_origin: 'https://console.example.com' }] }
  it("reads the icon from the app's own saved address before the origin a key reported from", () => {
    expect(faviconSourceFromRow({ ...row, site_url: 'https://app.example.com/' }).sdk_origin).toBe('https://app.example.com')
  })
  it('keeps the reported origin when the address is missing, broken or a path on a shared host', () => {
    for (const site_url of [null, undefined, 'not a url', 'https://host.example.com/my-app']) {
      expect(faviconSourceFromRow({ ...row, site_url }).sdk_origin).toBe('https://console.example.com')
    }
  })
  it('passes the store icon on', () => {
    expect(faviconSourceFromRow({ ...row, icon_url: 'https://is1-ssl.mzstatic.com/a.png' }).icon_url).toBe('https://is1-ssl.mzstatic.com/a.png')
  })
})

describe('sdkOriginFromSetupProject', () => {
  it('reads diagnostic off sdk_installed step', () => {
    const project = {
      steps: [
        {
          id: 'sdk_installed',
          diagnostic: { last_sdk_origin: 'https://app.example.com' },
        },
      ],
    } as unknown as SetupProject
    expect(sdkOriginFromSetupProject(project)).toBe('https://app.example.com')
  })
})

describe('heartbeat helpers', () => {
  it('formats origin host + path', () => {
    expect(formatHeartbeatOrigin('https://kensaur.us/glot-it/')).toBe('kensaur.us/glot-it/')
  })

  it('flags endpoint host mismatch', () => {
    expect(
      heartbeatTone(
        {
          last_sdk_seen_at: new Date().toISOString(),
          last_sdk_origin: 'https://app.example.com',
          last_sdk_endpoint_host: 'api.old.example',
          last_sdk_user_agent: null,
        },
        'api.new.example',
      ),
    ).toBe('mismatch')
  })

  it('summarizes live heartbeat', () => {
    const project = {
      project_id: 'p1',
      project_name: 'glot.it',
      project_slug: 'glot-it',
      steps: [
        {
          id: 'sdk_installed',
          diagnostic: {
            last_sdk_seen_at: new Date().toISOString(),
            last_sdk_origin: 'https://kensaur.us/glot-it/',
            last_sdk_endpoint_host: 'dxptnwrhwsqckaftyymj.supabase.co',
            last_sdk_user_agent: null,
          },
        },
      ],
    } as unknown as SetupProject
    const summary = summarizeProjectHeartbeat(project, 'dxptnwrhwsqckaftyymj.supabase.co')
    expect(summary.tone).toBe('live')
    expect(summary.origin).toBe('kensaur.us/glot-it/')
    expect(summary.ago).toBe('just now')
  })
})
