import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  TextDisplayBuilder,
  type RepliableInteraction,
} from "discord.js";
import type { RedmineProject } from "../redmine.ts";
import type { ProjectPage } from "../usecase/ticket.ts";

const MAX_BUTTON_LABEL_LENGTH = 80;
// Discord allows 40 components: a heading, up to 18 rows with one button each, and three for pagination.
export const PROJECTS_PER_PAGE = 18;

/** Shortens text to `maxLength` UTF-16 code units, without splitting a surrogate pair. */
export function truncate(text: string, maxLength: number) {
  const singleLine = text.replace(/\s+/gu, " ");
  if (singleLine.length <= maxLength) return singleLine;
  return `${singleLine.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/u, "")}…`;
}

function projectButton(customId: string, { id, name }: RedmineProject) {
  const suffix = ` (#${id})`;
  return new ButtonBuilder()
    .setCustomId(customId)
    .setStyle(ButtonStyle.Secondary)
    .setLabel(truncate(name, MAX_BUTTON_LABEL_LENGTH - suffix.length) + suffix);
}

export function projectPickerView({
  page: { projects, index, pageCount },
  heading,
  projectCustomId,
  pageCustomId,
  labels,
}: {
  page: ProjectPage;
  heading: string;
  projectCustomId: (project: RedmineProject) => string;
  pageCustomId: (index: number) => string;
  labels: { previous: string; next: string };
}) {
  const components: (TextDisplayBuilder | ActionRowBuilder<ButtonBuilder>)[] = [
    new TextDisplayBuilder().setContent(heading),
    ...projects.map((project) =>
      new ActionRowBuilder<ButtonBuilder>().addComponents(projectButton(projectCustomId(project), project)),
    ),
  ];
  if (pageCount > 1) {
    const previous = new ButtonBuilder()
      .setCustomId(pageCustomId(index - 1))
      .setStyle(ButtonStyle.Secondary)
      .setLabel(labels.previous)
      .setDisabled(index === 0);
    const next = new ButtonBuilder()
      .setCustomId(pageCustomId(index + 1))
      .setStyle(ButtonStyle.Secondary)
      .setLabel(labels.next)
      .setDisabled(index + 1 === pageCount);
    components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(previous, next));
  }
  return { flags: MessageFlags.IsComponentsV2 as const, components };
}

export function statusView(content: string) {
  return {
    flags: MessageFlags.IsComponentsV2 as const,
    components: [new TextDisplayBuilder().setContent(content)],
  };
}

export function replyPrivately(interaction: RepliableInteraction, content: string) {
  return interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

export function formOwner(interaction: RepliableInteraction) {
  return { userId: interaction.user.id, channelId: interaction.channelId };
}
