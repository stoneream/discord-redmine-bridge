const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const PROJECT_PAGE_SIZE = 100;
const MAX_VALIDATION_ERRORS = 5;

export interface RedmineProject {
  id: string;
  name: string;
}

interface ProjectPage {
  offset?: number;
  total_count?: number;
  projects?: Array<{
    id?: number;
    name?: string;
    status?: number;
    enabled_modules?: Array<{ name?: string }>;
  }>;
}

export interface DueIssue {
  id: number;
  subject: string;
  projectName: string;
  /** YYYY-MM-DD */
  dueDate: string;
  assigneeName: string | null;
}

export interface DueIssueList {
  /** The first issues in order of due date and id; fewer than `totalCount` when there are more than a page. */
  issues: DueIssue[];
  totalCount: number;
  /** The same list in Redmine's web interface. */
  url: string;
}

interface IssuePage {
  total_count?: number;
  issues?: Array<{
    id?: number;
    subject?: string;
    due_date?: string;
    project?: { name?: string };
    assigned_to?: { name?: string };
  }>;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class RedmineError extends Error {
  readonly status?: number;
  readonly validationErrors?: readonly string[];

  constructor(message: string, status?: number, validationErrors?: readonly string[]) {
    super(message);
    this.status = status;
    this.validationErrors = validationErrors;
  }
}

function isPositiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.body) throw new RedmineError("Redmine の応答が空です。");

  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) throw new RedmineError("Redmine の応答が大きすぎます。");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
}

async function readValidationErrors(response: Response) {
  // A response that already returned 422 still confirms rejection if its details cannot be read.
  const data = await readJson(response).catch(() => undefined);
  if (!data || typeof data !== "object" || !("errors" in data) || !Array.isArray(data.errors)) return;

  const errors: string[] = [];
  for (const message of data.errors) {
    if (typeof message !== "string" || !message.trim()) continue;
    errors.push(message);
    if (errors.length === MAX_VALIDATION_ERRORS) break;
  }
  if (errors.length > 0) return errors;
}

export class RedmineClient {
  readonly #baseUrl: URL;
  readonly #apiKey: string;

  constructor(baseUrl: URL, apiKey: string) {
    this.#baseUrl = baseUrl;
    this.#apiKey = apiKey;
  }

