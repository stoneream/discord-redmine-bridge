# Discord Redmine Bridge

Discord から Redmine のチケットを作成できる Bot です。  
決まった周期でチケットを作成する定期チケットも登録できます。

## セットアップ

### Discord アプリケーションの作成

Discord Developer Portal でアプリを作成し、Bot トークンを取得します。  
Installation の Guild Install で `bot` と `applications.commands` を選び、Bot を対象のサーバーにインストールします。  
インタラクションは Gateway で受け取るため、Interactions Endpoint URL は空欄にしてください。  

- [Discord Developer Portal](https://discord.com/developers/applications)
- [Building your first Discord Bot - Documentation - Discord](https://docs.discord.com/developers/quick-start/getting-started)

インストールURL例 : `https://discord.com/oauth2/authorize?client_id=0123456789&scope=bot+applications.commands&permissions=0&integration_type=0`

### Redmine の設定

Redmine の管理画面で REST API を有効にします。  
対象プロジェクトでチケットの追加権限を持つ連携用アカウントを用意し、アカウントの API キーを取得します。  
作成者は Redmine 上で連携用アカウントになります。  

- [Rest api - Redmine](https://www.redmine.org/projects/redmine/wiki/Rest_api)

### データベースの設定

定期チケットは MySQL に保存します。  
Bot はテーブルを作成しません。起動前に `db/migration/` のマイグレーションを Flyway で適用してください。  
テーブルを読めない場合、Bot は起動時にエラーを出力して終了します。  

- [Flyway](https://documentation.red-gate.com/fd)

### 環境変数

| 環境変数 | 値 |
| --- | --- |
| `DISCORD_TOKEN` | Discord Bot のトークン |
| `DISCORD_GUILD_ID` | Bot をインストールした Discord サーバーの ID |
| `REDMINE_URL` | Redmine の URL |
| `REDMINE_API_KEY` | Redmine の連携用アカウントの API キー |
| `DB_HOST` | MySQL のホスト名 |
| `DB_PORT` | MySQL のポート番号（省略時は `3306`） |
| `DB_NAME` | データベース名 |
| `DB_USER` | データベースのユーザー名 |
| `DB_PASSWORD` | データベースのパスワード |
| `TZ` | 定期チケットの作成時刻と、期日が近いチケットの通知の時刻を解釈するタイムゾーン（例: `Asia/Tokyo`）。省略時は実行環境のタイムゾーン |
| `DISCORD_DUE_NOTIFICATION_CHANNEL_ID` | 期日が近いチケットを通知するチャンネルの ID（任意）。省略時は通知しません |
| `DUE_NOTIFICATION_HOUR` | 期日が近いチケットを通知する時刻の時（0〜23、任意）。省略時は `9` |
| `DUE_NOTIFICATION_DAYS` | 何日後までが期日のチケットを通知するか（0〜30、任意）。省略時は `3` |

## 使い方

### チケットの作成

`/ticket` を実行すると、Redmine のプロジェクトがボタンで表示されます。  
プロジェクトを選んでチケット名を入力すると、チケットを作成し、チケット番号と URL を表示します。  
作成後に表示される「続けて作成」を押すと、同じプロジェクトのチケットを続けて作成できます。  

表示されるプロジェクトの条件、入力の制限、作成に失敗した場合の表示は、次のドキュメントを参照してください。

- [/ticket](docs/command/ticket.md)

### 定期チケット

`/recurring-ticket` を実行するとモーダルが開き、プロジェクト・チケット名・周期・日・時刻を入力して登録できます。  
`/recurring-ticket-list` で登録済みの定期チケットを表示し、削除できます。  
登録した定期チケットは、作成時刻を過ぎてから約 1 分以内に Redmine へ起票されます。  

入力の制限、停止中に作成時刻を過ぎた場合や Redmine に接続できない場合の扱いは、次のドキュメントを参照してください。

- [/recurring-ticket](docs/command/recurring-ticket.md)
- [/recurring-ticket-list](docs/command/recurring-ticket-list.md)
- [定期チケットの作成](docs/job/recurring-issue.md)

### 期日が近いチケットの通知

`DISCORD_DUE_NOTIFICATION_CHANNEL_ID` を設定すると、毎日 `DUE_NOTIFICATION_HOUR` の時刻にそのチャンネルへ通知します。  
通知には、期日を過ぎたチケットと、期日が今日から `DUE_NOTIFICATION_DAYS` 日後（既定は 3 日後）までのチケットをまとめて載せます。  
対象は、Redmine の連携用アカウントで見える未完了のチケットです。  
通知先のチャンネルでは、Bot に「チャンネルを見る」と「メッセージを送信」の権限を付けてください。  

- [期日が近いチケットの通知](docs/job/due-notification.md)

## ドキュメント

`docs` 以下の各ディレクトリの責務は次の通りです。

| ディレクトリ | 責務 |
| --- | --- |
| `blog` | 現況の仕様および開発における意思決定を置く。 |
| `discussion` | 新規機能開発や改修に関する方針、検討中の論点、意思決定前の議論を置く。 |
| `command` | Discord のスラッシュコマンドの操作と応答を置く。 |
| `job` | Bot のプロセス内で定期的に実行される処理を置く。 |

テーブル定義は tbls で `tbls/schema/` に生成しています。

## 開発

### Required

- [mise](https://mise.jdx.dev)
- [Docker](https://docs.docker.com/get-started/get-docker/)（Docker Compose を含む）

### セットアップおよびコマンド

```sh
# setup
mise trust
mise install
cp mise.dev.local.sample.toml mise.dev.local.toml
mise run flyway-dev
mise run flyway-test

# commands
mise run dev
mise run format
mise run lint
mise run test
```

`mise run flyway-dev` と `mise run flyway-test` は、Docker でローカルの MySQL を起動し、開発用とテスト用のデータベースにマイグレーションを適用します。  
`mise run test` はテスト用のデータベースを使います。`DB_HOST` を設定せずに `pnpm test` を実行した場合、データベースを使うテストは省略されます。  

### データベース

スキーマは `db/migration/` に Flyway のマイグレーションとして追加します。適用済みのファイルは変更せず、新しいバージョンのファイルを追加してください。  
テーブル定義のドキュメントは tbls で `tbls/schema/` に、クエリで使う型は kysely-codegen で `src/db_types.ts` に生成します。マイグレーションを追加したら、次のコマンドで両方を更新してください。  
CI は `src/db_types.ts` がテーブル定義と一致しているかを確認します。  

```sh
mise run flyway-dev
mise run tbls-doc
mise run db-codegen
```

| コマンド | 内容 |
| --- | --- |
| `mise run db-up` | ローカルの MySQL コンテナを起動 |
| `mise run db-down` | ローカルの MySQL コンテナを停止して削除 |
| `mise run db-down-rm` | ローカルの MySQL コンテナとボリュームを削除 |
| `mise run flyway-dev` | 開発用データベースにマイグレーションを適用 |
| `mise run flyway-test` | テスト用データベースにマイグレーションを適用 |
| `mise run tbls-doc` | 開発用データベースから `tbls/schema/` を生成 |
| `mise run db-codegen` | 開発用データベースから `src/db_types.ts` を生成 |
| `mise run db-codegen-verify` | `src/db_types.ts` が開発用データベースと一致するか確認 |

- [tbls](https://github.com/k1LoW/tbls)

### ドキュメントのチェック

Markdown の文章は textlint で、リンク切れは lychee でチェックします。  
`docs/` は常体、`README.md` は敬体で書き、それぞれの文体でチェックします。  

```sh
mise run doc-install
mise run doc-lint
mise run doc-link-check
```

| コマンド | 内容 |
| --- | --- |
| `mise run doc-install` | textlint の依存をインストール |
| `mise run doc-lint` | Markdown を textlint でチェック |
| `mise run doc-lint-fix` | textlint の指摘のうち自動で直せるものを修正 |
| `mise run doc-link-check` | Markdown のリンク切れを lychee でチェック |
