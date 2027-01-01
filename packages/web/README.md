# @mushi-mushi/web

> **The bug button for apps built with AI.**

A bug widget for any website. When a user reports a problem, it sends a screenshot, the route, their note and the last console and network events to [Mushi Mushi](https://github.com/kensaurus/mushi-mushi). Mushi Mushi explains the cause in plain English and hands your editor a fix. It renders in a Shadow DOM, so your CSS and the widget's never mix.

The same code ships in the [`mushi-mushi`](https://www.npmjs.com/package/mushi-mushi) package: `npm install mushi-mushi`, then `import { Mushi } from 'mushi-mushi'`. This package keeps working and keeps getting updates.

```mermaid
flowchart LR
    A["User taps the widget"] --> B["Mushi Mushi diagnoses the bug"] --> C["Fix lands in your editor"]
```

## Quick start

```bash
npm install mushi-mushi      # then import from 'mushi-mushi'
# or: npx mushi-mushi        # wizard: picks the right SDK, installs it, writes env vars
# or: npm install @mushi-mushi/web   # same code; import from '@mushi-mushi/web'
```

```ts
import { Mushi } from 'mushi-mushi';

Mushi.init({
  projectId: '00000000-0000-0000-0000-000000000000', // from the console's Manage apps page
  apiKey: 'mushi_xxx',                               // report:write key from Set up → Make an app key
});
```

A launcher appears in the corner. That is the whole integration. On React, Vue, Svelte, Angular, React Native or Capacitor, use the framework package instead: [`react`](https://npmjs.com/package/@mushi-mushi/react) · [`vue`](https://npmjs.com/package/@mushi-mushi/vue) · [`svelte`](https://npmjs.com/package/@mushi-mushi/svelte) · [`angular`](https://npmjs.com/package/@mushi-mushi/angular) · [`react-native`](https://npmjs.com/package/@mushi-mushi/react-native) · [`capacitor`](https://npmjs.com/package/@mushi-mushi/capacitor).

Docs: [Web SDK reference](https://kensaur.us/mushi-mushi/docs/sdks/web)

Building in Lovable or Bolt with no terminal? A script tag works too: [Mushi Mushi in Lovable or Bolt](https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt). Mushi Mushi is built first for people who make apps with AI, mostly on their own, and also serves developers who own their code and teams: [who it's for](https://kensaur.us/mushi-mushi/docs/who-its-for).

## What's inside

| | |
| --- | --- |
| **Report screen** | A free-text note, an optional type, a screenshot the reporter can mark up or remove. Reporters see your replies and fix status under **Your reports**. |
| **Capture** | Screenshot, console, network, Web Vitals, and a timeline of routes and clicks before the report. |
| **Offline** | Reports queue in IndexedDB and send when the connection is back. An on-device spam filter and rate limit run first. Words typed but not sent come back after a reload, in the same tab, for up to an hour. |
| **Privacy** | A built-in PII scrubber, selector masking for screenshots, and opt-in session replay. |
| **Stays out of the way** | Zero-size host with `pointer-events: none`, keyboard-first, respects reduced motion. |
| **Runtime config** | Change the widget from the console without a deploy. Values you set in code win. |
| **Size** | CI caps the core bundle at 97.7 KB gzipped (105 KB uncompressed). Screenshot capture, screenshot markup and the Your reports views load only when used. |

## Recipes

**Use your own button** instead of the launcher. Other modes: `auto`, `edge-tab`, `banner`, `manual`, `hidden` ([trigger modes](https://kensaur.us/mushi-mushi/docs/concepts/trigger-modes)).

```ts
const mushi = Mushi.init({
  projectId: 'proj_xxx',
  apiKey: 'mushi_xxx',
  widget: { trigger: 'attach', attachToSelector: '[data-mushi-feedback]' },
});
mushi.attachTo('#support-menu-feedback');
```

**Ask for a report when users get stuck** (rage clicks, long tasks, failing API calls). Session limits and cooldowns are always on.

```ts
Mushi.init({ projectId: 'proj_xxx', apiKey: 'mushi_xxx', proactive: { rageClick: true, longTask: true, apiCascade: true } });
```

**Keep private data out of screenshots.** Masked elements are painted over; blocked ones are removed.

```ts
Mushi.init({
  projectId: 'proj_xxx',
  apiKey: 'mushi_xxx',
  privacy: { maskSelectors: ['input'], blockSelectors: ['[data-payment]'], allowUserRemoveScreenshot: true },
});
```

**Record a session replay** of the moments before a report. Install `rrweb` in your app and pass your own import, so your bundler can split it into a lazy chunk ([coexisting with Sentry Replay](https://kensaur.us/mushi-mushi/docs/sdks/sentry-replay-coexistence)).

```ts
Mushi.init({ projectId: 'proj_xxx', apiKey: 'mushi_xxx', capture: { replay: 'rrweb', rrweb: () => import('rrweb') } });
```

**Send through your own domain** so ad blockers don't drop reports. Your proxy must allow only your host, project and `/v1/` paths.

```ts
Mushi.init({ projectId: 'proj_xxx', apiKey: 'mushi_xxx', tunnel: '/api/mushi-tunnel', ignoreErrors: ['ResizeObserver loop'] });
```

**Tag users and report caught errors.** Breadcrumbs, tags and any active Sentry scope are attached for you.

```ts
const mushi = Mushi.init({ projectId: 'proj_xxx', apiKey: 'mushi_xxx' });
mushi.identify('usr_42', { email: 'aya@example.com', segment: 'beta' });

try {
  await runCheckout();
} catch (err) {
  mushi.captureException(err, { severity: 'high', tags: { surface: 'checkout' } });
}
```

**Track product events** for funnels and paths in the same console. Do Not Track and Global Privacy Control are respected.

```ts
const mushi = Mushi.init({ projectId: 'proj_xxx', apiKey: 'mushi_xxx', analytics: { consent: 'required' } });
mushi.setConsent('granted');
mushi.track('checkout_started', { plan: 'pro' });
```

**Check the install.** Safe to call before `Mushi.init()`; reports endpoint, CSP and widget health.

```ts
const health = await Mushi.diagnose(); // { apiEndpointReachable, cspAllowsEndpoint, widgetMounted, widgetHostPointerSafe, ... }
```

**Name the current screen** for the "what happened before" timeline.

```ts
const mushi = Mushi.init({ /* ... */ });
mushi.setScreen({ name: 'Chat', route: '/chat', feature: 'roleplay' });
```

**Match your brand.** The widget uses your page's font and light/dark colors. Set the accent, theme, corner, language and hidden pages in the console; text on the accent is kept readable for you ([theming guide](https://kensaur.us/mushi-mushi/docs/sdks/theming), with all 13 CSS tokens). Your code needs only the app's identity:

```ts
Mushi.init({ projectId: 'proj_xxx', apiKey: 'mushi_xxx' });
```

Look and position come from the console; set them in code only to lock them (your code's value wins).

**Lock in code.** A value set here, or on the script tag (`data-accent="#7c3aed"`), wins over the console, which can then no longer change it ([runtime config](https://kensaur.us/mushi-mushi/docs/concepts/runtime-config)):

```ts
Mushi.init({ projectId: 'proj_xxx', apiKey: 'mushi_xxx', widget: { accent: '#7c3aed', position: 'bottom-left' } });
```

**More languages.** German, French and Korean are files of their own (5 to 6 kB gzipped each), so only an app that wants one carries it. Import it anywhere in your app, before or after `Mushi.init()`:

```ts
import '@mushi-mushi/web/locales/de'; // German
import '@mushi-mushi/web/locales/fr'; // French
import '@mushi-mushi/web/locales/ko'; // Korean
```

The widget then speaks it to everybody whose browser is set to it, or to all with `locale: 'de'`. Without the import these people see English.

**Leave out languages you do not use.** The widget itself carries five languages: English, Japanese, Thai, Spanish and Chinese. If your app needs fewer, tell your bundler and the others stay out of your files (about 8 kB gzipped for Thai, Spanish and Chinese). English always stays. In Vite:

```js
// vite.config.js
import { defineConfig } from 'vite';

export default defineConfig({
  define: {
    __MUSHI_LOCALE_TH__: false,
    __MUSHI_LOCALE_ES__: false,
    __MUSHI_LOCALE_ZH__: false,
  },
});
```

`__MUSHI_LOCALE_JA__` does the same for Japanese. esbuild has the same `define` option, with `'false'` as text. Without these lines you get all five.

Screenshots cannot capture cross-origin iframes or tainted `<canvas>` elements, and strict CSP can block them. Playwright and jsdom helpers live in `@mushi-mushi/web/test-utils`, which production bundles never load.

## Learn more

[Web SDK reference](https://kensaur.us/mushi-mushi/docs/sdks/web) · [Runtime config](https://kensaur.us/mushi-mushi/docs/concepts/runtime-config) · [Presets](https://kensaur.us/mushi-mushi/docs/sdks/presets) · [Analytics](https://kensaur.us/mushi-mushi/docs/sdks/analytics) · [Rewards and replies](https://kensaur.us/mushi-mushi/docs/concepts/rewards)

## License

MIT
