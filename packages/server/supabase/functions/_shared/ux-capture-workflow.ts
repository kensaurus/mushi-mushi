/**
 * FILE: packages/server/supabase/functions/_shared/ux-capture-workflow.ts
 * PURPOSE: Screens' "Set up automatic captures" for a phone app (owner
 *          2026-11-30: "make sure everything can be done automatically via
 *          the UI console"). Mushi never drives a device (ADR 0073): the
 *          console opens a pull request that adds a capture workflow to the
 *          app's own repo, and "Capture now" fires a `repository_dispatch` at
 *          it, as "Start a cloud UX run" does (ux-cloud.ts). The workflow boots
 *          an Android emulator (or, when chosen, an iOS simulator on a macOS
 *          runner), installs the debug build, takes the screens (the repo's
 *          Maestro flow, else the launch screen), records which build they
 *          show (build.json) and sends them with `mushi-ux upload --score`.
 *
 *          The files the pull request adds, and the dispatch payload. Every
 *          value that reaches the workflow is checked against a closed shape.
 *
 * Cost rules the workflow keeps (scripts/check-workflow-cost.mjs in the
 * owner's repos): a concurrency group, timeout-minutes on every job,
 * artifacts kept 7 days, Linux on `vars.LINUX_RUNNER || 'ubuntu-latest'`,
 * and the macOS job only when asked for (an `if:` on the dispatch).
 *
 * Pure apart from zod: vitest imports it directly.
 */

import { z } from 'npm:zod@3'

export const CAPTURE_WORKFLOW_PATH = '.github/workflows/mushi-screens.yml'
export const CAPTURE_ANDROID_SCRIPT_PATH = '.github/mushi/capture-android.sh'
export const CAPTURE_IOS_SCRIPT_PATH = '.github/mushi/capture-ios.sh'
export const CAPTURE_DISPATCH_EVENT = 'mushi-screens-capture'

/** An Android application id or an iOS bundle id: reverse-DNS, letters, digits and underscores. */
const APP_ID_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/
/** An Xcode scheme name: no spaces, quotes or shell characters. */
const SCHEME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/

export const CaptureSetupInput = z
  .object({
    appId: z.string().trim().max(150).regex(APP_ID_RE, 'The app id looks like com.example.app'),
    /** Add the iOS job too (it runs on a macOS runner, which bills about 10 times a Linux minute). */
    ios: z.boolean().default(false),
    bundleId: z.string().trim().max(150).regex(APP_ID_RE, 'The bundle id looks like com.example.app').optional(),
    iosScheme: z.string().trim().regex(SCHEME_RE, 'The scheme is one word, like App').optional(),
  })
  .strict()
export type CaptureSetupInput = z.infer<typeof CaptureSetupInput>

export const CaptureRunInput = z.object({ platform: z.enum(['android', 'ios']).default('android') }).strict()

const GH = (expr: string) => '${{ ' + expr + ' }}'

