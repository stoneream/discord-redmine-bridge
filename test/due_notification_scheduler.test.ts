import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type {
  DueNotification,
  DueNotificationAttempt,
  DueNotificationStore,
} from "../src/due_notification_repository.ts";
import { type DueIssueList, RedmineError } from "../src/redmine.ts";
import {
  createDueNotificationScheduler,
  type DueNotificationContent,
  type DueNotificationEvent,
  logDueNotificationEvent,
  NotificationTargetError,
} from "../src/usecase/due_notification_scheduler.ts";
import { MAX_ATTEMPTS } from "../src/usecase/recurring_issue_scheduler.ts";

const timeZone = "Asia/Tokyo";

function at(local: string) {
  return Temporal.PlainDateTime.from(local).toZonedDateTime(timeZone).toInstant();
}

/** Keeps one row per day in memory, with the same claim rules as the MySQL store. */
class FakeDueNotificationStore implements DueNotificationStore {
  readonly rows = new Map<string, DueNotification & { messageId: string | null; completed: boolean }>();

  async find(date: Temporal.PlainDate) {
    const row = this.rows.get(date.toString());
    if (!row) return;
    const { messageId: _messageId, completed: _completed, ...notification } = row;
    return notification;
  }

  async claim(
    date: Temporal.PlainDate,
    current: DueNotification | undefined,
    { attemptCount, nextAttemptAt }: DueNotificationAttempt,
  ) {
    const row = this.rows.get(date.toString());
    if (current ? row?.lockVersion !== current.lockVersion || row.completed : row) return;
    const claimed = { date, attemptCount, nextAttemptAt, lockVersion: (current?.lockVersion ?? -1) + 1 };
    this.rows.set(date.toString(), { ...claimed, messageId: null, completed: false });
    return claimed;
  }

  async complete(claimed: DueNotification, messageId: string | null) {
    const row = this.rows.get(claimed.date.toString());
    if (row?.lockVersion !== claimed.lockVersion || row.completed) return;
    this.rows.set(claimed.date.toString(), {
      ...row,
      nextAttemptAt: null,
      messageId,
      completed: true,
      lockVersion: row.lockVersion + 1,
    });
  }
}

const dueList: DueIssueList = {
  issues: [
    { id: 1, subject: "請求書の送付", projectName: "経理", dueDate: "2027-01-10", assigneeName: "石川" },
    { id: 2, subject: "週次レビュー", projectName: "運用", dueDate: "2027-01-11", assigneeName: null },
  ],
  totalCount: 2,
  url: "https://redmine.example.test/issues?set_filter=1",
};

function setup(
  start: string,
  {
    list = dueList,
    hourOfDay = 9,
    daysAhead = 3,
  }: { list?: DueIssueList; hourOfDay?: number; daysAhead?: number } = {},
) {
  const store = new FakeDueNotificationStore();
  let now = at(start);
  let nextMessageId = 500;
  const listIssuesDueBy = mock.fn(async (_date: string) => list);
  const send = mock.fn(async (_content: DueNotificationContent) => String(nextMessageId++));
  const events: DueNotificationEvent[] = [];
  const scheduler = createDueNotificationScheduler({
    store,
    redmine: { listIssuesDueBy },
    send,
    report: (event) => events.push(event),
    hourOfDay,
    daysAhead,
    timeZone,
    now: () => now,
  });
  return {
    store,
    listIssuesDueBy,
    send,
    events,
    scheduler,
    setNow(local: string) {
      now = at(local);
    },
    row(date: string) {
      const row = store.rows.get(date);
      assert.ok(row, `no row for ${date}`);
      return row;
    },
  };
}

const unavailable = () => new RedmineError("Redmine が HTTP 503 を返しました。", 503);

function discordError(code: number) {
  return Object.assign(new Error("Missing Permissions"), { code });
}

