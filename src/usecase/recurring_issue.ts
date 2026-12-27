import { randomUUID } from "node:crypto";
import { isValidRecurrence, nextOccurrence, type Frequency, type Recurrence } from "../recurrence.ts";
import type { RedmineClient, RedmineProject } from "../redmine.ts";
import type { AuditUser, RecurringIssue, RecurringIssueStore } from "../recurring_issue_repository.ts";
import { MAX_SUBJECT_LENGTH, type ProjectPage } from "./ticket.ts";

export const MAX_RECURRING_ISSUES = 20;

const FORM_LIFETIME_MS = 10 * 60 * 1000;
const MAX_OPEN_FORMS = 1000;

interface FormOwner {
  userId: string;
  channelId: string | null;
}

interface AddForm extends FormOwner {
  projects: RedmineProject[];
  expiresAt: number;
  project?: RedmineProject;
  modal?: { nonce: string; frequency: Frequency };
}

export interface RecurringIssueInput {
  subject: string | undefined;
  dayOfWeek?: string;
  dayOfMonth?: string;
  hourOfDay: string | undefined;
}

type ListResult = { kind: "ready"; issues: RecurringIssue[] } | { kind: "unavailable"; error: unknown };

type BeginAddResult =
  | { kind: "ready"; page: ProjectPage }
  | { kind: "full" }
  | { kind: "empty" }
  | { kind: "busy" }
  | { kind: "unavailable"; error: unknown };

type SubmitResult =
  | { kind: "invalidForm" }
  | { kind: "invalidInput" }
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

function parseInteger(value: string | undefined, min: number, max: number) {
  const text = value?.trim();
  if (!text || !/^\d{1,2}$/.test(text)) return;
  const number = Number(text);
  if (number >= min && number <= max) return number;
}

function toRecurrence(frequency: Frequency, input: RecurringIssueInput, timeZone: string): Recurrence | undefined {
  const hourOfDay = parseInteger(input.hourOfDay, 0, 23);
  if (hourOfDay === undefined) return;
  let recurrence: Recurrence | undefined;
  if (frequency === "DAILY") {
    recurrence = { frequency, hourOfDay, timeZone };
  } else if (frequency === "WEEKLY") {
    const dayOfWeek = parseInteger(input.dayOfWeek, 1, 7);
    if (dayOfWeek !== undefined) recurrence = { frequency, dayOfWeek, hourOfDay, timeZone };
  } else {
    const dayOfMonth = parseInteger(input.dayOfMonth, 1, 31);
    if (dayOfMonth !== undefined) recurrence = { frequency, dayOfMonth, hourOfDay, timeZone };
  }
  if (recurrence && isValidRecurrence(recurrence)) return recurrence;
}

export function normalizeSubject(value: string | undefined) {
  const subject = value?.trim();
  if (subject && [...subject].length <= MAX_SUBJECT_LENGTH && !/[\r\n]/.test(subject)) return subject;
}

export function createRecurringIssueUseCase({
  store,
  redmine,
  timeZone,
  projectsPerPage,
  now = Temporal.Now.instant,
}: {
  store: RecurringIssueStore;
  redmine: Pick<RedmineClient, "loadProjects">;
  timeZone: string;
  projectsPerPage: number;
  now?: () => Temporal.Instant;
}) {
  const openForms = new Map<string, AddForm>();
  // Serializes the count check and the insert, so that concurrent registrations cannot pass the limit together.
  let registration = Promise.resolve();

  function projectPage(projects: RedmineProject[], index: number): ProjectPage {
    const start = index * projectsPerPage;
    return {
      index,
      pageCount: Math.ceil(projects.length / projectsPerPage),
      projects: projects.slice(start, start + projectsPerPage),
    };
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

  async function beginAdd(id: string, owner: FormOwner): Promise<BeginAddResult> {
    let projects: RedmineProject[];
    try {
      if ((await store.countActive()) >= MAX_RECURRING_ISSUES) return { kind: "full" };
      projects = await redmine.loadProjects();
    } catch (error) {
      return { kind: "unavailable", error };
    }
    if (projects.length === 0) return { kind: "empty" };

    const time = Date.now();
    for (const [formId, form] of openForms) {
      if (form.expiresAt <= time) openForms.delete(formId);
    }
    if (openForms.size >= MAX_OPEN_FORMS || openForms.has(id)) return { kind: "busy" };
    openForms.set(id, { ...owner, projects, expiresAt: time + FORM_LIFETIME_MS });
    return { kind: "ready", page: projectPage(projects, 0) };
  }

  function getProjectPage(id: string, owner: FormOwner, index: number) {
    const form = findForm(id, owner);
    if (!form || !Number.isSafeInteger(index) || index < 0 || index * projectsPerPage >= form.projects.length) return;
    return projectPage(form.projects, index);
  }

  function selectProject(id: string, owner: FormOwner, projectId: string) {
    const form = findForm(id, owner);
    const project = form?.projects.find((candidate) => candidate.id === projectId);
    if (!form || !project) return;
    form.project = project;
    form.modal = undefined;
    return project;
  }

  function beginForm(id: string, owner: FormOwner, frequency: Frequency) {
    const form = findForm(id, owner);
    if (!form?.project) return;
    // Only the most recently opened form can be submitted.
    form.modal = { nonce: randomUUID(), frequency };
    return form.modal.nonce;
  }

  async function submit(
    id: string,
    owner: FormOwner,
    nonce: string,
    input: RecurringIssueInput,
    actor: AuditUser,
    acknowledge: () => Promise<unknown>,
  ): Promise<SubmitResult> {
    const form = findForm(id, owner);
    const { project, modal } = form ?? {};
    if (!form || !project || modal?.nonce !== nonce) return { kind: "invalidForm" };

    const subject = normalizeSubject(input.subject);
    const recurrence = toRecurrence(modal.frequency, input, timeZone);
    if (!subject || !recurrence) return { kind: "invalidInput" };

    openForms.delete(id);
    await acknowledge();
    const result = registration.then(async (): Promise<SubmitResult> => {
      try {
        if ((await store.countActive()) >= MAX_RECURRING_ISSUES) return { kind: "full" };
        const registeredAt = now();
        const insertedId = await store.insert(
          { projectId: project.id, projectName: project.name, subject, recurrence },
          actor,
          registeredAt,
        );
        return {
          kind: "created",
          id: insertedId,
          project,
          subject,
          recurrence,
          nextAt: nextOccurrence(recurrence, registeredAt),
        };
      } catch (error) {
        return { kind: "failed", error };
      }
    });
    registration = result.then(() => undefined);
    return result;
  }

  async function remove(id: number, actor: AuditUser) {
    return store.softDelete(id, actor, now());
  }

  return { list, beginAdd, getProjectPage, selectProject, beginForm, submit, remove };
}