/** Pure: the workflow file. */
export function captureWorkflowYaml(input: CaptureSetupInput): string {
  const lines = [
    '# Mushi screens: take every screen of the app and send them to Mushi.',
    '# Added from Mushi (Screens, Set up automatic captures). It runs when you press',
    '# "Capture now" on Screens, or by hand from the Actions tab.',
    '#',
    '# Needs the repository secret MUSHI_API_KEY (an mcp:write key: Mushi, Settings, Keys)',
    '# and the repository variable MUSHI_PROJECT_ID. Edit the build step to build your',
    '# debug app, and add .maestro/mushi-screens.yaml to walk your screens (without it,',
    '# the launch screen is taken).',
    'name: Mushi screens',
    '',
    'on:',
    '  repository_dispatch:',
    `    types: [${CAPTURE_DISPATCH_EVENT}]`,
    '  workflow_dispatch:',
    '    inputs:',
    '      platform:',
    '        description: android or ios',
    '        default: android',
    '',
    'concurrency:',
    '  group: mushi-screens',
    '  cancel-in-progress: true',
    '',
    'permissions:',
    '  contents: read',
    '',
    'env:',
    `  APP_ID: ${input.appId}`,
    `  MUSHI_API_KEY: ${GH('secrets.MUSHI_API_KEY')}`,
    `  MUSHI_PROJECT_ID: ${GH('vars.MUSHI_PROJECT_ID')}`,
    '',
    'jobs:',
    '  android:',
    `    if: ${GH("(github.event.client_payload.platform || inputs.platform || 'android') == 'android'")}`,
    `    runs-on: ${GH("vars.LINUX_RUNNER || 'ubuntu-latest'")}`,
    '    timeout-minutes: 45',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: actions/setup-java@v4',
    '        with:',
    '          distribution: temurin',
    "          java-version: '17'",
    '      - uses: actions/setup-node@v4',
    '        with:',
    "          node-version: '22'",
    '      - name: Build the debug app (edit to match your build)',
    '        run: |',
    '          if [ -f android/gradlew ]; then (cd android && ./gradlew assembleDebug); else echo "Edit this step to build your debug APK." >&2; exit 1; fi',
    '      - name: Let the emulator use hardware acceleration',
    '        run: |',
    `          echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules`,
    '          sudo udevadm control --reload-rules',
    '          sudo udevadm trigger --name-match=kvm',
    '      - name: Take the screens and send them to Mushi',
    '        uses: reactivecircus/android-emulator-runner@v2',
    '        with:',
    '          api-level: 34',
    '          arch: x86_64',
    `          script: bash ${CAPTURE_ANDROID_SCRIPT_PATH}`,
    '      - uses: actions/upload-artifact@v4',
    '        if: always()',
    '        with:',
    '          name: mushi-screens-android',
    '          path: captures',
    '          retention-days: 7',
  ]
  if (input.ios) {
    lines.push(
      '',
      '  # iOS runs on a macOS runner, which bills about 10 times a Linux minute: only when "Capture now" asks for iOS.',
      '  ios:',
      `    if: ${GH("(github.event.client_payload.platform || inputs.platform) == 'ios'")}`,
      '    runs-on: macos-latest',
      '    timeout-minutes: 45',
      '    env:',
      `      BUNDLE_ID: ${input.bundleId ?? input.appId}`,
      `      IOS_SCHEME: ${input.iosScheme ?? 'App'}`,
      '    steps:',
      '      - uses: actions/checkout@v4',
      '      - uses: actions/setup-node@v4',
      '        with:',
      "          node-version: '22'",
      '      - name: Take the screens and send them to Mushi',
      `        run: bash ${CAPTURE_IOS_SCRIPT_PATH}`,
      '      - uses: actions/upload-artifact@v4',
      '        if: always()',
      '        with:',
      '          name: mushi-screens-ios',
      '          path: captures',
      '          retention-days: 7',
    )
  }
  return `${lines.join('\n')}\n`
}

/** Pure: the Android capture script the workflow runs inside the emulator step. */
export function captureAndroidScript(): string {
  return [
    '#!/usr/bin/env bash',
    '# Added by Mushi: take the app\'s screens on the emulator and send them to Mushi.',
    'set -euo pipefail',
    'out=captures',
    'mkdir -p "$out/pages"',
    'apk="$(find . -path ./node_modules -prune -o -name \'*-debug.apk\' -print | head -1)"',
    'if [ -z "$apk" ]; then echo "No debug APK found. Edit the build step." >&2; exit 1; fi',
    'adb install -r "$apk"',
    'source=adb',
    'if [ -f .maestro/mushi-screens.yaml ]; then',
    '  source=maestro',
    '  curl -Ls "https://get.maestro.mobile.dev" | bash',
    '  export PATH="$PATH:$HOME/.maestro/bin"',
    '  grep -oE \'pages/[A-Za-z0-9._-]+\' .maestro/mushi-screens.yaml | sort -u | while read -r p; do mkdir -p "$out/$p"; done',
    '  maestro test .maestro/mushi-screens.yaml -e APP_ID="$APP_ID" -e OUT="$out"',
    'else',
    '  adb shell monkey -p "$APP_ID" -c android.intent.category.LAUNCHER 1 >/dev/null',
    '  sleep 8',
    '  mkdir -p "$out/pages/launch"',
    '  adb exec-out screencap -p > "$out/pages/launch/settled.png"',
    'fi',
    '# Which build these screens show.',
    'pkg="$(adb shell dumpsys package "$APP_ID" | tr -d \'\\r\')"',
    'vname="$(printf \'%s\\n\' "$pkg" | sed -n \'s/.*versionName=\\([^ ]*\\).*/\\1/p\' | head -1)"',
    'vcode="$(printf \'%s\\n\' "$pkg" | sed -n \'s/.*versionCode=\\([0-9]*\\).*/\\1/p\' | head -1)"',
    'osver="$(adb shell getprop ro.build.version.release | tr -d \'\\r\')"',
    'printf \'{"capturedAt":"%s","appVersion":"%s","buildNumber":"%s","osVersion":"Android %s","deviceModel":"Android emulator","commitSha":"%s"}\\n\' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$vname" "$vcode" "$osver" "${GITHUB_SHA:-}" > "$out/build.json"',
    'npx -y @mushi-mushi/ux upload "$out" --platform android --source "$source" --device "Android emulator (API 34)" --scale 2.625 --score',
    '',
  ].join('\n')
}

