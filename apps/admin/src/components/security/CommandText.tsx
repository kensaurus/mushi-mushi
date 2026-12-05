/**
 * CommandText — a sentence whose CLI commands (`npx mushi-mushi security scan
 * --push`, `mushi security scan --list-tools`) render in <code>, so a person
 * sees exactly what to type. The rest stays plain text.
 */

import { Fragment } from 'react'

const COMMAND = /((?:npx mushi-mushi|mushi) security (?:scan|show|tokens)(?: --[a-z][a-z-]*)*)/g

export function CommandText({ text }: { text: string }) {
  const parts = text.split(COMMAND)
  return <>{parts.map((p, i) => (i % 2 === 1 ? <code key={i}>{p}</code> : <Fragment key={i}>{p}</Fragment>))}</>
}
