import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

for (const scenario of [
  "existing",
  "create",
  "ambiguous",
  "legacy",
  "create-local",
]) {
  test(`restart uses dedicated bridge workspace: ${scenario}`, () => {
    const dir = mkdtempSync(join(tmpdir(), "bridge-restart-"));
    try {
      const log = join(dir, "calls.jsonl");
      // 假 CLI 沒有副檔名；固定成 CommonJS，不受上層 "type": "module" 影響。
      writeFileSync(join(dir, "package.json"), '{"type":"commonjs"}');
      writeFileSync(
        join(dir, "herdr"),
        `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.BRIDGE_TEST_LOG, JSON.stringify(args)+'\\n');
const scenario = process.env.BRIDGE_TEST_SCENARIO;
const panes = [
 {pane_id:'w3:p1',tab_id:'w3:t1',workspace_id:'w3'},
 {pane_id:'w1:p6',tab_id:'w1:t6',workspace_id:'w1'},
 {pane_id:'w1:p1',tab_id:'w1:t1',workspace_id:'w1',agent:'agy'},
 {pane_id:'w2:p1',tab_id:'w2:t1',workspace_id:'w2',agent:'codex'},
 {pane_id:'w2:p2',tab_id:'w2:t1',workspace_id:'w2',agent:'agy'},
 {pane_id:scenario==='legacy'?'w2:p3':'w3:p3',tab_id:scenario==='legacy'?'w2:t1':'w3:t1',workspace_id:scenario==='legacy'?'w2':'w3',label:'Discord bridge'}
].filter(p => scenario !== 'create' || p.label !== 'Discord bridge');
const tabs = [
 {tab_id:'w3:t1',workspace_id:'w3',number:1,label:'1'},
 {tab_id:'w1:t1',workspace_id:'w1',number:1,label:'1'},
 {tab_id:'w1:t6',workspace_id:'w1',number:6,label:'Agents'},
 {tab_id:'w2:t1',workspace_id:'w2',number:1,label:'1'}
];
let result = {};
if(args[0]==='workspace' && args[1]==='list') result={workspaces: scenario==='create' ? [] : scenario==='ambiguous' ? [{workspace_id:'w3',label:'bridge'},{workspace_id:'w4',label:'bridge'}] : [{workspace_id:'w3',label:'bridge'}]};
if(args[0]==='workspace' && args[1]==='create') result={workspace:{workspace_id:'w3',label:'bridge'}};
if(args.join(' ')==='status server') { console.log('status: running'); process.exit(0); }
if(args[0]==='pane' && args[1]==='list') result={panes};
if(args[0]==='tab' && args[1]==='list') result={tabs};
if(args[0]==='tab' && args[1]==='create') result={tab:{tab_id:'w1:t7'},root_pane:{pane_id:'w1:p7'}};
if(args[0]==='agent' && args[1]==='list') result={agents:panes.filter(p=>p.agent)};
if(args[0]==='pane' && args[1]==='split') result={pane:{pane_id:'w2:p4'}};
if(args[0]==='plugin' && args[1]==='pane') result={pane:{pane_id:'w3:p5'}};
if(args[0]==='pane' && args[1]==='move') result={};
console.log(JSON.stringify({result}));
`,
        { mode: 0o700 },
      );
      writeFileSync(join(dir, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      // Pin the macOS system shell so Homebrew Bash cannot hide 3.2 regressions.
      const shell = process.platform === "darwin" ? "/bin/bash" : "bash";
      const run = spawnSync(
        shell,
        [
          resolve("scripts/run.sh"),
          ...(scenario === "create-local" ? ["-r", "--no-hooks"] : []),
        ],
        {
          env: {
            ...process.env,
            PATH: `${dir}:${process.env.PATH}`,
            HERDR_WORKSPACE_ID: "w2",
            BRIDGE_TEST_LOG: log,
            // herdr-server.log 寫進本案例目錄，stderr 尾段不混到其他執行的內容。
            TMPDIR: dir,
            BRIDGE_TEST_SCENARIO:
              scenario === "create-local" ? "create" : scenario,
          },
          encoding: "utf8",
          timeout: 20000,
        },
      );
      // 先看子程序結果，失敗時指出原因；逾時（status=null）不能當成預期拒絕。
      // 假 Herdr server 的啟動錯誤只寫進 herdr-server.log；附上尾段，逾時時才看得到真正原因（PR #460 review F5）。
      const serverLog = join(dir, "herdr-server.log");
      const serverTail = existsSync(serverLog)
        ? readFileSync(serverLog, "utf8").slice(-2000)
        : "(no herdr-server.log)";
      const output = `status: ${run.status} signal: ${run.signal}\nstdout: ${run.stdout}\nstderr: ${run.stderr}\nherdr-server.log tail: ${serverTail}`;
      assert.equal(
        run.error,
        undefined,
        `run.sh 子程序失敗：${run.error?.message}\n${output}`,
      );
      // 假 CLI 啟動失敗也會讓 run.sh exit 1，拒絕案例必須再核對拒絕原因。
      const rejection =
        scenario === "ambiguous"
          ? /Multiple workspaces named bridge/
          : scenario === "legacy"
            ? /Existing bridge panes outside the dedicated workspace: w2:p3/
            : undefined;
      assert.equal(run.status, rejection ? 1 : 0, output);
      if (rejection) assert.match(run.stderr, rejection, output);
      assert.ok(existsSync(log), `沒有任何呼叫紀錄\n${output}`);
      const calls = readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]);
      const context = `${output}\ncalls: ${JSON.stringify(calls)}`;
      if (rejection) {
        assert.ok(
          !calls.some((args) => ["close", "move", "create"].includes(args[1])),
          context,
        );
        return;
      }
      const created = calls.filter(
        (args) => args[0] === "workspace" && args[1] === "create",
      );
      assert.equal(
        created.length,
        scenario.startsWith("create") ? 1 : 0,
        context,
      );
      if (created.length) {
        assert.ok(created[0].includes("bridge"), context);
        assert.ok(created[0].includes("--no-focus"), context);
      }

      if (scenario === "create-local") {
        assert.ok(
          calls.some((args) => args.join(" ") === "plugin link . --enabled"),
          context,
        );
      }
      const moved = calls.filter(
        (args) => args[0] === "pane" && args[1] === "move",
      );
      assert.deepEqual(
        moved.map((args) => args[2]),
        ["w3:p5"],
        context,
      );
      assert.ok(moved[0].includes("w3:t1"), context);
      assert.deepEqual(
        calls
          .filter((args) => args[0] === "pane" && args[1] === "close")
          .map((args) => args[2]),
        scenario.startsWith("create") ? [] : ["w3:p3"],
        context,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
