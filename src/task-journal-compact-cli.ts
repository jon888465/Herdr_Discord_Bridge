#!/usr/bin/env node
import path from "node:path";
import { cliStateDirectory } from "./config.js";
import { runCompactCli } from "./task-journal-compact.js";

const result = runCompactCli(process.argv.slice(2), () =>
  path.join(cliStateDirectory(), "team-tasks"),
);
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exit(result.code);
