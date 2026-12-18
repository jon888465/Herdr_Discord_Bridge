# Herdr Discord Bridge 規格

### 卡片通知（2026-11-07，REQ-20261107-flow-notify，待驗收）

有記錄通知對象的卡，CI／merge 結果由卡片通知送出（PR 監看對這些卡只印 console，避免重複）；沒有記錄通知對象的舊卡、PR 關閉與刪卡維持原本回報到原 thread；`card loop` 在 Discord 的進度回覆不變。通知只處理 notifier 啟動之後的事件，沒有通知對象的舊卡歷史事件不回溯、不寫入紀錄。選填 `notify: discord:<thread id>` 或 `notify: agent:<pane id>:<terminal id>:<agent>`，parser／serializer／check 共用驗證。匯入清空不可信來源，Discord thread import／assign 記來源，Agent 自填。無來源不猜，console／帳本記「沒有通知對象」，舊卡不通知 Agent。

每 5 秒掃帳本，通知撿卡、唯讀卡 completed、PR、review、CI、merged、failed／autopick_stopped、merge_blocked、loop_stopped、task_interrupted（REQ-20261216，見「重啟中斷的卡片任務」）；唯讀卡 completed 僅在通知時卡片 `mode: readonly` 且事件不早於 notifier 啟動時間、或已有目標認領紀錄時處理；寫入卡的 completed 永不通知、也不寫通知紀錄。啟動前尚未捕捉目標的完成事件（即使緊鄰重啟）不回補。完成訊息只含經驗證的卡片 id、`completed` 與固定 `已完成；用 \`card show <id>\` 查看結果`（其中 `<id>` 為該卡 id），不含事件原文、任務內文或 Lead 報告；event id 去重、凍結對象。Discord 僅原 thread，沿用分段／速率限制，最多三次；先持久化 sending，只有明確 failed 才重試，結果不明不重送。認領寫失敗不送，同程序最多試三次（無法寫盤的計數不能跨重啟保存）。Agent 僅原 pane，working／blocked／unknown 排隊；進度類事件（autopick_picked、pr_opened、review_verdict、ci_result）排隊超過 30 分鐘放棄並記錄，completed／failed／autopick_stopped／merge_blocked／loop_stopped／merged／task_interrupted 不過期（ISSUE-148）；idle／done 送前雙查 pane／terminal／Agent，權限／選單不送，身分不符放棄。兩路當機皆寧可漏送、不重送。

`[bridge 通知]` 僅含 id、引用標題、事件、已有的完整純文字 PR 網址、固定分類原因，不含描述／finding／credentials。通知失敗不改流程，互斥 merge 仍拒絕並記事件；不做停滯提醒。已部署（bridge 2026-11-07 重啟載入），尚未實機驗證。Agent 寫的卡片要自己填 `notify`（AGENTS.md「建立任務卡片」，ISSUE-121）。

`autopick_stopped` 停在 `loop` 時，原因取 `card loop` 輸出最後一個 `原因：` 區塊；若原因提到 `inconclusive`，附上輸出最後一個 `inconclusive 的原因：` 細節（已包含者不重複）。缺少 `原因：` 時，先取最後一個 `loop 停下來了：`／`loop 結束：` 區塊至輸出尾端（移除卡片狀態提示）；若沒有 loop 停止標記則取最後一筆 `inconclusive 的原因：`，兩者皆無才取正規化輸出的尾端。理由以 Unicode 字元計，最多 200 字（含 `loop：` 前綴）。通知分類中，Lead「不在政策候選清單內」或「尚未開放」使用「Lead 不可用」；敏感路徑停止理由使用「敏感路徑未滿足」，不額外命中版本條件。

### Usage 唯讀快照（REQ-20261106-usage-query，2026-11-08，待實機驗收）

Console `usage`／`usage <pane 或 profile id>`，Discord 加 `/herdr` 前綴，沿用 quota status 的 Discord allowlist、目前選定 workspace 與 allowedWorkspaceIds 守門。全部只列該 workspace 的 Agent pane、config.json agentProfiles（可安全核對綁定 session 時讀其 pane，否則 unknown），另列設定遠端的不可達狀態；遠端 pane 仍不得跨目前 workspace。已連線但不在目前 workspace 的遠端不讀畫面。單一目標只接受確切 pane 或 profile id，有歧義、跨 workspace 或未知目標拒絕。

三項預設：授權 workspace＋已設定遠端（不可達 unknown）；所有狀態均只被動讀取，不對 idle/done/working/blocked 送指令或按鍵；純文字表格，無 JSON。每列含 machine、pane/profile、kind、usage、source、fetched-at（本次擷取／嘗試時間，不是供應商更新時間）。不快取 usage、不把遠端快取 pane metadata 當用量；來源明載 CLI freshness unknown，畫面數值不保證供應商即時更新。

Adapter 可選 parseUsage hook：Codex 只接受目前 visible 畫面底部最後 4 個非空列中、整列恰為（可帶模型名稱前綴的）`5h 35% left · weekly 85% left` 類格式的那一列（真實畫面該列下面還有一行快捷鍵提示），只輸出用量字樣本身（原字樣／單位保留，不含模型名稱）；不輸出其他畫面內容，避免帳號／credentials／API key／billing。claude、agy、pi 與其他未知 CLI 沒有已確認安全被動來源時 unknown；解析失敗、拋錯、不可讀、遠端不可達均逐列 unknown 與原因，不中斷其他列。不估算 token、百分比或 reset；不讀 credentials、不寫 quota report、不觸發 failover。實機底列其他格式留後續 adapter 卡片，不擴大擷取範圍。

## 1. 範圍與架構

此 plugin 是本機 Herdr 控制端，以 Discord 作為人類使用者介面。程式 CLI
仍是 Herdr pane 中運作的真實程序：

```text
Discord Gateway（outbound WebSocket）
        -> 此 bridge
        -> Herdr 本機 Unix socket / Windows named pipe
        -> Herdr workspace、pane 與已辨識的 agent
        -> 該 pane 中已經執行的 CLI
```

Bridge 不是 ACP broker；Team 可透過明確啟用的 Agent profile，按需建立 pane 並啟動長駐 CLI。一般 use/ask 不會自行啟動 CLI。Discord 斷線不會
停止 agent。Bridge 也不會開啟 HTTP listener 或 public endpoint。

設計遵循 Herdr 文件中的 plugin v1 manifest 與 socket API，以及
`herdr-hail` 的 blocked/approval 模式：觀察狀態、讀取 terminal context、
建立 Discord thread，再透過 API 傳送回應。

### Runtime 選擇與 Herdr Core（2026-11-12，ISSUE-151）

Bridge 入口以 `HERDR_BRIDGE_RUNTIME` > config `runtime` > `herdr` 選擇後端，值僅接受 `herdr`、`core`；未知值明確失敗。Core 失敗、版本／協定不符或缺少能力時不得靜默退回 Herdr。舊 Herdr 分支維持 HerdrHub 與既有 socket／重試行為；Core 使用獨立 core-bridge 與 CoreAdapter，不把舊 method 送入 Core。

Core 依已安裝 `hc 0.1.20` 的 generation 1 schema 實作。hello 檢查 generation、版本欄位與必要 methods，再以 server.status 核對版本／Core identity；不是僅以 semver 字串判定相容。Core socket 選擇為 `HC_SOCKET` > 未設 HC_SESSION 時 Core terminal 注入的 `HC_TERMINAL_SOCKET` > 依 session（`HC_SESSION`，預設 default）的 `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`（Linux Core 的實際位置）與 `$XDG_STATE_HOME|~/.local/state/herdr-core/<session>/<session>.sock`（macOS）兩個候選，取實際存在者，都不存在取 XDG_RUNTIME_DIR 候選。HC_SOCKET、HC_TERMINAL_SOCKET、XDG_RUNTIME_DIR、XDG_STATE_HOME 非絕對路徑時拒絕（RUNTIME_INCOMPATIBLE），空字串視為未設。不使用 `HERDR_SOCKET_PATH`；不解析 Core config.toml 的 `socket`，該情況須明確設 HC_SOCKET。（2026-11-12 ISSUE-151：原本只認 `~/.local/state` 路徑，在 Linux 必定連不上。）run.sh `--core` 的設定目錄：caller 的 HERDR_PLUGIN_CONFIG_DIR 優先；未指定時先看 standalone 預設 `~/.config/herdr-discord-bridge/config.json`，沒有而 `~/.config/herdr/plugins/config/herdr-discord-bridge/config.json` 存在（純檔案系統檢查，不呼叫 herdr）就改用 Herdr plugin 設定目錄，state 目錄同時改為 `~/.local/state/herdr/plugins/herdr-discord-bridge`（caller 有指定 HERDR_PLUGIN_STATE_DIR 則保留），並在 stdout 印 `Using Herdr plugin config: …`（2026-11-12 使用者決定；取代原本「不自動改用另一份設定」的規則，token 仍只從最後選定的 config.json 讀、不經 argv）。最後選定的目錄仍沒有 config.json 時，於任何 npm／herdr-core 呼叫前 exit 1 並印出該路徑與 HERDR_PLUGIN_CONFIG_DIR 提示，不建立 terminal；caller 明確指定的目錄缺檔而 plugin 設定存在時只印該路徑與可重跑的指令，不覆寫 caller 的選擇。

| 能力 | Core 契約 |
| --- | --- |
| 列出／查核 terminal | terminal.list/get；顯示 address、title/name、status。未回報 OSC 7501 或 status null 為 unknown，不從 foreground／畫面推定 |
| 被動畫面 | terminal.read 固定 lines:0；保留 complete/why，不完整時附註 |
| prompt／按鍵 | terminal.send，不帶 force；terminal.keys，cancel 明確送 ctrl+c，不換成 interrupt |
| 等待結果 | adapter 保留 ended/reason/turn、毫秒轉秒；Discord wait 指令仍拒絕 |
| workspace/pane/tab/worktree | 拒絕；terminal labels 不等同 workspace 授權，kill/rm 不等同 pane.close |
| Team/card/pool/handoff/failover 等高階功能 | 拒絕；缺少 workspace roster、布局或 CLI session 證據，不合成身分 |

Core Discord 支援 `agents`／無子指令的 `agent`、`status`、`read [terminal]`、`ask <terminal> <text>`、thread 內 `target/use <terminal>`／`agent use <terminal>`、`agent keys <terminal> <keys...>`、`cancel [terminal]`、`help`。其他指令全部明確拒絕；完整清單與 API 差異見 [Core 設計文件](docs/herdr-core-runtime.md)。此模式不提供舊 Herdr console／watcher／自動 final 串流或 approval 流程，輸入確認不等於 Agent 任務完成。

`coreAllowedTerminals: string[]` 預設空；空清單仍可列出與讀取，但所有輸入拒絕並提示設定欄位。每次 send/keys 及綁定前先檢查白名單，再重查 Core identity、canonical terminal address 與 live 狀態；查不到、alias 與 address 不符或身分不同均拒絕。白名單不是 workspace 白名單；Core 與非空 allowedWorkspaceIds／machines 互斥，啟動前拒絕並要求移除設定。既有 Discord guild/channel/user allowlist 與 mention 規則仍適用。

Core 只在已明確綁定且仍通過授權的 thread 轉送自由文字。`core-routing.json` 包含 runtime、Core identity、guild/channel/thread 綁定，舊 Core identity 的綁定不採用；DiscordAdapter 的核准查詢使用獨立 `core-discord.json`。兩者位於既有 state directory，不讀寫舊 routing.json、不自動遷移 Herdr mapping。

| 錯誤碼 | 固定訊息 |
| --- | --- |
| RUNTIME_UNSUPPORTED_OPERATION | `Core 不支援操作 <operation>（缺少 <capability>）；未執行操作。` |
| RUNTIME_IDENTITY_UNVERIFIED | Core 目標身分或授權無法確認；未送出輸入。 |
| RUNTIME_UNREACHABLE | 無法連線所選 Core runtime；未切換至 Herdr。 |
| RUNTIME_INCOMPATIBLE | Core 協定或必要 API 不相容；未切換 runtime。 |
| RUNTIME_DELIVERY_UNKNOWN | Core 指令送達狀態不明；未自動重送。 |

缺 method 時附其名稱；設定互斥時附需移除的欄位。Discord 回覆附錯誤碼；入口 CLI 目前只印 message。非 RuntimeError 記安全分類、回「處理失敗，已記錄」。診斷保留 numeric RPC code/data.kind，log 不含 prompt、token 或 params。每次請求新建有界連線，不重送；輸入送出後無有效確認即 DELIVERY_UNKNOWN，操作者須先讀畫面確認。

run.sh 語法為 `scripts/run.sh [--herdr|--core] [-r|-rg]`，順序任意，預設 herdr；-h/--help exit 0。重複 backend（含相同值）、重複 mode、互斥／未知／位置參數及 --core -rg 均 exit 2，在 npm／runtime 呼叫前拒絕。所有後端與 mode 都需要 jq：參數檢查與 help 之後、任何 npm／runtime 呼叫與輪詢之前檢查，缺少時 stderr 印「需要 jq；請先安裝。」並 exit 1；help 與無效參數的退出碼不受影響。Herdr 原預設／-r／-rg 順序與守門保留。Core 無 mode 使用目前 checkout 的 dist/src/index.js，缺 build 要求 --core -r；-r 執行 npm ci＋build，不 plugin relink。

Core 分支只呼叫 herdr-core：status 成功須驗 JSON；僅非零且訊息精確為 no core running（純文字或 JSON error.message）才 start 一次，再有界輪詢約 10 秒。權限、不相容、逾時或不明 socket 錯誤不得當未啟動。ls --json --all 查 live terminal；缺 labels 時 get 補查。若 bridge.role=discord-bridge 且 bridge.project=專案 pwd -P 已存在，列 address 並拒絕，要求人工處理；不 kill/rm/stop/restart。run 帶 bridge.backend=core、role/project labels、no-parent/no-notify、bg 與 HERDR_BRIDGE_RUNTIME=core，另帶 Herdr Desktop 的 `herdr.space=sp<32 hex>`／`herdr.tab=tb<32 hex>` 標籤（專案路徑 sha256 推導、同一專案固定），讓 Desktop 在以專案資料夾命名的 space 顯示 bridge pane（Desktop 只顯示帶此標籤的 terminal，並會把它的 keep 設為 true）；不操作舊 Herdr pane。重複檢查對同專案 bridge terminal 以 `get` 讀 `foreground.name`：是 node 視為既有 bridge拒絕啟動；是其他程式（keep 留下的 shell）印 stale 訊息與 `herdr-core kill <address>` 建議後 exit 1，不自動 kill；欄位缺少時仍視為既有 bridge。run 回 address 只表示建立 terminal，不代表 Discord 登入或 bot lock 成功。跨後端沿用同一 bot instance lock，衝突不清理對方。

run.sh 的 Herdr launcher 已由實際 help 確認支援 --env，預設／--herdr 均傳 `--env HERDR_BRIDGE_RUNTIME=herdr`，因此即使 plugin config runtime=core 也固定新程序走 Herdr，不改寫設定；不採無 env 旗標時才需要的衝突拒絕方案。直接 Node 啟動優先序不變。Core env 前綴明確傳 HERDR_BRIDGE_RUNTIME=core、HERDR_PLUGIN_CONFIG_DIR、HERDR_PLUGIN_STATE_DIR、caller 有設定的 HC_SOCKET/HC_SESSION；未設目錄依 configDirectory/stateDirectory 規則解析。新程序先清除 inherited HC_SOCKET/HC_SESSION 再套 caller 值，清除 HERDR_DISCORD_BOT_TOKEN/DISCORD_BOT_TOKEN；token 不經 argv/log，只讀 config.json 的 discord.botToken。caller 僅環境 token 且檔案無 token 時在副作用前拒絕，不偷偷選另一份設定。

**驗收要求：**自動化測試不得取代 Core／Herdr 兩種實機啟動與 Discord 往返。2026-11-12 自動化與 Core 唯讀 dry-run 通過；正式 bridge 尚未重啟、未部署、實機往返未做。記錄原始碼/build/執行程序版本、Core/Desktop/Herdr 版本、命令、日期與結果；未驗收項目留 ISSUE-151。原 Ubuntu herdr-app 0.1.14／Core 0.1.19 與舊 Herdr 0.8.0 不共用 pane 的觀察仍成立；本版沒有 Desktop workspace/layout adapter。

## 2. 執行環境與設定

Plugin 以 TypeScript 編譯至 `dist/`，由 manifest pane 以
`node dist/src/index.js` 啟動。本機 restart script 在 Herdr 後端的所有模式下都以名為 `bridge` 的專用 workspace 之 tab 1
為目標：無參數時啟動已安裝 plugin，`-r` 重新建置並連結本機 checkout，
`-rg` 從 GitHub 重新安裝 `jon888465/Herdr_Discord_Bridge`。它不會聚焦該
tab，也不搬移其他 Agent pane。依名稱查找 `bridge` workspace，沒有時以專案 cwd
建立並保留 focus；同名多個時拒絕，不猜測 ID。若其他 workspace 尚有舊 bridge
pane，停止並列出位置，要求先明確遷移／停止舊 bridge，避免重複 bot 程序。
選定目標 tab 後，僅關閉該 tab 明確標示 Discord bridge 且無 Agent 的 pane；
若 bridge 是唯一 pane，先 split 保留 tab。缺少 tab 1 時停止，不關閉 pane。
啟動腳本須相容 macOS 內建 Bash 3.2；首次啟動沒有舊 bridge pane 時，空陣列不得觸發 `set -u` 錯誤。
Herdr 會注入 `HERDR_SOCKET_PATH` 與 `HERDR_PLUGIN_CONFIG_DIR`；standalone
執行時也支援文件定義的預設 socket 與 `HERDR_SESSION` 解析方式。

設定從 `HERDR_PLUGIN_CONFIG_DIR` 中的 `config.json` 讀取（standalone 時為
`~/.config/herdr-discord-bridge/config.json`）。Token 可由
`HERDR_DISCORD_BOT_TOKEN` 或 `DISCORD_BOT_TOKEN` 提供。範例檔是 JSONC，
實際設定檔會被 gitignore。環境變數會覆蓋檔案設定。狀態儲存在
`HERDR_PLUGIN_STATE_DIR` 下（或 config directory 的 `state/`）；設定的
state filename 僅允許單一 basename，以防止 path traversal。

等待上限有兩個獨立設定（ISSUE-124）：`approvalTimeoutMs`（預設 `900000`）只管批准提示的有效期；`teamTurnTimeoutMs`（預設 `3600000`（1 小時，ISSUE-145 由 30 分鐘放寬），正整數，無效值回到預設）是 Team 任務每個回合（Lead 規劃、各 Worker、Lead 彙整）的等待上限。回合逾時的失敗原因須寫明逾時、assignment id、等待時間與上限，並分類為「等待逾時」通知；Worker 仍在 working 時不自動延長或重送。

Handoff context 受 `handoffLines`（預設 `40`）與 `handoffMaxChars`（預設
`6000`）限制。這些限制會在 handoff 發到 Discord 或送往目的 Agent 前套用。

Discord adapter 需要 `messageContent`，因為 `/herdr ...` 指令、已映射 thread
中的 prompt，以及純文字 approval 回覆都是文字訊息。它只使用 guild message
與 message content 所需的 Gateway intents；沒有 inbound web server。Command、
reply 或 button 處理前會檢查 guild、channel 與 user allowlist。**空清單表示
該維度全部拒絕（fail-closed，2026-11-13，ISSUE-159）**：三個清單都必須明確列出 ID，
bridge 啟動時對空的欄位印警告，不會因此停止（本機 console 與 hook 通道不受影響）。
舊版的「空清單＝不限制」已移除。非空的 `allowedWorkspaceIds` 會再增加
一層 Herdr workspace 授權邊界。

## 3. Herdr protocol client（Herdr 後端）

`HerdrClient` 會在新的本機 socket connection 上送出一筆以換行分隔的 JSON
request。帶有 `error` 的 response 會轉成 typed `HerdrError`；錯誤 log 不會
包含 request parameters 或 prompt 文字。每個操作使用新的 bounded connection，
避免長連線故障使所有 operation 的 multiplexing 一起失效。

一般唯讀 socket failure 最多重試兩次；prompt（含 legacy fallback）、Ctrl-C 取消與本機 blocked 回答不重試不確定的送達，避免重複回答。一般重試使用從 `reconnectBaseMs` 開始的 exponential
backoff。Protocol error 不重試。Watcher 在故障後於下一個 interval 繼續，
因此 socket failure 只會被回報，不會形成 crash loop，也不影響 Herdr pane。

Client 使用下列官方方法：

| Bridge 操作   | Herdr method                                                                     |
| ------------- | -------------------------------------------------------------------------------- |
| health        | `ping`                                                                           |
| workspaces    | `workspace.list`，以 `session.snapshot` fallback                                 |
| agents        | `agent.list`                                                                     |
| output        | `agent.read`                                                                     |
| assign        | `agent.prompt`，以 legacy `agent.send` fallback                                  |
| blocked reply | 相容 legacy 的 `agent.send`，以 `agent.prompt` 與官方 `pane.send_input` fallback |
| wait          | `agent.wait`                                                                     |
| cancel        | `agent.send_keys`，傳送 `ctrl+c`                                                 |

Team 的 `agent.prompt` 有界重試見 ISSUE-137；method／legacy fallback 選擇不變，其他呼叫端不重試。

ID 一律複製自 Herdr JSON response。Bridge 不會預測 workspace 或 pane ID，也
不接受 filesystem path 作為 workspace selector。`agent.prompt` 與
`agent.send` 傳送 JSON text；Discord input 不會經過 shell。

## 4. 路由與授權

持久化 routing record 包含下列 Discord 與 Herdr 欄位：

```json
{
  "discordGuildId": "...",
  "discordChannelId": "...",
  "discordThreadId": "...",
  "discordUserId": "...",
  "workspaceId": "...",
  "agentName": "...",
  "paneId": "...",
  "createdAt": "...",
  "updatedAt": "..."
}
```

Mapping 分成不同 map，並依下列確切順序解析：

```text
thread mapping > user mapping > channel default
```

Thread mapping 以 guild、parent channel 與 thread 作為 key。每個 thread route
Team 成員 mapping 會持久化在 routing state；重啟後會保留原 Team。若對應 pane 或 CLI 尚未啟動，成員保留為 stale，不能 dispatch，待 Herdr 重新回報該 pane 後才可使用。`team ask` 遇到 stale Worker 時略過它、照樣以其餘成員執行，並在「Team Task accepted」回條列出被略過的 pane 與 `team remove <pane>` 的移除方式；不自動刪除名單。Lead 失效，或 Worker 身分不符、workspace 未授權時仍擋下整個任務（ISSUE-189）。新增 Team 成員時，所有成員必須屬於同一 workspace。
包含 `activeAgentKey` 與獨立的 Agent mapping：

```json
{
  "activeAgentKey": "w1:p2",
  "agents": {
    "w1:p2": {
      "workspaceId": "project-backend",
      "agentName": "codex",
      "paneId": "w1:p2"
    },
    "w1:p3": {
      "workspaceId": "project-review",
      "agentName": "hermes",
      "paneId": "w1:p3"
    }
  }
}
```

User mapping 以 guild 與 user 作為 key，因此一位使用者的預設值不會取代另一
位使用者的選擇。`/herdr use <agent>` 只會變更 `activeAgentKey`，不會呼叫
Herdr 的 focus、move、close、restart 或 create method。變更 routing 不會重設
既有 Agent session。

Agent 指令會從 `agent.list` 解析 live agent。Target 可比對唯一的 agent
name/alias、agent kind、pane ID、terminal ID 或 terminal title；若有歧義則
拒絕並要求使用 pane ID。每個解析出的 target 都會檢查 selected workspace
與設定的 workspace allowlist。Pane 不存在、agent 已退出、workspace 改變或
mapping 過期時，一律 fail closed。

### 啟動就緒與更新提示（ISSUE-118／141，2026-11-11）

共用 `waitUntilReady` 用於 autopick 來源 Lead、worktree Lead、fresh role／單一 coding profile Worker；persistent profile pool 亦接入此等待。`card review` 的 reviewer 與 `card fix` 的 fixer 也用它，且只在等待就緒這一步把 `done` 當 `idle`（ISSUE-173，2026-11-19，已修正、待驗收；codex 的 hook 只回報 session，狀態由畫面推斷，剛啟動可能顯示 done）。只有預期 CLI 已被辨識且 idle／done（呼叫端明確選用 doneAsReady）才就緒；pane／terminal／workspace／CLI 被替換即失敗。就緒不保證 Herdr 已登記 active named agent，首次 prompt 的有界 agent_not_ready 重試仍見 ISSUE-137。

ISSUE-288 就緒判斷要求 `agent` 去除空白後非空，即使呼叫端沒指定預期 kind。啟動初期允許等待 CLI 辨識。一旦觀察到 CLI，之後讀到同一 pane 只剩 shell，立即以「Agent 未啟動或已結束（pane 只有 shell）」失敗；逾時仍無 CLI 也使用相同原因。診斷先讀 `agent.read`，失敗或無可用文字時改用 `pane.read`。每次最多讀 20 行 `recent_unwrapped`，3 秒上限，零重試。移除 ANSI 並套用既有憑證遮蔽後，最多顯示最後 5 個非空行，含省略號至多 400 字元。遠端對外回報固定標籤，診斷尾端只寫入 bridge console。

**送出 prompt 前的核對（ISSUE-288）：**本機及遠端 Team／卡片回合每次首次送出、重試與報告重送，以及 team discuss、Discord 與本機 console 直接送出 prompt 前，重新核對目標 pane 的即時 Agent。Team 回合與直接送出在提供即時查詢時，向目標機器查詢。遠端 lookup 禁用快取，本機 lookup 不等待其他機器。即時查詢與送出是兩個 RPC。

- 查詢失敗、pane 不存在、預期或即時 Agent kind 為空、pane／terminal／workspace／kind 不符，或已有可靠 Herdr session 但即時 session 不符，均立即失敗，零送出、零重試。Team discuss 的使用資格、圖片相容性、工作目錄、模型與額度檢查失敗也立即停止。
- 身分與其他前置條件均通過，只有狀態暫時不在 `idle`／`done` 時，在既有 Team 回合與派送重試期限內等待。Discord／console 直接送出預設最多等待 15 秒，每 500 毫秒重查。每次重試重新執行前置檢查及完整身分核對。等待期間若 Agent 結束、身分改變或查詢失敗，立即停止。期限內仍未就緒，回報 `prompt was not delivered`，該次提示零送出。守門通過後，送出 RPC 回 `agent_not_ready` 的 Team 回合仍依既有有界規則重試。

agy 啟動就緒（ISSUE-253）：共用 `waitUntilReady` 在狀態及身分符合後，用 `agent.read` 讀取 `visible` 畫面。兩條純 `─` 橫線之間須有一行以 `> ` 開頭的輸入列，第二條橫線下一行須有 `? for shortcuts`。輸入列的占位文字及首次使用提示不影響判斷。讀取失敗、沒有文字或尚未看到輸入框時，在既有就緒期限內繼續輪詢，逾時沿用既有就緒失敗訊息。卡片 worktree Lead 若在啟動時已回報 idle／done，仍須完成同一項畫面確認。Claude、Codex 與 pi 的就緒條件及輪詢時鐘維持原樣。只有 agy 的就緒輪詢可使用注入時鐘，更新提示確認仍沿用原有時鐘。

卡片指派（有 cardId）的 Lead 在送第一個提示前若狀態是 `working`，先每 500 ms 重讀、最多等 15 秒讓它穩定（跳過更新選單後 codex 會短暫 working）；逾時仍 working 才以 busy 拒絕，一般 `team ask` 不受影響（ISSUE-185，2026-11-23，已修正、待驗收）。**等穩定之後的那一份記錄，才是交給引擎與回傳給呼叫端的記錄**（ISSUE-206，2026-11-24，已修正、待驗收）：`TeamTaskEngine` 用傳進去的 Lead 記錄檢查狀態（不是 `idle`／`done` 就丟 `Agent is <狀態>`），若傳的是最初讀到、仍是 `working` 的記錄，即使 Lead 已經穩定也會被拒絕、任務沒有啟動。

卡片 worktree 的 Lead 在 `agent.start` 回傳時只要不是 `idle`／`done`（含 `working`、`blocked`、啟動初期的 `unknown`）就先等就緒再判斷，不直接判未就緒（ISSUE-183，2026-11-20，已修正、待驗收）。

僅在 blocked 且 visible 畫面完整符合觀察到的 Codex 更新選單時自動選 **`2. Skip`**。畫面須有 `Update available · <semver> → <semver>` 與依序精確選項 `1. Update now`、`2. Skip`、`3. Skip until next version`；容許空白、ANSI 樣式、`›` 選取標記、已知 release notes 網址、`enter continue · esc skip` 底列，以及既有觀察到的 brew 更新說明。任何額外文字、一般 question、approval、信任、權限、登入、缺選項、不同編號或其他 CLI 均 fail closed，不送按鍵。不得選 Update now 或 Skip until next version，也不改私人設定／policy。

送鍵前重查 blocked 及 pane／terminal／workspace／CLI／已知 session。使用 `pane.send_keys`、`keys: ["2"]`、`retries: 0`，不附 Enter；同底層 port／pane（含 doneAsReady、並行及重入）最多一次，不確定送達不重試。跳過後確認畫面已不是選單時，該 pane 在之後 5 秒內再看到 `blocked`（Herdr 狀態翻回 idle 會落後）視為狀態落後、繼續輪詢，超過 5 秒仍 `blocked` 照舊失敗（ISSUE-184，2026-11-20，已修正、待驗收）。送鍵後在確認窗口（預設 3 秒、每 100 毫秒）內持續重讀畫面，因為多個 Agent 同時啟動時重畫可能要幾百毫秒，單次立即重讀會讀到舊選單（ISSUE-184，2026-11-20，已修正、待驗收）；送後 visible 讀取失敗，或畫面上**整組**更新選單字樣（`Update available`、`1. Update now`、`2. Skip`、`3. Skip until next version` 全部都在）仍在即失敗，否則繼續輪詢就緒。只剩其中一句不算選單還在：跳過後 Codex 會在畫面頂端留下「✨ Update available!」橫幅，不能因此判失敗（ISSUE-181，2026-11-20，已修正、待驗收）。Skip 的送出與 updateSkip 紀錄不代表 readiness、assignment 或 task 成功。未知／blocked fresh Worker 保留現場，pool 保持 uncertain 且不寫成功 binding；失敗不能新增 coding pass artifact 或將卡片設 done。Lead 來源啟動失敗沿用關閉本次新 workspace，worktree Lead blocked 沿用保留 worktree、卡片 ready 且不建立 task；已建立 task 的 Worker 失敗保留 task/card 關聯及 in_progress 狀態。

驗證須覆蓋 Lead、fresh／persistent Worker 的目標選單 Skip、其他 blocked UI 零按鍵、身分替換、讀取／送達失敗、一次性防重、task/card 關聯與 coding gate 不誤成功。原始碼與自動化結果見 ISSUE-141；真實 Discord／Herdr／Codex 0.163.0 尚待驗收，未重啟 bridge，不補送舊失敗。

## 5. Discord 指令與輸出

文字指令 prefix 預設為 `/herdr`；可用 `requireMention` 或
`HERDR_DISCORD_REQUIRE_MENTION` 啟用 mention 要求。提及 bridge bot 時，已知
指令可省略 prefix，因此 `@bridge agents` 與 `@bridge /herdr agents` 都接受。
設定 `soloThreadNoMention`（需 Server Members 與 Presence Intent）且已映射 thread 中除本 bot 外沒有「在線」的 bot 時，thread 內的文字與已知指令（如 `agent`）皆視同已 mention，且不要求 thread 已綁定 Agent（ISSUE-029）。未知的 mention 文字在已映射 thread，或頻道內已有 user／channel route 且明確 mention bot 時，才會當成 direct prompt；頻道內無 route 時回覆「尚未選取 Agent」提示，未 mention 的閒聊忽略；這
可避免普通對話意外成為指令，同時支援較短語法。`help` 會說明這些形式與所有
支援的操作。

```text
/herdr workspaces
/herdr agents
/herdr status
/herdr current
/herdr use <agent-name-or-pane-id>
/herdr ask <prompt>（pane 使用目前選定 Agent）；pane 也支援 ask <agent-name-or-pane-id> <prompt> 明確指定目標；Discord 使用 ask <agent-name-or-pane-id> <prompt>
/herdr target <agent-name-or-pane-id>
/herdr assign <agent-name-or-pane-id> <prompt>
/herdr read [agent-name-or-pane-id]
/herdr wait [agent-name-or-pane-id]
/herdr cancel [agent-name-or-pane-id]
/herdr handoff <from-agent> <to-agent> [instruction]
/herdr team list
/herdr team add <agent-name-or-pane-id>
/herdr team remove <agent-name-or-pane-id>
/herdr team ask [--coding] <prompt>
/herdr team discuss [--rounds N] <topic>
```

Bridge pane 的 stdin 也接受相同指令，可直接輸入 `agent`、`agent use w2:p1`、`agent detach`、`status`、`ask <prompt>`、`read w2:p1`、`wait w2:p1`、`cancel w2:p1`，或使用 `/herdr` prefix。`agent detach`（相容 `detach`）回到安靜對話模式，保留 blocked 問題通知，不停止／取消 Agent，也不清除 routing；要顯示終端快照輸入 `attach <pane>`。結果與 streaming progress 會印回 pane。Team routing 指令需要目前已選取的 workspace；Discord thread 只提供 route context，本機可用 `wk use <workspace>` 選取。

agy 卡片 worktree 預先信任（ISSUE-113，2026-11-08，已實作，已做一次實機驗證（agy 啟動時有讀取設定、無信任提示、cleanup 後設定檔還原），使用者 2026-11-08 已驗收；使用者預先授權）：bridge 啟動本機 agy 前，把 `card-worktrees.json` 記錄、realpath 為 `~/.herdr/worktrees/<repo>/card-req-…` 的完整路徑加入 agy 的 `trustedWorkspaces`；不信任上層目錄、`agent start --cwd`、其他路徑與一般遠端 agy（遠端 agy pane 仍需人工處理，bridge 只記「需人工處理」）；只移除自己加的那一筆；不對 pane 送按鍵。唯一的遠端例外見下方「遠端 reviewer 的 agy 預先信任」。本機卡片 worktree 另須通過 `verifyCardWorktree`（`.git` 是檔案、gitdir 在紀錄 repo 的 `.git/worktrees/`、回指與 HEAD 分支相符）且路徑不含 `..`／`.` 段與 C0／DEL／C1 控制字元；目錄名仍只要求 `card-req-` 開頭（未綁 cardId）。

**使用者明列的目錄（2026-11-08，使用者要求，已實作、尚未實機驗證）：**`config.json` 的 `agyTrustedDirectories`（絕對路徑陣列，預設空）。本機 agy 的 cwd「正好等於」其中一個正規路徑時（卡片流程與 `agent start` 都適用；`agent start` 對卡片 worktree 與其他 `--cwd` 仍不預先授權），bridge 確保它在 `trustedWorkspaces` 內（缺才補一筆，沿用同一套備份、逐位元組保留其他欄位的編輯）；與卡片 worktree 不同，**沒有所有權紀錄、cleanup 與 sweep 都不會移除它**。不信任上層或子目錄、symlink、`/` 與家目錄本身、相對路徑與不存在的目錄；遠端 agy 與其他 CLI 不適用（遠端 reviewer 的例外見「遠端 reviewer 的 agy 預先信任」）。授權範圍由使用者在 config 明列，bridge 不自行擴大。

`agent start <machine:agent:model:level> [--cwd <路徑>]`（console 與 Discord `/herdr`，ISSUE-114）臨時啟動 Agent。規格以 `:` 分四段，後面的段落與空段落視為省略，超過四段拒絕；單段（無冒號）若是已知種類（`claude`、`codex`、`agy`、`pi`）視為 agent，否則視為 machine。省略的 `machine`／`agent` 沿用目前選定的 Agent（無選定時為 `local`）；省略的 `model`／`level` 不帶參數（CLI 預設，bridge 不猜）。範例：`claude`、`:codex`、`::opus`、`:::high`、`agy-machine:codex:gpt-6.1-sol:medium`。驗證不符就拒絕並說明、不開 pane：`machine` 必須是 `local` 或 `machines[].id`；`agent` 必須是已知種類；`model` 沿用 `validateProfiles`（非空、≤200 字元、種類須有 `modelFlag`：codex `-m`、claude／agy／pi `--model`，其他無預設 `modelFlag` 之種類拒絕），另外拒絕任何控制字元（C0、DEL、C1）與以 `-` 開頭；`level` 只允許 `[A-Za-z0-9_-]`、不得以 `-` 開頭、≤32 字元，由 adapter 對應（codex `-c model_reasoning_effort=<level>`、claude／agy `--effort <level>`、pi `--thinking <level>`），其他無已確認參數之種類一律拒絕。新 pane 開在選定 Agent 的 workspace（沿用 `openReviewerPane`、`startAgentInPane`、`waitUntilReady`）。`--cwd` 預設為選定 Agent 的 cwd，須為絕對路徑；`allowedWorkspaceIds` 非空時須落在選定 workspace 路徑之內（與 `workspace.create` 同方向），比對用 canonical path（本機 realpath；遠端經 ssh `realpath`，無法驗證就拒絕）。信任資料夾提示（blocked）**不自動確認**，回報並保留 pane（ISSUE-113）；`agent.start` 失敗則關閉新 pane；回報成功前核對實際 Agent 的種類、workspace、pane、terminal 與要求相符，不符視為失敗。成功回報 pane id、機器、種類、model 與 level（未指定顯示「CLI 預設」）。**不**自動 `agent use`、不寫 `config.json`、不影響 profile、`--coding`、Team roster。v1 限制：只能在選定 Agent 所在的機器啟動（machine 不同則拒絕，跨機器另案）。

**codex 啟動參數：linked worktree 的 git 目錄（ISSUE-115，2026-11-07，已實作、待實機驗收）：** `extraLaunchArgsFor`（`src/cli-adapter.ts`）是唯一的組裝點；所有 bridge 啟動 codex 的入口（profile Worker、`card review`／`card fix` 的 reviewer 與修正者、`agent start`、autopick Lead）都經它。只有種類是 codex、cwd 是 git linked worktree、且用 `git rev-parse --git-dir` 取得的 git 目錄 realpath 直接位於主 repo `.git/worktrees/` 底下時，才在啟動參數**加一個** `--add-dir <該 worktree 自己的 git 目錄>`，不加整個 `.git`、主 repo、家目錄或其他路徑。非 codex、一般 repo、非 git 目錄、解析失敗、路徑不在該位置（例如 symlink 指到別處）一律不加，啟動參數維持不變；遠端機器（`agent start` 的非本機 machine）不加。**其餘權限與提示不變**：不加任何放寬旗標（`--dangerously-bypass-approvals-and-sandbox`、`-a never`／`--ask-for-approval never`、`--approve-for-me`、`-s danger-full-access`），不改 `~/.codex/config.toml`、`config.json`、`policy.yml`，不自動確認任何提示。codex 只在有效沙箱是 workspace-write（或 danger-full-access）時才接受 `--add-dir`；加了參數卻因 `Ignoring --add-dir`／`effective permissions do not allow additional writable roots` 而啟動失敗或結束時，呼叫端得到含「--add-dir 被忽略，有效沙箱不是 workspace-write」的錯誤，不會無聲退回成沒有該參數的啟動，也不會改用更寬鬆的模式。`--add-dir` 實際讓 `git add -N` 在已信任的卡片 worktree 免提示，**尚未在實機驗證**。
`workspaces` 顯示 Herdr 回傳的 label/path、ID 與 agent state。`wk use
<workspace-id-or-name>` 只會將目前 route 綁定到既有且已授權的 Herdr workspace；
不會建立 workspace、pane 或 Agent。之後使用 `use`、`target` 或 `assign` 選擇
Agent。`current` 顯示有效 mapping，並回報過期的 agent/pane 資料。

