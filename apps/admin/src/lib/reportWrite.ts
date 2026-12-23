/**
 * FILE: apps/admin/src/lib/reportWrite.ts
 * PURPOSE: Whether the person reading an open bug may change it. The server refuses a viewer every
 *          changing request (api/shared.ts, review r5), so the bug page says it once, for all its parts:
 *          each button that sends a change asks here and is not drawn when the answer is no. The status
 *          bar says who can (BugStateBar), one time.
 *
 *          Outside a bug page the answer is yes: the same part on Fixes keeps its own rules.
 */
import { createContext, useContext } from 'react'

const MayChange = createContext(true)

export const MayChangeReport = MayChange.Provider

export const useMayChangeReport = (): boolean => useContext(MayChange)
