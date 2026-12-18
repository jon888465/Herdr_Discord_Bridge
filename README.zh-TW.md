# Herdr Discord Bridge（繁體中文）

卡片通知（2026-11-07，待實機驗收）：有記錄通知對象的卡，CI／merge 結果改由卡片通知送出；沒有記錄的卡維持原本回報到原 thread。選填 `notify: discord:<thread id>` 或 `notify: agent:<pane id>:<terminal id>:<agent>`；Discord thread import／assign 自動記錄，Agent 自填，匯入不信任來源。無來源舊卡不通知、不猜。重要節點（含唯讀卡的 `completed`；寫入卡不發完成通知）只送原 thread／pane；working／blocked 排隊、送前核對身分。先認領，當機寧漏不重送，Discord 明確失敗最多三次。只傳 id、標題、事件、完整 PR 網址、分類原因，失敗不改流程。bridge 已於 2026-11-07 重啟載入；不做停滯提醒。見 SPEC.md。

從 Discord 控制已在 Herdr pane 中執行的 coding agent。Bridge 使用 Discord outbound Gateway WebSocket 與 Herdr local socket，不提供公開 HTTP endpoint，也不會取代 Herdr 的 PTY/runtime。

[English](README.md) | 繁體中文

Agent quota 快用完時，可請 CLI 讀取 [handoff-session skill](skills/handoff-session/SKILL.md)
保存交接資訊，或由另一 CLI 復原指定 session，來源包含 Grok Build。整個目錄可稍後手動安裝。
Skill 可讀本機 `grok export`；Bridge runtime 不解碼 Grok session 檔。
詳見[用法及與 bridge handoff 的差異](docs/session-handoff.md)。
目前無供應商 quota 自動監控；Bridge Phase 4 支援明確額度回報與驗證切換（見下方），真實跨 CLI 驗收仍待完成。

## 安裝與啟動

從 GitHub 安裝並啟用 plugin：

```text
herdr plugin install jon888465/Herdr_Discord_Bridge --ref main --yes
herdr plugin enable herdr-discord-bridge
```

取得設定目錄並建立設定檔：

```text
herdr plugin config-dir herdr-discord-bridge
cp config.example.jsonc <confiig-dr>/config.json
```

**不用 Discord 執行（ISSUE-258）：**在 `config.json` 寫 `"discord": { "enabled": false }`（必須是布林 false）即可不設 bot token 啟動。bridge 不會登入 Discord、不使用環境變數中的 token，啟動時印一次提示。Herdr runtime 的 console／`card` 指令、autopick 與 card loop、PR／CI／merge 輪詢、卡片流程紀錄、遠端 machine、`notify: agent:` 通知照常；`notify: discord:` 通知略過（只記固定短句、不重試），`herdr-discord-send` 回報「bridge 未啟用 Discord」並以非零結束（bridge 在每個使用者共用的 `send.sock` 旁綁定獨立的 `send-disabled.sock` 停用標記，CLI 先查它，所以不會連到同一使用者的 Discord bridge；共用的 `send.sock` 與 `hooks.sock` 不被佔用，兩種啟動順序 Discord bridge 都能正常綁定。無 Discord bridge 運行時，預設 CLI 即使另有 Discord bridge 也回報停用；要送到那一個請設 `HERDR_DISCORD_SEND_SOCKET`）；console 的 `threads`／`thread` 指令回報 Discord 未啟用，Discord 專屬核准不可用（不會放行）。Core runtime 只做原有的 Core 初始化、持有單一實例鎖（以 `config.json` 的正規路徑為 key（只改 state 目錄不能繞過），與 Herdr runtime 共用）並在 SIGINT／SIGTERM 正常關閉。`enabled` 為 true 或未寫而缺 token 時仍會明確報錯。狀態：僅原始碼、build 與自動化測試；實機驗收待做。

在 `config.json` 填入 Discord bot token，以及明確的 guild/channel/user allowlist（任一份留空代表該維度全部拒絕，ISSUE-159）。也可以使用 `HERDR_DISCORD_BOT_TOKEN` 或 `DISCORD_BOT_TOKEN` 環境變數。不要把真實設定檔或 token commit 進 Git。等待上限有兩個獨立設定（ISSUE-124）：`approvalTimeoutMs`（預設 900000 毫秒）只管批准提示的有效期；`teamTurnTimeoutMs`（預設 3600000 毫秒（1 小時））是 Team 任務每個回合的等待上限，大卡跑不完請調它。必須在 Discord Developer Portal 開啟 Message Content Intent。若要讓沒有其他 bot 在線的已綁定 thread 免 mention，另需開啟 Server Members Intent 與 Presence Intent，並設定 `discord.soloThreadNoMention: true`。

啟動 bridge：

```text
herdr plugin pane open \
  --plugin herdr-discord-bridge \
  --entrypoint bridge
```

啟動後可用以下命令找 pane、讀取輸出或查看 process：

```text
herdr pane list
herdr pane read <pane_id> --lines 50
herdr pane process-info --pane <pane_id>
```

## 更新 GitHub 版本

先用 pane-open 回應中的 `pane_id` 關閉舊 pane，再重新安裝並啟動：

```text
herdr plugin pane close <pane_id>
herdr plugin install jon888465/Herdr_Discord_Bridge --ref main --yes
herdr plugin pane open \
  --plugin herdr-discord-bridge \
  --entrypoint bridge
```

安裝流程會執行 plugin build。pane 啟動的編譯入口是 `node dist/src/index.js`。

## 使用本地修改

在 push 到 GitHub 前，可直接 link 目前 checkout：

```text
./scripts/run.sh
```

使用這個 script 時：

```text
./scripts/run.sh       # 只啟動，不 rebuild 或 reinstall
./scripts/run.sh -r    # npm ci、build，並執行本地 checkout
./scripts/run.sh -rg   # 從 GitHub 重新安裝 main 並啟動
```

`run.sh` 的所有後端與模式都需要 `jq`；缺少時印「需要 jq；請先安裝。」並在呼叫 npm、herdr、herdr-core 之前以 exit 1 結束，`--help` 仍可使用。

如果 Herdr server 尚未啟動，`run.sh` 會先自動啟動 headless server 並等待 socket ready，再執行 bridge pane 流程；不需要先手動輸入 `herdr`，也不會停止既有 Herdr server。

Herdr 後端的三種模式固定使用名為 `bridge` 的專用 workspace 之 tab 1；不存在時以專案 cwd 建立並保留 focus，同名多個則拒絕。其他 Agent pane 留在原位置。若其他 workspace 仍有舊 bridge，script 會列出 pane ID 並停止，需先明確搬移或停止舊 bridge，避免兩個 bot 程序同時執行。只替換專用 tab 中明確標示且無 Agent 的 bridge pane，不修改 plugin 設定或 Discord token。

### 選擇 Herdr 或 Herdr Core

```text
Usage: scripts/run.sh [--herdr|--core] [-r|-rg]
Backend defaults to --herdr. Options may appear in any order.
-r: rebuild local checkout; -rg: reinstall from GitHub (Herdr only).
--core -rg is unsupported; no changes are made.
```

上面的既有命令維持 Herdr 行為；`--herdr` 可明確選擇。Core 需安裝 herdr-core（已測 hc 0.1.20）、Node.js、npm 與 jq。`./scripts/run.sh --core -r` 建置目前 checkout 並開 Core terminal，terminal 帶由專案路徑推導的 `herdr.space`／`herdr.tab` 標籤，Herdr Desktop 會在以專案資料夾命名的 space 顯示 bridge pane（Desktop 會把該 terminal 設成 keep；bridge 結束後若留下 shell，run.sh 會判定 stale 並要求 `herdr-core kill`）；`./scripts/run.sh --core` 使用既有 build。旗標可任意排序；重複／互斥／未知參數及 Core -rg 都在 runtime/npm 呼叫前 exit 2；-h/--help 印 usage。

直接用 Node 啟動時，選擇優先序為 `HERDR_BRIDGE_RUNTIME` > config `runtime` > `herdr`，未知值失敗且不 fallback。Core 沿用 bridge 設定目錄（預設 `~/.config/herdr-discord-bridge/config.json`，可由 HERDR_PLUGIN_CONFIG_DIR 覆蓋），填好 Discord token／allowlists，並設定：

```json
{"runtime":"core","coreAllowedTerminals":["t2"],"allowedWorkspaceIds":[],"machines":[]}
```

