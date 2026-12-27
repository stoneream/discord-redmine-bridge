import mysql, { type Pool, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import type { DatabaseConfig } from "./config.ts";
import { isFrequency, isValidRecurrence, type Recurrence } from "./recurrence.ts";

const CONNECTION_LIMIT = 4;
const CONNECT_TIMEOUT_MS = 10_000;

export interface RecurringIssue {
  id: number;
  projectId: string;
  projectName: string;
  subject: string;
  recurrence: Recurrence;
  /** The latest creation time already handled; the registration time until the first one passes. */
  lastScheduledAt: Temporal.Instant;
  lastIssueId: number | null;
  lockVersion: number;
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
  /** Marks `scheduledAt` as handled; returns the updated row, or nothing if another update came first. */
  claim(
    issue: RecurringIssue,
    scheduledAt: Temporal.Instant,
    now: Temporal.Instant,
  ): Promise<RecurringIssue | undefined>;
  /** Undoes a claim so that the creation time is tried again. */
  release(claimed: RecurringIssue, previousScheduledAt: Temporal.Instant, now: Temporal.Instant): Promise<void>;
  recordIssue(claimed: RecurringIssue, issueId: number, now: Temporal.Instant): Promise<void>;
}

export class RecurringIssueDataError extends Error {}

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
  "lock_version",
].join(", ");

// DATETIME columns hold UTC and are read and written as "YYYY-MM-DD HH:MM:SS" strings, independent of time zones.
function toDatabaseDateTime(instant: Temporal.Instant) {
  return instant
    .toZonedDateTimeISO("UTC")
    .toPlainDateTime()
    .toString({ smallestUnit: "second", roundingMode: "floor" })
    .replace("T", " ");
}

function fromDatabaseDateTime(value: unknown) {
  try {
    if (typeof value === "string") {
      return Temporal.PlainDateTime.from(value.replace(" ", "T")).toZonedDateTime("UTC").toInstant();
    }
  } catch {
    // Reported below.
  }
  throw new RecurringIssueDataError("日時の値が不正です。");
}

function toId(value: unknown) {
  const id = typeof value === "string" ? Number(value) : value;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
    throw new RecurringIssueDataError("ID の値が不正です。");
  }
  return id;
}

function toRecurrence(row: RowDataPacket): Recurrence {
  const { frequency, day_of_week: dayOfWeek, day_of_month: dayOfMonth, hour_of_day: hourOfDay } = row;
  const timeZone = row.time_zone;
  if (!isFrequency(frequency) || typeof timeZone !== "string") {
    throw new RecurringIssueDataError("周期の値が不正です。");
  }
  let recurrence: Recurrence;
  if (frequency === "WEEKLY") recurrence = { frequency, dayOfWeek, hourOfDay, timeZone };
  else if (frequency === "MONTHLY") recurrence = { frequency, dayOfMonth, hourOfDay, timeZone };
  else recurrence = { frequency, hourOfDay, timeZone };
  if (!isValidRecurrence(recurrence)) throw new RecurringIssueDataError("周期の値が不正です。");
  return recurrence;
}

function toRecurringIssue(row: RowDataPacket): RecurringIssue {
  const { redmine_project_name: projectName, subject, lock_version: lockVersion } = row;
  if (typeof projectName !== "string" || typeof subject !== "string" || !Number.isSafeInteger(lockVersion)) {
    throw new RecurringIssueDataError("定期チケットの値が不正です。");
  }
  return {
    id: toId(row.id),
    projectId: String(toId(row.redmine_project_id)),
    projectName,
    subject,
    recurrence: toRecurrence(row),
    lastScheduledAt: fromDatabaseDateTime(row.last_scheduled_at),
    lastIssueId: row.last_issue_id === null ? null : toId(row.last_issue_id),
    lockVersion,
  };
}

