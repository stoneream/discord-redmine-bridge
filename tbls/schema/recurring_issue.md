# recurring_issue

## Description

定期チケット

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE TABLE `recurring_issue` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `redmine_project_id` bigint unsigned NOT NULL COMMENT 'RedmineプロジェクトID',
  `redmine_project_name` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '登録時点のRedmineプロジェクト名',
  `subject` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'チケット名',
  `frequency` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '作成周期(DAILY, WEEKLY, MONTHLY)',
  `day_of_week` bigint DEFAULT NULL COMMENT '作成曜日(1=月曜〜7=日曜。WEEKLYのときだけ設定)',
  `day_of_month` bigint DEFAULT NULL COMMENT '作成日(1〜31。MONTHLYのときだけ設定。月の日数を超える場合は月末日に作成)',
  `hour_of_day` bigint NOT NULL COMMENT '作成時刻の時(0〜23)',
  `time_zone` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '作成日時を解釈するタイムゾーン(IANA名)',
  `last_scheduled_at` datetime NOT NULL COMMENT '最新の作成予定日時(UTC)。登録時は登録日時。attempt_countが0なら処理済み',
  `last_issue_id` bigint unsigned DEFAULT NULL COMMENT '最後に作成したRedmineチケットID',
  `attempt_count` bigint NOT NULL DEFAULT '0' COMMENT 'last_scheduled_atの作成を試した回数。0は処理済み(作成済み、拒否、または打ち切り)',
  `next_attempt_at` datetime DEFAULT NULL COMMENT '次に作成を試す日時(UTC)。attempt_countが0ならNULL',
  `created_at` datetime NOT NULL COMMENT '作成日時(UTC)',
  `updated_at` datetime NOT NULL COMMENT '更新日時(UTC)',
  `deleted_at` datetime DEFAULT NULL COMMENT '削除日時(UTC)',
  `created_user` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '作成者(discord:<DiscordユーザーID>)',
  `updated_user` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '更新者(discord:<DiscordユーザーID>, system)',
  `deleted_user` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '' COMMENT '削除者(discord:<DiscordユーザーID>)',
  `deleted` bigint NOT NULL DEFAULT '0' COMMENT '論理削除フラグ(0=有効、1=無効)',
  `lock_version` bigint NOT NULL DEFAULT '0' COMMENT '楽観ロックバージョン',
  PRIMARY KEY (`id`),
  UNIQUE KEY `id` (`id`),
  CONSTRAINT `chk_recurring_issue_attempt` CHECK ((((`attempt_count` = 0) and (`next_attempt_at` is null)) or ((`attempt_count` > 0) and (`next_attempt_at` is not null)))),
  CONSTRAINT `chk_recurring_issue_frequency` CHECK ((((`frequency` = _utf8mb4'DAILY') and (`day_of_week` is null) and (`day_of_month` is null)) or ((`frequency` = _utf8mb4'WEEKLY') and (`day_of_week` between 1 and 7) and (`day_of_month` is null)) or ((`frequency` = _utf8mb4'MONTHLY') and (`day_of_week` is null) and (`day_of_month` between 1 and 31)))),
  CONSTRAINT `chk_recurring_issue_hour_of_day` CHECK ((`hour_of_day` between 0 and 23))
) ENGINE=InnoDB AUTO_INCREMENT=[Redacted by tbls] DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='定期チケット'
```

</details>

## Columns

| Name | Type | Default | Nullable | Extra Definition | Children | Parents | Comment |
| ---- | ---- | ------- | -------- | ---------------- | -------- | ------- | ------- |
| id | bigint unsigned |  | false | auto_increment |  |  |  |
| redmine_project_id | bigint unsigned |  | false |  |  |  | RedmineプロジェクトID |
| redmine_project_name | varchar(255) |  | false |  |  |  | 登録時点のRedmineプロジェクト名 |
| subject | varchar(255) |  | false |  |  |  | チケット名 |
| frequency | varchar(255) |  | false |  |  |  | 作成周期(DAILY, WEEKLY, MONTHLY) |
| day_of_week | bigint |  | true |  |  |  | 作成曜日(1=月曜〜7=日曜。WEEKLYのときだけ設定) |
| day_of_month | bigint |  | true |  |  |  | 作成日(1〜31。MONTHLYのときだけ設定。月の日数を超える場合は月末日に作成) |
| hour_of_day | bigint |  | false |  |  |  | 作成時刻の時(0〜23) |
| time_zone | varchar(255) |  | false |  |  |  | 作成日時を解釈するタイムゾーン(IANA名) |
| last_scheduled_at | datetime |  | false |  |  |  | 最新の作成予定日時(UTC)。登録時は登録日時。attempt_countが0なら処理済み |
| last_issue_id | bigint unsigned |  | true |  |  |  | 最後に作成したRedmineチケットID |
| attempt_count | bigint | 0 | false |  |  |  | last_scheduled_atの作成を試した回数。0は処理済み(作成済み、拒否、または打ち切り) |
| next_attempt_at | datetime |  | true |  |  |  | 次に作成を試す日時(UTC)。attempt_countが0ならNULL |
| created_at | datetime |  | false |  |  |  | 作成日時(UTC) |
| updated_at | datetime |  | false |  |  |  | 更新日時(UTC) |
| deleted_at | datetime |  | true |  |  |  | 削除日時(UTC) |
| created_user | varchar(255) |  | false |  |  |  | 作成者(discord:\<DiscordユーザーID\>) |
| updated_user | varchar(255) |  | false |  |  |  | 更新者(discord:\<DiscordユーザーID\>, system) |
| deleted_user | varchar(255) |  | false |  |  |  | 削除者(discord:\<DiscordユーザーID\>) |
| deleted | bigint | 0 | false |  |  |  | 論理削除フラグ(0=有効、1=無効) |
| lock_version | bigint | 0 | false |  |  |  | 楽観ロックバージョン |

## Constraints

| Name | Type | Definition |
| ---- | ---- | ---------- |
| id | UNIQUE | UNIQUE KEY id (id) |
| PRIMARY | PRIMARY KEY | PRIMARY KEY (id) |
| chk_recurring_issue_attempt | CHECK | CHECK ((((`attempt_count` = 0) and (`next_attempt_at` is null)) or ((`attempt_count` > 0) and (`next_attempt_at` is not null)))) |
| chk_recurring_issue_frequency | CHECK | CHECK ((((`frequency` = _utf8mb4\'DAILY\') and (`day_of_week` is null) and (`day_of_month` is null)) or ((`frequency` = _utf8mb4\'WEEKLY\') and (`day_of_week` between 1 and 7) and (`day_of_month` is null)) or ((`frequency` = _utf8mb4\'MONTHLY\') and (`day_of_week` is null) and (`day_of_month` between 1 and 31)))) |
| chk_recurring_issue_hour_of_day | CHECK | CHECK ((`hour_of_day` between 0 and 23)) |

## Indexes

| Name | Definition |
| ---- | ---------- |
| PRIMARY | PRIMARY KEY (id) USING BTREE |
| id | UNIQUE KEY id (id) USING BTREE |

## Relations

```mermaid
erDiagram


