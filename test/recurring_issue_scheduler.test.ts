import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { RedmineError } from "../src/redmine.ts";
import {
  createRecurringIssueScheduler,
  logRecurringIssueEvent,
  MAX_ATTEMPTS,
  type RecurringIssueEvent,
} from "../src/usecase/recurring_issue_scheduler.ts";
import { FakeRecurringIssueStore } from "./fake_recurring_issue_store.ts";

const timeZone = "Asia/Tokyo";

function at(local: string) {
  return Temporal.PlainDateTime.from(local).toZonedDateTime(timeZone).toInstant();
}

function setup(registeredAt: string) {
  const store = new FakeRecurringIssueStore();
  const id = store.add(
    {
      projectId: "5",
      projectName: "運用",
      subject: "週次レビュー",
      recurrence: { frequency: "WEEKLY", dayOfWeek: 1, hourOfDay: 9, timeZone },
    },
    at(registeredAt),
  );
  let now = at(registeredAt);
  let nextIssueId = 100;
  const createIssue = mock.fn(async (_projectId: string, _subject: string) => {
    const issueId = nextIssueId++;
    return { id: issueId, url: `https://redmine.example.test/issues/${issueId}` };
  });
  const findCreatedIssue = mock.fn(
    async (_projectId: string, _subject: string, _createdSince: Temporal.Instant) =>
      undefined as { id: number; url: string } | undefined,
  );
  const events: RecurringIssueEvent[] = [];
  const scheduler = createRecurringIssueScheduler({
    store,
    redmine: { createIssue, findCreatedIssue },
    report: (event) => events.push(event),
    now: () => now,
  });
  return {
    store,
    id,
    createIssue,
    findCreatedIssue,
    events,
    scheduler,
    row: () => {
      const row = store.rows.get(id);
      assert.ok(row);
      return row;
    },
    setNow(local: string) {
      now = at(local);
    },
  };
}

const unavailable = () => new RedmineError("Redmine が HTTP 503 を返しました。", 503);

test("creates a ticket once when its creation time passes after registration", async () => {
  // 2027-01-04 is a Monday.
  const { createIssue, findCreatedIssue, events, scheduler, setNow, row } = setup("2027-01-04T09:30:00");
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 0, "the creation time before registration is not used");

  setNow("2027-01-11T08:59:00");
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 0);

  setNow("2027-01-11T09:00:30");
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 1);
  assert.deepEqual(createIssue.mock.calls[0].arguments, ["5", "週次レビュー"]);
  assert.equal(findCreatedIssue.mock.callCount(), 0, "a first attempt does not search");
  assert.equal(row().lastScheduledAt.toString(), at("2027-01-11T09:00:00").toString());
  assert.equal(row().lastIssueId, 100);
  assert.equal(row().attemptCount, 0);
  assert.equal(row().nextAttemptAt, null);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["created"],
  );
});

test("creates only the latest missed creation time after downtime", async () => {
  const { createIssue, scheduler, setNow, row } = setup("2027-01-04T09:30:00");
  setNow("2027-02-02T12:00:00");
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 1);
  assert.equal(row().lastScheduledAt.toString(), at("2027-02-01T09:00:00").toString());
});

test("skips a creation time that Redmine rejects instead of retrying it", async () => {
  const { createIssue, events, scheduler, setNow, row } = setup("2027-01-04T09:30:00");
  createIssue.mock.mockImplementationOnce(async () => {
    throw new RedmineError("Redmine が HTTP 422 を返しました。", 422, ["プロジェクトは不正な値です"]);
  });
  setNow("2027-01-11T09:01:00");
  await scheduler.tick();
  setNow("2027-01-11T12:00:00");
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 1);
  assert.equal(row().lastScheduledAt.toString(), at("2027-01-11T09:00:00").toString());
  assert.equal(row().attemptCount, 0);
  assert.equal(row().lastIssueId, null);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["rejected"],
  );
});

test("records a ticket that a failed request created instead of creating it again", async () => {
  const { createIssue, findCreatedIssue, events, scheduler, setNow, row } = setup("2027-01-04T09:30:00");
  createIssue.mock.mockImplementationOnce(async () => {
    throw new RedmineError("Redmine との通信に失敗した。もしくは、応答が不正です。");
  });
  setNow("2027-01-11T09:00:10");
  await scheduler.tick();
  assert.equal(row().attemptCount, 1);
  assert.equal(row().nextAttemptAt?.toString(), at("2027-01-11T09:01:10").toString());

  setNow("2027-01-11T09:01:00");
  await scheduler.tick();
  assert.equal(findCreatedIssue.mock.callCount(), 0, "the retry waits for its time");

  findCreatedIssue.mock.mockImplementationOnce(async () => ({ id: 81, url: "https://redmine.example.test/issues/81" }));
  setNow("2027-01-11T09:01:10");
  await scheduler.tick();
  assert.deepEqual(findCreatedIssue.mock.calls[0].arguments, ["5", "週次レビュー", at("2027-01-11T09:00:00")]);
  assert.equal(createIssue.mock.callCount(), 1, "the found ticket is not created again");
  assert.equal(row().lastIssueId, 81);
  assert.equal(row().attemptCount, 0);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["retrying", "found"],
  );
});

