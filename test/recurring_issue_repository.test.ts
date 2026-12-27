import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { loadDatabaseConfig } from "../src/config.ts";
import {
  createDatabasePool,
  MysqlRecurringIssueStore,
  type NewRecurringIssue,
  RecurringIssueDataError,
} from "../src/recurring_issue_repository.ts";

// Runs against the test database that `mise run flyway-test` migrates, when the DB_ variables point to it.
const enabled = Boolean(process.env.DB_HOST);

const registeredAt = Temporal.Instant.from("2027-01-06T03:00:00.750Z");
const weekly: NewRecurringIssue = {
  projectId: "5",
  projectName: "運用 🐕",
  subject: "週次レビュー",
  recurrence: { frequency: "WEEKLY", dayOfWeek: 1, hourOfDay: 9, timeZone: "Asia/Tokyo" },
};

describe("MySQL recurring issue store", {
  skip: !enabled && "DB_HOST が未設定のため DB を使うテストを省略します",
}, () => {
  let pool: Pool;
  let store: MysqlRecurringIssueStore;
  const invalidRows: { id: unknown; error: RecurringIssueDataError }[] = [];

  before(() => {
    pool = createDatabasePool(loadDatabaseConfig());
    store = new MysqlRecurringIssueStore(pool, (id, error) => invalidRows.push({ id, error }));
  });
  after(() => pool.end());
  beforeEach(async () => {
    invalidRows.length = 0;
    await pool.query("DELETE FROM recurring_issue");
  });

  async function rawRow(id: number) {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM recurring_issue WHERE id = ?", [id]);
    return rows[0];
  }

  test("verifies the migrated schema", async () => {
    await store.verifySchema();
  });

  test("stores a recurring ticket with audit columns in UTC", async () => {
    const id = await store.insert(weekly, "discord:4242", registeredAt);
    const [issue] = await store.listActive();
    assert.deepEqual(
      { ...issue, lastScheduledAt: issue.lastScheduledAt.toString() },
      {
        id,
        ...weekly,
        lastScheduledAt: "2027-01-06T03:00:00Z",
        lastIssueId: null,
        lockVersion: 0,
      },
    );
    const row = await rawRow(id);
    assert.equal(row.created_at, "2027-01-06 03:00:00");
    assert.equal(row.updated_at, "2027-01-06 03:00:00");
    assert.equal(row.created_user, "discord:4242");
    assert.equal(row.updated_user, "discord:4242");
    assert.equal(row.deleted, 0);
    assert.equal(row.day_of_month, null);
    assert.equal(await store.countActive(), 1);
  });

  test("lets only one of two processes claim the same creation time", async () => {
    await store.insert(weekly, "discord:4242", registeredAt);
    const [issue] = await store.listActive();
    const scheduledAt = Temporal.Instant.from("2027-01-11T00:00:00Z");
    const later = Temporal.Instant.from("2027-01-11T00:00:30Z");

    const [first, second] = await Promise.all([
      store.claim(issue, scheduledAt, later),
      store.claim(issue, scheduledAt, later),
    ]);
    assert.equal([first, second].filter(Boolean).length, 1);
    const claimed = first ?? second;
    assert.ok(claimed);
    assert.equal(claimed.lockVersion, 1);

    await store.recordIssue(claimed, 81, later);
    const [stored] = await store.listActive();
    assert.equal(stored.lastScheduledAt.toString(), "2027-01-11T00:00:00Z");
    assert.equal(stored.lastIssueId, 81);
    assert.equal(stored.lockVersion, 2);
    assert.equal((await rawRow(issue.id)).updated_user, "system");
  });

  test("releases a claim back to the previous creation time", async () => {
    await store.insert(weekly, "discord:4242", registeredAt);
    const [issue] = await store.listActive();
    const claimed = await store.claim(issue, Temporal.Instant.from("2027-01-11T00:00:00Z"), registeredAt);
    assert.ok(claimed);
    await store.release(claimed, issue.lastScheduledAt, registeredAt);
    const [stored] = await store.listActive();
    assert.equal(stored.lastScheduledAt.toString(), issue.lastScheduledAt.toString());
  });

  test("soft deletes a recurring ticket once and hides it from the list", async () => {
    const id = await store.insert(weekly, "discord:4242", registeredAt);
    const [issue] = await store.listActive();
    assert.equal(await store.softDelete(id, "discord:5151", registeredAt), true);
    assert.equal(await store.softDelete(id, "discord:5151", registeredAt), false);
    assert.deepEqual(await store.listActive(), []);
    assert.equal(await store.countActive(), 0);
    const row = await rawRow(id);
    assert.equal(row.deleted, 1);
    assert.equal(row.deleted_user, "discord:5151");
    assert.equal(row.deleted_at, "2027-01-06 03:00:00");
    assert.equal(await store.claim(issue, Temporal.Instant.from("2027-01-11T00:00:00Z"), registeredAt), undefined);
  });

  test("rejects rows that contradict their frequency", async () => {
    await assert.rejects(
      pool.query(
        `INSERT INTO recurring_issue (redmine_project_id, redmine_project_name, subject, frequency, day_of_week,
           day_of_month, hour_of_day, time_zone, last_scheduled_at, created_at, updated_at, created_user, updated_user)
         VALUES (5, 'p', 's', 'WEEKLY', NULL, 1, 9, 'Asia/Tokyo', NOW(), NOW(), NOW(), 'system', 'system')`,
      ),
      /chk_recurring_issue_frequency|CONSTRAINT/,
    );
  });

  test("leaves out and reports a row with an unknown time zone while listing the others", async () => {
    const broken = await store.insert(weekly, "discord:4242", registeredAt);
    const valid = await store.insert({ ...weekly, subject: "正常" }, "discord:4242", registeredAt);
    await pool.query("UPDATE recurring_issue SET time_zone = 'Mars/Olympus' WHERE id = ?", [broken]);
    const issues = await store.listActive();
    assert.deepEqual(
      issues.map((issue) => issue.id),
      [valid],
    );
    assert.equal(invalidRows.length, 1);
    assert.equal(Number(invalidRows[0].id), broken);
    assert.ok(invalidRows[0].error instanceof RecurringIssueDataError);
  });
});