地址應由 Core 查得，不要直接照抄 t2。coreAllowedTerminals 為空時仍可列出／讀取，但拒絕所有輸入；輸入也須重新查到 live terminal 且 Core identity 相符。非空 allowedWorkspaceIds 或舊 machines 會讓 Core 啟動失敗。Core socket 選擇為 `HC_SOCKET` > 未設 HC_SESSION 時 Core terminal 注入的 `HC_TERMINAL_SOCKET` > 依 session（`HC_SESSION`，預設 default）的 `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`（Linux Core 的實際位置）與 `$XDG_STATE_HOME|~/.local/state/herdr-core/<session>/<session>.sock`（macOS）兩個候選，取實際存在者，都不存在取 XDG_RUNTIME_DIR 候選（例如 Linux 的 `/run/user/1000/herdr-core/default.sock`）；HERDR_SOCKET_PATH 僅屬 Herdr，Core config.toml 的 `socket` 不解析，該情況須明確設 HC_SOCKET。以 Herdr plugin 安裝時，config.json 在 `herdr plugin config-dir herdr-discord-bridge`，不是 standalone 預設目錄 `~/.config/herdr-discord-bridge`。沒有指定 HERDR_PLUGIN_CONFIG_DIR 時，`run.sh --core` 先用 standalone 的檔案，沒有就改用 `~/.config/herdr/plugins/config/herdr-discord-bridge/config.json` 與 Herdr 的 plugin state 目錄 `~/.local/state/herdr/plugins/herdr-discord-bridge`，並印 `Using Herdr plugin config: …`。兩邊都沒有時在任何 npm／herdr-core 呼叫前拒絕並印出路徑；明確指定的目錄缺檔時不會被覆寫，只會印提示（ISSUE-151）。

Core 目前只支援列出、visible 畫面讀取、送出、按鍵與 runtime 狀態：`/herdr agents`、`read [terminal]`、`ask <terminal> <text>`、`status`、`agent keys <terminal> <keys...>`、`cancel [terminal]`。thread 內先以 `target <terminal>`、`use <terminal>` 或 `agent use <terminal>` 明確綁定授權目標，才能轉送自由文字。read 固定 lines:0，不完整時附註；未回報 status 保持 unknown。send 不強制回答 blocked，也不重送送達不明的輸入。workspace、Team/card、pool/start、worktree、handoff、approval、failover 等其他指令明確拒絕。此最小 Core 模式沒有自動 final 串流，請用 read 查看輸出；後文未特別註明的命令說明適用 Herdr。

Core run.sh 先查 status，只有明確 no core running 的失敗才 start 一次並有界等待；其他錯誤停止。它以 live terminal 的 bridge role/project 查重，ls 缺 labels 時用 get 補查，已存在就拒絕。不 kill/rm terminal、不 stop/restart Core，也不呼叫舊 herdr CLI。同 bot instance lock 跨後端防重，正式 bridge 已執行時須由操作者明確處理；`Core bridge terminal: <address>` 只確認建立 terminal，不代表 Discord 登入成功。

已安裝的 Herdr launcher 支援 --env，因此預設／--herdr 明確傳 `--env HERDR_BRIDGE_RUNTIME=herdr`，即使 plugin config 設 core 也固定新程序走 Herdr，不改寫 config。Core 明確傳 HERDR_PLUGIN_CONFIG_DIR／HERDR_PLUGIN_STATE_DIR（caller 值或解析出的預設）、caller 有設定的 HC_SOCKET／HC_SESSION；先清除繼承的 Core 定位變數再套值。token 不進 argv：新程序清除 HERDR_DISCORD_BOT_TOKEN／DISCORD_BOT_TOKEN，使用 JSONC config.json 的 discord.botToken。caller 僅環境 token、檔案無 token 時，run.sh 在啟動前拒絕；請將 token 放入私人設定檔。

Core state directory 使用獨立 core-routing.json／core-discord.json，不遷移舊 Herdr 路由。可用 `HERDR_BRIDGE_RUNTIME=core node dist/src/index.js --dry-run` 唯讀驗證。2026-11-12 自動化與本機 Core dry-run 已通過；尚未部署、執行中的 bridge 尚未重啟，Core／Herdr 實機啟動與 Discord 往返仍待驗收。設計、錯誤、限制與驗收步驟見 [Herdr Core runtime](docs/herdr-core-runtime.md)，追蹤 ISSUE-151。

若要手動執行：

```text
herdr pane list
herdr plugin pane close <pane_id>
npm ci
npm run build
herdr plugin unlink herdr-discord-bridge
herdr plugin link . --enabled
herdr plugin pane open \
  --plugin herdr-discord-bridge \
  --entrypoint bridge
```

### Linux X11／ibus 中文輸入（ISSUE-152）

Herdr Desktop 0.1.15 在 Linux X11＋ibus、zh_TW.UTF-8 環境，直接輸入中文可能出現 `%/2…big5…` 亂碼；剪貼簿貼上正常。2026-11-12 使用者已確認：以英文 UTF-8 locale 啟動專用 ibus XIM bridge，再讓 Desktop 使用它，可以直接輸入中文。

之後用這支腳本啟動 Desktop：

```bash
./scripts/run-herdr-app.sh
```

若 Desktop 已用原本的 ibus 開啟，先關閉該視窗再執行。腳本查核 X11 selection owner，重用仍存活的 `ibus-herdr`，沒有才以 `LC_ALL=en_US.UTF-8` 啟動；須有該 locale、ibus-x11、Python 3／libX11、flock 與正常的 XDG_RUNTIME_DIR。啟動有界等待並序列化，log 在 `$XDG_RUNTIME_DIR/herdr-ibus-x11.log`；專用 XIM 保留供後續開窗使用，不停止原 ibus、不改全域語系或私人設定。若外部同名 XIM 使用不同 locale，腳本不能驗證其編碼環境；請勿用同名啟動其他服務。

腳本會自動完成以下兩步，不需要事先手動啟動 ibus-x11。若要手動對照，先關閉原 Desktop 視窗，在一個終端機執行並保持它開著：

```bash
env LC_ALL=en_US.UTF-8 /usr/libexec/ibus-x11 --server-name=ibus-herdr
```

再於另一個終端機執行：

```bash
env XMODIFIERS=@im=ibus-herdr herdr-app
```

上面是本機 Ubuntu 已驗證的路徑；腳本另會尋找 PATH 或 `/usr/lib/ibus/ibus-x11`。已有 `ibus-herdr` 時腳本會重用，避免重複啟動。

2026-11-12 launcher 首次實機驗收發現：專用 XIM 退出後 root 的 `XIM_SERVERS` 可能仍留有名字，舊腳本會誤判可重用，導致完全無法輸入注音。現改查實際 selection owner，owner 為 0 時重新啟動。2026-11-12 使用者已確認修正後 launcher 可輸入注音；若看見 portal Settings／DRI3 警告，不能僅憑這些訊息認定是輸入法根因。

`./scripts/run.sh --core` 仍負責啟動 Discord bridge；它無法修正已開啟 Desktop 的輸入法環境。兩支腳本按需求分別執行，launcher 不啟動／重啟 bridge。

這是 **Linux X11 XIM 的特定問題**。macOS 不使用這條輸入路徑，腳本會直接執行 herdr-app；本次沒有實測 macOS 中文輸入，不宣稱所有平台／輸入法都已驗收。Wayland 亦直接啟動，不套用此 workaround。底層解碼問題仍待上游修正。

## 切換模型

使用目前 thread 的 Agent：

```text
/herdr model <model>
```

指定 Agent：

```text
/herdr model <agent-name-or-pane-id> <model>
/herdr discord enable|disable|status
```

切換不會重啟 pane 或清除對話；Agent 工作中時會拒絕切換。實際的 model
command 由 CLI adapter 處理，避免 Codex、Antigravity（`agy`）與其他 CLI
互相使用錯誤語法。

`/herdr model` 會顯示 Discord dropdown，列出該 CLI adapter 的 model 選項；也
可以直接指定 model 名稱。model 名稱仍需符合該 CLI 支援的名稱。
Claude 選單使用 `sonnet`、`opus`、`haiku` alias，送出 `/model <name>`；可用性依 CLI／帳號決定。

要暫停 Discord command 與 approval 處理但保持 bot 連線，可使用：

```text
/herdr discord disable
/herdr discord status
/herdr discord enable
```

只有 `discord.allowedUserIds` 內的 user ID 可以變更狀態。重建 script 會把 bridge
放在 tab 1 但不 focus；保留原本的 active tab，之後開啟的其他 Agent pane 就不會
因為重建流程被帶到 tab 1。

## Discord 單 Agent 回覆擷取行為

每次收到 prompt 時，bridge 會先記錄 Herdr terminal snapshot，然後只轉送該 prompt 之後產生的最新回覆，不會重送 prompt 以前的歷史內容。

不同 CLI 的 prompt 格式由 adapter 分開處理：

