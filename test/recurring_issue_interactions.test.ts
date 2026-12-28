import assert from "node:assert/strict";
import { mock, test } from "node:test";
import {
  ComponentType,
  MessageFlags,
  type APIModalInteractionResponseCallbackData,
  type Interaction,
  type InteractionEditReplyOptions,
  type InteractionReplyOptions,
  type InteractionUpdateOptions,
  type ModalBuilder,
} from "discord.js";
import { logger } from "../src/logger.ts";
import { recurringMessages } from "../src/message_const.ts";
import type { RedmineProject } from "../src/redmine.ts";
import {
  createRecurringIssueInteractionHandler,
  isRecurringIssueInteraction,
  recurringCommand,
  recurringListCommand,
} from "../src/server/recurring_issue_interactions.ts";
import { MAX_FORM_PROJECTS, MAX_RECURRING_ISSUES } from "../src/usecase/recurring_issue.ts";
import { FakeRecurringIssueStore } from "./fake_recurring_issue_store.ts";

const timeZone = "Asia/Tokyo";
// 2027-01-06 is a Wednesday.
const now = Temporal.PlainDateTime.from("2027-01-06T12:00:00").toZonedDateTime(timeZone).toInstant();
const projects: RedmineProject[] = [
  { id: "5", name: "運用" },
  { id: "6", name: "開発" },
];

type Kind = "command" | "button" | "select" | "modal";
type Response = InteractionReplyOptions | InteractionEditReplyOptions | InteractionUpdateOptions;
type Handle = (interaction: Interaction) => Promise<void>;

function fakeInteraction(kind: Kind, id: string, customId = "", commandName = recurringListCommand.name) {
  const interaction = {
    id,
    guildId: "123456789012345678",
    channelId: "channel",
    user: { id: "4242" },
    token: "test-interaction-token",
    commandName,
    customId,
    values: [] as string[],
    deferred: false,
    replied: false,
    fields: {
      getTextInputValue: (_customId: string): string => "",
      getStringSelectValues: (_customId: string): readonly string[] => [],
    },
    isChatInputCommand: () => kind === "command",
    isButton: () => kind === "button",
    isStringSelectMenu: () => kind === "select",
    isModalSubmit: () => kind === "modal",
    isRepliable: () => true,
    showModal: mock.fn(async (modal: ModalBuilder) => modal.toJSON()),
    reply: mock.fn(async (response: InteractionReplyOptions) => {
      interaction.replied = true;
      return response;
    }),
    editReply: mock.fn(async (response: InteractionEditReplyOptions) => response),
    update: mock.fn(async (response: InteractionUpdateOptions) => response),
    deferReply: mock.fn(async ({ flags }: InteractionReplyOptions) => {
      assert.equal(flags, MessageFlags.Ephemeral);
      interaction.deferred = true;
    }),
    deferUpdate: mock.fn(async () => {
      interaction.deferred = true;
    }),
  };
  return Object.assign(interaction, { asDiscordEvent: () => interaction as unknown as Interaction });
}

function components(response: Response) {
  return (response.components ?? []).map((component) => {
    assert.ok("toJSON" in component);
    return component.toJSON();
  });
}

function text(response: Response) {
  return components(response)
    .flatMap((component) => (component.type === ComponentType.TextDisplay ? [component.content] : []))
    .join("\n");
}

function buttons(response: Response) {
  return components(response).flatMap((component) =>
    component.type === ComponentType.ActionRow
      ? component.components.flatMap((child) =>
          child.type === ComponentType.Button && "custom_id" in child ? [child] : [],
        )
      : [],
  );
}

function selects(response: Response) {
  return components(response).flatMap((component) =>
    component.type === ComponentType.ActionRow
      ? component.components.flatMap((child) => (child.type === ComponentType.StringSelect ? [child] : []))
      : [],
  );
}

function setup(projectList = projects) {
  const store = new FakeRecurringIssueStore();
  const loadProjects = mock.fn(async () => projectList);
  const handle = createRecurringIssueInteractionHandler({ store, redmine: { loadProjects }, timeZone, now: () => now });
  return { store, loadProjects, handle };
}

