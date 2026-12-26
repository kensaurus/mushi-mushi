import { useServerUpdateWords } from '../../lib/useEntitlements'

/** The sentence alone, so a panel asks who is looking only when it has to say it. */
export function ServerUpdateWords() {
  return <>{useServerUpdateWords()}</>
}