- Codex：`› prompt`
- Antigravity / `agy`：`> prompt`
- OpenCode：`> prompt`
- Grok：1.0.46 方形回答框與帶完成 footer 的無框回答，去除 UI 外框、捲軸與首行時間；支援折行的 Bridge 標記。不是原生 transcript，截斷或格式變更仍可能擷取不完整（見 ISSUE-023）。
- Claude：比對多行 prompt，清理訊息 gutter、輸入列與工具結果區塊；仍為終端摘錄，沒有原生 transcript adapter（ISSUE-026）。
- pi：以 prompt 回顯為邊界，清理輸入框／頁尾、spinner 與 `$ cmd … Took` 工具區塊；仍為終端摘錄，沒有 transcript adapter，待實機驗收（ISSUE-033）。
- 未知 CLI：使用保守的通用 adapter

model/path 等 terminal UI metadata 會被過濾。如果找不到可靠的 prompt 邊界，bridge 不會把整份歷史 snapshot 當作回覆轉送。

Agent 完成後，回覆會更新原本的 progress message；預設不會另外發送 `done` 通知。 回應標頭的 WK（Workspace） 會同時顯示 Herdr ID 與名稱（名稱可取得時）。只有 `blocked` 狀態會依設定發送額外通知。

## Discord 指令

支援 mention 形式：

```text
@bridge agents
@bridge use codex
@bridge help
```

也支援 `/herdr` 前綴形式：

```text
/herdr workspaces
/herdr wk use <workspace-id-or-name>
/herdr agents
/herdr status
/herdr current
/herdr use <agent-name-or-pane-id>
/herdr ask <prompt>（pane 使用目前選定 Agent）；Discord 使用 ask <agent-name-or-pane-id> <prompt>
/herdr target <agent-name-or-pane-id>
/herdr assign <agent-name-or-pane-id> <prompt>
/herdr model <model>
/herdr model <agent-name-or-pane-id> <model>
/herdr read <agent-name-or-pane-id>
/herdr wait <agent-name-or-pane-id>
/herdr cancel <agent-name-or-pane-id>
/herdr handoff <from-agent> <to-agent> [instruction]
/herdr team list
/herdr team add <agent-name-or-pane-id>
/herdr team remove <agent-name-or-pane-id>
/herdr team ask [--coding] <prompt>
/herdr team discuss [--rounds N] <topic>
```

設定 `requireMention` 後，兩種 command 都必須 mention bot，例如 `@bridge agents` 或 `@bridge /herdr agents`。在已 mapping 的 thread 中，普通文字會被當作 active Agent 的 prompt；在頻道中選取 Agent（`agent use`）後，`@bot 文字` 也會送給該 Agent，無選取時 bot 會提示。
在 `bridge>` 執行 `agent use <pane>` 後，只保存對話目標，不自動刷出 CLI 畫面。本次發問只顯示相符的回答；`attach [pane]` 才顯示終端快照（40 行／6,000 字元），`watch [pane]` 顯示狀態變化，`detach` 回對話模式。檢視其他 pane 不改對話目標。blocked 問題仍會顯示並可回答。attach 是有界快照 inspector，不是完整 stdout/stderr 或原生 PTY attach；不自動送往 Discord。

直接輸入 `ask <文字>` 或非指令文字：idle/done 時發問，blocked 時回答 bridge 已顯示的問題。問題已變更或尚未顯示時，先看新問題再回答；同一問題不重複送答。`help`、`current`、`agent`、`agent use`、`wk` 等控制指令在 working／blocked 時仍可用；working/unknown 時不插入新 prompt。答案開頭若是指令名稱，請用 `ask current` 等明確格式。顯示輸出時保留正在編輯的輸入。多 Agent 以 team questions/reply 明確指定問題；Discord mirror 仍待做。

`team list` 隱藏已刪除的本機 workspace，但不刪持久化 mapping；存活 workspace 的 stale 成員與尚無法確認是否刪除的遠端 Team 仍保留顯示（ISSUE-178）。`team ask` 會略過 stale Worker 並在回條列出，可用 `team remove <pane>` 移除（ISSUE-189）。

`bridge>` 的 Agent 選取以 workspace scope 保存；Discord user／thread mapping 仍各自獨立。請輸入 `agent use <pane ID>` 後再執行 `current`。

臨時啟動 Agent：`agent start <machine:agent:model:level> [--cwd <路徑>]`（Discord 加 `/herdr`）。省略的 `machine`／`agent` 沿用目前 Agent，省略的 `model`／`level` 用 CLI 預設，例如 `agent start :codex:gpt-6.1-sol:medium`。不自動 `agent use`、不自動確認信任提示。見 `SPEC.md`、ISSUE-114（尚未實機驗證）。

agy 的信任提示（ISSUE-113，已實作、待實機驗收；使用者預先授權）：bridge 啟動本機 agy 前，會把**自己建立的卡片 worktree** 的完整路徑加入 agy 的 `trustedWorkspaces`，卡片清理時只移除它自己加的那一筆；不信任 `agent start --cwd` 或其他路徑，一般遠端 agy 仍需人工處理，bridge 不對 pane 送按鍵（唯一例外：卡片的 remote agy reviewer，見 ISSUE-143）。例外：你在 `config.json` 的 `agyTrustedDirectories` 明列的絕對路徑（預設空），本機 agy 的工作目錄正好等於其中一個時，bridge 也會補進信任清單，且不會自動移除。

### 選擇 Agent

選擇 workspace 與選擇 Agent 是兩個不同動作。要把 Discord thread 導向
Herdr 中已經執行的 Agent，請依序輸入：

```text
@bridge agents
@bridge use w2:p1
@bridge current
```

`wk use <workspace>` 只會記錄 workspace route，不會移動、重啟或自動選擇
Agent。請使用 `agents` 清單顯示的 pane ID；如果不同 workspace 有同名 Agent
（例如都叫 `codex`），不要只輸入 Agent 名稱。

## 開發與驗證

```text
npm ci
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

`npm test` 透過 `scripts/run-tests.mjs` 執行 `node --test`。同時執行的測試檔數預設為
`max(2, availableParallelism() - 1)`（4 核為 3，1–2 核為 2）。可用環境變數覆寫為正整數，
例如 `HDB_TEST_CONCURRENCY=1 npm test`；不合法的值（0、負數、非整數、空字串）會明確報錯，
不會默默退回預設。

主要 output adapter 位於 `src/cli-adapter.ts`，Discord/Herdr routing 主流程位於 `src/main.ts`。

### Discord 與 bridge console 共用 mapping

在 `bridge>` 依序輸入 `threads`、`thread <清單中的 thread ID>`、`current`。
之後兩邊共用同一份 active Agent；Team 以 workspace 為 scope，任何授權 Discord thread 都能看到同一 Team。
選取會保存，重啟後仍有效。輸入 `thread off` 回到本機獨立路由。
未知或未授權 thread 會拒絕。本機回覆仍輸出在 pane；這不會啟用 Agent pane
直接對話的 Discord 鏡像功能。

正常啟動會在登入 Discord 前拒絕同一 bot 的第二個本機實例，鎖不依賴 workspace 或 config directory；Linux 即使異常退出也會釋放。舊版沒有此鎖，首次升級仍需先處理舊 bridge 程序。

附件目錄 `<cwd>/.herdr-discord-bridge/attachments/message-*` 超過 3 天會自動清理（啟動時與每 6 小時，本機與遠端皆是；ISSUE-043）。

## 遠端 Herdr 機器

用 `herdr machine add` 加入遠端機器後，在 plugin `config.json` 加入 `machines`（見 [設定範例](config.example.jsonc)）：`id`、`ssh`（`~/.ssh/config` 的 Host）與遠端 Herdr API socket 的絕對路徑 `socket`。bridge 會以 `ssh -L` 轉發該 socket，遠端 Agent 的 ID 帶 `<id>:` 前綴（如 `agy-machine:w2:p1`），沒帶前綴的一律是本機。支援文字對話與 Discord → 遠端 Agent 的附件（經 ssh 上傳到遠端 cwd）；不支援 Agent → Discord 的檔案回送與 `herdr-discord-send`。文字對話已驗收，遠端附件待驗收（ISSUE-041）。

Machine 也可設定 `{"id":"server","host":"example.com","user":"alice","port":2222,"socket":"/run/user/1000/herdr.sock"}`。ssh 與 host 同時存在時，只要 `ssh` 是 `~/.ssh/config` 已設定的 Host（由 `ssh -G` 判定） 就仍用該 alias，ssh 不認得時才回退 user／host／port；user 省略用 SSH 預設，port 省略用 22。沒有 host 時既有 ssh alias 原樣可用，不修改 `~/.ssh/config`。Card 看板 Machine 檢視按 `e`／Enter 編輯三個欄位；儲存先備份 config.json、只替換 machines array，重啟 bridge 後生效。狀態代表執行中 bridge 的觀測，不代表新設定已連線；真實 SSH／Herdr 尚待驗收（ISSUE-167）。Machine 檢視按 `o` 連線、`x` 斷線（手動斷線後顯示「已斷線」、不自動重連，不自動重連，並記在 state 目錄的 `machine-disconnected.json`，bridge 重啟後仍維持斷線，按 `o` 才連線）；若 Herdr 要求先重啟遠端 server 才能存新埠（ISSUE-177 階段 1，2026-11-20 已實作、尚未部署與實機驗收），`o` 會顯示會中斷什麼並要求緊接著對同一台再按 `o`；遠端若跑著 bridge，換埠成功後會一併重開（階段 2，2026-11-20 已實作、尚未部署與實機驗收；以 `Discord bridge` 標題的 pane 判斷）；有進行中的工作時會先拒絕並提示，緊接著對同一台再按 `x` 才強制斷線。看板經 config 目錄下的本機 Unix socket 與 bridge 溝通；實機 SSH 斷線／再連線尚待驗收（ISSUE-166）。按兩次 `R` 可從看板重啟 bridge（有進行中的 Discord 串流時拒絕；執行 `scripts/run.sh` 但不重建，**不會載入新程式碼**：要部署新版請在終端機執行 `scripts/run.sh -r`，只按 `R` 跑的仍是舊的建置；2026-11-18 已實機驗收，ISSUE-169）。


### 埠會變動的 machine（例如 devtunnel 轉發到 127.0.0.1）

Herdr 側邊欄的 machine 與 bridge 的 `machines` 是**兩套各自獨立的連線與設定**：看板的 `x`／`o` 成功後會一併 `herdr machine disable`／`enable` 對應的那台（對應規則：bridge 的 `ssh` 等於 Herdr 的 target，沒設 `ssh` 就比 label），但**不會改 Herdr 存的目標**。bridge 啟動時，`ssh` 別名加 `port` 的 machine 若 Herdr 有同別名不同埠的項目，會換成新埠（新增、確認 reachable、移除舊的、改回原 label；失敗就復原並保留舊的；2026-11-18 已實機驗收，ISSUE-170）。

位址固定為 `127.0.0.1`、只有埠會變時，不要用 `Host 127.0.0.1` 把金鑰綁在位址上（會套到所有走本機轉發的連線），也不要把埠寫死在 `~/.ssh/config`。用「別名＋不寫 Port」：

```
Host devbox
    HostName 127.0.0.1
    User <帳號>
    IdentityFile ~/.ssh/devbox
    IdentitiesOnly yes
