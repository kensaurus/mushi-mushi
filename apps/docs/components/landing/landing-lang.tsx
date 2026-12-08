'use client'

/**
 * The landing's language for the hero's client subtree (/ and /ja render the
 * same components). The hero takes `lang` and provides it here, so its
 * children (the check box, the install box, the clip) read it without a prop.
 * Server components take `lang` as a prop instead.
 */
import { createContext, useContext, type ReactNode } from 'react'
import type { LandingLang } from '@/lib/landing-copy-ja'

const LandingLangContext = createContext<LandingLang>('en')

export function LandingLangProvider({ lang, children }: { lang: LandingLang; children: ReactNode }) {
  return <LandingLangContext.Provider value={lang}>{children}</LandingLangContext.Provider>
}

export function useLandingLang(): LandingLang {
  return useContext(LandingLangContext)
}
