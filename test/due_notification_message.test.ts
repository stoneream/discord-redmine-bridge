import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { type Client, MessageFlags } from "discord.js";
import { dueNotificationMessages } from "../src/message_const.ts";
import type { DueIssue } from "../src/redmine.ts";
import {
  createDueNotificationSender,
  dueNotificationText,
  dueNotificationView,
} from "../src/server/due_notification.ts";
import { type DueNotificationContent, NotificationTargetError } from "../src/usecase/due_notification_scheduler.ts";

const url = "https://redmine.example.test/issues?set_filter=1&f%5B%5D=status_id";

function content(issues: DueIssue[], totalCount = issues.length): DueNotificationContent {
  return {
    today: Temporal.PlainDate.from("2027-01-11"),
    until: Temporal.PlainDate.from("2027-01-14"),
    list: { issues, totalCount, url },
  };
}

function issue(id: number, dueDate: string, overrides: Partial<DueIssue> = {}): DueIssue {
  return { id, subject: `チケット ${id}`, projectName: "運用", dueDate, assigneeName: "石川", ...overrides };
}

test("groups the issues into overdue and one section per due date", () => {
  const text = dueNotificationText(
    content([
      issue(3, "2027-01-09"),
      issue(1, "2027-01-10"),
      issue(4, "2027-01-11", { assigneeName: null }),
      issue(2, "2027-01-12", { projectName: "開発" }),
      issue(6, "2027-01-14"),
      issue(5, "2027-01-14"),
    ]),
  );
  assert.equal(
    text,
    [
      "**期日が近いチケット（6 件）**",
      "### 期日超過",
      "- [#3] チケット 3（運用）担当: 石川 ／ 期日 2027-01-09",
      "- [#1] チケット 1（運用）担当: 石川 ／ 期日 2027-01-10",
      "### 今日（2027-01-11）",
      "- [#4] チケット 4（運用）担当: 未割り当て ／ 期日 2027-01-11",
      "### 明日（2027-01-12）",
      "- [#2] チケット 2（開発）担当: 石川 ／ 期日 2027-01-12",
      "### 3 日後（2027-01-14）",
      "- [#6] チケット 6（運用）担当: 石川 ／ 期日 2027-01-14",
      "- [#5] チケット 5（運用）担当: 石川 ／ 期日 2027-01-14",
    ].join("\n"),
  );
});

test("leaves out sections without issues", () => {
  const text = dueNotificationText(content([issue(1, "2027-01-12")]));
  assert.doesNotMatch(text, /期日超過|今日|日後/);
  assert.match(text, /### 明日（2027-01-12）/);
});

test("escapes Markdown and shortens long names", () => {
  const text = dueNotificationText(
    content([
      issue(1, "2027-01-11", {
        subject: `**太字** @everyone\n${"長".repeat(100)}`,
        projectName: "~~取り消し~~",
        assigneeName: "_斜体_",
      }),
    ]),
  );
  assert.match(text, /\\\*\\\*太字\\\*\\\* @everyone 長+…（\\~\\~取り消し\\~\\~）担当: \\_斜体\\_/);
  assert.doesNotMatch(text, /長{60}/);
});

test("counts the issues Redmine did not return in its first page", () => {
  const text = dueNotificationText(content([issue(1, "2027-01-11")], 150));
  assert.match(text, /^\*\*期日が近いチケット（150 件）\*\*/);
  assert.ok(text.endsWith(`\n${dueNotificationMessages.more(149, url)}`));
});

test("keeps the text within Discord's limit and links to the rest in the worst case", () => {
  const issues = Array.from({ length: 100 }, (_, index) =>
    issue(9_999_000 + index, "2027-01-10", {
      subject: "_".repeat(255),
      projectName: "*".repeat(255),
      assigneeName: "`".repeat(255),
    }),
  );
  const text = dueNotificationText(content(issues, 10_000));
  assert.ok(text.length <= 4000, `${text.length} characters`);
  const shown = text.split("\n").filter((line) => line.startsWith("- [#")).length;
  assert.ok(shown > 0);
  assert.ok(text.endsWith(dueNotificationMessages.more(10_000 - shown, url)));
});

test("posts the text as a component message without mentions", () => {
  const view = dueNotificationView(content([issue(1, "2027-01-11")]));
  assert.equal(view.flags, MessageFlags.IsComponentsV2);
  assert.deepEqual(view.allowedMentions, { parse: [] });
  assert.equal(view.components[0].toJSON().content, dueNotificationText(content([issue(1, "2027-01-11")])));
});

function fakeClient(channel: unknown) {
  const fetch = mock.fn(async (_id: string) => channel);
  return { client: { channels: { fetch } } as unknown as Client, fetch };
}

test("sends to the configured channel of the guild and returns the message id", async () => {
  const send = mock.fn(async (_options: object) => ({ id: "777" }));
  const { client, fetch } = fakeClient({
    guildId: "1000",
    isDMBased: () => false,
    isSendable: () => true,
    send,
  });
  const sender = createDueNotificationSender(client, "1000", "2000");
  assert.equal(await sender(content([issue(1, "2027-01-11")])), "777");
  assert.deepEqual(fetch.mock.calls[0].arguments, ["2000"]);
  assert.equal(send.mock.callCount(), 1);
});

test("refuses a channel outside the guild or one it cannot send to", async () => {
  const channels = [
    null,
    { guildId: "1000", isDMBased: () => true, isSendable: () => true },
    { guildId: "1001", isDMBased: () => false, isSendable: () => true },
    { guildId: "1000", isDMBased: () => false, isSendable: () => false },
  ];
  for (const channel of channels) {
    const { client } = fakeClient(channel);
    await assert.rejects(
      createDueNotificationSender(client, "1000", "2000")(content([issue(1, "2027-01-11")])),
      NotificationTargetError,
    );
  }
});