```

- `Host` 比對只看主機名、不看埠，所以只有明確用別名 `devbox` 才會套用這把金鑰；手動連線用 `ssh -p <新埠> devbox`，命令列的 `-p` 優先於設定檔。
- **Herdr：**目標用 `ssh://devbox:<埠>`，例如 `herdr machine add ssh://devbox:50123 --label devbox`（2026-11-18 以 Herdr 0.9.5 實測可連線）。Herdr 沒有修改既有 machine 目標的指令，埠變了要重加：先用新的 label 加入並確認 `herdr machine status` 為 `reachable`，再 `herdr machine remove <舊 profile id>`、`herdr machine rename <新 profile id> --label devbox`。
- **bridge：**設 `"ssh": "devbox", "port": 50123`（不要寫 `host`），bridge 會執行 `ssh -p 50123 devbox`：別名提供帳號與金鑰，埠由你改；在看板 Machine 檢視按 `e`／Enter、`host` 與 `user` 留空、只改 `port`，重啟 bridge 生效。`ssh` 與 `host` 同時存在時仍原樣用別名，`port` 只在回退 host 時使用（ISSUE-168）。
- 公鑰已加入遠端 `authorized_keys` 仍會被問密碼時，先確認 ssh 到底有沒有提供那把金鑰：用 `ssh -G <目標>` 看 `identityfile`；用 `ssh://帳號@位址:埠` 這種目標時 ssh 只會試預設金鑰（`id_ed25519` 等），不會試別的檔名。
- 連線被拒絕（`Connection refused`）是那個埠沒有東西在聽（轉發掉了或遠端 sshd 停了），不是金鑰問題；Herdr 會一直停在 reconnecting。新埠第一次連線會要求確認主機金鑰（`known_hosts` 以位址加埠記錄），請核對指紋後互動接受一次。
- 本機與遠端的 Herdr 版本要夠新：0.9.1 的客戶端連 0.9.5 的伺服器曾顯示 `! attention`，升級客戶端後恢復（原因是推測，Herdr 0.9.5 才有 `herdr machine status`／`reconnect` 可看實際錯誤）。Homebrew 安裝的 Herdr 用 `brew upgrade herdr`，`herdr update` 會拒絕。
- Herdr 的 shell 若是從背景工作階段（沒有 GUI 登入環境）啟動的，鑰匙圈操作會失敗（例如 `devtunnel connect` 的 `-25308`，`errSecInteractionNotAllowed`）；用 `security show-keychain-info ~/Library/Keychains/login.keychain-db` 驗證，之後請從 Herdr 的 UI app（登入的 GUI 工作階段）啟動伺服器，不要由背景程式啟動。有回報換一個環境重新啟動伺服器後此錯誤就消失，根因尚未確認。注意 `scripts/run.sh` 在伺服器沒跑時仍會自行啟動無介面伺服器（ISSUE-168）。

### 遠端卡片 reviewer（選填）

機器項目加 `"cardReview": { "root": "/root/hdb-card-review", "kinds": ["agy"] }` 後，卡片可寫 `roles: {reviewer: "agy-machine:agy"}`：PR push 之後，bridge 用匿名 https 把 GitHub `origin` clone 到該機器的 `<root>/`，checkout PR head 並驗證 HEAD 等於 PR head sha，再在該機器執行 reviewer（不轉送憑證、不 fallback 本機）。`root` 是 bridge 專用的絕對路徑，`kinds` 是允許的 Agent 種類。只有 reviewer 可以是 remote，卡片內容與 PR diff 會送到該機器。沒設定 `cardReview` 時一切不變；沒有 `roles` 的卡不支援由 Lead 自選 remote reviewer（後續卡片 REQ-20261111-remote-in-task-roles）。尚未實機驗收（ISSUE-143，見 [docs/remote-card-reviewer.md](docs/remote-card-reviewer.md)）。 同一台機器上的 task 內角色：`"toolchain": true` 開放 `verify`；`"write": true`（預設關閉，ISSUE-171）開放寫入角色 `implement`：bridge 送出**乾淨的**本機 worktree 快照，遠端 agent 修改後，bridge 取回結果、在本機重新檢查（tree、路徑、不得有符號連結／submodule／`.git`、大小），再以固定身分在本機 worktree commit；任何失敗都還原。遠端機器不放任何 GitHub 憑證，bridge 也不從遠端 push。PR 階段的修正 `fixer` 在卡片宣告 `roles: {fixer: "<machine>:<agent>"}` 且該機器開了 `write: true` 時也走同一條路：作者的回覆至少宣告修好一個 finding，才會取回遠端改動。task 內 `implement` 的成功路徑已在 agy-machine 實機驗收（2026-11-18），兩種失敗路徑（沒有任何改動、遠端產生符號連結）也已驗收（2026-11-19：沒有 commit、工作樹乾淨、遠端已清理）；`fixer` 的成功路徑（2026-11-19，agy-machine，修正 #310 後：遠端改動由 bridge 取回並在本機 commit）也已驗收；其他失敗（取消、逾時、本機改動、patch 過大）、`fixer` 的其他失敗路徑與其他機器只有單元測試（ISSUE-171）；`fixer` 的符號連結失敗路徑也已實機驗收（2026-11-19：bridge 拒絕取回、本機沒有 commit、工作樹乾淨）。遠端 `codex` 對每個新資料夾也會停在信任提示，所以 bridge 比照 `agy`，只在遠端 `~/.codex/config.toml` 預先信任自己建的 checkout 目錄並在結束後移除（ISSUE-174，2026-11-19 已實作並部署；遠端 codex 的 implement 與 fixer 成功路徑當天各實機驗收一次，pi 的 implement 與 fixer 成功路徑（2026-11-19）也各通過一次；reviewer 路徑與其他失敗路徑未驗；pi 當 fixer 曾偶發把提示留在輸入框沒送出直到逾時，ISSUE-176）；`cardReview.root` 必須先在該機器上建好。

## 可用 Agent 池與動態分工