test("sends the day's notification once from the configured hour", async () => {
  const { listIssuesDueBy, send, events, scheduler, setNow, row } = setup("2027-01-11T08:59:00");
  await scheduler.tick();
  assert.equal(listIssuesDueBy.mock.callCount(), 0, "nothing is sent before the hour");

  setNow("2027-01-11T09:00:00");
  await scheduler.tick();
  setNow("2027-01-11T15:00:00");
  await scheduler.tick();
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(listIssuesDueBy.mock.calls[0].arguments, ["2027-01-14"], "issues due within three days");
  const content = send.mock.calls[0].arguments[0];
  assert.equal(content.today.toString(), "2027-01-11");
  assert.equal(content.until.toString(), "2027-01-14");
  assert.equal(content.list, dueList);
  assert.deepEqual(
    { ...row("2027-01-11"), date: undefined },
    { date: undefined, attemptCount: 1, nextAttemptAt: null, lockVersion: 1, messageId: "500", completed: true },
  );
  assert.deepEqual(
    events.map((event) => event.kind),
    ["sent"],
  );

  setNow("2027-01-12T09:00:30");
  await scheduler.tick();
  assert.equal(send.mock.callCount(), 2, "the next day has its own notification");
});

test("sends today's notification after a late start, but not one for a day already past", async () => {
  const { store, send, scheduler, setNow } = setup("2027-01-11T23:30:00");
  await scheduler.tick();
  assert.equal(send.mock.callCount(), 1, "a start after the hour still sends today's");

  setNow("2027-01-13T10:00:00");
  await scheduler.tick();
  assert.equal(send.mock.callCount(), 2);
  assert.deepEqual([...store.rows.keys()], ["2027-01-11", "2027-01-13"], "the 12th, missed while stopped, is skipped");
});

test("takes the day and hour in the configured time zone", async () => {
  // 9:00 on 2027-01-11 in Tokyo is 0:00 UTC on the same day.
  const { listIssuesDueBy, scheduler, setNow } = setup("2027-01-11T08:59:59");
  await scheduler.tick();
  assert.equal(listIssuesDueBy.mock.callCount(), 0);
  setNow("2027-01-11T09:00:00");
  await scheduler.tick();
  assert.deepEqual(listIssuesDueBy.mock.calls[0].arguments, ["2027-01-14"]);
});

test("records a day with nothing due without posting", async () => {
  const { send, events, scheduler, row } = setup("2027-01-11T09:00:00", {
    list: { issues: [], totalCount: 0, url: dueList.url },
  });
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(send.mock.callCount(), 0);
  assert.equal(row("2027-01-11").completed, true);
  assert.equal(row("2027-01-11").messageId, null);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["empty"],
  );
});

test("looks ahead as many days as configured", async () => {
  for (const [daysAhead, until] of [
    [0, "2027-01-11"],
    [7, "2027-01-18"],
  ] as const) {
    const { listIssuesDueBy, send, scheduler } = setup("2027-01-11T09:00:00", { daysAhead });
    await scheduler.tick();
    assert.deepEqual(listIssuesDueBy.mock.calls[0].arguments, [until]);
    assert.equal(send.mock.calls[0].arguments[0].until.toString(), until);
  }
});

test("lets only one of two processes send the same day", async () => {
  const first = setup("2027-01-11T09:00:00");
  const second = createDueNotificationScheduler({
    store: first.store,
    redmine: { listIssuesDueBy: first.listIssuesDueBy },
    send: first.send,
    report: () => {},
    hourOfDay: 9,
    daysAhead: 3,
    timeZone,
    now: () => at("2027-01-11T09:00:00"),
  });
  await Promise.all([first.scheduler.tick(), second.tick()]);
  assert.equal(first.send.mock.callCount(), 1);
});

test("tries again with growing delays when Redmine or Discord fails", async () => {
  const { listIssuesDueBy, send, events, scheduler, setNow, row } = setup("2027-01-11T09:00:00");
  listIssuesDueBy.mock.mockImplementationOnce(async () => {
    throw unavailable();
  });
  await scheduler.tick();
  assert.equal(row("2027-01-11").nextAttemptAt?.toString(), at("2027-01-11T09:01:00").toString());
  assert.equal(events.at(-1)?.kind, "retrying");

  setNow("2027-01-11T09:00:59");
  await scheduler.tick();
  assert.equal(listIssuesDueBy.mock.callCount(), 1, "waits until the next attempt time");

  send.mock.mockImplementationOnce(async () => {
    throw new Error("socket hang up");
  });
  setNow("2027-01-11T09:01:00");
  await scheduler.tick();
  assert.equal(row("2027-01-11").attemptCount, 2);
  assert.equal(row("2027-01-11").nextAttemptAt?.toString(), at("2027-01-11T09:03:00").toString());

  setNow("2027-01-11T09:03:00");
  await scheduler.tick();
  assert.equal(send.mock.callCount(), 2);
  assert.equal(row("2027-01-11").completed, true);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["retrying", "retrying", "sent"],
  );
});

