# Domain Context

## Team orchestration

- **1:1:N Multi-Agent Task**: One Human, one Discord thread/task context, and N
  Herdr or CLI Agents. The thread has one Lead as the sole formal reporting
  window; Workers execute bounded Assignments and report evidence to the Lead.
- **Team**: The set of Herdr Agents attached to one workspace for
  collaborative work. A Team is scoped to that workspace and does not imply that
  every Agent receives every user message.
- **Lead**: The Team's active Agent at the moment a Team Task starts. The Lead
  plans the work and produces the final synthesis for the user.
- **Participant**: A non-lead Agent in the Team that receives an assigned
  subtask and reports its result to the Lead.
- **Team Task**: One user request submitted to a Team. It has a lifecycle,
  child assignments, and a final synthesis.
- **Assignment**: A bounded child task sent to one Participant. It has one
  owner, an instruction, optional dependencies, and a report.
- **Roster**: The frozen set of Team members and their roles captured when a
  Team Task starts. Changes to the Discord Team affect later tasks, not a task
  already running.
- **Assignment state**: `pending`, `assigned`, `working`, `blocked`, `done`,
  `failed`, or `cancelled` (the scheduler and durable engine share this lifecycle).
- **Team Task state**: `planning`, `running`, `blocked`, `cancelling`, `synthesizing`,
  `completed`, `failed`, or `cancelled`. Synthesis includes direct work and verification.
- **Report**: A bounded, observable result from an Assignment. It is not the
  Agent's hidden reasoning or full terminal history.
- **Synthesis**: The Lead's bounded final report combining Assignment reports,
  including incomplete or failed work.

## Invariants

- A Team belongs to exactly one Herdr workspace and may be used from multiple Discord delivery contexts.
- Team members must belong to the Team workspace; Agents from different workspaces are different Teams.
- Team membership mappings persist across bridge restarts; unavailable panes remain stale and are not dispatchable until Herdr reports them again. `team list` hides missing local workspaces without deleting mappings; remote Teams remain visible conservatively because remote snapshots may be cached or unavailable (ISSUE-178).
- A Team Task has exactly one Lead and zero or more Participants.
- The Lead is selected from the active Agent mapping when the task begins.
- A Team Task never silently changes its Lead or Roster while running.
- Assignment and Synthesis output is posted with Agent, workspace, and pane
  identity.
- Missing, stale, unauthorized, or ambiguous Agent targets fail closed.
- Reports are bounded observed output; hidden chain-of-thought is never shared.
- The first orchestration implementation of `team ask` now asks the Lead for a
  validated Assignment plan, dispatches bounded work through Herdr, collects
  Worker reports, and asks the Lead for synthesis. Phase 1 now persists that same
  lifecycle and reconciles interrupted tasks without redispatch. Interactive
  blocked-Assignment continuation now uses the Phase 2 durable question queue; live acceptance remains pending.

## Pending feature index

