/**
 * FILE: apps/admin/src/components/releases/AppVideoActions.tsx
 * PURPOSE: How videos get into Releases → App videos: "Connect Lazycow" (one code, shown once, and
 *          the videos sent from Lazycow arrive by themselves) and "Add a video file", which needs
 *          no connection.
 */

import { useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { uploadAppVideo } from '../../lib/appVideoUpload'
import { CHIP_TONE, LINK_ACCENT } from '../../lib/chipTone'
import { connectLazycow, LAZYCOW_KEY_LABEL } from '../../lib/lazycowConnect'
import { LAZYCOW_LOCAL } from '../../lib/releaseShipView'
import { useToast } from '../../lib/toast'
import { Modal } from '../Modal'
import { Btn, Callout } from '../ui'
import { SecretArea } from '../ui/SecretArea'

const reason = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Try again in a minute.')

/** The button's work and its dialog, apart: the code must outlive the empty page's button. */
export function useConnectLazycow(projectId: string, projectName: string): { connect: () => void; busy: boolean; dialog: ReactNode } {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState<string | null>(null)
  const connect = async () => {
    setBusy(true)
    try {
      setCode(await connectLazycow(projectId, projectName))
    } catch (err) {
      toast.error('Lazycow is not connected', reason(err))
    } finally {
      setBusy(false)
    }
  }
  return { connect: () => void connect(), busy, dialog: code ? <ConnectDialog code={code} onClose={() => setCode(null)} /> : null }
}

function ConnectDialog({ code, onClose }: { code: string; onClose: () => void }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  const field = useRef<HTMLElement>(null)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
    } catch {
      if (field.current) window.getSelection()?.selectAllChildren(field.current)
      toast.error('The code was not copied', 'It is selected: press Ctrl+C, or Cmd+C on a Mac.')
    }
  }
  return (
    // Not closed by a stray click or Esc: the code cannot be shown again.
    <Modal
      open
      onClose={onClose}
      dismissible={false}
      hideCloseButton
      size="sm"
      title="Connect Lazycow"
      footer={
        <>
          <Btn kind="quiet" size="sm" variant="ghost" onClick={onClose}>Done</Btn>
          <Btn kind="open" size="sm" variant="ghost" href={`${LAZYCOW_LOCAL}/#/product`}>Open Lazycow</Btn>
          <Btn kind="bring" glyph={copied ? 'check' : 'copy'} size="sm" variant="primary" data-primary="" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy code'}</Btn>
        </>
      }
    >
      <p className="text-sm text-fg">In Lazycow, open the app's video, press Send to Mushi and paste this code. It is shown once.</p>
      <SecretArea className="mt-3">
        <code
          ref={field}
          data-testid="lazycow-code"
          className={`block w-full select-all truncate rounded-sm px-2.5 py-2 text-xs ${CHIP_TONE.neutral}`}
        >
          {code}
        </code>
      </SecretArea>
      <p className="mt-3 text-sm text-fg-secondary">
        To disconnect, revoke the key "{LAZYCOW_KEY_LABEL}" in <Link to="/projects" className={LINK_ACCENT}>Manage apps</Link>.
      </p>
    </Modal>
  )
}

export function AddVideoButton({ projectId, appName, onAdded }: { projectId: string; appName: string; onAdded: (id: string) => void }) {
  const toast = useToast()
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const add = async (file: File) => {
    setBusy(true)
    setProblem(null)
    try {
      const { video, already } = await uploadAppVideo(projectId, appName, file)
      toast.success(already ? 'This video is already here' : 'Video added', video.title)
      setOpen(false)
      onAdded(video.id)
    } catch (err) {
      setProblem(reason(err))
    } finally {
      setBusy(false)
    }
  }
  const show = () => {
    setProblem(null)
    setOpen(true)
  }
  return (
    <>
      <Btn kind="bring" glyph="tray" size="sm" variant="ghost" onClick={show}>Add a video file</Btn>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        dismissible={!busy}
        size="sm"
        title="Add a video file"
        footer={
          <>
            <Btn kind="quiet" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</Btn>
            <Btn kind="bring" glyph="tray" size="sm" variant="primary" data-primary="" loading={busy} onClick={() => input.current?.click()}>
              {busy ? 'Adding video' : 'Choose a file'}
            </Btn>
          </>
        }
      >
        <p className="text-sm text-fg">An MP4, up to 100 MB and 2 minutes long.</p>
        {problem ? <Callout tone="danger" className="mt-3"><span role="alert">{problem}</span></Callout> : null}
        <input
          ref={input}
          type="file"
          accept="video/mp4,.mp4"
          className="sr-only"
          aria-label="Choose an MP4 video"
          tabIndex={-1}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void add(file)
          }}
        />
      </Modal>
    </>
  )
}