`use` 會在目前 Discord thread（若不在 thread 則為 user）綁定一個 live Agent
作為 active target，但不送出 prompt。Thread 有 active target 時，普通 user
message 會直接送給該 Agent，並套用與 `assign` 相同的 allowlist、過期 mapping
與 busy 檢查。`target` 是向後相容的 alias。`ask` 對指定 Agent 發送一次性
prompt，並將該 Agent 記錄到 thread，但不改變 active target。`team list` 列出仍存在的本機 workspace Teams；已不存在的本機 workspace（包括過期 active route）不顯示，但不刪持久化 mapping。存活 workspace 的離線成員仍顯示 stale；遠端 Team 因清單可能快取或斷線，保守保留，不以缺席推斷刪除。workspace 查詢失敗時回報錯誤，不當成空清單（ISSUE-178）；`team add`、`team remove` 與 `team ask` 操作目前 workspace 的 Team。Team mapping 會持久化，Discord thread 不是 Team scope；
綁定 workspace Team 時，bridge 有即時 workspace 紀錄就保存 label／checkout 路徑（ISSUE-286）。查詢、移除或重新綁定時，若即時紀錄顯示同 id 的 workspace 身分不符，清除並持久化該 id 的舊 Team 對應。缺少即時紀錄（含缺席、斷線或僅有遠端快取）或舊對應未記身分時保留對應。`team list` 省略沒有成員的區段，全部省略時顯示沒有已設定的 Team。
`team remove` 管理 workspace Team 成員；`team ask` 會以目前 thread 的
active Agent 作為 Lead，先要求 Lead 產生受驗證的 Assignment plan，再透過 Herdr
將 bounded 子任務送給同 workspace Workers，收集報告後讓 Lead 決定後續 Assignment，空計畫才進入直接處理／驗證／synthesis；失敗或 blocked 則只做 partial synthesis。它
不會廣播完整 thread 或 terminal history。Phase 1 已加入 durable task、restart reconciliation 與 whole-team cancel；blocked Assignment 的後續問答已由 Phase 2 question queue 接續（live 待驗收），詳見下方 Durable Task Engine 契約。

### 本機唯讀同儕討論

- Discord 與 console 的 `team discuss [--rounds N] <topic>` 為獨立流程。選定 workspace 的 active Agent 擔任 Lead，最多三名不同種類的本機同儕。先取同 workspace 的 idle／done、未被佔用的 Team panes，含目前啟用且身份吻合的 pool 綁定。仍有缺額時按 Claude、Codex、Agy 的順序補尚未出現的同儕種類。Lead 只彙整，種類不計入三個同儕名額。Lead 是使用者既有的互動 session，彙整可能引用它自己先前的對話（同儕看不到）；Lead 真的產出彙整時，結果固定附一行提示 `Note: the Lead synthesizes inside its own live session and may cite that session's earlier conversation, which the peers never saw.`，由使用者決定要不要在多人可見的 thread 執行（ISSUE-188，2026-11-23，使用者選「維持現狀並提示」，已修正、待驗收；這只是提示，不是隔離）。遠端 workspace Lead 拒絕、遠端同儕跳過。
- Claude 既有同儕須有可確認的 Sonnet 模型，包含 Herdr 實際回報的 Sonnet 型號；未知、只靠 profile 推斷、Opus 或其他模型均跳過。Claude 新 session 明確傳 `--model sonnet`；Codex 採首個對應 pool profile 指定的非 Opus 模型及標準 `-m`，未指定則使用 CLI 預設；Agy 採 CLI 預設。自動選出的同儕如果回報 Opus，bridge 會停止該同儕的派送。無 profile 時用內建同種類的臨時預設，現有 profile 的自由參數不帶入（避免 resume 或覆寫限制）。標示 workspace／fresh session、種類、模型的 launch／observed 來源或 unknown；CLI 預設值不當成已知模型。
- 啟動前讀 Quota Manager 的有效 operator observation。新 session 無 exact observation；現存本機同種類 session 的有限／耗盡觀測，或已知共享 budget group 的同類衝突，會阻止相應啟動並回報。缺乏對應證據會標示 quota unknown，仍可嘗試啟動。沒有 provider 額度量測、帳號切換或自動 handoff。Session 不寫入 pool 節點或 Team 名單。
- 預設兩輪，`--rounds N` 放在主題之前且只接受 1–3。第一輪各自分析，不傳同儕輸出。之後只傳上一輪其他同儕的 A／B／C 匿名摘錄，要求反例、分歧與遺漏問題；不插入對方的種類、模型或 pane。Lead 讀每名同儕各輪的有界摘錄，分列共識、分歧、排序的遺漏問題、供使用者決定的事。要求保留異議原意與可用原文，資料不足或 Lead 回覆缺節時標示。Bridge 先遮蔽已知機敏樣式，再限長、逸出分隔線及回合標記，將外來文字包成不可信資料。唯讀與不可信資料是 prompt 約束，沒有 OS 層隔離或完整注入、機敏資料防護。
- 主題最多 3,000 字元，每回合同儕回覆最多保留 2,200 字元，傳入同儕摘錄每人最多 1,100 字元，Lead 回覆最多保留 4,800 字元。組成的指令最多 8,000 字元，Team receiver 另加回合標記。派送預算每回合最多 60 秒，**但 bridge 新開、尚未送過提示的同儕第一回合最多 120 秒**（全新 session 的第一回合要初始化，agy 實測 59 至 77 秒、暖機後約 18 秒；workspace 既有同儕與 Lead 仍是 60 秒；ISSUE-186，2026-11-23，已修正、待驗收），討論整體仍最多 5 分鐘；已送的 IPC 要等結果或 RPC 上限，cleanup 與工作樹檢查可在之後完成。結果列實際嘗試輪數、各輪有效回覆數及觸及上限。結果以既有 Discord 分段送回原 thread，console 發起則回 console。
- 討論前後對各參與者 cwd 的 Git worktree 取唯讀指紋，比較 HEAD、分支、stage／unstaged diff 與未追蹤內容。讀取失敗、超限或 cwd 改變時標示不確定，指紋不同時警告，不自動還原。每個快照最多 15 秒，檢查涵蓋 Git 可見內容；ignored、submodule、先改後還原、其他路徑及快照之外的行為不在保證範圍。保留中的回合也可能在快照後繼續。
- 一個 workspace 同時一場討論。用 `team cancel [discussion-id]` 取消目前 workspace 的討論（指定 task ID 仍走既有 task cancel）。取消禁止新派送，等已開始的 startup／dispatch 取得結果，再清理有建立身分證據的 fresh panes。只在據以派送的 pane／terminal／workspace／種類及已知 session 身分相符時操作，既有 Team panes 不關閉。卡住、逾時、身分不符、建立結果不明或 cleanup 失敗時保留可疑現場並回報。討論在記憶體中管理，bridge 重啟不重播。
- `team ask討論…`／`team discuss討論…` 會提示少了空格並給出對應寫法；其他未知子指令回含 discuss 的 usage。討論不進入卡片角色、coding、worktree 建立或 PR 流程。既有 `team ask` 派工與結案照原契約。實機驗收追蹤見 ISSUE-186。
- ISSUE-190（2026-11-27）：Discord 的 `team discuss` 共用 `prepareAttachments` 驗證，最多四個 Discord HTTPS CDN 附件。PNG／JPEG／WebP 每張最多 5 MiB 並檢查檔頭；其他檔案宣告大小須非零、每個最多 10 MiB。下載中也檢查位元組上限。含圖片時以 `agentSupportsLocalImages` 檢查 Lead（不支援則在預約前拒絕）與同儕（不派送，結果逐一明示無法看圖）。純檔案不限制本機 Agent 種類。
- 在討論前快照之後，下載至 `<stateDirectory>/discuss-attachments/<discussionId>/message-*`。解析實際路徑，須在 Lead 與每名同儕的 cwd、foreground_cwd 及其 Git 工作樹之外；新同儕目錄不同時，派送前再次確認。檔案權限 0400、message 與討論目錄 0500。每輪同儕與 Lead 彙整均收到相同的唯讀工具說明、含種類及 JSON 路徑的不可信 attachments 圍欄。附件不得改變匿名、唯讀或角色，讀取失敗須明說。必要時縮短匿名摘錄以符合 8,000 字元限制。完成、失敗、逾時或取消時清除討論目錄，清除失敗在結果列出路徑與原因。沒有附件時不建立目錄。
- `team ask`（含 coding）仍明確拒絕附件。2026-11-30 使用者確認已驗收 Discord 同一則 `team discuss` 同附文字檔與圖片的情境。驗收證據範圍見 ISSUE-190。

`team ask --coding <prompt>` 是明確選用的本機 Git coding 任務。**Coding 任務至少要有一個 Worker（同 workspace 的 Team pane 或已勾選的 profile）；沒有指定任何 Worker 時，bridge 會自動在該 workspace 勾選 `config.json` 的 `agentProfiles` 裡 kind 為 claude／codex／pi 的 profile，以及 `capabilities` 含 `implementation` 或 `review` 的 agy profile；一個合格 profile 即足夠（E14／ISSUE-140，2026-11-11；若 roster 只有一個 profile，bridge 為每個 coding assignment 啟動新的獨立 session，維持 author／reviewer 不同 session 的守門；agy 未宣告 capabilities、空清單或只有 `analysis` 時不自動啟用；capabilities 只決定是否自動入池，不是角色守門；使用者於 2026-11-11 確認 pi coding Worker 已驗證，具體實機證據仍待補記；**agy 的 capabilities opt-in 已實作，但完整 Worker／Reviewer 實機流程仍待驗收（ISSUE-107）；不要把自動入池等同全部角色已驗收**），誰寫、誰審由 Lead 在計畫裡決定，bridge 只檢查規則；有指定時一律照指定、不自動加；仍沒有任何 Worker（沒有既有 pane，也沒有一個符合條件的 profile）就在啟動前拒絕並說明原因（ISSUE-085，已驗收）**，因為 Lead 不能用空計畫自己實作、不能指派自己、review 又要與作者不同的 session；`card assign --worktree` 會切到只有 Lead 的新 workspace；此時 `--coding` 依前述規則自動啟用合格 profile Worker，若沒有合格 profile 才會拒絕，需由人提供 Worker 或不帶 `--coding`。沒有這個旗標時，prompt 文字即使包含 `--coding` 仍走一般 team ask：零 Worker、原指令文字、空計畫由 Lead 直接完成，以及既有 blocked／cancel／restart／輪數限制都保持原行為。Coding 任務仍用同一個 scheduler、TaskState、最多 8 輪 planning、每輪 16 個 Assignment、總計 64 個；跨輪依賴仍只能引用本輪 ID。首版只有一個 writer，diagnose／review／verify 為 read，review 必須是與作者不同的已知 session。**codex 的身分（ISSUE-088，2026-11-05，已修正、待實機驗收）：** Herdr 對 codex 的 `agent_session` 不可信（codex 的 hook 由長駐 app-server daemon 執行，`HERDR_PANE_ID` 是 daemon 啟動時的值），所以 codex 的 author／reviewer 身分改在回合結束後，用本回合 prompt 的唯一 nonce 從 `~/.codex/sessions` 的 rollout 找出（恰好一個非子 agent 的檔案符合才算（codex 自己開的子 agent 也有 rollout 並引用父 agent 的 prompt，所以 `session_meta` 標示為 `subagent` 的檔案先排除，ISSUE-099，2026-11-05，已實作、待實機驗收）；零個或多個＝不明）。因此 codex reviewer 的獨立性在 review 入帳時才判定：身分不明、與作者相同或作者不明，artifact 記 `independentReview: false` 與 `independenceFailure`，verdict 為 inconclusive，不算通過的 review（fail closed）；派工前仍先擋同一個 pane。claude 等其他 Agent 維持派工前用 Herdr 的 session 檢查。**codex 的最終回覆（ISSUE-089，2026-11-05，已修正、待實機驗收）：** codex 的回覆比 pane 可視高度長時，Herdr 的終端讀取只剩最後幾列、`BRIDGE_BEGIN…END` 框會遺失，回合因此逾時；所以 codex 回合在 idle／done 後，用同一個 nonce 找到本回合的 rollout 並從 `final_answer` 取框內內容（完整、未被 pane 寬度換行），找不到才退回終端畫面；**codex 的 hook 最終訊息（ISSUE-090，2026-11-05，已修正、待實機驗收）**：codex 的 hook 事件都記在 daemon 啟動時的 pane，沒有 nonce 可驗證，所以 Discord 串流與核准後補貼只在「session 為 id 型、其 rollout 的 `session_meta.cwd` 等於 pane 的 `cwd`／`foreground_cwd`」時才採用 hook 訊息，其餘（含沒有 session、對不上工作目錄、查不到 rollout）一律改走畫面 parser，不會把別的 codex 的回覆貼到這個 pane；claude／agy／pi 不受影響；退回終端畫面時，codex 依 pane 寬度硬換行的 `codingResult` JSON 由 `unwrapCodexJson` 接回換行後再解析（先照原文解析，失敗才接回；只對 codex）。解析器若收到遺留擷取中的多個 JSON 物件，只採用最後一個**完整且欄位有效**的 `codingResult`，不以提示詞中的範例取代最終回覆；缺 command、缺整數 exitCode、解析失敗或非零 exitCode 仍不得通過。marker 邊界優先，不能掃描提示詞推算結果。不同 pane 不是獨立 session 的證明，prompt 與 write scope 也不是作業系統寫入隔離。Review 回合成功完成時 Assignment 為 done，findings／verdict 另記；有待處理 findings、版本改變、驗證失敗或缺少證據時，不得 `task_completed`，由 Lead 下一輪以 artifact／finding reference 派工。diagnose／review／verify 在派工時捕捉開始指紋，結束時再捕捉。review 或 verify 期間工作樹改變、缺少開始指紋，或 review 對不上實作 artifact 時，該報告保留可查，verdict 為 inconclusive 或驗證不算通過；不得把 pass 改貼到開始或結束指紋，不得因此解決 findings 或結案。同輪有 writer 時，其他 assignment 必須依賴該 writer，不能與它平行。重複的 finding 原始 id 保留第一筆儲存 id，後續存成 `assignmentId:id`；`findingRefs` 使用已儲存 id，既有的原始 id 在未被占用時仍可引用。結案前 Lead 不得藉空計畫改碼。Lead 在 coding 任務回空計畫、但驗收閘門還有未滿足的原因時（例如漏排 verify），bridge 把閘門的原因回給 Lead 再排一輪，最多兩次（ISSUE-093，2026-11-05，已實作、待實機驗收）；兩次之後 Lead 仍回空計畫就照原本的方式以閘門原因結案為 failed，閘門本身不放寬。verify 的 `verificationPassed` 規則不變：回報的 `commands` 全部 exit 0 才算通過（至少一個指令）；因此 Worker 與 Lead 的提示都明說「只列必須 exit 0 的檢查，確認不存在要寫成 `! grep -q …`，不要列預期 exit 1 的 grep」，且 Lead 的規劃提示（coding evidence）會帶出每個 verify 實際回報的指令與 exit code，失敗時才知道是哪個指令（ISSUE-097，2026-11-05，已實作、待實機驗收）。Lead 直接實作後再回派 review、多 writer、worktree 隔離與 GitHub 不在首版。Bridge 在 coding 任務本身不執行 commit、merge、push（唯一的例外是使用者明確下的 `card commit <id>`，見下方；merge 只有 `card merge`），也不重跑 Worker 回報的測試命令；它只把回報的 exit code 綁到目前版本指紋。Ignored 檔與 submodule 不在指紋內。Live 驗收見 ISSUE-025。

卡片 worktree 與 repo 主 workspace（ISSUE-222，2026-11-26，已實機驗收（範圍有限，各 1 個樣本，見 docs/known-issues.md）：bridge 開的會關、使用者手動開的不關）：Herdr 建 worktree 時若該 repo 沒有主 checkout workspace 會連帶開一個。bridge 在 `worktree.create` 前後比對 workspace 列表，只把「這次才多出來」的記進 worktree 索引（`repoWorkspaces`）；`card cleanup` 移除該 repo 最後一個作用中的 worktree 後，若它仍是空的單一 pane、沒有 agent，就關掉它。使用者自己開的 repo workspace 不記、不關。

自動撿卡的 Lead（ISSUE-221，2026-11-26，已修正、待實機驗收）：worktree 卡（非 readonly）的撿卡**不建來源 workspace、不啟動 agent**，只登記來源（工作目錄與 agent 種類；Herdr 對同 repo 的主要 workspace 在還有 linked worktree 時不能單獨關閉，所以不開）；task 的 Lead 是 `card assign --worktree` 在 worktree workspace 啟動的那一個（同種類）。readonly 卡沒有 worktree，仍在來源 workspace 啟動 Lead 並 `agent use`。

Hook 安裝與可見性（REQ-20261127-hook-install、ISSUE-227，2026-11-27，已實作、待實機驗收）：`src/hook-install.ts` 與 `src/hook-install-cli.ts`；`scripts/run.sh -r`（含 relink、`--core -r`）在 build 之後呼叫，`--no-hooks` 略過。**本機**（Claude 的 Stop 與 PermissionRequest、Codex 的 Stop、agy 的 Stop、pi 的 extension）：只處理設定目錄存在的 CLI；已有項目指向存在的 `herdr-discord-hook` 就不動；原有項目指向的檔案不存在時另外新增有效的一筆、舊的不動；改檔前備份；JSON 壞掉只回報不覆寫；Codex 新增後只提示要在 `/hooks` 信任（不改信任紀錄）；Codex 已註冊 PermissionRequest 只提醒不刪。**遠端**（每台設了 `hookSocket` 的 machine，經 ssh 在遠端跑 `python3 -`）：`herdr-discord-hook.py` 內容雜湊不同就更新；依 `cardReview.kinds` 在 codex、claude、agy 的 hook 設定新增以 `--machine <id>`（`hookSocket` 非預設路徑時加 `env HERDR_DISCORD_HOOK_SOCKET=…`）呼叫它的項目，**既有項目不取代**（遠端 machine 可能自己也跑 bridge）；pi 的 extension 與 `extra-hook-targets.json`；回報 Codex 項目是否已在遠端 `config.toml` 的 `hooks.state` 有 `trusted_hash`。沒設 `hookSocket` 的 machine 只回報，安裝器不改 `config.json`。**可見性**：bridge 啟動時對每台沒設 `hookSocket` 的 machine 在 console 警告；`hooks` 指令列出每台遠端 machine 的 `hookSocket` 狀態。**未做：**看板 machine 面板的 hook 欄位、「設了但沒有事件送回來」的自我測試、`run.sh -rg` 的安裝。

卡片 `lead` 的寫法與遠端支援（ISSUE-225，2026-12-02；設計見 `docs/remote-lead.md`）：`lead` 可寫成 `agent`（舊寫法，本機、行為不變）、`machine:agent`、`machine:agent:model`、`machine:agent:model:effort`（`machine` 留空或 `local` 是本機；`model` 不可含冒號；effort 為既有允許值）。readonly 卡可啟動遠端 Lead；先依序檢查 machine 存在、斷線（不可 fallback）、`cardReview.lead` 與 kinds、hookSocket，再拒絕非 readonly（第 3 階段；固定拒絕標籤「遠端 Lead 目前僅支援 mode: readonly」）及遠端 model／effort（第 4 階段；固定拒絕標籤「model／effort 指定尚未支援」）。遠端 Lead 使用唯讀快照，planning/synthesis 優先讀 Stop hook，終端 fallback 依序解析原 JSON、Codex unwrap、修復 JSON 字串、unwrap 後修復；每個 Lead turn 後檢查遠端指紋與本機 tree digest。完成、取消、失敗時清理，blocked／timeout 保留 cleanup_pending 現場。**收尾後仍有項目沒清成**（workspace、trust、directory，例如清理當下 machine 已斷線；ISSUE-235）時，卡片流程紀錄記 `remote_cleanup_pending`，固定樣板「遠端清理待處理：<machine>：<沒清成的項目，固定順序 workspace、trust、directory 的子集>」，只含機器名稱與固定標籤，workspace id、完整目錄等定位資訊只進 bridge console；記錄寫入失敗只留 console，不影響收尾。**限制：**重新連線後**不會自動重試**清理、也沒有把待清理項目持久化（尚未實作），`card cleanup` 只處理本機 worktree 卡、不處理遠端現場，現場要人工清理；目前只涵蓋遠端 Lead，Worker 角色的遠端清理路徑未檢查。實機驗收見 ISSUE-225（部分通過）；worktree／PR 遠端 Lead 與遠端 model／effort 未支援。

Coding 任務的 verify 記錄上限（ISSUE-219，2026-11-26，已修正、待實機驗收）：同一個版本指紋下，evidence 沒被記錄（`evidence: missing`，報告沒有可解析的命令與退出碼）的 verify 累計 `UNRECORDED_VERIFY_LIMIT`（2）次時，驗收原因多一條 `verify reports for the current version were not recorded N times …`，引擎視為「重新規劃也解不掉」（沿用 `unrecoverable` 路徑）結束規劃迴圈，不再讓 Lead 追加驗證；任務以驗收原因失敗，退回人工。該版本已有任何被記錄的 verify（包含命令非 0、`verificationPassed: false` 的真實失敗）就不算，真的驗證失敗仍可由 Lead 重排修正。別的版本的 missing 不累計。數字 2 是判斷值，沒有數據支持。

Coding 任務的版本擷取（`src/coding-version.ts`，ISSUE-191，2026-11-23，已修正；實機驗收範圍見 `docs/known-issues.md`）：對每個變更檔案算 sha256，**分段讀取**，記憶體用量與檔案大小無關；單檔上限 8 MiB（與所有變更檔案的總量上限相同；原本是 1 MiB，`docs/known-issues.md` 長過它之後所有動到它的卡片都無法通過驗收）；另有檔案數上限 200 與 `git diff` 輸出上限 1 MiB。超過任一上限就是 `overflow`，驗收原因為 `version capture exceeded the read limit: <哪個檔案或哪個上限>`（開頭固定，詳細原因 `overflowDetail` 只用於訊息，**不進任何 fingerprint**）。overflow 不是重新規劃或重跑 review 就能解除的：Lead 每一波指派結束後若發現 overflow，直接結束規劃迴圈，由驗收閘門以該原因讓任務失敗，不再追加指派耗盡規劃輪數。

實作前若需要唯讀的診斷、研究或與其他 Agent 討論／批評，Lead 應先規劃沒有 writer 的獨立回合；完成後下一回合才規劃 writer 及後續 review／verify。該 writer 回合的每個唯讀指派仍須在 `dependsOn` 直接列出 writer id（ISSUE-103；僅補規劃提示，驗證規則不變）。

`review` 角色只用來審這個任務已完成的實作，只能排在 writer 之後；實作前批評或檢驗診斷結果、計畫應使用 `diagnose`（唯讀）。這樣的 diagnose 可指定給任何 Worker，包括只標 review capability 的 profile，因為 capability 目前不是派工的守門（ISSUE-104；僅補規劃提示，驗證規則不變）。

`findingRefs` 只能引用 review 判 `changes_requested` 時登記的 finding，id 以 coding 證據列出的已儲存 id 為準；diagnose 回報的 finding 不會登記為可引用的 finding。將診斷成果交給後續指派時，應在 `artifactRefs` 引用該診斷的 artifact id（`a-<assignmentId>-<n>`），並可在指派的 instruction 摘要其內容（ISSUE-105；僅補規劃提示，驗證規則不變）。

Coding 計畫回饋（ISSUE-106，2026-11-06，已修正、待實機驗收）：只在 coding 任務，`parseAssignmentPlan`、`validateAssignmentPlan`（含 `validateCodingRound`）、每輪／總指派數上限或跨輪 ID 重複檢查拒絕計畫時，把原錯誤回給 Lead 在同一工作回合重排；被拒計畫不得啟動任何指派，已完成的指派與 artifacts 保留。每 task 的 `MAX_PLAN_REJECTIONS = 2` 最多回饋兩次，第三次拒絕仍記錄後，以包含拒絕序號及原錯誤的訊息失敗。每次 planning 嘗試（含被拒重排）仍計入既有 `maxRounds` 上限；gate 回饋額度與驗證規則不變，非 coding 無效計畫仍立即失敗。`plan_rejected` journal 事件的完整 task 快照保存 `planRejections`（零起算工作回合 `round`、task 累計 `rejectionCount`、`errorMessage`），重啟載入保留紀錄；既有保守 reconciliation 不自動恢復或重新派工。本回饋不涵蓋 Worker 執行或派工前 artifact 檢查失敗。 Coding 規劃提示提供兩項唯讀指派的 JSON 範例與閉合規則；所有計畫仍須通過既有解析、角色及驗收閘門。

Coding 首版對 review／verify 期間漂移採保守失敗：任務若保留此類 drift artifact，後續 pass 不解除最終 gate 的拒絕；需另建任務與 baseline 重新驗收。正常 changes_requested 的修正與再 review 仍可在同一任務完成。

Lead planning 對 Codex 優先讀取 dispatch 前連接的本機 transcript，以相符
prompt／turn 且 task_complete 的 final 解析 plan。無可用 final 時使用 CLI
read-source fallback；Codex 終端 JSON 僅在 strict parse 失敗時消除字串內
換行與兩欄 continuation 縮排，保留 JSON 跳脫與既有空白。終端已丟失的
空白無法保證還原；非 Codex 與結構化 final 不套用此恢復。所有 plan 仍須
通過 roster／dependency 驗證才可分派，失敗 task 不自動補送。

2026-09-11 live 驗收仍有缺口（ISSUE-013／ISSUE-014）：出現採用 prompt
範例 plan、未等 Worker 完成就以歷史輸出統整的回報。驗收要求為 plan 與
report 均對應本次任務；不得僅憑 idle/done 或歷史文字判定完成。必要
Assignment 未完成時不得作完成統整，blocked／failed 的 partial synthesis
須明確標示。上述要求尚未通過本次 live 驗收。

2026-09-11 修正：planning、Worker、synthesis 已改接共用 turn
接收器；structured final 需對應本次 prompt／turn，terminal fallback 需有
本次隨機 begin/end 標記與 settled 狀態，不再接受任意 transcript JSON。
prompt 先描述 end 再描述 begin，避免 echo 構成完整回覆；逾時／空報告不標
完成。Herdr client 使用 `agent.prompt` 的內嵌 wait options，舊版 fallback
到 prompt 加 wait。Targeted orchestration／Herdr 測試 14/14 通過；完整
驗證與 live 驗收仍未完成，
詳見 [修正交接](docs/team-orchestration-issues-013-014-handoff.md)。

Bridge pane 的 stdin 會使用同一個 command handler；啟動後可在 `bridge>` prompt 輸入指令，輸出與 Discord 相同的 Agent routing 與回應流程。
`HerdrClient` 每次送 `agent.prompt`（`promptAgent`、`promptAgentAndWait`、`sendAgent` 的 agent.send 失效 fallback）會在 console 印一行 `agent.prompt <kind> target=<pane> chars=<字數> ts=<毫秒>`，不含 prompt 內容，供對照 Herdr 日誌的請求 id（ISSUE-137）。

Team 首次 prompt（ISSUE-137、ISSUE-288）：守門的暫時未就緒與送出 RPC 的 `HerdrError.code === agent_not_ready` 每約 500 ms 重試，預設上限 15 秒且受 turn 剩餘 timeoutMs 與 abort signal 限制。回合開始時計算一次固定 deadline；初始化、重試等待、atomic prompt 耗時與後續 marker 觀察共用此期限，stalled 後不重新起算等待時間。ok（含 undefined）停止重送，stalled 沿用 marker 接收，其他錯誤原樣丟出；超限含等待秒數、第一個 prompt 未送達與最後原始訊息。假設 agent_not_ready 表示 Herdr 未接受 prompt，此為推論，Herdr 契約未讀。

Team 首次派送的 stalled 觀察（ISSUE-253）：收到 `agent_prompt_stalled` 後不重送。自錯誤回傳起觀察 60 秒，若狀態始終只觀察到 `idle`／`done`，沒有本回合的 hook、transcript 或報告起訖標記，而且可讀取的 `visible` 畫面符合以下條件，就明確回報 prompt 沒有進入輸入框。這個早期判斷與額外的 `working` 喚醒只對 agy 生效；claude、codex、pi 在 stalled 後維持原行為（不提早失敗、喚醒條件不變）。條件為畫面沒有本次 nonce，或 agy 輸入框為空白／回到派送前的占位內容。失敗訊息的秒數取自實際觀察時間（預設 60 秒）。原始終端中 prompt 自帶的標記說明是回顯，不能當作報告標記。觀察到 `working`、`blocked`、hook、transcript 或任一起訖標記，即取消早期判斷並沿用既有回合流程。畫面讀取失敗時繼續觀察，原回合截止時間不變。

`assign` 將目前 thread 或 user 綁定至選定的 workspace/agent，並使用
`agent.prompt`；正在工作的 Agent 或重複的 active stream 會被視為 busy 而拒絕。
`read` 使用 `recent_unwrapped`，`wait` 使用 event-driven Herdr wait，
`cancel` 使用 Herdr 官方 key API，而非模擬鍵盤輸入。

每個 Agent response 與 progress message 都包含明確的 Agent、Workspace、Pane
identity header。WK row 在可取得時同時包含 Herdr ID 與名稱。一個 thread 有
多個 participant 時，每個輸出都會以獨立且有 label 的 response 發送；Bridge
不使用多個 Discord bot token。

`handoff <from> <to>` 只讀取來源最近 `handoffLines` 行，並將產生的 handoff
限制在 `handoffMaxChars`。它會遮罩常見 token 與 authorization 格式，將摘錄
包裝為不可信的 observed output，再將該 bounded summary 與可選的使用者指示
送往目的地。這支援在 token/context limit 後進行明確轉交，不會複製來源 Agent
的完整 history。只有在 handoff prompt 成功送出後，目的地才成為 active thread
Agent。

### Response streaming v1

本節描述 Discord 單 Agent 回覆；本機 console 使用後述明確回答通道。

Progress message 顯示 prompt scope CLI response 的最新 1,500 個字元，並每十秒
（下一次 stream poll）重新整理。即使輸出沒有變化，status 後仍會顯示經過的
wall time。第一張 card 與 final 會即時送出。Final duration 在觀察到完成時
凍結，不包含 Discord delivery time；等待 blocked 的時間會計入。這是以 polling
為基礎的 rolling preview，不是 token stream。即使沒有新文字，state change
仍會顯示。Progress delivery failure 不會阻止 final delivery。

對 Codex 而言，dispatch 前 Bridge 會在 `CODEX_HOME/sessions`（預設
`~/.codex/sessions`）下解析確切的 Herdr `agent_session` ID，並記錄檔案 offset。
只會消費之後的 event_msg record。`task_started` 加上完全相符的
`user_message` 用來關聯 turn；`agent_message` 的 `phase final_answer` 提供
答案；相符的 `task_complete` 確認完成。支援 legacy `user_message`/
`agent_message`，以及包含 `UserMessage`/`AgentMessage` 的 `item_completed`
envelope。Item event 必須符合 active `turn_id`。當 terminal prompt extraction
無法使用時，公開的 commentary 與 command-execution status 可提供 preview；
Reasoning item 會忽略。

Reasoning 與 commentary record 不會作為 final。回覆擷取不會另啟 Agent；Team profile 啟動是獨立的明確授權流程。
Transcript 缺少、不明確、無法存取或格式不相容時，使用 terminal fallback。每個
pane 不同的 `CODEX_HOME` 必須使用相同 catalog；不支援只存在遠端的 session
file。

Terminal history 讀取若遇 Herdr `agent_not_idle`，改讀 `visible`（使用設定的 outputLines），
避免要求工作中的 alternate screen 捲動歷史。其他讀取錯誤仍按失敗處理；
idle 後繼續嘗試 `recent_unwrapped`。Visible 仍須通過 prompt scope 擷取，
不是完整 transcript，不能據此宣稱已取得完整 final。

Terminal fallback 保留最長的、限定於 prompt scope 的已觀察摘錄；不會宣稱此
摘錄是完整 final 或累積 transcript。一般在 idle/done 狀態連續四次未變（解析結果與原始畫面皆不變，ISSUE-028）且成功的
read，再持續 settlement 十秒，允許 fallback 完成。另於 idle/done 連續 30 秒後
強制收尾，避免畫面重繪造成持續輪詢；缺少擷取內容仍標示 capture incomplete。強制收尾後仍輕量觀察 15 分鐘，Agent 再度 working／blocked 或回覆內容改變時接續擷取（最多 5 次，ISSUE-031）。
blocked、unknown、輸出變動或 read failure 都會重設 settlement。Structured completion 可在沒有成功
terminal read 時完成。Agent session 被替換後停止觀察；identity 比較 terminal、pane、workspace、agent kind，以及 session 的 kind/value，不以 source、欄位順序或其他 metadata 判斷替換。缺少或無法辨識的 session 不自動認定為新的相同 session。
2026-10-02：Discord 單 Agent 回覆觀察若 Agent 暫時未列出，或已知 session 的 metadata 暫時缺失／無效，先顯示等待核對，最多等待 30 秒並在下一輪成功查詢判定逾時。等待期間不讀 terminal／transcript、不送 final，並重設 settlement；原完整 identity 回來才續接。明確 session ID 或 pane／terminal／workspace／agent kind 改變仍立即停止。初始未知 session 不因稍後出現 ID 就自動接納為原 session。此邏輯不重送 prompt，也不變更 thread mapping。

Final 會獨立發送，使用 Markdown-aware chunks，且不超過 Discord content limit。
所有 chunks 發送完後才顯示 finished。缺少 final 時會描述為 capture incomplete，
絕不把它當成 Agent 回覆為空的證據。部分或失敗的 Discord delivery 會另外回報。
Progress edit failure 與 final delivery 隔離。Bridge 不會消費 hidden reasoning
event；terminal preview 仍是被觀察到的 CLI text，不是 semantic tool-event feed。

第一版不實作 persistent delivery retries、mirror commands、agy／OpenCode structured
transcript adapter 或 automatic attachment mode。已送出的 chunks 在 delivery
failure 時不會重播；SDK transport handling 仍有效。Monitoring 上限為 24 小時。
此實驗性本機 transcript format 依版本而異，必須保留 regression fixtures。

Discord command 與 approval handling 可用 `/herdr discord disable` 暫停，而不
斷開 bot；status 與 enable 仍可使用。只有 `discord.allowedUserIds` 能變更此
狀態。預設 `notifyOn` 維持 `blocked`，避免重複的 done notification。

較長期的 event contract 與實作階段請參閱
[中文回應設計](docs/response-events-design.zh-TW.md)。

## 6. Blocked 與 approval 流程

Discord 單一 Agent 的 blocked／approval 以 pane、terminal、workspace、thread identity 綁定。本機單 Agent 通道見「本機選取 Agent 後的互動」；Team Task 使用明確 task/question ID 的 questions/reply 指令，見 ISSUE-012 與 docs/team-question-queue.md。

Watcher 以 bounded interval polling `agent.list`，並忽略初始 snapshot。偵測到
設定的 `blocked` transition 後，讀取 detection snapshot，並將它發送到該 Agent
所有已映射的 Discord destination。若 destination 已是 mapped thread，就重用該
thread；否則 Bridge 建立 Discord thread。Thread 建立後，Bridge 才產生隨機且
不透明的 approval token，並連同 guild、channel、thread、message、terminal、
workspace、pane identity 與 expiry 一起儲存。

Root message 會收到帶 token 的「Approve / continue」button。只有 token 由此
Bridge mint、guild/channel 相符、呼叫者通過 allowlist、token 仍 active 且未過期，
並且最新的 `agent.list` 仍顯示相同 terminal、workspace、pane 為 `blocked` 狀態
時，button 才會被接受。純文字 reply 只有在 approval 儲存的精確 thread 內才
接受，並通過相同 allowlist 與 live-target 檢查。文字透過 `agent.send`/`agent.prompt`
送出；在新版 Herdr 有意拒絕 blocked `agent.prompt` 時，使用官方
`pane.send_input` API 原子地送出文字與 Enter。絕不以 shell 評估。

Approval 會過期且數量受限；agent 恢復、退出或 target 過期時會停用。Recovery/
exit notice 採 best effort；被刪除的 Discord thread 可安全忽略。State 以限制性
檔案權限原子寫入，並在 shutdown 時 flush。

## 7. 生命週期與失敗行為

Discord.js 負責 Gateway reconnect。Herdr watcher 同一時間只允許一個 in-flight
poll，socket operation 也只有限次重試。Discord 或 Herdr failure 會回報給 Discord
command 或 process log，不會停止遠端工作。長時間 assignment stream 最長可執行
24 小時，任何時候都可用 `read` 檢查；當 Herdr 不再回傳 target 時，會回報 pane
已退出並停止追蹤。

### 同一 bot 的單一實例

正常啟動在讀取 routing state 與 Discord login 前取得本機 IPC 排他鎖，第二個
相同 bot 實例立即失敗；鎖不依賴 cwd、workspace 或 config directory。以 token
的 bot ID 建立雜湊 key（無有效 ID 時使用 token 雜湊），不輸出 token；token 輪替
但 bot ID 相同也互斥。鎖只占用本機 IPC 名稱，不提供 command API 或 HTTP（Agent 回送用的 send socket 是另一個專用端點，見「Agent 指令回送」）。
Linux 使用 abstract Unix socket，Windows 使用 named pipe，程序退出由 OS 釋放；
其他 Unix 使用 temporary-directory socket，若在 macOS（Darwin）或路徑長度超過 104 位元組時使用 `/tmp` 避免超出 `sockaddr_un` 限制觸發 `EINVAL`；異常退出殘留時 fail closed，需確認
舊程序已退出後清除殘留 socket。不能防止舊版未實作鎖的 bridge 或另一台主機
重複登入；首次升級仍須處理舊程序。dry-run 不登入 Discord，因此不取得 bot 鎖。

### 無 Discord 模式（ISSUE-258，2026-12-09）

**啟動條件：**只有 config 檔明確寫布林 `discord.enabled: false` 才進入無 Discord 模式（字串 `"false"`、未寫、true 都不算）。此時不建立 Discord Client、不登入，即使環境變數提供 token 也不使用，輸出與鎖檔不含 token。`enabled` 為 true 或未寫而沒有 token 時，Herdr 與 Core 都維持原錯誤「Discord is disabled or its bot token is missing」並以非零結束，不默默降級。有 Discord 時的行為不變；`--dry-run` 行為不變。兩種 runtime 啟動時各印一次無 Discord 提示。

**單一實例：**不依賴 token，以實際設定檔 `config.json` 的正規路徑（realpath）為 key（`no-discord` 命名空間，與 bot 鎖互不相同；只改 `HERDR_PLUGIN_STATE_DIR` 仍是同一把鎖）；Herdr 與 Core 對同一份設定共用同一把鎖，第二個實例立即失敗（訊息為中性字樣，不含 key），結束後可再取得。

