/**
 * FILE: apps/admin/src/lib/useSharedPicture.ts
 * PURPOSE: A picture that came in through the phone's share sheet (src/sw.ts sends it to
 *          `/reports?shared=picture`): taken once, then the address is clean again, so a reload or the
 *          way back does not bring it a second time.
 */
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { pictureProblemText, type PictureProblem } from './pictureCheck'
import { takeShared } from './sharedFile'

export interface SharedPicture {
  file: File | null
  /** Why there is no picture, or what else to know about it. */
  note: string | null
}

export function useSharedPicture(): [SharedPicture | null, () => void] {
  const [params, setParams] = useSearchParams()
  const [picture, setPicture] = useState<SharedPicture | null>(null)
  const taking = useRef(false)
  const shared = params.get('shared')
  useEffect(() => {
    if (!shared || taking.current) return
    taking.current = true
    const problem: PictureProblem | null = shared === 'type' || shared === 'size' || shared === 'empty' ? shared : null
    void (problem ? Promise.resolve(null) : takeShared('picture')).then((file) => {
      setPicture({
        file,
        note: !file ? pictureProblemText(problem ?? 'empty') : shared === 'first' ? 'You shared several pictures. A report takes one: this is the first.' : null,
      })
      setParams(
        (now) => {
          const next = new URLSearchParams(now)
          next.delete('shared')
          return next
        },
        { replace: true },
      )
      taking.current = false
    })
  }, [shared, setParams])
  return [picture, () => setPicture(null)]
}