在 plugin `config.json` 加入 `agentProfiles`（見 [設定範例](config.example.jsonc)），定義 CLI kind、可選的 model／args、capabilities 及 `machines`。模型名稱需符合你的 CLI 與帳號。用 `"machines": ["local"]` 限定本機，或列出設定中的 machine ID。省略此欄位時，所有 machine 都可使用。

```text
agent use <lead-pane>
team pool
team select
team bind helper <已存在的-worker-pane>
team ask <任務>
attach <worker-pane>
detach
```

`team select` 在 bridge pane 顯示編號勾選清單：輸入編號切換，`done` 儲存，`cancel` 取消；Discord 用 `team select <profile> on|off`。也可使用 `team add/remove profile:<id>`。
`team bind` 是重用既有 CLI 的選擇性步驟；未綁定的 profile 只有在 Lead 實際分派時才開 pane／啟動長駐 CLI。
Lead 自行決定角色、是否委派，以及依報告追加工作，無固定 coding pipeline；也可以不使用 Worker。

釋放任務租用或移出 Team 不會停止 CLI。Bridge 會核對 session identity，不能確認時不宣稱 context 延續；新 session 收到原任務與有界報告。
啟動送達不確定時不重試開 pane，需檢查後明確 bind。完整操作、限制與驗收見 [Agent Pool 與 console 架構](docs/agent-pool-console.md)。

### 本機唯讀同儕討論

Discord 與 console 的 `team discuss [--rounds N] <主題>` 提供本機唯讀同儕討論。選定的 Lead 負責彙整（它是你既有的互動 session，彙整可能引用它先前的對話，結果會附一行提示；見 [ISSUE-188](docs/known-issues.md)），最多三名不同種類同儕，優先使用 workspace 裡可用的 Team 成員，缺額由新開的 Claude Sonnet、Codex、Agy 補足。既有 Claude 只選型號可確認為 Sonnet 的 session，新 Claude 明確帶 `--model sonnet`。已知額度不足會跳過並說明。預設兩輪（可選 1–3），先獨立分析再匿名互評，回報模型來源、實際輪數、觸及的上限及工作樹前後差異。從同 workspace 用 `team cancel [discussion-id]` 取消；自開 pane 用完關閉，卡住、逾時或身分有疑義則回報並保留。Discord 實機驗收（主路徑、含限制）見 [ISSUE-186](docs/known-issues.md#issue-186team-discuss-唯讀同儕討論與缺空格提示)。

Discord 的 `team discuss` 支援最多四個附件，各輪同儕與 Lead 均收到本機唯讀路徑。帶圖片時須選可讀圖的 Lead，結果會列出因無法看圖而跳過的同儕。`team ask` 仍拒絕檔案與圖片。2026-11-30 使用者確認已驗收同一則 Discord 討論訊息同附文字檔與圖片的情境（ISSUE-190）。

## Durable Team Task（Phase 1）

E14 自動候選（2026-11-11 更新，ISSUE-140）：`--coding` 沒有指定 Worker 時，自動啟用 claude／codex／pi profile，以及 `capabilities` 含 `implementation` 或 `review` 的 agy profile；一個合格 profile 即可。有指定 Worker 時不自動加入；agy 未宣告 capabilities、空清單或只有 `analysis` 時不啟用。只有一個 profile 時，每個 coding assignment 都啟動新的獨立 session，保留 author／reviewer session 獨立守門。capabilities 只控制自動入池，不是角色守門，誰寫誰審仍由 Lead 決定。使用者回報 pi coding Worker 已驗證，具體實機證據仍待補記；agy 完整實機驗收仍待完成（ISSUE-107）。

`team ask <prompt>` 保存任務、Lead/session、凍結 roster、Assignment、事件與報告。`team ask --coding <prompt>` 才啟用本機 Git coding 驗收：單一 writer、不同已知 session review、版本指紋相符的 review／test 證據。Review 或 verify 期間工作樹若改變，該證據不算通過。旗標不會從 prompt 文字推論。它不 commit、不 push，write scope 也不是作業系統鎖。見 [本機 coding workflow](docs/coding-workflow-proposal.md) 與 ISSUE-025。
`team status [task-id]` 查看目前 workspace 的持久狀態；`team cancel <task-id>` 取消整個任務。Discord 使用 `/herdr` 前綴。
重啟後先核對 pane/session，標示 blocked/recoverable 或 unknown，不自動重送工作。取消只使用既有 Ctrl-C，確認停止後才 cancelled；不確定時保留 cancelling 與 reservation，不關閉 CLI。
Team 多 Agent 問題使用 `team questions <task-id>` 查詢、`team reply <task-id> <question-id> <answer>` 回答。詳見 [Phase 2 行為與限制](docs/team-question-queue.md)。一般單 Agent 問答不會繞過 Team reservation。
詳見 [架構、操作限制與 live 驗收](docs/durable-task-engine.md)及 ISSUE-020。

### 持久化 Session Handoff（Phase 3）

`handoff checkpoint <source> <goal>` 保存後，依序執行 `handoff verify <id> <destination> confirm-source-stopped`、`handoff accept <id>`、`handoff continue <id>`。以 `handoff status [id]`／`handoff packet <id>` 查詢；`handoff cancel <id>` 僅釋放已停止的交接，不殺 CLI。操作者須確認來源與背景 writer 停止；Bridge 核對同機同 workspace／工作樹、HEAD、dirty 內容與 session。詳見 [完整限制、adapter 與驗收](docs/session-handoff-runtime.md)。Phase 4 額度與切換政策見下方。

### Phase 4：Quota / Failover Manager

`failover arm <source> <candidate1,candidate2> <goal-and-constraints>` 保存任務與候選優先序；`quota report <pane> <available|limited|exhausted|unknown> <budget-group> [valid-seconds]` 記錄明確額度觀察。來源 limited/exhausted 會先建立 checkpoint，不呼叫來源模型。確認來源／背景 writer 停止後，`failover run <id> confirm-source-stopped` 選擇不同額度池且有新鮮 available 回報的目的地，驗證復原／工作樹、移交 ownership 再續作。`quota status`、`failover status [id]`／`cancel <id>` 可查詢／釋放。

第一版採操作者回報，沒有 provider quota API。過期、unknown、同額度池或衝突觀察不准派送；不改帳號／憑證，不重試不明送達。詳見 [完整指令、journal、限制及驗收](docs/quota-failover-manager.md)。

Discord 回覆擷取遇到原 Agent 或已知 session 資料暫時消失時，會等待最多 30 秒重新核對；確認原 identity 後才續接，明確 session 更換仍停止。沿用 Discord 舊 thread 只會路由到 live pane，不會還原舊 CLI 對話。實際驗收仍待完成（ISSUE-003／008）。

Claude 圖片交付已改為本機路徑交付（2026-10-05，待 Discord 實機驗收）。Herdr 未回報 Claude session identity 時，coding reviewer、
session handoff／failover 保持已知 session 的要求；不猜測最近歷史檔。Claude
實際 Discord 回覆仍待驗收，詳見 [ISSUE-026](docs/known-issues.md)。

## 回送檔案到 Discord

Agent 可在最終回覆中單獨一行寫 `[[discord-attach: /絕對路徑]]`，Bridge 會把檔案以附件送回 Discord。檔案須為一般檔案、非空、每個 ≤ 8 MiB、每則至多 10 個，且位於 Agent 工作目錄之下（`.env`、`.git` 等敏感路徑會被拒絕）。請在 Agent 的 `AGENTS.md` 告知此約定。詳見 SPEC.md 與 ISSUE-034。

直接在 Herdr 對 Agent 說話時，Agent 也能請 bridge 送到對應的 Discord thread：訊息用 `[[discord-send]]`／文字／`[[/discord-send]]`，檔案用 `[[discord-attach: /路徑]]`；Agent 轉為 idle 時由 bridge 代送（ISSUE-037，待實機驗收）。

標記約定已包成 [discord-send skill](skills/discord-send/SKILL.md)；請連結到 Agent 的 skills 目錄（如 `ln -s "$PWD/skills/discord-send" ~/.claude/skills/discord-send`），各專案的 Agent 才會知道。

### Hook 通道（Claude、Codex）— ISSUE-045

單 Agent 的自動觀察只讀可見畫面（ISSUE-050），包含回答完成後的標記掃描；畫面外內容依賴 hook／transcript，檔案與訊息回送優先使用 `herdr-discord-send`。沒有正式 final 時可能只能送出不完整擷取，明確的 `read` 操作仍可讀歷史。


預設 bridge 從終端畫面解析回覆（parser）。CLI hook 能直接提供回覆內容與權限請求，比較可靠。**hook 優先，parser 永遠保留為備用**，hook 沒裝或事件遺失時會退回畫面擷取；若回答邊界已捲出畫面，結果可能不完整。pi 擴充須在每台執行 pi 的機器各自安裝，複製後在該 pi 執行 `/reload` 或重開 pi；只重啟 bridge 不會載入 pi 擴充（ISSUE-045／033）。更新內容有改到 `scripts/pi/herdr-discord-bridge.ts` 時（例如 ISSUE-242 回報非 `stop` 的停止原因），部署時要重新複製擴充並在 pi 執行 `/reload`。

| CLI    | 要開啟的 hook                                                                           | 設定位置                                                                                                                                                        | 額外步驟                                                                                    |
| ------ | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Claude | `Stop`、`PermissionRequest`                                                             | `~/.claude/settings.json`                                                                                                                                       | 無                                                                                          |
| Codex  | 只開 `Stop`（權限走 `y`／`esc` 快捷鍵；開 `PermissionRequest` 會擋住 Codex 的核准提示） | `~/.codex/hooks.json`                                                                                                                                           | 在 Codex 內輸入 `/hooks`，信任這一項（信任前會被略過）                                      |
| agy    | 只開 `Stop`（權限仍走畫面 parser）                                                      | `~/.gemini/config/hooks.json`（群組 `herdr-discord-bridge`：`{ "Stop": [{ "command": ".../scripts/herdr-discord-hook", "timeout": 10, "type": "command" }] }`） | 無                                                                                          |
| pi     | 擴充 `agent_settled`（pi 沒有內建權限提示）                                             | `~/.pi/agent/extensions/herdr-discord-bridge.ts`                                                                                                                | `cp scripts/pi/herdr-discord-bridge.ts ~/.pi/agent/extensions/`，再重開 pi 或輸入 `/reload` |
| 其他   | 尚不支援                                                                                | —                                                                                                                                                               | 只用 parser                                                                                 |

兩個事件都指向 `scripts/herdr-discord-hook` 的絕對路徑（`Stop` 逾時可短，`PermissionRequest` 建議約 300 秒）：

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/絕對路徑/scripts/herdr-discord-hook",
            "timeout": 10
          }
        ]
      }
    ],
    "PermissionRequest": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/絕對路徑/scripts/herdr-discord-hook",
            "timeout": 300
          }
        ]
      }
    ]
  }
}
```

- 用 Discord 的 `@bot hooks` 或 `bridge>` console 的 `hooks` 查看目前模式與各事件是否已註冊。Codex 的信任狀態無法偵測，請在 Codex 內用 `/hooks` 確認。
- 在 plugin `config.json` 依 CLI 選擇通道：`"hookTransport": { "claude": "auto", "codex": "auto" }`。`auto`（預設）＝hook 優先、缺事件退回 parser；`parser`＝該 CLI 忽略 hook。改完需重啟 bridge。
- 有 hook 時，在核准 thread 回覆 `allow`／`deny`（或按核准按鈕）即可回答權限請求；其他文字（含選項數字）照舊打進 TUI。權限 hook 只有 CLI 真的詢問時才觸發（Claude 的 auto mode 不會詢問；Codex 只在需要核准的指令才詢問）。
- bridge 必須在執行中 hook 才有作用；沒有 bridge 時 hook 靜默結束，TUI 照常使用。

建議 Agent 使用 `herdr-discord-send` 指令（`scripts/herdr-discord-send`，請連結到 PATH，如 `ln -s "$PWD/scripts/herdr-discord-send" ~/.local/bin/herdr-discord-send`）：`herdr-discord-send "文字"`、`--file 路徑`、`--stdin`。它經由僅限本機使用者的 socket（`~/.config/herdr-discord-bridge/send.sock`）請執行中的 bridge 發送，以 `HERDR_PANE_ID` 識別 pane；pane 沒有對應 thread 時會明確報錯。待實機驗收（ISSUE-037）。

`card attach-pr <id> <PR 編號或完整 PR 網址>`（ISSUE-123，2026-11-07，**尚未實機驗證**）：把任務失敗後由人或 Agent 接手開的既有 PR 登記回卡片，bridge 才會檢查 CI／merge、通知，也才能用 `card review`／`card merge`／`card loop`；不是讓任意 PR 登記。卡片需是 `in_progress` 或 `done` 且沒有任務在跑，專案政策至少 L1，PR 要開著、來源是專案 origin（非 fork）、head 分支 `card/<卡片 id>`、base 是預設分支，否則列出所有原因並拒絕。只讀 GitHub，不 push／merge、不改卡片狀態；`card merge` 守門不變，只把「必須 done」改成「done，或 in_progress 且已登記 PR」。

卡片檔：`scripts/herdr-card-check [--ledger] 檔案...` 檢查 Markdown 卡片是否符合卡片格式（[ADR-0001](docs/adr/0001-portable-md-cards.md)；範例與 Mantis 轉換指引見 [docs/card-examples](docs/card-examples/README.md)）。每檔輸出 `OK`／`FAIL`；結束碼 0 全部合格、1 有不合格或讀不到、2 用法錯誤。超過 512 KiB 的檔案會被拒絕（營運卡片加 `--ledger` 可放寬到 1 MiB）。只檢查格式，需先 `npm run build`；待驗收（ISSUE-054）。

營運卡片（階段 2a，已驗收，ISSUE-057）：Discord 與 console 可用 `card list [status]`、`card show <id>`、`card import`（Discord 附上一個 `.md` 檔；console 給本機路徑，可加 `--slug <名稱>`）。卡片存放在 `<狀態目錄>/cards/`（不進 git），目錄以 0700 建立；既有目錄若他人可讀會被拒絕並提示 `chmod 700`。匯入的卡片一律是 `draft`，要自己編輯檔案改成 `status: ready`。`card assign <id> [--coding]`（階段 2b 第二步，已驗收，ISSUE-058）會把 `ready` 的卡片（需要有非空的 `## 描述` 段落）交給目前 workspace 的 Team，行為同 `team ask`；Agent 只會收到標題、描述、驗收條件，且已加分隔並遮蔽機敏內容。卡片會變成 `in_progress` 並記下 task id，任務結束後 bridge 會（啟動時與每 60 秒檢查，ISSUE-059，已驗收）把完成的卡片改成 `done`；任務失敗或取消則只記錄事件，卡片維持 `in_progress` 由你決定。任務還在跑時如果你刪了卡片，bridge 會停止寫入、並在原 thread 通知你選擇 `card recreate <id>`、`team cancel <task-id>` 或不處理（ISSUE-060，已驗收）；它不會自己取消任務或重建卡片。

