import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { configFilePath, loadConfig, type Config } from "./config.js";
import { collectAgentQuota } from "./agent-quota.js";

let config: Partial<Config> = {};
try {
  const plugin = join(
    homedir(),
    ".config/herdr/plugins/config/herdr-discord-bridge",
  );
  if (
    !process.env.HERDR_PLUGIN_CONFIG_DIR &&
    !existsSync(configFilePath()) &&
    existsSync(join(plugin, "config.json"))
  ) {
    process.env.HERDR_PLUGIN_CONFIG_DIR = plugin;
  }
  config = loadConfig();
} catch {
  /* Local kinds remain available without a valid bridge config. */
}
console.log(
  JSON.stringify(
    collectAgentQuota({
      profiles: config.agentProfiles,
      machines: config.machines,
    }),
    null,
    2,
  ),
);
