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

定期チケットは MySQL 8.4 に保存します。  
他のサービスと共用する MySQL インスタンスでも使えるよう、この Bot 専用のデータベースとユーザーを作成してください。  
Bot はテーブルを作成しません。起動前に `db/migration/` のマイグレーションを Flyway で適用してください。  
テーブルを読めない場合、Bot は起動時にエラーを出力して終了します。  

```sql
CREATE DATABASE IF NOT EXISTS `discord_redmine_bridge` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'discord_redmine_bridge'@'%' IDENTIFIED BY '<パスワード>';
GRANT ALL PRIVILEGES ON `discord_redmine_bridge`.* TO 'discord_redmine_bridge'@'%';
```

```sh
flyway -url="jdbc:mysql://<ホスト>:3306/discord_redmine_bridge?allowPublicKeyRetrieval=true&useSSL=false" \
  -user=discord_redmine_bridge -password=<パスワード> \
  -locations=filesystem:db/migration migrate
```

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
| `TZ` | 定期チケットの作成時刻を解釈するタイムゾーン（例: `Asia/Tokyo`）。省略時は実行環境のタイムゾーン |

### 使い方

`/ticket` コマンドから、プロジェクトの選択・チケット名を入力することでチケットを作成することができます。

[![Discord Redmine Bridge (Usage)](https://img.youtube.com/vi/DFXAxKRgWk4/0.jpg)](https://www.youtube.com/watch?v=DFXAxKRgWk4)

#### 定期チケット

`/recurring-ticket add` を実行するとモーダルが開き、プロジェクト・チケット名・周期・日・時刻を入力して登録できます。  
周期は「毎日」「毎週月曜」〜「毎週日曜」「毎月」から選びます。日は周期が毎月のときだけ入力します。  
入力に誤りがある場合は理由を表示します。「入力し直す」を押すと、入力した内容が入った状態でモーダルを開き直します。  
`/recurring-ticket list` で登録済みの定期チケットを表示し、メニューから選ぶと確認のうえ削除できます。一覧の「追加」からもモーダルを開けます。  
登録と削除は、サーバーのメンバーなら誰でも行えます。  

- 登録できる定期チケットはサーバー全体で 20 件までです。
- モーダルに表示できるプロジェクトは 25 件までです。チケットを作成できるプロジェクトが 25 件を超えると、モーダルを開けません。
- 時刻は 1 時間単位です。作成時刻を過ぎてから 1 分以内にチケットを作成します。
- 毎月の日に 29〜31 を指定した場合、その日がない月は末日に作成します。
- Bot が止まっている間に作成時刻を過ぎた場合、起動後に最新の 1 回分だけ作成します。
- Redmine がチケットの作成を拒否した場合（HTTP 401・403・404・422）、その回は作成しません。
- Redmine に接続できない場合など、作成できたかどうか分からない場合は、1 分ごとに作成し直します。Redmine がチケットを作成したあとに応答だけが届かなかった場合は、同じチケットが 2 件作成されることがあります。
- 作成の結果はログにだけ出力します。Discord には通知しません。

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
テーブル定義のドキュメントは tbls で `tbls/schema/` に生成します。マイグレーションを追加したら、次のコマンドで更新してください。  

```sh
mise run flyway-dev
mise run tbls-doc
```

| コマンド | 内容 |
| --- | --- |
| `mise run db-up` | ローカルの MySQL コンテナを起動 |
| `mise run db-down` | ローカルの MySQL コンテナを停止して削除 |
| `mise run db-down-rm` | ローカルの MySQL コンテナとボリュームを削除 |
| `mise run flyway-dev` | 開発用データベースにマイグレーションを適用 |
| `mise run flyway-test` | テスト用データベースにマイグレーションを適用 |
| `mise run tbls-doc` | 開発用データベースから `tbls/schema/` を生成 |

- [tbls](https://github.com/k1LoW/tbls)