人工處理 review finding（ISSUE-283，已實作、待實機驗收）：互動 console 或已授權的 Discord 使用者可執行 `card finding <id> <F 編號> fixed|dismissed [理由]`。人工修好後把 open finding 標成 fixed，再執行 `card review <id>`，通過後轉為 resolved。需要略過 open 或 fixed finding 時，可附必填理由標為 dismissed。兩種操作都寫入流程紀錄，並可搭配 `card fix`、`card review` 與 `card merge`。

隔離 worktree（階段 3b，已驗收，ISSUE-062；「merge 後自動清理」已實作（見後面 PR 的說明，ISSUE-065）；「關閉 autopick Lead workspace」已驗收（2026-11-09，ISSUE-129））：`card assign <id> --worktree` 在目前 thread 的 active Agent 所在 repo 建立 Herdr 原生 git worktree（分支 `card/<卡片 id>`、基準為 repo 目前 HEAD、不 fetch），在新 workspace 啟動同種 Agent、把這個 thread 的路由切過去並啟動任務。若該 Agent 被擋住（Claude Code 會問是否信任新資料夾），bridge 不會替你確認：任務不啟動，回覆會告訴你該去哪裡處理。卡片的 `## 異動專案` 與 `card show` 會顯示 worktree 的狀況（作用中／已清理／因未提交修改而保留）；人或 Agent 自己寫的自由文字 `## 決議` 段落（bridge 不會改寫）也會由 `card show` 顯示。`card merge <id> [--method squash|merge|rebase]`（ISSUE-083，2026-11-04 已實作，**尚未 live 驗收**；bridge 第一次自己 merge）只有在專案政策 L2、最新一輪 review 在 PR 現在的 head 上通過且沒有 open 的 finding、CI 全綠、PR 乾淨且最新、沒有動到敏感路徑時才合併卡片開著的 PR，不成立就列出所有原因、什麼都不做；只合併檢查過的那個 head、不繞過 branch protection、不部署也不重啟。`card loop <id>`（ISSUE-082，2026-11-04 已實作，**尚未 live 驗收**）自動跑 review → fix → push → review，直到 review 通過或需要人（最多 3 次 review、同一個 head 最多試 2 次；bridge 只 push 這張卡自己的分支到既有 PR、不 merge、修正動到敏感路徑時不 push）；`card loop stop <id>` 在步驟之間停止。`card fix <id> [--agent <種類>]`（ISSUE-081，2026-11-04 已實作，**尚未 live 驗收**）把 review 的 open findings 交給新開 pane 的新 Agent（種類沿用最後一個作者）在卡片的 worktree 修一圈並 commit，finding 標為 `fixed`，**不 push**（之後 `card pr` 再 `card review`），總共最多 3 次 review。`card review <id> [--agent <種類>]`（ISSUE-078，2026-11-04 已實作，**尚未 live 驗收**）對卡片開著的 PR 開新 pane、由另一個 Agent 做獨立 review，把 findings 與 `review_verdict` 寫進卡片，用完關閉 pane；reviewer 唯讀靠提示約束加工作樹檢查，不是作業系統層隔離。自動撿卡（H2，ISSUE-096，2026-11-05 已實作，**尚未實機驗收**；bridge 每分鐘先掃描 done／cancelled 終態卡的 Lead 收尾，即使政策檔沒有 `autopick:` 區塊也會執行；本程序 autopick 執行中則延後掃描，之後才依政策決定是否撿卡）：在 `policy.yml` 的 `autopick:` 列出的專案（附 repo 路徑，並在 `projects:` 明確給等級），它的 `ready` 卡片會由 bridge 一次一張自己開始，依專案等級走到該到的步驟（L0 commit、L1 PR、L2 review → CI → merge）。`card commit <id>`（ISSUE-092，2026-11-05 已實作，**尚未實機驗收**；bridge 第一次自己 commit）把 `--coding` 任務走到 ready-to-integrate 的版本 commit 到卡片的分支——只提交已驗證的檔案，驗證後 worktree 被改動或暫存區原本有東西就拒絕，不 push——讓 `card pr` 有 commit 可以推。`card pr <id>`（ISSUE-064，主要路徑已驗收 2026-11-03；回覆也會警告 PR 是否動到 `.github/`、`AGENTS.md`、`package.json`、`scripts/`、`SPEC.md` 等敏感路徑——目前只是提醒、不阻擋任何事，ISSUE-071，已驗收 2026-11-04）把 `done` 卡片的 `card/<id>` 分支 push 到 `origin` 並開 PR——只限專案政策 L1 以上、只限 github.com、永不強制；PR 標題是卡片標題、內文只有卡片 id 與結構化事實（不公開卡片的描述）；之後 bridge 每分鐘檢查這個 PR，把 CI 結果寫進卡片並通知原 thread，PR 被 merge 或關閉時也會回報；被 merge 時還會在卡片記 `merged` 並自動清理這張卡的 worktree（永不強制——有未提交修改就保留；分支保留；來源 repo 的 workspace 除通過 ISSUE-129 核對的 autopick Lead 外仍保留）——ISSUE-065，主要路徑已驗收 2026-11-03。使用你現有的 `gh`／ssh 登入。`card policy [專案]` 查看每個專案的自動化等級（L0 不 push／L1 開 PR／L2 自動 merge），從 `<設定目錄>/policy.yml` 讀取——刻意放在專案 repo 之外、唯讀，目前只是查詢，還沒有任何動作依等級行為（ISSUE-063，已驗收；以 Herdr plugin 執行時，檔案是 `~/.config/herdr/plugins/config/herdr-discord-bridge/policy.yml`，與 `config.json` 同一個目錄）；檔案不存在、不合法或不安全時所有專案都是 L0。`card cleanup <id>` 在卡片最新任務還沒結束時拒絕（ISSUE-070），否則移除 worktree，但永不強制（有未提交修改就保留）、不刪分支；來源 repo 的 workspace 除通過 ISSUE-129 核對的 autopick Lead 外仍保留。workspace 已不存在時改用不加 `--force` 的 `git worktree remove`；目錄已不存在時只更新紀錄。`card cleanup --stale` 列出目錄已不存在的紀錄，`card cleanup --stale --confirm` 才標成已移除（只改索引）。ISSUE-237，尚未實機驗收。

