/**
 * mushi-report ad7a1c6a: below 640px the navbar hides "Sign in", and nothing else on the page led to
 * the console's sign-in. The footer, on every docs and landing route, does.
 */
import { readFileSync } from 'node:fs'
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

it('leads to the page that says where to ask for help', () => {
  expect(renderToStaticMarkup(createElement(SiteFooter))).toMatch(/<a[^>]*href="\/admin\/feedback"[^>]*>Help and contact<\/a>/)
  const page = readFileSync(new URL('../content/admin/feedback.mdx', import.meta.url), 'utf8')
  for (const way of ['github.com/kensaurus/mushi-mushi/discussions', 'mailto:kensaurus@gmail.com', '/security#report-a-vulnerability']) expect(page).toContain(way)
  // A person by mail comes first: most people who ask have no GitHub account.
  expect(page.indexOf('mailto:')).toBeLessThan(page.indexOf('/discussions'))
})
