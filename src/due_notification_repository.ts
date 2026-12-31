import type { Updateable } from "kysely";
import type { DueNotification as DueNotificationTable } from "./db_types.ts";
import type { AuditUser, Database } from "./recurring_issue_repository.ts";

// Only the job writes this table.
const ACTOR: AuditUser = "system";

/** The notification of one day, from its first attempt on. */
export interface DueNotification {
  date: Temporal.PlainDate;
  /** Attempts made for the day. */
  attemptCount: number;
  /** When to try again; null once the day is handled (sent, nothing to send, or given up). */
  nextAttemptAt: Temporal.Instant | null;
  lockVersion: number;
}

export interface DueNotificationAttempt {
  attemptCount: number;
  nextAttemptAt: Temporal.Instant;
}

export interface DueNotificationStore {
  find(date: Temporal.PlainDate): Promise<DueNotification | undefined>;
  /**
   * Records an attempt before it is made: the first one for the day when `current` is undefined, otherwise the one
   * after `current`. Returns the updated notification, or nothing if another process came first.
   */
  claim(
    date: Temporal.PlainDate,
    current: DueNotification | undefined,
    attempt: DueNotificationAttempt,
    now: Temporal.Instant,
  ): Promise<DueNotification | undefined>;
  /** Marks the claimed day as handled, with the message sent for it if there is one. */
  complete(claimed: DueNotification, messageId: string | null, now: Temporal.Instant): Promise<void>;
}

const COLUMNS = ["notification_date", "attempt_count", "next_attempt_at", "lock_version"] as const;

// DATETIME columns hold UTC and are read and written as "YYYY-MM-DD HH:MM:SS" strings, as in recurring_issue.
function toDatabaseDateTime(instant: Temporal.Instant) {
  return instant
    .toZonedDateTimeISO("UTC")
    .toPlainDateTime()
    .toString({ smallestUnit: "second", roundingMode: "floor" })
    .replace("T", " ");
}

function fromDatabaseDateTime(value: string) {
  return Temporal.PlainDateTime.from(value.replace(" ", "T")).toZonedDateTime("UTC").toInstant();
}

function isDuplicateEntry(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ER_DUP_ENTRY";
}

export class MysqlDueNotificationStore implements DueNotificationStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /** Fails unless the migrations created the table with the columns this version reads. */
  async verifySchema() {
    await this.#db.selectFrom("due_notification").select(COLUMNS).limit(0).execute();
  }

  async find(date: Temporal.PlainDate) {
    const row = await this.#db
      .selectFrom("due_notification")
      .select(COLUMNS)
      .where("notification_date", "=", date.toString())
      .where("deleted", "=", 0)
      .executeTakeFirst();
    if (!row) return;
    return {
      date,
      attemptCount: row.attempt_count,
      nextAttemptAt: row.next_attempt_at === null ? null : fromDatabaseDateTime(row.next_attempt_at),
      lockVersion: row.lock_version,
    };
  }

  async claim(
    date: Temporal.PlainDate,
    current: DueNotification | undefined,
    { attemptCount, nextAttemptAt }: DueNotificationAttempt,
    now: Temporal.Instant,
  ) {
    const claimed = { date, attemptCount, nextAttemptAt, lockVersion: (current?.lockVersion ?? -1) + 1 };
    if (!current) {
      const timestamp = toDatabaseDateTime(now);
      try {
        await this.#db
          .insertInto("due_notification")
          .values({
            notification_date: date.toString(),
            attempt_count: attemptCount,
            next_attempt_at: toDatabaseDateTime(nextAttemptAt),
            created_at: timestamp,
            updated_at: timestamp,
            created_user: ACTOR,
            updated_user: ACTOR,
          })
          .execute();
      } catch (error) {
        // Another process claimed the day first.
        if (isDuplicateEntry(error)) return;
        throw error;
      }
      return claimed;
    }
    const changes = { attempt_count: attemptCount, next_attempt_at: toDatabaseDateTime(nextAttemptAt) };
    if (await this.#updateLocked(current, changes, now)) return claimed;
  }

  async complete(claimed: DueNotification, messageId: string | null, now: Temporal.Instant) {
    await this.#updateLocked(
      claimed,
      { next_attempt_at: null, completed_at: toDatabaseDateTime(now), message_id: messageId },
      now,
    );
  }

  async #updateLocked(notification: DueNotification, changes: Updateable<DueNotificationTable>, now: Temporal.Instant) {
    const { numUpdatedRows } = await this.#db
      .updateTable("due_notification")
      .set((eb) => ({
        ...changes,
        updated_at: toDatabaseDateTime(now),
        updated_user: ACTOR,
        lock_version: eb("lock_version", "+", 1),
      }))
      .where("notification_date", "=", notification.date.toString())
      .where("lock_version", "=", notification.lockVersion)
      .where("deleted", "=", 0)
      .where("completed_at", "is", null)
      .executeTakeFirstOrThrow();
    return numUpdatedRows === 1n;
  }
}
