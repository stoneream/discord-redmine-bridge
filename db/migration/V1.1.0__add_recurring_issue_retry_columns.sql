ALTER TABLE recurring_issue
  MODIFY COLUMN last_scheduled_at DATETIME NOT NULL COMMENT '最新の作成予定日時(UTC)。登録時は登録日時。attempt_countが0なら処理済み',
  ADD COLUMN attempt_count BIGINT NOT NULL DEFAULT 0 COMMENT 'last_scheduled_atの作成を試した回数。0は処理済み(作成済み、拒否、または打ち切り)' AFTER last_issue_id,
  ADD COLUMN next_attempt_at DATETIME NULL COMMENT '次に作成を試す日時(UTC)。attempt_countが0ならNULL' AFTER attempt_count,
  ADD CONSTRAINT chk_recurring_issue_attempt CHECK (
    (attempt_count = 0 AND next_attempt_at IS NULL) OR (attempt_count > 0 AND next_attempt_at IS NOT NULL)
  );
