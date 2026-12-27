---
title: コマンド
---

## 概要

このドキュメントでは、Discord のスラッシュコマンド全体に共通する処理の流れとコマンド一覧について記載する。
コマンドごとの操作と応答は個別のドキュメントに記載する。

## 処理の流れ

Bot は interaction（コマンドの実行、ボタンの押下、モーダルの送信など）を Gateway で受け取る。
`src/index.ts` は `DISCORD_GUILD_ID` 以外のサーバーからの interaction を無視し、残りをコマンドごとの handler に振り分ける。

handler（`src/server/`）は Discord への応答を組み立てる。
usecase（`src/usecase/`）はフォームの状態と入力の検証を担当する。
Redmine との通信は `src/redmine.ts`、DB の読み書きは `src/recurring_issue_repository.ts` が担当する。

```mermaid
flowchart TD
    gateway[Discord Gateway] --> index["src/index.ts<br/>サーバーの確認と振り分け"]
    index --> handler["src/server/<br/>Discord への応答"]
    handler --> usecase["src/usecase/<br/>フォームの状態と入力検証"]
    usecase --> redmine["src/redmine.ts<br/>Redmine REST API"]
    usecase --> repository["src/recurring_issue_repository.ts<br/>MySQL"]
```

## コマンド一覧

| コマンド | 概要 |
| --- | --- |
| `/ticket` | [プロジェクトを選んでチケットを作成する。](ticket.md) |
| `/recurring-ticket` | [モーダルで定期チケットを登録する。](recurring-ticket.md) |
| `/recurring-ticket-list` | [登録済みの定期チケットを表示し、削除する。](recurring-ticket-list.md) |

## 共通事項

コマンドは、起動時に `DISCORD_GUILD_ID` のサーバーにだけ登録する。
登録は一覧の 3 つでサーバーのコマンドを置き換えるため、一覧にないこの Bot のコマンドは削除される。

応答は、コマンドを実行した本人にだけ表示する。
Bot の応答に含まれるメンションは通知しない。

フォームの状態は Bot のメモリ上に保持する。
Bot を再起動すると、開いていたフォームは使えなくなる。
フォームは、開いたユーザーが同じチャンネルで操作した場合にだけ受け付ける。

## 補足

Discord は、モーダルを interaction の最初の応答として 3 秒以内に返すことを求める。
そのため、モーダルを開く前に時間のかかる処理を行う場合は、待ち時間に上限を設けている。