Coding 卡片 PR 預檢（ISSUE-187，已修正、待驗收）在每次 implement 或任務內 fix 交付後、verify 前量測。超過 20 個路徑（改名的新舊路徑都算）或 80,000 diff 字元時，任務停止、保留 worktree 與成果，依卡片 `notify` 回報實測數字。Autopick 停在 commit 與開 PR 之前。預檢依來源 repo 的規則建立暫存快照，再依交付樹的 Git attributes 量測 patch。無法量測時，bridge 依卡片 `notify` 回報原因，並依既有閘門繼續。

傳入附件：除 PNG/JPEG/WebP 圖片外，其他 Discord 檔案（≤ 10 MiB、每則至多四個）會存到 Agent cwd 並把路徑交給 Agent（ISSUE-039，待實機驗收）。

### 安裝 hook（`scripts/run.sh`，REQ-20261127-hook-install、ISSUE-227）

`scripts/run.sh -r`（以及 relink 路徑、`--core -r`）build 之後會執行 `node dist/src/hook-install-cli.js`，所以新拉下來的專案不必再照上面的步驟手動註冊。它**只新增**：設定目錄不存在（`~/.claude`、`~/.codex`、`~/.gemini`、`~/.pi/agent`）的 CLI 略過；已經有項目指向存在的 `herdr-discord-hook` 就不動；改任何檔案前先備份（`<檔>.bak-<時間>`）；讀不了或不是合法 JSON 的檔案絕不覆寫；失敗只回報，不擋 bridge 啟動。新增的 Codex 項目仍要你在 Codex 輸入 `/hooks` 信任（安裝器會提示）。對 `config.json` 裡每台設了 `hookSocket` 的 machine，還會用 `ssh`（遠端只需要 Python 3）檢查 `herdr-discord-hook.py` 是不是最新、有沒有登記到 `cardReview.kinds` 的 CLI、寫入 pi 的 `extra-hook-targets.json` 目標，並回報 Codex 項目是否已信任。沒設 `hookSocket` 的 machine 只回報（安裝器不會改 `config.json`）；bridge 啟動時與 `hooks` 指令也會警告。

只想預覽、不改任何東西：`node dist/src/hook-install-cli.js --dry-run`（加 `--local-only` 略過遠端）。在 `run.sh` 略過用 `--no-hooks`。安裝器**沒做**的：`run.sh -rg`（從 GitHub 安裝到 Herdr 的 plugin 目錄，要到那邊執行這個 CLI）、「設了但沒有事件送回來」的自我測試（規劃中）。

### 遠端 machine 的 hook

遠端 Agent 預設只用 parser；在該 machine 設定 `hookSocket`（遠端的絕對路徑）後，bridge 會另外維持一條 `ssh -R <hookSocket>:<本機 hook socket>`（與 `-L` 分開，轉發失敗不會影響遠端控制），並在遠端建立 0700 目錄。遠端需安裝 `scripts/remote/herdr-discord-hook.py`（只需 Python 3，不需 Node），並註冊為該 CLI 的 `Stop` hook；agy 寫在 `~/.gemini/config/hooks.json`：`{ "herdr-discord-bridge": { "Stop": [{ "command": "/root/.local/bin/herdr-discord-hook.py --machine <id>", "timeout": 10, "type": "command" }] } }`。Claude／Codex 格式的 `Stop` 也接受。遠端腳本在遠端讀 agy transcript，不需要把檔案傳過 tunnel。

**遠端 machine 自己也跑一個 bridge 時**（它已經有 `~/.config/herdr-discord-bridge/hooks.sock`，hook 也指向它），`hookSocket` 要用**另一個**路徑（例如 `.../hooks-remote.sock`），避免 `ssh -R` 綁到它的 socket；遠端 hook 腳本要登記成既有項目旁邊的**第二個** `Stop` 項目，例如 `env HERDR_DISCORD_HOOK_SOCKET=<hookSocket> /path/herdr-discord-hook.py --machine <id>`（`--machine` 前綴讓 pane id 不會和本機的撞號）。**Codex 要在 `/hooks` 裡信任之後才會執行 hook**，在那之前新項目會被默默略過（用 `codex exec` 驗過：不會卡住、也沒有事件）。**pi** 的 extension 也會送到 `~/.config/herdr-discord-bridge/extra-hook-targets.json` 列出的目標（`[{ "socket": "<hookSocket>", "machine": "<id>" }]`，每次事件重讀；ISSUE-226）。從遠端快速檢查通道：把 `{"hook_event_name":"Stop","session_id":"hooktest","last_assistant_message":"HOOKTEST-1"}` 送進 `HERDR_DISCORD_HOOK_SOCKET=<hookSocket> HERDR_PANE_ID=pTEST herdr-discord-hook.py --machine <id>`，在 bridge console 找 `hook Stop … pane=<id>:pTEST`。


