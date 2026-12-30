# Your phone app: Expo, React Native or Capacitor

Source: https://kensaur.us/mushi-mushi/docs/quickstart/mobile

---
title: "Your phone app: Expo, React Native or Capacitor"
description: Add a shake-to-report button to your Expo, React Native or Capacitor app. Reports wait for the phone to go back online, then get a plain-English diagnosis.
---

# Your phone app (Expo, React Native or Capacitor)

Writing you an email from a phone is work, so someone who hits a bug may just close
the app. With Mushi Mushi they shake the phone and write one sentence, and you read
why it broke in plain English.

## What your users do

- They **shake the phone**, or tap a small bug button, and type one sentence
  about what went wrong.
- The report can include a **screenshot** of the screen they were on.
- No signal? The report **waits on the phone** and sends itself when the phone
  is back online.

## What you get

Each report lands in **Bugs** in your Mushi Mushi console with a short note: what broke, how
serious it is, the likely cause, and a **fix prompt** you can paste into
Cursor (now Grok Build), Claude Code or another AI editor. [See a sample](/demo/diagnosis).

## Pick how your app is built

  
  

Both install from npm. The fastest way is to run `npx mushi-mushi` in your
app's folder: it finds your setup, installs the right package and saves your
project ID and key. On Expo and React Native, shake-to-report and screenshots
each use one small extra package, which the setup page lists. On Capacitor
they are settings. The setup takes a few minutes, then you make a new build of
your app so the button ships with it.

The free plan covers three apps and 300 diagnoses a month, with no card and no AI
key of your own. See [pricing](/pricing).

## Native iOS, Android and Flutter (previews)

These libraries are previews. They are not on CocoaPods, Maven Central or
pub.dev yet, so each page shows how to install them from the GitHub repository.
