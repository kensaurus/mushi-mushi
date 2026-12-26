/**
 * FILE: apps/admin/src/pages/SetupGatePage.tsx
 * PURPOSE: Shown in self-hosted mode when the console has no backend address
 *          (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY missing), e.g. the
 *          published Docker image or a static build made without them.
 *
 *          What is wrong → why → one button:
 *            1. Connect this browser (primary): paste the Supabase URL and
 *               anon key; kept in this browser, works for any build.
 *            2. Bake them in: the copyable block for how the console is
 *               served (static build, Docker image, Compose, dev server).
 *               Builds read VITE_* at build time, so a restart never helps.
 *            3. Escape hatch: use Mushi Mushi Cloud instead.
 */

import { useState } from 'react'
import { IconChevronRight } from '../components/icons'
import type { EnvStatus } from '../lib/env'
import { saveAndApplyInstanceConfig } from '../lib/env'
import { backendFormErrors, consoleConfigBlock, CONSOLE_HOSTING_OPTIONS, type BackendValues, type ConsoleHosting } from '../lib/setupGate'
import { EntryPage } from '../components/entry/EntryPage'
import { Sign } from '../components/signal/Sign'
import { Btn, CopyButton, Input, SegmentedControl } from '../components/ui'

const SELF_HOST_DOCS = 'https://kensaur.us/mushi-mushi/docs/self-hosting'

/** What the console needs to find its server, as lib/env.ts checks it. */
const NEEDED = [
  { name: 'VITE_SUPABASE_URL', what: 'Server address' },
  { name: 'VITE_SUPABASE_ANON_KEY', what: 'Public key' },
] as const

export function SetupGatePage({ env }: { env: EnvStatus }) {
  const [values, setValues] = useState<BackendValues>({ supabaseUrl: '', anonKey: '' })
  const [errors, setErrors] = useState<ReturnType<typeof backendFormErrors>>({})
  const [hosting, setHosting] = useState<ConsoleHosting>('static')
  const block = consoleConfigBlock(hosting, values)

  function connect() {
    const next = backendFormErrors(values)
    setErrors(next)
    if (Object.keys(next).length > 0) return
    saveAndApplyInstanceConfig({ mode: 'self-hosted', supabaseUrl: values.supabaseUrl, supabaseAnonKey: values.anonKey })
  }

  return (
    <EntryPage
      width="wide"
      data-testid="setup-gate"
      title="This console does not know where your Mushi Mushi server is."
      lead="It was built without what is missing below. Paste both values here, or bake them into the build."
    >
      <ul className="divide-y divide-rule-subtle border-y border-rule-subtle text-sm" data-testid="setup-gate-missing">
        {NEEDED.map(({ name, what }) => {
          const missing = env.missing.includes(name)
          return (
            <li key={name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 py-2">
              <span className="min-w-0"><span className="font-medium text-fg">{what}</span> <code className="font-mono text-fg-secondary wrap-anywhere">{name}</code></span>
              <span className="flex shrink-0 items-center gap-1.5 text-fg">
                <Sign char={missing ? '✕' : '✓'} textless className={`size-3.5 ${missing ? 'text-danger' : 'text-ok'}`} />
                {missing ? 'Missing' : 'Set'}
              </span>
            </li>
          )
        })}
      </ul>

      {/* 1. Connect this browser */}
      <div className="space-y-4" data-testid="setup-gate-connect">
        <Input
          label="Supabase project URL"
          placeholder="https://<ref>.supabase.co, or http://localhost for Compose"
          value={values.supabaseUrl}
          onChange={(e) => setValues({ ...values, supabaseUrl: e.target.value })}
          error={errors.supabaseUrl}
        />
        <Input
          label="Anon (public) key"
          placeholder="eyJhbGci…"
          value={values.anonKey}
          onChange={(e) => setValues({ ...values, anonKey: e.target.value })}
          error={errors.anonKey}
        />
        <p className="text-sm text-fg-secondary">
          Supabase: Project Settings → API. Compose: <code className="font-mono">MUSHI_PUBLIC_URL</code> and{' '}
          <code className="font-mono">SUPABASE_ANON_KEY</code> in <code className="font-mono">deploy/.env</code>. The anon key is public; the
          service-role key never goes here.
        </p>
        <Btn kind="save" glyph="link" variant="primary" onClick={connect} className="w-full">
          Connect this browser
        </Btn>
      </div>

      {/* 2. Bake it into the build */}
      <details className="group border-t border-rule-subtle pt-4" data-testid="setup-gate-build">
        <summary className="flex min-h-6 cursor-pointer list-none items-center gap-1.5 rounded-sm text-sm font-medium text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-10 [&::-webkit-details-marker]:hidden">
          <span aria-hidden="true" className="text-fg-secondary motion-safe:transition-transform group-open:rotate-90"><IconChevronRight size={14} /></span>
          Bake the address into the console instead
        </summary>
        <div className="mt-3 space-y-3">
          <SegmentedControl
            ariaLabel="How the console is served"
            size="sm"
            wrap
            value={hosting}
            options={CONSOLE_HOSTING_OPTIONS}
            onChange={setHosting}
          />
          <p className="text-sm text-fg-secondary">{block.when}</p>
          <div className="relative">
            <pre
              className="mushi-code-block mushi-code-body border border-code-surface-border rounded-sm p-3 pr-10 text-xs font-mono overflow-x-auto whitespace-pre-wrap"
              data-testid="setup-gate-block"
            >
              {block.code}
            </pre>
            <div className="absolute right-1.5 top-1.5">
              <CopyButton onCode value={block.code} label="Copy commands" />
            </div>
          </div>
        </div>
      </details>

      <div className="flex items-center justify-between gap-2 border-t border-rule-subtle pt-4 flex-wrap">
        <Btn kind="open" variant="link" size="sm" href={SELF_HOST_DOCS}>Self-hosting guide</Btn>
        {/* Escape hatch: switch to Cloud via localStorage, so recovering from an
            accidental self-hosted pick needs no devtools. */}
        <Btn kind="save" variant="ghost" size="sm" onClick={() => saveAndApplyInstanceConfig({ mode: 'cloud' })}>
          Use Mushi Mushi Cloud instead
        </Btn>
      </div>
    </EntryPage>
  )
}
