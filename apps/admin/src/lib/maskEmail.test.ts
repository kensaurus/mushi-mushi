import { describe, expect, it } from 'vitest'
import { maskEmail } from './maskEmail'

describe('maskEmail', () => {
  it('shows an address as the server does: first letter, ***, @, first letter, ***, the ending', () => {
    expect(maskEmail('dev@example.com')).toBe('d***@e***.com')
    expect(maskEmail('First.Last+tag@mail.example.co.jp')).toBe('F***@m***.jp')
  })

  it('leaves a masked address and words around it as they are', () => {
    expect(maskEmail('d***@e***.com')).toBe('d***@e***.com')
    expect(maskEmail('Signed in as dev@example.com, not ops@example.org.')).toBe('Signed in as d***@e***.com, not o***@e***.org.')
    expect(maskEmail('the account the machine is signed in as')).toBe('the account the machine is signed in as')
  })
})
