// 以 node --import 預載：任何 discord.js Client.login 都留下記號並失敗，用來證明無 Discord 模式不登入。
import { createRequire } from "node:module";
import fs from "node:fs";
const require = createRequire(`${process.cwd()}/`);
const discord = require("discord.js");
discord.Client.prototype.login = async function () {
  fs.appendFileSync(process.env.LOGIN_MARK, "login\n");
  throw new Error("login must not be called");
};
