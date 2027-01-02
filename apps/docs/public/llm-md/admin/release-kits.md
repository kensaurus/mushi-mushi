# Release kits

Source: https://kensaur.us/mushi-mushi/docs/admin/release-kits

---
title: Release kits
description: "A release kit gathers a release's screenshots, flow clips, changelog and brand colours for a product video, and store media you approve."
---

# Release kits

**Where:** What went live → open a release → **Video** and **Stores**

> Only want an intro video for an app that is already in a store? You need no release and no
> kit: paste the App Store or Google Play link in [Lazycow](https://github.com/kensaurus/lazycow-studio),
> 0.46.0 or later, under Make → App videos. Send it to Mushi Mushi and it plays under
> [What went live → App videos](#videos-in-the-console).

A release kit holds what a product video and fresh store media need for one release:

- **Before and after screenshots** of the screens that changed, copied from your UX runs
  so they are kept with the release. With no before and after yet, **Bring in screenshots**
  copies the screens your scorecard last captured.
- **Clips** of your top flows (web apps, recorded with `mushi ux clips`), or **device
  recordings** you upload (native apps).
- **Changelog lines** from the release notes, and your **brand** (name, accent colour,
  theme) from the widget settings. Both are editable.
- A **preset**: App Store preview, Google Play promo, Social 9:16 or Social 1:1. The
  **Video** tab draws its real shape and lists what is still missing. Each asset shows inline whether it fits the preset's spec. Image sizes are read from the
  file; a video's length, frame rate and codec are shown as declared.

Mushi Mushi never renders video.

---

## Record clips (opt-in)

Turn on **Record clips for release kits** in the **Video** tab. Make a key in the console, set `MUSHI_API_KEY`
and `MUSHI_PROJECT_ID` in your terminal, then:

```bash
npx mushi-mushi ux clips --url https://staging.example.com --release <release id> \
  --flow "signup:/,/signup" --flow "pricing:/pricing"
```

Clips are capped per app (30 seconds and 25 MB by default). A clip is WebM source footage
for the video tool, not something a store accepts as is.

## Make the product video

**Make a video from this** (or the MCP tool `export_release_kit`) returns a `kitUrl`
valid for 24 hours, in lazycow's release-kit format (every file with its own signed link),
and the lazycow preset to use (`appstore-iphone`, `play-promo`, `social-9x16` or
`social-1x1`). App Store previews show only full-screen captures of the app, so the
"after" screens and recordings matter there; "before" screens feed the social and Play
cuts. With Lazycow running on your computer, press **Open in Lazycow** (Lazycow 0.46.0
or later; in an older one, paste the kit URL). Or ask your coding agent, with the Lazycow MCP server:

```text
make_product_video({ kitUrl, preset })
```

Lazycow renders on your machine and gives you an MP4. Upload it to the kit to keep it with the
release or to ask for a store upload. The contract is in
[`docs/integrations/lazycow-release-kit.md`](https://github.com/kensaurus/mushi-mushi/blob/master/docs/integrations/lazycow-release-kit.md).

---

## Videos in the console

**Where:** What went live → **App videos**

Every finished video of the app, with no release needed. Pick a video to play it, download
it or delete it. When a video was made more than once, choose an earlier take: it plays from
the same second, so you can compare old and new.

**All your apps at once** (owners and admins): in Lazycow 0.50.0 or later, open **App videos**, press
**Connect Mushi**, then approve it here. Lazycow lists its apps beside your projects, and you press
one button. There is no code to copy.

**Connect Lazycow** does it for one app. It makes a key for this app and shows one code, once. In
Lazycow, open the app's video, press **Send to Mushi** and paste the code. From then on the
videos you send arrive here. The key is called **Lazycow videos** in your app's key list, with
the scope `videos:write`. In the console API it reaches this app's videos and nothing else. To
disconnect, revoke it there.

**Compare voices** shows beside a video when Lazycow sent samples for it: the same line, read by
several voices. Play them and pick one. Lazycow uses it when it makes that video again.

**Add a video file** sends an MP4 from your computer. It needs no connection.

- MP4 only, at most 100 MB and 2 minutes each, and 60 videos per app.
- The files are private. Each link works for one hour, and the console renews it.
- Viewers can play and download, and listen to the voices. Only members who can edit the app can send, delete or pick.

---

## Put media on the stores (approval first)

With App Store Connect or Google Play connected and **Act** turned on for it (with a
separate write key), the release's **Stores** tab asks for:

- App Store: screenshots for one device size, or app previews (15–30 s, H.264 or ProRes
  422 HQ, at most 30 fps).
- Google Play: listing images (phone screenshots, feature graphic, icon), or the promo
  video as a YouTube link.

Asking does not upload anything. Each request shows how far it got: asked, approved, sent. An owner or admin approves the exact request (every file
is pinned by its hash), then runs it once within the hour. Agents can ask with
`request_store_media_upload`; only a person in the console can approve. Listing text
still goes through your repo and your CI.
