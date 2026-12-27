import assert from "node:assert/strict";
import { mock, test } from "node:test";
import {
  ComponentType,
  MessageFlags,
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
} from "../src/server/recurring_issue_interactions.ts";
import { MAX_RECURRING_ISSUES } from "../src/usecase/recurring_issue.ts";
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

function fakeInteraction(kind: Kind, id: string, customId = "") {
  const interaction = {
    id,
    guildId: "123456789012345678",
    channelId: "channel",
    user: { id: "4242" },
    token: "test-interaction-token",
    commandName: recurringCommand.name,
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

function setup() {
  const store = new FakeRecurringIssueStore();
  const loadProjects = mock.fn(async () => projects);
  const handle = createRecurringIssueInteractionHandler({ store, redmine: { loadProjects }, timeZone, now: () => now });
  return { store, loadProjects, handle };
}

async function openList(handle: (interaction: Interaction) => Promise<void>, id = "command-1") {
  const command = fakeInteraction("command", id);
  await handle(command.asDiscordEvent());
  assert.equal(command.deferReply.mock.callCount(), 1);
  return command.editReply.mock.calls[0].arguments[0];
}

async function openForm(
  handle: (interaction: Interaction) => Promise<void>,
  frequency: "DAILY" | "WEEKLY" | "MONTHLY",
) {
  const list = await openList(handle);
  const add = fakeInteraction("button", "add-1", buttons(list).find((button) => button.label === "追加")?.custom_id);
  await handle(add.asDiscordEvent());
  const picker = add.editReply.mock.calls[0].arguments[0];
  const project = fakeInteraction("button", "project-1", buttons(picker)[0].custom_id);
  await handle(project.asDiscordEvent());
  const frequencyPicker = project.update.mock.calls[0].arguments[0];
  assert.match(text(frequencyPicker), /運用 に起票する周期/);
  const label = recurringMessages.frequencies[frequency];
  const button = fakeInteraction(
    "button",
    "frequency-1",
    buttons(frequencyPicker).find((candidate) => candidate.label === label)?.custom_id,
  );
  await handle(button.asDiscordEvent());
  return button.showModal.mock.calls[0].arguments[0].toJSON();
}

function submission(customId: string, values: Record<string, string>) {
  const submit = fakeInteraction("modal", "submit-1", customId);
  submit.fields = {
    getTextInputValue: (field: string) => {
      if (!(field in values)) throw new Error(`missing ${field}`);
      return values[field];
    },
    getStringSelectValues: (field: string) => {
      if (!(field in values)) throw new Error(`missing ${field}`);
      return [values[field]];
    },
  };
  return submit;
}

test("routes only its own command and components to the recurring ticket handler", () => {
  assert.equal(recurringCommand.toJSON().name, "recurring-ticket");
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

test("registers a weekly recurring ticket from the form and shows its next creation time", async (t) => {
  const info = t.mock.method(logger, "info", () => {});
  const { store, handle } = setup();
  const list = await openList(handle);
  assert.match(text(list), /定期チケット（0\/20 件、時刻は Asia\/Tokyo）/);
  assert.match(text(list), /登録されている定期チケットはありません。/);
  assert.equal(selects(list).length, 0);

  const modal = await openForm(handle, "WEEKLY");
  assert.equal(modal.title, "定期チケットの登録（毎週）");
  const fields = modal.components.map((component) =>
    "component" in component ? { label: component.label, type: component.component.type } : undefined,
  );
  assert.deepEqual(fields, [
    { label: "チケット名", type: ComponentType.TextInput },
    { label: "曜日", type: ComponentType.StringSelect },
    { label: "時刻", type: ComponentType.StringSelect },
  ]);

  const submit = submission(modal.custom_id, { subject: "  週次レビュー  ", dayOfWeek: "1", hourOfDay: "9" });
  await handle(submit.asDiscordEvent());
  assert.equal(submit.deferUpdate.mock.callCount(), 1);
  const result = text(submit.editReply.mock.calls[0].arguments[0]);
  assert.match(result, /定期チケット #1 を登録しました。/);
  assert.match(result, /週次レビュー/);
  assert.match(result, /毎週月曜 9:00 ／ 次回 2027-01-11 09:00/);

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

  const again = submission(modal.custom_id, { subject: "二重送信", dayOfWeek: "1", hourOfDay: "9" });
  await handle(again.asDiscordEvent());
  assert.equal(again.reply.mock.calls[0].arguments[0].content, recurringMessages.invalidForm);
  assert.equal(store.rows.size, 1);
});

test("asks for a day of the month and rejects values outside 1 to 31", async () => {
  const { store, handle } = setup();
  const modal = await openForm(handle, "MONTHLY");
  assert.equal(modal.title, "定期チケットの登録（毎月）");

  const invalid = submission(modal.custom_id, { subject: "月次締め", dayOfMonth: "32", hourOfDay: "9" });
  await handle(invalid.asDiscordEvent());
  assert.equal(invalid.deferUpdate.mock.callCount(), 0);
  assert.match(invalid.reply.mock.calls[0].arguments[0].content ?? "", /日を 1〜31 の数字で入力してください/);

  const valid = submission(modal.custom_id, { subject: "月次締め", dayOfMonth: "31", hourOfDay: "0" });
  await handle(valid.asDiscordEvent());
  assert.match(text(valid.editReply.mock.calls[0].arguments[0]), /毎月31日 0:00 ／ 次回 2027-01-31 00:00/);
  assert.equal(store.rows.size, 1);
});

test("rejects a subject with only spaces and a form missing its fields", async () => {
  const { store, handle } = setup();
  const modal = await openForm(handle, "DAILY");
  const blank = submission(modal.custom_id, { subject: "   ", hourOfDay: "9" });
  await handle(blank.asDiscordEvent());
  assert.match(blank.reply.mock.calls[0].arguments[0].content ?? "", /チケット名を 1〜255 文字/);

  const missing = submission(modal.custom_id, { subject: "日次確認" });
  await handle(missing.asDiscordEvent());
  assert.match(missing.reply.mock.calls[0].arguments[0].content ?? "", /チケット名を 1〜255 文字/);
  assert.equal(store.rows.size, 0);
});

test("stops offering and accepting registrations at the limit", async () => {
  const { store, loadProjects, handle } = setup();
  const modal = await openForm(handle, "DAILY");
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

  const submit = submission(modal.custom_id, { subject: "上限超過", hourOfDay: "9" });
  await handle(submit.asDiscordEvent());
  assert.equal(text(submit.editReply.mock.calls[0].arguments[0]), recurringMessages.full(MAX_RECURRING_ISSUES));
  assert.equal(store.rows.size, MAX_RECURRING_ISSUES);

  const list = await openList(handle, "command-2");
  assert.match(text(list), /定期チケット（20\/20 件、時刻は Asia\/Tokyo）/);
  assert.equal(buttons(list).find((button) => button.label === "追加")?.disabled, true);
  assert.equal(selects(list)[0].options.length, MAX_RECURRING_ISSUES);
  assert.ok(text(list).length <= 4000);

  const add = fakeInteraction("button", "add-2", "recurring-add");
  await handle(add.asDiscordEvent());
  assert.equal(text(add.editReply.mock.calls[0].arguments[0]), recurringMessages.full(MAX_RECURRING_ISSUES));
  assert.equal(loadProjects.mock.callCount(), 1, "projects are not loaded once the limit is reached");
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
  const first = await openForm(handle, "DAILY");
  const firstSubmit = submission(first.custom_id, { subject: "一件目", hourOfDay: "9" });
  // A second form opened by another user.
  const secondHandleList = fakeInteraction("button", "add-other", "recurring-add");
  secondHandleList.user = { id: "5151" };
  await handle(secondHandleList.asDiscordEvent());
  const picker = secondHandleList.editReply.mock.calls[0].arguments[0];
  const project = fakeInteraction("button", "project-other", buttons(picker)[0].custom_id);
  project.user = { id: "5151" };
  await handle(project.asDiscordEvent());
  const frequency = fakeInteraction(
    "button",
    "frequency-other",
    buttons(project.update.mock.calls[0].arguments[0])[0].custom_id,
  );
  frequency.user = { id: "5151" };
  await handle(frequency.asDiscordEvent());
  const secondSubmit = submission(frequency.showModal.mock.calls[0].arguments[0].toJSON().custom_id, {
    subject: "二件目",
    hourOfDay: "9",
  });
  secondSubmit.user = { id: "5151" };

  await Promise.all([handle(firstSubmit.asDiscordEvent()), handle(secondSubmit.asDiscordEvent())]);
  assert.equal(store.rows.size, MAX_RECURRING_ISSUES);
  const results = [firstSubmit, secondSubmit].map((submit) => text(submit.editReply.mock.calls[0].arguments[0]));
  assert.equal(results.filter((result) => result === recurringMessages.full(MAX_RECURRING_ISSUES)).length, 1);
});

test("does not let another user submit or advance someone else's form", async () => {
  const { handle } = setup();
  const modal = await openForm(handle, "DAILY");
  const submit = submission(modal.custom_id, { subject: "横取り", hourOfDay: "9" });
  submit.user = { id: "9999" };
  await handle(submit.asDiscordEvent());
  assert.equal(submit.reply.mock.calls[0].arguments[0].content, recurringMessages.invalidForm);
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
