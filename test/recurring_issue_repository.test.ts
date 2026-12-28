import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { sql } from "kysely";
import { loadDatabaseConfig } from "../src/config.ts";
import {
  createDatabase,
  type Database,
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
  let db: Database;
  let store: MysqlRecurringIssueStore;
  const invalidRows: { id: number; error: RecurringIssueDataError }[] = [];

  before(() => {
    db = createDatabase(loadDatabaseConfig());
    store = new MysqlRecurringIssueStore(db, (id, error) => invalidRows.push({ id, error }));
  });
  after(() => db.destroy());
  beforeEach(async () => {
    invalidRows.length = 0;
    await db.deleteFrom("recurring_issue").execute();
  });

  async function rawRow(id: number) {
    return db.selectFrom("recurring_issue").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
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
        attemptCount: 0,
        nextAttemptAt: null,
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

  const attempt = {
    scheduledAt: Temporal.Instant.from("2027-01-11T00:00:00Z"),
    attemptCount: 1,
    nextAttemptAt: Temporal.Instant.from("2027-01-11T00:01:30Z"),
  };

  test("lets only one of two processes claim the same creation time", async () => {
    await store.insert(weekly, "discord:4242", registeredAt);
    const [issue] = await store.listActive();
    const later = Temporal.Instant.from("2027-01-11T00:00:30Z");

    const [first, second] = await Promise.all([store.claim(issue, attempt, later), store.claim(issue, attempt, later)]);
    assert.equal([first, second].filter(Boolean).length, 1);
    const claimed = first ?? second;
    assert.ok(claimed);
    assert.equal(claimed.lockVersion, 1);

    const [pending] = await store.listActive();
    assert.equal(pending.lastScheduledAt.toString(), "2027-01-11T00:00:00Z");
    assert.equal(pending.attemptCount, 1);
    assert.equal(pending.nextAttemptAt?.toString(), "2027-01-11T00:01:30Z");

    await store.complete(claimed, 81, later);
    const [stored] = await store.listActive();
    assert.equal(stored.lastIssueId, 81);
    assert.equal(stored.attemptCount, 0);
    assert.equal(stored.nextAttemptAt, null);
    assert.equal(stored.lockVersion, 2);
    assert.equal((await rawRow(issue.id)).updated_user, "system");
  });

  test("completes a creation time without a ticket and keeps the previous ticket number", async () => {
    await store.insert(weekly, "discord:4242", registeredAt);
    const [issue] = await store.listActive();
    const first = await store.claim(issue, attempt, registeredAt);
    assert.ok(first);
    await store.complete(first, 81, registeredAt);
    const [created] = await store.listActive();
    const second = await store.claim(
      created,
      { ...attempt, scheduledAt: Temporal.Instant.from("2027-01-18T00:00:00Z") },
      registeredAt,
    );
    assert.ok(second);
    await store.complete(second, null, registeredAt);
    const [stored] = await store.listActive();
    assert.equal(stored.lastScheduledAt.toString(), "2027-01-18T00:00:00Z");
    assert.equal(stored.lastIssueId, 81);
    assert.equal(stored.attemptCount, 0);
  });

  test("rejects an attempt count without a next attempt time", async () => {
    const id = await store.insert(weekly, "discord:4242", registeredAt);
    await assert.rejects(
      db.updateTable("recurring_issue").set({ attempt_count: 1 }).where("id", "=", id).execute(),
      /chk_recurring_issue_attempt|CONSTRAINT/,
    );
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
    assert.equal(await store.claim(issue, attempt, registeredAt), undefined);
  });

  test("rejects rows that contradict their frequency", async () => {
    await assert.rejects(
      db
        .insertInto("recurring_issue")
        .values({
          redmine_project_id: 5,
          redmine_project_name: "p",
          subject: "s",
          frequency: "WEEKLY",
          day_of_week: null,
          day_of_month: 1,
          hour_of_day: 9,
          time_zone: "Asia/Tokyo",
          last_scheduled_at: sql<string>`NOW()`,
          created_at: sql<string>`NOW()`,
          updated_at: sql<string>`NOW()`,
          created_user: "system",
          updated_user: "system",
        })
        .execute(),
      /chk_recurring_issue_frequency|CONSTRAINT/,
    );
  });

  test("leaves out and reports a row with an unknown time zone while listing the others", async () => {
    const broken = await store.insert(weekly, "discord:4242", registeredAt);
    const valid = await store.insert({ ...weekly, subject: "正常" }, "discord:4242", registeredAt);
    await db.updateTable("recurring_issue").set({ time_zone: "Mars/Olympus" }).where("id", "=", broken).execute();
    const issues = await store.listActive();
    assert.deepEqual(
      issues.map((issue) => issue.id),
      [valid],
    );
    assert.equal(invalidRows.length, 1);
    assert.equal(invalidRows[0].id, broken);
    assert.ok(invalidRows[0].error instanceof RecurringIssueDataError);
  });
});
