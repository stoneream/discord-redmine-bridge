import { Kysely, MysqlDialect, type Selectable, type Updateable } from "kysely";
import { createPool } from "mysql2";
import type { DatabaseConfig } from "./config.ts";
import type { DB, RecurringIssue as RecurringIssueTable } from "./db_types.ts";
import { isValidRecurrence, type Recurrence } from "./recurrence.ts";

const CONNECTION_LIMIT = 4;
const CONNECT_TIMEOUT_MS = 10_000;

export interface RecurringIssue {
  id: number;
  projectId: string;
  projectName: string;
  subject: string;
  recurrence: Recurrence;
  /** The latest creation time claimed; the registration time until the first one passes. */
  lastScheduledAt: Temporal.Instant;
  lastIssueId: number | null;
  /** Attempts made for `lastScheduledAt`; 0 once it is handled (created, rejected or given up). */
  attemptCount: number;
  /** When to try `lastScheduledAt` again; null once it is handled. */
  nextAttemptAt: Temporal.Instant | null;
  lockVersion: number;
}

export interface Attempt {
  scheduledAt: Temporal.Instant;
  attemptCount: number;
  nextAttemptAt: Temporal.Instant;
}

export interface NewRecurringIssue {
  projectId: string;
  projectName: string;
  subject: string;
  recurrence: Recurrence;
}

export type AuditUser = `discord:${string}` | "system";

export interface RecurringIssueStore {
  listActive(): Promise<RecurringIssue[]>;
  countActive(): Promise<number>;
  insert(input: NewRecurringIssue, actor: AuditUser, now: Temporal.Instant): Promise<number>;
  softDelete(id: number, actor: AuditUser, now: Temporal.Instant): Promise<boolean>;
  /**
   * Records an attempt before it is made, so that a crash during it leaves the creation time to be tried again.
   * Returns the updated row, or nothing if another update came first.
   */
  claim(issue: RecurringIssue, attempt: Attempt, now: Temporal.Instant): Promise<RecurringIssue | undefined>;
  /** Marks the claimed creation time as handled, with the ticket created for it if there is one. */
  complete(claimed: RecurringIssue, issueId: number | null, now: Temporal.Instant): Promise<void>;
}

export class RecurringIssueDataError extends Error {}

export type Database = Kysely<DB>;

const COLUMNS = [
  "id",
  "redmine_project_id",
  "redmine_project_name",
  "subject",
  "frequency",
  "day_of_week",
  "day_of_month",
  "hour_of_day",
  "time_zone",
  "last_scheduled_at",
  "last_issue_id",
  "attempt_count",
  "next_attempt_at",
  "lock_version",
] as const;

type Row = Pick<Selectable<RecurringIssueTable>, (typeof COLUMNS)[number]>;

// DATETIME columns hold UTC and are read and written as "YYYY-MM-DD HH:MM:SS" strings, independent of time zones.
function toDatabaseDateTime(instant: Temporal.Instant) {
  return instant
    .toZonedDateTimeISO("UTC")
    .toPlainDateTime()
    .toString({ smallestUnit: "second", roundingMode: "floor" })
    .replace("T", " ");
}

function fromDatabaseDateTime(value: string) {
  try {
    return Temporal.PlainDateTime.from(value.replace(" ", "T")).toZonedDateTime("UTC").toInstant();
  } catch {
    throw new RecurringIssueDataError("日時の値が不正です。");
  }
}

// The table's CHECK constraints keep the frequency and day and hour ranges consistent; the time zone name is
// the one value that only the application can validate.
function toRecurrence({ frequency, day_of_week, day_of_month, hour_of_day: hourOfDay, time_zone: timeZone }: Row) {
  let recurrence: Recurrence | undefined;
  if (frequency === "DAILY") recurrence = { frequency, hourOfDay, timeZone };
  else if (frequency === "WEEKLY" && day_of_week !== null) {
    recurrence = { frequency, dayOfWeek: day_of_week, hourOfDay, timeZone };
  } else if (frequency === "MONTHLY" && day_of_month !== null) {
    recurrence = { frequency, dayOfMonth: day_of_month, hourOfDay, timeZone };
  }
  if (!recurrence || !isValidRecurrence(recurrence)) {
    throw new RecurringIssueDataError("周期の値が不正です。");
  }
  return recurrence;
}

function toRecurringIssue(row: Row): RecurringIssue {
  return {
    id: row.id,
    projectId: String(row.redmine_project_id),
    projectName: row.redmine_project_name,
    subject: row.subject,
    recurrence: toRecurrence(row),
    lastScheduledAt: fromDatabaseDateTime(row.last_scheduled_at),
    lastIssueId: row.last_issue_id,
    attemptCount: row.attempt_count,
    nextAttemptAt: row.next_attempt_at === null ? null : fromDatabaseDateTime(row.next_attempt_at),
    lockVersion: row.lock_version,
  };
}