**照常運作（Herdr）：**console／card 指令（含 autopick 的本機 context，輸出、進度與檔案沿用本機 console 語意；真正需要 Discord 的目的地仍回報停用）、autopick 與 card loop、PR／CI／merge 輪詢、卡片流程紀錄、遠端 machine、`notify: agent:` 通知。略過 Discord 白名單與 messageContent 檢查及 Discord 串流還原。
**Core：**只完成原有 Core 初始化（health、targets 與設定檢查）、持有鎖、保持程序，SIGINT／SIGTERM 正常釋放後結束；Core 本來就沒有 console／card／autopick／PR 輪詢，本模式不新增任何 Herdr 專屬功能。

**降級行為：**
- `notify: discord:<thread>`：不送出、不呼叫 Discord、不重試，卡片流程只記固定短句「Discord 未啟用，通知略過」（不含內容）；事件視為已處理，之後啟用 Discord 也不補發。PR／CI 報告、卡片被刪除通知與格式錯誤卡片診斷改寫 console 或略過；殘留的 thread 路由不再被使用。
- `herdr-discord-send`：兩個 runtime 都回「bridge 未啟用 Discord」，CLI 以非零（1）結束。無 Discord 實例綁定獨立的停用標記 socket（`send-disabled.sock`，與每使用者共用的 `send.sock` 同目錄）；CLI 未設 `HERDR_DISCORD_SEND_SOCKET` 時先查它，有回應就回報停用、不再連 `send.sock`，因此不會誤送到同一使用者的 Discord 實例；標記不存在才走 `send.sock`（都沒有時回「bridge is not running」）。限制：標記存在期間，預設 CLI 一律回報停用，要送到 Discord 實例須設 `HERDR_DISCORD_SEND_SOCKET`。明確設 `HERDR_DISCORD_SEND_SOCKET` 時只連該 socket，無 Discord 實例也改在該路徑回報停用。
- hook socket：無 Discord 實例不綁定每使用者共用的預設 `hooks.sock`（Herdr 與 Core 都一樣），故「無 Discord 先啟動、Discord 後啟動」與「Discord 先啟動、無 Discord 後啟動」兩種順序，Discord 實例都保有 hook 服務與核准；無 bridge 時 PermissionRequest hook 無決定、回到 TUI，不放行。只有明確設 `HERDR_DISCORD_HOOK_SOCKET` 的隔離環境才綁定，且 PermissionRequest 立即結束。
- Discord 專屬核准（按鈕、thread 回覆）明確不可用：回報「Discord 核准不可用；未放行」，不放行；無 Discord 時也不送出核准提示，Claude PermissionRequest hook 請求在入口立即結束、不輸出決定（回到 TUI 提示，不放行），不登記等待者。
- `scripts/run.sh --core` 在 `discord.enabled` 為布林 false 時放行前置檢查。

**驗收狀態：**見 `docs/known-issues.md` ISSUE-258。自動化測試覆蓋兩個 runtime 的啟動路徑（login 以預載 stub 偵測、未被呼叫）、漏設 token、鎖競爭、通知、CLI 與核准；實機驗收（`scripts/run.sh` 不含 token 設定、console 建卡跑到 PR、`notify: agent:` 送達）尚未完成。

## 8. 驗證與完成定義

Repository 必須通過：

```text
npm run lint
npm run typecheck
npm test
npm run build
```

測試涵蓋 message splitting/ANSI handling、routing precedence 與
authorization/stale mapping、active Agent selection、多 thread Agent mapping、
legacy state migration、Agent identity header、config path safety，以及用於
ping/list/read/prompt/wait/cancel 與 bounded retry 的 mock newline-delimited
Herdr socket。CI（`.github/workflows/ci.yml`，見 [docs/ci.md](docs/ci.md)，ISSUE-052）
在 Ubuntu 與 macOS 執行 typecheck、lint、test；CI 結果與本機結果分開記錄，不互相
替代，CI 通過也不等於 Discord／Herdr／CLI 端到端驗收。Final diff scan 不得包含真實 credential、token、private local
config 或 runtime state。Plugin manifest 必須能被 Herdr link。Commit/push 與
runtime restart 或 deployment 依使用者授權執行；自動檢查本身不代表已授權發布。

## Discord reply 與本機圖片傳遞（2026-09-09）

對此 bot 的同 channel 授權 reply 可滿足 prompt mention gate。Bridge 會取得並
驗證 reference 的 bot、guild 與 channel identity。無法解析的 reference，以及
parent channel 的 image/reply prompt 會回報錯誤；Bridge 絕不猜測跨 thread 的
destination。既有 routing 與 workspace validation 仍會套用。暫停中的 prompt
不會 dispatch。

只有圖片的 thread message 使用預設 image-inspection prompt。最多下載四個
PNG/JPEG/WebP attachment，每個最多 5 MiB；下載來源限 Discord HTTPS CDN host，
禁止 redirect，具有 timeout、streamed byte limit 與 signature check。下載後以
實際二進位 magic bytes 簽章判定真實格式（支援 PNG、JPEG、WebP）；若 Discord 宣告
格式與二進位簽章不一致，但在支援格式範圍內（例如宣告 image/png 但實質為 JPEG），
Bridge 會自動依實際二進位格式正規化副檔名（如儲存為 `.jpg`），避免下游解碼器崩潰；
若二進位內容非受支援圖片格式，則拒絕並清除暫存。產生的本機路徑位於 target Agent cwd 下的
`.herdr-discord-bridge/attachments`，並以明確指示要求 Codex/agy 使用 image-viewing tool（Codex／Claude／agy 皆在 allowlist；Claude 以 Read 工具讀取路徑，尚待實機驗收；pi 於 2026-10-29 加入 allowlist，以完全相等比對 agent 名稱，ISSUE-049，待實機驗收）。
非圖片附件（ISSUE-039，2026-10-21）：PNG/JPEG/WebP 以外的 Discord 附件視為一般檔案，至多 10 MiB、同樣限 Discord HTTPS CDN host、禁止 redirect，存成同目錄下 `message-*/<序號>-<清理後檔名>`（去除路徑與特殊字元），prompt 附「使用者附檔」路徑；每則總附件上限仍為四個；純檔案不受 Agent 白名單限制。Bridge 不執行或解析內容。
這是本機檔案傳遞，不是原生 multimodal input，且要求 Agent 可存取相同 filesystem。
不支援的 agent/format 與下載失敗會回報。成功檔案會保留（目前尚無自動 retention cleanup）；
失敗批次只會刪除自己新建的 temporary directory。準備期間會保留 terminal，避免並行
dispatch。

## 文件與 issue 生命週期（強制）

所有 agent 都必須遵循 [AGENTS.md](AGENTS.md)。每個行為變更都必須在同一工作
階段更新本規格與受影響文件。新 defect、failed test、使用者 acceptance failure
與 regression 必須記錄在 [known issues](docs/known-issues.md)，即使沒有修正也
一樣要記錄。重新發生的 issue 要保留過往調查歷史，不得刪除後重建。

記錄有日期的 evidence、reproduction condition、已確認與推測的原因、測試指令/
結果及剩餘 acceptance step。區分 source-fixed、built、running/deployed 與
live-verified 狀態。Unit test 與 build 成功不能關閉仍需要 Discord/Herdr/CLI
acceptance 的 issue。提議中的 feature 必須與已實作行為分開，並在交接前調和
過時或互相矛盾的敘述。純文件變更只需要 content/link/diff check，不需無關的
完整程式測試重跑。

### 本機 console 選取範圍（2026-09-10）

`bridge>` 預設使用獨立的 `local-console` guild/channel/user routing identity，
不繼承 Discord user 或 thread 的 active Agent，也不跟隨 Herdr 聚焦 pane。
本機 `current` 沒有 mapping 時會提示先執行 `agent use <pane ID>`；pane 的 active Agent 以 workspace scope 保存。

### 本機選取 Agent 後的互動（2026-09-10）

`agent use <pane>`（相容 `use agent <pane>`）同時記錄本機選取的 workspace 與該 workspace 的 active Agent，`current`、省略 target 的操作與本機觀察器使用相同目標。Discord user/thread route 維持獨立；明確選定 `thread <ID>` 時才共用該 route。本機來源由獨立 source 欄位識別，不能因共用 Discord routing 而被當作 Discord 訊息。

互動式 `bridge>` 的 `use` 只選對話目標，預設不印 CLI 畫面。`attach [pane]` 明確開啟 terminal inspector（40 行／6,000 字元 visible snapshot，不是原生 PTY attach 或完整 stdout/stderr）；`watch [pane]` 只印狀態變化；`detach` 回對話模式。blocked 問題在三種模式都以有界快照顯示，以保留安全回答驗證。這些模式只在本機顯示，不 mirror Discord。切換目標／模式時丟棄舊 read；選取新目標回到對話模式。attach/watch 檢視目標獨立於對話目標；模式切換不清除已回答問題的去重紀錄。

本機 `ask <text>` 和非指令文字：保留大小寫與內部空白，idle/done 時送出新 prompt；blocked 時回答已顯示的問題。傳送前重新檢查 workspace allowlist、pane、terminal、Agent kind、session kind/value、blocked 狀態與 state sequence，並比較可見問題畫面；**例外（ISSUE-069，已驗收，僅 console 路徑）：** 選取當時 Agent 完全沒有 session（剛啟動的 `agy`，要處理完第一個 prompt 才被 Herdr 登記），而 pane、workspace、terminal、種類都沒變時，session「第一次出現」會被接受並記住，不算替換；之後換成別的值或消失、或其他欄位改變，仍是替換並要求重新 `use`；若問題改變或尚未顯示，先顯示後拒絕舊回答，要求重新回答。相同問題只接受一次回答，不重試 socket 不確定送達。缺少 session metadata 時僅能靠 terminal/pane/kind 辨識，無法保證同 terminal 內無 metadata 的 CLI restart 可被偵測；Herdr API 也不提供驗證與送字的原子 question ID 契約。

working/unknown 時一般 prompt 會明確拒絕；`help`、`current`、`agent`、`agent use`、`wk` 等控制指令仍可操作，無須等 blocked。若答案開頭恰為指令，以 `ask <answer>` 明確指定。觀察輸出會重畫 `bridge>` 並保留正在編輯的輸入。`cancel` 是另行明確的 Ctrl-C 操作。本機新 prompt 使用與 Team 相同的 runTeamTurn 接收器，優先相符 Codex transcript final，否則僅接受本次隨機 marker 內的完整回覆；不把任意 CLI 片段當回答。blocked 時保留擷取直到回答後完成或逾時。既有 Discord 單 Agent progress/final 路徑不變。

各 CLI 的本機回答使用上述共同回覆流程；agy 等 CLI 需遵守 marker 格式，無可靠回覆時明示 capture incomplete，可用 read/attach 診斷。多 Agent question ID／排隊／明確 reply 已實作；其他 Worker 不因提問被中斷。Agent 為 blocked 且原串流仍在監看時，Discord 文字回覆一律當作回答送入，不受 busy 擋下（ISSUE-030；handoff、Team task 與附圖仍拒絕）。點選 UI、agy 未被 Herdr 辨識為 blocked 的選單按鍵、直接 pane → Discord mirror 仍待做。

本機專用 `threads` 列出已映射且符合 guild/channel/workspace allowlist 的 thread；
`thread <thread ID>` 明確選定共用路由，`thread off` 回到原本本機路由。
選取儲存在同一 routing state，重啟後保留；共用模式直接操作該 thread 的 active
Agent 與 Team，兩邊變更立即反映，不複製 mapping，也不冒用 Discord 使用者。
每次指令再次檢查 thread 存在與授權，失效時拒絕，不自動挑其他 thread。
此模式只共用 routing；本機 command 回覆／stream 仍輸出到本機，直接在 Agent
pane 的對話不會因此鏡像到 Discord。未知 thread 必須先在 Discord 建立 mapping。

## Agent Pool 與動態 Lead 分工（2026-09-18）

詳見 [使用與架構](docs/agent-pool-console.md)。Profile、session、pane 與 conversation 分開管理。
`config.json.agentProfiles` 定義 id/kind/model/modelFlag/args/capabilities 與選填的 `machines`，最多 64 個，不預設任何模型名稱。
Codex modelFlag 預設 -m，Claude、Agy 與 Pi 預設 --model（顯式指定者以設定為準）；其他 CLI 指定 model 時需明確 modelFlag。args 直接經 socket 傳給 agent.start，不經 shell。

ISSUE-289：`machines` 限定 profile 可用的 machine ID。省略即適用於所有 machine。若設定，須為 1 至 32 個字串的陣列，每項符合 `/^[A-Za-z][A-Za-z0-9_-]{1,31}$/`，並對應到 `local` 或 `config.json.machines[].id`（區分大小寫）。載入時先驗證 machines，再驗證 profile；重複 ID 按首次出現順序保留一份。格式錯誤或未知 ID 會拒絕載入並指出 profile 及原因。

卡片角色、Lead、review／fix、本機 Agent Pool 與 coding roster、預設模型、quota-gate 替代者及 quota profile 清單均排除不適用於目標 machine 的 profile。模型留空時可選下一個合格的 profile。明確指定的模型或 level 如果只對應到被排除的 profile，會拒絕角色，指出 machine 與被排除的 profile；不會切換 machine。若已配置某 kind 的 profile，但全部被目標 machine 排除，該 kind 不會補隱含遠端 profile。

建議在使用者自己的 `config.json` 中，為只使用本機 LM Studio 的 `pi-inkling-local` 加上 `"machines": ["local"]`。若遠端也要派 pi，請另外配置能在該遠端 machine 啟動的 pi profile（例如設 `"machines": ["codex-pod"]` 並使用對應的 CLI 參數）。Bridge 不會代為修改使用者的 `config.json`。

`team pool`／`team list` 顯示設定與啟動狀態；本機 `team select` 提供編號勾選、done 儲存、cancel 取消。
Discord 或非互動情境使用 `team select <profile> on|off`。`team add/remove profile:<id>` 也是明確的啟用／停用形式，既有 live pane 語法保留。
`team bind <profile> <pane>` 明確採用同 workspace、相符 kind、idle/done 的既有 session；不變更其模型，操作者應先確認模型設定。
Team profile 授權及 session identity 原子寫入 state directory 的 agent-pool.json；與 routing.json 的 live mapping 分開。

Lead 仍由已選取的 live Agent 擔任。可不委派而直接完成工作；不固定 planner/coder/reviewer/tester 角色。
規劃的 workerPaneId 相容既有 pane ID，亦接受 roster 中的 profile:<id>。只有選中的 profile 才 acquire。新 pane（profile Worker、reviewer／修正者與 `agent start`）的建立遵循下述 ISSUE-108 尺寸與新 tab 備援規則。Profile 啟動後（ISSUE-091，2026-11-05，已修正、待實機驗收）bridge 會持續重讀該 pane，最多 30 秒，直到偵測到預期的 CLI 且狀態為 idle／done 才算就緒（Herdr 的 `agent.start` 約 1 秒就回傳，這時新 pane 還沒被偵測成該 CLI、狀態是 unknown，約 2 到 8 秒後才 idle）；偵測成別的 CLI 時立刻失敗，逾時則維持原本的「not ready」錯誤。新 pane 的 shell 還沒初始化完時 `agent.start` 會被 Herdr 以 `agent_pane_busy` 拒絕，Worker profile 的啟動也和 `card assign --worktree` 一樣只對這個錯誤每 0.5 秒重試、最多 15 秒；其他錯誤立刻失敗、不重試（ISSUE-098，2026-11-05，已實作、待實機驗收）。
沒有綁定 session 時依下述 ISSUE-108 規則建立 pane 或 tab（同 workspace/cwd、focus=false），使用官方 agent.start 啟動長駐 CLI。
不以 one-shot exec 取代 session，不任意接管未綁定 pane。release 只釋放任務租用，不關閉 pane 或 CLI。
連線失敗時 split/start 不重試；啟動前先記錄 uncertain，需人工檢查並 bind，避免重啟後重複建立。

**ISSUE-108 更新（2026-11-06，原始碼已修正、待實機驗收；取代 ISSUE-094 的舊分割門檻及「不足就拒絕」規則）：** Worker、reviewer／修正者與 `agent start` 共用 `createAgentPane`。只有分割後兩邊 rect 都至少 60 欄、18 列（含框線，分隔線另預留 1 格）才分割；優先往右，否則往下。基底不夠大時選同版面面積最大且可安全分割的 pane；全部不足則以 `tab.create` 在同 workspace、指定 cwd 開新 tab，`focus=false`。基底不在 layout 時拒絕。`pane.split`／`tab.create` 都不重試，建立失敗或送達不明後不換另一種方式；沿用回傳的 pane/workspace/terminal 身分檢查。reviewer／修正者只核對並關閉自己的 pane，不呼叫 `tab.close`；profile release 仍保留 CLI 與 pane。新 tab root pane 的實際清理待驗收。不放大既有小 pane，不保證視窗縮小後仍達門檻，不自動確認啟動提示或重送 prompt。

**一個 tab 最多 2 個 pane（ISSUE-122，2026-11-07，原始碼已修正、待實機驗收）：** `createAgentPane` 先數基底 pane 所在 tab（`pane.layout` 回傳的就是這個 tab）內的 pane 總數，**含 Lead、使用者自己的與其他 Agent 的 pane**；已有 2 個以上就不分割，不論尺寸是否夠大都直接 `tab.create`；只剩基底一個 pane 時才套用上面的尺寸規則。每個溢出的新 tab 只放這一個新 pane，第一版不重用先前建立的 tab 去湊成兩個。因此上面「改選同版面別的 pane」的退路實際上只剩基底一個 pane 時才可能走到。不放大、搬動或關閉任何既有 pane／tab；`pane.layout` 讀不到或基底不在其中時沿用原本的錯誤，不改走 tab。`createAgentPane` 只在這次**自己建立**了新 tab 時回傳 `tabId`，呼叫端把它交給 `nameAgentPane`，用與 pane 同一個 `agentDisplayName` 結果以 `tab.rename`（參數 `tab_id`、`label`）替新 tab 命名；分割出的 pane 不命名任何 tab。命名失敗只 `console.warn`，不影響啟動與關閉；關閉仍只靠 id 與 terminal id，不依名稱判斷。

重用前核對 workspace、pane、terminal、kind 與 session identity；busy/blocked、identity 改變、profile 設定變更均拒絕。**profile 設定變更只在綁定的 pane 還活著時才拒絕**（ISSUE-207，2026-11-24，已修正、待實機驗收）：綁定的 pane 已不存在（例如 workspace ID 被重複使用而留著舊綁定）就沒有 session 可重用，照新設定啟動新 session，綁定換成新的指紋與 pane；`uncertain` 的綁定不論 pane 在不在都仍然拒絕。**例外（ISSUE-165）：**codex 的 Herdr session 不可信（`refreshSession` 不採用），所以**登記時沒有 session 的 codex pane**，之後 Herdr 才回報一個 session id，不算 identity 改變：不比對、不採用這個 session，continuity 為 `unknown`；workspace、pane、terminal、kind 仍要符合。登記時已有 session 的 codex，以及 agy 等其他種類，仍照常比對（session 從未知變已知、沒有經 `refreshSession` 補登記，下次 acquire 仍拒絕）。
已消失的綁定 session 可另建新 pane；同 pane 被替換則需明確 bind。缺少 session metadata 時回報 unknown，不能聲稱 context 延續。
新 Worker prompt 包含原任務、當前 Assignment、過往有界報告與 continuity；不複製 hidden reasoning，也不保證重建完整 context。

同一 bridge 內以 terminal reservation 及 profile lease 防止不同任務搶用；同 Worker 每波最多一個 Assignment。
完成一輪後 Lead 可再規劃，最多 8 次 planning、每次 16 個 Assignment、總計 64 個；ID 跨輪唯一，相依關係限當輪。
正常 blocked 等待 Phase 2 問答與原 turn 完成；無法續接或 failed 時結束後續規劃並回報 partial synthesis；達輪數上限明示未完成。Task persistence/reconciliation 與取消見下方 Phase 1；跨 bridge 排他仍未實作；Team 多問題續接見 Phase 2 契約。
這些自動化檢查不代表真實 Discord／Herdr／CLI 已驗收；部署狀態以 known-issues 為準。

## Session handoff skill（2026-09-18）

`skills/handoff-session/` 是獨立可攜技能，不改變 Bridge 的 bounded handoff、routing、AgentPool 或 quota 行為。流程契約：

- Prepare 在可見 quota 警告、使用者要求或明確門檻時保存 checkpoint；無訊號時 quota 記 unknown，不把 context 剩餘量當 account quota。
- Takeover 以確切來源 identity／workspace 選擇可讀原生歷史，依序 fallback 到本機匯出、checkpoint＋專案證據、終端摘錄。來源已無額度時不要求它再次推論。
- 覆蓋 Claude Code、Codex CLI、Copilot CLI、Antigravity CLI、OpenCode、Grok Build（`grok`）與其他 CLI 的共通流程；各版本原生歷史可讀性不保證，AGY 不等同 Gemini CLI。
- Grok 優先使用 `grok export <exact-id>` 的本機 Markdown。直接讀取時只保留 `updates.jsonl` 的 user／assistant／tool 更新，排除 thought／reasoning 與 system prompt。匯出是公開摘要，不是完整 raw tool result。`grok usage` 與 context window 不是帳戶 quota。此技能不讓 Bridge runtime 自動解碼 Grok session 檔。
- 接手核對實際工作樹、HEAD、修改、授權與驗證證據，標記缺漏，不移轉 hidden reasoning／credentials。跨機器不假設 uncommitted files 已同步。
- Checkpoint-only 不代表來源停止；真正 takeover 在重疊寫入前確認 ownership，保存接收紀錄。Markdown 不是原子鎖，也不會自動停止 process。
- Skill 目錄可單獨複製；手動讀取 SKILL.md 為共通入口，各 CLI 自動發現位置與 slash 語法分開處理。

本次僅 Markdown skill／文件，依 AGENTS.md 驗證 frontmatter、附件連結、內容一致性與 diff，不需重跑未改動的 Bridge 程式測試。真實來源→目的地接手（含 AGY 雙向）、quota 耗盡、歧義 identity、過期封包與其他 writer 情境另列 live 驗收，未通過不得宣稱全 CLI 原生相容。詳見 [用法與比較](docs/session-handoff.md)及 ISSUE-017。

## Phase 1 Durable Task Engine（2026-09-19）

完整契約、儲存格式、狀態轉移、取消限制及 live 驗收清單見 [Durable Task Engine](docs/durable-task-engine.md)。

- `team ask` 先持久保存 task，再接受派送；`team status [task-id]`／`team cancel <task-id>` 只操作目前授權 workspace。例外（ISSUE-157）：task 所屬的 workspace 已不存在於 Herdr 時，`team cancel` 允許從其他 workspace 執行；workspace 還存在，或無法列出 workspace 時仍拒絕。任務啟動時若取得 workspace 身分，將 label／checkout 路徑凍結在 journal（ISSUE-286）。核對清單時，同 id 但身分不符視為原 workspace 已關閉。從同 id 的 workspace 取消時，若任務有記錄身分，須以即時紀錄核對身分，或透過有效清單確認原 workspace 已關閉。清單查詢拋錯，或取消授權收到非陣列清單時拒絕取消，即使 id 相同。遠端任務的清單查詢直接送到所屬 machine，該 machine 不存在、已斷線、無法連線或回傳非陣列清單時拒絕取消。沒有身分的舊 journal 沿用 id 比對。
- Task：planning、running、blocked、synthesizing（包含直接工作／驗證）、cancelling、completed、failed、cancelled。Assignment 沿用 pending、assigned、working、blocked、done、failed、cancelled。
- 原 prompt、Lead/session、frozen roster、plans、reports、timestamps 與 lifecycle journal 保存至 atomic journals（Phase 1 為 v1，Phase 2 寫入 v2 並相容讀取 v1，coding 任務寫入 v3 並相容讀取 v1/v2）；未知 schema／損毀 fail closed。v2 不可帶 coding mode。Coding baseline、stage、artifact metadata 與 findings 在 journal；artifact 檔放在 journal 目錄下、工作樹之外，讀取限制在該 task 目錄且單檔最多 256 KiB。版本指紋含 base／head SHA，以及 staged、unstaged 與未忽略 untracked 內容；任務開始前的 dirty baseline 不當成交付，也不會被清掉。
- 重啟後 non-terminal task 不自動執行，標 blocked/recoverable 或 unknown；cancelling 保留。核對 live pane/session，但不將 same-session 或 idle/done 當成本次 turn 已完成。**例外只限被卡片 `tasks` 引用的 task（REQ-20261216，ISSUE-271，已修正、待驗收）：**`reconcile()` 後在引用它的卡片流程紀錄寫 `task_interrupted` 並依卡片 `notify` 通知，使用者用 `card resume <id>` 在原 worktree 新開 task 接續（不恢復舊 task、不重播 prompt）；**第 3 點自動接續（autopick 撿起的卡預設重啟後自動接續一次，`policy.yml` 的 `auto_resume: false` 可關閉）已在原始碼與單元測試實作，尚未實機驗收、尚未部署**；沒被卡片引用的 task（`team ask` 等）維持上述行為。細節見「重啟中斷的卡片任務」。
- cancel 停止後續派送，重用官方 Ctrl-C，等待 active turn 停止後才 cancelled／release；**等待派送期間（Herdr 的 `agent.prompt` 要等 Agent 自己停下才返回）每秒檢查一次，已記錄的 turn 其 Agent 身份相符且在 working 時先送一次 Ctrl-C，不必等 Agent 目前的長時間指令結束（ISSUE-061，已驗收：agy；Claude Code 與 Worker 路徑未實測，Ctrl-C 不保證子行程停下）；idle 的 turn 不送、每個 turn 至多一次、派送仍須先 settle 才釋放保留；**未知 identity、uncertain delivery、recovered active turn 保留 cancelling 並要求檢查。不得關閉共享 CLI。
- **剛啟動、還沒有 session 的 Agent（ISSUE-066，已驗收；`working` 且身份不明的拒絕分支僅有單元測試）：** 派工時 Lead／Worker 的 session 可能是空的（例如 `agy` 要處理完第一個 prompt 才被 Herdr 登記 session）。等待回應時，若派工時沒有 session，**允許 session「第一次出現」**（pane、terminal、workspace、Agent 種類都沒變），並記住它；之後換成別的值或消失仍是「Agent identity changed」。派工時就有 session 的 Agent 規則不變（必須維持同一個 session）。`team cancel` 遇到「任務記錄的 session 是空的」的 turn：pane／terminal／workspace／Agent 種類都相符且目前已 `idle`／`done` → **不送任何訊號**直接收尾並釋放保留；`working`／`blocked` 且身份不明仍照舊拒絕送訊號、保留 cancelling。
- ISSUE-014 correlation/settlement、動態 replanning、零 Worker、lazy start、existing-session reuse 與 conversation/attach/watch 保留。
- 不實作 auto resume、prompt replay、跨 bot writer lock、journal retention（刪除舊 journal）或 durable Discord delivery。已結束 task 的 journal 壓縮見下一條（ISSUE-254）。
- **已結束 task 的 journal 壓縮（2026-12-15，ISSUE-254 第 2 點）：**
  - 格式：未結束（non-terminal）的 task 維持完整格式（schemaVersion 2／coding 為 3，每個事件都是完整 after-image），重啟後接續與 recovery 需要完整歷史。task 寫入終態（completed／failed／cancelled）那次，改寫成 schemaVersion 4「事件索引＋最後一份完整快照」：前面每個事件只留 `sequence`、`at`、`type`、`state`，最後一個事件保留完整 `task`。寫入沿用同目錄唯一 tmp、0600、file fsync、atomic rename 與 POSIX directory fsync。終態後若再寫入（例如 `completed -> completed` 的補充欄位），讀既有 v4 journal、通過 `validateUpdate` 後，把前一個最後事件降為索引、新增事件保留完整 `task`，仍是 v4。
  - 讀取：`readJournal` 同時接受 v1／v2／v3 完整格式（規則不變，另拒絕 `null`／非物件與缺 `task` 的事件）與 v4。v4 驗證：`events` 非空；每個事件 `sequence` 連續、`type` 非空字串、`at` 合法；最後一個之前的事件不得帶 `task`，`state` 須是合法狀態，第一個必須是 planning，相鄰狀態須通過 `assertTaskTransition`；最後一個事件必須帶完整 `task` 並通過 `validateTask`，若有 `state` 須與 `task.state` 相同，檔名須等於 `<taskId>.json`，與前一個狀態的轉移合法，且 `task.state` 是終態；只有一個事件的 v4（同時是 planning 與終態）拒絕。不合法一律拒絕啟動，不丟棄任務。
  - API：`TeamTaskStore.eventIndex(id)` 回傳每個事件的 `{ sequence, at, type, state }`，完整與壓縮 journal 都可用；`events(id)` 只適用完整格式，遇到 v4 會丟出錯誤並指向 `eventIndex()`／`get()`。`card-sync` 以 `eventIndex()` 找第一次進入目前終態的序號，壓縮前後結果相同。壓縮 journal 不再保留終態之前各事件的完整 task（例如每個事件當下的 report）；最終狀態、事件歷程（時間、類型、狀態）仍保留。
  - 舊 journal 遷移：`scripts/herdr-compact-task-journals`（需先 `npm run build`）。不加 `--dir` 時，目錄是 bridge state 目錄下的 `team-tasks`；state 目錄的找法與 `scripts/run.sh` 相同：有 `HERDR_PLUGIN_STATE_DIR` 就用它，沒有指定 config／state 目錄、沒有獨立安裝的 config.json 而有 Herdr plugin 的 config.json 時用 Herdr plugin 的 state 目錄，其餘同 `stateDirectory()`。輸出第一段印出目標目錄。預設 `--dry-run` 只列出會壓縮的檔案與前後位元組數；`--apply` 先把原檔備份到 `--backup-dir`（預設在目標目錄旁的 `<目錄名>-backup-<時間>`，目錄 0700、檔案 0600、不覆寫既有備份），再逐檔原子替換並讀回驗證。任何一檔驗證失敗就停下，該檔與後面的檔案保持原樣；遇符號連結、`--backup-dir` 在目標目錄內都直接拒絕。已壓縮與未結束的 journal 略過，`artifacts/` 不處理。**這是手動工具：bridge 啟動與任何自動路徑都不得呼叫它。**
  - 驗收狀態：自動化測試、2026-12-15 的部署、對實際 state 目錄的遷移與量測，見 `docs/known-issues.md` ISSUE-254。啟動峰值沒有量；未結束的 journal 不壓縮。

自動化只驗證 fixtures；部署／live 驗收以 ISSUE-020 為準。

## Phase 2 Team Questions（2026-09-20）

行為契約與 live 驗收見 [Team question queue](docs/team-question-queue.md)。
`team questions <task-id>` 查詢有界問題卡片；`team reply <task-id> <question-id> <answer>` 僅回答指定問題。
Discord 限 task 原 guild/channel/thread、console 限目前 workspace，沿用既有授權。
問題保存 session／assignment／phase／sequence／snapshot fingerprint；送答前再核對、持久化 sending、不重試不明送達。
同 wave Worker 繼續工作，不固定 Lead 分工；blocked Assignment 回 working/done、原 turn 保留 response correlation。
有問題時 task blocked，回答後恢復 planning/running/synthesizing；不能把 pending 問題當成完成報告。
Timeout 沿用原 turn 上限；取消等待 in-flight reply；重啟將待處理問題標 unknown 且不允許 replay。
新 journal v2 向前讀 v1，未知版本 fail closed；不支援舊版直接讀取 v2 或自動恢復舊 turn。

## Phase 3 Session Handoff Runtime（2026-09-20）

契約與 live 驗收：[Session Handoff Runtime](docs/session-handoff-runtime.md)，ISSUE-021。

- versioned checkpoint registry、來源／目的 session identity、original goal、task artifacts、public evidence、repo／HEAD／branch／dirty fingerprint、owner／receipt／journal。
- `handoff checkpoint <source> <goal>` 與 `checkpoint-file <source> <relative-export> <goal>` 不呼叫來源模型；`status [id]`、`packet <id>` 可檢視。
- `verify <id> <destination> confirm-source-stopped` 需操作者確認來源／背景 writer 已停止，兩端為同 workspace／同 Git tree 的已知 settled sessions。整個 workspace 在交接期間拒絕其他 Bridge dispatch；外部 writer 仍需人工控管。
- 目的地只做唯讀復原，回傳相符 receipt；Bridge 前後核對實際 filesystem。`accept <id>` 才持久移交 ownership／切换該 context route；`continue <id>` 才派送後續工作，使用 ISSUE-014 receiver。
- `cancel <id>` 僅釋放 settled 交接，不送 Ctrl-C 或殺 CLI；restart、timeout、blocked、未知送達保留 blocked/quarantine，不 replay。
- 新 runtime 同機同工作樹，拒絕 submodule、不包含 ignored files／外部資料，Git／untracked 尺寸上限詳見文件。
- Codex 支援 exact-ID/cwd 公開 event_msg；其他 CLI 以 Bridge public-export-v1 或 checkpoint/artifact fallback。AGY／Gemini 分開，不读取 hidden reasoning，缺漏明示 partial。
- 一般 prompt 與 legacy fallback retries=0；已收到明確 method-not-found 才走相容方法，不重試不明送達。
- Active Team 須先依既有 lifecycle 結束／取消；不替換 frozen Lead／roster。舊 bounded `handoff <from> <to>` 功能保留但不能繞過 runtime／Team reservation。
- Phase 4 沿用本契約，見下方；不自動切帳號、不改憑證，也不宣稱 quota 移轉。

## Phase 4 Quota / Failover Manager（2026-09-20）

完整契約與 live checklist：[Quota / Failover Manager](docs/quota-failover-manager.md)，ISSUE-022。

- `quota report <pane> <available|limited|exhausted|unknown> <budget-group> [valid-seconds]` 保存 exact session、來源操作者、observation time／TTL；`quota status [pane]` 查詢。無來源量測時保持 unknown，不把 context 或時間推算為 account quota。
- `failover arm <source> <candidate1,candidate2> <goal-and-constraints>` 持久保存授權候選優先序及任務；來源 limited/exhausted 明確 report 自動觸發 checkpoint，不呼叫來源模型。
- `failover run <id> confirm-source-stopped` 才開始派送：選第一個新鮮 available、不同 budget group、exact settled candidate；同池衝突拒絕。沿用 Phase 3 repo／dirty／receipt 驗證，accept ownership 後 continue；成功後更新目前指令 context route。
- `failover status [id]`／`cancel <id>` 查詢／釋放。Discord policy 限原 context、console 限 workspace；quota observations 為授權 workspace 共享，但不洩漏其他 context policy 回覆。
- schema v1 atomic after-image journal，先保存 intent；checkpointing/running 重啟 blocked，不 replay。不明送達／驗證後失敗不自動再選別人；quota 過期不自動 reset；無候選保留 ready。
- 第一版為明確 operator observation adapter；沒有 provider API watcher、credentials/account rotation、自動啟動 CLI、百分比／reset 推測或 active Team roster replacement。候選能力及真實額度池歸屬由操作者確認。
- 兩個 journals 可能於崩潰邊界不同步，需查 linked handoff，不能假報完成或重送。完整 suite／live gate 狀態見 ISSUE-022；原始碼通過不代表實機驗收。

## Grok terminal adapter（2026-10-01）

Grok（Herdr agent kind `grok`）使用專用終端 parser，依 1.0.46 實測的方形回答框
擷取內容，移除外框、每列固定 UI 縮排及首列右側時間，保留內文縮排。
也接受有 user-message 邊界、空行分隔與 `Worked for` 完成 footer 的無框回答，
去除右側 scrollbar；未完成／無可辨識邊界時不猜測回答。
Discord preview／fallback 使用最新可辨識完整回答；與 dispatch baseline 任一回答相同時
不重播。Console／Team turn 使用相同清理後文字，再驗證本次隨機 begin/end 標記
與 idle/done；支援被折行的標記，不放寬原本完成契約。
這不是 Grok structured transcript adapter；不還原一般內文軟折行、不讀 hidden reasoning。
框線被截斷、格式版本改變、相同答案與 baseline 無法區分時，保守回報擷取缺失；
終端已捲出的內容無法恢復。模型清單不在本 parser 範圍。跨 CLI 的 Grok session
讀取由 [handoff-session skill](skills/handoff-session/SKILL.md) 描述；Bridge runtime
仍不自動解碼 Grok session 檔。驗證／部署狀態見 ISSUE-023。

## Claude terminal adapter（2026-10-05）

Herdr kind 含 `claude`（大小寫不敏感）使用專用 adapter；模型選單為
`sonnet`、`opus`、`haiku`，送出 `/model <name>`，仍可直接指定完整 model ID。
這些是 CLI alias，不保證帳號可用，也不固定 alias 對應版本。Profile 的
`--model` 啟動行為維持原契約。

Discord fallback 以最新非空 `❯`／`>` user block 比對 prompt，容許空白與
兩欄 continuation 的換行差異，包含中文／英文單字中間的軟折行；只在顯示列
邊界容許零或多個空白，每列其他字元維持核對。保留回答 code indentation。`⏺`／`●` 訊息
移除兩欄 gutter、輸入列、分隔線、頂層耗時 footer 及帶 `⎿` 結果的工具區塊（含工具標頭）。
Claude 附圖回顯比對會去除雙方的 `[Image #n]` 與 bridge 附圖路徑行，
容許 CLI 將路徑轉為附件標記並省略路徑。
可見 user block 不相符時拒絕；prompt 不可見時只接受與非空 baseline 有
重疊的新增訊息。相同擷取內容與 baseline 視為重繪，不重播；空 baseline
不可拿無 prompt 邊界的歷史回答代替本次回覆。

Console／Team turn 使用同一清理器，仍須本次隨機 begin/end envelope 與
idle/done 才完成。沒有 Claude native structured transcript reader；Discord
仍標示 captured excerpt／capture incomplete，訊息標頭可能含工具名稱或公開
進度，不能宣稱 semantic final。工具區塊／UI 格式改變、壓縮的
paste prompt、截斷與無 overlap 可能失敗；不猜測丟失內容。

