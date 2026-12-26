/**
 * FILE: apps/admin/src/components/PageState.tsx
 * PURPOSE: A page that has nothing to show yet: it is loading, or its first read failed. It keeps the
 *          page's own title, so the person still knows where they are and nothing jumps when the answer
 *          comes. Most pages drew only a box here, with no title (2026-12-23).
 */

import type { ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { routeFallbackTitle } from '../lib/navRegistry'
import { hubViewLabel } from '../lib/pageHubs'
import { PageHeaderBar } from './PageHeaderBar'

export function PageState({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation()
  const title = hubViewLabel(pathname, search) ?? routeFallbackTitle(pathname, search)
  return (
    <div className={PAGE_CONTENT_STACK}>
      {title ? <PageHeaderBar title={title} /> : null}
      {children}
    </div>
  )
}