- [ADR-0002 營運卡片放 plugin 狀態目錄並記錄流程](docs/adr/0002-operational-cards-in-plugin-state.md)：**已採納（決策），尚未實作。** 營運卡片是 bridge 的流程帳本，放 `<stateDirectory>/cards/`、不進 git；記錄進度、結果與異動專案；部分取代 ADR-0001。`docs/cards/` 與 `docs/card-examples/` 只放範例與設計文件。
- [卡片處理記錄：agy 加入 agent pool](docs/card-runs/REQ-20261106-agy-pool.md)：保留一張卡從寫法（指定做法 vs 目標導向）到 Lead 處理流程與結果的樣本，供日後改進 card 自動化處理流程。含六次嘗試的時間線、修出來的缺口、兩種寫法的差異與 Lead 的診斷報告（[診斷報告](docs/card-runs/REQ-20261106-agy-pool-diagnoses.md)）。
- [Card-to-Merge 追蹤清單](docs/card-to-merge-tracker.md)：**剩餘工作的唯一權威來源**（2026-11-02 建立）。把散在規劃卡、兩份 ADR、兩張需求卡與 ISSUE-052 到 056 的未完成項目編號、排依賴與階段，含驗收債與事件模板提議。清單是規劃，不代表尚未實作的能力可用。
- [ADR-0001 可攜 Markdown 卡片格式](docs/adr/0001-portable-md-cards.md)：**已採納；純函式 `parseCard`、`importCard`、`serializeCard` 與檔案層 `CardStore`（`src/card*.ts`）已實作，但 `CardStore` 尚無呼叫端，bridge 不讀寫卡片；Mantis 匯出／bridge 狀態寫入／Discord 指令尚未實作。** 一卡一檔、受限 frontmatter 子集（不引入 YAML 套件）、匯入強制 `draft`、執行態不進卡片、Mantis 匯出（不呼叫 API）。
- [卡片範例與 Mantis 轉換指引](docs/card-examples/README.md)：三張範例卡（需求、Mantis 單、最小卡）與請 Agent 轉換的規則；範例由測試檢查。另有單檔驗證指令 `scripts/herdr-card-check`（待驗收，ISSUE-054）；bridge 尚不讀取卡片。
- [卡片驅動 Card-to-Merge](docs/cards/REQ-20261030-card-to-merge.md)：**規劃中，尚未實作。** 以可攜 md 卡片（frontmatter）作為需求來源，依專案政策檔（L0 不 push／L1 開 PR／L2 CI 綠後自動 merge）走 worktree → review → test → PR → CI → merge；暫不做 Tracker Adapter。授權止於 merge，不含部署與驗收。

- [需求卡：worktree 隔離](docs/cards/REQ-20261101-worktree-isolation.md)：**規劃中（draft），尚未實作，細節未與使用者確認。** 為每張卡建立獨立 git worktree 與分支；Herdr 0.9.1 內建 `herdr worktree` 指令，語意尚未驗證，「用原生還是自行呼叫 git」是首要待決定事項。
- [本機 Git Coding Workflow](docs/coding-workflow-proposal.md)：首版已接入 `team ask --coding`。同一 scheduler、單一 writer、不同已知 session review、Lead 只讀結案與版本 gate。Review／verify 期間工作樹改變不會留下有效 pass。Lead 直接實作後回派 review、多 writer／worktree 與 GitHub 未做。Live 驗收見 ISSUE-025。

- [ISSUE-013/014 handoff and Herdr delegation methods](docs/team-orchestration-issues-013-014-handoff.md):
  user-provided CLI/A2A approaches, installed Herdr 0.8.0 findings, unfinished
  response-correlation patch, and remaining verification after the user-requested pause.

- [Hook／協定通道提案](docs/hook-transport-proposal.md)：規劃中，尚未實作。以 CLI hook（Claude `Stop`／`PermissionRequest` 等）取得回合結束、最終回覆與權限決定，TUI 留在 Herdr；**screen parser 永遠保留為備用**。各 CLI 能力與待驗證項目見文件。
- [自動拆卡設計](docs/auto-split-plan.md)：**規劃中，尚未實作。** 使用者只寫功能方向與完成定義，由 Planner 拆成子卡（`depends_on`），核准一次後自動做到全部 merge，再整體驗收與補卡；含執行憑證、平行執行（後續階段）、上限與分階段計畫。守門不放寬。前置條件 ISSUE-274 核心路徑已於 2026-12-16 合併並驗收（已滿足）；其餘細節追蹤見 `docs/known-issues.md`。
- [Herdr direct interaction mirror to Discord](docs/pending-features.md):
  explicitly relay direct Herdr prompts and Agent responses to the mapped
  Discord thread to preserve conversation context.

## Project maintenance