async function openList(handle: Handle, id = "command-1") {
  const command = fakeInteraction("command", id);
  await handle(command.asDiscordEvent());
  assert.equal(command.deferReply.mock.callCount(), 1);
  return command.editReply.mock.calls[0].arguments[0];
}

/** Runs `/recurring-ticket` and returns the modal it shows. */
async function openForm(handle: Handle, id = "add-1", userId = "4242") {
  const command = fakeInteraction("command", id, "", recurringCommand.name);
  command.user = { id: userId };
  await handle(command.asDiscordEvent());
  assert.equal(command.deferReply.mock.callCount(), 0, "a modal must be the first response");
  assert.equal(command.reply.mock.callCount(), 0, String(command.reply.mock.calls[0]?.arguments[0]?.content));
  return command.showModal.mock.calls[0].arguments[0].toJSON() as APIModalInteractionResponseCallbackData;
}

function field(modal: APIModalInteractionResponseCallbackData, customId: string) {
  for (const component of modal.components) {
    if (component.type === ComponentType.Label && component.component.custom_id === customId) {
      return { label: component.label, description: component.description, component: component.component };
    }
  }
  assert.fail(`field ${customId} is missing`);
}

function submission(customId: string, values: Record<string, string>, userId = "4242") {
  const submit = fakeInteraction("modal", "submit-1", customId);
  submit.user = { id: userId };
  submit.fields = {
    getTextInputValue: (name: string) => {
      if (!(name in values)) throw new Error(`missing ${name}`);
      return values[name];
    },
    getStringSelectValues: (name: string) => {
      if (!(name in values)) throw new Error(`missing ${name}`);
      return [values[name]];
    },
  };
  return submit;
}

function result(submit: ReturnType<typeof submission>) {
  assert.equal(submit.deferReply.mock.callCount(), 1);
  return submit.editReply.mock.calls[0].arguments[0];
}

const weekly = { project: "5", subject: "  週次レビュー  ", schedule: "WEEKLY_1", dayOfMonth: "", hourOfDay: "9" };

test("routes only its own command and components to the recurring ticket handler", () => {
  for (const definition of [recurringCommand.toJSON(), recurringListCommand.toJSON()]) {
    assert.deepEqual(definition.options, [], `${definition.name} takes no options or subcommands`);
  }
  assert.equal(recurringCommand.name, "recurring-ticket");
  assert.equal(recurringListCommand.name, "recurring-ticket-list");
  assert.equal(
    isRecurringIssueInteraction(fakeInteraction("command", "0", "", recurringCommand.name).asDiscordEvent()),
    true,
  );
  assert.equal(isRecurringIssueInteraction(fakeInteraction("command", "1").asDiscordEvent()), true);
  const ticketCommand = fakeInteraction("command", "2");
  ticketCommand.commandName = "ticket";
  assert.equal(isRecurringIssueInteraction(ticketCommand.asDiscordEvent()), false);
  assert.equal(
    isRecurringIssueInteraction(fakeInteraction("button", "3", "redmine-project:1:5").asDiscordEvent()),
    false,
  );
  assert.equal(isRecurringIssueInteraction(fakeInteraction("button", "4", "recurring-add").asDiscordEvent()), true);
});

test("opens one modal with the project, subject, schedule, day and time", async () => {
  const { handle } = setup();
  const modal = await openForm(handle);
  assert.equal(modal.title, "定期チケットの登録");
  assert.equal(modal.components.length, 5);

  const project = field(modal, "project");
  assert.equal(project.label, "プロジェクト");
  assert.equal(project.component.type, ComponentType.StringSelect);
  assert.deepEqual(
    "options" in project.component && project.component.options.map(({ label, value }) => ({ label, value })),
    [
      { label: "運用 (#5)", value: "5" },
      { label: "開発 (#6)", value: "6" },
    ],
  );
  const subject = field(modal, "subject");
  assert.equal(subject.component.type, ComponentType.TextInput);
  assert.equal(subject.component.required, true);
  const schedule = field(modal, "schedule");
  assert.deepEqual("options" in schedule.component && schedule.component.options.map(({ label }) => label), [
    "毎日",
    "毎週月曜",
    "毎週火曜",
    "毎週水曜",
    "毎週木曜",
    "毎週金曜",
    "毎週土曜",
    "毎週日曜",
    "毎月",
  ]);
  const day = field(modal, "dayOfMonth");
  assert.equal(day.component.type, ComponentType.TextInput);
  assert.equal(day.component.required, false);
  assert.match(day.description ?? "", /月の日数を超える日は、その月の末日/);
  const hour = field(modal, "hourOfDay");
  assert.equal("options" in hour.component && hour.component.options.length, 24);
  for (const component of modal.components) {
    assert.ok(component.type === ComponentType.Label && component.label.length <= 45);
  }
});

