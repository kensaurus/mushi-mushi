/**
 * The docs and landing open light whatever the OS prefers, and a stored choice
 * wins. Runs the real no-flash <head> script that next-themes (the copy Nextra
 * uses) writes for DOCS_NEXT_THEMES, against a page whose OS prefers dark.
 */
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createElement, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { DOCS_NEXT_THEMES, THEME_STORAGE_KEY } from './theme'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..', '..')

let themeScript = ''
let nextThemesSchema: { parse: (v: unknown) => Record<string, unknown> }

// Importing Nextra's schema module loads nextra/components: seconds on a busy machine.
beforeAll(async () => {
  // next-themes is Nextra's dependency, not ours: resolve it from Nextra's own folder.
  const nextraDir = realpathSync(join(here, '..', 'node_modules', 'nextra-theme-docs'))
  const resolved = createRequire(join(nextraDir, 'package.json')).resolve('next-themes')
  const mod = (await import(pathToFileURL(resolved.replace(/index\.js$/, 'index.mjs')).href)) as {
    ThemeProvider: ComponentType<Record<string, unknown> & { children?: ReactNode }>
  }
  const html = renderToStaticMarkup(createElement(mod.ThemeProvider, { ...DOCS_NEXT_THEMES }))
  themeScript = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? ''
  const schemas = (await import(pathToFileURL(join(nextraDir, 'dist', 'schemas.js')).href)) as {
    LayoutPropsSchema: { shape: { nextThemes: typeof nextThemesSchema } }
  }
  nextThemesSchema = schemas.LayoutPropsSchema.shape.nextThemes
}, 60_000)

/** Run the head script on a fake page and report what <html> ends up with. */
function firstPaint({ osDark, stored }: { osDark: boolean; stored?: string }) {
  const classes = new Set<string>()
  const attrs: Record<string, string> = {}
  const style: Record<string, string> = {}
  const documentElement = {
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
    },
    setAttribute: (k: string, v: string) => {
      attrs[k] = v
    },
    style,
  }
  const store = new Map<string, string>(stored ? [[THEME_STORAGE_KEY, stored]] : [])
  const localStorage = { getItem: (k: string) => store.get(k) ?? null }
  const window = { matchMedia: (q: string) => ({ matches: osDark && q.includes('dark') }) }
  new Function('document', 'window', 'localStorage', themeScript)({ documentElement }, window, localStorage)
  return { classes: [...classes], attrs, colorScheme: style.colorScheme }
}

describe('docs theme default', () => {
  it('renders an inline head script to test', () => {
    expect(themeScript.length).toBeGreaterThan(50)
  })

  it('opens light on a first visit even when the OS prefers dark', () => {
    const r = firstPaint({ osDark: true })
    expect(r.classes).toEqual(['light'])
    expect(r.colorScheme).toBe('light')
  })

  it('passes Nextra\'s own nextThemes schema (an array attribute crashed the export)', () => {
    const parsed = nextThemesSchema.parse(DOCS_NEXT_THEMES)
    expect(parsed).toMatchObject({ defaultTheme: 'light', storageKey: THEME_STORAGE_KEY, attribute: 'class' })
  })

  it('keeps an explicit dark choice', () => {
    expect(firstPaint({ osDark: false, stored: 'dark' }).classes).toEqual(['dark'])
  })

  it('follows the OS only when the visitor picked System', () => {
    expect(firstPaint({ osDark: true, stored: 'system' }).classes).toEqual(['dark'])
    expect(firstPaint({ osDark: false, stored: 'system' }).classes).toEqual(['light'])
  })

  it('ignores the bare `theme` key other kensaur.us apps may have written', () => {
    expect(themeScript).toContain(JSON.stringify(THEME_STORAGE_KEY))
    expect(themeScript).not.toMatch(/"theme",/)
  })

  it('shares the console theme key, so a choice carries across one origin', () => {
    const consoleTheme = readFileSync(join(repo, 'apps', 'admin', 'src', 'lib', 'useTheme.ts'), 'utf8')
    expect(/const STORAGE_KEY = '([^']+)'/.exec(consoleTheme)?.[1]).toBe(THEME_STORAGE_KEY)
  })

  it('is what the docs layout passes to Nextra', () => {
    const layout = readFileSync(join(here, '..', 'app', 'layout.tsx'), 'utf8')
    expect(layout).toMatch(/nextThemes=\{DOCS_NEXT_THEMES\}/)
  })
})
