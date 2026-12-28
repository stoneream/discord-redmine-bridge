import type {
  Attempt,
  AuditUser,
  NewRecurringIssue,
  RecurringIssue,
  RecurringIssueStore,
} from "../src/recurring_issue_repository.ts";

interface StoredIssue extends RecurringIssue {
  deleted: boolean;
  createdUser: AuditUser;
  deletedUser?: AuditUser;
}

/** An in-memory store with the same lock version rules as the MySQL store. */
export class FakeRecurringIssueStore implements RecurringIssueStore {
  readonly rows = new Map<number, StoredIssue>();
  #nextId = 1;

  add(input: NewRecurringIssue, lastScheduledAt: Temporal.Instant) {
    const id = this.#nextId++;
    this.rows.set(id, {
      ...input,
      id,
      lastScheduledAt,
      lastIssueId: null,
      attemptCount: 0,
      nextAttemptAt: null,
      lockVersion: 0,
      deleted: false,
      createdUser: "discord:1",
    });
    return id;
  }

  #toIssue({ deleted: _deleted, createdUser: _createdUser, deletedUser: _deletedUser, ...issue }: StoredIssue) {
    // Temporal values are immutable, so a shallow copy keeps callers from changing the stored row.
    return { ...issue, recurrence: { ...issue.recurrence } };
  }

  async listActive() {
    return [...this.rows.values()].filter((row) => !row.deleted).map((row) => this.#toIssue(row));
  }

  async countActive() {
    return (await this.listActive()).length;
  }

  async insert(input: NewRecurringIssue, actor: AuditUser, now: Temporal.Instant) {
    const id = this.add(input, now);
    const row = this.rows.get(id);
    if (row) row.createdUser = actor;
    return id;
  }

  async softDelete(id: number, actor: AuditUser) {
    const row = this.rows.get(id);
    if (!row || row.deleted) return false;
    Object.assign(row, { deleted: true, deletedUser: actor, lockVersion: row.lockVersion + 1 });
    return true;
  }

  #update(issue: RecurringIssue, change: Partial<RecurringIssue>) {
    const row = this.rows.get(issue.id);
    if (!row || row.deleted || row.lockVersion !== issue.lockVersion) return false;
    Object.assign(row, change, { lockVersion: row.lockVersion + 1 });
    return true;
  }

  async claim(issue: RecurringIssue, { scheduledAt, attemptCount, nextAttemptAt }: Attempt, _now?: Temporal.Instant) {
    if (this.#update(issue, { lastScheduledAt: scheduledAt, attemptCount, nextAttemptAt })) {
      return {
        ...issue,
        lastScheduledAt: scheduledAt,
        attemptCount,
        nextAttemptAt,
        lockVersion: issue.lockVersion + 1,
      };
    }
  }

  async complete(claimed: RecurringIssue, issueId: number | null) {
    this.#update(claimed, {
      attemptCount: 0,
      nextAttemptAt: null,
      ...(issueId === null ? {} : { lastIssueId: issueId }),
    });
  }
}
