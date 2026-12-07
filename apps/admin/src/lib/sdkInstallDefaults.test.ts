import { describe, expect, it } from 'vitest'
import { detectWebBundler, resolveDefaultSdkFramework, snippetBundler } from './sdkInstallDefaults'
import { renderSnippet } from './sdkSnippets'

describe('resolveDefaultSdkFramework', () => {
  it('never picks a framework from the app name (ADR 0072)', () => {
    expect(resolveDefaultSdkFramework('yen-yen')).toBe(resolveDefaultSdkFramework('my-app'))
  })

  it('detects expo from package.json when confidence is high', () => {
    const pkg = JSON.stringify({
      dependencies: { expo: '~52.0.0', 'react-native': '0.76.0' },
    })
    expect(resolveDefaultSdkFramework('my-app', pkg)).toBe('expo')
  })

  it('falls back to the Script tag for an unknown stack (audit 2026-11-11: works on every host, Lovable first)', () => {
    expect(resolveDefaultSdkFramework('my-app')).toBe('loader')
  })

  it('picks a web framework the app’s package.json names', () => {
    const vue = JSON.stringify({ dependencies: { vue: '3.5.0' }, devDependencies: { vite: '7.0.0' } })
    expect(resolveDefaultSdkFramework('site', vue)).toBe('vue')
  })
})

describe('resolveDefaultSdkFramework with a starting point (ADR 0128)', () => {
  it('starts a mobile goal on Expo when nothing is detected', () => {
    expect(resolveDefaultSdkFramework(null, null, 'mobile')).toBe('expo')
    expect(resolveDefaultSdkFramework(null, null, 'web')).toBe('loader')
  })

  it('lets a detected stack win over the goal', () => {
    expect(resolveDefaultSdkFramework(null, JSON.stringify({ dependencies: { '@capacitor/core': '^7.0.0' } }), 'mobile')).toBe('capacitor')
  })
})

describe('detectWebBundler', () => {
  it('reads Vite and Next from dependencies', () => {
    expect(detectWebBundler(JSON.stringify({ devDependencies: { vite: '7' }, dependencies: { react: '19' } }))).toBe('vite')
    expect(detectWebBundler(JSON.stringify({ dependencies: { next: '16', react: '19' } }))).toBe('next')
    expect(detectWebBundler(JSON.stringify({ dependencies: { react: '19' } }))).toBeNull()
    expect(detectWebBundler('not json')).toBeNull()
    expect(detectWebBundler(null)).toBeNull()
  })
})

describe('renderSnippet for a React app on Vite or Next', () => {
  it('reads the id and key from env vars and lists the .env.local lines', () => {
    const vite = renderSnippet('react', 'p-1', 'mushi_k', undefined, null, 'vite')
    expect(vite).toContain('// VITE_MUSHI_PROJECT_ID=p-1')
    expect(vite).toContain('// VITE_MUSHI_API_KEY=mushi_k')
    expect(vite).toContain('projectId: import.meta.env.VITE_MUSHI_PROJECT_ID')
    expect(vite).not.toContain("apiKey: 'mushi_k'")
    const next = renderSnippet('react', 'p-1', 'mushi_k', undefined, null, 'next')
    expect(next).toContain("'use client'")
    expect(next).toContain('apiKey: process.env.NEXT_PUBLIC_MUSHI_API_KEY')
    // Same two files as the React quickstart: a client provider, wrapped in the root layout.
    expect(next).toContain('// NEXT_PUBLIC_MUSHI_PROJECT_ID=p-1')
    expect(next).toContain('// app/providers.tsx')
    expect(next).toContain('export function Providers({ children }')
    expect(next).toContain('<Providers>{children}</Providers>')
    expect(next).not.toMatch(/VITE_|import\.meta/)
  })

  it('renders env-var snippets only for a React app whose setup is known', () => {
    expect(snippetBundler('react', 'next')).toBe('next')
    expect(snippetBundler('react', 'vite')).toBe('vite')
    // Unknown and "something else" keep the inline snippet: never a guessed VITE_.
    expect(snippetBundler('react', null)).toBeNull()
    expect(snippetBundler('react', 'other')).toBeNull()
    expect(snippetBundler('vue', 'vite')).toBeNull()
  })

  it('keeps the inline snippet when the bundler is unknown', () => {
    expect(renderSnippet('react', 'p-1', 'mushi_k')).toContain("apiKey: 'mushi_k'")
  })
})

