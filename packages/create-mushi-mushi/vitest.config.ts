import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // The tests start the real program, and a bare word starts a second one: 5.2 to 6.2 s on a busy CI runner
    // (2026-12-27), over vitest's 5 s default. The same limit as the other packages.
    testTimeout: 30_000,
  },
})