"recurring_issue" {
  bigint_unsigned id PK ""
  bigint_unsigned redmine_project_id "RedmineプロジェクトID"
  varchar_255_ redmine_project_name "登録時点のRedmineプロジェクト名"
  varchar_255_ subject "チケット名"
  varchar_255_ frequency "作成周期(DAILY, WEEKLY, MONTHLY)"
  bigint day_of_week "作成曜日(1=月曜〜7=日曜。WEEKLYのときだけ設定)"
  bigint day_of_month "作成日(1〜31。MONTHLYのときだけ設定。月の日数を超える場合は月末日に作成)"
  bigint hour_of_day "作成時刻の時(0〜23)"
  varchar_255_ time_zone "作成日時を解釈するタイムゾーン(IANA名)"
  datetime last_scheduled_at "最新の作成予定日時(UTC)。登録時は登録日時。attempt_countが0なら処理済み"
  bigint_unsigned last_issue_id "最後に作成したRedmineチケットID"
  bigint attempt_count "last_scheduled_atの作成を試した回数。0は処理済み(作成済み、拒否、または打ち切り)"
  datetime next_attempt_at "次に作成を試す日時(UTC)。attempt_countが0ならNULL"
  datetime created_at "作成日時(UTC)"
  datetime updated_at "更新日時(UTC)"
  datetime deleted_at "削除日時(UTC)"
  varchar_255_ created_user "作成者(discord:<DiscordユーザーID>)"
  varchar_255_ updated_user "更新者(discord:<DiscordユーザーID>, system)"
  varchar_255_ deleted_user "削除者(discord:<DiscordユーザーID>)"
  bigint deleted "論理削除フラグ(0=有効、1=無効)"
  bigint lock_version "楽観ロックバージョン"
}
```

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
