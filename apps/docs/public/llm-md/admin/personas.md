# Test people

Source: https://kensaur.us/mushi-mushi/docs/admin/personas

---
title: Test people
description: Test people are the made-up visitors that try your app in a first visit test. How to add one, what each setting does, and how a test gets past your sign-up.
---

# Test people

**Route:** `/personas` (sidebar: **Improve › Your people › Test people**; also called personas)

You know every screen of your app, so you cannot see it as a stranger does. A test person is
somebody a [first visit test](/admin/ux-runs#first-time-user-test) plays for you: someone on a
phone who reads Japanese, someone who uses a screen reader, someone who leaves after a few taps.

With none added, every test plays a plain first-time visitor.

## Add one

1. Press **Add a test person**. With an empty list the page opens on the choice by itself.
2. Pick a ready-made one, or press **Make your own**.
3. Change what does not fit, with **Edit**. The preview shows the words the visitor reads
   before it starts.

| Ready-made | Who it is |
| --- | --- |
| **First-time visitor** | Has never heard of the app. On a computer. |
| **Power user** | Knows tools like this well, and uses only the keyboard. |
| **Older visitor** | Reads at 150% zoom on a tablet. Plain words help. |
| **Japanese visitor** | Reads Japanese, on a phone. |
| **Screen-reader user** | Hears the page and uses the keyboard. |
| **Impatient phone user** | On a phone. Leaves after a few taps. |

An app keeps up to 24. A Viewer can read the list but not change it.

## What you can set

| Setting | What it changes |
| --- | --- |
| **What they came to do** | The goal the visitor tries to reach. Optional: the test has a goal of its own. |
| **Language they read** | The language of the visitor's browser. |
| **Device** | Computer, tablet or phone: the screen size, and mouse or touch. |
| **How well they know apps like this** | New, now and then, or every day. |
| **What they need** | For example a screen reader, 150% zoom, keyboard only, less movement or plain words. |
| **Patience** | How many steps they take before they give up, from 5 to 80. |
| **Most a test may spend** | The limit for AI cost in one test, from $0.05 to $20. |

## Test with one

Pick a person in the list and press **Test with this person**. The first visit test opens with
them picked. The test runs on your own computer: [what it needs](/admin/ux-runs#first-time-user-test).

The dots beside each person are their tests. Deleting a person keeps their past tests.

## Get past your sign-up page

A test stops at your sign-up page unless you give it an account. **Test accounts**, at the foot
of the list, says who makes one. It is off at first. Only an owner or admin can change it.

| Choice | What happens |
| --- | --- |
| **Off** | A test stops at your sign-up page. |
| **Your app's hook** | Your app makes a throwaway account for each visitor and deletes it after the test. You add an address in your app that does this. |

For the hook, Mushi Mushi calls the `https://` address you enter: for each visitor to ask for an
account, and at the end to say that the accounts can go. Each call is signed. The page shows an example of both
calls, and shows the signing secret once, when you save the address.

  Your app has to check the signature before it makes an account. Without that check, anybody who
  finds the address could make accounts in your app. Make accounts that can do nothing outside a
  test: no payments and no real email.

## Related pages

- [First visit test](/admin/ux-runs#first-time-user-test): what it measures and what it files
- [Where people get stuck](/admin/journeys): the same question, answered by your real users
