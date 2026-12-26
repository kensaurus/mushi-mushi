# Score a native app's screens on the UX scorecard

The UX scorecard judges every screen on one written rubric (ADR 0067). A
browser run captures web pages itself; for a phone app, any driver captures
the screens and `mushi-ux upload` sends them (ADR 0073). Mushi never drives
your device: these scripts run on your own machine or CI.

## The easy way: from the console

You may not need these scripts at all. On the Screen scores page:

- **Check my site** captures a public web app from its address (signed-out pages).
- **Set up automatic captures** opens a pull request that adds a capture
  workflow to your repo (`.github/workflows/mushi-screens.yml`, plus an iOS job
  only when you ask). After you merge it, **Capture now** builds your debug app
  on GitHub, and a computer of yours that runs the Mushi worker with Android
  Studio's emulator takes the screens (ADR 0079; see
  `docs/operators/local-workers.md`, "Screens captures of a phone app"). No
  emulator runs on GitHub. With no WebView, the worker uses your Maestro flow at
  `.maestro/mushi-screens.yaml` when there is one, else it opens each screen by
  your app's own link (`<scheme>://<path>`, ADR 0113), else the launch screen.

The scripts below are the same steps, by hand.

## The layout

```
captures/
  pages/
    welcome/
      settled.png        required: the screen once it stopped changing
      early.png          optional: about 1 s after it opened (loading states)
      facts.json         optional: any page facts you know (key, label, text, controls, viewport)
      window.xml         optional: Android `uiautomator dump` (the screen's text and buttons)
      hierarchy.json     optional: `maestro hierarchy` (Android and iOS)
    sign-up/
      settled.png
      window.xml
  build.json             optional: which build the screens show (see below)
```

One folder per screen. A screen is keyed by the `path` in its `facts.json`
(it must start with `/`); without one, by its folder name (`01-home` becomes
`/01-home`). Screens that share one path (a phone app that says `/` on every
screen) are keyed by their folder names. With `window.xml` or `hierarchy.json` the scorer
reads the screen's words and buttons; with a bare PNG it scores pixels only.
Settle time and accessibility checks are not measured on a device and show as
"not measured".

## The templates

| File | Driver | Captures |
|---|---|---|
| [`maestro-flow.yaml`](maestro-flow.yaml) | [Maestro](https://maestro.mobile.dev) (Android and iOS) | Walks your onboarding and takes a screenshot per screen; `maestro hierarchy` on a screen adds its words and buttons |
| [`android-capture.sh`](android-capture.sh) | `adb` | The screen on the connected device or emulator, with its `uiautomator` dump |
| [`ios-simulator-capture.sh`](ios-simulator-capture.sh) | `xcrun simctl` | The booted iOS simulator's screen |
| [`capacitor-cdp-capture.mjs`](capacitor-cdp-capture.mjs) | `adb` + the app's WebView (Playwright) | **Every screen of a Capacitor app in one command**: each route from a `routes.json`, the page's own words read from the WebView, the same picture or redirect kept once. Drop the folder on the Screen scores page. Used on glot.it on 2026-11-30 (37 screens). |

Run the shell scripts in bash or Git Bash. **Not in Windows PowerShell 5.1:**
`adb exec-out screencap -p > x.png` there re-encodes the bytes and corrupts the
PNG (`mushi-ux upload` refuses it and says why).

## Which build the screens show

`build.json` beside `pages/` records it, so every check says which version it
is: `appVersion`, `buildNumber`, `otaId`, `commitSha`, `envUrl`, `capturedAt`,
`osVersion`, `deviceModel` (all optional). The scripts write it for you:

- `APP_ID=com.example.app ./android-capture.sh home` reads `versionName` and
  `versionCode` with `dumpsys package`, the Android version and the model.
- `capacitor-cdp-capture.mjs` does the same, plus the over-the-air bundle when
  the app sets `<meta name="ota">` or `window.__OTA_ID__` (or `OTA_ID=`).
- `BUNDLE_ID=com.example.app ./ios-simulator-capture.sh home` reads the app's
  `Info.plist`.

The Screen scores page reads `build.json` from a dropped folder; `mushi-ux upload`
reads it too, and `--app-version`, `--build`, `--ota` and `--commit` override
it (in CI, `GITHUB_SHA` fills the commit).

## Upload and score

```bash
npx @mushi-mushi/ux upload ./captures --platform android --device "Pixel 8 (API 35)" --source adb --scale 2.625
# or through the CLI login:
npx @mushi-mushi/cli ux upload ./captures --platform ios --device "iPhone 16 simulator" --source simctl --scale 3
```

- `--platform`: ios, android, flutter, react_native, capacitor, web or other.
- `--scale`: the device's pixels per point, so the run's viewport is in points
  (most phones 2 to 3). Without it the viewport is in pixels.
- `--max-cost <usd>`: the most this run may spend on scoring. The run reserves
  one estimate per screen plus one grouping call before it starts, and a call
  past the reservation is refused.
- `--file`: file the top root causes as reports (at most five a run).
- `--no-score`: only upload; the run waits on the console.

It needs `MUSHI_API_KEY` (an `mcp:write` key: `mushi login`) and
`MUSHI_PROJECT_ID`. The public SDK key cannot upload. From an editor, the MCP
tool `upload_ux_captures` does the same (with `dir` on the stdio server).

The check shows on the Screen scores page with its platform and build.

## The SDKs' debug screenshot

The iOS, Android, Flutter and Capacitor SDKs attach a screenshot to a bug
report (`ScreenshotCapture.captureBase64` on iOS and Android, the
`RepaintBoundary` capture on Flutter). It is a base64 **JPEG** of the current
window, made for reports, not for the scorecard. To use it in a debug build:
write the decoded bytes to the app's files directory, pull the file
(`adb pull`, or `xcrun simctl get_app_container booted <bundle id> data` on
iOS), convert it to PNG (`sips -s format png in.jpg --out settled.png` on
macOS, or ImageMagick `magick in.jpg settled.png`), and put it in
`pages/<screen>/settled.png`. A device screenshot from `adb` or `simctl` is
sharper and needs no app change, so prefer the scripts above.
