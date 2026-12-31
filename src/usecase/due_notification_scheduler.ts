import type { DueNotification, DueNotificationStore } from "../due_notification_repository.ts";
import { type DueIssueList, type RedmineClient, RedmineError } from "../redmine.ts";
import { MAX_ATTEMPTS, retryDelay } from "./recurring_issue_scheduler.ts";

/** What a notification shows: the open issues due on or before `until`, as seen on `today`. */
export interface DueNotificationContent {
  today: Temporal.PlainDate;
  until: Temporal.PlainDate;
  list: DueIssueList;
}

/** Thrown by `send` when the channel cannot take the notification, so that trying again would not help. */
export class NotificationTargetError extends Error {}

// Discord errors that repeat on every attempt: Unknown Channel, Missing Access and Missing Permissions.
const PERMANENT_DISCORD_ERROR_CODES = new Set([10003, 50001, 50013]);

function isPermanentSendError(error: unknown) {
  if (error instanceof NotificationTargetError) return true;
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "number" &&
    PERMANENT_DISCORD_ERROR_CODES.has(error.code)
  );
}

export type DueNotificationEvent =
  | { kind: "sent"; date: Temporal.PlainDate; messageId: string; totalCount: number }
  | { kind: "empty"; date: Temporal.PlainDate }
  | {
      kind: "retrying";
      date: Temporal.PlainDate;
      error: unknown;
      attemptCount: number;
      nextAttemptAt: Temporal.Instant;
    }
  | {
      kind: "abandoned";
      date: Temporal.PlainDate;
      reason: "attempts" | "target";
      attemptCount: number;
      error: unknown;
    }
  | { kind: "failed"; error: unknown };

interface SchedulerDependencies {
  store: DueNotificationStore;
  redmine: Pick<RedmineClient, "listIssuesDueBy">;
  /** Posts the notification and returns the id of the message. */
  send: (content: DueNotificationContent) => Promise<string>;
  report: (event: DueNotificationEvent) => void;
  /** The hour from which each day's notification is sent, in `timeZone`. */
  hourOfDay: number;
  /** How many days after today the notification looks ahead: 0 for today only. */
  daysAhead: number;
  timeZone: string;
  now?: () => Temporal.Instant;
}

export function createDueNotificationScheduler({
  store,
  redmine,
  send,
  report,
  hourOfDay,
  daysAhead,
  timeZone,
  now = Temporal.Now.instant,
}: SchedulerDependencies) {
  let running: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  async function retryLater(claimed: DueNotification, error: unknown) {
    if (claimed.attemptCount >= MAX_ATTEMPTS) {
      await store.complete(claimed, null, now());
      report({ kind: "abandoned", date: claimed.date, reason: "attempts", attemptCount: claimed.attemptCount, error });
      return;
    }
    // The claim already set the next attempt time.
    const nextAttemptAt = claimed.nextAttemptAt ?? now();
    report({ kind: "retrying", date: claimed.date, error, attemptCount: claimed.attemptCount, nextAttemptAt });
  }

  async function runOnce() {
    const time = now();
    const today = time.toZonedDateTimeISO(timeZone).toPlainDate();
    // Only today's notification is sent, so a day missed while stopped is not sent later.
    const sendFrom = today.toZonedDateTime({ timeZone, plainTime: { hour: hourOfDay } }).toInstant();
    if (Temporal.Instant.compare(time, sendFrom) < 0) return;

    const current = await store.find(today);
    let attemptCount: number;
    if (!current) attemptCount = 1;
    else if (current.nextAttemptAt !== null && Temporal.Instant.compare(current.nextAttemptAt, time) <= 0) {
      attemptCount = current.attemptCount + 1;
    } else return;

    // Recorded before Redmine and Discord are asked, so that another process does not send the same day and a crash
    // in between leaves the day to be tried again.
    const nextAttemptAt = time.add(retryDelay(attemptCount));
    const claimed = await store.claim(today, current, { attemptCount, nextAttemptAt }, time);
    if (!claimed) return;

    const until = today.add({ days: daysAhead });
    let list: DueIssueList;
    try {
      list = await redmine.listIssuesDueBy(until.toString());
    } catch (error) {
      await retryLater(claimed, error);
      return;
    }
    if (list.totalCount === 0) {
      await store.complete(claimed, null, now());
      report({ kind: "empty", date: today });
      return;
    }

    let messageId: string;
    try {
      messageId = await send({ today, until, list });
    } catch (error) {
      if (isPermanentSendError(error)) {
        await store.complete(claimed, null, now());
        report({ kind: "abandoned", date: today, reason: "target", attemptCount, error });
        return;
      }
      await retryLater(claimed, error);
      return;
    }
    // Reported before it is recorded, so that the log keeps the message even if the database fails here.
    report({ kind: "sent", date: today, messageId, totalCount: list.totalCount });
    await store.complete(claimed, messageId, now());
  }

  /** Runs once now; does nothing if the previous run has not finished. */
  function tick() {
    running ??= runOnce()
      .catch((error) => report({ kind: "failed", error }))
      .finally(() => {
        running = undefined;
      });
    return running;
  }

  return {
    tick,
    /** Starts the runs; does nothing once stopped, so that a late start cannot outlive a shutdown. */
    start(intervalMs: number) {
      if (timer || stopped) return;
      void tick();
      timer = setInterval(() => void tick(), intervalMs);
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      timer = undefined;
      await running;
    },
  };
}

interface EventLogger {
  info: (fields: object, message: string) => void;
  warn: (fields: object, message: string) => void;
  error: (fields: object, message: string) => void;
}

export interface DueNotificationEventMessages {
  sent: string;
  empty: string;
  retrying: string;
  abandoned: string;
  failed: string;
}

function errorFields(error: unknown, redact: (text: string) => string) {
  if (error instanceof RedmineError) return { status: error.status, detail: error.message };
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return {
    code: typeof code === "number" || typeof code === "string" ? code : undefined,
    detail: redact(error instanceof Error ? error.message : String(error)),
  };
}

export function logDueNotificationEvent(
  event: DueNotificationEvent,
  {
    logger,
    redact,
    reportError,
  }: {
    logger: EventLogger;
    redact: (text: string) => string;
    reportError: (message: string, error: unknown) => void;
  },
  messages: DueNotificationEventMessages,
) {
  if (event.kind === "failed") {
    reportError(messages.failed, event.error);
    return;
  }
  const fields = { notificationDate: event.date.toString() };
  if (event.kind === "sent") {
    logger.info({ ...fields, messageId: event.messageId, totalCount: event.totalCount }, messages.sent);
  } else if (event.kind === "empty") {
    logger.info(fields, messages.empty);
  } else if (event.kind === "retrying") {
    logger.warn(
      {
        ...fields,
        attemptCount: event.attemptCount,
        nextAttemptAt: event.nextAttemptAt.toString(),
        ...errorFields(event.error, redact),
      },
      messages.retrying,
    );
  } else {
    logger.error(
      { ...fields, reason: event.reason, attemptCount: event.attemptCount, ...errorFields(event.error, redact) },
      messages.abandoned,
    );
  }
}
