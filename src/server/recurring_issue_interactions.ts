import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  escapeMarkdown,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  type ModalSubmitInteraction,
  type RepliableInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { logger, reportDiscordError } from "../logger.ts";
import { logMessages, RECURRING_COMMAND_NAME, recurringMessages } from "../message_const.ts";
import {
  DAY_OF_WEEK_NAMES,
  describeRecurrence,
  FREQUENCIES,
  formatLocalDateTime,
  isFrequency,
  nextOccurrence,
  type Frequency,
} from "../recurrence.ts";
import type { RedmineClient } from "../redmine.ts";
import type { RecurringIssue, RecurringIssueStore } from "../recurring_issue_repository.ts";
import { createRecurringIssueUseCase, MAX_RECURRING_ISSUES } from "../usecase/recurring_issue.ts";
import { MAX_SUBJECT_LENGTH, type ProjectPage } from "../usecase/ticket.ts";
import { formOwner, PROJECTS_PER_PAGE, projectPickerView, replyPrivately, statusView, truncate } from "./components.ts";

const PREFIX = "recurring-";
const ADD_ID = `${PREFIX}add`;
const PROJECT_PREFIX = `${PREFIX}project:`;
const PAGE_PREFIX = `${PREFIX}page:`;
const FREQUENCY_PREFIX = `${PREFIX}frequency:`;
const FORM_PREFIX = `${PREFIX}form:`;
const DELETE_SELECT_ID = `${PREFIX}delete`;
const DELETE_CONFIRM_PREFIX = `${PREFIX}delete-confirm:`;
const DELETE_CANCEL_ID = `${PREFIX}delete-cancel`;

const FIELDS = { subject: "subject", dayOfWeek: "dayOfWeek", dayOfMonth: "dayOfMonth", hourOfDay: "hourOfDay" };
// Lengths before Markdown escaping, which can double them. Discord allows 4000 characters of text per message.
const LIST_SUBJECT_LENGTH = 40;
const LIST_PROJECT_LENGTH = 20;
const MAX_TEXT_LENGTH = 4000;
const OPTION_TEXT_LENGTH = 100;

export const recurringCommand = new SlashCommandBuilder()
  .setName(RECURRING_COMMAND_NAME)
  .setDescription(recurringMessages.commandDescription);

function entryText(
  issue: Pick<RecurringIssue, "subject" | "projectName" | "recurrence">,
  id: number,
  now: Temporal.Instant,
  timeZone: string,
) {
  const { recurrence } = issue;
  // The time zone is shown only for recurring tickets registered under another TZ setting.
  const zone = recurrence.timeZone === timeZone ? "" : `（${recurrence.timeZone}）`;
  return recurringMessages.entry(
    id,
    escapeMarkdown(truncate(issue.subject, LIST_SUBJECT_LENGTH)),
    escapeMarkdown(truncate(issue.projectName, LIST_PROJECT_LENGTH)),
    describeRecurrence(recurrence) + zone,
    formatLocalDateTime(nextOccurrence(recurrence, now), recurrence.timeZone),
  );
}

function listText(issues: RecurringIssue[], now: Temporal.Instant, timeZone: string) {
  const heading = `**${recurringMessages.listHeading(issues.length, MAX_RECURRING_ISSUES, timeZone)}**`;
  if (issues.length === 0) return `${heading}\n${recurringMessages.empty}`;
  let text = heading;
  for (const [index, issue] of issues.entries()) {
    const line = `\n${entryText(issue, issue.id, now, timeZone)}`;
    // Each added line leaves room to say how many entries after it are not shown.
    const after = issues.length - index - 1;
    const reserve = after > 0 ? `\n${recurringMessages.more(after)}`.length : 0;
    if (text.length + line.length + reserve > MAX_TEXT_LENGTH) {
      return `${text}\n${recurringMessages.more(issues.length - index)}`;
    }
    text += line;
  }
  return text;
}

