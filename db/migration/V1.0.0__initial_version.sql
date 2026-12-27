CREATE TABLE recurring_issue (
  id SERIAL PRIMARY KEY,
  redmine_project_id BIGINT UNSIGNED NOT NULL COMMENT 'RedmineプロジェクトID',
  redmine_project_name VARCHAR(255) NOT NULL COMMENT '登録時点のRedmineプロジェクト名',
  subject VARCHAR(255) NOT NULL COMMENT 'チケット名',
  frequency VARCHAR(255) NOT NULL COMMENT '作成周期(DAILY, WEEKLY, MONTHLY)',
  day_of_week BIGINT NULL COMMENT '作成曜日(1=月曜〜7=日曜。WEEKLYのときだけ設定)',
  day_of_month BIGINT NULL COMMENT '作成日(1〜31。MONTHLYのときだけ設定。月の日数を超える場合は月末日に作成)',
  hour_of_day BIGINT NOT NULL COMMENT '作成時刻の時(0〜23)',
  time_zone VARCHAR(255) NOT NULL COMMENT '作成日時を解釈するタイムゾーン(IANA名)',
  last_scheduled_at DATETIME NOT NULL COMMENT '処理済みの最新の作成予定日時(UTC)。登録時は登録日時',
  last_issue_id BIGINT UNSIGNED NULL COMMENT '最後に作成したRedmineチケットID',
  created_at DATETIME NOT NULL COMMENT '作成日時(UTC)',
  updated_at DATETIME NOT NULL COMMENT '更新日時(UTC)',
  deleted_at DATETIME NULL COMMENT '削除日時(UTC)',
  created_user VARCHAR(255) NOT NULL COMMENT '作成者(discord:<DiscordユーザーID>)',
  updated_user VARCHAR(255) NOT NULL COMMENT '更新者(discord:<DiscordユーザーID>, system)',
  deleted_user VARCHAR(255) NOT NULL DEFAULT '' COMMENT '削除者(discord:<DiscordユーザーID>)',
  deleted BIGINT NOT NULL DEFAULT 0 COMMENT '論理削除フラグ(0=有効、1=無効)',
  lock_version BIGINT NOT NULL DEFAULT 0 COMMENT '楽観ロックバージョン',
  CONSTRAINT chk_recurring_issue_frequency CHECK (
    (frequency = 'DAILY' AND day_of_week IS NULL AND day_of_month IS NULL)
    OR (frequency = 'WEEKLY' AND day_of_week BETWEEN 1 AND 7 AND day_of_month IS NULL)
    OR (frequency = 'MONTHLY' AND day_of_week IS NULL AND day_of_month BETWEEN 1 AND 31)
  ),
  CONSTRAINT chk_recurring_issue_hour_of_day CHECK (hour_of_day BETWEEN 0 AND 23)
) COMMENT='定期チケット'
ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