export function createDatabasePool(config: DatabaseConfig) {
  return mysql.createPool({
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
}

export class MysqlRecurringIssueStore implements RecurringIssueStore {
  readonly #pool: Pool;
  readonly #reportInvalidRow: (id: unknown, error: RecurringIssueDataError) => void;

  /** `reportInvalidRow` hears of rows that cannot be read; they are left out, so that the others still run. */
  constructor(pool: Pool, reportInvalidRow: (id: unknown, error: RecurringIssueDataError) => void) {
    this.#pool = pool;
    this.#reportInvalidRow = reportInvalidRow;
  }

  /** Fails unless the migrations created the table with the columns this version reads. */
  async verifySchema() {
    await this.#pool.query(`SELECT ${COLUMNS} FROM recurring_issue LIMIT 0`);
  }

  async listActive() {
    const [rows] = await this.#pool.execute<RowDataPacket[]>(
      `SELECT ${COLUMNS} FROM recurring_issue WHERE deleted = 0 ORDER BY id`,
    );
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
    const [rows] = await this.#pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS count FROM recurring_issue WHERE deleted = 0",
    );
    return Number(rows[0]?.count);
  }

  async insert(
    { projectId, projectName, subject, recurrence }: NewRecurringIssue,
    actor: AuditUser,
    now: Temporal.Instant,
  ) {
    const timestamp = toDatabaseDateTime(now);
    const [result] = await this.#pool.execute<ResultSetHeader>(
      `INSERT INTO recurring_issue (
         redmine_project_id, redmine_project_name, subject, frequency, day_of_week, day_of_month, hour_of_day,
         time_zone, last_scheduled_at, created_at, updated_at, created_user, updated_user
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        Number(projectId),
        projectName,
        subject,
        recurrence.frequency,
        recurrence.frequency === "WEEKLY" ? recurrence.dayOfWeek : null,
        recurrence.frequency === "MONTHLY" ? recurrence.dayOfMonth : null,
        recurrence.hourOfDay,
        recurrence.timeZone,
        timestamp,
        timestamp,
        timestamp,
        actor,
        actor,
      ],
    );
    return toId(result.insertId);
  }

  async softDelete(id: number, actor: AuditUser, now: Temporal.Instant) {
    const timestamp = toDatabaseDateTime(now);
    const [result] = await this.#pool.execute<ResultSetHeader>(
      `UPDATE recurring_issue
       SET deleted = 1, deleted_at = ?, deleted_user = ?, updated_at = ?, updated_user = ?, lock_version = lock_version + 1
       WHERE id = ? AND deleted = 0`,
      [timestamp, actor, timestamp, actor, id],
    );
    return result.affectedRows === 1;
  }

  async claim(issue: RecurringIssue, scheduledAt: Temporal.Instant, now: Temporal.Instant) {
    const updated = await this.#updateLocked(issue, "last_scheduled_at = ?", [toDatabaseDateTime(scheduledAt)], now);
    if (updated) return { ...issue, lastScheduledAt: scheduledAt, lockVersion: issue.lockVersion + 1 };
  }

  async release(claimed: RecurringIssue, previousScheduledAt: Temporal.Instant, now: Temporal.Instant) {
    await this.#updateLocked(claimed, "last_scheduled_at = ?", [toDatabaseDateTime(previousScheduledAt)], now);
  }

  async recordIssue(claimed: RecurringIssue, issueId: number, now: Temporal.Instant) {
    await this.#updateLocked(claimed, "last_issue_id = ?", [issueId], now);
  }

  async #updateLocked(issue: RecurringIssue, assignment: string, values: (string | number)[], now: Temporal.Instant) {
    const [result] = await this.#pool.execute<ResultSetHeader>(
      `UPDATE recurring_issue
       SET ${assignment}, updated_at = ?, updated_user = 'system', lock_version = lock_version + 1
       WHERE id = ? AND lock_version = ? AND deleted = 0`,
      [...values, toDatabaseDateTime(now), issue.id, issue.lockVersion],
    );
    return result.affectedRows === 1;
  }
}