test("waits longer between attempts and creates the ticket once Redmine recovers", async () => {
  const { createIssue, findCreatedIssue, events, scheduler, setNow, row } = setup("2027-01-04T09:30:00");
  createIssue.mock.mockImplementation(async () => {
    throw unavailable();
  });
  setNow("2027-01-11T09:00:00");
  await scheduler.tick();
  setNow("2027-01-11T09:01:00");
  await scheduler.tick();
  assert.equal(row().attemptCount, 2);
  assert.equal(row().nextAttemptAt?.toString(), at("2027-01-11T09:03:00").toString(), "the second wait is 2 minutes");

  createIssue.mock.mockImplementation(async () => ({ id: 120, url: "https://redmine.example.test/issues/120" }));
  setNow("2027-01-11T09:02:59");
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 2);
  setNow("2027-01-11T09:03:00");
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 3);
  assert.equal(findCreatedIssue.mock.callCount(), 2, "every retry searches first");
  assert.equal(row().lastIssueId, 120);
  assert.equal(row().attemptCount, 0);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["retrying", "retrying", "created"],
  );
});

test("gives up a creation time after the maximum number of attempts", async () => {
  const { createIssue, events, scheduler, setNow, row } = setup("2027-01-04T09:30:00");
  createIssue.mock.mockImplementation(async () => {
    throw unavailable();
  });
  const first = at("2027-01-11T09:00:00");
  let time = first;
  const waits: number[] = [];
  for (let index = 0; index < MAX_ATTEMPTS + 3; index += 1) {
    setNow(time.toZonedDateTimeISO(timeZone).toPlainDateTime().toString());
    await scheduler.tick();
    const next = row().nextAttemptAt;
    if (!next) break;
    waits.push(next.since(time).total("minutes"));
    time = next;
  }
  assert.equal(createIssue.mock.callCount(), MAX_ATTEMPTS);
  assert.deepEqual(waits, [1, 2, 4, 8, 16, 32, 60, 60, 60]);
  assert.equal(row().attemptCount, 0);
  assert.equal(row().nextAttemptAt, null);
  assert.equal(row().lastIssueId, null);
  const last = events.at(-1);
  assert.equal(last?.kind, "abandoned");
  assert.equal(last?.kind === "abandoned" && last.reason, "attempts");

  // Nothing is tried again until the next creation time.
  setNow("2027-01-12T09:00:00");
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), MAX_ATTEMPTS);
});

test("tries again a creation time whose attempt was cut off", async () => {
  const { store, createIssue, findCreatedIssue, scheduler, setNow, row } = setup("2027-01-04T09:30:00");
  // A process claimed the creation time and stopped before finishing the request.
  const [issue] = await store.listActive();
  await store.claim(
    issue,
    { scheduledAt: at("2027-01-11T09:00:00"), attemptCount: 1, nextAttemptAt: at("2027-01-11T09:01:00") },
    at("2027-01-11T09:00:00"),
  );
  setNow("2027-01-11T09:01:00");
  await scheduler.tick();
  assert.equal(findCreatedIssue.mock.callCount(), 1);
  assert.equal(createIssue.mock.callCount(), 1);
  assert.equal(row().attemptCount, 0);
});

test("counts a failed search as an attempt and does not create the ticket then", async () => {
  const { createIssue, findCreatedIssue, events, scheduler, setNow, row } = setup("2027-01-04T09:30:00");
  createIssue.mock.mockImplementationOnce(async () => {
    throw unavailable();
  });
  setNow("2027-01-11T09:00:00");
  await scheduler.tick();
  findCreatedIssue.mock.mockImplementationOnce(async () => {
    throw unavailable();
  });
  setNow("2027-01-11T09:01:00");
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 1);
  assert.equal(row().attemptCount, 2);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["retrying", "retrying"],
  );
});

test("replaces a creation time still being retried when a newer one comes", async () => {
  const { createIssue, events, scheduler, setNow, row } = setup("2027-01-04T09:30:00");
  createIssue.mock.mockImplementationOnce(async () => {
    throw unavailable();
  });
  setNow("2027-01-11T09:00:00");
  await scheduler.tick();
  setNow("2027-01-18T09:00:00");
  await scheduler.tick();
  assert.equal(row().lastScheduledAt.toString(), at("2027-01-18T09:00:00").toString());
  assert.equal(row().lastIssueId, 100);
  assert.deepEqual(
    events.map((event) => [event.kind, "scheduledAt" in event ? event.scheduledAt.toString() : undefined]),
    [
      ["retrying", at("2027-01-11T09:00:00").toString()],
      ["abandoned", at("2027-01-11T09:00:00").toString()],
      ["created", at("2027-01-18T09:00:00").toString()],
    ],
  );
});