/** Pure: the iOS capture script (macOS runner). */
export function captureIosScript(): string {
  return [
    '#!/usr/bin/env bash',
    '# Added by Mushi: build the app for the simulator, take its screens and send them to Mushi.',
    'set -euo pipefail',
    'out=captures',
    'mkdir -p "$out/pages"',
    'ws="$(find . -maxdepth 3 -name \'*.xcworkspace\' -not -path \'*/Pods/*\' -not -path \'*.xcodeproj/*\' | head -1)"',
    'if [ -n "$ws" ]; then target=(-workspace "$ws"); else target=(-project "$(find . -maxdepth 3 -name \'*.xcodeproj\' | head -1)"); fi',
    'xcodebuild "${target[@]}" -scheme "$IOS_SCHEME" -sdk iphonesimulator -configuration Debug -derivedDataPath build CODE_SIGNING_ALLOWED=NO build',
    'app="$(find build/Build/Products -name \'*.app\' -maxdepth 2 | head -1)"',
    'device="$(xcrun simctl list devices available | grep -m1 -oE \'iPhone [0-9]+ \\(([0-9A-F-]+)\\)\' | grep -oE \'[0-9A-F-]{36}\')"',
    'xcrun simctl boot "$device" || true',
    'xcrun simctl install "$device" "$app"',
    'source=simctl',
    'if [ -f .maestro/mushi-screens.yaml ]; then',
    '  source=maestro',
    '  curl -Ls "https://get.maestro.mobile.dev" | bash',
    '  export PATH="$PATH:$HOME/.maestro/bin"',
    '  grep -oE \'pages/[A-Za-z0-9._-]+\' .maestro/mushi-screens.yaml | sort -u | while read -r p; do mkdir -p "$out/$p"; done',
    '  maestro test .maestro/mushi-screens.yaml -e APP_ID="$BUNDLE_ID" -e OUT="$out"',
    'else',
    '  xcrun simctl launch "$device" "$BUNDLE_ID"',
    '  sleep 8',
    '  mkdir -p "$out/pages/launch"',
    '  xcrun simctl io "$device" screenshot --type=png "$out/pages/launch/settled.png"',
    'fi',
    '# Which build these screens show.',
    'ver="$(plutil -extract CFBundleShortVersionString raw "$app/Info.plist" 2>/dev/null || true)"',
    'bld="$(plutil -extract CFBundleVersion raw "$app/Info.plist" 2>/dev/null || true)"',
    'printf \'{"capturedAt":"%s","appVersion":"%s","buildNumber":"%s","deviceModel":"iOS simulator","commitSha":"%s"}\\n\' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$ver" "$bld" "${GITHUB_SHA:-}" > "$out/build.json"',
    'npx -y @mushi-mushi/ux upload "$out" --platform ios --source "$source" --device "iOS simulator" --scale 3 --score',
    '',
  ].join('\n')
}

/** Pure: every file the setup pull request adds. */
export function captureSetupFiles(input: CaptureSetupInput): Array<{ path: string; contents: string; reason: string }> {
  return [
    { path: CAPTURE_WORKFLOW_PATH, contents: captureWorkflowYaml(input), reason: 'add the Mushi screens workflow' },
    { path: CAPTURE_ANDROID_SCRIPT_PATH, contents: captureAndroidScript(), reason: 'add the Android capture script' },
    ...(input.ios ? [{ path: CAPTURE_IOS_SCRIPT_PATH, contents: captureIosScript(), reason: 'add the iOS capture script' }] : []),
  ]
}

/** Pure: the pull request's description: what it adds and the two things the person must do. */
export function captureSetupPrBody(input: CaptureSetupInput, projectId: string): string {
  return [
    `Adds \`${CAPTURE_WORKFLOW_PATH}\` and \`${CAPTURE_ANDROID_SCRIPT_PATH}\`${input.ios ? ` and \`${CAPTURE_IOS_SCRIPT_PATH}\`` : ''}.`,
    '',
    'When you press **Capture now** on Mushi\'s Screens page, this workflow builds the debug app, opens it on an Android emulator' + (input.ios ? ' (or an iOS simulator, when you ask for iOS)' : '') + ', takes its screens and sends them to Mushi with the app version and build, so Claude reviews each one.',
    '',
    'Before you merge:',
    '1. Add the repository secret `MUSHI_API_KEY`: an `mcp:write` key from Mushi (Settings, Keys).',
    `2. Add the repository variable \`MUSHI_PROJECT_ID\` = \`${projectId}\`.`,
    '3. Check the build step builds your debug app. Add `.maestro/mushi-screens.yaml` to walk more than the launch screen (see Mushi\'s `docs/templates/ux-native/maestro-flow.yaml`).',
    '',
    '"Capture now" works once this is merged into the default branch: GitHub runs `repository_dispatch` workflows only from there.',
    ...(input.ios ? ['', 'The iOS job runs on a macOS runner, which bills about 10 times a Linux minute. It runs only when you ask for iOS.'] : []),
  ].join('\n')
}
