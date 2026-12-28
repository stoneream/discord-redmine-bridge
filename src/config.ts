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

export function loadConfig() {
  const token = requireEnv("DISCORD_TOKEN");
  const guildId = requireEnv("DISCORD_GUILD_ID");
  if (!/^\d{17,20}$/.test(guildId)) {
    throw new Error("DISCORD_GUILD_ID に Discord サーバーの ID を設定してください。");
  }

  return {
    token,
    guildId,
    redmineUrl: readRedmineUrl(),
    apiKey: requireEnv("REDMINE_API_KEY"),
    database: loadDatabaseConfig(),
    // Recurring tickets are scheduled in the process time zone, which the TZ environment variable sets.
    timeZone: Temporal.Now.timeZoneId(),
  };
}
