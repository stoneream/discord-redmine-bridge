function requireEnv(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} を設定してください。`);
  return value;
}

function readRedmineUrl() {
  const url = URL.parse(requireEnv("REDMINE_URL"));
  if (
    !url ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("REDMINE_URL に Redmine の HTTP または HTTPS のベース URL を設定してください。");
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

const DEFAULT_DB_PORT = 3306;

export function loadDatabaseConfig() {
  const portText = process.env.DB_PORT?.trim() || String(DEFAULT_DB_PORT);
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) {
    throw new Error("DB_PORT に 1〜65535 のポート番号を設定してください。");
  }
  return {
    host: requireEnv("DB_HOST"),
    port,
    database: requireEnv("DB_NAME"),
    user: requireEnv("DB_USER"),
    password: requireEnv("DB_PASSWORD"),
  };
}

export type DatabaseConfig = ReturnType<typeof loadDatabaseConfig>;

const DISCORD_ID_PATTERN = /^\d{17,20}$/;
const DEFAULT_DUE_NOTIFICATION_HOUR = 9;
const DEFAULT_DUE_NOTIFICATION_DAYS = 3;
const MAX_DUE_NOTIFICATION_DAYS = 30;

/** The due date notification settings, or null when no channel is set and the notification is off. */
export function loadDueNotificationConfig() {
  const channelId = process.env.DISCORD_DUE_NOTIFICATION_CHANNEL_ID?.trim();
  if (!channelId) return null;
  if (!DISCORD_ID_PATTERN.test(channelId)) {
    throw new Error("DISCORD_DUE_NOTIFICATION_CHANNEL_ID に Discord チャンネルの ID を設定してください。");
  }
  const hourText = process.env.DUE_NOTIFICATION_HOUR?.trim() || String(DEFAULT_DUE_NOTIFICATION_HOUR);
  const hourOfDay = Number(hourText);
  if (!/^\d{1,2}$/.test(hourText) || hourOfDay > 23) {
    throw new Error("DUE_NOTIFICATION_HOUR に 0〜23 の時を設定してください。");
  }
  const daysText = process.env.DUE_NOTIFICATION_DAYS?.trim() || String(DEFAULT_DUE_NOTIFICATION_DAYS);
  const daysAhead = Number(daysText);
  if (!/^\d{1,2}$/.test(daysText) || daysAhead > MAX_DUE_NOTIFICATION_DAYS) {
    throw new Error(`DUE_NOTIFICATION_DAYS に 0〜${MAX_DUE_NOTIFICATION_DAYS} の日数を設定してください。`);
  }
  return { channelId, hourOfDay, daysAhead };
}

export function loadConfig() {
  const token = requireEnv("DISCORD_TOKEN");
  const guildId = requireEnv("DISCORD_GUILD_ID");
  if (!DISCORD_ID_PATTERN.test(guildId)) {
    throw new Error("DISCORD_GUILD_ID に Discord サーバーの ID を設定してください。");
  }

  return {
    token,
    guildId,
    redmineUrl: readRedmineUrl(),
    apiKey: requireEnv("REDMINE_API_KEY"),
    database: loadDatabaseConfig(),
    dueNotification: loadDueNotificationConfig(),
    // Recurring tickets are scheduled in the process time zone, which the TZ environment variable sets.
    timeZone: Temporal.Now.timeZoneId(),
  };
}