function listView(issues: RecurringIssue[], now: Temporal.Instant, timeZone: string) {
  const components: (TextDisplayBuilder | ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>)[] = [
    new TextDisplayBuilder().setContent(listText(issues, now, timeZone)),
  ];
  if (issues.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(DELETE_SELECT_ID)
      .setPlaceholder(recurringMessages.deletePlaceholder)
      .addOptions(
        issues.map((issue) =>
          new StringSelectMenuOptionBuilder()
            .setValue(String(issue.id))
            .setLabel(truncate(`#${issue.id} ${issue.subject}`, OPTION_TEXT_LENGTH))
            .setDescription(
              truncate(`${issue.projectName} ／ ${describeRecurrence(issue.recurrence)}`, OPTION_TEXT_LENGTH),
            ),
        ),
      );
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  }
  const add = new ButtonBuilder()
    .setCustomId(ADD_ID)
    .setStyle(ButtonStyle.Primary)
    .setLabel(recurringMessages.add)
    .setDisabled(issues.length >= MAX_RECURRING_ISSUES);
  components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(add));
  return { flags: MessageFlags.IsComponentsV2 as const, components };
}

function projectPicker(id: string, page: ProjectPage) {
  return projectPickerView({
    page,
    heading:
      page.pageCount === 1
        ? recurringMessages.selectProject
        : recurringMessages.selectProjectPage(page.index + 1, page.pageCount),
    projectCustomId: (project) => `${PROJECT_PREFIX}${id}:${project.id}`,
    pageCustomId: (index) => `${PAGE_PREFIX}${id}:${index}`,
    labels: { previous: "前へ", next: "次へ" },
  });
}

function frequencyPicker(id: string, projectName: string) {
  const buttons = FREQUENCIES.map((frequency) =>
    new ButtonBuilder()
      .setCustomId(`${FREQUENCY_PREFIX}${id}:${frequency}`)
      .setStyle(ButtonStyle.Secondary)
      .setLabel(recurringMessages.frequencies[frequency]),
  );
  return {
    flags: MessageFlags.IsComponentsV2 as const,
    components: [
      new TextDisplayBuilder().setContent(recurringMessages.selectFrequency(escapeMarkdown(projectName))),
      new ActionRowBuilder<ButtonBuilder>().addComponents(buttons),
    ],
  };
}

function buildForm(customId: string, frequency: Frequency) {
  const subject = new TextInputBuilder()
    .setCustomId(FIELDS.subject)
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(MAX_SUBJECT_LENGTH);
  const hour = new StringSelectMenuBuilder()
    .setCustomId(FIELDS.hourOfDay)
    .setRequired(true)
    .addOptions(
      Array.from({ length: 24 }, (_, hourOfDay) =>
        new StringSelectMenuOptionBuilder()
          .setValue(String(hourOfDay))
          .setLabel(recurringMessages.hourOption(hourOfDay)),
      ),
    );

  const labels = [new LabelBuilder().setLabel(recurringMessages.subjectLabel).setTextInputComponent(subject)];
  if (frequency === "WEEKLY") {
    const dayOfWeek = new StringSelectMenuBuilder()
      .setCustomId(FIELDS.dayOfWeek)
      .setRequired(true)
      .addOptions(
        DAY_OF_WEEK_NAMES.map((name, index) =>
          new StringSelectMenuOptionBuilder().setValue(String(index + 1)).setLabel(`${name}曜日`),
        ),
      );
    labels.push(new LabelBuilder().setLabel(recurringMessages.dayOfWeekLabel).setStringSelectMenuComponent(dayOfWeek));
  } else if (frequency === "MONTHLY") {
    const dayOfMonth = new TextInputBuilder()
      .setCustomId(FIELDS.dayOfMonth)
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMinLength(1)
      .setMaxLength(2);
    labels.push(
      new LabelBuilder()
        .setLabel(recurringMessages.dayOfMonthLabel)
        .setDescription(recurringMessages.dayOfMonthDescription)
        .setTextInputComponent(dayOfMonth),
    );
  }
  labels.push(new LabelBuilder().setLabel(recurringMessages.hourLabel).setStringSelectMenuComponent(hour));

  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(recurringMessages.formTitle(recurringMessages.frequencies[frequency]))
    .addLabelComponents(labels);
}

function readField(interaction: ModalSubmitInteraction, customId: string, kind: "text" | "select") {
  try {
    if (kind === "text") return interaction.fields.getTextInputValue(customId);
    return interaction.fields.getStringSelectValues(customId)[0];
  } catch {
    // A field missing from the submission is reported as invalid input.
    return undefined;
  }
}

