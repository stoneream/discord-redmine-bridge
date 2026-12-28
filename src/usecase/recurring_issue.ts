import { isValidRecurrence, nextOccurrence, type Recurrence } from "../recurrence.ts";
import type { RedmineClient, RedmineProject } from "../redmine.ts";
import type { AuditUser, RecurringIssue, RecurringIssueStore } from "../recurring_issue_repository.ts";
import { MAX_SUBJECT_LENGTH } from "./ticket.ts";

export const MAX_RECURRING_ISSUES = 20;
// Discord allows 25 options in a select menu.
export const MAX_FORM_PROJECTS = 25;

const FORM_LIFETIME_MS = 15 * 60 * 1000;
const MAX_OPEN_FORMS = 1000;
const PROJECT_CACHE_TTL_MS = 60 * 1000;
// Discord requires the modal within 3 seconds of the interaction, so what it needs is awaited only this long.
const FORM_WAIT_MS = 2000;

/** A schedule option value: DAILY, WEEKLY_1 (Monday) to WEEKLY_7 (Sunday), or MONTHLY. */
export const SCHEDULES = [
  "DAILY",
  "WEEKLY_1",
  "WEEKLY_2",
  "WEEKLY_3",
  "WEEKLY_4",
  "WEEKLY_5",
  "WEEKLY_6",
  "WEEKLY_7",
  "MONTHLY",
] as const;
export type Schedule = (typeof SCHEDULES)[number];

interface FormOwner {
  userId: string;
  channelId: string | null;
}

/** The values a user entered, kept to fill the form again after a mistake. */
export interface RecurringIssueInput {
  projectId?: string;
  subject?: string;
  schedule?: string;
  dayOfMonth?: string;
  hourOfDay?: string;
}

interface OpenForm extends FormOwner {
  expiresAt: number;
  submitting: boolean;
  draft?: RecurringIssueInput;
}

export type InputError =
  "project" | "subject" | "schedule" | "dayOfMonthRequired" | "dayOfMonthInvalid" | "dayOfMonthUnexpected" | "hour";

type ListResult = { kind: "ready"; issues: RecurringIssue[] } | { kind: "unavailable"; error: unknown };

export type FormResult =
  | { kind: "ready"; projects: RedmineProject[]; draft?: RecurringIssueInput }
  | { kind: "invalidForm" }
  | { kind: "full" }
  | { kind: "empty" }
  | { kind: "tooManyProjects" }
  | { kind: "busy" }
  | { kind: "unavailable"; error: unknown };

type SubmitResult =
  | { kind: "invalidForm" }
  | { kind: "invalidInput"; error: InputError }
  | { kind: "full" }
  | {
      kind: "created";
      id: number;
      project: RedmineProject;
      subject: string;
      recurrence: Recurrence;
      nextAt: Temporal.Instant;
    }
  | { kind: "failed"; error: unknown };

class FormDeadlineError extends Error {}

/** Settles like `promise`, or rejects after `ms`; a later failure of `promise` is then ignored. */
async function withDeadline<T>(promise: Promise<T>, ms: number, message: string) {
  promise.catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new FormDeadlineError(message)), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function parseInteger(value: string | undefined, min: number, max: number) {
  const text = value?.trim();
  if (!text || !/^\d{1,2}$/.test(text)) return;
  const number = Number(text);
  if (number >= min && number <= max) return number;
}

export function normalizeSubject(value: string | undefined) {
  const subject = value?.trim();
  if (subject && [...subject].length <= MAX_SUBJECT_LENGTH && !/[\r\n]/.test(subject)) return subject;
}

function isSchedule(value: unknown): value is Schedule {
  return SCHEDULES.includes(value as Schedule);
}

function toRecurrence(input: RecurringIssueInput, timeZone: string): Recurrence | InputError {
  const { schedule } = input;
  if (!isSchedule(schedule)) return "schedule";
  const hourOfDay = parseInteger(input.hourOfDay, 0, 23);
  if (hourOfDay === undefined) return "hour";

  const dayText = input.dayOfMonth?.trim() ?? "";
  let recurrence: Recurrence;
  if (schedule === "MONTHLY") {
    if (!dayText) return "dayOfMonthRequired";
    const dayOfMonth = parseInteger(dayText, 1, 31);
    if (dayOfMonth === undefined) return "dayOfMonthInvalid";
    recurrence = { frequency: "MONTHLY", dayOfMonth, hourOfDay, timeZone };
  } else {
    // A day entered for another schedule is likely a mistaken schedule, so it is pointed out rather than ignored.
    if (dayText) return "dayOfMonthUnexpected";
    recurrence =
      schedule === "DAILY"
        ? { frequency: "DAILY", hourOfDay, timeZone }
        : { frequency: "WEEKLY", dayOfWeek: Number(schedule.slice("WEEKLY_".length)), hourOfDay, timeZone };
  }
  return isValidRecurrence(recurrence) ? recurrence : "schedule";
}