test("does not create a ticket when another process has claimed the creation time", async () => {
  const { store, createIssue, scheduler, setNow, row } = setup("2027-01-04T09:30:00");
  setNow("2027-01-11T09:01:00");
  const [issue] = await store.listActive();
  const list = mock.method(store, "listActive", async () => [issue]);
  await store.claim(
    issue,
    { scheduledAt: at("2027-01-11T09:00:00"), attemptCount: 1, nextAttemptAt: at("2027-01-11T09:02:00") },
    at("2027-01-11T09:00:00"),
  );
  await scheduler.tick();
  assert.equal(list.mock.callCount(), 1);
  assert.equal(createIssue.mock.callCount(), 0);
  assert.equal(row().lockVersion, 1);
});

test("does not start a run while the previous one is creating tickets", async () => {
  const { createIssue, scheduler, setNow } = setup("2027-01-04T09:30:00");
  let finish = () => {};
  createIssue.mock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ id: 100, url: "https://redmine.example.test/issues/100" });
      }),
  );
  setNow("2027-01-11T09:01:00");
  const first = scheduler.tick();
  const second = scheduler.tick();
  assert.equal(first, second);
  await new Promise((resolve) => setImmediate(resolve));
  finish();
  await first;
  assert.equal(createIssue.mock.callCount(), 1);
});

test("keeps processing other recurring tickets when one fails", async () => {
  const { store, createIssue, events, scheduler, setNow } = setup("2027-01-04T09:30:00");
  store.add(
    {
      projectId: "6",
      projectName: "開発",
      subject: "日次確認",
      recurrence: { frequency: "DAILY", hourOfDay: 9, timeZone },
    },
    at("2027-01-04T09:30:00"),
  );
  createIssue.mock.mockImplementationOnce(async () => {
    throw new Error("unexpected");
  });
  setNow("2027-01-11T09:01:00");
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 2);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["retrying", "created"],
  );
});

test("waits for a run in progress when stopped and does not start again afterwards", async () => {
  const { createIssue, scheduler, setNow } = setup("2027-01-04T09:30:00");
  let finish = () => {};
  createIssue.mock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ id: 100, url: "https://redmine.example.test/issues/100" });
      }),
  );
  setNow("2027-01-11T09:01:00");
  scheduler.start(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  let stopped = false;
  const stopping = scheduler.stop().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopped, false);
  finish();
  await stopping;
  assert.equal(stopped, true);

  scheduler.start(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(createIssue.mock.callCount(), 1, "a start after stopping does nothing");
});

test("keeps the subject out of logged Redmine validation errors", () => {
  const issue = {
    id: 3,
    projectId: "5",
    projectName: "運用",
    subject: "秘密の件名",
    recurrence: { frequency: "DAILY" as const, hourOfDay: 9, timeZone },
    lastScheduledAt: at("2027-01-11T09:00:00"),
    lastIssueId: null,
    attemptCount: 0,
    nextAttemptAt: null,
    lockVersion: 0,
  };
  const logged: { level: string; fields: Record<string, unknown>; message: string }[] = [];
  const logger = {
    info: (fields: object, message: string) => logged.push({ level: "info", fields: { ...fields }, message }),
    warn: (fields: object, message: string) => logged.push({ level: "warn", fields: { ...fields }, message }),
    error: (fields: object, message: string) => logged.push({ level: "error", fields: { ...fields }, message }),
  };
  const redact = (text: string, ...values: string[]) =>
    values.reduce((result, value) => result.replaceAll(value, ""), text);
  const messages = {
    created: "created",
    found: "found",
    rejected: "rejected",
    retrying: "retrying",
    abandoned: "abandoned",
    failed: "failed",
  };
  const error = new RedmineError("Redmine が HTTP 422 を返しました。", 422, ["題名 秘密の件名 は既に使われています"]);
  logRecurringIssueEvent(
    { kind: "rejected", issue, scheduledAt: issue.lastScheduledAt, error },
    { logger, redact, reportError: () => {} },
    messages,
  );
  logRecurringIssueEvent(
    {
      kind: "retrying",
      issue,
      scheduledAt: issue.lastScheduledAt,
      error: new Error("秘密の件名 の作成中に失敗"),
      attemptCount: 1,
      nextAttemptAt: at("2027-01-11T09:01:00"),
    },
    { logger, redact, reportError: () => {} },
    messages,
  );
  assert.deepEqual(
    logged.map(({ level, message }) => [level, message]),
    [
      ["error", "rejected"],
      ["warn", "retrying"],
    ],
  );
  assert.deepEqual(logged[0].fields.validationErrors, ["題名  は既に使われています"]);
  assert.equal(logged[0].fields.status, 422);
  assert.equal(logged[1].fields.attemptCount, 1);
  assert.doesNotMatch(JSON.stringify(logged), /秘密の件名/);
});
