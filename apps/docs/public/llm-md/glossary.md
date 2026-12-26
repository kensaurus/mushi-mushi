# Glossary

Source: https://kensaur.us/mushi-mushi/docs/glossary

---
title: Glossary
description: The words you will see on Mushi Mushi's site and console, each explained in one or two plain sentences, from diagnosis and fix prompt to MCP and pull request.
---

# Glossary

The words you will see on this site and in the Mushi Mushi console, in plain
English. New to all of it? Start with [What is Mushi Mushi?](/what-is-mushi-mushi)

- **AI builder or AI editor**: The tool that writes your app's code for you, such as Lovable, Bolt, Cursor (now Grok Build) or Claude Code.
- **API key**: A long password that lets your app or your tools talk to Mushi Mushi. Mushi Mushi keys start with `mushi_`. Keep the ones that can read reports private.
- **Breakdown**: How a person's experience broke, in plain words, such as "Nothing happened" or "Numbers don't agree". It sits next to a bug's severity, never instead of it. Rolling out now. See [How an experience broke](/concepts/how-it-broke).
- **Bug mediator**: A name some pages here use for Mushi Mushi's job as the go-between. Bugs come in from your users and from other tools you may use. Mushi Mushi puts them in one list, explains each one once, and passes the fix to your AI builder.
- **CI (continuous integration)**: A service, such as GitHub Actions, that runs your app's tests every time the code changes. You don't need it to use Mushi Mushi.
- **Console**: Your Mushi Mushi account on the web. You sign in there to copy your script tag, read your bug reports and each diagnosis, copy fix prompts and change your settings. Its menu follows a bug in five steps: Catch, Fix, Check, Ship and Improve. It is not the "console" inside a browser's developer tools.
- **Diagnosis**: Mushi Mushi's short written explanation of one bug: how serious it is, the likely cause, how sure it is, and a suggested fix. Your plan counts these.
- **Duplicate reports**: When several people report the same bug, Mushi Mushi groups them into one item, and they count as one diagnosis.
- **Evidence level**: How much Mushi Mushi actually saw behind a diagnosis, in five steps from "Guess" to "Confirmed live". It is shown instead of an AI's own percentage. Rolling out now. See [Evidence, not confidence](/concepts/evidence-not-confidence).
- **Experience promise**: The sentence Mushi Mushi is built on: never take the user's flow away from their intent; when it happens, make it visible and recoverable. See [The experience promise](/concepts/experience-promise).
- **Fix prompt**: The diagnosis plus the evidence, written as instructions you paste into your AI builder so it can fix the bug.
- **Known, likely, predicted**: How sure we are that people met a problem. Known: someone experienced it and said so. Likely: signals such as repeated taps suggest people hit it, but nobody said. Predicted: a check says it will happen, but nobody has hit it yet.
- **MCP (Model Context Protocol)**: The standard way AI code editors such as Cursor and Claude Code connect to outside tools. It lets your editor read Mushi Mushi's reports itself. In Lovable or Bolt you don't need it.
- **Project ID**: The name tag that tells Mushi Mushi which of your apps a report came from. Your setup page fills it in for you.
- **Pull request (PR)**: A proposed change to your code that you can read before you accept it. An AI agent can open one with a fix, and nothing changes until you merge it, unless you turn on automatic merging.
- **Repair**: How a breakdown gets put right, and by whom: the person in place (undo, retry), the app guiding them, or a code fix by you or an AI. The reporter never hears "fixed" before they confirm it: they hear that a fix is in the app, and are asked whether it works.
- **Report button (widget)**: The small button Mushi Mushi adds to your app. People tap it, or shake their phone, to tell you something is wrong.
- **Script tag**: One line of code you add to your web page, usually by asking Lovable or Bolt to paste it. It shows the report button.
- **SDK**: A ready-made package of code for your kind of app (React, Expo and so on). It does the same job as the script tag, for apps that are set up with a terminal.
- **Self-host**: Running Mushi Mushi on your own server instead of using the hosted version. It is free, but you supply your own AI key and look after the server.
- **Sentry**: A popular service that records errors when code crashes. Mushi Mushi can read its errors if you use it, but you don't need it.
- **Severity**: How bad a bug is, from low to critical, so you know what to fix first.