export function createRecurringIssueUseCase({
  store,
  redmine,
  timeZone,
  now = Temporal.Now.instant,
}: {
  store: RecurringIssueStore;
  redmine: Pick<RedmineClient, "loadProjects">;
  timeZone: string;
  now?: () => Temporal.Instant;
}) {
  const openForms = new Map<string, OpenForm>();
  let cachedProjects: { projects: RedmineProject[]; loadedAt: number } | undefined;
  let pendingProjects: Promise<RedmineProject[]> | undefined;
  // Serializes the count check and the insert, so that concurrent registrations cannot pass the limit together.
  let registration = Promise.resolve();

  function refreshProjects() {
    if (!pendingProjects) {
      pendingProjects = redmine
        .loadProjects()
        .then((projects) => {
          cachedProjects = { projects, loadedAt: Date.now() };
          return projects;
        })
        .finally(() => {
          pendingProjects = undefined;
        });
      // A load that outlives a caller's wait is not awaited by anyone; its failure is reported to later callers.
      pendingProjects.catch(() => {});
    }
    return pendingProjects;
  }

  /** The project list, waiting at most `waitMs` for a fresh one before falling back to the cached one. */
  async function loadProjects(waitMs?: number) {
    if (cachedProjects && Date.now() - cachedProjects.loadedAt < PROJECT_CACHE_TTL_MS) return cachedProjects.projects;
    const loading = refreshProjects();
    try {
      if (waitMs === undefined) return await loading;
      return await withDeadline(loading, waitMs, "Redmine のプロジェクト一覧の取得がタイムアウトしました。");
    } catch (error) {
      if (cachedProjects) return cachedProjects.projects;
      throw error;
    }
  }

  function findForm(id: string, owner: FormOwner) {
    const form = openForms.get(id);
    if (form?.userId === owner.userId && form.channelId === owner.channelId && form.expiresAt > Date.now()) {
      return form;
    }
  }

  async function list(): Promise<ListResult> {
    try {
      return { kind: "ready", issues: await store.listActive() };
    } catch (error) {
      return { kind: "unavailable", error };
    }
  }

  async function formProjects(): Promise<FormResult> {
    let projects: RedmineProject[];
    try {
      const [count, loaded] = await Promise.all([
        withDeadline(store.countActive(), FORM_WAIT_MS, "登録件数の確認がタイムアウトしました。"),
        loadProjects(FORM_WAIT_MS),
      ]);
      if (count >= MAX_RECURRING_ISSUES) return { kind: "full" };
      projects = loaded;
    } catch (error) {
      return { kind: "unavailable", error };
    }
    if (projects.length === 0) return { kind: "empty" };
    if (projects.length > MAX_FORM_PROJECTS) return { kind: "tooManyProjects" };
    return { kind: "ready", projects };
  }

  /** Prepares a new form; `id` must be unique, such as the id of the interaction that opens it. */
  async function openForm(id: string, owner: FormOwner): Promise<FormResult> {
    const result = await formProjects();
    if (result.kind !== "ready") return result;

    const time = Date.now();
    for (const [formId, form] of openForms) {
      if (form.expiresAt <= time) openForms.delete(formId);
    }
    if (openForms.size >= MAX_OPEN_FORMS || openForms.has(id)) return { kind: "busy" };
    openForms.set(id, { ...owner, expiresAt: time + FORM_LIFETIME_MS, submitting: false });
    return result;
  }

  /** Opens a form again with the values of its rejected submission. */
  async function reopenForm(id: string, owner: FormOwner): Promise<FormResult> {
    const form = findForm(id, owner);
    if (!form?.draft || form.submitting) return { kind: "invalidForm" };
    const result = await formProjects();
    if (result.kind !== "ready") return result;
    form.expiresAt = Date.now() + FORM_LIFETIME_MS;
    return { ...result, draft: form.draft };
  }

  async function submit(
    id: string,
    owner: FormOwner,
    input: RecurringIssueInput,
    actor: AuditUser,
    acknowledge: () => Promise<unknown>,
  ): Promise<SubmitResult> {
    const form = findForm(id, owner);
    if (!form || form.submitting) return { kind: "invalidForm" };
    form.submitting = true;
    let keepForm = false;
    try {
      await acknowledge();
      const reject = (error: InputError): SubmitResult => {
        // Keeps the values, so that the form can be opened again with them.
        form.draft = input;
        keepForm = true;
        return { kind: "invalidInput", error };
      };

      const subject = normalizeSubject(input.subject);
      if (!subject) return reject("subject");
      const recurrence = toRecurrence(input, timeZone);
      if (typeof recurrence === "string") return reject(recurrence);
      let project: RedmineProject | undefined;
      try {
        project = (await loadProjects()).find((candidate) => candidate.id === input.projectId);
      } catch (error) {
        return { kind: "failed", error };
      }
      if (!project) return reject("project");
      const selected = project;

      const result = registration.then(async (): Promise<SubmitResult> => {
        try {
          if ((await store.countActive()) >= MAX_RECURRING_ISSUES) return { kind: "full" };
          const registeredAt = now();
          const insertedId = await store.insert(
            { projectId: selected.id, projectName: selected.name, subject, recurrence },
            actor,
            registeredAt,
          );
          return {
            kind: "created",
            id: insertedId,
            project: selected,
            subject,
            recurrence,
            nextAt: nextOccurrence(recurrence, registeredAt),
          };
        } catch (error) {
          return { kind: "failed", error };
        }
      });
      registration = result.then(() => undefined);
      return await result;
    } finally {
      form.submitting = false;
      if (!keepForm && openForms.get(id) === form) openForms.delete(id);
    }
  }

  async function remove(id: number, actor: AuditUser) {
    return store.softDelete(id, actor, now());
  }

  return { list, openForm, reopenForm, submit, remove };
}
