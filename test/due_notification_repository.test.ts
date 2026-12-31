import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { loadDatabaseConfig } from "../src/config.ts";
import { MysqlDueNotificationStore } from "../src/due_notification_repository.ts";
import { createDatabase, type Database } from "../src/recurring_issue_repository.ts";

// Runs against the test database that `mise run flyway-test` migrates, when the DB_ variables point to it.
const enabled = Boolean(process.env.DB_HOST);

const date = Temporal.PlainDate.from("2027-01-11");
const now = Temporal.Instant.from("2027-01-11T00:00:00.750Z");
const first = { attemptCount: 1, nextAttemptAt: Temporal.Instant.from("2027-01-11T00:01:00Z") };

describe("MySQL due notification store", {
  skip: !enabled && "DB_HOST が未設定のため DB を使うテストを省略します",
}, () => {
  let db: Database;
  let store: MysqlDueNotificationStore;

  before(() => {
    db = createDatabase(loadDatabaseConfig());
    store = new MysqlDueNotificationStore(db);
  });
  after(() => db.destroy());
  beforeEach(async () => {
    await db.deleteFrom("due_notification").execute();
  });

  async function rawRow() {
    return db
      .selectFrom("due_notification")
      .selectAll()
      .where("notification_date", "=", date.toString())
      .executeTakeFirstOrThrow();
  }

  test("verifies the migrated schema", async () => {
    await store.verifySchema();
  });

  test("records the first attempt of a day in UTC and reads it back", async () => {
    assert.equal(await store.find(date), undefined);
    const claimed = await store.claim(date, undefined, first, now);
    assert.ok(claimed);
    const found = await store.find(date);
    assert.ok(found);
    assert.deepEqual(
      { ...found, date: found.date.toString(), nextAttemptAt: found.nextAttemptAt?.toString() },
      { date: "2027-01-11", attemptCount: 1, nextAttemptAt: "2027-01-11T00:01:00Z", lockVersion: 0 },
    );
    assert.equal(claimed.lockVersion, found.lockVersion);
    const row = await rawRow();
    assert.equal(row.notification_date, "2027-01-11");
    assert.equal(row.created_at, "2027-01-11 00:00:00");
    assert.equal(row.completed_at, null);
    assert.equal(row.created_user, "system");
    assert.equal(row.updated_user, "system");
    assert.equal(row.deleted, 0);
  });

  test("lets only one of two processes claim the first attempt of a day", async () => {
    const results = await Promise.all([
      store.claim(date, undefined, first, now),
      store.claim(date, undefined, first, now),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
  });

  test("claims a retry only from the version it read", async () => {
    const claimed = await store.claim(date, undefined, first, now);
    assert.ok(claimed);
    const second = { attemptCount: 2, nextAttemptAt: Temporal.Instant.from("2027-01-11T00:03:00Z") };
    const retried = await store.claim(date, claimed, second, now);
    assert.ok(retried);
    assert.equal(await store.claim(date, claimed, second, now), undefined, "a stale version cannot claim");
    assert.deepEqual((await store.find(date))?.lockVersion, retried.lockVersion);
  });

  test("completes a day once, with the message it sent", async () => {
    const claimed = await store.claim(date, undefined, first, now);
    assert.ok(claimed);
    await store.complete(claimed, "123456789012345678", Temporal.Instant.from("2027-01-11T00:00:05Z"));
    const found = await store.find(date);
    assert.equal(found?.nextAttemptAt, null);
    const row = await rawRow();
    assert.equal(row.message_id, "123456789012345678");
    assert.equal(row.completed_at, "2027-01-11 00:00:05");
    assert.ok(found);
    const again = { attemptCount: 2, nextAttemptAt: Temporal.Instant.from("2027-01-11T00:03:00Z") };
    assert.equal(await store.claim(date, found, again, now), undefined, "a completed day cannot be claimed again");
  });
});
