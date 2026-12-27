import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { RedmineError } from "../src/redmine.ts";
import { createRecurringIssueScheduler, type RecurringIssueEvent } from "../src/usecase/recurring_issue_scheduler.ts";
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
  const events: RecurringIssueEvent[] = [];
  const scheduler = createRecurringIssueScheduler({
    store,
    redmine: { createIssue },
    report: (event) => events.push(event),
    now: () => now,
  });
  return {
    store,
    id,
    createIssue,
    events,
    scheduler,
    setNow(local: string) {
      now = at(local);
    },
  };
}

test("creates a ticket once when its creation time passes after registration", async () => {
  // 2027-01-04 is a Monday.
  const { store, id, createIssue, events, scheduler, setNow } = setup("2027-01-04T09:30:00");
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
  const row = store.rows.get(id);
  assert.equal(row?.lastScheduledAt.toString(), at("2027-01-11T09:00:00").toString());
  assert.equal(row?.lastIssueId, 100);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["created"],
  );
});

test("creates only the latest missed creation time after downtime", async () => {
  const { store, id, createIssue, scheduler, setNow } = setup("2027-01-04T09:30:00");
  setNow("2027-02-02T12:00:00");
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 1);
  assert.equal(store.rows.get(id)?.lastScheduledAt.toString(), at("2027-02-01T09:00:00").toString());
});

test("skips a creation time that Redmine rejects instead of retrying it", async () => {
  const { store, id, createIssue, events, scheduler, setNow } = setup("2027-01-04T09:30:00");
  createIssue.mock.mockImplementationOnce(async () => {
    throw new RedmineError("Redmine が HTTP 422 を返しました。", 422, ["プロジェクトは不正な値です"]);
  });
  setNow("2027-01-11T09:01:00");
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 1);
  assert.equal(store.rows.get(id)?.lastScheduledAt.toString(), at("2027-01-11T09:00:00").toString());
  assert.equal(store.rows.get(id)?.lastIssueId, null);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["rejected"],
  );
});

test("retries a creation time when the result of the request is uncertain", async () => {
  const { store, id, createIssue, events, scheduler, setNow } = setup("2027-01-04T09:30:00");
  createIssue.mock.mockImplementationOnce(async () => {
    throw new RedmineError("Redmine が HTTP 503 を返しました。", 503);
  });
  setNow("2027-01-11T09:01:00");
  await scheduler.tick();
  assert.equal(store.rows.get(id)?.lastScheduledAt.toString(), at("2027-01-04T09:30:00").toString());

  setNow("2027-01-11T09:02:00");
  await scheduler.tick();
  assert.equal(createIssue.mock.callCount(), 2);
  assert.equal(store.rows.get(id)?.lastIssueId, 100);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["uncertain", "created"],
  );
});

test("does not create a ticket when another process has claimed the creation time", async () => {
  const { store, id, createIssue, scheduler, setNow } = setup("2027-01-04T09:30:00");
  setNow("2027-01-11T09:01:00");
  const [issue] = await store.listActive();
  const list = mock.method(store, "listActive", async () => [issue]);
  await store.claim(issue, at("2027-01-11T09:00:00"));
  await scheduler.tick();
  assert.equal(list.mock.callCount(), 1);
  assert.equal(createIssue.mock.callCount(), 0);
  assert.equal(store.rows.get(id)?.lockVersion, 1);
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
    ["failed", "created"],
  );
});

test("waits for a run in progress when stopped", async () => {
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
});
