/**
 * FILE: packages/cli/src/wizard-milestones.ts
 * PURPOSE: The checklist the setup wizard ends with. Each milestone is done
 *          only on its own evidence; everything else is listed as still to do
 *          with the one next step. Pure: init.ts gathers the evidence.
 */

import { isServerFramework, type FrameworkId } from './detect.js'
import { checkInSource, type IngestSetupPayload } from './heartbeat-wait.js'

/** What this run found out. A missing or false value means "not proven", never "fine". */
export interface WizardEvidence {
  install: { ok: boolean; failed: boolean; command: string }
  settings: { ok: boolean; file: string }
  /** The file that imports the SDK, or where the snippet still has to go. */
  code: { file: string } | { pasteInto: string }
  /** A check-in from the app itself, not from this terminal. */
  appCheckIn: { seenAt: string; from: string | null } | null
  /** How this kind of app makes its first check-in. */
  startApp: string
  report: { received: boolean; detail: string }
}

export interface Milestone {
  label: string
  done: boolean
  /** The evidence when done, the next step when not. */
  detail: string
}

export function wizardMilestones(e: WizardEvidence): Milestone[] {
  const codeFile = 'file' in e.code ? e.code.file : null
  return [
    {
      label: 'Dependencies installed',
      done: e.install.ok,
      detail: e.install.ok ? '' : `${e.install.failed ? 'the install failed; run' : 'run'} \`${e.install.command}\``,
    },
    {
      label: 'Settings written',
      done: e.settings.ok,
      detail: e.settings.ok ? e.settings.file : `put your project ID and key in ${e.settings.file}`,
    },
    {
      label: "SDK added to your app's code",
      done: codeFile !== null,
      detail: codeFile ?? `paste the snippet above into ${'pasteInto' in e.code ? e.code.pasteInto : 'your app'}`,
    },
    {
      label: 'App connected',
      done: e.appCheckIn !== null,
      detail: e.appCheckIn
        ? `last check-in ${e.appCheckIn.seenAt}${e.appCheckIn.from ? ` from ${e.appCheckIn.from}` : ''}`
        : `${e.startApp}, then run \`npx mushi-mushi doctor\``,
    },
    { label: 'Test report received', done: e.report.received, detail: e.report.detail },
  ]
}

export function milestoneLines(milestones: readonly Milestone[]): string[] {
  return milestones.map((m) => `[${m.done ? 'x' : ' '}] ${m.label}${m.detail ? `: ${m.detail}` : ''}`)
}

/** The wizard's last line. "Setup complete." needs every milestone done. */
/** Frameworks whose SDK counts visits by itself: not the server ones, and not the Capacitor plugin. */
export function visitsNote(framework: FrameworkId): string | null {
  if (isServerFramework(framework) || framework === 'capacitor') return null
  return 'Mushi Mushi counts visits. Say so in your privacy page, or turn it off with analytics: { enabled: false } next to your project ID.'
}

export function wizardOutro(milestones: readonly Milestone[], install: WizardEvidence['install']): string {
  if (install.failed) {
    return `Setup failed: the install did not finish. Run \`${install.command}\`, then run the wizard again.`
  }
  const next = milestones.find((m) => !m.done)
  if (!next) return 'Setup complete.'
  return `Not finished yet: ${milestones.filter((m) => m.done).length} of ${milestones.length} done. Next: ${next.detail}.`
}

/**
 * The app's own check-in, or null. One that came from a terminal does not
 * count, and neither does `ignoreSeenAt`: a check-in from before this run
 * changed the settings says nothing about the new ones.
 */
export function appCheckIn(
  payload: IngestSetupPayload | null,
  ignoreSeenAt: string | null = null,
): WizardEvidence['appCheckIn'] {
  const d = payload?.diagnostic
  if (!d?.last_sdk_seen_at || checkInSource(payload) !== 'app' || d.last_sdk_seen_at === ignoreSeenAt) return null
  return {
    seenAt: `${d.last_sdk_seen_at.slice(0, 16).replace('T', ' ')} UTC`,
    from: d.last_sdk_origin ?? null,
  }
}
