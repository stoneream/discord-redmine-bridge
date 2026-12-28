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
import {
  logMessages,
  RECURRING_COMMAND_NAME,
  RECURRING_LIST_COMMAND_NAME,
  recurringMessages,
} from "../message_const.ts";
import { DAY_OF_WEEK_NAMES, describeRecurrence, formatLocalDateTime, nextOccurrence } from "../recurrence.ts";
import type { RedmineClient, RedmineProject } from "../redmine.ts";
import type { RecurringIssue, RecurringIssueStore } from "../recurring_issue_repository.ts";
import {
  createRecurringIssueUseCase,
  type FormResult,
  MAX_FORM_PROJECTS,
  MAX_RECURRING_ISSUES,
  type RecurringIssueInput,
  type Schedule,
  SCHEDULES,
} from "../usecase/recurring_issue.ts";
import { MAX_SUBJECT_LENGTH } from "../usecase/ticket.ts";
import { formOwner, replyPrivately, statusView, truncate } from "./components.ts";

const PREFIX = "recurring-";
const ADD_ID = `${PREFIX}add`;
const FORM_PREFIX = `${PREFIX}form:`;
const RETRY_PREFIX = `${PREFIX}retry:`;
const DELETE_SELECT_ID = `${PREFIX}delete`;
const DELETE_CONFIRM_PREFIX = `${PREFIX}delete-confirm:`;
const DELETE_CANCEL_ID = `${PREFIX}delete-cancel`;

const FIELDS = {
  project: "project",
  subject: "subject",
  schedule: "schedule",
  dayOfMonth: "dayOfMonth",
  hourOfDay: "hourOfDay",
};
// Lengths before Markdown escaping, which can double them. Discord allows 4000 characters of text per message.
const LIST_SUBJECT_LENGTH = 40;
const LIST_PROJECT_LENGTH = 20;
const MAX_TEXT_LENGTH = 4000;
const OPTION_TEXT_LENGTH = 100;

export const recurringCommand = new SlashCommandBuilder()
  .setName(RECURRING_COMMAND_NAME)
  .setDescription(recurringMessages.commandDescription);

export const recurringListCommand = new SlashCommandBuilder()
  .setName(RECURRING_LIST_COMMAND_NAME)
  .setDescription(recurringMessages.listCommandDescription);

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

function scheduleName(schedule: Schedule) {
  if (schedule === "DAILY") return recurringMessages.daily;
  if (schedule === "MONTHLY") return recurringMessages.monthly;
  return recurringMessages.weekly(DAY_OF_WEEK_NAMES[Number(schedule.slice("WEEKLY_".length)) - 1]);
}

function selectOption(value: string, label: string, selected: string | undefined) {
  return new StringSelectMenuOptionBuilder()
    .setValue(value)
    .setLabel(truncate(label, OPTION_TEXT_LENGTH))
    .setDefault(value === selected);
}

function textInput(
  customId: string,
  { required, maxLength, value }: { required: boolean; maxLength: number; value?: string },
) {
  const input = new TextInputBuilder()
    .setCustomId(customId)
    .setStyle(TextInputStyle.Short)
    .setRequired(required)
    .setMaxLength(maxLength);
  if (required) input.setMinLength(1);
  // A filled value must fit the length limits, or Discord rejects the whole form.
  if (value && value.length <= maxLength) input.setValue(value);
  return input;
}

