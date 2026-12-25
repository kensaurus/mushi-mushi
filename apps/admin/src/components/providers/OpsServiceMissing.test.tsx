/**
 * FILE: apps/admin/src/components/providers/OpsServiceMissing.test.tsx
 * PURPOSE: On a person's own server, /providers and /revenue say one plain sentence and ask for nothing.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mode = vi.hoisted(() => ({ cloud: true }))
vi.mock('../../lib/env', async (original) => ({ ...(await original<object>()), isCloudMode: () => mode.cloud }))

import { OpsServiceMissing } from './OpsServiceMissing'

afterEach(() => {
  mode.cloud = true
})

describe('OpsServiceMissing', () => {
  it('on an own server names no secret and says there is nothing to set up', () => {
    mode.cloud = false
    const html = renderToStaticMarkup(<OpsServiceMissing />)
    expect(html).toContain('This page is for Mushi Mushi Cloud')
    expect(html).toContain('there is nothing to set up')
    expect(html).not.toContain('KENSAURUS')
  })

  it('on the cloud says which two settings are missing', () => {
    expect(renderToStaticMarkup(<OpsServiceMissing />)).toContain('KENSAURUS_OPS_URL')
  })
})