async function respondWithFailure(interaction: RepliableInteraction, error: unknown) {
  reportDiscordError(logMessages.recurringOperationFailed, error, interaction);
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(statusView(recurringMessages.operationFailed));
    } else {
      await replyPrivately(interaction, recurringMessages.operationFailed);
    }
  } catch (replyError) {
    reportDiscordError(logMessages.replyFailed, replyError, interaction);
  }
}

export function isRecurringIssueInteraction(interaction: Interaction) {
  if (interaction.isChatInputCommand()) return interaction.commandName === recurringCommand.name;
  if (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) {
    return interaction.customId.startsWith(PREFIX);
  }
  return false;
}

export function createRecurringIssueInteractionHandler({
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
  const recurring = createRecurringIssueUseCase({ store, redmine, timeZone, projectsPerPage: PROJECTS_PER_PAGE, now });

  async function renderList(interaction: RepliableInteraction) {
    const result = await recurring.list();
    if (result.kind === "unavailable") {
      reportDiscordError(logMessages.recurringOperationFailed, result.error, interaction);
      return interaction.editReply(statusView(recurringMessages.listUnavailable));
    }
    return interaction.editReply(listView(result.issues, now(), timeZone));
  }

  async function showList(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return renderList(interaction);
  }

  async function beginAdd(interaction: ButtonInteraction) {
    await interaction.deferUpdate();
    const result = await recurring.beginAdd(interaction.id, formOwner(interaction));
    if (result.kind === "ready") return interaction.editReply(projectPicker(interaction.id, result.page));
    if (result.kind === "unavailable") {
      reportDiscordError(logMessages.projectLoadFailed, result.error, interaction);
      return interaction.editReply(statusView(recurringMessages.projectListUnavailable));
    }
    if (result.kind === "full") return interaction.editReply(statusView(recurringMessages.full(MAX_RECURRING_ISSUES)));
    if (result.kind === "empty") return interaction.editReply(statusView(recurringMessages.noProjects));
    return interaction.editReply(statusView(recurringMessages.formBusy));
  }

  function changePage(interaction: ButtonInteraction) {
    const [id, indexText, extra] = interaction.customId.slice(PAGE_PREFIX.length).split(":");
    const page = extra === undefined && recurring.getProjectPage(id, formOwner(interaction), Number(indexText));
    if (!page) return replyPrivately(interaction, recurringMessages.invalidForm);
    return interaction.update(projectPicker(id, page));
  }

  function selectProject(interaction: ButtonInteraction) {
    const [id, projectId, extra] = interaction.customId.slice(PROJECT_PREFIX.length).split(":");
    const project = extra === undefined && recurring.selectProject(id, formOwner(interaction), projectId);
    if (!project) return replyPrivately(interaction, recurringMessages.invalidForm);
    return interaction.update(frequencyPicker(id, project.name));
  }

  function openForm(interaction: ButtonInteraction) {
    const [id, frequency, extra] = interaction.customId.slice(FREQUENCY_PREFIX.length).split(":");
    const nonce =
      extra === undefined && isFrequency(frequency) && recurring.beginForm(id, formOwner(interaction), frequency);
    if (!nonce || !isFrequency(frequency)) return replyPrivately(interaction, recurringMessages.invalidForm);
    return interaction.showModal(buildForm(`${FORM_PREFIX}${id}:${nonce}`, frequency));
  }

  async function submitForm(interaction: ModalSubmitInteraction) {
    const [id, nonce, extra] = interaction.customId.slice(FORM_PREFIX.length).split(":");
    if (extra !== undefined) return replyPrivately(interaction, recurringMessages.invalidForm);
    const input = {
      subject: readField(interaction, FIELDS.subject, "text"),
      dayOfWeek: readField(interaction, FIELDS.dayOfWeek, "select"),
      dayOfMonth: readField(interaction, FIELDS.dayOfMonth, "text"),
      hourOfDay: readField(interaction, FIELDS.hourOfDay, "select"),
    };
    const result = await recurring.submit(
      id,
      formOwner(interaction),
      nonce,
      input,
      `discord:${interaction.user.id}`,
      () => interaction.deferUpdate(),
    );
    if (result.kind === "invalidForm") return replyPrivately(interaction, recurringMessages.invalidForm);
    if (result.kind === "invalidInput") {
      return replyPrivately(interaction, recurringMessages.invalidInput(MAX_SUBJECT_LENGTH));
    }
    if (result.kind === "full") return interaction.editReply(statusView(recurringMessages.full(MAX_RECURRING_ISSUES)));
    if (result.kind === "failed") {
      reportDiscordError(logMessages.recurringOperationFailed, result.error, interaction);
      return interaction.editReply(statusView(recurringMessages.registrationFailed));
    }

    logger.info(
      {
        interactionId: interaction.id,
        recurringIssueId: result.id,
        projectId: result.project.id,
        userId: interaction.user.id,
      },
      logMessages.recurringIssueRegistered,
    );
    const entry = entryText({ ...result, projectName: result.project.name }, result.id, now(), timeZone);
    return interaction.editReply(statusView(recurringMessages.registered(result.id, entry)));
  }

  async function confirmDelete(interaction: StringSelectMenuInteraction) {
    const id = Number(interaction.values[0]);
    await interaction.deferUpdate();
    const result = await recurring.list();
    if (result.kind === "unavailable") {
      reportDiscordError(logMessages.recurringOperationFailed, result.error, interaction);
      return interaction.editReply(statusView(recurringMessages.listUnavailable));
    }
    const issue = result.issues.find((candidate) => candidate.id === id);
    if (!issue) return interaction.editReply(statusView(recurringMessages.alreadyDeleted));

    const buttons = [
      new ButtonBuilder()
        .setCustomId(`${DELETE_CONFIRM_PREFIX}${issue.id}`)
        .setStyle(ButtonStyle.Danger)
        .setLabel(recurringMessages.delete),
      new ButtonBuilder()
        .setCustomId(DELETE_CANCEL_ID)
        .setStyle(ButtonStyle.Secondary)
        .setLabel(recurringMessages.cancel),
    ];
    return interaction.editReply({
      flags: MessageFlags.IsComponentsV2,
      components: [
        new TextDisplayBuilder().setContent(
          recurringMessages.confirmDelete(entryText(issue, issue.id, now(), timeZone)),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(buttons),
      ],
    });
  }

  async function deleteIssue(interaction: ButtonInteraction) {
    const idText = interaction.customId.slice(DELETE_CONFIRM_PREFIX.length);
    const id = Number(idText);
    if (!/^\d+$/.test(idText) || !Number.isSafeInteger(id)) {
      return replyPrivately(interaction, recurringMessages.invalidForm);
    }
    await interaction.deferUpdate();
    const deleted = await recurring.remove(id, `discord:${interaction.user.id}`);
    if (!deleted) return interaction.editReply(statusView(recurringMessages.alreadyDeleted));
    logger.info(
      { interactionId: interaction.id, recurringIssueId: id, userId: interaction.user.id },
      logMessages.recurringIssueDeleted,
    );
    return interaction.editReply(statusView(recurringMessages.deleted(id)));
  }

  async function cancelDelete(interaction: ButtonInteraction) {
    await interaction.deferUpdate();
    return renderList(interaction);
  }

  async function dispatch(interaction: Interaction) {
    if (interaction.isChatInputCommand()) return showList(interaction);
    if (interaction.isButton()) {
      const { customId } = interaction;
      if (customId === ADD_ID) return beginAdd(interaction);
      if (customId.startsWith(PAGE_PREFIX)) return changePage(interaction);
      if (customId.startsWith(PROJECT_PREFIX)) return selectProject(interaction);
      if (customId.startsWith(FREQUENCY_PREFIX)) return openForm(interaction);
      if (customId.startsWith(DELETE_CONFIRM_PREFIX)) return deleteIssue(interaction);
      if (customId === DELETE_CANCEL_ID) return cancelDelete(interaction);
    }
    if (interaction.isStringSelectMenu() && interaction.customId === DELETE_SELECT_ID) {
      return confirmDelete(interaction);
    }
    if (interaction.isModalSubmit() && interaction.customId.startsWith(FORM_PREFIX)) return submitForm(interaction);
  }

  return async (interaction: Interaction) => {
    try {
      await dispatch(interaction);
    } catch (error) {
      if (interaction.isRepliable()) await respondWithFailure(interaction, error);
      else reportDiscordError(logMessages.recurringOperationFailed, error);
    }
  };
}
