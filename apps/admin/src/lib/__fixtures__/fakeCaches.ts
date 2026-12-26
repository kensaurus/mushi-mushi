/**
 * FILE: apps/admin/src/lib/__fixtures__/fakeCaches.ts
 * PURPOSE: The browser's Cache API in memory, for tests of what the installed app keeps on the phone.
 */
class FakeCache {
  private readonly entries = new Map<string, Response>()
  private url(request: RequestInfo | URL): string {
    return new URL(typeof request === 'string' || request instanceof URL ? request : request.url, 'https://console.example').href
  }
  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    const url = this.url(request)
    // As in the browser: a new answer for a known address goes to the end.
    this.entries.delete(url)
    this.entries.set(url, response)
  }
  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    return this.entries.get(this.url(request))?.clone()
  }
  async delete(request: RequestInfo | URL): Promise<boolean> {
    return this.entries.delete(this.url(request))
  }
  async keys(): Promise<Array<{ url: string }>> {
    return [...this.entries.keys()].map((url) => ({ url }))
  }
}

export class FakeCaches {
  readonly stores = new Map<string, FakeCache>()
  async open(name: string): Promise<FakeCache> {
    const store = this.stores.get(name) ?? new FakeCache()
    this.stores.set(name, store)
    return store
  }
  async has(name: string): Promise<boolean> {
    return this.stores.has(name)
  }
  async delete(name: string): Promise<boolean> {
    return this.stores.delete(name)
  }
}

/** The app from the home screen, with nothing kept yet. */
export function installApp(standalone = true): FakeCaches {
  const caches = new FakeCaches()
  Object.defineProperty(window, 'caches', { configurable: true, value: caches })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: standalone && query.includes('standalone'), addEventListener() {}, removeEventListener() {} }) })
  return caches
}

export function setOnline(online: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: online })
}
