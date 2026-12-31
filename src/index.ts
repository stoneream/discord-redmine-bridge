import { Client, Events, GatewayIntentBits } from "discord.js";
import { loadConfig } from "./config.ts";
import { MysqlDueNotificationStore } from "./due_notification_repository.ts";
import { logger, redactLogText, reportDiscordError } from "./logger.ts";
import { logMessages } from "./message_const.ts";
import { RedmineClient } from "./redmine.ts";
import { createDatabase, MysqlRecurringIssueStore } from "./recurring_issue_repository.ts";
import { createDueNotificationSender } from "./server/due_notification.ts";
import { command, createInteractionHandler, respondToInteractionError } from "./server/interactions.ts";
import {
  createRecurringIssueInteractionHandler,
  isRecurringIssueInteraction,
  recurringCommand,
  recurringListCommand,
} from "./server/recurring_issue_interactions.ts";
import { createDueNotificationScheduler, logDueNotificationEvent } from "./usecase/due_notification_scheduler.ts";
import { createRecurringIssueScheduler, logRecurringIssueEvent } from "./usecase/recurring_issue_scheduler.ts";

const SECRET_PREFIX_LENGTH = 5;
const SCHEDULER_INTERVAL_MS = 60_000;

function maskSecret(secret: string) {
  const characters = [...secret];
  const visibleLength = characters.length > SECRET_PREFIX_LENGTH ? SECRET_PREFIX_LENGTH : 0;
  const prefix = characters.slice(0, visibleLength).join("");
  return prefix + "*".repeat(characters.length - visibleLength);
}

async function start() {
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig();
  } catch (error) {
    logger.error(error instanceof Error ? error.message : logMessages.configLoadFailed);
    process.exitCode = 1;
    return;
  }

  logger.info(
    {
      DISCORD_TOKEN: maskSecret(config.token),
      DISCORD_GUILD_ID: config.guildId,
      REDMINE_URL: config.redmineUrl.href,
      REDMINE_API_KEY: maskSecret(config.apiKey),
      DB_HOST: config.database.host,
      DB_PORT: config.database.port,
      DB_NAME: config.database.database,
      DB_USER: config.database.user,
      DB_PASSWORD: maskSecret(config.database.password),
      TZ: config.timeZone,
      DISCORD_DUE_NOTIFICATION_CHANNEL_ID: config.dueNotification?.channelId ?? null,
      DUE_NOTIFICATION_HOUR: config.dueNotification?.hourOfDay ?? null,
      DUE_NOTIFICATION_DAYS: config.dueNotification?.daysAhead ?? null,
    },
    logMessages.configLoaded,
  );

  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
    allowedMentions: { parse: [] },
  });
  const redmine = new RedmineClient(config.redmineUrl, config.apiKey);
  const db = createDatabase(config.database);
  const store = new MysqlRecurringIssueStore(db, (recurringIssueId, error) =>
    logger.error({ recurringIssueId, detail: error.message }, logMessages.recurringIssueInvalid),
  );
  const handleInteraction = createInteractionHandler({ guildId: config.guildId, redmine });
  const handleRecurringIssue = createRecurringIssueInteractionHandler({ store, redmine, timeZone: config.timeZone });
  const scheduler = createRecurringIssueScheduler({
    store,
    redmine,
    report: (event) =>
      logRecurringIssueEvent(
        event,
        { logger, redact: redactLogText, reportError: reportDiscordError },
        {
          created: logMessages.recurringIssueCreated,
          found: logMessages.recurringIssueFound,
          rejected: logMessages.recurringIssueRejected,
          retrying: logMessages.recurringIssueRetrying,
          abandoned: logMessages.recurringIssueAbandoned,
          failed: logMessages.recurringIssueFailed,
        },
      ),
  });

  const dueNotification = config.dueNotification;
  const dueNotificationStore = dueNotification && new MysqlDueNotificationStore(db);
  const dueNotificationScheduler =
    dueNotification &&
    dueNotificationStore &&
    createDueNotificationScheduler({
      store: dueNotificationStore,
      redmine,
      send: createDueNotificationSender(client, config.guildId, dueNotification.channelId),
      hourOfDay: dueNotification.hourOfDay,
      daysAhead: dueNotification.daysAhead,
      timeZone: config.timeZone,
      report: (event) =>
        logDueNotificationEvent(
          event,
          { logger, redact: (text) => redactLogText(text), reportError: reportDiscordError },
          {
            sent: logMessages.dueNotificationSent,
            empty: logMessages.dueNotificationEmpty,
            retrying: logMessages.dueNotificationRetrying,
            abandoned: logMessages.dueNotificationAbandoned,
            failed: logMessages.dueNotificationFailed,
          },
        ),
    });

  let stopping: Promise<void> | undefined;
  function stop(exitCode?: number) {
    if (exitCode !== undefined) process.exitCode = exitCode;
    // Waits for a scheduled creation in progress, so that a claimed creation time is not left without its ticket.
    stopping ??= (async () => {
      await Promise.all([scheduler.stop(), dueNotificationScheduler?.stop()]);
      await client.destroy();
      await db.destroy();
    })().catch((error) => {
      reportDiscordError(logMessages.discordError, error);
      process.exitCode = 1;
    });
    return stopping;
  }
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      logger.info({ signal }, logMessages.shutdown);
      void stop();
    });
  }

  try {
    await store.verifySchema();
  } catch (error) {
    reportDiscordError(logMessages.databaseUnavailable, error);
    await stop(1);
    return;
  }
  try {
    await dueNotificationStore?.verifySchema();
  } catch (error) {
    reportDiscordError(logMessages.dueNotificationDatabaseUnavailable, error);
    await stop(1);
    return;
  }
  // Creating tickets needs only Redmine and the database, so it does not wait for Discord.
  scheduler.start(SCHEDULER_INTERVAL_MS);

  client.on(Events.InteractionCreate, (interaction) => {
    if (interaction.guildId !== config.guildId) return;
    if (isRecurringIssueInteraction(interaction)) {
      void handleRecurringIssue(interaction);
      return;
    }
    void handleInteraction(interaction).catch((error) => respondToInteractionError(interaction, error));
  });

  client.on(Events.Error, (error) => reportDiscordError(logMessages.discordError, error));
  client.once(Events.ClientReady, async (readyClient) => {
    if (stopping) return;
    try {
      await readyClient.application.commands.set([command, recurringCommand, recurringListCommand], config.guildId);
    } catch (error) {
      reportDiscordError(logMessages.registrationFailed, error);
      await stop(1);
      return;
    }
    logger.info({ guildId: config.guildId }, logMessages.ready);
    if (dueNotification && dueNotificationScheduler) {
      // The notification is posted to Discord, so it starts once the client is ready.
      dueNotificationScheduler.start(SCHEDULER_INTERVAL_MS);
      logger.info(
        {
          channelId: dueNotification.channelId,
          hourOfDay: dueNotification.hourOfDay,
          daysAhead: dueNotification.daysAhead,
          timeZone: config.timeZone,
        },
        logMessages.dueNotificationStarted,
      );
    }
  });

  if (stopping) return;
  try {
    await client.login(config.token);
  } catch (error) {
    reportDiscordError(logMessages.connectionFailed, error);
    await stop(1);
  }
}

await start();
