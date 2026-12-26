# Questions about Mushi Mushi

Source: https://kensaur.us/mushi-mushi/docs/questions

---
title: Questions about Mushi Mushi
description: What Mushi Mushi is in plain terms, whether you can use it without a terminal, who makes it, and how it fits with Sentry. In English and Japanese.
---

# Questions about Mushi Mushi

Five short answers. The others, such as how long setup takes and what it
collects, are on the [home page](/#landing-faq-heading). [日本語はこちら](#ja).

## What is Mushi Mushi, in plain terms?

It is a button in your app that people tap when something goes wrong. Mushi Mushi reads what they wrote and what the app was doing, works out what probably broke, and writes instructions your AI can follow to fix it. You paste those into Lovable or Bolt, or the AI in your code editor reads them itself. You can also check your live site once for free, without signing up. That looks for pages that fail, dead links and images, and a title still saying "Lovable App". The name comes from 虫 (mushi), Japanese for insect. A bug, in other words.

## I build in Lovable or Bolt and have no terminal. Can I use it?

Yes. Sign up free and copy the script tag from your setup page. Ask Lovable or Bolt to put it in the `<head>` of index.html, then publish. Your app now has a report button. When someone uses it, you get a note about what went wrong and a prompt to paste back into Lovable or Bolt.

## Who makes it, and can I use it today?

I do. I am Kenji Sakuramoto, one developer in Japan, and my company is Kensaurus 合同会社. I run Mushi Mushi on my own live apps and sites. You can use the hosted version today. The libraries are on npm and the code is on GitHub. The native iOS, Android and Flutter libraries are still previews.

## Is Mushi Mushi a Sentry alternative?

It can be, or it can run alongside Sentry. Sentry is built around what the code threw, with a User Feedback widget and replay alongside. Mushi Mushi starts from what the user reported, ingests Sentry's errors too, explains each one in plain English, and hands your agent a fix prompt to start from. One queue, with or without Sentry.

## Do I need Sentry to use it?

No. If you already have Sentry (a popular service that records errors when code crashes), keep it. Point its alerts at Mushi Mushi and those errors join the same list as the reports from your users. Repeats of one bug become one row. When the fix is merged, the bug is marked resolved in Sentry too.

## See also

- [What is Mushi Mushi?](/what-is-mushi-mushi): the longer version.
- [Set it up in Lovable or Bolt](/quickstart/lovable-bolt), step by step.
- [Compared with Sentry](/compare/sentry-vs-mushi).

## 日本語

ほかの質問は[日本語のトップページ](/ja)にあります。

### Mushi Mushi とは、ひとことで言うと何ですか？

アプリに置く、「うまく動かない」と伝えるためのボタンです。誰かが押すと、Mushi Mushi が書かれた文とそのときのアプリの様子を読んで、どこが壊れていそうかを考え、AI が直すための指示を書きます。指示は Lovable や Bolt に貼るか、コードエディタの AI がそのまま読みます。登録なしで、公開中のサイトを 1 回無料でチェックすることもできます。エラーになるページ、切れたリンクや出ない画像、「Lovable App」のままのタイトルなどを探します。名前は「虫（バグ）」からきています。

### Lovable や Bolt で作っていて、ターミナルがありません。使えますか？

はい。無料で登録して、セットアップ画面のスクリプトタグをコピーします。それを index.html の `<head>` に入れるよう Lovable や Bolt に頼み、公開します。これで報告ボタンが付きます。誰かが使うと、何が起きたかの説明と、Lovable や Bolt に貼るプロンプトが届きます（英語）。

### 誰が作っていますか？今すぐ使えますか？

私、櫻元賢次が、日本でひとりで作っています。会社は Kensaurus 合同会社です。自分の公開中のアプリやサイトでも使っています。ホスト版は今日から使えます。ライブラリは npm、コードは GitHub にあります。iOS・Android・Flutter のネイティブライブラリは、まだプレビュー版です。

### Sentry の代わりになりますか？

代わりにも、併用にもなります。Sentry は「コードが投げたエラー」を中心に作られていて、ユーザーフィードバックのウィジェットやリプレイも備えています。Mushi Mushi は「ユーザーが報告したこと」から始まり、Sentry のエラーも取り込んで、1 件ずつ平易な英語で説明し、エージェントが着手できる修正プロンプトを渡します。Sentry があってもなくても、ひとつのキューで扱えます。

### Sentry は必要ですか？

いいえ。すでに Sentry（コードがクラッシュしたときのエラーを記録する定番サービス）を使っているなら、そのままで大丈夫です。アラートを Mushi Mushi に向けると、エラーがユーザーの報告と同じ一覧に入ります。同じバグは 1 行にまとまります。修正がマージされると、Sentry でも解決済みになります。
