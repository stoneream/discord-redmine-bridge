CREATE TABLE due_notification (
  id SERIAL PRIMARY KEY,
  notification_date DATE NOT NULL COMMENT '通知する日(TZのタイムゾーンの日付)',
  attempt_count BIGINT NOT NULL COMMENT '通知を試した回数',
  next_attempt_at DATETIME NULL COMMENT '次に通知を試す日時(UTC)。処理済みならNULL',
  completed_at DATETIME NULL COMMENT '処理済み(送信済み、対象なし、または打ち切り)にした日時(UTC)。処理中ならNULL',
  message_id VARCHAR(255) NULL COMMENT '送信したDiscordメッセージのID。送信していなければNULL',
  created_at DATETIME NOT NULL COMMENT '作成日時(UTC)',
  updated_at DATETIME NOT NULL COMMENT '更新日時(UTC)',
  deleted_at DATETIME NULL COMMENT '削除日時(UTC)',
  created_user VARCHAR(255) NOT NULL COMMENT '作成者(system)',
  updated_user VARCHAR(255) NOT NULL COMMENT '更新者(system)',
  deleted_user VARCHAR(255) NOT NULL DEFAULT '' COMMENT '削除者',
  deleted BIGINT NOT NULL DEFAULT 0 COMMENT '論理削除フラグ(0=有効、1=無効)',
  lock_version BIGINT NOT NULL DEFAULT 0 COMMENT '楽観ロックバージョン',
  CONSTRAINT uq_due_notification_notification_date UNIQUE (notification_date),
  CONSTRAINT chk_due_notification_state CHECK (
    (completed_at IS NULL AND next_attempt_at IS NOT NULL)
    OR (completed_at IS NOT NULL AND next_attempt_at IS NULL)
  )
) COMMENT='期日が近いチケットの通知。1日に1行'
ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
