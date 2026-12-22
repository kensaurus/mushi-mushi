/**
 * mushi-report ad7a1c6a: below 640px the navbar hides "Sign in", and nothing else on the page led to
 * the console's sign-in. The footer, on every docs and landing route, does.
 */
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('nextra-theme-docs', () => ({ Footer: ({ children }: { children: ReactNode }) => createElement('footer', null, children) }))
vi.mock('next/navigation', () => ({ usePathname: () => '/' }))

import { SiteFooter } from '../components/SiteFooter'
import { ADMIN_CONSOLE_URL } from './migrationProgress'

it('links to the console sign-in, at every width', () => {
  const html = renderToStaticMarkup(createElement(SiteFooter))
  const link = html.match(new RegExp(`<a href="${ADMIN_CONSOLE_URL}/login"[^>]*>Sign in</a>`))?.[0]
  expect(link).toBeDefined()
  expect(link).not.toContain('hidden')
})