export function createDatabase(config: DatabaseConfig): Database {
  const pool = createPool({
    ...config,
    charset: "utf8mb4",
    connectionLimit: CONNECTION_LIMIT,
    connectTimeout: CONNECT_TIMEOUT_MS,
    dateStrings: true,
    supportBigNumbers: true,
    enableKeepAlive: true,
    // MySQL 8.4 authenticates with caching_sha2_password, which needs the server's RSA public key for the first
    // connection after the server starts. As with the Flyway settings (allowPublicKeyRetrieval=true&useSSL=false),
    // the key is fetched over the private Docker network instead of requiring TLS.
    allowPublicKeyRetrieval: true,
  });
  return new Kysely<DB>({ dialect: new MysqlDialect({ pool }) });
}

export class MysqlRecurringIssueStore implements RecurringIssueStore {
  readonly #db: Database;
  readonly #reportInvalidRow: (id: number, error: RecurringIssueDataError) => void;

  /** `reportInvalidRow` hears of rows that cannot be read; they are left out, so that the others still run. */
  constructor(db: Database, reportInvalidRow: (id: number, error: RecurringIssueDataError) => void) {
    this.#db = db;
    this.#reportInvalidRow = reportInvalidRow;
  }

  /** Fails unless the migrations created the table with the columns this version reads. */
  async verifySchema() {
    await this.#db.selectFrom("recurring_issue").select(COLUMNS).limit(0).execute();
  }

  async listActive() {
    const rows = await this.#db
      .selectFrom("recurring_issue")
      .select(COLUMNS)
      .where("deleted", "=", 0)
      .orderBy("id")
      .execute();
    return rows.flatMap((row) => {
      try {
        return [toRecurringIssue(row)];
      } catch (error) {
        if (!(error instanceof RecurringIssueDataError)) throw error;
        this.#reportInvalidRow(row.id, error);
        return [];
      }
    });
  }

  async countActive() {
    const { count } = await this.#db
      .selectFrom("recurring_issue")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("deleted", "=", 0)
      .executeTakeFirstOrThrow();
    return Number(count);
  }

  async insert(
    { projectId, projectName, subject, recurrence }: NewRecurringIssue,
    actor: AuditUser,
    now: Temporal.Instant,
  ) {
    const timestamp = toDatabaseDateTime(now);
    const { insertId } = await this.#db
      .insertInto("recurring_issue")
      .values({
        redmine_project_id: Number(projectId),
        redmine_project_name: projectName,
        subject,
        frequency: recurrence.frequency,
        day_of_week: recurrence.frequency === "WEEKLY" ? recurrence.dayOfWeek : null,
        day_of_month: recurrence.frequency === "MONTHLY" ? recurrence.dayOfMonth : null,
        hour_of_day: recurrence.hourOfDay,
        time_zone: recurrence.timeZone,
        last_scheduled_at: timestamp,
        created_at: timestamp,
        updated_at: timestamp,
        created_user: actor,
        updated_user: actor,
      })
      .executeTakeFirstOrThrow();
    if (insertId === undefined) throw new RecurringIssueDataError("登録した定期チケットの ID を取得できませんでした。");
    return Number(insertId);
  }

  async softDelete(id: number, actor: AuditUser, now: Temporal.Instant) {
    const timestamp = toDatabaseDateTime(now);
    const { numUpdatedRows } = await this.#db
      .updateTable("recurring_issue")
      .set((eb) => ({
        deleted: 1,
        deleted_at: timestamp,
        deleted_user: actor,
        updated_at: timestamp,
        updated_user: actor,
        lock_version: eb("lock_version", "+", 1),
      }))
      .where("id", "=", id)
      .where("deleted", "=", 0)
      .executeTakeFirstOrThrow();
    return numUpdatedRows === 1n;
  }

  async claim(issue: RecurringIssue, { scheduledAt, attemptCount, nextAttemptAt }: Attempt, now: Temporal.Instant) {
    const changes = {
      last_scheduled_at: toDatabaseDateTime(scheduledAt),
      attempt_count: attemptCount,
      next_attempt_at: toDatabaseDateTime(nextAttemptAt),
    };
    if (await this.#updateLocked(issue, changes, now)) {
      return {
        ...issue,
        lastScheduledAt: scheduledAt,
        attemptCount,
        nextAttemptAt,
        lockVersion: issue.lockVersion + 1,
      };
    }
  }

  async complete(claimed: RecurringIssue, issueId: number | null, now: Temporal.Instant) {
    const changes: Updateable<RecurringIssueTable> = { attempt_count: 0, next_attempt_at: null };
    if (issueId !== null) changes.last_issue_id = issueId;
    await this.#updateLocked(claimed, changes, now);
  }

  async #updateLocked(issue: RecurringIssue, changes: Updateable<RecurringIssueTable>, now: Temporal.Instant) {
    const { numUpdatedRows } = await this.#db
      .updateTable("recurring_issue")
      .set((eb) => ({
        ...changes,
        updated_at: toDatabaseDateTime(now),
        updated_user: "system",
        lock_version: eb("lock_version", "+", 1),
      }))
      .where("id", "=", issue.id)
      .where("lock_version", "=", issue.lockVersion)
      .where("deleted", "=", 0)
      .executeTakeFirstOrThrow();
    return numUpdatedRows === 1n;
  }
}
