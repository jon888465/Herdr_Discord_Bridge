import { AttachmentBuilder, type Message } from "discord.js";
import type { DiscordAdapter } from "./discord.js";
import { splitDiscordText } from "./format.js";

/** 無 Discord 模式（discord.enabled=false）下所有 Discord 專屬功能共用的固定訊息。 */
export const DISCORD_DISABLED_MESSAGE = "bridge 未啟用 Discord";
export const DISCORD_DISABLED_APPROVAL_MESSAGE =
  "bridge 未啟用 Discord，Discord 核准不可用；未放行";
export const DISCORD_DISABLED_NOTICE =
  "herdr-discord-bridge: 無 Discord 模式（discord.enabled=false）；不登入 Discord，notify: discord: 通知與 herdr-discord-send 不可用";

/** console／autopick 的本機 context 沒有 Discord：輸出沿用 createConsoleContext 的 message 語意。 */
function isLocalMessage(message: unknown): message is Message {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as { channelId?: unknown }).channelId === "local-console"
  );
}

type Channel = { send: (payload: unknown) => Promise<unknown> };

const LOCAL_OUTPUT: Record<string, (...args: never[]) => Promise<unknown>> = {
  async reply(message: Message, content: string) {
    const chunks = splitDiscordText(content);
    const first = await message.reply({ content: chunks[0] });
    for (const chunk of chunks.slice(1))
      await (message.channel as unknown as Channel).send(chunk);
    return first;
  },
  async editProgress(message: Message, content: string) {
    await message.edit({ content: splitDiscordText(content)[0] });
  },
  async postOutput(message: Message, content: string) {
    for (const chunk of splitDiscordText(content))
      await (message.channel as unknown as Channel).send({
        content: chunk,
        allowedMentions: { parse: [] },
      });
  },
  async postFiles(message: Message, files: { path: string; name: string }[]) {
    if (!files.length) return;
    await (message.channel as unknown as Channel).send({
      files: files.map((f) => new AttachmentBuilder(f.path, { name: f.name })),
      allowedMentions: { parse: [] },
    });
  },
};

const disabled = new WeakSet<object>();

const NO_OP = new Set([
  "start",
  "stop",
  "onCommand",
  "onApproval",
  "onPrompt",
  "onModelSelect",
  "setPaused",
]);

/**
 * 無 Discord 時給 main／runtime 用的 DiscordAdapter 替身：不建立 discord.js Client，
 * 生命週期方法為 no-op，其餘送訊息的方法一律拒絕（固定訊息，不含內容）。
 */
export function createDisabledDiscord(): DiscordAdapter {
  const proxy = new Proxy(
    {},
    {
      get(_target, property) {
        if (typeof property !== "string") return undefined;
        // 不能被當成 thenable，否則 await／return 這個物件會觸發拒絕。
        if (property === "then") return undefined;
        if (property === "name") return "discord-disabled";
        if (property === "isPaused") return () => false;
        if (NO_OP.has(property)) return async () => undefined;
        const local = LOCAL_OUTPUT[property];
        if (local)
          return async (...args: unknown[]) => {
            if (isLocalMessage(args[0]))
              return (local as (...a: unknown[]) => Promise<unknown>)(...args);
            throw new Error(DISCORD_DISABLED_MESSAGE);
          };
        return async () => {
          throw new Error(DISCORD_DISABLED_MESSAGE);
        };
      },
    },
  ) as unknown as DiscordAdapter;
  disabled.add(proxy);
  return proxy;
}

export function isDiscordDisabled(discord: unknown): boolean {
  return typeof discord === "object" && discord !== null && disabled.has(discord);
}

/** Discord 專屬核准流程的入口守衛：無 Discord 時一律明確拒絕。 */
export function assertDiscordApprovalAvailable(discord: unknown): void {
  if (isDiscordDisabled(discord))
    throw new Error(DISCORD_DISABLED_APPROVAL_MESSAGE);
}