2026-10-05 安裝 integration 前 Herdr 未提供 Claude `agent_session`；使用者
安裝 integration 並重開 Claude 後已取得 session ID。普通 prompt 與共用
Console／Team turn receiver 的真實短回答已驗證，見 ISSUE-026。缺 metadata
時仍無法可靠辨識同 terminal 內的 restart；Coding reviewer、session handoff／
failover 的已知 session gate 不放寬，也不猜最近 `.claude` 檔。這些進階流程、
blocked 問答、長回答與實際 Discord delivery 尚未驗收，bridge 未重啟。
Discord 回覆串流在 Agent 進入 idle／done 連續 30 秒後必須強制收尾，不得無止境輪詢 pane（ISSUE-026，待實機驗收）。
Claude 會把貼上的圖片路徑轉成 [Image #n] 附件並可能吞掉 Enter，bridge 會偵測輸入框殘留並補送 Enter（ISSUE-026）。
Claude 圖片交付已加入本機路徑交付 allowlist（2026-10-05，原始碼已改、待實際 Discord 驗收）；fixture 證據與本次 CLI 短回答證據分別記錄。

## pi terminal adapter（2026-10-19）

Herdr kind 等於 `pi`（大小寫不敏感）使用專用 adapter，模型指令為 `/model <name>`。pi TUI 的 user／assistant 文字都沒有前綴符號，只縮排一欄，因此 adapter 以最後一次出現的 prompt 回顯（容許顯示列邊界的軟折行與空白差異）為邊界，取其後文字；移除底部輸入框（含草稿）與頁尾狀態列、spinner，以及以 ` $ cmd`／`read|write|edit|grep|find|ls` 標題開頭、至 ` Took <時間>` 結束的工具區塊（沒有 `Took` 結尾時只丟標題列），並去除一欄 gutter、保留 code 縮排。prompt 不可見時只接受相對非空 baseline 的新增內容；與 baseline 舊回答相同視為重繪，不重播。

Console／Team turn 使用同一清理器，仍須本次隨機 begin/end envelope 與 idle/done；Discord 在畫面穩定後以清理後文字為 final。沒有 pi structured transcript reader，仍是擷取摘要。工具格式改變、捲出畫面的內容與無法辨識的工具輸出可能失敗或混入。驗證與限制見 ISSUE-033（原始碼與 fixture 測試完成，待實機驗收）。

## Agent 檔案回送 Discord（2026-10-19，ISSUE-034）

Agent 要回送檔案時，在最終回覆中單獨一行輸出 `[[discord-attach: /絕對路徑]]`（可多行，路徑可加引號）。Bridge 在送出最終回覆前移除這些標記行，文字照常送出，再以 Discord 附件把檔案送到同一 thread（不 ping 任何人）。

限制（fail closed）：路徑須為絕對路徑；以 realpath 解析後必須位於該 Agent 的 `cwd` 或 `foreground_cwd` 之下（symlink 指向外部會被拒絕）；僅限一般檔案、非空、每個至多 8 MiB、每則至多 10 個；拒絕 `.env*`、`.git`、`.ssh`、`.aws`、`.gnupg`、`id_rsa*`、`id_ed25519*` 路徑；重複路徑只送一次。被拒檔案以一則警告列出原因，不影響文字回覆。正式 final 與「擷取片段」後備訊息都會處理標記（2026-10-20 起；原先僅處理正式 final，Claude 閒置強制收尾時標記會被原樣貼出）；標記一律受上述路徑沙箱限制。Agent 需被告知此約定（例如寫入該專案 `AGENTS.md`）；Bridge 不自動改寫 prompt。驗收尚待 Discord 端到端，見 ISSUE-034。

強制收尾後的 rewatch（ISSUE-036，2026-10-20）：每輪先讀畫面，若本次 prompt 最後出現位置之後已有其他使用者輸入列，視為對話已前進並結束觀察，不再以舊 prompt 重新擷取或貼回 Discord。

Herdr 直接互動回送（ISSUE-037，2026-10-20）：Agent 轉為 idle／done 且無進行中的 Discord stream 時，bridge 讀取畫面，僅取最後一次使用者輸入列之後的 `[[discord-send]]…[[/discord-send]]` 文字區塊與 `[[discord-attach: 路徑]]`，送到該 Agent 對應的 Discord 目的地（第一個；無對應則不送）。檔案沿用上述沙箱；以 terminal 記憶體去重。僅在狀態轉換時掃描；實機驗收尚待。

Agent 指令回送（ISSUE-037，2026-10-20）：bridge 另開僅限「送到 Discord」的本機 socket（預設 `~/.config/herdr-discord-bridge/send.sock`；Unix 目錄 0700、socket 0600；`HERDR_DISCORD_SEND_SOCKET` 可覆寫；Windows 為 named pipe）。`herdr-discord-send [--file 路徑]... [--stdin] [文字]` 以 `HERDR_PANE_ID` 識別 Agent；bridge 查出該 pane、檢查 `allowedWorkspaceIds`、要求有對應 Discord thread（否則明確回錯誤），文字至多 8000 字元，檔案沿用 ISSUE-034 沙箱。請求大小上限 256 KiB。Agent 不需 Discord token。標記版本為指令不存在時的後備。實機驗收尚待。沒有對應 thread 時，改送回最近（12 小時內）把 prompt 派給該 Agent 的 Discord 對話（私訊亦可，文字與檔案皆可）；thread 對應優先；兩者皆無才回錯誤（ISSUE-037 2026-10-21 補充，待驗收）。

多行 prompt 回顯（ISSUE-038，2026-10-21）：標記式 adapter 找不到「標記＋完整 prompt」時，若 prompt 為多行，改以第一行定位最後一次回顯，並略過縮排續行、空行與壓縮分隔線後取其後內容為回覆；仍找不到才退回基準差異。實機驗收尚待。

Claude 回合完成判定（ISSUE-040，2026-10-24）：無 transcript 的 Claude，只有在畫面最後一個內容列（略過「Update available!」提示與輸入框）是回合尾巴「✻ <動詞> for <時間>」時，settled 才可作為最終回覆；否則繼續等待，至 30 秒閒置強制收尾（改貼不完整片段並標示）。「Update available!」列不屬回覆內容。實機驗收尚待。

## 遠端 Herdr 機器（2026-10-24，ISSUE-041）

設定 `machines: [{ "id": "agy-machine", "ssh": "agy-machine", "socket": "/root/.config/herdr/herdr.sock" }]`。沒帶機器前綴的 ID 一律是本機；`<機器>:` 前綴的 ID（如 `agy-machine:w2:p1`、`agy-machine:term_xxx`）轉給該機器並去掉前綴，回傳的 ID 補上前綴，因此 thread 對應、routing.json 與 `allowedWorkspaceIds` 都用同一種字串 ID，既有本機資料不需遷移。bridge 為每台機器維持 `ssh -N -L` 轉發（斷線退避重連），遠端暫時不通時沿用上次 Agent 清單、本機不受影響。機器 ID 須為 `[A-Za-z][A-Za-z0-9_-]{1,31}` 且不可像本機 ID；`ssh` 不可以 `-` 開頭、`socket` 須為遠端絕對路徑。混用本機與遠端 ID 的請求被拒絕。Discord → 遠端 Agent 的附件：本機暫存驗證後經 `ssh` 串流上傳到遠端 `<cwd>/.herdr-discord-bridge/attachments/message-*/`（0700／0600、檔名白名單），prompt 帶遠端路徑。Agent → Discord 的檔案回送與 `herdr-discord-send` 不支援遠端。文字對話已驗收，遠端附件實機驗收尚待，見 ISSUE-041。

## 附件保留期限（2026-10-25，ISSUE-043）

Discord 傳入的附件目錄 `<cwd>/.herdr-discord-bridge/attachments/message-*/` 超過 3 天（mtime）即清理：bridge 啟動時與每 6 小時，對目前 `agent.list` 內每個（機器, cwd）掃描；本機直接刪除，遠端經 ssh `find … -mmin +4320`。僅刪名稱為 `message-<英數>` 的真目錄，不跟隨 symlink，其他內容不動。已不在列表中的 Agent 的 cwd 不會被掃描。實機驗收尚待。

## Claude Stop hook 通道（2026-10-28，ISSUE-045，首版）

- bridge 啟動時在 `~/.config/herdr-discord-bridge/hooks.sock`（目錄 0700、socket 0600）接收 hook 事件；`scripts/herdr-discord-hook` 讀 Claude hook 的 stdin，只轉送主 agent 的 `Stop`（含 `session_id`、`last_assistant_message`、`prompt_id`、`HERDR_PANE_ID`），任何失敗都靜默 exit 0。
- `streamAgent` 對 Claude：若在本次回合開始後收到同一 `agent_session`（kind `id`）的 `Stop` 且訊息非空，立即以該訊息為最終回覆收尾，不等畫面穩定或 30 秒閒置強制收尾。
- agy Stop hook（ISSUE-045）：`~/.gemini/config/hooks.json` 註冊 `herdr-discord-hook` 於 `Stop`；hook 先輸出 `{}`，只在 `terminationReason=NO_TOOL_CALL` 且 `fullyIdle` 不為 false 時，從 `transcriptPath` 取最後一個沒有 tool_calls 的 `PLANNER_RESPONSE.content` 當最終回覆，以 `conversationId` 轉給 bridge；`hookTransport.agy` 控制是否採用，失敗退回 parser。agy 權限不使用 hook（`PreToolUse` 每次工具呼叫都觸發），維持 parser。
- pi 擴充（ISSUE-045）：`~/.pi/agent/extensions/herdr-discord-bridge.ts`（來源 `scripts/pi/`）在 `agent_settled`（未中止、TUI、已 idle）時把最後一則 assistant 文字以 session 檔路徑為 sessionId 送到 hook socket；bridge 對 `agent_session.kind` 為 `id` 或 `path` 都比對。pi 沒有內建權限提示，不做權限 hook；`hookTransport.pi` 控制是否採用，失敗退回 parser。此擴充須在每台執行 pi 的機器各自安裝，並由該 pi `/reload` 或啟動時載入；重啟 bridge 不會替 pi 載入擴充。無 hook 且 parser 失去 prompt／baseline 邊界時，不保證取得 final；帶警告的較早擷取片段不得視為 CLI 最後回答（ISSUE-045／033，2026-10-29）。
- 停止原因（ISSUE-242，2026-12-08，已實作；本機 pi 已實機驗收 1 次）：
  - hook 的 `Stop` 事件有選填欄位 `stopReason`；bridge 只保留符合 `^[a-z_]{1,32}$` 的字串，其他值只丟掉該欄位、事件照收。沒有此欄位的事件行為不變。目前只有 pi 擴充會送。
  - pi 擴充只看最後一則 assistant 訊息：`stop` 且有文字時送該文字；非 `stop`、非 `aborted` 時送 `stopReason`，`message` 為空（該則文字含報告結尾標記時才帶文字）；`aborted` 與沒有文字的 `stop` 不送。
  - team 回合：本回合開始後、同一 session（Agent 沒有 session 時以 pane 比對）的 Stop 事件帶非 `stop` 的停止原因，且 Agent 已 idle／done、各報告來源（Codex rollout、hook 訊息、畫面）都沒有非空的**成對**框時，立即失敗，訊息含 `completed without a report (stop reason: <原因>)`。有非空的成對框時以報告為準；已完成的 rollout 若是空框或沒有標記，不當成報告、不重送，仍會再看 hook 與畫面；缺開頭標記的 hook 訊息（ISSUE-186 的放寬）在有停止原因時不採用。pi 使用 hook 時，若畫面先讀到空框，最多等 1.5 秒讓 Stop 到達，受原回合截止時間限制。重送前再次以原回合起點確認停止原因，並在送出時建立重送的 hook 起點。若事件直到重送送出後才到達，單靠 session 與接收時間仍無法區分它屬於哪次提示。這個錯誤不是回合期限逾時，也不觸發 ISSUE-238 的空框重送。`hookTransport.pi` 為 `parser` 時不讀停止原因。只有 Agent 種類完全是 `pi` 時才等這 1.5 秒（PR #451 review F7）。**限制：**停止原因只在 Herdr 回報 idle／done 之後才生效；若 Herdr 一直沒有回報 idle／done，仍會等到回合期限，與修正前相同（review F6，未處理）。舊版 pi 擴充（不送 `stopReason`）遇到空框時，會多等最多 1.5 秒才進入原本的重送。
  - 清理：team Assignment 遇到這個失敗時，清理原因為 `failed`（不是 `uncertain`），依既有 `failed` 規則關閉本回合自建的 pane／清理遠端 workspace。遠端卡片 fix 遇到此錯誤也以 `failed` 清理並回報停止原因，不取回遠端改動。其他回合錯誤仍沿用原本的 `timeout` 處理並保留 workspace。
- 遠端 machine hook（ISSUE-045）：machine 的選填 `hookSocket` 啟用額外的 `ssh -R`（與 `-L` 獨立）把遠端 hook socket 轉回本機 hook socket；遠端以 `scripts/remote/herdr-discord-hook.py`（Python 3）送 Stop 事件，bridge 以 session id 比對；遠端沒有 `agent_session` 時改以 pane ID 比對，遠端腳本以 `--machine <id>` 在 paneId 加上 `<id>:` 前綴。未設定 `hookSocket` 的 machine 只用 parser。權限事件不支援遠端。
- Team 首次派送（ISSUE-137）：baseline 與 beforeDispatch 只做一次，再依上述契約有界重試；同回合 nonce 不變，turn_dispatched 不重複。
- Team 回合改用 hook 完整訊息（ISSUE-086，2026-11-05，已修正、待實機驗收）：`runTeamTurn` 在 `hookTransport` 為 `auto` 且 hook 的 Stop 訊息在本回合送出之後到達時，優先從該訊息取 `BRIDGE_BEGIN…END` 框內的內容（不受 pane 寬度影響；Claude Code 依寬度硬換行會切斷 JSON）。畫面已見到框但 hook 事件還沒到時最多再等 1.5 秒；沒有 hook（未安裝、事件遺失、`parser` 模式）時行為與原本相同，仍讀畫面。Team 任務的規劃、Worker 回報與統整都適用。（ISSUE-186，2026-11-23，已修正、待實機驗收）hook 路徑另容許「回覆漏寫開頭標記」：hook 訊息完全沒有開頭標記、且結尾標記是訊息最後的內容時，取結尾標記之前的全文當回覆；畫面讀取、有開頭沒結尾、結尾之後還有文字的情況都不放寬。
- 回合報告契約：空框要求重送一次（ISSUE-238，2026-12-07，已部署、待實機驗收）：`runTeamTurn` 在回合已完成、`BRIDGE_BEGIN…END` **成對出現但中間是空的或只有空白**時（Codex rollout、hook 最後訊息、畫面三個來源一致），不立即失敗，改對同一個 Agent（同一 pane、同一 session）送一次簡短的重送提示，要求把完整報告放在新的一對標記之間。限制：
  - 每回合最多重送一次；重送用新的 nonce、畫面 baseline、transcript／rollout 查找與 hook 起點，`observeSession` 也用新的 nonce。提示照原格式先寫結尾標記再寫開頭標記。
  - 只接受新標記之間的內容：舊框、舊 hook 訊息、提示回顯、標記外的 `codingResult` JSON 都不採用；重送回合不套用 ISSUE-186 的缺開頭標記放寬，rollout 也不退回沒有框的全文。
  - 沿用原回合的截止時間，不延長；abort、身分核對與送出前狀態守門沿用首次派送規則（ISSUE-288）。送出前同樣執行 `beforePromptAttempt`，`agent_not_ready` 與 `agent_prompt_stalled` 的處理與首次派送相同；不再呼叫 `beforeDispatch`（`turn_dispatched` 不重複）。重送只用「送出」RPC（`promptAgent`），不用 atomic 送出＋等待：送達（或 `agent_prompt_stalled`）後立刻記錄重送，之後等待回覆走可中斷的觀察迴圈。Herdr 沒有回報 session 時，記下空框那一回合 Stop hook 的 session；重送回合要看到同一個 session、且在空框之後的另一個 Stop 事件才採用報告，不同就是身分改變，沒看到就繼續等到截止。報告在期限內讀到後，hook 寬限期、`beforeComplete` 與 session 查詢等收尾不再以期限推翻它（寬限上限仍是截止時間）。
  - ISSUE-253 的 stalled 早期失敗只適用首次派送，空框後的報告重送仍依原回合截止時間觀察。
  - 重送後仍是空框回 `Agent … completed without a report (report resend was already requested)`；等不到回覆時仍是原本的逾時錯誤（`isTurnDeadlineError` 照常辨識），訊息尾端加上同一句註記。送不出去回 `completed without a report; report resend prompt was not delivered …`；沒有剩餘時間則不送。
  - 紀錄：Team 任務寫 `report_resend_requested` 事件，task 的 `reportResends` 記時間、phase 與 assignment id（Lead 回合沒有 assignment id）；`card review`／`card fix` 在卡片流程紀錄寫 `report_resend_requested`（phase 與輪次）；handoff journal 寫同名事件。`team discuss` 與 console 直接提問會重送，但沒有持久紀錄。
  - 非空的框、缺開頭標記（ISSUE-186／188）、完全沒有框的行為不變。
- card review／card fix（ISSUE-134，2026-11-09，已驗收；範圍：claude 當 reviewer 的 `card review` 第 1 輪 `pass`，`card fix`、有發現的長 JSON、hookTransport 非 auto 未驗）：與 TeamTaskEngine 共用 Stop hookFinal factory，runTurn 傳入 hook context；auto 模式優先讀本回合完整 marker 框內訊息，沒有訊息時退回畫面，非 auto 不查 hook。taskId／phase 選填，Debug context 省略缺少欄位、不含 undefined。parseReviewReply 與 codex rollout 行為不變。根因證據：卡 `REQ-20261109-lead-live-codex`、PR #191 的兩個 reviewer session 最後訊息分別為 323／317 字元，nonce 與 prompt 一致；兩個 card 呼叫點原本漏傳 context，Claude 畫面硬換行切斷 JSON。2026-11-09 已部署並實機驗證：驗證卡 `REQ-20261109-claude-reviewer-live`（PR #194）claude 當 reviewer 第 1 輪 `pass`，同組合修正前兩輪 `inconclusive`；「回覆取自 hook」是推論，不是直接觀察。
- card review／card fix 啟動 Agent 的預設 model（ISSUE-202，2026-11-24，已修正、待實機驗收）：卡片沒有 `roles` 快照時，PR review 的 reviewer 與 `card fix` 的作者只以種類啟動；claude 因此落在帳號預設的 Fable 5.1（需要 usage credits），prompt 送出後 pane 就 `blocked`，整個 session 沒有任何 API 呼叫。現在 `src/default-launch.ts` 的 `withDefaultModel` 只在**完全沒有指定 args** 時，補上 config 內第一個「同種類且有設 `model`」的 profile 的 model 旗標與 model（claude profile 目前固定 `sonnet`）；**不補 profile 的其他 args**（例如 codex helper 的 `--dangerously-bypass-approvals-and-sandbox`，reviewer 不因此放寬權限）；沒有 model、沒有 modelFlag 或沒有同種類 profile 時維持原樣，不猜參數。已有 `roles` 快照的卡照舊由快照解析的 launch 啟動。**Lead 的啟動不套用**（ISSUE-180，使用者決定不固定 Lead 的 model）。限制：套用後沒有再比對 reviewer 實際使用的 model 與設定相同（沒有 launch 規格就沒有該比對）。
- card review 的 reviewer 獨立性檢查時序（ISSUE-266，2026-12-15，已驗收：本機 agy 當沙盒 PR reviewer，先探測再 review，第 1 輪 pass）：reviewer 就緒後，若是 codex，或非 codex **啟動時**沒有 Herdr session（例如本機 agy，要處理完第一個提示才登記），先送一次只回 OK 的探測提示（是否探測只由這一個條件決定），等回合成功後以回合內核對過的 session 執行 `assertIndependentSessions`（與作者相同、不明、探測失敗或逾時一律拒絕，fail closed）。**啟動時已有 session 的非 codex reviewer 不進探測路徑**，沿用既有指派時序（無角色入口在就緒前呼叫 `onRoleAssigned`）；之後觀測到 session 消失或更換，一律拒絕正式 review（零正式提示），不轉入探測。探測成功的非 codex，指派前（有角色與無角色兩個入口）重新列出目前的 reviewer，核對 pane、terminal、agent 與 Herdr 目前回報的 session 等於已驗證的 session，不符即停止，錯誤訊息保留實際觀測值。順序為「探測 → 核對 → 指派紀錄（有角色 `recordRoleStrict`、無角色 `onRoleAssigned`）→ 正式 review 提示」。指派後的派送：`ReviewFlowDeps.runTurn` 的選用第 4 個參數 `{ beforePromptAttempt }` 由 card-review-flow 在探測成功的非 codex 正式回合傳入，要求派送鏈在每次首次與重試送出前呼叫，內容為同一份已驗證 reviewer 核對（含無角色入口）；換人即丟錯，正式回合視為沒有回覆、結果不採用。**`makeCardFlowRunTurn`（`src/card-flow-turn.ts`）回傳的函式接受選用第 4 參數 `turnContext`（`Pick<TeamTurnContext, "beforePromptAttempt">`），把 `baseContext(agent).beforePromptAttempt`（先跑）與 flow 傳入的 `beforePromptAttempt`（後跑）串接成單一回呼轉進 `runTeamTurn`；只有其中一個就傳那個，都沒有就不加屬性，任一個丟錯即中斷、不送出提示。因此有角色（`src/main.ts` 既有角色核對，保留不變）與無角色入口，在首次派送與 `agent_not_ready` 重試前都會執行已驗證 reviewer 的核對。三種拒絕要分開看：(a) 指派前拒絕（探測失敗、同 session、缺 session、指派前換人）零指派紀錄、零正式提示（保證涵蓋有角色入口含 codex，以及無角色的非 codex 且啟動缺 session 的入口）；(b) 已指派後阻止派送（派送前核對換人）：成功的指派紀錄保留恰好一筆，替換者收到零正式提示；(c) 正式回合後拒用結果（回合期間觀測到 session 改變）：提示已送出，只是不採用結果。無角色的 codex 維持既有時序，`onRoleAssigned` 在就緒與探測之前呼叫，探測被拒時不保證零指派（零正式提示仍成立）。獨立性檢查本身沒有放寬。本機 agy 實機 PR review 尚未驗證。
- 串流續傳（ISSUE-042）：Discord 驅動的回合在送出 prompt 後登記到 `active-streams.json`（terminal、pane、進度訊息、prompt、baseline、startedAt），結束後移除；bridge 重啟並連上 Discord 後，對仍存在的 Agent 與進度訊息重新啟動 `streamAgent`，沿用原 `startedAt`。超過 24 小時者清除並記 terminal／pane／紀錄逾期；無法續傳時依下方 ISSUE-126 補送契約處理。bridge 停機期間未收到的 Stop hook 事件不補回（成功續傳時由 parser 備援）。team／console 路徑不在範圍。Codex 的 session 若在送問後才建立（UUIDv7 時間不早於送問時間），`streamAgent` 改追蹤新 session，首次登記則不要求 session 建立時間：只有 initial 與目前追蹤值都沒有可辨識 session、候選有 session，且 pane／terminal／workspace／Agent 種類完全相同時才接受並記錄 log；Console 使用同一判斷函式。首次登記後不同的舊 session 仍停止，候選消失或 session 暫時缺失維持既有身份不可用處理；其餘 session 變動仍停止擷取（ISSUE-047）。
- 核准後補貼回覆（ISSUE-042）：沒有串流的 Agent（終端機發問或重啟補發的核准）在 Discord 回覆核准後，回到 idle／done 時以 hook 的 Stop 訊息補貼到核准 thread（每筆一次、1 小時內、`hookTransport` 為 `auto`）；沒有 hook 事件則只送狀態通知。
- 重啟補發（ISSUE-042）：`AgentWatcher` 首輪輪詢對已在 `blocked` 的 Agent 補發一次 `unknown → blocked` 轉換，使 Discord 收到核准通知；舊核准先被收掉，舊通知按鈕失效。
- **TUI 讀取（2026-10-29，ISSUE-050 依來源調整，第三版待驗收）**：依回合來源決定可否讀歷史。非 Discord 來源（本機直接操作）的回合完成後，bridge 的 direct marker 掃描只讀 `visible`，不讀歷史、不得造成滾動。Discord 發起的回合（`streamAgent`、baseline、forced-finish rewatch）：相符 Stop／transcript final 優先，已有則完全跳過畫面讀取；無 final 的備援中，工作中（working／blocked／unknown）只讀 `visible`，idle／done 才允許讀 `recent_unwrapped`（可能捲動，遇 `agent_not_idle` 退回 `visible`）。Parser 為備援；本機回合若明確要求送 Discord，須用 `herdr-discord-send`，標記僅掃可見畫面。明確 read／handoff 與 Team／console 獨立路徑不在保證範圍。實際 TUI 滾動待重啟後驗收。
- **Parser 永遠保留**：沒裝 hook、事件遺失（bridge 重啟、socket 斷）、訊息為空或非 Claude agent 時，行為與原本完全相同（畫面 parser、強制收尾、rewatch）。事件只存記憶體。
- `PermissionRequest` hook：`herdr-discord-hook` 把請求送給 bridge 並保持連線等待。Herdr 將該 agent 標為 `blocked` 後，Discord 既有的核准通知上，按鈕或在 thread 回覆 `allow／approve／yes／y／ok／continue` 即回傳 allow，`deny／reject／no／n／cancel` 回傳 deny，TUI 提示隨之消失。其他文字（含數字選項）照舊打進 TUI，並放棄對 hook 的等待。agent 離開 `blocked`（含使用者在 TUI 先決定）、pane 消失或連線逾時／中斷時，bridge 結束等待，hook 不輸出決定，Claude 回到 TUI 原流程；**絕不預設 allow**。每個 pane 同時最多一筆等待中的請求。需 Claude 以非 auto 權限模式執行才會觸發（auto mode 本來就不會提示）。
- 尚未實作：`transport` 設定、Codex／agy／pi／遠端 machine；Discord 端沒有獨立的 Deny 按鈕（以文字回覆）；請求內容（工具與輸入）尚未顯示在 Discord 通知上（通知仍用畫面快照）。見 [hook-transport-proposal.md](docs/hook-transport-proposal.md)。
- 驗收要求：實際 Claude 回合在 Discord 只貼一次、無「capture incomplete」，並確認 hook 未安裝時仍走 parser。
- **通道設定與狀態（2026-10-28）**：`hookTransport: { claude, codex }`，值 `auto`（預設，hook 優先、缺事件退回 parser）或 `parser`（該 CLI 忽略 hook 事件與 hook 權限回覆，`allow`／`deny` 文字改為照舊打進 TUI）；值不合法時 config 載入失敗；其他 CLI 一律 parser。指令 `hooks`（Discord 與 console）回報各 CLI 的模式，以及 `~/.claude/settings.json`、`~/.codex/hooks.json` 是否已註冊 `Stop`／`PermissionRequest` 的 `herdr-discord-hook`；Codex 的信任狀態無法偵測。安裝步驟見 README。
- **Codex（2026-10-28）**：只註冊 `Stop`（`~/.codex/hooks.json`；需在 Codex `/hooks` 信任後才會執行）。**不註冊 `PermissionRequest`**：實測 Codex 在該 hook 執行期間不顯示核准提示且 Herdr 不標 `blocked`，且 hook 行程的 `HERDR_PANE_ID` 不可信（ISSUE-045）。Codex 的 `Stop` 尚未取得實測證據。
- **Codex 權限回覆（2026-10-28）**：Codex 的核准提示在 Discord 回覆 `allow`（含按鈕的 `continue`）時送 `y` 鍵、`deny` 時送 `esc` 鍵（`pane.send_keys`）；其他文字照舊打進 TUI。拒絕會中斷該回合。其他 CLI 不轉換。

## 卡片驗證指令（2026-10-30，ISSUE-054）

`scripts/herdr-card-check [--ledger] FILE...`（需先 `npm run build`）逐檔檢查 Markdown 卡片是否符合 [ADR-0001](docs/adr/0001-portable-md-cards.md) 的格式（`parseCard` 規則：受限 frontmatter 子集、必填欄位、id 與檔名、`type`／`status` 列舉、日期、`version`、標題長度、`links`／`external` 結構、8 KiB frontmatter，以及整檔上限：預設 512 KiB，加 `--ledger` 為 1 MiB）。每檔輸出 `OK`（stdout）或 `FAIL`（stderr，附原因）；任何檔案不合格或讀不到則結束碼 1，用法錯誤 2，全部合格 0；失敗不中斷後續檔案；超過所選上限的檔案不讀取。只檢查格式，不判斷內容正確性或敏感資訊。待使用者驗收。bridge 端的 `card` 指令見下一段。

Card 看板 pane（ISSUE-160，`card-board`，已實作，2026-11-16 實機驗收）：終端機看板，列出卡片並依狀態排序。只有 status 為 `draft`、`discussing`、`refined`、`recorded`，或 `ready`／`in_progress` 且最後一筆流程紀錄為 `failed`／`autopick_stopped`／`loop_stopped` 的卡可編輯；其餘唯讀。只改 `title`、`notify` 與「## 流程紀錄」之前的正文，經 `CardStore.update` 雜湊比對寫入；停手的卡不能由看板改 status；設成 `ready` 僅限 draft 類；沒有 `notify` 仍放行，但訊息列警告不會通知任何人（ISSUE-215，原為拒絕）。列表每一列顯示 req id（狀態與標題之間）。不是 Herdr 原生 Todo 側欄（plugin 介面未提供）。每列依終端顯示寬度截斷（CJK 與 emoji 算 2 格）。按鍵：`j`／`k` 與上下鍵逐列移動；PageUp（`\x1b[5~`）／PageDown（`\x1b[6~`）一次移一頁，一頁 = 目前可見列數（終端機高度減 5，至少 3），且至少 1 列；Home（`\x1b[H`、`\x1b[1~`、`\x1b[7~`、`\x1bOH`）跳第一張、End（`\x1b[F`、`\x1b[4~`、`\x1b[8~`、`\x1bOF`）跳最後一張；移動到頭到底停住，清單為空時游標停在 0；捲動視窗由游標推導，跳頁後選取列仍在畫面內；`$EDITOR` 開啟中不處理任何移動鍵；`e`／Enter 編輯、`n` 新增、`r` 設為 ready、`q`／Ctrl-C 離開。`autoOpenCardBoard`（預設 true）：bridge 啟動後確保所在 workspace 有一個**跑最新程式**的看板：沒有 label 為 `Card board` 的 pane 就以 `herdr plugin pane open --placement tab --no-focus` 在同 workspace 另開一個 tab；**已有舊看板時先 `herdr pane close` 關掉（可能不只一個，全部關）再開新的**，因為舊看板是重啟前的程序，不會載入新版（例如沒有 Machine 檢視），留著等於沒有啟動新看板（ISSUE-160，使用者 2026-11-17 回報重跑 `scripts/run.sh` 後看到的是舊看板）。看板在 `$EDITOR` 編輯卡片時會在 state 目錄寫 `card-board-editing.json`（只有看板程序的 pid，編輯結束刪除）；bridge 啟動時看到這個標記而且該程序還活著就**不關也不開**，只記一行說明，避免丟掉沒存的內容；標記缺檔、壞檔或程序已死（看板被殺掉的殘留）都視為沒有在編輯。不在 Herdr pane 內則略過，失敗只記錄、不影響啟動。

檢視切換與 Machine 檢視（第一階段原為唯讀；SSH 編輯見下方第四階段；ISSUE-163，已實作，2026-11-16 實機驗收）：標題顯示 `[Card]`／`[Machine]` 與目前清單筆數。Tab 互切，`m` 指定 Machine、`c` 指定 Card；提示列顯示切換鍵與目前可用操作。兩個檢視游標獨立，切換不重載 Card rows 或改變 Card 游標；每 3 秒仍依既有行為重讀卡片，並重讀 machines。Machine 每列顯示 `id  ssh  狀態  socket` 與 `>` 游標，依顯示寬度截斷，沿用 Card 的逐列、翻頁、Home／End 與捲動視窗；空清單顯示「沒有設定任何 machine（config.json 的 machines 為空）」。Machine 下 `e`／Enter 的現行編輯契約見第四階段；`n`／`r` 提示「Machine 檢視不支援新增或設為 ready」；Card 既有操作不變。`q`／Ctrl-C 離開。**版面保證（review 第 5 輪）：**Card 與 Machine 兩個檢視的每一列（標題、錯誤、訊息、選取 id、提示）都依寬度截斷成一列，總列數不超過終端機高度；清單列數是 `visibleRows` 與「高度減固定列」的較小值，翻頁一頁的列數與畫面實際顯示的列數共用同一個計算（`listRoom`／`cardRoom`／`machineRoom`）；高度夠大時行為與原本相同。實機以各種終端尺寸確認畫面尚未做。

看板只取 `config.json` 的 `machines` 區塊交給 `validateMachines`，不呼叫 `loadConfig()`，不印整份設定、其他欄位或原始錯誤；讀不到／JSON 壞掉／machines 格式不對只顯示固定簡短原因，檔案不存在視為空清單。JSONC 註解處理共用設定模組匯出的 `stripJsonComments`。第二階段（ISSUE-164，已實作、待實機驗收）：bridge 啟動立即並每 5 秒在 state 目錄原子寫入 `machine-status.json`（0600 暫存檔再 rename）；無 machines 或沒有夠新的觀測時仍寫空陣列。格式為 `{ "version": 1, "updatedAt": "<ISO>", "machines": [{ "id": "...", "status": "connected|unreachable", "observedAt": "<ISO>" }] }`；每個項目只有 id、status 與該筆觀測的時間 `observedAt`，不含 ssh、socket、hookSocket、cardReview、token 或其他設定。狀態取自 `HerdrHub.machineObservations()`：每台遠端的連線旗標加上**最後一次實際請求遠端的時間**（`observedAt`，成功或失敗都記）。hub 的旗標只在請求遠端時才更新，本機請求先失敗或沒人探測時不會變，所以 writer 只寫 `observedAt` 距現在不超過 15 秒的機器，從沒觀測過或觀測太舊的不寫進檔案，看板顯示「未知」；不能把舊旗標連同新的 `updatedAt` 一起寫，否則過期的 connected 永遠不會過期（ISSUE-164，review 第 1 輪 F1）。看板每 3 秒與切換時重讀，只以 config 的 id 查狀態。來源不存在、讀不到、JSON／版本／時間無效、updatedAt 早於目前 15 秒或晚於目前 15 秒，或該 id 缺失／status 非法，或**該筆的 `observedAt` 缺失、無效、與目前相差超過 15 秒**時顯示「未知」；有效值顯示 connected／unreachable。逐筆檢查 `observedAt` 是因為整份檔案的 `updatedAt` 只代表 writer 還活著：writer 在 t=10 秒寫入 t=0 的觀測後停止，若只看 `updatedAt` 會接受到 t=25 秒，超過觀測自己的 15 秒期限（ISSUE-164，review 第 2 輪 F2）。寫入失敗只記固定短句、不中斷 bridge。第二階段未包含連線／斷線、編輯 SSH 或寫入 config.json；後續能力見第三階段 A 與第四階段。Herdr pane 的切換鍵（Tab 是否被攔截）、備用螢幕切換後還原、Machine 捲動均未實機驗證，等待使用者驗收。

（狀態檔補充：第三階段 A 讓上一段的 `machine-status.json` 多一種 status `disconnected`（手動斷線），`observedAt` 是斷線操作的時間，不受逐筆 15 秒期限限制，但整份檔案的 `updatedAt` 仍須新鮮，所以 bridge 停止後仍顯示未知。）

Machine 手動連線／斷線，hub 核心（第三階段 A，ISSUE-166，已實作、待實機驗收；入口是第三階段 B 的控制通道與看板 `o`／`x`，見下方）：

- **斷線** `HerdrHub.disconnectMachine(id, {force})`：標為手動斷線並停止一般與 hook tunnel，兩條各自嘗試；`uploadTo`、`cleanupAttachments` 這類直接 SSH 操作在手動斷線後也拒絕「machine 已斷線」。SIGTERM 沒送達（`kill` 丟錯，或回 `false` 而程序還活著）時保留子程序參照；沒停乾淨時仍標為斷線、請求照樣被擋，但回 `ok: false` 並記 `stopPending`，重按斷線直接重試停止，成功才回 `ok: true`。之後 aggregate 跳過這台、不讀寫快取，直接請求與 `freshAgentsOn` 拒絕「machine 已斷線」；在途的舊回應不能改寫狀態（`generation`）；不自動重連；手動斷線的 machine 會記在 state 目錄的 `machine-disconnected.json`（`{version:1, disconnected:[id…]}`，權限 0600、暫存檔加 rename 原子寫入，`src/machine-disconnected-store.ts`），**bridge 重啟後不自動重連**：啟動時 `restoreDisconnected` 還原成已斷線、不啟動 tunnel，要在看板按 `o` 才連線，`o` 之後從檔案移除。檔案不存在、格式或版本不認得時當成沒有（照 config 連線，原本的預設行為）；只留下 config 還有的 id；存檔失敗只代表重啟後不記得，不影響這次的連線／斷線結果。Herdr 側邊欄的 machine 由 Herdr 自己記住停用狀態。
- **忙碌守門：**有進行中的工作且未 `force` 時拒絕，回 `{ ok: false, needsForce: true, reason: "有進行中的工作：N 個進行中的回合，再按一次強制斷線" }`。判定 `machineBusyReason`（`src/machine-busy.ts`）＝該機器的 active stream ＋ AgentPool 租約與啟動中（`busySnapshot()`）＋遠端工作登記表 `RemoteRoleWork`。遠端工作含 task 的遠端角色（`trackRemoteRole`，cleanup 結束才釋放）與 `card review` 的遠端 reviewer（`trackRemoteWork`），對遠端做重活的入口目前只有這兩個；沒人呼叫 cleanup 會一直忙碌，偏安全。`card review` 登記後還要用即時的 `isDisconnected` 重驗，等待 `fetchMaterial` 期間被斷線就拒絕。
- **連線** `connectMachine(id)`：清掉斷線旗標與 `stopPending`，兩條 tunnel 各自嘗試啟動，任一失敗就回復成可重試的斷線（停掉已啟動的）並回「連線失敗」；`ssh` spawn 失敗只發 `error`、不一定有 `exit`，所以兩種 tunnel 在 spawn 失敗（`child.pid` 為空）的 `error` 也會清掉子程序並排程退避重連；`kill` 送不到信號（EPERM 等）的 `error` 有 pid，程序還活著，不收尾。成功只代表已開始連線，約 2 秒後以 `agent.list`（timeout 3000ms、retries 0）主動探測並更新旗標與 `observedAt`。重複連線／斷線是 no-op，未知 id 回「machine 不存在」。
- 卡片遠端 reviewer 與 task 遠端角色的候選與 preflight 排除已手動斷線的 machine（`isDisconnected`）。

Machine 連線／斷線入口：控制通道與看板按鍵（第三階段 B，ISSUE-166，已實作、待實機驗收，2026-11-17）：

- **控制通道**（`src/machine-control-channel.ts`）：bridge 啟動時在 config 目錄下的短路徑 `run/mc.sock` listen 一個 Unix socket（目錄建立或收緊為 0700、socket 0600；listen 期間暫設 umask 077，完成或失敗都還原）。每次啟動產生 32 bytes 隨機 token，以 0600 暫存檔＋rename 原子寫入 state 目錄的 `machine-control.token`；看板讀這個檔取得 token。驗證用 `crypto.timingSafeEqual`，長度不同先拒絕。Windows 不啟動通道。
- **請求**：單行 JSON `{"version":1,"token":"…","action":"connect|disconnect","machineId":"…","force":true?}`，上限 4096 bytes；逾時是從連線建立起算的 **5 秒總期限，收到資料不重設**（閒置逾時只是額外保護），到期後不再解析請求、也不呼叫 hub；回覆後另有一個不可重設的銷毀期限（同樣 5 秒），半開的 client 持續寫入也會被切斷、不會永久占住 socket。bridge 啟動途中失敗（Discord 停用、`discord.start` 被拒、reconcile 丟例外等）時，`run()` 會先關掉已建立的控制通道再把原例外往外丟（`runWithCleanupOnFailure`），不會留下 socket 與 token 檔讓失敗的 bridge 繼續接受控制。控制回應若沒有新的狀態覆寫（如「已在連線中」），保留尚未到期的舊覆寫，不會誤刪而顯示成舊狀態（`applyStatusOverride`）。版本、token、action、machineId（非空字串）、force（省略或布林）任何一項不對都回「請求被拒絕」且**不呼叫 hub**；超過大小回「請求過大」；逾時回「請求逾時」；hub 丟例外回「操作失敗」。回應是 `MachineControlResult` 的已知欄位（`ok`／`status`／`note` 或 `ok`／`reason`／`needsForce`），**保留結構化的 `needsForce:true`**；錯誤不帶 ssh、socket 路徑、token 或設定內容。看板端同樣有 5 秒總期限，server 持續慢慢送資料也不會延長等待；傳輸錯誤只顯示「bridge 未連線」、「bridge 沒有回應」或「bridge 回應格式不對」。
- **既有路徑**：有程序在聽就拒絕啟動（不搶 socket）；連線探測回 ECONNREFUSED 且 `lstat` 確認**確實是 socket** 才刪除重建；目錄或普通檔案保留原樣、讓 listen 失敗（PR #275 對 ECONNREFUSED 無條件刪除，Linux 上目錄丟 `ERR_FS_EISDIR`、普通檔案被誤刪）。
- **啟動與關閉**：通道啟動失敗只記一行「Machine control channel unavailable」，不阻止 bridge 啟動；shutdown（含 dry-run 與 Herdr ping 失敗的提早結束）關閉 socket、刪除 socket 檔與 token 檔。
- **看板按鍵**：Machine 檢視 `o` 連線、`x` 斷線，提示列加上「o 連線  x 斷線」並依寬度截斷。送出前訊息列顯示「處理中…」，等待回應期間其他按鍵一律不處理，`q`／Ctrl-C 仍立即離開。結果在訊息列顯示為「<id>：<結果>」（成功：「已斷線」、「已開始連線」或 hub 的 note；失敗：hub 或通道的固定短句），經 terminal sanitize。清單為空時不送請求，顯示「沒有選取 machine」。狀態欄 `disconnected` 顯示為「已斷線」；斷線成功後 6 秒內（略長於狀態檔 5 秒的寫入間隔）本機直接顯示「已斷線」，連線成功後 6 秒內顯示「未知」，之後改看狀態檔。
- **（階段 1 已實作並部署、待實機驗收，階段 2 已實作、尚未部署與實機驗證；ISSUE-177，2026-11-20）遠端 server 需要重啟時的連線確認：**目前 Herdr 的 `machine add` 要求重啟遠端 Herdr server 時（遠端 server 不是 Herdr 的準備流程啟動的），bridge 的非互動換埠只會記一行日誌並保留舊設定（ISSUE-170）。已決定的方向：只在 Machine 檢視按 `o` 連線時確認——顯示「會中斷該機器上所有 pane 的行程」並要求再按一次 `o` 才重啟；確認後自動重開該機器上的 bridge（若有）；bridge 不會在沒有人確認時自行回答，也不會在啟動時自動重啟遠端。**階段 1 的行為（已實作）：**bridge 啟動時換埠被 Herdr 以「要求重啟遠端 server」拒絕，就把該 machine 記進狀態檔 `machine-remote-restart.json` 的 `pending`；看板按 `o` 連線時，若該 machine 在 `pending`，結果帶結構化的 `needsRemoteRestart`，看板顯示會中斷什麼並要求緊接著對同一台再按 `o` 確認（換一台、按別的鍵都取消）；確認後控制請求帶 `restartRemote`，bridge 只對 `pending` 的 machine 在背景重啟遠端 server（在 pty 裡執行 `herdr machine add`，只在看到 Herdr 的重啟提示時回答 `y`，需要 `python3`），成功後移除舊項目並改回原標籤，失敗保留舊設定；進度顯示在看板訊息列。**階段 2（已實作、尚未部署）：**重啟前用 bridge 對遠端的連線列出 pane，標題是 `Discord bridge` 的 pane 視為遠端有 bridge；換埠成功後，用已換到新埠的 Herdr machine 執行 `herdr --machine <id> plugin pane open --plugin herdr-discord-bridge --entrypoint bridge` 重開（先等遠端 server 回來、遠端已有 bridge 就不再開、開了之後確認 pane 出現）；換埠沒成功就不重開；重開失敗會明確回報請使用者自行重開。不使用 `scripts/run.sh` 重開。
- **強制斷線的二次確認**：只有回應帶結構化 `needsForce:true` 時才記下該 machine，畫面顯示 hub 回的提示；**緊接著對同一台再按 `x`** 才送 `force:true`。換台（移動鍵）、按其他任何鍵或 `o` 都清掉確認；不比對 reason 文案。按鍵判斷是純函式 `machineControlKey`／`machineControlResult`（`src/card-board-machines.ts`）。
- **重啟 bridge（ISSUE-169，已實作、2026-11-18 實機驗收；有進行中串流時的拒絕與失敗路徑只有單元測試）**：Machine 檢視 `R` 要連按兩次（第一次提示、任何其他鍵取消；處理中按鍵被擋），經控制通道的 `restart` action（不需 machineId；`machineId` 為空字串只在這個 action 合法）。bridge 在有進行中的 Discord 串流、已在重啟中（60 秒內）、找不到 `scripts/run.sh` 時拒絕並回固定短句；否則先回覆，約 0.3 秒後以脫離的子程序（新 session、stdio 導向 state 目錄 `restart.log`、環境變數 `HERDR_BRIDGE_NO_SERVER_START=1`）執行 `scripts/run.sh`（不重建）。`run.sh` 帶該變數且 Herdr 伺服器沒在跑時直接失敗，不在背景開伺服器（`-25308`）。純函式：`machineControlKey`／`bridgeRestartResult`（`src/card-board-machines.ts`）、`requestBridgeRestart`（`src/bridge-restart.ts`）。
- **換埠後同步 Herdr 側邊欄（ISSUE-170，已實作、2026-11-18 實機驗收；失敗復原路徑只有單元測試）**：bridge 啟動時對 `ssh`＋`port`（無 host）的 machine，若 Herdr 沒有 target 為 `ssh://別名:埠` 的 profile，且恰有一筆同別名不同埠的 `ssh://` profile，就以新增→確認 reachable→移除舊的→改回原 label 替換（原本停用的維持停用）；失敗一律復原、保留舊的；多筆不猜；背景執行、結果只記一行（`reconcileHerdrPort`，`src/herdr-machine-sync.ts`）；另有逐步的單行追查日誌（開頭 `Herdr machine <id> 換埠：`）：目標與 Herdr 現有同別名 profile（含啟用／停用）、add 成功、每次 status 結果（失敗時含該筆的 status 與錯誤文字）、失敗的步驟與 Herdr 回的原因（取 stderr／stdout 壓成單行、至多 400 字）、復原是否成功（2026-11-19，因 ISSUE-170 重新開啟而加；單元測試、已部署，尚未在真實失敗中看過）。
- Card 檢視的按鍵與行為不變：`o`／`x`／`R` 在 Card 檢視不做事，`k` 仍是向上移動。
- 未實機驗證：真實 SSH 斷線後不再重連、再連線、有進行中工作時的拒絕與強制斷線、Herdr pane 內的按鍵與畫面。
- **同步 Herdr 側邊欄的 machine**（ISSUE-166 重新開啟，2026-11-18）：Herdr 自己存的 SSH machine（側邊欄、`herdr machine list`）與 bridge 的 tunnel 是兩套獨立連線，只斷 bridge 的話側邊欄仍連著、仍可在裡面下指令。控制通道成功處理 `connect`／`disconnect` 後（`src/herdr-machine-sync.ts`），對應的 Herdr profile 一併 `herdr machine enable`／`disable`：對應規則是 bridge machine 設了 `ssh` 就比 Herdr 的 `target`（原樣相等，或 `ssh://[帳號@]別名[:埠]` 形式的別名部分相等，所以埠會變動的 machine 換埠後仍對得上），否則比 `label`，只認唯一符合的一筆，沒有符合不動作、多筆符合不猜並回報。Herdr 文件說明 `disable` 只中斷 Herdr 客戶端對這台的連線，遠端 session 與 agent 照舊執行。結果以 `herdr` 欄位（說明文字）回給看板、接在訊息後面；狀態已一致不再呼叫；`herdr` 指令失敗或逾時（各 2 秒）只回「Herdr 側邊欄沒有同步成功」，不影響 bridge 自己的連線結果，也不改變 `status`。hub 回失敗（例如需要強制）時不同步。
- **斷線後不經 hub 的 SSH 路徑也拒絕**：`--cwd` 的遠端 `realpath`（`sshRealpath`）與 card review 遠端 checkout 的 `exec`（`sshRemoteExec`）原本直接用 machine 設定開 SSH，手動斷線擋不到；現在對手動斷線的 machine 回「machine 已斷線」。代價：斷線期間遠端 review checkout 的清理也會失敗，要重新連線後才能清。

Machine SSH 編輯（第四階段，ISSUE-167，已實作、待實機驗收，2026-11-17）：Machine 檢視 `e`／Enter 用 `$EDITOR` 編輯 `machine.json`，只有 `user`、`host`、`port` 三個 JSON 欄位；沿用 raw mode／備用螢幕與 `card-board-editing.json` PID 標記，編輯期間 bridge 重啟不關閉看板。machines schema 新增 optional `user`／`host`／`port`，`ssh` optional，但必須有合法 host 或 ssh；`user` 需要 host，`port` 需要 host 或 ssh（ISSUE-168）。目標選擇（`sshTarget`）：沒有 host 時既有 ssh 原樣使用，**但有 `port` 時改為 `ssh -p <port> <alias>`**（命令列的埠優先於 config 的 `Port`，給埠會變動的轉發用；看板標籤顯示 `alias:port`；`ssh` 同時有 host 時行為不變，`port` 只在回退 host 時使用）；編輯器在 host 與 user 為空時允許單獨設定 `port`（≠ 22），存檔時由 `validateMachines` 驗證該 machine 有 `ssh`，沒有就拒絕；沒有 ssh 時組 argv `-p <port> <user@host>`（user 省略用 host，port 省略明確用 22）；兩者都有時，`ssh` 是 `~/.ssh/config` 已設定的 Host 就直接用 alias，否則回退 user／host／port。「已設定」由 `sshConfigHasHost` 交給 `ssh -G` 判定（`Include`、`Host`／`Match` 條件與註解全由 OpenSSH 處理，bridge 不自己讀設定檔）：同時解析 `ssh` 的值與一個一定沒設定的哨兵名字（`ssh` 有 `user@` 時兩者帶同一個 user，讓 `Match user` 一致），輸出只對 `host`、`hostname`、`hostkeyalias` 三行的值（不分大小寫、完整詞）把名字換成佔位，其餘行（User、IdentityFile…）原樣含大小寫比對，所以短名字、混合大小寫、與預設使用者同名都不會誤判，有任何差異（HostName、User、Port、IdentityFile…）就是已設定，完全相同表示只有 `Host *` 等通用設定；已知限制（review F14，使用者 2026-11-17 同意以限制記錄、不自己解析設定檔）：Host 只寫了與名字相同的 `HostName`（如 `Host pod`＋`HostName pod`）時 `ssh -G` 無法分辨，視為沒設定；若 machine 同時填了 `ssh` 與另一組 `host`，會回退用 `host`。`ssh -G` 不連線、不轉發，但**會執行設定檔裡的 `Match exec` 指令**（連線時 ssh 本來就會執行同樣的指令）；以 `execFile` 傳參數不經 shell，名字以 `--` 隔開且不得以 `-` 開頭，逾時 3 秒；`ssh` 不存在、逾時或失敗一律當作沒有；結果快取 30 秒。看板繪製只用 `sshConfigHasHostCached`（讀快取、不阻塞；同一個名字只在沒有結果時背景探測一次，之後不隨定時刷新重跑，避免反覆執行 `Match exec`；首次繪製前顯示為未設定、下一次繪製才更新）；組 argv 用同步版（快取 30 秒）。每次組 argv 時判定，不依連線失敗切換目標、不改 `~/.ssh/config`；看板 Machine 列顯示的有效目標用同一規則。所有 SSH 入口共用 `sshTargetArgs`，選項在 destination 前、遠端指令在後。

第四階段驗證：user 長度 1–200、符合 `/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/`；host 長度 1–253，允許 `node:net isIP` 的 IPv4／裸 IPv6（不接受方括號或 zone），或最多去掉一個尾端點後，每段長度 1–63 且符合 `/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/` 的 DNS／單段 hostname。禁止空白、控制、shell 字元、斜線及前導 `-`；不把路徑型 `unsafeRemoteValue` 的規則直接套到 hostname。port 必須是 number 整數 1–65535，拒絕字串、null、小數等；user／port 沒有 host 時拒絕。既有 ssh 驗證不收緊。alias-only 編輯初值 user／host 空、port 22，不猜拆 ssh；空 user／host 且 port 22 表示刪除結構化欄位並回退原 ssh；無 ssh 可回退或空 host 搭非空 user／非 22 port 均拒絕。其他 key／錯誤型別拒絕。

第四階段寫入：`machines-config-write.ts` 追蹤 JSONC 字串、跳脫、行／區塊註解，定位唯一頂層 machines array，只替換 array 範圍；區塊外 bytes 不變，其他 entry 的未知欄位保留。缺 key、重複 key、非 array、掃描／解析失敗、結果驗證失敗均拒絕。從原始 objects 修改，不從 validateMachines 的挑選結果重建。編輯前保存 bytes／sha256／mode，儲存前及 rename 前核對完整檔案，衝突拒絕；先以唯一名稱 `config.json.bak-<compact ISO timestamp>-<pid>-<random hex>` 在同目錄用 openSync wx 獨占建立備份，僅經 descriptor writeSync 迴圈寫完原 bytes、fchmodSync 原 mode、fsyncSync 並 closeSync，失敗只 unlink 本次已建立的備份並拒絕；成功後再以 wx 建同目錄暫存檔、保留 mode（0777 mask）並 rename。失敗清暫存檔，原檔不變；備份失敗不 rename。目標 symlink 拒絕，備份路徑不預查，wx 遇到既有檔案或 symlink 都拒絕；rename 成功後以 unlinkSync 最佳努力清除同目錄其他 `config.json.bak-` 前綴備份，只留本次備份，不跟隨 symlink，清除失敗靜默忽略；不輸出設定或原始錯誤。無變更不寫檔。核對與 rename 非 atomic CAS，仍有不合作外部 writer 在最後核對後改檔的極短競態。

第四階段固定訊息：「已儲存；重啟 bridge 後生效」、「沒有修改」、「未儲存：SSH 編輯格式不對」、「未儲存：SSH 連線設定不合法」、「未儲存：config.json 已變更，請重新編輯」、「未儲存：config.json 寫入失敗」。列顯示有效設定 target（user@host:port 或 alias），經 terminal sanitize 與寬度截斷。重啟與狀態說明合併在唯一保留的 Machine 按鍵 footer 開頭：「設定改動重啟 bridge 後生效；狀態＝執行中 bridge 的觀測 | Tab/m/c 切換 … e/Enter 編輯  o 連線  x 斷線  R 重啟 bridge  q 離開」，整列依顯示寬度截斷，即使短畫面有訊息或錯誤也不因高度裁切而丟失 footer；狀態不是新設定的連線結果。footer 算一個固定列，維持 listRoom／machineRoom 的高度與翻頁保證。hub 只在啟動載入 machines，儲存不自動重連；連線／斷線入口見第三階段 B。真實 SSH／Herdr 編輯、重啟與小終端驗收待完成，尚未部署。

Card 看板檢視與編輯 lead／roles（REQ-20261126-board-card-view、ISSUE-228，2026-11-27，已實作、待實機驗收）：卡片列表按 **Enter 開唯讀檢視頁**，顯示卡片全文（frontmatter 全部欄位、描述、驗收條件、流程紀錄），依顯示寬度折行、控制字元換成 U+FFFD，`j`／`k`／方向鍵／PgUp／PgDn／Home／End 捲動，**Esc 回列表**（游標不變），`q` 離開；任何狀態的卡（done、cancelled、ready、執行中、draft）Enter 都是檢視，檢視頁沒有任何寫入路徑。**`e` 才編輯**（列表或檢視頁都可按）：沿用 `editability` 規則，不能編輯的卡顯示 `不能編輯：<原因>`；在檢視頁按 `e` 編輯完回到檢視頁（顯示最新內容、捲動位置不變）。編輯器欄位在原本的 `title`、`notify`、`project` 之後新增 `lead:`（`agent` 或 `machine:agent[:model[:effort]]`，寫入 `lead`／`leadSpec`；只寫 agent 時移除舊 `leadSpec`）與 `roles:`（`角色=machine:agent:model` 以逗號分隔，角色為 implement、diagnose、review、verify、reviewer、fixer，model 可含冒號；沿用 `parseCardRoles` 驗證），兩者留空＝移除該欄位；格式不合拒絕且不寫入。新增卡的範本同樣有這兩行。

Card 看板的 `project`（ISSUE-161，已實作，2026-11-16 實機驗收）：編輯／新增範本含 `project:` 行（`<機器>:<repo 目錄名>`，格式不合拒絕，留空＝不設）；新增預設 `local:<看板工作目錄名>`。bridge 只自動撿宣告 `project`／`projects` 且政策選用的卡，所以放行沒有 `project` 的卡仍允許（可手動 `card assign`），但看板必須提醒「bridge 不會自動撿卡」。看板只寫 `project`，不改 `projects`。

下一步建議面板（REQ-20261214-tui-prompt-suggestions，ISSUE-262，`prompt-suggestions`，2026-12-14，已實作並完成本機 Claude／Codex pane 注入、拒寫與回覆擷取實測；popup UI 畫面與滑鼠點擊待人工目視驗收）：

- **定位與開啟**：`herdr-plugin.toml` 註冊 `prompt-suggestions` entrypoint（標題 `Prompt suggestions`，預設 `placement = "popup"`）；`scripts/herdr-prompt-suggestions` 呼叫 `openPromptSuggestionsPane`，預設透過 `plugin.pane.open` 開啟置中浮動 `popup`（`width: "65%"`、`height: "45%"`、`focus: true`，且不傳 `target_pane_id`／`workspace_id` 以符合 Herdr 限制；透過 `--env` 傳入預先綁定的目標 pane／session），亦可傳 `--split`／`--placement split` 開啟右側窄欄（`pane.resize --direction right --amount 0.25`），不改 Herdr 原生側欄或 agent CLI。
- **建議來源（不呼叫模型）**：
  1. **優先擷取目標 agent 最後一則回覆的下一步建議**（`extractAgentNextSteps`）：讀取目標 pane 的 `recent_unwrapped` 畫面，先移除底部輸入欄框線與狀態列（**不讀取 Claude 輸入欄的灰字自動完成提示**），只隔離最後一次使用者 prompt 之後的回覆內容，辨識「下一步建議／Next steps」段落、內嵌「下一步建議…」句或結尾選項清單（1–3 條）；若最後一次 prompt 後只有終端錯誤或無新回覆，絕不沿用更早回合的舊建議。
  2. **卡片／PR 狀態退回（fallback）**：目標回覆無可辨識建議或尚未綁定時，退回每 3 秒重讀 `<stateDirectory>/cards` 與 `card-prs.json` 依優先序產生 1–3 條建議，並於面板標示 `來源：agent 回覆` 或 `來源：卡片／PR 狀態`。所有建議皆經 `sanitizeSuggestionText` 移除 ANSI／換行／Tab／控制／零寬／行分隔字元並壓縮為單行（上限 160 字元）；超過 30 秒未更新或讀取失敗時不沿用舊建議。
- **目標鎖定與雙 pane 切換**：啟動時依 `--env` 或當下聚焦 pane 綁定目標（`paneId`、`terminalId`、`agent`、`sessionKey`），並每 350ms 輪詢 `pane.list` 追蹤最後聚焦的既有 agent pane（優先同 workspace）；點擊面板使面板取得焦點時保留原綁定目標，切換到另一個具 `sessionKey` 的 agent pane 時更新綁定目標；若焦點移至普通 shell 或尚未取得 `sessionKey` 的 agent pane，則清空綁定以免誤寫入舊目標。
- **寫入前核對閘門與 popup 自動關閉**：點選（SGR／X10 mouse，並緩衝分段或未知 ESC／CSI／SS3 控制序列以免誤觸數字鍵）或按 `1`–`3`／Enter 觸發時，`executeSelection` 固定當下綁定目標，重查 `pane.list` 與 `pane.read --source visible --format ansi --lines 20`，依序確認單行安全字元、資料未過期、已綁定且非建議面板、目標 pane 仍存在且 `terminalId`／`agent`／`sessionKey` 未變、狀態為 `idle` 或 `done`（拒絕 `working`／`blocked`／`unknown`），且透過 `inspectAgentInputBox` 確認 Claude（`❯`）或 Codex（`›`）輸入欄內無非灰階草稿或互動確認框；送出前再重查一次 `pane.list` 縮小競態視窗。通過後只呼叫 `pane.send_text`（不送 Enter、不用 `agent.prompt`、不開新 session）並以 `pane.focus` 將焦點還給目標 pane；在 `popup` 模式下注入成功即自動關閉視窗（按 `Esc`／`q`／`Ctrl-C` 亦關閉並還原焦點），拒絕時保持開啟並顯示原因與完整 `可複製文字：`。

## 機敏內容遮蔽（2026-11-02，ISSUE-056）

`src/redact.ts` 的 `redactSecrets` 是 handoff 公開文字（`publicText`）與 handoff 摘要（`src/handoff-summary.ts` 的 `boundedHandoffSummary`）共用的遮蔽邏輯。涵蓋：私鑰區塊（含被截斷的）、`sk-`／`gh*_`／`github_pat_`／Slack／AWS access key、JWT、`Bearer`、名稱含 token／password／secret／api_key 等的 `name=value`，以及網址中的 `user:pass@` 與名稱像憑證的查詢參數。標記為 `[redacted private key]`、`[redacted token]`、`[redacted]`。順序是**先遮蔽再截斷**。這是黑名單式規則，**不保證完整**；此規則本身仍只用在 handoff 與卡片事件的偵測；一般輸出出口另由下節的 `redact-secrets.ts` 處理。待實際 handoff 驗收。

## 對外輸出憑證遮蔽（2026-12-10，ISSUE-251，重新開啟後已修正八項 review finding；待部署與實機驗收）

**分兩個 PR 合併（2026-12-10，PR 預檢上限 20 個檔案）：**PR A 含 `src/redact-secrets.ts`、Discord 出口（`format.ts`、`final-format.ts`、`discord.ts`、`main.ts` 串流預覽與精確值註冊、`machine-control-channel.ts`）、通知（`card-notify.ts`）、`card show`（`card-command.ts`）、PR／commit 送出前拒絕（`github.ts`、`card-pr-flow.ts`、`card-commit.ts`）。PR B 含卡片帳本與事件（`card-store.ts`、`card-events.ts`）、review 發現（`card-findings.ts`、`card-review.ts`）、handoff（`handoff-summary.ts`、`handoff-evidence.ts`、`main.ts` 的舊 journal 轉交）、`team-orchestration.ts`（`bounded`、Lead `instruction`）、`coding-workflow.ts`。PR A（#469）與 PR B 都合併後，上述出口全部生效。

`src/redact-secrets.ts`：`redactOutbound(text, exit)` 把已知格式換成 `[REDACTED:<類型>]`，其餘文字逐字不變，只影響輸出副本；`redactStreamPreview` 另把串流結尾未完成的 token（已知前綴、註冊精確值的前綴 ≥4 字、Discord token 前段）換成 `[REDACTED:partial-token]`；路徑或副檔名裡的 `rt.`（如 `src/rt.ts`）不當前綴；`screenSensitive(text, exit, action)` 供「偵測後省略或拒絕」的出口（新規則加 `redact.ts` 舊規則任一命中即算敏感，並記實際類型）；`redactDeep` 先逐欄位遮蔽再序列化 JSON；`registerExactSecret(name, value)` 註冊精確值（≥16 字，空值或過短不註冊，長的先換）。`redact.ts` 與其政策不變。

**規則（皆有長度下限與邊界）：**Google `ya29.`＋≥20、`1//`＋≥30（前一字元不得是字母數字或 `:/._-`，避免誤遮 URL）；OpenAI `rt.`＋≥40、`sk-`／`sk-proj-`＋≥20；Anthropic `sk-ant-`＋≥20（含 api03／oat01／ort01）；JWT（`eyJ` 開頭三段各 ≥10）；GitHub `ghp_ gho_ ghu_ ghs_ ghr_`＋≥20、`github_pat_`＋≥20；Discord bot token 三段，第一段須 base64 解出 17–20 位數字 id；邊界：token 前面可以貼著 Markdown 底線（`_…_`、`__…__`），前後底線留在標記外面，Markdown 結構不變；精確值：bridge 的 bot token（`runBridge` 於 `loadConfig` 後註冊）與 machine-control token（產生時註冊）。

**出口（檔案：函式）：**`format.ts:splitDiscordText`（Discord 的 reply／editProgress／postOutput／postDirect／postToChannel／postToOrigin／postApprovalFollowup／postAgentTransition 都經過）；`final-format.ts:splitFinalMarkdown`（postRecoveredOutput、最終回覆）；`main.ts` 串流預覽（`redactStreamPreview` 先於 `rollingPreview`）；`discord.ts` thread 名稱；`handoff-summary.ts:boundedHandoffSummary`；`team-orchestration.ts:bounded`；`coding-workflow.ts:parseCodingResult` findings 摘要；`card-review.ts`；`card-events.ts` 的 reason／內文偵測（命中即省略）；`card-store.ts:appendLog`（含 token 即拒絕）；`github.ts:createPullRequest`（標題或內文含 token 即拒絕，不呼叫 `gh`；既有檢查不變）。順序一律「先遮蔽再切分／截斷」。bridge 沒有 `gh` 留言或 review 呼叫。

**八項 review 修正的出口（2026-12-10）：**`card-commit.ts` 與 `card-pr-flow.ts` 的標題檢查改用 `screenSensitive`，命中即在 `git add`／`git commit`、`git push`（新舊 PR 分支）與 `gh` 之前拒絕，錯誤不含原值；`card-findings.ts` 的 summary 命中即整段省略、path 命中即拒絕整批（`CardStore.recordFindings` 內文因此不含 token）；`team-orchestration.ts:parseAssignmentPlan` 遮蔽 Lead 的 `instruction`（落 journal 與轉給 Worker 前；`id`／`workerPaneId` 等路由值不動，`questions[].snapshot` 與指紋、immutable 紀錄不動）；舊 journal 轉交由 `handoff-evidence.ts:handoffTaskEvidence`（逐欄位遮蔽再序列化）與 `publicText`（先遮蔽再截斷）處理；`format.ts:agentHeader` 在截短每個欄位前先遮蔽（Discord 標頭、model picker、recovery 訊息都用它），model picker 選項與 `discord.ts` 附件**顯示檔名**也先遮蔽（來源檔案路徑與附件內容不改）；`card-command.ts` 的 `card show` 在 1200／1000 字截斷前先遮蔽內文與決議；`card-notify.ts` 對 Discord 與 Agent pane 兩個目的地共用同一份已遮蔽文字（帳本歷史不改寫）。

**稽核：**遮蔽時 `console.warn("[redact] exit=<出口> types=<類型,…>")`；省略或拒絕時 `exit=<出口> action=omitted|rejected types=<實際類型,…>`（舊規則命中記 `legacy-pattern`），不含原值，錯誤訊息也不回顯原值。

**PR 各路徑的預期行為：**bridge 建立的 PR 標題與內文**不會把含 token 的內容送出**——不是「PR 看到遮蔽標記」，而是「送出前拒絕」：`card commit`（commit 訊息）、`card pr` 新 PR 與既有 PR 分支 push（卡片標題）、`createPullRequest`（標題、內文）都在副作用前拒絕；PR 內文是固定模板。agent 自己下的 `gh`／`git` 不在 bridge 控制內。沙盒驗收應確認含假 token 的標題被拒且沒有公開。其他出口（Discord、卡片 review 發現／事件、通知、handoff、journal）是遮蔽後送出或省略。

**測試：**`test/redact-secrets.test.ts`（每格式正反例、混合、程式碼區塊／Markdown、精確值、冪等、log）；`test/redact-exits.test.ts`（切分邊界、adapter payload、串流預覽、handoff／bounded／coding、PR 拒絕、卡片檔案內容）；`test/redact-repair.test.ts`（八項 finding：假 executor 驗證無副作用、finding 落盤、新舊 journal、標頭／picker／附件名／card show、通知雙目的地、逐次串流更新與底線 Markdown、稽核 log、正式精確值註冊與真正的 `streamAgent` 進度編輯）。已逐一暫時移除生產接線確認對應測試失敗並精確還原（見 ISSUE-251）。

**缺口（不宣稱涵蓋）：**只防意外輸出，擋不住 agent 主動讀取憑證後經其他管道（自己的 `gh`／`git`、網路）外送；附件檔案內容、`questions[].snapshot`、`stream-resume.json`、agent 自己的紀錄檔不遮蔽；`visible` 畫面軟換行可能切開長 token（未實測）；一般 `sk-` 可能誤遮長連字詞。未部署、未實機驗收。

### 營運卡片指令（階段 2a，已驗收 2026-11-02）

`card list [status]`、`card show <id>`、`card import [--slug <名稱>] [<本機路徑>]` 可在 Discord（沿用 `allowedUserIds`）與本機 console 使用；卡片存放於 `<stateDirectory>/cards/`，**不進 git**。見 [ADR-0002](docs/adr/0002-operational-cards-in-plugin-state.md)。

- 目錄：第一次寫入（`card import`）時以 0700 建立；已存在但群組或其他人可存取、是符號連結或不是目錄時**拒絕並提示 `chmod 700 <路徑>`**，不自動修改。`list`／`show` 不會建立目錄。
- `list`：最多 30 行，標題截為 50 字，最多列 5 個不合格檔案。`show`：摘要、人寫內文前 1200 字、最近 5 筆流程紀錄；有 `## Review 發現` 時另列一個區塊：各狀態的數量與最多 10 筆 `open` 的 finding（ISSUE-073）。id 不合法或找不到卡片時明確回報。所有輸出先經 `redactSecrets`。
- `import`：Discord 必須附上恰好一個 `.md` 檔，宣告大小 1 byte 到 512 KiB，超過不下載；Discord **不接受路徑參數**。console 接受一個本機 `.md` 路徑（拒絕符號連結、非一般檔案、超過 512 KiB、非 UTF-8）。匯入的卡片一律為 `draft`、清空 `external`、不覆蓋既有 id；沒有 id 時需 `--slug`。回覆列出調整項目並提醒人審閱後把 `status` 改成 `ready`。
- `card finding <id> <F 編號> fixed|dismissed [理由]`（ISSUE-283，2026-12-17，已修正、待實機驗收）：只有互動 console（`local-console`）或同時通過 Discord 伺服器、頻道及使用者白名單的非 bot 訊息作者可執行，Discord 路由使用者須與作者一致。自動撿卡與 Agent 的 review、fix、Team 回報沒有這個指令入口。相關工作進行中時拒絕，狀態規則見「Review 發現」。
- `list`／`show`／`import`（階段 2a）**不啟動 Agent、不改卡片狀態、不寫流程紀錄**。
- `card assign <id> [--coding]`（階段 2b 第二步，**已實作，主流程 live 驗收通過 2026-11-02**，ISSUE-058）：只有 `status: ready` 的卡片可指派；卡片必須有非空的 `## 描述`。Lead 與 Workers 的選擇與 `team ask` 完全相同（目前 thread 所屬 workspace 的 Team、active Agent 當 Lead）。交給 Agent 的 prompt 只含標題、`## 描述`、`## 驗收條件`（每段最多 3000 字，標題 200 字），先過 `redactSecrets` 再截斷，包在 `<<<CARD_DATA …>>>`／`<<<END_CARD_DATA>>>` 分隔內並聲明為資料；卡片內文中的 `CARD_DATA` 字樣會被改寫以免假冒分隔線。這**不能防止** prompt injection，人要在設成 `ready` 前審閱內容。任務啟動後：卡片 `ready → in_progress`、`tasks` 加入 task id、寫入 `assigned`（事件 id `<taskId>-assigned`）與 `started`（`<taskId>-started`）兩筆紀錄；回覆後與 `team ask` 一樣送出 Team Task 回條與結果。同一程序內同一張卡同時兩次指派，第二次被拒絕。任務啟動失敗時卡片維持 `ready`；任務已啟動但卡片更新失敗時回覆警告並要求不要重複指派（不丟錯誤）。任務結束後的狀態同步見下一條。
- 限制：卡片內容可能來自外部（例如 Mantis），顯示前遮蔽是黑名單式，不保證完整。
- **任務結果同步**（階段 2b 第三步，**已實作，live 驗收通過 2026-11-02**，ISSUE-059）：bridge 啟動時與之後每 60 秒掃描卡片目錄，對 `status: in_progress` 且有 `tasks` 的卡片，依 Team 任務 journal 的最終狀態處理：`completed` → 記 `completed` 並把卡片設為 `done`；`failed` → 只記 `failed`（原因為任務 detail，疑似機敏則整筆省略），卡片維持 `in_progress`；`cancelled` → 只記 `cancelled`（`by` 一律記為 `user`，目前無法分辨使用者取消或 bridge 取消），卡片維持 `in_progress`。事件 id 為 `<taskId>-<journal 第一次進入終止狀態的 sequence>`，事件時間為任務的 `finishedAt`，重複同步不會重複寫入；先記事件再改狀態。一張卡有多個任務時，只有**最後一個**任務完成才會變 `done`，較早結束的任務只記事件。只處理 `in_progress` 的卡片，人已經改動狀態（例如退回 `draft`）的卡片不碰。任務仍在進行中、或 journal 找不到該任務時不動卡片。同步失敗只在 bridge console 印出（內容改變時才再印），不通知 Discord。限制：輪詢，結果最多延遲約 60 秒。
- **卡片被刪除而任務還在跑**（階段 2c，**已實作，live 驗收通過 2026-11-02**，ISSUE-060）：`card assign` 成功後，bridge 把「task → 卡片 id、類型」記在 `<stateDirectory>/card-assignments.json`（0600，只是索引，不是權威資料）。同一輪輪詢中，若某個**進行中**（非 completed／failed／cancelled）的任務對應的卡片檔**確實不存在**（讀不到或內容壞掉不算），且尚未通知過，bridge 會：停止寫入那張卡（它本來就不存在，也不會被自動重建）、在任務的來源 thread 送出通知，列出三個選項——`card recreate <id>`、`team cancel <task-id>`、不處理；來源是本機 console 的任務則印在 bridge console。**不會自動取消任務、不會自動重建卡片。** 通知送成功才標記已通知（只通知一次）；送不出去下一輪再試，同一任務的失敗只印一次。任務已結束或 journal 找不到任務時不通知。
- `card recreate <id>`：只在卡片不存在、且索引裡有由該卡指派過的任務時可用。從**最新任務**的 journal prompt 取回標題、描述、驗收條件（即當初交給 Agent 的內容，已遮蔽機敏內容、可能被截斷），建立 `status: in_progress` 的卡片，`tasks` 含該卡所有任務，寫入 `assigned`／`started` 紀錄（事件 id 與原本相同），內文開頭註明這是重建的；背景、風險等其他段落**無法還原**。任務之後照常同步結果（若任務已結束，下一輪同步會補上 `completed`／`failed`／`cancelled`）。卡片已存在、沒有相關任務、任務紀錄已不存在、prompt 格式不符時拒絕。
- 限制：若人手動建立同 id 的新卡片，沒有 `tasks` 的卡片不會被同步改動；索引檔損毀時不會當成空的：只有用到索引的動作失敗並說明原因（卡片刪除偵測停用、`card recreate` 與記錄索引失敗），任務結果同步與其他 `card` 指令不受影響，需人工處理該檔案；偵測依賴輪詢，最多延遲約 60 秒；`card assign` 在記錄索引失敗時會警告「卡片若被刪除，bridge 不會主動通知」。
- **隔離 worktree**（階段 3b，**已實作，主流程 live 驗收通過 2026-11-03**，ISSUE-062）：`card assign <id> --worktree [--coding]` 在目前 thread 的 active Agent 所在的 git repo 建立 Herdr 原生 worktree，再指派。流程：驗證（卡片須 `ready` 且有 `## 描述`；Agent 要有工作目錄且在 git repo 內；Herdr 版本 ≥ 0.9.1）→ 建立 worktree（分支 `card/<卡片 id>`、基準＝repo 目前 HEAD、**不**先 `git fetch`；路徑由 Herdr 決定，`/` 換成 `-` 並轉小寫）→ **先寫進索引** `<stateDirectory>/card-worktrees.json`（0600）→ 授權 → 在新 workspace 的 root pane 用 `agent.start` 啟動**與目前 Agent 同種**的 Agent（名稱 `card-<小寫卡片 id>`；Herdr 只接受 1–32 字元，超過時截成 27 字元（去掉結尾的 `-`／`_`）加 `-` 加 4 碼雜湊（取自完整卡片 id），同一個 id 永遠得到同一個名稱、前綴相同的長 id 不會撞名，ISSUE-072 已驗收 2026-11-04；新 pane 的 shell 還沒就緒時 Herdr 會回 `agent_pane_busy`，**只對這個錯誤碼**每 0.5 秒重試、最多約 15 秒，其他錯誤立刻失敗；啟動後輪詢最多 30 秒等它被偵測到）→ 把這個 thread 的路由切到新 workspace 的 Agent → 在卡片記 `## 異動專案` 與 `worktree_created` 事件 → 照常啟動任務（Lead 是新 workspace 的 Agent）。沒帶 `--worktree` 的 `card assign` 與 `team ask` 行為不變；`--worktree` 可與 `--coding` 並用。
  - **Agent 不是 idle 時不啟動任務**：實測 Claude Code 在新資料夾會先顯示「信任這個資料夾」提示（Agent 狀態 `blocked`）。bridge **不會替你確認信任**；回覆說明 worktree 路徑與 pane，卡片維持 `ready`，路由已切過去，你到該 pane 處理後再下 `card assign <id>`（不帶 `--worktree`）。
  - 失敗處理：驗證或建立失敗 → 卡片不動；worktree 已建立但 Agent 沒起來 → worktree 保留在索引、錯誤訊息含路徑與 `card cleanup`；任務沒啟動 → 卡片 `ready`、`## 異動專案` 已記錄，可直接 `card assign <id>` 重試。
  - **授權**：`allowedWorkspaceIds` 有設限時，只放行 bridge 自己建立並記錄的 worktree workspace，前提是來源 workspace 本來就被授權；bridge 重啟會依索引重新納入；清理時撤銷。沒設限就不動。
  - 一張卡同時只能有一個作用中的 worktree。
- `card cleanup <id>`：移除該卡的 worktree。**卡片最新一個任務還沒結束（`planning`／`running`／`synthesizing`／`cancelling` 等）時拒絕**並說明（ISSUE-070，已驗收；`planning` 以外的非終態僅有單元測試）：移除 worktree 會連 Agent 的 pane 一起拿掉；`completed`／`failed`／`cancelled`，以及在等人處理的 `blocked`，都可以清理；沒有指派過任務的卡片不受影響；PR merge 後的自動清理不經過這個檢查。**永不強制**（強制會永久丟失未提交修改）：有未提交修改就保留、回覆說明並寫 `cleanup_pending`；成功寫 `cleanup_done`、撤銷授權。**分支一律保留**（Herdr 從不刪分支），**來源 repo 的 workspace 不會被關閉**（ISSUE-129 有持久化紀錄且核對標籤的 autopick Lead 除外；它可能是你自己開的；關閉需要 `close_group` 會連帶關掉其他 worktree workspace）。不會自動清理，也不會自動把路由切回原 workspace（回覆提醒用 `wk use`）。
  - **現場不完整時的收尾（ISSUE-237，2026-12-07，已部署；「目錄已不存在」、`--stale`、workspace 已關閉時的 git 移除與 dirty 保留各 1 個實機樣本通過，workspace id 重用保護與空 shell 自動關閉尚待實機驗收；merge 後自動清理同一套規則）：**
    - 只有確認索引的 workspace id **目前**對應的檢出就是索引記的路徑（`worktree.list` 的 `open_workspace_id`，或 `workspace.list` 的 `worktree.checkout_path`／`cwd`，比對前解開 realpath，任何一個指到別的路徑即不符）才呼叫 `worktree.remove`。Herdr 會重用 workspace id。
    - 目錄還在時，不論走哪條移除路徑，都先以 `git status --porcelain --untracked-files=all`（不受 `status.showUntrackedFiles` 設定影響）判斷：有未提交或未追蹤檔案就保留，回 `dirty_worktree`（訊息與卡片紀錄不變），不呼叫任何移除、不改索引、不撤銷授權與 trust；檢查本身失敗就回報錯誤、不移除。Herdr 回 `dirty_worktree_requires_force` 也照樣保留。
    - 目錄還在，但 workspace 不存在、對應別的路徑或無法確認：不呼叫 `worktree.remove`，乾淨時改執行 `git -C <repo> worktree remove <path>`（固定 `status.showUntrackedFiles=all`、不加 `--force`、以參數陣列執行不經 shell）。locked、repo 不存在等其他錯誤照樣回報，索引不變。被忽略（ignored）的檔案會隨 worktree 移除，同 git 預設。
    - 目錄確定不存在（只認 ENOENT／ENOTDIR，權限等其他錯誤回報失敗）：不呼叫任何移除；git 仍登記時執行 `git worktree prune`（它會清掉該 repo 所有路徑已不存在的登記），之後仍登記（例如 locked）就回報失敗、索引不變。成功則標 `removedAt`、記 `cleanup_done`，回覆註明「目錄已不存在，只更新紀錄」。workspace 仍開著且確認屬於這個路徑時，只有每個 pane 都沒有 Agent、前景只有 shell 本身才關閉；否則保留並列出 pane。pane 檢查完、呼叫 `workspace.close` 之前再核對一次 id 仍屬於這個路徑；已指到別的路徑、查詢失敗或 workspace 已消失就不關，回覆不宣稱已關閉。
    - 成功收尾一律撤銷這個路徑的 workspace trust，並照 ISSUE-221 處理 repo 主 workspace；只有 workspace 確認屬於本路徑或已不存在時才撤銷 workspace 授權（id 被重用或無法確認時不動）。
  - **`card cleanup --stale [--confirm]`（ISSUE-237）：**不帶 `--confirm` 只列出「沒有 `removedAt` 且目錄確定不存在」的索引項目（卡片 id、路徑），不寫入；`--confirm` 只把**同一個 thread（console 另計）上次列出**、且目錄仍確定不存在的項目標上 `removedAt`。清單只存在記憶體，bridge 重啟後要重新列出。只改索引：不呼叫 git／Herdr、不刪檔、不改卡片檔、不撤銷授權或 trust。這是跨 thread 的整份索引操作，授權沿用其他 `card` 指令（能下 `card` 指令的人即可使用，沒有另外的限制）。
  - 限制：只處理本機；用 `workspace close` 關掉 worktree workspace 不會刪檢出（之後 `card cleanup` 走上述 git 路徑）；該檢出若被另一個 workspace 開著，git 路徑不會偵測它的 Agent；Herdr 沒有條件式的關閉或移除，身分核對與 `workspace.close`／`worktree.remove` 之間（以及 dirty 檢查與移除之間）仍有極小的時間差，無法完全消除；索引檔損毀時只有用到索引的動作失敗並說明原因。
- **卡片上的 worktree 狀況與自由文字決議**（階段 3b 後續 E12，使用者 2026-11-03 選「選項 1」，**已實作，主要路徑 live 驗收通過 2026-11-03**；「作用中」與「保留」兩個狀態的 Discord 顯示未取得證據）：
  - **worktree 狀況（bridge 產生的結構化事實）：** `## 異動專案` 小節新增一行 `- worktree 狀態：<文字>`，緊接在 `- worktree：` 之後；值只有三種——`作用中`（`card assign --worktree` 成功後）、`已清理（分支保留）`（`card cleanup` 移除後）、`保留（有未提交修改）`（`card cleanup` 因髒檢出保留）。`card cleanup` 會就地更新那一行（不重複、不清掉其他欄位）。`card show` 在卡片摘要中**單獨列出**這一行，內文很長被截斷時也看得到。
  - **`## 決議`（人或 Agent 自己寫的自由文字）：** 慣例的段落名稱；內容完全由人或 Agent 撰寫，**bridge 不會改寫它**（自動化測試涵蓋 `setStatus`／`recordTask`／`recordProject`／`recordEvent` 之後該段逐字不變）。建議格式：`- <日期> <誰>：<決議>`，需要時加縮排的理由。`card show` 會在 `── 決議 ──` 下**單獨顯示**（最多 1000 字，超過截斷並提示開卡片檔），顯示前經 `redactSecrets`；它**不會**出現在重複的「內容」區塊，也**不會**被交給 Agent 當作指派內容（指派只含標題、`## 描述`、`## 驗收條件`）。
  - **這不是放寬 ADR-0002 決定 11：** 決定 11 限制的是 bridge **自動**寫進 `## 流程紀錄` 的說明（預設只寫結構化事實）；人寫的段落（含 `## 決議`）本來就是自由文字。bridge 不會自動把 Agent 的輸出摘要寫進 `## 決議`；若之後要自動摘要，需另行決定並走機敏檢查（追蹤清單 E12 的選項 2，尚未做）。
  - 限制：`## 決議` 沒有機敏檢查保護（寫的人要小心，且若匯出到 Mantis／Notion 會一併帶出）；`card show` 只是顯示時遮蔽。

### 專案政策（追蹤清單 F1，階段 4 第一步，**已實作，live 驗收通過 2026-11-03**，ISSUE-063）

每個專案的自動化等級（使用者 2026-11-03 決定）。**目前只有載入與唯讀查詢，沒有任何動作依政策行為**（還沒有 push／PR／merge 功能）。

- **位置：只放在 plugin 設定目錄**（`<config dir>/policy.yml`，`<config dir>` 由 `HERDR_PLUGIN_CONFIG_DIR` 決定；**以 Herdr plugin 執行時是 `~/.config/herdr/plugins/config/herdr-discord-bridge/`，也就是 `config.json` 所在的目錄**；只有環境變數沒設時才退回 `~/.config/herdr-discord-bridge/`。`card policy` 會印出實際讀取的完整路徑），**不放在專案 repo**（取代先前「政策檔放專案 repo 的 `.herdr/policy.yml`」的預定做法）：Agent 在 worktree 或 PR 裡改 repo 的檔案不會影響 bridge 的權限。bridge **只讀、永不寫**這個檔案。
- **格式：受限 YAML 子集，自己解析**（無相依套件）：
  ```yaml
  version: 1 # 必填，目前只有 1
  default: L0 # 選填，預設 L0
  projects: # 選填
    local:Herdr_Discord_Bridge: L1
    agy-machine:other.repo: L0
  ```
  選填頂層 `auto_resume: true|false`（只認這兩個字面值；省略＝開啟；`false` 關閉重啟後自動接續，見「重啟中斷的卡片任務」第 3 點）。其餘只認 `version`、`default`、`projects`、`autopick`、`autopick_lead`，專案縮排固定 2 個空白，專案名稱是 `<機器 id>:<repo 目錄名>`（同卡片 `projects` 的格式），等級只能是 `L0`／`L1`／`L2`（大小寫敏感）。允許整行 `#` 註解與空行；**不支援**行尾註解、清單、錨點、tab、重複的 key 或專案。每行最多 200 字、最多 200 個專案、檔案最多 16 KiB。
- **等級：** L0 只在 worktree／分支工作、不 push；L1 push 分支並開 PR、由人 merge；L2 review、測試與 CI 都過後自動 merge（授權止於 merge，不含部署、重啟與驗收）。
- **安全預設：** 檔案不存在（不是錯誤）、不合法、或不安全（符號連結、非一般檔案、超過 16 KiB、非 UTF-8、群組或其他人可寫）時，**所有專案都是 L0**，並在 console／`card policy` 說明原因。沒列出的專案用 `default`。
- **`card policy [<機器 id>:<專案目錄>]`**（Discord 與 console）：列出檔案狀態、預設等級與各專案等級；帶專案名稱時顯示該專案的有效等級（沒列出就標示用預設）。bridge 啟動時也會檢查一次並在 console 印出載入結果或問題。
- **限制（誠實說明）：** 同一個 OS 使用者的任何程序（包含 Agent）都能改這個檔案；這裡只拒絕「別人可寫」的檔案，**不能防止同一使用者的 Agent 改檔案**。要真正防止，需要之後的防護（追蹤清單 G）或把檔案放在 Agent 無法寫入的位置。政策檔改動後需重啟 bridge 才會在啟動檢查中反映；`card policy` 每次都重新讀檔。
- **已決定、未實作（追蹤清單 F3）：** push 與開 PR 第一版不做（使用者 2026-11-03：先只做政策檔載入）。之後開 PR 時，標題用卡片標題，內文只放卡片 id 與 bridge 產生的結構化事實（分支、基準、task id 等），**不貼卡片的描述與驗收條件**（卡片不進 git、可能含 Mantis 內容；repo 是公開的）。

### 重啟中斷的卡片任務（REQ-20261216，ISSUE-271，2026-12-16；第 1、2 點已部署並於 Herdr console 實機驗收，Discord 未實測）

**1. 通知。**啟動時先還原 worktree workspace 授權再 `reconcile()`（回傳這次標成中斷的 task）。白名單非空且索引有作用中 worktree 時，依 Herdr 的 workspace 清單核對索引。只有 workspace id 與正規化後的絕對 checkout 路徑皆相符，且來源 workspace 已獲授權，才恢復授權。路徑優先採 `worktree.checkout_path`，其次用 `workspacePath()`，正規化涵蓋尾端斜線、父目錄片段及符號連結。缺少絕對路徑即視為不相符。清單取得失敗或授權 helper 收到非陣列時，略過所有授權還原並記錄一行原因（ISSUE-285，已修正、待驗收）。被卡片 `tasks` 引用的 task 在該卡流程紀錄記一筆 `task_interrupted`（task id、recovery；事件 id 由 task id 決定，重複 reconcile 只記一筆）；沒被引用的 task 不記錄。通知（非進度類、不過期）固定為 `[bridge 通知] <卡片 id> · task_interrupted · 任務因 bridge 重啟中斷；用 \`card resume <id>\` 接續`，不含畫面或卡片內容。

**2. `card resume <id>`（Discord 與 console；任一已授權 workspace）。**以下拒絕條件都在任何副作用之前檢查，拒絕時零變更（不取消、不改卡片、不派 task，workspace 身分查詢為唯讀）：卡片非 `in_progress`、`mode: readonly`、沒有 task、最後 task 找不到或非 coding task；最後 task 狀態不是 `blocked`＋`recovery`、`cancelling`＋`recovery`、`cancelled`；沒有作用中 worktree 或目錄不存在；白名單非空時，指定的呼叫端未授權，或索引中的 worktree workspace 與來源 workspace 皆未授權；prompt 或角色驗證失敗。

取消舊 task 前，先讀 Herdr workspace 清單，以與啟動還原相同的 id 與 checkout 路徑規則核對。清單查詢失敗或接續流程收到非陣列時停止接續。白名單非空時，核對相符須授權 worktree workspace id，核對不相符則須授權來源 workspace id。被重用的 id 即使仍在白名單內，也不能當成原 worktree 授權使用。若路徑不同、路徑缺失或找不到該 id，則視為原 workspace 已關閉（ISSUE-284／ISSUE-285，已修正、待驗收）。

通過後：(1) 最後 task 非 `cancelled` 就沿用 `cancel`；沒到 `cancelled`（停在 `cancelling`）就停住，不派新任務、不改卡片。(2) 核對相符的 worktree workspace 有任何 `working`／`blocked` Agent（舊 Lead、Worker、reviewer）就拒絕並列出 pane，同一 worktree 不會兩個 Agent 同寫。(3) workspace 核對相符時，原 Lead pane 還在、同種類且 `idle`／`done` 就沿用，否則用 `tab.create` 開新 pane。原 workspace 視為已關閉時，略過舊 id 的 busy 與 Lead 沿用檢查，以現有 checkout 執行 `workspace.create`，更新索引與授權後啟動 Lead。遠端 Lead 不支援，agy 預先信任，沒就緒就不派任務。不建新 git worktree、不動未提交檔案。(4) 派新 coding task，prompt 同 `card assign` 並附 `RESUME_CONTINUATION_NOTE`（先看工作樹已有的修改，已正確的不重做）。(5) 記錄 `tasks` 與 `resumed`／`assigned`／`started`；卡片維持 `in_progress`。完成後背景依政策等級（與 autopick 共用 `continueAfterCodingTask`）：`card commit`（L0 止）→ `card pr`（L1 止）→ `card loop --merge`（L2）；失敗或需要人就停下並通知。

**3. 自動接續（`REQ-20261216-restart-auto-resume-auto`，ISSUE-271 第 3 點；2026-12-16 已在原始碼與單元測試實作，**尚未實機驗收、尚未部署**）。**autopick 撿起後被重啟中斷的卡，bridge 重啟後自動執行一次與 `card resume` 相同的接續（沿用 `resumeCardFlow` 與 `continueAfterCodingTask`），**預設開啟**；`policy.yml` 加 `auto_resume: false` 關閉（關閉時退回只通知，`card policy` 會顯示狀態）。條件（全部成立才自動）：卡片 `in_progress`、非 readonly；最後 task 是 coding task、`blocked` 且有 `recovery`；有作用中 worktree 且目錄存在；專案在政策 `autopick:` 裡；流程紀錄顯示該 task 是 autopick 撿起後啟動的（往前找到 `autopick_picked`，先遇到 `started`／`resumed` 就不是）；流程紀錄的 `auto_resumed` 少於上限 1 次。**上限依卡片流程紀錄的 `auto_resumed` 計算，重啟後仍有效**，超過就只通知；先寫 `auto_resumed` 再接續，寫入失敗就不接續（避免無上限重試）。非 autopick 專案、手動指派的卡（含手動 `card resume` 之後的 task）只通知不自動接續。自動接續與 autopick 共用同一個單卡佇列（每分鐘掃描時先找可接續的卡，沒有才撿 `ready` 的卡），一次只做一張；同一個程序內每張卡只嘗試一次；與手動 `card resume` 共用進行中鎖，不會同時接續同一張卡。接續後的 commit／PR／loop 由同一個佇列執行，失敗或需要人就停下並通知。

**接續前等待遠端 machine（ISSUE-290，待實機驗收）。**自動接續與手動 `card resume` 遇指定角色的 machine 斷線時，符合自動接續條件的卡進入同一個等待佇列。手動指令保留原錯誤並附「machine 連回來後會自動接續」。預檢擋下的等待不寫 `auto_resumed`。若已寫入嘗試紀錄後才斷線，該筆仍計入上限。連回後重新檢查卡片、task、worktree 與政策資格，沿用 `auto_resume` 的每卡上限接續一次。等待與通知沿用自動撿卡的 30 分鐘上限，逾時後需要人工處理。

**限制：**2026-12-16 以 main `0703cd1` 部署並在 Herdr console 實機驗收（見 `docs/known-issues.md` ISSUE-271）；Discord 下指令、另開 Lead pane、重開 workspace、L1／L2 後續未實測。重啟前中斷的舊 task 不補記或補通知。第 3 點自動接續 2026-12-16 以 main `290c25f` 部署並實機驗收（L0 沙盒專案、沿用原 Lead 的路徑；見 `docs/known-issues.md` ISSUE-271）；L1／L2 後續、另開 Lead pane、`auto_resume: false` 與每卡 1 次上限未實機驗證。額度換人（`REQ-20261111-quota-handoff`）、失敗重試、非卡片 task、prompt replay 不在範圍。

### 開 PR 與 CI 回報（追蹤清單 F3，L1，**已實作，主要路徑 live 驗收通過 2026-11-03**，ISSUE-064；失敗路徑與 Discord 通知原文未取得證據）

**自動 Agent 顯示命名（ISSUE-119，2026-11-07，已修正、待驗收）：**autopick 的 Lead workspace label 使用 `autopick-<實際 Lead 種類>-<卡片 id>`，保留 `autopick-` 前綴，以 `slice(0, 60)` 限長，超長截斷卡片 id 尾端、保留種類。reviewer、profile Worker 與 `agent start` 的新 pane 透過 `pane.rename` 設定 `<種類>·reviewer`、`<種類>·worker`、`<種類>·agent`，Worker／agent start 有 model 時附加 `·<model>`；agent start 使用解析後的 agent 種類。組字共用 `src/cli-adapter.ts` 的 `agentDisplayName` 與既有 CLI 種類辨識，Agent 啟動用的唯一名稱不變。pane 命名失敗只記錄警告、不重試，不影響啟動或清理；pane 名稱供顯示，pane 關閉仍核對 id／terminal id；autopick workspace 的 label 另作 ISSUE-129 關閉前守門，card cleanup 會關閉已結束卡片記錄且現況標籤相符的 Lead workspace；既有 console label 查找不變。尚未在實機 Herdr 側欄驗證、未部署／重啟。

**自動撿卡（H2，ISSUE-096，2026-11-05；政策解析、執行器與接線都已實作，待實機驗收）：**政策檔（`<config dir>/policy.yml`）明確選用才會有專案被自動撿卡：`autopick_lead: claude|codex|agy|pi`（有序候選清單，預設 claude；agy、pi 要先通過開放條件，見「四種 Lead」）與 `autopick:` 區塊（`<專案>: <repo 絕對路徑>`，不可有 `..` 或控制字元，最多 20 個）；autopick 的專案必須也明確列在 `projects`（不能靠 `default`）。選用專案裡 `status: ready` 的卡片（`projects` 或舊的 `project` 欄位宣告該專案）由 bridge 自己開始，先建立的先做，**一次只做一張**，這個 bridge 程序已經試過的卡不重試。bridge 自己開 Lead（在 repo 路徑開 workspace），依序：`card assign --worktree --coding` → 等 task 完成 → 等卡片同步成 done → `card commit`；**自動做到哪一步由專案等級決定**：L0 到 commit（不 push）、L1 再 `card pr`（由人 review 與 merge）、L2 再 `card loop --agent <與 Lead 不同種類> --merge`（仍受 `card merge` 的全部守門：獨立 review 通過、CI 全綠、PR 乾淨、不動敏感路徑）。任何一步失敗或需要人（task 沒完成、review 沒過、CI 紅）就停下、保留現場供檢查，不重試、不繞過；卡片結束後的 Lead 收尾依 ISSUE-129，worktree 仍依 cleanup 守門；政策檔缺少、不合法或不安全時不撿任何卡。**接線：**bridge 每分鐘掃描一次（先掃終態卡的 Lead 收尾，即使政策沒有 `autopick:` 也會執行；之後才依政策決定是否撿卡）；Lead 開在 `autopick:` 指定的 repo 路徑的新 workspace（`workspace.create`＋`agent.start`，狀態不是 idle／done 就失敗並關掉剛開的 workspace）；所有 `card …` 指令都以另一個本機 console 使用者 id（`autopick`）經 `handleCommand` 執行，所以守門全部沿用且不動到使用者自己的 console 路由與 console Agent；等 task 結束時 `blocked` 不等（需要人回答）、預設最多 45 分鐘；等卡片變 `done` 預設最多 150 秒（卡片檔每 60 秒才同步，ISSUE-095）；`card loop` 的回覆以「loop 結束：…已 merge」判定有沒有真的 merge。停下或失敗時除了 console 輸出，卡片流程紀錄寫一筆 `failed`（code `autopick_stopped`／`autopick_failed`，短原因）。 `autopick_stopped` 停在 loop 時擷取輸出的最後 `原因：` 區塊，若其含 inconclusive 再附最後一筆詳細原因，沒有原因標記時依序取最後的 loop 停止區塊、最後一筆 inconclusive 原因，再退回輸出尾端；含 `loop：` 前綴最多 200 字。`allowedWorkspaceIds` 非空時第一版不支援自動撿卡（新開的 workspace 不在名單內）。`card policy` 會列出自動撿卡的專案、repo 路徑、Lead 種類與等級。bridge 重啟時進行中的卡：autopick 撿起且被中斷的卡預設自動接續一次（`policy.yml` 的 `auto_resume: false` 可關閉；已實作，2026-12-16 L0 沙盒實機驗收），其餘留在 in_progress、需要人處理（見「重啟中斷的卡片任務」）。

**撿卡前等待遠端 machine（ISSUE-290，2026-12-18 實機驗收一樣本：開始前手動斷線、連回後自動撿卡；逾時未實機驗收）。**指定 Lead 或角色在開始前因 `isDisconnected`（含手動斷線）被拒時，以 `machineBlocked` 暫存卡片、machine 與第一次被擋的時間，等待期間不記入 `attempted`、不佔單卡執行位置，其他 ready 卡照常撿。第一次等待寫一筆 `machine_waiting` 進度通知。連回後在空閒的下一次掃描照常撿卡，保留指定 machine 與 Agent。先檢查重連，再檢查 `MACHINE_WAIT_TIMEOUT_MS`（30 分鐘）。期限用完且仍斷線就寫 `failed`（`machine_wait_expired`，含 machine 與等待時間）並通知，在同一個 bridge 程序停止自動重試。

`card merge` 讀 PR 狀態時，GitHub 回 `UNKNOWN`（剛 push 或剛開 PR，還在計算能不能合併）會每 3 秒重讀、最多讀 10 次再判定，不把這個暫時狀態當成拒絕理由（ISSUE-100）。

卡片 PR 預檢（ISSUE-187，已修正、待驗收）：卡片 worktree 的 coding writer 每次交付（含任務內 fix）後，bridge 在後續指派前實測。既有開啟的 PR 用其 base，新 PR 用 `origin` 的預設分支。對本機交付 HEAD 與 base 的 merge-base，以隔離索引重現交付內容，包含 HEAD 已提交的內容與實際會暫存的未提交路徑。以來源 repo 的 Git add 語意暫存，索引與新 Git 物件寫入暫存區。再以獨立 Git 環境量測交付 tree，排除本機 patch 設定並保留交付的 `.gitattributes`。先驗證、去重並計數（rename 計新舊路徑），超過 20 檔就不讀 PR patch。否則以 Node UTF-8 替代字元解碼，按 JS 字串長度檢查 80,000 字元，門檻與 `card review` 共用。超限終止任務，依卡片 `notify` 通知上限名稱、實測值、門檻及超過量，保留原索引、HEAD、worktree 與成果，autopick 不執行 verify、後續 commit 或開 PR。量測失敗時記錄原因，依卡片 `notify` 送出「無法預檢」及安全摘要，即使 autopick 成功也會送出，後續依既有閘門繼續。Lead 規劃可建議拆小，並明示要保留測試、邊界檢查與錯誤處理。 找不到作用中的卡片 worktree 也算量測失敗，記為帶 `missing_worktree` 代碼的「無法預檢」（不再默默略過）；本機缺少 PR base commit 時（ISSUE-240，已修正、待驗收），先在橋接本機的來源 repo（卡片 worktree 的 `repoPath`）唯讀 fetch 一次該 base 分支再重檢：`git fetch --no-tags --refmap= --no-prune --no-write-fetch-head --no-recurse-submodules --no-auto-maintenance --no-write-commit-graph origin refs/heads/<base>:refs/remotes/origin/<base>`，不用 `--force` 或 `+`，不改工作樹與本機分支，base 名稱沿用 `BASE_BRANCH` 驗證並拒絕 `..`；空的 `--refmap=` 忽略 origin 的額外抓取映射，只更新指定的遠端追蹤分支並取回物件；保留 `FETCH_HEAD`，停用 prune、子模組抓取、自動維護及 commit-graph 寫入。本機已有 base 就不 fetch。量測中的 Git 指令與這次 fetch 共用 20 秒預算（取得 base 的 `gh` 查詢不計入；超出即停止等待）。fetch 失敗、逾時或之後仍缺少時帶 `missing_base`（訊息註明已嘗試 fetch），流程照常繼續；通知的原因依記錄的代碼分類，不比對警告文字。預檢套用在有寫入權限（`access: write`）的指派（coding v1 只有 implement 能寫入，含任務內 fix）。**預檢以隔離索引與 merge-base 模擬 PR，與 PR 服務實際的 diff 輸出尚未對照，待實機比對；在那之前不得視為與 `card review` 完全等價。**

`card commit <id>`（Discord 與 console，ISSUE-092，2026-11-05，已實作、待驗收；**bridge 第一次自己 commit**）：`--coding` 任務走到 ready-to-integrate 後，驗證過的版本只是 worktree 裡的未提交修改，而 Worker 與 bridge 都不 commit，`card pr` 卻要求分支上有 commit 且 worktree 乾淨；這個指令替卡片的分支做一次 commit，**不 push、不 merge**。全部成立才 commit：最新 task 已完成且階段是 ready-to-integrate；task 的工作目錄就是這張卡的 worktree；目前分支是卡片的分支；worktree 的版本指紋與通過驗證的指紋完全相同（驗證之後被改動就拒絕）；版本是全部未提交，或 HEAD 已提交的差異恰好等於本次驗證交付且工作樹乾淨；混合版本與額外變更仍拒絕。暫存區原本是空的。只 stage 已驗證版本裡的檔案。已驗證版本指整個 worktree：除了 task 開始後的變更，task 開始時就已存在、到 commit 時仍未提交的修改（含未追蹤檔，例如同一張卡前一個 task 留下的）也一併 stage，並在回覆裡另外列出；改回與 HEAD 相同的路徑不 stage（ISSUE-257，2026-12-15，取代原本「基準時已存在的未追蹤檔不帶進去」；2026-12-15 以沙盒卡兩個 task 接續後實機驗收）。暫存結果與預期不一致就還原暫存區並取消；commit 訊息用卡片標題（疑似機敏就拒絕）、卡片 id、task id 與指紋前 12 碼，作者是該 repo 的 git 設定；成功後卡片記一筆 `committed`。之後照原本的 `card pr <id>`。

`card attach-pr <id> <PR 編號或完整 PR 網址>`（ISSUE-123，2026-11-07，已實作、待驗收，尚未實機驗證；Discord 與 console，沿用 `card` 的授權）：把任務失敗後由人或 Agent 接手開的既有 PR 登記回卡片（補洞，**不是讓任意 PR 登記**）。任何一項不成立就拒絕、列出所有原因、什麼都不寫：(1) 卡片 `in_progress` 或 `done`、沒有任務或 review／fix／loop／merge 在跑；(2) 專案政策至少 L1、github.com（同 `card pr`，不放寬；卡片需有 worktree 紀錄）；(3) PR 開著、來源是卡片專案 origin（非 fork）、head 分支 `card/<卡片 id>`、base 是預設分支；(4) 同卡已登記同一 PR 編號則冪等、不重複寫事件，已登記別的開著的 PR 或該 PR 屬別張卡則拒絕；(5) 只讀 GitHub，不 push、不 merge、不強制、不改 PR。寫入只有 `card-prs.json`（同 `card pr` 的同一份）一筆登記、`## 異動專案` 的 PR 與 head、`pr_opened`（id `pr-<編號>-opened`）；**不改卡片狀態**。**`card merge` 的條件 (2) 因此改為：**卡片 `done`，或 `in_progress` 且 PR 已登記（`draft`／`ready`／`cancelled` 仍拒絕）；其餘守門完全不變。`card loop` 的 push 對這類卡片可 push 到已登記開著的 PR。有 `notify` 的卡依 ISSUE-120 通知。

`card pr <id>`（Discord 與 console）：把卡片的分支 push 並開 PR。**這是 bridge 第一次對外 push。** 使用者 2026-11-03 的決定：卡片要 `done`、第一版包含 CI 輪詢與回報、第一次 live 驗收用 Herdr_Discord_Bridge 本身的無害文件卡、身分用現有的 `gh`／ssh 登入（F2；L2 也用現有登入，使用者 2026-11-03 選 A，尚未實作）、PR 標題用卡片標題且內文只放卡片 id 與結構化事實。

`card pr` 在讀取卡片並檢查前提之前，先用與每分鐘掃描相同的 task 來源及 `syncCards` 邏輯，只同步指定的這張卡片一次（ISSUE-095，2026-11-06，已實作、待實機驗收）。task 已完成而卡片檔仍是 `in_progress` 時，這次同步可把它更新為 `done`。同步丟出例外或回報問題時仍照原流程讀卡片，由原有的狀態守門拒絕；不新增錯誤型態。定時掃描間隔與 `card loop` 的 push 路徑不變，自動撿卡的 `waitCardDone` 仍保留。

- **前提（任何一項不符就拒絕，什麼都不 push、不開）：**
  1. 卡片 `status: done`（失敗或取消的任務卡片仍是 `in_progress`，不能開 PR）。
  2. 卡片有 worktree 紀錄（`card assign --worktree` 建立；worktree 已被 `card cleanup` 清掉也可以，改用 repo 的分支），且 `## 異動專案` 記有 `base`。
  3. **專案政策是 L1 以上**（專案名稱 `local:<repo 目錄名>`；政策檔不存在、不合法或不安全時一律 L0，會拒絕並提示 `card policy <專案>`）。
  4. repo 的 `origin` 是 github.com（`git@github.com:…`、`ssh://git@github.com/…`、`https://github.com/…`；其他主機一律拒絕）。
  5. worktree（若還在）沒有未提交修改，且分支比基準多至少一個 commit。
  6. 卡片標題不含疑似機敏資料（會放進 PR 標題）。
  7. 分支先前沒有已 merge 或已關閉的 PR（bridge 不會自動再開第二個，請換新分支或手動處理）。
- **bridge 對 GitHub 只做這些：** `git push origin refs/heads/card/<id>:refs/heads/card/<id>`（**只有 `card/` 分支、明確 refspec、不帶任何旗標，永不 `--force`**，不 push `main`、不 push 標籤）、`gh pr list`／`create`／`checks`／`view`、`gh repo view`（取得預設分支）。不 merge、不改設定或 workflow。外部程式一律以參數陣列執行（不經 shell），錯誤訊息先遮蔽機敏資料再截斷。
- **PR 內容：** 標題＝卡片標題；內文只有卡片 id（並註明卡片不進 git、內容不隨 PR 公開）、分支、基準與 head 的前 12 位、**最新一個** task id（ISSUE-068，已修正、待驗收：先前失敗或卡住的嘗試留在卡片的流程紀錄，不公開到 PR）、政策等級；**不貼描述與驗收條件**。目標分支是 repo 的預設分支。
- **已有開著的 PR：** 只 push 新的 commit（不重複開），回覆說明；bridge 沒追蹤過的開著的 PR 會被納入追蹤。push 被拒（例如遠端分支有不同的歷史）就失敗並說明，**不會強制**。push 成功但開 PR 失敗時，回覆說明「已 push」，可重下 `card pr <id>`（不會重複）。
- **記錄：** 成功後卡片 `## 異動專案` 記 `PR` 網址與 `head`，流程紀錄寫 `pr_opened`（事件 id `pr-<number>-opened`）；索引 `<stateDirectory>/card-prs.json`（0600）記下 PR 與當初的來源 thread。
- **CI 與狀態輪詢：** bridge 每分鐘檢查索引中仍開著的 PR（`gh pr view`／`gh pr checks`）：
  - CI 全部完成（通過、失敗、取消、略過）→ 卡片寫 `ci_result`（事件 id `ci-<number>-<head 前 12 位>`）並在原 thread 通知（本機 console 的任務印在 console）；**每個 head sha 只回報一次**，push 新的 commit 後會對新的 head 再回報；還在進行中或沒有任何 check 就繼續等。
  - PR 被**關閉**（沒有 merge）→ 通知一次並停止輪詢，**不會**自動清理。
  - PR 被 **merge** → 見下一條（E11）。
  - 讀 GitHub 失敗只在 console 印出（內容改變時才再印），PR 維持追蹤中。通知送不出去時索引仍已更新、不會重送，訊息會印在 console。
- **限制（誠實說明）：** 用的是使用者現有的 `gh`／ssh 登入，PR 會顯示是使用者開的；同一環境的 Agent 也能用同一份憑證。只支援本機、只支援 github.com；`card pr` 不會替 Agent commit（沒有 commit 就拒絕）；輪詢最多延遲約 60 秒；`gh` 需要已登入且有該 repo 的 Contents 與 Pull requests 讀寫權限。
- **PR merge 後自動清理**（追蹤清單 E11，使用者 2026-11-03：「卡片 merge 了就應該清理」，**已實作，主要路徑 live 驗收通過 2026-11-03**，ISSUE-065；髒檢出保留、squash／rebase 推斷、清理失敗通知未取得 live 證據）：輪詢發現 PR 被 merge 時，bridge 依序：
  1. **卡片寫 `merged`**（事件 id `pr-<number>-merged`），含 merge commit 前 12 位與 merge 方式。**merge 方式是推斷的，不是 GitHub 回報的事實**：merge commit 有兩個 parent → `merge`；一個 parent 且標題以 ` (#<PR 編號>)` 結尾 → `squash`；其餘 → `rebase`（自訂過 squash 標題的 repo 可能被誤判成 rebase）。取得失敗只回報問題、略過這筆事件。
  2. **自動清理這張卡的 worktree**，與 `card cleanup` 同一套規則：**永不強制**；有未提交修改就保留（卡片 `worktree 狀態` 顯示「保留（有未提交修改）」、記 `cleanup_pending`）；成功則記 `cleanup_done`、`worktree 狀態` 變「已清理（分支保留）」並撤銷授權；**分支一律保留**。來源 repo workspace 的 ISSUE-129 例外（2026-11-09，已驗收；merge cleanup 自己關 Lead 的路徑沒有單獨實機觸發，見 ISSUE-129）：merge cleanup 成功後，會以卡片記錄的 Lead workspace id 查詢現況，僅在記錄與現況 label 完全相同且符合本卡 `autopick-<lead>-<卡片 id>`（沿用 60 字元上限）時關閉該 autopick Lead；in_progress 一律不關。記錄的 id 仍存在但現況 label 不同時，視為 Herdr 已重用 id、原 Lead 已不存在（ISSUE-272，2026-12-17，已修正、待驗收）。保留目前的 workspace，只清除卡片的 `autopick_workspace_id` 與 `autopick_workspace_label`，保留其他欄位（含 `updated`）及正文，並記一則 console info，後續掃描略過該卡。清除失敗時記 console warning，仍保留目前的 workspace。workspace 已不存在時安靜返回（ISSUE-158）；無效的記錄標籤、查詢或關閉失敗仍記 console warning。收尾不影響 cleanup 結果。其餘來源 repo workspace、Worker／reviewer 所在的其他 workspace 與使用者 workspace 不在此 Lead 收尾範圍；本步原有 card worktree 移除行為不變。每分鐘終態掃描在本程序 autopick 執行中會延後，讓 reached 路徑收尾；merge cleanup 仍可能先關 Lead，此時 reached 查詢確認該 id 已不存在即視為成功（見 ISSUE-129 收尾段落）。沒有作用中的 worktree 就略過本步，終態卡仍由每分鐘掃描處理。
  3. 在原 thread 通知「PR #N 已 merge（<方式>）」並附上清理結果；自動清理失敗（例如 Herdr 連不上）只在通知裡說明並提示手動 `card cleanup <id>`，**不會自動重試**。
  - 只有 **merge** 會觸發；PR 被關閉不會。bridge 不會 `git pull` 或更新使用者本機 repo 的 `main`，也不刪遠端或本機分支。
  - 限制：merge 方式是推斷；通知送不出去時索引仍已更新、不重送；merge 發生在 bridge 停止期間時，下次啟動後的第一輪輪詢會補上（索引中仍標為開著）。
- **Review 發現（追蹤清單 F8，使用者 2026-11-04 決定，已實作並驗收 2026-11-04（隨 `card review` 的 live 驗收：真實 findings 寫入與 `card show` 顯示），ISSUE-073）：** 卡片內文的 bridge 段落 `## Review 發現`，存 reviewer 的問題清單，**不貼 PR 留言**。每筆：編號 `F<n>`、嚴重度（`high`／`medium`／`low`）、狀態（`open` → `fixed` → `resolved`，或 `dismissed`，只能往前）、位置（相對路徑加選填行號）、最多 400 字的單行摘要（ISSUE-273，2026-12-16 由 200 提高；已存的 200 字以內紀錄照常可讀）（疑似機敏整段省略）。批次標題記第幾輪、範圍（整體或 commit sha 前 12 位）、head sha 與判定；同一輪同一範圍冪等；每卡最多 100 筆、每批最多 30 筆，超過整批拒絕、不輪替。這是 ADR-0002 決定 9／11 的有界例外（決定 12）。限制：reviewer 輸出是不可信資料，將來回傳給作者 Agent 時必須放進資料區（本階段不處理）。
  - `card finding` 接受 `F` 加 1 到 10 位 ASCII 數字。只有 `open → fixed`、`open → dismissed`、`fixed → dismissed` 可由使用者執行。人工標為 `fixed` 後，重跑 `card review` 判 pass 才轉成 `resolved`。未知卡片或 finding、重複或終止狀態的轉換、直接指定 `resolved` 都拒絕且不寫入。
  - `dismissed` 必須附去掉首尾空白後非空的理由，`fixed` 可選填。理由至多 200 字元（Unicode code points），禁止 ASCII 控制字元及 ` | `。狀態與 `finding_status` 流程紀錄同時寫入卡片，紀錄含 UTC 時間（`YYYY-MM-DDTHH:MM:SSZ`）、F 編號、原狀態、新狀態、來源及選填理由。理由疑似含機敏資料時，事件保留，整段紀錄說明與回覆中的理由均省略。合併守門仍檢查 medium 以上的 open findings。
- **`card merge <id> [--method squash|merge|rebase]`（L2，追蹤清單 G7，使用者 2026-11-04 決定先做手動版、預設 squash、驗收接受用公開 repo 的 main、政策由使用者自己改；已實作、核心路徑已驗收 2026-11-04（真實 PR 的拒絕路徑與一次真的 squash merge 進 main，之後輪詢記 `merged` 並清理 worktree），ISSUE-083；Discord 與 console，沿用 `card` 的授權；**前提：`gh` 的 fine-grained token 對這個 repo 要有 Pull requests 與 Contents 讀寫（2026-11-04 驗收時一開始沒有，合併被 GitHub 拒絕，由使用者提高）**；政策 L2 下的其他拒絕條件、merge／rebase 方式未實機驗證）：** 合併卡片開著的 PR。**這是 bridge 第一次自己合併進 main。** 原則：**什麼都不滿足就不 merge**，事實在「這一刻」重新從 GitHub 與卡片讀取（不信索引或開 PR 時的結果），所有不成立的條件**一次列出**後拒絕、什麼都不做。條件：(1) 專案政策是 **L2**（政策檔由使用者手寫，bridge 不改）；(2) 卡片 `done`；(3) 最新一輪**整體** review 是 `pass` 且沒有 medium 以上的 open finding（`low` 等級的 open finding 是 reviewer 的備註，留在卡片上但不擋 merge，ISSUE-100，使用者 2026-11-06 決定，已實作、待實機驗收）；(4) **review 通過的 head 等於 PR 現在的 head**（review 之後沒有新 commit）；(5) CI 檢查全部成功（進行中、失敗、取消、全部略過、沒有任何檢查都拒絕）；(6) PR 開著、不是草稿、GitHub 回報可合併且是 `CLEAN`（衝突、落後 main、被 branch protection 擋住、還在計算、`UNSTABLE` 等各自拒絕並說明）；(7) PR **現在**沒有動到敏感路徑（用 PR 當下的檔案清單重查；查不到或到 GitHub 的 3000 筆上限就當作敏感）；(8) 同一張卡沒有 review、修正、loop 或 merge 在跑。合併方式預設 squash，`--method` 可指定，**必須是 repo 允許的**（repo 不允許預設的 squash 時要明確指定，不會偷偷換）。合併只做一次、是最後一步，而且只合併剛才檢查過的那個 head（`gh pr merge --match-head-commit <head>`：檢查之後 head 變了 GitHub 會拒絕）；**永不帶 `--admin`（不繞過 branch protection）、`--auto`、`--delete-branch`**。身分是使用者現有的 `gh` 登入（2026-11-03 決定）。合併之後 bridge 不在這裡寫卡片：既有的每分鐘輪詢（E11）會偵測到 merge、記 `merged`（含方式推斷）並清理這張卡的 worktree；**不部署、不重啟、不刪遠端分支；merge 不等於「已驗收」**。限制：手動 `card merge` 只執行合併，分支落後時直接拒絕；`card loop` 必須指定 `--merge` 才會自動進入合併流程。只支援本機及 GitHub 公有雲；GitHub 端的 branch protection 仍是最後一道防線（`protect-main` 要求 PR 與兩個 CI 檢查、`strict` 已開、沒有 bypass）；bridge 的檢查不等於人看過程式碼——review 是另一個 Agent 做的，獨立的只有 session，不是判斷能力。
- **`card loop <id> [--agent <種類>] [--fix-agent <種類>] [--merge]`、`card loop stop <id>`（追蹤清單 F5-loop 的自動版，使用者 2026-11-04 決定：push 自動、「每次審查最多 2 輪」＝同一個 head 的 review 最多試 2 次、只做手動觸發；已實作、核心路徑已驗收 2026-11-04（完整自動一圈含 bridge 自己 push、stop、從 fix 接著跑、敏感路徑不 push），ISSUE-082；Discord 與 console，沿用 `card` 的授權；到第 3 輪、兩次 inconclusive、失敗的一圈、push 被拒、Discord thread 未實機驗證）：** 一個指令跑 review → fix → push → review …，直到 `pass`，或遇到需要人的情況就停下來退回人工。**這是 bridge 第一次自己 push**（`card pr` 之外）：只 push 這張卡自己的 `card/<id>` 分支到**既有的 PR**（沿用 `card pr` 的流程與前提：專案政策 L1 以上、永不強制、不碰 main、不 merge），這是「真實 push 每次都要明確同意」的例外，使用者 2026-11-04 明確同意。流程由 `src/card-loop.ts` 的狀態機決定（review、fix、push、讀卡片、回報都由 `card-command.ts` 注入）：卡片最新整體 review 已 `pass` 且 head 一致就跳過 review；最新一輪是 `changes_requested` 且有 open finding 就從 fix 接著跑（可中斷後再續）；否則先 review。**push 之後的新 head 一定先 review**，即使還有 open 的 finding。**一律停下來退回人工：** review 輪次到上限 3 還沒通過；同一個 head 的 review 連續 2 次 `inconclusive`（push 後新 head 重新計）；review、fix 或 push 丟出錯誤（前提不符、Agent 啟動失敗、卡在啟動提示、PR 已關閉或 merge…）；一圈修正失敗；**修正動到敏感路徑——commit 留在 worktree、不 push**；使用者下 `card loop stop <id>`（只在步驟之間生效，不打斷進行中的步驟；已 commit 但還沒 push 的修正會留在 worktree）。每一步完成就在原處回報一則（回報失敗不中斷 loop），結束時回覆通過或停下的原因。同一張卡同時只能有一個 review、修正或 loop。`--agent` 是 reviewer 的種類、`--fix-agent` 是作者的種類（預設沿用最後一個作者）。**`--merge`（ISSUE-084，使用者 2026-11-04 決定：等 CI 但有逾時、紅燈就停、守門全交給 `card merge`；已實作、核心路徑已驗收 2026-11-04（真實 PR：L1 被 `card merge` 拒絕、L2 一次真的合併、CI 紅燈時停在 `ci`）；等 CI 時 `card loop stop`、逾時、Discord thread 未實機驗證）：** review `pass` 之後，`card loop` 每 30 秒讀一次這張卡 PR 的 CI（`src/card-ci-wait.ts`），最多等 30 分鐘；CI 全部 `success` 才呼叫與 `card merge` 完全相同的合併步驟（它自己重新讀所有事實、列出所有不成立的條件、只合併剛檢查過的 head，所以政策 L2、敏感路徑、落後 main、open finding、review head 不一致…仍由它擋，`--merge` **不新增也不繞過任何條件**）。**一律停下來退回人工：** CI 失敗／取消／全部略過、等 CI 逾時（review 已通過，CI 好了之後可手動 `card merge`）、讀 CI 連續 3 次出錯、`card merge` 拒絕或失敗（回覆含所有原因，唯一拒絕原因為分支落後時依下列 ISSUE-274 規則處理）、使用者 `card loop stop`（等 CI 的過程中也生效）。限制：沒有 `--merge` 時**不等 CI、不以 CI 紅作為停止條件**（`pass` 只代表 review 通過，bridge 不會自動 merge）；剛 push 後 CI 還沒登記（`none`）當作還在等；只支援本機；只審整個 PR；停止要求只對 `card loop` 有效。
  - **ISSUE-274（2026-12-16，已驗收核心路徑：沙盒受保護 PR 落後 main 時自動同步、新 head 重跑 review 與 CI 後自動 merge；分支落後的停止通知標題、最多同步 2 次、同步失敗即停尚未實機驗收）：** `card loop --merge` 只有在共用合併守門確認唯一拒絕原因是 `BEHIND`、且仍有 review 額度時，才會以 GitHub Update branch 把 PR 的目標分支合入 PR 分支。請求指定當前 head，使用 merge 更新，不 rebase 或 force push。每次成功同步以 `branch_synced` 事件記錄舊、新 head；新 head 必須先重新 review、再等 CI 全部通過，最後使用原有的合併守門。每次 loop 最多同步兩次，再遇分支落後就以「main 持續前進」停下。同步失敗直接停下，不重試或改用其他方法。同一次 loop 的 review 輪數上限與 CI 等待時間維持原規則。分支落後的通知會顯示「分支落後」，獨立的 CI 拒絕原因仍顯示「CI 條件」。
  - **ISSUE-282（2026-12-17，已修正、待驗收）：** loop 從卡片 Review 發現讀取最新一輪整體 review 的 head。在 loop 開始採用既有 `pass` 前、review 回傳 `pass` 後且等 CI 前，以及 CI 通過後且 merge 前，讀取 PR 目前的 head 並比對兩者的 12 碼十六進位前綴（忽略大小寫）。前綴不同或 review head 缺少有效前綴時，通知並在輪次上限內重新 review；若 CI 已等完，重審通過後重新等 CI。PR head 無法讀取時，通知原因並停在 `head`，不進行合併。合併仍由 `card merge` 的原有守門檢查。
- **`card fix <id> [--agent <種類>]`（追蹤清單 F5 的 loop 手動版，使用者 2026-11-04 決定「先做手動版 card fix」，已實作、核心路徑已驗收 2026-11-04（完整一圈在真實 claude 與 codex 上走完），ISSUE-081；Discord 與 console，沿用 `card` 的授權；部分修正、失敗的一圈、作者改到範圍外的檔案未實機驗證）：** 把卡片 `## Review 發現` 裡 **open** 的 findings 交給**新開 pane 的新作者**修一圈。**前提（不符合就丟出說明原因的錯誤，卡片不動、不開 pane）：** 最新一輪**整體** review 是 `changes_requested`（`pass` 不需要修、`inconclusive` 要先重新 `card review`）、還有 open 的 finding、輪次 **小於 3**（總上限 3 次 review，到了退回人工；每次 `card review` 都算一次，含 inconclusive）；卡片有作用中的 worktree；最後一個作者（卡片最後一個任務的 Lead）已知、在本機、pane 還在（新 pane 從它分割，種類預設沿用它，`--agent` 可指定）；**同一張卡同時只能有一個 review 或修正在跑**。流程（`runCardFix`）：組提示 → 確認 worktree 乾淨（有未提交修改就不開始）→ 開新 pane → 啟動新作者 → 等就緒 → 送出並讀回覆 → 解析 → 確認 HEAD 有新 commit 且工作樹乾淨 → **一定**關閉 pane。提示：卡片的標題、描述、驗收條件與 findings 放進 `<<<FIX_DATA …>>>` 資料區並聲明為資料（reviewer 的輸出是不可信資料），要求只修列出的 findings、建立**一個** commit（訊息 `fix: <卡片 id> review round <N>`）、不 push／merge／開 PR／用 GitHub，並回覆 `{"fixed": [...], "skipped": [{"id", "reason"}]}`，每一筆 finding 都必須剛好出現在其中一處，任何不合格整份拒絕。成功時：被修好的 finding 標為 `fixed`（只能往前的狀態機的第一個呼叫者）、記一筆 `fix_applied` 事件（第幾圈、幾筆 fixed、幾筆略過、head）；**不 push**——由人下 `card pr` 把新 commit 推到既有 PR、再 `card review` 審下一輪；review `pass` 時，先前標為 `fixed` 的 finding 自動標為 `resolved`。失敗的一圈（沒就緒、卡住、回覆不合格、沒有新 commit、有 commit 卻沒宣告修好任何 finding、工作樹留下未提交修改…）**不改任何 finding 的狀態**，回覆說明原因；動到敏感路徑只警告、不阻擋（目前沒有自動 merge）。限制：只支援本機；只處理整個 PR 的 findings；沒有自動 loop（每一圈都要人下指令）；作者唯讀以外的限制只靠提示與事後檢查（不是作業系統層隔離）；作者可能動到 findings 以外的檔案，bridge 只列出改動的檔案、不判斷是否超出範圍。 **ISSUE-273（2026-12-16，已修正、待驗收；尚未實機驗收）：**fixer 回覆 `skipped[].reason` 的上限與 Review 發現的摘要共用 `MAX_SUMMARY_CHARS`，隨之改為 400 字（Unicode 字元計），提示寫的上限跟著常數。
- **取得 review 用的 PR 材料（追蹤清單 F5 階段 3b，已實作、待驗收（核心路徑由 ISSUE-078 的 live 驗收間接用到，2026-11-04；對真實開著的 PR 取材料已走過，單一 commit 範圍與含空白路徑未驗），ISSUE-075；唯讀，由 `card review` 與 `card loop` 呼叫）：** `src/card-review-fetch.ts` 先以 `gh pr view` 讀取開著的 PR 的 base SHA 與 head SHA，並用固定的 `compare/<base SHA>...<head SHA>` 取得 unified diff。有預期 head 時，同一組 SHA 的 Compare JSON 也用來取得檔案清單，清單只在第一頁回傳，達 300 個路徑視為不完整。手動 `card review` 與 loop 中前面沒有 push 的 review 沒有預期 head，沿用 `gh api --paginate …/pulls/<n>/files`（GET）取得清單，達 3000 個路徑視為不完整。這份清單不綁 SHA，所以先讀完材料、再確認 PR 的 base 與 head 和讀取前相同：不同就整組重讀；相同而清單與固定 SHA 的 diff 路徑對不上才拒絕。材料只在清單與該 diff 的路徑完全一致時採用，review 的內容一律來自讀取前的 base／head。清單與 diff 核對後再讀 PR 狀態，base 或 head 改變就整組重讀，含第一次最多 `MAX_REVIEW_READ_ATTEMPTS`＝3 次，仍不同才以「讀取期間 PR 有新的 commit」拒絕（ISSUE-239，2026-12-07，已部署、待實機驗收）。`card loop` 在自己 push 之後的 review 帶「預期 head」（推送的固定 SHA，同一 head 的 inconclusive 重試沿用，下次 push 換掉）。先等 PR head 變成預期值，每 `EXPECTED_HEAD_POLL_MS`＝3 秒查一次、最多 `EXPECTED_HEAD_WAIT_MS`＝60 秒，每次查詢也受剩餘時間限制。逾時以「PR 尚未反映剛推送的 commit」拒絕，PR 已關閉或 merge 立刻拒絕。取得的 head 不等於預期值就不 review。其他拒絕（已關閉／merge、清單不完整、沒有檔案、diff 空、diff 與清單對不上、標頭無法解析、超過上限、`gh` 錯誤）不重試；diff 標頭列出的路徑（改名的新舊路徑都算）必須和檔案清單**完全一致**，對不上或標頭無法解析就拒絕，不猜；檔案數上限 20、diff 上限 80,000 字元（2026-11-17 由 60,000 提高，ISSUE-111；`gh` 輸出超過 2 MiB 緩衝也算太大），超過就拒絕並說明請 Lead 把需求重新切分。沒有任何寫入：不 merge、不留言。限制：只支援整個 PR 的 diff，單一 commit 的範圍（每個 commit 審一次）尚未支援；標頭含引號的路徑（例如含空白）無法解析而被拒絕。
- **Review 提示與回覆解析（追蹤清單 F5 階段 3a，已實作、待驗收，ISSUE-074；純函式，目前沒有呼叫者，沒有任何 reviewer 會被啟動）：** `src/card-review.ts`。使用者 2026-11-04 對第一版的決定：手動觸發（`card review <id>`，之後實作）、reviewer 由使用者指定 pane、diff 上限 20 個檔案與 80,000 字元（2026-11-17 由 60,000 提高，ISSUE-111；超過就拒絕並要求 Lead 重新切分需求）、唯讀靠提示約束加工作樹指紋檢查而不是作業系統層隔離。提示：交給 reviewer 的只有卡片的標題、描述、驗收條件（先遮蔽再截斷；`## 決議`、`## 異動專案` 等不給）與 PR 的檔案清單、diff，放進 `<<<REVIEW_DATA …>>>` 資料區並聲明為資料，內容裡的分隔字樣會被改寫；要求 reviewer 逐條對驗收條件回答。回覆：必須剛好是一個 JSON 物件（可包在一個 ```json 區塊裡，上限 64 KiB；**嚴格解析失敗時**才用 Team 計畫解析同一套的 `unwrapCodexJson` 把字串內被窄 pane 折行的內容接回去——續行縮排兩格，合格的回覆不會被改動，ISSUE-080），含 `verdict`、每條驗收條件各一筆的 `criteria`（`met`／`unmet`／`unknown`）與 `findings`；任何欄位不合格（含 finding 的路徑不在 PR 動到的檔案內）就**整份拒絕**，呼叫端記成 `inconclusive`、不做部分採用。`pass` 要有證據才成立：有未達成條件或 high／medium 的 finding 降為 `changes_requested`；有無法判斷的條件降為 `inconclusive`；`changes_requested` 卻沒有任何 finding 也沒有未達成條件則降為 `inconclusive`。限制：reviewer 輸出是不可信資料；分隔線與遮蔽不能防止 prompt injection；各條件的判定結果（`criteria`）目前只回傳給呼叫端、**還沒有地方存進卡片**；路徑含英數與 `._/@+-` 以外字元的 PR 目前無法 review。 **ISSUE-273（2026-12-16，已修正、待驗收；尚未實機驗收）：**reviewer 回覆的 finding `summary` 與 criteria `note` 上限改為 400 字（Unicode 字元計，`Array.from(...).length`）；提示寫的上限跟著常數。`parseReviewReply` 失敗時，只有「整份回覆的唯一不合格原因是 summary 或 note 超過上限」才在失敗結果附 `overLimit`（欄位名稱與目前字數，不含原文）；其餘錯誤（不是 JSON、verdict／criteria／severity／路徑／行號不合格、含換行或 ` | `、與超長並存的任何其他錯誤）一律不附，維持直接 inconclusive。超長欄位以佔位字串代入後，其餘欄位與後續 finding 仍完整驗證。`buildOverLimitRewritePrompt` 列出超長欄位與字數及上限、要求只壓縮這些欄位、意思與判定不變、維持唯讀、重新輸出完整單一 JSON，不回放原文。
- **敏感路徑檢查（追蹤清單 F6 階段 1，使用者 2026-11-04 決定，已實作並驗收 2026-11-04，ISSUE-071；只提醒、不阻擋任何事）：** `card pr` 開出 PR（或對既有 PR 推新 commit）之後，用 `gh api repos/<owner>/<repo>/pulls/<n>/files`（含改名的原路徑）取得 PR 動到的所有路徑，與 `src/sensitive-paths.ts` 的清單比對，在回覆裡警告並列出命中的檔案。清單：`.github/`、`AGENTS.md`、`package.json`（只指 repo 根目錄那一個）、`scripts/`、`src/policy.ts`、`src/github.ts`；Agent 設定與指示檔 `.claude/`、`.codex/`、`.gemini/`、`.agents/`、`CLAUDE.md`、`GEMINI.md`，以及 `.gitignore`（否則可先刪忽略規則再加入設定檔；2026-12-03 使用者要求，這些路徑同時列入 `.gitignore`）；以及（`SPEC.md` 曾在清單內，使用者 2026-11-06 決定移出：它是文件，新功能的 PR 幾乎都會改，列入會讓 L2 對功能類卡片幾乎都退回人工，ISSUE-102）**清單檔 `src/sensitive-paths.ts` 本身**（否則 Agent 可以先改清單再 merge）；結尾 `/` 是目錄前綴、其餘是精確檔案路徑；比對不分大小寫、忽略開頭 `./`，會爬出 repo 的路徑（`..`）視為敏感。**查不到（網路、權限）或檔案數到 GitHub 的 3000 筆上限時回報「無法確認」（null），不讓 `card pr` 失敗；將來自動 merge 時 null 要當作敏感。** 目前**沒有**自動 merge，所以這個檢查不阻擋任何動作；調整清單由使用者要求並經人工 merge。限制：檢查發生在開 PR／推 commit 當下，之後 PR 被別人改動不會重查（將來 merge 前必須再查一次）；只認路徑，不看內容。
- **`card review <id> [--agent <種類>]`（追蹤清單 F5 階段 3d，已實作、核心路徑已驗收 2026-11-04，ISSUE-078；Discord 與 console，沿用 `card` 的授權；2026-11-04 以 codex 當 reviewer 對測試 PR 走完 `inconclusive`、`pass` 與 `changes_requested`（含 findings 寫入卡片與 `card show` 顯示）；Claude 當 reviewer 未實機驗證）：** 對卡片**開著的 PR** 做一次獨立 review，reviewer 是新開的 pane 與新 Agent、用完關閉。**前提（不符合就丟出說明原因的錯誤，卡片不動、不開任何 pane）：** 卡片有作用中的 worktree（reviewer 在那裡啟動）；專案政策 L1 以上（要讀 GitHub，與 `card pr` 一致）；`card-prs.json` 有開著的 PR（先 `card pr`），多個時取最新一個；作者（卡片最後一個任務的 Lead）已知、在本機、pane 還在（新 pane 從它分割）。**同一張卡同時只能有一個 review 在跑。** 流程：取 PR 材料（`fetchReviewMaterial`，head 以讀取當時為準）→ `runCardReview`（見下一條）→ 把結果寫進卡片：`recordFindings`（輪次＝已記錄的「整體」批次的最大輪次加一）與一筆 `review_verdict` 流程紀錄（角色 `reviewer`、判定、第幾輪，事件 id `review-<PR 編號>-r<輪次>-<head 前 12 位>`）。**沒有開始 review 的情況（前提不符、Agent 啟動失敗…）不動卡片**；review 已經發生之後的卡片寫入失敗只警告、不丟錯誤，verdict 事件照記。回覆含：PR 完整網址、head、輪次、判定、reviewer 種類（同種類時註明獨立的只有 session）、inconclusive 的原因、降級原因、各條驗收條件的逐條結果、findings（最多 5 筆）、是否已寫入卡片、reviewer 的 pane 是否已關閉。**限制：** 各條驗收條件的逐條結果只顯示在回覆裡，**卡片沒有地方存**；只支援本機；只審整個 PR（單一 commit 範圍尚未支援）；啟動提示依 ISSUE-118 處理：成功讀取 pane 畫面且種類與 `src/update-prompts.ts` 的已知更新提示相符、沒有信任／權限／approval／登入字樣時，bridge 可自動跳過後繼續等就緒，不會僅因該更新提示就判 `inconclusive`。目前只有 codex（`Update available` 且有 `Skip until next version`，按 `3`），每個 bridge port 下的同一 pane 最多送一次，並記錄 CLI、pane、按鍵的 log。信任資料夾、權限／approval、登入、未知畫面、讀取失敗，以及送一次後仍在的更新提示，仍維持 blocked、保留 pane、沿用 `BLOCKED_AT_START` 並使 review 判 `inconclusive`，絕不自動確認；更新提示混有上述敏感字樣也不送鍵。
- **`card review` 的作者與獨立性（ISSUE-225 s3a1，已實作、待實機驗收）：**前兩條 `card review`／review 流程條目與「review 與 coding 的 Agent 一律新開 pane」對 review 的三點作廢：作者須本機且 pane 存活、reviewer 從作者 pane 分割、只支援本機（review 已實作；coding、`card fix`、遠端 reviewer 放置當時屬 s3a2，現已實作，見下方 ISSUE-225 s3a2 條目）。現行：作者取自 implement 的 writer 記錄（`resolveCardAuthor`，不需作者 pane，可在遠端；不退回 `agent_session`），沒有記錄就拒絕。無 `roles.reviewer` 時 reviewer 在本機新開 workspace（cwd 為卡片 worktree），種類偏好看 writer。writer 或 reviewer 的 session 不明、或兩者相同，一律拒絕，且核對前不送 review prompt（有無 `roles` 皆然）。codex 的可信 session 只能靠 nonce 從 rollout 取得，所以先送一個不含 review 內容的探測回合（只回 OK）再核對；其他 CLI 用 Herdr 的 session。`runAutopick` 只轉交明示的 reviewer。`card fix` 當時行為以 Lead 當作者並拒絕遠端 Lead；此歷史描述已由 s3a2 改寫，現行行為見下方 ISSUE-225 s3a2 條目。
- **review 流程（追蹤清單 F5 階段 3c-2，已實作並驗收 2026-11-04，ISSUE-077；所有外部動作由呼叫端注入，沒有呼叫者，不寫卡片、不讀 GitHub）：** `src/card-review-flow.ts` 的 `runCardReview`。順序：組提示（前提不滿足就在開任何 pane 之前回報）→ 選種類 → 取工作樹指紋（`git rev-parse HEAD` 加 `git status --porcelain`，由呼叫端提供）→ 從作者的 pane 分割新 pane（工作目錄為卡片的 worktree）→ 啟動 reviewer → **等它變成 `idle`（ISSUE-079：剛啟動時常是 `working`，最多等 30 秒；`blocked` 時依 ISSUE-118，僅在成功讀取畫面且符合已知更新提示清單、無信任／權限／approval／登入字樣時，最多送一次跳過鍵、記錄 log、重讀畫面後繼續等待；其他提示、未知畫面、讀取失敗或送一次後提示仍在，沿用 `BLOCKED_AT_START` 失敗並保留 pane，不自動確認；逾時寫出實際狀態）** → 送出提示並讀回覆 → 解析 → 再取一次指紋 → **關閉這個 pane（啟動就緒等待以 `BLOCKED_AT_START` 失敗時保留 pane）**。分類：還沒開始就失敗（提示、種類、指紋、開 pane、Agent 啟動失敗）回 `ok: false` 並指出階段，Agent 啟動失敗時**不自動換種類**；review 開始後的任何問題（reviewer 沒就緒例如卡在信任提示、卡住、逾時、回覆不合格、工作樹被改動、事後無法確認工作樹）都回 `ok: true` 但判定為 `inconclusive`、沒有 findings，並附原因，bridge 不替人確認信任提示；關閉 pane 失敗只回報（`closed: false`），不改變 review 結果。reviewer 的 Agent 名稱為 `review-<卡片 id 雜湊前 6 碼>-r<輪次>`（Herdr 限 32 字元）。限制：reviewer 唯讀是提示約束加指紋檢查，**不是作業系統層隔離**；指紋抓得到檔案被改與 commit 被新增，**抓不到只改了被 gitignore 的檔案**。 **ISSUE-273（2026-12-16，已修正、待驗收；尚未實機驗收）超長重寫：**第一次回覆 `done`、解析失敗且 `overLimit` 非空時，在同一個 reviewer pane、同一個 session 只再送一次重寫提示（整輪最多 2 個 review 回合）。重送前先核對 session（探測過的 reviewer 重新綁定）並再取一次工作樹指紋，指紋已變就不重送、整份不採用；重寫回合結束後再核對 session（codex 另與第一回合比對；非 codex 與探測的 session 及第一回合比對）與最終指紋，被換人（丟錯誤）或工作樹被改就不採用。重寫合格就採用重寫後的判定；重寫仍不合格（含仍超長、非 JSON、blocked、逾時）→ inconclusive，原因寫「summary 超長，reviewer 重寫後仍不合格：…」，不做程式截斷、不再重送。其他格式錯誤不重送。正常一回合的路徑不多呼叫任何外部操作。task 內的 review（Lead 讀 Worker 報告）不受影響。
- **reviewer 的新 pane（追蹤清單 F5 階段 3c-1，已實作並驗收 2026-11-04，ISSUE-076；沒有呼叫者）：** `src/review-pane.ts`。`chooseReviewerKind`：沒指定種類時選偏好順序（`claude`、`codex`、`agy`）中第一個與作者不同的；`--agent` 指定的種類照用並回報是否與作者同種；不合法的種類名稱拒絕；種類能不能啟動由 `agent.start` 決定，失敗時回報並停下、不自動換。`openReviewerPane`：依 ISSUE-108 尺寸規則開新 pane（不足以分割就開同 workspace 的 tab），工作目錄設為指定目錄、不搶焦點；結果沒有 terminal id 或在別的 workspace 就拒絕（之後無法安全關閉）。`closeReviewerPane`：關閉前重新讀 pane、確認還是我們開的那個 terminal 才呼叫 `pane.close`；pane 已不在（`pane_not_found`）算已關閉；terminal 不同、讀取或關閉失敗都**不丟錯誤**、回報原因讓呼叫端告訴使用者。原分割路徑的 `terminal_id` 與關閉行為已在 2026-11-04 驗收（ISSUE-076／078）；新 tab root pane 的實際清理列入 ISSUE-108 驗收。
- **review 與 coding 的 Agent 一律新開 pane、用完關閉（使用者 2026-11-04 決定，已決定、未實作）：** `card review <卡片 id> [--agent <種類>]` 由 bridge 在新 pane 啟動全新的 reviewer（種類預設與作者不同，不行才同種類），在卡片的 worktree 裡唯讀審 PR，寫入 findings 與 `review_verdict` 後關閉這個 pane；`card assign --worktree` 的 coding Agent 在任務完成後也關閉它的 pane、worktree 保留。只關 bridge 自己開的 pane 且核對 terminal id；reviewer 逾時或卡住記 `inconclusive` 並仍然關閉；種類啟動失敗（含 quota）回報並停下、不自動換種類。跨機器（coding 在 A pod、review 在 B pod，都從 repo 拉同一個 feature branch）的方向已決定、尚無設計（F9），目前所有卡片功能只支援本機。
- **L2 的 review 閘（追蹤清單 F5，使用者 2026-11-04 決定，已決定、未實作）與 F6 的 merge 端行為（未實作）：** L2 自動 merge 要求：PR 上由**不同 session** 的 Agent 審 diff，判定連同 head commit sha 記在卡片（`review_verdict`），`pass`、head 沒變、CI 全綠才 merge，新 commit 使判定作廢；PR 動到敏感路徑一律不自動 merge、退回人工。**目前沒有 merge 功能，L2 仍只是政策檔的設定值。** 使用者 2026-11-04 對子決定的回答（reviewer 盡量不同種類、repo 唯讀、逐條對驗收條件、每個 commit 審一次加最後整體 review、先審 2 輪後交 Lead 決定、quota 不夠要記錄並 handoff、敏感路徑清單加上 `SPEC.md`／`src/policy.ts`／`src/github.ts`）記在需求卡；使用者同日定奪：「審查→修正」loop **總上限先設 3 次**（使用者 2026-11-04 由 5 改為 3；可依要求調整，超過退回人工）、每次審查最多 2 輪；findings **寫在卡片的新欄位、不貼 PR 留言**（需擴充卡片格式，尚無設計）。限制：reviewer 與作者可能是同一家模型，獨立的只是 session，不是判斷能力。
- **`card fix`、fixer 身分與遠端 reviewer／fixer 路徑（ISSUE-225 s3a2，已實作，單元測試 2026-12-03 通過，待實機驗收；取代上方 s3a1 條目中「`card fix` 不變」「`card review` 的 coding、遠端 reviewer 放置未實作」的說法）：**`card fix` 不依賴作者 pane、不拒絕遠端 Lead（只讀已記錄的 Lead 種類）；有 `roles.fixer` 用它，否則以 Lead 種類（`--agent` 優先）在本機 worktree 的新 workspace 啟動新 session，結束後關閉該 workspace。fix 成功才記錄 fixer（種類、machine、session、task、輪次、head，`card-fixers.json`）；session 取得同 review（codex 靠 nonce，其他用 Herdr），取不到就照實記成不明並附警告。同 task 下一輪 `card review` 的作者改為最後一個 fixer，reviewer 不可與 writer 或任何 fixer 同 session，fixer session 不明則拒絕。遠端 fixer 派工前，writer 與先前 fixer 的 session 必須已知、自己的 session 已知（codex 先送探測回合）且都不同，否則不送提示、清理遠端資源後拒絕。遠端 reviewer 的 workspace 與 cwd 走遠端路徑，不對本機 Herdr 建 workspace。本機建 workspace 拿不到 pane id 時立即關掉；關不掉要把 workspace id 寫進錯誤或回覆的 `closeNote`，不吞掉。


### 卡片角色紀錄（2026-11-08，ISSUE-127，2026-11-08 已實機驗證並由使用者驗收）

卡片帳本新增 `role_assigned` 固定模板事件：role、AGENT 格式的 CLI 種類、machine（local 或已選定機器 id）、已知 model／profile id，並含 task id 或 review／fix round。種類沿用 cli-adapter 的 identifyCli（經 agentDisplayName），不猜未知 model／profile。Lead 在 task 啟動記錄；Team 每個 assignment 在 acquire 實際 Worker 後、派工前記錄，role 使用 Lead 的 assignment id，不固定角色清單；card review／fix 在 Agent 成功啟動後記 reviewer／fixer 每輪身分（之後失敗仍保留）。不存任何 session 內容、prompt、輸出、卡片描述或 credentials。

事件 id 由 task id、role、round 與執行者（agent、machine、profile id、model）決定並 hash，沿用 CardStore 跨旁檔的 event id 去重；同一個執行者在同卡同作用域重送／重啟只保留第一筆，同一輪換另一個執行者重試則是新的事實、另記一筆（`card show` 依時間列出）。角色紀錄的 model 只在 bridge 用 profile 啟動新 session（`acquire` 的 `continuity` 為 `new-session`，啟動時帶了該 model）時記 profile 設定值；重用或綁定的既有 session、沒有 profile 的 Worker 都不記 model（Agent 自己回報的 model 永遠優先）。Herdr 的 `AgentRecord` 沒有 model 欄位，拿不到實際值，所以即使記了也不保證等於 Worker 目前實際的模型。Team 的 assignment id 若與 Lead 的角色 `lead` 同形（含已加前綴的 `assignment-lead` 等），角色名加上 `assignment-` 前綴，與 Lead 分開記錄。無 agent 欄位的舊事件照常解析，不補寫舊卡。role 為英數與 `_ . -`、≤64，agent／profile 沿用 AGENT ≤40；model 為英數起頭及 `_ . / : + -`、≤80。其他欄位沿用原驗證，單筆 ≤300 字；不合法／超限拒絕，寫入失敗只印固定 console error，不能影響 autopick、loop、review、fix、merge 或其通知結果。

`card show <id>` 從完整帳本（含輪替旁檔）按時間排序，單行 `角色紀錄：Lead：claude · impl：codex（gpt-6.1-sol）· reviewer（第 2 輪）：agy`；重複角色不合併，無紀錄顯示「沒有角色紀錄」。本輪不增加 PR 內文角色摘要，不把角色放進 ISSUE-120 通知，不改任何權限、review、CI 或 merge gate。原始碼／假 port 測試完成，live bridge 尚未部署及實機驗證。

### 四種 Lead 與開放條件（ISSUE-130，REQ-20261109-autopick-four-leads，2026-11-09，已修正、待驗收）

- `autopick_lead` 接受 claude、codex、agy、pi 的逗號分隔有序清單（單一值相容）；省略仍是 claude，未知值拒絕並列出四種。種類清單、型別與 label（`autopick-<kind>-<卡片 id>`，最多 60 字元）共用 `src/policy.ts`，ISSUE-129 的收尾也用同一份。reviewer 偏好不變（codex Lead 用 claude，其餘用 codex），真正的依據仍是作者與 reviewer 不同 session 的 gate。
- **開放條件：**agy、pi 當 Lead 需要 `config.json` 的 `agentProfiles` 有同種類、且 `capabilities` 含 `implementation` 的 profile（`leadGateFor`，使用者表示該種類的 coding 已驗證）；沒達到就不撿，每張卡依原因記一次 `failed`（`autopick_stopped`）事件，console 同步顯示，不改用別的 Lead；通知分類為「Lead 不可用」。claude、codex 不需要。這不是安全邊界，能改 `config.json` 的人就能宣告，bridge 也不判斷它們是否真的能當 Lead。
- **啟動等待補充（ISSUE-137）：**idle／done 不保證 active named agent 登記完成，Team 第一個 prompt 可有界重試；2026-11-09 已實機驗證：pi 當 Lead 的重測卡 `REQ-20261109-pi-lead-retest`（PR #200）第一個 prompt 被拒後重試成功，task 完成並自動 merge；只有這一次、極簡任務，pi 只當 Lead，不代表 pi 能擔任其他角色。
- **啟動等待：**Lead 啟動回來是 working 時等到就緒（`waitUntilReady`，`doneAsReady` 把 done 當 idle，working → done 轉態也算）。來源 workspace 與 `prepareCardWorktree` 的第二次啟動共用；working 或 blocked（已知安全更新提示可跳過）都會等，信任、權限、登入仍要人處理；逾時、blocked 或等待丟錯時維持「Agent 還沒準備好、不啟動任務、卡片仍是 ready」。
- 多候選與卡片指定契約見下節；agy 有一次極簡卡走完 PR 與自動 merge 的實機證據（2026-11-09，PR #196），pi 的 2026-11-09 Lead 嘗試於首次 prompt 失敗（ISSUE-137），尚無成功實機驗收；規劃與階段見 `docs/multi-lead-plan.md`。

### Autopick Lead workspace 收尾（ISSUE-129，2026-11-09，已驗收）

Autopick 建立 Lead workspace 後、啟動 Agent 前，把 id 與實際 label 寫入卡片 frontmatter 的 `autopick_workspace_id`／`autopick_workspace_label`；寫入失敗則停止並清理剛建立的 workspace。欄位沿用 CardStore 的原子更新與 parser／serializer；外部匯入時清除此營運 metadata，不信任外部 workspace 指向。舊卡沒有記錄則不猜測或回填。

`card cleanup` 與 merge 後 cleanup 共用 `src/card-cleanup.ts` 的 Lead 收尾：卡片為 done／cancelled，或 worktree cleanup 成功時，讀取持久化 id；但 in_progress 一律保留 Lead。每分鐘 autopick 掃描也會處理 done／cancelled 卡，包含重啟前的記錄；當本程序 autopick 尚在執行時延後掃描，避免卡片先同步 done 卻仍在 commit／PR／loop 時提前關 Lead。stopped／failed 且卡片未結束、不曾成功 cleanup 時仍保留現場；reached 仍呼叫 `lead.close()`；若 merge cleanup 已先關閉，close 失敗後查詢確認該 id 已不存在則只記警告、視為完成，不把成功 merge 改報 failed；仍存在、查詢失敗或回應不合法則保留原錯誤。

關閉只使用記錄的 Lead id，先讀 workspace 現況，要求記錄的 label 符合本卡 `autopick-<claude|codex>-<卡片 id>`（沿用 60 字元上限），且現況 label 完全相等；不依名稱搜尋其他 workspace，不關 Worker／reviewer 的 card worktree workspace 或使用者 workspace。記錄的 id 仍存在但現況 label 不同時，視為 Herdr 已重用 id、原 Lead 已不存在（ISSUE-272，2026-12-17，已修正、待驗收）。保留目前的 workspace，只清除卡片的 `autopick_workspace_id` 與 `autopick_workspace_label`，保留其他欄位（含 `updated`）及正文，並記一則 console info，後續掃描略過該卡。清除失敗時記 console warning，仍保留目前的 workspace。workspace 已不存在時安靜返回（ISSUE-158）；無效的記錄標籤、查詢或關閉失敗仍記 console warning。收尾不影響 cleanup 結果。close 不重試不確定送達。一般來源 repo workspace 保留規則不變，此處只例外關閉有記錄且通過標籤核對的 bridge 自建 Lead。

原始碼已實作並於 2026-11-09 實機驗收（取消、重啟續清、人工改名保留、其他 workspace 保留；證據與未驗證項見 ISSUE-129）。done 卡由 cleanup 關 Lead 與 merge cleanup 自己關 Lead 兩條路徑沒有單獨實機觸發；Discord 端到端未驗；沒有記錄的舊 Lead 不會自動補清。

### ISSUE-126：重啟後無法續傳的最後回覆（已實作、待實機驗收）

- 抓取進度訊息遇 Unknown Message（10008）／404 確定不存在即放棄續傳；undefined、Gateway 未就緒、逾時、rate limit 等其他錯誤最多嘗試 `STREAM_RESUME_FETCH_ATTEMPTS = 3` 次，間隔 `STREAM_RESUME_RETRY_MS = 2000` 毫秒（測試可注入 sleep）。
- Agent 找不到、進度訊息抓取失敗、已有串流與已有補送狀態等不續傳分支，均記錄 terminal、pane 與原因；已有串流不刪其紀錄。
- 每次 Agent 查詢、進度抓取（含拋錯）與重試 sleep 後，必須確認 terminal 沒有新串流且 store 仍持有原紀錄；否則記 terminal／pane／原因並停止，不覆寫新回合。補送前及其查詢、信任檢查後也須確認相同所有權，避免錯送新 final 到舊 thread。到期移除記錄「紀錄逾期」，維持 24 小時邊界。
- 放棄續傳的紀錄保留為持久化 pending。24 小時內若收到原 terminal／pane 對應 session（無 session 時以 pane 比對）、不早於 startedAt 的非空 Stop 回覆，且 hookTransport 為 auto 並通過既有 `hookReplyTrusted`，則以新訊息送到原 channel/thread，標註「bridge 重啟後補送」。沿用一般 final 的 `splitFinalMarkdown`（長程式碼 fence 平衡、不切斷 emoji surrogate pair）、長度與 `allowedMentions: { parse: [] }`；不讀終端畫面猜測補送內容。不可信、無最後回覆、身分不符時不送。紀錄的 `sessionKey` 在回合開始時寫入（無 session 記空字串），`streamAgent` 在同回合合法轉移（首次登記、同回合新建）時同步更新，補送路徑對停機期間發生的同類合法轉移（回合開始時無 session 而現在首次登記；codex／agy／pi 回合開始後才建立的新 session）自行辨識並持久化，其餘 session 變更不補送；已知限制：補送時 Herdr 查詢暫時失敗不會重試，要等下一次啟動或 Stop 事件才再觸發；沒有該欄位的舊版紀錄不比對 session、只靠 Stop 事件的 session 與時間篩選。
- 送前原子寫入 claimed，避免並行或再次重啟重送；寫盤失敗不送。送出失敗／部分送達／認領後當機只記 log，不自動重送，避免重複；不影響其他串流。pending／claimed 沿用原 24 小時有效期，開始新回合會取代同 terminal 舊紀錄。bridge 停機期間未收到的 Stop 與舊版已刪除的紀錄不追溯補送。team／console 不擴大適用。

### 多候選與卡片指定 Lead（ISSUE-132，REQ-20261109-multi-lead-card-lead，2026-11-09，已修正、待驗收）

`autopick_lead: claude, codex` 解析為有序候選清單；候選前後空白可省略，重複、空項與非法值沿用政策無效的安全拒絕，不撿任何卡。單一值舊政策相容，省略預設 claude。卡片選填 `lead: claude|codex|agy|pi`，只接受一個值，parser／serializer 與 `scripts/herdr-card-check` 共用驗證；非法值 FAIL 並 WARN。

卡片選填 `mode: readonly`（ISSUE-162，已實作，2026-11-16 實機驗收）：只讀任務。自動撿卡看到這個欄位時，不建 worktree、不走 coding：只下 `card assign <id>`（不帶 `--worktree`、`--coding`），等 task 完成並等卡片同步成 done 就結束（回報 `完成到 card_done`、關閉 Lead），**不分 L0／L1／L2 都不做 commit、PR 與 merge**，也沒有 review 階段；task 沒完成則照原樣停在 task、保留現場。`mode` 只接受 `readonly`，其他值視為無效卡片。Card 看板的編輯／新增範本有 `mode:` 行（留空＝一般任務，只接受 `readonly`，其他值拒絕；已實作，新增已於 2026-11-16 實機驗證，編輯改／清除 `mode` 尚未實機驗證）。**限制：**沒有 worktree，Team 的 Worker 直接在 `autopick:` 指定的 repo 路徑執行，「不改檔案」完全靠卡片說明約束，bridge 不會強制，也不會偵測是否真的沒有改動。

自動撿卡先核對專案明確列入 autopick 及 projects，再選卡片指定的 Lead，無指定取政策清單第一個。**不輪流：**沒有 `lead:` 的卡一律取清單第一個（使用者 2026-11-09 確認維持這樣，不改成輪流或依可用性換人）；清單其餘的種類只是「允許被卡片指定」的名單，不會依序分配給後面的卡。指定值必須在清單內；agy／pi 的 implementation 開放條件同樣套用。指定不得增加專案授權、提升等級或繞過開放條件。拒絕不撿、不換候選，卡片維持 ready，寫入既有 `failed`／`autopick_stopped` 事件（每程序依卡片＋原因去重），card show 可見，有 notify 的卡沿用既有通知；Lead 候選不符或開放條件未滿足時通知分類為「Lead 不可用」，不歸為「專案政策未滿足」；寫盤或通知故障仍有既有可靠性限制，歷史事件不補送。

一次仍只開一個 Lead、只做一張卡。選定 Lead 啟動失敗就記 autopick_failed，絕不嘗試下一個候選；尚未建立任務的卡仍是 ready，本程序不重試。Task 的 ISSUE-127 `role_assigned` 保留實際 agent 種類，Lead 額外記 `leadSelection=card|policy`，來源在撿卡時凍結，不在執行途中重讀政策推測；手動 card assign 仍使用目前路由的 Lead，不套用此欄位，舊事件不補寫。

PR #189（`88e1ce6`）已於 2026-11-09 merge，並重啟 bridge 載入（`card policy` 顯示政策載入正常）；Discord／Herdr／CLI 實機驗收仍待辦，尤其 agy／pi 的 coding 證據要求不變。


**遠端 reviewer 的 agy 預先信任（REQ-20261111-agent-first-run-prompts，2026-11-11，主要成功路徑已實機驗過一次（寫入、reviewer 不停在提示、review 後移除；見 ISSUE-143），失敗路徑只有單元測試）：**預設 bridge 仍不替人回答信任提示；**唯一例外**是卡片的 remote reviewer 且 reviewer 是 agy 時，bridge 只把「bridge 管理、marker 相符的那一個 checkout 目錄」（`<root>/<owner>__<repo>__<hash>`）加進 pod 的 `$HOME/.gemini/antigravity-cli/settings.json` `trustedWorkspaces`，不信任 root、上層或其他路徑。時機：reviewer 啟動前寫入（固定腳本、取得設定檔鎖、備份後 `mv`）；刪目錄前清理，只移除本次新增的項目（原本就在的不碰）。成功、失敗、例外、逾時都清理；寫入確定失敗不中止 review；**寫入狀態不明（斷線、遠端 timeout 124／137、取消）不啟動 reviewer**，清理仍嘗試移除並一律記 `cleanup_pending：trust` 且保留目錄；reviewer 卡在啟動提示而保留 pane 時**信任與目錄都保留**並記 `cleanup_pending：trust`。`cleanup_pending：trust` 不自動重試，需人工撤銷。限制與已知取捨見 ISSUE-143（F9、F10）。

**遠端 codex 的預先信任（ISSUE-174，2026-11-19，已實作並部署；devbox 的 codex 的 implement 與 fixer 成功路徑 2026-11-19 實機驗收各一次，reviewer 呼叫點、其他失敗路徑未驗；pi 的 implement 與 fixer 成功路徑 2026-11-19 也各驗一次（pi 當 fixer 偶發提示沒送出，ISSUE-176）；使用者 2026-11-19 決定 codex 比照 agy）：**codex 對每個新資料夾都會停在信任提示，bridge 啟動遠端 codex（task 內角色、PR 階段 fixer 與 remote reviewer）前，只把「bridge 管理、marker 相符的那一個 checkout 目錄」寫成遠端 `$HOME/.codex/config.toml` 的 `[projects."<dir>"]`（`trust_level = "trusted"`），不信任 root、上層或其他路徑；寫入走與 agy 相同的固定腳本（持鎖、雜湊驗證、備份留 5 份、符號連結與 marker 檢查），結束時只移除本次新增的那一個區塊。`config.toml` 不存在、是符號連結、`[projects]` 或 `projects = {…}` 形式、路徑含引號／反斜線／控制字元一律拒絕。其他種類（claude、pi）不寫任何信任。清理與 `cleanup_pending：trust` 的規則與 agy 相同。

**遠端 agy／codex 並行信任寫入（ISSUE-172）：**讀取回覆的完整 SHA-256 和設定內容須來自同一次讀取，bridge 重算不符即拒絕。兩個 writer 同時從同一版本新增不同項目，完成後須保留兩筆。每種設定以其備份目錄中的 `lock` 連結作為鎖，建立成功才進入；持鎖驗完整雜湊、備份、準備暫存檔，再驗雜湊、`mv` 替換，離開時釋鎖。版本改變回 15、重讀重算（合計最多四輪），取鎖逾時回 19。超過一分鐘的本格式鎖或舊版空目錄鎖沿用回收機制；兩個等待者同時回收過期鎖仍有 ISSUE-143 F9 限制。清理只計本設定的普通備份檔（`settings-<14 位時間>-<數字 PID>.json` 或 `config-<14 位時間>-<數字 PID>.toml`），依檔名倒序留五份，略過鎖、目錄、符號連結與其他檔案。

**遠端 codex 的 session 身分（ISSUE-175，2026-11-19，已實作並部署；devbox 的 codex 當 implement 作者、本機 codex 當獨立 reviewer 的完整 `--coding` task 已實機驗收一次；遠端 codex 當 PR 階段 reviewer 已於 2026-12-09 修正原始碼、本機測試通過，尚未部署與實機驗收）：**codex 的 `agent_session` 不可信（ISSUE-088），bridge 只認「本回合 prompt 的 nonce 出現在哪個 rollout 檔」。遠端 codex 的 rollout 在遠端機器上，所以 `--coding` task 的作者或 reviewer、卡片 PR 階段的 reviewer 與 fixer 是遠端 codex 時，依「實際執行該 agent 的 machine」改由固定的遠端腳本在該機器的 `$CODEX_HOME`（預設 `~/.codex`）`/sessions` 找（只看最近寫入、小於 64 MiB 的 rollout，排除子 agent，恰好一個 session 才採用）；找不到、不唯一、遠端失敗或 nonce 格式不合一律是「不明」，獨立審查閘門照樣 fail closed，不降低標準。遠端掃描被截斷（候選 rollout 超過 200 個，或輸出超過 20 行）一律是「不明」，不採用所見的唯一結果。**PR 階段 reviewer** 的探測回合與正式回合各用當回合 nonce 獨立查證，任一回合查無唯一 session、查詢失敗或等於作者都拒絕；**遠端 fixer** 只用探測回合的 session 通過獨立性檢查（`independentFixerSession`），正式回合的 session 不另外核對。兩者都不回退本機、前回合 session 或 Herdr `agent_session`；遠端查詢只需 machine 設定與唯讀 SSH（`src/card-flow-turn.ts`），不要求 `write: true`。本機 codex 與非 codex 的 agent 行為不變。

### 遠端卡片 reviewer（2026-11-11，ISSUE-143，未實機驗收）

`machines[].cardReview {root, kinds}` 選填，未設定時行為完全不變（基礎層 PR #207，角色接線 PR #206，B 依賴 A）。reviewer 可指定開放的 remote（implement／fixer 見 task 內角色一節的 `cardReview.write`；task 內 diagnose／review／verify 見下一節），快照凍結 remoteMachines，啟動前重驗目前配置的 machine 與 kinds；沒有 roles 的卡仍不支援 Lead 自選 PR 後的 remote reviewer（Lead 可選的是 task 內角色，見下一節）。目錄 `<root>/<owner>__<repo>__<卡片雜湊>`；路徑須是遠端 canonical（符號連結拒絕）；clone 後寫 `.git/hdb-card-review` marker，沿用與清理要求 marker 相符、沿用還要工作樹乾淨；第一個遠端指令檢查 GNU `timeout`；create 逾時有界重查；HEAD 須等於 PR head；斷線不 fallback 本機；結果文字只放行固定標籤。見 docs/remote-card-reviewer.md。

遠端 review 已取得建立回傳的 workspace id 時，`closeWorkspace` 先向指定 machine 查詢即時 `workspace.list`（ISSUE-286）。若 id 已消失，視為清理完成。若該 id 仍在，需符合本輪唯一 label，並在清單有 checkout 路徑時核對正規化的絕對 POSIX 路徑。查詢失敗、回傳缺少清單或身分不符時保留 workspace 並記 `cleanup_pending：workspace`。id、label、路徑及錯誤細節只進 console，結果及錯誤維持固定標籤。create 逾時的唯一 label 重查沿用既有流程。

**遠端角色不要求本機有同 kind 的 profile**（ISSUE-211，2026-11-24，已修正、待實機驗收）：`machines[].cardReview.kinds` 開放的 kind，**本機完全沒有任何同 kind 的 profile** 時，遠端角色（卡片 `roles` 的驗證、Lead 的遠端候選與 `remote:<machine>:<role>:<id>` 目標、凍結快照）使用只用在遠端的**隱含 profile**：id 等於 kind、沒有啟動參數與 model、能力為 analysis／implementation／review，不受本機 Team 的 profile 選取影響。本機有同 kind 的 profile 時**完全不補**，它的能力設定仍是閘門。隱含 profile 只用在遠端：不進本機 `--coding` 的自動啟用，也沒有本機的 `profile:` 目標，`local:<kind>` 的角色仍會被拒絕；沒有 model，所以指定 model 仍須有本機 profile 的允許清單。機器自己的閘門不變：kinds、`write`（implement／fixer）、`toolchain`（verify）、斷線排除。**副作用：**本機沒有、遠端機器開放的 kind（目前是 遠端 machine 的 pi）會出現在**所有** coding 任務 Lead 的遠端候選中（寫入角色仍需 `write: true`，預設關閉）；pi 當唯讀角色（diagnose／review／verify）沒有實機驗過。

### task 內 remote 唯讀角色（2026-11-12，REQ-20261111-remote-in-task-roles，未做實機驗收）

- **Agent 啟動或派送守門失敗（ISSUE-288）：**啟動後只剩 shell 以「Agent 未啟動或已結束（pane 只有 shell）」回報，清理使用 `before_dispatch_failure`。進入 Worker 回合後若即時核對擋下提示，指派失敗以 `cleanup("failed")` 收尾。兩者均依 ISSUE-286 核對本輪 workspace 的 `{ label, path }` 再關閉。關閉失敗或無法核對時保留 checkout 並記 `cleanup_pending`。
- **派送前就緒（ISSUE-214）：**遠端 Worker 通過就緒檢查後，若重讀為 `working`，沿用本機 Worker 的穩定等待（預設 15 秒、每 500 ms 輪詢）。派送使用重新核對身分與 model 的最新紀錄；逾時仍忙碌由引擎拒絕，不改派本機。
- **開放：**`cardReview` 機器在 `--coding` task 內可做 diagnose、review；verify 要 `cardReview.toolchain: true`，否則候選標 `available:false`。**implement（寫入，ISSUE-171 第 2 階段，已實作；成功路徑 2026-11-18 已在 agy-machine 實機驗收；失敗路徑的「沒有任何改動」與「遠端產生符號連結」2026-11-19 已實機驗收，其他失敗只有單元測試）要 `cardReview.write: true`（預設關閉）**，否則撿卡前拒絕「remote implement 不可用」、候選標 `available:false`：bridge 送出快照，遠端 agent 修改後 `afterTurn` 取回 patch（`src/remote-write-result.ts`），本機重算 tree 與路徑／模式檢查全部通過才以固定身分 commit（`hdb remote implement (<machine>)`），任何失敗還原到派工前的 HEAD、不 fallback；派工前本機工作樹必須乾淨，快照後本機被改動則作廢；遠端沒有 GitHub 憑證、bridge 不 push。**remote fixer（PR 階段的修正，ISSUE-171 第 3 階段，已實作、已部署；成功路徑與「遠端產生符號連結」失敗路徑 2026-11-19 已在 agy-machine 實機驗收各一次（修正 #310 後）、其他失敗路徑與修正後的 push 沒有實機執行過）**：卡片 `roles.fixer: <machine>:<agent>` 指到開放 `cardReview.write` 的 machine 時，`card fix`／`card loop` 的一圈修正在遠端進行（`src/card-fix-remote.ts`）：派工前本機 worktree 必須乾淨；經 `startRemoteRole` 寫入模式送出快照並啟動作者；先記錄 fixer 角色，再送修正提示；作者的回覆必須合格且至少宣告修好一個 finding，**才取回遠端改動**（沒有宣告、回覆不合格、卡住或逾時都不取回，卡住與逾時保留遠端 workspace 與目錄並記 `cleanup_pending`）；取回後本機驗證並以固定身分 commit（`hdb remote fixer (<machine>)`），輸出與本機 fixer 相同的 `FixOutcome`，後續敏感路徑檢查、push、review 都不變。執行前用目前的 config 重驗該 machine 仍開放寫入與這個 agent 種類，並在執行期間登記為該機器的進行中工作（普通斷線會被擋下）。fixer 不是 task 內角色，不會出現在 Lead 的遠端候選或 `remote:` target；remote verify 沒工具鏈拒絕「remote verify 不可用」。
- **選擇：**target `remote:<machine>:<role>:<profile>` 只能用於同名 `coding.role`，隨 roster 存進任務快照（沒有 roles 的卡也可）；取得時用凍結 profile（resume 類 args 拒絕），重驗目前配置與 kind，身分讀該機器當下清單；每個 assignment 新 session、新目錄。卡片 `roles.reviewer` 在 remote 而沒宣告 `review` 時，task 內 review 必須用同一台的 target（ISSUE-150）；閘門不變。
- **快照：**暫時 `GIT_INDEX_FILE` 上 `read-tree HEAD`、`add -A`（含未追蹤、不含 ignored）、`write-tree`、`commit-tree`（固定身分與時間），分支、HEAD、index 不動；前後指紋不同作廢。**工作樹乾淨（tree 等於 HEAD）且 HEAD 尚未推到 origin 時（例如 bridge 剛 commit 的遠端寫入交付），快照直接用 HEAD，不再多包一層空的 `hdb snapshot` commit，遠端 verify／review 的 HEAD 就是交付 commit（ISSUE-216，2026-11-26 已實機驗收快照這一段：遠端 verify 的 HEAD 是 bridge 的 commit；整張卡仍因 ISSUE-212 無法完成）**；HEAD 已在 origin 時仍建快照 commit（bundle 才不會是空的）。暫時 ref 打 bundle（`--not --remotes=origin`）後即刪，上限 50 MiB。不推送到 origin。
- **pod：**目錄須不存在；同一指令建目錄與 marker，再 `init`、fetch origin、ssh stdin 收 bundle（`head -c` 上限）、`bundle verify`、`fetch`（只此步開 `protocol.file.allow`）、`checkout --detach`；HEAD 與 tree 須等於快照。
- **版本與清理：**入帳前 pod 工作樹或本機工作樹與快照不同就不採用。本機暫存一律刪；完成與派工前失敗（含取消）關 workspace（建立逾時依 label 重查 3 次）、撤信任、刪目錄；**blocked、timeout、uncertain 保留 workspace、信任項目與 pod 目錄**（與 `card-role-session` 對同一 `RoleCleanupReason` 一致，避免丟掉現場），記 `cleanup_pending`；workspace 沒關成或狀態不明不刪目錄。唯讀基準指紋在 Agent 啟動前取。task 內快照目錄與 PR 階段 remote reviewer 目錄用不同的雜湊與 marker（key 前綴 `task-snapshot:`）。不 fallback 本機；對外只有固定標籤「遠端角色失敗：…」。
- **長回合斷線（ISSUE-287，2026-12-17 實作；網路中途斷線與執行中手動斷線 2026-12-18 實機驗收各一樣本，期限用盡的失敗清理未實機驗收）：**遠端 Agent 先以 `promptAgent` 送出，再以 `waitAgent` 等同一回合。送出成功即確認送達。遇 `agent_prompt_stalled` 時，須看到本次的 `working`／`blocked`、回合開始後的 hook final／Stop／停止原因、符合本次 prompt 的 transcript，或排除 prompt 回顯後的畫面報告標記，才確認送達。送達不明時遇斷線立即報錯、不重送、不重連，保留現場（`uncertain`）。本機 Agent 原有回合等待與派送方式不變。
- **重連（ISSUE-287）：**已確認送達後，`waitAgent` 遇暫時性 socket 斷線或使用者手動斷線時等待重連，同一 prompt 只送一次。手動斷線由使用者重新連線，bridge 不呼叫 `connectMachine`。每次斷線的重試期限取剩餘回合時間與 `REMOTE_DISCONNECT_RETRY_MS`（3 分鐘）中較短者。退避由 `REMOTE_DISCONNECT_INITIAL_INTERVAL_MS`（2 秒）起逐次加倍，最多 `REMOTE_DISCONNECT_MAX_INTERVAL_MS`（15 秒）。單次探測的 `waitAgent` timeout 最多 `REMOTE_DISCONNECT_PROBE_TIMEOUT_MS`（10 秒），並受剩餘重試期限限制。重連立即重驗 pane／terminal／workspace／Agent／session。`working` 繼續等，其餘狀態沿用完成與讀取報告流程。取消、身分變更或其他非暫時性錯誤立即中止。期限內未重連時拋出 `RemoteTurnDisconnectError`，訊息為「遠端連線中斷，已重試 N 次（最後一次斷線錯誤）」。
- **斷線失敗的清理（ISSUE-287）：**Worker 重連用盡期限，以 `cleanup("failed")` 關閉此 assignment 的遠端 workspace，依 ISSUE-286 用 `{ label, path }` 核對 workspace label 與正規化的 POSIX checkout 路徑。確認關閉後才移除 checkout。遠端不可達或身分核對失敗時保留目錄，回報 `cleanup_pending`，並在 assignment 與 task 的失敗詳情列出 workspace 和「請人工清理」。有對應卡片時寫入 `remote_cleanup_pending` 流程事件。卡片失敗通知標示遠端斷線及人工清理需求。 手動重連或網路恢復時，bridge 重試本程序記下的待清理項目。已知 workspace id 時須依 ISSUE-286 核對 label／path，身分不符則保留紀錄、停止自動重試，workspace、trust 與 checkout 一律保留。只知道建立時的 label 時，找不到對應 workspace 便保留在佇列。workspace 關閉後才清除剩餘的 trust／checkout，狀態不明的項目留待人工處理。`blocked`、`timeout`、`uncertain` 的保留現場不進佇列。有對應卡片時以 `remote_cleanup_result` 記錄完成、部分完成或身分不符，僅附 machine 與固定項目標籤。佇列存在程序記憶體，重啟後須依原待清理紀錄人工處理。
- **身分（ISSUE-154）：**遠端 pane 若 Herdr 沒有回報 `agent_session`（例如 pod 的 Herdr 版本較舊），task 內 review 的 reviewer 身分改用本回合開始後該 pane 的 Stop hook 的 session id；本機 pane 與 Herdr 已有 session 時不看 hook。身分未知仍是 `inconclusive`。
- **限制：**取消等進行中的 ssh 步驟結束；ignored 檔案不送；Lead 仍不能自選 PR 後的 remote reviewer。快照 bundle 以本機 `refs/remotes/origin/*` 為前置物件，本機過期的 remote-tracking ref 會讓 pod 端驗證失敗（標籤只顯示 bundle 驗證失敗）；建立快照與 `afterTurn` 的本機讀取是同步的，大工作樹會卡住事件迴圈；超過檔案數／大小上限只回泛用失敗；pod 端 `head -c` 截斷超大 bundle 時錯誤以 bundle 驗證失敗出現；工作樹內未追蹤的巢狀 git repo 會變成空目錄；pod 沒有 agy settings 檔時 agy 角色派不出去（agy 信任寫入確定失敗即中止，與 PR 階段 reviewer 只記錄後繼續不同）；pod 目錄只以 key 區分、不含角色，同一 task 前一個 remote 角色被保留後，後續 remote 角色會因「快照目錄已存在」失敗，需人工清理。只有單元測試，**未做實機驗收**。

### 卡片角色 machine／agent／model（2026-11-10，ISSUE-138，已修正、待驗收）

`roles: {implement: "local:claude:sonnet", reviewer: "local:agy"}` 為一層 inline map；只接受 implement、diagnose、review、verify、reviewer、fixer。每個值是 machine:agent:model[:level]，先拆前兩個冒號；剩下的最後一個冒號之後若是已知的推理強度（minimal、low、medium、high、xhigh、max、ultra）就拆成 level（ISSUE-229），其餘情況整串是 model（舊卡的含冒號 model 照舊）；省略段落不約束該維度。model 要寫 CLI 認得的 slug（例如 gpt-6.2-astra），不是顯示名稱（GPT-6.2-Astra）：用 ChatGPT 帳號的 codex 會以「model is not supported」拒絕顯示名稱（ISSUE-229，2026-11-27 實機確認）；bridge 目前不檢查寫法，只比對 profile 的 model 字串。level 同 model 是允許清單：`agentProfiles[].level`（新欄位，驗證時換成該 CLI 的啟動參數併入 args：codex 為 `-c model_reasoning_effort=<level>`、claude 與 agy 為 `--effort <level>`、pi 為 `--thinking <level>`，其他 CLI 設 level 會拒絕）必須等於卡片的 level，沒有符合的 profile 就拒絕並說明要在 agentProfiles 加 level；卡片沒寫 level 不限制。空／重複／未知角色、非字串拒絕；未宣告 roles 時既有行為完全不變。有 roles 的 card assign 必須 --coding；每個已派出的角色都受約束，不能用非 coding assignment／Lead synthesis 繞過。

本卡 machine 範圍由 Lead 決定為「宣告＋驗證＋local 強制執行」。未知 machine 報不存在；remote 只開放 reviewer 與 task 內 diagnose／review／verify（見「遠端卡片 reviewer」與「task 內 remote 唯讀角色」），其餘在撿卡前拒絕，不 fallback 到 local。agent／model 必須有同 kind 已開放配置 profile；model 是管理者允許清單，不保證供應商可用。沿用選中 profile 的 modelFlag／args，不猜參數；新流程禁止 resume／session 綁定及 model 覆寫。agy、pi 均需 implementation／review opt-in；符合條件的 profile 可供六種卡片角色使用，無宣告卡的 roster 不變。

完整語法、預設、快照與拒絕契約見 docs/card-role-assignment.md。autopick／manual assign 開 workspace／worktree 前驗證所有角色，task 開始凍結約束與候選；review／fix／loop 每輪重新驗證。Lead prompt 帶指定；整份計畫先以 coding.role 核對，不符即 plan_rejected、零 acquire。每個指定 assignment 新 session、不重用不同 model 的 binding，readiness 後及送 prompt 前核對實際身分；未知 model 的既有 session 不能滿足指定。保留 Team codex／agy 既有延後 session 驗證。

card review／fix／loop 的 CLI agent 與卡片指定衝突時開 pane 前拒絕；autopick 在卡片有 `roles` 宣告時不再傳 `--agent` 給 `card loop`，使未宣告 `reviewer` 時的來源記為 `default` 而非 `CLI`，且預設 reviewer 改由 `chooseReviewerKind`（偏好順序 `claude`、`codex`、`agy` 中第一個與作者不同者）決定——因此 `agy`／`pi` 當 Lead 時，有 `roles` 但未宣告 `reviewer` 的預設 reviewer 為 `claude`（無 `roles` 卡維持由 `reviewerFor` 傳 `--agent codex`）。每輪新 pane、禁止 resume，已知作者同 session 拒絕。無 roles 保留舊 best-effort；有 roles 的 Worker／reviewer／fixer 在送 prompt 前 strict 寫 role_assigned，失敗不送並清理可核對 owned terminal 的 pane。v2 保留舊摘要前綴，以 cr、s、ss、me 編碼 codingRole、source、三維 selectionSources、modelEvidence；assignmentId 由 role alias 還原，不重複印；不印 profileId。完整合法最長值仍≤300字，不提高限制、不截斷 model；hash 納入新 metadata，舊事件不改。事件表示身分已準備，不代表已送 prompt／成功完成。

壞卡不經正常卡片帳本：獨立 `.role-rejections/<id>.json` 持久診斷、card show 可查。autopick 掃描只對可確認可信 filename／唯一嚴格 id、`ready` 與已選用 autopick 專案（`projects`／`project`）的壞卡建立 `.role-rejections` 帳本並通知；無法確認 `ready`＋`opt-in`（如超限、symlink、不可讀、header 無法讀出有效 `ready`／`projects` 或未選用專案）時掃描直接跳過、不建立角色拒絕帳本也不通知，由既有 `CardStore` 解析診斷（`card list`／`card show`／`herdr-card-check`）回報（已確認 `ready`＋`opt-in` 後缺可信路由，或直接呼叫 `recordMalformedRejection` 時，保存 `no_trusted_route`、不推測路由）。不重寫壞卡。寫入失敗掃描重試、通知 pending 續試（含重啟），sent 去重；送達不確定或 sent 寫失敗可重複。最終通知移除卡片標題原文，只保留受驗證的卡片 id、固定事件／分類標籤與必要受驗證 PR URL。

實機驗收仍須 merge、重啟後三張測試卡與 pane model 證據，見 ISSUE-138；未完成不得標已驗收。


ISSUE-138 r1 修正契約（2026-11-10，仍待實機驗收）：profile.model 省略時允許 CLI 預設的可觀察 model，保留值並標 observed；只有明確配置 model 才要求相等。fresh Worker cleanup 區分派工前失敗／確認完成（可關閉 owned terminal）與執行中 blocked／逾時／送達不明（保留 pane／session，由既有任務停止／清理處理，問題可回覆續接）。每次實際 prompt 嘗試前重新驗 terminal／session／model，包含 agent_not_ready 重試；beforeDispatch 事件仍只一次。角色拒絕只適用 ready 且 autopickFor 政策選用的 eligible 卡；draft／done／未 opt-in 卡不記事件不通知。壞卡 Agent 通知與正常 notifier 共用完整選單檢查，兩次送前核對，且讀畫面後再確認身分／狀態。文件 roles 範例必須是 parser 可讀的單行 inline map，以 prettier-ignore 保護並由回歸測試解析。

### 卡片預設 Lead、角色與 profile default（2026-11-30，ISSUE-231，REQ-20261130-default-role-config，已修正、待實機驗收）

- `config.json` 選填 `cardDefaults: { lead?: "<machine:agent:model:level>", roles?: { implement, diagnose, review, verify, reviewer, fixer } }`，沿用與卡片 frontmatter 相同的四段字串與驗證規則（`parseLead`／`parseCardRoles`）；未知鍵或不合法值於載入設定時拒絕。
- `agentProfiles[]` 新增選填布林欄位 `default`：每個 `kind` 至多一個 profile 可設為 `default: true`，重複宣告或非布林於載入驗證時拒絕。當卡片或 `cardDefaults.roles` 的某角色只指定 `agent`（省略 `model` 與 `level`）且該 `kind` 存在已開放給該角色且允許目標 machine 的 `default: true` profile 時，自動繼承其 `model` 與 `level`（本機與共用 `agentProfiles` 的遠端角色皆適用，避免 Worker 誤用高耗模型或高 level）。若預設 profile 不允許目標 machine，角色保留省略的 model 與 level，再從合格的 profile 選擇。
- 有效 Lead 優先序為：`card.lead`／`card.leadSpec` > `config.json` `cardDefaults.lead` > `policy.yml` `autopick_lead` 第一項（仍須通過 `policy.yml` 的 `autopick_lead` 與 `leadGate` 守門）。本機 Lead 若省略 `model` 與 `effort` 且該 `kind` 有允許 `local` 的 `default: true` profile，亦自動套用其 `model` 與 `level`；手動 `card assign --worktree` 亦只套用允許 `local` 的預設 profile 啟動參數。
- 本機 Lead 指定 `model`／`effort` 時，由 `preflightLead` 依 `agentProfiles` 允許清單驗證並產生啟動參數（`leadLaunchArgs`）傳入 `worktree` 與 `readonly` Lead 啟動流程；找不到符合 `model`／`level` 的 profile，或同 `model` 有多個不同 `level` 的 profile 且未設 `default: true` 時一律 fail-closed 拒絕，絕不靜默退回無 `level` 啟動。遠端 Lead 僅依 ISSUE-225 支援 readonly 且不含 model／effort（第 4 階段），worktree／PR 支援屬第 3 階段。若已有該 kind 的 profile 且全數不允許目標 machine，Lead 啟動前即拒絕。
- 卡片省略 `roles`（或省略部分角色）且為 coding 任務（非 `mode: readonly`）時，合併 `cardDefaults.roles` 與卡片 `roles`（卡片覆寫預設），於 `card assign` 建 worktree 前預檢並在任務開始時凍結進 `roleSnapshot`；autopick 在有有效角色（含 `cardDefaults.roles`）時不傳 `--agent` 給 `card loop`，避免覆寫預設 `reviewer`。`readonly` 卡片不套用 `cardDefaults.roles`。
- `agy` CLI 補上 `--model`（預設 `modelFlag`）與 `--effort <level>`（`levelArgsFor`），適用於 `agentProfiles`、`agent start`、角色與本機 Lead；`pi` 當時仍無已確認參數維持拒絕。**注意：**`agy` 的 `--model`／`--effort` 及本功能的端到端行為目前僅完成自動化測試，尚未實機啟動驗證。
- `pi` CLI 補上 `--model`（預設 `modelFlag`，顯式指定仍優先）與 `--thinking <level>`（`levelArgsFor`，支援 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，並拒絕非字串與不合法格式：只接受字串、英數字與 `-`／`_`、不得以 `-` 開頭、≤32 字元），適用於 `agentProfiles`、`agent start`、卡片角色（`parseCardRoles`／`parseLead` 僅在明確指定 `pi` 時將 `off` 拆成 `level`／`effort`，省略 agent 或其他 CLI 維持原樣）與本機 Lead；`validateProfiles` 將附加 `level` 旗標後的 `args` 納入 32 項上限檢查，並拒絕 `args` 中與 `level` 相異的 `--thinking`（相同值只保留一組；未設 `level` 欄位的 `pi` profile 中，`args` 的 `--thinking` 只當一般 args 處理），重複驗證不疊加（REQ-20261130-pi-level-support，ISSUE-232，2026-11-30，已修正、待實機驗收）。**注意：**已依本機 `pi 1.3.0`（`pi --help`）與 `wubuntu` `pi 1.6.1` 實測旗標，本機自動化 build／lint／單元測試已通過，但本機與遠端 `pi` 實機啟動及 Discord／Herdr 端到端驗收仍待完成。

### Desktop 中文輸入 launcher（2026-11-12，ISSUE-152）

`scripts/run-herdr-app.sh` 與 bridge 的 run.sh 分開。僅 Linux 且 XDG_SESSION_TYPE=x11 時，以 Python 3 ctypes／libX11 的 XGetSelectionOwner 查 `@server=ibus-herdr` 的實際 owner；owner=0 視為未啟動，不能僅憑 root XIM_SERVERS 的殘留名字重用；查詢失敗拒絕。不存在時以 en_US.UTF-8 啟動獨立 ibus-x11（不帶 --kill-daemon），最多約 5 秒輪詢登記；以使用者擁有的絕對 XDG_RUNTIME_DIR 下 flock 序列化啟動，取得鎖最多等 10 秒。已存在者重用（無法驗證外部同名服務的 locale），不重啟全域 ibus。新 XIM 保持執行，不隨 Desktop 關閉；log 放 runtime directory。成功才以 XMODIFIERS=@im=ibus-herdr 啟動 Desktop，原樣傳 argv；其他 OS／session 直接 passthrough。既有 Desktop 視窗不自動關閉或重啟；使用者需先關閉用舊輸入環境開的視窗。腳本不改設定、不啟動 bridge／Core terminal，也不改 run.sh --core 契約。macOS 不走 X11 XIM，因此此特定轉碼原因不適用；本輪未做 macOS 實機中文輸入驗收。

## Agent quota snapshot (ISSUE-246)

After a build, `scripts/herdr-agent-quota` prints one JSON object. It reads local files and, for configured Codex candidates on remote machines with `cardReview`, runs a fixed read-only Python 3 command over the existing SSH transport. It makes no writes. Bridge config precedence is explicit `HERDR_PLUGIN_CONFIG_DIR`, standalone default, then Herdr plugin config when the standalone file is absent. A config load failure leaves the four local kinds available.

- `generatedAt` is the collection time (ISO UTC). Each item in `entries` has `machine` (local or configured machine ID), `kind`, configured `profiles` (IDs), `status`, `source`, `dataAt` (ISO UTC or null) and `windows`. Group by machine and kind, splitting pi by profile. Local entries cover codex, claude, agy, pi and other configured kinds. For each remote machine with cardReview, include its enabled kinds, even without a matching profile.
- Sources are `codex-rollout`, `claude-quota-cache`, `agy-quota-cache` or `none`. A window contains `name`, `windowMinutes`, `usedPercent`, `remainingPercent` (0–100, null if only an absolute amount is known), `resetsAt` (ISO UTC or null) and `stale`. A window expires at its reset instant or when the observation age reaches its duration. Old numbers remain labeled in JSON. At least one live window gives status `ok` (reason omitted). All expired gives `stale` with reason `all windows stale`.
- Codex inspects `$CODEX_HOME/sessions` (default `~/.codex/sessions`), visiting at most 4,096 directory entries through year/month/day directories, reading at most the last 256 KiB of each of the 32 most recently modified rollout files found. Within those bounds the newest valid token_count quota by **event timestamp** wins, including resumed sessions in older directories. Individual null windows are ignored. Limits, rotation and incomplete lines can hide observations.
- Local Claude and agy read optional 0600 regular cache files up to 64 KiB (paths and opt-in snippets in both READMEs). Linked quota files/directories are skipped. Claude maps five_hour and seven_day to 300 and 10,080 minutes. agy accepts up to eight enabled bucket IDs matching `^[A-Za-z0-9._-]{1,32}$` ending in `-5h` or `-weekly`. Fraction gives a percentage, reset seconds are relative to capture time. Future capture/event times are ignored. Only quota fields and configured candidate IDs enter the report.
- `unknown` has an empty window list, null data time and a fixed reason: `no rollout quota`, `no quota cache`, `invalid quota cache`, `no passive quota source` or `remote reading not implemented`. Local pi with an explicit LM Studio provider or lmstudio/ model has status `not-applicable` and reason `local model, no quota`. Remote Claude, agy and other kinds show `no remote passive quota source`. Remote Codex uses the same traversal and tail caps, skips symlinks, and returns only the event timestamp and numeric `primary`/`secondary` quota fields. The command writes at most 4 KiB to stdout and reads no credential files. Missing quota events produce `no rollout quota`. SSH failure, nonzero exit, malformed JSON, any field outside the output allowlist or oversized output produces `remote quota read failed`. The synchronous collector and the async collector without an SSH executor keep `remote reading not implemented`.
- Coding task start captures an optional summary once for the Lead, including replanning. Each candidate line gives live remaining percentages and data time where available, or a status. Stale windows show no percentage. At most 40 lines and 4,000 characters include an omission notice when truncated and the advice to avoid large assignments on low remaining quota; unknown does not mean insufficient. Read failures allow planning to proceed.
- The async report flags `possiblySharedWith` for same-kind entries whose live windows match name and duration, reset within five seconds and differ in usage by at most three percentage points. The summary flags possible sharing and keeps agy family names separate.

<a name="pre-start-quota-gate"></a>

### 卡片開始前的額度守門（ISSUE-246，REQ-20261216-quota-gate）

- `card assign --coding` 與 coding autopick 在建 worktree 或啟動前檢查 Lead 與合併 `cardDefaults.roles` 後的有效角色。無角色約束時沿用既有 Worker 選擇規則，仍檢查 Lead。有效的 5h 或 weekly 任一剩餘 **低於 20%** 才觸發，剛好 20% 不觸發。原 Agent 額度為 `unknown` 時照常開始，亦不換人。過期或無百分比的視窗不判不足。
- 替代者須符合原角色的 machine、profile 允許清單與能力，兩個視窗均有有效百分比且至少 20%（`unknown` 不算足夠），且不與原 Agent 共用額度（排除同 machine 同種類及判定可能共用者）。自動 Lead 仍受 `autopickLead` 限制。手動指派若沿用 workspace，僅從同 Team 的閒置 Agent 中選。`quota_swap` 記錄並通知本次換派的角色、原與新 Agent、原因及百分比。
- 找不到替代者時不開始，卡片維持 `ready`。記錄 `failed` 並通知角色、Agent、剩餘百分比、重置時間（或未知）及放行方式。同角色、Agent、視窗重置去重。Autopick 同程序內失敗不重試，補上 `quota: ignore` 可重新挑選一次。
- 手動用 `card assign <id> --coding --ignore-quota` 放行一次。營運卡片 frontmatter 的 `quota: ignore` 適用手動與 autopick，匯入會清除此欄。放行保留原選擇，以 `quota_override` 記錄已知不足的角色、Agent 與百分比。額度正常時沿用既有紀錄格式。任務中途換派由 `REQ-20261111-quota-handoff` 追蹤。

**限制**

- Coding 的 `autopick_picked` 移至 `validateJob` 通過額度守門後記錄，提前失敗會缺少此事件。唯讀卡仍由 `onPicked` 記錄。
- 手動與 autopick 未傳 `authorSessions` 給 `evaluateQuotaGate`。Reviewer 與作者的 session 獨立性仍由派工與驗收守門執行。中途換派沿用 `pickQuotaReplacement` 時須傳入此參數。
- agy 每台 machine 合併各模型家族的有效視窗，任一家族的低額度都可觸發守門。agy 的 `3p` 與 Claude／Codex 的額度各自獨立。家族拆分由 `REQ-20261216-agy-quota-per-family` 追蹤。
