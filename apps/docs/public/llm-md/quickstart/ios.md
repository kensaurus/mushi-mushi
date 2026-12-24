# iOS (Swift) quickstart

Source: https://kensaur.us/mushi-mushi/docs/quickstart/ios

---
title: iOS (Swift) quickstart
description: Add the Mushi Mushi Swift SDK to an iOS app with Swift Package Manager. Shake-to-report, offline queue and device context. A preview, not on CocoaPods yet.
---

# iOS quickstart

This page adds bug reports to an iOS app. Your users shake the phone or tap a
button and write one sentence. Each report brings the device and what happened just
before. Reports written offline are sent later, and personal data such as email
addresses is removed before sending.

  **Preview.** The Swift SDK is not published to CocoaPods and has no release
  tag yet, so a version rule like `from: "0.4.0"` cannot resolve. Install it
  from the repository's `master` branch as shown below. `npx mushi-mushi` does
  not set up native iOS projects.

## Get your project ID and API key

The SDK needs two values from a Mushi Mushi project.

- **By hand:** [create a free account](https://mushi.kensaur.us/signup?src=quickstart-ios)
  (no card) and create a project. The panel that opens shows the **project ID**
  and an **API key** that starts with `mushi_`. Copy the key now: it is shown
  once. You can mint another under **Set up → Make an app key**.
- **Self-hosting?** Your own console gives you the same two values. See
  [Self-hosting](/self-hosting).

They go into the config in the Initialize step below.

## Install (Swift Package Manager)

In Xcode → **File → Add Package Dependencies**, enter the URL below and set the
dependency rule to **Branch → `master`**, then add the `MushiMushi` library to
your app target.

```
https://github.com/kensaurus/mushi-mushi
```

Or in a `Package.swift`:

```swift filename="Package.swift"
dependencies: [
  .package(url: "https://github.com/kensaurus/mushi-mushi.git", branch: "master"),
],
targets: [
  .target(name: "MyApp", dependencies: [
    .product(name: "MushiMushi", package: "mushi-mushi"),
  ]),
]
```

SwiftPM clones the whole monorepo the first time, so the initial resolve is
slower than a single-package repo. CocoaPods is not supported yet.

## Initialize

`endpoint` is required: use the hosted API below, or your own if you self-host.

```swift filename="MyApp.swift"
import SwiftUI
import MushiMushi

@main
struct MyApp: App {
  init() {
    Mushi.shared.configure(with: MushiConfig(
      projectId: "YOUR_PROJECT_ID",
      apiKey: "mushi_...",
      endpoint: "https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api",
      triggerMode: .both // .shake | .button | .both | .none
    ))
  }

  var body: some Scene {
    WindowGroup { ContentView() }
  }
}
```

## Open the widget or submit a report

```swift
// Present the bottom-sheet widget
Button("Report a bug") { Mushi.shared.showWidget() }

// File a report from code, no UI
Mushi.shared.report(
  description: "Pull-to-refresh spinner never stops on Wi-Fi switch.",
  category: "bug"
)

// Forward a caught error
do { try riskyOperation() } catch { Mushi.shared.captureError(error) }
```

## Sentry

The Swift package has no Sentry bridge. Keep initialising Sentry in your app
and attach context to Mushi Mushi reports with `Mushi.shared.setMetadata(_:value:)`.

Full API: [`MushiMushi` (iOS)](/sdks/ios).
