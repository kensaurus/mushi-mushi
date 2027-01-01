# Help & support

Source: https://kensaur.us/mushi-mushi/docs/admin/feedback

---
title: Help & support
description: Where to ask for help with Mushi Mushi, what to write so you get a useful answer, and how to read the answers in the console.
---

# Help & support

## Where to ask

- **A question, or something that does not work:** open a discussion on
  [GitHub Discussions](https://github.com/kensaurus/mushi-mushi/discussions).
  Discussions are public: leave out secrets and personal data.
- **No GitHub account, or something private such as a bill:** write to
  [kensaurus@gmail.com](mailto:kensaurus@gmail.com).
- **You are signed in:** open **Help & support** at the foot of the console's
  menu and press **Report a bug**. The answer shows on the same page.
- **A security problem:** do not post it in public. [How to report it](/security#report-a-vulnerability).

## What to write

- What you did, what you expected, and what happened instead.
- The page or the command, and the exact error message.
- Your framework, such as Next.js or Vue, and the tool you build with, such as
  Cursor or Lovable.
- If the setup failed: what `npx mushi-mushi doctor` prints in your app's folder.

Never send an API key or a password.

## Your messages in the console

**Route:** `/feedback`, from **Help & support** at the foot of the menu.

> **Scenario:** You filed support tickets with the Mushi Mushi team from the console and
> want to know what became of each one.

When the team answered an open message, that message leads the page with **Read the
answer**. Otherwise the first line says how many are open and how many shipped.

Under it is every message, each with a short line of what became of it: **Sent**,
**Answered**, **Shipped** (or **Resolved**, **Closed**, **Cancelled by you**), each with
its date.

Tabs: **All · Active · Shipped**.

- **All**: everything you sent, filterable by **Bugs** or **Features**.
- **Active**: open and in-progress messages.
- **Shipped**: ideas that came in a release, with its version.

Open a message to read the answer in full, or to cancel it.

## Related pages

- [Fixes](/admin/fixes): fixes waiting on you (review, failed, decide)
