import { describe, expect, it } from 'vitest'
import { isPrivateHost, typedServerAddress } from './serverChoice'

describe('the address of a person\'s own server', () => {
  it.each([
    ['https://bugs.acme.example', 'https://bugs.acme.example'],
    ['  bugs.acme.example/ ', 'https://bugs.acme.example'],
    ['https://Bugs.Acme.example:8443/admin/', 'https://bugs.acme.example:8443/admin'],
    ['localhost:3000', 'http://localhost:3000'],
    ['192.168.1.20:3000', 'http://192.168.1.20:3000'],
    ['nas:3000', 'http://nas:3000'],
    ['https://192.168.1.20', 'https://192.168.1.20'],
    ['http://mushi.local', 'http://mushi.local'],
    ['http://[::1]:3000', 'http://[::1]:3000'],
    // A pasted sign-in link: its secret is not kept.
    ['https://bugs.acme.example/?code=secret#access_token=secret', 'https://bugs.acme.example'],
  ])('%s opens %s', (typed, address) => {
    expect(typedServerAddress(typed)).toEqual({ address })
  })

  it('letters that only look like others are shown as what they are', () => {
    expect(typedServerAddress('https://mu\u0455hi.example').address).toMatch(/^https:\/\/xn--/)
  })

  it.each([
    ['', /Type the address/],
    ['http://bugs.acme.example', /Use https/],
    ['http://10.evil.example', /Use https/],
    ['http://192.168.1.20.evil.example', /Use https/],
    ['http://8.8.8.8', /Use https/],
    ['https://me:secret@bugs.acme.example', /name and password/],
    ['me@bugs.acme.example', /name and password/],
    ['javascript://alert(1)', /begin with https/],
    ['file:///etc/passwd', /begin with https/],
    ['my server', /not an address/],
  ])('%s does not open', (typed, why) => {
    const got = typedServerAddress(typed)
    expect(got.address).toBeUndefined()
    expect(got.problem).toMatch(why)
  })

  it('private is private in every range, and one step outside is not', () => {
    for (const h of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.0.1', '169.254.1.1', '[::1]', '[fd00::1]', '[fe80::1]', 'a.internal', 'pi.home.arpa']) expect(isPrivateHost(h), h).toBe(true)
    for (const h of ['172.15.0.1', '172.32.0.1', '192.169.0.1', '11.0.0.1', '[2001:db8::1]', 'fd00.example', 'local.example']) expect(isPrivateHost(h), h).toBe(false)
  })
})
