<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 北極星 UI 実装レビュー r4（2026-12-15）への回答

オーナーのレビュー r4（オーナー保管）への回答です。数字は 2026-12-15 に本番のデータベースで数えました。

この回答で直したものは、オーナーの指示（「全部直して」）に従ったものです。
§6 の判断は、オーナー本人のものとして残しています。

## 直したもの

| # | 内容 |
|---|---|
| P0-1 | Sign-offs で選べる（Pick）のは低リスクの行だけにした。decide-batch に高リスク・リスク不明の修正が入っていると 400（`ONE_AT_A_TIME`）を返す。高リスクの「fine」は、その head の diff を開いた記録（コンソールで 1 分以上、または GitHub のレビュー）があるときだけ「読んだ」に数える。記録がなければ「読まずに承認」（`read_via = 'none'`）として残し、hold は解けず、マージキューも進まない。Promises に「High-risk fixes said fine after opening the diff」を足した |
| P0-2 | Meets target は「目標がある数字がすべて測れていて、すべて満たす」に変えた。Partly checked と Too few to judge を足した。Home・Promises・Judge は同じ関数（`promiseTile`）で状態を決める。緑か Partly checked のときにコードの予測が 0 より大きければ、「Code predicts trouble」を 1 行出す |
| P0-3 | 集団は `your_users`・`everyone`・`all_activity` の 3 値にし、言葉にするのは `population.ts` だけにした。報告から数えない数字は Promises で 2 列をつないで出す。Home の一文と、窓の起点（reported / closed / decided など）を直した |
| P1-4 | 見積もりは、各行のバケットの下限の合計にした |
| P1-5 | 高リスクの理由（領域と最初のファイル）と、tier（1〜3）を出す。Home の先頭の件数は tier 1〜2 とリスク不明だけを数える |
| P1-6 | N6 の目標は、Promises でオーナーが設定する（オーナーだけ）。設定するまでは「Needs you: no target set by the owner」と出す。推奨値（高リスク 100%、それ以外 80%）は入力欄に入れてあるが、保存するまで効かない |
| P1-7 | 「レビューが必要」の判定を、期間内の未レビューの不一致すべてに揃えた |
| P1-8 | n が足りない値は Too few to judge と出す |
| P1-9 | 確かめられない目標を外し、Measured, no target にした。45% と 47% は「発見」として出す |
| P2-10 | 見出しのチップを reporterLabel の言葉（「From your team」など）にした |
| P2-10b | 証拠のない閉じ方は控えめな「Close without proof」にした。dismissed（not reproduced）として閉じるので、N3 の「直さずに閉じた」に数える |
| P2-10c | CI のイベントを「12 checks × 4 rounds, all passed but …」の 1 行にまとめた。Severity と Category の選択欄は「Correct severity or category」の後ろに移した。モデル名は言葉で出し、生の ID はホバーで見られる |
| P2-11 | 右端は「N of M watched days」にした。Signals のコード監査は「Mushi Mushi's code audit」、Predicted は「CI's code count」と呼び分けた |
| P2-11b | `/signals` を独立したページにした（見出しも Signals）。`/reports?view=signals` は `/signals` に転送する |
| P2-12 | 実行されなかったチェックの時刻は「Last tried」と書く |
| §6.3 | Sign-offs に「Revert it」を置いた。理由を書き、本人確認をしてから、コンソールの revert 経路で revert PR を開く。マージはしない |
| §6.4 | D10, D11, D20, D22, D28, D29 は Proposed に戻した。ルールそのものは、オーナーが判断するまで今のまま効いている |

## 開発者への質問への回答

1. **decide-batch で high-risk を受け付けていたのは意図どおりか。** 意図どおりではありませんでした。今は 400 を返します。「読んだ」と記録するのは、diff を開いた記録があるときだけです。
2. **Judge と `promiseTiles.ts` で状態語が違うのは移行の途中か。** そうです。今は同じ関数を使っています。
3. **「Reporters told fixed before live」の audience は何か。** サーバーの答えは your_users でした。Promises は自前の言葉で「this app」と書いていました。今は 1 つの関数で言葉にしています。
4. **窓の起点は何か。** Home の Your users は報告が作られた日で数えます。closed_untold は閉じられた日で数えます。今は数字ごとに起点を書いています。
5. **17 件の high risk のうち、tier 1 は何件か。** 2026-12-15 時点で、未読の高リスク 17 件は tier 1 が 14 件、tier 2 が 2 件、tier 3（チェックの baseline だけ）が 1 件、リスク不明が 0 件でした。大半は文言の修正に見えても、サーバー関数や設定に触れています。
6. **3 時間は 10 分 × 件数か。** はい。今は各行のバケットの下限を足しています。
7. **Signals の Code audit と、Code size の Predicted は同じ監査か。** 別のものです。Signals のほうは Mushi Mushi のコード監査ジョブ、Predicted は CI が数えるコードの数です。名前を分けました。
8. **`/signals` が 404 になるのは意図どおりか。** 意図どおりではありませんでした。今は独立したページです。
9. **「● User report」チップは何から作っていたか。** 報告の source（widget）から作っていました。今は reporter_kind を見て、reporterLabel の言葉で出します。
10. **Triage grading が 10 Dec から採点していないのは、対象がないからか。** そうです。Ready to grade が 0 なのは、新しい診断がないためです。画面ではすでに区別していて、止まっているときは「N wait for the grader」、対象がないときは「No new diagnosed report has come in since」と出ます。

## オーナー本人が決めること（そのまま残したもの）

- N6 の目標を保存すること（Promises の「N6 targets: yours to set」）
- D10, D11, D20, D22, D28, D29 を受け入れるかどうか
- Label blind のラベル付け（週 20 件）
- ADR 0069 の 2026-12-15 の修正を受け入れるかどうか（Proposed）