test("registers a weekly recurring ticket from the modal and shows its next creation time", async (t) => {
  const info = t.mock.method(logger, "info", () => {});
  const { store, handle } = setup();
  const modal = await openForm(handle);
  const submit = submission(modal.custom_id, weekly);
  await handle(submit.asDiscordEvent());
  const reply = text(result(submit));
  assert.match(reply, /定期チケット #1 を登録しました。/);
  assert.match(reply, /週次レビュー\n {2}運用 ／ 毎週月曜 9:00 ／ 次回 2027-01-11 09:00/);

  const [row] = store.rows.values();
  assert.deepEqual(
    {
      projectId: row.projectId,
      projectName: row.projectName,
      subject: row.subject,
      recurrence: row.recurrence,
      lastScheduledAt: row.lastScheduledAt.toString(),
      createdUser: row.createdUser,
    },
    {
      projectId: "5",
      projectName: "運用",
      subject: "週次レビュー",
      recurrence: { frequency: "WEEKLY", dayOfWeek: 1, hourOfDay: 9, timeZone },
      lastScheduledAt: now.toString(),
      createdUser: "discord:4242",
    },
  );
  assert.equal(info.mock.calls.at(-1)?.arguments[1], "定期チケットを登録しました。");

  const again = submission(modal.custom_id, weekly);
  await handle(again.asDiscordEvent());
  assert.equal(again.reply.mock.calls[0].arguments[0].content, recurringMessages.invalidForm);
  assert.equal(store.rows.size, 1);
});

test("registers daily and monthly schedules, moving day 31 to the end of shorter months", async () => {
  const { store, handle } = setup();
  const daily = await openForm(handle, "add-daily");
  const dailySubmit = submission(daily.custom_id, { ...weekly, schedule: "DAILY", hourOfDay: "0" });
  await handle(dailySubmit.asDiscordEvent());
  assert.match(text(result(dailySubmit)), /毎日 0:00 ／ 次回 2027-01-07 00:00/);

  const monthly = await openForm(handle, "add-monthly");
  const monthlySubmit = submission(monthly.custom_id, {
    ...weekly,
    schedule: "MONTHLY",
    dayOfMonth: " 31 ",
    hourOfDay: "23",
  });
  await handle(monthlySubmit.asDiscordEvent());
  assert.match(text(result(monthlySubmit)), /毎月31日 23:00 ／ 次回 2027-01-31 23:00/);
  assert.deepEqual(
    [...store.rows.values()].map((row) => row.recurrence),
    [
      { frequency: "DAILY", hourOfDay: 0, timeZone },
      { frequency: "MONTHLY", dayOfMonth: 31, hourOfDay: 23, timeZone },
    ],
  );
});

test("explains each input mistake and reopens the modal with the values entered", async () => {
  const { store, handle } = setup();
  const modal = await openForm(handle);
  const cases: [Record<string, string>, string][] = [
    [{ ...weekly, schedule: "MONTHLY", dayOfMonth: "" }, recurringMessages.inputErrors.dayOfMonthRequired],
    [{ ...weekly, schedule: "MONTHLY", dayOfMonth: "32" }, recurringMessages.inputErrors.dayOfMonthInvalid],
    [{ ...weekly, dayOfMonth: "15" }, recurringMessages.inputErrors.dayOfMonthUnexpected],
    [{ ...weekly, subject: "   " }, recurringMessages.inputErrors.subject],
    [{ ...weekly, project: "999" }, recurringMessages.inputErrors.project],
    [{ ...weekly, schedule: "YEARLY" }, recurringMessages.inputErrors.schedule],
    [{ ...weekly, hourOfDay: "24" }, recurringMessages.inputErrors.hour],
  ];
  let retryId = "";
  for (const [values, message] of cases) {
    const submit = submission(modal.custom_id, values);
    await handle(submit.asDiscordEvent());
    const reply = result(submit);
    assert.equal(text(reply), message);
    retryId = buttons(reply)[0].custom_id;
  }
  assert.equal(store.rows.size, 0);

  const retry = fakeInteraction("button", "retry-1", retryId);
  await handle(retry.asDiscordEvent());
  const reopened = retry.showModal.mock.calls[0].arguments[0].toJSON() as APIModalInteractionResponseCallbackData;
  assert.equal(reopened.custom_id, modal.custom_id);
  const defaults = (customId: string) => {
    const { component } = field(reopened, customId);
    return "options" in component
      ? component.options.filter((option) => option.default).map((option) => option.value)
      : [];
  };
  assert.deepEqual(defaults("project"), ["5"]);
  assert.deepEqual(defaults("schedule"), ["WEEKLY_1"]);
  assert.deepEqual(defaults("hourOfDay"), [], "an hour outside the options is not selected");
  const subject = field(reopened, "subject").component;
  assert.equal("value" in subject && subject.value, "  週次レビュー  ");

  const corrected = submission(modal.custom_id, weekly);
  await handle(corrected.asDiscordEvent());
  assert.match(text(result(corrected)), /定期チケット #1 を登録しました。/);
  const stale = fakeInteraction("button", "retry-2", retryId);
  await handle(stale.asDiscordEvent());
  assert.equal(stale.reply.mock.calls[0].arguments[0].content, recurringMessages.invalidForm);
});

test("treats fields missing from a submission as input mistakes", async () => {
  const { store, handle } = setup();
  const modal = await openForm(handle);
  const submit = submission(modal.custom_id, { project: "5", subject: "日次確認", schedule: "DAILY" });
  await handle(submit.asDiscordEvent());
  assert.equal(text(result(submit)), recurringMessages.inputErrors.hour);
  assert.equal(store.rows.size, 0);
});

test("refuses to open or accept a form at the limit", async () => {
  const { store, handle } = setup();
  const modal = await openForm(handle);
  for (let index = 0; index < MAX_RECURRING_ISSUES; index += 1) {
    store.add(
      {
        projectId: "5",
        projectName: "運用",
        subject: `既存 ${index}`,
        recurrence: { frequency: "DAILY", hourOfDay: 9, timeZone },
      },
      now,
    );
  }

  const submit = submission(modal.custom_id, weekly);
  await handle(submit.asDiscordEvent());
  assert.equal(text(result(submit)), recurringMessages.full(MAX_RECURRING_ISSUES));
  assert.equal(store.rows.size, MAX_RECURRING_ISSUES);

  const command = fakeInteraction("command", "add-2", "", recurringCommand.name);
  await handle(command.asDiscordEvent());
  assert.equal(command.showModal.mock.callCount(), 0);
  assert.equal(command.reply.mock.calls[0].arguments[0].content, recurringMessages.full(MAX_RECURRING_ISSUES));

  const list = await openList(handle, "command-2");
  assert.match(text(list), /定期チケット（20\/20 件、時刻は Asia\/Tokyo）/);
  assert.equal(buttons(list).find((button) => button.label === "追加")?.disabled, true);
  assert.equal(selects(list)[0].options.length, MAX_RECURRING_ISSUES);
});

test("serializes concurrent registrations so that they cannot pass the limit together", async () => {
  const { store, handle } = setup();
  for (let index = 0; index < MAX_RECURRING_ISSUES - 1; index += 1) {
    store.add(
      {
        projectId: "5",
        projectName: "運用",
        subject: `既存 ${index}`,
        recurrence: { frequency: "DAILY", hourOfDay: 9, timeZone },
      },
      now,
    );
  }
  const first = submission((await openForm(handle, "add-a", "4242")).custom_id, weekly, "4242");
  const second = submission((await openForm(handle, "add-b", "5151")).custom_id, weekly, "5151");
  await Promise.all([handle(first.asDiscordEvent()), handle(second.asDiscordEvent())]);
  assert.equal(store.rows.size, MAX_RECURRING_ISSUES);
  const replies = [first, second].map((submit) => text(result(submit)));
  assert.equal(replies.filter((reply) => reply === recurringMessages.full(MAX_RECURRING_ISSUES)).length, 1);
});

test("does not let another user submit someone else's form", async () => {
  const { store, handle } = setup();
  const modal = await openForm(handle);
  const submit = submission(modal.custom_id, weekly, "9999");
  await handle(submit.asDiscordEvent());
  assert.equal(submit.reply.mock.calls[0].arguments[0].content, recurringMessages.invalidForm);
  assert.equal(store.rows.size, 0);
});

test("opens the same modal from the add button of the list", async () => {
  const { handle } = setup();
  const list = await openList(handle);
  const add = fakeInteraction(
    "button",
    "add-button",
    buttons(list).find((button) => button.label === "追加")?.custom_id,
  );
  await handle(add.asDiscordEvent());
  const modal = add.showModal.mock.calls[0].arguments[0].toJSON() as APIModalInteractionResponseCallbackData;
  assert.equal(modal.components.length, 5);
});

test("reuses the project list for a minute instead of loading it for every form", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const { loadProjects, handle } = setup();
  await openForm(handle, "add-1");
  await openForm(handle, "add-2");
  assert.equal(loadProjects.mock.callCount(), 1);
  t.mock.timers.tick(60_000);
  await openForm(handle, "add-3");
  assert.equal(loadProjects.mock.callCount(), 2);
});

test("stops waiting for Redmine after 2 seconds so that the modal still meets Discord's deadline", async (t) => {
  t.mock.method(logger, "error", () => {});
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const { loadProjects, handle } = setup();
  await openForm(handle, "add-1");

  // A stale list is used when a fresh one is late.
  t.mock.timers.tick(60_000);
  loadProjects.mock.mockImplementation(() => new Promise<RedmineProject[]>(() => {}));
  const late = fakeInteraction("command", "add-2", "", recurringCommand.name);
  const handling = handle(late.asDiscordEvent());
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(2000);
  await handling;
  assert.equal(late.showModal.mock.callCount(), 1);

  // Without any list, the user is told to try again.
  const empty = setup();
  empty.loadProjects.mock.mockImplementation(() => new Promise<RedmineProject[]>(() => {}));
  const command = fakeInteraction("command", "add-3", "", recurringCommand.name);
  const waiting = empty.handle(command.asDiscordEvent());
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(2000);
  await waiting;
  assert.equal(command.showModal.mock.callCount(), 0);
  assert.equal(command.reply.mock.calls[0].arguments[0].content, recurringMessages.formUnavailable);
});

test("stops waiting for the database after 2 seconds so that the modal still meets Discord's deadline", async (t) => {
  t.mock.method(logger, "error", () => {});
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const { store, handle } = setup();
  const count = t.mock.method(store, "countActive", () => new Promise<number>(() => {}));
  const command = fakeInteraction("command", "add-1", "", recurringCommand.name);
  const waiting = handle(command.asDiscordEvent());
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(1999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(command.reply.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await waiting;
  assert.equal(count.mock.callCount(), 1);
  assert.equal(command.showModal.mock.callCount(), 0);
  assert.equal(command.reply.mock.calls[0].arguments[0].content, recurringMessages.formUnavailable);
});

test("explains that the form cannot list more projects than a select menu holds", async () => {
  const many = Array.from({ length: MAX_FORM_PROJECTS + 1 }, (_, index) => ({
    id: String(index + 1),
    name: `P${index}`,
  }));
  const { handle } = setup(many);
  const command = fakeInteraction("command", "add-1", "", recurringCommand.name);
  await handle(command.asDiscordEvent());
  assert.equal(command.showModal.mock.callCount(), 0);
  assert.equal(command.reply.mock.calls[0].arguments[0].content, recurringMessages.tooManyProjects(MAX_FORM_PROJECTS));
  const exact = setup(many.slice(0, MAX_FORM_PROJECTS));
  const modal = await openForm(exact.handle);
  const { component } = field(modal, "project");
  assert.equal("options" in component && component.options.length, MAX_FORM_PROJECTS);
});

test("deletes a recurring ticket after confirmation and records who deleted it", async (t) => {
  t.mock.method(logger, "info", () => {});
  const { store, handle } = setup();
  const id = store.add(
    {
      projectId: "5",
      projectName: "運用",
      subject: "週次レビュー",
      recurrence: { frequency: "WEEKLY", dayOfWeek: 1, hourOfDay: 9, timeZone },
    },
    now,
  );
  const list = await openList(handle);
  assert.match(text(list), /- #1 週次レビュー\n {2}運用 ／ 毎週月曜 9:00 ／ 次回 2027-01-11 09:00/);

  const select = fakeInteraction("select", "select-1", selects(list)[0].custom_id);
  select.values = [String(id)];
  await handle(select.asDiscordEvent());
  const confirmation = select.editReply.mock.calls[0].arguments[0];
  assert.match(text(confirmation), /次の定期チケットを削除しますか？/);

  const cancel = fakeInteraction(
    "button",
    "cancel-1",
    buttons(confirmation).find((button) => button.label === "キャンセル")?.custom_id,
  );
  await handle(cancel.asDiscordEvent());
  assert.match(text(cancel.editReply.mock.calls[0].arguments[0]), /定期チケット（1\/20 件、時刻は Asia\/Tokyo）/);

  const confirm = fakeInteraction(
    "button",
    "confirm-1",
    buttons(confirmation).find((button) => button.label === "削除")?.custom_id,
  );
  await handle(confirm.asDiscordEvent());
  assert.equal(text(confirm.editReply.mock.calls[0].arguments[0]), recurringMessages.deleted(id));
  assert.equal(store.rows.get(id)?.deleted, true);
  assert.equal(store.rows.get(id)?.deletedUser, "discord:4242");

  const repeated = fakeInteraction("button", "confirm-2", confirm.customId);
  await handle(repeated.asDiscordEvent());
  assert.equal(text(repeated.editReply.mock.calls[0].arguments[0]), recurringMessages.alreadyDeleted);
});

test("escapes Markdown in subjects and project names shown in the list", async () => {
  const { store, handle } = setup();
  store.add(
    {
      projectId: "5",
      projectName: "**太字**",
      subject: "~~取り消し~~ `code`",
      recurrence: { frequency: "DAILY", hourOfDay: 9, timeZone },
    },
    now,
  );
  const list = await openList(handle);
  assert.match(text(list), /\\~\\~取り消し\\~\\~ \\`code\\`/);
  assert.match(text(list), /\\\*\\\*太字\\\*\\\*/);
});

test("keeps the list within Discord's text limit in the worst case", async () => {
  const { store, handle } = setup();
  for (let index = 0; index < MAX_RECURRING_ISSUES; index += 1) {
    store.add(
      {
        projectId: "5",
        projectName: "*".repeat(255),
        subject: "_".repeat(255),
        // Registered under another TZ setting, so that each entry also shows its time zone.
        recurrence: { frequency: "WEEKLY", dayOfWeek: 3, hourOfDay: 23, timeZone: "America/Argentina/ComodRivadavia" },
      },
      now,
    );
  }
  const list = await openList(handle);
  const content = text(list);
  assert.ok(content.length <= 4000, `${content.length} characters`);
  assert.match(content, /（America\/Argentina\/ComodRivadavia）/);
  const shown = content.match(/^- #/gm)?.length ?? 0;
  if (shown < MAX_RECURRING_ISSUES) assert.match(content, new RegExp(`ほか ${MAX_RECURRING_ISSUES - shown} 件`));
});

test("explains that the list is unavailable when the database cannot be read", async (t) => {
  t.mock.method(logger, "error", () => {});
  const { store, handle } = setup();
  t.mock.method(store, "listActive", async () => {
    throw new Error("connect ECONNREFUSED");
  });
  const list = await openList(handle);
  assert.equal(text(list), recurringMessages.listUnavailable);
});

test("shows a generic failure when a deletion cannot reach the database", async (t) => {
  const error = t.mock.method(logger, "error", () => {});
  const { store, handle } = setup();
  t.mock.method(store, "softDelete", async () => {
    throw new Error("connect ECONNREFUSED");
  });
  const confirm = fakeInteraction("button", "confirm-1", "recurring-delete-confirm:1");
  await handle(confirm.asDiscordEvent());
  assert.equal(text(confirm.editReply.mock.calls[0].arguments[0]), recurringMessages.operationFailed);
  assert.equal(error.mock.callCount(), 1);
});