### 卡片上的角色紀錄（ISSUE-127，2026-11-08，待實機驗收）

新流程的 `card show <id>` 會以一行「角色紀錄」顯示 Lead、Team 的每個 assignment id、reviewer／fixer 各輪對應的 Agent 種類，以及已知 model。完整 machine／profile／task 或輪次保存在流程紀錄。沒有角色事件的舊卡顯示「沒有角色紀錄」，不回填、不猜模型；重送事件去重，寫入失敗只記 console。尚未部署或在 live bridge 實機驗證。PR 內文角色摘要本輪未加入，通知與 merge／review／CI 守門維持原行為。

`usage`／`usage <確切 pane 或 profile id>`（Discord：`/herdr usage`）以純文字表格列出目前授權 workspace 的 pane、設定 profiles 與不可達的設定遠端，沿用 `quota status` 授權。所有狀態（含 idle/done）只讀畫面，不送指令或按鍵。Codex 僅解析完整底列（如 `5h 35% left · weekly 85% left`），保留原字樣；其他來源不可讀就列 `unknown` 與原因。Profile 必須安全核對綁定 session 才讀 pane。每列含機器、目標、種類、usage、來源與取得時間（本次畫面讀取嘗試，非供應商更新時間）。不估算、不輸出 credentials、不寫 quota observation、不觸發 failover。其他 CLI adapter 與真實 Discord／Herdr／CLI 驗收待完成（ISSUE-128）。


Autopick Lead 收尾（2026-11-09，ISSUE-129，已驗收）：新建的 Lead workspace id／label 會持久化到卡片。`card cleanup`／merge cleanup 在卡片為 done／cancelled 或 worktree cleanup 成功後，依卡片記錄的 workspace id 查詢現況，僅在記錄與現況 label 完全相同且符合該卡 `autopick-<lead>-<卡片 id>`（沿用 60 字元上限）時關閉 Lead；其餘來源 workspace 仍保留。done／cancelled 終態卡每分鐘掃描，即使政策沒有 `autopick:` 區塊也會執行；本程序 autopick 執行中則延後掃描。in_progress 一律不關；stopped／failed 且卡片未結束、不曾成功 cleanup 時保留現場。reached 仍呼叫 `lead.close()`；若 cleanup 已先關閉，查詢確認該 id 已不存在則視為完成。找不到、標籤不符、查詢或關閉失敗只記 log、不影響 cleanup 結果。Worker／reviewer 與個人 workspace 不在此收尾範圍。重啟後可讀卡片繼續清理；沒有 metadata 的舊卡不回填。已於 2026-11-09 重啟 bridge 並實機驗收（取消、重啟續清、人工改名保留、其他 workspace 保留；未驗證項見 ISSUE-129）；Discord 端到端未驗。

### 卡片角色指定（原始碼已實作，待實機驗收）

<!-- prettier-ignore -->
```yaml
roles: {implement: "local:claude:sonnet", reviewer: "local:agy", fixer: "local:claude"}
```

支援 implement、diagnose、review、verify、reviewer、fixer 六角色。每個引號字串是
`machine:agent:model[:level]`；省略維度沿用原選擇／預設（`":claude"`、`"::sonnet"`、`"local"`）。`level` 是推理強度（`minimal`、`low`、`medium`、`high`、`xhigh`、`max`、`ultra`；`pi` 另支援 `off`），例如 `remote-a:codex:gpt-6.2-astra:medium`；跟 `model` 一樣必須對應到某個 `agentProfiles` 項目，該項目用 `"level"` 欄位設定（codex 換成 `-c model_reasoning_effort=…`，claude 與 agy 換成 `--effort …`，pi 換成 `--thinking …` 且預設 `modelFlag` 為 `--model`）。model 要寫 CLI 認得的 slug（`gpt-6.2-astra`），不要寫顯示名稱（`GPT-6.2-Astra`）：用 ChatGPT 帳號的 codex 會以「model is not supported」拒絕顯示名稱（ISSUE-229）。另外可在 `config.json` 設定 `cardDefaults`（預設 `lead` 與六角色 `roles`，沿用 `machine:agent:model:level`）及在 `agentProfiles[]` 對每個 `kind` 標記至多一個 `"default": true`，讓卡片省略 `lead`／`roles` 或只寫 agent 時自動套用預設 model 與 level，避免 Worker 誤用高耗模型與高 level（ISSUE-231，待實機驗收）。預設 profile 須允許角色的目標 machine 才會補入。明確指定的 model 若只在其他 machine 可用，會拒絕該角色且不切換 machine。
沒有 `roles` 的卡片維持舊行為；有指定的 card assign 必須帶 --coding。
model 必須在同種類已開放配置 profile 允許清單，沿用該 profile 的 modelFlag／args，
不是供應商模型目錄。新啟動禁止 resume／session 綁定／覆寫 model 參數。
CLI 的 --agent 與 loop 的 --fix-agent 不得和卡片 agent 衝突；指定的 assignment
與每次 review／fix 都用新 session。

remote agy reviewer 只預先信任 bridge 管理的那個 checkout 目錄，見 ISSUE-143；尚未實機驗收。

本卡 machine 交付是「宣告＋驗證＋**local 強制執行**」。不存在的 machine 拒絕；
已配置 remote 在撿卡前拒絕，只有 `machines[].cardReview` 開放的機器上的 `reviewer` 例外（ISSUE-143，見上）。其他跨機器卡片執行尚未支援。
無效宣告保留可查拒絕診斷；壞卡使用獨立持久化 `.role-rejections`，只向嚴格驗證的路由
送出可重試通知，card show 可查原因／送達狀態。role_assigned 用有上界的 v2 格式記錄
machine、agent、已知 model 與各維度來源。完整契約、重試語意與 merge／重啟後仍須完成的
三張實機驗收卡見 docs/card-role-assignment.md、docs/known-issues.md 的 ISSUE-138；
單元測試不能取代實機驗收。

## 查詢 Agent 剩餘額度

執行 `npm run build` 後，用 `scripts/herdr-agent-quota` 輸出唯讀 JSON 快照。指令讀取本機資料，並透過 SSH 與 Python 3 查詢由 `cardReview` 開放的遠端 Codex；其他遠端種類顯示 `unknown`。請查看資料時間與各視窗的 `stale`。重置時間與用量接近時會提示可能共用額度。coding Lead 會在規劃時收到有上限的摘要。

**選用 statusline 快取。** 自行維護 Python statusline 時，可加入下列函式，在解析 stdin 為 `data` 後呼叫 `cache_quota("claude", data)` 或 `cache_quota("agy", data)`，保留原有顯示與 stdout。函式只寫擷取時間與額度欄位，在同目錄建立 0600 暫存檔後原子取代 `~/.claude/quota-cache.json` 或 `~/.gemini/antigravity-cli/quota-cache.json`。Agent 提供額度才更新，寫入失敗不影響顯示。由使用者自行套用，repo 不修改 Agent 設定。

```python
def cache_quota(kind, data):
    import datetime, json, math, os, pathlib, re, tempfile
    tmp = None
    try:
        if kind == "claude":
            folder, key = ".claude", "rate_limits"
            fields = ("used_percentage", "resets_at")
        elif kind == "agy":
            folder, key = ".gemini/antigravity-cli", "quota"
            fields = ("remaining_fraction", "remaining_amount", "reset_in_seconds")
        else:
            return
        windows = {}
        for name, raw in data[key].items():
            if kind == "claude" and name not in ("five_hour", "seven_day"):
                continue
            if kind == "agy" and not (re.fullmatch(r"[A-Za-z0-9._-]{1,32}", name)
                                      and name.endswith(("-5h", "-weekly"))):
                continue
            if not isinstance(raw, dict):
                continue
            values = {k: raw[k] for k in fields if type(raw.get(k)) in (int, float)
                      and math.isfinite(raw[k])}
            if kind == "agy" and type(raw.get("disabled")) is bool:
                values["disabled"] = raw["disabled"]
            if values:
                windows[name] = values
        if not windows:
            return
        directory = pathlib.Path.home() / folder
        with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as out:
            tmp = out.name
            os.fchmod(out.fileno(), 0o600)
            json.dump({"capturedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                       key: windows}, out, allow_nan=False)
        os.replace(tmp, directory / "quota-cache.json")
        tmp = None
    except Exception:
        pass
    finally:
        if tmp is not None:
            try:
                os.unlink(tmp)
            except OSError:
                pass
```

Coding 卡片啟動前會檢查 Lead 與角色額度。20% 門檻與放行方式見 [卡片開始前的額度守門](SPEC.md#pre-start-quota-gate)。