- [Herdr Core runtime](docs/herdr-core-runtime.md)：ISSUE-151（2026-11-12），獨立 Core terminal 最小路由、輸入白名單、狀態隔離與 run.sh 雙後端；自動化／唯讀 dry-run 通過；2026-11-12 本機 Linux 實機 `--core` 啟動失敗（設定目錄缺 config.json、Core socket 在 `$XDG_RUNTIME_DIR`）後同日修正 run.sh 缺檔守門與 socket 解析（XDG_RUNTIME_DIR／HC_TERMINAL_SOCKET），不設 HC_SOCKET 的 dry-run 通過；同日 09:57 本機真實 `run.sh --core` 啟動成功（t6），舊 Herdr bridge 已停，Discord 指令往返待使用者驗證。Desktop 中文輸入亂碼另見 ISSUE-152。workspace/Team/card/pool/worktree/handoff 等高階功能在 Core 明確拒絕。

All contributors must follow [AGENTS.md](AGENTS.md), including same-session
issue/spec documentation updates and reopening issues after failed acceptance.
The current issue and verification ledger is [known issues](docs/known-issues.md).

- [main 合併入口稽核](docs/merge-gates.md) 記錄 ISSUE-187 的本機查核、版本證據與線上待查項。
- [本機 git 流程設計](docs/local-merge-flow.md)：**規劃中，尚未實作。** 測試在專案指定的機器跑、通過就本機 merge，bridge 不推遠端，使用者定期用 PR 同步（`protect-main` 採做法 E）；其餘未決問題待使用者決定。
- [ISSUE-187 第二步](docs/known-issues.md#issue-187實作完成後才發現-pr-超過-review-上限流程只停手沒有把切分交回-lead) 記錄每次卡片 writer 交付後、verify 前的 PR diff 預檢與待完成的實機驗收；patch 隔離、autopick 警告及快照暫存語意見 ISSUE-208／209／210。
- 下一步建議側欄 pane（`prompt-suggestions`，ISSUE-262）：在 Herdr TUI 右側開窄欄顯示 1–3 條規則式建議，依目標鎖定與輸入欄空白檢查以 `pane.send_text` 帶入單行文字（不送 Enter）；實作與 Claude／Codex 實測見 [known-issues](docs/known-issues.md) 與 [SPEC](SPEC.md)。

## Console routing

The local bridge console can explicitly select an existing Discord thread with
`thread <ID>` (`threads` lists choices). This persists a reference to the same
thread route, sharing active Agent and Team changes. `thread off` restores the
independent console route. Selecting an Agent keeps the console in conversation mode. Explicit `attach` displays bounded visible terminal snapshots; `watch` displays state changes. Blocked questions remain visible and replyable in every mode.
Controls remain available in every state. Direct Agent-pane mirroring to Discord
is still pending (ISSUE-010). Explicit Team question correlation is implemented; live acceptance is tracked in ISSUE-012.
Herdr backend restart preserves other Agent panes and targets tab 1
within the dedicated workspace named `bridge` (created if absent). Legacy bridge
panes elsewhere must be explicitly migrated/stopped before restart.

Normal startup acquires a local OS-owned IPC lock for the Discord bot before
routing state is read or Discord connects. It prevents duplicate new-version
instances; legacy processes without the lock still require explicit migration.

## Agent profiles and sessions

- [Cross-CLI session handoff](docs/session-handoff.md): portable [skill](skills/handoff-session/SKILL.md), native-history-first recovery and quota checkpoints, including Grok Build via `grok export` or filtered `updates.jsonl`; comparison with bounded Bridge handoff. The standalone skill has no quota watcher and does not make the Bridge runtime decode Grok session files. Bridge Phase 4 uses explicit observations below. Live skill acceptance is tracked in ISSUE-017.

- [Agent Pool and console separation](docs/agent-pool-console.md): 2026-09-18 implementation of per-workspace profile permissions, lazy persistent CLI startup, explicit existing-session binding, session continuity checks, dynamic Lead replanning, and console selection/inspection modes.
- Profiles are definitions, sessions hold CLI context, panes host processes. Removing a profile from a Team does not stop its session. For `--coding`, automatic candidates include claude/codex/pi plus capability-opted-in agy; one profile suffices, with fresh sessions per assignment to preserve independent review (ISSUE-140; live acceptance pending).
- Team roster may contain live mappings and enabled profiles; only selected profiles start. Lead may choose zero Workers. Tasks now have durable state and conservative restart reconciliation; automatic resume is not implemented.

## Team Discussion

[`team discuss`](docs/team-orchestration-spec.md#local-read-only-discussion) is the local read-only peer workflow behind Discord and console. It uses the selected Lead, existing Team peers, fresh Sonnet/Codex/Agy fallback, anonymous critique, quota checks and before/after worktree evidence. See ISSUE-186 for implementation checks and pending live acceptance. Discuss keeps its active state in memory. ISSUE-190 tracks read-only Discord attachments in every discussion round and Lead synthesis. On 2026-11-30, the user confirmed live testing with a text file and an image in the same Discord message. `team ask` still rejects attachments.

## Durable Tasks

[Phase 1 architecture and acceptance](docs/durable-task-engine.md): versioned atomic event journals, frozen task identity, shared Assignment lifecycle, status/cancel commands, restart quarantine and reservation ownership. ISSUE-020 tracks source/test evidence separately from live acceptance.

## Team Questions

[Phase 2 question queue](docs/team-question-queue.md): durable question identities, explicit workspace/task/question replies, original turn continuation, cross-interface deduplication, conservative restart invalidation. Schema v2 reads v1. ISSUE-012 tracks fixture evidence separately from live acceptance.

## Session Handoff Runtime

[Phase 3](docs/session-handoff-runtime.md): persistent checkpoint registry and derived HANDOFF packets, public session adapters, repository acceptance, explicit ownership transfer and continuation. Same local workspace/worktree, operator-attested stopped writers, no live Team roster replacement; restart quarantines rather than replays. ISSUE-021 records tests and remaining live acceptance. Phase 4 builds on these gates; see below.

## Quota / Failover Manager

[Phase 4](docs/quota-failover-manager.md): explicit operator quota observations with TTL and shared-budget groups; ordered frozen candidate policy, quota-triggered checkpoint and operator-confirmed verify/accept/continue chain. Durable intents, no retry/cascade after unknown delivery, restart quarantine, exact session/worktree acceptance. No provider quota watcher or credential/account switching. ISSUE-022 separates source/fixture evidence from pending live acceptance.

## Grok terminal responses

`src/cli-adapter.ts` parses Grok 1.0.46 boxed and completed unboxed answers for Discord fallback and
normalizes terminal text for the shared turn receiver's nonce markers. That parser
is not a Grok transcript reader. Portable Grok session recovery lives in the
handoff-session skill and does not change runtime decoding. [ISSUE-023](docs/known-issues.md)
tracks captured terminal evidence, regression checks and live acceptance.

## Current image/capture checkpoint

[Quota handoff checkpoint](handoffs/20261001T064048Z-image-capture/HANDOFF.md)
records the current Codex session for conditional agy takeover. It is checkpoint-only,
not an ownership transfer or quota monitor. ISSUE-002 tracks image MIME evidence;
ISSUE-003 tracks the typed busy-history → visible response-capture fallback.

## Discord response identity gaps

Single-Agent Discord capture now waits up to 30 seconds when the original Agent
or its known session metadata is temporarily absent, without reading or delivering
unverified output. Only the full original identity can resume capture; explicit
replacements still stop immediately. ISSUE-003/008 track the 2026-10-02 live
failure (new boot conversation, reused Discord thread), fixtures and pending live
acceptance. Thread routing stores pane mappings, not old session IDs.

## Claude compatibility

`src/cli-adapter.ts` now handles Claude model aliases and terminal message gutters
for Discord excerpts and Console/Team nonce frames. It has no Claude native
transcript reader. Claude image delivery uses local file paths; Discord live acceptance remains pending. Claude Code 2.1.289 lacked session metadata before integration installation;
after the user installed it and restarted Claude, Herdr reported a session ID.
Live short-answer prompt and shared turn capture were tested; coding reviewer
and handoff/failover identity gates stay unchanged.
[ISSUE-026](docs/known-issues.md) records synthetic fixtures, live short-answer capture, and pending
Discord delivery and deployment; unknown-session restart detection remains limited.

## pi completion deployment

The pi completion extension must be installed on each machine running pi and loaded
with `/reload` or pi startup; restarting only the bridge does not load it.
On 2026-10-29 the Linux installation lacked this extension, so Discord received
an earlier CLI progress excerpt despite a completed final on screen. The extension
is now installed and reloaded; isolated hook delivery passes, and the user
confirmed Discord finals match the CLI on 2026-10-29. Local Codex and Claude Stop
hooks were also registered and accepted in Discord that day (Codex trust confirmed).
Parser capture without a usable prompt/baseline boundary
remains limited. See ISSUE-045/033 in [known issues](docs/known-issues.md).

## Non-scrolling single-Agent observation

ISSUE-050 tracks a failed first live acceptance (scrolling after completion).
Discord single-Agent baseline, streaming, rewatch, and direct-marker observation
now use visible snapshots only. Hook/transcript finals remain preferred. Off-screen
parser text and markers may be unavailable; explicit read/handoff remain separate.
The second fix still requires runtime deployment and live acceptance.

`agent start`（ISSUE-114）：`src/agent-launch*.ts`；契約見 `SPEC.md`。

ISSUE-108（2026-11-06）：`src/pane-split.ts` 共用建立規則已修正、待實機驗收。
Worker、reviewer／修正者與 `agent start` 只在分割後兩邊 rect 都至少 60 欄、18 列時分割；
同版面無可用 pane 就在同 workspace／cwd 開不搶焦點的新 tab，建立不重試。
一個 tab 最多 2 個 pane（ISSUE-122，2026-11-07，待實機驗收）：tab 內已有 2 個以上 pane（含 Lead、使用者的）就直接開新 tab，並以同一個名稱替新 tab 命名。
不放大既有 pane；Lead 漏處理 prompt 的直接原因仍未確認，亦未增加自動重送。
驗證、部署與剩餘驗收見 `docs/known-issues.md` 的 ISSUE-108。


## Card role ledger

ISSUE-127（2026-11-08，待實機驗收）：新增 role_assigned 固定模板事件，Team 記 Lead 與每個 assignment id 的實際 Worker，card review／fix 記每輪角色身分。card show 依時間顯示完整歷史；舊卡不補寫。契約見 SPEC.md「卡片角色紀錄」，接線設計見 docs/coding-workflow-proposal.md「卡片角色帳本接線」。PR 內文角色摘要未加入；通知與 coding／merge gates 不變。尚未部署或實機驗證。

- [Agent 角色矩陣](docs/agent-role-matrix.md)：2026-11-09 目標是讓 claude、codex、agy、pi 都能扮演所有角色；盤點 28 格現況（13 格無證據）、阻礙與 R0 到 R4 分階段計畫，是計畫不是已達成。
- [ISSUE-130](docs/known-issues.md)：2026-11-09 `autopick_lead` 接受 claude、codex、agy、pi，agy、pi 要先在 config.json 宣告 implementation（開放條件），Lead 啟動等待 working → idle／done；待實機驗收，規劃見 [docs/multi-lead-plan.md](docs/multi-lead-plan.md)。多 Lead 清單與卡片指定 Lead 的後續實作見 ISSUE-132（2026-11-09，待實機驗收），選擇來源寫 role_assigned；一次仍只做一張卡。
- Agent quota snapshot (ISSUE-246): `scripts/herdr-agent-quota`, local sources and coding Lead planning advice. See SPEC.md “Agent quota snapshot”, the READMEs for opt-in statusline caches, and docs/known-issues.md for source evidence and pending live acceptance.
- Usage v1 (REQ-20261106-usage-query, ISSUE-128): `usage [pane-or-profile-id]`, selected-workspace authorization, passive Codex bottom status row and explicit unknown fallbacks; configured profiles and unreachable machines included. No usage commands, quota writes or failover. Contract: SPEC.md “Usage 唯讀快照”; relation to operator observations: docs/quota-failover-manager.md. Real Discord/Herdr/CLI acceptance pending.

## Team first prompt readiness (ISSUE-137, 2026-11-09)

`src/team-turn.ts` retries transient pre-send status failures (`AgentNotReadyError` when the Agent identity matches and its live status is neither `idle` nor `done`) and Herdr `agent_not_ready` for up to 15 seconds, within the turn budget and abort signal, re-verifying full Agent identity on every attempt and failing immediately if the pane is missing, only a shell remains, identity does not match, or the live read fails (ISSUE-288). Successful or stalled prompts are never resent; the only follow-up is a single report resend request when a completed turn has an empty marker frame (ISSUE-238). See [known issues](docs/known-issues.md) for source/tests and pending live acceptance；沒有實機驗證 pi 當 Lead。

ISSUE-253 在共用啟動就緒流程確認 agy 可見輸入框，並在 agy 首次派送 stalled 後持續約 60 秒（可注入）沒有送達跡象時提早回報失敗；claude／codex／pi 不適用。

## Card role assignments

- [遠端卡片 reviewer](docs/remote-card-reviewer.md)：ISSUE-143，基礎層 PR #207＋角色接線 PR #206，未實機驗收。
- [遠端寫入角色（implement／fixer）](docs/remote-write-roles.md)：ISSUE-171，2026-11-18：第 1～3 階段已實作並部署；task 內 implement 成功路徑與兩種失敗路徑（2026-11-19）已在 agy-machine 實機驗收，其他失敗、fixer 的其他失敗路徑與修正後的 push、devbox 的 codex 的 implement 與 fixer 成功路徑（2026-11-19，ISSUE-174 修正後）已通過、devbox 的 pi 的 implement 與 fixer 成功路徑（2026-11-19）也已通過、devbox 上寫入角色的其他失敗路徑尚未實機驗收（ISSUE-176：pi 當 fixer 偶發提示沒送出）（ISSUE-175：遠端 codex 當作者時獨立審查原本會失敗，2026-11-19 已修正並實機驗收，遠端 codex 當 PR 階段 reviewer 於 2026-12-09 修正原始碼、尚未部署與實機驗收）；fixer 成功路徑與「遠端產生符號連結」失敗路徑（2026-11-19，agy-machine）已通過。
- [遠端 Lead](docs/remote-lead.md)：ISSUE-225，2026-12-02：第 1 階段已實作待驗收；第 2 階段 readonly 遠端 Lead、hook-first planning、terminal JSON fallback、斷線不 fallback、lifecycle cleanup 已實作並部署，2026-12-03 實機通過（readonly、遠端 codex Lead 1 個樣本；斷線不 fallback 手動斷線各 1 個樣本；agy 當遠端 Lead 尚未實機驗收；斷線後遠端現場清理有缺口，見 ISSUE-235）；第 3 階段一之一（s3a1）已部署，沙盒實機 1 個樣本通過（作者 pane 關閉後 `card review` 仍可執行，見 ISSUE-225）；第 3 階段一之二（s3a2）已部署，2026-12-07 沙盒實機 1 個樣本通過（作者 pane 關閉後 L2 `card loop` 跑到停在 CI；`card fix` 實機未驗）；s3b、第 4 階段未實作。
- Card 看板 pane（ISSUE-160，2026-11-14）：`herdr-plugin.toml` 的 `card-board` pane，`src/card-board.ts`＋`src/card-board-cli.ts`＋`src/card-board-machines.ts`；支援 Card／Machine 檢視切換與 Machine 列表（ISSUE-163，2026-11-16 已實機驗收）；第四階段 SSH user／host／port 編輯已實作、待驗收（ISSUE-167，2026-11-17），只修改 machines、先備份並原子寫入，重啟 bridge 後生效，狀態仍為執行中 bridge 的觀測；第三階段 A＋B 已實作、待實機驗收（ISSUE-166，2026-11-17）：Machine 檢視 `o` 連線、`x` 斷線（有進行中工作時同一台再按 `x` 強制），經 `src/machine-control-channel.ts` 的 Unix socket＋每次啟動的 token 送到 bridge 的 `HerdrHub`；`src/machine-status-file.ts` 提供最小狀態檔通道，5 秒寫入、15 秒過期，看板每 3 秒重讀 connected／unreachable／未知（ISSUE-164，已實作、待實機驗收）；只編輯 draft 類與已停手的卡，其餘唯讀；支援 PageUp／PageDown 翻頁與 Home／End 跳頭尾（2026-11-16）；待實機驗收。
- [透過聊天室派工給外部 agent：規劃](docs/room-agent-runner-plan.md)：2026-12-15，外部 agent 經 openab-sb 聊天室跑 `npm test`、審查、討論的人工實測結果，與 `hdb-test` 協定草案（固定腳本執行、常駐腳本回答進度、已知環境差異清單；外部 agent 端已端對端試跑），以及 `team discuss` 改用聊天室的評估（不全面取代、建議混合模式）、外部環境會被整台替換對 `hdb-test` 的影響，以及 agent 主動發起訊息的 `team ask` 發想（使用者決定先記錄、不實作）。bridge 端**尚未實作**；環境差異見 ISSUE-263、ISSUE-264。
- [Pod 隔離執行 agent：規劃](docs/pod-isolation-plan.md)：2026-11-13，egress proxy、token manager、tailnet 取捨的分階段規劃，**尚未實作**（第 1 階段由操作者手動套用）；2026-12-04 補 pod 擔任各角色的風險，以及 bridge 移到 agent 主機、由 agent 操作 bridge 的前置條件。2026-12-09 補 openab/auth-proxy 調查（只支援 API key；UID 加 iptables 的網路隔離可借用），pod 公網出站改為未確認（ISSUE-241）。

- [卡片角色指定](docs/card-role-assignment.md)：REQ-20261110-card-role-assignment，2026-11-10 原始碼實作、待驗收（ISSUE-138）。六角色 machine／agent／model 宣告、preflight、Lead 計畫／實際身分守門、fresh session、strict 角色紀錄及獨立壞卡診斷。Lead 決定本卡 machine 只交付 local 強制執行；已配置 remote 明確拒絕，跨機器尚未支援。無宣告卡維持舊行為；merge／重啟後三張實機驗收卡尚未執行。

## Codex startup update menu (ISSUE-141, 2026-11-11)

Lead and fresh/persistent profile Worker readiness use the strict observed update menu matcher and only send `2. Skip`, once, after identity checks. Other blocked UI fails closed. Task/card failure evidence remains durable; live acceptance is pending and the bridge has not been restarted. See SPEC.md and docs/known-issues.md.

ISSUE-152（2026-11-12）：Linux X11／ibus 的中文貼上及獨立英文 UTF-8 XIM 手動 workaround 均由使用者確認有效；`scripts/run-herdr-app.sh` 自動重用／建立 ibus-herdr 再啟動 Desktop，與 run.sh --core 分開。macOS／Wayland 直接 passthrough，macOS 中文輸入未在本輪實測。使用方式見中英文 README。

ISSUE-152 重新開啟（2026-11-12）：launcher 03:43:22Z 實機無法輸入注音，root XIM_SERVERS 有殘留但實際 selection owner=0。readiness 改用 Python 3／libX11 查 live owner；手動方案成功歷史保留，launcher 修正待實機重驗。

ISSUE-152 launcher 第二次驗收（2026-11-12）：使用者確認 live-owner 修正後注音恢復，範圍為本機 Linux X11＋ibus workaround；上游原生 decoder／macOS 中文輸入未驗收。
\n- ISSUE-213：遠端寫入已由 bridge 提交時，card commit 精確核對交付版本後視為成功；端到端 autopick 待驗收。詳見 docs/known-issues.md。\n
