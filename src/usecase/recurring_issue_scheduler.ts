import { latestOccurrence } from "../recurrence.ts";
import { RedmineError, type RedmineClient } from "../redmine.ts";
import type { RecurringIssue, RecurringIssueStore } from "../recurring_issue_repository.ts";

/** Attempts for one creation time, including the first; about 4 hours with the delays below. */
export const MAX_ATTEMPTS = 10;
const MAX_RETRY_DELAY_MINUTES = 60;

interface Slot {
  issue: RecurringIssue;
  scheduledAt: Temporal.Instant;
}

export type RecurringIssueEvent =
  | (Slot & { kind: "created"; issueId: number })
  | (Slot & { kind: "found"; issueId: number })
  | (Slot & { kind: "rejected"; error: RedmineError })
  | (Slot & { kind: "retrying"; error: unknown; attemptCount: number; nextAttemptAt: Temporal.Instant })
  | (Slot & { kind: "abandoned"; reason: "attempts" | "superseded"; attemptCount: number; error?: unknown })
  | { kind: "failed"; issue?: RecurringIssue; error: unknown };

interface SchedulerDependencies {
  store: RecurringIssueStore;
  redmine: Pick<RedmineClient, "createIssue" | "findCreatedIssue">;
  report: (event: RecurringIssueEvent) => void;
  now?: () => Temporal.Instant;
}

// Rejections that would repeat on every attempt; the creation time is skipped instead of retried.
function isRejection(error: unknown): error is RedmineError {
  return (
    error instanceof RedmineError &&
    (error.status === 401 || error.status === 403 || error.status === 404 || error.status === 422)
  );
}

/** The wait after attempt `attemptCount` fails: 1, 2, 4, ... minutes, up to an hour. */
export function retryDelay(attemptCount: number) {
  return Temporal.Duration.from({ minutes: Math.min(2 ** (attemptCount - 1), MAX_RETRY_DELAY_MINUTES) });
}

export function createRecurringIssueScheduler({
  store,
  redmine,
  report,
  now = Temporal.Now.instant,
}: SchedulerDependencies) {
  let running: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  async function retryLater(claimed: RecurringIssue, error: unknown) {
    const slot = { issue: claimed, scheduledAt: claimed.lastScheduledAt };
    if (claimed.attemptCount >= MAX_ATTEMPTS) {
      await store.complete(claimed, null, now());
      report({ ...slot, kind: "abandoned", reason: "attempts", attemptCount: claimed.attemptCount, error });
      return;
    }
    // The claim already set the next attempt time.
    const nextAttemptAt = claimed.nextAttemptAt ?? now();
    report({ ...slot, kind: "retrying", error, attemptCount: claimed.attemptCount, nextAttemptAt });
  }

  async function processIssue(issue: RecurringIssue) {
    const time = now();
    const latest = latestOccurrence(issue.recurrence, time);
    let scheduledAt: Temporal.Instant;
    let attemptCount: number;
    if (Temporal.Instant.compare(latest, issue.lastScheduledAt) > 0) {
      if (issue.attemptCount > 0) {
        // Only the latest creation time is made, so a newer one replaces one still being retried.
        report({
          issue,
          scheduledAt: issue.lastScheduledAt,
          kind: "abandoned",
          reason: "superseded",
          attemptCount: issue.attemptCount,
        });
      }
      scheduledAt = latest;
      attemptCount = 1;
    } else if (
      issue.attemptCount > 0 &&
      issue.nextAttemptAt !== null &&
      Temporal.Instant.compare(issue.nextAttemptAt, time) <= 0
    ) {
      scheduledAt = issue.lastScheduledAt;
      attemptCount = issue.attemptCount + 1;
    } else {
      return;
    }

    // Recorded before the request, so that another process does not make the same attempt and a crash during the
    // request leaves the creation time to be tried again.
    const nextAttemptAt = time.add(retryDelay(attemptCount));
    const claimed = await store.claim(issue, { scheduledAt, attemptCount, nextAttemptAt }, time);
    if (!claimed) return;
    const slot = { issue: claimed, scheduledAt };

    if (attemptCount > 1) {
      // An earlier attempt may have created the ticket even though its request failed.
      let existing: { id: number } | undefined;
      try {
        existing = await redmine.findCreatedIssue(issue.projectId, issue.subject, scheduledAt);
      } catch (error) {
        await retryLater(claimed, error);
        return;
      }
      if (existing) {
        report({ ...slot, kind: "found", issueId: existing.id });
        await store.complete(claimed, existing.id, now());
        return;
      }
    }

    let issueId: number;
    try {
      ({ id: issueId } = await redmine.createIssue(issue.projectId, issue.subject));
    } catch (error) {
      if (isRejection(error)) {
        report({ ...slot, kind: "rejected", error });
        await store.complete(claimed, null, now());
        return;
      }
      await retryLater(claimed, error);
      return;
    }
    // Reported before it is recorded, so that the log keeps the creation even if the database fails here.
    report({ ...slot, kind: "created", issueId });
    await store.complete(claimed, issueId, now());
  }

  async function runOnce() {
    let issues: RecurringIssue[];
    try {
      issues = await store.listActive();
    } catch (error) {
      report({ kind: "failed", error });
      return;
    }
    for (const issue of issues) {
      try {
        await processIssue(issue);
      } catch (error) {
        report({ kind: "failed", issue, error });
      }
    }
  }

  /** Runs once now; does nothing if the previous run has not finished. */
  function tick() {
    running ??= runOnce().finally(() => {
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

export interface EventMessages {
  created: string;
  found: string;
  rejected: string;
  retrying: string;
  abandoned: string;
  failed: string;
}

function errorFields(error: unknown, subject: string, redact: (text: string, ...values: string[]) => string) {
  if (error instanceof RedmineError) {
    return {
      status: error.status,
      detail: error.message,
      // Redmine may quote the subject, which users wrote and which is kept out of the logs.
      validationErrors: error.validationErrors?.map((message) => redact(message, subject)),
    };
  }
  return { detail: redact(error instanceof Error ? error.message : String(error), subject) };
}

export function logRecurringIssueEvent(
  event: RecurringIssueEvent,
  {
    logger,
    redact,
    reportError,
  }: {
    logger: EventLogger;
    redact: (text: string, ...sensitiveValues: string[]) => string;
    reportError: (message: string, error: unknown) => void;
  },
  messages: EventMessages,
) {
  if (event.kind === "failed") {
    if (event.issue) logger.error({ recurringIssueId: event.issue.id }, messages.failed);
    reportError(messages.failed, event.error);
    return;
  }
  const fields = {
    recurringIssueId: event.issue.id,
    projectId: event.issue.projectId,
    scheduledAt: event.scheduledAt.toString(),
  };
  const subject = event.issue.subject;
  if (event.kind === "created" || event.kind === "found") {
    logger.info({ ...fields, issueId: event.issueId }, messages[event.kind]);
  } else if (event.kind === "rejected") {
    logger.error({ ...fields, ...errorFields(event.error, subject, redact) }, messages.rejected);
  } else if (event.kind === "retrying") {
    logger.warn(
      {
        ...fields,
        attemptCount: event.attemptCount,
        nextAttemptAt: event.nextAttemptAt.toString(),
        ...errorFields(event.error, subject, redact),
      },
      messages.retrying,
    );
  } else {
    const detail = event.error === undefined ? {} : errorFields(event.error, subject, redact);
    logger.error({ ...fields, reason: event.reason, attemptCount: event.attemptCount, ...detail }, messages.abandoned);
  }
}