function buildForm(customId: string, projects: RedmineProject[], draft: RecurringIssueInput = {}) {
  const project = new StringSelectMenuBuilder()
    .setCustomId(FIELDS.project)
    .setRequired(true)
    .addOptions(projects.map(({ id, name }) => selectOption(id, `${name} (#${id})`, draft.projectId)));
  const schedule = new StringSelectMenuBuilder()
    .setCustomId(FIELDS.schedule)
    .setRequired(true)
    .addOptions(SCHEDULES.map((value) => selectOption(value, scheduleName(value), draft.schedule)));
  const hour = new StringSelectMenuBuilder()
    .setCustomId(FIELDS.hourOfDay)
    .setRequired(true)
    .addOptions(
      Array.from({ length: 24 }, (_, hourOfDay) =>
        selectOption(String(hourOfDay), recurringMessages.hourOption(hourOfDay), draft.hourOfDay),
      ),
    );

  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(recurringMessages.formTitle)
    .addLabelComponents(
      new LabelBuilder().setLabel(recurringMessages.projectLabel).setStringSelectMenuComponent(project),
      new LabelBuilder()
        .setLabel(recurringMessages.subjectLabel)
        .setTextInputComponent(
          textInput(FIELDS.subject, { required: true, maxLength: MAX_SUBJECT_LENGTH, value: draft.subject }),
        ),
      new LabelBuilder().setLabel(recurringMessages.scheduleLabel).setStringSelectMenuComponent(schedule),
      new LabelBuilder()
        .setLabel(recurringMessages.dayOfMonthLabel)
        .setDescription(recurringMessages.dayOfMonthDescription)
        .setTextInputComponent(
          textInput(FIELDS.dayOfMonth, { required: false, maxLength: 2, value: draft.dayOfMonth }),
        ),
      new LabelBuilder().setLabel(recurringMessages.hourLabel).setStringSelectMenuComponent(hour),
    );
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

function formUnavailableMessage(result: Exclude<FormResult, { kind: "ready" }>) {
  if (result.kind === "full") return recurringMessages.full(MAX_RECURRING_ISSUES);
  if (result.kind === "empty") return recurringMessages.noProjects;
  if (result.kind === "tooManyProjects") return recurringMessages.tooManyProjects(MAX_FORM_PROJECTS);
  if (result.kind === "busy") return recurringMessages.formBusy;
  if (result.kind === "unavailable") return recurringMessages.formUnavailable;
  return recurringMessages.invalidForm;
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
  if (interaction.isChatInputCommand()) {
    return interaction.commandName === recurringCommand.name || interaction.commandName === recurringListCommand.name;
  }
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
  const recurring = createRecurringIssueUseCase({ store, redmine, timeZone, now });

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

  // Discord shows a modal only as the first response, within 3 seconds, so nothing is acknowledged before it.
  async function showForm(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
    formId: string,
    result: FormResult,
  ) {
    if (result.kind !== "ready") {
      if (result.kind === "unavailable")
        reportDiscordError(logMessages.recurringFormUnavailable, result.error, interaction);
      return replyPrivately(interaction, formUnavailableMessage(result));
    }
    return interaction.showModal(buildForm(`${FORM_PREFIX}${formId}`, result.projects, result.draft));
  }

  async function openForm(interaction: ChatInputCommandInteraction | ButtonInteraction) {
    return showForm(interaction, interaction.id, await recurring.openForm(interaction.id, formOwner(interaction)));
  }

  async function reopenForm(interaction: ButtonInteraction) {
    const formId = interaction.customId.slice(RETRY_PREFIX.length);
    return showForm(interaction, formId, await recurring.reopenForm(formId, formOwner(interaction)));
  }

  async function submitForm(interaction: ModalSubmitInteraction) {
    const formId = interaction.customId.slice(FORM_PREFIX.length);
    const input = {
      projectId: readField(interaction, FIELDS.project, "select"),
      subject: readField(interaction, FIELDS.subject, "text"),
      schedule: readField(interaction, FIELDS.schedule, "select"),
      dayOfMonth: readField(interaction, FIELDS.dayOfMonth, "text"),
      hourOfDay: readField(interaction, FIELDS.hourOfDay, "select"),
    };
    const result = await recurring.submit(formId, formOwner(interaction), input, `discord:${interaction.user.id}`, () =>
      interaction.deferReply({ flags: MessageFlags.Ephemeral }),
    );
    if (result.kind === "invalidForm") {
      if (interaction.deferred) return interaction.editReply(statusView(recurringMessages.invalidForm));
      return replyPrivately(interaction, recurringMessages.invalidForm);
    }
    if (result.kind === "invalidInput") {
      const retry = new ButtonBuilder()
        .setCustomId(`${RETRY_PREFIX}${formId}`)
        .setStyle(ButtonStyle.Primary)
        .setLabel(recurringMessages.retry);
      return interaction.editReply({
        flags: MessageFlags.IsComponentsV2,
        components: [
          new TextDisplayBuilder().setContent(recurringMessages.inputErrors[result.error]),
          new ActionRowBuilder<ButtonBuilder>().addComponents(retry),
        ],
      });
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
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === recurringCommand.name) return openForm(interaction);
      if (interaction.commandName === recurringListCommand.name) return showList(interaction);
      return;
    }
    if (interaction.isButton()) {
      const { customId } = interaction;
      if (customId === ADD_ID) return openForm(interaction);
      if (customId.startsWith(RETRY_PREFIX)) return reopenForm(interaction);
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
