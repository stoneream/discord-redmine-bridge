CREATE DATABASE IF NOT EXISTS discord_redmine_bridge_dev CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS discord_redmine_bridge_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'discord_redmine_bridge_dev'@'%' IDENTIFIED BY 'discord_redmine_bridge_dev';
ALTER USER 'discord_redmine_bridge_dev'@'%' IDENTIFIED BY 'discord_redmine_bridge_dev';
GRANT ALL PRIVILEGES ON discord_redmine_bridge_dev.* TO 'discord_redmine_bridge_dev'@'%';

CREATE USER IF NOT EXISTS 'discord_redmine_bridge_test'@'%' IDENTIFIED BY 'discord_redmine_bridge_test';
ALTER USER 'discord_redmine_bridge_test'@'%' IDENTIFIED BY 'discord_redmine_bridge_test';
GRANT ALL PRIVILEGES ON discord_redmine_bridge_test.* TO 'discord_redmine_bridge_test'@'%';