test("gives up the day after the last attempt fails", async () => {
  const { listIssuesDueBy, events, scheduler, setNow, row } = setup("2027-01-11T09:00:00");
  listIssuesDueBy.mock.mockImplementation(async () => {
    throw unavailable();
  });
  let time = at("2027-01-11T09:00:00");
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    setNow(time.toZonedDateTimeISO(timeZone).toPlainDateTime().toString());
    await scheduler.tick();
    time = row("2027-01-11").nextAttemptAt ?? time;
  }
  assert.equal(listIssuesDueBy.mock.callCount(), MAX_ATTEMPTS);
  assert.equal(row("2027-01-11").completed, true);
  assert.deepEqual(events.at(-1), {
    kind: "abandoned",
    date: Temporal.PlainDate.from("2027-01-11"),
    reason: "attempts",
    attemptCount: MAX_ATTEMPTS,
    error: unavailable(),
  });
});

test("gives up the day at once when the channel cannot take the message", async () => {
  for (const error of [new NotificationTargetError("not sendable"), discordError(50013), discordError(10003)]) {
    const { send, events, scheduler, setNow, row } = setup("2027-01-11T09:00:00");
    send.mock.mockImplementation(async () => {
      throw error;
    });
    await scheduler.tick();
    setNow("2027-01-11T10:00:00");
    await scheduler.tick();
    assert.equal(send.mock.callCount(), 1);
    assert.equal(row("2027-01-11").completed, true);
    assert.equal(events[0].kind === "abandoned" && events[0].reason, "target");
  }
});

test("reports a database failure without stopping later runs", async () => {
  const { store, send, events, scheduler } = setup("2027-01-11T09:00:00");
  const find = mock.method(store, "find", async () => {
    throw new Error("connect ECONNREFUSED");
  });
  await scheduler.tick();
  assert.equal(events[0].kind, "failed");
  find.mock.restore();
  await scheduler.tick();
  assert.equal(send.mock.callCount(), 1);
});

test("waits for a run in progress when stopped", async () => {
  const { send, scheduler } = setup("2027-01-11T09:00:00");
  let finish: () => void = () => {};
  send.mock.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = () => resolve("1");
      }),
  );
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
  scheduler.start(60_000);
  assert.equal(send.mock.callCount(), 1, "a stopped scheduler does not start again");
});

test("logs each outcome with the date and redacts error details", () => {
  const logger = { info: mock.fn(), warn: mock.fn(), error: mock.fn() };
  const reportError = mock.fn();
  const date = Temporal.PlainDate.from("2027-01-11");
  const tools = { logger, redact: (text: string) => text.replaceAll("secret", ""), reportError };
  const messages = { sent: "sent", empty: "empty", retrying: "retrying", abandoned: "abandoned", failed: "failed" };
  logDueNotificationEvent({ kind: "sent", date, messageId: "500", totalCount: 2 }, tools, messages);
  logDueNotificationEvent(
    {
      kind: "retrying",
      date,
      error: new Error("token secret leaked"),
      attemptCount: 1,
      nextAttemptAt: Temporal.Instant.from("2027-01-11T00:01:00Z"),
    },
    tools,
    messages,
  );
  logDueNotificationEvent(
    { kind: "abandoned", date, reason: "target", attemptCount: 1, error: discordError(50013) },
    tools,
    messages,
  );
  logDueNotificationEvent({ kind: "failed", error: new Error("boom") }, tools, messages);
  assert.deepEqual(logger.info.mock.calls[0].arguments, [
    { notificationDate: "2027-01-11", messageId: "500", totalCount: 2 },
    "sent",
  ]);
  assert.deepEqual(logger.warn.mock.calls[0].arguments[0], {
    notificationDate: "2027-01-11",
    attemptCount: 1,
    nextAttemptAt: "2027-01-11T00:01:00Z",
    code: undefined,
    detail: "token  leaked",
  });
  assert.equal(logger.error.mock.calls[0].arguments[0].code, 50013);
  assert.equal(reportError.mock.callCount(), 1);
});
