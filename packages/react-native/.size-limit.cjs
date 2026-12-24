// Bundle budget for @mushi-mushi/react-native (brotli, dist/index.js).
// Kept in a .cjs file (not package.json) so the budget can carry its reason.
module.exports = [
  {
    path: 'dist/index.js',
    // 2026-10-02: +1.5 kB for Plan 018 Phase 1 RN parity (one-screen report, v2 timeline,
    // receipt + email opt-in, next-visit toast). RN ships once inside a Metro app bundle,
    // not per page view; shared logic already lives in core/reporter-ui.
    // 2026-11-22: +0.3 kB for the console's colour and corner (runtime-widget.ts,
    // ADR 0068): one GET /v1/sdk/config at start and a code-wins merge.
    // 2026-12-02: +0.2 kB for the EU AI Act Art. 50 lines: the assistant says it is an AI,
    // and the inbox says when an AI wrote the report titles (measured 23.88 kB).
    // 2026-12-18: +0.6 kB for the person-bound reporter token (security fix: a new
    // person on the device never opens or reuses the last person's reports; salted
    // marks, a 30 s link window). Win the bytes back: docs/BACKLOG.md BL-292.
    // 2026-12-18: +0.1 kB because the release's version bump measured 24.61 kB (12 B over);
    // same fix, same BL-292.
    // 2026-12-22: +0.4 kB so the form fits every screen: the keyboard no longer covers the
    // text box, the sheet and button survive a rotation, fold or split screen, and a screen
    // reader can press the button (measured 24.96 kB). Same BL-292 to win it back.
    // 2026-12-24: +1 kB for the person's answer about rewards: nothing is recorded or sent before
    // their yes, and the answer is kept on the device and brought to the server (rewards.ts,
    // measured 25.83 kB). Trimming its helpers saved 13 B. Same BL-292.
    // 2026-12-25: +0.9 kB for visits (one recording window per visit, a visit belongs to one signed-in
    // person), the Ask tab's length limit and MushiRN.getInstance() (measured 26.83 kB; no test file,
    // source map or second copy of a module in the bundle). Same BL-292.
    limit: '27 KB',
  },
]
