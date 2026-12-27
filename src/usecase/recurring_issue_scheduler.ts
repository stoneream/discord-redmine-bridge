import { latestOccurrence } from "../recurrence.ts";
import { RedmineError, type RedmineClient } from "../redmine.ts";
import type { RecurringIssue, RecurringIssueStore } from "../recurring_issue_repository.ts";

export type RecurringIssueEvent =
  | { kind: "created"; issue: RecurringIssue; scheduledAt: Temporal.Instant; issueId: number }
  | { kind: "rejected" | "uncertain"; issue: RecurringIssue; scheduledAt: Temporal.Instant; error: RedmineError }
  | { kind: "failed"; issue?: RecurringIssue; error: unknown };

interface SchedulerDependencies {
  store: RecurringIssueStore;
  redmine: Pick<RedmineClient, "createIssue">;
  report: (event: RecurringIssueEvent) => void;
  now?: () => Temporal.Instant;
}

// Rejections that would repeat on every attempt; the creation time is skipped instead of retried.
function isRejection(error: RedmineError) {
  return error.status === 401 || error.status === 403 || error.status === 404 || error.status === 422;
}

export function createRecurringIssueScheduler({
  store,
  redmine,
  report,
  now = Temporal.Now.instant,
}: SchedulerDependencies) {
  let running: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;

  async function processIssue(issue: RecurringIssue) {
    const scheduledAt = latestOccurrence(issue.recurrence, now());
    if (Temporal.Instant.compare(scheduledAt, issue.lastScheduledAt) <= 0) return;

    // Claim the creation time first, so that another process or a later run does not create the same ticket.
    const claimed = await store.claim(issue, scheduledAt, now());
    if (!claimed) return;

    let issueId: number;
    try {
      ({ id: issueId } = await redmine.createIssue(issue.projectId, issue.subject));
    } catch (error) {
      if (error instanceof RedmineError && isRejection(error)) {
        report({ kind: "rejected", issue, scheduledAt, error });
        return;
      }
      // The ticket may or may not exist; retrying risks a duplicate, but not retrying would skip it on every outage.
      await store.release(claimed, issue.lastScheduledAt, now());
      if (error instanceof RedmineError) report({ kind: "uncertain", issue, scheduledAt, error });
      else report({ kind: "failed", issue, error });
      return;
    }
    report({ kind: "created", issue, scheduledAt, issueId });
    await store.recordIssue(claimed, issueId, now());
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
    start(intervalMs: number) {
      if (timer) return;
      void tick();
      timer = setInterval(() => void tick(), intervalMs);
    },
    async stop() {
      clearInterval(timer);
      timer = undefined;
      await running;
    },
  };
}

export function logRecurringIssueEvent(
  event: RecurringIssueEvent,
  {
    logger,
    redact,
    reportError,
  }: {
    logger: { info: (fields: object, message: string) => void; error: (fields: object, message: string) => void };
    redact: (text: string, ...sensitiveValues: string[]) => string;
    reportError: (message: string, error: unknown) => void;
  },
  messages: { created: string; rejected: string; uncertain: string; failed: string },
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
  if (event.kind === "created") {
    logger.info({ ...fields, issueId: event.issueId }, messages.created);
    return;
  }
  const { error } = event;
  logger.error(
    {
      ...fields,
      status: error.status,
      detail: error.message,
      validationErrors: error.validationErrors?.map((message) => redact(message, event.issue.subject)),
    },
    event.kind === "rejected" ? messages.rejected : messages.uncertain,
  );
}
