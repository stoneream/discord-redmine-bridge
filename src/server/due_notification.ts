import { type Client, escapeMarkdown, MessageFlags, TextDisplayBuilder } from "discord.js";
import { dueNotificationMessages } from "../message_const.ts";
import { type DueNotificationContent, NotificationTargetError } from "../usecase/due_notification_scheduler.ts";
import { truncate } from "./components.ts";

// Discord allows 4000 characters of text per message. Lengths are before Markdown escaping, which can double them.
const MAX_TEXT_LENGTH = 4000;
const SUBJECT_LENGTH = 60;
const PROJECT_LENGTH = 20;
const ASSIGNEE_LENGTH = 20;

type Section = "overdue" | "today" | "tomorrow";

function sectionHeading(section: Section, { today, tomorrow }: DueNotificationContent) {
  if (section === "overdue") return dueNotificationMessages.overdue;
  if (section === "today") return dueNotificationMessages.today(today.toString());
  return dueNotificationMessages.tomorrow(tomorrow.toString());
}

/** The text of a notification: its issues by section, as many as fit, and a link to the rest. */
export function dueNotificationText(content: DueNotificationContent) {
  const { today, list } = content;
  const todayText = today.toString();
  const lines = [dueNotificationMessages.heading(list.totalCount)];
  let length = lines[0].length;
  // The longest footer, so that whatever is left over still fits after the issues.
  const footerRoom = 1 + dueNotificationMessages.more(list.totalCount, list.url).length;
  let shown = 0;
  let section: Section | undefined;
  for (const issue of list.issues) {
    const issueSection: Section =
      issue.dueDate < todayText ? "overdue" : issue.dueDate === todayText ? "today" : "tomorrow";
    const added: string[] = [];
    if (issueSection !== section) added.push(sectionHeading(issueSection, content));
    added.push(
      dueNotificationMessages.entry(
        issue.id,
        escapeMarkdown(truncate(issue.subject, SUBJECT_LENGTH)),
        escapeMarkdown(truncate(issue.projectName, PROJECT_LENGTH)),
        issue.assigneeName === null
          ? dueNotificationMessages.unassigned
          : escapeMarkdown(truncate(issue.assigneeName, ASSIGNEE_LENGTH)),
        issue.dueDate,
      ),
    );
    const addedLength = added.reduce((sum, line) => sum + 1 + line.length, 0);
    const restAfter = list.totalCount - shown - 1;
    if (length + addedLength + (restAfter > 0 ? footerRoom : 0) > MAX_TEXT_LENGTH) break;
    lines.push(...added);
    length += addedLength;
    section = issueSection;
    shown++;
  }
  const rest = list.totalCount - shown;
  if (rest > 0) lines.push(dueNotificationMessages.more(rest, list.url));
  return lines.join("\n");
}

export function dueNotificationView(content: DueNotificationContent) {
  return {
    flags: MessageFlags.IsComponentsV2 as const,
    components: [new TextDisplayBuilder().setContent(dueNotificationText(content))],
    allowedMentions: { parse: [] },
  };
}

/** Posts notifications to the channel, which must be a channel of the guild that the bot can send to. */
export function createDueNotificationSender(client: Client, guildId: string, channelId: string) {
  return async (content: DueNotificationContent) => {
    const channel = await client.channels.fetch(channelId);
    if (!channel || channel.isDMBased() || channel.guildId !== guildId || !channel.isSendable()) {
      throw new NotificationTargetError("通知先のチャンネルにメッセージを送信できません。");
    }
    const message = await channel.send(dueNotificationView(content));
    return message.id;
  };
}
