/**
 * FILE: apps/admin/src/components/TermsNotice.tsx
 * PURPOSE: Says, before someone creates an account, that doing so accepts the Terms. The Data
 *          Processing Addendum applies through the Terms, so it depends on this line (民法548条の2).
 *          Google and GitHub create an account from the sign-in tab too, so both tabs show it.
 *          Cloud only: a self-hosted console has its own operator and terms.
 */
const DOCS = 'https://kensaur.us/mushi-mushi/docs/legal'

function LegalLink({ page, children }: { page: string; children: string }) {
  return (
    <a href={`${DOCS}/${page}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-fg">
      {children}
    </a>
  )
}

export function TermsNotice({ mode }: { mode: 'login' | 'signup' }) {
  return (
    <p className="text-center text-2xs text-fg-muted leading-relaxed" data-testid="terms-notice">
      {mode === 'signup' ? 'By creating an account' : 'New here? Google and GitHub create an account. By creating one'}, you accept the{' '}
      <LegalLink page="terms">Terms</LegalLink> and the <LegalLink page="dpa">Data Processing Addendum</LegalLink>. How we handle your data:{' '}
      <LegalLink page="privacy">Privacy Policy</LegalLink>.
    </p>
  )
}