  async loadProjects(): Promise<RedmineProject[]> {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const projects = new Map<string, RedmineProject>();
    let offset = 0;
    let total: number | undefined;
    do {
      const path = `projects.json?include=enabled_modules&limit=${PROJECT_PAGE_SIZE}&offset=${offset}`;
      const page = (await this.#request(path, { signal })) as ProjectPage | null;
      total = page?.total_count;
      if (
        !Array.isArray(page?.projects) ||
        page.offset !== offset ||
        typeof total !== "number" ||
        !Number.isSafeInteger(total) ||
        total < 0 ||
        (offset < total && page.projects.length === 0)
      ) {
        throw new RedmineError("Redmine のプロジェクト一覧の応答が不正です。");
      }
      for (const project of page.projects) {
        if (
          !isPositiveId(project?.id) ||
          typeof project.name !== "string" ||
          !project.name.trim() ||
          project.status !== 1 ||
          !Array.isArray(project.enabled_modules) ||
          !project.enabled_modules.some((module) => module?.name === "issue_tracking")
        )
          continue;

        const id = String(project.id);
        projects.set(id, { id, name: project.name.trim() });
      }
      offset += page.projects.length;
    } while (offset < total);

    return [...projects.values()];
  }

  async createIssue(projectId: string, subject: string) {
    const data = (await this.#request("issues.json", {
      body: { issue: { project_id: Number(projectId), subject } },
    })) as { issue?: { id?: number } } | null;
    const id = data?.issue?.id;
    if (!isPositiveId(id)) {
      throw new RedmineError("Redmine の応答からチケットIDを確認できません。");
    }
    return { id, url: new URL(`issues/${id}`, this.#baseUrl).href };
  }

  /**
   * The ticket this account created in the project with exactly this subject at or after `createdSince`, if any.
   * Used before trying a creation again, since a failed request may still have created the ticket.
   */
  async findCreatedIssue(projectId: string, subject: string, createdSince: Temporal.Instant) {
    const query = new URLSearchParams({
      project_id: projectId,
      author_id: "me",
      status_id: "*",
      created_on: `>=${createdSince.toString({ smallestUnit: "second", roundingMode: "floor" })}`,
      // Redmine matches a substring; the exact subject and project are compared below.
      subject: `~${subject}`,
      sort: "id",
      limit: String(PROJECT_PAGE_SIZE),
    });
    const data = (await this.#request(`issues.json?${query}`)) as {
      issues?: Array<{ id?: number; subject?: string; project?: { id?: number } }>;
    } | null;
    if (!Array.isArray(data?.issues)) throw new RedmineError("Redmine のチケット一覧の応答が不正です。");
    const issue = data.issues.find(
      (candidate) =>
        isPositiveId(candidate?.id) && candidate.subject === subject && String(candidate.project?.id) === projectId,
    );
    if (issue && isPositiveId(issue.id))
      return { id: issue.id, url: new URL(`issues/${issue.id}`, this.#baseUrl).href };
  }

  /**
   * The open issues this account can see that are due on or before `date` (YYYY-MM-DD), earliest first.
   * Only the first page is read: a notification shows fewer issues than a page holds, and counts the rest.
   */
  async listIssuesDueBy(date: string): Promise<DueIssueList> {
    if (!DATE_PATTERN.test(date)) throw new RedmineError("期日の形式が不正です。");
    const query = new URLSearchParams({
      status_id: "open",
      due_date: `<=${date}`,
      sort: "due_date,id",
      limit: String(PROJECT_PAGE_SIZE),
    });
    const page = (await this.#request(`issues.json?${query}`)) as IssuePage | null;
    const total = page?.total_count;
    if (!Array.isArray(page?.issues) || typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) {
      throw new RedmineError("Redmine のチケット一覧の応答が不正です。");
    }
    const issues: DueIssue[] = [];
    for (const issue of page.issues) {
      if (
        !isPositiveId(issue?.id) ||
        typeof issue.subject !== "string" ||
        typeof issue.due_date !== "string" ||
        !DATE_PATTERN.test(issue.due_date) ||
        typeof issue.project?.name !== "string"
      )
        continue;
      const assigneeName = issue.assigned_to?.name;
      issues.push({
        id: issue.id,
        subject: issue.subject,
        projectName: issue.project.name,
        dueDate: issue.due_date,
        assigneeName: typeof assigneeName === "string" && assigneeName.trim() ? assigneeName : null,
      });
    }
    return { issues, totalCount: Math.max(total, issues.length), url: this.#dueIssueListUrl(date) };
  }

  #dueIssueListUrl(date: string) {
    const query = new URLSearchParams([
      ["set_filter", "1"],
      ["f[]", "status_id"],
      ["op[status_id]", "o"],
      ["f[]", "due_date"],
      ["op[due_date]", "<="],
      ["v[due_date][]", date],
      ["sort", "due_date,id"],
    ]);
    return new URL(`issues?${query}`, this.#baseUrl).href;
  }

  async #request(
    path: string,
    { body, signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS) }: { body?: object; signal?: AbortSignal } = {},
  ): Promise<unknown> {
    const headers: Record<string, string> = { Accept: "application/json", "X-Redmine-API-Key": this.#apiKey };
    if (body) headers["Content-Type"] = "application/json";

    try {
      const response = await fetch(new URL(path, this.#baseUrl), {
        method: body ? "POST" : "GET",
        headers,
        body: body && JSON.stringify(body),
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        const message = `Redmine が HTTP ${response.status} を返しました。`;
        if (body && response.status === 422) {
          throw new RedmineError(message, response.status, await readValidationErrors(response));
        }
        await response.body?.cancel().catch(() => undefined);
        throw new RedmineError(message, response.status);
      }

      return await readJson(response);
    } catch (error) {
      if (error instanceof RedmineError) throw error;
      throw new RedmineError("Redmine との通信に失敗した。もしくは、応答が不正です。");
    }
  }
}
