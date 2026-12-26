/**
 * FILE: apps/admin/src/components/entry/WhichServer.tsx
 * PURPOSE: The first screen of the hosted app on a home screen: our server, or your own. Ours goes on to sign
 *          in; your own opens at its own address, which is shown in full first (lib/serverChoice.ts).
 */
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { keepServerChoice, typedServerAddress, readServerChoice } from '../../lib/serverChoice'
import { Btn, Input } from '../ui'
import { EntryFoot, EntryPage } from './EntryPage'

function Choice({ name, checked, onPick, title, line }: { name: string; checked: boolean; onPick: () => void; title: string; line: string }) {
  return (
    <label className="flex min-h-14 cursor-pointer items-center gap-3 py-2.5 text-base text-fg">
      <input type="radio" name={name} checked={checked} onChange={onPick} className="size-5 shrink-0" />
      <span className="min-w-0">
        <span className="block font-medium">{title}</span>
        <span className="block text-sm text-fg-secondary">{line}</span>
      </span>
    </label>
  )
}

export function WhichServer({ onOurs }: { onOurs: () => void }) {
  const [kept] = useState(() => {
    const address = readServerChoice()
    return address === window.location.origin ? null : address
  })
  const [own, setOwn] = useState(kept !== null)
  const [typed, setTyped] = useState(kept ?? '')
  const [asked, setAsked] = useState(false)
  const name = useId()
  const form = useRef<HTMLFormElement | null>(null)
  const { address, problem } = typedServerAddress(typed)

  const ours = () => {
    keepServerChoice(window.location.origin)
    onOurs()
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!own) return ours()
    setAsked(true)
    // Enter in the field does what the link does.
    form.current?.querySelector<HTMLAnchorElement>('[data-testid="which-server-open"]')?.click()
  }

  let next: ReactNode = <Btn kind="open" type="submit" variant="primary" data-testid="which-server-ours">Go to sign in</Btn>
  if (own && address === window.location.origin) next = <Btn kind="open" type="button" variant="primary" onClick={ours}>Go to sign in</Btn>
  else if (own && address) next = <Btn kind="open" href={address} variant="primary" onClick={() => keepServerChoice(address)} data-testid="which-server-open">Open my server</Btn>
  else if (own) next = <Btn kind="open" type="submit" variant="primary">Open my server</Btn>

  return (
    <EntryPage title="Where is your Mushi Mushi?" lead="You can change this on the sign-in page." data-testid="which-server">
      <form ref={form} onSubmit={submit} noValidate className="flex flex-col gap-4 phone:flex-1">
        <fieldset className="divide-y divide-rule-subtle border-y border-rule-subtle">
          <legend className="sr-only">Which server</legend>
          <Choice name={name} checked={!own} onPick={() => setOwn(false)} title="Mushi Mushi's server" line="Also when you have no server yet" />
          <Choice name={name} checked={own} onPick={() => setOwn(true)} title="My own server" line="You or your company runs it" />
        </fieldset>
        {own ? (
          <>
            <Input
              label="Its address"
              type="url"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="https://bugs.example.com"
              value={typed}
              onChange={(e) => { setTyped(e.target.value); setAsked(false) }}
              error={asked ? problem : undefined}
            />
            {address ? (
              <div className="space-y-1 text-sm text-fg-secondary">
                <p>Opens <span className="wrap-anywhere font-medium text-fg" data-testid="which-server-address">{address}</span></p>
                <p>Sign in there, then add that page to your home screen for its own notices.</p>
              </div>
            ) : null}
          </>
        ) : null}
        <EntryFoot>{next}</EntryFoot>
      </form>
    </EntryPage>
  )
}
