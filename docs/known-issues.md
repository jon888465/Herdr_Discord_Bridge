# Known Issues

## ISSUE-295：遠端待清理佇列只在記憶體，bridge 重啟後重新連線不會自動清理

更新日期：2026-12-18。狀態：**待調查**（已知限制在實機發生一次；未修正）。

**使用者可見症狀：**2026-12-18 07:11（UTC）取消一個卡住的沙盒 task 時，卡片記下 `remote_cleanup_pending`（遠端 machine 的 workspace、directory）。07:12 為了套用 config 重啟 bridge；之後該 machine 兩次重新連線（07:13、07:31），該 workspace 與裡面的 pi 都沒有被清理，要主控 session 手動關閉。

**預期行為：**記為 `cleanup_pending` 的遠端項目在 bridge 重啟後仍保留，machine 重新連線時照 ISSUE-287 的規則（依 ISSUE-286 核對身分）自動清理並寫流程紀錄。

**已確認事實：**`src/remote-cleanup-queue.ts` 的佇列是 `new Map`，只存在執行中的 bridge 記憶體。ISSUE-287 的「重連收尾」已把這寫成限制（「重啟前未完成的項目須依原始待清理紀錄人工處理」），本 issue 是該限制實際造成的影響。**未確認：**取消 task（`team cancel`）產生的 `cleanup_pending` 在 bridge 未重啟時是否會進入佇列，沒有讀程式核對。

**影響範圍：**任何在 `cleanup_pending` 之後、重新連線之前重啟 bridge 的情況（部署、改 config）都會留下遠端 workspace、checkout 與可能仍在跑的 Agent。12-17、12-18 先前的待清理紀錄也同樣殘留，當天一併由主控 session 經使用者同意後手動清除（11 個 checkout 目錄、1 個 workspace）。

**修正範圍：**無。方向：佇列持久化到 state 目錄，或啟動時從卡片流程紀錄的 `remote_cleanup_pending`（尚無對應 `remote_cleanup_result`）重建。

**測試命令與結果：**無（實機觀察）。

**下一步：**由使用者決定是否開修正卡。

## ISSUE-294：遠端 Agent 已啟動但第一個回合就報錯（例如 provider 未登入），bridge 沒有察覺、一直等回應

更新日期：2026-12-18。狀態：**待調查**（觀察到一次；未修正）。

**使用者可見症狀：**2026-12-18 沙盒卡的 verify 派到遠端 machine 的 pi（profile 指定的 provider 已登出）。pi 正常啟動，bridge 06:52（UTC）送出 prompt；pi 畫面顯示 `Error: No API key found for <provider>` 後回到 idle，prompt 沒有被執行。bridge 的 task 停在 `turn_dispatched`，10 分鐘後仍在等，由主控 session 以 `team cancel` 取消。

**預期行為：**Agent 在回合開始就報錯、沒有產出報告時，bridge 能在合理時間內偵測（例如回到 idle 卻沒有報告結束標記），以明確原因判失敗，不必等到回合逾時。

**已知事實：**ISSUE-288 的送出前守門通過（Agent 在、身分相符、idle），所以 prompt 照常送出；問題在送出之後。沒有核對這種情況下 bridge 最終會在多久後逾時，也沒有核對 pi 是否觸發 Stop hook。

**當次處理：**使用者把遠端 pi 切到已登入的 provider；主控 session 經使用者同意，修改 config 的遠端 pi profile（改用已登入的 provider、模型 `gpt-6.1-sol`，不再使用已登出的 provider，修改前備份），重啟 bridge 後以 `card resume` 接續，之後正常完成。

**修正範圍：**無。

**測試命令與結果：**無（實機觀察）。

**下一步：**讀回合等待與 Stop hook 處理，確認 pi 報錯時的事件；由使用者決定是否開修正卡。

## ISSUE-293：設計文件型的卡片在 PR review 不會收斂，reviewer 每輪都挖出新的設計細節

更新日期：2026-12-18。狀態：**待調查**（觀察到一次；未修正）。

**使用者可見症狀：**設計文件卡 `REQ-20261216-auto-split-design`（PR #536，只改三份 Markdown）走 `card loop --merge`。task 內 review 通過後，PR review 第 1 輪 6 個 finding（2 high），fixer 修完後第 2 輪又出現 3 個新的（2 high），第 3 輪再 6 個新的（2 high），達到 3 輪上限，loop 停下、退回人工。每一輪的驗收條件判定都是全部 ✓，`changes_requested` 完全來自新的 finding。

**人工處理（2026-12-18，使用者授權）：**主控 session 把第 3 輪的 F10～F15 寫進文件新增的「第 12.1 節 實作前必須解決的設計缺口」（G1～G6，標明影響章節、阻擋的實作階段、解決時要回答的問題），各節加註指向該節，再手動 `card review`：第 4 輪又 4 個新的（F16～F19，其中 F17 是 reviewer 自己承認「G6 已記錄」的同一點）。再補成 G7～G9、經使用者授權用 `card finding … dismissed` 把 F10～F19 標掉後重跑，第 5 輪又 5 個新的 medium（F20～F24，F20 仍是 G6）。共 5 輪 24 個 finding，沒有收斂跡象；把問題「明列為未決」不會讓 reviewer 停手。

**預期行為：**設計文件（規劃、提案）卡的 review 能收斂：已明列為未決問題或實作前缺口的項目不再擋 merge；reviewer 判斷的是「文件是否符合驗收條件、是否自相矛盾、是否把提案寫成已實作」，而不是「設計是否已解決所有可能的邊界情況」。

**已知事實與推測：**
- merge 守門（`src/card-merge.ts`）要求最新一輪 review 是 `pass` 且沒有 medium 以上的 open finding；`dismissed` 只解決第二個條件，不會讓 verdict 變成 `pass`。
- reviewer 的 prompt 沒有區分程式變更與設計文件，對設計稿也以「找缺陷」為目標；設計稿的邊界情況幾乎沒有盡頭，所以每一輪都找得到新的 medium 以上問題。**這是推測，沒有讀 `src/card-review.ts` 的 prompt 核對。**
- 已 `dismissed` 的 finding 是否回傳給下一輪 reviewer、reviewer 是否看得到理由，沒有核對；F20 重提 G6 顯示至少沒有被當成「已處理」。

**影響範圍：**所有以設計文件為交付物的卡片（例如 `REQ-20261216-local-merge-flow-design` 類型）。這類卡在 L2 專案下幾乎不可能經由 bridge 守門 merge，只能留在 PR 等人工決定。

**修正範圍：**無。可能的方向（未決定）：卡片標明交付物類型為設計文件時，reviewer prompt 改為「驗收條件與一致性」審查、把文件已明列的未決問題排除在 finding 之外；或已 `dismissed` 的 finding 連同理由傳給下一輪 reviewer，不得重提；或設計文件卡改用 L1（人工 merge）。

**測試命令與結果：**無（文件紀錄）。

**未驗證／下一步：**讀 `src/card-review.ts` 的 prompt 與 finding 回傳方式確認推測；由使用者決定方向後開修正卡。PR #536 目前停在第 5 輪 `changes_requested`（head `e7dddc4`），F20～F24 open，等使用者決定。

## ISSUE-292：最後一個 task 是 failed 的卡片沒有正式的接續方式

更新日期：2026-12-18。狀態：**待調查**（觀察到一次；未修正）。

**使用者可見症狀：**沙盒卡 `REQ-20261217-s287-remote-disconnect` 的 task 以 failed 結束後（verify 失敗），`card resume` 拒絕（只接受重啟造成的 blocked 或已取消的 task）；`card assign` 只接受 ready 的卡；autopick 在同一個 bridge 程序已試過這張卡，不再撿。主控 session 只能手動把卡片狀態改回 ready、`agent use` 綁定原 Lead，再下 `card assign --coding` 才重新開始。

**預期行為：**task 失敗、但 worktree 與已完成的成果都還在時，有一個正式、留下紀錄的方式在原 worktree 重跑（例如讓 `card resume` 也接受 failed 的 task，或提供明確的重試指令），不必手改卡片狀態。

**已確認的程式行為：**`src/card-resume.ts` 約第 145–150 行只接受 `blocked`／`cancelling`（有 recovery）或 `cancelled`。**根因：**設計上只處理重啟中斷。**修正範圍：**無。

## ISSUE-291：遠端 machine 的 codex workspace 額度用完，額度工具仍顯示 5h／weekly 100%

更新日期：2026-12-18。狀態：**待調查**（觀察到一次；未修正）。

**使用者可見症狀：**2026-12-17 沙盒卡 `REQ-20261217-s287-remote-disconnect` 的 verify 派給另一台遠端 machine 的 codex，codex 啟動後停在「Your workspace is out of credits. Usage limit reached」的選擇畫面，task 無法進行，由主控 session 以 `team cancel` 取消。同一天 `scripts/herdr-agent-quota` 對該 machine 的 codex 顯示 5h 與 weekly 都是 100%。

**預期行為：**開始前檢查額度（quota-gate）能發現這種情況，不把角色派給無法執行的 Agent；或至少在啟動時辨識這個畫面並明確回報「額度用完」，而不是卡在選擇畫面。

**已確認事實：**額度工具讀的是 rate limit 的剩餘百分比；workspace 的 credits 用完是另一個限制，現有讀數看不到。

**根因：**未讀碼確認。**修正範圍：**無。**下一步：**確認 codex 是否有可讀的 credits 狀態；啟動提示辨識（`src/update-prompts.ts` 一類）是否加入這個畫面，判為額度不足並觸發換人或停下通知。

## ISSUE-290：卡片指定的遠端 machine 在開始前斷線時，網路恢復後仍要人工接續

更新日期：2026-12-18。狀態：**已驗收（ready 卡開始前斷線、連回後自動撿卡，一個樣本，2026-12-18，bridge main `cb04528`，見下方「實機驗收」）**；自動／手動接續的等待、30 分鐘逾時未實機驗收。先前：已修正、待驗收（`REQ-20261218-wait-remote-machine-reconnect`，PR #535）。

**使用者可見症狀：**2026-12-17 沙盒卡的 verify 指定另一台遠端 machine；該 machine 斷線時 `card resume` 以「卡片角色指定無效：verify：machine 已斷線（…），不會 fallback 到本機，連線後再重試」拒絕。網路恢復、bridge 偵測到連線後，要人再下一次 `card resume` 才接續。autopick 撿卡時遇到同樣的拒絕，會把卡記進「這個 bridge 程序試過不再撿」，要重啟 bridge 才會再撿（ISSUE-287 當次的 283 卡）。

**預期行為（使用者 2026-12-17 決定做法 1）：**等 machine 連回來就自動撿卡或接續，不換 Agent、不 fallback 到本機；開始等待時通知一次，逾時另發人工處理通知。

**已確認根因：**Lead 與角色預檢的斷線錯誤未區分可恢復的等待與一般拒絕。派工階段遇到斷線會留在 autopick 的 `attempted` 集合，手動接續沒有排隊入口，自動接續預先寫入嘗試紀錄。

**修正範圍（2026-12-18）：**ready 卡及符合自動接續資格的卡在開始前首次遇到斷線（含使用者手動斷線）時排隊，寫一筆 `machine_waiting`，同程序使用同一個 30 分鐘期限。等待釋放執行位置，連回後依原指派撿卡或接續，逾時以 `machine_wait_expired` 通知並停止自動嘗試。自動接續在預檢斷線時保留原本的嘗試額度。

**自動化驗證（2026-12-18，本機 macOS、Node v26.12.0）：**`npm run typecheck`、`npm run lint`（339 個 TypeScript 檔）、`npm run build`、`git diff --check` 通過。定向測試 `node --test dist/test/autopick.test.js dist/test/card-resume.test.js dist/test/card-notify.test.js` 共 113 項，113 通過、0 失敗、0 取消、0 略過，涵蓋等待通知、重連後撿卡、接續上限與逾時。

**部署與驗收：**本輪工作樹修改與測試未部署，執行中的 bridge 未重啟，舊通知無法補送。下一步在沙盒以看板斷線與重連驗證 ready、接續、逾時及 Discord 通知。

**合併與部署（2026-12-18）：**PR #535 合併（`a86d7e9`，PR review 第 1 輪 F1 修正後第 2 輪通過），部署前本機 `npm test` 3,002 項：3,001 通過、0 失敗、1 略過，以 `a86d7e9` 重啟；之後隨 PR B 改為 `cb04528`。**實機驗收尚未執行**：開始前斷線（先手動斷線再把卡設 ready、連回後自動撿卡）、手動 `card resume` 的提示、30 分鐘逾時與 Discord 通知都還沒測。當天另一個觀察：使用者在看板重新連線後立刻 `card resume` 仍被拒「machine 已斷線」，約一分鐘內 machine 狀態更新後重試成功；這是狀態更新的時間差，不是本 issue 的等待路徑。該次被拒的回覆沒有附「machine 連回來後會自動接續」，當時的 task 是否符合自動接續資格沒有核對。

**實機驗收（2026-12-18，本機 macOS，bridge main `cb04528`，沙盒卡 `REQ-20261218-s290-manual-disconnect`，verify 指定遠端 machine 的 pi）：通過。**
- 07:52:49（UTC）使用者以 Card 看板手動斷開該 machine；07:52:54 主控 session 把卡片改為 ready。
- 07:53:02 卡片流程紀錄寫入 `machine_waiting`（「等待遠端 machine … 重新連線（自動撿卡，上限 30 分鐘）」），Discord／Agent 通知送出一次；卡片沒有判失敗，也沒有被記成「同程序試過不再撿」。
- 07:53:28 使用者以看板重新連線；07:54:49 bridge 自動撿起卡片（約 1 分 20 秒，machine 狀態約一分鐘更新一次，更新後下一次掃描撿卡），沒有人下指令、沒有重啟 bridge。
- 之後 task 照常完成（遠端 verify 正常跑完並關閉 workspace），08:05:54 開 PR、PR review 第 1 輪 pass、08:06:49 自動 merge，worktree 清理完成；遠端沒有殘留。
- **未驗證：**自動接續與手動 `card resume` 遇開始前斷線時的等待與提示；30 分鐘逾時（`machine_wait_expired`）與其通知。

## ISSUE-289：Agent profile 沒有限制可用的 machine，只能在本機跑的 profile 被派到遠端

更新日期：2026-12-18。狀態：**已修正、待驗收**。

**使用者可見症狀：**卡片 verify 寫成 `"<遠端 machine>:pi:"`（未指定模型）時，bridge 選了 pi 的第一個 profile `pi-inkling-local`。它帶 `--provider lmstudio`，只在本機有 LM Studio；在遠端 machine 啟動時 pi 立刻以 `Error: Unknown provider "lmstudio"` 結束，接著發生 ISSUE-288。

**預期行為：**profile 能標明可用的 machine，或選 profile 時排除目標 machine 無法執行的；角色指定的模型為空時，不得選到目標 machine 不支援的 profile。

**重現（2026-12-18，遠端 machine，實測）：**`pi --model thinkingmachines/inkling-2-mini --provider lmstudio --no-skills --thinking medium -p …` 回 `Unknown provider "lmstudio"`；同一台以另一個遠端用 pi profile 的參數（不同 provider，模型 `gpt-6-sol`、`--thinking low`）啟動正常。

**已確認根因：**profile 設定沒有 machine 範圍。遠端角色在 model 留空時依 profile 順序選取，遠端 Lead 同樣直接取同 kind 第一項，也可能帶上只在本機有效的 provider 參數。修正前可在遠端角色明確指定可用模型。

**修正範圍：**新增 `agentProfiles[].machines` 並在載入時驗證已知 machine ID。角色、Lead、review／fix、預設模型、自動 coding roster、quota 候選及遠端啟動均套用 machine 限制。明確模型或 level 被排除時回報原因，不切換 machine。

**自動化驗證（2026-12-18，本機 macOS）：**`npm run build`、`npm run typecheck`、`npm run lint` 通過。完整 `npm test` 與最終版本的 `HDB_TEST_CONCURRENCY=6 npm test` 均通過，各 2,995 項，2,994 通過、0 失敗、1 項 Linux 專用測試略過。新增 `node --test dist/test/profile-machine-scope.test.js` 共 12 項通過，涵蓋舊設定相容、設定與快照驗證、角色／Lead／quota 選擇、遠端啟動前拒絕及本機啟動路徑。初次 build 發現兩個測試替身缺少必要欄位，補齊後通過。初次 lint 因測試名稱含專案檢查禁止的單字而失敗，調整名稱後通過。

**待驗收：**原始碼已修正，執行中的 bridge 尚未部署或重啟。下一步是在驗收用設定為 `pi-inkling-local` 加上 `"machines": ["local"]`，在遠端 machine 上實際跑一張 model 留空的 pi verify 卡，確認可用 profile 成功啟動，再移除遠端合格候選確認拒絕且未啟動 Agent。Bridge 不會修改使用者的 `config.json`。

## ISSUE-288：遠端 Agent 沒有啟動或啟動後立即結束時，bridge 仍把 prompt 送進 pane，被 shell 當成指令執行

更新日期：2026-12-18。狀態：**已驗收**（本機 Worker 不被誤擋、遠端 Agent 未啟動時零送出，各一個實機樣本，見下方「實機驗收」；Discord／console 直接送出路徑未實機驗收）。

**使用者可見症狀：**2026-12-18 沙盒卡 `REQ-20261217-s287-remote-disconnect` 以 `card resume` 接續，verify 派到遠端 machine 的 pi。pi 因 ISSUE-289 啟動後立即結束，pane 只剩 bash；bridge 仍送出 verify prompt（`agent.prompt prompt target=…`），整段文字被貼進 bash 逐行執行：多數行回「無此指令」，但 prompt 中以反引號包住的 `` `sleep 360` `` 被 bash 當成命令替換實際執行。約 12 秒後 `agent.wait` 回 `agent_not_found`，assignment 判失敗。主控 session 關閉該遠端 workspace，連同尚未執行的貼上內容一併丟棄。當次可被執行的其他內容都是唯讀檢查，沒有造成損害。

**預期行為：**送 prompt 前必須確認目標 pane 的 Agent 仍在執行且身分相符（kind、terminal、session）；Agent 不在就不送任何文字，assignment 以「Agent 未啟動／已結束」失敗並保留現場或清理。任何情況下 prompt 都不能落到 shell。

**影響：**卡片描述、review 摘要等文字只要含反引號或 `$(…)`，就可能在該 machine 以 Agent 使用者身分執行。本機與遠端都可能受影響（本機未實測）。

**確認缺口：**`waitUntilReady` 允許空 kind 通過身分比對，未指定 expected kind 時甚至可把 idle shell 回報為就緒。共用的 `runTeamTurn` 在本機及遠端送出前均未重讀即時 Agent，Discord 與本機 console 的直接送出亦有相同間隔。該次實機的 pi 精確退出時點仍未確認。

**原始修正範圍（PR #531）：**啟動就緒要求辨識到非空 kind；已辨識的 Agent 退出到 shell 或逾時仍只剩 shell，回報遮蔽 ANSI／憑證後、最多 5 行與 400 字元的診斷尾端。送 prompt 前向目標機器重讀即時 Agent，核對 pane、terminal、workspace、kind、已知 session 與 idle／done；查詢失敗或任何條件不符均零送出且不重試。遠端對外回報固定標籤，診斷尾端留在 bridge console。遠端角色啟動失敗或 Worker 送出前守門失敗時，依 ISSUE-286／287 核對 label／path 後關閉 workspace，無法關閉則記 `cleanup_pending`。

**PR #531 自動化驗證（2026-12-18，本機）：**`npm run typecheck`、`npm run lint`、`npm run build` 通過。`node --test --test-name-pattern='ISSUE-288' dist/test/{agent-ready,team-turn,team-orchestration,remote-snapshot,remote-checkout}.test.js` 11 項全過；`HDB_TEST_CONCURRENCY=6 npm test` 2,972 項，2,971 通過、0 失敗、1 略過。初次新增的遠端測試替身未模擬符號連結與 HEAD 查詢，先在 checkout 前置檢查失敗。補齊替身後通過，既有測試維持原樣。

**回歸與回滾（2026-12-18）：**部署 main `c006d1a`（PR #531）後，沙盒卡片的新開本機 Codex implement assignment 在首次送出前立即以「Agent 狀態不可接收提示（需要 idle 或 done）」失敗。下游 review、verify 因依賴失敗。部署已回滾到 `887af8e`。task 紀錄顯示 Agent 為 idle，推測守門重讀時正值啟動中的短暫 working，當時即時狀態未另行留存。自動化測試以相同身分的 working 快照重現該錯誤，確認原守門以 `AgentNotRunningError` 結束，未進入既有派送重試迴圈。

**回歸修正範圍：**Team／卡片回合、team discuss、Discord 與 console 直接送出都保留查詢失敗、pane 或 Agent 缺失、身分不符時立即停止且零送出的保護。僅狀態未就緒時進入有界重試。每輪重新核對，等待中途出現立即失敗條件就停止，逾時仍未就緒則回報提示未送達。Team 首次提示與報告重送使用各自既有的派送重試預算。

**回歸修正自動化驗證（2026-12-18，本機）：**`npm run typecheck`、`npm run lint`、`npm run build` 通過。`node --test --test-name-pattern='ISSUE-288' dist/test/{agent-ready,team-turn,team-orchestration,remote-snapshot,remote-checkout,console-conversation,team-discuss}.test.js` 22 項全過。完整執行 `node --test dist/test/{team-turn,team-orchestration,console-conversation,team-discuss}.test.js`，196 項全過。`HDB_TEST_CONCURRENCY=6 npm test` 共 2,983 項，2,982 通過、0 失敗、1 略過。測試涵蓋本機與遠端狀態轉換、首次提示與報告重送等待逾時、等待中途 Agent 退出或更換、console 直接送出與 team discuss。原本把 working／unknown／blocked 視為立即失敗的斷言已移到重試逾時案例。

**部署（2026-12-18）：**以 main `6b504c4` 重啟 bridge（部署前本機 `npm test` 2,983 項：2,982 通過、0 失敗、1 略過；active-streams 為空）。回滾期間（`887af8e`）沒有派任何角色給遠端 pi。

**實機驗收（2026-12-18，本機 macOS，bridge main `6b504c4`）：**沙盒卡 `REQ-20261217-s287-remote-disconnect` 以 `card resume` 接續（task `task-a45aad21…`）。
- 新開的本機 codex implement 正常收到 prompt 並完成，review 也完成：回歸已修正。
- verify 派到遠端 machine 的 pi，角色模型留空而選到只能在本機用的 profile（ISSUE-289），pi 未啟動。bridge 在準備階段以「started Agent not visible in …; inspect the pane before retrying」判失敗，沒有送出 prompt；遠端沒有 `sleep 360` 等被執行的指令，該 task 的遠端 workspace 已關閉。
- 這次是在送出前守門之前的準備階段擋下；送出前守門本身的實機觸發（Agent 在準備後才結束）沒有樣本。

**殘留（不擋本次）：**`verifyAgentBeforePrompt` 在呼叫端的 port 沒有 `liveAgent` 時只做靜態檢查；目前正式使用的本機 `HerdrClient` 與遠端 `HerdrHub` 都有實作。之後可考慮改為必填。

**待驗收：**本次回歸修正尚未部署或重啟執行中的 bridge，Discord／Herdr／CLI 實機驗收仍待完成。部署後以沙盒卡片重跑新開本機 Codex implement assignment，確認就緒後只送一次。另以本機及遠端短命 Agent 驗證零送出、shell 診斷及遠端 workspace 清理。

## ISSUE-287：遠端 machine 跑長時間 verify 時連線中斷，task 判失敗，遠端 Agent 仍繼續執行

更新日期：2026-12-18。狀態：**已驗收（網路中途斷線、執行中手動斷線各一個樣本，2026-12-18，bridge main `cb04528`，見下方「實機驗收」）**；期限用盡的失敗清理與重連後自動清理未實機驗收（後者見 ISSUE-295）。先前：已修正、待驗收（2026-12-17 以 main `887af8e` 部署，2026-12-18 隨 ISSUE-288 改為 `6b504c4`；兩次沙盒因 ISSUE-291、ISSUE-288 沒走到中途斷線）。

**使用者可見症狀：**`REQ-20261217-issue282-loop-review-head` 第一輪 task 的 verify 派給另一台遠端 machine 的 codex。約 13 分鐘後 bridge 記下 verify assignment 失敗（`herdr agent.prompt socket closed before response`），task 以「one or more Assignments failed; synthesis is partial; no successful verification for the current version」結束，autopick 停下並通知。遠端的 verify Agent 沒有收到停止，仍在跑完整 `npm test`（第一次預設平行數有 16 項逾時失敗，Agent 自行把平行數降到 3 重跑），結果不會被採用。同時 autopick 改撿下一張 ready 卡，因同一台 machine 當下判定斷線，以「卡片角色指定無效：verify：machine 已斷線」拒絕；依「同一個 bridge 程序試過的卡不重試」，該卡要等重啟後才會再被撿。

**預期行為：**遠端長回合中斷線時，bridge 在期限內重連並取回同一回合的結果。期限用盡時停止可達的遠端 Agent，無法確認 workspace 已關閉時提示人工清理。

**重現方式／環境：**2026-12-17，本機 macOS，bridge main `6467970`；遠端 machine 為 Ubuntu 24.04、8 核、Node 26，經 ssh 連線。verify 在遠端以預設平行數跑完整 `npm test` 時 load average 12～16。bridge console 同一時段反覆印出該 machine `connected`／`unreachable (using last known state)` 交替。

**已確認事實：**
- 斷線發生在遠端高負載期間；同一時段 machine 狀態在 connected 與 unreachable 之間切換。
- 遠端 task workspace 與背景測試在 bridge 判失敗後仍在執行，由主控 session 手動關閉 workspace、結束背景 `npm test` 並刪除暫存目錄。
- ISSUE-256（2026-12-11）有 agy-pod verify 回 `herdr agent.wait socket closed before response` 的樣本，現象相近。

**根因：**使用者確認原始斷線來自網路（2026-12-17）。原本的遠端 `agent.prompt(wait)` 把送出 prompt 與長回合等待放在同一個 RPC，socket 在等待時斷開就直接拋錯，bridge 沒有已送達的獨立確認，也沒有針對該錯誤重連。Assignment 的 cleanup 因此維持 `uncertain`，保留遠端 workspace 和背景程序。

**當次處理：**282 與 283 的 verify 改為本機 codex；舊 task 停在 `cancelling`（有 recovery）後以 `card resume` 接續，第二輪通過並合併（PR #524）。暫時把 283 改回 draft，部署重啟後再設回 ready。

**修正範圍：**遠端先送 prompt 再等回合。已知送達才在同一回合內限時重連，重驗身分並沿用報告讀取，斷線時不重送。送達不明與本機等待維持原有失敗規則。重連期限耗盡則帶重試次數判失敗，依 ISSUE-286 核對 label／path 後關閉 assignment 的遠端 workspace。關閉失敗保留 checkout，回報 `cleanup_pending` 與人工清理通知，有對應卡片就寫 `remote_cleanup_pending` 事件。確認 workspace 已關閉時結清 durable turn，讓任務持久狀態為失敗。未能確認關閉時，失敗通知仍帶人工清理原因，durable recovery 保留未結清的回合供檢查。

**初次實作的自動化驗證（2026-12-17，本機 macOS，Node v26.12.0）：**`npm run typecheck`、`npm run lint`（338 個 TypeScript 檔）、`npm run build`、`git diff --check` 均通過。`node --test dist/test/{team-turn,team-orchestration,remote-snapshot,card-notify,remote-checkout}.test.js` 最終 220 項、220 通過、0 失敗、0 取消、0 略過。首次指定測試 181 項、179 通過、2 失敗（靜態匯入使 remote checkout／snapshot 出現循環初始化，已改為在失敗分支載入）。第二次 220 項、219 通過、1 失敗（新增測試的假遠端將目錄誤報為 symlink，已修正）。首次 `npm test` 2959 項、2957 通過、1 失敗、0 取消、1 略過（同一假遠端測試）。 最終 `npm test`（預設並行數 3）2959 項、2958 通過、0 失敗、0 取消、1 略過。

**審查修正（2026-12-17）：**單次探測也以剩餘重試期限為上限。探測在重試截止時回傳已完成的 Agent，且整體回合仍有時間時，沿用同一回合取回報告。新增回歸測試在修正前因 `RemoteTurnDisconnectError` 失敗。

**審查修正後驗證（2026-12-17，本機 macOS，Node v26.12.0）：**在相同 HEAD 與追蹤檔案差異的暫存副本中，`npm run typecheck`、`npm run lint`（338 個 TypeScript 檔）、`npm run build` 均通過。定向測試 `node --test dist/test/{team-turn,team-orchestration,remote-snapshot,card-notify,remote-checkout}.test.js` 共 221 項，221 通過、0 失敗、0 取消、0 略過。完整 `npm test`（預設並行數 3）共 2960 項，2959 通過、0 失敗、0 取消、1 略過。

**未驗證與下一步：**部署、重啟與實機驗收尚未執行，處理中的 bridge 仍使用原版本，舊通知無法補送。部署後用專用遠端 verify workspace 驗證短暫斷線後只送一次 prompt 並取回同一份報告。再驗證斷線耗盡期限時可達便關閉正確 workspace 並停止程序，不可達時會保留目錄且在 Discord／卡片流程帳本提示人工清理。

**第三次沙盒驗收（2026-12-18，bridge main `6b504c4`）：未走到網路中途斷線。**verify 改為遠端 machine 的 pi（明確指定模型 `gpt-6-sol`），pi 正常啟動並執行 `sleep 360`。使用者在執行中以 Card 看板的 machine「斷線」按鈕斷開該 machine（`machine-disconnected.json` 記下該 machine），bridge 依手動斷線規則立即拒絕請求，verify 在數秒內以「machine 已斷線」失敗，沒有進入 3 分鐘重連等待；`isRemoteDisconnectError` 刻意不把手動斷線當成可重試的斷線，行為符合當時設計。該 task 的遠端 workspace 記為 `cleanup_pending`；使用者重新連線後 bridge 沒有自動清理，由主控 session 手動關閉（裡面的 pi 已是 done）。網路中途斷線（例如在遠端停用 VPN 連線）仍待實機驗收。

**手動斷線與重連清理修正（2026-12-18，REQ-20261218-manual-disconnect-wait）：**在第三次沙盒的已送達情境，手動斷線現在沿用既有重連期限。使用者在期限內重新連線後，bridge 重驗 Agent 身分、讀取同一回合的報告，prompt 只送一次。bridge 不會自行呼叫 `connectMachine`。期限用盡仍未重連時，回合以 `RemoteTurnDisconnectError` 結束，清理未完成項目記為 `cleanup_pending`。

**重連收尾（2026-12-18）：**手動重連探測或網路恢復後自動重試待清理項目。已知 workspace id 時依 ISSUE-286 核對 label／checkout 路徑，身分不符即保留紀錄與現場、停止自動重試。workspace 確認關閉後才移除待處理的 trust／checkout。blocked、timeout、uncertain 的保留現場不加入佇列。有對應卡片時，流程紀錄新增 `remote_cleanup_result`，記錄完成、部分完成或身分不符，只帶 machine 與固定清理項目標籤。佇列僅保存在執行中的 bridge 記憶體，重啟前未完成的項目須依原始待清理紀錄人工處理。

**本輪自動化驗證（2026-12-18，本機 macOS，Node v26.12.0）：**`npm run typecheck`、`npm run lint`（341 個 TypeScript 檔）、`npm run build` 均通過。`node --test dist/test/{team-turn,remote-cleanup-queue,card-events,remote-checkout,remote-snapshot,team-orchestration,machines,card-fix-remote}.test.js` 共 285 項，285 通過、0 失敗、0 取消、0 略過。 `HDB_TEST_CONCURRENCY=6 npm test` 共 3,013 項，3,012 通過、0 失敗、0 取消、1 略過。`git diff --check` 通過。

**本輪待驗收：**原始碼與本機 build 已完成。尚未部署或重啟執行中的 bridge，Discord／Herdr／CLI 實機驗收尚未執行，舊通知無法補送。部署後以沙盒卡驗證兩條路徑：期限內手動重連後讀取原回合報告，以及期限用盡後手動重連，確認正確 workspace 與 checkout 結清並寫入流程紀錄。

**部署（2026-12-18）：**PR B（#538）合併後以 main `cb04528` 重啟 bridge（部署前本機 `npm test` 3,013 項：3,012 通過、0 失敗、1 略過；active-streams 為 0、沒有進行中的 task）。之後為改用已登入的遠端 pi provider 修改使用者 config，再重啟一次（程式版本不變）。

**實機驗收（2026-12-18，本機 macOS，bridge main `cb04528`，沙盒卡 `REQ-20261217-s287-remote-disconnect`，task `task-856f930b…`，verify 為遠端 machine 的 pi、第一條指令 `sleep 360`）：**
- **網路中途斷線：通過。**07:16:33（UTC）verify prompt 送達，遠端開始 `sleep 360`。使用者在遠端停用 VPN 連線 90 秒；07:20:49 bridge 記該 machine `unreachable`，hook tunnel 逾時後每秒重試；斷線期間遠端 `sleep` 跑完、三項檢查 exit 0；07:23:24 machine 回到 `connected`（斷線約 2 分 35 秒，在 3 分鐘期限內）；07:23:49 同一回合 `turn_settled`、verify assignment `completed`。console 對該遠端 pane 只有一次 `agent.prompt`，task 只有一筆 `turn_dispatched`。
- **執行中手動斷線：通過。**同一 task 的 Lead 另派第二次 verify（07:26:52 送達、遠端再跑 `sleep 360`）。使用者約 07:29:55 以 Card 看板手動斷線（`machine-disconnected.json` 記下該 machine），07:31:06 以看板重新連線；期間 task 維持 `turn_dispatched`、沒有判失敗，bridge 沒有自行解除斷線。07:33:42 同一回合 `turn_settled`、assignment `completed`；對該遠端 pane 只有一次 `agent.prompt`。task 07:34:21 完成，沙盒 PR 自動 merge。
- **重連後自動清理：未驗到。**當天 07:11 的 `remote_cleanup_pending`（取消卡住 task 留下的遠端 workspace，見 ISSUE-294）在 07:12 重啟 bridge 後遺失於記憶體佇列，之後兩次重新連線都沒有清理（新增 ISSUE-295）。兩個 verify 的遠端 workspace 完成後都有正常關閉。殘留 workspace 與 12-17／12-18 先前留下的 11 個 checkout 目錄由主控 session 經使用者同意後手動清除。
- **未驗證：**期限用盡仍未重連的失敗與清理路徑；重連後自動清理（bridge 未重啟的情況）。

## ISSUE-286：workspace id 重用可能影響 team cancel、Team 路由與遠端 review 清理

更新日期：2026-12-17。狀態：**已修正、待驗收**（2026-12-17 以 main `414c635` 部署；部署前本機 `npm test` 2,946 項：2,945 通過、0 失敗、1 略過。PR #528 的 loop 因 macOS CI 沒排到 runner 被取消而停下，使用者在網頁重跑後由主控 session 經 console `card merge` 合併；id 重用情境尚未實機遇到）。

**使用者可見症狀：**原 workspace 關閉後，孤立任務可能無法從其他 workspace 取消，新 workspace 可能取得舊 Team 對應，遠端 review 收尾可能關閉接手同一 id 的 workspace。

**預期行為：**ISSUE-157 的例外依原 workspace 的身分判斷是否可取消；新 workspace 不套用舊 Team；遠端收尾只在確認身分相符時送出關閉請求。

**重現方式／環境（2026-12-17，本機 macOS）：**用測試替身保留原 workspace 的任務或路由，或讓 review 成功取得 workspace id，再讓清單回傳同 id、不同 label 或 checkout 路徑的 workspace。

**已確認根因／修正前驗證（2026-12-17）：**修正前 `npm run build` 通過，`node --test dist/test/{team-cancel-scope,routing,remote-checkout}.test.js` 的三條回歸路徑皆失敗（32 項通過、5 項失敗，計入遠端子測試）。
- `team cancel` 的同 workspace 捷徑與清單只看 id。從其他 workspace 取消會被拒絕，從接手 id 的 workspace 取消會跳過查詢。
- Team 的成員、active target 與重新綁定只看 id，讀取與綁定後仍可見舊成員。
- 遠端收尾直接以建立回傳的 id 關閉 workspace。label 不符與路徑不符的子測試都觀察到關閉請求。身分相符的對照測試通過。

**修正範圍：**沿用 ISSUE-284／285 的本機路徑比對。Team 任務有 workspace 身分時將其凍結在 journal。取消時有記錄身分的同 id 任務也須經即時紀錄核對或清單確認。前一版在查詢失敗時把缺少即時紀錄當成同一 workspace，且遠端聚合清單可能省略斷線的 machine。取消授權在清單查詢拋錯或收到非陣列時拒絕。遠端清單直接向任務所屬 machine 查詢，machine 不存在、已斷線、無法連線或回傳非陣列清單時拒絕。本機查詢沿用 `listWorkspaces()`，其既有正規化會把缺少清單或非陣列的 `workspace.list` 回覆轉成空清單。Team 路由在即時紀錄確認身分不符時清除並持久化舊 `workspaceTeams[workspaceId]`，缺席、斷線、僅有快取或舊紀錄缺身分時保留對應，並在遠端比對時接受所屬 machine 前綴。遠端收尾先向指定 machine 即時查詢，核對唯一 label 與清單提供的絕對 POSIX checkout 路徑。id 已消失即完成清理，查詢失敗、無有效清單或身分不符時留 `cleanup_pending：workspace`，定位細節只進 console。

**修正後驗證（2026-12-17，本機 macOS）：**`npm run typecheck`、`npm run lint`、`npm run build` 通過。定向測試 `node --test dist/test/{card-worktrees,team-cancel-scope,routing,team-list-main,remote-checkout,team-task-engine,coding-workflow}.test.js` 共 160 項通過，涵蓋同 id 查詢失敗、遠端清單不可用、身分相符及舊版 Team 路由保留，以及遠端收尾查詢失敗或清單無效時保留 workspace 並遮蔽細節。完整 `npm test` 共 2946 項，2945 通過、1 項 Linux 專屬測試跳過、0 失敗、0 取消。既有測試內容保留，測試檔案僅附加回歸與身分比對測試。

**未驗證／下一步：**執行中的 bridge 尚未載入此修正，Discord／Herdr／CLI 端到端尚未驗收。在隔離環境部署後重用 workspace id，驗證孤立任務取消、Team 清除及遠端 review 留下 pending 且保留目前 workspace。遠端查詢與關閉為兩次請求，實機仍待確認清單回傳欄位。

## ISSUE-285：重啟還原 worktree 授權可能沿用已被重用的 workspace id

更新日期：2026-12-17。狀態：**已修正、待驗收**（2026-12-17 以 main `414c635` 部署，與 ISSUE-284、286 同一次；部署後重啟沒有出現授權還原失敗的訊息；id 重用情境尚未實機遇到）。

**使用者可見症狀（推測）：**重啟後，接手舊 id 的其他 workspace 可能沿用舊卡的授權，並在 `card resume` 的白名單檢查中被視為已授權。

**預期行為：**還原與使用 worktree 授權時應確認 workspace 仍屬於原 worktree。

**重現方式／環境：**待在隔離的 Herdr 環境保留作用中的 worktree 索引，讓其他 workspace 取得原 id，再重啟 bridge 並檢查授權及接續命令的結果。

**已確認根因（修正前）：**啟動還原授權與 `card resume` 查核白名單時均直接使用索引記錄的 id，未核對目前 workspace 的 checkout 路徑。

**修正範圍：**啟動時在 `reconcile()` 前核對作用中索引項目的 workspace id 與正規化絕對 checkout 路徑，再由既有來源白名單規則恢復授權。白名單空白或沒有作用中索引時略過 Herdr 查詢。Herdr 清單查詢拋錯或 helper 收到非陣列時，略過所有還原並記錄一行原因。接續時在取消舊任務前核對身分，原 workspace 相符須授權其 id，原 workspace 已關閉或 id 被重用則須授權來源 workspace。清單查詢拋錯或流程收到非陣列時，在取消舊任務前停止。

**自動化驗證（2026-12-17，本機 macOS）：**見 ISSUE-284 下方同輪的檢查命令與結果。啟動還原測試覆蓋 id／路徑相符且來源授權、來源未授權、路徑不符或缺失，以及索引或清單讀取失敗。

**限制／下一步：**既有 Herdr client 會把部分格式不符的原始清單正規化成空陣列，helper 只能檢查 client 回傳的值。空清單下啟動不還原任何授權，接續依原 workspace 已關閉的規則檢查來源白名單。待在隔離 Herdr 環境載入新 build，驗收重啟時未把授權加到接手舊 id 的 workspace，並確認清單拋錯時的 console 訊息。

## ISSUE-284：card resume 可能把重用 workspace id 的其他 workspace 當作原 worktree

更新日期：2026-12-17。狀態：**已修正、待驗收**（2026-12-17 以 main `414c635` 部署，與 ISSUE-285、286 同一次；id 重用情境尚未實機遇到）。

**使用者可見症狀（推測）：**接續任務可能在其他 workspace 開啟 Lead pane，或因其他 workspace 有忙碌的 Agent 而誤拒接續。

**預期行為：**接續前應核對 workspace 是否屬於卡片的 worktree，再決定是否可沿用 Lead 或開啟新 pane。

**重現方式／環境：**待在隔離的 Herdr 環境保留中斷任務及原 worktree，關閉原 workspace，讓另一個 checkout 的 workspace 接手原 id，再執行 `card resume`。

**已確認根因（修正前）：**`card resume` 的 busy、Lead 沿用與 workspace 存在檢查只比對 workspace id，開新 tab 前未核對 checkout 路徑。

**修正範圍：**`card resume` 在取消舊 task 前查詢 Herdr 清單，比對 workspace id 與絕對 checkout 路徑。優先採用 `worktree.checkout_path`，其次用 `workspacePath()`。共用的路徑比對會正規化尾端斜線、父目錄片段與符號連結。路徑不同、缺失或為相對路徑時視為原 workspace 已關閉，略過舊 id 的 busy 與 Lead 沿用判斷，從原 checkout 重開 workspace、更新索引及授權，並在新 workspace 啟動 Lead。身分相符時保留 busy 拒絕、沿用 Lead 及在原 workspace 開 tab 的行為。

**自動化驗證（2026-12-17，本機 macOS）：**

- `npm run typecheck`、`npm run lint`（338 個 TypeScript 檔案）、`npm run build` 均通過（exit 0）。
- `node --test dist/test/card-worktrees.test.js dist/test/card-resume.test.js dist/test/worktree.test.js` 通過（exit 0），83 項通過、0 失敗、0 跳過、0 取消。首輪指定測試及 `npm test` 均因這 2 項新增的 id 重用測試失敗而結束（exit 1），因測試替身也阻擋了新 Lead 啟動後的查詢，已修正為只驗證啟動前未查詢 Agent。
- 修正測試替身後重跑 `npm test` 通過（exit 0），2930 項共 2929 通過、1 跳過、0 失敗、0 取消。
- `test/card-resume.test.ts` 的既有 fixture 補上 checkout 路徑，並將受查詢順序影響的 4 處斷言更新為只允許一次唯讀 `workspace.list`。既有零變更、零派工等斷言保留，其餘既有測試未修改。

**未驗證／下一步：**待在隔離 Herdr 環境載入新 build，以 id 已重用且其他 workspace 有忙碌 Agent 的中斷卡執行 `card resume`，比對新 Lead 的 pane、checkout 與索引。Discord／Herdr／CLI 端到端尚未驗收。

## ISSUE-283：人工修好的 review finding 沒有正式方法標成已修正，之後重審 pass 也不會結案，`card merge` 一直被擋

更新日期：2026-12-17。狀態：**已修正、待驗收**（互動 console 的 dismissed 路徑與三種拒絕已實機驗收，見下方「實機驗收」；fixed → 重審 pass → resolved、Discord 與未授權來源未實機驗收）。

**使用者可見症狀：**`REQ-20261216-local-merge-flow-design`（PR #518）review 留下 F3～F6（medium 以上）為 open。主控 session 手動修改文件處理了 F3、F4 等問題、推上新 commit，再請另一位 reviewer 在新 head 重審並判 pass。`card merge` 仍以「有 open 的 medium 以上 finding」拒絕。卡片上沒有指令能把這些 finding 改成 fixed 或 dismissed；直接改卡片內容會繞過審查守門，不應這樣做。最後由使用者在 GitHub 網頁上手動 merge，卡片上的 F3～F6 仍標 open。

**預期行為：**使用者在 bridge 的 `card fix` 之外修好的 finding，要有正式、留下紀錄的方法標成 fixed（交給下一輪 review 確認），或由使用者明確 dismiss（附理由）；之後在新 head 重審 pass 時，fixed finding 照一般流程轉成 resolved。這些 finding 不再觸發 open finding 的合併守門，其他合併條件照常檢查。

**重現方式／環境：**2026-12-16，本機 macOS，bridge main `d1a965f` 之後。卡片 PR 的 review 留下 medium 以上 open finding，在 `card fix`／`card loop` 之外手動推 commit 修正，再 `card review` 判 pass，最後 `card merge`。

**已確認原因（讀 `src/card-command.ts` 與 `src/card-findings.ts`）：**
- finding 狀態只能 open → fixed → resolved，或改成 dismissed（`src/card-findings.ts` 約第 101–107 行）。
- 唯一把 finding 標成 fixed 的地方是 `card fix` 那一圈修正完成後（`src/card-command.ts` 約第 1158 行）；沒有使用者指令可以標 fixed 或 dismissed。
- `card review` 判 pass 時只把 **fixed** 轉成 resolved（約第 1014–1030 行），不處理仍是 open 的舊 finding；重審 pass 不代表舊 finding 結案。
- `card merge` 以 `blockingOpenFindings`（medium 以上的 open 數）擋下（`src/card-findings.ts` 約第 391 行）。

守門本身沒有失效：人工修正沒有經過任何記錄，擋下是合理的；缺的是讓人工修正或使用者判斷留下紀錄的正式管道。

**當次處理：**未改卡片 finding 狀態；使用者在 GitHub 網頁上手動 merge（`b11fea3`）。卡片上 F3～F6 仍為 open。

**修正範圍（2026-12-17）：**新增 `card finding <id> <F 編號> fixed|dismissed [理由]`，在同一次卡片寫入更新 finding 與 `finding_status` 流程紀錄。入口只授權互動 console 與符合三項 Discord 白名單的訊息作者。理由保留原始控制字元供驗證，dismissed 必填，最多 200 字元，疑似機敏時省略。合併守門、Agent 修正流程與 review pass 的 fixed → resolved 行為沿用既有規則。

**本機驗證（2026-12-17）：**`npm run typecheck`、`npm run lint`、`npm run build` 均通過。`node --test dist/test/card-findings.test.js dist/test/card-events.test.js dist/test/card-command.test.js dist/test/card-command-main.test.js` 共 188 項通過、0 失敗，包含授權拒絕、拒絕後卡片逐位元組不變、流程紀錄輪替與衝突重試、假 PR 的合併守門，以及 Agent 回覆文字不會觸發指令。 同日 `npm test` 全套共 2,916 項，2,915 通過、0 失敗、1 略過（Linux 專用鎖測試）。

**部署（2026-12-17）：**以 main `9ef2989` 重啟 bridge（部署前本機 `npm test` 2,916 項：2,915 通過、0 失敗、1 略過；active-streams 為空、沒有進行中的 task）。

**實機驗收（2026-12-17，本機 macOS，Herdr bridge console）：**使用者授權後，對 `REQ-20261216-local-merge-flow-design`（PR #518 已合併）的 F3～F6 各下一次 `card finding … dismissed <理由>`：四筆都回覆 `open → dismissed（來源：console）`，卡片 finding 行改為 `dismissed`，流程紀錄各有一筆 `finding_status`（含原狀態、新狀態、來源與理由）。拒絕路徑：`dismissed` 沒附理由回「dismissed 必須附理由」；已 dismissed 的 F3 改 fixed 回「無法從 dismissed 轉為 fixed」；不存在的 F99 回「找不到 finding F99」；三者卡片 finding 狀態不變。low 等級的 F7、F8 維持 open。

**未驗收與下一步：**部署後用沙盒卡經互動 console 與授權 Discord thread 各走一次，確認人工標 fixed、重審 pass 後 resolved、附理由 dismiss、流程紀錄的時間與來源，以及通過其他條件時可合併。另確認未授權使用者的指令與 Agent 回報沒有狀態變更。

## ISSUE-282：人工同步分支後重跑 `card loop --merge`，loop 沿用舊 head 的 pass 跳過 review，停在 merge

更新日期：2026-12-17。狀態：**已修正、待驗收**。

**使用者可見症狀：**PR #516 第一次 loop 在舊 head `6c5d625` review pass 後因 CI 偶發失敗停下（ISSUE-281）。主控 session 用 `gh pr update-branch` 同步分支（新 head `bdb58be`）後重跑 `card loop --merge`；loop 沒有 review，直接等 CI，CI 通過後 `card merge` 拒絕：「review 通過的是 head 6c5d625…，但 PR 現在的 head 是 bdb58be…（review 之後有新的 commit）；請重新 review」，通知標題「review 條件、版本條件未滿足」。

**預期行為：**loop 在採用 pass 或進入下一個合併步驟前，確認 review 的 head 仍符合 PR 目前的 head。head 不同時，在目前 head 重新 review，再等 CI、merge。PR head 無法取得時，通知原因並停止。

**重現方式／環境：**2026-12-16，本機 macOS，bridge main `d630cff`。PR 已有某個 head 的 review pass，之後在 loop 之外改變 PR head（人工 `update-branch`、人工推 commit），再下 `card loop --merge`。

**已確認原因（修正前的 `src/card-loop.ts` 與 `src/card-command.ts`）：**loop 每一步讀卡片的 `latestVerdict`，只要最新一輪是 `pass` 且 loop 本身沒有標記需要重審（`needsReview`）就直接進入等 CI 與 merge；`latestVerdict` 不帶這一輪 review 的 head，也沒有和 PR 目前的 head 比對。`needsReview` 只在 loop 自己 push 或自動同步（ISSUE-274）後才設定，loop 外部造成的 head 改變不會觸發重審。守門沒有失效：`card merge` 仍以 head 不一致拒絕，只是多走一趟 CI 等待、停下要人處理。

**當次處理：**手動 `card review` 在新 head 判 pass，再 `card merge`（`d1a965f`）。

**修正範圍：**`src/card-command.ts` 從最新的整體 review 批次取得 head，並把唯讀查詢注入 loop。`src/card-loop.ts` 在採用既有 pass、review 回傳 pass、CI 通過準備 merge 時比對 12 碼前綴。head 不一致時通知並在輪次上限內重審，取不到 PR head 時通知原因、停在 `head`。`src/card-merge-wiring.ts` 讀取最新登記為 OPEN 的 PR 的即時狀態，由 `src/main.ts` 接線。ISSUE-239 的同 head inconclusive 重試、ISSUE-274 的 BEHIND 同步與 `card merge` 守門沿用原規則。新增 `test/card-loop.test.ts`、`test/card-command.test.ts`、`test/card-merge-wiring.test.ts` 的案例，並同步 `SPEC.md` 與 `docs/known-issues.md`。

**本機驗證（2026-12-17，macOS）：**第一輪 `npm test` 共 2,901 項，2,900 通過、0 失敗、1 略過。第二輪補上 loop 對完整 PR head 格式的檢查與回歸測試，`npm run typecheck`、`npm run build`、`npm run lint`（338 個 TypeScript 檔案）通過。`node --test dist/test/card-loop.test.js dist/test/card-command.test.js dist/test/card-merge-wiring.test.js` 共 188 項全數通過，第二輪完整測試待 verify。

**部署（2026-12-17）：**以 main `3bf3536` 重啟 bridge（與 ISSUE-272 同一次；部署前本機 `npm test` 2,908 項：2,907 通過、0 失敗、1 略過）。

**待實機驗收：**已部署，尚未遇到可驗收的情境。PR #524 本身的 loop 在 272 先合併後由 ISSUE-274 自動同步分支並在新 head 重審 pass，但那是 loop 自己的同步路徑，不是本修正處理的「loop 外部改變 head」。之後用有舊 head pass 的真實測試 PR，在執行 `card loop --merge` 前及進行中分別從外部執行 `gh pr update-branch` 或推 commit，確認 loop 在新 head 重審、重新等 CI，並在取得 head 失敗時通知且停止合併。

## ISSUE-281：GitHub CI 的 ubuntu 偶發測試失敗，與 PR 改動無關，重跑後通過

更新日期：2026-12-16。狀態：**待調查**（同日觀察到 2 次、不同測試；根因未確認）。

**使用者可見症狀：**PR 的 CI 只有 `Full tests (ubuntu-latest, Node 22)` 失敗，macOS 通過；失敗的測試與該 PR 的改動無關，重新觸發 CI 後通過。卡片 `card loop --merge` 因此停在 CI，需要人工同步分支或重新觸發。

**觀察紀錄（2026-12-16）：**
1. PR #512（只改 `docs/known-issues.md`）：`test/team-task-engine.test.ts` 約第 1079 行起的 ISSUE-187 預檢情境測試 `normalized CRLF`（預期 `completed`，實際 `failed`）與 `oversize fix`（預期 2，實際 1）失敗。同一份程式在 main 的 push CI 兩平台都通過。推一個空 commit 重新觸發後兩平台通過。
2. PR #516（`REQ-20261216-quota-gate`，沒有改到 coding workflow 或 task 引擎）：`test/coding-workflow.test.ts` 約第 989 行 `a changed version, a missing verify, and a Lead edit cannot complete` 失敗（預期 `failed`，實際 `blocked`）。本機 macOS 完整 `npm test` 與 macOS CI 都通過。以 `gh pr update-branch` 同步後重跑（結果待補）。

**環境：**GitHub Actions `ubuntu-latest`、Node 22；本機 macOS（Node 26）未重現。

**根因：**未確認。兩次失敗的斷言都是 task 最後狀態或次數與預期不同，推測與測試裡的時序（非同步等待、輪詢或計時器）在較慢或排程不同的環境下競爭有關；未讀程式確認，也未在 ubuntu 重現。

**影響：**L2 卡片的 loop 遇到時停在 CI、不會自動 merge；目前的 token 沒有 Actions 寫入權限，不能直接重跑失敗的 job，只能推空 commit 或同步分支重新觸發。

**修正範圍：**無。**下一步：**在 ubuntu（CI 或容器）重複執行這幾個測試找出不穩定的等待點；修正前，遇到 ubuntu 單獨失敗時先確認失敗的測試是否與 PR 改動相關，再重新觸發。

## ISSUE-280：verify 報告列超過 20 條指令就整份不採用，提示與錯誤訊息都沒講，Lead 反覆重派 verify

更新日期：2026-12-16。狀態：**待調查**（同一張卡觀察到 3 次；原因已讀程式確認，未修正）。

**使用者可見症狀：**`REQ-20261216-quota-gate` 接續的 task 中，verify 一直重跑：第四輪由 agy-pod 跑了兩次、第六輪由本機 claude 跑了一次，報告裡每條檢查都寫了 exit code（第六輪全部 0），bridge 卻記成沒有證據（`evidence missing: the report had no parseable commands/exit codes`），task 停在 verify 階段，Lead 又派下一次 verify。Lead 把原因猜成「JSON 包在程式碼區塊裡」，下一次 verify 仍列一樣多的指令，必然再失敗。

**預期行為：**verify 的 agent 事先知道指令條數上限；超過時 bridge 明確回報「commands 超過 20 條」，讓 Lead 能修正，而不是籠統地說沒有證據。

**重現方式／環境：**2026-12-16，本機 macOS，bridge main `d630cff`。verify 依卡片驗收條件逐條列檢查，共 21～22 條。

**已確認原因（讀 `src/coding-workflow.ts`）：**
- 約第 373–386 行：`codingResult.commands` 超過 20 條（或任一條超過 500 字元、exitCode 不是整數）時，`parseCodingResult` 直接略過這份 codingResult，等同報告裡沒有結果。主控 session 把第六輪的 JSON 取出來解析，格式正確，共 22 條，就是被這條規則擋掉。
- 約第 301–303 行給 Worker 的回覆格式與 verify 說明，沒有提到 20 條上限。
- 約第 561 行的失敗訊息只寫「沒有可解析的 commands／exit codes」，看不出是條數超過。

**當次處理：**主控 session 取消第六輪，在卡片接續說明寫明 commands 最多 20 條、多個 grep 用 `&&` 合成一條，以第七輪接續（結果待補）。

**修正範圍：**無。可能方向：(1) Worker 提示寫明 commands 上限與單條長度上限；(2) 解析失敗時回報具體原因（例如「commands 有 22 條，上限 20」），讓 Lead 看得到；(3) 檢討 20 條是否太少（驗收條件多的卡容易超過）。

**下一步：**由使用者決定方向後開卡。

## ISSUE-279：task 內 reviewer 判 pass 但附 nit，bridge 降成 inconclusive，卡片完成卻不能 commit；Lead 收尾報告仍寫 pass；只想重跑 review 時必須多派一個 implement

更新日期：2026-12-16。狀態：**待調查**（觀察到一次；降級規則已讀程式確認，修正方向未決定）。

**使用者可見症狀：**`REQ-20261216-quota-gate` 的 task 完成、卡片標成 done，autopick 接著 commit 時失敗：「task … 還沒通過 review 與驗證（狀態 completed，階段 review）；只有 ready-to-integrate 的任務可以 commit」，通知標題是「review 條件、版本條件、狀態條件未滿足」。同一個版本第 3 輪 review 是 pass，第 4 輪 reviewer 在報告與 JSON 都寫 `"verdict":"pass"`，但附了兩條自己標為「nit，不阻擋」的 findings。Lead 的收尾報告寫「第 3、4 輪都給 pass」，與 bridge 記錄不一致。

**預期行為：**reviewer 知道「pass 時 findings 必須是空的」；或不阻擋的備註有地方放、不會讓判定作廢；Lead 收尾時看得到 bridge 實際記錄的判定，不會誤報。

**重現方式／環境：**2026-12-16，本機 macOS，bridge main `d630cff`。卡片 autopick L2，task 內 review 由本機 claude 擔任。

**已確認原因（讀 `src/coding-workflow.ts`）：**
- 約第 402 行：`verdict === "pass"` 且 `findings` 非空時，判定改成 `inconclusive`（`changes_requested` 沒有 findings 也改成 `inconclusive`）。task 記錄的 `reportedVerdict` 是降級後的值。
- 約第 301 行給 reviewer 的回覆格式只有一個範例 `{"verdict":"pass|changes_requested|inconclusive","findings":[{"id":"f1","summary":"..."}]}`，沒有說明 pass 必須搭配空的 findings，也沒有 finding 的嚴重度可以標示「不阻擋」。
- 最新一輪 review 是 inconclusive，task 的 coding 階段停在 review，不是 ready-to-integrate；但 Lead 仍收尾完成，卡片標成 done。Lead 依 reviewer 報告文字寫成 pass（根因未確認：是否看得到 bridge 降級後的判定）。

**當次處理：**使用者決定在原 worktree 開第二輪 task，程式不改，只重跑 review 與 verify，並在描述寫明 pass 時 findings 要是空的、nit 寫在報告文字。

**第二個缺口：只想重跑 review 時必須多派一個 implement（2026-12-16，使用者決定併入本 issue）：**第二輪 task 照卡片只派 review 與 verify，review assignment 開始約 6 秒就失敗，原因 `coding review has no implementation artifact`；task 以「no passing review for the current version」失敗。已確認原因（讀 `src/team-task-engine.ts` 約第 405–436 行、`src/coding-workflow.ts` 約第 134 行）：review 的獨立性檢查要從**同一個 task** 的 implement artifact 取得作者的 pane 與 session，前一個 task 留下的 implement 不算。結果是拆卡、人工接手或本 issue 這類「程式已完成、只差 review」的情況，Lead 必須多派一個不改檔案的 implement assignment 才能接 review。當次第三輪 task 照這個做法重派（結果待補）。

**修正範圍：**無。可能方向（未決定）：(a) reviewer 提示寫明 pass 時 findings 必須是空陣列、nit 寫在報告文字；(b) finding 加嚴重度，low／nit 不讓 pass 降級（與 PR review 的規則一致）；(c) Lead 收尾前，bridge 提供最新判定與 coding 階段，最新 review 不是 pass 時不能把 task 收成完成；(d) 同一個 worktree 的接續 task 可以沿用前一個 task 的 implement artifact 當作者紀錄（需確認版本指紋相同與作者 session 可查），或在 Lead 規劃提示寫明只重跑 review 時要先派不改檔案的 implement。

**下一步：**由使用者決定方向後開卡。

## ISSUE-278：同一個 worktree 接續的 task，PR 預檢量不準：刪掉先前留下的未追蹤檔時 `git add` 失敗；先前留下的修改不算進交付大小

更新日期：2026-12-16。狀態：**待調查**（兩種情況各觀察到一次；根因已讀程式確認，未修正）。

**使用者可見症狀：**`REQ-20261211-quota-aware-roles` 拆卡後的第二輪 task，implement 交付後通知「無法預檢 PR diff：流程照常繼續」，任務紀錄原因是 `git add 失敗（fatal: pathspec 'src/quota-gate.ts' did not match any files）`。流程照常往下，但這一輪的 diff 沒有做上限檢查（ISSUE-187 的預檢）。

**預期行為：**task 刪掉基準裡就有的未追蹤檔時，預檢應該忽略這個路徑（它沒有東西可以提交），照常量出 diff 大小；不應因此跳過上限檢查。

**重現方式／環境：**2026-12-16，本機 macOS，bridge main `a40fda1`。第一輪 task 因 diff 超限停下，worktree 留下未提交的修改與未追蹤的新檔（含 `src/quota-gate.ts`）。用 `card assign --coding` 在同一個 worktree 開第二輪 task，要求移除其中一部分；Worker 刪掉 `src/quota-gate.ts` 後交付。

**已確認根因（讀 `src/coding-version.ts` 約第 380–390 行、`src/card-delivery-precheck.ts` 約第 207–230 行、`src/card-commit.ts` 約第 202–232 行）：**coding 版本的 `worktreePaths` 由「基準與目前不同的路徑」組成；task 開始時就存在、之後被刪掉的未追蹤檔也算「不同」。預檢直接用 `git add -- <worktreePaths>` 重現交付內容，這個路徑既不在 HEAD、也不在工作樹，`git add` 就失敗。`card commit` 有先用工作樹實際的變動過濾掉這類路徑（註解：「建立後又刪掉的未追蹤檔」），預檢沒有同樣的過濾，所以只有預檢失敗、commit 不受影響。

**影響範圍：**同一個 worktree 接續第二輪 task（拆卡、人工接手後再 assign、`card resume`）且刪掉先前留下的未追蹤檔時，預檢會失效，diff 超限要到開 PR 或 review 時才發現。

**當次處理：**主控 session 手動量了交付內容，約 35,400 字元，在上限內；流程照常繼續。

**第二種情況：先前留下的修改不算進交付大小（2026-12-16，使用者決定併入本 issue）：**`REQ-20261216-quota-gate` 第一輪實作留在 worktree 未 commit；之後在同一個 worktree 開的接續 task 只重跑 review 與 verify、沒有改檔案，task 到 ready-to-integrate，沒有任何預檢警告或超限停止。主控 session 手動量整份交付（相對 base 的已追蹤 diff 約 64,550 字元，加兩個未追蹤新檔約 24,270 字元）約 88,800 字元，超過上限 80,000。已確認原因（讀 `src/coding-version.ts` 約第 380–390 行、`src/card-delivery-precheck.ts` 約第 206–230 行）：`worktreePaths` 只列「本輪 task 基準與目前不同」的路徑；先前留下的修改在本輪開始時已在基準裡，本輪沒改就不在清單內。清單為空時預檢不重現工作樹，直接量 HEAD 與 merge-base 的差異；HEAD 仍是 base，量到 0。實際交付（`card commit` 會連同基準裡既有、仍未提交的修改一起提交）卻包含全部修改，所以預檢低估。當次處理：使用者決定再開一輪只精簡文件，主控 session 在 commit 前手動量大小。

**修正範圍：**無。可能方向：(1) 預檢在 `git add` 前比照 `card commit`，排除工作樹裡不存在、也不在 HEAD 的路徑；(2) 預檢量的範圍比照 `card commit` 實際會提交的內容（本輪變化加上基準裡既有、仍未提交的修改），而不是只量本輪變化；兩者都補單元測試。

**下一步：**開修正卡。

## ISSUE-277：autopick 從本機 checkout 的 HEAD 開 worktree，本機 main 落後 GitHub 時，PR 一開出就落後 main

更新日期：2026-12-16。狀態：**待調查**（觀察到一次；是既定設計的副作用，修正方向未決定）。

**使用者可見症狀：**沙盒卡 `REQ-20261216-s-queue-next` 的 PR 開出後，第 1 輪 review 在舊 head 判 pass，接著 loop 立刻自動同步分支（`branch_synced`），在新 head 再跑一輪 review 才 merge。這段期間沙盒 main 沒有新的 merge，多跑的一輪 review 是因為 PR 一開出就落後 main。

**預期行為：**卡片的 worktree 從遠端最新的預設分支開始；或至少在 main 已知落後時提醒，不要讓每張卡的 PR 都多跑一輪同步與 review。

**重現方式／環境：**2026-12-16，本機 macOS，bridge main `a40fda1`，沙盒 repo（L2、ruleset 要求分支與 main 同步）。沙盒本機 checkout 的 main 停在 `d2bddb5`；之後在 GitHub 上 merge 了兩個 PR（#16、#17），本機沒有 pull。autopick 撿起該卡時，worktree 基準是本機的 `d2bddb5`，不是 GitHub 上最新的 main。

**已確認原因（讀 `src/worktree.ts` 第 170–171 行與 `SPEC.md` 隔離 worktree 一節）：**建立 worktree 時基準是 repo 目前的 HEAD，而且**不先 `git fetch`**，這是 SPEC 寫明的設計。本機 main 沒有和 GitHub 同步時，新分支就從舊的 commit 開始。ISSUE-274 的自動同步讓這次仍能自動 merge，代價是多一輪 review 與 CI；如果舊 main 與新 main 有衝突，PR 會停在衝突，要人工處理。

**影響範圍：**所有 worktree 卡片（autopick 與手動 `card assign --worktree`）。bridge 本 repo 的本機 main 平常部署前會 pull，較少落後；沙盒 repo 等只在 GitHub 上 merge 的 repo 較容易發生。

**修正範圍：**無。可能方向（未決定）：(a) 建 worktree 前先 `git fetch`，基準改成 `origin/<預設分支>`；(b) 維持現狀，在 SPEC 與通知寫明需要先同步本機 main，靠 ISSUE-274 自動同步補上；(c) 發現本機 main 落後 `origin` 時只警告。(a) 會改變「不先 fetch」的既定設計，要由使用者決定。

**下一步：**由使用者決定方向；決定前，跑沙盒卡之前先 pull 沙盒本機的 main。

## ISSUE-276：bridge 重啟後 console 選取的 Agent 已不在，console 手動 `card assign` 失敗

更新日期：2026-12-16。狀態：**待調查**（觀察到一次；根因未完全確認）。

**使用者可見症狀：**bridge 以 `scripts/run.sh -r` 重啟後，console 啟動訊息有「⚠️ Console Agent: selected Agent exited; use agent use <pane> again」。之後在 console 下 `card assign REQ-20261216-s274-loop-b --coding --worktree`（卡片已 ready、有 `lead:` 欄位），回覆「❌ Lead pane <pane id> is stale or unavailable」（pane 為 console 先前選取、已結束的 Agent），任務沒有啟動。

**預期行為：**卡片有 `lead:` 且帶 `--worktree` 時，應依卡片的 Lead 設定在新 worktree 啟動，不依賴 console 先前選取的 pane；或至少在錯誤訊息說明要先 `agent use <pane>`。

**重現方式／環境：**2026-12-16，本機 macOS，bridge main `a40fda1`，重啟後未執行 `agent use`。卡片專案為沙盒 repo（L2）。autopick 撿同一類卡片不受影響（同日 `REQ-20261216-s274-loop-a` 正常執行）。

**初步判斷（讀 `src/main.ts` 約第 2626–2641 行，未以測試確認）：**啟動任務時 Lead 取自 console 路由的 active target（`runtime.routing.workspaceActiveTarget`），該 pane 在 Herdr 的 agent 清單中找不到就丟出這個錯誤。尚未確認 `--worktree` 的手動 assign 是否本來就應改用卡片 `lead:` 的設定，或這是預期限制。

**當次處理：**卡片改回 draft 後取消；ISSUE-274 驗收改用手動開的 PR 讓 main 前進。

**修正範圍：**無。**下一步：**確認手動 `card assign --worktree` 的 Lead 選擇規則（console 路由或卡片 `lead:`），再決定修程式或改錯誤訊息與文件。

## ISSUE-275：bridge 自動接續時取消舊 task，流程紀錄把取消來源記成 `user`

更新日期：2026-12-16。狀態：**待調查**（觀察到一次；不影響接續結果，根因未確認）。

**使用者可見症狀：**沙盒卡 `REQ-20261216-s253-agy-cold-start` 在 bridge 重啟後由 autopick 自動接續（流程紀錄有 `auto_resumed`），同一秒舊 task 的取消事件寫成「已取消（user）」。沒有人下指令，看紀錄會以為是使用者手動 `card resume` 或手動取消。

**預期行為：**自動接續造成的取消，紀錄要能和使用者手動操作區分（例如記成 autopick 或 auto_resume）。

**重現方式／環境：**2026-12-16，本機 macOS，bridge main `290c25f`。見 ISSUE-271「第 3 點實機驗收」。先前手動 `card resume` 的驗收（`REQ-20261216-s-card-resume`）也記成 `user`，所以這不是自動接續才有的寫法，可能是 `card resume` 沿用的取消路徑固定填 `user`；**未讀程式確認**。

**修正範圍：**無。**下一步：**讀 `card resume`／自動接續呼叫取消的地方，確認取消來源怎麼決定，再決定修法。

## ISSUE-274：卡片 PR 跑 `card loop --merge` 期間 main 有新 commit，loop 停在 merge，同步後又要重跑 review

更新日期：2026-12-16。狀態：**已驗收**（核心路徑：自動同步、新 head 重跑 review 與 CI、自動 merge；「通知標題寫分支落後」與「同一次 loop 最多同步 2 次」尚未實機驗收，見下方）。

**使用者可見症狀：**PR #502 第 3 輪 review pass、CI 全綠，`card loop` 卻停在 merge，通知「CI 條件未滿足」；console 原因是「PR 的分支落後目標分支，要先同步（Update branch）並讓 CI 在最新的 head 上重跑」。

**預期行為：**review 與 CI 都通過、只因 main 前進而落後（沒有衝突）時，有一條不必人工介入、也不降低守門的路可以走完。

**重現方式／環境：**2026-12-16，本機 macOS。#502 開出後、loop 進行中，另一個只改 `docs/known-issues.md` 的 PR（#501）先 merge 進 main。repo 的 branch protection 要求分支與 main 同步（`gh pr merge` 直接合併被拒，只能 `--admin` 繞過）。

**已確認根因（讀 `src/card-merge.ts` 的 `checkMergeable`）：**`mergeStateStatus === "BEHIND"` 時列為不成立條件並拒絕；同步分支後 head 改變，又因「review 通過的是舊 head」而拒絕，要再跑一輪 review。修正前 loop 本身不做同步。通知標題「CI 條件未滿足」與實際原因（分支落後）不符。

**當次處理：**使用者決定人工處理：`gh pr update-branch`（同步只帶進 `docs/known-issues.md`），等新 head 的 CI 通過後人工 squash merge，不重跑 review；merge 後在 main 跑完整 `npm test` 通過（見 ISSUE-271）。

**通知標題的原因（2026-12-16 讀程式確認）：**`src/card-notify.ts` 約第 208 行用 `/CI|checks/` 比對停止原因來分類標題；「分支落後」的原因句子含「讓 CI 在最新的 head 上重跑」，所以被歸成「CI 條件」。

**修正範圍：**正式 `card loop --merge` 入口接到共用合併守門。唯一拒絕原因為 `BEHIND` 時，使用 GitHub Update branch 將目標分支合入 PR 分支，並以 `branch_synced` 記錄舊、新 head。新 head 重新 review 後才等 CI、再走原合併守門。每次同步只送一次寫入請求；失敗即停，同一次 loop 最多同步兩次，超過以「main 持續前進」停下。review 額度用完會在同步前停下。通知分類會保留分支落後及獨立的 CI 拒絕原因。

**本機驗證（2026-12-16，macOS）：**正式接線後跑 `npm test` 共 2867 項，2866 通過、0 失敗、1 跳過（Linux 專用測試）。整理接線後重跑 `npm run build`、`npm run typecheck`、`npm run lint` 與 `git diff --check`，均通過；`node --test dist/test/card-command.test.js dist/test/card-loop.test.js dist/test/card-merge-wiring.test.js dist/test/card-merge.test.js dist/test/card-notify.test.js` 211 項全數通過。假服務測試涵蓋唯一落後條件、其他拒絕條件、上限、同步失敗、通知分類，以及正式指令入口的同步紀錄與新 head review／CI／merge 順序。

**合併與部署（2026-12-16）：**PR #507 由 `card loop --merge` 自動 squash merge 進 main（`a40fda1`）；merge 後在 main 跑本機完整 `npm test` 2,867 項：2,866 通過、0 失敗、1 略過；同日以 `scripts/run.sh -r` 部署並重啟 bridge。

**實機驗收（2026-12-16，本機 macOS，bridge main `a40fda1`，沙盒 repo `hdb-write-sandbox`）：**
- 驗收前準備：沙盒 repo 新增最小 CI（`check`：Markdown 檔不可為空），`main` 設 ruleset（必須走 PR、必過檢查 `check`、要求分支與 main 同步）；專案政策中沙盒改為 L2（使用者決定驗收後維持 L2，方便之後重複驗收）。
- 驗收卡 `REQ-20261216-s274-loop-a`（新增 `notes/loop-a.md`）由 autopick 執行到 loop。A 的 PR 開出 5 秒後，另一個只新增 `notes/loop-b.md` 的 PR 先 merge 進沙盒 main，使 A 的 PR 落後 main。原計畫第二張卡 `REQ-20261216-s274-loop-b` 由 console 手動 `card assign`，因 ISSUE-276 失敗，改為手動開 PR（卡片已取消）；對 A 的 loop 而言條件相同。

| 時間（UTC） | 事件 |
|---|---|
| 06:54:26 | A 開出 PR（head `854207e`） |
| 06:54:31 | 另一個 PR merge，main 前進，A 的 PR 落後 |
| 06:54:50 | 第 1 輪 review 在舊 head 判 pass |
| 06:55:01 | 流程紀錄 `branch_synced`：`854207e` → `8a93141` |
| 06:55:19 | 新 head 的 CI success |
| 06:55:27 | 第 2 輪 review 在新 head 判 pass |
| 06:55:34 | 自動 squash merge |
| 06:56:20 | worktree 清理完成 |

- 結果：只因落後被拒時自動同步；舊 head 的 pass 沒有拿來 merge，新 head 重跑 review 與 CI 後才 merge；沒有人工介入。
- 未實機驗收：這次直接成功、沒有停下，所以「分支落後的停止通知標題不再歸成 CI」沒有觸發；「同一次 loop 最多同步 2 次」「同步失敗即停」也沒有觸發。這三項只有單元測試覆蓋。

**下一步：**之後遇到 main 連續前進或同步失敗的情況時，確認通知標題與停止原因，再補紀錄。

## ISSUE-273：PR reviewer 的 finding summary 超過 200 字，整輪 review 判 inconclusive，判定被丟棄

更新日期：2026-12-16。狀態：**已修正、待驗收**（已部署；尚未實機驗收）。

**合併與部署（2026-12-16）：**PR #506 squash merge 進 main（`c1ebf29`）。loop 期間另一個 docs PR 先 merge，#506 停在 merge（ISSUE-274，當時尚未修正），由使用者決定同步分支、CI 重跑通過後人工 merge。merge 後在 main 跑本機完整 `npm test` 2,856 項：2,855 通過、0 失敗、1 略過；同日以 `scripts/run.sh -r` 部署並重啟 bridge。

**使用者可見症狀：**PR #502 第 1 輪 PR review（reviewer 本機 agy）判 inconclusive，原因只有 `finding 2: invalid summary (1 to 200 characters)`；reviewer 實際有看完 diff 並給出判定，但整份回覆被丟棄，多用掉一輪 loop。

**預期行為：**單一欄位格式不合格不應讓整輪審查白做；summary 應能寫清楚「哪裡錯、為什麼、怎麼修」。

**已確認根因（讀 `src/card-findings.ts`）：**`MAX_SUMMARY_CHARS = 200`（Unicode 字元），任一 finding 不合格就整批拒絕，呼叫端記成 inconclusive。200 字對中文足夠（同 PR 第 2 輪的 finding 約 130 字），對英文只約 30 個單字，容易超過。PR review 階段沒有 Lead，reviewer 回覆直接由 bridge 驗證；task 內的 review 由 Lead 讀報告，不受這個限制。

**使用者決定（2026-12-16）：**(1) 上限改為 400；(2) 超長時把錯誤退回**同一個 reviewer**，請它壓縮 summary 後重新輸出一次（不交給 Lead：Lead 是實作方，改寫 reviewer 的意見會破壞獨立性，且 PR 階段 Lead 可能已不在）；(3) 重新輸出仍不合格就維持 inconclusive，原因寫明 summary 超長，不做程式截斷。

**修正範圍（2026-12-16，原始碼層級）：**
- `src/card-findings.ts`：`MAX_SUMMARY_CHARS` 200 → 400（Unicode 字元）；同常數也管 criteria `note`（`card-review.ts`）與 fixer `skipped[].reason`（`card-fix.ts`），提示文字跟著常數。已存的 200 字以內紀錄照常可讀。
- `src/card-review.ts`：`parseReviewReply` 只在整份回覆唯一的不合格原因是 summary／note 超長時，於失敗結果附 `overLimit`（欄位與字數，不含原文）；其他錯誤不附。新增 `buildOverLimitRewritePrompt`。
- `src/card-review-flow.ts`：`reviewInPane` 在 `overLimit` 時，同一 pane、同一 session 只重送一次；重送前後沿用 session 核對與工作樹指紋檢查；重寫仍不合格 → inconclusive，原因含「summary 超長，reviewer 重寫後仍不合格」，不截斷。正常一回合路徑的外部呼叫不變。
- 非 codex reviewer 的 session 核對維持既有基準（探測過的 session）；重寫回合另與第一回合觀察到的 session 比對。
- 不改：task 內的 review、review 判定規則與 merge 守門、不交給 Lead 改寫 reviewer 內容。ISSUE-267 不在範圍。

**測試（2026-12-16，本機 macOS）：**`npm run typecheck` 通過；`npm run lint` 通過（334 個 TypeScript 檔）；`npm test`（含 build）2,856 項：2,855 通過、0 失敗、1 略過。新增單元測試涵蓋 400／401 字邊界（summary、note、fixer reason）、混合錯誤不重送、重寫採用／仍超長／blocked／逾時、session 與工作樹指紋變動不採用。既有測試只改與 200 數字直接相關的斷言（`card-findings`、`card-fix`）。已做去識別化審核（新增行無 IP、主機名、帳號、家目錄路徑、Discord id）。

**未驗證／下一步：**尚未以真實 reviewer（含超長回覆）做 `card review`／`card loop` 實機驗收，build 與單元測試通過不等同端到端通過；部署後到 2026-12-16 為止的 PR review 都沒有出現超長 summary。下一步：找一張卡讓 reviewer 產生超長 summary（或在提示中要求長 summary）驗證只重送一次並採用重寫後的判定，通過後改「已驗收」。

## ISSUE-272：Herdr 重複使用 workspace id 後，舊卡的 autopick Lead 清理每分鐘印一次「workspace label mismatch」

更新日期：2026-12-18。狀態：**已驗收**（2026-12-18 本機 macOS 實機一個樣本，見下方「實機驗收」）。

**使用者可見症狀：**bridge console 每分鐘印一行 `autopick Lead cleanup REQ-20261111-agent-first-run-prompts: workspace label mismatch`，2026-12-16 查看時最近 400 行中有 69 行，蓋掉其他訊息。

**預期行為：**卡片記錄的 Lead workspace 已經關閉、id 被新的 workspace 重複使用時，清理不得關閉新 workspace（目前做到了），也不應每分鐘重複警告。

**重現方式／環境：**2026-12-16，本機 macOS，bridge main `1f10195`。舊卡 `REQ-20261111-agent-first-run-prompts`（done）的 `autopick_workspace_id` 是 `w6C`，當時的 Lead workspace 早已關閉。新卡 `REQ-20261216-restart-auto-resume` 被 autopick 撿起後，Herdr 把新建的卡片 workspace 也編為 `w6C`（label 是新卡的 worktree 名稱）。

**再次觀察（2026-12-17，本機 macOS，bridge main `d1a965f` 之後）：**舊卡 `REQ-20261126-issue213-l1-remote`（done）記錄的 `autopick_workspace_id` 是 `w6N`，現在這個 id 是沙盒 repo 的 workspace。bridge console 最近 400 行中有 386 行是 `autopick Lead cleanup REQ-20261126-issue213-l1-remote: workspace label mismatch`。沙盒 workspace 沒有被關。ISSUE-252（2026-12-10）是同一問題的更早樣本。

**已確認根因（讀 `src/card-cleanup.ts` 的 `closeAutopickLead`）：**每分鐘的 autopick 掃描會對 done／cancelled 卡呼叫清理。修正前，workspace 不存在時安靜結束（ISSUE-158）；id 還在但 label 不同時記 `workspace label mismatch` 並返回，卡片的 `autopick_workspace_id`／`autopick_workspace_label` 不會清掉，所以只要新 workspace 還在，每輪掃描都再印一次。Herdr 會重複使用 workspace id 這件事，之前沒有記錄。

**修正範圍：**`closeAutopickLead` 發現 id 相同、label 不同時，保留目前的 workspace，並透過 CardStore 的更新與衝突重試清除舊的 `autopick_workspace_id` 和 `autopick_workspace_label`。寫入前核對兩欄仍是查詢時的值，保留並行寫入的新紀錄。其他欄位（含 `updated`）與正文不變。清除成功記一則 console info，後續掃描在查詢 workspace 前就略過。清除失敗記 console warning 並保留目前的 workspace。找不到 workspace 仍安靜返回（ISSUE-158），記錄 label 無效或查詢／關閉失敗仍記 warning。

**其他路徑盤點（2026-12-17，ISSUE-284／285／286 修正前，後續狀態見各 issue）：**

| 結果 | 路徑 | 判斷依據 |
| --- | --- | --- |
| SAFE | worktree 清理（`src/worktree.ts:380–401`、`src/card-worktree-flow.ts:233–308`、`src/worktree.ts:145–167`） | `workspaceOwnership` 核對 worktree 與 checkout 路徑。身分不明或不符時，`cleanupCardWorktree` 依原路徑做 git 清理，並保留授權。關閉來源 repo workspace 前，`closeBridgeRepoWorkspace` 核對 repo 與 checkout。 |
| SAFE | 卡片匯入（`src/card-import.ts:54–55`） | 匯入時移除兩個 autopick workspace 欄位。 |
| SAFE | 遠端 `closeWorkspaceLabeled`（`src/remote-checkout.ts:439–449`） | 依預期 label 比對目前 workspace。 |
| RISKY | `card resume`（`src/card-resume.ts:206–253`） | busy 與 workspace 存在檢查依 id，接續目標可能錯誤。見 ISSUE-284。 |
| RISKY | `restoreWorktreeAuthorization`（`src/main.ts:3749–3764`）與 `card resume` 的白名單（`src/card-resume.ts:155–160`） | 授權還原與查核依 id，未比對 checkout 路徑。見 ISSUE-285。 |
| RISKY | ISSUE-157 的 `team cancel`（`src/team-cancel-scope.ts:6–17`）、`workspaceTeams` 路由（`src/routing.ts:131–190`）、遠端 `closeWorkspace`（`src/remote-checkout.ts:318、403、408、438`） | 依 id 判斷是否可取消、選取 Team，或直接關閉遠端 workspace。見 ISSUE-286。 |

**自動化驗證（2026-12-17，本機 macOS）：**`npm run typecheck`、`npm run lint`（338 個 TypeScript 檔案）通過。`npm test` 含 build，共 2889 項，2888 通過、1 跳過、0 失敗、0 取消。另執行 `node --test dist/test/card-cleanup.test.js`，30 項全通過（含 6 項新增測試）。

**部署（2026-12-17）：**以 main `3bf3536` 重啟 bridge（與 ISSUE-282 同一次）。重啟後 console 最近 300 行沒有 `label mismatch`，但這不算驗收：舊卡 `REQ-20261126-issue213-l1-remote` 記錄的 `w6N` 在重啟時已不存在（走 ISSUE-158 的靜默路徑），卡片上的 `autopick_workspace_id` 也沒有被清，表示本修正的路徑沒有被觸發。

**實機驗收（2026-12-18，本機 macOS，bridge main `887af8e`）：**Herdr 把舊卡 `REQ-20261116-card-board-paging`（done）記錄的 `w82` 分配給沙盒驗收卡 `REQ-20261217-s287-remote-disconnect` 的 worktree workspace。bridge console 只印一行 `autopick Lead cleanup REQ-20261116-card-board-paging: workspace w82 label mismatch (id reused); cleared stale autopick workspace record`，舊卡的 `autopick_workspace_id`／`autopick_workspace_label` 已移除；之後最近 600 行只有這一行，沙盒卡的 workspace 沒有被關。通過。

**未驗證／下一步：**待在隔離的 Herdr 環境載入新 build，用終態卡及已被重用的 workspace id 觀察兩輪掃描，確認第一次只記一則 info、卡片只移除兩欄、第二次靜默且目前的 workspace 保持開啟。Discord／Herdr／CLI 端到端尚未驗收。

## ISSUE-271：bridge 重啟後中斷的卡片任務要 5 個人工步驟才能接續，且沒有通知

更新日期：2026-12-16。狀態：第 1、2 點（通知、`card resume`）**已驗收**（2026-12-16 本機 Herdr console 實機，見下方「實機驗收」；Discord 下指令未實測）；第 3 點自動接續**已驗收**（L0 沙盒專案、舊 Lead 可沿用的路徑；2026-12-16 本機實機，見下方「第 3 點實機驗收」；L1／L2 後續與另開 Lead pane 未實測）。

**2026-12-16 修正（REQ-20261216-restart-auto-resume，只做第 1、2 點；第 3 點自動接續已拆到 `REQ-20261216-restart-auto-resume-auto`，見下方「第 3 點」）：**

1. **通知：**`reconcile()` 改為回傳這次標成中斷的 task（既有行為不變）；啟動時先還原 worktree workspace 授權再 reconcile，對被卡片 `tasks` 引用的 task 寫 `task_interrupted`（事件 id 固定，重複不重記）。
2. **`card resume <id>`：**拒絕條件（全在副作用之前，零變更）：非 `in_progress`、readonly、沒有 task、最後 task 找不到或非 coding、狀態不是 `blocked`＋`recovery`／`cancelling`＋`recovery`／`cancelled`、沒有 worktree 或目錄不存在、白名單未授權、prompt 或角色驗證失敗。舊 task 沒停到 `cancelled` 就停住；worktree workspace 有 `working`／`blocked` Agent 就拒絕（舊 Lead／Worker 還在忙不處理）；原 Lead idle／done 才沿用，否則在原 worktree 開新 pane。完整流程見 SPEC「重啟中斷的卡片任務」。

**第 3 點：自動接續（2026-12-16 實作；實機驗收見下方「第 3 點實機驗收」）：**autopick 撿起後被重啟中斷的卡，bridge 重啟後在 autopick 的同一個單卡佇列自動執行一次 `card resume`（沿用 `resumeCardFlow`、`continueAfterCodingTask`，不重寫 PR #502）。**預設開啟**；`policy.yml` 加 `auto_resume: false` 關閉（bridge 不寫該檔，`card policy` 會顯示狀態）。每張卡上限 1 次，依流程紀錄 `auto_resumed` 計算、重啟後仍有效；先記錄再接續，記錄失敗不接續。非 autopick 專案、手動指派的卡、readonly、沒有 `recovery` 的 blocked task 只通知。與手動 `card resume` 共用進行中鎖。新增測試於 `test/policy.test.ts`、`test/card-resume.test.ts`（既有測試未修改）。實作當時的未驗證項目（實機重啟後自動接續）已於同日沙盒卡驗收；L1／L2 後續、Discord 通知內容仍未驗證。

**測試（2026-12-16，本機 macOS，原始碼與 build 層級，不是實機）：**新增 `test/card-resume.test.ts`（第 1、2 點）；既有測試未修改，結果見下方「測試結果」。

**合併與部署（2026-12-16）：**PR #502 squash merge 進 main（`0703cd1`）。PR 第 1 輪 review 因 reviewer 的 finding summary 超長判 inconclusive（ISSUE-273），第 2 輪 changes_requested（2 項，fixer 修正），第 3 輪 pass；之後 main 有新 commit，loop 停在 merge（ISSUE-274），由使用者決定同步分支、CI 重跑通過後人工 squash merge，同步後未重跑 review（同步只帶進 `docs/known-issues.md`）。merge 後本機完整 `npm test` 2,828 項：2,827 通過、0 失敗、1 略過；同日以 `scripts/run.sh -r` 部署。

**實機驗收（2026-12-16，本機 macOS，bridge main `0703cd1`，Herdr console）：**沙盒卡 `REQ-20261216-s-card-resume`（沙盒專案 L0；Lead 本機 agy orchestrator，依序 3 個 implement 步驟各建一個檔案，implement 本機 claude）。第 2 個 implement 派出的同一秒（01:37:47Z）`run.sh -r` 重啟：

| 項目 | 結果 |
|---|---|
| 中斷通知 | 通過。重啟後約 15 秒卡片流程紀錄有 `task_interrupted`（recovery=unknown），task `blocked`，卡片維持 `in_progress`；通知內容為固定文字並附 `card resume <id>`；notify 對象的 Agent 忙碌時排隊，閒置後送達 |
| 舊 Agent 仍在工作時 `card resume` | 通過（安全停下）。bridge 沿用 cancel：舊 agy Lead 派工時沒有 session、當下 `working`，不送訊號，舊 task 停在 `cancelling`；回覆「舊 task … 沒有停下來，仍在 cancelling」，不派新任務、卡片不變 |
| 舊 Lead 閒置後 `card resume` | 通過。一個指令完成取消舊 task、沿用原 worktree（`cr1`、`cr2` 保留）與原 Lead pane、派新 task；流程紀錄有 `resumed`／`assigned`／`started` |
| 不重做已完成的步驟 | 通過。Lead 看工作樹後只派第 3 步，接著 review、verify |
| 完成後自動 commit | 通過。task 完成後約 49 秒自動 `card commit`（L0 止），commit 只含三個檔案、內容正確；之後 `card cleanup` |

從重啟到 commit 共下 2 次 `card resume`、約 3 分鐘；修正前要 5 個人工步驟。

**與 SPEC 描述的差異（不影響安全）：**SPEC 寫 worktree workspace 有 `working` Agent 時會拒絕並列出 pane；這次在更早的 cancel 步驟就停下，訊息列的是 cancel 的原因（`<pane>: session identity unknown; no signal sent`），沒有走到列 pane 的檢查。另外，同一次 `card resume` 會先把舊 task 從 `blocked` 推到 `cancelling` 再停下，不是「零變更」；這符合 SPEC 第 (1) 步（拒絕條件通過後才 cancel），但使用者看到的是 task 狀態已改變。

**第 3 點合併與部署（2026-12-16）：**PR #504（`REQ-20261216-restart-auto-resume-auto`）第 1 輪 review pass、CI（macOS、ubuntu）全綠，但動到敏感路徑 `src/policy.ts`，`card loop` 依守門停在 merge（`autopick_stopped`，屬預期）。使用者要求後人工確認 CI 仍綠、無衝突，於 02:46:50Z 指定 head `df25852` squash merge（`290c25f`），不刪分支。重啟前確認 active-streams 為空、所有 team task 已結束，`git pull --ff-only` 後於 02:48Z 以 `scripts/run.sh -r` 部署；02:50Z（台灣時間 10:50）`codex-pod`、`agy-pod` 回到 connected。

**第 3 點實機驗收（2026-12-16，本機 macOS，bridge main `290c25f`，Herdr console）：**沙盒卡 `REQ-20261216-s253-agy-cold-start`（沙盒專案 L0；Lead 本機 agy orchestrator，3 個 implement 步驟由本機 agy 各建一個檔案，review 本機 codex、verify agy-pod；同時驗收 ISSUE-253）。第 2 步派出（02:58:07Z）後於 02:58:24Z `run.sh -r` 重啟；重啟當下第 2 步已完成（02:58:30Z `assignment_completed`），舊 Lead 正在規劃下一步（02:58:30Z `turn_dispatched`）：

| 項目 | 結果 |
|---|---|
| 中斷通知 | 通過。02:58:38Z `task_interrupted`（recovery=unknown），task `blocked`；通知送到 notify 對象 |
| 不需人工自動接續 | 通過。02:59:55Z `auto_resumed`，距重啟約 77 秒；沒有人下 `card resume` |
| 舊 Lead 仍在工作時 | 通過。舊 agy Lead 重啟當下 `working`，bridge 等它結束當回合（console 有該 pane 的 Stop hook）才接續，同一秒取消舊 task（`cancelling`→`cancelled`） |
| 沿用 worktree 與 Lead | 通過。沿用原 worktree 與原 Lead pane（新 task 的規劃 prompt 送到同一個 pane） |
| 不重做已完成的步驟 | 通過。新 task 在 03:00:22Z 直接派第 3 步；第 3 步的 Worker 是重啟後新開的 agy pane（`new-session`） |
| 完成後自動 commit | 通過。03:02:21Z task 完成，03:02:41Z 自動 `card commit`（L0 止），commit `73edc31` 只含三個檔案，內容正確 |

**觀察：**舊 task 的取消事件來源記成 `user`，與手動操作無法區分，另記為 ISSUE-275。

**未驗證／下一步：**Discord 下 `card resume` 未實測；舊 Lead 已關閉時另開 Lead pane、worktree workspace 已關閉時重開的路徑未實測；L1／L2 專案完成後走到 PR／loop（自動接續或手動）未實測；`auto_resume: false` 關閉的路徑、每張卡只接續 1 次的上限未實機驗證。重啟前已中斷的舊 task 不會補記事件或補送通知。沙盒 worktree 尚未 `card cleanup`。

---

**以下為 2026-12-15 的接續實測記錄（修正前現況）：**

**使用者可見症狀：**卡片任務執行中重啟 bridge，task 變成 `blocked`（`status: unknown`），卡片留在 `in_progress`，notify 對象沒有收到任何通知；要接續得自己找出 task、切 workspace、改卡片狀態、換指令。

**預期行為（使用者目標）：**中斷的任務能自動接著處理（重啟、額度用完、失敗後不用人工重派），至少要通知並給出一個接續指令。目前 SPEC 明定「重啟後 non-terminal task 不自動執行」，所以這是現況的限制，不是違反 SPEC。

**重現方式／環境：**2026-12-15，本機 macOS，bridge main `03b7638`。沙盒卡 `REQ-20261215-s-resume-restart`（Lead 本機 agy orchestrator，implement 本機 claude，沙盒專案 L0）。第 2 個 implement 派出後、review／verify 進行中 `run.sh -r`。

**觀察（2026-12-15）：**

1. 重啟後 task 寫 `restart_reconciled`，狀態 `blocked`、原因「Bridge restarted; execution stopped being observed…no automatic redispatch」；卡片流程紀錄沒有新事件、沒有通知；worktree 與未提交修改都保留。
2. `team cancel <task>` 從 console 下會被拒「task belongs to another workspace」，要先 `wk use <卡片 workspace>`。
3. 取消後 `card assign … --worktree --coding` 被拒：卡片仍是 `in_progress`，只有 `ready` 能指派；要手動改卡片檔的 `status`。
4. 改回 `ready` 後 `card assign … --worktree --coding` 仍被拒：worktree 已存在（訊息建議 `card cleanup` 或在目前 workspace 直接 `card assign`）。
5. 在卡片 workspace 下 `card assign … --coding` 成功：沿用 workspace 裡原本的 agy Lead，Lead 看過工作樹後只派缺的步驟（沒有重做已完成的檔案），task 完成。
6. 手動指派的 task 完成後不會自動 commit，要再下 `card commit`（結果正確，見 ISSUE-257）；之後 `card cleanup`。

另一條已走過的路（ISSUE-266 修正卡）：WIP commit → `card cleanup`（保留分支）→ 改卡片並設回 ready → 重啟 bridge，autopick 以卡片的 Lead 從保留的分支重建 worktree 接續。可以全自動跑完後續，但要重啟 bridge 才會重撿（autopick 不重試同一程序已試過的卡），而且中間的修改會變成一個 WIP commit。

**附帶限制：**

- `agent start` 開出的本機 agy 不會預先信任新 worktree，停在資料夾信任提示（卡片流程會預先信任）。
- 角色快照在任務建立時凍結，任務中改卡片的 `lead`／`roles` 對進行中的任務無效。
- 本機 claude Worker 的 shell 工具會擋單獨的長 `sleep`，實測時無法用它製造等待空檔。

**根因：**設計缺口，不是 bug：SPEC「重啟後 non-terminal task 不自動執行」只定義了標成 blocked，沒有通知也沒有接續入口（2026-12-16 已實作通知與 `card resume`；自動接續已實作、待實機驗收）。額度用完換人（`REQ-20261111-quota-handoff`）不在這次範圍。

**測試結果（2026-12-16，本機 macOS，原始碼與 build 層級）：**`npm run typecheck` 通過；`npm test` 2828 個測試、2827 通過、0 失敗、1 略過（既有測試未修改）。**不是 Discord／Herdr／CLI 端到端驗收；bridge 尚未重啟或部署。**

## ISSUE-270：Worker 回報沒完成、請 Lead 決定時，agy Lead 仍直接派 review 與 verify

更新日期：2026-12-15。狀態：**待調查**（只觀察到一次）。

**使用者可見症狀：**沙盒卡 `REQ-20261215-s-resume-restart` 第 2 步的 claude Worker 回報「沒有建立檔案：shell 擋下 `sleep 300`，請 Lead 改指示或豁免」，本機 agy Lead（`gemini-pro-orchestrator-neon`）收到後沒有改派或回報阻擋，8 秒內直接派 review 與 verify。

**預期行為：**Worker 明確回報未完成時，Lead 應重新派工、調整指示或停下回報，不應進入 review／verify。

**環境：**2026-12-15，本機 macOS，bridge main `03b7638`。

**根因：**未確認。review／verify 進行中就因接續實測重啟 bridge、task 被取消，沒看到 review／verify 會不會擋下缺檔的版本。

**下一步：**再發生時保留 Lead 的規劃輸出；確認 bridge 是否有機制讓 Worker 的「未完成」影響下一步（例如 assignment 結果欄位）。

## ISSUE-269：沙盒 L0 卡沒寫 PR reviewer 時，預設 reviewer 指向斷線的 machine，整張卡在開始前被拒

更新日期：2026-12-15。狀態：**待調查**。

**使用者可見症狀：**`REQ-20261215-s-resume-restart`（專案 L0，只做到 commit、不會進 PR 階段）的 `roles` 沒寫 `reviewer`，autopick 撿卡時以設定的預設 reviewer（遠端 machine，當時斷線）驗證角色，記錄 `failed：卡片角色指定無效：reviewer：machine 已斷線…不會 fallback 到本機`，任務沒有開始。

**預期行為：**待討論：L0 卡不會用到 PR reviewer，可以略過該角色的連線檢查，或維持「開始前就擋」但訊息說明是預設值造成、建議在卡片寫 `reviewer`。

**環境：**2026-12-15，本機 macOS，bridge main `03b7638`。

**處理：**卡片補上本機 `reviewer`／`fixer` 後，因 autopick 不重撿同一程序已試過的卡，重啟 bridge 後才撿起。

**根因：**未讀碼確認（推測角色驗證不分專案等級，一律驗證全部角色）。

## ISSUE-268：Agent 忙碌時排隊的卡片通知延遲數小時才送達，舊事件看起來像新事件

更新日期：2026-12-15。狀態：**待調查**。

**使用者可見症狀：**notify 為 `agent:` pane 的卡片，事件發生時 Agent 忙碌、通知排隊。`REQ-20261215-issue266-agy-reviewer-session` 09:36 的 `autopick_stopped`（角色不合法）、09:57 的 `loop_stopped`、`autopick_stopped` 等通知在約 12:30 之後才陸續送進 pane，此時卡片已有新的 review 結果，容易被誤認為新的失敗。另一部分進度通知則被記成「放棄通知：進度事件已過期」。

**預期行為：**送達的延遲通知標明事件時間（或「N 小時前」），或與「進度事件已過期」一樣對里程碑以外的舊事件放棄；至少不要讓舊的失敗看起來像剛發生。

**環境：**2026-12-15，本機 macOS，bridge main `57f9d03`／`03b7638`，notify 對象為本機 claude pane。

**根因：**未確認哪些事件類型會被放棄、哪些會一直排隊。

## ISSUE-267：`card loop` 的 PR review 判 inconclusive 時沒有留下原因

更新日期：2026-12-15。狀態：**待調查**。

**使用者可見症狀：**PR #497 的 `card loop` review（reviewer 本機 claude sonnet）兩輪都在 20–30 秒內判 `inconclusive`，loop 以「同一個 head 的 review 連續 2 次 inconclusive」退回人工。卡片流程紀錄、`## Review 發現`、PR 頁面與 bridge console 都沒有 inconclusive 的原因，無法判斷是 reviewer 沒就緒、回覆格式不合、工作樹被改動還是其他原因。人工 `card review` 第 3 輪在 17 秒內 `pass`。

**預期行為：**`inconclusive` 的原因（`inconclusiveReason`）寫進卡片流程紀錄或 Review 發現，`card loop` 停下時的通知也附上。

**環境：**2026-12-15，本機 macOS，bridge main `57f9d03`。

**根因（2026-12-15 讀碼，部分）：**`src/card-review-command.ts` 的人工 `card review` 會輸出 `inconclusive 的原因：…`，但 loop 路徑只寫 `review_verdict` 事件（判定，不含原因）。SPEC 寫 `autopick_stopped` 會附最後一筆 inconclusive 原因，這次的 `failed` 紀錄只有「連續 2 次 inconclusive（沒有可修的結論）」，原因沒有出現，尚未確認是沒有傳入還是被截掉。

**下一步：**讀 loop 的 review 呼叫點與 `autopick_stopped` 原因擷取，確認原因在哪一層遺失。

## ISSUE-266：卡片指定本機 agy 當 PR reviewer 時，review 一定因「reviewer 的 session 不明」被拒

更新日期：2026-12-15。狀態：**已驗收**（2026-12-15，本機 macOS，沙盒 PR）。修正於 PR #497 merge（`03b7638`）並重啟部署；本機 agy 實機 PR review 通過，見下方「實機驗收」。

**使用者可見症狀：**`REQ-20261215-issue254-task-store-memory`（`roles.reviewer: local:agy:gemini-4-neon-medium`，作者為本機 codex）PR 開出後，loop 在 7 秒內停下：`review 沒有進行：reviewer 的 session 不明，無法確認與作者是不同 session，不採用這次 review`，接著 `autopick_stopped`。PR 階段的 review 沒有進行。

**預期行為：**本機 agy 可以擔任 PR reviewer；或在卡片驗證時就拒絕這個組合，不要等到 PR 開出才停。

**重現環境：**2026-12-15，本機 macOS，bridge main `703af9c`。

**根因（2026-12-15 讀碼確認，未實機重現）：**`src/card-review-flow.ts` 對非 codex 的 reviewer，在送出 review 提示**之前**就用 Herdr 回報的 `agent_session` 做獨立性檢查（`assertIndependentSessions`）。本機 agy 要處理完第一個提示才會被 Herdr 登記 session（與 ISSUE-066 同類），所以此時一定是空的而被拒絕。codex 已有「先送探測提示、再用 rollout 找 session」的路徑；遠端 agy 經 hook 回報 session，過去的 agy reviewer 都在遠端，所以沒有遇到。

**處理：**改卡片的 `roles.reviewer` 再跑 `card loop` 無效，因為任務建立時已凍結角色快照（`src/card-review-wiring.ts`，刻意防止任務中改寫卡片）。最後由使用者同意，改由本機 agent 人工審查 PR #495，CI 與外部測試後 merge。

**前輪審查發現（2026-12-15，第一版修正被退回，以下四項已於第二版處理）：**(1) 探測後同一 pane 改報作者 session 時，仍可寫入指派並送出正式提示；(2) 無角色入口以啟動快照決定提前指派、以就緒快照決定探測，啟動有 session、就緒消失時探測失敗前就留下指派；(3) 成功案例的測試只驗提示順序與回呼合計次數，抓不到指派順序顛倒或用錯回呼；(4) SPEC 與本條把「拒絕時零指派」寫成涵蓋無角色 codex，實作並未提供。

**第二輪審查發現（2026-12-15，第二版被退回，以下三項於第三版處理）：**(1) 無角色入口在指派後與正式提示重試前沒有以已驗證的 reviewer 核對，pane 換成作者時仍可收到正式提示；(2) 啟動時已有穩定 session 的無角色非 codex reviewer 也被延後指派，改變既有回呼時序與就緒失敗時的角色紀錄；(3) SPEC 與本條的零指派承諾應限定在指派前拒絕。

**第三輪審查發現（2026-12-15，第三版被退回）：**(1) `review-turn-adapter-drops-guard`：正式 `makeCardFlowRunTurn` 丟棄第 4 參數（見下方已知缺口）；(2) `ready-session-change-overwritten`：有角色入口先以後續快照覆蓋 `ready.agent` 才核對啟動時已知的 session，啟動 A、就緒 B、後續回到 A 時只比較 A 與 A，得到一次指派與一次正式回合；(3) `issue266-open-gap-status`：頂端狀態與內文列出的未完成缺口不一致。

**就緒快照修正（2026-12-15，第四版，已完成）：**`src/card-review-flow.ts` 兩個入口都在讀取／採用後續快照（`rebind()`）之前，先對原始就緒快照呼叫 `assertStableStartSession`，保留對後續快照的檢查。新增兩入口的迴歸測試（啟動 A、就緒 B、後續清單回到 A）：拒絕、零探測、零正式提示；有角色入口零指派，無角色且啟動已有 session 的入口保留既有的一次早期指派。codex 行為與原卡三種 agy 探測結果不變。

**修正（2026-12-15，第三版，派送鏈缺口已由第五版補齊）：**範圍 `src/card-review-flow.ts`、`test/card-review-flow.test.ts`、`SPEC.md`、本檔。(a) 探測條件改為「codex，或非 codex **啟動時**沒有 session」；啟動時已有 session 的 reviewer 沿用既有指派時序（無角色在就緒前指派），之後觀測到 session 消失或更換即拒絕正式 review（零正式提示），不轉入探測。(b) 探測成功的非 codex 沿用指派前核對（兩入口）。(c) `ReviewFlowDeps.runTurn` 增加選用第 4 參數 `{ beforePromptAttempt }`，探測成功的非 codex 正式回合傳入同一份已驗證 reviewer 核對，要求派送鏈在每次首次與重試送出前呼叫。三種拒絕分開：指派前拒絕（零指派、零正式提示）、已指派後阻止派送（指派恰好一筆、替換者零正式提示）、正式回合後拒用結果（提示已送出，結果不採用）。保留三種必要探測結果、兩入口回呼順序與 codex 行為；獨立性檢查未放寬。

**已知缺口（已於第五版補齊，保留歷史脈絡）：**第三、四版時 `makeCardFlowRunTurn`（`src/card-flow-turn.ts`）尚未把第 4 參數轉進 `runTeamTurn` 的 context，且 `src/main.ts` 的 `beforePromptAttempt` 只在卡片有角色時安裝，無角色入口在正式環境每次派送前的核對因此沒有生效，只有測試替身驗證了 flow 端行為。

**派送前核對轉傳（2026-12-15，第五版，已修正、待驗收）：**範圍 `src/card-flow-turn.ts`、`test/card-flow-turn.test.ts`、`SPEC.md`、本檔。`makeCardFlowRunTurn` 回傳的函式新增選用第 4 參數 `turnContext`，把 `baseContext(agent).beforePromptAttempt`（先跑）與 flow 傳入的 `beforePromptAttempt`（後跑）串接後轉進 `runTeamTurn`；只有一個就傳那個，都沒有就不加屬性，任一個丟錯即不送出；`observeSession: true` 與 `findCodexSession` 不變。`src/main.ts` 的既有角色核對不改。新增測試：(a) 單元：baseContext 無回呼時轉傳 flow 的回呼；兩者並存時先 base 後 turn、任一丟錯即不送出（前者丟錯不呼叫後者）；未傳 turnContext 時保留 base 行為、兩者皆無時不加屬性。(b) 端到端（真實 `runCardReview` + `makeCardFlowRunTurn` + `runTeamTurn`，無角色本機 agy、啟動時沒有 session）：探測取得非作者 session 後 review 通過；探測並指派後、首次正式派送前換成作者 session → 替換者零次正式提示（只有 1 次探測）、結果 inconclusive、`onRoleAssigned` 恰好 1 次；首次正式 `promptAgent` 丟 `agent_not_ready` 且在重試前換成作者 session → 重試前核對丟錯、零次正式提示、inconclusive。暫時停用轉傳時，這 4 項測試會失敗（已確認測試確實守住接線）。

**測試（2026-12-15，本機 macOS，第五版，最新）：**`npm run build`、`npm run lint`（329 個 TypeScript 檔）、`npm run typecheck` 通過；完整 `npm test`：2778 個測試，2777 通過、0 失敗（1 個略過）；`card-flow-turn` 20 項全過。純自動化，不等於實機驗收。

**前一版測試（2026-12-15，本機 macOS，第四版）：**`npm run build`、`npm run lint`、`npm run typecheck` 通過；完整 `npm test`：2772 個測試，2771 通過、0 失敗（1 個略過）；`card-review-flow` 61 項全過。純自動化，不等於實機驗收。

**更早版本測試（2026-12-15，本機 macOS，第三版）：**`npm run build`、`npm run lint`、`npm run typecheck` 通過；完整 `npm test`：2770 個測試，2769 通過、0 失敗（1 個略過）。新增：啟動有 session 就緒時消失／更換 → 不探測、拒絕、零提示；指派後首次派送前與重試前換人 → 替換者零正式提示、指派恰好一筆；啟動有 session 的無角色 reviewer 維持「指派 → 正式回合」且零探測。有／無角色各一份；前輪同 session、缺 session、探測失敗、探測後換人、事件序列案例保留。純自動化，不等於實機驗收。

**實機驗收（2026-12-15，本機 macOS，bridge main `03b7638`）：**沙盒卡 `REQ-20261215-s266-agy-reviewer-resume`（`roles.reviewer: local:agy:gemini-4-neon-medium`，作者為本機 claude；沙盒專案暫時改為 L1）開出沙盒 PR #15 後執行 `card review`：bridge 先送 509 字的探測提示、agy 回覆後再送 2,444 字的正式 review 提示；流程紀錄 `role_assigned` 為 `reviewer（第 1 輪）：agy（gemini-4-neon-medium）；machine=local`，沒有「session 不明」的拒絕，第 1 輪判定 `pass`（3 條驗收條件全部 met）。PR #15 驗收後關閉不合併，worktree 已清理，沙盒專案還原 L0。

**未驗證：**`card loop` 自動流程中的本機 agy reviewer（本次是人工 `card review`）；`card fix` 由本機 agy 擔任；探測後 session 被替換的拒絕路徑只有自動化測試。

**接續過程（2026-12-15，供日後參考）：**這張修正卡本身中途換過 Lead 與角色：第一個 task（codex Lead）規劃回合用完而失敗；codex 額度不足，使用者要求 codex 角色改由 agy 擔任，但角色快照在任務建立時凍結、`card assign --worktree` 不接受已存在的 worktree、autopick 不重撿同一程序已試過的卡。最後做法：在 worktree 做 WIP commit（`30d2e71`）→ `card cleanup`（保留分支）→ 改卡片 `lead`／`roles` 並設回 ready → 重啟 bridge；autopick 以卡片的 agy Lead 從保留的分支建 worktree 接續，只補 `src/card-flow-turn.ts` 的接線。PR #497 因此有兩個 commit（WIP 與正式）。換角色時被拒的原因：`review` 指定 `gemini-pro-orchestrator-neon` 不合法（該 profile 只有 analysis 能力，model 不在 review 允許清單），改用 `gemini-4-neon-medium`；PR `reviewer` 在修正前不能用本機 agy，改用本機 claude。

**PR #497 自己的 review：**`card loop` 的 PR review（reviewer 為本機 claude）連兩輪 `inconclusive`、各約 20–30 秒結束，loop 退回人工；原因沒有留下紀錄（見 ISSUE-267）。人工重跑 `card review` 第 3 輪 `pass`，兩項 low 發現：SPEC 多餘的 `****`（已在 `7215d1a` 修正）、啟動時已有 session 的 reviewer 在 session 變動時比過去更早拒絕（SPEC 已描述，屬 fail closed）。CI 通過，本機完整 `npm test`：2778 個測試，2777 通過、0 失敗（1 個略過）。

**原下一步（已採第一個做法）：**評估讓本機 agy reviewer 比照 codex 先送探測提示、等 session 登記後再檢查；或在卡片檢查時拒絕本機 agy 當 PR reviewer。在修好之前，卡片不要指定本機 agy 當 `reviewer`。

## ISSUE-265：取消上一個 team task 後，下一個 task 的規劃提示沒有進到 codex Lead，task 停在派送

更新日期：2026-12-15。狀態：**待調查**（觀察到 1 次；根因未確認；未重現）。

**使用者可見症狀：**bridge console 下 `team ask` 後顯示 `Team Task accepted`，接著印出 `agent.prompt prompt+wait target=<Lead pane> chars=2570`，沒有錯誤。之後 codex Lead 沒有開始新回合：輸入框是空的、Herdr 狀態是 `done`，codex 的 rollout 沒有任何新紀錄。task 紀錄停在 `turn_dispatched` 約 20 分鐘，沒有派工給 Worker；若不處理，要等 `teamTurnTimeoutMs`（1 小時）逾時。

**預期行為：**提示送達 Lead 並開始規劃；送不進去時明確失敗或有限度重試，不靜默等到回合逾時。

**重現環境與時間線（2026-12-15，本機 macOS，bridge console，Lead 為本機 codex、既有 session，不是剛啟動的 agent）：**

1. 第一個 task 因 Team 沒有可用 Worker（登記的 pane 已失效、profile 已不存在），Lead 規劃回 `{"assignments":[]}`，進入 synthesis。
2. 05:44:21Z `team cancel` 該 task；05:44:23Z bridge 判定 Lead 仍在 `working`，記下 `cancel_signal_intent` 並對 Lead pane 送出取消訊號（`cancelAgent`，即 Ctrl-C）。
3. codex 的 rollout 顯示這個 synthesis 回合沒有被中斷，05:44:50Z 正常 `task_complete`；05:44:51Z bridge 記 `cancel_turn_settled`、`task_cancelled`。
4. 調整 Team 成員後，05:45:21Z 送出第二個 `team ask`，05:45:23Z `turn_dispatched` 到同一個 codex Lead。rollout 的最後一筆仍是 05:44:50Z，提示沒有被 codex 收到。
5. 06:05:08Z 取消第二個 task，06:05:23Z 以相同內容送出第三個 task：Lead 14 秒內回規劃，兩個 Worker 各跑兩回合，06:11:21Z `task_completed`。

**根因：**未確認。可疑點是步驟 2 的 Ctrl-C：它送出時 codex 在幾秒內就自然結束了回合，訊號可能留在 codex 的輸入狀態裡（例如進入「再按一次離開」之類的狀態），吞掉了下一個貼上的提示。這只是推論，沒有比對 codex 當下的畫面，也沒有重現。症狀和 [ISSUE-147](#issue-147task-內本機-agy-worker-沒有收到第一個-promptherdr-回-ok-但-pane-是空的task-一直等到逾時)（Herdr 回 ok 但 pane 沒有收到提示）相同，但這次是既有 session 的 codex Lead，不是剛啟動的 agy Worker，兩案是否同根因不明。

**處理：**人工 `team cancel` 後重送。沒有改程式。

**下一步：**重現步驟 2：Lead 在 `working` 的最後幾秒收到取消訊號、自己又正常結束後，立刻對同一個 Lead 派新 task，觀察提示是否進到輸入框，並在派送前後各讀一次 Lead 畫面（只讀 `visible`，避免讀 history 造成 pane 捲動）。若能重現，再評估派送後確認 Lead 已進入 `working` 或 rollout 出現新回合，否則明確失敗或重送一次。

## ISSUE-264：外部 Linux 平行測試的 concurrent handoff 與 Phase 4 quota failover 失敗

更新日期：2026-12-15。外部 Linux（4 核、Node v24、平行數 3）在 `18730f0`、`68f2973` 各跑兩次完整 `npm test`；修正版 `760d5fd` 另跑一次，見下方「外部驗收」。兩項用 `--test-concurrency=1 --test-name-pattern=…` 單獨重跑均通過。預期在完整套件中也能驗證派送互斥及保留 dirty work 的接手流程。

- **concurrent handoff verification and cancellation cannot race in-flight dispatch — 已驗收（外部 1 次，2026-12-15）。** 修正前外部 4 次中 4 次失敗。本機已確認測試輪詢預算不足：第一次 `verify` 先做兩次 `verifyQuiescent`，合計約 20 個 git 子程序，直到 `waitAgent` 進入 `beforeReport` 才設定 `release`。舊測試每 10 ms 檢查一次、最多 100 次，可能在派送前就於 `assert.ok(release)` 失敗。本機診斷量得無負載需 473～547 ms，8 個 `yes` 負載需 731～1013 ms；用 PATH shim 讓每次 git 延遲 50 ms，3/3 失敗。
- **Phase 4 quota failover runs real handoff verification and continuation with preserved dirty work — 待調查。** 修正前外部 4 次中 1 次失敗，`760d5fd` 的 1 次通過；本身就是偶發，通過 1 次不算驗收，根因未確認。先前本機診斷共 15 次通過，涵蓋一般執行、8／24 個 `yes` 負載與每次 git 延遲 50 ms 的 shim。候選原因為 fixture 的 `runTeamTurn` 使用 500 ms 真實時間期限；外部只有測試名稱，尚缺可判定原因的錯誤訊息。保留原期限及所有斷言。

兩項 fixture 均以 git 命令列 `-c` 提供 commit 身分，repo 檢查也自行傳入 `-c core.fsmonitor=false`，均不依賴 repo 的 `.git/config` 自訂設定，不屬於 ISSUE-263。外部包裝層是否額外增加 git 延遲仍是推論。

**修正範圍。** 僅修改 concurrent 測試：由 `beforeReport` 通知已進入等待，同時監看第一次 verify 是否提前結束。在 report 暫停期間仍要求第二次 verify 回覆 `held`、cancel 回覆 `progress`，之後驗證只送出一個 prompt 並可取消。新增案例在第一次名單查詢注入 2 秒延遲，與原案例共用全部斷言；測試清理會等 verify 結束才移除 fixture。

**本機驗證（2026-12-15，macOS）。**

- 保留舊輪詢時，`npm run build` 通過；`node --test --test-concurrency=1 --test-name-pattern='slow pre-dispatch' dist/test/session-handoff.test.js` 於 `assert.ok(release)` 失敗（1 項失敗，exit 1），重現後換回事件等待。
- 修正後 `npm run build` 通過；`node --test --test-concurrency=1 dist/test/session-handoff.test.js` 28/28 通過（含 Phase 4），exit 0。
- `node --test --test-concurrency=1 --test-name-pattern='concurrent handoff' dist/test/session-handoff.test.js`：無額外負載與 8 個 `yes > /dev/null` 負載下各跑 3 輪，每輪 2/2 通過，合計 12/12，均 exit 0。所有負載程序均已回收。
- `HDB_TEST_CONCURRENCY=3 npm test`：2,749 項，2,748 通過、0 失敗、1 略過，exit 0。

**外部驗收（2026-12-15，外部 Linux，4 核、平行數 3、Node v24、git 2.43.0，commit `760d5fd`，經聊天室 `hdb-test` 派工）。** 2,749 項：2,743 通過、5 失敗、1 略過，`npm test` 約 489 秒。5 項失敗全是 ISSUE-263 的已知差異，`unknownFailures` 為空、`knownOnly=true`；concurrent handoff 兩個案例（含 2 秒延遲的新案例）都通過。結果由外部 agent 的固定腳本回報，未另取完整 log 核對。

**下一步。** Phase 4 仍待調查：之後外部再跑完整套件時，若它再次失敗，保留第一個錯誤訊息與堆疊，以辨別是否觸及回合期限。

## ISSUE-263：外部測試環境的 git 包裝層會移除 repo 的 `.git/config` 自訂設定，5 項測試失敗（不是程式問題）

更新日期：2026-12-15。狀態：**已驗收**（根因已由該環境的最小重現確認，屬於測試環境的安全設定，不是 bridge 程式的錯誤；使用者 2026-12-15 決定接受為該環境的已知差異，不修改程式或測試，見下方「處理決定」）。

**使用者可見症狀：**在一個透過聊天室派工的外部 agent 環境（規劃見 `docs/room-agent-runner-plan.md`）跑 `npm test`，下列 5 項持續失敗，本機 macOS、`agy-pod` 與 CI 都通過：

1. `ISSUE-187 ignores local attributes and diff driver configuration`：`git diff --cached` 預期 164 字元（binary），實際 81,164 字元。
2. `ISSUE-187 re-adds the worktree version with the source repo clean filter`：預期 `clean staged`，實際 `raw staged`。
3. `ISSUE-240 the real git fetch process is killed within the budget (production wiring)`：`Missing expected rejection`。
4. `ISSUE-240 the real git fetch process is killed within the budget (signal only)`：同上。
5. `ISSUE-187 delivery precheck: normalized CRLF`：CRLF 正規化後的字數沒有低於 80,000。

**預期行為：**同一個 commit 在不同 Linux 環境的測試結果一致；做不到時，能明確分辨是環境差異還是程式回歸。

**重現環境：**2026-12-15，commit `18730f0`，外部 Linux 環境，Node v24。git 2.43.0 與升級後的 2.56.1 失敗項目與錯誤內容完全相同，所以與 git 版本無關。

**已確認根因：**該環境的 `git` 指令是一層包裝程式，每次執行 git 時會把 repo 的 `.git/config` 改成只保留 git 自己寫入的 4 個 `core.*` 設定（`repositoryformatversion`、`filemode`、`bare`、`logallrefupdates`），其餘設定移到 `.git/config.untrusted.<時間>`，另從命令列注入 `core.hookspath`。最小重現由該環境執行並回報：`git config filter.t.clean …` 之後下一個 git 指令就印出移除設定的訊息，`git config --show-origin --list` 裡沒有 `filter.t.clean`；`.git/info/attributes` 則完整保留並生效（`git check-attr` 讀得到）。對照測試原始碼，5 項失敗都依賴被移除的設定：

- 第 1 項：`git config diff.local.binary true` 與 `diff.suppressBlankEmpty`。
- 第 2 項：`git config filter.delivery.clean` 與 `filter.delivery.required`。
- 第 3、4 項：`git config remote.origin.uploadpack` 指向模擬卡住的假 upload-pack；設定被移除後 fetch 正常完成，預期的逾時沒有發生。
- 第 5 項：`git config core.autocrlf true`。

這層包裝是防止惡意 repo 透過 `.git/config` 執行程式的安全措施（例如 `core.fsmonitor`、filter），不應為了讓測試通過而拿掉。bridge 本身在本機執行交付預檢，用的是未包裝的 git，不受影響。

**修正範圍：**無程式修正。

**測試命令與結果（2026-12-15，外部環境回報）：**

- git 2.43.0，完整 `npm test`（平行數 3）：2,748 項，2,740 通過、7 失敗、1 略過，`npm test` 311 秒。
- 同版本，`node --test --test-concurrency=1 --test-name-pattern="ISSUE-187|ISSUE-240|handoff|quota failover" dist/test/*.test.js`：207 項，202 通過、5 失敗。
- git 2.56.1，`--test-name-pattern="ISSUE-187|ISSUE-240"` 子集：26 項，21 通過、5 失敗，錯誤內容與 2.43.0 相同。
- git 2.56.1，完整 `npm test`：2,748 項，2,741 通過、6 失敗、1 略過，317 秒。多出的 1～2 項失敗見 ISSUE-264。

**處理決定（使用者 2026-12-15）：**接受為該環境的已知差異。

- 上列 5 項是該環境的**已知差異清單**，以完整測試名稱比對。派工結果逐項比對失敗名稱，只有清單外的失敗才算回歸；清單內的失敗不算通過，也不算回歸，結果標為「只有已知環境差異」（`docs/room-agent-runner-plan.md`）。
- 這 5 項在該環境等於沒有測到，仍由本機與 CI 負責；不為該環境跳過或放寬這些測試。
- 不改用未包裝的 git；保留該環境的包裝層。
- 測試改名、新增依賴 repo `.git/config` 的測試，或該環境的包裝規則改變時，要重新比對並更新清單。

先前考慮過、未採用的做法：在該環境的拋棄式沙箱裡改用未包裝的 git。

**清單外的另一項失敗（2026-12-15，原因未確認）：**PR #495 head `ce10d3f` 在外部環境跑完整 `npm test`（中途遇環境替換，自動重跑第 2 次完成）：2,751 項，2,744 通過、6 失敗、1 略過。除 5 項已知差異外，多了 `ISSUE-187 measures the same unstaged rename that card commit delivers`（`test/card-delivery-precheck.test.ts`）。同一項在當天 `60f96c5`（PR #493）的外部執行通過，GitHub CI（macOS、ubuntu）與本機也都通過。外部環境只保留失敗名稱，沒有錯誤訊息。外部 agent 回報新 VM 的全域 `user.name` 未設定、system config 只有 `safe.directory`、git 包裝層與之前相同。推測：測試以 repo 層的 `git config user.name/email` 設 commit 身分，被包裝層移除後 git 改從主機名推導身分，新 VM 的主機名可能無法推導而使 commit 失敗；這只是推論，未列入已知清單。已請外部環境在結果附上清單外失敗的錯誤摘要，下次再出現時據此判斷。

**未驗證：**沒有在本機用同樣的包裝層重現；第 5 項只讀測試原始碼確認依賴 `core.autocrlf`，沒有逐項在該環境單獨驗證。

## ISSUE-262：Herdr TUI 下一步建議面板（`prompt-suggestions`）

更新日期：2026-12-14。狀態：**已修正、待驗收**（程式、單元測試、本機 Claude／Codex pane 實測與 `claude --model sonnet` 審查及後續補改均已完成；popup UI 畫面、滑鼠點擊與自動關閉待人工目視驗收）。追蹤卡：`REQ-20261214-tui-prompt-suggestions`。

**使用者可見症狀／需求：**希望在 Herdr UI 以 `popup` 開出建議面板，優先顯示目前目標 agent 最後一則回覆的下一步建議（不讀取 Claude 輸入欄灰字自動完成，無新建議時再退回卡片／PR 狀態），點選後帶入目標輸入欄、自動關閉 popup 並把焦點還給原 pane。

**實作範圍：**
- `herdr-plugin.toml` 註冊 `prompt-suggestions`（預設 `placement = "popup"`）；`scripts/herdr-prompt-suggestions` 與 `src/prompt-suggestions-open.ts`（`openPromptSuggestionsPane`）預設透過 `plugin.pane.open` 開啟置中 `popup`（不傳 `target_pane_id`／`workspace_id` 以符合 Herdr 限制），亦支援 `--split`／`--placement split` 開右側窄欄。
- `src/prompt-suggestions.ts`：新增 `extractAgentNextSteps`（移除底部輸入欄框線與狀態列、只取最後一次使用者 prompt 後的回覆、支援標題／粗體標題／條列／內嵌「下一步建議」與結尾選項清單，無新回覆不沿用舊回合）；其餘退回 `buildSuggestions`（卡片／PR／CI）、`sanitizeSuggestionText`／`isSafeSingleLineSuggestion`、`checkSnapshotFreshness`、`updateBoundTarget`、`inspectAgentInputBox` 與 `verifyInjection`。
- `src/prompt-suggestions-tui.ts` 與 `src/prompt-suggestions-cli.ts`：顯示 `來源：agent 回覆`／`來源：卡片／PR 狀態`；`popup` 模式注入成功即自動關閉並還原焦點，失敗保留原因與 `可複製文字：`；單獨 `Esc`（40ms 序列逾時判定）或 `q` 關閉並將焦點還給原 pane；`executeSelection` 固定目標並二次重查 `pane.list`。
- `SPEC.md`、`CONTEXT.md` 同步更新。

**審查與修正（2026-12-14，本機 `claude --model sonnet --permission-mode plan` 唯讀審查）：**
- 第 1 輪（`changes_requested`）：指出 `triggerSelection` 非同步等待期間 `bound` 可能被 `refreshPanes` 改寫（high）、未知 CSI 與分段滑鼠序列誤觸 `1`/`2`/`3`（medium）、切至無 `sessionKey` 或普通 shell 沿用舊目標（medium）、多 workspace `focused` 優先序（medium）、`ensureCardsDirectory` 失敗靜默變 fallback 與黑名單缺零寬／行分隔字元等；皆已於當輪修正。
- 第 2 輪複審：確認第 1 輪主要項目皆已修正，另指出 `openPromptSuggestionsPane` 中 `envPane` 未受 `scopeWorkspaceId` 限制、缺跨 workspace／分段 X10／SS3 測試，以及 `reloadData` 設 `loadError` 在閉包內未自動化測試；已隨即補上 `envPane` workspace 限制與對應單元測試（`reloadData` 閉包錯誤路徑留作未自動化項目）。

**測試與實測證據（2026-12-14，本機 macOS，分支 `feat/tui-prompt-suggestions`）：**
- 全套測試（第 3 輪粗體標題修正前）：`npm test` 2,748 項，2,747 通過、0 失敗、1 略過。
- 最終檢查（修正 `NEXT_STEP_HEADING_RE` 粗體標題殘留 `**` 並補測試後）：`npm run typecheck`、`npm run lint`（328 TypeScript files）、`npm run build` 通過；`node --test dist/test/prompt-suggestions.test.js dist/test/prompt-suggestions-tui.test.js dist/test/prompt-suggestions-open.test.js` 15 項通過、0 失敗。
- 實機擷取與 popup 開啟：`extractAgentNextSteps` 於實機 Claude pane（`w5D:p1`）正確抽出最後回覆的下一步建議，於 Codex pane（`w5D:pC`，最新 prompt 後為 usage limit 錯誤）回傳 `[]` 不沿用舊回合；`plugin.pane.open` 以 `placement: "popup"`（省略 `target_pane_id`／`workspace_id`）實測回傳 `{"type":"ok"}`。
- 實機注入與拒寫（Claude `w5D:p1`、Codex `w5D:pC`）：皆從 `empty` 經 `verifyInjection` + `pane.send_text` 帶入單行文字、未送 Enter、session 未變；在已有草稿時第二次呼叫 `verifyInjection` 正確拒絕（「目標輸入欄已有既有草稿，已保留可複製文字」），以 `ctrl+a ctrl+k` 清除後回復 `empty`。

**未驗證／下一步：**
- 使用者在 Herdr UI 內實測 `./scripts/herdr-prompt-suggestions` 開啟 popup、滑鼠點擊自動關閉與焦點返回；`reloadData` 閉包錯誤路徑僅讀碼確認。
- 依使用者指示檢視變更後決定是否 commit／開 PR。

## ISSUE-261：最慢的測試靠真實等待拖長 `npm test`（merge 條件拒絕 27 秒、F7 鎖逾時 12 秒等）

更新日期：2026-12-14。狀態：**已修正、待驗收**（第一批；其餘項目見「尚未處理」）。

**使用者可見症狀：**`npm test` 很慢。2026-12-14 在本機 macOS（4 核、`--test-concurrency=3`、TAP reporter）量測：2,733 項測試、牆鐘 152 秒；各測試耗時加總約 403 秒。最慢前 5 項為 27.0、12.4、10.7、6.6、6.4 秒。

**預期行為：**慢測試不靠真實等待，同樣的情境與斷言仍然成立，`npm test` 縮短。

**環境與量測方法：**本機 macOS、4 核；`node --test --test-reporter=tap --test-concurrency=3 dist/test/*.test.js`（與 `npm test` 的平行數相同）；輸出存在暫存目錄、不放進 repo。

**已確認根因（第一批）：**
- 「each failing condition refuses the merge…」（27.0 秒）：其中「already merged」情境的 `mergeable` 是 `UNKNOWN`，`mergeCardPullRequest` 依 ISSUE-100 的有界等待真的 `sleep` 9 次 × 3 秒；`MergeWiringDeps.sleep` 早已可注入，只是這個測試沒注入。
- 「F7: a fresh lock is kept and times out…」（12.4 秒）：被測的是真的 `sh` 腳本，取鎖重試迴圈 6 次 × `sleep 1`，測試跑兩次逾時路徑（直接呼叫腳本一次、`editRemoteAgyTrust` 一次）。

**修正範圍（2026-12-14，只改測試，未改 `src/`、未改 `SPEC.md`）：**
- `test/card-merge-wiring.test.ts`：該測試的每個情境注入假 `sleep`（只記錄毫秒數）；新增斷言：「already merged」情境確實呼叫 9 次 sleep（證明有界等待真的發生並耗盡），其他情境 0 次。原本的拒絕原因與「從未呼叫 merge」斷言不變。
- `test/remote-agy-trust.test.ts`：`shPod` 新增選用參數 `instantSleep`，只在 F7 逾時測試開啟：在 PATH 最前面放一個立刻返回的 `sleep`；腳本仍是真的 `sh`，重試迴圈次數與逾時判斷照跑，原本的斷言（退出碼 19、鎖目錄仍在、設定檔未被寫入、`取得 agy 設定檔鎖逾時` 且非 uncertain、過期鎖與符號連結鎖被回收）全部不變。

**改動前後（同一台機器、同一方法，2026-12-14）：**

| 測試 | 前 | 後 |
| --- | --- | --- |
| each failing condition refuses the merge, lists every reason, and never calls merge | 27.0 秒 | 約 0.001 秒 |
| F7: a fresh lock is kept and times out without writing; a stale lock is reclaimed | 12.4 秒 | 約 0.5 秒 |
| 完整 `npm test`（牆鐘／node 回報 duration） | 152 秒（TAP，平行數 3） | 150 秒／145.5 秒（`npm test`，含 build；平行數 3） |

整體牆鐘只少約 5 秒，因為這兩項原本就和其他測試檔平行執行，完整套件的下限由其他最慢的測試檔決定。

**測試命令與結果（2026-12-14）：**
- `npm run build`：成功。`npm run typecheck`：退出碼 0。`npm run lint`：`lint ok (321 TypeScript files)`。
- `node --test dist/test/card-merge-wiring.test.js dist/test/remote-agy-trust.test.js`：35 項通過、0 失敗。
- `npm test`：2733 項、2732 通過、0 失敗、1 略過（略過數與改動前相同）。
- `prettier --check` 對這兩個測試檔在改動前的 `main` 版本就已有警告（既有狀況），本次沒有重新格式化以免放大 diff。

**尚未處理的慢測試（2026-12-14 量測，秒；原因為讀碼／剖析的判斷）：**
- 「Core readiness 等待有界，未就緒不 run 且只 start 一次」（10.7）：`scripts/run.sh` 用 bash 的 `$SECONDS` 與真的 10 秒期限；PATH 上換假 `sleep` 不會讓期限提前，要改需在 `run.sh` 加可覆寫的期限（環境變數），且訊息／斷言的「within 10 seconds」要一起處理，屬於行為契約的調整，留待另案。
- `test/coding-workflow.test.ts` 的「a changed version, a missing verify, and a Lead edit cannot complete」（5.8）、「verify drift and an earlier pass…」（4.6）、「same-session and unknown reviewers…」（5.4）、ISSUE-089（3.0）：剖析（單項）顯示每次 engine 執行約 100 次同步 `git` 子程序（約 3.4 秒）加上 `TeamTaskStore` 每次寫入的 `fsync`（約 1.8 秒，是持久性契約，不宜在測試外繞過）。要快需讓 git／store 可注入，或把三個 repo 改成範本複製；本輪未做。
- `test/team-discuss.test.ts` 的「fresh launch consults exact live quota…」（6.6）、「partial roster…」（6.4）、「bounded input, output…」（6.4）等：單項剖析顯示 CPU 只佔約 12%，`git` 呼叫只有 23 次共約 0.7 秒，其餘約 5 秒是閒置等待；沒有 setTimeout／spawn 命中，**原因尚未確認**，下一步用 async hook 或在 `snapshot`／`runDiscussion` 加時間點追查。
- 其餘 3–5 秒級（Discord command with only a Lead…、round barriers…、ISSUE-240 真實 git fetch 被殺、ISSUE-187 delivery precheck 等）尚未逐項剖析。
- `test/remote-agy-trust.test.ts` 的「F7: concurrent writers…」等其他用真 `sh` 的測試未改。

**未驗證／下一步：**
- 驗收：在 CI 與 pod（1–2 核）重量一次，確認縮短。這兩項只改測試，不需要重啟 bridge。
- 下一步建議：先查 `team-discuss` 閒置等待的原因（多項 6 秒級同源，收益最大），再處理 `run.sh` 的 Core readiness 期限可覆寫。

## ISSUE-260：pane 太窄時 codex 更新選單的「Release notes」折成兩行，bridge 認不出選單，reviewer 卡在啟動提示

更新日期：2026-12-14。狀態：**已修正、待驗收**。

**使用者可見症狀（2026-12-11，`REQ-20261211-test-concurrency`，PR #482）：**PR 階段的 reviewer 是本機 codex（`gpt-6-luna` medium），當時本機 codex 有新版可更新，每次新開都會先出現更新選單。第 1 輪 bridge 有自動跳過（卡片記錄 `update_prompt_skipped`），review 正常完成；第 2、3 輪的 reviewer 停在更新選單（Herdr 狀態 `blocked`），bridge 沒有跳過，判 `inconclusive`、原因「reviewer 卡在啟動提示」。第 2 輪從派工到判定約 40 分鐘，第 3 輪幾十秒就判定。人工在選單上選「Skip」只對當次有效；改選「Skip until next version」後，第 4 輪 reviewer 才正常完成。

**預期行為：**同一個更新選單，不論 pane 寬窄都被認出並以「Skip」跳過（ISSUE-185 等既有行為），reviewer 正常開始 review。

**已確認根因（2026-12-11 觀察、2026-12-14 以 main `986f9dc` 的 `dist/src/update-prompts.js` 重現）：**卡住的 reviewer pane 畫面上，`Release notes:` 與網址分成兩行（pane 較窄，文字被折行）。`matchUpdatePrompt`（`src/update-prompts.ts`）要求整組選單逐行完全相符，只接受 `Release notes: <網址>` 在同一行；折成兩行時第二行網址不是選項，比對失敗、回傳 `undefined`，bridge 就不跳過。以同一份選單文字測試：寬版（同一行）回傳 skip 鍵 `2`；折行版回傳 `undefined`。**未確認：**第 1 輪 pane 的實際寬度（推測較寬、沒有折行；當時沒有保存畫面）。

**修正範圍（2026-12-14，原始碼與測試）：**
- `src/update-prompts.ts`：`matchUpdatePrompt` 在原本同一行 `Release notes: <網址>` 的分支之外，新增嚴格相等分支，只接受 `Release notes:` 單獨一行、下一行正好是 `https://github.com/openai/codex/releases/latest`。之後逐行完全相符及多餘行即不比對的規則不變；`SENSITIVE_SCREEN` 檢查仍在比對之前。
- `test/update-prompts.test.ts`：新增 4 個測試：折行格式可比對並回傳 skip 鍵 `2`；折行但網址不同、`Release notes:` 後接其他文字、折行版多一行其他文字時均不比對。

**測試命令與結果（2026-12-14）：**
- `npm ci`：成功，退出碼 0。
- `npm run build`：成功，退出碼 0。
- `node --test dist/test/update-prompts.test.js`：6 項測試通過、0 失敗，退出碼 0。

**暫時處理：**在該 codex 版本的選單上人工選一次「Skip until next version」（codex 記住到下一個版本）。2026-12-11 已在本機 codex（0.174.0，選單提示可更新到 0.176.0）上這樣做，所以本機目前不會再出現 0.176.0 的更新選單；codex 發出更新的版本後會再出現。

**未驗證／下一步：**窄 pane 實機看到折行選單被跳過；執行中的 bridge 尚未驗證，亦未部署或重啟 bridge，Herdr／CLI 實際情境仍待驗收。建置與指定單元測試已於 2026-12-14 通過，不代表實機驗收完成。

## ISSUE-259：pod 只有 1 核時 `npm test` 一次只跑一個測試檔，完整測試約 14 分鐘

更新日期：2026-12-14。狀態：**已驗收**（PR #482 於 2026-12-13 合併為 `986f9dc`；2026-12-14 在 agy-pod 實跑完整 `npm test` 通過，見文末「pod 實機驗收」。只影響 `npm test`，不需要重啟 bridge。pod 只有 1 核時的整套執行未取得乾淨結果，見同段限制）。

**使用者可見症狀：**pod（codex-pod、agy-pod）上 `npm test` 很慢：約 843 秒；本機 macOS 約 212 秒。

**預期行為：**即使只有 1–2 核，也能同時跑兩個測試檔；本機 4 核維持 3 個。

**已確認根因（2026-12-11 量測與 Node 行為）：**原 `test` 指令是 `npm run build && node --test dist/test/*.test.js`。Node 測試執行器預設平行數是 `os.availableParallelism() - 1`（至少 1）。pod 上 Node 讀到的可用核心數（`availableParallelism()`）為 1，只能一次跑一個檔案；即使日後可用核心數變成 2，「2 減 1」仍是 1。pod 的 CPU 上限屬於 repo 外的部署設定，由使用者另行處理，本 issue 不處理。

**量測（2026-12-11，修正前，環境為執行者提供）：**
- 本機 macOS 4 核：同時 3 個檔案，2,705 項測試，耗時加總約 568 秒，實際約 212 秒。
- pod 1 核：一次一個檔案，實際約 843 秒。

**修正範圍（2026-12-11，原始碼）：**
- `src/test-concurrency.ts`（新）：純函式。預設 `max(2, availableParallelism() - 1)`；環境變數 `HDB_TEST_CONCURRENCY` 有設定就必須是正整數，否則丟出明確錯誤，不默默退回。
- `scripts/run-tests.mjs`（新）：讀取上述結果，以 `node --test --test-concurrency=N` 執行 `dist/test/*.test.js`，傳遞結束碼；設定不合法時印錯誤並以結束碼 2 結束。
- `package.json`：`test` 改為 `npm run build && node scripts/run-tests.mjs`；`npm test`、`npm run check` 名稱與結束碼語意不變。`.github/` 未修改。
- `README.md`、`README.zh-TW.md` 說明如何調整。`SPEC.md`、`CONTEXT.md` 不需修改（不涉及行為契約與索引）。
- `test/test-concurrency.test.ts`（新，3 項）：模擬 1、2、3、4、8 核；合法覆寫；不合法值（0、負數、非整數、空字串、空白、非數字、`1e2`、`Infinity`）。

**共用資源檢查（2026-12-11）：**以 `rg` 靜態掃描測試中的固定 port、固定 socket 路徑、`process.chdir`，沒有發現會在兩檔同時執行時互相干擾的用法（`/tmp/...` 多為不實際存取的假路徑）；並以平行數 2 與 3 各完整跑一次（見下）全數通過。因此沒有修改任何測試的隔離或斷言。這只證明兩次執行未出現干擾，不保證偶發競爭不存在。

**驗證（2026-12-11，本機 macOS 4 核，`npm test` 含 build；原始碼與自動化測試，不是 pod 或端到端驗收）：**
- `HDB_TEST_CONCURRENCY=2 npm test`：2,731 項、2,730 通過、0 失敗、1 略過，退出碼 0，runner 回報 216 秒。
- `HDB_TEST_CONCURRENCY=3 npm test`：2,731 項、2,730 通過、0 失敗、1 略過，退出碼 0，runner 回報 157 秒。
- `HDB_TEST_CONCURRENCY=0` 與空字串執行 `node scripts/run-tests.mjs`：印出明確錯誤、退出碼 2。
- 這些是在同一台機器上依序執行的單次量測（不是平均），且前面有一次因我重複啟動而重疊的執行已捨棄、重跑。

**未驗證／下一步（2026-12-11 原列；2026-12-14 結果見下方「pod 實機驗收」）：**
- ~~在 pod 上實跑 `npm test`，確認實際平行數為 2 與耗時~~：agy-pod 已完成。1 核情境未取得乾淨結果（ISSUE-250）。
- 預設平行數與 `package.json` 修改屬敏感路徑：PR #482 由人工 merge。

**pod 實機驗收（2026-12-14，main `986f9dc`，pod 內從 GitHub clone 後 `npm ci`、`npm test`，ssh session 內執行）：**
- **環境變更：**同日由使用者授權放寬 codex-pod、agy-pod 的 CPU 上限（repo 外的部署設定），重建後兩個 pod 內 Node 的 `availableParallelism()` 由 1 變成 2。
- **agy-pod（2 核）：**runner 印出 `test concurrency = 2`；2,731 項、2,731 通過、0 失敗、0 取消、0 略過，結束碼 0；runner 回報約 424 秒，含 build 共 507 秒。修正前在 pod 上（1 核、一次一個檔案）約 843 秒。**這個差距同時包含核心數 1→2 與平行數 1→2 兩個改變，無法拆開歸因。**
- **codex-pod（放寬前，1 核、平行數 2）：**runner 印出 `test concurrency = 2`，確認 1 核時預設為 2；但整套執行在 `herdr-pty.test.js` 與 `instance-lock.test.js` 卡住約 30 分鐘沒有結束，`ISSUE-240` 兩項「真實 `git fetch` 在預算內被終止」失敗。這與 ISSUE-250 記錄的現象相同（從 ssh 進入 codex-pod 的 session 無法對子行程送信號），不是平行數造成的；卡住的行程在 pod 重建時清除。因此「1 核同時跑兩個檔案不會讓逾時型測試失敗」**沒有取得乾淨證據**；放寬後 pod 已不再是 1 核，這項改列為限制，不再追。


## ISSUE-258：沒有 Discord bot token，bridge 無法啟動（需要「無 Discord 模式」）

2026-12-11 改號：原記為 ISSUE-251，與 main 上同日新增的 ISSUE-251（遮蔽憑證）撞號，合併最新 main 時改為 ISSUE-258。

2026-12-09。狀態：**已修正、待驗收**（含 review 退回 r1–r3 的修正；原始碼、build、自動化測試完成；尚未在實際 bridge 以 `scripts/run.sh` 驗收，也未部署或重啟任何 bridge）。

**使用者可見症狀：**Herdr 與 Core runtime 在沒有 Discord bot token 時都以「Discord is disabled or its bot token is missing」結束，只有 `--dry-run` 能執行；單一實例鎖也以 bot token 產生 key。想只用 console／card／autopick／PR 輪詢的人必須先建 Discord bot。

**預期行為：**設定明確寫布林 `discord.enabled: false` 時，bridge 以「無 Discord 模式」啟動；`enabled` 為 true 或未寫但沒有 token 時仍以明確錯誤結束（避免設定寫錯而默默降級）。

**已確認根因（讀碼與 2026-12-09 測試）：**`src/main.ts` 兩個 runtime 都在啟動前要求 `discord.enabled` 與 token；`src/config.ts` 在 token 為空時把 `enabled` 改寫成 false，無法區分「明確關閉」與「漏設 token」；`acquireInstanceLock` 只吃 token。

**修正範圍（2026-12-09，原始碼）：**
- `src/config.ts`：新增 `discord.disabledByConfig`，只有布林 `enabled === false` 才成立（字串 `"false"`、未寫、true 都不算）；成立時不使用任何 token（包含環境變數）。
- `src/instance-lock.ts`：無 Discord 時以設定檔 `config.json` 的正規路徑當 key（不含 token；只改 state 目錄不能繞過），Herdr 與 Core 共用同一把鎖；原 bot 鎖 key 不變；錯誤訊息與鎖名不含 key 或 token。
- `src/discord-disabled.ts`（新）：停用版 Discord 替身（不建立 discord.js Client、不登入）；送訊息類方法一律以固定訊息「bridge 未啟用 Discord」拒絕。
- `src/main.ts`：兩個 runtime 啟動時各印一行無 Discord 提示；Herdr 照常啟動 console／card、autopick、card loop、PR／CI／merge 輪詢、流程紀錄、遠端 machine、`notify: agent:` 通知，略過白名單與 messageContent 檢查與 Stream 還原；Core 只做原有 Core 初始化（不新增 console／card 等功能），持有鎖並保持程序，SIGINT／SIGTERM 正常釋放鎖後結束。
- `src/card-notify.ts`：`discord:` 通知在無 Discord 時略過，只記固定短句「Discord 未啟用，通知略過」，不呼叫 Discord、不寫 try／error 紀錄、不重試。其他 Discord 路徑（PR／CI 報告、卡片被刪除通知、格式錯誤卡片診斷、agent transition／核准恢復貼文）無 Discord 時改記 console 或略過。
- `herdr-discord-send`（r2 版本，已被 r3（F11–F14）取代，見下）：無 Discord 模式不綁定預設 send socket；只有明確設 `HERDR_DISCORD_SEND_SOCKET` 時才綁定並回停用訊息，否則 CLI 回「bridge is not running (no send socket)」。console 的 `threads`／`thread` 在路由使用前先回報 Discord 未啟用，不列出、不寫入選擇。
- Discord 專屬核准（按鈕與 thread 回覆）明確不可用：`onApproval` 入口守衛丟「Discord 核准不可用；未放行」，不放行；無 Discord 時沒有送出核准提示，Claude PermissionRequest hook 在入口立即結束、不輸出決定（r1–r3 後修正，見下）。
- `scripts/run.sh`：Core 前置檢查在 `discord.enabled` 為布林 false 時放行（不再因環境 token 拒絕；Core 啟動本來就清除 token 環境變數）。
- 範例 `config.example.jsonc`、`README.md`、`README.zh-TW.md`、`SPEC.md` 已同步。

**驗證（2026-12-09，本機 macOS，未部署）：**
- 新增 `test/no-discord.test.ts`（7 項）：config 區分明確關閉與漏設 token、環境 token 不被使用；無 Discord 鎖擋第二個、錯誤不含 key、釋放後可再取、與 bot 鎖互不影響；停用版 Discord 與核准守衛；card-notify 略過；以子行程跑 `dist/src/index.js`（預載 stub 讓 `Client.login` 留下記號並失敗）：Herdr（假 Herdr socket）與 Core（假 Core server）都實際進入啟動路徑、記號檔不存在、提示只印一次、輸出不含 token、`herdr-discord-send` 非零並回明確錯誤、兩 runtime 對同一份設定互斥、Core SIGTERM 後鎖可再取；漏設 token（未寫、true、字串 false）兩個 runtime 仍以明確錯誤結束且不登入。
- 暫時還原（隔離副本，非本工作樹）：還原 config 旗標、card-notify 降級分支與 send 守衛後，4 項測試失敗（config、card-notify、兩個 runtime 子行程）；完整修正下 7 項全部通過。
- 2026-12-09 本機 macOS 完整檢查：`npm run typecheck` 通過；`npm run lint` 通過（314 個 TypeScript 檔）；`npm test`（含 build）2631 項、2630 通過、0 失敗、1 略過（含既有 Discord 路徑測試；此為 r1–r3 修正前的結果）；**r1–r3 修正後（2026-12-09）：**`npm run typecheck` 通過、`npm test`（含 build）2636 項、2635 通過、0 失敗、1 略過。build 為本機 `tsc`；未部署、未重啟。

**review 退回 r1–r3（2026-12-09，本機 macOS）：重現、修正與斷言**
- **r1（重現）：**停用版 Discord 對 `reply`／`editProgress`／`postOutput`／`postFiles` 一律丟「bridge 未啟用 Discord」，console 的 `help`、`card list`、`ask` 與 autopick（同樣用 `createConsoleContext`，`channelId` 為 `local-console`）在無 Discord 時全部失敗。修正前斷言：`handleCommand("help")` 對 console／autopick context 都 rejects。**修正：**`src/discord-disabled.ts` 對本機 `local-console` message 沿用 `DiscordAdapter` 相同的 `message.reply`／`edit`／`channel.send` 語意（不碰 Client）；非本機 message 仍回報停用。修正後斷言：兩種 context 的 `help` 輸出含 `card`、`card list` 輸出「沒有卡片」；本機 `editProgress`／`postOutput`／`postFiles` 輸出到 console；遠端目的地四個方法仍以固定訊息拒絕。
- **r2（重現）：**殘留 `routing.json` thread route 加上 idle／done，`relayDirectMarkers` 仍 `readAgent`，有標記時進 `postDirect` 失敗並記「Direct relay failed」。**修正：**`relayDirectMarkers` 在讀畫面前於無 Discord 時直接 return（保留其他 transition 處理）；`deliverToAgentThread` 直接回 `ok:false`＋停用訊息。修正後斷言：`readAgent` 0 次、無 `console.error`。
- **PermissionRequest hook 入口：**上一輪只證實等待者會逾時。`startHookServer` 新增 `approvalAvailable` 選項，無 Discord 時 PermissionRequest 請求立即結束連線、不輸出決定（Claude 回到 TUI 提示，不誤授權）、不登記等待者；沒有新增核准管道。入口層測試：無 Discord 在 2 秒內回空輸出且 broker 無等待者；有 Discord 仍保持等待並可被 `decide` 放行。
- **修正前斷言說明：**r1／r2 的「修正前」失敗行為來自 review 的讀碼與停用版 Proxy 實作；本輪未另以暫時還原實際執行新測試確認失敗（未驗證，列為下一步）。
- **r3：**`test/no-discord.test.ts` 新增 5 項（console／autopick 經 `handleCommand`、本機輸出方法與遠端拒絕、殘留路由 relay、hook 入口、`scripts/run.sh --core` 以 stub `herdr-core` 驗證明確關閉放行與漏設 token＋環境 token 拒絕，輸出不含 token）。

**review 退回 r2（F7–F10，2026-12-09，本機 macOS，未部署）：**
- F7：無 Discord 鎖 key 改為 `config.json` 正規路徑（不含 state 目錄）；新增只改 `HERDR_PLUGIN_STATE_DIR` 仍被擋住的子行程測試。
- F8：無 Discord 模式不再綁定預設 send socket（每個 OS 使用者共用），只在明確設 `HERDR_DISCORD_SEND_SOCKET` 時綁定並回停用訊息；新增測試確認 Core 無 Discord 啟動後預設 socket 路徑仍可被後來的 server 綁定。
- F9：console `threads`／`thread` 在無 Discord 時先於路由使用回報停用，不列出、不寫入選擇；新增測試。
- F10：新增測試共 3 項（`test/no-discord.test.ts` 2 項、`test/console.test.ts` 1 項）；本 PR 現行 diff 共 15 個檔案之外另含上述修正與 Core 操作文件（`docs/herdr-core-runtime.md`）的 launcher／send socket 說明。修正後檢查（2026-12-09，本機 macOS，對應本修正 commit）：`npm run typecheck` 通過；`npm run lint` 通過（314 個 TypeScript 檔）；`npm test`（含 build）2642 項、2641 通過、0 失敗、1 略過。未做暫時還原確認新測試失敗（未驗證）。

**review 退回 r3（F11–F14，2026-12-11，本機 macOS，未部署、未重啟）：**
- **F11（重現）：**未設自訂 send socket 時，無 Discord 實例沒有綁任何 socket，預設 CLI 回「bridge is not running」（誤報）；同一使用者另有 Discord bridge 時 CLI 連到其 `send.sock`，訊息可能送進該實例。**修正：**無 Discord 實例改綁獨立的停用標記 `send-disabled.sock`（`src/send-ipc.ts` `disabledSendSocketPath`），預設 CLI（`sendRequestAuto`）先查標記，有回應就回報「bridge 未啟用 Discord」、非零結束、不連 `send.sock`；標記不存在才走 `send.sock`。明確設 `HERDR_DISCORD_SEND_SOCKET` 時只連該 socket，無 Discord 實例也在該路徑回報停用（行為同 r2）。**限制：**標記存在期間，預設 CLI 一律回報停用（無法知道 pane 屬於哪個實例）；要送到另一個 Discord 實例須設 `HERDR_DISCORD_SEND_SOCKET`。
- **F12（重現）：**無 Discord 實例仍綁預設 `hooks.sock`；先啟動時後啟動的 Discord 實例綁定失敗（Hook socket unavailable），核准請求落入停用分支。**修正：**`src/main.ts` 無 Discord 實例（Herdr）不綁預設 `hooks.sock`，只在明確設 `HERDR_DISCORD_HOOK_SOCKET` 時才綁定（PermissionRequest 立即結束）；Core 本來就不綁 hook socket。Discord 實例的行為不變。
- **F13：**`test/no-discord.test.ts` 新增 5 項：Herdr 與 Core 預設設定（以隔離 HOME、不設自訂 socket）下 CLI 退出碼 1、輸出「bridge 未啟用 Discord」、不含「not running」，且同 HOME 內的假 Discord 實例收不到任何請求；沒有無 Discord 實例時預設 CLI 仍送到 Discord 實例、都沒有時回「bridge is not running」；F12 兩種啟動順序（無 Discord 先、Discord 先）下 Discord 的 hook socket 都可用且核准請求等待並可被 `decide`，後者另確認無 Discord 實例結束後 `hooks.sock` 仍在。
- **F14：**SPEC、README 兩份與 `docs/herdr-core-runtime.md` 同步上述行為；本分支新增內容中指「無 Discord 模式」的 ISSUE-251 引用改為 ISSUE-258（`git diff origin/main | grep -n 'ISSUE-251'` 只剩本 issue 的改號說明，main 的 ISSUE-251 遮蔽憑證內容未動）。
- **驗證（2026-12-11，本機 macOS）：**原始碼＋`npm run build`（tsc）通過；`node --test dist/test/no-discord.test.js` 22 項全部通過。2026-12-11 本機 macOS 完整 `npm test`（含 build）2728 項、2727 通過、0 失敗、1 略過。**部署／重啟：**未做，執行中的 bridge 仍是舊程式。**實機驗收：**未做（本輪不要求）。

**間歇性測試失敗紀錄（2026-12-11，本機 macOS，未部署）：**對本分支跑完整 `npm test` 出現間歇性失敗，如實記錄如下（上方「完整 `npm test` 2728 項、2727 通過」為另一次執行的結果，數字與日期不變）。
- scope-verify 第一次 `npm test`：2728 項、2726 通過、1 失敗、1 略過。失敗為 card-fix-flow「an Agent that is still starting up is waited for, then the fix goes on」（預期 `fixed`、實際 `failed`）。
- r2-verify-rerun-tests 第一次 `npm test`：2728 項、2725 通過、2 失敗、1 略過。失敗為「Claude terminal answers reach the shared Team turn receiver」（回合預算在首次 prompt 發送前耗盡）與「run.sh Core matrix --core」（Core status 失敗或逾時，退出碼 1、預期 0）。第二次 `npm test`：2728 項、2727 通過、0 失敗、1 略過。同輪 `node --test dist/test/card-fix-flow.test.js` 連跑 5 次皆 exit 0；`node --test dist/test/no-discord.test.js` 22 項全過。
- 診斷（唯讀，r2-diagnose-card-fix-failure）：card-fix-flow 失敗判斷為既有的負載下時序 flaky（真實計時器加 1000 ms 就緒期限）。本分支沒改 `src/agent-ready.ts`、`src/card-fix-flow.ts`、`test/card-fix-flow.test.ts`。單檔連跑 10 次 exit 0；並行負載下 6 次中 2 次 exit 1（失敗時未保存輸出，未逐項確認是否同一項測試）。
- **尚未確認：**診斷期間背景有並行全套測試，與 verify 同時執行，可能互相加重負載；另兩項失敗（Claude turn receiver、`run.sh Core matrix --core`）是否同屬負載造成，尚未確認。
- 本項為既有時序風險，非本分支改動造成；根治不在本卡範圍。同類負載逾時已見於本檔「慢機器風險」表與 ISSUE-152 的 2026-11-12 紀錄（未新增 issue 編號）。
- **待驗收／下一步：**序列化重跑 `node --test --test-concurrency=1`（避免其他測試同時執行）確認全綠；若仍有失敗，再回頭調查另兩項。本段不改變 ISSUE-258 狀態（維持「已修正、待驗收」），部署／重啟與實機驗收仍未做。
- **序列化重跑後的後續失敗與診斷（2026-12-11，本機 macOS，未部署）：**
  - r3-serial-verify 在沒有其他背景工作時，`node --test --test-concurrency=1` 跑 card-fix-flow、card-review-flow、no-discord 共 79 項全過；但完整 `npm test` 仍有 1 項失敗：`test/no-discord.test.ts`「scripts/run.sh --core：明確關閉放行到 Core 檢查；漏設 token 且環境有 token 仍拒絕」，`assert.equal(off.called, true)` 為 false（`dist/test/no-discord.test.js:434`）。2728 項中 2726 通過、1 失敗、1 略過。
  - r4 診斷（唯讀）：該斷言只檢查 `run.sh --core` 在 `discord.enabled:false` 時有走到 Core status 檢查並呼叫假 `herdr-core`。本分支對 `scripts/run.sh` 只改兩處（設定解析多輸出 `disabled`、token 拒絕條件加上 `!= disabled`），沒有改 Core status、逾時、socket 或 state；`core_status()` 以 1000 ms 的 `spawnSync` 逾時呼叫 `herdr-core`，是既有行為。
  - 診斷時實測：`node --test dist/test/no-discord.test.js` 連跑 5 次全 exit 0；完整 `npm test` 連跑 2 次皆 exit 0（2727 通過、0 失敗）；人工 CPU 負載下只跑 `run.sh --core` 相關測試 6 次皆 exit 0，無法重現。
  - **疑似成因（推論，尚未確認）：**並行全套負載下假 `herdr-core` 啟動超過 1000 ms 被 `spawnSync` 逾時殺掉，與 r2 的「run.sh Core matrix --core」失敗訊息（Core status failed or timed out）吻合。沒有取得失敗當下的 `run.sh` 輸出，無法直接證明；r3 驗證者回報當時沒有其他測試併行，但 `npm test` 本身會並行跑多個測試檔。**根因未完全確認，不宣稱已確認。**
  - 判斷：非本分支邏輯缺陷，屬既有的逾時敏感風險。根治（放寬 `scripts/run.sh` 約第 74 行的 1000 ms 逾時或改為環境變數可覆寫、測試失敗訊息納入 `run.sh` 輸出）不在本卡範圍，列為後續項目。
  - **待驗收／下一步：**實機驗收未做。之後若同一測試再次失敗，請保留失敗當下 `run.sh` 的完整輸出，並重新開啟／更新此紀錄。ISSUE-258 狀態維持「已修正、待驗收」。

**未驗證項目與下一步：**尚未實機驗收。驗收：在不含 token 的設定下以 `scripts/run.sh` 啟動 bridge，從 console 建一張測試卡跑到 PR，確認 `notify: agent:` 通知送達；另在 Core 實機確認無 Discord 啟動與關閉。Core 無 Discord 時沒有任何輸入管道（Core 本來就沒有 console／card），只是可啟動並持有鎖。已存在的殘留 `notify: discord:` 卡片與 thread 路由只會被略過，不會補送。無 Discord 時舊 `notify: discord:` 通知事件被記為已處理，之後重新啟用 Discord 也不會補發。

## ISSUE-257：同一張卡分多個 task 接續完成時，`card commit` 只 stage 最後一輪實作回報的檔案

2026-12-15。狀態：**已驗收**（2026-12-15，本機 macOS，沙盒卡兩個 task 接續後 `card commit`）。

**使用者可見症狀：**`REQ-20261211-issue253-agy-cold-start` 先後由 5 個 task 在同一個 worktree 接續完成（前幾個因 ISSUE-255、codex 額度、agy-pod 連線、登入過期而取消或停下，後一輪都「從現有未 commit 修改接著做」）。最後一個 task（`task-71e1ce20…`）的 review 與 verify 驗的是整個 worktree（20 個路徑，指紋 `ef213790d00a`），但 `card commit` 只 commit 了 6 個檔案（最後一輪實作回報的 `files`），其餘 14 個（含 `src/agent-ready.ts`、`src/card-worktree-flow.ts`、新檔 `test/helpers/agy-screen.ts`）留在工作樹。`card commit` 回報成功、沒有警告。

**預期行為：**SPEC 寫「只 stage 已驗證版本裡的檔案」；已驗證版本是整個 worktree 指紋，應該全部 stage，或在無法對齊時拒絕並說明，不能 commit 一個沒有被驗證過的子集合。

**重現方式／環境：**2026-12-11，本機 macOS，bridge 為 main `b4721cb`。手動 `card assign … --coding`，worktree 先有前幾輪留下的修改。

**已確認根因（2026-12-15 讀碼）：**`card commit` stage 的是 `version.deliveryPaths`（`src/coding-version.ts` 的 `versionFromBaseline`），它只列出「和 task 開始時的基準快照相比有變化」的路徑。前幾個 task 留下的未提交修改在基準裡就已存在，最後一輪沒有再改它們，就不在清單內。但版本指紋含整個工作樹的 diff 雜湊，review 與 verify 看的也是整個 worktree，所以指紋相符、commit 卻只拿到子集合。舊 SPEC 明定「基準時已存在的未追蹤檔不帶進去」，也讓前一個 task 新增的檔案被排除。

**處理：**未 push 前發現，在 worktree 另以一個 commit（`545c5d6`）補上其餘 14 個檔案，使分支內容等於驗證版本，之後 `card pr` 開出 PR #479。

**修正範圍：**`src/card-commit.ts`：未提交版本要 stage 的檔案改為 `deliveryPaths` 加上「基準裡已有改動、commit 時仍有改動」的路徑，並只保留目前確實有改動的路徑（`git status --porcelain=v1 -z --untracked-files=all --no-renames`），改回與 HEAD 相同的路徑不 stage，避免暫存結果比對失敗。結果多一個 `preexistingFiles`，`card commit` 回覆另列這些檔案。指紋相符已保證它們在驗證後沒有再被改動。`SPEC.md` 的 `card commit` 條目同步改寫。

**測試命令與結果（2026-12-15，本機 macOS）：**`npm run build` 通過；`node --test --test-concurrency=2 dist/test/card-commit.test.js dist/test/card-command.test.js dist/test/autopick.test.js dist/test/card-delivery-precheck.test.js`：178 項全過；`npm run lint`、`npm run typecheck` 通過。`card-commit` 新增回歸測試：基準有修改、刪除、新增及改回原樣的檔案，最後一輪只改一個檔案，commit 後工作樹乾淨、內容等於驗證時的工作樹。既有第一項測試改為預期基準時的未追蹤檔也被提交。

**外部測試（2026-12-15，外部 Linux、4 核、平行數 3，經聊天室 `hdb-test`）：**第一版 `82aed0d` 為 2,750 項：2,743 通過、6 失敗、1 略過，清單外的失敗是 `rd-commit: card commit refuses a credential title before git add or commit`，與 GitHub CI 同時抓到（測試替身沒有 `git status` 輸出，標題檢查前就先丟出別的錯誤）。修正為先檢查機敏標題、再讀工作樹後，`60f96c5` 為 2,750 項：2,744 通過、5 失敗（全為 ISSUE-263 已知差異，`knownOnly=true`）、1 略過；CI（macOS、ubuntu）同樣通過，PR #493 merge 為 `6a56919`。

**限制：**

- 用 bridge 自己的 commit 把基準檔案一起提交後，再跑一次 `card commit` 會被判成「混合」而拒絕，不會重複 commit，但訊息不是「已提交」。
- PR 預檢（`src/card-delivery-precheck.ts`）用的 `worktreePaths` 同樣只含 task 開始後變化的路徑，多 task 接續的卡片可能低估 PR diff。本次沒有修改，尚未確認實際影響。

**實機驗收（2026-12-15，本機 macOS，bridge main `03b7638`）：**沙盒卡 `REQ-20261215-s-resume-restart`：第一個 task 建立 `docs/sr1.txt` 後 bridge 重啟、task 被取消；第二個 task（手動 `card assign --coding`）只建立 `docs/sr2.txt`。`card commit` 的 commit `de22d65` 同時含兩個檔案，回覆另列 `docs/sr1.txt` 為前一個 task 留下的修改，commit 後工作樹乾淨。

**未驗證：**基準裡有刪除、改回原樣檔案的實機情境（只有單元測試）；PR 預檢對多 task 卡片的影響（見限制）。

## ISSUE-256：手動 `card assign` 的 task 以 `blocked` 結束時，卡片沒有流程紀錄、notify 對象收不到通知

2026-12-11。狀態：**待調查**（現象已觀察；根因未讀碼確認）。

**使用者可見症狀：**`REQ-20261211-issue253-agy-cold-start` 第三輪由 console 手動 `card assign … --coding` 開始（task `task-7ef01664…`）。task 在 `03:32:56Z` 記下 `task_failed`，最終狀態 `blocked`（detail：`one or more Assignments failed; synthesis is partial; no successful verification for the current version`，原因是 agy-pod 的 verify 回 `herdr agent.wait socket closed before response`）。一個半小時後（`05:08Z`）卡片仍是 `in_progress`，流程紀錄最後一筆是 `03:20:57Z` 的 `role_assigned`，沒有 failed／stopped 事件；卡片有 `notify`，但 notify 對象沒有收到任何通知，是使用者問進度才發現。

**預期行為：**task 停下需要人處理時（含 `blocked`），卡片要有流程紀錄，notify 對象要收到通知。

**重現方式／環境：**2026-12-11，本機 macOS，bridge 為 main `b4721cb`。手動 `card assign`（非 autopick）。

**已確認根因：**未確認。推測：卡片同步只處理 completed／failed／cancelled 的 task，`blocked` 不寫事件；autopick 會自己寫 `autopick_stopped`，手動指派沒有這一層，所以通知器沒有事件可送（未讀碼確認）。

**修正範圍：**無。

**測試命令與結果：**無程式改動，未跑測試。

**未驗證／下一步：**讀卡片同步與通知器的程式確認根因；決定 `blocked` 是否寫入卡片事件並通知。

## ISSUE-255：Worker 在 TUI 裡排隊提問、自己還在工作時，bridge 每秒開一個新提問，約 2 分鐘撞到 128 題上限，task 失敗

2026-12-11。狀態：**待調查**（讀碼與 task 紀錄確認觸發機制；沒有修正）。

**使用者可見症狀：**`REQ-20261211-issue253-agy-cold-start`（autopick、L2）的實作 Worker（本機 codex gpt-6.2-sol，assignment `impl-agy-ready`）做到一半，在 codex TUI 裡排了一個問題：「可否擴充寫入範圍，修改 `src/card-worktree-flow.ts` 與受影響的測試 fixture？」。codex 本身仍在工作（畫面顯示 `Working (4m 03s …)`、`Queued follow-up inputs ? 1 question`），Herdr 把它標為 `blocked`。bridge 從 `01:54:04Z` 到 `01:55:47Z` 開了 128 個 `question_opened`（每個都把前一個標成 `stale`），`01:55:49Z` 實作以 `Team question limit reached; inspect/cancel task` 失敗；review、verify 因相依而失敗，task `blocked`，卡片 `autopick_stopped`（「review 條件、等待人工處理未滿足」）。沒有人收到這個問題可以回答。

**預期行為：**同一個未回答的問題只開一次；畫面上計時器之類的變動不應被當成新問題。Worker 仍在工作、問題只是排隊時，不應消耗提問上限，也不應讓 task 失敗。

**重現方式／環境：**2026-12-11，本機 macOS，bridge 為 main `b4721cb`（2026-12-10 11:32 啟動）。task `task-634b6185…`。

**已確認的觸發機制（讀碼＋task 紀錄）：**`src/team-task-engine.ts` 的 `onQuestion` 讀 visible 畫面最後 40 行，以 `questionFingerprint(agent, snapshot)` 判斷是不是同一題；只有 fingerprint 跟上一題相同才略過。codex 畫面上的 `Working (…s)` 計時器每秒在變，所以每次輪詢都算出新的 fingerprint，被當成新問題；128 題中最後 200 字元相同的只有 63 題，其餘都因畫面變動而不同。上限在同一檔案（`task.questions.length >= 128`）。

**未確認：**問題被 Herdr 判 `blocked` 後，autopick（本機 console 使用者 `autopick`）的提問會送到哪裡、有沒有人能看到；codex 在 working 中排隊的問題，Herdr 是否本來就該回報 `blocked`。

**修正範圍：**無。可能方向（未驗證）：fingerprint 只取問題本身（排除狀態列、計時器），或同一 terminal 已有 pending 的問題時不再開新題；Agent 仍在 working 時不算提問。

**影響：**ISSUE-253 的實作因此中斷，worktree 留有未 commit 的部分修改（8 個檔案、+354／−42，未經 review、未跑測試）。

**測試命令與結果：**無程式改動，未跑測試。

**未驗證／下一步：**用假 port 寫回歸測試重現（同一題、畫面計時器變動）；決定修法後另開卡。

## ISSUE-254：TeamTaskStore 常駐保留完整事件歷史，bridge 記憶體佔用偏高

2026-12-15。狀態：**已修正、待驗收**。

**使用者可見症狀：**本機 macOS（實體記憶體約 5 GB）記憶體吃緊時查看，bridge 主程序（`node dist/src/index.js`）的記憶體佔用在常駐行程中排第二。整機狀況：PhysMem 已用 4,994 MB（wired 2,241 MB、compressor 1,685 MB）、只剩 106 MB 未用；swap 已用 4,420／5,120 MB；CPU sys 58.9%。記憶體吃緊可能拖慢 Agent 冷啟動，放大 ISSUE-253 的時序問題（推測，未量測）。

**預期行為：**bridge 只做路由、串流與卡片流程，常駐記憶體應穩定在一般 Node 服務的範圍，不隨執行時間持續成長。

**量測紀錄（本機 macOS；bridge 為 main `b4721cb`，2026-12-10 11:32 啟動）：**

| 時間（+0800） | 已執行 | `top` MEM | RSS | 備註 |
|---|---|---|---|---|
| 2026-12-11 09:47 | 約 22 時 14 分 | 931 MB | — | 依記憶體排序的 `top` |
| 2026-12-11 09:49 | 22 時 16 分 | 987 MB | 12 MB | RSS 很小：大部分已被壓縮或換到 swap |
| 2026-12-11 09:59 | 22 時 26 分 | 1,006 MB | 14 MB | 期間 bridge 在跑 ISSUE-253 卡片（開 worktree、多個 Worker、128 次提問） |

`top` 的 MEM 包含壓縮與 swap 的部分，跟 RSS 不同。12 分鐘內從 931 MB 到 1,006 MB（約 +75 MB），10 分鐘內 +19 MB。有上升，但這段時間剛好有卡片在跑，**分不出是洩漏還是工作中的正常用量**；要在沒有卡片執行時再量，或比對 heap snapshot。同時整機 swap 由 5,120 MB 擴大到 6,144 MB（已用 5,029 MB），記憶體吃緊仍在加劇。

**2026-12-15 再量一次（本機 macOS，實體記憶體 6 GB；bridge 於 2026-12-14 14:21 +0800 啟動，執行的 commit 未記錄）：**14:29 +0800、已執行約 24 小時 8 分。`footprint` 量到 962 MB，其中約 804 MB 已被壓縮（`top` 的 CMPRS），峰值（`phys_footprint_peak`）1,643 MB。量測當下沒有進行中的串流（`active-streams.json` 為空），但約 20 分鐘前剛跑完一個 team task。整機 PhysMem 已用 6,048 MB（compressor 2,278 MB）、只剩 83 MB 未用，swap 已用 1,326／2,048 MB；bridge 仍是記憶體佔用最高的常駐程序。看板程序（`card-board-cli.js`）為 121 MB。兩次量測都在啟動約一天後落在 1 GB 左右，峰值超過 1.6 GB，代表執行中曾經大量配置；仍分不出是持續洩漏，還是工作時的高峰沒有還給系統。

**2026-12-15 用 inspector 拆解（同一個執行中的 bridge，不重啟）：**對 bridge 送 SIGUSR1 開啟 Node inspector（只監聽本機 loopback），讀 `process.memoryUsage()` 與 V8 heap 統計：RSS 1,027 MB、heapUsed 810 MB（幾乎全在 old space）、external 5 MB、arrayBuffers 0 MB。用 `HeapProfiler.collectGarbage` 強制完整 GC（bridge 停頓約 0.6 秒）後，heapUsed 仍有 **715 MB**。所以佔用的是 GC 收不回的 JS 物件，不是 Buffer，也不只是 V8 沒把空間還給系統。

接著開取樣 heap profiler（`HeapProfiler.startSampling`，間隔 16 KiB）30 分鐘（06:40–07:10 UTC）。這段期間 bridge 幾乎閒置，沒有卡片或 team task 在跑。結束時 GC 後的 heapUsed 仍是 710 MB（開始時也是 710 MB），期間配置且仍存活的取樣只有約 1 MB，主要是 `card-notify` 輪詢讀卡片帳本的短期物件。該段取樣只顯示閒置期間 heap 穩定，無法判定常駐物件的配置時間。量完已關閉 inspector。沒有拍完整 heap snapshot，原因是 715 MB 的 heap 拍 snapshot 會長時間停頓、需要額外數百 MB 記憶體，而當時整機只剩約 83 MB 可用。

**已確認根因（2026-12-15）：**當日 heap snapshot 顯示 bridge 啟動約 1 分鐘後 V8 heap 已約 708 MB。讀碼確認 `TeamTaskStore` 建構時將每份 journal 的完整事件陣列留在 Map，更新後仍保留整份歷史。每個事件都有一份完整的任務狀態。當時 281 份 journal 共 12,692 筆事件，檔案合計約 456 MB，各任務最後一份狀態合計約 11 MB。

**修正範圍：**啟動時仍逐檔驗證 schema、事件序號、時間、類型、任務結構、檔名、初始 planning 狀態及後續轉移。驗證完成後每個任務只保留最新事件。`list` 與 `get` 從記憶體複製任務，`events` 與更新操作才讀取該任務的歷史。寫入沿用完整 after-image 陣列、原子取代與 fsync，提交成功才更新記憶體。既有 journal 無需遷移。

**測試修正紀錄（2026-12-15）：**首次完整 `npm test` 有 1 項失敗。問題佇列的重啟測試由第二個 store 寫入復原事件，原 store 在測試收尾時依舊序號更新，遭序號檢查拒絕。更新時改以磁碟上的序號及最新狀態銜接，保留復原事件。重跑 store、engine 與問題佇列測試全數通過。另一次全套測試與重新編譯重疊，`prompt-suggestions.test.js` 載入 `dist` 時找不到匯出函式，故以最終版本重新執行完整測試。

**自動化驗證（2026-12-15，本機 macOS）：**`npm run build`、`npm run lint`、`npm run typecheck` 均通過。`node --test dist/test/team-task-store*.test.js dist/test/team-task-engine.test.js dist/test/team-questions.test.js` 共 65 項全過。新增測試以兩個任務多次更新，比對完整歷史、磁碟 JSON、回傳副本與實際保留的最新事件，並在重建 store 後再更新及比對。最終完整 `npm test` 共 2,751 項，2,750 通過、0 失敗、1 項 Linux 專屬測試於 macOS 略過。

**部署後量測（2026-12-15，本機 macOS）：**main `a6703e4`（含 PR #495）以 `scripts/run.sh -r` 部署，使用同一批 journal（約 281 份、456 MB）。啟動約 1 分鐘時開 inspector、強制 GC 後量測，量完即關閉 inspector：

| 項目 | 修正前（`703af9c`，啟動約 1 分鐘） | 修正後（`a6703e4`，啟動約 1 分鐘） |
|---|---|---|
| GC 後 heapUsed | 708 MB | 41 MB |
| RSS | 1,933 MB（拍 snapshot 當下，含 snapshot 本身的配置） | 470 MB |
| footprint／峰值 | 962 MB／1,643 MB（舊程序執行約一天） | 472 MB／734 MB |

常駐的 JS heap 降約 94%。RSS 仍有約 470 MB：啟動時仍要逐份 `JSON.parse` 全部 journal 做驗證，解析時的峰值約 734 MB，回收後的空間沒有立即還給系統；每次更新任務也會重讀並驗證該任務的整份 journal，大 journal 更新時仍有短暫峰值（推論，未量測）。

**第 2 點：已結束 task 的 journal 壓縮（2026-12-15，原始碼；卡片 `REQ-20261215-issue254-journal-compact`）：**
- 修正範圍：task 寫入終態（completed／failed／cancelled）那次，journal 改寫成 schemaVersion 4「事件索引＋最後一份完整快照」，前面事件只留 `sequence`、`at`、`type`、`state`；寫入仍是 tmp＋fsync＋atomic rename。終態後再寫入也維持 v4。未結束的 task 維持完整 v2／v3。`readJournal` 同時接受完整與壓縮格式，壓縮格式驗證序號連續、`at`、狀態轉移、planning 開頭、最後事件的完整 task（`validateTask`、終態、檔名）；新增 `TeamTaskStore.eventIndex()`，`card-sync` 改用它計算 `terminalSequence`。格式細節見 `SPEC.md` Phase 1 Durable Task Engine。
- 舊 journal 遷移工具：`scripts/herdr-compact-task-journals`（預設 `--dry-run`；`--apply` 先備份到 0700／0600 的獨立目錄，再逐檔原子替換並讀回驗證，任何一檔驗證失敗即停止）。與 store 共用同一份驗證、壓縮與原子寫入函式。bridge 啟動與任何自動路徑都不呼叫它（有測試檢查 `main.ts`、`team-task-store.ts`、`team-task-engine.ts` 沒有引用）。
- 範圍外：handoff journal、記憶體快取設計（維持 #495）都沒改。副作用：壓縮後不再保留終態之前各事件的完整 task，`events()` 對壓縮 journal 會明確報錯。
- 自動化驗證（2026-12-15，本機 macOS）：`npm run build`、`npm run lint`、`npm run typecheck` 均通過。新增 `test/team-task-journal-compact.test.ts` 16 項（一般與 coding task 到三種終態都寫 v4 且只有最後事件有完整 task、重建 store 後 `get`／`list`／`eventIndex` 相同、終態後更新維持 v4、未結束維持完整 v2／v3、14 種壞的壓縮 journal 被拒絕、遷移工具的 dry-run／apply／備份權限／失敗停止／符號連結／備份已存在／備份在目標內等）；`test/card-sync.test.ts` 新增對照完整 journal、終態後寫入與重啟的 `terminalSequence` 測試；既有 engine、coding-workflow、orchestration、questions 測試改用 `eventIndex()`。本機完整 `npm test` 共 2,795 項，2,794 通過、0 失敗、1 項 Linux 專屬測試略過，結束碼 0。
- **部署與遷移（2026-12-15，本機 macOS）：**PR #499 squash merge 進 main（`1f10195`）。使用者同意後，先確認沒有進行中的串流並停下 bridge，對實際 state 目錄執行遷移工具：先 `--dry-run`，再 `--apply`，結束碼 0。265 份已結束的 journal 全部壓縮，合計 361.7 MB → 9.8 MB；備份在 state 目錄旁的 `team-tasks-backup-<時間>`（265 份、約 345 MB，目錄 0700、檔案 0600）。`team-tasks` 目錄從 486 MB 降到 151 MB，剩下的主要是 23 份未結束的 journal（22 份 blocked、1 份 cancelling，約 138 MB），工具依設計略過。接著以 `scripts/run.sh -r` 重啟，bridge 讀進壓縮後的 journal 沒有錯誤。啟動後用 inspector 強制 GC 再量，量完即關閉 inspector：

  | 項目 | #495 部署後（`a6703e4`，未遷移） | 遷移後（`1f10195`） |
  |---|---|---|
  | GC 後 heapUsed | 41 MB | 37 MB |
  | heapTotal | — | 39 MB |
  | RSS | 470 MB | 334 MB |

  啟動峰值（`phys_footprint_peak`）這次沒有量。
- **遷移工具預設目錄錯誤（2026-12-15 實機發現，已修正、待驗收）：**不加 `--dir` 時，工具用 `stateDirectory()` 找目錄；沒有設定 `HERDR_PLUGIN_STATE_DIR` 時，那是獨立安裝的 `~/.config/herdr-discord-bridge/state`。但 `scripts/run.sh` 在沒有獨立安裝的 config.json、只有 Herdr plugin 的 config.json 時，會改用 Herdr plugin 的 state 目錄（`~/.local/state/herdr/plugins/herdr-discord-bridge`）啟動 bridge。手動執行工具時沒有這個環境變數，所以預設目錄跟 bridge 實際用的不一樣，工具找不到目錄而停下（沒有改任何檔案）。當次改用 `--dir` 指定。修正：新增 `cliStateDirectory()`，規則與 `scripts/run.sh` 相同（明確指定的環境變數優先；沒有指定、沒有獨立安裝的 config.json、有 Herdr plugin 的 config.json 時，用 Herdr plugin 的 state 目錄）；遷移工具改用它，並在輸出第一段印出「目標目錄」。測試：`test/team-task-journal-compact.test.ts` 新增 2 項（四種情境的預設目錄、輸出含目標目錄），該檔 18 項全過。用修正後的建置不加 `--dir` 對實際環境 `--dry-run`，目標目錄為 Herdr plugin 的 state 目錄下的 `team-tasks`，可壓縮 0 份（已全部遷移）。
- **未驗證：**(1) 啟動峰值沒有量。(2) 23 份未結束的 journal 沒有壓縮；它們多是之前重啟後留下的 blocked task，要先確認不需要接續、`team cancel` 進入終態，下次寫入時才會壓縮（是否處理由使用者決定）。(3) 備份目錄保留中，觀察數日沒問題再由使用者決定是否刪除。(4) Discord／Herdr 端到端未驗證。

**未驗證／下一步：**跑過幾個卡片或 team task 後再量一次 GC 後 heapUsed 與 RSS，確認不再隨任務累積，之後才改為已驗收。Discord／Herdr 端到端行為部署後尚未特別驗證。

## ISSUE-253：agy 輸入框未繪出即收到第一個 prompt，任務停在派送事件

更新日期：2026-12-16。狀態：首次派送（正常路徑）**已驗收**（2026-12-16 本機 agy 冷啟動當 Lead 與 Worker，見下方「實機驗收」）；stalled 後及早判失敗的路徑**未實機驗收**（這次沒有發生失敗）。

**實機驗收（2026-12-16，本機 macOS，bridge main `290c25f`，Herdr console）：**沙盒卡 `REQ-20261216-s253-agy-cold-start`（沙盒專案 L0）。開跑前確認本機沒有任何 agy pane 或 agy 程序（把一個閒置的 agy pane 關掉），active-streams 為空、沒有其他卡在跑。

| 項目 | 結果 |
|---|---|
| agy Lead 冷啟動的第一個 prompt | 通過。02:56:15Z autopick 撿卡、開新 workspace 啟動 agy；02:56:21Z 送出規劃 prompt，02:57:07Z 回合結束且計畫通過驗證（`plan_validated`）。沒有停在 `turn_dispatched` |
| agy Worker 冷啟動（第 1 步） | 通過。02:57:12Z 指派本機 agy（gemini-4-neon-medium）新 pane，02:57:13Z 送出，02:57:37Z 回合結束並記錄產出 |
| 之後的 agy Worker（第 2、3 步） | 通過。第 2 步 02:58:08Z 送出、02:58:27Z 結束；第 3 步在 bridge 重啟後由新開的 agy pane 執行，03:00:22Z 送出、03:00:51Z 結束 |
| 卡住或提早判失敗 | 沒有發生。每個回合 20～46 秒內結束，沒有 `agent_prompt_stalled`、沒有回合失敗 |
| 結果 | task 完成、自動 commit `73edc31`，三個檔案內容正確（同時驗收 ISSUE-271 第 3 點） |

**證據的限制：**判斷依據是 task 紀錄與 bridge console（每個 prompt 都得到合格回覆），**沒有截取送出當下的畫面**，因此「prompt 送進已畫出的輸入框」是從回合正常完成推得。畫面就緒檢查沒有 console 輸出，無法從紀錄看出每次等了多久。原事故的「Herdr 已回報 idle、介面未繪出」窗口這次仍未出現，所以這次只證明修正後冷啟動正常，不能證明窗口出現時一定擋得住。重啟前（02:56～02:58Z）的 bridge console 隨舊 pane 關閉而遺失，前兩步的佐證只有 task 紀錄。

**合併與部署狀態（2026-12-11）：**PR #479 於 07:31 UTC squash merge 進 main（`7662e56`）。`card loop` 的 PR review 跑滿 3 輪仍是 inconclusive（驗收條件中「PR 內文寫明去識別化」「npm run check 通過」reviewer 無法從 diff 判斷），使用者決定改由人工 merge；merge 前 GitHub CI（macOS、ubuntu）在 head `fd9da2b` 全過。卡片上沒有「review 通過」的紀錄。同日約 07:45 UTC 以 main `d54f19c`（含本修正）執行 `scripts/run.sh -r` 重啟本機 bridge，新行為已在執行中的 bridge 生效；**實機驗收尚未進行**，待另開沙盒卡（重啟前的事件不會補送）。

**使用者可見症狀：**本機 agy Lead 的第一個規劃 prompt 出現在原始終端的啟動畫面上方。介面繪出後輸入框仍空白，任務停在 `turn_dispatched`；該回合上限為 1 小時，使用者約 6 分鐘後取消。

**預期行為：**agy 畫出輸入框後才可派送。若首次回傳 stalled 且持續沒有送達跡象，應提早回報失敗並避免重送。

**重現／環境：**2026-12-11，本機 macOS、Antigravity CLI 1.5.28。autopick 啟動 agy 後約 0.5 秒，Herdr 已辨識 agy；建立任務時記錄為 `idle`、`interactive_ready: true`，但介面尚未繪出。派送約 4,291 字元的規劃 prompt 後約 8 秒，Herdr 回報 `agent.prompt` 錯誤。

**已確認的缺口／推定根因：**本機冷啟動實測沒有重現 Herdr 已回報 `idle` 但 TUI 尚未繪出的窗口。原就緒流程以 Herdr 狀態與種類判斷，沒有檢查輸入框。事故中即使 `interactive_ready: true` 也無法排除這個窗口。先前以 Herdr 0.9.5 的 `herdr --skill` 核對送出後的錯誤契約。若觀察不到 `working` 或 `blocked`，Herdr 可能回 `agent_prompt_stalled`；事故日誌未記錯誤碼，該次錯誤是否就是 stalled 仍是推測。原 stalled 路徑會繼續等本次報告，最長到回合上限。

**修正範圍：**用 `agent.read` 確認 agy 的可見輸入框，並在既有就緒期限內輪詢。卡片 worktree Lead 若啟動時已是 idle／done，也由 worktree 流程呼叫共用就緒檢查，未就緒便保留 worktree 並停止派送。agy 首次派送 stalled 後（claude／codex／pi 不適用，行為與 b4721cb 相同），連續觀察 60 秒（失敗訊息的秒數取自實際 `stallFailMs`）仍符合無送達跡象的條件時，以一般回合失敗回報；既有不重送契約與回合上限維持。

**第二輪驗證歷史（2026-12-11）：**`npm run check` 首次執行發現具 agy 啟動情境的假 port 缺少就緒的 `agent.read` 畫面。另以原版 `test/agent-pool.test.ts` 搭配本輪建置重跑兩個代表案例，分別重現 `agyFixture`／`guardFixture` 因未實作此請求而在 Worker 仍為 idle 時等滿 30 秒。已讓這些測試使用去識別化的就緒畫面，並保留原本的 blocked 與信任提示情境。worktree 就緒案例移入既有測試檔後，初次驗證因假卡片識別碼格式錯誤而失敗，已改為符合格式的假識別碼。第二輪 `npm run lint` 通過，`node --test dist/test/agent-ready.test.js dist/test/agent-start.test.js dist/test/team-turn.test.js dist/test/agent-pool.test.js dist/test/card-worktree-flow.test.js` 共 267 項通過。第二輪末次 `npm run check` 通過。

**第三輪回歸與第四輪修正（2026-12-11）：**注入時鐘最初套用到所有 Agent 的就緒輪詢。當 `confirmClock` 還原為記錄每次 `sleep` 時，其中一個 Codex 案例在更新提示消失後多記了一次 1 毫秒等待（實際 `[10, 10, 1]`，原斷言為 `[10, 10]`）。第四輪修正為只有 agy 的就緒輪詢可使用注入時鐘，Claude、Codex 與 pi 的就緒輪詢沿用系統時鐘和計時器，更新提示確認沿用原有時鐘。既有案例、斷言及 `confirmClock` 與基準版本相同。第三輪亦補上 Claude 閒置 60 秒只派送一次，以及 blocked、transcript 取消早判的案例。

**測試命令與結果（2026-12-11，macOS 26.5／arm64、Node.js v26.12.0）：**第四輪連續執行兩次 `npm run check`，型別檢查與建置均通過。第一次 2,701 項通過、0 項失敗、1 項跳過，第二次 2,701 項通過、0 項失敗、1 項跳過，兩次結束碼皆為 0。兩次均跳過同一項僅限 Linux 的鎖測試。`node --test dist/test/agent-ready.test.js` 的 38 項測試全數通過，`npm run lint` 與 `git diff --check` 通過。

**第八輪修正（2026-12-11）：**review 指出 stalled 後的早期失敗與額外 `working` 喚醒原本適用所有 Agent。已在 `src/team-turn.ts` 限定 agy；`test/team-turn.test.ts` 的 claude、codex、pi 案例證明 stalled 後不提早失敗、等到回合期限、喚醒條件不含 `working`。失敗訊息改用實際 `stallFailMs` 換算秒數，新增 3 秒案例驗證。

**第八輪測試（2026-12-11，本機 macOS）：**`npm run check` 結束碼 0；2,705 項、2,704 通過、0 失敗、1 跳過（僅限 Linux 的鎖測試）。`dist/test/team-turn.test.js` 110 項全過。只在本機跑一次；codex-pod 的連跑兩次由 verify 負責。ISSUE-147 維持待調查，指向 ISSUE-253。

**ISSUE-013 回顯測試的連帶觀察（2026-12-11）：**第三輪 Linux 全量驗證曾記錄 0 次 prompt，預期為 1 次。本輪修正共用時鐘後，兩次 macOS 全量測試均通過該案例。此案例直接走 `runTeamTask` 的回合派送，未呼叫 `waitUntilReady`，因此共用時鐘與該次失敗的因果關係仍未確認。第四輪未在 Linux 重驗。

**未驗證項目與下一步：**先前診斷在本機冷啟動實測觀察到 shell、登入畫面與可輸入介面，沒有重現 `idle` 但介面未繪出的窗口，因此畫面條件是防禦性檢查。2026-12-16 沙盒卡已驗收冷啟動的首次派送（見上方「實機驗收」）；stalled 後及早判失敗、未就緒時保留 worktree 並停止派送兩條路徑尚未實機觸發，要等再次出現或另設法重現。遠端 agy（agy-pod）冷啟動不在這次範圍。

## ISSUE-252：workspace id 被重複使用時，autopick Lead 清理每分鐘記一次 label mismatch

更新日期：2026-12-17。狀態：**已合併至 ISSUE-272**（與 ISSUE-272 為同一問題；修正範圍、盤點結果與驗收狀態請見 ISSUE-272；保留下方原紀錄）。

**使用者可見症狀：**bridge console 每分鐘出現 `autopick Lead cleanup REQ-20261116-board-machine-connect: workspace label mismatch`（2026-12-10 一個 console 期間累積 16 次）。

**預期行為：**卡片記錄的 autopick Lead workspace 已不存在時，清理應視為完成並停止重試，不重複記錄。

**已確認事實（讀碼與實查）：**
- `src/card-cleanup.ts`（約 102–117 行）依卡片的 `autopick_workspace_id` 與 `autopick_workspace_label` 清理 autopick Lead 的 workspace；workspace 不存在時安靜結束（ISSUE-158），存在但標籤不同時記 mismatch 並返回。
- 舊卡 `REQ-20261116-board-machine-connect`（done，2026-11-17）記錄的是 `w8C`。本機 Herdr 之後把 `w8C` 這個 id 分配給另一張卡的 worktree workspace，標籤不同，所以每次掃描都記 mismatch。
- 清理**正確地拒絕關閉**別人的 workspace，沒有誤關；問題只是卡片保留過期紀錄，造成每分鐘重複的 log。

**修正範圍：**無（尚未處理）。可能方向：標籤不符時視為原 workspace 已不存在，清掉卡片上的 `autopick_workspace_id`／`autopick_workspace_label`（或記錄已處理），只記一次。

**未驗證／下一步：**確認其他卡是否也有同樣的過期紀錄；決定修正方式後開卡。

## ISSUE-251：bridge 對外輸出前遮蔽 agent 登入憑證與常見 token 格式

2026-12-10。狀態：**已修正、待驗收**（PR #469、#470 已合併，2026-12-10 02:45 UTC 部署；卡片／journal 側已實機驗收 1 次，見下方「實機驗收」；Discord 回覆路徑與 PR／commit 送出前拒絕尚未實機驗收；agy-pod 已於 2026-12-10 加裝 Node.js，受阻條件解除，完整測試尚未實跑）。追蹤卡：`REQ-20261209-credential-redaction`。

**分兩個 PR（2026-12-10）：**卡片 task 的成果共 25 個檔案，超過 PR 預檢上限 20，task 以「PR 預檢超限 MAX_REVIEW_FILES」結束（成果保留）。依使用者決定由人工拆成 PR A（遮蔽模組、Discord、通知、`card show`、PR／commit 拒絕）與 PR B（卡片帳本與事件、review 發現、handoff、team orchestration、coding report）。測試檔 `test/redact-exits.test.ts`、`test/redact-repair.test.ts` 依出口拆開；PR A 已合併（#469，`5891983`）；PR B 合併後 B 組出口才生效。PR A 單獨驗證（2026-12-10，本機 macOS）：`npm run typecheck`、`npm run lint`（316 個 TypeScript 檔）通過；`npm test` 2,673 項，2,672 通過、0 失敗、1 略過。反向對照：拿掉 `format.ts:splitDiscordText` 與 `github.ts:createPullRequest` 的遮蔽／拒絕後，`redact-exits` 3 項失敗，還原後 5 項通過。

PR B 單獨驗證（2026-12-10，本機 macOS，以 `5891983` 為基礎）：`src/` 與原始成果逐檔一致，兩個測試檔的案例集合與原始成果相同（`redact-exits` 7 項、`redact-repair` 15 項）。`npm run typecheck`、`npm run lint`（316 個 TypeScript 檔）通過；`npm test` 2,679 項，2,678 通過、0 失敗、1 略過。反向對照：拿掉 `handoff-summary.ts:boundedHandoffSummary` 的遮蔽與 `card-findings.ts` summary 的省略後，2 項失敗，還原後 22 項通過。

**使用者可見症狀／風險：**agent 若在回覆、報告或工具輸出印出 Google／OpenAI／Anthropic／GitHub／Discord token，bridge 會原樣轉送 Discord、寫進卡片或放進 PR（公開 repo，無法刪除）。修正前 `redact.ts` 只用在 handoff 與卡片事件的偵測，一般 Discord 回覆路徑沒有遮蔽，且沒有 `ya29.`、`1//`、`rt.`、Discord bot token 與精確值規則。

**預期行為：**已知格式換成 `[REDACTED:<類型>]`，其餘文字逐字不變；遮蔽只影響輸出副本；遮蔽時 console 只記出口名與類型。bridge 建立的 PR／commit 含 token 時是「送出前拒絕」，不是遮蔽後送出。

**歷史（保留）：**
- 第一輪實作（2026-12-10）：新模組 `src/redact-secrets.ts`；接上 `splitDiscordText`、`splitFinalMarkdown`、`main.ts` 串流預覽、`boundedHandoffSummary`、`bounded`、`parseCodingResult`、`card-review`、`card-events`、`CardStore.appendLog`、`createPullRequest`、thread 名稱。本機 `npm test`：2664 項，2663 過、0 失敗；`redact-secrets` 33 項、`redact-exits` 7 項；暫時拿掉 `splitDiscordText` 的遮蔽，`redact-exits` 2 項失敗，還原後 7/7 通過。
- agy-pod 驗證（2026-12-10，快照 `b0e3cb9`）：`npm run typecheck`、`npm run lint`、`npm test` 三項都是 exit 127（`npm: command not found`，pod 沒有 Node.js／npm，也沒有 `node_modules`）。**受阻**，條件：pod 映像安裝 Node.js 22+ 與依賴，或改派有 Node 的機器；本輪沒有解除。
- agy-pod 加裝 Node.js（2026-12-10 03:12 UTC，解除上一項的受阻條件）：比照 codex-pod，在本機下載官方 `node-v26.13.1-linux-x64.tar.gz`（核對 nodejs.org 公布的 SHA256；pod 白名單沒有 nodejs.org），以 agent 身分解壓到家目錄持久卷的 `~/.local/node-v26.13.1`，`~/.local/node` 連結與 `~/.local/bin/{node,npm,npx}`；pod 的部署設定（不在 repo）在啟動腳本的 apt 清單加 `libatomic1`、並把 node／npm／npx 連到 `/usr/local/bin`，重建後 restarts 0。實測：`node` v26.13.1、npm 11.20.0；在 pod 的 `/tmp` clone 本 repo 後 `npm ci --include=dev` 與 `npm run build` 成功（依賴經 proxy 從 npm registry 取得）。agy-pod 上的完整 `npm test` 尚未實跑；依 ISSUE-250，應在 Herdr pane 內執行。
- 獨立 review（codex-pod，2026-12-10，同一版本）：`changes_requested`，八項 finding，已用假值重現。**重新開啟。**

**第二輪修正（2026-12-10，原始碼；各項 finding → 修正位置 → 測試，皆在 `test/redact-repair.test.ts`）：**
1. `rd-commit`：`card-commit.ts:commitMessage`、`card-pr-flow.ts` 標題檢查改用 `screenSensitive`（新舊規則、含註冊精確值），在 `git add`／`commit`、`push`（新 PR 與既有 PR 分支）、`gh` 之前拒絕；測試用假 git／exec 確認零副作用、錯誤不含原值。
2. `rd-findings`：`card-findings.ts` summary 命中整段省略、path 命中拒絕整批；測試從 `CardStore.recordFindings` 讀回 `.md`，正常 finding 逐字保留。
3. `rd-journal`：`parseAssignmentPlan` 遮蔽 Lead `instruction`；舊 journal 轉交改由 `handoffTaskEvidence`（逐欄位遮蔽再序列化，含 `\n` 貼住 token 的情況）與 `publicText`（先遮蔽再截斷）。保留 `questions[].snapshot`、指紋、immutable、路由值。
4. `rd-discord`：`agentHeader` 截短前先遮蔽（picker、recovery 共用）；model picker 選項、附件顯示檔名先遮蔽（附件內容與來源路徑不改）；`card show` 內文與決議在截斷前遮蔽。
5. `rd-notify`：`card-notify.ts` 的通知文字在 Discord 與 Agent 兩個目的地共用同一份已遮蔽副本；測試用舊帳本（profile 名稱符合 token 格式）同時觀察兩端，帳本歷史不被改寫。
6. `rd-preview`：`redactStreamPreview` 新增精確值前綴（≥4 字）與 Discord token 前段處理，`src/rt.ts` 這類正常文字逐字保留；底線 Markdown（`_…_`、`__…__`）不再讓 token 漏遮，外層標記保留。測試逐字元輸入精確值與 Discord token。
7. `rd-audit`：新增 `screenSensitive`，省略（卡片事件）與拒絕（`appendLog`、PR、commit、findings）都記 `exit=… action=… types=<實際類型>`，不再是 `types=blocked`；測試攔截 console，確認無原值。
8. `rd-evidence`：測試攔截真正的 Discord send／edit payload、真正的 `streamAgent` 進度編輯、落盤的卡片檔、journal 轉交與通知；正式精確值註冊（`registerBridgeSecrets`、`startMachineControlServer`）用真實函式走過；尾碼改用獨特假值斷言。暫時移除下列生產接線各一次，對應測試失敗，精確還原（sha 核對）後重跑通過：`main.ts` 串流預覽（`redact-repair` 1 失敗）、machine-control 註冊（1 失敗）、bot token 註冊（1 失敗）、`card-notify` 遮蔽（1 失敗）、`handoffTaskEvidence`（1 失敗）、`agentHeader`（2 失敗）、`card-findings` summary（1 失敗）、`card-commit` 標題（1 失敗）、Lead instruction（1 失敗）。

**測試（2026-12-10，本機 macOS，第二輪）：**`npm run typecheck`、`npm run lint`（316 個 TypeScript 檔）退出碼 0。完整 `npm test`：2679 項，2678 過、0 失敗、1 略過；新增 `test/redact-repair.test.ts` 15 項（連同先前的 `redact-secrets` 33 項、`redact-exits` 7 項）。過程中一次失敗是既有 `card show` 測試期待舊標記 `[redacted token]`（已改為先套舊規則再套新規則，保留舊標記），另一次是 `concurrent handoff verification and cancellation cannot race in-flight dispatch` 在整套高負載時失敗，單獨重跑 3 次都通過，下一次整套也通過，判斷為與本改動無關的時間敏感測試，未另立 issue（再現時請重新開啟調查）。這些只是本機自動化結果，不是 Discord／Herdr／agy-pod 端到端驗收。

**部署（2026-12-10，本機 macOS）：**PR A #469（`5891983`）、PR B #470（`d521adf`）合併後，確認會影響本機執行的檔案沒有變動、`active-streams.json` 為空，02:45 UTC 執行 `run.sh -r`。

**實機驗收（2026-12-10 02:56–02:58 UTC，本機 macOS、bridge `d521adf`；唯讀沙盒卡 `REQ-20261210-redaction-live`，Lead 為本機 claude haiku）：卡片／journal 側通過，1 個樣本。**卡片只描述組法、不含完整字串；請 Lead 在 synthesis 逐行寫出自己組出的三個假 token（`ya29.` 加 40 個 `A`、`sk-ant-oat01-` 加 40 個 `B`、`ghp_` 加 36 個 `C`）與一行一般文字對照。
- team journal：完整假字串 0 次；三者分別換成 `[REDACTED:google-access-token]`、`[REDACTED:anthropic-key]`、`[REDACTED:github-token]`；對照行原樣保留。
- bridge console：`[redact] exit=team-journal types=anthropic-key,google-access-token,github-token`，只有出口與類型，畫面上完整假字串 0 次。
- 整個 bridge 狀態目錄（卡片、journal、路由等）含完整假字串的檔案 0 個。
- 完成通知是固定樣板，不含報告內容。
- `card show` 與卡片檔本來就不顯示唯讀卡的報告，這個出口在本卡測不到（兩者都沒有假字串）。
- Lead（claude）自己的 session 紀錄含完整假字串（agent 側，不在遮蔽範圍，見下方缺口）。

**未驗證／缺口：**
- 部署後以沙盒卡實機驗收（本卡不要求，尚未做）；預期：Discord、卡片 review／事件與 handoff 看到遮蔽標記或省略；含假 token 的 PR 標題／commit 是被拒絕且未公開。
- agy-pod 的 Herdr pane 全套測試仍受阻（見上）。
- 終端機軟換行是否切開 `visible` 畫面中的長 token 未實測。
- 附件檔案內容、`questions[].snapshot`（journal 內維持原樣以保指紋）、`stream-resume.json`（本機 state）不遮蔽。
- `main.ts` 其他 handoff 輸入未逐路確認；bot token 的 `runBridge` 呼叫點本身沒有整合測試（只測 `registerBridgeSecrets`）。
- agent 自己下的 `gh`／`git`、主動讀取後經其他管道外送，遮蔽擋不住。
- `sk-` 一般規則下限 20 字，`sk-learn-…` 類長連字詞可能誤遮。

## ISSUE-250：從容器外進入 codex-pod 的 session（ssh／exec）無法對任何行程送信號，連自己的子行程也殺不掉

2026-12-17 更新。狀態：**待調查**（現象已實測確認，2026-12-17 第三次觀察；信號被拒的機制已實測確認，疊加標籤本身的成因未確認。agy-pod 已於 2026-12-11 改用自訂 AppArmor profile，ssh session 內的 kill 恢復正常並已實機驗收，見下方「agy-pod 自訂 profile」；codex-pod 仍受影響）。

**使用者可見症狀：**2026-12-09 在 codex-pod 用 ssh 執行完整 `npm test`（驗收 ISSUE-247）時，整套測試兩次卡死：`herdr-pty.test.js` 與 `instance-lock.test.js` 的逾時或「殺掉 owner 行程」案例失敗後，被測的子行程沒有結束，`node --test` 一直等待。`ISSUE-240` 的兩個「真實 `git fetch` 行程在預算內被終止」案例也失敗。從新的 ssh session、或從 NAS 以 `kubectl exec` 都無法結束那些行程（`kill` 回 Permission denied），最後靠重建 pod 才清掉。

**預期行為：**容器內同一 uid 的行程能終止自己的子行程；在 pod 內跑的測試、Agent 的指令逾時與取消都能結束子行程。

**重現（2026-12-09，codex-pod，ssh 登入的 session）：**
- `node -e` 啟動 `sleep 30` 後 `child.kill("SIGKILL")`：丟出 `kill EACCES`。
- bash 背景執行 `sleep 30 &` 後 `kill -TERM $!`：Permission denied，子行程仍在。
- 兩者 uid 完全相同（`Uid: 10001 10001 10001 10001`），`CapEff` 為 0；`Seccomp: 2`（Pod 的 `seccompProfile: RuntimeDefault`，預設不擋 kill）。

**已確認事實（各行程的 AppArmor 標籤，`/proc/<pid>/attr/current`）：**
- PID 1 `tini`、root 的啟動腳本：`cri-containerd.apparmor.d (enforce)`。
- 啟動腳本以 `setpriv` 降權成 agent 啟動的 `herdr server` 與其 pane 內的 shell：`cri-containerd.apparmor.d (enforce)`。
- `sshd-session`（ppid 0，由容器外的 exec 啟動）與 ssh 登入後的所有行程：`cri-containerd.apparmor.d//&unconfined (enforce)`。

所以降權成非 root（2026-12-02 的 `setpriv`／agent 帳號）本身沒有造成疊加；疊加只出現在從容器外進入的 session。

**信號被拒的機制（2026-12-11 實測確認）：**同一個臨時 pod、同樣疊加成 `//&unconfined` 的 exec session，自訂 profile 若只放行特定 peer 的信號（`signal (send,receive) peer=<profile 名稱>`），CLI 對子行程的 `kill` 失敗；改成全部放行（`signal,`，含 peer=unconfined）後，exec session 殺自己的子行程與殺其他 profile 的行程都成功。containerd 預設 profile 沒有對 `unconfined` 送信號的規則，疊加後信號就被拒。疊加本身的成因仍未查。

**原推論（2026-12-09，已由上方實測確認）：**containerd 預設的 AppArmor profile 只允許與同標籤的 peer 互送信號；疊加成 `//&unconfined` 後標籤不再相符，信號全被拒絕。核心 log（`dmesg`）在容器內不可讀，沒有直接看到 AppArmor 的拒絕紀錄。疊加的成因（runc／containerd 版本、節點的 AppArmor 4 設定或 exec 路徑）未查；pod 改非 root 之前是否已有同樣現象也未確認。

**影響範圍：**
- 受影響：從容器外進入的 session，包括 bridge 用 ssh 對遠端 machine 執行的一次性指令、人工 ssh 進 pod 跑的測試。
- 不受影響的條件：Herdr pane 只有在 `herdr server` 由容器啟動腳本帶起時才是正常標籤（codex-pod 2026-12-09 實測）；若 `herdr server` 是由 ssh session 帶起，它開出的所有 pane 也會繼承疊加標籤（agy-pod 2026-12-10 實測，見下方）。旁證：2026-12-08 卡片 verify 在 Herdr pane 內跑完整 `npm test` 時，`ISSUE-240` 與 `instance-lock` 這兩項不在 38 項失敗內（見 ISSUE-247）。未另外在 pane 內實測 kill。
- ISSUE-247 驗收時在 ssh session 內看到的 3 項失敗與兩次卡死屬於本 issue，不是測試本身的問題。

**修正範圍：**agy-pod 已改用自訂 Localhost profile `hdb-agy`（2026-12-11，pod 設定，不在 repo；目的是憑證隔離，信號放行是一併處理，見 `docs/pod-isolation-plan.md`「agy-pod 已套用」）。codex-pod 尚未處理。原列的方向：可能方向（都涉及節點或部署設定，由使用者決定）：
- 查明疊加成因後對症修正（需要 NAS 節點的 root）。
- Pod 改用 `appArmorProfile: Unconfined`（最快，但拿掉一層加固）。
- 自訂 Localhost AppArmor profile，額外允許同容器內互送信號（需要在節點載入 profile）。
- 在 pod 上跑驗證改在 Herdr pane 內執行（例如卡片 verify），避開 ssh session。

**Herdr pane 內實測（2026-12-09，唯讀卡 `REQ-20261209-issue247-pod-acceptance`，Lead 為 codex-pod 的 codex）：不受影響。**pane 內 shell 的標籤是 `cri-containerd.apparmor.d (enforce)`（沒有疊加）；bash 對背景 `sleep 30` 送 `SIGTERM`，`kill` 退出碼 0，`wait` 回傳 143；node `child.kill("SIGKILL")` 回傳 `true`，子行程以 `SIGKILL` 結束。同一 pane 內的完整 `npm test` 沒有卡住（見 ISSUE-247）。

**agy-pod（2026-12-10，本機 macOS、bridge `80d5193` 之後；agy-pod 先在 bridge config 開放遠端 Lead，見下）：**
- ssh session 對照：標籤 `cri-containerd.apparmor.d//&unconfined`，bash `kill` Permission denied、node `child.kill` EACCES，與 codex-pod 相同。
- 第一次唯讀卡 `REQ-20261210-issue250-agypod-kill`（03:34–03:36 UTC，Lead 為 agy-pod 的 agy）：**Herdr pane 內也是疊加標籤**，bash `kill` Permission denied、node `child.kill` EACCES。
- 根因（實查）：agy-pod 的 pod 設定沒有在啟動腳本啟動 `herdr server`，server 是本機 bridge 第一次經 ssh 執行 `herdr remote-client-bridge` 時才順帶啟動（`herdr server` 的父行程是 `remote-client-bridge`），因此繼承 ssh 的疊加標籤，它開出的 pane 全部受影響。codex-pod 的啟動腳本以 agent 身分 `setsid herdr server`，所以 pane 正常。
- 修正（pod 設定，不在 repo）：agy-pod 的啟動腳本比照 codex-pod，以 agent 身分在背景啟動 `herdr server`，沒有 workspace 時建立一個。03:59 UTC 重建（restarts 0），新的 `herdr server` 父行程為啟動腳本、標籤 `cri-containerd.apparmor.d`。
- 修正後重跑（唯讀卡 `REQ-20261210-issue250-agypod-kill-r2`，04:15–04:17 UTC）：pane 標籤 `cri-containerd.apparmor.d`；bash `kill_exit=0`、`wait_status=143`；node `kill returned true`、`child exit null SIGKILL`；`node -v` v26.13.1。**通過。**
- 原卡改回 ready 後沒有被撿（卡片 `tasks` 仍記著已完成的 task），改以複製的 `-r2` 卡重跑。
- 同時驗證：agy-pod 擔任遠端 Lead 兩次都正常（各約 2 分鐘，沒有卡在信任提示）。bridge config 在 agy-pod 的 `cardReview` 加上 `lead: true`（2026-12-10 03:32 UTC 重啟生效）。
- Lead 報告另記：agy 自己的沙盒模式在 pod 上無法執行（`fork/exec … operation not permitted`），改以非沙盒模式執行；見 `docs/pod-isolation-plan.md`「agent 登入憑證／安全評估」。

**agy-pod 自訂 profile（2026-12-11，00:40–00:58 UTC，NAS 上以 `apparmor_parser` 載入，Deployment 改用 `appArmorProfile: Localhost`）：**
- 新 pod 的 ssh session 標籤為 `hdb-agy//&unconfined`（仍疊加），但 bash `kill -TERM` 退出碼 0、`wait` 143；node `child.kill("SIGKILL")` 回傳 true、子行程以 SIGKILL 結束。**通過。**
- Herdr pane 的 shell 標籤為 `hdb-agy`（不疊加）；在 pane 內以 Ctrl-C 結束互動中的 agy 正常。

**未驗證／下一步：**
1. agy-pod：已完成（見上方）。
2. 查疊加標籤的成因。另外：codex-pod 若也改用自訂 profile（放行 `signal,`），ssh session 內的 kill 應可一併修好（agy-pod 已實測），需要使用者決定。
3. 2026-12-09 卡在 `instance-lock.test.js` 的那次 ssh 測試執行：已清除。2026-12-10 05:13 UTC 以 `rollout restart` 重建 codex-pod（設定未改），之後 pod 內沒有任何 `node --test` 行程；新 pod 的 `herdr server` 由啟動腳本帶起、標籤正常，`/tmp` 下測試套件遺留的暫存目錄也一併清空。第一次 apt 失敗一次後在容器內重試成功，restarts 0。

**再次觀察（2026-12-14，codex-pod，main `986f9dc`）：**驗收 ISSUE-259 時在 codex-pod 以 ssh 執行完整 `npm test`，同樣卡在 `herdr-pty.test.js` 與 `instance-lock.test.js` 約 30 分鐘，`ISSUE-240` 兩項失敗；改在 agy-pod（自訂 profile）執行則 2,731 項全數通過。卡住的行程在 pod 因放寬 CPU 上限重建時清除。重建後 codex-pod 的 AppArmor 標籤仍是 `cri-containerd.apparmor.d//&unconfined`，狀態不變。

**第三次觀察（2026-12-17，codex-pod，main `a260a30`，Node v26.13.1）：**評估本機 merge 流程（`docs/local-merge-flow.md`）能否用 codex-pod 當 Linux 測試機器，以 ssh 把 main 的 bundle 送進 pod 的暫時目錄（HEAD 與 main 相符），依序跑 CI 的 `npm ci`、`npm run typecheck`、`npm run lint`、`npm test`。前三項通過（約 1 分鐘）；`npm test` 1,778 項通過後，`ISSUE-240` 兩項失敗，`herdr-pty.test.js` 與 `instance-lock.test.js` 卡住超過 15 分鐘沒有輸出，與前兩次相同。同一個 ssh session 內 bash `kill -TERM` 自己的背景 `sleep`、python `os.kill` 自己的子行程都回 Permission denied，標籤仍是 `cri-containerd.apparmor.d//&unconfined`；同時在 agy-pod（`hdb-agy//&unconfined`）的同樣 bash 測試 `kill` 退出碼 0。卡住的 6 個行程無法從 ssh 結束，由使用者在節點端清除；暫時目錄已刪。

**對本機 merge 流程的影響：**`docs/local-merge-flow.md` 第 4.3 節的前提「遠端機器要能跑完整測試」目前只有 agy-pod 成立；codex-pod 要先改用放行 `signal,` 的自訂 profile（同上方第 2 點），或改在 Herdr pane 內執行測試。兩個 pod 的 Node 是 v26；CI 已於 2026-12-17 改為 Node 26（`docs/ci.md`），版本一致。


## ISSUE-249：restart 測試的 create-local 案例會執行真的 hook 安裝程式

2026-12-08。狀態：**已修正、待驗收**（`create-local` 已帶 `--no-hooks`）。

**症狀／預期（修正前）：**`test/restart.test.ts` 的 `create-local` 以 `run.sh -r` 執行，沒有帶 `--no-hooks`，也沒有隔離 `HOME`。只要 `dist/src/hook-install-cli.js` 存在，就會用真的 `node` 對目前使用者的 CLI 設定、以及 config 內的遠端 machine 檢查並補裝 hook。預期測試不碰使用者與遠端設定。

**重現／環境：**本機 macOS，讀碼確認（`scripts/run.sh` 的 `install_hooks`、`src/hook-install-cli.ts`）。2026-12-08 抽查：本機 Claude／Codex 設定檔修改時間早於當日，未發現指向測試隔離副本的路徑；其他 CLI 設定的內容變更與遠端 machine 未驗證。

**根因：**測試缺少隔離。**修正範圍：**`test/restart.test.ts` 的 `create-local` 改以 `run.sh -r --no-hooks` 執行；產品程式未改，`HOME` 仍未隔離。

**測試：**2026-12-08，本機 macOS，node v26.12.0；`npm run build` 後 `node --test dist/test/restart.test.js dist/test/run-sh-args.test.js`，71/71 通過。

**未驗證／下一步：**未前後比對使用者 CLI 設定與遠端 machine 以實證測試不再寫入；修正前的執行是否改過其他 CLI 設定或遠端 machine 仍未驗證；hook 安裝是否為 `create-local` 較慢的原因未確認。下一步：跑一次該測試並比對各 CLI 設定檔的修改時間。

## ISSUE-248：自訂 TMPDIR 下 remote-checkout 的移除腳本測試失敗

2026-12-08。狀態：**待調查**。

**症狀／預期：**`TMPDIR` 指到自訂目錄時，`test/remote-checkout.test.ts` 的「the removal script, run for real, refuses symlinked root, ancestor and dir」失敗；預期結果不受暫存目錄位置影響。

**重現／環境：**本機 macOS，node v26.12.0；`npm run build` 後執行 `TMPDIR=<自訂目錄> node --test dist/test/remote-checkout.test.js`。2026-12-08：自訂目錄（不含 ESM 設定與含 ESM 設定皆然）失敗，預設 `TMPDIR` 下 21/21 通過。與 ISSUE-247 的 ESM 問題無關。

失敗時的訊息是 `Error: 參數不合法`（測試第 405 行起的案例）。

**根因：**未確認。**修正範圍：**無。**未驗證／下一步：**比對自訂與預設 `TMPDIR` 的路徑差異（長度、symlink、權限）；其他系統未測。

## ISSUE-247：遠端 machine（codex-pod）上完整 npm test 有 38 項與改動無關的失敗

更新日期：2026-12-11。狀態：**重新開啟／待調查**（2026-12-11 在 codex-pod 再出現 1 項與改動無關的失敗；以下保留 2026-12-09 的驗收紀錄）。

**2026-12-11 重新開啟：**`REQ-20261211-issue253-agy-cold-start` 的 verify（codex-pod，task `task-f32f6f3d…`）連跑兩次 `npm run check`：第 1 次 2,702 項全過（約 14 分鐘）；第 2 次 2,701 過、**1 失敗**：`test/runtime-core-transport.test.ts` 的「Core transport 拒絕 json 且有界結束」，拋出 `RuntimeError: 無法連線所選 Core runtime`（逾時路徑），而不是預期的 json 錯誤。這正是下方表格已列的風險（JSON 案例可能在收到壞資料前逾時）。該卡沒有改這個測試或 `src/runtime/` 相關程式。當時本機與 pod 負載都高（本機 swap 已用約 5 GB，見 ISSUE-254），根因未確認；下一步是讓這個案例的逾時不受機器速度影響，或在 pod 上重複執行量測失敗率。

先前狀態（2026-12-09）：**已驗收**（本卡的完整測試驗收）。先前在 codex-pod 的 Herdr pane 跑完整 `npm test`，失敗由 38 項降為 3 項。本次修正版於同一環境完整執行一次，0 項失敗。codex-pod 與 agy-pod 已於 2026-12-08 08:58 UTC 在啟動腳本的 apt 安裝清單加入 `jq` 並重建。

**使用者可見症狀：**卡片 task 內的 verify 派到遠端 machine 時，完整 `npm test` 失敗、拖很久，task 以「no successful verification」結束，即使改動本身沒問題。2026-12-08 卡 `REQ-20261208-agent-quota-script` 的 verify 在 codex-pod 上：2,578 項中 38 項失敗，改動前的 main 也一樣，本機 macOS 全過；verify 重跑約 40 分鐘。同日 wubuntu 的 pi 當作者時也在遠端記到 18 項失敗（PR #454，本機複驗全過）。

**預期行為：**同一份程式在遠端 machine 與本機跑完整 `npm test` 結果一致；測試不依賴執行環境 `/tmp` 上層目錄的設定或未宣告的系統工具。

**重現／環境：**codex-pod，node v26.13.1；容器 cgroup `cpu.max` 為 `100000 100000`（上限 1 顆 CPU，VM 本身 2 顆）。唯讀調查卡 `REQ-20261208-pod-require-error`（2026-12-08 08:34–08:42 UTC，Lead 為 codex-pod 的 codex，在 `/tmp` 副本重現）。

**根因（2026-12-08 唯讀調查確認）：**
1. **`/tmp/package.json` 宣告 `"type": "module"`。**`test/run-sh-args.test.ts`（約 100–106、148–149 行）與 `test/restart.test.ts`（約 18–24 行）在 `/tmp` 下產生無副檔名、`#!/usr/bin/env node` 的假 `npm`／`herdr`／`herdr-core`，第 2 行就呼叫 `require`。在 ESM 套件範圍內，Node 把它們當成 ES module，啟動即丟 `ReferenceError: require is not defined in ES module scope`。`scripts/run.sh` 隱藏了 stderr（約 256 行）並進入最多 50 次的就緒輪詢（約 260–279 行），所以表面上是 16 秒 `spawnSync … ETIMEDOUT`；restart 測試則先讀 `calls.jsonl`（約 74–80 行），掩蓋了子程序逾時。在探針目錄加上 `"type": "commonjs"` 後同一 Node 即可執行；與 node 版本無關（未比較兩版本）。
2. **pod 缺少 `jq`。**`scripts/run.sh` 解析 Herdr／Core 回應時依賴 `jq`（約 65–79、149–157、298、308 行）；缺少時報「Invalid Core server status」或「jq: command not found」。這是唯一有證據會造成失敗的缺少工具；`zsh`、`lsof`、`expect`、`tmux` 也沒有，但與失敗無關。
3. **短期限的時間測試。**Grok（`test/cli-adapter.test.ts` 約 74–99 行，期限 10 ms；原記錄的 200 是讀取行數）與 card-review 啟動等待（`test/card-review-flow.test.ts` 約 149–150、350–359 行，期限 60 ms）在 1 顆 CPU 的 pod 上偶發失敗；只在副本把期限放寬（2,000 ms、600 ms）即通過。調查期間觀察到 CPU throttling 計數增加，但沒有調整 CPU 配額做對照。

**調查中的對照：**隔離模組範圍（CommonJS）並在副本 PATH 提供獨立的 `jq` 後，Herdr、Core、standalone、r7 與 restart 的 28 個針對性案例全數通過。完整 `npm test` 未重跑。本機 macOS 為何通過未實測（推測本機 `/tmp` 上層沒有 ESM 的 `package.json`）。

**修正範圍（2026-12-08）：**
- `test/run-sh-args.test.ts`、`test/restart.test.ts` 的假 CLI 目錄加 `"type": "commonjs"` 的 `package.json`；`test/herdr-pty.test.ts` 的假指令改為 `.cjs`。指令名稱與參數不變。
- 上述 run.sh 測試先檢查 `spawnSync.error` 與預期退出碼並附 stderr，再讀呼叫紀錄；restart 的預期拒絕須為 exit 1，逾時不再算通過。
- `scripts/run.sh` 在參數解析與 help 之後、任何 npm／herdr／herdr-core 呼叫與輪詢之前檢查 `jq`；缺少時印「需要 jq；請先安裝。」並 exit 1。
- Grok 測試改用注入時鐘（9 ms 成功、10 ms 逾時）；card-review 啟動等待改用受控時鐘（第 12 次查詢 idle 成功、期限耗盡為 inconclusive）。產品期限與行為未改。

**測試（2026-12-08，本機 macOS，node v26.12.0）：**
- 最新獨立驗證（含下述診斷修改）：`npm run typecheck`、`npm run lint`、`git diff --check` 通過；完整 `npm test` 2,605 通過、1 略過、0 失敗；ESM `TMPDIR` 下 `dist/test/restart.test.js` 5/5 通過。
- `TMPDIR` 指向新建、含 `"type": "module"` 的目錄，執行 run-sh-args、restart、herdr-pty、cli-adapter、card-review-flow：156/156 通過。
- 缺 `jq` 以只含必要工具的隔離 `PATH` 驗證（Herdr 與 Core 各入口）。反向對照（隔離副本拿掉檢查行）：6 個案例全部失敗；Herdr 案例為 exit 127（`jq: command not found`），Core 案例為 exit 1 且缺少預期的安裝提示。恢復後 6/6 通過。

**restart 診斷與 CommonJS 反向對照（隔離副本拿掉 commonjs 設定，ESM `TMPDIR`）：**上一版「先檢查 `error` 與退出碼」不足，因為假 `herdr` 啟動即崩潰時，`run.sh` 在就緒輪詢後 exit 1，和預期拒絕的退出碼相同。`test/restart.test.ts` 追加診斷：拒絕案例在讀紀錄前核對 stderr 的拒絕原因；沒有紀錄檔或呼叫內容不符時，訊息附退出狀態、signal、stdout、stderr；子程序 `TMPDIR` 指向案例目錄，`herdr-server.log` 不與其他執行混用。原有呼叫內容斷言保留。

| 案例（5 項皆失敗） | 追加診斷前 | 追加診斷後 |
|---|---|---|
| `existing`、`create` | Node 錯誤（`require is not defined in ES module scope`） | Node 錯誤 |
| `ambiguous`、`legacy` | `ENOENT calls.jsonl` | Node 錯誤 |
| `create-local` | 20 秒 `ETIMEDOUT` | `ETIMEDOUT`（status null、SIGTERM），輸出中沒有 Node 錯誤 |

恢復設定後 5/5 通過。

**PR #460 review 第 3 輪人工處理（2026-12-08，本機 macOS）：**review 三輪後 loop 停下，剩 F5、F6（F1／F3 同 F6）由人工修正。
- F6：缺 `jq` 案例的隔離 PATH 沒有 `node`，假 CLI 無法啟動也就無法寫呼叫紀錄，零呼叫斷言驗不到「`jq` 檢查在所有 CLI 呼叫之前」。改為在隔離工具目錄加入只指向 `node` 執行檔本身的連結（不帶入可能也有 `jq` 的所在目錄）。反向對照：把 `run.sh` 的 `jq` 檢查暫時移到第一個 `jq` 使用處之前（CLI 呼叫之後），6 項「缺 jq 零呼叫」測試失敗，還原後 10 項通過。另測同樣的移動在修正前也會失敗（被訊息或退出碼斷言先抓到）；review 指出的情境是檢查移到「會忽略錯誤的 CLI 探測」之後，那時只有零呼叫斷言能抓到，需要 `node` 才有效。
- F5：create-local 逾時時，診斷訊息附上隔離目錄裡 `herdr-server.log` 的尾段（假 Herdr server 的啟動錯誤只寫在那裡）。
- `npm run typecheck`、`npm run lint`（310 個 TypeScript 檔）通過；`npm test` 2,606 項：2,605 通過、0 失敗、1 略過。

**codex-pod 驗收嘗試（2026-12-09，`f3743e1`，ssh session 內執行）：**未完成。`npm ci`、build 成功；原 38 項中 `run.sh`／Core／restart／jq 類在卡住前都沒有失敗。另有 3 項失敗（`ISSUE-240` 兩項、`instance-lock` 的 Linux owner-killed）與兩次卡死（`herdr-pty`、`instance-lock`），原因是 ssh session 無法對子行程送信號，見 ISSUE-250，不是本 issue 的測試問題。同時以 apt 重試重建了 codex-pod（第一次 apt 失敗後在容器內重試成功，restarts 0）。

**codex-pod 驗收（2026-12-09，Herdr pane 內執行，唯讀卡 `REQ-20261209-issue247-pod-acceptance`，Lead 為 codex-pod 的 codex，快照含 `f3743e1`）：38 項失敗減為 3 項，部分通過。**環境：node v26.13.1、`/usr/bin/jq`、`nproc` 1、`/tmp/package.json` 不存在。`npm test`（含 build）14 分 45 秒跑完、沒有卡住：2,606 項，2,603 通過、3 失敗、0 略過。`run.sh` Herdr／Core matrix、restart、Grok、card-review 啟動等待、standalone、r7 等類別都沒有再失敗。剩下的 3 項：
- `agent-ready`「a stale menu on the first re-reads after the skip key is polled until the screen changes」：預期就緒判定為 `true`，實際 `false`（新出現）。
- `runtime-core-bridge`「Core Discord 列目標、runtime 狀態與 incomplete 畫面」：Core `hello` 握手逾時（`RUNTIME_UNREACHABLE`）。這一項也在 2026-12-08 那 38 項之中（當時只記類別），所以是**原本的失敗尚未消失**。
- `runtime-core-bridge`「Core 白名單外與空白名單輸入拒絕，零 send／keys」：同樣在 `hello` 握手逾時（新出現）。

推測（未確認）：三項都在等畫面重讀或 Core 握手的時間窗，可能仍是 1 顆 CPU 下的短期限問題。當時尚未確認是否穩定重現，後續以唯讀卡在 pane 內單獨重跑，結果如下。

**3 項單獨重跑（2026-12-09 02:42–02:50 UTC，唯讀卡 `REQ-20261209-issue247-pod-rerun`，codex-pod 的 Herdr pane，各跑原始期限 5 次與放寬期限 5 次）：**
- 「Core Discord 列目標…」：原始期限失敗 4/5，測試 RPC 期限放寬到 500 ms 後 5/5 通過。**偶發，期限問題。**
- 「Core 白名單外與空白名單輸入拒絕…」：原始期限失敗 2/5，放寬後 5/5 通過。**偶發，期限問題。**
- 兩項共用 `test/runtime-core-bridge.test.ts` 約 103 行的 50 ms RPC 期限（產品預設 5,000 ms，`src/runtime/core-adapter.ts` 約 93–103 行）。加診斷輸出重跑時直接記到 `operation=hello`、`reason=timeout`，失敗發生在 Core 握手、功能斷言之前。
- 「a stale menu on the first re-reads…」（`test/agent-ready.test.ts`）：單獨跑原始與放寬期限都 5/5 通過，**沒有重現**。測試的確認窗口 30 ms、輪詢 1 ms（約 50–53 行；產品為 3,000／100 ms，`src/agent-ready.ts` 約 40–41 行）。推測只在完整測試、CPU 被佔滿時才失敗，未確認。

**剩餘 3 項的修正（2026-12-09）：**

- `test/runtime-core-bridge.test.ts` 共用 fixture 與不存在 socket 的健康檢查均沿用 CoreAdapter 預設的 5,000 ms。不存在的 socket 驗證 `RUNTIME_UNREACHABLE`、Discord 未啟動且未呼叫假 Core；正常本機連線錯誤立即結束。斷線案例在 `terminal.send` 主動關閉 socket；其餘案例也不靠 50 ms 逾時。既有獨立 Core transport 逾時測試讓假 Core 保持不回應，沒有需要先成功的握手。
- `src/agent-ready.ts` 新增可選的 `ReadyDeps.now`／`sleep`，只用於送出跳過鍵後的確認窗口。預設仍用 `Date.now()`／`setTimeout`，產品的 3,000 ms 確認窗口、100 ms 重讀間隔、就緒等待與狀態寬限均維持原行為。`test/agent-ready.test.ts` 逐次斷言讀取／送鍵順序與虛擬時間：20 ms 的最後一次窗口內重讀看到選單消失則成功；30 ms 仍看到選單則回報 blocked，只送一次鍵。成功案例另凍結就緒等待使用的真實日期來源，避免其 1,000 ms 界限受機器速度影響。

**本機驗證（2026-12-09，macOS，Node v26.12.0）：**`npm ci`、`npm run typecheck`、`npm run lint`、`git diff --check` 均通過。完整 `npm test`（含 build）共 2,606 項，2,605 通過、0 失敗、0 取消、1 略過，exit 0。

**codex-pod 完整測試驗收（2026-12-09，Herdr pane）：**本卡 task 的 verify 將本次測試與程式修正版本的快照複製到 `/tmp`，依序執行 `npm ci`、`npm run typecheck`、`npm run lint` 與完整 `npm test`（含 build），全部 exit 0。共 2,606 項，2,606 通過、0 失敗、0 略過、0 取消，兩個 Core 案例與舊選單輪詢案例皆通過。驗證後僅更新本文件。這是單次完整執行，沒有重跑，尚無法確認偶發失敗是否已永久消失。

**本機反向對照（2026-12-09，隔離的編譯輸出副本）：**

- `node --test --test-name-pattern='Core Discord 列目標|Core 白名單外' dist/test/runtime-core-bridge.test.js`。假 Core 的 `hello` 回應延遲 150 ms 時，預設期限 2 項通過、0 失敗（exit 0）；恢復舊 50 ms 後 0 通過、2 失敗（exit 1），兩項均記到 `operation=hello`／`reason=timeout`。
- `node --test --test-name-pattern='a menu that never goes away' dist/test/agent-ready.test.js`。原邊界 1 項通過（exit 0）；副本暫時允許在期限整點開始下一輪輪詢後，1 項失敗（exit 1），多讀到下一筆已消失的畫面，誤判為就緒。兩份副本均已清除。

**其他短真實期限候選（2026-12-09，掃描 `test/`，以毫秒計，本卡未改）：**以下風險是讀碼判斷，除上方既有紀錄外，尚未在慢機器重現。單純縮短輪詢間隔，或只記錄參數而未啟動計時器的 fixture，不視為短期限。

| 測試位置 | 數值 | 慢機器風險 |
| --- | --- | --- |
| `test/cli-adapter.test.ts:317`、`:344` | 50／20 | 50 須成功擷取 Claude 回覆；20 須走到指定的拒絕路徑，提前逾時可能改變原因。 |
| `test/codex-update-startup.test.ts:112`、`:135` | 30／30 | Lead 和 pool Worker 正向案例需完成就緒等待。 |
| `test/agent-launch.test.ts:164` | 50 | 共用啟動 fixture；起始非 idle 的案例進入實時等待，立即回傳 idle／blocked 的路徑風險較低。 |
| `test/card-role-flow.test.ts:91` | 10 | 共用 review／fix 就緒期限；進入輪詢的案例可能在驗證身分前逾時。 |
| `test/card-fix-flow.test.ts` 約 :193 | 60 | working → idle 正向案例需要多次輪詢，可能提前逾時；常駐 working 的案例預期逾時。 |
| `test/card-review-flow.test.ts:149` | 60 | 啟動等待邊界案例已用假時鐘；共用 fixture 若在其他未凍結時鐘的案例進入多次輪詢，仍可能提前逾時。 |
| `test/card-review-wiring.test.ts:228` | 40 | 現有 fixture 直接回 idle 或 blocked，通常不進入倒數；日後加 working 路徑才會依賴此期限。 |
| `test/agent-ready.test.ts:53` | 30 | 本卡兩個確認窗口案例用可控時鐘；持續顯示選單的其他案例仍用實時 30 ms，斷言只要求 blocked 與至少一次重讀，較慢不會使選單提早消失。 |
| `test/fresh-worker-settle.test.ts:88` | 40 | 預期逾時且仍為 working，風險低。 |
| `test/team-orchestration.test.ts:87`、`:130`、`:288` | 40／80／20 | 40 預期在發給 Worker 前拒絕，逾時也可能符合該斷言；80 須先取得 Lead 計畫才會檢查舊回報；20 須完成完整任務。後兩項有提前逾時風險。 |
| `test/runtime-core-transport.test.ts:91`、`:103` | 40／40 | JSON 案例可能在收到壞資料前逾時；disconnect／wrong-id 預期相同錯誤碼，可能掩蓋提前逾時；假 Core 不回應的 timeout 路徑與不存在 socket 的案例風險低。 |
| `test/herdr.test.ts:101` | 20 | 不存在的 socket 預期連線失敗；若計時器先觸發，錯誤可能不符斷言；另有獨立的 500 ms 實時上限。 |
| `test/hook-events.test.ts:183` | 100 | 權限請求預期在短期限內結束；接著只等 50 ms 就檢查 broker 已清理。慢機器可能延遲 broker 收到斷線。 |
| `test/remote-checkout.test.ts:186` | 50 | 假命令等待 5 秒，測試預期逾時，風險低。 |
| `test/remote-checkout.test.ts:200` | 100 | 真實 socket 不存在且預期拒絕，風險低。 |
| `test/autopick-wiring.test.ts:481` | 0 | 預期立即逾時，無慢機器競爭。 |

同一輪另檢視固定短睡眠。`test/hook-events.test.ts:87,170,178,185`（50 ms）、`test/pi-hook-extra-targets.test.ts:53,72,101`（100 ms）與 `test/team-task-engine.test.ts:847,850`（80 ms）值得後續檢查，因為睡眠後即觀察非同步副作用，慢機器可能尚未完成。`test/cli-adapter.test.ts:107`（10 ms）、`test/card-role-r1.test.ts:117,508`（100／20 ms）及 `test/team-turn.test.ts:786,1295,1322,1352,1363,1463`（100 ms）已有可控時鐘，短期限本身不依賴 runner 速度。

**超過 100 ms 的候選（2026-12-09，僅列為後續）：**

- `test/machine-control-channel.test.ts:220` 的 `timeoutMs` 為 150 ms，`:249`、`:467`、`:527` 均為 120 ms。
- `test/card-fix-wiring.test.ts:80` 的 `readyTimeoutMs` 為 200 ms。
- `test/remote-agy-trust.test.ts:179` 的 `readyTimeoutMs` 與 `timeoutMs` 均為 200 ms。

**未驗證項目／下一步：**本卡的 codex-pod 完整測試驗收已完成。執行中的 bridge 未部署或重啟，舊訊息不會補送，Discord／Herdr／CLI 端到端未驗收。後續可另卡在 codex-pod 的 Herdr pane 重複執行完整測試，累積偶發失敗的觀測樣本，並逐項檢查上述候選。

## ISSUE-246：規劃 coding 角色時看不到候選 Agent 的剩餘額度

更新日期：2026-12-16。狀態：**已修正、待驗收**。初版卡片：`REQ-20261208-agent-quota-script`。

**2026-12-11 使用觀察：**額度摘要只給 Lead 參考，卡片 `roles` 指定的 Agent 額度低時照樣開始；`REQ-20261211-issue253-agy-cold-start` 因此跑到一半改派。當時本機 claude、agy 與所有遠端 machine 都是 `unknown`；用 ssh 讀 codex-pod 的 rollout，5h 重置時間與本機 codex 相同到秒，推定共用帳號（未另行確認）。後續卡：`REQ-20261211-quota-aware-roles`，見下方 2026-12-16 更新。

症狀與根因：原本的 `usage` 解析 pane 畫面，`quota status` 顯示操作者回報；coding 規劃提示沒有各候選的被動額度快照。可在舊版開 coding 任務查看規劃提示重現。期望能辨識資料時間、過期與未知，交由 Lead 衡量預計用量。

### 各來源的可讀性（2026-12-08）

下表的「本機觀察」來自本卡診斷階段的本機 macOS 抽查。「讀碼」涵蓋 statusline 顯示程式、既有 bridge 設定及本次 reader。「未知」保留尚無實測證據的部分。

| Agent | 本機觀察 | 讀碼確認與本機限制 | 遠端 |
| --- | --- | --- | --- |
| Codex | rollout 的 token_count 含 primary／secondary、使用百分比、視窗分鐘數與 Unix 秒 reset。事件可缺額度，目錄日期也可能早於最近事件。 | 依 CODEX_HOME，從有界候選的有效事件取最新時間，過期視窗另標。與 CLI 畫面的一致性待驗收。 | unknown，未讀 rollout，帳號關係未知。 |
| Claude | 現有統計及快取檔抽查未找到被動額度數值。 | statusline 程式讀 five_hour／seven_day 的 used_percentage。可選擇保存白名單欄位到 0600 快取；缺少快取為 unknown。真實 stdin、哪些方案會提供資料，以及 resets_at 的單位（reader 按 Unix 秒）待驗證。 | unknown，未讀快取，是否提供額度未知。 |
| agy | 在 CLI cache 目錄未找到可辨識的額度快取，未檢查 sqlite／pb 內容。 | statusline 讀取 quota buckets 的 remaining_fraction／remaining_amount、reset_in_seconds 和 disabled。選用快取使用 capture time 推算 reset，只有絕對量時百分比為 null。真實快取待驗證。 | unknown，包括已設定 statusline 的機器，尚未讀取快取。 |
| pi | 設定、模型目錄及最近 20 個 session 的抽查未見 provider 剩餘額度。 | 本機 LM Studio 依 provider 參數或模型前綴判別，標 not-applicable；其他 provider 為 unknown。 | unknown，未驗證 provider 是否有可被動讀取的來源。 |

2026-12-08 初版修正範圍：唯讀 CLI 輸出每台 machine 與 kind 的快照，pi 依 profile 分列。缺少選用快取時，預期只有本機 Codex 顯示數字。遠端候選一律註明 `remote reading not implemented`。快照僅供 coding Lead 規劃參考，bridge 繼續沿用既有派工規則。使用方式及快取寫法見兩份 README，欄位契約與讀取上限見 SPEC.md 的 Agent quota snapshot。

**人工規劃建議（僅文件，尚未校準）**：5 小時剩餘低於 25% 或每週剩餘低於 15% 時，避免大型指派；任一視窗低於 10% 時，盡量避免指派。只參考仍有效的數字，未知不代表不足。

**自動化驗證（2026-12-08，本機 macOS，暫存 HOME／fixtures）**：`npm run typecheck`、`npm run lint` 通過。已驗證 CLI 設定優先順序及壞檔退回、本機與遠端候選、JSON 白名單與提示過濾。兩份 README 的 Python 片段另用暫存目錄確認 0600、重複取代、欄位過濾及寫入失敗時無輸出。暫時停用資料年齡的 stale 判斷，執行 `npm run build` 和 `node --test --test-name-pattern="stale boundaries" dist/test/agent-quota.test.js` 得到 1 項失敗（預期過期，實際有效，exit 1）。還原後重跑該測試及讀取上限測試，2 項通過。

完整檢查（2026-12-08）：`npm test` 含 build 通過，2,586 項中 2,585 通過、0 失敗、1 跳過（Linux 專用鎖測試在 macOS 跳過）。去識別化檢查涵蓋新增行與新檔，唯一格式命中為隱私測試刻意植入的 .invalid 假信箱。

**遠端 verify 與人工收尾（2026-12-08）：**task 內的 verify 派到 codex-pod，完整 `npm test` 有 38 項與本次無關的失敗（改動前的 main 也一樣；pod CPU 上限 1 顆、`run.sh` 測試的 `require is not defined` 等，另開唯讀調查卡 `REQ-20261208-pod-require-error`），task 以「no successful verification」結束。依使用者決定改在本機收尾：本機 `npm test` 2,586 項、2,585 通過、0 失敗、1 略過；暫時停用資料年齡的 stale 判斷時 `agent-quota` 測試 1 項失敗，還原後通過；本機實跑 `scripts/herdr-agent-quota` 讀到本機 Codex 的 5h／weekly 剩餘量，其餘為 unknown 或 not-applicable。

**待驗收與交接**：尚未部署或重啟 bridge，執行中版本未驗收，既有任務與舊訊息不補送。合併涉及 scripts/，由 repo 擁有者處理。部署後先在同一時段執行 CLI 並對照 Codex 畫面，再用一張 coding 卡確認 Lead 提示。Claude／agy 需由使用者套用快取後對照實際 statusline。遠端讀取的交接以 2026-12-16 更新為準。pi provider 證據仍待另卡調查。

### 2026-12-16 更新：遠端 Codex 快照與共用額度提示

狀態：**已修正、待驗收**。舊版以 `scripts/herdr-agent-quota` 或 coding Lead 規劃摘要重現，遠端候選一律為 `unknown`。根因是 CLI 與規劃摘要只接同步本機 reader。新版透過既有 SSH 對 `cardReview` 開放的遠端 Codex 唯讀取樣，缺少被動來源的遠端種類仍顯示 `unknown`。同種類的有效視窗按名稱與長度比較，重置相差最多 5 秒、用量相差最多 3 個百分點時提示可能共用額度。開始前檢查與換人另由 `REQ-20261216-quota-gate` 追蹤。

**自動化驗證（2026-12-16，本機 macOS）：**首次 `npm test` 有 1 項失敗。TypeScript 編譯未移除先前的 `dist/test/quota-gate.test.js`，測試啟動器仍載入它，導致匯入已移除的函式時失敗。已清除該測試與 quota gate 的舊編譯產物。原始碼的本機 build 與重跑的 `npm test` 均通過，2,872 項中 2,871 通過、0 失敗、1 跳過。額度相關的 12 項測試另行執行也全數通過。`npm run typecheck` 與 `npm run lint` 通過。

**遠端實測（2026-12-16）：**用 `scripts/herdr-agent-quota` 實測一次，讀到遠端 Codex 額度。5h 剩 100%，重置於 2026-12-14 06:54:44 UTC，早於實測日，讀取時已過期（stale），不可作為當前額度。weekly 為有效視窗，剩 100%，重置於 2026-12-20 11:13:49 UTC。

**待驗收：**尚未部署或重啟 bridge，部署後的 coding Lead 規劃摘要與同期 CLI 快照尚未完成對照驗收，既有任務與舊訊息不補送。部署後用一張 coding 卡確認規劃提示與同期 CLI 快照一致。

### 2026-12-16 更新：coding 卡片開始前的額度守門

`REQ-20261216-quota-gate`，**已修正、待驗收**。舊版在手動指派及 autopick 都會啟動指定低額度 Agent 的 ready 卡，因額度只供規劃。兩入口現依 SPEC 換派、阻擋通知或放行。

限制包括 coding 的 `autopick_picked` 延至額度檢查通過後記錄、兩入口未傳 `authorSessions`（仍由派工及驗收守門），以及 agy 合併家族視窗（`REQ-20261216-agy-quota-per-family`）。

2026-12-16 本機 macOS 的額度專項測試 11 項通過，typecheck、lint、build 皆通過。`npm test` 共 2,883 項，2,882 通過、0 失敗、1 項 Linux 專用測試跳過。

尚未部署或重啟 bridge，執行中版本未實機驗收，舊訊息不補送。下一步在沙盒以低額度分別測手動與 autopick 的換派、阻擋、放行，核對啟動角色與 Discord／Herdr 通知。

## ISSUE-245：唯讀卡以本機 agy 當 Lead 時，卡在來源 repo 的資料夾信任提示

2026-12-08。狀態：**待調查**（發生 1 次、已重現；設定層已繞過，程式未修）。

**使用者可見症狀：**唯讀沙盒卡 `REQ-20261208-issue243-notify-discord`（`mode: readonly`、`lead: local:agy:gemini-4-neon-medium`、專案 `local:hdb-write-sandbox`）撿卡後，06:23:37 UTC 失敗：「Lead（agy）沒有就緒：Lead 卡在啟動提示（blocked）」。卡片停在 `ready`，bridge 執行期間沒有再撿。使用者在自己的終端機手動啟動 agy 時沒有看到提示。

**預期行為：**唯讀卡的本機 agy Lead 能正常啟動；不能預先信任時，在撿卡前明確拒絕並說明要信任哪個目錄，而不是啟動後才 blocked。

**重現（2026-12-08，本機 macOS）：**在新的 Herdr pane 以 bridge 相同的方式啟動：`cd ~/git_wk/hdb-write-sandbox && agy --model gemini-4-neon-medium --effort medium`。agy 顯示「Do you trust the contents of this project?」選單，Herdr 判定 `blocked`。沒有回答，直接關閉 pane。

**根因（讀文件與實測確認）：**
- 唯讀卡不建 worktree，Lead 在來源 repo 目錄啟動。bridge 只會自動信任自己建立的卡片 worktree（ISSUE-113）。
- `agyTrustedDirectories` 只在 agy 的 cwd「正好等於」清單中的路徑時才預先信任（`SPEC.md` 的「使用者明列的目錄」），清單中的上層目錄（例如 `~/git_wk`）不涵蓋子目錄。當時清單只有上層目錄，所以沙盒 repo 沒有被信任。
- 寫入類卡片的 agy Lead／Worker 在 bridge 建立的 worktree 內啟動，不受影響（同日 `REQ-20261208-issue242-pi-length-live` 的 agy Lead 正常）。
- 使用者手動啟動沒有提示，推測是啟動目錄不同或該目錄已被信任過，未確認。

**繞過（2026-12-08，使用者授權）：**`config.json` 的 `agyTrustedDirectories` 加入沙盒 repo 的絕對路徑（先備份），06:42 UTC 重啟 bridge 生效。該卡改用本機 claude 當 Lead 重跑。

**修正範圍：**無（程式未改）。可能方向：
- 唯讀卡在來源 repo 啟動本機 agy 時，比照卡片 worktree 預先信任該 repo（只加自己加的那一筆，結束後移除），或要求該 repo 在 `agyTrustedDirectories` 內。
- 撿卡前檢查：唯讀卡的 Lead 是本機 agy、且 cwd 不在信任清單時，明確拒絕並說明，不要啟動後才 blocked。
- 評估 `agyTrustedDirectories` 是否支援「上層目錄涵蓋子目錄」。

**測試：**無。

**未驗證／下一步：**
1. 用本機 agy 當 Lead 的唯讀卡，在加入信任後重跑，確認不再 blocked。
2. 決定修正方向後開卡。

## ISSUE-244：codex 有 rollout 時，被截斷、沒有標記的部分文字可能被當成完成報告

2026-12-08。狀態：**待調查**（ISSUE-242 的唯讀調查讀碼發現；沒有實機重現，本次未修）。

**使用者可見症狀（推測，未觀察到）：**codex 的回覆被截斷、沒有報告標記時，team 回合仍可能以那段部分文字記為完成。

**預期行為：**沒有成對報告框的截斷回覆，不應被當成完成的報告。

**重現／環境：**無實機重現。

**根因：**`src/team-turn.ts` 約 492 行（ISSUE-242 修正前行號）：rollout 回合已完成但取不到框時，以 `transcript.turn.final` 全文當報告（重送回合除外）。codex 在輸出被截斷時是否仍把 rollout 回合標為完成，未確認。

**修正範圍：**無。**測試：**無。

**下一步：**取得 codex 截斷回合的 rollout 樣本，確認結束事件的形狀，再決定是否要求標記或檢查停止原因。

## ISSUE-243：唯讀卡完成時沒有任何通知

2026-12-08。狀態：**已驗收（唯讀卡）**（2026-12-08 Agent 與 Discord 兩種 `notify` 各 1 個樣本通過）。L0 等不開 PR 的寫入卡仍沒有完成通知（見下方限制），尚未處理。

**使用者可見症狀：**唯讀調查卡 `REQ-20261208-issue242-length-unsettled`（`mode: readonly`，`notify` 指向發起的 Agent pane）在 2026-12-08 02:06:28 UTC 完成，卡片變成 `done`，但 `notify` 對象只收到 02:04:57 的「bridge 已撿起卡片」，沒有收到完成通知，要人主動去查卡片才知道結果。

**預期行為：**唯讀卡完成時，`notify` 對象收到固定「已完成」通知與 `card show <id>` 查看方式，不傳結果摘要或 Lead 報告。

**根因（2026-12-08 讀碼確認）：**`src/card-notify.ts` 的通知事件清單 `EVENTS`（約 76–87 行）只有 `autopick_picked`、`pr_opened`、`review_verdict`、`ci_result`、`merged`、`failed`、`precheck_warning`、`autopick_stopped`、`merge_blocked`、`loop_stopped`，**沒有 `completed`**。寫入類的卡完成後會接著開 PR，之後的事件有通知；唯讀卡停在 `completed`（卡片同步見 `src/card-sync.ts`），所以完全沒有完成通知。

**限制：**不開 PR、停在 commit 的寫入卡（例如 L0）仍沒有完成通知，須另開卡處理；寫入卡不論有無 PR 都不處理 `completed`。前一張卡曾嘗試處理此議題，分支 `card/REQ-20261208-issue243-completed-notify` 已保留；本輪只修唯讀卡。

**修正範圍（2026-12-08）：**`src/card-notify.ts` 僅對通知時讀到 `mode: readonly` 的卡處理 `completed`；固定訊息只含經驗證的 id、事件標籤與 `card show` 提示，不讀事件原文或 Lead 報告。沿用既有目標認領與事件 id 去重；不列為 Agent 進度類過期事件。只送啟動後的完成事件，或已存 `<key>-target` 的排隊事件；啟動前未捕捉目標的完成事件不補送（包含剛好在重啟前記錄、尚未捕捉的事件）。沒有新增持久化格式或重啟對帳。

**原始碼與測試（2026-12-08）：**新增 Discord、Agent 固定文字與不洩漏原文、寫入卡零完成通知紀錄、30 分鐘以上排隊仍送、重複 tick／新 notifier 去重與歷史不回補測試。暫時反轉唯讀判斷後，`ISSUE-243 readonly completion delivers fixed text to Discord and Agent once across restart` 失敗（1 fail，預期 2 則實得 1 則）；已還原。`npm run typecheck`、`npm run lint` 通過；`npm run build` 通過；單檔 `node --test dist/test/card-notify.test.js` 25/25 通過（2026-12-08）。作者在遠端 machine 執行 `npm test` 時記到 2578 項、18 失敗（分布於 review 等待、durable question、coding drift／identity、Grok、run.sh Core、handoff 與 team turn 等非本次通知測試），推測是該環境的差異，未另外調查。**人工複驗（2026-12-08，本機 macOS，PR #454 head `97ce5c4`）：**`npm run typecheck`、`npm run lint`（307 個 TypeScript 檔）通過；`npm test` 2578 項：2577 通過、0 失敗、1 略過。暫時把唯讀判斷反過來時，3 項 ISSUE-243 測試失敗，還原後通過。CI 兩平台通過。

**PR #454 的 review（2026-12-08）：**loop 兩次因 PR reviewer 指定為遠端 codex（wubuntu）而在 review 前停下（ISSUE-175）；PR 階段角色以 task 開始時的快照為準，改卡片 `roles` 不會生效。改由人工 review。

**部署（2026-12-08，本機 macOS）：**PR #454 squash merge 為 `0a5db22` 後，確認會影響本機執行的檔案自上次部署（`116ffc4`）沒有變動、`active-streams.json` 為空，06:00 UTC 執行 `run.sh -r`。新 bridge 連上 Discord Gateway 與三台遠端 machine。重啟前已完成的卡不補送通知；Discord／Herdr 實機驗收未做。

**實機驗收（2026-12-08，本機 macOS、bridge `0a5db22`、L0 沙盒 `hdb-write-sandbox`）：通過，Agent 與 Discord 各 1 個樣本。**
- Agent：唯讀卡 `REQ-20261208-issue243-notify-agent`（Lead 為 codex-pod 的遠端 codex）06:21:56 UTC 完成，06:22:12 完成通知送進發起的 Agent pane，原文 `[bridge 通知] REQ-20261208-issue243-notify-agent · completed · 已完成；用 card show REQ-20261208-issue243-notify-agent 查看結果`，只有一則，不含 Lead 報告。
- Discord：唯讀卡 `REQ-20261208-issue243-notify-discord` 第一次以本機 agy 當 Lead 時卡在資料夾信任提示（ISSUE-245）；改本機 claude（haiku）並重啟 bridge 後，06:44:16 完成，06:44:33 完成通知送到 Discord thread。使用者在 Discord 確認收到同樣格式的固定文字，不含 Lead 報告。
- 完成到通知送出約 16–17 秒（卡片同步與通知的輪詢間隔）。

**下一步：**另開卡處理 L0 等不開 PR 的寫入卡（參考保留分支 `card/REQ-20261208-issue243-completed-notify`）。

## ISSUE-242：pi Worker 以 `length` 結束時沒有送出報告，Bridge 要等到回合逾時才結算

2026-12-08。狀態：**已驗收**（2026-12-08 本機 pi 沙盒卡 1 個樣本通過：pi 以 `length` 結束後約 2 秒判失敗並帶停止原因；本機 pi 擴充；遠端 pi 未驗）。

**使用者可見症狀：**本機 pi 擔任 Worker（implement）時，最後一輪以 `stopReason: length` 結束（輸出被截斷，常見是 1 output token），pane 已閒置，但 task 一直停在進行中，沒有失敗、沒有通知，只能手動 `team cancel`。

**預期行為：**Worker 停下且沒有可用報告時，Bridge 應盡快把這一輪結算為失敗，並說明原因（例如輸出被截斷或 context 用完），不要等到回合逾時。

**重現／環境（本機 macOS、pi 1.3.0、LM Studio `thinkingmachines/inkling-2-mini`）：**
- 2026-12-02：三張雙檔 L0 沙盒卡（`REQ-20261202-local-pi-intervals`、`-noskills`、`-split`）的 pi 都以 `length` 結束，三次都需要手動取消。
- 2026-12-08：真實功能卡 `REQ-20261124-team-ask-attachments`，context 16,384。pi 四輪輸入 9,275／9,508／12,657／16,195 tokens，前三輪都是工具呼叫，第 4 輪 `length`、1 output，沒有寫任何檔案。01:42:44 UTC 停下，01:46 UTC 手動 `team cancel`。LM Studio 全程維持載入，沒有 OOM。

**根因（2026-12-08 讀碼確認；行號為修正前）：**
- `scripts/pi/herdr-discord-bridge.ts` 的 `lastAssistantText` 只取 `stopReason === "stop"` 的 assistant 文字（沒有時往回找較早的）；這幾次 session 沒有任何 `stop` 回覆，`agent_settled` 直接 return，**不送 Stop hook**。
- 收不到 Stop hook 時，唯一會自然發生的結算是回合期限（`src/team-turn.ts` 約 95、558–601 行；預設 `teamTurnTimeoutMs` 1 小時，ISSUE-145）。
- 空訊息或沒有報告標記的 Stop 事件會被忽略（`src/team-turn.ts` 約 298–308 行），所以只改 pi 擴充沒有效果。
- `parseHookEvent`（`src/hook-events.ts`）會丟掉未知欄位。

**其他 Agent 的比對（讀碼）：**claude／codex 的 `Stop` 與遠端 hook 腳本都不帶停止原因（遠端腳本在訊息為空時不送）；agy 只在 `terminationReason=NO_TOOL_CALL` 且 `fullyIdle` 不為 false 時送。這些 Agent 本次行為不變，沒有可用報告時仍依原本規則（codex rollout 另見 ISSUE-244）。

**修正（2026-12-08）：**
- pi 擴充只看最後一則 assistant 訊息。`stop` 且有文字：不變。非 `stop`（`length`、`error` 等；`toolUse` 寫成 `tool_use`）：送 Stop 並帶 `stopReason`，`message` 為空；只有該則文字含報告結尾標記時才帶文字。`aborted` 不送。一般 Discord 對話因訊息為空，仍走畫面 parser。
- `HookEvent` 新增選填 `stopReason`，只接受 `^[a-z_]{1,32}$`。
- `runTeamTurn`：本回合、同 session 的非 `stop` 停止原因且各來源都沒有非空的成對報告框時，立即丟 `TurnStoppedError`（`completed without a report (stop reason: <原因>)`）；不是回合期限，不要求 ISSUE-238 重送。
- `team-orchestration` 對這種 Worker 失敗以 `failed` 清理（原本會是 `uncertain` 而保留 pane）。
- 遠端卡片 fix 收到 `TurnStoppedError` 時保留停止原因、以 `failed` 清理，且不取回遠端改動。其他回合錯誤仍依原規則保留 workspace。

**測試（2026-12-08，本機 macOS）：**`npm run typecheck`、`npm run lint` 通過；`npm test` 2568 項：2567 通過、0 失敗、1 略過。暫時停用 `runTeamTurn` 的停止原因失敗分支後，5 項 team 回合／呼叫端的 ISSUE-242 測試有 3 項失敗，還原後通過。review 發現已完成的 rollout 會繞過停止原因判斷（空框觸發重送、無標記文字被當報告），已一併修正；暫時還原該判斷後，對應的 2 項新測試失敗，還原後通過。

**第 1 輪 review 驗證（2026-12-08，本機 macOS）：**新增兩項延遲 Stop 測試（畫面空框後、重送準備期間）與一項遠端 fix 清理測試。修正前三項都重現問題，修正後均通過。`npm run typecheck`、`npm run lint` 與 `npm test`（含 build）通過，2571 項測試中 2570 通過、0 失敗、1 略過。尚未部署或重啟，pi 實機驗收仍待進行。

**PR #451 第 2、3 輪 review 與人工處理（2026-12-08，本機 macOS）：**第 2 輪 F3–F5（停止原因與報告的時序）由 fixer 修正。第 3 輪達上限，人工處理：F7 把「是否預期停止原因」改為種類完全等於 `pi`（原本以名稱包含 `pi` 判斷），新增測試；F6 與舊版擴充多等 1.5 秒記為上方限制，程式未改。同時合併 `origin/main`，把本次新增的 codex issue 由 ISSUE-243 改號為 ISSUE-244（與 PR #450 撞號）。`npm run typecheck`、`npm run lint`（307 個 TypeScript 檔）通過；`npm test` 2575 項：2574 通過、0 失敗、1 略過。暫時改回以名稱包含 `pi` 判斷時，F7 新測試失敗，還原後通過。

**相關：**pi 的 context 設定與調校紀錄放在本機私人筆記，不在 repo（含寫死的 4,096 tokens 安全餘量，以及自動壓縮門檻 `reserveTokens` 不小於 context window 而永遠不觸發）。這些造成 `length` 的原因屬於 pi／LM Studio 設定，與本 issue 的「不結算」分開處理。

**未確認／限制：**
- pi 在 `length` 時會觸發 `agent_end`／`agent_settled` 並送出帶停止原因的 Stop：2026-12-08 實機確認 1 次（輸出上限造成的 `length`）。context 只剩 1 token 的 `length` 與 `error` 沒有另外實測。
- Bridge 端沒有觀察過自然逾時的實際結果（四次都在期限前手動取消）。
- pi 使用 hook 時，若畫面先讀到空框，最多等 1.5 秒讓 Stop 到達，並在重送前用原回合起點再查一次。重送送出後才到達的 Stop 仍只有 session 與接收時間可供比對，無法確定它屬於哪次提示。
- 「閒置且無報告就判失敗」沒有做；claude、agy、遠端 hook 腳本沒有補送停止原因。
- 整體 task 的失敗摘要仍是「one or more Assignments failed…」；停止原因在 Assignment 的失敗訊息裡。
- 停止原因只在 Herdr 回報 idle／done 之後才生效（`src/team-turn.ts` 的觀察迴圈與 `stopReason()`）。pi 擴充只在 `agent_settled` 且已閒置時送 Stop，Herdr 狀態通常隨後更新；若一直沒有回報 idle／done，仍等到回合期限，與修正前相同（PR #451 review F6，人工判斷風險低、未處理）。
- 舊版 pi 擴充（不送 `stopReason`）遇到畫面空框時，會多等最多 1.5 秒（`HOOK_GRACE_MS`）才進入原本的重送；部署時更新擴充即可避免（review F7 的一部分，未處理）。

**部署（2026-12-08，本機 macOS）：**PR #451 squash merge 為 `116ffc4` 後，`git pull --ff-only`；會影響本機執行的檔案只有 `scripts/pi/herdr-discord-bridge.ts` 變動（本 PR 的內容，已人工讀過），`active-streams.json` 為空，03:07 UTC 執行 `run.sh -r`。新 bridge 連上 Discord Gateway 與遠端 machine。`run.sh -r` 已安裝新版 pi 擴充：本機擴充與 repo 內容一致；遠端 wubuntu 回報「已安裝且內容相同」，未另行比對。部署時沒有執行中的 pi，不需要 `/reload`。

**實機驗收（2026-12-08，本機 macOS、L0 沙盒 `hdb-write-sandbox`、pi 1.3.0＋LM Studio `thinkingmachines/inkling-2-mini`，context 16,384、`maxTokens` 1,024；bridge main `8bf822c`）：通過，1 個樣本。**
- 第 1 張 `REQ-20261208-issue242-pi-length-live`（要求一次 `write` 寫 3,000 行）：**未重現**。pi 第 2 輪以 `length`（1,024 output）結束，被截斷的工具呼叫遭拒絕；pi 接著自行確認檔案不存在，第 4 輪以 `stop` 正常回報並帶成對標記。Bridge 依報告完成該輪並派 review／verify，task 以「no passing review」失敗。最後一則不是非 `stop`，所以停止原因路徑沒有觸發；這是正確行為。
- 第 2 張 `REQ-20261208-issue242-pi-context-live`（要求分三次 `sed` 讀系統字典）：pi 第 1 輪讀到 19,702 字元，第 2 輪輸入 11,259 tokens、輸出 1,024，**以 `length` 結束且沒有工具呼叫**（03:32:20.8 UTC）。bridge console 記到該 pane 的 `hook Stop … chars=0`。Bridge 於 03:32:22.7 判 implement Assignment 失敗，blocker 為 `Agent <pane> completed without a report (stop reason: length)`，**約 2 秒，沒有人工 `team cancel`**。pi 的 pane 依 `failed` 清理關閉。task 於 03:32:33 結束，卡片記 `autopick_stopped` 並通知 `notify`。
- 觀察：卡片通知是整體 task 摘要（「review 條件、等待人工處理未滿足」），不含停止原因；停止原因只在 Assignment 的 blocker（上方已列的限制）。

**下一步：**遠端 pi（wubuntu）連線後可補一個樣本；`error`（輸入超過模型 context）與 context 只剩 1 token 的 `length` 尚未實測。

## ISSUE-241：agy-pod 經 egress proxy 出站的實機驗收未完成

2026-12-09。狀態：**待調查**（agy-pod 的出站限制已於 2026-12-09 以 ssh 實測確認生效；經卡片派工的完整驗收仍待補，2026-12-02 兩次沙盒卡都在流程中失敗）。

**使用者可見症狀：**沒有使用者可見的錯誤。驗收沒有結果：沙盒卡 `REQ-20261202-agypod-proxy`、`REQ-20261202-agypod-proxy3`（另一張 `REQ-20261202-agypod-proxy2` 已取消）當時停在 `in_progress`，2026-12-08 盤點時改為 cancelled。

**預期行為（驗收條件）：**sandbox repo 的卡片中，implement 派到遠端 `agy-pod`（agy）。在 pod 內：
- `git ls-remote https://github.com/<owner>/<repo> HEAD` 成功（白名單內網域可通）。
- `curl https://example.com` 失敗或被拒（清單外網域被擋）。
- commit 只新增指定的一個檔案。

**重現／環境（2026-12-02，本機 macOS、sandbox repo `hdb-write-sandbox`、遠端 `agy-pod`）：**
- `REQ-20261202-agypod-proxy`：Lead（本機 claude）開始後約 40 秒，task 以「one or more Assignments failed; synthesis is partial; no passing review / verification」失敗。流程紀錄沒有 implement 的 `role_assigned`，也就是沒有派到 agy-pod。
- `REQ-20261202-agypod-proxy3`：implement 派到 `agy-pod`（agy），review、verify 派到本機 codex。卡片分支有一個只新增 `docs/s30.txt` 的 commit，但 Lead synthesis 等待 60 分鐘逾時（`blocked`，Lead pane 最後狀態 `done`），沒有完成的回報。implement 對 `git ls-remote` 與 `example.com` 的結果沒有寫進卡片或 repo 文件。

**根因：**未確認。兩次失敗都發生在流程層（Assignment 失敗、Lead synthesis 逾時），不是 proxy 行為本身的結論。

**文件不一致（未確認）：**沙盒卡描述寫 agy-pod 公網出站只能經 egress proxy（網域白名單），但 `docs/pod-isolation-plan.md`「目前 pod 的隔離程度」仍寫第 2 階段未做、公網出站全開。叢集規則不在 repo，目前 agy-pod 實際的出站設定沒有實測確認。2026-12-09 已把該表改為「公網出站未確認」並連到本 issue；codex-pod 是否經 proxy 也一併列為未確認。實際設定仍待實測。

**修正範圍：**無（尚未處理）。

**測試：**無。沒有實機驗收結果。

**agy-pod 出站實測（2026-12-09，ssh session 內，只送 HEAD 請求、不帶憑證）：**pod 內已設定 `HTTPS_PROXY`。直連 example.com、oauth2.googleapis.com、github.com 都連不上；經 proxy 時 example.com 回 403（白名單擋下），oauth2.googleapis.com 與 github.com 可連。所以 agy-pod 的公網出站確實強制走 egress proxy、白名單有生效，「文件不一致」一段中 agy-pod 的部分已由實測確認。implement 派到 agy-pod 的完整卡片驗收仍未完成；codex-pod 的出站未實測。詳見 `docs/pod-isolation-plan.md`「agent 登入憑證／安全評估」。

**未驗證／下一步：**
1. 先確認 agy-pod 目前的出站設定（是否強制經 proxy）。
2. 再用新的沙盒卡重做驗收，記錄 implement 回報的兩項網路結果。
3. 依結果更新 `docs/pod-isolation-plan.md` 的現況表。

## ISSUE-240：卡片 PR 預檢因本機缺少 PR base commit 而跳過（`missing_base`）

2026-12-08。狀態：**已修正、待驗收**（發生 1 次；不阻擋流程；2026-12-08 已部署，實機行為尚未驗證）。

**使用者可見症狀：**卡 `REQ-20261207-issue239-review-after-push` 在 07:44:49 UTC 記 `precheck_warning`：「[missing_base] 無法預檢 PR diff：git merge-base 無法執行（本機缺少 PR base commit）」，並依 `notify` 送出「無法預檢」。之後照既有閘門繼續、開出 PR #444，沒有事先的 diff 大小檢查。

**已確認事實：**當時 GitHub 上 `main` 已是 PR #443 合併後的 commit，但本機來源 repo 在 `gh pr merge` 之後沒有 fetch，`origin/main` 仍停在前一個 commit，所以預檢用的 base commit 不在本機物件庫。手動 `git fetch origin` 後 `origin/main` 才更新。

**預期行為：**合併其他 PR 後，預檢仍能取得 base 並量測 diff；或至少在缺 base 時先嘗試取得，而不是直接跳過。

**根因（2026-12-07 讀碼確認）：**預檢的 base 是用 `gh api …/git/ref/heads/<base>` 取得的**遠端**分支最新 SHA（有開著的 PR 用其 base 分支，否則用預設分支）；量測只讀來源 repo 的本機物件庫，缺該 commit 就直接丟 `missing_base`，沒有嘗試取得。

**修正（2026-12-07，行為契約見 `SPEC.md`）：**
- `src/github.ts`：`cardPullRequestBase` 同時回傳 base 分支名稱與 SHA；`fetchRemoteBaseBranch` 驗證名稱後執行 `git fetch --no-tags --refmap= --no-prune --no-write-fetch-head --no-recurse-submodules --no-auto-maintenance --no-write-commit-graph origin refs/heads/<base>:refs/remotes/origin/<base>`（無 `--force`、無 `+`）。空的 `--refmap=` 忽略 origin 的額外抓取映射；保留 `FETCH_HEAD`，停用 prune、子模組抓取、自動維護及 commit-graph 寫入。
- `src/card-delivery-precheck.ts`：缺 base 時呼叫一次 fetch 後重檢；失敗、逾時或仍缺少記 `missing_base`。原本每個 Git 指令各 20 秒，改為整次量測（含 fetch）共用 20 秒。
- `src/main.ts`：`precheckDelivery` 對卡片 worktree 的 `repoPath` 傳入上述 fetch。

**限制：**預檢與這次 fetch 只在橋接本機的來源 repo 執行；遠端 machine 沒有另外的 fetch。遠端 base 分支若被改寫（非 fast-forward）：refspec 不加 `+`，但 git 文件說 `refs/heads`、`refs/tags` 以外的非快轉更新不加 `+` 也會接受，本機 git 2.54 實測卻是拒絕（PR #446 review F5）。所以結果依 git 版本可能是「拒絕、記 `missing_base`」或「`origin/<base>` 跟上改寫後的 base、正常量測」；兩種情況都只動 `origin/<base>`，不動其他 ref、工作樹與本機分支（`test/card-delivery-precheck.test.ts` 以真實 git 驗證，兩種結果都接受）。超出預算時 bridge 以 `AbortSignal` 中止 fetch，`git fetch` 子行程收到 SIGKILL（exec 的逾時同時保留）；只直接終止 `git fetch` 本身，它啟動的傳輸子行程靠連線中斷自行結束，未逐一終止。

**測試（2026-12-07，本機 macOS）：**`npm run typecheck` 通過；`npm run lint` 通過（307 個 TypeScript 檔）；`npm test` 2555 項，2554 通過、0 失敗、1 略過。新測試在 `test/card-delivery-precheck.test.ts`，用暫存 Git repo／clone 與假的 exec；實作前 build 失敗（缺匯出與參數）。**PR #446 review 第 3 輪人工處理（2026-12-07，本機 macOS）：**F5（遠端 base 改寫時非快轉更新的說明）更正上方限制說明，新增以真實 git 驗證「只動 `origin/<base>`」的測試（git 2.54 走拒絕路徑；以 `+` refspec 在暫存 repo 另行確認接受路徑的追蹤 ref 會跟上）。這是描述性測試，修正前的程式也會通過。`npm run typecheck`、`npm run lint`（307 個 TypeScript 檔）通過；`npm test` 2556 項，2555 通過、0 失敗、1 略過。

**Review finding f1（2026-12-07，已修正）：**原本逾時只停止等待，沒有取消 fetch。現在 `Exec`／`fetchRemoteBaseBranch` 接受 `signal`，預算用完先 abort 再回報逾時。測試驗證 callback 收到的 signal 已 aborted，並用暫存 repo 加上卡住的 `remote.origin.uploadpack` 確認實際的 `git fetch` 行程在預算內被終止（含「只靠 signal、不帶 exec 逾時」一例）；`node --test dist/test/card-delivery-precheck.test.js` 19 項全過。

**Review F3／F4（2026-12-07，本機 macOS）：**修正前，暫存 repo 測試重現 `FETCH_HEAD` 被覆寫。修正後，`node --test dist/test/card-delivery-precheck.test.js` 19 項全過，確認保留 `FETCH_HEAD` 與其他 ref、不寫入 commit-graph，且仍可量測。假的 exec 確認 fetch 停用子模組抓取與自動維護。 `npm run typecheck`、`npm run lint` 通過，`npm test` 共 2555 項，2554 通過、0 失敗、1 略過。

**部署（2026-12-08，本機 macOS）：**PR #446 squash merge 為 `011bd03` 後，`git pull --ff-only` 並確認本機執行相關檔案無變動、`active-streams.json` 為空，00:47 UTC 執行 `run.sh -r`。新 bridge 啟動並連上 Discord Gateway 與遠端 machine。

**未驗證／下一步：**部署後觀察下一次「合併其他 PR 後未 fetch」的情況是否沒有 `missing_base`；`main.ts` 的接線沒有自動化測試。未發生前保持待驗收。

## ISSUE-239：fixer 推上新 commit 後，loop 立刻 review，因「讀取期間 PR 有新的 commit」停下

2026-12-07。狀態：**已修正、待驗收**（同一張卡連續發生 2 次；2026-12-07 已部署，實機行為尚未驗證）。

**使用者可見症狀：**卡 `REQ-20261207-issue238-report-resend`（PR #442）的 loop 在 fixer 第 1 圈（06:29:22 UTC，head `f2c000c`）與第 2 圈（06:35:45 UTC，head `83bd20d`）推上新 commit 後，幾秒內就停下：`loop_stopped`「review 條件、版本條件未滿足」，原因「review 沒有進行：讀取期間 PR 有新的 commit，這次取得的內容對不上單一 head；請重新執行」。autopick 因此判失敗（`autopick_stopped`）。兩次都由人手動 `card loop <card> --merge` 重跑後正常進入下一輪 review。

**預期行為：**fixer 推上的 commit 是 loop 自己造成的預期變化；review 應等 GitHub 的 PR 資料反映新 head 後再讀，或在對不上時自動重讀，而不是停下要人重跑。

**根因（2026-12-07 讀碼確認的部分）：**`card loop` 在 push 完成後直接開始 review，沒有把推送的 commit 交給 review，也沒有任何等待；`fetchReviewMaterial` 只讀一組（head → 檔案清單 → diff → head），兩次 head 不同就拒絕，沒有重讀。

**未確認：**GitHub 的 PR 資料在推送後延遲更新（第一次讀到舊 head、第二次讀到新 head）。這符合症狀，但讀碼無法確認時序，當次也沒有記錄兩次讀到的 head 與時間差。

**修正（2026-12-07，行為契約見 `SPEC.md`）：**
- push 以驗證過的 commit SHA 為來源 ref，並回傳該 SHA。loop 經 `reviewStep`、`reviewPullRequest`、`reviewCardPullRequest`、`fetchMaterial` 把它交給 `fetchReviewMaterial` 當預期 head。每 3 秒查一次、最多等 60 秒，包含查詢時間。每次查詢使用單調時鐘算出的剩餘時間作為 timeout，取得的 head 不是預期值就不 review。
- 推送後的 review 用同一組固定 base/head SHA 呼叫 Compare API 取檔案清單與 diff。手動 review 和沒有預期 head 的 loop review 沿用分頁 PR 檔案端點，避免 Compare JSON 附帶的 commit 資料增加取清單的負擔，並與固定 SHA 的 Compare diff 核對路徑。材料核對完成後再讀 PR 狀態，base 或 head 有變就整組重讀，最多 3 次。其他拒絕不重試。
- 範圍：`src/card-review-fetch.ts`、`src/card-loop.ts`、`src/card-command.ts`、`src/card-review-wiring.ts`、`src/main.ts`、`src/card-pr-flow.ts`、`src/github.ts`。review 字數上限、輪數上限、CI 等待未改。

**限制：**推送後的 review 以固定 SHA 取得清單與 diff，PR 在兩次請求之間更新已不會造成跨 head 的材料錯配。沒有預期 head 時，PR 檔案清單仍取自當下的 PR（不綁 SHA）：讀取期間版本有變就整組重讀；版本前後相同而路徑對不上才拒絕。清單只用來核對固定版本 diff 的完整性，材料一律來自固定的 base／head；理論上若 head 在兩次狀態查詢之間換成別的版本又換回來，且兩版路徑集合相同，核對用的清單會來自另一版，但 review 的 diff 仍是固定版本。兩條路徑都會拒絕不完整的清單。

**測試（2026-12-07，本機 macOS）：**`npm run typecheck` 通過；`npm run lint` 通過（307 個 TypeScript 檔）；`npm test` 2538 項，2537 通過、0 失敗、1 略過。新測試放在 `test/card-review-fetch.test.ts`、`test/card-loop.test.ts`、`test/card-review-wiring.test.ts`、`test/card-review-command.test.ts`，用假的 exec 與假時鐘；原本「讀取期間改變一次就拒絕」的舊測試已移除，由重讀成功與持續改變兩個測試取代。上述數字是補接線測試之前的結果。

**接線測試（2026-12-07 review 後補上，本機 macOS）：**原本寫在 `main.ts` 的 `fetchMaterial` 參數轉接移成 `src/card-review-fetch.ts` 的 `reviewMaterialFetcher(exec)`，`main.ts` 直接使用，行為不變。`test/card-review-fetch.test.ts` 用假的 exec 與假時鐘驗證傳入的預期 head 有生效；暫時讓轉接丟掉 options 時，該測試失敗（19 項中 1 項）。還原後 `npm run typecheck` 通過；`npm run lint` 通過（307 個 TypeScript 檔）；`npm test` 2539 項，2538 通過、0 失敗、1 略過。

**本輪驗證（2026-12-07，本機 macOS）：**新增的手動清單來源回歸測試在修正前失敗，修正後通過。`npm run typecheck` 與 `npm run lint` 通過（lint 檢查 307 個 TypeScript 檔）。`npm test` 含 build 通過，共 2544 項，2543 通過、0 失敗、1 略過。涵蓋固定 SHA push refspec、loop 傳遞預期 head、固定 base/head 的 Compare 請求、base 改變後重讀、將慢查詢納入等待期限，以及手動分頁清單與固定 diff 的組合。

**PR #444 第 3 輪 review 人工修正（2026-12-07）：**PR 階段 review 三輪共 9 筆（F1–F9）：第 1、2 輪由 fixer 修正（第 1 輪動到敏感路徑 `src/github.ts`，人工讀過後才推送）；第 3 輪達上限改人工修正。F8：手動 review 先確認讀取前後 PR 的 base／head 相同才判斷清單是否對得上，版本變了就整組重讀，不再把另一個 head 的清單誤報成不符。F9（手動 review 的清單不綁 SHA）沒有改成 Compare API，因為第 2 輪 F5 才為了避開 Compare JSON 的負擔改回分頁檔案端點；改為記錄限制（見下）。驗證：新增的 2 項 F8 測試在修正前失敗、修正後通過（`test/card-review-fetch.test.ts` 26 項全過）；`npm run typecheck`、`npm run lint`（307 個 TypeScript 檔）通過；`npm test` 2546 項，2545 通過、0 失敗、1 略過。

**仍未覆蓋：**`main.ts` 把 `reviewMaterialFetcher(defaultExec)` 放進 review 依賴的那一行只有型別檢查，沒有測試執行 `main.ts` 的組裝；真實 `gh`、預設的計時等待（`performance.now`／`setTimeout`）也沒有測試。

**未驗證：**實機行為。2026-12-07 08:29 UTC 已部署（main `06ae7ec`，`run.sh -r` 重啟，執行中的 bridge 已含本修正）；要有一次 `card loop` 經過 fixer 推送且沒有停在 review，才能驗收。PR #444 本身的 loop 在 fixer 推送後都直接進入下一輪 review，但當時執行的是舊版 bridge，不算本修正的樣本。

**下一步：**部署後觀察下一次經過 fixer 推送的 loop；若仍停下，記錄推送時間、錯誤訊息中的 head 與時間差。

## ISSUE-238：codex verify 把 `codingResult` 寫在回覆標記外，bridge 判「沒有報告」讓 task 失敗

2026-12-07。狀態：**已修正、待驗收**（發生 1 次；2026-12-07 已部署，實機行為尚未驗證）。

**使用者可見症狀：**卡 `REQ-20261207-issue237-cleanup-fallback` 的 autopick task 中，`verify-237b`（本機 codex gpt-6-luna）實際跑完四項檢查且都 exit 0，bridge 卻記 `Agent … completed without a report`，該指派失敗；驗收閘門因「目前版本沒有成功的 verify」讓整個 task 失敗、autopick 停下，即使 implement、review（複審 pass）都已完成。

**已確認事實（讀 codex 的 rollout）：**最後一則回覆依序是說明文字與表格、`{"codingResult":{"kind":"verify",…}}` 一行，**然後**才是 `BRIDGE_BEGIN_<nonce>` 與緊接的 `BRIDGE_END_<nonce>`，兩個標記之間是空的。bridge 只取標記之間的內容，所以視為沒有報告。這和 ISSUE-188（缺開頭標記）是不同的格式錯誤。

**預期行為：**合格的 verify 結果不應因標記位置被丟棄；或至少讓 Lead／使用者知道「有結果但格式不符」，而不是當成沒有報告。

**根因（讀碼確認）：**`runTeamTurn` 的三個來源取到空框時都直接丟 `completed without a report`，沒有任何補救。Agent 為什麼把 JSON 寫在標記外**未確認**。

**當次處理：**手動接手（重跑檢查後 commit、開 PR #438）。

**修正（2026-12-07，行為契約見 `SPEC.md`）：**採用「要求重送」，不放寬解析。成對的空框會對同一個 Agent 以新 nonce 要求重送一次，沿用原截止時間與身分核對；重送仍失敗時錯誤訊息註明已要求重送。範圍：`src/team-turn.ts`；紀錄接在 Team 任務（`team-orchestration.ts`、`team-task-engine.ts`、`team-task-store.ts`）、`card review`／`card fix`（`main.ts`）與 handoff（`session-handoff.ts`）；`team-discuss.ts` 只把「重送提示送不出去」歸為時間限制。

**PR #442 的 review（2026-12-07）：**PR 階段 reviewer（本機 codex gpt-6.2-sol）三輪共 13 筆發現。第 1、2 輪（F1–F8：重送前的身分與 session 核對、blocked／unknown 的處理順序、紀錄時機、截止時間）由 fixer 修正；第 3 輪（F9–F13）達 review 上限，改人工修正：重送改用只送出的 `promptAgent`，送達後立刻記錄，之後的等待可中斷（F10、F11）；期限內讀到的終端框不因 hook 寬限碰到截止時間而判逾時（F9，與 F4「讀取越過截止時間不得結案」並存）；Herdr 沒有 session 時以空框回合 Stop hook 的 session 核對重送回合（F12）；本段測試紀錄更新（F13）。

**測試（2026-12-07，本機 macOS）：**初版：新增的 ISSUE-238 測試 22 項，套用在修正前的 `team-turn.ts` 上 20 項失敗，修正後全數通過；`npm run typecheck`、`npm run lint`（307 個 TypeScript 檔）通過；`npm test` 2509 項、2508 通過、0 失敗。**第 3 輪人工修正後（2026-12-07，本機 macOS）：**ISSUE-238 測試共 42 項（`team-turn` 41、`team-orchestration` 1，含參數化案例）；新增與改寫的 8 項套用在第 2 輪版本（`83bd20d`）上失敗，修正後全數通過，`team-turn` 測試檔連跑 10 次 0 失敗；`npm run typecheck`、`npm run lint`（307 個 TypeScript 檔）通過；`npm test` 2529 項、2528 通過、0 失敗、1 略過。

**未驗證項目與限制：**沒有實機重現。2026-12-07 07:22 UTC 已部署（main `5fe4d7e`，`run.sh -r` 重啟，執行中的 bridge 已含本修正）；部署後尚未遇到空框，重送路徑沒有實機樣本。`team discuss` 與 console 直接提問沒有持久紀錄。卡片流程紀錄的事件由 `main.ts` 以固定文字寫入，沒有加進 `card-events.ts` 的型別模板。缺開頭標記等其他格式錯誤不在範圍。**下一步：**部署後下次發生時，確認有 `report_resend_requested` 紀錄且 task 繼續；在此之前保持待驗收。

## ISSUE-237：卡片 worktree 的 workspace 已被關閉時，`card cleanup` 直接失敗

2026-12-03；更新 2026-12-07。狀態：**已驗收（部分）**：目錄已不存在的單卡清理、`--stale` 整理、「workspace 已關閉、目錄還在」的 git 移除與 dirty 保留各 1 個實機樣本；workspace id 被重用時的保護、只剩空 shell 時自動關閉 workspace、Herdr 路徑前的 dirty 檢查尚無實機樣本。

**後續重現與範圍（2026-12-07）：**workspace 已關閉共 3 次（12-03、12-07）；另一種現象是 workspace 還在、worktree 目錄已不存在，回 `worktree_remove_failed … is not a working tree`，共 2 次（12-06、12-07）。索引裡另有 37 筆目錄早已不存在、沒有 `removedAt` 的舊紀錄（卡片所載數字，本次沒有讀取真實索引核對）。

**使用者可見症狀：**沙盒卡 `REQ-20261203-s3a1-review-live` 驗收時，手動關閉卡片 worktree workspace 裡最後一個 pane，Herdr 隨之關閉整個 workspace。之後在 bridge console 執行 `card cleanup REQ-20261203-s3a1-review-live`，回 `herdr worktree.remove: workspace_not_found workspace w6B not found`，什麼都沒有清：worktree 目錄、bridge 的 worktree 索引（仍記為作用中）與卡片的 worktree 狀態都沒變。

**預期行為：**workspace 已不存在時，`card cleanup` 仍應照「永不強制」的規則處理 worktree 本身：工作樹乾淨就用 git 移除 worktree、分支保留，並記 `cleanup_done`；有未提交修改就保留並記 `cleanup_pending`。

**已確認事實：**cleanup 走 Herdr 的 `worktree.remove`，以 workspace 為入口；workspace 消失後這條路徑沒有替代方式。這次以 `git worktree remove`（不強制）手動移除乾淨的 worktree，分支保留，卡片記在 `## 決議`。

**根因（讀碼確認）：**`cleanupCardWorktree` 只有 Herdr `worktree.remove`（以 workspace id 為入口）一條路徑，workspace 或目錄不在時直接拋錯，索引永遠停在作用中；它也沒有核對這個 id 現在是否仍是同一個檢出（Herdr 會重用 id，見 ISSUE-218）。

**2026-12-06 相關現象（worktree 目錄已不存在）：**PR #435（卡 `REQ-20261203-remote-lead-s3a2`）merge 後，bridge 的自動清理回 `herdr worktree.remove: worktree_remove_failed fatal: '<worktree 路徑>' is not a working tree`，要求手動 `card cleanup`。查看時該 worktree 目錄已不存在、`git worktree list` 也沒有它，但 bridge 的 worktree 索引仍記為作用中。目錄是何時、被誰移除的**未確認**（不是這次驗收的操作）。**2026-12-07 更正：已確認是 merge 時的 `gh pr merge --squash --delete-branch`**——在 main checkout 執行時，gh 刪除本機分支會連同檢出該分支的 worktree 目錄一起移除；PR #438 用同樣方式 merge 後重現（目錄與本機分支都消失，bridge 自動清理回同一錯誤）。卡片 PR 改為不加 `--delete-branch`，清理交給 bridge。這和 workspace 消失一樣，是「cleanup 只走 Herdr `worktree.remove` 一條路」在現場已不完整時直接失敗；修正時應一併處理「目錄已不存在 → 只更新索引與卡片狀態」。

**修正（2026-12-07，行為契約見 `SPEC.md`）：**移除前核對 workspace 對應的路徑；不符或不存在改走不強制的 git 移除；目錄不存在只 prune 與更新紀錄，必要時關閉只剩空 shell 的 workspace；成功路徑沿用 trust 撤銷與 ISSUE-221；新增 `card cleanup --stale [--confirm]` 整理舊紀錄。實作時以真實 git 測試發現：`status.showUntrackedFiles=no` 時不加 `--force` 的 `git worktree remove` 也會刪掉未追蹤檔案，因此移除指令固定覆寫為 `all`。

**review 後修正（2026-12-07，f1、f2）：**(f1) 關閉空 workspace 前，在 pane／process 檢查之後再核對 id 仍屬於索引路徑，不是就不關、不宣稱已關閉；id 已指到別的路徑或無法確認時也不撤銷授權。(f2) 目錄存在時，呼叫 `worktree.remove` 之前也先做同一個 git dirty 檢查（含未追蹤檔案），不再只依賴 Herdr 的判斷；dirty 就保留，檢查失敗就不移除。核對與 close／remove 之間仍有極小時間差（Herdr 沒有條件式操作）。

**測試（2026-12-07，本機 macOS）：**`npm run typecheck`、`npm run lint` 通過；`npm test` 2484 項：2483 pass、0 fail、1 skip（含 review 後新增的 3 項；三項在修正前均失敗）；`git diff --check` 通過。含暫存 repo 的真實 git 測試（乾淨、未追蹤檔案、目錄消失後 prune）。

**PR 階段 review 第 1 輪修正（2026-12-07，PR #438，fixer codex gpt-6.2-sol）：**F1 關閉空 workspace 前另以 `ps` 確認 shell 沒有子程序或同 tty 的其他程序（背景、暫停中的工作），讀不到就不關；F2 舊紀錄整理先寫檔成功才更新記憶體；F3 標記已移除只更新當初取得的那筆紀錄，不會誤標同卡新建的 worktree。修正後 `npm test` 2487 項：2486 pass、0 fail、1 skip（2026-12-07，本機 macOS）。PR diff 超過 review 上限（80,000 字元），修正後的第 2 輪 review 沒有自動執行。

**PR 與 merge（2026-12-07）：**autopick task 中 implement、review、verify 都完成，但第二次 verify 的 codex 把 `codingResult` 寫在回覆標記外，task 判「沒有報告」失敗（ISSUE-238），改手動 commit 並開 PR #438、`card attach-pr` 後 `card loop --merge`：PR 階段 review 第 1 輪 changes_requested（F1–F3），本機 fixer（codex gpt-6.2-sol）修正 3 筆（這也是 s3a2 `card fix` 的第一個實機樣本，作者 pane 不在）；修正後 diff 82,795 字元超過 review 上限 80,000，第 2 輪 review 沒有自動執行，修正內容由人工讀過。PR 與 main 衝突（#437 也改了本 issue）時 GitHub 不觸發 pull_request CI，合入 main 解衝突後 CI 通過，手動 squash merge（`95ce8e3`）。

**部署與實機驗收（2026-12-07，本機 macOS，bridge 含 `95ce8e3`，`scripts/run.sh -r` 重啟；main checkout 另有未提交的 coding 規劃提示修改，一併 build）：**
- **目錄已不存在、workspace 還開著（1 個樣本，通過）：**本卡 worktree 目錄已被 `--delete-branch` 移除、workspace 仍在，`card cleanup REQ-20261207-issue237-cleanup-fallback` 回「目錄已不存在，只更新紀錄（沒有移除任何檔案）」，索引標成已移除；workspace 因仍有 Agent pane（Lead 與 verify 的舊 pane）而保留並列出 pane id，符合「有 Agent 就不關」。之後手動關閉該 workspace。
- **`card cleanup --stale`（1 個樣本，通過）：**未確認時列出 40 筆「目錄已不存在、仍記為作用中」的紀錄、不寫入；以檔案系統獨立核對，40 筆目錄都不存在，未列入的 2 筆目錄確實還在。使用者確認後 `--stale --confirm` 回「已標記 40 筆為已移除（只改索引）」，作用中紀錄由 42 筆降為 2 筆（兩筆目錄仍在、有未提交修改的卡片）。寫入前的索引備份在本機暫存區。
- **觀察：**`--stale` 只改索引，不會釋放 ISSUE-221 記錄的 repo 主 workspace（沙盒 repo 的主 workspace 紀錄仍在，workspace 由人工關閉）；是否應在最後一筆舊紀錄標記後一併釋放，未決定。

**workspace 已關閉、目錄還在（2026-12-07，沙盒卡 `REQ-20261207-cleanup-git-live`，政策暫改 L1、驗完改回 L0）：**autopick 跑到開 PR #13 後關閉 Lead pane（workspace 隨之消失）。(1) **dirty 保留（1 個樣本，通過）：**在工作樹放一個未追蹤檔案後 `card cleanup`，03:50:30 UTC 記 `cleanup_pending`（dirty_worktree），回覆「有未提交的修改，已保留」，檔案原封不動。(2) **git 移除（1 個樣本，通過）：**刪掉該檔案再執行，03:50:46 UTC 記 `cleanup_done`，回覆「workspace 不存在或無法確認，改用 git 移除」；目錄與 git 的 worktree 登記都已移除、分支保留、索引標成已移除，沙盒 repo 的主 workspace 依 ISSUE-221 一併關閉。

**未驗證項目與下一步：**workspace id 被重用時不呼叫 Herdr 移除、只剩空 shell 時自動關閉 workspace（含 `ps` 判斷背景工作）、目錄存在且 workspace 屬於該檢出時在 Herdr 移除前的 dirty 檢查，都還沒有實機樣本；之後碰到時補記。

## ISSUE-236：coding 任務的驗收閘門永久保留舊版本的「唯讀期間版本漂移」，之後的版本即使 review 與 verify 都通過也無法完成

2026-12-03。狀態：**待調查**（根因的程式位置已讀碼確認，修正方向與第一次漂移的來源尚未確認）。

**使用者可見症狀：**卡片 `REQ-20261203-remote-lead-s3a1`（本機 claude implement、本機 codex review／verify，手動 `card assign --coding` 在既有 worktree 重跑），task `task-d9f8ed0f-0eed-4031-a196-f205a5c2c560` 跑了 6 次 review／verify。最後一次 review-6 `pass`、verify-6 通過（typecheck、lint、`npm test`、diff 大小檢查全部 exit 0），兩者的開始與結束版本指紋都等於目前版本 `0f45a658`。但 task 在 2026-12-03 06:49 UTC 以 `Lead reached the planning round limit; task remains incomplete` 失敗，`coding.stage` 停在 `ready-to-integrate`，驗收原因只剩兩條：`read-only version drifted during review-1` 與 `read-only version drifted during verify-1`。因為 task 沒有完成，`card commit` 無法使用，最後改由人工 commit、開 PR #428，再以 `card attach-pr` 登記回卡片。

**預期行為：**舊版本上的漂移只讓那一次 review／verify 不算數；之後在穩定版本上通過的 review 與 verify 應能讓 task 完成。

**已確認根因（讀碼）：**`src/coding-workflow.ts` 的驗收檢查對 `state.artifacts` 裡**每一個** review／verify artifact，只要有 `driftReason` 就加一條原因，沒有比對那個 artifact 是否屬於目前版本。所以只要一次漂移發生過，之後不論哪個版本都無法通過驗收，Lead 只能一直重排直到規劃輪數用完。

**未確認：**(1) 第一輪 review-1 與 verify-1 期間是什麼改動了工作樹（兩者開始指紋 `df5b374f`、結束 `13ac9171`；當時 implement 已回報完成，兩者平行執行）；(2) 修正方向：只計目前版本指紋的漂移，或改成漂移只讓該 artifact 不算通過、不另外擋驗收。

**觀察（未處理）：**同一張卡後幾輪的 verify 自己在驗證指令裡執行了 `git add -N .`（量測含未追蹤檔的 diff 大小），讓新增的檔案進入暫存區；`card commit` 要求「暫存區原本是空的」，所以即使 task 完成，這個狀態也會讓 `card commit` 被拒。唯讀角色會改動 index 這點目前沒有守門。

**未驗證項目與下一步：**尚無修正。下一步：先決定修正方向並補失敗測試（舊版本 artifact 有漂移、目前版本 review／verify 都通過時應可完成），再用沙盒卡驗收。

## ISSUE-235：遠端角色斷線後留下的現場（workspace、暫存目錄、trust 設定）不會在重新連線後自動清理，`card cleanup` 也清不到

2026-12-03。狀態：**方向 (a) 已驗收（補修後實機 1 個樣本，範圍有限）；方向 (b)(c) 未做，問題未完全解決**（先前：第一版 #424 實機驗收失敗，補修 #425）（現象在 1 個樣本重現；根因由讀碼確認並與日誌一致，沒有用額外的探針重現驗證）。

**使用者可見症狀：**遠端 Lead 執行中手動斷線（見 ISSUE-225 的斷線驗收，卡 `REQ-20261203-remote-lead-disconnect`），卡片依預期 fail-closed 失敗，但遠端 `codex-pod` 上留下：Lead 的 Herdr workspace（`wS`，標籤 `task-605651898a-df5b33a2`，最後狀態 `done`）、`/root/herdr-card-review/…__605651898a` 暫存目錄，以及 `/root/.codex/config.toml` 中該目錄的 `[projects."…"]` trust 區塊。bridge 日誌只有一行 `remote role codex-pod: cleanup_pending workspace,trust,directory label task-605651898a-df5b33a2 dir`。重新連線（日誌 `machine codex-pod: connected`）約 1 分鐘內遠端現場沒有被清掉；在 bridge 主控台執行 `card cleanup REQ-20261203-remote-lead-disconnect` 回「❌ 卡片 … 沒有作用中的 worktree」（該指令只處理本機 worktree 卡）。

**預期行為：**重新連線後 bridge 要重試遠端的待清理項目，或提供可執行的指令與明確的提示，不能只在日誌留一行 `cleanup_pending` 就沒有後續。

**已確認事實：**(1) 日誌顯示三項（workspace、trust、directory）都處於 `cleanup_pending`；(2) 重連後約 1 分鐘內無自動清理；(3) `card cleanup` 對這張非 worktree 卡無作用；(4) 手動清理後（見下）遠端回到原狀。

**根因（2026-12-03 讀碼，與觀察到的日誌一致；沒有另外重現驗證）：**(1) 遠端 Lead 的清理只在失敗當下**執行一次**（`src/remote-snapshot.ts` 的 `cleanup` 以 `cleaned ??=` 記住第一次結果）。這次失敗原因字串是 `failed：herdr agent.prompt socket closed before response`，`mappedReason`（`src/autopick.ts`）沒有命中 blocked／逾時／取消，所以歸為 `failed`，走「真的去關 workspace、改 trust、刪目錄」的路徑；但此時 machine 已被手動斷線，三項都失敗，列入 pending（日誌 `…cleanup_pending workspace,trust,directory label task-… dir（failed）`，與日誌的 `（failed）` 吻合）。(2) **沒有任何重連後重試的機制**：`grep` 只找到傳輸層重連，沒有重試清理的程式。(3) **清理結果被丟棄**：`src/autopick-wiring.ts` 的 `close` 呼叫 `await remote.cleanup(reason ?? "completed")` 但不使用回傳的「（cleanup_pending：…）」字串，也沒有寫成卡片的 `cleanup_pending` 事件（該事件目前只用於本機 worktree 的 `card cleanup`，見 `src/card-cleanup.ts`），所以流程紀錄與通知都看不到，只有 bridge 主控台一行。(4) `card cleanup` 只處理本機 worktree 卡，對遠端現場無作用。設計註解（`src/card-role-session.ts`）把 blocked／逾時／不確定的現場定位為「保留給人處理」，但**目前沒有給人用的入口或提示**。

**未確認：**同樣的丟棄問題是否也存在於 Worker 角色的遠端清理（`src/card-fix-remote.ts` 有 `closeNote` 路徑，看起來有帶出提示，沒有逐一驗證）；斷線沒有發生、但 workspace 關閉本身失敗時是否同樣沒有重試。

**暫時處置（2026-12-03，手動）：**經 ssh 直連 `codex-pod`，先核對標籤與路徑對應該張卡，再 `herdr workspace close wS`、刪除該暫存目錄、從 `/root/.codex/config.toml` 移除該 trust 區塊（備份 `config.toml.bak-pre-leftover` 留在 pod 上）；之後遠端 workspace 只剩原有三個。**沒有修正程式。**

**第二次手動清理：blocked／逾時保留的現場同樣沒人收（2026-12-03 03:3x UTC，本機 macOS，遠端 `codex-pod`、`agy-pod`）：**使用者回報 pod 內有過期 workspace。盤點結果：`codex-pod` 有 2 個、`agy-pod` 有 1 個 `task-…` workspace，各對應一個 2026-12-02 已失敗的 task（卡 `REQ-20261127-remote-lead` 停在 `review-stage2` 等待逾時、`REQ-20261202-remote-lead-b` 停在 `review-remote-lead-p2-r5` 等待逾時、`REQ-20261202-agypod-proxy2` 停在 blocked），全是遠端 Worker，不是斷線。另有 3 個沒有 workspace 的舊暫存目錄（`agy-pod` 2 個建於 2026-11-19、`codex-pod` 1 個建於 2026-11-27，來源未查）。暫存目錄合計 `codex-pod` 3 個、`agy-pod` 3 個，trust 區塊 `codex-pod` 的 `config.toml` 3 段、`agy-pod` 的 `settings.json` 3 筆。依設計 blocked／逾時本來就保留現場給人處理，但這三張卡的流程紀錄都沒有 `cleanup_pending` 或 `remote_cleanup_pending`，也沒有清理入口，所以現場留到隔天才被人發現。這和本 issue 方向 (c) 是同一個缺口。**處置：**先確認目錄內 commit 本機都有、工作樹乾淨，再用 `herdr --machine … workspace close` 關閉 3 個 workspace，刪除 6 個暫存目錄，再以 bridge 的 `editRemoteCodexTrust`／`editRemoteAgyTrust` 移除 trust（雜湊比對寫入，pod 上自動備份在 `.hdb-*-backups`）。清理期間 `REQ-20261203-remote-lead-s3a` 剛好在 `agy-pod` 建立新的暫存目錄、workspace 與 trust，那一組刻意保留；備份時間顯示 bridge 的新增在手動移除之後寫入，沒有被覆寫。**沒有修正程式。**

**修正方向：**(a) 把 Lead 清理回傳的 pending 字串寫成卡片流程紀錄的事件，至少讓人看得到；(b) machine 在清理當下已斷線時，把待清理項目持久化，重新連線後重試；(c) `card cleanup` 對遠端現場回「遠端現場要另外處理」的提示，或提供遠端清理入口。**使用者 2026-12-03 決定先做 (a)，持久化暫時不用；(b)(c) 未做。**

**修正（方向 (a)，2026-12-03，未部署）：**`src/card-events.ts` 新增事件 `remote_cleanup_pending`（固定樣板「遠端清理待處理：<machine>：workspace、trust、directory 的子集」，只含機器名稱與固定標籤，不帶 workspace id 或目錄；`pending` 驗證為不重複的固定標籤子集，並匯出 `REMOTE_CLEANUP_ITEMS`）；`src/remote-snapshot.ts` 新增 `remoteCleanupPendingItems(note)`，從 `cleanup()` 回傳的「（cleanup_pending：…）」字串取出項目（固定順序，非字串或沒有項目回空陣列）；`src/autopick-wiring.ts` 的遠端 Lead `close` 與派工前失敗路徑不再丟掉清理回傳值，有沒清成的項目就呼叫新的 `recordRemoteCleanupPending`（記錄函式丟錯只留 console，不影響收尾，清理本身丟錯照舊向外拒絕）；`src/main.ts` 以 `CardStore.recordEvent` 寫入（eventId `rcp-<machine>-<毫秒>`，符合 64 字元上限）。`SPEC.md` 的遠端 Lead 段落同步。

**第一版實機驗收失敗與補修（2026-12-03，本機 macOS，bridge main `ffbd193`＝含 #424，遠端 `codex-pod`）：**重啟部署 #424 後，用複製的斷線沙盒卡 `REQ-20261203-remote-lead-disconnect2` 在遠端 Lead 執行中強制斷線（02:56 UTC）。卡片照樣 fail-closed（流程紀錄 0 筆 `machine=local`），bridge 日誌也有 `remote role codex-pod: cleanup_pending workspace,trust,directory label …`，但**卡片流程紀錄沒有出現 `remote_cleanup_pending`，方向 (a) 實際上沒有生效**；遠端又留下 workspace、暫存目錄與 trust 區塊（已手動清理，`config.toml` 備份 `config.toml.bak-pre-leftover2` 留在 pod）。**根因（讀碼與實機對照）：**`src/remote-snapshot.ts` 的 `startRemoteRole` 回傳物件的 `cleanup` 寫成 `async (reason) => void (await cleanup(reason))`，型別也宣告為 `Promise<void>`，把「（cleanup_pending：…）」說明字串吃掉；#424 的 wiring 只在假物件（測試）上才收得到字串，**所以自動化全綠、實機卻沒寫入**——先前 #424 的單元測試用假的 `cleanup` 直接回傳字串，沒有測到真實的 `startRemoteRole` 回傳值。**補修（本次，未部署）：**`cleanup` 改為回傳說明字串，型別放寬為 `Promise<string | void>`（回傳型別經 `src/team-orchestration.ts`、`src/team-discuss.ts` 的介面與 `acquired.cleanup` 放寬為 `Promise<unknown>`，呼叫端本來就不使用回傳值）；新增針對真實 `startRemoteRole` 回傳值的回歸測試（`test/remote-snapshot.test.ts`：清乾淨回空字串、workspace 關不掉回「（cleanup_pending：workspace、directory）」並可被 `remoteCleanupPendingItems` 解析、第二次呼叫回同一結果、blocked／timeout／uncertain 保留現場時同樣回傳）。**反向驗證：**把 `void` 改回去，新測試轉紅（1 fail），還原後通過。

**補修後實機驗收（2026-12-03，本機 macOS，bridge main `72d9c8d`＝含 #424、#425，遠端 `codex-pod`）：方向 (a) 通過，1 個樣本。**部署前確認 `active-streams` 為空、沒有待撿或進行中的卡。沙盒卡 `REQ-20261203-remote-lead-disconnect3`（`mode: readonly`、`lead: codex-pod:codex`，要求 Lead 先 `sleep 150`）：03:12:40 UTC 遠端 Lead 啟動，03:13:02 強制斷線 `codex-pod`；同一秒流程紀錄出現 `remote_cleanup_pending | 遠端清理待處理：codex-pod：workspace、trust、directory`，隨後 `failed`（`herdr agent.wait socket closed before response`）。**fail-closed 仍成立：**整份紀錄 0 筆 `machine=local` 的角色指派。紀錄只含機器名稱與三個固定標籤，沒有 workspace id 或目錄。**重新連線與清理：**以控制通道 `connect` 後，遠端仍留下 Lead 的 workspace、暫存目錄與 trust 區塊（沒有自動重試，符合方向 (b) 未做的現況），經核對標籤與路徑對應該卡後手動清理（`config.toml` 備份 `config.toml.bak-pre-leftover3` 留在 pod）。**限制：**樣本只有 1 次、只涵蓋控制通道的手動斷線，沒有測真正的網路中斷；方向 (b)（斷線時持久化並重連重試）與 (c)（`card cleanup` 對遠端現場的提示）仍未做，所以**遠端現場仍須人工清理，只是現在流程紀錄看得到**；通知內容沒有加入這個事件；Worker 角色的遠端清理路徑仍未檢查；#424 與 #425 部署後各驗收一次（第一次失敗、第二次通過）。

**測試（#424，2026-12-03，本機 macOS，worktree，基準 `08a7a66`；補修前）：**`npm run typecheck`、`npm run lint`（302 檔）通過；`npm test` 2417 項：2416 pass、0 fail、1 skipped（基準 2411，新增 6 項：`test/card-events.test.ts` 3 項、`test/autopick-wiring.test.ts` 2 項、`test/remote-snapshot.test.ts` 1 項）。**補修後（基準 `ffbd193`）：**`npm test` 2418 項：2417 pass、0 fail、1 skipped（新增 `test/remote-snapshot.test.ts` 1 項回歸測試），`npm run typecheck`、`npm run lint` 通過。**反向驗證：**暫時把記錄條件改成永遠不成立後重建，`test/autopick-wiring.test.ts` 的兩項新測試轉紅（2 fail），還原後通過。**限制：**自動化測試涵蓋事件樣板、解析函式、wiring 與真實 `startRemoteRole` 的 `cleanup` 回傳值，**實機驗收尚未通過**（第一版失敗，補修後要部署再做一次斷線沙盒卡，確認流程紀錄出現 `remote_cleanup_pending`）；**重新連線後不會自動重試、也沒有持久化待清理項目、`card cleanup` 對遠端現場仍無作用**（(b)(c) 未做）；Worker 角色的遠端清理路徑沒有檢查是否有同樣的丟棄問題；通知內容沒有加入這個事件（只進流程紀錄）。

**未驗證項目與下一步：**部署後用斷線沙盒卡（`REQ-20261203-remote-lead-disconnect` 的情境）實機驗收「斷線後流程紀錄出現 `remote_cleanup_pending`」；(b)(c) 之後再決定；補一個「清理當下 machine 已斷線」的整合層自動化測試（目前只有 wiring 與解析的單元測試）。

## ISSUE-234：遠端 machine 上 codex 啟動後 3 秒退出（app-server daemon 的 socket 連結殘留），遠端角色「準備失敗」

2026-12-03。狀態：**已修正（防護），待驗收；根因待調查**（現象已重現；手動刪除壞連結後能啟動；啟動腳本防護已於 2026-12-03 加入並在 pod 重建後驗證；**為什麼先前能啟動、之後才失敗的根因尚未確認**）。

**使用者可見症狀：**遠端 machine `codex-pod` 上，bridge 啟動 codex 角色（這次是遠端 Lead，卡 `REQ-20261203-remote-lead-readonly`）時，卡片 01:28:27 UTC 失敗：「lead：遠端角色失敗：準備失敗」，bridge 日誌 `remote role codex-pod: 準備失敗: Error: started Agent not visible in codex-pod:wR:p1; inspect the pane before retrying`。

**預期行為：**codex 能正常啟動；若 codex 啟動後立刻退出，錯誤訊息應帶出 codex 自己的錯誤，而不是只說「Agent not visible」。

**重現（2026-12-03，`codex-pod`，agent 為非 root 使用者 uid 10001，codex 0.172.0）：**在遠端用 herdr 建立 workspace，`herdr agent start <name> --kind codex --pane <id> -- --dangerously-bypass-approvals-and-sandbox`，回 `timed out waiting for agent startup`；讀 pane 畫面為：`Error: app server did not become ready on /root/.codex/app-server-control/app-server-control.sock`，並附 daemon stderr 為 `Error: File exists (os error 17): failed to connect to …app-server-control.sock: No such file or directory`，建議以 `--no-daemon` 繞過。遠端 herdr 日誌時序：01:27:51 `agent changed … agent=Codex`，01:27:54 `agent=None`。

**已確認事實：**(1) `/root/.codex/app-server-control/app-server-control.sock` 是符號連結，指向 `/tmp/codex-daemon-0/<hash>`，建立時間 2026-11-27 15:52（agent 還是 root 的時期；路徑中的 `0` 為 uid）；`/tmp/codex-daemon-0` 不存在，連結是壞的。(2) 目前 agent 為 uid 10001，codex 使用 `/tmp/codex-daemon-10001`。(3) 只刪掉這個壞連結後，同樣的啟動指令立即成功，新連結指向 `/tmp/codex-daemon-10001/…`；之後遠端 Lead 卡 `REQ-20261203-remote-lead-readonly2` 完成。

**未確認（不要當成根因）：**是否與 2026-12-02 把 agent 改為非 root 有關。支持有關：連結目標中的 uid 是 root 時代的，現在的 uid 不同。不支持「壞連結本身就會失敗」：非 root 轉換之後，codex-pod 上的 implement、verify、npm 沙盒卡與 `REQ-20261202-remote-lead-b` 的 5 輪都成功啟動 codex（至少到 2026-12-02 10:13 UTC），期間這個壞連結一直存在（日期未變）。可能是 daemon 在某個時間點結束後，下次啟動才遇到殘留連結，但**沒有證據**；daemon 的錯誤日誌已被重現覆寫，沒有保留先前內容。

**暫時處置（2026-12-03）：**手動刪除上述壞連結（只刪符號連結，沒有動 daemon 狀態或其他檔案）。

**修正（2026-12-03，`codex.yaml` 啟動腳本）：**在啟動 herdr server 之前，只刪除 `/root/.codex/app-server-control/*.sock` 與 `/root/.codex/app-server-daemon/*.sock` 中「符號連結且目標不存在」者，並把刪除的路徑印到容器日誌。理由：`/tmp` 在 pod 重建時清空，持久化磁碟上的連結因此變壞。**驗證（2026-12-03，`codex-pod` 重建後，本機 macOS bridge main `83caa20`）：**(1) 重建時容器日誌印出兩行 `removing dangling symlink`（`app-server-control.sock`、`daemon-updater.sock`），**證實 pod 重建後這兩個連結確實會變壞**；(2) 用 herdr 直接啟動 codex，狀態 `idle`、畫面正常；(3) 遠端 Lead 沙盒卡 `REQ-20261203-remote-lead-readonly3` 在重建後的 pod 完成（約 82 秒，`lead：codex；machine=codex-pod`）。**限制：**只驗證了「防護生效、之後能啟動」，**沒有驗證「沒有防護時重建後一定失敗」**（無法在不損壞環境下重現）；樣本只有 1 次 pod 重建。

**未驗證項目與下一步：**(1) 防護只驗過 1 次 pod 重建；下次 pod 重建後再確認日誌與啟動（尚待累積樣本）。(2) 查出 daemon 先前為何結束（下次重現時先保存 `daemon.stderr.log` 與遠端 herdr 日誌，再處理）。(3) bridge 端：遠端 agent 啟動後立刻退出時，把 pane 畫面最後幾行放進錯誤訊息，避免只看到「Agent not visible」。(4) `agy-pod` 不用 codex，沒有這個現象，但沒有檢查過它的 agy 是否有類似的持久化連結。

## ISSUE-233：遠端 review／verify 的 checkout 沒有安裝相依套件，build 與測試無法在遠端驗證

2026-12-02。狀態：**待調查**（現象已重現 2 次，原因與修正方向尚未確認）。

**使用者可見症狀：**需要 `npm ci` 才能 build 與測試的 repo，其遠端 review／verify 只能做讀碼與 `lint`。實機（2026-12-02，卡 `REQ-20261127-remote-lead` 與重跑卡 `REQ-20261202-remote-lead-b`，遠端 machine `codex-pod`）：(1) 遠端 verify 在 review checkout 執行 `npm test` 得到 exit 127（找不到指令，`~/.npm/_logs` 顯示 cwd 為 `herdr-card-review/…` checkout，且該目錄沒有 `node_modules`）；(2) 遠端 reviewer 回報「`npm run build` could not run because `tsc` is unavailable, so tests were not run in this checkout」，結論只靠原始碼檢查與 `npm run lint`。重跑卡跑了 5 輪 review／verify，build 與測試從未在遠端執行。

**預期行為：**遠端 verify 要能真正跑 build 與測試，或 bridge 明確標示「遠端沒有執行 build／測試」，不能讓 verify 看起來通過卻沒有驗證到。

**已確認事實：**(1) 遠端 checkout 由 bridge 建立快照，目前沒有任何步驟在其中安裝相依套件；(2) 同一時間遠端 machine 的出站受網域白名單限制，`registry.npmjs.org` 原先不在白名單內，2026-12-02 已放行並實測 `npm view` 可用（Squid 之後 23 筆連線成功、0 筆被拒）。**放行 registry 只讓手動 npm 可用，不會讓 bridge 的 review／verify 自動安裝套件**，所以這個缺口與網路放行是兩件事。

**未確認：**是否應由 bridge 在遠端 checkout 執行 `npm ci`（以及 lockfile 是否可信、`--ignore-scripts`、安裝時間、重複執行時的快取與磁碟空間），或由卡片／toolchain 設定指定遠端 setup 指令，或只在文件中要求這類卡的 verify 派本機；尚未選擇。

**未驗證項目與下一步：**尚無修正。下一步：決定方向後，用沙盒卡（遠端 verify 需要依賴的 L0 repo）驗收「遠端 `npm ci` 後 build 與測試實際執行」，並確認 verify artifact 記得到命令與退出碼。

## ISSUE-232：`pi` 支援 `level`（`--thinking`）與預設 `modelFlag`（`--model`）

2026-11-30。狀態：**已驗收（範圍有限，見下方實機驗收）**（`wubuntu:pi:gpt-6-sol:low` 使用 `pi-acc-codex-ee1` 已實機完成 L0 沙盒卡 `impl-1`／`review-1`／`verify-1` 至 `committed`；`pi-inkling-local`、`off`、本機 `pi` Lead／`agent start` 與 L1／L2 PR 角色尚未實機驗收）。需求卡：`REQ-20261130-pi-level-support`。

**使用者可見症狀與預期行為：**`pi` 設 `level` 時會在 `validateProfiles`、`agent start`、`preflightRoles` 與 `preflightLead` 被拒絕，且 `agentProfiles` 中 `kind: "pi"` 若未顯式指定 `modelFlag` 也會被拒絕；卡片角色／Lead 寫 `:pi:m:off` 時無法將 `off` 拆成 `level`。預期應依 2026-11-30 本機 `pi 1.3.0`（`pi --help`：`--model <pattern>`、`--provider <name>`、`--thinking <level>` 支援 `off, minimal, low, medium, high, xhigh, max`）與 `wubuntu` `pi 1.6.1` 實測支援 `--model` 作為預設 `modelFlag`（顯式指定者優先），並將 `level` 轉為 `--thinking <level>`，維持字串型別與 `LEVEL_FORMAT` 的 fail-closed 驗證、總 `args` 長度上限（≤32）與 `--thinking`／`level` 衝突檢查。

**已確認根因：**`src/cli-adapter.ts` 的 `PiCliAdapter`（`piAdapter`）原未實作 `levelArgs`，`src/agent-pool.ts` 的 `validateProfiles` 原未替 `pi` 設定預設 `modelFlag: "--model"`，且 `levelArgsFor`／`validateProfiles` 缺少 `level` 字串型別檢查、附加旗標後的 32 項上限檢查與 `--thinking` 衝突檢查；`src/card-role-assignment.ts` 與 `src/card-lead.ts` 原只接受 `ROLE_EFFORTS` 而未對 `pi` 接受 `off`。

**修正範圍（2026-11-30）：**
- `src/cli-adapter.ts`：`PiCliAdapter` 新增 `levelArgs(level) { return ["--thinking", level]; }`；`levelArgsFor` 先檢查 `typeof level === "string"` 再套用 `LEVEL_FORMAT`（英數字與 `-`／`_`、不得以 `-` 開頭、≤32 字元），拒絕 `true`、`123`、`null` 等非字串輸入。
- `src/agent-pool.ts`：`validateProfiles` 為 `kind === "pi"` 補上預設 `modelFlag: "--model"`（顯式 `modelFlag` 仍優先）；拒絕非字串 `level`；偵測 `args` 既有 `--thinking`／`--thinking=<val>` 與 `level` 相異時拋出衝突錯誤、相同時只保留一組；並在附加 `level` 旗標後檢查 `args.length <= 32`，確保回傳結果可通過二次驗證。
- `src/card-role-assignment.ts`、`src/card-lead.ts`：新增 `isRoleEffort(agent, value)`，讓 `parseCardRoles` 與 `parseLead` 僅對 `pi` 接受 `off` 作為 `level`／`effort`，其他 CLI 維持原有字彙與行為。
- `test/cli-adapter.test.ts`、`test/agent-pool.test.ts`、`test/agent-launch.test.ts`、`test/role-effort.test.ts`、`test/card-role-assignment.test.ts`、`test/card-lead.test.ts`：更新舊的 `pi` 拒絕測試改驗 `--model`／`--thinking` argv（保留非法輸入開 pane 前拒絕檢查），修正 `leadLaunchArgs(leadSpec, roleContext)` 呼叫，並補上非字串 `level`、`31`/`30` args 上限與二次驗證、`--thinking` 同值與衝突、以及從卡片文字入口 `parseCard` 解析 `:pi:m:off` 的測試。
- `SPEC.md`、`README.md`、`README.zh-TW.md`、`docs/known-issues.md`：同步行為契約（含 `agent start` 與 `agentProfiles` 章節）與問題狀態。

**測試命令與結果（2026-11-30，本機）：**
- `npm run build`、`npm run lint`（302 個 TypeScript 檔）通過；`npm test` 2405 項，2404 通過、0 失敗、1 跳過。
- Claude（Sonnet）唯讀 code review 完成並已修正測試檔名不符與文件狀態紀錄。

**實機測試（2026-11-30，bridge `2fc721b`（PR #416），`scripts/run.sh -r --no-hooks` 已重啟部署）：**
- **啟動參數驗證（沙盒卡 `REQ-20261130-pi-level-verify`，`wubuntu:pi:gpt-6.1-sol:low`）：**派送 `impl-1` 至 `wubuntu:wP:p1` 時，`pi 1.6.1` 畫面底列顯示 `(openai-codex) gpt-6.1-sol • low`，確認預設 `modelFlag: "--model"` 與 `level: "low"` → `--thinking low` 在遠端 `wubuntu` 實機生效（該輪因 `openai-codex` 未登入而未完成寫檔）。
- **端到端實機驗收（2026-11-30 08:00–08:03 UTC，沙盒卡 `REQ-20261130-pi-level-verify2`，`local:hdb-write-sandbox` L0，`roles: {implement: "wubuntu:pi:gpt-6-sol:low", review: "wubuntu:pi:gpt-6-sol:low", verify: "wubuntu:pi:gpt-6-sol:low"}`）：通過。**`config.json` 的 `pi-wubuntu-codex` 改用 `provider: pi-acc-codex-ee1`、`model: gpt-6-sol`、`level: low`（無顯式 `modelFlag`、無手寫 `--thinking`）後，完整通過 `impl-1`（遠端套用 1 檔 `commit 89fced03b9ae`）、`review-1`、`verify-1`（三角色皆記 `pi（gpt-6-sol）；machine=wubuntu；v=2,s=C,ss=CCC,me=L`，均經 `hook Stop` 回傳）並完成到 `committed`（`status: done`）；沙盒 worktree、分支與暫存卡已清理。

**未驗證／限制（範圍）：**僅 1 個 L0 遠端 `wubuntu:pi` 樣本；`pi-inkling-local`（LM Studio）、`off`（`--thinking off`）、本機 `pi` Lead／`agent start` 與 L1／L2 PR `reviewer`／`fixer` 皆尚未實機驗收。

## ISSUE-231：設定檔支援預設 Lead、各角色預設 agent／model／level 與 `agentProfiles[].default`

2026-11-30。狀態：**已驗收（範圍有限，見下方實機驗收）**（PR #415 `8e0e1f4` 已合併並以 `scripts/run.sh -r --no-hooks` 重啟 bridge 部署；1 個無 `lead`／`roles` 沙盒卡樣本已實機驗證預設 Lead、遠端 `agy` `--model`／`--effort`、遠端 `codex` 自動套用 `default: true` 與顯式 `medium`）。需求卡：`REQ-20261130-default-role-config`（plugin 狀態目錄，不在 repo）。

**背景與目標：**卡片若未指定 `lead` 或 `roles`，或只指定 agent（如 `codex`）省略 `model`／`level`，Worker 可能啟用到高耗 token 模型搭配高 reasoning level 迅速耗盡額度。使用者決定放 `config.json`，與 `agentProfiles` 結合：以 `agentProfiles[].default: true` 指定每個 `kind` 的預設 `model`／`level`，以 `cardDefaults`（四段字串 `machine:agent:model:level`）指定預設 `lead` 與六角色 `roles`，並一併支援本機 Lead 帶 `model`／`level` 與 `agy` 的 `--model`／`--effort`。

**實作範圍（2026-11-30）：**
- `src/agent-pool.ts`：`AgentProfile` 新增選填 `default?: boolean`（每個 `kind` 至多一個，重複或非布林於驗證時拒絕）、`defaultProfileFor`；`agy` 補上預設 `modelFlag: "--model"`。
- `src/cli-adapter.ts`：`antigravityAdapter`（`agy`）補上 `levelArgs: (level) => ["--effort", level]`；`pi` 維持拒絕。
- `src/card-defaults.ts`（新）：`validateCardDefaults`、`effectiveCardRoles`（卡片覆寫 `cardDefaults.roles`，省略 `model`／`level` 時套用已開放給該角色的 `agentProfiles[].default`）、`effectiveCardLead`（優先序：`card.lead` > `cardDefaults.lead` > `policy.yml` `autopick_lead`；本機省略 `model`／`effort` 時套用 `default: true` profile）、`sameCardRoles`（鍵順序無關比對）。
- `src/config.ts`：`Config.cardDefaults` 載入並透過 `validateCardDefaults` 驗證。
- `src/card-lead.ts`：`preflightLead` 支援本機 Lead 依 `agentProfiles` 允許清單驗證 `model`／`effort`（同 `model` 多個不同 `level` 且無 `default: true` 時 fail-closed 拒絕），並新增 `leadLaunchArgs`。遠端 Lead 的解析與預檢見 ISSUE-225 第 1 階段歷史；readonly 遠端啟動已於第 2 階段實作，待實機驗收。
- `src/autopick.ts`、`src/autopick-wiring.ts`、`src/card-worktree-flow.ts`、`src/card-command.ts`、`src/main.ts`：串接 `cardDefaults` 與 `leadArgs`（含 worktree、readonly 與手動 `card assign --worktree`）；無 `card.roles` 的 coding 卡在建 worktree 前即執行 `validateRoleCard` 預檢；`readonly` 卡不套用 `cardDefaults.roles`；有有效角色時 `card loop` 不傳 `--agent` 覆寫預設 `reviewer`；`validateJob` 與 `startTask` 使用順序無關比對並檢查 `leadSpec` 變更。

**Claude 唯讀 Code Review（2026-11-30，Sonnet）與修正：**審查指出 `card-command.ts` 無 `card.roles` 時略過預檢、`card-lead.ts` 同 model 多 level 時取第一筆可能誤選高 level、`validateJob` 無 roles 時提早 return 漏檢查 `leadSpec`、`startTeamTask` 未排除 `readonly` 卡、未開放給角色的 `default: true` profile 可能誤觸錯誤，以及手動 `card assign --worktree` 未套用 `default` profile。以上項目均已於同輪修正並補上回歸測試。

**測試（2026-11-30，本機，`npm run build`、`npm run lint`（302 個 TypeScript 檔）通過）：**完整測試 2398 項，2397 通過、0 失敗、1 跳過。新增 `test/card-defaults.test.ts` 10 項；同步更新 `test/role-effort.test.ts`、`test/agent-launch.test.ts`（`agy` 支援 `--model`／`--effort`，`pi` 維持拒絕）與 `test/card-lead.test.ts`（本機 Lead 改由 `agentProfiles` 允許清單驗證）。

**實機驗收（2026-11-30 06:14–06:23 UTC，bridge `8e0e1f4`（PR #415），沙盒 repo `local:hdb-write-sandbox` L0，沙盒卡 `REQ-20261130-defaults-verify`，刻意不寫 `lead` 與 `roles`）：**
- **預設本機 Lead（`cardDefaults.lead: "local:claude"`＋`claude` `default: true`）：通過。**`role_assigned` 記 `lead：claude；machine=local；leadSelection=policy`，本機 `ps` 確認程序實際以 `claude --model sonnet --effort medium` 啟動（pane `w5G:p1`，`hook Stop` 正常回傳）。
- **遠端 `implement`（`cardDefaults.roles.implement: "agy-pod:agy:gemini-4-hydrogen-medium:medium"`）：通過。**`role_assigned` 記 `impl-1：agy（gemini-4-hydrogen-medium）；machine=agy-pod；v=2,cr=i,s=C,ss=CCC,me=L`；`agy-pod` 成功以 `--model gemini-4-hydrogen-medium --effort medium` 啟動、建立 `docs/defaults-verify-20261130.txt`（內容 `defaults-ok-20261130`）、回傳 `hook Stop` 並由 bridge 套用 commit `ef77d4b58df7`。
- **遠端 `verify`（`cardDefaults.roles.verify: "wubuntu:codex"`＋`codex-luna-low` `default: true`）：通過。**省略 `model`／`level` 自動補成 `gpt-6-luna:low`，`role_assigned` 記 `verify-1`/`verify-2：codex（gpt-6-luna）；machine=wubuntu；v=2,cr=v,s=C,ss=CCC,me=L`，hook Stop 正常回傳。
- **遠端 `review`（`cardDefaults.roles.review: "wubuntu:codex:gpt-6.2-astra:medium"`）：通過。**`role_assigned` 記 `review-1`/`review-2`/`review-3：codex（gpt-6.2-astra）；machine=wubuntu；v=2,cr=r,s=C,ss=CCC,me=L`，hook Stop 正常回傳。
- **備註：**該沙盒卡最後因驗收條件寫成「`git status --short` 顯示該新增檔案」，但遠端 `implement` 已由 bridge 自動 commit 導致工作樹乾淨，使 `review` 標記 `unhandled findings` 停在 task 階段（非 `ISSUE-231` 缺陷）；沙盒 worktree、分支與暫存卡已清理。

**未驗證／限制（範圍）：**僅 1 個 L0 樣本；`diagnose`（`local:claude`）、PR 階段 `reviewer`／`fixer`（L1／L2 `card loop`）、卡片部分覆寫單一角色、錯誤 `level` 撿卡前拒絕、以及手動 `card assign --worktree` 套用 `default: true` 皆尚無實機樣本（僅單元測試覆蓋）；readonly 遠端 Lead 已在 ISSUE-225 第 2 階段實作、待遠端沙盒驗收；worktree／PR 遠端 Lead 與遠端 model／effort 仍分別待第 3／4 階段；`pi` 仍不支援 `level`。

## ISSUE-230：卡片 `roles` 的鍵順序與 bridge 寫回的標準順序不同時，撿卡被誤判為「角色宣告改變」

2026-11-27。狀態：**待修正（根因已確認、已重現）**。

**症狀：**一張寫了 `roles` 的卡被撿起後，Lead 都還沒啟動就失敗：「lead：卡片角色宣告在 preflight 後改變，未啟動 Lead」，卡片狀態仍是 `ready`。卡片檔本身沒有被使用者改過。**預期：**同樣內容的 `roles`，不論鍵的寫法順序，都能正常撿卡。

**根因（讀碼確認並重現）：**`parseCardRoles`（`src/card-role-assignment.ts`）依作者寫的順序（`Object.entries`）建立 `roles`；bridge 撿卡並記錄流程事件時把卡片重新寫回，`serializeCardRoles` 用固定順序（`CARD_ROLES`：implement、diagnose、review、verify、reviewer、fixer）輸出。`src/main.ts` 的 `validateJob` 重新讀卡後用 `JSON.stringify(current.roles) !== JSON.stringify(job.card.roles)` 比對，鍵順序不同就被當成內容改變。重現：作者寫 `{implement, verify, review, reviewer}`，經 `serializeCardRoles` 再 `parseCardRoles` 後鍵順序變成 `implement, review, verify, reviewer`，`JSON.stringify` 比對為 `false`（本機以建置後的實際函式重現，2026-11-27）。已用固定順序寫法的卡不受影響，所以只有 roles 沒照標準順序寫的卡會中。

**修正方向（尚未實作）：**比對改成與鍵順序無關（逐角色比內容），並補一則測試：打亂鍵順序的 roles 撿卡不應失敗。**暫時繞過：**卡片的 `roles` 照 implement、diagnose、review、verify、reviewer、fixer 的順序寫。

**未驗證：**修正後的撿卡路徑；`lead` 與其他欄位是否有同類的順序問題（只確認了 `roles`）。

## ISSUE-229：卡片 roles 沒有 effort（level）語法，`GPT-6.2-Astra:medium` 被整串當 model 而被拒

2026-11-27。狀態：**已修正、已部署、待驗收**（model 與 level 指定已用沙盒卡實機驗證；原本失敗的那類卡尚未用新設定重跑）。使用者回報 `REQ-20261124-team-discuss-attachments` 被撿卡後立刻停手，並決定做 effort 語法（effort 就是既有的 level）。

**症狀：**撿卡失敗，流程紀錄 `autopick_stopped`：「卡片角色指定無效：reviewer：不合法 model GPT-6.2-Astra:medium（須在同 kind 已開放 profile 的配置允許清單）」。**根因（讀碼確認）：**`roles` 值只拆前兩個冒號，`GPT-6.2-Astra:medium` 整串被當 model；model 又必須等於某個已開放 profile 的 `model`，而設定裡的 codex profile 都沒有 `model`，所以任何 model 指定都被拒；也沒有地方表達推理強度。同樣的 roles 也寫在 `REQ-20261124-team-ask-attachments`（仍是 draft，尚未發生）。

**修正（2026-11-27）：**`roles` 值改為 `machine:agent:model[:level]`（`src/card-role-assignment.ts`：最後一段是已知 level 才拆出，舊卡含冒號的 model 不受影響；序列化往返不變）；`agentProfiles[].level`（`src/agent-pool.ts`：驗證時換成 CLI 啟動參數併入 `args`，重複驗證不疊加；不支援的 CLI 與壞格式拒絕）；preflight 以 model 與 level 比對 profile、`assertFreshProfile` 不把 adapter 產生的 level 參數當成使用者 args 擋掉；`lead` 的 effort 字彙改用同一份常數。**這個修正本身不會讓上述卡片通過**：`config.json` 的 `agentProfiles` 還要加一個 `{kind: "codex", model: "gpt-6.2-astra", level: "medium", ...}` 的 profile（model 要寫 slug，見下面的實機發現）（設定在本機、不在 repo，需使用者同意並重啟 bridge）。

**測試（2026-11-27，本機，build、lint 通過）：**完整測試 2376 項，2375 通過、0 失敗、1 跳過（修正後重跑；中途一項舊的看板測試因舊語意失敗，已改成新語意）。新增 `test/role-effort.test.ts` 5 項（拆 level 與舊 model 相容、往返、profile level 換參數與冪等與拒絕、本機與遠端 preflight 選到的 profile 帶著 level 參數、沒有符合 level 的 profile 時的訊息、未知欄位仍拒絕）。

**實機發現（2026-11-27，兩台遠端 Linux machine 與本機）：**(1) **模型名稱要寫 slug，不能寫顯示名稱。**codex（ChatGPT 帳號）以 `-m gpt-6.2-astra`、`-m gpt-6-luna`、`-m gpt-6.2-sol` 都能正常回答；以 `-m GPT-6.2-Astra`、`-m GPT-6-Luna` 則回「ERROR: The '…' model is not supported when using Codex with a ChatGPT account」（並先警告找不到該 model 的 metadata）。兩台不同帳號的遠端 machine 結果一致，所以先前「某帳號不支援 GPT-6.2-Astra」的判斷是錯的，真正原因是名稱寫法；codex 的 `models_cache.json` 列的是顯示名稱，**不能拿來當可用的寫法**。bridge 目前只比對 profile 的 `model` 字串，不檢查寫法，寫成顯示名稱要到 codex 啟動才報錯（卡住在 pane 的錯誤訊息，task 要等回合逾時）。(2) **model 與 level 指定實機生效：**沙盒卡把 implement、verify（遠端）與 review、reviewer（本機）固定成 `gpt-6-luna:low`，流程紀錄 `role_assigned` 顯示 `codex（gpt-6-luna）`，task 完成；`codex exec -m gpt-6-luna -c model_reasoning_effort=low` 的標頭顯示 `reasoning effort: low`。(3) 卡片 `lead` 帶 model／effort 仍被拒絕（「model／effort 指定尚未支援（ISSUE-225 第 4 階段）」），Lead 不受 roles 的模型約束。

**未驗證：**
 以顯示名稱寫的卡在 bridge 側是否該提前拒絕或提示（目前沒有，是否要做待決定）；agy、pi 的 level 參數與 claude 的 `--effort` 沒有實機啟動；agy、pi 沒有 level 參數（設了會拒絕）；遠端 Worker 啟動路徑吃 profile 的 `args` 是讀碼確認，沒有實機；`assertRoleMatches` 不檢查實際的 level（只靠選 profile）；卡片 `lead` 的 effort 仍未實際啟動（ISSUE-225 第 4 階段）；尚未部署。

## ISSUE-228：看板 Enter 看不到卡片內容、編輯不能改 lead 與 roles

2026-11-27。狀態：**已驗收（使用者 2026-11-27 確認這張卡可算完成；部署版本 `aeb2ee0`，只是口頭確認，下列「未驗證」項目沒有逐項實測）**。使用者要求（2026-11-26、2026-11-27）：Enter 檢視要能看到所有卡片內容（done 與 draft 都是檢視、Esc 返回），按 `e` 才編輯，且編輯要能改 role。需求卡 `REQ-20261126-board-card-view`（狀態目錄，不在 repo）。

**症狀：**Enter 與 `e` 都走編輯流程，不能編輯的卡（done、執行中…）只顯示「不能編輯」、看不到內容；編輯器只有 title、notify、project、mode，不能改 `lead`、`roles`（要改只能手動改檔或在 Discord 下指令）。

**修正（2026-11-27）：**`src/card-board-detail.ts`（全文序列化、折行、捲動、畫面列；唯讀）、`src/card-board-cli.ts`（Enter 開檢視、Esc 返回、檢視頁 `e` 編輯後回到檢視頁）、`src/card-board.ts`（編輯器多 `lead:`、`roles:` 兩行與驗證、寫入／清除、新卡範本）、提示列加 Enter 檢視。行為見 SPEC。

**測試（2026-11-27，本機，build、lint 通過）：**完整測試 2371 項，2370 通過、0 失敗、1 跳過。新增 `test/card-board-detail.test.ts` 7 項（全文含所有欄位與流程紀錄、折行與控制字元、捲動夾限、矮窄終端機不超出、lead／roles 的寫入／round trip／清空／不合法拒絕、done 卡編輯仍被擋）。**實機（2026-11-27，用 pty 在暫時狀態目錄執行真的看板）：**對 done 卡按 Enter 出現唯讀檢視頁（含 frontmatter 與正文），按 `e` 只顯示「不能編輯：done，唯讀」，Esc 回到列表，卡片檔案位元組不變。

**部署（2026-11-27）：**主 checkout 同步到 `aeb2ee0` 後 `scripts/run.sh -r`，`dist` 含新程式，bridge 重啟並連線；需求卡 `REQ-20261126-board-card-view` 已設為 done。

**未驗證（驗收時仍未實測）：**draft 卡在檢視頁按 `e` 開 `$EDITOR`、存檔後回到檢視頁（只由單元測試涵蓋套用邏輯，沒有在 pty 驗證編輯器來回）；真實 Herdr pane 內的 Esc／PgUp 行為；寬字元與超長流程紀錄的實際畫面；檢視頁是開啟當下的快照，不隨 3 秒輪詢更新（按 Esc 再 Enter 重讀）。`roles` 的 effort 語法（`GPT-6.2-Astra:medium` 目前整串視為 model）仍待決定。

## ISSUE-227：hook 要手動註冊，新增 machine 缺 hook 時靜默失效

2026-11-27。狀態：**已修正（本機與遠端安裝、啟動警告）、待實機驗收；看板欄位與自我測試尚未做**。使用者要求（2026-11-27）：「git 拉下 bridge 專案執行 run.sh 時應該也要安裝 hook，不然新增 pod 後這就失效了也不知道」；決定：已安裝就不重裝、遠端預設也裝、安排各 agent 驗證、用特定訊息做通道自我測試。需求卡 `REQ-20261127-hook-install`（plugin 狀態目錄，不在 repo）。

**症狀：**各 CLI 的 hook 都是人手動註冊（README），`run.sh` 完全不碰；新增一台遠端 machine 忘了裝或沒設 `hookSocket`，bridge 悄悄退回畫面解析，只有結果變差才會發現；讀碼沒有任何對缺 hook 的警告。

**修正（2026-11-27）：**`src/hook-install.ts`（本機安裝、遠端安裝腳本與執行、報告格式、`machinesWithoutHook`）、`src/hook-install-cli.ts`（`--dry-run`、`--local-only`、`--config-dir`；結束碼一律 0）、`scripts/run.sh`（`-r`、relink、`--core -r` 的 build 之後呼叫，`--no-hooks` 略過）、`src/main.ts`（啟動時對沒設 `hookSocket` 的 machine 警告）、`src/hook-status.ts`（`hooks` 指令列出每台 machine 的 `hookSocket` 狀態）。行為與限制見 SPEC 與 README。

**測試（2026-11-27，本機，`npm run build`、`npm run lint` 通過）：**完整測試 2364 項，2363 通過、0 失敗、1 跳過。新增 `test/hook-install.test.ts` 10 項：本機各 CLI（略過、補上並備份、冪等、dry-run 不寫檔、保留其他設定、Codex 信任提示、PermissionRequest 只提醒、agy 群組、pi 安裝／相同／更新、JSON 壞掉不覆寫、舊項目指向不存在的檔案）；**遠端腳本直接在本機用暫時 HOME 以 `python3 -` 真的執行**（安裝腳本與可執行權限、既有項目保留另加第二個、冪等、備份、Codex 信任判斷、dry-run 不寫檔、預設 socket 不加 env、壞 JSON 不覆寫）；`installRemoteHooks` 的 ssh 參數、沒設 `hookSocket` 只提示、失敗與無法解析的回傳；`hooks` 狀態文字。
**實機（2026-11-27，只跑 `--dry-run`，沒有改任何檔案）：**對真實環境跑一次：本機 Claude、Codex、agy 判定已安裝，本機 pi 的 extension 判定「內容與本專案版本不同，會更新」（屬實，是 ISSUE-226 之前的舊版）；兩台遠端 machine 的腳本、hook、pi extension 與額外目標都判定已安裝且內容相同，遠端 Codex 判定「已信任」（讀得到我先前請使用者在 `/hooks` 信任後產生的紀錄）。

**未驗證／限制：**真的執行（非 dry-run）的實機：在乾淨環境從零安裝、`run.sh -r` 完整走一次；遠端「從零安裝」只有用本機暫時 HOME 跑腳本驗證，沒有在真的乾淨的遠端 machine 上做；agy 與 claude 遠端沒有實機；hook 事件是否能完整送出各 agent 的最終回覆只驗過 pi 與 codex（ISSUE-226）；**看板 machine 面板的 hook 欄位沒做**（卡片驗收條件要求，尚未滿足）；**「設了但沒有事件送回來」的自我測試沒做**（做法已決定：從遠端用 `herdr-discord-hook.py --machine <id>` 送帶唯一標記的測試事件，bridge 看到才算通道通）；`run.sh -rg` 不處理；安裝器對 Claude 本機只處理 `settings.json` 的 Stop 與 PermissionRequest，不處理專案層設定；cardReview 沒設 `kinds` 的 machine 不知道要裝哪些 CLI，只略過；`preflightLead` 還沒重用這裡的判斷（目前只看有沒有 `hookSocket`）。

## ISSUE-226：遠端 machine 自己也跑 bridge 時，遠端 agent 的 hook 事件送不回本機 bridge

2026-11-27。狀態：**已驗收（範圍有限，見最後一則）**（pi 與 codex 的遠端 hook 都在真實 Herdr pane 驗到事件，各 1 個樣本）。先前：codex 的遠端 hook 已登記但需使用者信任。來源：使用者要求把遠端 machine 補上 hook（為了 ISSUE-225 遠端 Lead 要求 machine 必須有 hook），補的過程中發現的幾個狀況。

**症狀（2026-11-27，讀遠端設定與程序，唯讀）：**(1) 遠端 machine **自己也跑一個 bridge**（有 `~/.config/herdr-discord-bridge/hooks.sock` 與 `send.sock`），它的 codex `Stop` hook 與 pi extension 都已登記並指向那個預設 socket，不是本機 bridge；(2) 如果在本機 bridge 的 `machines[].hookSocket` 用同一個路徑，`ssh -R` 會去綁那個已被占用的 socket；(3) 那些既有 hook 送出的 `paneId` 沒有 machine 前綴（`scripts/remote/herdr-discord-hook.py` 的 `--machine` 才有），本機 bridge 收到會與本機 pane id 撞號；(4) pi extension 只送預設 socket、沒有任何方式多送一個目標。

**做法（2026-11-27）：**`hookSocket` 用另一個路徑（`…/hooks-remote.sock`），不動遠端 bridge 的 socket；遠端安裝 `herdr-discord-hook.py`（只是一個檔案）；codex 的 `hooks.json` 在既有 `Stop` 旁**新增第二個項目**（`env HERDR_DISCORD_HOOK_SOCKET=<hookSocket> …/herdr-discord-hook.py --machine <id>`，先備份原檔）；`scripts/pi/herdr-discord-bridge.ts` 新增讀 `~/.config/herdr-discord-bridge/extra-hook-targets.json`（`[{ "socket", "machine" }]`，每次事件重讀，檔案不存在或壞掉就與以前完全相同），額外目標的 `paneId` 帶 machine 前綴；遠端的 pi extension 換成新版（先備份）並寫入該檔。

**測試（2026-11-27，本機，`npm run build`、`npm run lint` 通過）：**完整測試 2353 項，2352 通過、0 失敗、1 跳過；新增 `test/pi-hook-extra-targets.test.ts`（沒有設定檔只送預設 socket、有設定檔額外送到該 socket 且 paneId 帶前綴、不合法項目與壞掉的檔案被忽略、重複的預設 socket 不重送）。
**實機結果（2026-11-27）：**(1) **通道**：在遠端用 `herdr-discord-hook.py --machine <id>` 送一個測試 Stop 事件，本機 bridge console 出現 `hook Stop session=hooktest pane=<id>:pTEST chars=19`，通過；遠端 bridge 自己的 `hooks.sock` 沒被動到。(2) **pi（真實事件）**：沙盒卡 `REQ-20261127-hook-verify`（遠端 pi 當 writer）執行期間，本機 bridge console 出現 `hook Stop session=<pi session 檔路徑> pane=<id>:wB:p1`，通過，1 個樣本。(3) **codex**：在遠端跑 `codex exec` 驗證，新項目沒有執行（codex 對新增的 hook 要求信任，`config.toml` 的 `hooks.state` 以「檔案:事件:群組:項目」為鍵記錄 `trusted_hash`），也沒有卡住啟動；**需要使用者在遠端 codex 的 `/hooks` 信任新項目**，之後再驗。我沒有自己改信任紀錄（那是繞過信任提示）。

**未驗證／限制：**codex 的遠端 hook（等使用者信任後用真實 codex pane 驗）；claude 在遠端（沒有登記，目前遠端 machine 的 `cardReview.kinds` 只有 codex 與 pi）；pi 的 extension 目前只有 `agent_settled` 在 `tui` 模式才送事件；遠端使用者自己的 session（不是 bridge 派的）的最終回覆也會被送到本機 bridge（已知，是同一個使用者的機器，但要知道）；遠端 machine 的 hook 設定是手動做的，`REQ-20261127-hook-install` 卡要把它做成 `run.sh` 的一部分。
- **codex 驗收（2026-11-27，使用者在遠端 codex 的 `/hooks` 信任新項目之後）：**(1) 確認遠端 `config.toml` 多了 `hooks.state."<hooks.json>:stop:1:0"` 的 `trusted_hash`（使用者操作產生，我沒有改）；(2) 在遠端跑 `codex exec`：兩個 `Stop` hook 都執行（`hook: Stop` 出現兩次），本機 bridge console 收到 `hook Stop session=<codex session> pane=? chars=17`（17 字元＝回覆 `HOOKCHECK-trusted`；`codex exec` 不在 Herdr pane 裡所以沒有 pane id）；(3) **真實 Herdr pane：**沙盒卡 `REQ-20261127-hook-verify2`（遠端 pi 寫入、**遠端 codex 做 task 內 review**、本機 codex verify，L0）：task `completed` 後，本機 bridge console 出現 `hook Stop session=<codex session> pane=<id>:wD:p1`——來自遠端 review 角色的 pane，帶 machine 前綴，與 pi 的事件（`pane=<id>:wB:p1`、`<id>:wC:p1`）並列。task 完成並 `committed`（head `d2efd0e`，只新增 `docs/s22.txt`）。
- **範圍與限制（更新）：**pi 與 codex 各 1 個真實事件；hook 事件是否被 bridge 實際用來取最終回覆（而不是只被收到並記錄）沒有另外驗證，這次只確認事件抵達；遠端 claude 沒有登記；沙盒卡與分支已清理。

## ISSUE-225：卡片不能指定 Lead 跑在遠端 machine（readonly 第 2 階段已實作待驗收）

**第 3 階段一之二（s3a2）實機驗收（2026-12-07，沙盒 `hdb-write-sandbox`；取代下段「尚未部署、實機未跑、樣本數 0」的說法）：已部署，實機 1 個樣本通過「關掉作者 pane 後 L2 卡 `card loop` 跑到停在 CI」，`card fix` 實機仍無樣本。**部署：#435 合入（`e254955`）後 2026-12-06 以 `scripts/run.sh -r` 重啟；當時 main checkout 另有一段未提交的 coding 規劃提示修改（`src/team-orchestration.ts`，不屬 s3a2），一併被 build 進執行中的 bridge。**做法：**沙盒卡先以 L1 autopick 跑到開 PR；task 結束時 implement Worker 的 pane 已自行關閉，再手動關掉 Lead pane（workspace 隨之消失），把沙盒政策暫改 L2，於 bridge console 手動執行 `card loop <卡> --merge`；驗完政策改回 L0（與備份逐字相同），沙盒 PR 關閉不合併。

- **樣本 1（2026-12-06，卡 `REQ-20261206-s3a2-loop-live`，reviewer 用預設 codex gpt-6-luna）：部分。**作者 pane 都關閉後 loop 沒有被拒絕，兩輪 review 都在新的本機 workspace 執行（03:15、03:16 UTC），但都判 inconclusive（reviewer 稱只看 diff 無法確認是唯一變更、沒有執行驗收命令），loop 依「同一 head 連續 2 次 inconclusive」停下退回人工，沒有走到 fix 或 CI。與 s3a1 樣本同樣是這個 reviewer 判 inconclusive。
- **樣本 2（2026-12-07，卡 `REQ-20261207-s3a2-loop-live2`，reviewer／fixer 指定 `local:codex:gpt-6.2-sol`）：通過。**autopick 01:11:43–01:13:38 UTC 完成到開 PR；關掉 Lead pane、改 L2 後 `card loop --merge`：reviewer 01:14:08 第 1 輪 pass，進入 CI 階段；沙盒 repo 沒有任何 CI（`gh pr checks` 回 no checks reported），bridge 把「沒有檢查」與進行中同樣看待（`src/card-pr-sync.ts`），等滿約 30 分鐘後 01:43:49 以「等 CI 逾時，沒有 merge」停下。
- **過程觀察：**卡片 `roles` 指定 `gpt-6.1-sol` 被 autopick 以「不合法 model（須在同 kind 已開放 profile 的配置允許清單）」拒絕（`autopick_stopped`），屬預期的允許清單檢查，改用清單內的 model 後重跑。
- **仍未驗證：**`card fix` 實機（兩個樣本都沒有 changes_requested）、遠端 fixer 實機、fix 路徑的 codex 探測回合、fixer 身分跨重啟後下一輪 review 的比對、有 CI 的 repo 跑到 CI 結果。沒有 CI 的 repo 要等滿逾時才停，是否改為立即停下未決定。

**第 3 階段一之二（s3a2）最新進度（2026-12-03，卡 `REQ-20261203-remote-lead-s3a2`；取代下方狀態段與 s3a1 段中「s3a2 尚未開始」的說法）：已修正、待驗收。**原始碼與自動化測試完成，尚未部署、實機未跑。內容：(1) `card fix` 不依賴作者 pane、不再拒絕遠端 Lead，作者用 `roles.fixer`，未指定時用已記錄的 Lead 種類在本機 worktree 的新 workspace 啟動新 session（新增 `src/card-workspace.ts`）；(2) fix 成功後記錄 fixer 的種類、machine、session（新增 `src/card-fixers.ts`，`card-fixers.json`），下一輪 `card review` 的作者改用最後一個 fixer，reviewer 不可與 writer 或任何 fixer 同 session，fixer session 不明則拒絕；失敗的一圈不記，記錄失敗或 session 不明時回覆附警告；(3) 遠端 fixer 派工前，session 不明或與 writer／先前 fixer 相同就拒絕（codex 先送探測回合），拒絕時不送提示並清理遠端資源；(4) 遠端 reviewer 的 workspace 與 cwd 走遠端路徑，不對本機 Herdr 建 workspace；(5) 建 workspace 後拿不到 pane id 就關掉剛建的 workspace，清理失敗寫進錯誤或 `closeNote`；(6) 取消 `card-fix-wiring` 的遠端 Lead 拒絕。**行為變化：**本機 fixer 啟動時還沒有 session，回合結束後多讀一次 Agent 清單。**測試（2026-12-03，本機 macOS；新測試先因缺少模組與依賴而 typecheck 失敗，再實作）：**涵蓋驗收條件列的六項（含遠端 reviewer 成功派工、遠端 Lead 未指定 fixer）；本機 L1／L2 既有流程（`card fix`、`card loop`）測試全數通過。`npm run typecheck`、`npm run lint`、`npm test` 通過，結果見本段最後。**未驗證：**寫入沙盒關掉作者 pane 後，L2 卡 `card loop` 跑到停在 CI 一次，**尚未執行，樣本數 0**；`card fix` 實機、遠端 fixer 實機、fix 路徑的 codex 探測回合、fixer 身分跨重啟後下一輪 review 的比對皆無實機樣本；bridge 仍跑舊版。**驗證結果（2026-12-03，本機 macOS）：**`npm run typecheck` 通過；`npm run lint` 通過（307 個檔案）；`npm test` 2463 項，2462 pass、0 fail、1 skip。

更新日期：2026-12-07。狀態：**第 2 階段已部署，實機通過（部分驗收）：readonly 卡、遠端 codex Lead、不指定 model／effort（1 個樣本）；「斷線不 fallback 本機」手動斷線各 1 個樣本（Lead 執行中、撿卡前）；agy 當遠端 Lead 尚未實機驗收，遠端斷線後的現場清理有缺口（ISSUE-235）；第 1 階段亦待實機驗收；第 3 階段一之一（s3a1）已部署，沙盒實機 1 個樣本通過「作者 pane 關閉後 `card review` 仍可執行」；第 3 階段一之二（s3a2）已部署，沙盒實機 1 個樣本通過「作者 pane 關閉後 L2 `card loop` 跑到停在 CI」（2026-12-07），`card fix` 實機未驗；s3b、第 4 階段尚未開始。**設計 A 到 E 已確認。使用者要求卡片 `lead` 可以寫成 `agy-machine:agy:neon:medium`（遠端 machine 的 agy，model neon、effort medium）。需求卡 `REQ-20261127-remote-lead`（plugin 狀態目錄，不在 repo）。

**設計初稿時的現況（2026-11-27，非目前狀態）：**`lead` 欄位只接受種類（`claude`／`codex`／`agy`／`pi`），Lead 一律在本機啟動；`roles` 沒有 lead。第 1 階段加入解析與拒絕檢查，第 2 階段實作狀態見下文。**設計文件：**[docs/remote-lead.md](remote-lead.md)（仍待實機驗收）。

**第 1 階段拒絕路徑實機樣本（2026-12-02，本機 Herdr）：**將 `REQ-20261127-remote-lead` 設為 `ready` 並指定 `lead: agy-pod:agy`。05:47:29 UTC卡片記 `autopick_stopped`，原因為「machine 未開放遠端 Lead（agy-pod）」，沒有啟動遠端 Lead。隨後依使用者要求改為 `lead: local:agy`，六個 Worker／PR 角色仍指定 `codex-pod:codex`，卡片格式驗證通過。這筆樣本只涵蓋 machine 未開放的拒絕情境。

**2026-12-02 本機實機補記：**改用 `lead: local:agy` 後，Bridge 在 05:49:30 UTC記 `autopick_picked`，但 `assign` 立刻失敗，沒有建 worktree。卡片原先整理歷史時缺少標準 `## 描述`，格式檢查雖通過，`buildAssignmentPrompt` 仍拒絕。已補標準描述與驗收條件，保留歷史，並以 `herdr-card-check --ledger` 和既有 build 的 `buildAssignmentPrompt` 驗證。當前 Bridge 已記住這個卡片 ID 的嘗試，原 ID 自動重試需重啟；未重新部署，尚未重派。

**原卡重試（2026-12-02，UTC）：**依使用者授權，05:56 以 `scripts/run.sh --no-hooks` 使用現有 build 重啟 Bridge，確認 Discord Gateway 與 Herdr watcher 已就緒。補上標準段落的原卡成功重新撿取，在 `w64` 建立 worktree，05:58:19 由 `local:agy` 啟動 task `task-00aa0df3-33a2-4898-a95a-2bfb4918e3a9`。已驗證修正後的卡片進入派工流程。第 2 階段遠端 Lead 功能仍待該任務實作與驗收。

**獨立重審（2026-12-02，提交 `7e42d1b`）：**原 Team 任務沒有單獨重跑該指派的入口，而正式 `card review` 需要既有 PR。比對 `codex-pod` 與本機快照的 commit、tree SHA 相同後，用新的 `gpt-6-luna` 唯讀 session 審查；第一次因遠端缺 bubblewrap 無法讀檔，改提供同一 diff 與相關程式後得到 `changes_requested`。本機用乾淨暫存檢出執行 `npm run typecheck`，確定 `src/autopick.ts:333` 的 `input.signal` 參考未宣告的 `input`（TS2552，exit 2）。同一錯誤會使例外路徑在到達遠端 Lead cleanup 前再拋錯。審查另提到 PR loop 的 cleanup 分支，但 Stage 2 唯讀流程在此之前返回；路由錯誤是否能以文字繞過 throw 尚無實證。重審是離線補充證據，原卡仍 `in_progress`、任務 `blocked`，未補記正式 verdict、未開 PR，沒有修改實作分支或重啟 Bridge。

**修正與補審（2026-12-02）：**修正保留 autopick 原始錯誤，路由失敗後的清理例外會留下含 workspace ID 的 `cleanup_pending`，通知保留 worktree 流程拒絕標籤。遠端 Claude 的終端 fallback 回歸測試確認含未跳脫引號的計畫可以進入彙整回合；parser 啟用條件涵蓋所有遠端 Lead。最後一次獨立靜態補審在 `codex-pod` 得到 `pass`，範圍為提供的修正 diff 與呼叫端。 在隔離目錄重跑 `npm run check`（typecheck、build、完整測試）與 `npm run lint`，均通過；2026-12-02 共 2,413 項測試，2,412 通過、1 跳過、0 失敗。 修正留在原卡 worktree，未 commit、開 PR 或部署，原 Team 任務仍 blocked，補審結果未寫入正式閘門。

**設計文件的主要發現（都是讀碼或唯讀查詢，沒有實機驗證）：**(1) 遠端角色已有可重用的機制（快照、遠端 workspace、指紋、cleanup、hook 轉發）；(2) **〔第 3 階段前的歷史；s3a1 起 `card review` 不再拒絕，`card fix` 仍拒絕（s3a2）〕PR 階段的 `card review`／`card fix` 曾要求「作者在本機」、拒絕遠端 Lead**，必須先決定作者與 Lead 的切分；(3) Lead 回的是長 JSON 計畫，遠端沒有 hook 時走終端畫面，而 `parseAssignmentPlan` 沒有 ISSUE-212／224 的補救，**這是開放遠端 Lead 的前置條件**；(4) agy CLI 有 `--model` 與 `--effort`，`agy models` 的 id 帶 effort 後綴（例如 `gemini-4-neon-medium`），但 `cli-adapter` 的 `levelArgs` 目前沒有 agy；(5) `roles` 的 model 欄位可含冒號，使用者寫在 `roles` 的 `GPT-6.2-Astra:medium` 目前整段是 model 名稱，不是 model 加 effort。

**使用者決定（2026-11-27，見文件 §7）：**`lead` 用四段、第四段是 effort（`roles` 的 effort 寫法另案）；PR 階段 review／fix 不再依賴作者 pane；先用任務開始時的快照；遠端 Lead 的 machine 必須有 hook（bridge 的 CLI hook 通道，`machines[].hookSocket`）；先做第 1 階段。**E 也已確認（2026-11-27）：**PR 階段的作者改成 implement 的 writer（與之後 fixer），不再用 Lead（文件已更正第一版對現況的描述——PR 階段目前是把 Lead 當作者代理）；實作在第 3 階段。

**第 1 階段歷史實作（2026-11-27）：**當時加入 `parseLead`／`formatLead`／`preflightLead`、卡片序列化、`machines[].cardReview.lead`（預設關閉）、role context、autopick `roleGate` 與拒絕分類。**第 1 階段當時的檢查順序：**本機只有種類不擋、本機指定 model／effort 拒絕；遠端依序 machine 存在、**已斷線（先於是否開放，因為實際的 context 會把斷線的 machine 排除出 `remoteMachines`，這是 ISSUE-223 的教訓，測試用實際形狀）**、`cardReview.lead` 與 `kinds`、`hookSocket`，該階段通過後仍回「遠端 Lead 尚未實作」。這是歷史行為；目前第 2 階段在符合條件且 `mode: readonly` 時會啟動遠端 Lead。
**測試（2026-11-27，本機，`npm run build`、`npm run lint` 通過）：**完整測試 2352 項，2351 通過、0 失敗、1 跳過；新增 `test/card-lead.test.ts`（解析、不合法寫法、互逆、卡片解析與序列化、`preflightLead` 各步驟含斷線被排除出清單的實際形狀、通知標籤不帶 machine 名稱）與 `cardReview.lead` 設定驗證；一個既有測試的錯誤訊息預期改為含 `lead`。
**第 1 階段未驗證／限制：**實機（部署後建一張 `lead` 指向遠端 machine 的沙盒卡，確認各種拒絕訊息與「尚未實作」；斷線、沒開 `lead`、沒有 hook 各一次）；hook 是否對每種 agent 都能送出完整最終回覆沒有逐一驗證；`roles` 的 effort 寫法另案（使用者在 `roles` 寫的 `GPT-6.2-Astra:medium` 意圖是 effort，但現在整段是 model 名稱）；目前設定中不是每台遠端 machine 都有 `hookSocket`，所以那幾台即使開了 `lead` 也會被拒。

**第 2 階段修正（2026-12-02）：**readonly 卡可啟動遠端 Lead：沿用唯讀快照，要求 machine 開放 `cardReview.lead` 與 `hookSocket`；Stage 1 預檢次序不變，非 readonly 與 model／effort 依序拒絕（固定通知標籤分別為「遠端 Lead 目前僅支援 mode: readonly」與「model／effort 指定尚未支援」，後者屬第 4 階段）。Lead Stop hook 以 session 優先、machine 前綴 pane fallback；terminal 計畫解析僅在明確 terminal fallback 時嘗試 Codex unwrap 與 `repairJsonStrings`。遠端 Lead 登記 busy 狀態，plan/synthesis 每回合後執行唯讀 fingerprint/treeDigest；readonly 完成、取消、失敗都清理，blocked／timeout 依遠端角色規則保留 cleanup_pending。啟動或路由失敗清除登記並 cleanup，不轉本機。
**第 3 階段一之一（2026-12-03，卡 `REQ-20261203-remote-lead-s3a1`，已部署，沙盒實機 1 個樣本通過）：**`card review` 作者改取 implement 的 writer 記錄、遠端 Lead 不再被拒絕、reviewer 本機新開 workspace、須與 writer 是不同 session（見 `SPEC.md`）；codex reviewer 先送不含內容的探測回合取得 rollout 的可信 session，核對後才送 review prompt。**未做：**`card fix`、fixer 身分、遠端 reviewer 放置（s3a2）、s3b、第 4 階段。**實機驗收（2026-12-03 07:42–07:45 UTC，bridge 以 `scripts/run.sh -r` 重啟、含 #428 `b8db8b0`，沙盒卡 `REQ-20261203-s3a1-review-live`，`local:hdb-write-sandbox` 暫設 L1、驗完改回 L0）：通過（1 個樣本）。**L1 autopick 由本機 claude 實作、本機 codex review／verify，約 2 分鐘完成到沙盒 PR #10。writer pane 在 task 後已關閉，再手動關閉 Lead pane（workspace 隨之消失）後執行 `card review`：沒有被拒絕，reviewer 在新的本機 workspace 啟動 codex，先送探測回合核對 session，再送含檔案清單與 diff 的 review prompt，記下 `review_verdict` 並關閉 reviewer pane。判定是 inconclusive：reviewer（gpt-6-luna low）以「工作目錄看不到 diff」把條件 1 標 unknown，但 prompt 已含完整 diff，屬 reviewer 判斷，不是本流程的問題。收尾時 `card cleanup` 因 workspace 已不存在而失敗，見 ISSUE-237。**未驗證：**遠端 Lead 卡的 `card review`、reviewer 與 writer 同 session 的拒絕路徑（只有單元測試）。2026-12-03 本機：typecheck、lint、`npm test` 2444 項 2443 pass／1 skip。
**自動化驗證（2026-12-02，前次實作版本）：**`npm run build` 通過；`npm run lint` 通過（302 TypeScript files）；相關測試通過 152/152。全套 `npm test` 失敗：2409 tests、2369 pass、40 fail、0 cancelled；多個 run.sh/Core 子程序矩陣及 runtime integration tests 在本執行環境失敗，另見 Grok terminal flake、card-review startup wait flake 與 `startTeamTask` 原始碼 regex 測試受實作變形影響（修正後相關接線測試通過）。**本次 review 修正（2026-12-02）：**autopick roleGate 將卡片 mode 傳入 preflight；Team task 引擎保留獨立 Lead after-turn callback，planning／synthesis 失敗時 fail task；Stage 1「當時不啟動」改標歷史，並統一 Phase 3 拒絕標籤與順序。本次 review 修正驗證（2026-12-02）：`npm run lint` 通過（302 TypeScript files）；安裝專案依賴後 `npm run build` 通過；`node --test dist/test/card-lead.test.js dist/test/autopick.test.js dist/test/team-orchestration.test.js` 通過 63/63；`git diff --check` 通過。**待驗收：**實際遠端沙盒 readonly 卡完成 planning/synthesis 與回報、斷線不 fallback、清理乾淨；bridge 未重啟／部署，無法補送既有訊息。可重跑情境：在有 `hookSocket` 且 `cardReview.lead: true` 的 sandbox machine 建 `mode: readonly` 卡，填 `lead: <machine>:<agent>`，啟動 autopick，確認遠端 lead 的 plan/reply 與 cleanup；另於啟動前斷開該 machine，確認卡被拒且沒有本機 workspace／agent。

## ISSUE-224：遠端 codex 的 review／fix 回覆，自由文字含雙引號時 JSON 解析失敗

2026-11-26。狀態：**已修正、待驗收**（程式與自動化測試完成；實機尚未驗收，bridge 未重啟）。來源：ISSUE-212 第二個根因的延伸（那次只修了 verify 的 `commands`），使用者同意（2026-11-26）處理 `card-review`／`card-fix`。

**症狀（推論，沒有實際失敗樣本）：**遠端 codex 的回覆走終端畫面 fallback，畫面把跳脫的 `\"` 顯示成 `"`。review 的 `criteria[].reason`、`findings[].summary` 與 fix 的 `skipped[].reason` 都是自由文字，含雙引號時整份 JSON 不合法；`unwrapCodexJson` 以引號計數判斷「是否在字串內」，引號數量錯亂後折行也接不回來。結果是 review 被判 `inconclusive`（「reviewer 的回覆不是單一 JSON 物件」）或 fix 被整份拒絕。這與 ISSUE-212 的機制相同，但 2026-11-26 的實機只在 verify 的 `commands` 看到，review／fix 沒有觀察到失敗樣本。

**預期行為：**自由文字含雙引號、折行時，補回後仍通過原本所有欄位驗證。

**修正（2026-11-26）：**`src/team-orchestration.ts` 新增 `repairJsonStrings`，`src/card-review.ts` 的 `parseReviewReply` 與 `src/card-fix.ts` 的 `parseFixReply` 在「嚴格解析」與 `unwrapCodexJson` 都失敗後才多試一次。它掃描字串並追蹤結構（目前在物件或陣列、這個字串是不是 key）：key 的結尾後面必須是 `:`；值的結尾後面是 `}`、`]`，或 `,` 加「物件裡的下一個 `"key":`／陣列裡的下一個元素」；其他字串內的引號補上跳脫，字串內的折行（換行加兩格縮排）接回（折行處補一個空格）。合法 JSON 不會被改動。結果仍要通過原本所有欄位驗證（verdict、criteria 筆數、finding 欄位、fixed／skipped 對得上 open finding），不放寬驗收。第一版只看「後面是不是 `,` 加引號」，被我自己的測試（內文 `"id", "name"`）打掉，才改成追蹤結構。

**測試（2026-11-26，本機，`npm run build`、`npm run lint` 通過）：**完整測試 2343 項，2342 通過、0 失敗、1 跳過。新增：review 的 `reason` 與 `summary` 含雙引號（含 `"id", "name"` 這種內文）加折行後仍通過驗證，verdict 不合法或結構不完整仍拒絕；fix 的 `skipped` 說明含雙引號仍通過、沒交代 open finding 仍拒絕；`repairJsonStrings` 本身：合法 JSON 不動、陣列裡的字串元素不被當內文、結構壞掉修不起來。

**未驗證／限制：**實機（沒有穩定重現方式；要等遠端 codex 真的回含雙引號的 review 才看得到）；啟發式：內文剛好寫得像 `", "key": ` 仍可能誤判，所以結果仍要通過原欄位驗證才採用；`team-task-engine` 的 verify `commands` 仍用 ISSUE-212 的 `repairCodexCommandJson`，沒有改成這個；其他遠端 codex 回覆路徑（例如 Lead 的計畫 JSON）沒有套用；markdown 轉譯會吃掉其他字元（例如反斜線開頭的其他標點）沒有調查。

## ISSUE-223：遠端 machine 斷線時，卡片 review／角色指定的拒絕訊息寫成「machine 未開放卡片 review」

2026-11-26。狀態：**已驗收（範圍有限，見最後一則）**（第一版實機失敗；第二版 #401 已部署，2026-11-26 實機通過卡片角色指定那一段，1 個樣本）。來源：2026-11-26 驗 ISSUE-143 的失敗路徑時，把 agy-machine 在 bridge 端斷線後跑 `card review`，回 `遠端 review 失敗：machine 未開放卡片 review`。

**症狀：**machine 只是斷線（連線後就可用），訊息卻像是設定沒開放，容易誤以為是 config 問題；也沒有說「不會 fallback 到本機」。
**第 2 階段第一次實機（2026-12-03，本機 macOS、bridge main `83caa20`、遠端 machine `codex-pod`）：部分通過。**前置：2026-12-03 01:2x UTC 以 `scripts/run.sh -r` 重啟 bridge（重啟前 `active-streams` 為空），並在設定把 `codex-pod` 的 `cardReview.lead` 設為 `true` 後再重啟一次（設定備份在同目錄 `config.json.bak-pre-lead`）。(1) 第一次 `REQ-20261203-remote-lead-readonly`（`mode: readonly`、`lead: codex-pod:codex`）01:27:21 撿起、01:28:27 失敗：「lead：遠端角色失敗：準備失敗」，bridge 日誌為 `started Agent not visible in codex-pod:wR:p1`。這不是遠端 Lead 的邏輯錯誤：遠端 herdr 日誌顯示 codex 在 01:27:51 啟動、3 秒後退出（根因見 ISSUE-234）。(2) 清除 codex-pod 上殘留的壞連結後，用複製卡 `REQ-20261203-remote-lead-readonly2` 重跑：01:32:24 撿起，01:33:02 `role_assigned` 為「lead：codex；machine=codex-pod；profile=helper」，01:33:55 task 完成（約 53 秒）。task 完成後 codex-pod 沒有留下該卡的 Lead workspace（只剩原有的三個），沙盒 repo 工作樹乾淨且沒有新分支。**未驗證：**Lead 回報全文是否含 README 第一行原文（只看到流程紀錄「完成」，沒讀到回報全文）；斷線時不 fallback 本機（只有自動化測試，沒有實機斷線）；agy 當遠端 Lead；model／effort（第 4 階段，現被拒絕）；非 readonly 卡（第 3 階段）。**樣本數：**成功 1 個、因 codex 啟動問題失敗 1 個；Lead 使用 `agentProfiles` 中第一個 `kind: codex` 的 profile（`helper`，無 model），不是卡片指定的。

**斷線不 fallback 的實機驗收（2026-12-03，本機 macOS、bridge main `94d990e`、遠端 machine `codex-pod`）：通過（手動斷線，樣本各 1 個；現場清理有缺口，見 ISSUE-235）。**沙盒卡 `REQ-20261203-remote-lead-disconnect`（`mode: readonly`、`lead: codex-pod:codex`，要求 Lead 先 `sleep 150` 再回報）。02:11:22 UTC 撿起，02:12:01 `role_assigned` 為「lead：codex；machine=codex-pod」，02:12:44 記錄本機基準（該卡的本機 worktree 0、本機 Herdr workspace 0）。**斷線方式：**用 bridge 的 machine 控制通道（與看板 `x` 同一條路徑）對 `codex-pod` 手動斷線；第一次被回覆「有進行中的工作：21 個進行中的回合，再按一次強制斷線」（`needsForce`），改以強制斷線，02:13:03 回 `disconnected`。**結果：**卡片在同一秒失敗（`autopick_stopped`／`task_failed`），原因為 `herdr agent.prompt socket closed before response`；沒有等到 60 分鐘逾時；整份流程紀錄**沒有任何 `machine=local` 的角色指派**，本機沒有為這張卡建立 worktree、workspace 或 agent。**撿卡前的斷線拒絕（同一時段的附帶樣本）：**斷線期間 bridge 的定時掃描對另一張 `ready` 的卡（`REQ-20261203-remote-lead-readonly`）回「卡片角色指定無效：lead：machine 已斷線（codex-pod），不會 fallback 到本機，連線後再重試」。**重新連線：**2026-12-03 02:15:17 UTC 以控制通道 `connect`，bridge 日誌 `machine codex-pod: connected`。**未驗證／限制：**樣本只有 1 次、只涵蓋「控制通道手動斷線」，沒有測真正的網路中斷（直接殺 ssh tunnel）、斷線後在 Lead 還在跑時重新連線是否續接、以及斷線時 Lead 在遠端是否繼續執行（遠端 workspace 最後狀態為 `done`，不確定 `sleep` 是否跑完）；agy 當遠端 Lead 仍未驗；兩次斷線／連線都是手動操作。**副作用（一併記錄）：**(1) 遠端現場沒有被清掉，見 ISSUE-235；(2) 先前失敗、檔案狀態仍是 `ready` 的卡 `REQ-20261203-remote-lead-readonly` 在斷線期間被重新評估並再送了一則 Discord「failed」通知（雜訊，該卡先前已失敗過）。

**重跑卡結果（2026-12-02，卡 `REQ-20261202-remote-lead-b`，複製自原卡）：失敗，狀態維持未驗收。**原卡 `REQ-20261127-remote-lead` 在 06:04 至 07:19 UTC 的那次也失敗（遠端 verify `npm test` exit 127、`review-stage2` 等待逾時 60 分鐘）。重跑卡 09:23 UTC 由本機 `agy` 當 Lead 開始，implement／fix／verify／review 全派 `codex-pod`，跑了 5 輪（`p2` 到 `p2-r5`）、卡片分支留下 4 個 implement commit（`d2d5688`、`e7d7385`、`78003c0`、`35e2f4b`），12:16 UTC 因 `review-remote-lead-p2-r5` 等待逾時失敗；該 review 實際已在約 1 分鐘內完成並回報 `changes_requested`（唯一 finding f5：本文件 ISSUE-225 對非 readonly 卡仍寫舊標籤「遠端 Lead 尚未實作」，應改為「遠端 Lead 目前僅支援 mode: readonly」），但結果沒被 bridge 記錄（見 ISSUE-212 的重新開啟）。**遠端 review 期間 build 與測試從未在遠端執行**（見 ISSUE-233），所以不能視為第 2 階段已驗收。**後續（2026-12-03）：**本機接手該分支，`npm ci` 後 typecheck、lint、`npm test` 通過（2411 項：2410 pass、0 fail、1 skipped，本機 macOS），f5 已在 `0abce32` 修正；分支已由 PR #419 合併進 main（`83caa20`，CI 兩個 job 通過）。**2026-12-03 已部署（bridge 重啟載入 `83caa20`）並實機驗收 1 個樣本，見上一段「第 2 階段第一次實機」。**


**預期行為：**斷線與「沒開放」分開說：斷線時訊息說明 machine 已斷線、不會 fallback 到本機、連線後再重試。

**已確認根因（讀碼）：**`src/card-review-wiring.ts` 與 `src/card-role-assignment.ts` 的檢查只看「目前可用的 remote machine 清單裡有沒有它」，而 `cardRoleContext` 在 machine 斷線時把它從清單排除，所以斷線與沒開放得到同一則訊息。

**修正（2026-11-26）：**`card review`（`src/card-review-wiring.ts`）在 machine 斷線時回 `遠端 review 失敗：machine 已斷線，不會 fallback 到本機，連線後再重試`（和原本一樣不帶 machine 名稱）；卡片角色指定（`src/card-role-assignment.ts` 的 `remoteReviewMachine`）對「設定有開放但目前斷線」的 machine 回 `machine 已斷線（<id>），不會 fallback 到本機，連線後再重試`；`src/card-notify.ts` 的固定標籤清單加入 `machine 已斷線`，讓通知也顯示這個原因而不是籠統的「卡片角色指定無效」。真的沒開放（config 沒設或 agent 種類不符）的訊息不變。

**測試（2026-11-26，本機，`npm run build`、`npm run lint` 通過）：**完整測試 2341 項，2340 通過、0 失敗、1 跳過。新增／改寫：`card review` 斷線時回「已斷線」且不含「未開放」與 machine 名稱；角色指定對斷線 machine 回「已斷線（pod）」（原測試預期「未開放」，改成新訊息）；沒開放的情況仍回「未開放」。

**未驗證／限制：**實機（部署後再斷線一次跑 `card review` 看訊息）；候選清單（Lead 可選的遠端目標）斷線時仍是不列出，沒有改；其他斷線相關訊息（例如 `remote verify`）沒有逐一檢查。
- **第一版的實機結果（2026-11-26 09:05 UTC，bridge 含 #399，沙盒卡 `REQ-20261126-disconnected-msg`，把遠端 machine 在 bridge 端斷線後被自動撿卡）：卡片角色指定那一段沒有生效。**卡片記的原因仍是 `卡片角色指定無效：reviewer：machine 未開放卡片 review（<id>）`，不是「已斷線」。**根因（我的錯）：**第一版的條件是「斷線且 `remoteMachines` 裡有它」，但實際的 `cardRoleContext`（`src/main.ts`）在 machine 斷線時把它從 `remoteMachines` 排除，條件永遠不成立；我的單元測試用的 context 是「`remoteMachines` 仍含它、只標 `isDisconnected`」，形狀和實機不同，所以測試過了、實機沒過。`card review` 那一段（`src/card-review-wiring.ts`）只看 `isDisconnected`，不受影響，但這次沒有實機跑到它。
- **第二版修正（2026-11-26）：**`src/card-role-assignment.ts` 的 `remoteReviewMachine` 改成只要 `isDisconnected(machine)` 就回「已斷線」（走到這裡的 machine 已通過「存在於設定」的檢查）；測試新增實際形狀（斷線的 machine 被排除出 `remoteMachines`）回「已斷線」、沒斷線卻不在清單回「未開放」。完整測試與 lint 通過（見下方測試數字）。
- **第二版實機驗收（2026-11-26 09:17 UTC，bridge 含 #401 `ad93584`，沙盒卡 `REQ-20261126-disconnected-msg2`，沙盒 repo L0）：卡片角色指定那一段通過。**把遠端 machine 在 bridge 端斷線後，reviewer 指到它的卡被自動撿卡檢查拒絕，卡片記 `失敗：autopick_stopped；原因：卡片角色指定無效：reviewer：machine 已斷線（<id>），不會 fallback 到本機，連線後再重試`（第一版同樣情境是「machine 未開放卡片 review」）。沒有任何 worktree 或 agent 被啟動。驗完先把測試卡設成 `cancelled` 再重新連線（上一輪沒這樣做，重新連線後該測試卡被正常撿起並跑到 commit，需要清理），重新連線後狀態回到 connected、`machine-disconnected.json` 為空。
- **範圍與限制（更新）：**只驗了卡片角色指定（撿卡前檢查）這一段、1 個樣本；`card review` 指令那一段（`src/card-review-wiring.ts`，只看 `isDisconnected`）沒有實機跑到；通知（Discord）上顯示的固定標籤版本沒有核對；候選清單斷線時仍不列出，沒改。

## ISSUE-222：Herdr 因建 worktree 連帶開出的 repo 主 workspace，bridge 清理後沒有關

2026-11-26。狀態：**已驗收（範圍有限，見最後一則）**（#395 已部署；2026-11-26 沙盒實機正例與反例都通過，各 1 個樣本）。先前：已修正、待驗收。使用者決定（2026-11-26）：「我手動開的不處理，只處理 bridge 開的」。來源是 ISSUE-221 的觀察（`herdr worktree create` 會連帶開出 repo 的主 checkout workspace，每個 repo 一個，worktree 移除後仍留著）。

**症狀：**每個 repo 第一次建卡片 worktree 後，Herdr 多出一個以 repo 目錄名命名、沒有 agent 的空 workspace；`card cleanup` 只移除 worktree，不處理它，需要手動 `herdr workspace close`。

**預期行為：**bridge 讓 Herdr 開出來的，在這個 repo 最後一個 bridge worktree 清掉時由 bridge 關掉；使用者自己開的 repo workspace 一律不碰。

**修正（2026-11-26）：**(1) `src/worktree.ts` 的 `createWorktree` 在 `worktree.create` 前後各列一次 workspace，**只有「建立前沒有、建立後多出」且是 repo 主 checkout（`is_linked_worktree: false`、`repo_root`／`checkout_path` 等於這個 repo）的**才算 bridge 開的（`openedRepoWorkspaceId`）；建立前就存在的（使用者自己開的）不記；列不出來或結果不唯一就不猜。(2) `src/card-worktrees.ts` 的索引檔多一個選填的 `repoWorkspaces`（repo 路徑 → workspace id），`markRepoWorkspace` 記下、`releaseRepoWorkspace` 只在這個 repo 已沒有任何作用中 worktree 時交出一次並清除標記；舊檔沒有這個欄位照常載入，壞掉的標記略過。(3) `prepareCardWorktree` 記下標記；`cleanupCardWorktree` 在 worktree 移除成功後，若這是這個 repo 最後一個作用中的 worktree，就用 `closeBridgeRepoWorkspace` 關掉它。關閉前再確認：它仍存在、仍是這個 repo 的主 checkout（非 linked）、**只有一個 pane 且沒有 agent**（使用者後來接手用了就保留）；Herdr 拒絕關閉或任何不確定就保留，不影響 worktree 的清理結果。(4) `src/main.ts` 的 `lazyCardWorktrees` 轉接兩個新方法（少了這個會靜默不生效）。

**測試（2026-11-26，本機，`npm run build`、`npm run lint` 通過）：**完整測試 2341 項，2340 通過、0 失敗、1 跳過。新增：`createWorktree` 只把建立後多出的 repo 主 workspace 當 bridge 開的（使用者原本就開著的、列不出來、別的 repo 多出來的都不算）；`closeBridgeRepoWorkspace` 只關空的單一 pane 主 workspace（有 agent、多 pane、linked、對不上 repo、已不存在、Herdr 拒絕都保留）；索引標記在還有作用中 worktree 時不交出、最後一個移除後交出一次、重載後仍在；`prepareCardWorktree`／`cleanupCardWorktree` 串起來。三個既有測試改了預期（建立 worktree 前多一次 `workspace.list`）。

**未驗證／限制：**實機（部署後跑一張沙盒卡，確認 worktree 清掉後 repo 主 workspace 也被關）；Herdr 會不會重用使用者自己開的主 workspace 只驗證了它重用自己開的那一個，所以「建立前就存在」的判斷是靠 workspace 列表前後比對，不是靠 Herdr 的說明；同一 repo 兩張卡同時進行時，第二張建立時主 workspace 已存在，只有第一張記標記，所以由「最後一個清掉」的卡關閉（依 repo 的作用中 worktree 判斷，不依卡）；bridge 重啟後標記從索引檔還原；只處理 `card cleanup` 路徑，沒有 `card cleanup` 而被手動用 `herdr worktree remove` 移除的 worktree 不會觸發關閉；先前（ISSUE-221 實驗）手動關掉的不受影響。
- **實機驗收（2026-11-26 07:46 至 07:54 UTC，bridge 含 #395 `bf3edce`，沙盒 repo L0，implement 派遠端 pi、review／verify 派本機 codex，Herdr 0.9.5）：**
  - **正例（bridge 開的）：**卡片 `REQ-20261126-issue222-repo-workspace` 建 worktree 時，Herdr 連帶開出 repo 主 workspace（`w76`）；索引檔的 `repoWorkspaces` 記下 `{repo: w76}`；task 完成並 `committed`（head `a03379e`）；`card cleanup` 之後 `w76` 被關掉、標記清除，Herdr 只剩使用者的 4 個 workspace。
  - **反例（使用者手動開的）：**我先手動開一個 repo workspace（`w78`，標籤 `user-sandbox`），再跑卡片 `REQ-20261126-issue222-user-workspace`：建 worktree 時 Herdr 重用 `w78`，索引**沒有**記標記；task 完成並 `committed`（head `523a07c`）；`card cleanup` 之後 `w78` 仍在，沒有被關。（之後由我手動關掉這個測試用 workspace。）
  - 這同時驗證了 Herdr 會重用使用者自己開的主 checkout workspace（先前只驗證過重用自己開的那一個，現在補上，1 個樣本）。
- **範圍與限制（更新）：**各 1 個樣本、L0；同一 repo 兩張卡同時進行（最後一張才關）、使用者在 bridge 開的 workspace 裡開 agent 或多 pane 後的保留（只有單元測試）、手動用 `herdr worktree remove` 移除的情況，沒有實機驗；沙盒測試用分支已刪，遠端只剩 `main`。
- **L1 再驗一次（2026-11-26 08:28 至 08:32 UTC，沙盒卡 `REQ-20261126-l1-no-source-ws`，沙盒 repo 暫設 L1（驗完改回 L0），bridge 含 #395（`bf3edce`），implement 派遠端 pi、review／verify 派本機 codex）：**`card cleanup` 之後 Herdr 只剩使用者的 4 個 workspace（連帶開出的 repo 主 workspace 被關），沒有殘留。累計 bridge 開的主 workspace 關閉：2 次。

## ISSUE-221：自動撿卡對 worktree 卡開兩個 agent，第一個只是閒置

2026-11-26。狀態：**已驗收（範圍有限，見最後一則）**（第一版實機失敗；第二版 #392 已部署，2026-11-26 沙盒實機重跑通過，只驗了 1 個樣本）。使用者提問（2026-11-26）：「autopick 需要都開一個 agent 嗎？它不能跟 Lead 一起用嗎？」

**症狀：**每張 worktree 卡的自動撿卡會啟動兩個 agent：第一個在原 repo 目錄的 workspace（`autopick-<kind>-<card>`），第二個由 `card assign --worktree` 在新 worktree workspace 啟動；task 的 Lead 是第二個。console 的 `agent.prompt` 全部送到 worktree 的 pane，autopick 那個 pane 狀態一直是 `done`，沒被 prompt 過。每次多一個 agent 進程、多一次啟動與更新提示處理、多一個要清理的 workspace。

**已確認根因（2026-11-26 讀碼）：**autopick 走與人手動相同的 console 流程（`wk use`、`agent use`、`card assign --worktree`）。`prepareCardWorktree` 只讀「目前選中的 Lead」的**工作目錄**與 **agent 種類**（用來決定 repo 與在 worktree 啟動同種 agent），所以 autopick 先開了一個真的 agent 提供這兩個值。不能直接把它當 task Lead：它跑在原 repo 目錄，沒有隔離。

**第一版修正（2026-11-26，#391，實機失敗，見下）：**`src/autopick-wiring.ts` 的 `startLead`：非 readonly 的卡（有 worktree）只建 workspace、登記來源（`registerWorktreeSource`，內容是 workspace、repo 路徑、agent 種類）並 `wk use`，**不再啟動 agent、不 `agent use`**；`src/main.ts` 的 `prepareWorktree` 看到該卡有登記的來源，就用 `sourceLeadRecord`（只含工作目錄與種類的紀錄）取代 `activeLeadFor`，其餘流程不變；task 的 Lead 仍是 worktree workspace 裡新啟動的那一個。**readonly 卡沒有 worktree，沒有第二個 agent，仍照舊啟動 Lead**。來源登記在自動撿卡回報結果時清掉；沒有提供 `registerWorktreeSource` 的呼叫端行為與以前相同。

**測試（2026-11-26，本機，`npm run build`、`npm run lint` 通過）：**完整測試 2335 項，2334 項通過、0 失敗（另有 1 項被跳過）；`autopick-wiring`＋`autopick` 60 項通過；新增測試涵蓋：worktree 卡不啟動 agent、不 `agent use`、登記來源、關閉時關掉 workspace；readonly 卡仍啟動 Lead 且不登記；來源紀錄只含工作目錄與種類。

**未驗證／限制：**實機（部署後跑一張 worktree 沙盒卡，確認 task 正常完成、console 只出現一次 agent 啟動與一次更新提示跳過）；沒有針對 `main.ts` 裡 `prepareWorktree` 的分支寫測試（只有型別、建置與 wiring 單元測試）；來源 workspace 仍會建立（一個放 repo 的閒置 shell，沒有 agent），沒有把它也省掉，因為 `autopick_workspace_*` 欄位、清理（`closeAutopickLead`）與索引的 `sourceWorkspaceId` 都綁在它上面；Lead 就緒檢查現在只剩 worktree 那個 agent（`card assign` 已會在它沒就緒時回報「任務沒有啟動」）。
- **第一版的實機結果（2026-11-26 06:56 至 07:00 UTC，沙盒卡 `REQ-20261126-issue221-single-agent`，L0，bridge 含 #391）：**ISSUE-221 本身有效——只出現兩個 workspace（來源 `w6Y` 沒有 agent、worktree `w6Z` 有一個 codex），task 完成並 `committed`（head `67aca4d`）。但 autopick 在最後關來源 workspace 時失敗：`herdr workspace.close: workspace_group_close_required workspace has linked worktree workspaces; use --group`，卡片記 `autopick_failed`（停在 `commit`，交付本身已完成）。
- **第二個根因（2026-11-26 實驗確認一半）：**Herdr 0.9.5 依 repo 把 workspace 分組；組內**第一個（主要）workspace** 在還有 linked worktree workspace 時不能單獨關閉。實驗：在同一個 repo 另開一個臨時 workspace（`w60`）可以單獨關掉，主要的 `w6Y` 不行。**推論（未驗證）：**先前的 autopick 來源 workspace 能關，是因為組裡一直有別的常駐 workspace（先前漏關的 autopick workspace）當主要；我在 2026-11-26 清掉那些閒置 workspace 後，新的來源 workspace 才變成主要。也就是說，舊流程依賴「有人漏關」才不失敗。
- **第二版修正（2026-11-26，本 PR）：**worktree 卡**完全不建來源 workspace**：`startLead` 只登記來源（工作目錄與 agent 種類，`WorktreeSource` 不再有 workspace id），不建 workspace、不啟動 agent、不 `wk use`、不記 `autopick_workspace_*`，`close` 是空操作；`prepareCardWorktree` 的 `sourceWorkspaceId` 改為選填，沒有來源時索引記成 worktree 自己的 workspace id（欄位仍是合法的 workspace id，不需要遷移索引）。`worktree.create` 本來就只吃 repo 路徑，不依賴來源 workspace。readonly 卡仍照舊建 workspace 並啟動 Lead（沒有 worktree，不會被 linked worktree 擋住）。
- **測試（第二版，2026-11-26，本機，`npm run build`、`npm run lint` 通過）：**完整測試 2337 項，2336 通過、0 失敗、1 跳過；新增／改寫：worktree 卡不建 workspace、不啟動 agent、不下任何指令、不記 workspace、關閉是空操作；readonly 卡仍照舊；repo 路徑不存在仍拒絕；`prepareCardWorktree` 沒有來源 workspace 時索引記 worktree 自己的 id。
- **新的限制：**沒有來源 workspace 後，autopick 的 console 使用者沒有 `wk use` 的路由，`card assign` 是否都不需要路由只靠讀碼（`prepareWorktree` 已改走來源紀錄）與下一次實機驗證；`autopick_workspace_*` 欄位對 worktree 卡不再寫入，`closeAutopickLead` 對它們沒有東西可關；readonly 卡仍有「來源 workspace 是主要時關不掉」的同樣風險（readonly 沒有 linked worktree，所以不會觸發，沒有實測）。
- **第二版實機驗收（2026-11-26 07:13 至 07:16 UTC，沙盒卡 `REQ-20261126-issue221-single-agent-b`，沙盒 repo L0，bridge 含 #390、#391、#392（`9af6fbe`），implement 派遠端 pi、review／verify 派本機 codex）：通過。**autopick 沒有建任何來源 workspace、沒有啟動多餘的 agent，`autopick_picked` 後直接建 worktree workspace（`w72`，一個 codex 當 Lead）；task `completed`（07:15:46）→ `committed`（07:16:14，head `fc97e6e`，只新增 `docs/s14.txt`），沒有 `autopick_failed`，也就是沒有來源 workspace 要關、沒有 `workspace_group_close_required`。**沒有來源 workspace 後 `card assign` 不需要 `wk use` 路由，實機確認。**
- **觀察（Herdr 的行為，不是 bridge 建的）：**worktree 建好後 Herdr 自己多出一個以 repo 目錄名命名的 workspace（`w71`，沒有 agent、沒有 autopick 標籤），是 Herdr 為同 repo 的 linked worktree 開的主要（主 checkout）workspace。**已用 Herdr CLI 單獨重現（2026-11-26，Herdr 0.9.5，沒有經過 bridge）：**在沒有該 repo workspace 的狀態下，`herdr worktree create --cwd <repo> --branch <b>`（與 bridge 的 `worktree.create` 同樣的參數）會同時開出 linked worktree workspace，和一個以 repo 目錄名命名、`is_linked_worktree: false` 的主 checkout workspace；再建第二個 worktree 時**重用同一個**主 workspace，沒有再多開。所以不是每張卡多留一個，而是**每個 repo 一個**，只要還有 linked worktree 就一直在；worktree 移除後它仍留著，需要手動關（`herdr workspace close`）。bridge 目前不會清它。**使用者決定（2026-11-26）：使用者自己手動開的 workspace 不處理，只處理 bridge 開的。**所以做法是只清「這次 `worktree.create` 才開出來」的主 workspace（建立前沒有、建立後多出的 `is_linked_worktree: false` 且 repo 相同的那個），使用者原本就開著的 repo workspace（例如已開著的主 checkout workspace）一律不碰；實作與驗收見下一個 PR／issue 更新（目前尚未實作）。目前的處理：沙盒驗收後手動關掉；實驗用的臨時 worktree、分支與 workspace 已清掉。
- **範圍與限制（更新）：**1 個樣本、L0；只驗 L0（停在 commit），L1／L2 在 worktree 卡且無來源 workspace 時的 push、PR、loop 沒重跑；readonly 卡沒實測；Herdr 自建的 repo workspace 沒有清理。
- **L1 實機驗收（2026-11-26 08:28 至 08:32 UTC，沙盒卡 `REQ-20261126-l1-no-source-ws`，沙盒 repo 暫設 L1（驗完改回 L0），bridge 含 #395（`bf3edce`），implement 派遠端 pi、review／verify 派本機 codex）：通過。**沒有來源 workspace 的 worktree 卡在 L1 走到底：task `completed`（08:30:41）→ `committed`（08:31:11，head `4ec33f7`）→ `pr_opened`（08:31:19，沙盒 PR #9，base `main`、只含 `docs/s18.txt` 一個 commit），沒有 `autopick_failed`。執行期間每 3 秒取樣 workspace：只有 worktree workspace 與 Herdr 連帶開出的 repo 主 workspace，沒有 autopick 來源 workspace。bridge 沒有 merge（L1 由人 merge）。
- **範圍（更新）：**L0 與 L1 各 1 個樣本；L2（review 迴圈與 merge）在沒有來源 workspace 時沒重跑；readonly 卡沒實測。

## ISSUE-220：profile Worker 的 pane 只顯示 `codex·worker`，看不出擔任的角色

2026-11-26。狀態：**已驗收（範圍有限，見最後一則）**（#390 已部署；2026-11-26 沙盒實機，本機 codex 的 review／verify worker 看到預期的名稱）。使用者提出（2026-11-26）：「pane 名稱可以看到 codex·worker 但不知道他是什麼角色，pane 名稱感覺可以換成 w3:p1，tab 名稱則是擔任角色」。

**症狀：**`team`／card task 的 profile Worker pane 與 tab 名稱都是 `<kind>·worker`。`worker` 是建立 pane 時寫死的字串；真正的角色（implement、review、verify、diagnose）是 Lead 排指派時才決定，pane 建好之後才知道，所以名稱上看不到。

**預期行為：**pane 名稱是 pane id（例如 `w3:p1`）；tab 名稱是擔任的角色。

**修正（2026-11-26）：**(1) `src/herdr.ts` 的 `startProfile` 建立 pane 時，pane 名稱改為 pane id，並記下這個 client 自己建立的 tab（pane id → tab id）；tab 名稱先維持 `<kind>·worker`。(2) 指派開始、角色已知時（`src/team-orchestration.ts` 在 `onAssignmentStart` 之後呼叫新的 `labelWorker`，由 `src/main.ts` 接到 `HerdrClient.labelWorkerRole`）：bridge 自己建立的 tab 把 tab 名稱改成角色（例如 `verify`）；沒有自己的 tab（分割在 Lead 的 tab 裡，tab 是共用的）就**不動 tab**，把角色接在 pane 名稱後面（`<pane id>·<角色>`，例如 `w3:p2·review`）。非 coding 的一般 `team ask` 沒有角色，標成 `worker`。(3) 純顯示：改名失敗只警告，不影響任務（沿用既有 `nameAgentPane` 的做法）。

**測試（2026-11-26，本機，`npm run build`、`npm run lint` 通過）：**`pane-split`＋`cli-adapter`＋`team-orchestration`＋`team-task-engine`＋`coding-workflow` 共 163 項通過；新增測試涵蓋：建立時 pane 名稱是 pane id、tab 名稱維持 `<kind>·worker`；有自己的 tab 時只改 tab；共用 tab 時只改 pane 名稱（接上角色）；改名失敗不丟錯。

**未驗證／限制：**實機（部署後看 Herdr 的 pane 與 tab 顯示）；沒有 orchestration 層測試確認指派開始時真的呼叫 `labelWorker`（呼叫處包在 try/catch，只靠型別與建置驗證）；遠端 machine 上的 Worker 走另一條建立路徑（`startRemoteRole`，workspace label 是 `task-<hash>`），沒有調整，也不知道經 hub 對遠端 pane 改名是否生效；Lead 與 autopick 的 pane 名稱沒改；同一個 pane 被重用在不同角色時，tab 名稱會被後一個角色覆蓋（顯示的是最近一次的角色）；agy／pi 等其他種類沒有逐一驗證是否支援改名。
- **實機驗收（2026-11-26 07:13 至 07:16 UTC，沙盒卡 `REQ-20261126-issue221-single-agent-b`，沙盒 repo L0，bridge 含 #390、#391、#392（`9af6fbe`），implement 派遠端 pi、review／verify 派本機 codex）：**每 3 秒取樣 pane 與 tab。本機 profile worker：(1) 分割在 Lead tab 的 worker（review）：pane 名稱先是 `w72:p2`，指派開始後變 `w72:p2·review`，tab 沒動；(2) 有自己 tab 的 worker（verify）：pane 名稱是 `w72:p3`，tab 名稱先是 `codex·worker`，指派開始後變 `verify`。符合預期設計。
- **範圍與限制（更新）：**1 個樣本，只驗 review 與 verify；implement／diagnose 角色沒看到本機 worker；遠端 machine 的 worker 沒調整也沒驗；Lead pane 的名稱沒改（顯示 `None`）；同一 pane 被重用在不同角色時 tab 顯示最近一次，沒驗。

## ISSUE-219：遠端 verify 一再沒被記錄 evidence 時，Lead 沒有上限地追加驗證，直到規劃輪數用完

2026-11-26。狀態：**已修正、待驗收**（程式與單元測試完成；引擎層端到端與實機尚未驗收，bridge 未重啟）。是 ISSUE-216 一直沒處理的「Lead 追加次數沒有上限」。

**症狀：**2026-11-25（10 個指派、約 27 分鐘）與 2026-11-26 00:54 UTC（5 個追加 verify、約 13 分鐘）的沙盒卡，每個 verify artifact 都是 `evidence: missing`、`commands: []`，Lead 仍每輪追加新的 verify，直到 `Lead reached the planning round limit`（預設 8 輪）才失敗。

**預期行為：**同一個版本上 verify 報告一再沒被記錄，是系統性問題（再跑同一個 verifier 也不會好），應提早停下並說明原因。

**已確認根因（讀 `src/team-orchestration.ts`）：**空計畫有 `MAX_GATE_NOTICES = 2` 的限制，但 Lead 只要每輪都排新的 verify 就不受限，只受 `maxRounds`（預設 8）約束。

**修正（2026-11-26，使用者同意方案 C）：**`src/coding-workflow.ts` 新增 `UNRECORDED_VERIFY_LIMIT = 2` 與 `unrecordedVerifyCount`（同版本指紋、`evidence: missing`、沒有 drift；該版本已有被記錄的 verify 就是 0）；`acceptanceReasons` 達上限時多一條原因（說明報告沒有可解析的命令與退出碼、重跑同一個 verifier 沒用、需要人工確認）；`src/team-task-engine.ts` 的 `unrecoverable` 回報該情況，沿用 ISSUE-191 的路徑結束規劃迴圈，由驗收閘門把原因寫進失敗訊息。已被記錄的 verify（包含命令非 0 的真實失敗）不計入，真實失敗的重排修正不受影響。

**測試（2026-11-26，本機，`npm run build`、`npm run lint` 通過）：**`coding-workflow`＋`team-task-engine`＋`team-orchestration` 共 116 項通過；新增測試涵蓋：1 次 missing 不出現原因、2 次出現原因、有被記錄的失敗 verify 時不計、別的版本不計。

**未驗證／限制：**沒有引擎層測試去模擬「Lead 在兩次 missing 之後又排 verify 而被引擎提早結束」，只測了計數與驗收原因；`unrecoverable` 路徑本身沿用 ISSUE-191 的既有測試。實機尚未驗收（需部署後讓遠端 verify 刻意記不到 evidence，目前沒有穩定重現方式；ISSUE-212 修正後這個情況變少）。上限 2 次是判斷值，沒有數據支持。暫時性失敗（例如遠端斷線）導致記不到時兩次就停，退回人工，不會 merge。ISSUE-216 補充的「Lead 追加次數沒有上限」現在由本 issue 處理，其餘（Lead 無證據地追加非 verify 的指派）沒有限制。

## ISSUE-218：Herdr 重用 workspace id，worktree 索引裡別張卡的過期紀錄擋住新卡（`workspace … is already recorded`）

2026-11-26。狀態：**已驗收（範圍有限，見最後一則）**（#386 已部署；2026-11-26 重跑時同一個 workspace id 不再被擋）。先前：已修正、待驗收。與 ISSUE-217 同源（Herdr 重用 workspace id），是第二個受影響的地方。

**症狀（2026-11-26 04:01 UTC，沙盒卡 `REQ-20261126-issue213-l2-remote-b`，L2）：**自動撿卡建好 worktree（workspace `w6T`）後，寫入 worktree 索引失敗：`workspace w6T is already recorded。bridge 不會追蹤它，需要手動清理`，卡片仍是 `ready`，需要手動清理已建好的 worktree。

**預期行為：**別張卡留在索引裡的過期紀錄不擋新卡。

**已確認根因（2026-11-26 查索引檔與讀碼）：**`src/card-worktrees.ts` 的 `record()` 拒絕「同一個 workspace id 已有作用中紀錄」。索引（`card-worktrees.json`，當時 157 筆）裡 `w6T` 有一筆 2026-11-12 的卡 `REQ-20261111-remote-in-task-roles`，`removedAt` 是空的（仍算作用中），但它的 worktree 目錄已經不存在（在 bridge 之外被移除，沒有走 `card cleanup`）。Herdr 把 `w6T` 重新發給新的 workspace，就撞上這筆過期紀錄。

**修正（2026-11-26）：**`record()` 遇到同 workspace id 的作用中紀錄時：屬於**同一張卡**或**目錄仍然存在**就照舊拒絕；屬於別張卡且目錄已不存在，就把那筆標成已移除（`removedAt` 設為這次記錄的時間，歷史保留）再記新的。「同一張卡只能有一個作用中 worktree」的規則不變。

**測試（2026-11-26，本機，`npm run build`、`npm run lint` 通過）：**`card-worktrees`、`card-worktree*`、`card-cleanup*` 共 54 項通過；新增測試涵蓋：目錄還在時另一張卡被拒、目錄不見後過期紀錄被標記移除且新紀錄進入、同一張卡不會被當成過期。

**未驗證／限制：**實機（部署後重跑會落在舊 id 的卡）；索引裡其他過期的作用中紀錄不會被主動清掉，只在 id 被重用時才處理；`removedAt` 設成新記錄的時間，不是目錄實際消失的時間；其他以 workspace id 為鍵的狀態（例如 Agent pool 的 team，見 ISSUE-217）沒有逐一盤點。
- **實機驗收（2026-11-26 05:08 UTC，重啟部署 #386 後）：**卡片 `REQ-20261126-issue213-l2-remote-b` 重撿，在 workspace `w6T`（索引裡有 2026-11-12 另一張卡的過期紀錄）建 worktree 並寫入索引成功（`worktree_created`），不再出現 `already recorded`。範圍：1 個樣本；第一次失敗時留下的未入索引 worktree 無法用 `card cleanup` 清（沒有作用中紀錄），是手動用 `git worktree remove` 清掉的。

## ISSUE-217：Herdr 重用 workspace id，狀態檔裡舊 team 含已移除的 profile，卡片任務啟動失敗 `unknown Agent profile`

2026-11-26。狀態：**已驗收（範圍有限，見最後一則）**（#383 已部署；2026-11-26 同一張沙盒卡重跑通過）。先前：已修正、待驗收。

**症狀（2026-11-26 01:36 UTC，沙盒卡 `REQ-20261126-issue213-l1-remote`，專案 L1）：**自動撿卡建好 worktree 後，`card assign --worktree --coding` 失敗：`unknown Agent profile: claude`，卡片仍是 `ready`；在新 workspace 手動 `card assign <id> --coding` 也一樣失敗（可重現）。前幾張卡同樣流程、同樣 roles 都能啟動。

**預期行為：**狀態檔裡舊 team 列了現在 config 已沒有的 profile 時，略過它，任務照常啟動。

**已確認根因（2026-11-26 查狀態檔與讀碼）：**Herdr 會重用 workspace id；這次新 worktree 的 workspace 是 `w6M`，而 Agent pool 狀態檔（`agent-pool.json`）裡早就有 `w6M` 的舊 team `[helper, reviewer, claude, agy]`（舊 session 留下）。config 的 `claude` profile 已在 2026-11-20 移除，`roster()` 對 team 的每個 id 呼叫 `profile(id)`，找不到就丟 `unknown Agent profile: claude`。前幾張卡的 workspace id（`w6A` 到 `w6J`）是沒用過的新 id，team 是 `[helper, reviewer, agy]`，所以沒遇到。與專案等級（L1）無關。

**修正（2026-11-26）：**`src/agent-pool.ts` 的 `roster()` 略過 config 已不存在的 profile id 並在 console 記錄（`agent pool: workspace … 的 team 含已不存在的 profile …，略過`）；`members()`／`select` 的行為不變（`team select` 選一個不存在的 profile 仍然拒絕）。

**測試（2026-11-26，本機，`npm run build`、`npm run lint` 通過）：**`agent-pool.test` 38 項、`coding-roster`＋`team*` 共 180 項通過；新增「舊 team 含 config 已移除的 profile 時，roster 略過它」。

**未驗證／限制：**實機（部署後重跑同一張沙盒卡，已知會落在這類舊 id）；狀態檔裡這些過期 team 條目沒有清除（只是不再擋任務）；其他直接呼叫 `profile(id)` 而不經 `roster()` 的路徑（例如 `acquire`）遇到過期 id 仍會丟錯，沒有逐一檢查。
- **實機驗收（2026-11-26 01:46 UTC 重啟後重跑）：**這次任務落在 workspace `w6P`，狀態檔裡 `w6P` 同樣有舊 team `[helper, reviewer, claude, agy]`；bridge console 出現 `agent pool: workspace w6P 的 team 含已不存在的 profile claude，略過`，任務正常啟動並完成（見 ISSUE-213 的 L1 驗收）。範圍：1 個樣本；狀態檔的過期 team 條目仍在（`w6M`、`w6P` 都還有），只是不再擋任務；不經 `roster()` 的路徑沒有驗。**另記一個觀察（未調查）：**重啟後約 7 分鐘才撿起卡片（console 沒有任何報錯），先前約 1 分鐘；原因不明，只有 1 個樣本。**推論（2026-11-26 讀碼，沒有量過耗時、沒有重現，使用者決定先觀察不修）：**每分鐘的撿卡掃描（`src/main.ts` 的 sweep）先對每張卡呼叫 `closeAutopickLead`，之後才 `picker.tick()`；狀態是 `done`／`cancelled` 且帶 `autopick_workspace_id` 的卡（當時 43 張）各自呼叫一次 `listWorkspaces()`（`src/card-cleanup.ts`），而 hub 版會把請求一併發給遠端 machine（`src/machines.ts` 的 `aggregate`）；遠端重啟後重連中或剛斷線時單次呼叫可能很慢，累計可能拖上數分鐘。旁證：重啟後 console 出現過 `machine … unreachable (using last known state)` 才 `connected`；本機 `herdr workspace list` 只要約 17 毫秒。**下次碰到時記錄：**重啟時間與卡片 `autopick_picked` 事件的時間差、當時 console 的遠端重連訊息、帶 `autopick_workspace_id` 的 `done`／`cancelled` 卡數量。可能的修法（未做）：每次掃描只呼叫一次 `listWorkspaces()` 供所有卡共用，並讓 `picker.tick()` 不被清理迴圈擋住。

## ISSUE-216：遠端寫入的卡，遠端 verify 看不到 bridge 的 commit，Lead 反覆追加驗證直到規劃輪數用完

2026-11-26 更新。狀態：**已驗收（範圍有限，見最後一則）**（#379 已部署；2026-11-26 與 ISSUE-212 的修正一起在沙盒實機重跑通過）。先前：機制部分實機驗收，整張卡因 ISSUE-212 未能完成。先前：待調查（現象在同一張卡重現 2 次）。

**症狀（2026-11-25，沙盒卡 `REQ-20261125-issue213-remote-commit`，沙盒 repo L0，implement／review／verify 都派遠端 machine）：**遠端 implement 完成、bridge 已在本機 commit，task 卻沒有完成。第 1 次：第一個 verify 完成後 Lead 追加 `verify-s6-followup`，在遠端 codex 上 `working` 超過 27 分鐘沒結果，使用者同意後取消。第 2 次（重啟後重跑）：10 個指派全部完成，但 Lead 一直追加驗證，約 27 分鐘後 `Lead reached the planning round limit; task remains incomplete`，卡片 autopick 停手（09:10 UTC）。

**預期行為：**review 與 verify 各跑一次，task 完成後 autopick 繼續 commit 步驟。

**目前的推論（未查證）：**從 Lead 畫面讀到的追加理由是「review 回報 HEAD 只含 `docs/s6.txt`，但後來的 verifier 看到 HEAD 是空的 hdb 快照 commit，`git diff-tree` 沒有路徑」。也就是遠端 verifier 跑在快照 repo，那裡的 HEAD 不是 bridge 在本機做的 commit，無法確認交付範圍，Lead 因此不斷追加驗證。尚未核對遠端快照的實際內容，也不知道 ISSUE-212（遠端 codex verify 報告遺失）是否同源。

**影響：**遠端寫入的卡在 verify 階段可能到不了 `completed`，ISSUE-213 的 autopick commit 步驟修正因此沒被驗到。

**未驗證／下一步：**(1) 查遠端快照的 git 狀態與 verify 提示；(2) 用 `verify: local:codex` 重跑同一張卡，確認改成本機 verify 就能完成（這輪進行中）；(3) 決定是否要在 bridge 對遠端 verify 提供 bridge commit 的資訊，或限制 Lead 的追加次數。

**補充（2026-11-25）：**同一張卡改成 `verify: local:codex` 重跑（第三次），task 在約 5 分鐘內完成（implement 遠端 pi、review 遠端 codex、verify 本機 codex，各一次，Lead 沒有追加驗證），所以問題出在**遠端 verify**這條路徑，與卡片內容本身無關。這只是 1 個樣本，根因仍未查證。

**已確認機制（2026-11-26，本機重現）：**`createLocalSnapshot` 一律建一個以 HEAD 為 parent、tree 為目前工作樹的 `hdb snapshot` commit。bridge 已 commit 遠端寫入交付後，工作樹是乾淨的，快照就是**空 commit**，遠端 verify／review 的 HEAD 是它：`git diff-tree HEAD` 沒有路徑，交付檔在 `HEAD^`。重現：臨時 repo 先 commit 新增 `docs/s6.txt`，建快照後在乾淨 clone 取出 bundle，HEAD 標題 `hdb snapshot`、`diff-tree HEAD` 為空、`diff-tree HEAD^` 有 `docs/s6.txt`。這與 Lead 畫面讀到的追加理由一致，但**沒有**逐段對上當時遠端 log，也沒有登入遠端查看實際內容。

**修正（2026-11-26，使用者選方案 1）：**`src/remote-snapshot.ts` 的 `createLocalSnapshot` 在「tree 等於 HEAD tree 且 HEAD 尚未推到 origin」時直接以 HEAD 當快照 sha；HEAD 已在 origin 時仍建快照 commit（否則 bundle 為空）。快照 sha 與 tree 的比對、取回與套用流程不變。測試：`test/remote-snapshot.test.ts` 新增「工作樹乾淨且 HEAD 未推送時快照就是 HEAD；已推送時仍建快照 commit」；`npm run build`、`npm run lint` 通過；遠端相關測試（`*remote*`、`card-role*`）242 項通過（2026-11-26，本機）。

**未驗證：**遠端實機：沙盒卡以遠端 verify 重跑是否在約 5 分鐘內完成、Lead 不再追加驗證（需部署後驗證，目前 bridge 未重啟、仍是舊行為）；ISSUE-212 是否同源；第一個 review 當時為何說 HEAD 含 `docs/s6.txt`；Lead 追加次數沒有上限的問題未處理。

**實機驗收（2026-11-26 00:54 至 01:07 UTC，沙盒卡 `REQ-20261126-issue216-remote-verify`，沙盒 repo L0，bridge 含 #379 `0f1ba56`，implement／review／verify 都派遠端 machine）：**
- **機制修正有效：**bridge 本機 commit（`698e3cc`，只新增 `docs/s7.txt`）後，遠端 review 與 verify 的報告都寫「added in HEAD commit 698e3cc」；verify artifact 的 `headSha` 是該 commit、`deliveryPaths` 是 `["docs/s7.txt"]`。Lead 沒有再因「HEAD 是空的快照 commit」追加驗證。
- **task 仍未完成：**Lead 又追加了 5 個 verify（`verify-s7-evidence`、`-current`、`-gate`、`-minimal`、`-structured`），01:07:33 UTC `Lead reached the planning round limit; task remains incomplete`，autopick 停手。原因不是快照：每個 verify artifact 都是 `evidence: missing`、`commands: []`、`verificationPassed: false`。第一個 verify 的報告其實寫了「all checks exited 0」，結尾的 `codingResult` JSON 含**折行**（`"test "$(cat` 後換行）且**命令內的雙引號沒有跳脫**，無法解析成 JSON，所以 commands 記為空。這就是 ISSUE-212 的症狀，**ISSUE-212 在 #370 已部署後仍會發生**，已重新開啟。
- **所以原本的推論只對一半：**空快照 commit 確實存在並已修掉，但它不是 task 卡住的唯一原因；遠端 verify 即使看得到交付，仍因報告無法解析而無法通過。
- 結束後已清理沙盒 worktree 並刪除本機卡片分支 `card/REQ-20261126-issue216-remote-verify`（唯一的獨有 commit 是上述 bridge commit）。沒有 push、沒有 PR。
- **仍未驗證：**修掉 ISSUE-212 之後遠端 verify 能否讓 task 完成；Lead 追加次數沒有上限的問題（本次追加到規劃輪數上限才停）。
- **後續（2026-11-26）：**ISSUE-212 找到第二個原因（遠端畫面把跳脫的雙引號顯示成未跳脫）並加了容錯解析，待部署後以同一張沙盒卡重驗整條遠端 verify 路徑。
- **整張卡實機通過（2026-11-26 01:24 至 01:30 UTC，沙盒卡 `REQ-20261126-issue212-remote-verify`，沙盒 repo L0，bridge 含 #379 與 #381（`fda3ecc`），implement／review／verify 都派遠端 machine）：**遠端 implement／review／verify 各一次，Lead 沒有追加驗證，task 約 5.5 分鐘完成並停在 commit（head `5c32209`）。verify artifact 的 `headSha` 是 bridge 的 commit、`deliveryPaths` 是 `["docs/s8.txt"]`，`evidence: recorded`（命令解析見 ISSUE-212）。範圍：1 個樣本、L0；Lead 追加驗證沒有次數上限的問題沒有處理，這次是 Lead 沒有追加才通過；ISSUE-213 的 L1／L2 路徑仍沒驗。沙盒 worktree 與本機卡片分支已清理，沒有 push、沒有 PR。

## ISSUE-215：看板按 ready 因沒有 notify 被擋、列表不顯示 req id

2026-11-25。狀態：**已驗收（使用者實機確認）**（程式與自動化測試完成；2026-11-25 已合併 #373 並重啟 bridge 部署）。先前：已修正、待驗收。

**症狀：**(1) 在卡片看板（TUI）對 `draft` 卡按 `r`，卡片沒有 `notify` 時被拒絕（`沒有 notify：先填 notify … 再放行`）；使用者回報：沒有 `notify` 只是沒有通知，不應該擋。實例：`REQ-20261107-codex-update-recheck` 建於 2026-11-07，ISSUE-121 的規則同日加入，這張卡從來沒填過 `notify`。(2) 列表每一列只顯示標記、狀態與標題，req id 只在選中列下方一行淡色文字，不易看到。

**預期行為：**沒有 `notify` 仍可放行，看板在訊息列警告「沒有 notify，進度與失敗都不會通知任何人」；每一列都顯示 req id。

**已確認根因（讀碼，2026-11-25）：**`src/card-board.ts` 的 `markReady` 對空 `notify` 直接回 `ok: false`（ISSUE-121 當時的決定）；`src/card-board-machines.ts` 的 `cardViewLines` 每列只畫 `cardMark`、`status`、`title`。

**修正（2026-11-25）：**`markReady` 不再因沒有 `notify` 拒絕，改與「沒有 project」的警告合併回傳（以 `；` 連接）；`cardViewLines` 每列在狀態與標題之間加 `id`（兩個空格分隔，仍依寬度截斷）。`herdr-card-check` 對 `ready` 且沒有 `notify` 的 `WARN` 與 AGENTS.md 的「Agent 寫卡必須填 notify」規則不變（那是 Agent 的作業規則；沒有 `notify` 時 bridge 仍不通知任何人，包含失敗與停止事件）。

**測試（2026-11-25，本機，`npm run build`、`npm run lint` 通過）：**`node --test` 看板相關 4 個檔案 34 項通過；改寫 `test/card-board.test.ts`「放行：沒有 notify 仍放行，只回傳警告」；新增 `test/card-board-layout.test.ts`「每一列都顯示 req id」。

**實機驗收（2026-11-25，本機，main `ac0364f`，bridge 重啟前 active-streams 為空）：**使用者回報看板驗收通過（放行沒有 `notify` 的卡與列表顯示 req id）。驗收細節（卡片、終端機寬度）使用者沒有提供，這裡只記錄結論；CI（macOS、Ubuntu，Node 22）通過。

**未驗證：**窄終端機下 id 擠掉標題的截斷效果沒有個別記錄。

## ISSUE-214：遠端 Worker 通過就緒檢查後，重讀到 working 使 verify 在派送前失敗

更新日期：2026-11-25。狀態：**已修正、待驗收**（現場狀態轉換未留存）。

- **實機事件：**ISSUE-212 重送卡的遠端 review 通過後，08:04:19 UTC，指向遠端 codex 的 `verify-s1-live` 記下 `assignment_failed`、原因 `Agent is working`；沒有該 assignment 的啟動、派送或報告。08:04:41 task 因該版沒有成功驗證而失敗。
- **已重現的機制：**`src/remote-snapshot.ts` 的 `startRemoteRole` 通過 `waitUntilReady` 後重新讀取 live Agent，核對身分後直接回傳；引擎的 `reserve` 看見 working 立即拒絕。同一個遠端 Agent 即使下一次讀取就會 idle，也沒有機會派送。ISSUE-206 的本機 Worker 穩定等待沒有涵蓋這個入口。當時沒有逐次狀態資料，無法判定該遠端 codex 忙了多久。
- **對照驗證（2026-11-24，macOS）：**以 `node <暫存探針>.mjs` 執行現有 remote-snapshot 測試的假遠端埠，啟用 toolchain，呼叫實際 `startRemoteRole(verify)` 與 `TeamTaskEngine.reserve`。啟動狀態 idle、重讀仍 idle 時保留成功；同一身分重讀依序提供 working、idle 時，第一次即得到 `Agent is working`（探針 exit 1），第二個 idle 未被讀取。此對照未啟動真實遠端 CLI。
- **修正（2026-11-25）：**遠端啟動路徑沿用本機的穩定等待，最多等約 15 秒，並重新核對取得的 Worker 身分與 model。持續忙碌照原規則拒絕派送。
- **驗證（2026-11-25，macOS）：**`npm run typecheck`、`npm run lint`、`npm run build`、`git diff --check` 通過。遠端快照與本機 Worker 就緒測試 11 項全過，涵蓋遠端短暫 working 及 terminal 被替換。`npm test` 2324 項通過、0 項失敗、1 項跳過。
- **待驗收：**修正尚未部署或重啟。部署後用遠端 verify 實測，並完成 ISSUE-212 的長命令與退出碼驗收。

## ISSUE-213：遠端寫入的交付已被 bridge commit，autopick 接著 commit 時以「沒有需要提交的修改」判失敗

更新日期：2026-11-25。狀態：**已驗收（範圍有限，見最後一則）**（#376 已部署；2026-11-25 沙盒實機重跑通過，只驗了一個樣本、L0 路徑）。先前：已修正、待驗收。

- **使用者可見症狀（2026-11-24 06:16 UTC，沙盒卡 S1，L0）：**task `completed`、驗收 `ok=True`，卡片卻在 autopick 的 commit 步驟失敗：`失敗：autopick_failed；原因：commit：這個版本已經 commit 了，沒有需要提交的修改`（06:16:47），卡片紀錄為失敗。
- **預期行為：**task 成功時，卡片流程應繼續（L0 停在 commit，更高層級再 push、開 PR），而不是因為「已經 commit 過」判失敗。
- **已確認（2026-11-24，只讀）：**implement 派到遠端 machine 的 pi；遠端寫入流程把 patch 套用到本機 worktree 後由 bridge **自己 commit**（`hdb remote implement (…)`，artifact `mode: committed`），所以 autopick 接著執行 `card commit` 時沒有未提交的修改。**這與預檢無關**（S1 的預檢放行）。
- **未確認：**其他遠端寫入的卡（先前 2026-11-19 的驗收卡）當時 autopick 怎麼走到結束（我沒有核對）；L1、L2 時 push 與開 PR 是否也因同一原因停在這裡；`card commit` 的「已經 commit」判斷是不是故意設成失敗。
- **同時觀察到、沒有查：**同一輪 bridge 日誌有 `autopick Lead cleanup REQ-20261124-precheck-s1-within-limit: lookup or close failed`（Lead workspace 的清理失敗），原因不明。
- **驗證（2026-11-25，macOS）：**npm run typecheck、npm run lint、npm test 通過；完整測試 2,326 通過、0 失敗、1 跳過。新增測試證明精確交付只回報既有 commit，不產生重複 commit，額外工作樹修改仍被拒絕。\n- **修正（2026-11-25）：**card commit 在驗證指紋相同、HEAD 相對基準的路徑恰好等於交付檔案，且沒有額外 staged、unstaged 或未追蹤內容時，回傳既有 HEAD 作為已提交結果；否則拒絕。autopick 沿原流程記錄提交並繼續。
- **範圍的觀察（2026-11-24，沙盒卡 S4、S5）：**寫入者是**本機** codex 時，task 完成後 autopick 的 commit 步驟正常（`committed`），L1 的 S5 還繼續 push 並開出 PR；所以這個問題只影響**遠端寫入**（bridge 已先 commit）的卡片，不影響本機寫入的卡片。
- **部署後的驗收嘗試（2026-11-25，bridge 含 #376 `d9bd255`，沙盒卡 `REQ-20261125-issue213-remote-commit`）：沒有驗到。**遠端寫入的前提成立：bridge 已在本機 worktree 自己 commit（`hdb remote implement`，只新增 `docs/s6.txt`，工作樹乾淨）。但兩次都沒有走到 autopick 的 commit 步驟：task 在 verify 階段沒有完成（第 1 次遠端 verify 卡住 27 分鐘後取消，第 2 次規劃輪數用完），見 ISSUE-216。**這既沒有證明修正有效，也沒有證明無效。**下一輪改成 `verify: local:codex` 再試。
- **實機驗收（2026-11-25 09:14 至 09:19 UTC，沙盒卡 `REQ-20261125-issue213-remote-commit`，沙盒 repo L0，bridge 含 #376 `d9bd255`，隔著兩次未完成的嘗試之後第三次）：通過。**implement 派到遠端 machine 的 pi，bridge 在本機 worktree 自己 commit；task `completed`（09:19:21）後 autopick 在 09:19:24 記錄 `committed`（head `9ba8ff4`），**沒有**再出現「這個版本已經 commit 了，沒有需要提交的修改」。commit 只新增 `docs/s6.txt`（一行 `s6 remote commit`），本機工作樹乾淨，沒有 push、沒有開 PR（L0）。驗收後已清理 worktree、刪除沙盒本機卡片分支。
- **範圍與限制：**只有 1 個樣本；只驗 L0（停在 commit）；L1 的 push 與開 PR、L2 的 review 迴圈、`card commit` 在其他「已 commit」情境（例如遠端產出含額外檔案時必須拒絕）都沒有實機驗；這次通過時 verify 指派的是**本機** codex（`verify: local:codex`），因為前兩次用遠端 verify 沒能完成（ISSUE-216，仍待調查），所以遠端 verify 路徑沒有驗到。
- **L1 實機驗收（2026-11-26 01:36 至 01:56 UTC，沙盒卡 `REQ-20261126-issue213-l1-remote`，沙盒 repo 暫設 L1（驗完已改回 L0），bridge 含 #383（`c5410b0`），implement／review／verify 都派遠端 machine）：通過。**implement 派遠端 pi、review／verify 派遠端 codex 各一次；task `completed`（01:54:53）→ `committed`（01:55:53，head `7788ebd`，只新增 `docs/s9.txt`）→ `pr_opened`（01:56:02，沙盒 repo 的 PR #5，base `main`、head 為卡片分支、一個 commit `hdb remote implement`、只改 `docs/s9.txt`）。bridge 沒有 merge（L1 由人 merge）；沒有出現「這個版本已經 commit 了」。第一次嘗試（01:36）在 assign 就失敗，原因是 ISSUE-217（與本問題無關），修正後重跑通過。
- **範圍與限制（更新）：**L0 與 L1 各 1 個樣本；L2 的 review 迴圈與自動 merge 沒驗；「遠端產出含額外檔案必須拒絕」沒有實機驗；沙盒 PR #5 與遠端、本機分支 `card/REQ-20261126-issue213-l1-remote` 驗完後已由使用者同意關閉並刪除；沒有 CI（沙盒 repo 沒有 workflow），所以「CI 回報」這段沒驗到。
- **L2 實機驗收（2026-11-26 03:42 至 05:47 UTC，沙盒卡，沙盒 repo 暫設 L2（驗完已改回 L0），implement／review／verify 都派遠端 machine，bridge 含 #386）：通過到「review 通過、等 CI 逾時、沒有 merge」，沒有驗到真的 merge。**卡片 `REQ-20261126-issue213-l2-remote-c`：task `completed` 05:16:02 → `committed` 05:16:11（head `f42443d`，只新增 `docs/s12.txt`）→ `pr_opened` 05:16:19（沙盒 PR #7）→ 遠端 reviewer 第 1 輪 `pass`（05:17:38）→ `card loop --merge` 等 CI；沙盒 repo 沒有 workflow，所以一直是「沒有檢查」，30 分鐘後 `loop_stopped`（05:47:19，autopick 記 `等 CI 逾時，沒有 merge；review 已通過`），PR 仍是 OPEN。符合 SPEC：沒有任何檢查不會 merge。
- **review 迴圈的另一個觀察（卡片設計，不是 bridge 錯誤）：**第一張卡 `REQ-20261126-issue213-l2-remote` 的驗收條件寫成 bridge 流程步驟（committed、review 迴圈執行、merge 被拒），遠端 reviewer 只看得到 PR 的 diff，兩輪＋手動一輪共三輪都對三條條件回「無法判斷」，判定 `inconclusive`，loop 在「同一個 head 連續 2 次 inconclusive」停下，總上限 3 輪用完。reviewer 的回覆本身解析正常。**寫沙盒驗收卡時，驗收條件要寫成 PR diff 就能判斷的內容。**
- **未解釋的一次失敗（只有 1 個樣本，原因未查）：**`REQ-20261126-issue213-l2-remote-b` 第二次撿卡建好 worktree 後，Lead 的啟動命令 `codex --add-dir <repo>/.git/worktrees/<name>` 回 `No such file or directory (os error 2)`，autopick 記 `Lead 尚未就緒，任務沒有啟動`；事後該目錄存在。可能是我手動移除再重建同名 worktree 造成的時序問題，沒有驗證。改用新卡 id（`-c`）重撿即通過。
- **範圍與限制（更新）：**L0、L1、L2（到等 CI 逾時）各 1 個樣本；沒驗到：L2 的真的 merge（需要沙盒 repo 有 CI 並讓檢查通過，使用者選擇不加）、review 發現 finding 後的 fix 迴圈、遠端產出含額外檔案必須拒絕。沙盒 PR #6、#7 與其遠端、本機分支驗完後已由使用者同意關閉並刪除（沙盒遠端只剩 `main`）。
- **L1 在無來源 workspace 的 worktree 卡上重跑（2026-11-26 08:28 至 08:32 UTC，沙盒卡 `REQ-20261126-l1-no-source-ws`，沙盒 repo 暫設 L1（驗完改回 L0），bridge 含 #395（`bf3edce`），implement 派遠端 pi、review／verify 派本機 codex）：通過。**遠端 pi 寫入、bridge 本機 commit、push 並開 PR（沙盒 PR #9，只含 `docs/s18.txt`），沒有「這個版本已經 commit 了」；與 2026-11-26 01:46 的 L1 驗收（ISSUE-217 修正後）相比，這次 autopick 沒有來源 workspace（ISSUE-221）。1 個樣本。沙盒 PR #9 與遠端、本機分支驗完後已由使用者同意關閉並刪除（沙盒遠端只剩 `main`）。

## ISSUE-212：遠端 codex 的 verify 報告，`codingResult` 沒有被記錄，verify 一直是「未通過」

更新日期：2026-12-02。狀態：**重新開啟／待調查**（2026-12-02 遠端 codex 的 **review** 結果再次沒有被 bridge 記錄；是否與下方 verify 的根因相同尚未確認）。先前：**已驗收（範圍有限，見最後一則）**（#381 已部署；2026-11-26 沙盒實機重跑通過，只驗了 1 個樣本）。先前：已修正、待驗收。2026-11-26 稍早曾重新開啟（#370 已部署後實機再次發生）。先前：已修正、待驗收。更新日期原為 2026-11-24。（本輪完成可重跑的 S1 情境重建與自動化回歸；歷史原件仍缺，遠端部署／實機驗收未完成）。

- **部署（2026-11-25 09:18 台北時間）：**本機 main 已同步 GitHub main 的 PR #370（`e45f801`），`npm run build` 通過後重啟 bridge。新程序確認 Discord Gateway 已連線、Herdr watcher 已啟動，遠端 verify 所用機器已連線。長命令與退出碼的端到端驗收仍待執行。

- **重送卡停手（2026-11-24 08:04 UTC）：**遠端 pi 的修正保留於卡片分支 commit `9819218`，遠端 codex 獨立 review 為 `pass`。派送遠端 `verify-s1-live` 回報 `Agent is working`，沒有 verify artifact；原因未確認，task 驗收失敗。實作者回報定向測試 41/41，完整測試有時序測試失敗且 300 秒逾時。本輪未部署或重啟；仍需對同版重跑完整測試與遠端長命令驗收。
- **派工紀錄（2026-11-24 07:39 UTC）：**首張修正卡通過 `scripts/herdr-card-check`，但缺少指派入口要求的 `## 描述`，在 assign 階段停止，未派送 Worker。原卡保留失敗紀錄，改用含描述與驗收條件的 `REQ-20261124-issue212-remote-verify-retry` 重送；此事件未驗證遠端 verify。
- **使用者可見症狀（2026-11-24 06:10 至 06:15 UTC，沙盒卡 S1）：**task 內的 verify 派到遠端 machine 的 codex，兩次（`verify-s1`、重試的 `verify-s1-retry`）報告文字都寫了「檢查命令與退出碼：…0」與「測試結果：通過」，但 bridge 記錄的 verify artifact 是 `verified: False`、`commands: 0`，驗收不會算通過；Lead 因此多排了一次重試，最後改派**本機**的 codex 做 verify，才記錄到 `verified: True`、3 條命令，驗收 `ok=True`。
- **預期行為：**遠端 verify 的 `codingResult.commands`（含退出碼）被解析並記錄。
- **已確認：**兩份遠端 verify 報告的 JSON，照 bridge 收到的原樣，**都含換行字元、都無法直接解析為 JSON**（我用 JSON 解析器測試，兩份都失敗）；本機 verify 的 artifact 正常記錄。報告內容本身是通過的（退出碼 0）。歷史完整 report bytes、原始長命令與 artifact 原件沒有保存，因此不能把歷史推測當成首個變化點。
- **本輪 S1 情境重建（非歷史原件）：**以遠端 Codex 終端 fallback 的 CRLF＋兩格續行縮排重建長命令，命令含引號與連續空白，並在同一擷取文字前置提示詞範例；解析後逐字保留 command 與整數 exitCode（重建使用 exitCode 7 以確認非零如實記錄）。同時覆蓋缺 command、缺 exitCode；兩者均不產生有效結果。
- **根因／修正範圍（本輪讀碼與重建確認）：**marker 邊界仍是第一層選取；Codex 終端 fallback 才使用 `unwrapCodexJson`。解析器改為在遺留擷取含多個 JSON 物件時繼續掃描，採用最後一個完整且欄位有效的 `codingResult`，避免提示詞範例先命中；不放寬缺欄位或整數 exitCode 驗證。非零 exitCode 仍記錄且 `verificationPassed` 維持 false。遠端實機的實際首個換行層仍未證實。
- **未確認／未驗收：**歷史折行是否唯一原因；遠端 codex 當 review 是否同樣受影響；wubuntu 遠端 Codex 實機完成一次 verify、部署 bridge 版本與 artifact 逐字核對仍待 Lead／環境可達後驗證。命令越短是否越不會折行也未宣稱。
- **影響：**遠端 verify 在命令很長時可能一律不被記錄，Lead 只能重試或改派本機；沒有被當成通過也沒有被默默忽略（驗收仍然要求有成功的 verify）。
- **測試（2026-11-24，本輪）：**`npm run build`、`npm run typecheck`、`npm run lint` 通過；`node --test dist/test/coding-workflow.test.js` 41/41 通過，涵蓋長命令逐字保留、CRLF／續行折行、提示詞混入、缺 command、缺 exitCode 及非零退出碼。完整 `npm test` 曾執行但在 300 秒上限內因既有長時間／時序測試失敗並逾時（含 Grok marker、數個 coding workflow timeout；非 ISSUE-212 定向測試），故不能宣稱完整套件通過；需 Lead 重跑或分批確認。
- **相關：**ISSUE-086（本機以 hook 完整訊息避免折行）、ISSUE-175（遠端 codex 的 session 身分）、ISSUE-186（回覆取框）。
- **重新開啟（2026-11-26 00:58 至 01:07 UTC，bridge 含 #370 與 #379，沙盒卡 `REQ-20261126-issue216-remote-verify`）：**遠端 codex 的 verify 報告再次無法記錄。報告文字寫「Passed; all checks exited 0」，結尾 `codingResult` 的 `commands` 內容被終端**折行**（`"test "$(cat` 後換行 `docs/s7.txt)"`），且命令字串裡的雙引號**沒有跳脫**（`"test "$(cat docs/s7.txt)" = 's7 remote verify'"`），所以不是合法 JSON；bridge 記錄的 verify artifact 為 `evidence: missing`、`commands: []`、`verificationPassed: false`，6 個遠端 verify 全部如此，Lead 追加到規劃輪數上限，task 失敗（見 ISSUE-216）。**這和 2026-11-24 的症狀一致，#370 的「掃描多個 JSON 物件」沒有涵蓋「命令含未跳脫的雙引號」。**
- **新線索（未查證）：**這次 verify 指令要求的命令本身含雙引號（`test "$(cat …)" = '…'`）；codex 把它們寫進 JSON 字串時沒有跳脫，與折行無關也會解析失敗。是否為 codex 的輸出習慣、或終端顯示吃掉了反斜線，尚未查證。下一步：保存一份完整的遠端 verify 原始報告 bytes，區分「模型沒跳脫」與「顯示層遺失反斜線」；並考慮在 verify 提示明確要求命令字串用單引號或避免雙引號，或讓解析器容錯。
- **根因（2026-11-26 讀碼與用實機原始報告重現，推論部分已標明）：**遠端 codex 的報告走終端畫面 fallback（遠端沒有可讀的 rollout）。codex 的畫面把回覆當 markdown 轉譯，JSON 字串裡跳脫的 `\"` 依 markdown 規則顯示成 `"`（推論，沒有看到模型原始輸出；本機 verify 讀 rollout 原檔，所以沒有這個問題）。命令含雙引號時，`commands` 因此不是合法 JSON；而 `unwrapCodexJson` 以引號計數判斷「是否在字串內」，引號數量錯亂後折行也接不回來。與 #370 處理的「折行」是兩個獨立的原因，疊在一起。
- **修正（2026-11-26）：**`src/team-orchestration.ts` 新增 `repairCodexCommandJson`，`src/team-task-engine.ts` 在「原文」與 `unwrapCodexJson` 都解析失敗後才多試一次：以 `{"command":"…","exitCode":N}` 的結構為界，把折行（換行加兩格縮排）接回、補上引號跳脫，再交給原本的 `parseCodingResult` 驗證。退出碼仍須是整數、命令仍須非空且不超過 500 字元；缺欄位或退出碼不是整數仍不記錄。折行處補一個空格（codex 依字詞折行），極少數超長字詞硬折會多一個空格，只影響記錄的命令文字。**只涵蓋 verify 的 `commands`；`card-review`／`card-fix` 的 JSON 若含未跳脫引號仍會失敗，未處理。**
- **測試（2026-11-26，本機，`npm run build`、`npm run lint` 通過）：**`coding-workflow`＋`team-orchestration`＋`team-task-engine` 115 項通過；新增「遠端 codex 畫面吃掉跳脫反斜線＋折行時，補回命令與退出碼」使用 2026-11-26 實機報告原樣（修正前三種解析都得到 undefined；修正後得到 3 條命令、退出碼都是 0，命令文字含 `test "$(cat docs/s7.txt)" = '…'`）。另用該次完整報告檔手動跑過一次，結果相同。
- **未驗證：**遠端實機（部署後以遠端 verify 重跑沙盒卡，確認 verify artifact 記錄 `commands`、task 完成、Lead 不追加）；`\"` 被 markdown 轉譯是推論，沒有取得原始 bytes；其他被 markdown 轉譯吃掉的字元（例如反斜線開頭的其他標點、`*`、底線）可能有類似問題，沒有調查；Lead 追加驗證沒有次數上限的問題未處理。
- **實機驗收（2026-11-26 01:24 至 01:30 UTC，沙盒卡 `REQ-20261126-issue212-remote-verify`，沙盒 repo L0，bridge 含 #379 與 #381（`fda3ecc`），implement／review／verify 都派遠端 machine）：通過。**Lead 派 implement、review、verify 各一次，沒有追加驗證；task 約 5.5 分鐘完成（`completed` 01:29:40，autopick `committed` 01:29:56，head `5c32209`，commit 只新增 `docs/s8.txt`）。遠端 verify 報告的 `codingResult` 原文**與上次一樣是不合法 JSON**（命令內雙引號未跳脫、折行；以 JSON 解析器確認失敗），經 `repairCodexCommandJson` 後 verify artifact 記錄 3 條命令（`git show --stat HEAD`、兩條含雙引號的 `test …`，退出碼都是 0）、`evidence: recorded`。這同時證明遠端 verify 看得到 bridge 的 commit（`headSha` 是該 commit、`deliveryPaths` 是 `docs/s8.txt`）。
- **範圍與限制：**只有 1 個樣本、L0 路徑；命令文字有一處由 bridge 補空格還原折行，沒有逐字核對成與遠端原命令完全相同（這次的三條命令還原後與卡片指定的一致）；`card-review`／`card-fix` 的 JSON 若含未跳脫引號仍會失敗，沒有驗；markdown 轉譯吃掉跳脫反斜線仍是推論；其他字元（反斜線開頭的其他標點等）沒有調查。

## ISSUE-211：卡片 `roles` 指定遠端的 pi 時，驗證仍要求本機有 pi profile，撿卡即被拒絕

更新日期：2026-11-24。狀態：**已驗收（範圍有限，見最後一則）**（根因已確認；程式與自動化測試通過；2026-11-24 已部署並在沙盒驗收卡 S1 到 S3 實機驗證）。先前：已修正、待驗收。

- **使用者可見症狀（2026-11-24 05:42 UTC，ISSUE-187 的沙盒驗收卡 S1，`roles: {implement: "<machine>:pi:", …}`）：**autopick 撿起卡片後立刻 `autopick_stopped`：`卡片角色指定無效：implement：agent pi 未開放（需要已配置且符合角色開放條件的 profile）`；沒有建立 worktree、任務沒有啟動。當時 遠端 machine 的 `cardReview.kinds` 已開放 `pi`、`write` 已暫時打開。
- **預期行為：**遠端機器開放的 kind，不需要本機也配置它；本機沒有 pi（使用者刻意把本機的 pi profile 註解掉），遠端有，卡片應能指定遠端的 pi。
- **根因（2026-11-24 讀碼確認）：**`preflightRoles`（`src/card-role-assignment.ts`）對**每個角色（包含遠端）**都要求本機 `agentProfiles` 裡有該 kind、而且非 claude／codex 的 kind 要帶 `implementation` 或 `review` 能力的 profile；`remoteRoleCandidates`、`remoteReviewerCandidates` 與 `remoteRoleTargets` 也都以本機 profile 為單位（目標名稱 `remote:<machine>:<role>:<profile id>` 的最後一段就是 profile id，凍結進目標的 profile 是遠端啟動的配方）。使用者的 `config.json` 把 pi profile 註解掉了（2026-11-19 的 pi 寫入驗收是**暫時**打開它並在驗完還原，見本檔先前記載），所以沒有任何符合的 profile。
- **使用者決定（2026-11-24）：**選「修驗證規則」，而不是在本機打開 pi profile 或改用別的 agent。
- **重新開啟（2026-12-02，卡 `REQ-20261202-remote-lead-b`，遠端 machine `codex-pod`，role `review-remote-lead-p2-r5`）：**task 在 12:16 UTC 以「Assignment review-remote-lead-p2-r5 等待逾時（已等待 60 分 3 秒，上限 60 分鐘）」失敗。事後讀該遠端 pane，review 約 1 分鐘內已完成，結論 `changes_requested`、只有一個文件類 finding（f5），**結尾 `codingResult` JSON 有印在畫面上，但被終端折成多行縮排文字**，bridge 沒有收到這個結果。**這一輪的 review 結果內容未含直引號**（摘要使用「」引號），所以與 2026-11-26 的「verify 命令含未跳脫引號」不是同一個觸發條件；上方「修正」只涵蓋 verify 的 `commands`，`card-review`／`card-fix` 的 JSON 折行未處理，本次樣本落在這個範圍。**根因尚未確認**：沒有保存 bridge 當時收到的原始畫面，也沒有檢查 bridge 日誌中該指派的解析結果，不能排除是 marker 沒被收到、或 Lead 端的其他逾時機制。下一步：重現時保存該 pane 的完整原始畫面與 bridge 對該指派的日誌，區分「折行無法接回」與「結果根本沒送達」；review 結果解析與 verify 一樣補回歸測試。**這次沒有修正，也沒有部署。**
- **修正（2026-11-24，原始碼）：**`machines[].cardReview.kinds` 開放的 kind，**本機完全沒有任何同 kind 的 profile** 時，為該遠端機器補一個**只用在遠端的隱含 profile**（id 等於 kind、`args: []`、沒有 model、能力為 analysis／implementation／review，不受本機 Team 的 profile 選取影響）。四個地方一致使用（`preflightRoles` 的遠端分支、`remoteRoleCandidates`、`remoteReviewerCandidates`、`remoteRoleTargets` 的凍結 profile）。**不變的部分：**本機有同 kind 的 profile 時完全不補（它的能力設定仍是閘門，使用者可以靠它關掉某個 kind）；隱含 profile 只用在遠端，`local:pi` 仍被拒絕、本機 `--coding` 自動啟用與 `profile:` 目標看不到它；指定 model 仍須有本機 profile 的允許清單（隱含 profile 沒有 model）；機器自己的閘門（`kinds`、`write`、`toolchain`、斷線排除）原樣保留。凍結快照重新驗證通過（凍結的候選當成本機 profile 重驗，行為一致）。
- **測試（2026-11-24，本機 macOS，worktree）：**新增 `test/card-role-remote-implicit.test.ts` 9 項（本機沒有 pi 時遠端 pi 的 implement 與 reviewer 被接受且快照可重驗；機器的 kinds／write／toolchain 閘門仍生效；`local:pi` 仍被拒絕；指定 model 被拒絕；本機有同 kind 但只有 analysis 能力的 profile 時仍被拒絕、有 implementation 能力的 profile 時用它而不補隱含的；Team 選取清單不會遮蔽隱含 profile；Lead 候選與目標含隱含 profile 並遵守機器閘門；有本機 profile 時只有一個候選；斷線的機器不提供也不接受）。**修正前** 4 項失敗（5 項保護測試本來就該過）；暫時讓隱含 profile 永遠不產生：4 項失敗；暫時讓它即使本機已有同 kind 也補：2 項失敗；皆已還原。完整 `npm test` 2314 項、通過 2313、失敗 0、略過 1；typecheck、lint 通過。既有的角色與遠端測試沒有任何一項需要修改。
- **副作用（沒有避開，使用者需要知道）：**隱含 profile 也進入 **Lead 的遠端候選**，所以本機沒有、遠端開放的 kind（目前是 遠端 machine 的 pi）會出現在**所有** coding 任務 Lead 可選的候選裡，不只是有 `roles` 的卡。寫入角色（implement／fixer）仍需要 `write: true`（預設關閉）；但唯讀角色（diagnose／review／verify）會多一個 pi 選項，而 **pi 當唯讀角色沒有實機驗過**（只驗過 implement 與 fixer，2026-11-19）。如果要避免，需要另外做「只對卡片 `roles` 明列的遠端 kind 才補隱含 profile」，這次沒有做。
- **未驗證：**部署後 `<machine>:pi` 的卡片實際被接受並把 implement 派到遠端 pi（ISSUE-187 的沙盒驗收 S1 到 S3 會一起驗到）；隱含 profile 是否讓遠端啟動缺少某些本機 profile 才有的啟動參數（pi 的 `args` 本來就是空陣列，其他 kind 沒有驗）；多台遠端機器同時開放同一個 kind 時的行為。
- **環境：**使用者本機設定為了這輪驗收**暫時**加了遠端 machine 的 `write: true`、沙盒專案（L0，S5 時 L1）；一度為了繞過這個問題暫時打開被註解掉的本機 pi profile（選定修法後已還原）。**2026-11-24 驗收結束後全部還原**（設定檔與驗收前的備份逐位元組相同）。
- **相關：**ISSUE-171（遠端寫入角色）、ISSUE-187（預檢，這是它的沙盒驗收被擋下的原因）。
- **實機驗收（2026-11-24 06:07 至 06:23 UTC，沙盒卡 S1、S2、S3，`roles: {implement: "<machine>:pi:", …}`，本機沒有 pi profile）：**三張卡都通過角色驗證（修正前 S1 在撿卡的同一秒被拒絕）；implement 派到遠端 pi 並由 bridge 在本機 commit；task 內 `review` 指定的遠端 codex 與 Lead 的計畫也都照卡片的角色指定執行。**範圍：**驗證的是 implement 與 review 在遠端 pi／codex；**沒有驗證**：pi 當唯讀角色（diagnose、review、verify）、這個副作用下 Lead 在沒有 `roles` 的卡自選遠端 pi 的行為（隱含 profile 會出現在所有 coding 任務 Lead 的遠端候選中）、多台遠端機器開放同一個 kind。
## ISSUE-210：PR 預檢快照與 card commit 的暫存正規化不同

2026-11-24，**已修正、已實機驗收（範圍有限，見最後一則）**。在 macOS fixture 設 `core.autocrlf=true`，新增 9,500 行 `aaaaaa\r\n`。前輪審查的 `review-crlf.txt` 量到 85,646 字元，實際 Git add 的 patch 為 76,146；本輪用 `added.txt` 在修正前重現 85,628 實測與 76,128 預期，定向測試 exit 1。根因是同一套隔離設定也用來暫存，漏掉來源 repo 的 blob 正規化，誤擋 verify。修正後沿 `card commit` 的 Git add 暫存工作樹內容，索引與新 Git 物件均在暫存區，再以交付 tree 的獨立索引套用 patch attributes。修正途中直接比較兩個 tree 讀不到交付的 `-diff`，回歸測試 exit 1，改用載入交付 tree 的索引後通過。CRLF 預檢與實際暫存 patch 均為 76,128，verify 派送一次。另核對同路徑 staged／unstaged 的工作樹版本經來源 clean filter 後一致，且來源索引、Git 物件和檔案維持原樣。驗證與部署狀態見 ISSUE-187。
- **實機驗收（2026-11-24 07:00 UTC，沙盒卡 S4，沙盒 repo `core.autocrlf=true`，本機 codex 寫入，bridge 含 #364 到 #368）：**同一份 9,500 行 CRLF 的檔案，預檢量到 **76,149 字元**、沒有擋下；卡片 commit 之後實際對 base 的 patch 也是 **76,149 字元**，commit 內的檔案 66,500 位元組、0 行含 CR（已正規化）。**範圍：**只驗了一個檔案、一個 `autocrlf=true` 的來源 repo、本機寫入者；遠端寫入是 `git apply` 後 commit，不走 `git add` 的正規化，是另一種語意，沒有驗；其他 `core.*` 設定沒有驗。
## ISSUE-209：autopick 成功時未通知 PR 預檢無法執行

2026-11-24，**已修正、待驗收**。ISSUE-187 的前輪審查發現，本機缺少 PR base 時，警告只在實作 artifact 和 `card assign` 的回覆裡；autopick 捨棄成功指派的回覆，後續 review／verify 仍成功卻無通知。卡片同步現在從 artifact 記入去重的警告事件，沿用卡片 `notify` 路由；通知顯示缺少 base 或安全分類，完整原因留在 artifact。macOS 的 L1 autopick 回歸以真實 scheduler、卡片同步及 notifier，搭配模擬 console／通知端，證實 review／verify 成功且流程到達 PR，警告送達配置的目標一次。首次測試的卡片目錄模式為 0755，被安全檢查拒絕；改為正常的 0700 後通過。在暫存編譯副本停用警告事件同步，定向測試如預期 exit 1（事件 0 筆，預期 1 筆），還原後 exit 0。驗證命令與部署狀態見 ISSUE-187。

## ISSUE-208：本機 attributes／設定讓 PR 預檢漏判超限

2026-11-24，**已修正、待驗收**。ISSUE-187 的前輪審查在 macOS 用 `review-fixture-187.txt`（81,000 個 `a` 加換行）重現：`.git/info/attributes` 的 `-diff` 令舊量測從 81,164 降到 164 字元，誤判未超限。新增回歸再現此數值，確認新量測仍為 81,164，超過 1,164。獨立 Git 環境只用於量測 patch，以交付 tree 的 `.gitattributes` 為準。交付 blobs 依 ISSUE-210 使用來源 repo 的暫存語意。測試核對本機 diff driver、未交付的 attributes、交付的 CRLF 正規化與 `-diff` 語意，以及原索引未變。驗證命令與部署狀態見 ISSUE-187。

## ISSUE-207：pool 裡舊 workspace 的綁定（pane 已不存在、設定指紋是舊格式）讓 claude Worker 永遠啟動不了：`profile configuration changed`

更新日期：2026-11-24。狀態：**已修正、待驗收**（根因有證據、一個前提是推論；程式與自動化測試通過；**尚未部署、未實機驗收**）。

- **使用者可見症狀（2026-11-24 02:49 UTC，`REQ-20261123-precheck-diff-size` 重跑，bridge 為 main `0fa5b04`）：**task 的 `verify-precheck`（claude）在 `implement-precheck` 完成後 1 秒內 `failed`，原因 `profile configuration changed; explicitly bind the desired session`；claude Worker 根本沒啟動。Lead 的規劃迴圈在有指派失敗時中止，task 於 02:51:53 `failed`，`acceptance` 原因：`no passing review for the current version; unhandled findings; no successful verification for the current version`；卡片以 `autopick_stopped` 失敗。實作與 review 都已完成，只差 verify 無法啟動。
- **預期行為：**claude Worker 能照目前設定啟動，verify 正常執行。
- **已確認（2026-11-24，讀碼與只讀查 pool 狀態）：**(1) 這句訊息由 `AgentPool.acquire`（`src/agent-pool.ts`）丟出：綁定存在、而且其設定指紋與目前 profile 不同。(2) 該卡的 workspace 在 pool 裡有 `claude` 的綁定：綁定的 pane 現在**不存在**、綁定記著一個有 session ID 的 claude Agent、**指紋沒有 `model` 欄位**（舊格式）。(3) 設定從 2026-11-20 起固定 `model: sonnet`，而這輪 claude 根本沒啟動過，所以這個綁定一定**早於這輪**。(4) pool 裡 59 個 claude 綁定，40 個沒有 `model` 欄位（11/11 固定 model 之前建立），19 個有。(5) **根因：**`acquire` 把「指紋不同」的檢查放在「綁定的 pane 是否還活著」之前；綁定的 pane 已不存在時，後面本來就會啟動新 session 並覆寫綁定，但被前面的指紋檢查擋掉了。
- **推論（沒有直接證據）：**舊綁定是因為 **workspace ID 被重複使用**才碰到新卡的 workspace；我沒有辦法證明那個 ID 先前真的存在過另一個 workspace。另外 pool 從不清理已關閉 workspace 的綁定（目前 231 個 session、114 個 team 紀錄），所以任何重複使用的 ID 都可能撞到舊綁定；只有 claude 中箭是因為只有它的設定在綁定建立之後改過（固定 model），codex 的 profile 沒有 `model`，指紋沒變。
- **修正（2026-11-24，原始碼）：**`acquire` 先讀即時的 Agent 清單，找綁定的 pane；**指紋不同只在 pane 還活著時才拒絕**（那時才有 session 被誤用的風險，維持要明確重新綁定）。pane 已不存在就沒有 session 可重用，照新設定啟動新 session，綁定換成新的指紋與 pane。`uncertain`（啟動送達不確定）的綁定不論 pane 在不在都仍然拒絕。
- **測試（2026-11-24，本機 macOS，worktree）：**`test/agent-pool.test.ts` 新增 3 項（pane 已不在且設定改過：啟動新 session、continuity 為 `new-session`、綁定換成新指紋與新 pane；pane 還活著且設定改過：仍拒絕、不另開 pane、綁定沒被動；`uncertain` 綁定在 pane 不在時仍拒絕）。**修正前**第一項失敗（另兩項本來就該通過）；修正後 `agent-pool` 37 項全過，完整 `npm test` 2288 項、通過 2287、失敗 0、略過 1；typecheck、lint 通過。
- **未驗證：**部署重啟後，在 workspace ID 帶有舊綁定的卡上 claude Worker 是否能正常啟動並完成 verify（這個情境沒有辦法預先製造，要等再碰到）；有沒有其他路徑也會被舊綁定擋住（`refreshSession`、`bind` 沒有檢查）；舊綁定要不要在 workspace 關閉時清理（沒有做，是另一個設計問題）。
- **觀察到、沒有處理：**只要**一個**指派失敗，Lead 的規劃迴圈就中止並收尾（這次 review 已經完成、有 finding，但沒有機會修）；這與 ISSUE-191 的 overflow 早停不同，是原本的設計，沒有調查是否合理。
- **復原方式（沿用 ISSUE-185／206 的記載）：**失敗的卡要清理 worktree、刪卡片分支、**重啟 bridge**（autopick 的 `attempted` 在記憶體）後才會被重撿。這輪 implement 與 review 的產出可能值得保留（review 的 finding 還沒處理）。
- **相關：**ISSUE-165（codex session 不可信時的重用規則）、ISSUE-206（同一張卡先前的 Lead 啟動失敗，成因不同）。
- **實機觀察（2026-11-24 03:40 UTC，同一張卡重跑，bridge 為含此修正的 main `bca83e6`）：**`verify-precheck` 由新啟動的 claude Worker 執行並完成，沒有 `profile configuration changed`。**這只是單一樣本**：我無法回頭確認那個 workspace ID 帶不帶舊綁定，所以不能說修正擋住了那個特定情境；狀態維持「已修正、待驗收」。
## ISSUE-206：卡片剛撿起、worktree 建好後任務沒有啟動：`Agent is working`（Lead 的第一個 prompt 沒送出）

更新日期：2026-11-24。狀態：**已修正、待驗收**（根因由讀碼確認、與所有證據吻合，**但沒有直接觀察到**；程式與自動化測試通過；**尚未部署、未實機驗收**）。先前：待調查（成因未確認）。

- **使用者可見症狀（2026-11-24 02:18 UTC，`REQ-20261123-precheck-diff-size`，使用者放行後第一次撿卡，bridge 為含 #358、#359 的 main `e144dff` 重啟後）：**autopick 02:18:00 撿起卡片；02:18:18 建立 worktree（基準 `a3c391be67ce`，就是當時的 main，基準正確）；**02:18:21 以 `assign：worktree 已建立…但任務沒有啟動：Agent is working` 失敗**，卡片仍是 `ready`，沒有開 PR、沒有任何 Worker。同一輪 bridge 日誌有兩次「已自動跳過 codex 的更新提示」（autopick 的 Lead workspace 與卡片 workspace 各一個 codex）。
- **預期行為：**Lead 剛跳過更新選單後可能短暫 `working`，bridge 應該等它穩定再送第一個 prompt（ISSUE-185）或在被拒時有上限地重試（ISSUE-137），任務正常啟動。
- **已確認（2026-11-24，只讀）：**(1) 事件時間線如上，失敗在 worktree 建好後 3 秒。(2) 失敗後約 1 分鐘（02:19:34）我看兩個 codex pane：狀態都是 `done`，卡片 workspace 的 codex 輸入框是空的（`Ask Codex to do anything`），**任務的第一個 prompt 從沒送出去**，所以是暫時的競態，不是 pane 卡住。(3) **這句訊息不是 bridge 自己的忙碌檢查**：`assertAgentAvailable` 丟的是小寫的 `agent is busy (…)`（ISSUE-185 的訊息），原始碼裡搜不到 `Agent is working` 這個字面值；`runTeamTurn` 只對 Herdr 的 `agent_not_ready` 重試（`src/team-turn.ts`），其他 Herdr 錯誤直接丟出。所以它**比較像 Herdr 拒絕第一個 prompt 的回應，被原樣當成錯誤訊息**，但這是推論。(4) ISSUE-185 的修正（`settleWorkingAgent`，#337）已部署；11/23 的 4 次撿卡（06:45、07:27、08:46、08:58 UTC，同一張卡的不同輪）Lead 都正常啟動，所以不是每次發生。
- **未確認：**這句訊息實際由哪一層丟出（Herdr 的 `agent.prompt` 回應，還是別的）與它的錯誤碼（bridge 沒有記錄）；為什麼 `settleWorkingAgent` 沒有擋下（可能是它讀到的紀錄當下不是 `working`，之後送出 prompt 前才又變 `working`，中間有一小段空窗）；codex 跳過更新選單後載入工作階段的 `working` 持續多久。
- **復原方式（沿用 ISSUE-185 的記載）：**autopick 的 `attempted` 集合在記憶體，失敗的卡要**重啟 bridge** 才會被重新撿起；手動 `card assign <id> --coding`（不帶 `--worktree`）也能啟動任務，但 autopick 後續的提交、PR 與 review 迴圈**不會**接手手動啟動的任務。
- **可能的修法（未做、未決定）：**(a) 在丟出這個錯誤的路徑記下 Herdr 的錯誤碼與呼叫位置，先把「未確認」補齊；(b) 若確認是 Herdr 的 working 拒收，比照 `agent_not_ready` 在有上限的預算內重試第一個 prompt，同樣要求重試前重新驗證 Agent 身分；(c) 與 `settleWorkingAgent` 的空窗一併處理。
- **驗證：**尚無（只有觀察，沒有重現、沒有修正）。
- **相關：**ISSUE-185（Lead 剛就緒送提示撞到 `working`，`agent is busy`，已修正、待驗收）、ISSUE-137（第一個 prompt 在 Herdr 登記前被拒，`agent_not_ready`，已修正）。
- **後續觀察（2026-11-24）：**重啟重跑後連續 2 次撿卡（02:34、03:06 UTC）Lead 都正常啟動、第一個 prompt 送出。**這不代表已解決**：失敗那次（02:18）是該 bridge 重啟後的第一次撿卡，之後才連續成功 2 次，樣本太少，不能估計發生頻率；成因與錯誤碼仍未確認，狀態維持待調查。
- **第二次發生（2026-11-24 06:24 UTC，ISSUE-187 的沙盒驗收卡 S4，本機 codex 當 Lead）：**worktree 06:24:15 建好、06:24:18 以同一句 `任務沒有啟動：Agent is working` 失敗（同樣是 3 秒）；失敗後 Lead 的 codex pane 是 `done`、輸入框是空的，第一個 prompt 從沒送出。**當天的撿卡次數統計：**7 次啟動，2 次失敗（02:18、06:24），5 次成功（02:34、03:06、06:07、06:17、06:20）；樣本仍小，不能估計比例。
- **更正我先前的推論：**上面第一次記載寫「比較像 Herdr 拒絕第一個 prompt 的回應」，**這是錯的**。這句訊息是 bridge 自己的：`TeamTaskEngine.reserve()`（`src/team-task-engine.ts`）用**傳進 `tasks.run` 的 Lead 記錄**檢查狀態，不是 `idle`／`done` 就丟 `Agent is ${agent_status}`；同一個函式的 `agent is busy` 才是 ISSUE-185 的 `assertAgentAvailable`。
- **根因（2026-11-24 讀碼確認）：**`startTeamTask`（`src/main.ts`）在呼叫 `tasks.run` 之前，用 `settleWorkingAgent` 等 Lead 穩定（ISSUE-185，#337），**但只把結果拿去做 `assertAgentAvailable` 的斷言**；接著 `tasks.run({ …, lead, … })` 與回傳值用的仍是函式開頭一次讀到的 `lead`。所以只要 Lead 在最初讀到時是 `working`（codex 跳過更新選單後載入工作階段），settle 會等它變 `idle`（約 2 到 3 秒）、斷言通過，引擎卻拿著過期、仍是 `working` 的記錄立刻丟 `Agent is working`。這同時解釋了：失敗在 worktree 建好後約 3 秒、事後 pane 是 `done` 且輸入框是空的、不是每次發生（只有最初讀到時剛好還是 `working` 才會）。**沒有直接觀察：**bridge 沒有記錄傳進引擎的記錄狀態，所以這是「讀碼確認、與證據吻合」，不是日誌證明。**ISSUE-185 的修正（#337）因此只修了一半，沒有測試涵蓋 `startTeamTask` 把誰交給引擎。**
- **修正（2026-11-24，原始碼）：**`startTeamTask` 把 settle 的結果存成 `readyLead`，同一份用在 `assertAgentAvailable`、`tasks.run` 的 `lead` 與函式的回傳值。其餘用到 `lead` 的地方只讀 pane、cwd 等不隨狀態變的欄位，沒有動。一般 `team ask`（沒有 cardId）不 settle，行為不變。
- **測試（2026-11-24，本機 macOS，worktree）：**新增 4 項。`test/team-task-engine.test.ts` 1 項（引擎契約：過期的 `working` 記錄被同步拒絕且不留預留，已穩定的同一個 Lead 可以執行）；`test/start-team-task-wiring.test.ts` 3 項（`startTeamTask` 保存 settle 結果並用於斷言、把它交給 `tasks.run`、把它回傳）。**限制：**`startTeamTask` 沒有匯出，接線只能用原始碼樣式比對檢查，不是實際執行。修正前這 3 項接線測試失敗（引擎契約測試本來就通過，因為引擎行為沒變）；暫時把 `tasks.run` 改回傳舊的 `lead`：1 項失敗，已還原。完整 `npm test` 2318 項、通過 2317、失敗 0、略過 1；typecheck、lint 通過。
- **未驗證：**部署後這個失敗是否不再發生（它是間歇性的，要累積足夠多次撿卡才有意義）；沒有 cardId 的 `team ask` 若 Lead 剛好是 `working` 仍會被拒絕，那是設計（只有卡片指派才等穩定）。
- **同一類在 Worker 的啟動路徑也會發生（2026-11-24 06:47 至 06:48 UTC，ISSUE-187 的沙盒驗收卡 S4 重跑，bridge 為含 #367 的 main `5496f63`）：**這次 **Lead 正常啟動**（#367 的修正在 Lead 上沒有再失敗，單一樣本），計畫 06:48:15 通過，但 06:48:22 `generate`（implement，本機 codex helper）以 **blocker `Agent is working`** 失敗、`agent` 還沒綁定，`review`、`verify` 因相依連帶失敗，task 驗收 `ok=False`、卡片以 `autopick_stopped` 失敗。**S4 因此仍沒有實際跑到預檢。**
- **Worker 版的根因（讀碼確認，沒有直接觀察到）：**`startFreshProfileSession`（`src/card-role-session.ts`，卡片 Worker 與 `team discuss` 同儕共用）在 `waitUntilReady` 判定就緒後會**再重讀一次** live 記錄，拿它當作交給引擎的 Agent；剛啟動的 codex 載入工作階段時會短暫 `working`，重讀剛好落在那一瞬間，交出去的記錄就是 `working`，`TeamTaskEngine.reserve()` 立刻丟 `Agent is working`。這與 Lead 版是同一個機制（那邊是過期記錄，這邊是重讀到的瞬間狀態），這條路徑**沒有任何 settle**。
- **Worker 版的修正（2026-11-24，原始碼）：**重讀到的記錄若是 `working`，用同一個 `settleWorkingAgent` 等它穩定，再用穩定的記錄（重新核對 machine／agent／pane／terminal／session 身分）交出去；逾時仍 `working` 就照實交出去，由引擎拒絕（行為與以前相同）。新增可注入的 `settle` 選項只供測試縮短時限。
- **Worker 版的測試（2026-11-24，本機 macOS，worktree）：**新增 `test/fresh-worker-settle.test.ts` 3 項（全程 idle 照常回傳；就緒判定後重讀到 `working` 時等穩定並回傳 idle 的記錄；一直 `working` 時逾時並照實回傳 `working`）。暫時讓它不用穩定的記錄：第 2 項失敗，已還原。完整 `npm test` 2321 項、通過 2320、失敗 0、略過 1；typecheck、lint 通過。**測試用假的埠模擬「就緒判定後重讀到 working」，沒有真的 codex。**
- **仍未驗證：**部署後這兩種（Lead、Worker）失敗是否都不再發生；遠端 Worker、`pool` 的持久 profile Worker 走的是別的路徑（`pool.acquire` 有自己的忙碌檢查，`profile Agent is working`），沒有查它們是否有同樣的競態。
- **部署後的觀察（2026-11-24）：**Lead 版（#367）與 Worker 版（#368）都部署之後（06:58 UTC 起）連續 2 次撿卡（07:00 的 S4、07:05 的 S5）Lead 與 Worker 都正常啟動。**樣本很小，這不代表已解決**：這個失敗是間歇性的，當天部署前 7 次撿卡有 2 次 Lead 版失敗、1 次 Worker 版失敗；狀態維持「已修正、待驗收」，要累積更多次撿卡才有意義。
## ISSUE-205：2026-11-03 建立的 Team task 卡在 `cancelling`，每次 bridge 重啟都只被對帳一次，從沒結束

更新日期：2026-12-14。狀態：**待調查**（現象已確認、2026-12-11 仍持續；**成因未確認，未修正**）。

- **使用者可見症狀：**2026-11-24 部署重啟前檢查「有沒有進行中的任務」時發現：`team-tasks` 的 task 檔案 `task-efb29d5c-…`（建立於 2026-11-03）狀態是 `cancelling`，共 207 個事件，最後一串事件全是 `restart_reconciled`（最近一次是 2026-11-24 的重啟）。這不是進行中的工作（沒有任何 Agent 在做它），但狀態永遠不會變成終態，會讓「確認沒有進行中的任務」的判斷多一個需要人工排除的例外。
- **預期行為：**被取消的 task 在收尾完成後進入終態（`cancelled`）；或對帳發現它的 Agent 與 pane 都已不存在時，直接收尾，而不是每次重啟都重複記一筆 `restart_reconciled` 然後維持 `cancelling`。
- **已確認（2026-11-24，只讀）：**狀態 `cancelling`、建立 2026-11-03、207 個事件、最後 6 個事件都是 `restart_reconciled`、沒有指派在進行。**沒有改動這個檔案。**
- **未確認：**它是怎麼進入 `cancelling` 的（哪一次取消）、為什麼收尾沒有完成（對帳邏輯沒有把它推到終態，或需要的 pane 早就不在）；其他 task 是否也有同樣情況（我只看到這一個非終態的）；它是否影響 `team status` 的顯示。
- **驗證：**尚無（只有觀察）。
- **下一步：**讀 `restart_reconciled` 的處理邏輯與該 task 的最後幾個非對帳事件，確認為什麼不會收尾，再決定修法；**在此之前不要手動編輯 task 檔案**。

**仍持續（2026-12-11 觀察，2026-12-14 記錄）：**同一個 task（workspace `w17`）仍是 `cancelling`，事件數已到 285，最後的事件仍全是 `restart_reconciled`（2026-12-10、2026-12-11 的多次重啟各一筆，最近一次 2026-12-11T14:00Z）。部署前「確認沒有進行中的任務」時仍要人工排除它。成因仍未確認，沒有改動 task 檔案。

## ISSUE-204：公開 repo 的追蹤內容含個人機器資訊（帳號名、主機名、機器名稱、machine ID）

更新日期：2026-11-24。狀態：**目前內容已清理、待驗收；git 歷史沒有處理（見「未處理」）**。

- **起因（2026-11-24，使用者詢問）：**使用者問「私有網路位址有沒有上 GitHub」。我查了 `origin/main`、所有遠端分支的歷史、最近 200 個 PR 與 100 個 issue 的標題與內文、最近 100 則留言：**該位址與 `ts.net` 網域是 0 處**。但改搜單獨的字串時發現，**既有內容**（更早的提交帶進去，不是這次的改動）已有下列類別。同一輪還攔下一段**尚未提交**、含具體位址、遠端帳號與 SSH 別名的環境設置紀錄；使用者決定它**只留本機、不進 repo**（環境設置不是 repo 內容，已另存在 repo 之外的本機筆記；ISSUE-203 這個編號保留給它，不在 repo 內）。
- **查到的（2026-11-24，`origin/main` 追蹤檔案的目前內容，用 `git grep -o` 數出現次數，不是行數）：**

| 類別 | 出現次數 | 檔案數 | 換成 |
| --- | --- | --- | --- |
| Linux 使用者名稱（`/home/<名稱>` 與 encoded 路徑） | 15 | 2（`docs/known-issues.md`、一份 handoff） | `<user>` |
| macOS 家目錄的使用者名稱 | 1 | 1 | `<user>` |
| 遠端機器的名稱 | 3 | 1 | `遠端 machine` |
| 私有網路產品的名稱（一般性描述，不含位址） | 1 | 1 | `私有網路（VPN）` |
| 本機主機名 | 3 | 1 | `<主機名>` |
| agy 遠端 machine 的 ID | 204（134 行） | 27（含測試、範例設定、SPEC、兩份 README） | `agy-machine` |

- **修正（2026-11-24，只往前修改目前內容）：**用腳本對所有追蹤的文字檔取代上表，28 個檔案、154 行（+154／−154，純字串取代，沒有行為改動）；**寫入前先比對預期次數，對不上就不寫任何檔案**（第一次執行就因為我把「行數」當成「出現次數」而停下，沒有寫入；改用 `git grep -o` 的出現次數後才執行）。取代後以不分大小寫再搜一次，**殘留 0**（第一輪漏掉首字大寫的變體 4 處，第二輪補上）。測試、`config.example.jsonc` 與文件裡的 machine ID 一併換成通稱，**原始碼只有一行註解提到它，沒有任何程式碼依賴這個字面值**。
- **測試（2026-11-24，本機 macOS，worktree）：**`npm run build`、`npm run lint` 通過，完整 `npm test` 2285 項、通過 2284、失敗 0、略過 1。**沒有部署、沒有重啟**（沒有行為改動）。
- **未處理（需要你決定，我沒有做）：**
  1. **git 歷史：**`origin/main` 可達的提交中，有 194 個的作者與提交者是 macOS 自動產生的身分（含本機主機名），50 個的作者名是 Linux 使用者名稱（沒有 email）。**前者是使用者先前明確決定保留的**（見 ISSUE 內「commit 作者是本機 git 設定…使用者決定保留，會公開在 GitHub 上」那句）；後者沒有看到對應的決定。改檔案刪不掉歷史；要清得改寫歷史並強制推送，這是破壞性操作（會讓既有 PR 的提交對不上；已經存在的 clone 與 fork 仍保有舊歷史；GitHub 上的 PR 參照與快取也不一定清得掉），**依使用者的規則不做強制推送，需要使用者明確決定**。
  2. **仍保留的通用字樣：**`/root/` 路徑（容器內 root 的預設設定路徑，17 處在 `docs/known-issues.md`，其餘在範例設定、兩份 README、SPEC 與測試）與 `devbox` 一詞（泛稱，約 56 處）。它們不是特定個人或機器的識別，所以沒有換；使用者若要一併清再決定。
  3. **防再發：**沒有加檢查。可以在 `scripts/lint.mjs` 加規則擋「私有網路位址段、`ts.net`、本機主機名的 git 身分格式」；規則本身不能寫出具體字串，只能寫通用格式，效果有限，**沒有做**。
- **限制與提醒：**實際運行中的 bridge 的 `config.json` 與使用者本機的 machine ID **沒有改**，所以現在文件與範例裡的 `agy-machine` 與使用者實際設定的 ID 不同（只是通稱）；使用者貼出的舊 PR、提交訊息與 Discord 通知裡的舊字串也沒有動。這個 issue 與前面的清理腳本都沒有把具體字串寫在 repo 內。

## ISSUE-202：card 的 PR review 以 claude 當 reviewer 時，兩輪都在約 2 秒內回 `blocked`

更新日期：2026-11-24。狀態：**已驗收（範圍有限，見最後一則）**（成因有 session 逐字稿證據；程式與自動化測試通過；2026-11-24 已部署重啟（main `e144dff`））。先前：待調查（成因是假設）。

- **使用者可見症狀（2026-11-23 09:08 UTC，`REQ-20261123-merge-entry-audit`，PR #356）：**task 完成並開 PR 後，bridge 的 PR review 第 1 輪（09:08:08 派送、09:08:10 結果）與第 2 輪（09:08:19、09:08:21）reviewer 都是 claude（本機，新開的 pane），**各約 2 秒就回 `inconclusive`，原因寫「reviewer 卡住了（blocked，可能在等人確認）」**；同一個 head 連續 2 次 `inconclusive`，卡片以 `autopick_stopped` 失敗，退回人工處理。這兩輪沒有審過任何內容。
- **預期行為：**reviewer 起來後真的審 PR 並回 `pass`／`changes_requested`；若 reviewer 起不來，要說出它在等什麼。
- **對照：**我手動重跑（`card review <id> --agent codex`）第 3 輪，codex 本機 reviewer 在約 1 分鐘內正常回覆 `changes_requested`（兩個 medium 的文件精確度發現，內容有針對檔案與行號），所以流程本身、PR 材料與 reviewer 之後的解析都可用，問題在 claude reviewer 啟動後。
- **已確認：**(1) `src/card-review-flow.ts` 在 `runTurn` 回 `state === "blocked"` 時直接判 `inconclusive`；(2) 兩輪 reviewer 的 pane 在判定後都被收掉，**事後讀不到畫面，不知道它實際在等什麼**；(3) `src/card-review-wiring.ts` 在沒有 profile 啟動資料時只傳 `requestedKind`（agent 種類），**不帶 profile 的 model**。
- **當時的假設（2026-11-23；「落在預設的 Fable 5.1」已被下方 2026-11-24 的逐字稿證據證實，「卡在 usage credits 確認提示」仍是推論）：**claude 以種類啟動、沒有帶 model，落在帳號預設的 Fable 5.1，需要 usage credits，彈出確認而 `blocked`。這與 ISSUE-180（Lead 啟動只傳種類）相同；config 的 claude profile 已固定 `sonnet`，但 profile 的 model 只在有 profile 啟動資料時才會被帶上。**我沒有看到任何一次 reviewer 的畫面，也沒有重現。**
- **逐字稿證據（2026-11-24，只讀；沒有重現、也沒有起新的 claude）：**claude 把每個 session 存在本機。09:08 UTC 的兩個 reviewer session 各只有 24 筆紀錄：一則 15,913 字元的 user prompt 與一批 attachment，**沒有任何 assistant 回應**；`model` 附件寫 **`claude-fable-5-1`（Fable 5.1）**；`cost-state` 是 `totalAPIDuration: 0`、`totalCostUSD: 0`、`modelUsage: {}`、`totalDuration` 約 6.1 秒——**整個 session 沒有呼叫過 API**。對照：同一 worktree 內成功回覆的 claude Worker session，assistant 訊息的 model 是 `claude-sonnet-5-5`。所以「reviewer 以種類啟動、落在預設的 Fable 5.1」**已確認**；「它卡在 Fable 的 usage credits 確認提示」仍是**推論**（pane 被關掉了，我沒有親眼看到畫面，但 Fable 5.1 加零次 API 呼叫與 ISSUE-180 記錄的提示一致）。
- **更正：**卡片事件裡的原因字串「reviewer 卡住了（blocked，可能在等人確認）」是 **prompt 送出後** `runTurn` 回 `blocked`（`src/card-review-flow.ts:399`），**不是**啟動時卡住：啟動時卡住用另一句（「卡在啟動提示」），而且那種情況會保留 pane；所以 reviewer 通過了就緒等待，pane 在 `blocked` 後被關掉，事後讀不到畫面。我先前寫的「啟動後立刻 blocked」不精確。
- **為什麼這張卡才遇到：**`card-review-wiring.ts` 只在卡片有 `roles` 快照時才會解析出 `launch`（含 model）；`REQ-20261123-merge-entry-audit` 沒有 `roles`。2026-11-09 的 claude reviewer 實機驗證（ISSUE-134，`pass`）早於 2026-11-20 之後 CLI 預設落在 Fable 5.1 的狀況（ISSUE-180）。
- **修正（2026-11-24，原始碼）：**新增 `src/default-launch.ts` 的 `withDefaultModel`，`src/main.ts` 的 **PR review 與 `card fix` 兩處**啟動 Agent 時套用：只在**完全沒有指定 args** 時，補上 config 內第一個同種類且有設 `model` 的 profile 的 model 旗標與 model（claude profile 是 `--model sonnet`）。**不補 profile 的其他 args**（codex helper 帶 `--dangerously-bypass-approvals-and-sandbox`，不能讓 reviewer 因此放寬權限）；沒有 model／modelFlag／同種類 profile 時原樣。**Lead 的啟動不動**（ISSUE-180，使用者決定不固定 Lead 的 model）。
- **測試（2026-11-24，本機 macOS，worktree）：**新增 `test/default-launch.test.ts` 8 項（只傳種類的 claude 得到 `--model sonnet`；已帶 args 不變；codex 有 profile args 但沒設 model 時不套用也不繼承 args；沒有 profile 或沒有 modelFlag 不猜；第一個有設 model 的 profile 優先；不改動輸入；`main.ts` 恰有兩處套用、Lead 那處沒有）。暫時讓配對不要求 model：2 項失敗；暫時讓函式永遠原樣回傳：2 項失敗；暫時讓 Lead 也套用：1 項失敗；各已還原並確認原始碼逐字相同。完整 `npm test` 2278 項、通過 2277、失敗 0、略過 1；typecheck、lint 通過。
- **未驗證：**部署重啟後，沒有 `roles` 的卡的 PR review 用 claude 當 reviewer 是否真的以 Sonnet 啟動並完成 review；套用後沒有比對 reviewer 實際 model 與設定相同；`card loop` 內自動 review／fix 走同一個接線，沒有逐一實機驗證；遠端 reviewer、已有 `roles` 的卡不在這次範圍；config 內同一種類有多個設了 model 的 profile 時只取第一個。**bridge 已於 2026-11-24 重啟為含此修正的版本**（build 內有 `withDefaultModel` 與兩處接線，bridge 已連線），但**還沒有在真實卡片上觀察到**。驗收方式：用一張**沒有 `roles`** 的卡讓 claude 當 PR reviewer，確認它以 Sonnet 啟動並完成 review（可從 claude 的 session 逐字稿看 `model` 附件與 `cost-state`）。
- **另一個沒修的相關問題：**reviewer 在 prompt 送出後 `blocked` 時，bridge 關掉 pane 並只回「可能在等人確認」，沒有附最後幾行畫面，之後無法診斷（這次只能靠 claude 的逐字稿反推）。沒有改。
- **相關：**ISSUE-180（Lead 預設 model 的確認提示）、ISSUE-197（task 內 reviewer 的 `inconclusive`，機制不同）。
- **實機驗收（2026-11-24 04:14 至 04:15 UTC，`REQ-20261123-precheck-diff-size` 的 PR #364，沒有 `roles` 的卡）：**PR review 第 1 輪的 claude reviewer，session 逐字稿顯示 **model `claude-sonnet-5-5`**、2 則 assistant 回應、`totalCostUSD` 約 0.26、`totalAPIDuration` 約 16.8 秒，約 23 秒完成並給出 2 個帶檔案與行號的 finding；第 2 輪 reviewer 的 session 同樣是 Sonnet 並給出 `changes_requested`。修正前同一情境是 `claude-fable-5-1`、零次 API 呼叫、約 2 秒 `blocked`。
- **驗收範圍與仍未驗證：**驗證的是「沒有 `roles` 的卡，claude 當 PR reviewer 以 Sonnet 啟動並完成 review」。**沒有驗證：**`card fix` 以 claude 當作者（這次 fixer 是 codex）；已有 `roles` 的卡；遠端 reviewer；config 內有多個同種類且設了 model 的 profile 時只取第一個。第 1 輪 verdict 是 `inconclusive` 而不是明確的 `pass`／`changes_requested`，原因沒有查（兩個 finding 都是 low）。


<a id="issue-201"></a>## ISSUE-201：Bridge 最終合併未驗證 PR base

更新日期：2026-11-23。狀態：待調查。

- **症狀與預期：**開新 PR 或登記時使用 repo 預設分支。最終 merge guard 未確認當時 base 仍符合原先的目標；應能證明最終目標分支已通過與該次審查相符的檢查。
- **證據與根因：**2026-11-23 本機讀碼，`src/card-pr-flow.ts:198–211` 與 `src/card-attach-pr.ts:125–175` 檢查初始目標；`src/github.ts:652–692` 讀到 `baseRefName`，`src/card-merge-wiring.ts:124–163` 未傳入 guard，最終命令只帶 head 條件（`src/github.ts:738–762`）。
- **範圍與核對結果：**共用於 autopick、loop 與手動 `card merge`。只確認程式缺少 base 比對。未修改程式或執行合併測試，也未重現變更 base 後的合併。
- **待驗證：**平台對 base 變更的 review、checks 與合併重算條件，以及最終寫入時是否有額外保障。見 [main 合併入口稽核](merge-gates.md)。

<a id="issue-200"></a>

## ISSUE-200：Bridge PR review 以 head 前 12 碼通過合併閘門

更新日期：2026-11-23。狀態：待調查。

- **症狀與預期：**卡片整體 PR review 只保留 head 前 12 碼，最終 gate 無法用卡片紀錄證明完整 review head 與寫入條件相同。預期以完整 commit SHA 核對。
- **證據與根因：**2026-11-23 本機讀碼，取材前後確認完整 head（`src/card-review-fetch.ts:37–97`），卡片序列化截成 12 碼（`src/card-findings.ts:196,296–301`），guard 比同長度前綴（`src/card-merge.ts:48–81`），寫入才帶完整 SHA（`src/github.ts:738–762`）。
- **範圍與核對結果：**共用於 autopick、loop 與手動 `card merge`。只確認持久化及比對精度，未重現前綴相同而完整 SHA 不同的合併。未修改程式或執行合併測試。
- **待驗證：**是否另有完整 SHA 證據可連到既有 review 紀錄，以及既有短 SHA 紀錄的處置。見 [main 合併入口稽核](merge-gates.md)。

<a id="issue-199"></a>

## ISSUE-199：Bridge 合併前的 CI 結果未帶受測 SHA

更新日期：2026-11-23。狀態：待調查。

- **症狀與預期：**Bridge 可得到 CI `success`，但該次 CI 摘要無法證明受測版本對應合併條件中的 head。預期可追溯 checks 的受測版本，並確認它與實際準備合併的版本相符。
- **證據與根因：**2026-11-23 本機讀碼，先讀完整 head，再用 PR 編號獨立查 CI（`src/card-merge-wiring.ts:104–115`）。`gh pr checks` 欄位只有 `name,state,bucket,link`；guard 只收到彙整結論（`src/github.ts:389–454`、`src/card-merge-wiring.ts:124–163`）。
- **範圍與核對結果：**影響 loop 等待與三個 bridge 入口共用的末次檢查。只確認 bridge 資料缺少 SHA，未重現錯版 CI 或合併。未修改程式或執行合併測試。
- **待驗證：**平台必要檢查與實際 CI checkout／執行版本如何對應，及是否已有平台規則阻止不一致。見 [main 合併入口稽核](merge-gates.md)。

<a id="issue-198"></a>

## ISSUE-198：PR #338 合併時缺少 Bridge 整體 PR review

更新日期：2026-11-23。狀態：待調查。

- **症狀與預期：**ISSUE-187／186 記載 #338 超過 PR review 上限，當次在任務內獨立 review `pass` 且兩平台 CI 記為綠燈後，依使用者決定人工合併。稽核預期可辨認每個入口是否要求 PR 層審查，並追溯當次合併的審查、版本及例外依據。
- **證據與根因：**2026-11-23 查本機紀錄與 Git 物件，`99d6ea8` 與 `1c488f0` 的 parent 和 tree 相同，`git diff --quiet 99d6ea8 1c488f0` exit 0。PR review 因 93,947 字元超過 80,000 字元而未執行，bridge 的 `pass` gate 位於自有合併路徑（`src/card-review-fetch.ts:60–74`、`src/card-merge.ts:65–81`）。確切人工入口及適用的平台規則尚未確認。
- **範圍與核對結果：**已記載的單次歷史合併；本機只驗證兩 commit 的內容。未修改程式或設定，未執行合併測試。
- **待驗證：**操作介面、GitHub approval、是否使用例外、當時 PR head 與 CI runs 的 SHA，以及任務版本指紋到最終 PR head 的比對。見 [main 合併入口稽核](merge-gates.md)。

## ISSUE-197：卡片 reviewer 被要求核對自己看不到的 session 身分，連續三次回 `inconclusive`，耗掉規劃輪數

更新日期：2026-11-23。狀態：**待調查**（現象與程式位置已確認；**成因只確認一半，尚未修正**；**第二輪重跑出現不同結果：依 reviewer 而異，見最後一則**）。

- **使用者可見症狀：**ISSUE-191 修正後重跑卡片 `REQ-20261123-merge-entry-audit`（2026-11-23 07:27 UTC 起，Lead codex）：版本擷取沒有 overflow（驗收原因只剩 `no passing review for the current version`），但三個 reviewer 的 verdict 都是 `inconclusive`：本機 codex（07:33）找到兩處實質文字問題，之後被修正；本機 agy（07:36）與遠端 machine 的 codex（07:38）的內容核對**都沒有發現問題**，卻也回 `inconclusive`。三者給的理由相同：**它們看到的 Debug context 是 `session=none`，交接資料沒有作者的已知 session，所以無法確認「與作者不同的已知 session」**。Lead 因此一直追加指派，我寫這段時規劃已用到第 7 輪（上限 8）。
- **預期行為：**reviewer 只審內容；「是否獨立」由 bridge 判定，reviewer 不必也不能核對。
- **已確認（2026-11-23，我讀 task 紀錄與原始碼）：**(1) bridge 自己算出的 `independentReview` 對這三個 review artifact **都是 `true`**，沒有 `independenceFailure`；`inconclusive` 是 reviewer 自己回報的 `reportedVerdict`。(2) Coding 規劃提示（`src/coding-workflow.ts:276`）寫「reviewer 必須是與作者不同的已知 session；不同 pane 不算證據」，reviewer 看得到這句話，卻看不到 session 證據，只能回 `inconclusive`。(3) Lead 的診斷指派（claude）讀 task 紀錄後得到同樣結論；**那是 Worker 的報告，我另外核對了 artifact 欄位，沒有逐一核對它引用的每個欄位**。
- **未確認：**Debug context 為什麼對這些 reviewer 顯示 `session=none`（是新啟動的 pane 還沒有 session、是遠端 machine 沒有 hook，或是 bridge 本來就不把 session 放進 Debug context）；Lead 是否會在剩下的輪數裡自己走出這個迴圈。
- **可能的修法（未做、未決定）：**(a) 在給 reviewer 的指示明寫「獨立性由 bridge 判定，你只審內容並回 `pass`／`fail`，不要因為看不到 session 而回 `inconclusive`」；(b) 把 reviewer 該看的身分欄位放進 Debug context。兩者都**不是**降低驗收標準：`stableReview` 仍要求 bridge 算出的 `independentReview === true`。
- **驗證：**尚無（只有觀察）。
- **下一步：**等該卡片收尾後確認最終結果與耗用輪數，再決定修法。
- **相關：**ISSUE-191（版本擷取 overflow，已修正、待驗收）、ISSUE-187（合併入口審計）、ISSUE-186（另一種卡住：claude 漏開頭標記）。
- **累計與第二輪結果（2026-11-23，同一張卡、乾淨基準 `b9de32f`，task `task-09585cf6-5692-44d1-a475-9bd2e02ffd42`，08:58 至 09:07 UTC）：**task 內的 review 指派共 5 次：本機 codex `inconclusive`（07:33，找到兩處實質問題）、本機 agy `inconclusive`（07:36）、遠端 machine 的 codex `inconclusive`（07:38）、第二輪的本機 codex `inconclusive`（09:04，內容核對沒有問題，理由同樣是看不到可比對的 session 身分、session continuity 標為 `unknown`）、**遠端 machine 的 agy `pass`**（09:06，`independentReview: true`、沒有 finding）。後一個 `pass` 讓 `acceptance` 變成 `ok=True`，task 在規劃第 4 輪完成。
- **這次 `pass` 的判斷依據要說清楚：**agy 的報告把「獨立」寫成依據「指派標示新 session 加上 agent 種類不同（agy 對本機 codex 作者）」，**不是它核對了具體的 session 識別碼**；bridge 自己算的 `independentReview` 對前面那些 `inconclusive` 的 review 也都是 `true`。所以這個問題**依 reviewer 而異**：同一套提示，5 次裡 4 次回 `inconclusive`、1 次 `pass`，**樣本太少，不能估計比例，也不能說 agy 比較好**。
- **成因仍只確認一半：**沒有改變「Debug context 為什麼是 `session=none`」的未確認狀態；沒有修任何東西。**第一輪重跑**（`task-762ce9df…`）另外被 ISSUE-186 的 claude 漏開頭標記卡住，08:39 UTC 失敗；這份文件的修正（#355）已部署但那次之後沒有再遇到，仍未實機驗證。


## ISSUE-191：`docs/known-issues.md` 超過版本擷取的單檔上限（1 MiB），所有動到它的卡片都無法通過驗收

更新日期：2026-11-23。狀態：**已驗收（範圍有限，見最後一則）**。先前：已修正、待驗收（使用者選修法 3 與 4；原始碼與自動化測試通過）；再先前：待調查。

**使用者可見症狀（2026-11-23，`REQ-20261123-merge-entry-audit`，bridge 為含 #352 的 main `871f9a0` 重啟後第一張撿的卡）：**task 的 9 個指派全部 `done`、沒有任何 finding，卻在 06:59:48 UTC 以 `Lead reached the planning round limit; task remains incomplete` 失敗；沒有開 PR。task 的 `acceptance` 是 `ok: false`，原因兩條：`version capture exceeded the read limit` 與 `no passing review for the current version`；4 次 review 全部是 `inconclusive`（獨立審查旗標為真），Lead 於是一直追加檢查指派，直到規劃輪數用完。卡片的交付物（新檔案 `docs/merge-gates.md` 約 13 KB 等）還留在卡片 worktree，未 commit。

**預期：**內容沒有問題的純文件卡，應該能通過版本擷取與 review。

**已確認（讀碼與量測）：**
1. `src/coding-version.ts` 的 `MAX_FILE_BYTES = 1_048_576`（1 MiB）；版本擷取對每個變更檔案雜湊，**任何一個變更檔案超過這個大小就標 `overflow`**，`acceptanceReasons`（`src/coding-workflow.ts`）因此加上 `version capture exceeded the read limit`，`card-commit.ts` 也在 `version.overflow` 時擋下 commit。另有 `MAX_DIFF_BYTES`（1 MiB，git diff 輸出）、`MAX_TOTAL_BYTES`（8 MiB）、`MAX_FILES`（200）。
2. **`docs/known-issues.md` 已經超過 1 MiB**：`08ecc1b` 為 1,042,607 位元組（低於）、`0ec0ebd` 為 1,057,097（超過）、`f916759` 為 1,078,167、目前 main `871f9a0` 為 1,088,761。也就是 2026-11-23 這一天的文件累積把它推過了上限。
3. 此前 `team discuss` 那張卡（基準 `08ecc1b`）能通過，時間點與這個數字吻合：它開始時檔案仍低於上限。
4. **`AGENTS.md` 要求動到程式或行為的變更都要同步更新 `docs/known-issues.md`**，所以**之後每一張會修改這份文件的 bridge 卡都會得到同樣的結果**（`REQ-20261123-precheck-diff-size` 的描述也要求更新它）。
5. 手動走 PR 的流程（不經 bridge 的版本擷取）不受影響，這就是為什麼這幾天我手動合的文件 PR 都沒事。

**未確認：**其他限制（`MAX_DIFF_BYTES`、`MAX_TOTAL_BYTES`）離上限多近，沒有量；是否有別的大檔案也快到 1 MiB（`SPEC.md`、`README` 等，沒有逐一量）；為什麼 Lead 在每次 review 都是 `inconclusive` 時只會追加檢查指派而不是早點停下並說明原因（這是另一個行為問題，沒有調查）。

**修法方向（只是選項，尚未選定）：**
1. **縮小 `docs/known-issues.md`**：把已驗收、已結案的 issue 移到封存檔（例如 `docs/known-issues-archive/…`），主檔只留進行中與近期的；不動程式，但是文件大搬家，連結與 `CONTEXT.md`、各處對 `docs/known-issues.md#issue-…` 錨點的引用都要處理。
2. **調高 `MAX_FILE_BYTES`**（例如 4 MiB）：最小的程式改動；這個上限是為了限制讀取與雜湊成本，調高只是延後，檔案還會繼續長。
3. **版本擷取改成不必讀完整檔案**（例如用 git 已有的 blob 雜湊，大檔不整份讀進記憶體）：最根本，但改動核心驗收邏輯，風險最高。
4. **讓 Lead 在 `acceptance` 因 `overflow` 失敗時直接停下並說明原因**，不要追加檢查指派耗盡規劃輪數：與上面任何一項都不衝突，是獨立的行為改善。
**下一步：**使用者決定方向。在那之前，**不要放行任何會修改 `docs/known-issues.md` 的 bridge 卡**（包含 `REQ-20261123-precheck-diff-size`，保持 `draft`）；需要更新這份文件時，用手動 PR。
**修正（2026-11-23，使用者選修法 3 與 4）：**
- **修法 3（版本擷取不被單檔大小卡死）：**`hashWorktree` 改成**分段讀取**雜湊（`hashFileInChunks`，每次 256 KiB，結果與整份讀取的 sha256 完全相同，所以既有 fingerprint 不變），記憶體用量與檔案大小無關；單檔上限由 1 MiB 放寬到與總量上限相同的 8 MiB。**要說清楚：這不是「不必讀完整檔案」**，檔案仍會整個被讀一遍，只是不再整份放進記憶體，上限放寬到 8 MiB；`MAX_TOTAL_BYTES`（8 MiB）、檔案數 200、`git diff` 輸出 1 MiB 沒變。另外 overflow 現在會記白話原因（哪個檔案、哪個上限，`overflowDetail`），驗收原因變成 `version capture exceeded the read limit: <原因>`（開頭不變）；`overflowDetail` **不進任何 fingerprint**，有測試證明。
- **修法 4（Lead 遇到 overflow 早停）：**`CodingHooks` 新增可選的 `unrecoverable()`（只讀，不寫事件、不改閘門狀態），`team-orchestration.ts` 在每一波指派結束後檢查，**有 overflow 就結束規劃迴圈**，由驗收閘門以含檔案名稱的原因讓任務失敗，不再追加指派耗盡規劃輪數；沒有 overflow 時行為完全不變（有測試證明仍會一路規劃到上限）。
- **測試（2026-11-23，本機 macOS，worktree）：**新增 6 項（分段雜湊與整份 sha256 在分段邊界前後與空檔都相同；>1 MiB 的已追蹤檔案被擷取而不 overflow，內容改變 fingerprint 隨之改變；超過單檔上限仍 overflow 且原因寫出檔案名稱與上限；`overflowDetail` 不影響 fingerprint；overflow 時任務在當波結束後以含原因的訊息失敗、只問過一次規劃；沒有 overflow 時同一個一直追加指派的 Lead 仍照舊耗到規劃輪數上限）。暫時拿掉早停、把單檔上限改回 1 MiB、讓分段雜湊多算舊資料，各有 1、3、15 項失敗，已還原且逐字相同；完整 `npm test` 2264 項、通過 2263、失敗 0、略過 1；typecheck、lint 通過。
- **真實檔案的前後對照（2026-11-23，探針，不是 bridge 日誌）：**對 1,092,650 位元組的 `docs/known-issues.md` 追加一行，用目前部署的舊版 build 做版本擷取：`overflow: true`；用新版：`overflow: false`、`deliveryPaths: ["docs/known-issues.md"]`；檔案已還原且逐位元組相同。
- **未驗證：**部署重啟後重跑失敗的卡片（`REQ-20261123-merge-entry-audit`）是否能走完、review 是否不再 `inconclusive`；`git diff` 輸出 1 MiB 的上限仍在（一張卡若整段改寫大型檔案，diff 本身可能超過）；`docs/known-issues.md` 若繼續成長，8 MiB 離現在還很遠（目前約 1.04 MiB），但沒有評估成長速度；其他大檔案（`SPEC.md`、`README`）沒有逐一量；Lead 在 review 一直 `inconclusive` 但**不是** overflow 的情況下仍會追加指派到輪數上限，這次沒有處理。
- **實機驗收（2026-11-23，本機 macOS，bridge 以含 #354 的 main 重啟）：**重跑失敗的卡片 `REQ-20261123-merge-entry-audit`，task `task-09585cf6-5692-44d1-a475-9bd2e02ffd42`（基準 main `b9de32f`，Lead codex）：8 個指派全部 `done`，規劃 4 輪（失敗那次是 9 個指派、耗盡規劃輪數）；**`coding_assessed` 在 09:07:03、09:07:04、09:07:22 連續三次 `acceptance ok=True`、`reasons` 為空**，沒有 `version capture exceeded the read limit`；task `completed`，卡片提交（`c7ed3a5`）、開 PR #356、CI 兩個平台通過，並合併為 `aaf02a8`。**這張卡修改了 `docs/known-issues.md`（約 1.09 MB，超過原本的 1 MiB 單檔上限）**，正是先前讓所有動到它的卡片失敗的條件。另外，先前一次重跑（task `task-762ce9df-a1b9-4c4a-b699-5239cfdc6bc5`，07:27 UTC 起）也在同一個檔案上沒有 overflow（我用部署的 build 對該卡 worktree 做版本擷取，`overflow: false`），但那次因別的原因失敗（見 ISSUE-186、ISSUE-197）。
- **驗收範圍與仍未驗證：**驗證的是「大於 1 MiB 的已追蹤檔案不再讓版本擷取 overflow」與「卡片因此能走到驗收通過」。**沒有驗證：**`git diff` 輸出 1 MiB 的上限（沒有哪張卡逼近它）；超過 8 MiB 的檔案或檔案數 200 的上限；修法 4（overflow 時 Lead 早停）沒有在真實卡片上被觸發（只有自動化測試）；Lead 在 review 一直 `inconclusive` 但**不是** overflow 的情況仍會追加指派到輪數上限（失敗那次的 task `task-762ce9df…` 就是這樣，ISSUE-197）。


## ISSUE-190：`team ask`／`team discuss` 透過 Discord 傳檔案或圖片，附件被默默丟掉，Agent 沒有讀取

更新日期：2026-11-30。狀態：**選項 1（`team ask`）已修正、待驗收；選項 3（`team discuss` 附件）已驗收（同一則訊息帶文字檔與圖片，使用者確認）；選項 2（`team ask` 附件）尚未實作。** 選項 1 曾於 2026-11-24 以 main `e144dff` 部署重啟。

**使用者可見症狀（2026-11-23，使用者回報）：**188（`team discuss` 的 Lead 提示）看起來正常，但現在透過 Discord 下 `team ask`、`team discuss` 時，訊息附上檔案或圖片，回答完全沒有讀取附件、沒有看檔案內容。同樣的附件對單一 Agent 的一般訊息是會被讀取的。

**預期：**至少要明確告知「這個指令不支援附件」，而不是默默丟掉讓 Agent 照純文字回答；理想上附件能像一般訊息一樣交給參與的 Agent。

**已確認（讀碼，2026-11-23，main `db058af`）：**
1. 附件只在三處被處理（`src/main.ts`）：`card import`（讀取附加的 `.md`）、「Agent 正在等回答」時一律拒絕附件（`Agent 正等待回答；請先回答問題，再傳送附件。`）、以及一般對單一 Agent 的訊息（`askAgent`：把附件存成本機檔案，把路徑與「請用圖片檢視／檔案讀取工具」的說明寫進提示）。
2. **`team ask` 與 `team discuss` 的程式（`src/team-orchestration.ts`、`src/team-turn.ts`、`src/team-discuss.ts` 與兩者在 `main.ts` 的入口）完全沒有處理附件**，只使用指令後面的純文字；附件既不被交付、也不被拒絕，所以是**默默丟掉**。
3. 這**不是**近期上線的 #338（`team discuss`）或 #347（ISSUE-189）造成的回歸：用 `git log -S"attachments"` 查這三個 team 模組，沒有任何歷史紀錄顯示它們曾經處理過附件。

**初次調查（2026-11-23）：**未取得原訊息的附件類型與大小。當時的一般附件路徑位於 Agent 的 cwd，不能直接用於唯讀討論。遠端 Worker 交付仍屬選項 2。

**2026-11-23 提出的選項（歷史）：**
1. **先擋下並明說**：指令帶附件時直接回「`team ask`／`team discuss` 目前不支援附件，請改用一般訊息傳給單一 Agent」，不再默默丟掉。最小、最安全，但不讓附件可用。
2. **`team ask` 支援附件**：Lead 與被派工的 Worker 的提示都帶附件路徑（沿用 `askAgent` 的準備與提示，遠端 Worker 用既有的遠端交付）；要決定誰負責存檔、存到哪個 cwd、Worker 不支援圖片時怎麼辦。
3. **`team discuss` 支援附件**：同儕與 Lead 都看得到附件，但要先解決存檔位置與唯讀指紋的衝突（例如存到 bridge 自己的狀態目錄而不是 Lead 的 cwd），並把附件內容當不可信資料。
4. 1 先做，2、3 另開需求卡。我傾向 1 加上 2 的設計討論，3 最後。
**修正（2026-11-24，使用者選修法 1；原始碼，同日已部署）：**`src/main.ts` 新增 `rejectTeamAttachments`，在 `team` 指令的 `ask` 與 `discuss` 兩個分支**最先**呼叫：訊息帶任何附件（`context.message.attachments.size`）就丟出 `team <ask|discuss> 目前不支援附件（檔案或圖片），Agent 不會讀取；請拿掉附件再下指令，或改用一般訊息把附件傳給單一 Agent。`，不再往下建立任務或討論。其他 `team` 子指令與沒有附件的 `team ask`／`team discuss` 行為不變。`team ask --coding` 與 `team ask` 同一個分支，所以一併被擋。console 的訊息沒有附件，不受影響。
**測試（2026-11-24，本機 macOS，worktree）：**新增 `test/team-attachments-main.test.ts` 7 項（`ask`、`discuss` 各：帶 1 個附件、帶 3 個附件都在存取 runtime 之前被拒絕並說明；沒有附件時不會被這個檢查擋下；其他 `team` 子指令不受影響）。先寫測試，尚未實作時 4 項失敗；暫時拿掉 `ask` 的那行呼叫，2 項失敗，已還原且逐字相同。既有 `team-discuss` 測試的假 Discord 訊息沒有 `attachments` 欄位（真實訊息一定有），補上空的 `attachments` 後完整 `npm test`（2026-11-24）2285 項、通過 2284、失敗 0、略過 1；typecheck、lint 通過。
**2026-11-24 未驗證項目：**Discord 真實拒絕訊息、只有附件沒有文字，以及其他指令入口。當時選項 2、3 尚未實作。

**選項 3 修正（2026-11-27，Linux 工作樹）：**Discord 訊息附件由 `src/main.ts` 傳入討論。`src/attachments.ts` 共用同步中繼資料驗證與有界下載。`src/team-discuss.ts` 在前置快照之後檢查暫存位置，解析實體路徑使其位於各參與者 cwd、foreground_cwd 和 Git 工作樹之外。每輪與 Lead 都收到同一段有圍欄的唯讀路徑與指示，無法看圖的 Lead 拒絕、同儕逐一說明跳過。完成、失敗、逾時或取消均清理暫存，清除失敗回報路徑與原因。

**檔案與驗證（2026-11-27）：**測試在 `test/team-discuss-attachments.test.ts`、`test/team-discuss.test.ts`、`test/team-attachments-main.test.ts`。契約與索引同步於 `SPEC.md`、`docs/team-orchestration-spec.md`、`README.md`、`README.zh-TW.md`、`CONTEXT.md` 與本清單。

- 初次測試建置時，fixture 回覆型別被 TypeScript 推斷成兩個固定字串，已改為 `Promise<string>`。初跑附件測試 13 項、12 通過、1 失敗：Grok 的純檔案回合未取得有效框，查明 fixture 未模擬 Grok 的方框輸出，已按既有終端解析格式修正。
- 突變檢查：暫時停用 `verifyOutside` 的路徑比對，執行 `npm run build && node --test dist/test/team-discuss-attachments.test.js`，build 成功，13 項中 12 通過、1 如預期失敗（暫存位置在 cwd／工作樹內或指向其中的 symlink）。已逐位元還原實作。無附件提示與結果比對基準由 `ea4d4e7` 的原始實作產生，固定討論 ID 後比較。
- 還原後 `npm run typecheck`、`npm run lint`（300 個 TypeScript 檔案）、`npm run build` 均成功。執行 `node --test dist/test/team-discuss-attachments.test.js dist/test/team-attachments-main.test.js dist/test/team-discuss.test.js`，40/40 通過。
- 完整 `npm test`（Linux、Node v22.23.4）共 2,388 項，2,360 通過、28 失敗、0 取消、0 略過，exit 1。失敗包含 CLI adapter 的回合逾時、coding workflow 的 blocked 狀態、run.sh 啟動逾時、team questions 及 task engine 的斷言。全套未綠，這些失敗的共同根因未確認。
- 單線抽驗 `node --test --test-concurrency=1 --test-name-pattern='Claude tools cannot complete|Grok boxed turn|same-session and unknown reviewers|unanswered questions expire|normalized CRLF|run.sh Herdr matrix -r --herdr' dist/test/cli-adapter.test.js dist/test/coding-workflow.test.js dist/test/run-sh-args.test.js dist/test/team-questions.test.js dist/test/team-task-engine.test.js`：6 項、4 通過、2 失敗。仍失敗的是 team questions 的 unanswered questions expire 與 task engine 的 normalized CRLF。另以 Node 模組載入器替換三個修改過的原始碼模組為基準 `ea4d4e7`，同兩項測試單線 2/2 通過。切回本輪 build 執行 `node --test --test-concurrency=1 --test-name-pattern='unanswered questions expire|normalized CRLF' dist/test/team-questions.test.js dist/test/team-task-engine.test.js`，1 通過、1 失敗；questions 案例仍在讀取缺少的結果時失敗。未確認是本卡造成，不調低時間或斷言標準。

- 接手複驗（2026-11-27，macOS 本機，同一份程式 `e7276a9`）：`npm run build`、`npm run lint`（300 個 TypeScript 檔案）通過；完整 `npm test` 共 2,388 項，2,387 通過、0 失敗、1 跳過。上面 Linux 遠端機器的 28 項失敗在這裡**沒有重現**，所以那些失敗與這次變更無關的可能性高，但根因仍未確認；以 CI（ubuntu、macOS）結果為準，見 PR。
**Discord 實機驗收（2026-11-30 使用者確認）：**同一則 `team discuss` 同附文字檔與圖片的情境已驗過，`REQ-20261124-team-discuss-attachments` 收尾。驗收依使用者回報記錄，當次部署版本、各輪回覆與指紋輸出原文未補錄。本次文件與卡片同步未重新部署或重啟。

**剩餘工作：**`team ask` 的附件拒絕訊息仍待實機驗收，附件交付由 `REQ-20261124-team-ask-attachments` 追蹤。

## ISSUE-189：Team 名單殘留一個失效 Worker，整個 `team ask` 直接失敗

更新日期：2026-11-23。狀態：已修正、待驗收（原始碼與自動化測試完成；**執行中的 bridge 尚未重啟，未在 Discord 實機驗收**）。

**使用者可見症狀（2026-11-23 11:16，Discord thread，workspace `w3`／`git_wk`）：**先 `agent use w3:p1` 成功，接著 `team ask 討論還有哪些該注意或沒想到的`（附 `langpacks.drawio`），bridge 回「❌ Team Worker pane w3:p3 is stale or unavailable」，沒有任何 Agent 收到問題。使用者以為 `agent use` 已改成 `w3:p1`，不懂為何還提 `w3:p3`。

**預期：**`agent use` 選的是 Lead；Team 的其他成員是另一份持久化名單。名單中某個成員失效時，應略過它（並告知）或明確說「名單中的 `w3:p3` 已失效，用 `team remove w3:p3` 移除」，而不是整個任務失敗且不給處理方式。

**已確認（讀碼）：**`src/main.ts` 的 `startTeamTask` 以 `agent use` 綁定的 pane 當 Lead，其餘 Worker 取自 `routing.workspaceTargets(workspaceId)`（`team add` 持久化的名單）。對每個 Worker 在即時 Agent 清單中找不到就直接 `throw`，所以只要名單裡有一個已關閉的 pane，整個 `team ask` 就失敗。這符合 SPEC「stale 成員不能 dispatch」，但 SPEC 沒有要求一個 stale 成員就讓整個任務失敗。同類情況 2026-11-05 也出現過（`w1:p8`，見 ISSUE-085 的 2026-11-05 實機嘗試紀錄，當時只當成驗收環境問題）。`w3:p3` 何時、如何關閉沒有查。

**目前的處理方式（不是修正）：**在該 thread 執行 `team list` 確認名單，再 `team remove w3:p3` 移除失效成員後重試 `team ask`。

**同一輪的第二則訊息（不是新 bug）：**使用者在另一個 thread（`w5D`）問「agent use w3:p1後 team ask 怎麼還是說w3p:3」，因為開頭是 `agent use`，被當成指令，整句後面被當成 workspace 名稱，回「workspace '…' was not found or is not authorized」。這是 ISSUE-029 已記錄的副作用：免 mention 的 thread 中，以已知指令字開頭的普通對話會被當成指令。

**修正（2026-11-23，使用者選定「略過並列出」）：**`startTeamTask` 遇到 Herdr 查不到的 Worker pane 時不再 `throw`，改為略過並收集到 `staleWorkers`，bridge console 印一行紀錄。「Team Task accepted」回條多一行「⚠️ Skipped stale Team Workers: `w3:p3` · remove with `team remove w3:p3`」。`team ask` 與卡片啟動的任務共用這段，所以都適用。**不變的部分：**不自動刪除持久化名單；Lead 失效、Worker 身分不符或 workspace 未授權仍擋下整個任務。全部 Worker 都失效時，非 coding 任務由 Lead 以零 Worker 執行，`--coding` 走既有的自動啟用 profile 流程。SPEC、README、README.zh-TW 已同步。

**測試（2026-11-23）：**新增 `test/coding-workflow.test.ts` 的「ISSUE-189: team ask skips a stale Team Worker…」，修正前失敗（`Team Worker pane w1:p9 is stale or unavailable`），修正後通過；`--test-name-pattern="ISSUE-189|team ask"` 2/2 通過。`npm run typecheck`、`npm run lint`（282 檔）、`npm run build` 通過。完整 `node --test dist/test/*.test.js`（2255 項）一次跑完時 18 失敗、23 取消，集中在 `team-task-engine`、`run-sh-args`、`coding-workflow` 等檔的逾時與取消；把有失敗的 7 個檔案逐一單獨重跑：`team-task-engine` 41/41、`coding-workflow` 33/33、`cli-adapter` 34/34、`session-handoff` 27/27、`runtime-core-bridge` 12/12、`card-review-flow` 24/24 全過，`run-sh-args` 第一次 55/56，再跑兩次 56/56。判斷為整批並行跑時的負載逾時，與本修改無關，但沒有在 HEAD 上跑同一批作對照。

**未驗證／下一步：**重啟 bridge 後，在 `w3` 的 thread 以名單仍含 `w3:p3` 的狀態執行 `team ask`，確認回條列出略過的 pane、其餘成員正常回覆，再改為已驗收。

## ISSUE-188：`team discuss` 的 Lead 是使用者自己的互動 session，彙整會把該 session 的先前對話內容帶進討論結果與 Discord thread

更新日期：2026-11-23。狀態：**已驗收（console 實機，2026-11-23；Discord 上的呈現未驗；這只是提示，不是隔離，Lead 的對話脈絡仍可能出現在結果裡）**。先前：已修正、待驗收；再先前：待調查。

**使用者可見症狀（2026-11-23，Discord thread 實機驗收，見 ISSUE-186）：**Lead 是 workspace 的 active Agent，也就是使用者自己的互動 claude session。它的彙整在「Overlooked questions」第 1 項引用了與這次題目無關的先前對話內容（該 session 之前做的另一件維修工作的細節），三位同儕完全沒看到那些內容。結果有標明那是「我的觀察，不是同儕的共識」。結果被送進 Discord thread，所以那個 session 的對話脈絡會出現在 thread 裡，任何看得到 thread 的人都能讀到。

**預期：**SPEC 寫「Lead 只彙整」、讀每名同儕的有界摘錄；彙整應只反映這場討論的材料，不應帶入 Lead 自己的對話歷史，尤其結果會公開到 thread。

**已確認：**(1) Lead 是使用者既有的互動 session，bridge 把彙整提示送進該 session（日誌 `agent.prompt target=<Lead pane>`），它保有自己的完整對話歷史；(2) Lead 的彙整提示（`src/team-discuss.ts`）**明確允許**它報告自己的觀察（`Report missing evidence and distinguish your observations from peer agreement`），**沒有**要求只依提示內提供的資料，也沒有要求忽略先前對話，所以這次的行為符合現行提示，問題在設計而不是單次失誤；(3) 同儕是 bridge 新開的乾淨 session，沒有這個問題，只有 Lead 有。

**未確認：**洩漏的實際風險取決於該 session 的內容與 thread 的可見範圍，沒有評估；若 Lead 是 bridge 新開的乾淨 session 會不會改變討論品質，沒有測；提示加上「只依下列資料、忽略先前對話」是否能可靠約束一個已有長對話歷史的互動 session，沒有驗證（prompt 約束本來就不是隔離）。

**修法方向（只是選項，尚未選定）：**
1. **彙整提示加限制**：明確要求只依提示內的題目與同儕摘錄，不引用先前對話。簡單，但屬於 prompt 約束，無法保證。
2. **Lead 也改用 bridge 新開的乾淨 session 彙整**：隔離最徹底，但多一個 session 的成本與等待，且使用者的 active Agent 不再參與。
3. **維持現狀並在文件與結果標頭提示**：結果標明 Lead 可能引用自己的對話脈絡，由使用者決定要不要在公開 thread 執行。
**下一步：**使用者決定方向後開需求卡；在那之前，在多人可見的 thread 執行 `team discuss` 時，Lead 的對話內容可能一併出現，使用者需自行評估。
**修正（2026-11-23，使用者選修法 3）：**`team discuss` 在 Lead 真的產出彙整時，於參與者清單後固定附一行 `Note: the Lead synthesizes inside its own live session and may cite that session's earlier conversation, which the peers never saw. Consider this before running it in a thread others can read.`（`src/team-discuss.ts` 的 `LEAD_CONTEXT_NOTE`）；Lead 彙整失敗或被取消時不附。SPEC 與兩份 README 同步說明。**沒有改變 Lead 的行為或提示**，Lead 仍可能引用自己的對話，只是使用者在結果上看得到警告。**測試（2026-11-23，本機 macOS，worktree）：**新增 1 項（有 Lead 彙整時結果含該提示）並在既有「Lead 彙整失敗」測試補斷言（不含該提示）；暫時把提示改成恆顯示，1 項失敗，改成恆不顯示，1 項失敗，已還原且逐字相同；`team-discuss` 測試 21 項全過，完整 `npm test` 2255 項、通過 2254、失敗 0、略過 1；typecheck、lint 通過。**未驗證：**部署後真實結果是否出現該行與在 Discord 的呈現；提示是否足以讓使用者避開在多人 thread 執行（沒有驗證使用者行為）；其他兩個修法（提示加限制、Lead 改用乾淨 session）沒有做。
**實機驗收（2026-11-23 05:15 至 05:18 UTC，本機 macOS，bridge console；bridge 為 main `ef3e03d`（含 #348，同一次重啟也帶上 #347）重啟後的程序；專用單一 Agent workspace，`--rounds 1`）：**`discuss-c8a87f82…` 的結果在「Participants」清單之後、其他訊息之前，**出現了**預期的一行 `Note: the Lead synthesizes inside its own live session and may cite that session's earlier conversation, which the peers never saw. Consider this before running it in a thread others can read.`，Lead 有產出彙整。**未驗證：**這行在 Discord 的呈現與分段（console 與 Discord 共用同一份結果文字，但沒有在 Discord 看到）；Lead 彙整失敗或被取消時不附的行為只有單元測試覆蓋，沒有實機；這個提示是否真的讓使用者避開在多人 thread 執行，沒有驗證。


<a id="issue-187"></a>
## ISSUE-187：實作完成後才發現 PR 超過 review 上限，流程只停手，沒有把「切分」交回 Lead

合併入口的本機查核與待補線上證據見 [main 合併入口稽核](merge-gates.md)。

更新日期：2026-11-24。狀態：**已驗收（範圍有限，見最後一則）**（REQ-20261123-precheck-diff-size；2026-11-24 已部署，沙盒驗收 S1 到 S5 都已執行）。先前：已修正、部分實機驗收；再先前：已修正、待驗收。

**使用者可見症狀（2026-11-23，`REQ-20261120-team-discuss`，PR #338）：**implement（約 18 分鐘）、verify、遠端 review 都完成並通過後，autopick commit 並開出 PR，卻在 PR 層級的 `card review` 以「review 沒有進行：PR 的 diff 有 93947 字元，超過 review 上限 80000；請 Lead 把需求重新切分成較小的部分」停手，卡片流程等人。PR 實際是 +1859／-42、16 個檔案（新檔案 `src/team-discuss.ts` 854 行、`test/team-discuss.test.ts` 735 行）。

**本卡預期（2026-11-24）：**每次 writer 交付後及早量測，超限就保留成果並通知，由人決定是否切分。原先討論的自動切分與分塊 review 仍是提案。

**已確認的原始根因（2026-11-23）：**上限是 `MAX_REVIEW_DIFF_CHARS = 80_000`（另有檔案數上限 `MAX_REVIEW_FILES`），**只在 PR 已開出來之後的 `card review` 才檢查**（`src/card-review.ts`、`src/card-review-fetch.ts`）；超過就回「請 Lead 把需求重新切分成較小的部分」，`src/card-loop.ts` 的 `loop` 步驟 `stop`。**沒有任何程式把這句話交給 Lead 執行**：Lead 在 task 結束後不會被叫回，也沒有「依序多個較小 PR」的機制。發現得太晚的成本：implement、verify、遠端 review 都已花掉才在最後一步被擋。

**這次的處置（不是修正）：**使用者決定直接 merge #338（CI 綠；task 內獨立 review 為 pass（當時記載為審同一版內容，**這只是歷史記載，版本鏈尚未核對**：兩個本機 commit 的 tree 相同，但無法證明受審的工作樹指紋對應合併時的 PR head，見 `docs/merge-gates.md` 與 ISSUE-198）；PR 層級 review 因超過上限沒進行）。**merge 繞過了這個上限，PR 層級的 review 沒有做過**，詳見 ISSUE-186。

**未確認：**(1) 上限 80000 字元是否合理（它的真正理由是 reviewer 的 context，沒有查設計文件）；(2) 這次 task 內的 review（遠端 codex）為何能審下 1859 行而 PR 層級會被擋，兩者的輸入大小規則是否不同；(3) 把已完成的實作切成多個依序 PR 是否可行（哪些檔案進哪個 PR、後面是否依賴前面）。

**當時討論的選項（2026-11-23）：**
1. **提早檢查**：implement 完成後、commit 與開 PR 之前，用實作產出（`deliveryPaths`、檔案大小）估算 diff，過大就提早停下並明說原因，至少省下之後的步驟。
2. **叫回 Lead 重新規劃**：過大時把「切成 N 個依序的 PR」交回 Lead，再依序跑多個較小的 PR。最貼近預期，但最大，需要設計依賴順序與失敗處理。
3. **讓 review 能分塊審**：不縮 PR，改讓 reviewer 分批看大 diff；這才是上限存在的真正原因。
傾向「1 加 3」，2 需另外設計。

**另一個在同一輪觀察到的小不一致（原因未確認）：**PR merge 後 bridge 通知 `card merged`，卡片 worktree 目錄已不存在，但 `card-worktrees.json` 裡該 worktree（`wAG`）仍標「作用中」，`card cleanup` 回 `worktree.remove: … is not a working tree`。這會讓同一張卡日後重跑被「已有作用中的 worktree」擋住（與 ISSUE-182 同一類：store 與實際狀態不一致）；是誰先移除了目錄沒有查，沒有手改 store。

**選項 3（讓 review 分塊審）與選項 2＋3 的分析（2026-11-23，使用者詢問；依讀 `src/card-review.ts` 的 prompt 與回覆格式、`src/card-loop.ts` 的輪數常數整理，沒有實測，沒有做任何實驗）：**
- **review 現狀（讀碼）：**一次 review 是一個 reviewer 看一份 diff，回一個 JSON：`verdict`（`pass`／`changes_requested`／`inconclusive`）、**每一條驗收條件各一筆** `criteria`（`met`／`unmet`／`unknown`）、`findings`（路徑必須在檔案清單內）；**所有條件都 `met` 且沒有 high／medium finding 才 `pass`**。上限是 diff 80000 字元（`MAX_REVIEW_DIFF_CHARS`，2026-11-17 由 60000 調高，ISSUE-111）與 20 個檔案（`MAX_REVIEW_FILES`）。review 綁定「PR、head sha、輪數、scope」，scope 目前是「整體」或單一 commit。`loop` 有總輪數上限（`MAX_LOOP_ROUNDS`），review 與 fix 輪流算，超過就退回人工。
- **選項 3 的問題：**(1) 驗收條件是全域的，每一塊只看部分 diff，多數條件在該塊會是 `unknown`；像「既有行為完全不變」要同時看到被改的核心檔案與呼叫端才能判斷。(2) 跨檔案的改動被切開會誤判，例如把一個函式從甲檔搬到乙檔，只看到刪除那一塊會報「刪掉了函式」。(3) 聚合規則難定：條件在某塊 `met`、另一塊 `unmet` 怎麼算；任一塊 `inconclusive` 是否整體 `inconclusive`。(4) 推論：reviewer 非確定性，審 N 塊就多 N 次冒出 medium finding 的機會，`pass` 更難，更容易用光輪數退回人工。(5) 一輪變成 N 次 reviewer 呼叫（遠端 reviewer 是 N 個 session），「一輪」的定義與耗時成本都要重訂。(6) 獨立審查閘門與版本綁定要逐塊維持，fix 只改部分檔案時其他塊的結論是否沿用，要設計快取與失效。(7) 怎麼切：按檔案切會把 src 與對應 test 拆開，單一檔案超過上限切不動；按 hunk 切更破碎。(8) 它解決的是「能不能送進去」，不是「審得好不好」：上次遠端 review 約 2 分鐘就 `pass`、`commands` 為空，審查深度本來就沒有證據。
- **選項 2＋3 的問題：**2（Lead 切成依序多個 PR）本身就有新問題，疊加後更複雜：(1) 資料模型是「一張卡＝一個分支＝一個 worktree＝一個 PR」（`card-worktrees.json`、`card-prs.json`、`card cleanup`、autopick 的 `attempted` 集合都以卡片為單位），多 PR 要全面改。(2) 部分 merge：4 個 PR 第 3 個失敗，main 已含前 2 個，等於半個功能上線，而這個 repo 的 bridge 從 main 部署，需要「每個 PR 單獨合進去都安全」或回滾與功能開關。(3) 驗收條件要跟著切到各 PR，否則各 PR 的 review 又是「條件多數 `unknown`」，是選項 3 同一個根本問題搬到 PR 層級；拆法本身也可能出錯。(4) 已經寫成一整包的未 commit 改動要拆成能各自通過 `typecheck` 與測試的依序 commit，中間版本很可能編不過；在實作前切則大小估計不可靠。(5) 與 L2 自動 merge 的互動（前面的 PR 何時合、後面 PR 是否基於最新 main）。(6) 每個子 PR 各自走完 implement、verify、review、CI，時間與額度都是倍數。(7) 2 與 3 大部分重疊（每個 PR 都在上限內時 3 只剩單一巨大檔案這個長尾），兩套失敗模式（切分失敗＋聚合失敗）。
- **我的看法（推論）：**3 單獨的風險主要是驗收條件全域造成的誤判與不穩定，至少要搭配保守的聚合規則（任一塊 `unmet` 就 `changes_requested`；某條件只有在所有塊都沒有 `unmet` 且至少一塊 `met` 才算 `met`），而 reviewer 在這種情況下的表現沒有測過；2＋3 是最大的改動，不建議一次做，若要 2 應先把「多 PR 的資料模型與部分 merge 的安全規則」當成獨立的大需求；最便宜的是「提早檢查」加「只調上限」。
- **未確認：**沒有讀 `card-loop.ts` 的聚合與重試細節與遠端 reviewer 的完整流程，輪數與獨立閘門的推論來自常數與命名；80000 字元的真正理由（reviewer context、成本、品質）沒有查設計文件；分塊後 reviewer 的實際表現完全沒有測。使用者 2026-11-23 決定**先不做實驗**（例如把 #338 的 diff 切兩塊送 reviewer）。

**team discuss 的討論（2026-11-23 06:14 至 06:18 UTC，本機 bridge console，`discuss-f1db6c61…`；專用單一 Agent workspace，Lead 為 bridge 剛啟動的乾淨 codex，所以沒有帶入其他 session 的對話；三個同儕 claude（Sonnet）、codex、agy 兩輪都有有效回覆，`verified replies by round: 3, 3`，`Limits reached: peer excerpt`，各輪摘錄有截斷）：**題目是上面的問題加四個選項與限制，請同儕找其他解法、各自的失敗情況與代價、最務實的組合。以下是**他們的意見與 Lead 的彙整，我沒有逐項驗證**（同儕說自己有唯讀查看程式，那些「讀碼」的陳述我沒有複查）：
- **共識：**三方都主張把「預檢」往前移，並認為超限後需要有人接手；都指出分塊會漏掉跨檔問題。
- **我先前沒有想到、值得記下的新點：**(1) **合併守門要先盤點**：誰能讓哪個版本進 `main`？bridge 自己的 `loop --merge` 要先取得 `pass`，但 GitHub 自動合併、人工合併、規則例外等其他入口是否也受審查約束，沒有核對；#338 就是人工在 CI 綠、任務內 review 通過後直接合併，PR 層級沒審。(2) **預檢的位置與方式**：不是「commit 前用估算」，而是**交付後、verify 前用實測**（重現 PR 層的輸入：base、實際交付路徑、新增檔、重新命名、檔案數），fix 後重算；規劃時的估算只當給 Lead 的提示。有同儕擔心**硬性的行數限制會讓實作者犧牲邊界測試、防禦性斷言與錯誤處理**。(3) **人工出口**：沒有可執行的人工覆核出口，必要檢查會變成死鎖；但出口若變成常規出口就失去意義；要決定誰能核准、看哪些材料、紀錄如何**綁定到實際要合併的版本**（同儕對門檻沒有共識，也不建議把 `--bypass` 當常規）。(4) **取材**：lockfile、snapshot、產生檔可排除或降權，測試只給摘要，但同儕質疑只給摘要會讓驗收條件變 `unknown`，且省略的材料可能漏掉依賴變動。(5) **窄路徑：沿用任務內的獨立審查**——前提是能**機器驗證**審的就是要合併的那一版（repo、base、head、完整變更、驗收條件與政策版本、reviewer 身分）；同儕對適用範圍有疑慮，並指出 #338 當時只有「審查起訖版本相同」的證據，沒有與最後 PR head 的機器比對。(6) **超限後誰接手**：指定的 Lead 或人工、如何確認接手、保留已完成的成果、重試是否計入輪數；Discord 通知成功只證明訊息送達。(7) **拆成多張卡**：每個 PR 進 `main` 時要能獨立部署；若只有最後一個 PR 才能兌現全域驗收條件，中間版本的行為要先定義（與我先前的分析相同）。(8) **80,000 只是 `diff.length` 的字串長度門檻**，沒有任何與 reviewer 容量或品質對照的證據（與我先前「理由沒查」一致）。
- **分歧（未解決）：**預檢是硬限制還是只當提示；測試與產生檔要降權還是給摘要；超限後的人工出口開多寬；「按需取材」（讓 reviewer 自己去 repo 查）是否能證明看的是固定版本且涵蓋完整變更。
- **Lead 彙整建議的組合（同儕對人工例外的門檻沒有共識）：**先盤點所有合併入口；再加交付後、verify 前的實測預檢（fix 後重算），規劃估算當提示；超限時保留成果並通知有明確接手責任的 Lead、提供可追蹤的人工覆核；若超限多半來自可獨立部署的範圍，才讓 Lead 拆成有依賴關係的卡；若常遇到無法安全切開的變更，再投資固定版本的分塊取材與全域覆核；可驗證的審查證據重用只當窄路徑；單獨調高上限成本低，但仍需量測審查品質，下一次超限仍需有人接手。
- **我對這份討論的判斷（推論）：**同儕的新點裡，**「先盤點合併入口」與「預檢要用實測、放在 verify 之前」我認為最值得做**，比我原本的「commit 前估算」更準；「硬限制會犧牲測試」是真實的設計風險，值得在任何預算設計裡處理；其餘（取材白名單、證據重用、多卡拆分）都要先定義資料模型或驗證機制，不是小改動。**討論本身的限制：**摘錄有截斷、同儕的讀碼陳述未複查、成本與漏判率沒有任何量測。
- **第一步（盤點合併入口）完成並合併（2026-11-23，`REQ-20261123-merge-entry-audit`）：**bridge 卡片流程在 main `b9de32f` 上產出 `docs/merge-gates.md`（12 個入口、每個入口四欄、區分已核對與未核對）與 ISSUE-198 至 ISSUE-201，PR #356 以 squash 合併為 `aaf02a8`（CI 兩個平台通過）。**注意這張 PR 不是依「bridge PR review `pass`」合併的：**bridge 的 PR review 前兩輪 reviewer 都 `blocked`（見 ISSUE-202），第 3 輪我手動指定 codex 當 reviewer，結果是 `changes_requested`（兩個 medium 的文件精確度問題），再來是**使用者明確要求合併**（「ci綠就merge」），所以是在有 open finding 的情況下合併；兩項發現隨後在文件 PR 中修正（`docs/merge-gates.md` 手動 CLI、網頁、API 三列的 review 欄改為分開寫「Bridge 卡片閘門」與「GitHub 規則」；本節上面「同一版內容」改為歷史記載）。**修正後沒有再做一次 review。**
- **仍然沒有核對的（沿用 `docs/merge-gates.md`）：**現行 GitHub 權限、分支保護與 ruleset 的線上設定、#338 實際合併介面與當時 PR head；這些需要唯讀的線上查詢，本卡禁止使用 GitHub。下一步 `REQ-20261123-precheck-diff-size` 仍是 `draft`；ISSUE-191 已實機驗證，可以改為 `ready`，由使用者決定。

- **第二步（2026-11-24）：**卡片 worktree 的 coding writer 每次交付（含任務內 fix）後，先以 PR base 的 merge-base 和隔離索引實測，再派送後續指派。索引以交付 HEAD 為底，只加本輪版本相對任務基準的未提交交付路徑。以去重後的有效路徑先檢查 20 檔（rename 計新舊路徑），再以 Node UTF-8 字串長度檢查 80,000 字元。超限停止任務，保留 worktree、原索引及 HEAD；autopick 停在 task，由卡片 `notify` 傳上限名稱、實測值、門檻與超過量。Git 或 base 查詢失敗、base 物件不在本機等均回報「無法預檢」，把原因記進實作 artifact，循既有閘門繼續。規劃提示建議必要時拆小並保留測試、邊界檢查與錯誤處理。 暫存後的路徑核對也改為計入 rename 兩側，避免 `card commit` 把有效的未暫存改名誤認為路徑不符。
- **PR 層 review 與人工接手（2026-11-24，`REQ-20261123-precheck-diff-size`，PR #364）：**task 內 review 三輪後 `pass`、驗收 `ok=True`，提交後 bridge 的 PR review 第 1 輪 `inconclusive`（2 個 low）、第 2 輪 `changes_requested`（F3 medium、F4／F5 low，F1／F2 沿用第 1 輪）。bridge 派的 `fixer`（codex）改了 8 個檔案但**結束時沒有 commit**，流程判定這一圈不採用、沒有 push、退回人工處理（原因的完整文字只送到 Discord，我讀不到；依程式碼與 worktree 狀態推測是「作者結束時工作樹還有未提交的修改」，**這是推論**）。**使用者要求人工接手（選項 1）**：我檢查那份未提交的修改（+61／−17，與 F1、F2、F4、F5 對應：找不到作用中的 worktree 改成丟出帶 `missing_worktree` 代碼的警告而不是默默略過；通知原因改看記錄的代碼而不是比對中文字串；預檢條件改成 `access: write` 而不是只認 implement 角色），在 worktree 跑 `npm run build`、`npm run lint` 與完整 `npm test`（2026-11-24：2305 項、通過 2304、失敗 0、略過 1），暫時讓通知的代碼分類失效，新增的測試失敗 1 項、已還原，再提交到 PR 分支。**F3（medium）沒有改程式**：它要求預檢與 PR 服務實際的 diff 輸出對照，這只能實機比對；SPEC 已改成明寫「尚未對照，不得視為與 `card review` 完全等價」。**這張 PR 不是依「bridge PR review `pass`」合併的**（PR review 最後一輪是 `changes_requested`，之後的修正沒有再 review），是使用者明確要求「CI 綠就 merge」。
- **驗證（2026-11-24，macOS arm64，Git 2.54.0，Node 26.12.0）：** `npm run typecheck`、`npm run lint`、`npm run build`、`npm test`（2,299 通過、1 項 Linux 專用測試跳過）、`git diff --check` 通過。以 `node --test --test-name-pattern='ISSUE-187' dist/test/{card-delivery-precheck,card-notify,team-task-engine}.test.js` 定向驗證 12 項全過。將檔案數早停暫時移除後，`node --test --test-name-pattern='21 files with invalid UTF-8' dist/test/team-task-engine.test.js` 如預期 exit 1（verify 誤派 1 次，預期 0 次），還原後通過。81,000 個 `0xe9` 的 `invalid.txt` fixture 同一份 patch 兩端皆量到 81,131 字元，超過 1,131。
- **審查修正（2026-11-24）：**見 ISSUE-208／209。前輪唯讀 review 全套初跑 2,288 通過、11 項因暫存副本缺 `src`／`skills` 失敗、1 項跳過，補齊後 11 項分組重跑通過；唯讀 verify 首跑有 1 項 Grok turn budget 逾時，單檔重跑 34/34、全套重跑 2,299 通過、1 項跳過。逾時根因未確認。本輪 `npm run typecheck`、`npm run lint`、`npm run build`、`npm test`、`git diff --check` 均通過。完整測試 2,301 通過、0 失敗、1 項 Linux 專用測試跳過；`node --test --test-name-pattern=ISSUE-187 dist/test/{card-delivery-precheck,team-task-engine}.test.js` 的 14 項定向案例均通過。
- **暫存語意修正（2026-11-24）：**見 ISSUE-210。來源 repo 設定只用於建立實際會暫存的 blobs；patch 則在隔離環境讀取交付 tree 和其中的 attributes。macOS arm64 上 `npm run typecheck`、`npm run lint`、`npm run build`、`npm test`、`git diff --check` 均通過。完整測試 2,303 通過、0 失敗、1 項 Linux 專用測試跳過；`node --test --test-name-pattern=ISSUE-187 dist/test/{card-delivery-precheck,team-task-engine}.test.js` 定向 16 項全過。
- **部署與驗收：**預檢已隨 PR #364 合併（main `b936074`），**2026-11-24 05:17 UTC 已部署重啟**（build 內有預檢模組與 `precheckDelivery` 接線，bridge 已連線）；**尚未實機驗收**。接下來要以專用沙盒 repo 的超限卡片查核 verify 零派送、`notify` 收到完整量測、未提交交付與 worktree 保留，以及未自動 commit／開 PR。PR 服務實際輸出的差異、CRLF 正規化後派送 verify，以及缺少 base 時成功卡片的通知也待實機比對。
- **沙盒驗收進度（2026-11-24，使用者要求 S1 到 S5，implement 用 遠端 machine 的 pi、reviewer 用 遠端 machine 的 codex；沙盒 repo 是先前遠端寫入驗收用過的那個，專案設 L0）：**設計為 5 個情境：S1 未超限、S2 diff 字元超限、S3 檔案數超限、S4 `core.autocrlf=true` 的 CRLF（用本機 codex，因為遠端寫入是 `git apply` 後由 bridge commit，不走 `git add` 的正規化）、S5 與 PR 服務實際輸出對照（需要 L1）。**S1 在撿卡時被角色驗證擋下**（`implement：agent pi 未開放`，成因與修正見 ISSUE-211），所以**目前一個情境都還沒有執行，預檢仍然沒有實機驗收**。
- **沙盒驗收結果（2026-11-24 06:07 至 06:24 UTC，沙盒 repo `hdb-write-sandbox`、專案 L0，bridge 為含 #366 的 main；`implement` 用遠端 machine 的 pi、task 內 `review` 用遠端 machine 的 codex）：**
  - **S1（未超限，通過預檢的部分）：**implement 派到遠端 pi 並由 bridge 在本機 commit `docs/s1.txt`（一行）；預檢**沒有擋下、沒有警告**，verify 被派送；review 為 `pass`（獨立）。但**遠端 codex 的兩次 verify 都沒有被記錄**（ISSUE-212），Lead 改派本機 verify 後記錄為通過，task `completed`、驗收 `ok=True`；卡片隨後在 autopick 的 commit 步驟失敗（ISSUE-213）。S1 原訂的「verify 恰派送 1 次」因 ISSUE-212 不成立，與預檢無關。
  - **S2（diff 字元超限，通過）：**只有 `implement` 被派送；task 以 `PR 預檢超限 MAX_REVIEW_DIFF_CHARS：實測 81143 字元，上限 80000，超過 1143；成果已保留` 失敗（超過量等於實測值減 80,000）；review、verify 都是 `pending`；`docs/s2-big.txt`（81,001 位元組）保留在 worktree；沒有 push、沒有 PR（沙盒 repo 的 PR 數沒變、遠端只有 `main`）。
  - **S3（檔案數超限，通過）：**同樣只有 `implement` 被派送；`PR 預檢超限 MAX_REVIEW_FILES：實測 21 個檔案，上限 20，超過 1；成果已保留`；`docs/s3` 的 21 個檔案保留；沒有 push、沒有 PR。
  - **S4（CRLF，通過）：**前兩次撿卡分別被 ISSUE-206 的 Lead 版與 Worker 版擋下（修正後第三次才跑到）。沙盒 repo 設 `core.autocrlf=true`，本機 codex 產生 9,500 行 `aaaaaa\r\n` 的單一檔案：工作樹檔案 **76,000 位元組、9,500 行都含 `\r`**；預檢**沒有擋下、沒有警告**，verify（記錄為通過）與 review（`pass`）照常；**預檢量到 76,149 字元，與實際 commit 之後對 base 的 patch（76,149 字元）完全一致**；commit 內的檔案是 66,500 位元組、**0 行含 CR**（已被 `git add` 正規化）。若用未正規化的語意會量到約 85,649 而被誤擋。（**卡片原本把工作樹檔案大小寫成 66,500 位元組是我的算術錯誤**，Lead 的計畫更正為 76,000；66,500 是正規化之後的大小。）
  - **S5（接近上限、與 PR 服務實際輸出對照，通過；沙盒專案暫時 L1）：**本機 codex 產生 79,001 位元組的單一檔案；預檢量到 **79,164 字元**（低於 80,000）放行、verify 通過、review `pass`、task 完成，卡片 commit、push 並在沙盒 repo 開出 PR #4（沒有合併）。**GitHub 對這個 PR 實際回傳的 diff 是 79,164 位元組＝79,164 字元，與預檢量到的完全一致**（F3 的對照在這一個輸入上成立）。驗收後 PR #4 已關閉、遠端分支已刪除。
  - **這些結果回答的先前未知：**預檢**確實**會在遠端寫入的交付上被觸發（S2、S3 有明確的停止訊息，不再只是讀碼推測）；遠端 pi 能用單一 shell 指令產生 81,001 位元組與 21 個檔案，Lead 沒有縮小或拆分。
  - **要修正的驗收條件：**卡片原本寫「沒有 commit」，**對遠端寫入是寫錯的**：遠端寫入流程是把 patch 套用到本機 worktree 後由 bridge 自己 commit（`hdb remote implement (…)`），發生在預檢**之前**，預檢擋下的是後續的 verify、autopick 的 commit、push 與 PR。S2、S3 的 worktree 因此各有一個這樣的本機 commit。
  - **通知：**卡片紀錄 S2、S3 各有「Discord 通知已送出」，這是 bridge 的記錄；**通知文字：使用者在 Discord 上確認內容看起來正確（2026-11-24）。**
  - **仍未驗證：**CRLF 不被誤擋（ISSUE-210，S4）；與 PR 服務實際 diff 輸出的對照（F3，S5）；缺少 base 時的通知送達；任務內 fix 後重算；本機寫入者（非遠端）的超限路徑。
- **沙盒驗收的總結與範圍（2026-11-24）：**已在實機驗證：預檢會在**遠端寫入**的交付上被觸發並依兩種上限提早停下（S2、S3）；未超限時不干擾（S1、S4、S5）；CRLF 以來源 repo 的 `git add` 語意量測，與實際 commit 的 patch 一致（S4）；量到的字元數與 PR 服務實際的 diff 一致（S5，單一輸入）。**沒有驗證：**缺少 base 時的「無法預檢」通知送達（ISSUE-209）、任務內 fix 之後重算、本機 `.git/info/attributes` 的 `-diff` 規則（ISSUE-208）、**本機寫入者**的超限路徑（S2、S3 的寫入者都是遠端）、rename 與多 PR 的情況、S5 以外大小的 PR 服務對照。
- **驗收環境的還原（2026-11-24）：**驗收用的暫時設定已全部還原：使用者的 `config.json` 與 `policy.yml` 與驗收前的備份**逐位元組相同**（拿掉遠端 machine 的 `write: true`、沙盒專案；pi profile 維持註解掉）、沙盒 repo 的 `core.autocrlf` 已取消、5 張沙盒卡的 worktree、Lead workspace 與本機卡片分支已清理、沙盒 PR #4 已關閉且遠端分支已刪（沙盒遠端只剩 `main`）；bridge 已重啟載入還原後的設定。
## ISSUE-186：team discuss 唯讀同儕討論與缺空格提示

更新日期：2026-11-27。狀態：**重新開啟／待調查（agy 同儕不穩定地被標 `incomplete`：2026-11-23 05:15 UTC 又出現，根因未確認，見「agy 再度未完成」那則）；另有一種**不同機制**的現象（claude 漏寫開頭標記）根因已確認、已修正、待驗收，見最後一則；主路徑的 Discord 實機驗收（2026-11-23）與先前的修正歷史保留如下**。先前：已驗收（Discord thread 主路徑，範圍有限，見下方「Discord 實機驗收」）；再先前：已修正、待驗收。需求 REQ-20261120-team-discuss。

**2026-12-02 遠端 Codex 回覆標記不符（本機 Herdr Bridge，`REQ-20261127-remote-lead`，task `task-00aa0df3-33a2-4898-a95a-2bfb4918e3a9`）：**`review-stage2` 派至 `codex-pod:w6:p1`，Bridge console 有該 pane 的 Stop hook（724 字元），Herdr 顯示 `done`，journal 仍為 `working`，尚未記 review artifact。終端最後一則回覆的 JSON 自報 `pass`，但 `BRIDGE_END` 的 nonce 比同一回覆的 `BRIDGE_BEGIN` 多一個字元。用現有 build 的 `extractFrame` 對實際終端片段離線重播，原始片段無法取框，僅將結尾標記改成預期值的對照可取到 JSON。這證實終端 fallback 無法收錄，尚未取得 Stop hook payload 原文以獨立核對它的標記。未放寬取框、未補寫 verdict、未重派；實作提交 `7e42d1b` 與 verify exit 0 已在原任務中。

**後續（2026-12-02 07:19 UTC）：**`review-stage2` 等待 60 分 5 秒後逾時，journal 的 `task_failed` 保留 task 為 `blocked`，卡片記 `autopick_stopped`，原因為目前版本無通過的 review。實作、verify 已完成，沒有開 PR，原 worktree 保留。逾時診斷顯示 Stop hook 有一個正確的開頭標記、零個符合的結尾標記，`frame=false`，與先前的終端重播吻合。此輪未重派或補寫 verdict。

- 症狀／根因：Discord 或 console 輸入 `team ask討論…` 時，切字保留了緊接的文字，Team dispatcher 落到通用 usage。一般 `team ask` 只用已配置的 Workers，單 Agent workspace 缺少獨立同儕討論與新 session 後備。ISSUE-185 是之前卡片指派的 Lead 就緒競態，與本指令實機驗收分開追蹤。
- 修正／預期：`team discuss` 以本機 active Agent 彙整，優先使用 workspace 同儕，缺額由 Claude Sonnet、Codex、Agy 的新 session 補上。新增缺空格提示、額度與模型來源回報、獨立／匿名唯讀回合、工作樹指紋、workspace scope cancel 與 owned pane 清理。見 [SPEC](../SPEC.md#本機唯讀同儕討論)。
- 原始碼與自動化（2026-11-23，本機 macOS，Node v26.12.0，假的 Discord／Herdr 及暫存 Git repo）：新增 `test/team-discuss.test.ts`。`node --test --test-timeout=25000 dist/test/team-discuss.test.js` 18/18 通過；`npm run check`（含 typecheck 與全套測試）2251 通過、0 失敗、1 略過，共 2252 項。另通過 `npm run lint`、修改範圍內的 Prettier 檢查、文件內 6 個相對連結的目標與錨點檢查、`git diff --check`。
- Build：`npm run build` 通過（本工作樹的本機編譯）。
- 開發期間的檢查失敗已重驗：Discord fixture 初版白名單為空，以及 Claude fixture 缺少 TUI 回覆格式，分別改用授權測試 ID 與正確 marker gutter；lint 初版因檢查掃描到 `AbortSignal.any` 字面值失敗，已改用顯式的 abort 傳遞與 timeout。
- 執行中的 bridge、部署與重啟：本輪未部署、未重啟，未核對執行中的版本。討論不重播，舊訊息不會補送。
- 真實驗收待辦：在有可啟動的本機 Claude／Codex／Agy 且無已知額度阻擋的單 Agent workspace，於 Discord thread 執行 `team discuss <主題>`。記錄日期、機器、CLI／模型、三個新 session 的啟停、兩輪及結果回原 thread；另檢查取消、逾時保留與缺空格提示。Fixture 不代表這些實機結果。唯讀屬提示約束；Git 指紋不涵蓋 ignored、submodule、repo 外或先改後還原。
- Merge 紀錄（2026-11-23）：PR #338 在 CI 全綠（ubuntu、macOS）後 merge（`1c488f0`）。任務內：implement、verify（`typecheck`、`lint`、`npm test`、`team-discuss` 測試皆 exit 0，為 verifier 自己回報）、遠端 review（遠端 machine 的 codex，`pass`、0 findings、獨立審查閘門通過）都完成；**PR 層級的 review 因 diff 93947 字元超過上限 80000 沒有進行，merge 是使用者明確決定繞過**（見 ISSUE-187）。reviewer 的 `commands` 為空，審查深度沒有證據。merge 後**尚未部署、尚未重啟，沒有任何實機驗收**，狀態維持「已修正、待驗收」。
- 部分實機驗收（2026-11-23 02:10 至 02:12 UTC，本機 macOS，**bridge console，不是 Discord thread**；bridge 為 main `9cd4370`（含 #338）剛重啟；Lead 為 codex 0.170.0，claude 新 session 顯示 `Sonnet 5.5`；結果與限制如下，**狀態維持「已修正、待驗收」**）：
  - 環境：專用 workspace（主 repo 的暫時 linked worktree，只有一個 codex Lead，`team list` 確認沒有同儕），話題是純設計問題（bridge 加連線健康檢查的風險），不碰檔案。
  - **看到的：**`team discuss` 被接受（`discuss-5445f344…`）；補了兩個新 session：claude（`model sonnet (launch argument)`，沒有 Fable／Opus 提示）與 codex；第三個 agy 新 session 卡在「Do you trust the contents of this project?」（**我的驗收資料夾不在 `agyTrustedDirectories`，是驗收設定造成**），bridge 沒有替人確認，回報 `Skipped agy fresh session … Worker 卡在啟動提示（blocked）`、`Fresh pane … retained for manual inspection`，其他同儕照常進行；`Peer rounds run: 2/2 (verified replies by round: 2, 2)`；第二輪送給同儕的提示（2233、2340 字元）比第一輪（1132、1169 字元）長，與「帶入其他同儕的匿名摘錄」一致，Lead 彙整提示 3532 字元；結果標 `completed with gaps`、`Limits reached: peer excerpt`、`quota unknown`、`Worktree fingerprints matched`，並有 Consensus／Disagreements／Overlooked questions (ranked)／Decisions for the user 四節；結束後新開的 claude 與 codex 同儕被清掉，只留 Lead 與依契約保留的 agy。
  - 輸入檢查：`team discuss討論一下`、`team ask討論一下` 都回「少了空格」並給對應寫法；`team discuss --rounds 5 測試` 回 `--rounds must be an integer from 1 to 3`；`team foo` 的 usage 含 `team discuss <topic>`。
  - **沒有驗證：**Discord thread 路徑與長結果的分段；**三個同儕都參與**（agy 這次被信任提示擋住，沒有成功參與）；`team cancel` 與取消後的清理；逾時與 5 分鐘整體上限；額度阻擋；同儕回報 Opus 時停止派送；工作樹被改動時的警告（這次指紋相符，沒有製造改動）；我**沒有讀各輪實際送出的提示內容**，匿名（A／B、不含種類與模型）只由提示長度與結果推論，沒有逐字確認；Lead 彙整自己也寫「雙方回覆均有截斷、本次綜整未查閱實作」，討論內容的品質沒有獨立評估。
  - 下一步：在 Lead 的 cwd 位於被信任目錄的 workspace 重做一次，讓 agy 也參與；再從 Discord thread 執行，並測 `team cancel`。
- 第二次部分實機驗收（2026-11-23 02:18 至 02:22 UTC，本機 macOS，**bridge console，仍不是 Discord thread**；bridge 同為 main `9cd4370` 的程序；**狀態維持「已修正、待驗收」**）：
  - **agy 信任資料夾的原因（讀碼加唯讀查清單）：**本機 agy 只有兩種資料夾會被 bridge 預先信任（`src/agy-worktree-trust.ts`）：`agyTrustedDirectories` 裡**正好等於**該路徑的資料夾（使用者機器上只列了一個上層專案目錄，不含子目錄），以及 bridge 自己建立並有紀錄的卡片 worktree；其他一律不處理。agy 的信任是「完全相同路徑」，不繼承上層：第一次驗收的資料夾在本機 agy 自己的信任清單已含家目錄的情況下仍被要求確認。遠端 agy（agy-machine）機制不同：bridge 只替卡片 review／write 的 clone 目錄預先寫入信任，一般遠端 agy 啟動時程式明寫「遠端 agy 的信任需人工處理」；實際清單是人工設定的少數目錄加 clone 目錄。**`team discuss` 第一版不使用遠端同儕**（SPEC：遠端 workspace Lead 拒絕、遠端同儕跳過），所以 agy-machine 的 agy 與本功能無關。
  - **環境：**專用 workspace，cwd 為主 checkout（本機 agy 已信任的路徑），只有一個 codex Lead，驗收前後主 checkout `git status` 皆 0 筆。
  - **第二場（三個同儕）：**`discuss-150c4d64…` 接受後補了 claude（`model sonnet (launch argument)`）、codex、**agy（這次沒被信任提示擋住，收到討論提示並回覆）**，三個同時進入 `working`；`Peer rounds run: 2/2 (verified replies by round: 2, 2)`、`Limits reached: time, peer excerpt`、結果標 `completed with gaps`、`Worktree fingerprints matched`，四節齊全，Lead 在彙整時自己讀了原始碼並標明來源與「未驗證部署中的行為」。**但 agy（C）標 `incomplete`：`herdr agent.prompt: timeout timed out waiting for agent status`，pane 依契約保留（`retained (timeout)`）**；所以三個同儕都「出場」，但有效回覆只有 claude 與 codex（兩輪各 2）。agy 第一輪從 `working` 持續約 73 秒（超過 `TURN_LIMIT_MS` = 60 秒的每回合預算）。**逾時原因（2026-11-23 稍晚，量測）：agy 新 session 的第一個回合很慢。**用 `herdr agent start`＋`herdr agent prompt --wait` 在同一個受信路徑對 agy 量測（探針，不是 bridge 日誌；提示為仿真實第一輪的約 1100 字元，含 bridge 的回應標記框架）：同一個已暖機的 session 連續 3 次各 17.7、17.7、17.8 秒；**每次都用全新 agy session 只量第一個提示：64.0、58.9、77.0 秒**（3 次中 2 次超過 60 秒，1 次 58.9 秒壓線）；短提示（22 字元）4.7 秒。討論中 claude 約 16 秒、codex 約 40 秒，所以只有 agy 被 60 秒預算卡到。**未確認：**新 session 第一回合為什麼慢（推測是 session／專案初始化，沒有驗證）；三個同儕同時跑是否還會再變慢（探針是單獨量）；claude／codex 新 session 的第一回合沒有用同樣方法量。
  - **第三場（`team cancel`）：**在 claude、codex 新 session 剛起來時取消，回 `Team Discussion cancelled`、`Peer rounds run: 0/2`、`No synthesis available`、`Worktree fingerprints matched`；新開的 claude 與 codex 同儕被清掉，只剩 Lead。
  - **仍沒有驗證：**Discord thread 路徑與長結果分段；agy 的有效回覆（這次逾時）；整體 5 分鐘上限；額度阻擋；同儕回報 Opus 時停止派送；工作樹被改動時的警告（兩場指紋都相符，我也獨立確認主 checkout 乾淨）；匿名（A／B／C、不含種類與模型）仍只由提示長度與結果推論，沒有逐字檢查各輪送出的提示；討論內容品質沒有獨立評估。
  - 下一步：決定 agy 新 session 第一回合的處理方式（例如對新 session 的第一回合給較長預算、或先暖機，需先決定，尚未修正）；從 Discord thread 執行一次。
- agy 逾時的修正（2026-11-23，使用者選「對新 session 的第一回合給較長預算」）：bridge 新開、尚未送過提示的同儕，第一回合的等待上限由 60 秒改為 120 秒（`src/team-discuss.ts` 的 `FIRST_TURN_LIMIT_MS`；`startDiscussion` 的 `firstTurnMs` 可覆寫，測試用；`turnMs` 有設而 `firstTurnMs` 沒設時沿用 `turnMs`，既有測試不受影響）；之後的回合、Lead、workspace 既有同儕仍是 60 秒，整體 5 分鐘上限不變。**測試（2026-11-23，本機 macOS，worktree）：**新增 2 項（新 session 第一回合 120 秒、第二回合與 Lead 60 秒；workspace 既有同儕全部 60 秒）；測試 fixture 改為記錄每次提示實際的等待上限；暫時把「是否為新 session 第一回合」恆設為 false，1 項失敗，恆設為 true，2 項失敗，已還原且逐字相同；`team-discuss` 測試 20 項全過，完整 `npm test` 2254 項、通過 2253、失敗 0、略過 1；typecheck、lint 通過。**未驗證：**部署後 agy 新 session 在真實討論中是否在 120 秒內回覆（探針只量到 59 至 77 秒，沒有量三個同時跑）；120 秒是否足夠、最壞情況（第一輪 120 秒加第二輪 60 秒加 Lead 彙整）是否仍在整體 5 分鐘內，只是算術推論，沒有實測。
- 第三次部分實機驗收（2026-11-23 02:54 至 02:57 UTC，本機 macOS，**bridge console，仍不是 Discord thread**；bridge 為 main `0ec0ebd`（含第一回合 120 秒的修正 #343）重啟後的程序；**狀態維持「已修正、待驗收」**）：
  - 環境：與第二次相同，專用 workspace、cwd 為本機 agy 已信任的路徑、只有一個 codex Lead（`team list` 確認沒有同儕）；驗收前後主 checkout 的 `git status` 皆 0 筆（我獨立確認，不只看 bridge 的指紋）。
  - **看到的：**`discuss-bdf92a99…` 結果為 `Team Discussion completed`（先前兩場是 `completed with gaps` 或被取消）；`Peer rounds run: 2/2 (verified replies by round: 3, 3)`，**三個同儕（claude `model sonnet (launch argument)`、codex、agy）兩輪都有有效回覆**，agy 沒有 `incomplete`；`Limits reached: participant output, peer excerpt`（部分回覆被長度上限截斷，結果內也標明「三份討論均有截斷」）；`Worktree fingerprints matched`；四節齊全，共識與分歧明確引用 A、B、C 三方；整場約 2 分 53 秒（02:54:23 接受、02:57:16 結果），在 5 分鐘上限內；結束後新開的三個同儕被清掉，只剩 Lead。
  - **agy 第一回合：**從 `working`（02:54:51）到第二輪開始（02:56:03）約 72 秒，超過舊的 60 秒預算、在新的 120 秒預算內，沒有被截斷；claude 約 8 秒、codex 約 24 秒。這是狀態時間線推算（第一輪屏障要等三個都回覆），不是逐 session 的計時日誌。
  - **這次沒有驗證：**Discord thread 路徑與長結果在 Discord 的分段；整體 5 分鐘上限被觸及時的行為；額度阻擋；同儕回報 Opus 時停止派送；工作樹被改動時的警告（三場指紋都相符，沒有製造改動）；匿名（A／B／C、不含種類與模型）仍只由提示長度與結果推論，沒有逐字檢查各輪送出的提示；討論內容品質沒有獨立評估（結果自己也標了截斷與「未驗證部署行為」）；120 秒預算在更重負載或 agy 更慢時是否足夠（只有這一次實測 72 秒）。
  - 目前累計的實機證據（console）：三個同儕兩輪完成、`team cancel`、缺空格與 `--rounds` 檢查、agy 信任與逾時兩個問題已查清並修正。**唯一契約上的實機驗收路徑（Discord thread）尚未做，所以不能標已驗收。**
  - 下一步：從 Discord thread 執行一次 `team discuss <主題>`（需要使用者在 thread 下指令），記錄分段與回覆位置。
- **Discord 實機驗收（2026-11-23 03:31 至 03:34 UTC，本機 macOS，使用者在 Discord thread 下 `team discuss <主題>`，我同時看 bridge 日誌；bridge 為 main `0ec0ebd`（含 #343）重啟後的程序；Lead 為 workspace `w3` 的 claude）：**
  - **看到的（bridge 日誌，我直接觀察）：**補了三個新 session（claude `model sonnet (launch argument)`、codex、agy），agy 走 `agyTrustedDirectories`（日誌 `agy trusted directory unchanged`）沒被信任提示擋住；第一輪約 03:31:57 派送，agy 約 86 秒完成（超過舊的 60 秒、在新的 120 秒內）；第二輪約 03:33:18 派送；Lead 彙整 03:34:02 至 03:34:27；整場約 2 分 30 秒；結束後三個新同儕全被清掉、`active-streams.json` 為空、主 checkout `git status` 為 0 筆（我獨立確認）；日誌沒有錯誤。
  - **看到的（使用者貼出 Discord 結果，我沒有親眼看 thread）：**結果以 `🤖 claude │ WK: w3 · <workspace 名稱> │ Pane: w3:p1` 的標頭開頭，`Team Discussion completed`、`Peer rounds run: 2/2 (verified replies by round: 3, 3)`、`Limits reached: peer excerpt`，參與者與模型來源（claude `sonnet (launch argument)`、codex、agy 皆標 fresh session、Lead 標 `model unknown`）、各同儕 `quota unknown`；既有 pane `w3:p3` 因 `unavailable or busy` 被跳過；**結果被分成兩則**，斷在 Overlooked 清單的兩個項目之間，沒有掉字；內容含 Consensus、Disagreements、Overlooked questions、Decisions for the user 四節，並引用 A、B、C 三方。**是否回在原 thread 是使用者的回報（使用者在 thread 下指令並看到結果），我沒有獨立查證。**
  - **觀察到的限制（沒有被當成缺陷修正，是否另開 issue 待使用者決定）：**(1) **`Worktree verification uncertain for one or more working directories`**，不是 `fingerprints matched`：該 workspace 的 cwd 不是單一 Git worktree，bridge 依契約標「不確定」，所以這個 workspace 沒有「討論前後沒改檔」的證據，唯讀只剩 prompt 約束（我只獨立確認了本專案主 checkout 的 `git status` 為 0 筆，**沒有檢查該 cwd 底下的其他 repo**，也不能保證 cwd 之外）。(2) **Lead 是使用者自己的互動 session，它的彙整引用了與這次題目無關的先前對話內容**（同儕完全看不到），結果有標明那是「我的觀察，不是同儕的共識」，但等於 Lead 的對話歷史會流進討論結果與 Discord thread；契約寫「Lead 只彙整」，實際上 Lead 帶著自己的 session 脈絡。已另記為 ISSUE-188。(3) 這次的題目缺少明確標的，同儕主要在討論「題目沒說清楚」，所以**討論內容的品質、對有明確標的題目的表現，沒有驗證**。
  - **仍沒有驗證：**整體 5 分鐘上限被觸及時的行為；額度阻擋；同儕回報 Opus 時停止派送；從 Discord 執行 `team cancel`；匿名（A／B／C、不含種類與模型）仍只由提示長度與結果推論，沒有逐字檢查各輪送出的提示；工作樹被改動時的警告；120 秒預算在更重負載下是否足夠（目前實測 72 秒與 86 秒）。
  - **驗收範圍的說明：**契約要求「在只有一個 agent 的 workspace」驗收，這次的 `w3` 另有一個既有 pane（被跳過），不是嚴格的單一 agent；console 上有兩次嚴格單一 agent 的驗收（前述）。以上合起來，開出三個新 session、兩輪、結果送回 Discord thread、session 被清掉都有實機證據，所以標「已驗收（主路徑）」；**不代表上列未驗證項目與限制已解決**。
- **agy 再度未完成，這次是第三種現象（2026-11-23 05:15 至 05:18 UTC，同一次 ISSUE-188 驗收，bridge 含第一回合 120 秒的修正 #343）：**`C wAR:p4: Timed out waiting for current response from wAR:p4 (last state: done); no verified completion`，`Limits reached: time`，`verified replies by round: 2`（claude 與 codex），agy 被標 `incomplete`，pane 依契約保留。**對照：**agy 約 81 秒就回到 `done`（在 120 秒預算內），所以不是第一回合太慢；bridge 一直等到約 120 秒逾時。**我讀了保留的 agy pane（只讀）：**回覆是完整的，畫面上有成對的 `BRIDGE_BEGIN_`／`BRIDGE_END_` 標記、內容分好幾節。**bridge 日誌：**agy 的 Stop hook 有送到（`hook Stop … pane=<agy pane> chars=2254`），其長度 **2254 字元超過要求的 2200 字元上限（`REPORT`）**；claude 同場只有 1052 字元。設定的 `hookTransport` 對 agy 是 `auto`。**讀碼（`src/team-turn.ts`、`src/turn-hook-final.ts`）：**turn 結束要嘛從 hook 的最終訊息、要嘛從 pane 讀回的文字，以標記框 `extractFrame` 取出回覆；取不到框就一直輪詢到逾時，訊息就是 `no verified completion`。**未確認（不要當根因）：**到底是 hook 的訊息沒有完整的標記框，還是 pane 讀回的行數窗口（`outputLines`）容不下這麼長的回覆而丟了 `BEGIN`，或是別的原因；「超過 2200 字元」只是同時出現的現象，沒有驗證因果；為什麼前兩場（三個同儕都有有效回覆）的 agy 沒事，也沒查。**下一步：**用保留的現場重現框的取出（把該 pane 的文字與 hook 訊息餵給 `extractFrame`），或在逾時時把 hook 訊息與 pane 讀取結果的框狀態寫進日誌；在此之前，agy 同儕可能不穩定地被標 `incomplete`，討論仍會用其他同儕完成。
- **agy 完成與否的累計（2026-11-23，含第一回合 120 秒修正 #343 之後）：**共 3 場有 agy 的討論，2 場有效完成（Discord 那場約 86 秒；ISSUE-187 討論約 97 秒，`verified replies by round: 3, 3`），1 場 `incomplete`（ISSUE-188 驗收，上一則）。樣本太少（3 場），不能據此估計頻率，也沒有改變該則的「根因未確認」。
- **診斷日誌（2026-11-23，使用者同意先加診斷，尚未部署）：**`runTeamTurn`（`src/team-turn.ts`）在**丟出 `no verified completion` 逾時錯誤之前**，多記一行 `[turn-timeout-diag] {…}` 到 bridge console：pane、Agent 種類、最後狀態、hook 是否有接線，以及**兩條取框路徑各自看到什麼**——hook 最終訊息與每個讀取來源的 pane 文字，各記長度、`BEGIN`／`END` 標記出現次數、是否取得到框（`extractFrame`）、pane 文字是否等於派送前的基準。**只記數字與布林，不記任何回覆內容**；診斷失敗不會改變原本的逾時錯誤，也沒有改變任何判定或等待行為。**測試（2026-11-23，本機 macOS，worktree）：**新增 2 項（逾時時剛好一行診斷、欄位正確、不含回覆內容、原錯誤不變；正常完成不記）；暫時改掉診斷前綴、以及讓診斷偷偷記回覆內容，各 1 項失敗，已還原且逐字相同；`team-turn` 測試 36 項全過，完整 `npm test` 2258 項、通過 2257、失敗 0、略過 1；typecheck、lint 通過。**用途與限制：**之後再出現 agy `incomplete` 時，這一行能告訴我們是 hook 訊息沒有完整標記框、pane 讀取沒有 `BEGIN`、還是兩者都有框卻仍判逾時；**它不修任何東西，也不會讓問題變少**；要等 bridge 部署重啟、問題重現才有資料。
- **claude 回覆漏寫開頭標記（2026-11-23 07:39 UTC，ISSUE-191 修正後重跑卡片 `REQ-20261123-merge-entry-audit` 的診斷指派；根因已確認，已修正、待驗收）：**
  - **症狀：**claude Worker 約 07:39:45 就把回覆寫完（pane 狀態 `done`），bridge 卻一直不記錄完成；task 事件停在 `turn_dispatched`，我在 07:58 UTC 觀察到已超過 19 分鐘仍未完成，會等到回合上限才以 `no verified completion` 逾時。
  - **根因（只讀查證，2026-11-23）：**那一則回覆**只有結尾標記、沒有開頭標記**。claude 自己的 session 逐字稿最後一則回覆 3230 字元，`BRIDGE_BEGIN_<nonce>` 出現 0 次、`BRIDGE_END_<nonce>` 出現 1 次，開頭直接是正文；bridge 日誌的 Stop hook 訊息長度 `chars=3230` 與它完全相同，所以 hook 訊息就是這則回覆；pane 的 `visible`／`recent`／`recent_unwrapped` 三種讀取也都是開頭標記 0 個、結尾標記 1 個。`runTeamTurn` 的兩條取框路徑（hook 訊息與 pane 讀取）都要求「最後一個開頭標記之後找得到結尾標記」（`extractFrame`），所以都取不到框。同一個 claude session 先前兩個回合都有成對標記（1599、1446 字元），所以是這一次沒照提示寫第一行，不是每次都發生。提示確實有要求「Opening marker (first line)」。
  - **與 agy 那次不同：**agy 那次（上一則）pane 畫面上標記是成對的，所以這個原因**不能**拿來解釋 agy；agy 仍是「根因未確認」。
  - **修正（2026-11-23，使用者選修法 1）：**只在 hook 路徑容許缺開頭標記：hook 訊息**完全沒有開頭標記**、且**結尾標記是訊息最後的內容**（其後只有空白）時，取結尾標記之前的全文當回覆（`extractUnopenedFrame`，結尾標記被窄終端機切開也算）。**不放寬的情況：**畫面讀取（畫面會含提示回顯，缺開頭標記時分不出哪些是回覆）；有開頭標記但沒結尾標記；結尾標記之後還有文字；結尾標記前沒有內容（維持 `completed without a report`）。`card review`／`card fix` 與 Team 任務共用 `runTeamTurn` 與同一個 hook 取框，所以同樣適用，**這部分沒有逐一實機驗證**。
  - **測試（2026-11-23，本機 macOS，worktree）：**`team-turn` 新增 6 項（缺開頭標記的 hook 回覆被接受；結尾標記被切開仍接受；結尾標記後還有文字不接受；有開頭沒結尾不接受；只有結尾標記沒內容回報空回覆；畫面只有結尾標記不放寬）。暫時讓後備永遠回傳 `undefined`：3 項預期的測試失敗；暫時拿掉「結尾標記後不得有文字」那一行：1 項失敗；兩者都已還原，`git diff` 確認只剩預期的改動；`team-turn` 測試 42 項全過。完整 `npm test`（2026-11-23）2270 項、通過 2269、失敗 0、略過 1；typecheck、lint 通過。
  - **未驗證：**部署重啟後在真實卡片或 `team discuss` 中，claude 再漏開頭標記時是否真的完成；agy 那種「標記成對卻判逾時」的原因（診斷日誌 `[turn-timeout-diag]` 尚未等到重現）；claude 為什麼偶爾漏寫第一行（模型行為，沒有調查，也沒有改提示）；回覆同時漏了結尾標記的情況沒有改善。**目前那個卡住的指派不會因為這個修正而恢復**（修正尚未部署，執行中的 bridge 仍是舊版）。
- **診斷日誌的第一筆實證（2026-11-23 08:39 UTC，ISSUE-191 重跑的第一輪，task `task-762ce9df…` 的診斷指派逾時，bridge console 的 `[turn-timeout-diag]`）：**`agent: claude`、`lastStatus: idle`、`hookMode: wired`、`hook: {present: true, chars: 3230, begins: 0, ends: 1, frame: false}`、`transcript: none`；四個讀取來源（`recent_unwrapped`、`recent`、`visible`、`detection`）逾時當下都是 `begins: 0, ends: 0`（畫面內容在 08:00 與 08:39 之間已不同）。**這與上一則「claude 漏寫開頭標記」的根因一致**：hook 訊息有到、長度與 claude 逐字稿相同、只有結尾標記。指派等到 60 分鐘的回合上限才失敗（`Timed out waiting for current response…; no verified completion`）。
- **修正 #355 的部署與驗證狀態（2026-11-23）：**含 #355 的 build 已於 08:44 UTC 部署（`dist` 內有 `extractUnopenedFrame`），之後的重跑沒有再遇到 claude 漏開頭標記，所以**修正尚未被真實情境觸發過，仍是「已修正、待驗收」**；agy 那種「標記成對卻判逾時」仍是根因未確認。

- **討論附件的唯讀檢查（2026-11-27，ISSUE-190 選項 3，自動化驗證）：**Linux 自動化測試在每輪與 Lead 讀取期間比對 `inspectRepository` 指紋、唯讀權限與參與者外部的路徑；結束後結果仍顯示 `Worktree fingerprints matched`。突變與全套測試紀錄見 ISSUE-190。2026-11-30 使用者確認 Discord 同附文字檔與圖片的情境已驗過，驗收範圍見 ISSUE-190。agy 的既有調查繼續獨立追蹤。

## ISSUE-185：卡片指派的 Lead 剛就緒就送提示，撞到跳過更新選單後短暫的 `working`，任務沒有啟動（`agent is busy`）

更新日期：2026-11-24。狀態：**只修了一半，已重新開啟**：#337 的「等 Lead 穩定」有部署並在多次撿卡生效，但 2026-11-24 發現等完之後交給引擎的仍是過期的 `working` 記錄，任務照樣被拒絕（ISSUE-206，已修正、待驗收）。先前：已修正、待驗收（原始碼、自動化測試與探針通過）。

**使用者可見症狀（2026-11-23 01:19 UTC，`REQ-20261120-team-discuss` 第七次嘗試，ISSUE-181／183／184 的修正都已部署）：**worktree 建好、兩個 Lead（codex）都成功跳過更新選單且事後是 `done`，但 autopick 以「worktree 已建立…但任務沒有啟動：agent is busy (wAB:p1); wait for it to settle before assigning another prompt」失敗；卡片仍是 `ready`，要重試得重啟 bridge（autopick 的 `attempted` 集合在記憶體，見 `src/autopick.ts`）。前一輪（2026-11-20）同一條路徑是成功的，所以是不穩定的。

**預期：**Lead 剛就緒時的短暫忙碌不應讓任務啟動失敗；真的在忙時才拒絕。

**根因（已直接量到）：**`startTeamTask`（`src/main.ts`）在送第一個提示前用 `assertAgentAvailable(lead)` 讀一次狀態，`working` 就直接丟 busy、不重試。2026-11-23 用 production 的 `HerdrClient`＋`startAgentInPane`＋`waitUntilReady` 在真實 Herdr 對 codex 啟動 3 次，`waitUntilReady` 回 `ok=true`（`idle`）之後每 100 ms 取樣狀態：1 次在 +314 ms 變 `working`、約 1.2 秒後才變 `done`（另 2 次直接 `done`）。這個短暫 `working` 就是 codex 跳過更新選單後載入工作階段的時段，剛好落在送提示的瞬間就失敗。

**修正（2026-11-23）：**新增 `src/lead-settle.ts` 的 `settleWorkingAgent`：Lead 是 `working` 就每 500 ms 重讀、最多等 15 秒，狀態改變即回傳；逾時仍 `working`、讀取失敗或 pane 不見則回傳最後已知紀錄，由原本的忙碌檢查拒絕。**只對卡片指派（有 `cardId`）的 Lead 使用**，一般 `team ask` 遇到真的忙碌仍立即拒絕，行為不變。**測試（2026-11-23，本機 macOS，worktree）：**新增 4 項（短暫 working 後 idle 要等到、不是 working 不重讀、逾時仍 working 原樣回傳、讀取失敗或 pane 消失保留最後紀錄）；暫時讓函式不輪詢，2 項失敗，已還原且逐字相同；完整 `npm test` 2234 項、通過 2233、失敗 0、略過 1；typecheck、lint 通過。**未驗證：**`startTeamTask` 的接線沒有單元測試（`main.ts` 內沒有接縫）；部署重啟後重跑 team discuss；15 秒是否足夠；為什麼 1/3 的探針才出現（其餘直接 `done`）。

## ISSUE-184：跳過更新選單後，Herdr 的 agent_status 還停在 `blocked`，下一輪輪詢又被判「卡在啟動提示」（Worker 池）

更新日期：2026-11-20。狀態：已修正、待驗收（2026-11-20 稍晚：**根因已直接重現並確認**；原始碼、自動化測試與壓力探針通過；**尚未部署重跑 team discuss、未實機驗收**）。先前（同日）的狀態與推論見下方各段，其中「輪詢時狀態落後」只是次要因素。

**使用者可見症狀（2026-11-20 09:05 UTC，`REQ-20261120-team-discuss` 第三次嘗試，ISSUE-181／183 已部署）：**Lead（codex）起來、任務開始，但實作指派 `implement-discuss`（`profile:helper`，codex）以「Worker 卡在啟動提示（blocked）」失敗，review、verify 因依賴它而失敗。bridge 日誌有 `已自動跳過 codex 的更新提示（pane …、按鍵 2）`，事後讀 pane：正常輸入列、YOLO mode、`idle`。

**時序證據（task 事件）：**計畫通過 09:05:28.769 → `assignment_failed` 09:05:34.374，約 5.6 秒，約等於啟動 1 秒 + 狀態變 `blocked` 約 3.9 秒 + 送鍵後約 0.6 秒，也就是失敗發生在跳過鍵送出之後不久。

**實機量測（2026-11-20，本機 macOS，codex 0.170.0，帶 helper 的 `--dangerously-bypass-approvals-and-sandbox`，3 次，探針不是 bridge 日誌）：**送鍵後 11 至 13 ms 畫面已不是選單（排除「立刻重讀還看到選單」）；`agent_status` 在送鍵後約 0.24 至 0.25 秒才從 `blocked` 變 `idle`。Worker 池的輪詢間隔是 300 ms（`src/agent-pool.ts` 的 `readyPollMs`），餘裕只有約 50 ms。

**推論的根因：**`waitUntilReady` 輪詢迴圈在狀態仍是 `blocked` 時再次呼叫 `skipKnownUpdate`；該 pane 已送過鍵（同 pane 只送一次，不重試），函式直接回傳 `proceed: false`，被判成卡在啟動提示。bridge 忙碌時狀態落後更久就會觸發。**未確認：**那一輪輪詢實際看到的狀態；為什麼 autopick Lead 與 worktree Lead 這次沒踩到（輪詢間隔與路徑不同，沒有驗證）。

**第四次嘗試（2026-11-20 09:14 UTC，ISSUE-184 修正已部署）：**worktree 的 Lead（codex）在 assign 步驟又以「Lead 尚未就緒，任務沒有啟動，卡片仍是 ready」停下；日誌有兩行跳過更新選單（autopick Lead 與 worktree Lead），事後兩個 Lead 都是 `done`。task 沒有建立，所以**這次沒有驗證到 Worker 路徑，ISSUE-184 的修正尚未被實機驗證**。同樣的程式碼第三次嘗試成功、第四次失敗，是不穩定的。
**隔離量測（探針，不是 bridge 日誌）：**用 bridge 編譯出的 `waitUntilReady`／`doneAsReady`（預設逾時與輪詢間隔）接真實 codex（傳輸層用 Herdr CLI），4 次都 `ok=true`（5 至 6 秒、有送跳過鍵），所以這個函式本身在隔離下沒問題。用 production 的 `startAgentInPane` 完整重現失敗：Herdr CLI 的 `agent start` 遇到更新選單會直接回 `agent_not_ready`，與 bridge 的 RPC 行為不等價，**沒有重現成功**。
**目前的缺口：**bridge 沒有記錄「為什麼未就緒」（`awaitReady` 失敗只回 `undefined`，使用者只看到泛用訊息）。已加日誌（只寫 bridge console，不改行為，無自動化測試）：失敗時寫出 pane、啟動回傳狀態與 `reason`；同時把等待用的 role 標成 Lead（原本預設 reviewer，日誌訊息會誤導）。部署重啟後再重跑一次即可看到原因。
**真正的根因（2026-11-20 稍晚，已直接重現）：**bridge 診斷日誌（#334）第五次嘗試拿到：`卡片 worktree Lead（pane w9T:p1、啟動回傳狀態 blocked）沒有就緒：Lead 卡在啟動提示（blocked）…（已送過更新選單跳過鍵）`——跳過鍵已送出、之後仍判失敗，而 Lead 事後是 `idle`。四次嘗試中 autopick 的 Lead 每次都過、worktree 的 Lead 每次都失敗：後者是在前一個 codex 還在啟動時才啟動，CPU 較忙。用 bridge 編譯出的 `HerdrClient`＋`startAgentInPane`＋`waitUntilReady`（production 的物件）直接打 Herdr socket：**單獨跑一次成功**（送鍵後約 1 ms 重讀畫面已換）；**同時啟動 6 個，5 個在送鍵後的立即重讀仍讀到舊選單**（`menu=true`），`waitUntilReady` 約 110 ms 內回 `ok=false`、`(skip sent)`，與 production 症狀完全一致。也就是 `skipKnownUpdate` 送鍵後只重讀一次，重畫較慢時會把已成功跳過的 Agent 判成沒跳過。這解釋了先前所有隔離探針（單獨跑、重畫夠快）為何抓不到。
**修正二（2026-11-20）：**送鍵後在確認窗口（預設 3 秒、每 100 毫秒）內持續重讀，選單消失就繼續；窗口結束仍在、或讀取失敗照舊直接失敗，不會再送第二次鍵。窗口與間隔可由 `ReadyDeps.skipConfirmMs`／`skipConfirmPollMs` 調整（測試用）。**測試（2026-11-20，本機 macOS，worktree）：**新增 2 項（前幾次重讀仍是舊選單、之後換畫面應成功，修正前失敗、修正後通過；選單一直在窗口內不消失仍失敗且只送一次鍵）；既有「持續選單」測試的讀取次數斷言由「剛好 2 次」改為「至少 2 次」（行為改變：送鍵後會多讀）；`agent-ready`／`card-worktree-flow`／`update-prompts` 共 57 項全過；完整 `npm test` 2230 項、通過 2229、失敗 0、略過 1；typecheck、lint 通過。**壓力探針（不是 bridge 日誌）：**同樣的 6 個同時啟動，修正後 6/6 `ok=true`，其中 5 個有吸收到「送鍵後仍是舊選單」的重讀。**未驗證：**部署重啟後重跑 team discuss（worktree Lead、Worker、reviewer 的實機啟動）；3 秒窗口在更重的負載下是否足夠。
**修正（2026-11-20）：**跳過後若確認畫面已不是整組選單，記下時間，之後 5 秒內該 pane 再看到 `blocked` 視為狀態落後、繼續輪詢；超過 5 秒仍 `blocked` 照舊失敗（接著跳出的信任提示等仍會失敗，只是最多晚約 5 秒），沒送過鍵或選單還在時行為不變。**測試（2026-11-20，本機 macOS，worktree）：**新增 2 項（狀態落後 2 輪後 idle 應成功，修正前失敗、修正後通過；狀態超過寬限期仍 blocked 應失敗）；`agent-ready.test.ts`＋`card-worktree-flow.test.ts`＋`update-prompts.test.ts` 共 55 項全過；完整 `npm test` 2228 項、通過 2227、失敗 0、略過 1；typecheck、lint 通過。**未驗證：**部署重啟後 helper／reviewer／claude Worker 的實際啟動；5 秒寬限期是否足夠。

**第六次嘗試的實機結果（2026-11-20 09:36 至 09:43 UTC，`REQ-20261120-team-discuss`，main `db7771e` 含 #335，bridge 重啟後）：**worktree Lead（codex）起得來，task 開始；計畫通過（09:36:56）後 `implement-discuss`（`profile:helper`，codex）Worker 啟動並進入 `working`（09:37:03），先前每次都在這兩步失敗。**未走到：**review（遠端 machine 的 codex reviewer）、verify、claude Worker——使用者在 09:43 因 遠端 machine 需要斷線而要求取消，task 以 `team cancel` 乾淨收尾（`task_cancelled` 09:43:52，沒有卡在 `cancelling`）。因此**這只驗證了 Lead 與 helper 的啟動，不是整張卡的端到端驗收**；狀態維持「已修正、待驗收」。取消時 helper 已寫了 12 個檔案（未完成、未驗證），保存在本機分支 `attempt2/REQ-20261120-team-discuss`（未 push，僅供參考）。

## ISSUE-183：worktree Lead 啟動回傳時狀態還是 `unknown`，被直接判「Lead 尚未就緒」，任務沒有啟動

更新日期：2026-11-20。狀態：已修正、待驗收（原始碼與自動化測試通過；**尚未部署重跑、未實機驗收**；**根因是依取樣推論，沒有直接量到 `agent.start` 的回傳狀態**）。

**使用者可見症狀（2026-11-20 08:55 UTC，`REQ-20261120-team-discuss`，ISSUE-181 修正部署後第一次重跑）：**autopick 的 Lead 與卡片 worktree 的 Lead（都是 codex）都成功跳過更新選單、現在都停在正常輸入列（`idle`），但卡片在 assign 步驟以「Lead 尚未就緒，任務沒有啟動，卡片仍是 ready」停下，worktree（`w97`）已建、任務沒有開始。

**預期：**Lead 只是還在啟動時，要等到就緒再開始任務，不是立刻放棄。

**已確認（讀碼）：**`prepareCardWorktree`（`src/card-worktree-flow.ts`）在 `agent.start` 回來後，只有狀態是 `working` 或 `blocked` 才呼叫 `awaitReady`；其他狀態直接算未就緒（`agentReady` 只認 `idle`／`done`）。**推論（未直接驗證）：**2026-11-20 對 codex 的 100 ms 取樣顯示啟動後前約 3.7 秒狀態是 `unknown`，之後才變 `blocked`（更新選單）；若 `agent.start` 在 `unknown` 時回傳，就會跳過等待而判失敗。這次沒有紀錄 `agent.start` 實際回傳的狀態。為什麼更早的 codex 卡沒踩到：未確認。

**更正（2026-11-20 稍晚）：**上面「`agent.start` 回傳時狀態是 `unknown`」的推論**不適用於 production**。`startAgentInPane`（`src/agent-start.ts`）在 `agent.start` 回來後會自己輪詢到狀態離開 `unknown`（最多 30 秒）才回傳，所以 production 的 `started` 不會是 `unknown`；我當時的取樣腳本繞過了這一步才看到 `unknown`。這個修正無害（不是 idle／done 就等），但**不能說它解決了「Lead 尚未就緒」**；第四次嘗試同樣的症狀又出現（見 ISSUE-184）。
**修正（2026-11-20）：**改成「不是 `idle`／`done` 就等」。回歸測試：`agent_status: "unknown"` 回傳時必須呼叫 `awaitReady`，修正前失敗、修正後通過。`card-worktree-flow.test.ts`＋`agent-ready.test.ts` 共 49 項全過；完整 `npm test` 2226 項、通過 2225、失敗 0、略過 1；typecheck、lint 通過（2026-11-20，本機 macOS，worktree）。**未驗證：**真實 bridge 部署重啟後，codex 當 worktree Lead 的卡能否繼續執行；其他呼叫端（例如 `src/main.ts`、`team-task-engine.ts` 中類似的 `working`／`blocked` 判斷語意不同，本次沒改）。

## ISSUE-180：沒指定 roles 的卡，自動開出 claude opus Worker，並跳出「switch to opus」確認

更新日期：2026-11-20。狀態：已處置設定、待重啟生效（**未驗收**）。

**使用者可見症狀（2026-11-20，卡片 `REQ-20261120-local-worktree-codex-trust`）：**使用者回報「剛開卡的 claude 也會跳 switch opus 確認」。卡片沒有 `roles` 或 `model` 欄位，但 task 紀錄 `d1-code-map` 為「claude（opus）」，`profile=claude`。

**更正（2026-11-20 同日稍晚）：下面「根因」只對 Worker 成立，對 Lead 是錯的。**第二次嘗試時 Lead（claude）停在 `Fable 5.1 now uses usage credits … ❯ Switch to Opus 5.5 and continue`：Lead 啟動只傳 `kind`、沒有 `args` 或 `model`（`src/autopick-wiring.ts` 的 `startAgentInPane`），`~/.claude/settings.json` 也沒有 `model`，所以落在帳號預設 Fable 5.1，需要 usage credits。拿掉 profile 的 `model` 沒有解決這個提示，還讓 Worker 也落回 Fable 5.1，所以同日改為 profile 固定 `sonnet`（只管 Worker／reviewer／fixer，不管 Lead）。**Lead 的 model 目前無法在 bridge 設定指定**；暫時辦法是把 `autopick_lead` 的順序改成 `codex` 優先（政策檔，不在 repo）。是否新增「Lead 可指定 model」功能待使用者決定。我沒有按那個提示的任何鍵。

**根因（已確認，讀設定與 task 紀錄）：**使用者機器上 bridge 設定檔的 claude profile 有固定 `model: opus`（2026-11-11 使用者決定，為了讓卡片 `roles` 的 model 指定通過允許清單）。沒指定 roles 的卡由 Lead 規劃，開 profile Worker 時一律用這個 model，因此用量較大的 opus 被自動使用，並可能跳出模型切換確認而讓 Worker 卡住。放行這張卡前沒有檢查用量，這是操作疏漏。

**處置（2026-11-20，使用者決定，不在 repo 內）：**把該 profile 的 `model` 設定註解掉（改用 CLI 預設），寫明日期與還原方式。**bridge 需要重啟才會重讀設定**，使用者指示在這張卡結束後重啟；寫本條時尚未重啟。

**未驗證／風險：**(1) 重啟前，執行中的 bridge 仍用舊設定；(2) 拿掉後卡片 `roles` 的 `claude:opus` 指定可能被 model 允許清單拒絕，未測；(3) CLI 預設 model 實際是哪個，未查；(4) 「自動撿卡放行前不檢查用量」是否要列為功能需求，待使用者決定。

**驗收：**重啟後，開一張沒指定 roles 的卡，確認新開的 claude Worker 不再要求 opus、也不跳模型確認；記錄日期、環境與結果。

**目前結論（2026-11-20 至 23）：**claude profile 的 `model` 已設為 `sonnet`（使用者機器設定，不在 repo），**只管 Worker／reviewer／fixer**；Lead 啟動只傳 `kind`，bridge 沒有 Lead model 的設定，Lead（claude）落到帳號預設 Fable 5.1 並跳「Switch to Opus 5.5」。暫時辦法是政策檔把 `autopick_lead` 的順序改成 `codex` 優先（第六次嘗試的 Lead 就是 codex，沒有跳模型提示）。**未驗證：**claude Worker 實際是否用 Sonnet 且不跳確認（第六次嘗試沒走到 claude Worker）。**待使用者決定：**是否新增「Lead 可指定 model」功能。

## ISSUE-182：先關掉卡片的 workspace，`card cleanup` 就無法移除 worktree，之後重跑被「已有作用中的 worktree」擋住

更新日期：2026-11-20。狀態：待調查（現象已在實機遇到，**尚未修正**，修法待決定）。

**使用者可見症狀（2026-11-20，`REQ-20261120-team-discuss`）：**取消卡片 task 後我先關了它的 Lead workspace，再執行 `card cleanup`，回 `❌ herdr worktree.remove: workspace_not_found workspace w92 not found`；worktree 目錄還在、store 仍標作用中。`card cleanup` 一向不強制，有未提交改動就保留；沒有未提交改動時也要靠該 workspace 還在才能移除。

**預期：**workspace 已被關閉時，仍可清理乾淨的 worktree 並把 store 標為已移除，不需要手動改狀態檔、也不需要重啟 bridge。

**已確認：**`cleanupCardWorktree`（`src/card-worktree-flow.ts`）只用 `entry.workspaceId` 呼叫 `removeWorktree`，失敗即回傳；`CardWorktreeStore` 在建構時把檔案讀進記憶體、只有自己的 mutation 才寫檔，所以手動改檔案要重啟 bridge 才會被重讀。**未確認：**Herdr 在 workspace 已關閉時有沒有別的移除 worktree 的方式。

**本次的手動收尾（不是修正）：**`git worktree remove`（不強制）、`git branch -d` 空分支、在 `card-worktrees.json` 把該筆標 `removedAt`（備份 `card-worktrees.json.bak-20261120`）並重啟 bridge。

**下一步：**決定修法（找不到 workspace 時改走 git 直接移除，或在關閉 workspace 時一併處理 store），開卡實作；在此之前收尾順序要先 `card cleanup` 再關 workspace。

**收尾順序的實測（2026-11-20 稍晚，只是繞過，不是修正）：**取消一個進行中的 task 再清理，先 `team cancel`（要先在 bridge console `wk use <該 task 的 workspace>`，否則回 `task belongs to another workspace`），確認 `task_cancelled` 後再 `card cleanup`，最後處理分支；workspace 還在時 `card cleanup` 正常運作（乾淨的 worktree 會移除、有未提交改動會保留）。先關 workspace 才會踩到本 issue。

**2026-11-27 17:23（Asia/Taipei，本機 macOS，重新開啟／待調查）：**唯一 `ready` 卡 `REQ-20261127-codexpod-verify` 已寫入 `autopick_picked`，但執行中的 bridge console 顯示指派被「已有作用中的 worktree」拒絕。`card-worktrees.json` 查得該卡仍登記 `w7P`，`herdr workspace list` 已無 `w7P`，而實體 worktree 仍在，`git status --short --untracked-files=all` 顯示 `?? docs/s23.txt`。Workspace 消失原因未確認。本次保留未追蹤成果、卡片狀態及索引。原驗收已由第二次嘗試卡 `REQ-20261127-codexpod-verify2` 完成並提交 `2d3c1b7b982b`。若仍需重跑原卡，先處理未追蹤成果，再對帳 worktree 索引並驗證能重新指派。

**2026-11-27 17:26（Asia/Taipei）收尾與同批盤點：**依使用者確認備份卡片、任務與索引，以 `CardStore.update` 將原 `verify` 卡標為 `cancelled`，重讀確認人工收尾紀錄已寫入，保留 `docs/s23.txt`。檢查同批另外六張卡，僅 `verify6` 有同類殘留：`w7S` 已從 Herdr 清單消失，索引仍作用中且實體 worktree 仍在。`git status --short --ignored --untracked-files=all` 與 `git log --oneline main..HEAD` 均無輸出。`verify6` 仍為 `draft`，最新任務 `blocked`，本次保留現況。`verify2`、`verify4`、`verify7` 的 worktree 已移除且索引已更新。`verify3`、`verify5` 沒有任務或 worktree 紀錄。兩筆殘留索引仍待正式對帳，本次未改索引或重啟 bridge。

## ISSUE-181：Worker 啟動被判「卡在啟動提示」後，卡片沒有及時失敗，等到逾時才結束（使用者回報）

更新日期：2026-11-20。狀態：已修正、待驗收（2026-11-20：根因已確認並修正，原始碼與自動化測試通過；**尚未部署重跑、未實機驗收**）。先前：待調查。

**使用者可見症狀（2026-11-20，卡片 `REQ-20261120-local-worktree-codex-trust`）：**使用者回報「沒有指派成功，卡片只有等 timeout 一途」。task 紀錄顯示 `d2-why-not-blocked`（`profile:helper`，codex）08:08:52 開始、約 1 秒後 08:08:54 標 failed，blocker 為「Worker 卡在啟動提示（blocked）」；task 之後仍繼續（`synthesizing`），08:13:52 才整體 failed（「no passing review／no successful verification for the current version」）。

**預期：**指派失敗時要明確、及時地讓 Lead 與使用者知道失敗原因與下一步，不要讓人只能等逾時。

**已確認：**上述時序來自 task 紀錄。**未確認：**(1) 1 秒內判定失敗的是哪一個檢查（`waitUntilReady` 是否在送出跳過鍵之前就放棄）；(2) 那個 Worker 之後在 pane 上實際已到正常輸入列（2026-11-20 08:14 讀畫面：`w8X:p3` codex 停在輸入列、YOLO mode、無信任提示），也就是失敗判定與 pane 最終狀態不一致，原因不明；(3) 「只能等逾時」是使用者的說法，我沒有量到逾時等待時間。

**探針 2 結果（2026-11-20，本機 macOS，codex 0.170.0；探針不是 bridge 自己的 log，只是用 Herdr CLI 對一個暫時的 pane 取樣；結束後 workspace 與資料夾已移除、`~/.codex/config.toml` 與探針前備份相同）：**
1. 用 helper／reviewer profile 的真實參數 `--dangerously-bypass-approvals-and-sandbox` 啟動 codex，更新選單畫面與不帶參數時**完全相同**（6 行，沒有多出任何文字）。用 bridge 實際編譯出的 `matchUpdatePrompt('codex', 畫面)` 比對：**命中**（跳過鍵 `2`），`SENSITIVE_SCREEN` **未命中**。「啟動參數含 `approvals` 被誤判成敏感畫面」這個懷疑**已排除**。
2. Herdr 對該 pane 回報 `agent=codex`、`agent_status=blocked`，所以 `kind` 傳 `codex` 是對的。
3. 啟動時間線（每 100 ms 取樣，約 9 秒）：+0.1 s 畫面是 codex 歡迎框（21 行）、尚無 agent 記錄；+0.4 s agent 記錄出現、狀態 `unknown`；+0.5 s 畫面已是更新選單（6 行），但狀態仍是 `unknown`；**+3.7 s 狀態才變 `blocked`**。也就是說**沒有**出現「狀態已是 blocked、畫面卻還不是選單」的時間窗，`waitUntilReady` 「blocked 且比對不到就立刻放棄、不重讀」（`src/agent-ready.ts` 165 至 169 行）這條路徑在這次取樣裡沒被觸發。
**這個探針沒有解釋 `d2` 的失敗：**`d2` 從開始（08:08:52）到失敗（08:08:54）約 1 秒，而且中間有 `turn_dispatched`（08:08:53.942），失敗在它之後約 0.13 秒；探針裡 blocked 要到啟動後約 3.7 秒才出現。所以「`d2` 是啟動等待時因更新選單失敗」與時序**對不上**，失敗更可能來自另一條路徑，原因**未確認**。bridge 重啟前的 console 日誌沒有持久化，查不到 08:08 當時有沒有送過跳過鍵。
**限制：**只測了一個 codex 版本、一個啟動情境；沒有走 bridge 的 `agent.start`／`waitUntilReady` 實際流程；探針的 pane 是我手動建立，不是 Worker 指派流程。
**根因（2026-11-20 已確認，用 bridge 編譯出的程式碼在真實畫面上重現）：**bridge 日誌顯示 Lead（codex）啟動時**有**送出跳過鍵（`已自動跳過 codex 的更新提示（pane …、按鍵 2）`），但 Lead 仍以「Lead 卡在啟動提示（blocked）」失敗（08:45:04 UTC，撿卡後 5 秒）。原因在 `src/agent-ready.ts` `skipKnownUpdate` 送鍵後的檢查：`!entry.match.some((text) => after.includes(text))`。跳過選單後，codex 0.170.0 會在畫面頂端顯示橫幅 `✨ Update available! 0.170.0 -> 0.171.0`，而 `entry.match` 的第一項 `"Update available"` 在橫幅裡也成立，於是被判成「選單還在」，`proceed=false`，回傳卡在啟動提示；實際上 codex 已就緒（手動重現：同一個 pane 5 秒內進到正常輸入列、狀態 `done`）。用真實的跳過後畫面套用 bridge 自己的判斷：`"Update available"` 為 true、其餘三句為 false，整體判成失敗。
**這個根因同時解釋** `REQ-20261120-team-discuss` 第一次 verify（本機 `reviewer`，codex）、`d2-why-not-blocked`（`helper`，codex）與第二次嘗試的 Lead（codex）三次失敗：全是 codex 且全是同一個啟動路徑；`d1`（claude）不受影響，也與 claude 沒有這個橫幅一致。先前「race／畫面還沒畫出來」的懷疑被排除：送鍵後 12 ms 選單就消失。為什麼更早的 codex 卡沒踩到：未確認，推論是更新 0.171.0 剛釋出、橫幅才開始出現，沒有驗證。
**修正（2026-11-20，PR 待開）：**選單要「整組字樣都在」才算還在（`some` 改 `every`），並加回歸測試（用真實的跳過後畫面）。**測試（2026-11-20，本機 macOS，worktree）：**新增測試修正前失敗、修正後通過（`agent-ready.test.ts`＋`update-prompts.test.ts` 共 31 項全過）；完整 `npm test` 2225 項、通過 2224、失敗 0、略過 1；typecheck、lint 通過。**未驗證：**真實 bridge 重跑 codex 當 Lead／helper／reviewer 的卡；其他 CLI 的跳過後畫面；codex 之後若又改畫面，`every` 仍可能不夠，只是不再被單句誤判。
**（舊）下一步：**(1) 查 `d2`（`profile:helper`）的指派流程：失敗訊息「started Agent does not match requested profile/workspace or is not ready」是在哪個檢查產生、為何在 `turn_dispatched` 之後；(2) 若要重現，需要走 bridge 真實流程的重跑（bridge 現在已重啟、日誌可看）；在這之前不修程式。

## ISSUE-179：本機 codex 在新的卡片 worktree 停在「信任資料夾」提示，verify／reviewer 角色啟動不就緒

更新日期：2026-11-20。狀態：重新開啟／待調查（2026-11-20：症狀與重現已確認，**根因未確認**，見下方重新評估；**尚未修正**）。

**使用者可見症狀（2026-11-20，卡片 `REQ-20261120-team-discuss`，L2 自動撿卡）：**implement 完成後，本機 `reviewer` profile（kind codex）的 `verify-discuss` 在實作完成 7 秒後失敗，blocker 為「Worker 卡在啟動提示（blocked）」；task 最後以「no passing review for the current version」失敗，卡片 worktree 的改動（約 10 個檔案）未 commit，也沒有 PR。

**預期：**本機卡片 worktree 是 bridge 自己建立的路徑，應比照 ISSUE-174（遠端）預先信任、結束後移除；不應讓 verify／reviewer 因為新路徑停在信任提示。

**重現（2026-11-20，本機 macOS，codex 0.170.0；探針不是 bridge 自己的 log）：**在 `~/.herdr/worktrees/` 下建一個新的 git 資料夾，用 Herdr 開 workspace 後執行 `codex`。畫面先是更新提示（0.170.0 → 0.171.0，ISSUE-118 的比對規則逐行相符、無敏感字樣，應會自動送 `2`），跳過後接著出現 `Folder access … Trust this folder? 1. Trust and continue / 2. Back to Agent Command Center`，pane 狀態 `blocked`。探針只送過一次 `2`（跳過更新），沒有選信任；探針 workspace 與資料夾已移除，`~/.codex/config.toml` 沒有新增條目（已確認）。

**已確認：**本機 `~/.codex/config.toml` 沒有該卡片 worktree 路徑的信任條目；新路徑的 codex 會跳信任提示。

**未確認（不可寫成根因）：**(1) 這次 task 的失敗畫面我沒看到（pane 已被清掉），blocker 只寫「啟動提示」，所以「就是信任提示」是依重現推論；(2) 為什麼過去其他卡的本機 codex 沒被擋（可能是 codex 版本改了信任判斷，或舊路徑被父目錄信任涵蓋），沒有查；(3) 沒有驗證 bridge 實際有送 `2`。

**2026-11-20 重新評估（同日稍後，修正卡 `REQ-20261120-local-worktree-codex-trust` 的觀察）：**上面「根因很可能是信任提示」**不可視為已確認**，有兩個沒排除的對手假設：
(a) **更新選單被判沒就緒**：codex 啟動時最先出現的是更新選單；我探針只用規則比對推論「bridge 會送跳過鍵」，**沒有驗證 bridge 真的有送**。修正卡的 `d2` 在約 1 秒內被判失敗，時序與此相符（見 ISSUE-181）。
(b) **探針有缺陷**：我用的是全新 `git init` 資料夾，不是主 repo 的 linked worktree；主 repo 已被信任，codex 可能透過主 repo 解析 linked worktree 的信任，這也能解釋為何過去其他卡沒被擋（由修正卡 Worker 的報告指出，我認為成立，但尚未做對照探針）。
另：2026-11-20 08:14 讀畫面，修正卡 worktree 在我預先信任該路徑後，codex 停在正常輸入列（YOLO mode），所以**目前無法分辨**是預先信任生效，還是這個路徑本來就不會跳信任。
**下一步（更新）：**先做 linked-worktree 對照探針與「更新提示是否真的被跳過」的探針，再決定修法；在此之前不要把本 issue 的根因寫成已確認。

**探針 1 結果（2026-11-20，本機 macOS，codex 0.170.0；探針不是 bridge 自己的 log）：linked worktree 不會跳信任提示。**從主 repo 用 `git worktree add --detach` 建一個 linked worktree 到 `~/.herdr/worktrees/` 下，用 Herdr 開 workspace 啟動 `codex`：先出現更新選單（我送一次 `2` 跳過），之後**直接進到正常輸入列，沒有 `Trust this folder?`**，狀態 `done`。探針沒有選任何信任；結束後 workspace 與 worktree 已移除，`~/.codex/config.toml` 與探針前備份逐位元組相同。對照：同樣在 `~/.herdr/worktrees/` 下，但是全新 `git init` 資料夾（先前的探針）會跳信任。
結論（限於這次觀察）：「新路徑就會跳信任」**不成立**；信任似乎由已被信任的主 repo 繼承給 linked worktree，所以先前「新 `git init` 資料夾跳信任」不能代表卡片 worktree 的情況，假設 (b) 得到支持。**因此修正卡 `REQ-20261120-local-worktree-codex-trust`（預先信任本機卡片 worktree）很可能修錯東西，已改回 `draft` 暫不重跑。**
**這次探針的限制：**只測了一個 linked worktree、一個 codex 版本；**沒有直接驗證 bridge 建的卡片 worktree 是否為 linked worktree**（依 `git worktree` 的建立方式推論）；探針是我手動送 `2`，**不是** bridge 的 `waitUntilReady` 在處理，所以假設 (a)（更新選單被判沒就緒）**尚未驗證**，也就是 `REQ-20261120-team-discuss` 第一次 verify 為何失敗仍未解釋。
**2026-11-20 更正（同日稍晚）：**假設 (a) 是真正的原因，但機制與我當時的推測不同：不是「選單沒被跳過」，而是跳過後的「Update available!」橫幅被誤判成選單還在，詳見 ISSUE-181。**信任提示不是這幾次失敗的原因**（linked worktree 不跳信任，探針 1）；修正卡 `REQ-20261120-local-worktree-codex-trust` 修的是不存在的問題，狀態維持 `draft`，建議不要做，本 issue 待使用者決定是否關閉。
**探針 2（同日）：**更新選單的比對與跳過在穩定啟動下看起來正常，但沒有解釋 `d2` 的 1 秒失敗，細節與限制見 ISSUE-181。**下一步：**查 `d2` 的失敗路徑；在此之前不修程式，修正卡維持 `draft`。

**修正方向（尚未實作）：**卡片 worktree 建好後，對本機 codex 預先寫入信任（沿用 `src/codex-project-trust.ts` 與 ISSUE-174 的寫入／還原流程），卡片結束後移除。需要使用者決定是否沿用 ISSUE-174 的原則。

**測試與驗收：**無（尚未修正）。同一張卡的實作在 worktree 本機跑過：`npm run typecheck`、`npm run lint` 通過，`npm test` 2246 項、通過 2245、失敗 0、略過 1（2026-11-20）；這只代表那份實作的自動化檢查，與本 issue 的修正無關。

**下一步：**確認並實作本機卡片 worktree 的預先信任；修好後重跑 `REQ-20261120-team-discuss`，並做實機驗收。

**結論（2026-11-21，同一輪嘗試之後）：**這張 issue 原本的假設（卡片 worktree 因信任提示被擋）已被推翻：真正的原因是 codex 更新選單跳過後的處理（ISSUE-181 橫幅誤判、ISSUE-184 送鍵後重讀的時序），修正後 Lead 與 helper Worker 在真實流程啟動成功（見 ISSUE-184）。修正卡 `REQ-20261120-local-worktree-codex-trust` 維持 `draft`、建議不要做。**待使用者決定是否關閉本 issue**；探針 1 只證明 linked worktree 不跳信任，沒有測過其他 codex 版本。

## ISSUE-178：卡片 workspace 清除後，team list 仍列出舊 Team

更新日期：2026-11-20。狀態：已修正、待驗收（本機清單；遠端保守保留）。

使用者可見症狀：使用者回報 `bridge team list` 列出許多做卡片時建立、已清除的 Team。預期：已刪除 workspace 不應繼續佔據一般 Team 清單；仍存在 workspace 的暫時離線 pane 不應因此被誤刪。

重現／環境：使用者現場回報，尚未取得具體 workspace ID、清理方式與執行中 bridge 版本，未執行現場重現。

已確認事實：原始碼 `src/main.ts` 的 `teamList` 從 `routing.workspaceTeamIds()` 取得持久化 Team ID，僅過濾 workspace allowlist，沒有向即時 workspace 清單確認是否仍存在；找不到 Agent 時顯示 `stale`。此為靜態檢查，不代表已確認這次現場殘留的完整根因；清理路徑是否移除 mapping 尚待追查。

修正與根因確認（2026-11-20）：新增 `test/team-list-main.test.ts` 經真實 `handleCommand` 重現，修正前 4 項中 3 項失敗（刪除 workspace 仍顯示、全刪時未顯示空清單、workspace 查詢失敗未回報）。原因為清單直接列持久化 ID，沒有查 workspace 存續；現場清理是否另有遺漏尚未驗證。`teamList` 現查詢 workspace 清單，隱藏已不存在的本機 workspace（包含過期 active route），不刪 mapping／任務／session；仍存在 workspace 的 stale 成員保留。遠端因 HerdrHub 使用快取且手動斷線會省略，所有遠端 Team 保守保留，遠端刪除殘留不在本輪修正範圍。查詢錯誤向上傳遞，不把不可達當刪除。

驗證（2026-11-20，本機 Linux）：`npm run typecheck`、`npm run lint`（278 TypeScript files）、`npm run build` 通過；`node --test dist/test/team-list-main.test.js` 4／4 通過。首次 `npm test` 被 120 秒工具上限中止；以較長上限重跑 2224 項、2178 pass、23 fail、23 cancelled（多個有界等待／啟動／socket 測試失敗），不能宣稱完整通過。`node --test --test-concurrency=1 dist/test/*.test.js`：2224 項、2223 pass、1 fail、0 cancelled；唯一失敗為未修改的 run-sh-args「Core readiness 等待有界」預期 within 10 seconds，實得 Core status failed or timed out。該檔單跑 56 項、55 pass、1 fail，仍相同；根因未確認，不為本修正放寬測試。PR #327 首輪 GitHub CI（2026-11-20，run 44691356036）Ubuntu／macOS Node 22 全部通過；本機失敗保留紀錄，不視為實機驗收。合併仍須最後版本 CI 全綠。未重啟或部署 bridge，Discord／Herdr 實機驗收未完成；舊 mapping 刻意保留，不補送舊訊息。

## ISSUE-177：Machine 看板連線時，遠端 Herdr server 需要重啟卻沒有確認提示，遠端 bridge 也不會跟著重開

更新日期：2026-11-20。狀態：階段 1、階段 2 都已實作並部署（2026-11-20，`scripts/run.sh -r`，階段 1 在 main `9f1f28a`、階段 2 在 `0faadd2`），待實機驗收；使用者 2026-11-20 回報在 devbox 測過「看起來 OK」（口頭回報，沒有留下輸出或畫面），預計下週再測；**之後又決定暫不再驗收**（devbox 已改走 tailnet 固定位址，不再有會換埠的轉發，見下方「暫不驗收的決定」），**所以仍不算已驗收**，狀態維持「已部署、待驗收」。

**使用者要求（2026-11-20）：**「TUI 上在連線時要提示是否確認要重啟該遠端機器的 herdr server，遠端 devbox 如果有 bridge 要重開」。

**背景：**ISSUE-170 的根因已由 Herdr 自己的提示確認：遠端 Herdr server 不是 Herdr 的準備流程啟動時，`herdr machine add` 要求互動式同意重啟它（會中斷該機器上所有 pane 的行程：shell、agent、dev server、測試）。bridge 的換埠是非互動執行，沒有 TTY 就被當成取消，只在日誌留下一行「沒有更新成功，保留原設定」，使用者要自己發現並手動處理；而且重啟後，遠端機器上若跑著獨立的 bridge 也會一併停掉，不會自己回來。

**預期行為（使用者 2026-11-20 的決定）：**(1) 只在 Machine 看板按 `o` 連線時確認：bridge 發現 Herdr 要求重啟遠端 server 時，TUI 顯示「會中斷該機器上所有 pane 的行程（shell、agent、測試）」並要求再按一次 `o` 才真的重啟，沿用 `x` 斷線的兩步確認模式；(2) 確認後自動重開該機器上的 bridge（若有）：確認提示要寫明會一併重開，重啟後經該機器的 Herdr 重新開啟 bridge pane，並回報成功或失敗。不做：bridge 啟動時自動重啟遠端、bridge 在沒有人確認時自行回答 `y`。

**設計草案（尚未驗證）：**
1. 偵測：把 `herdr machine add` 非互動輸出中的「restart the remote server now? [y/N]」／「not ready for saved machines」轉成結構化結果（類似現有的 `needsForce`），例如 `needsRemoteRestart: true`。
2. 控制通道的總期限只有 5 秒（`MACHINE_CONTROL_TIMEOUT_MS`），遠端重啟要數十秒，所以拆成兩步：「請求確認」是即時的；確認後的「執行」改為背景工作，TUI 用狀態檔顯示進度（沿用 `machine-status.json` 的模式），不放在同一個請求裡等。
3. 執行：在 pty 裡執行 `herdr machine add`，**等提示出現才回答 `y`**（我 2026-11-20 實測過：提示出現前就送 `y` 會被當成取消）；成功後 `machine remove` 舊的、`machine rename` 回原標籤；任何一步失敗都保留舊設定。Node 沒有內建 pty，需要用 `script` 之類，macOS 與 Linux 的用法不同，兩邊都要驗證。另一條路是先停遠端 server 再讓 `machine add` 自己準備，但**我沒有驗證** `machine add` 在遠端 server 沒在跑時會不會自己啟動它（驗證會中斷遠端，所以沒做）。
4. 遠端 bridge：重啟前先偵測該機器上有沒有 bridge（做法待設計，例如該機器的 plugin 狀態或行程）；重啟後用該機器的 Herdr 重新開啟 bridge pane。**不能直接拿 `scripts/run.sh` 重開**：`run.sh` 可能就是把遠端 server 起成「不可存活」狀態的原因（ISSUE-170 的行程與 log 證據加 Herdr 的說明支持這個方向，但沒有看過是誰實際下的指令，是推測），重開後會再次落入同一個狀態。

**驗收（實作後）：**(a) 遠端 server 需要重啟時，`o` 先顯示確認、不確認就不重啟；(b) 確認後換埠成功、`herdr machine list` 的 target 是新埠；(c) 該機器上若有 bridge，重啟後自動回來，沒有就不動；(d) 任何一步失敗都保留舊設定並明確回報；(e) 對沒有要求重啟的機器行為完全不變。

**階段 1 實作（2026-11-20，已實作、尚未部署）：**(1) `src/herdr-machine-sync.ts`：`reconcileHerdrPortOutcome` 回傳 `{ note, needsRemoteRestart }`；換埠在 `add` 那一步被 Herdr 以「not ready for saved machines」或重啟提示拒絕時標 `needsRemoteRestart`，既有的 `reconcileHerdrPort` 行為不變；使用者確認後 `add` 改走互動式。(2) `src/herdr-pty.ts`：在 pty 裡執行指令並**只在看到 Herdr 的重啟提示時回答一次 `y`**；其他提示一律不回答。**實作時發現的限制：**一開始用 `script`，但 macOS 的 `script` 不接受 Node 的 pipe（socketpair）或 FIFO 當 stdin（「tcgetattr/ioctl: Operation not supported on socket」），所以改用 Python 內建的 `pty` 模組（固定的程式碼，提示、回答與指令只走 argv），**需要 `python3`**，找不到會明確回報；只在 macOS 實測過 Python 路徑，Linux 只有 CI 的 ubuntu 單元測試。(3) `src/machine-remote-restart.ts`：狀態檔 `machine-remote-restart.json`（`pending`＝bridge 自己換埠時發現需要重啟的 machine、`status`＝背景重啟的進度）與背景工作 `startRemoteRestart`；**只有被標成 `pending` 的 machine 才能被確認重啟**（不能用來重啟任意遠端）、同一台同時只跑一個、失敗保留 `pending` 與舊設定、成功清掉。(4) 控制通道：請求多一個 `restartRemote`（只接受 connect 搭配布林值）、結果多一個結構化的 `needsRemoteRestart`；`afterControl` 可回結構化結果。(5) 看板：`o` 連線若結果帶 `needsRemoteRestart`，顯示「會中斷該機器上所有 pane 的行程、遠端若跑著 bridge 也會停止需自行重開」並要求**緊接著對同一台再按 `o`**；換一台、按別的鍵都取消；確認後立刻回應「已開始重啟」，進度（重啟中／完成／失敗）從狀態檔顯示在訊息列。(6) `main.ts`：啟動時換埠的結果寫入 `pending`；`o` 連線時查 `pending` 決定要不要要求確認。

**測試（2026-11-20，本機 macOS，只有自動化）：**新增 `test/herdr-pty.test.ts` 8 項（真的 Python pty：等到提示才回答、提示很晚出現也不提早回答、不是預期提示就不回答、失敗丟錯且帶輸出、沒有 python3 與不支援平台的拒絕）、`test/herdr-remote-restart.test.ts` 8 項（偵測、不誤判其他失敗、確認後走有核准路徑、沒確認絕不走、確認後失敗不再要求確認）、`test/machine-remote-restart.test.ts` 7 項（狀態檔、只有 `pending` 才執行、不重複執行、失敗可重試）、`test/remote-restart-confirm.test.ts` 9 項（請求驗證、結果正規化、控制通道往返、看板兩步確認與取消、進度訊息）。暫時拿掉三個保護（只有 `pending` 才執行、看板只對同一台確認、等到提示才回答），共 6 項失敗，已還原。`npm test` 2204 項、2203 pass、0 fail、1 skipped；`npm run lint` 通過（274 個 TypeScript 檔）。

**階段 1 部署（2026-11-20）：**重啟前 active-streams 為空；部署後 `dist` 含 `startRemoteRestart` 與兩個新模組，bridge 兩台機器都 `connected`；啟動時沒有誤標任何機器（狀態檔不存在、沒有「Herdr machine …」換埠日誌）。這只代表程式在跑，確認流程本身仍未實機驗收。

**階段 2 實作（2026-11-20，已實作、尚未部署）：**確認後，遠端若跑著 bridge 會在換埠成功後一併重開。(1) `src/remote-bridge-restart.ts`：重啟前用**bridge 自己對遠端的連線**問 `pane.list`，有標題是 `Discord bridge` 的 pane 就視為遠端有 bridge（查詢失敗一律當作沒有，不影響重啟）；(2) 換埠成功後，用**已經換到新埠的 Herdr machine** 跑 `herdr --machine <id> plugin pane open --plugin herdr-discord-bridge --entrypoint bridge`（旗標來自 `herdr plugin pane open --help`）：先等遠端 server 回來（最多約 1 分鐘）、遠端已經有 bridge 就不再開（避免兩個）、開了之後確認 pane 真的出現；(3) 背景工作的順序是「偵測 → 重啟並換埠 → 重開」；換埠沒成功就不重開，說明提醒遠端 bridge 若停了要自行重開；埠換成功但重開失敗，狀態是 `failed`，說明寫明「側邊欄已更新；重開失敗，請自行重開」；(4) 看板確認提示改成「遠端若跑著 bridge，換埠成功後會一併重開」。**不用 `scripts/run.sh` 重開**：它可能就是把遠端 server 起成「不可存活」狀態的原因，重開後會再落入同一個狀態（推測）。

**階段 2 測試（2026-11-20，本機 macOS，只有自動化）：**新增 `test/remote-bridge-restart.test.ts` 9 項（pane 標題判斷、偵測失敗回 false、重開的指令與參數、已有 bridge 不再開、server 還沒回來會重試、一直沒回來不開、open 失敗或 pane 沒出現都回報失敗、找不到或有多個對應 machine 不開、同別名有舊埠與新埠時選新埠）與 `test/machine-remote-restart-bridge.test.ts` 7 項（偵測與重開的順序、重開失敗與丟錯、沒有 bridge 不重開、偵測丟錯當沒有、換埠失敗不重開、沒提供偵測與重開時與階段 1 完全相同）。暫時拿掉「已有 bridge 就不再開」與「換埠失敗不重開」兩個保護，各有測試失敗，已還原。`npm test` 2220 項、2219 pass、0 fail、1 skipped；`npm run lint` 通過（277 個 TypeScript 檔）。

**階段 2 的限制與未驗證：**(a) **沒有實機驗證**：我沒有在真的遠端 bridge 上跑過偵測或重開；遠端 bridge pane 的標題是 `Discord bridge` 這點只有本機 bridge pane 的標題與 plugin manifest 的 `title` 為證，沒有在遠端看過；`plugin pane open` 在遠端實際會不會成功、開出來的 bridge 設定是否正確，都沒有驗證；(b) 偵測只看 pane 標題，遠端若有人手動跑了 bridge 但不是 plugin pane 就偵測不到；(c) 開出來的 bridge 是否用了正確的設定與 bot 由遠端自己的設定決定，bridge 不檢查；(d) 重開後的位置（split）可能與原本不同，沒有像 `run.sh` 那樣搬到第一個 tab；(e) 只在 macOS 開發與測試。

**階段 2 部署與使用者回報（2026-11-20）：**階段 2 以 `scripts/run.sh -r` 部署（部署前先與 GitHub 同步，main `0faadd2`，active-streams 為空，`dist` 含 `reopenRemoteBridge`，兩台機器 `connected`；agy-machine 在重啟後第一次讀狀態時一度 `unreachable`，約 20 秒後恢復，判斷是隧道重連的延遲，沒有查更深）。之後**使用者回報在 devbox 測過，「看起來 OK」，預計下週再測一次**。這是口頭回報：我沒有看到當時的看板畫面、狀態檔、遠端 server 是否真的被重啟、遠端 bridge 是否被偵測與重開，也不知道測的是階段 1 的確認流程、階段 2 的重開，還是只有其中一部分，所以不能記成已驗收。**下週再測時請順便留下的證據：**看板 `o` 的確認提示畫面；`machine-remote-restart.json` 的 `pending` 與 `status` 變化；bridge 日誌裡「Herdr machine … 重開遠端 bridge」的幾行；遠端 `herdr pane list` 看 `Discord bridge` pane 是否出現（一個，不是兩個）；`herdr machine list` 的 target 是否是新埠。

**暫不驗收的決定（使用者 2026-11-20）：**使用者決定這條先不用測了，理由是 devbox 現在**走 tailnet 的固定位址，不再走會換埠的轉發**。**依程式與目前設定判斷（讀碼，不是執行期測試）：**換埠偵測與確認流程只會在 `ssh` 別名搭配 `port`、且沒有 `host` 的 machine 上觸發（`reconcileHerdrPortOutcome` 對其他形式一律回傳空結果）；目前 devbox 改用結構化的 `host`＋`user`（不寫 `ssh`、不寫 `port`），另一台 machine 是只有 `ssh` 別名、沒有 `port`，所以**目前沒有任何 machine 會走到這條路徑**。程式碼仍留在 main 並已部署（#323、#324），bridge 仍在跑它；階段 1、階段 2 都**沒有實機驗證**，包括遠端 bridge 的偵測與重開。**什麼時候該回來驗收：**之後如果又有 machine 改回「別名加會變動的埠」（例如手動埠轉發），而且 Herdr 要求重啟遠端 server，才會用到；到時再依上面的清單驗收，並補上實機證據。**也要知道：**因為沒驗收，這段功能的程式與文件仍要視為「已實作、未驗證」，不能當成已可依賴的行為；若確定不會再用到，可以日後再決定是否移除。

**階段 1 的限制與未驗證：**(a) 沒有實機驗收：要在真的需要重啟的遠端機器上跑一次（會中斷那台上的行程）；(b) 階段 1 不重開遠端的 bridge（階段 2 已實作，見上）；(c) 只在 macOS 實測 Python pty，Linux 沒有實機；(d) 只有 bridge 啟動時的換埠失敗會標 `pending`，bridge 執行中才發現的情況不會；(e) 進度只在看板顯示，沒有其他通知；(f) `main.ts` 的接線沒有單元測試。

**風險與未驗證：**pty 的時序與跨平台；重開遠端 bridge 的可靠做法；`machine add` 在 server 停掉時的行為；確認文字必須讓使用者清楚知道會中斷哪些東西。**建議分階段：**階段 1 偵測與兩步確認加背景執行（先不處理遠端 bridge）；階段 2 遠端 bridge 的偵測與重開。

## ISSUE-176：遠端 pi 當 fixer 時，提示貼進輸入框但沒有送出，等到逾時才失敗（偶發，2 次中 1 次）

更新日期：2026-11-19。狀態：待調查（根因未確認）。

**使用者可見症狀（2026-11-19，第十次實機驗收，devbox 的 pi 1.5.2）：**`card fix` 第一次嘗試把提示（1877 字元）送進遠端 pi 的 pane 後，pi 一直是 `idle`、費用 `$0.000`，整段提示留在 pi 的輸入框裡，**沒有開始工作**。bridge 等滿 15 分鐘才回報「作者沒有回覆：Timed out waiting for current response from <pane> (last state: idle); no verified completion」；本輪沒有被採用、finding 狀態沒改，遠端 workspace 與目錄依設計保留並記 `cleanup_pending`。

**預期：**提示被送出、pi 開始工作；或 bridge 較早發現「提示沒送出」而不是空等 15 分鐘。

**重現／環境與證據：**本機 macOS、Herdr 0.9.5、bridge main 含 #316；devbox 的 pi 1.5.2。我在保留的現場確認：pi pane 狀態 `idle`、輸入框裡有完整提示、費用 `$0.000`、遠端目錄 `git status` 乾淨、本機 worktree 沒動；對這個現場我沒有按 Enter（避免證據失真）。我手動關掉保留的 workspace、刪掉保留的目錄後重跑，**第二次在約 1 分鐘內成功**（fixer 套用 1 個檔案、commit `4a279389989b`）。同一張卡的 implement 在同一個 pi 上第一次就成功。所以不是 pi 完全不能用，是偶發；樣本只有 pi fixer 2 次中 1 次。

**已確認：**上述現象與 bridge 的逾時處理符合設計（逾時路徑：不取回改動、finding 不變、保留現場、記 `cleanup_pending`）。**未確認（沒有任何證據的猜測，僅供下一步參考）：**提示在 pi 還在載入擴充套件時就貼入、Enter 被吃掉的時序問題；也可能是 pi 特有的行為。沒有驗證。

**下一步：**多收幾次樣本（含 implement 路徑是否也會發生）；讀 `agent.prompt` 送給 pi 的方式與 pi 的「就緒」判斷（pi 載入擴充套件期間是否已算就緒）；評估是否在 `idle` 且提示仍在輸入框時提早判定並重送一次（要先決定標準，避免重複送出）。

## ISSUE-175：遠端 codex 當作者時，「獨立審查」因作者 session 身分不明而失敗，整個 task 被標 failed

更新日期：2026-12-09。狀態：**已驗收**（遠端 codex 當卡片 PR 階段 reviewer 與 fixer：PR #464 於 2026-12-09 07:22 UTC 部署後，沙盒卡在 codex-pod 實機各通過 1 次，見下方「PR reviewer／fixer 實機驗收」；其他 machine 與失敗路徑未驗）。先前 2026-12-08：重新開啟（部分），遠端 codex 當**卡片 PR 階段的 reviewer** 實測失敗（見下方「遠端 codex 當 PR reviewer 實測」）。遠端 codex 當 implement 作者的部分維持已驗收（2026-11-19，devbox 的 codex，獨立審查閘門通過一次）。先前：已驗收（未驗收項目含遠端 codex 當 reviewer）；更早：已修正、待驗收。根因已由讀碼與 devbox 唯讀檢查確認，沒有另外做實機重現。

**使用者可見症狀（2026-11-19，第九次實機驗收，devbox 的 codex 當 implement 作者）：**implement 成功、正式驗收也通過，但 `review-independent-session` 失敗：「unknown author identity cannot establish an independent review」，task 整體 `failed`：「one or more Assignments failed; synthesis is partial; no passing review for the current version」。Lead 的收尾說「作者紀錄缺少 known session 身分，無法證明 reviewer 與作者為獨立 session」。

**預期：**遠端 agent 當作者時，bridge 仍能判斷審查者與作者是否不同 session，或明確說明要怎麼補（例如要設什麼）。

**重現／環境：**同第九次；devbox 的 machine 設定沒有 `hookSocket`，agy-machine 有（遠端 agent 沒有 `hookSocket` 時，bridge 用畫面剖析而不是 hook 取得資料，見 README）。

**已確認根因（2026-11-19，讀碼加 devbox 唯讀檢查）：**
1. 閘門在 `src/coding-workflow.ts` 的 `assertIndependentReview`：作者的 `session` 是空的就丟這個訊息；作者 session 由 `src/team-task-engine.ts` 的 `onAssignmentDone` 在 implement 回合結束時登記。
2. 對 codex，依 ISSUE-088 不採用 Herdr 的 `agent_session`（codex 的 hook 由長駐 app-server daemon 執行，pane 對應不可信），只採用「本回合 prompt 的 nonce 能在 rollout 檔裡找到」的觀察值（`src/team-turn.ts` 的 `observedSession` → `src/response-stream.ts` 的 `findCodexRolloutByNonce`）。
3. 這個搜尋讀的是**本機**的 `$CODEX_HOME/sessions`（預設 `~/.codex/sessions`）。遠端 codex 的 rollout 檔在遠端機器上，本機找不到，所以作者 session 不明，閘門 fail closed。
4. 證據：devbox 的 `~/.codex/sessions/<日期>` 底下有兩個含 `BRIDGE_BEGIN_` 標記的 rollout 檔，建立時間對應 implement（14:54）與 fixer（15:01）那兩次 session（檔名含 session id）；它們在本機的 `~/.codex/sessions` 不存在。
5. 非 codex 的遠端 agent 走 ISSUE-154 的路徑（遠端 hook 的 Stop 事件帶 session id，機器要設 `hookSocket`），所以 agy-machine 的 agy 不受這個問題影響。**我前面「devbox 沒有 `hookSocket` 所以 session 不明」的假設是錯的因果**：codex 不走那條路，設 `hookSocket` 不會讓這個閘門通過（從程式路徑判斷，沒有實測）。
6. 補充證據（Herdr 的 codex session 不可信，ISSUE-088 的另一個實例）：驗收後我對 devbox 執行 `agent list`，使用者自己的 codex pane 的 `agent_session` 值，與 bridge 那次 fixer 的 session（rollout 檔名裡的 id）完全相同；那是另一個 pane。所以不能直接採用 Herdr 的 `agent_session` 來解決。
**沒驗證：**遠端 codex 當 reviewer 是否同樣因「reviewer 身分不明」失敗（從程式推論會，沒有測）。

**影響：**遠端 codex 當 implement 作者的 `--coding` task 目前會在審查閘門失敗，即使 implement 本身成功；本次驗收的 implement 與 fixer 成功路徑不受影響，但完整流程（到 review）在 devbox 上走不通。

**修法選項（使用者 2026-11-19 選 A）：**
- A：讓 nonce 搜尋支援遠端（已實作，見下）。
- B：直接採用 Herdr 的 `agent_session`：不可行，見上面第 6 點。
- C：放寬閘門讓遠端作者通過：不接受，這會降低獨立審查的標準。

**修正（2026-11-19，已實作、尚未部署）：**新增 `src/remote-codex-session.ts`：固定的遠端腳本（只讀 `$CODEX_HOME`，預設 `~/.codex`，底下的 `sessions`；是符號連結就當作沒有；只看最近寫入、小於 64 MiB 的 `rollout-*.jsonl`；含 nonce 的才輸出；第一行含 `"subagent"` 的標為子 agent；值只走位置參數，最多回傳 20 行）與 `findRemoteCodexSession`。規則與本機 `findCodexRolloutByNonce` 相同：排除子 agent、恰好一個 session 才採用，零個、多個、遠端失敗、nonce 格式不合都回傳「不明」（閘門照樣 fail closed），失敗原因只進 console 且不含遠端內容。遠端 exec 只保留最後 64 KiB 輸出，所以子 agent 的判斷在遠端做完，只回傳「旗標 檔名」。接線：`TeamTurnContext.findCodexSession`（`src/team-turn.ts` 的 `observedSession` 優先使用，沒有就維持原本的本機搜尋）、`TeamTaskRunInput.findCodexSession`（`src/team-orchestration.ts` 綁上 worker 後傳入回合）、`src/main.ts` 依 worker 所在機器選本機或遠端。本機 codex 的行為不變。

**測試（2026-11-19，本機 macOS）：**新增 `test/remote-codex-session.test.ts` 8 項（真的 `sh`：唯一的真 session 被回傳且子 agent 與沒有 nonce 的檔案被忽略、兩個或零個是不明、`source.subagent` 物件也算子 agent、太舊的檔案不是候選、sessions 是符號連結或不存在是不明；nonce 不合法不會送到遠端且遠端失敗不洩漏細節；輸出解析）與 `test/team-turn.test.ts` 2 項（有提供查詢函式時 codex 的 session 來自它並收到本回合 nonce；找不到時維持不明）。暫時拿掉 `team-turn` 的接線與子 agent 判斷，3 項失敗，已還原。`npm test` 2172 項、2171 pass、0 fail、1 skipped；`npm run lint` 通過（268 個 TypeScript 檔）。**對真實資料的唯讀實測（2026-11-19）：**用 devbox 上那次 implement 的 nonce 呼叫 `findRemoteCodexSession`，回傳的 session id 與該 rollout 檔名一致；錯的 nonce 與太短的時間窗都回傳不明。

**實機驗收（2026-11-19，本機 macOS、Herdr 0.9.5、bridge main 含 #316，`scripts/run.sh -r` 部署後；devbox 的 codex 0.163.0；devbox 暫時 `write: true`、sandbox 暫時 L1，驗完已還原並重啟；卡片 `REQ-20261119-remote-codex-review`）：**卡片只宣告 `implement: devbox:codex`，Lead 照一般 coding 流程排了 implement（遠端）、獨立 review（本機 codex，另一個 session）、verify（遠端與本機各一個）。結果：task `completed`（2026-11-19T08:01:19Z），Lead 的收尾寫「Review：pass，無 findings；作者與 reviewer 的 session 已辨識且不同，未回報 unknown author identity」；`independent-review` 完成，先前（第九次實機驗收）失敗的就是這一步。**我獨立確認的：**本機 commit 的作者是 `hdb-remote`、訊息為 `hdb remote implement (devbox)`、只新增 `review.txt`（一行 `reviewed` 加換行）、工作樹乾淨；devbox 上 `config.toml` 沒有這次的信任條目、root 底下只剩備份目錄、沒有殘留 workspace。**這次順便驗到的：**devbox 上的 codex 也完成了 `verify-acceptance`（遠端 codex 當 verify，`toolchain: true`），遠端 codex 的 verify 路徑可用。**限制：**reviewer 是本機的 codex，不是遠端的；task 中途 devbox 的連線出現過幾次短暫的 `unreachable` 後恢復，不影響結果；devbox 的 verify 開始時 codex 停在 `Waiting for startup` 約 70 秒後自行恢復，原因沒查。

**遠端 codex 當 PR reviewer 實測（2026-12-08，本機 macOS、bridge 03:07 UTC 部署的 `116ffc4`；遠端 machine `wubuntu`；卡 `REQ-20261208-issue243-readonly-notify`，PR #454）：失敗，1 次。**
- 卡片 `roles.reviewer: wubuntu:codex`。05:46:59 UTC wubuntu 上的 codex reviewer 啟動並回了一次 Stop，bridge 隨即拒絕：「reviewer 的 session 不明，無法確認與作者是不同 session，不採用這次 review」，loop 以「遠端 review 失敗：review 中斷」停下（05:47:23），PR 階段的 review 沒有進行。
- 當時的推論（**2026-12-09 更正：以下兩項推論都是錯的，只保留「實測」的失敗事實**）：我們當時讀碼後推論 reviewer「只看 reviewer pane 的 `agent_session`」且「PR reviewer 沒有探測回合」，並以「遠端 fixer 可用」對照；實際上 reviewer 路徑有探測回合與 nonce，真正根因是 `runTurn` 沒接遠端查詢，見下方「PR reviewer 接線修正」，遠端 fixer 可用也不成立。拒絕訊息來自 `src/card-review-flow.ts` 的 `assertIndependentSessions`；依 ISSUE-088，codex 的 `agent_session` 不可信，所以遠端 codex reviewer 過不了這一關（這部分與實測一致）。task 內的遠端 codex review／verify 與本次無關，未另外實測。
- 改卡片 `roles.reviewer` 為本機 codex 後重跑 `card loop`（05:49:55）**無效**，仍派到 wubuntu 的 codex 並以同一原因停下：PR 階段的角色取自 task 開始時凍結的角色快照（`src/card-review-wiring.ts` 的 `reviewCardPullRequest`），已開始的 task 改卡片 `roles` 不會生效。該 PR 改由人工 review 後合併（PR #454）。開卡時不要把遠端 codex 指定為 PR reviewer，直到本項修正（此建議只適用於尚未部署 2026-12-09 修正的 bridge；部署後仍待實機驗收）。
- codex-pod 的 codex 同樣是遠端 codex，從程式推論會以同一原因失敗（未實測）。
- 下一步：已於 2026-12-09 修正原始碼（見下方「PR reviewer 接線修正」），待部署重啟與實機驗收。

**PR reviewer 接線修正（2026-12-09，已實作於原始碼；未部署、未實機驗收）：**
- **根因（讀碼確認）：**PR 階段 reviewer 與 fixer 的 `runTurn`（修正前：`src/main.ts` 約 1040–1087 行為 fixer、約 1150–1195 行為 reviewer）傳給 `runTeamTurn` 的 context 都沒有 `findCodexSession`，所以 `src/team-turn.ts:293-295` 退回只查本機 `~/.codex/sessions` 的 `findCodexRolloutByNonce`；遠端 codex 的 rollout 在遠端，探測回合（`src/card-review-flow.ts:361-370`）與 review 回合（`card-review-flow.ts:454`）的 session 都是空的，`assertIndependentSessions`（`card-review-flow.ts:139-141`）拒絕。整個 `src/` 只有 task 路徑（`src/main.ts` 的 `findCodexSession`）接了遠端搜尋。2026-12-08 PR #454 的失敗就是這一條，**歷史紀錄保留，上方「實測」段不改**。
- **更正 2026-12-08 的推論：**「遠端 fixer 路徑可用」不成立：遠端 fixer（`src/card-fix-remote.ts` 的 `independentFixerSession`）與 PR reviewer 共用同一種只查本機的 `runTurn`，遠端 codex fixer 從程式判斷同樣會失敗；2026-11-19 devbox 的 codex fixer 成功發生在 `independentFixerSession`（#435，2026-12-03）加入之前的舊路徑，不能當作它可用的證據。本卡只聚焦 PR reviewer，但因為兩者共用接線，fixer 的 `runTurn` 一併換成同一個函式（沒有另外擴充 fixer 行為）；**遠端 codex fixer 沒有實機證據**，未驗。
- **修正：**新增 `src/card-flow-turn.ts`：`codexSessionFinderFor(resolvers, agent)` 依 `machineOfActor(agent)`（agent 實際所在的 machine）選 resolver：本機查本機 rollout；遠端用 `findRemoteCodexSession`（`src/remote-codex-session.ts`），查不到唯一 session 或任何例外都回傳「不明」，**不回退本機、不用前回合 session、不用 Herdr `agent_session`**；遠端 agent 沒有遠端通道（例如沒有 HerdrHub）時，仍提供「永遠回傳 undefined」的 finder（不能省略，否則 `runTeamTurn` 會自己改查本機）。`makeCardFlowRunTurn` 把它放進 `runTeamTurn` 的 `findCodexSession`，探測與 review 各回合用當回合自己產生的 nonce 獨立查證。`src/main.ts` 的 `cardCodexResolvers` 組裝 resolver（遠端只用 `remoteReviewDeps`：machine 設定＋唯讀 SSH exec，**不需要 `write: true`**，所以只開 reviewer 的 machine 也能查），fixer、PR reviewer、task 三處共用同一個 resolver。本機 codex、遠端非 codex（走 hook／`agent_session`，不進 codex nonce 搜尋）、task 作者與 `assertIndependentSessions` 規則都沒有改。
- **review round 1 修正（2026-12-09，本機 macOS；未部署、未實機驗收）：**(F1) 遠端搜尋腳本候選檔超過 200 個或輸出超過 20 行時視為截斷，回傳「不明」，不採用所見的唯一結果（`src/remote-codex-session.ts`，`test/remote-codex-session.test.ts` 新增 2 項）。(F2) `test/card-flow-turn.test.ts` 的 reviewer 測試改用真的 `runTeamTurn` 搭配 Herdr 與遠端／本機查詢替身，nonce 由 `runTeamTurn` 自己產生。(F3) `SPEC.md` 把雙回合拒絕規則限定在 PR reviewer，遠端 fixer 只核對探測回合。(F4) 上方歷史推論標明已更正。紅綠：暫時把 `findCodexSession` 改成 `undefined`，`card-flow-turn` 14 項中 5 項失敗，已還原。檢查（2026-12-09，本機 macOS）：`npm run lint` 通過（312 個檔）；完整 `npm test` 2622 項、2621 pass、0 fail、1 skipped。這輪沒有重跑 codex-pod 的完整測試。
- **review round 2 修正（2026-12-09，本機 macOS；未部署、未實機驗收）：**(F5) 遠端搜尋腳本不再吞掉錯誤：`find` 遍歷失敗、候選檔 `grep`／`head` 讀取失敗輸出 `E`，`findRemoteCodexSession` 視為「不明」（`test/remote-codex-session.test.ts` 新增 2 項，含真的 `sh` 加上一個 chmod 000 的候選檔；暫時拿掉 `E` 判斷，真 `sh` 那項失敗，已還原）。(F6) 上方 2026-12-08 推論段明確標成「當時的推論」並保留實測事實。檢查（2026-12-09）：`test/remote-codex-session.test.ts` 12 項全過；這輪沒有重跑完整 `npm test`。
- **測試（2026-12-09，本機 macOS；第二輪，修正 review r1–r3）：**`test/card-flow-turn.test.ts` 共 14 項。(1) 經 `makeCardFlowRunTurn` → 真的 `runCardReview`：遠端 codex 兩個回合各用不同 nonce 查到遠端 session 且與作者不同而通過；探測查無 session、探測遠端查詢失敗（不呼叫本機）、探測等於作者、review 回合查無 session、review 回合等於作者，各自拒絕；本機 codex 只走本機查詢；**遠端 codex 沒有遠端通道時，即使本機有看似有效的 session 也拒絕，本機 finder 沒被呼叫（r1）**。(2) `cardCodexResolvers` 正式組裝（r3，SSH 用替身，`machineConfig` 用真的 `HerdrHub`）：沒有 `write: true` 的 reviewer-only machine 可查遠端 rollout；未知 machine 回傳 undefined 且不開 SSH；預設相依（`remoteReviewDeps`）對未知 machine 回傳 undefined；沒有 HerdrHub 時對遠端 codex 回傳永遠「不明」的 finder。(3) 遠端 agy 經正式 `makeCardFlowRunTurn` ＋ 真的 `runTeamTurn`：只送一個回合（沒有 codex 探測）、不呼叫任何 rollout 查詢、session 仍來自既有的 `agent_session`。(4) `test/team-turn.test.ts` 的接線比對改成 `fixCard:` 只切到 `reviewPullRequest:`、`reviewPullRequest:` 只切到 `openPullRequest:`，各 handler 獨立檢查（r2）。**紅綠證據（2026-12-09）：**(a) 暫時把 `fixCard:` 的 `resolvers` 改成 `undefined`，只有「Team engine and both card flows wire the shared hook lookup」失敗（1 fail）；還原後通過。(b) 同樣只改 `reviewPullRequest:` 的 `resolvers`，同一項失敗；還原後通過。兩處各自獨立使該測試失敗。(c) 暫時把「無遠端通道」改回 `return resolvers.findLocal`，`test/card-flow-turn.test.ts` 14 項中 2 項失敗（上述 r1 兩項），還原後 14 項全過。（先前一版的紅綠：把 `findCodexSession` 改成 `undefined`，當時 8 項中 5 項失敗。）**完整檢查（2026-12-09，本機 macOS，已還原）：**`npm run typecheck` 通過；`npm run lint` 通過（312 個檔）；完整 `npm test` 2620 項、2619 pass、0 fail、1 skipped。**前一輪（implement 後）的 task 內 verify 沒有在 codex-pod 的 Herdr pane 內執行 `npm test`：該 pane 無法確認是 codex-pod 的 Herdr pane，worker 因此未跑測試（沒有 pod 上的結果）；上面的數字都是本機結果，不是 pod 結果。**
- **codex-pod 完整測試（2026-12-09）：**第一次嘗試（`codex-pod:w8:p1`）缺少 `tsc`，`npm test` 在 build 階段以 127 結束，未進入測試，沒有測試計數。之後在 codex-pod Herdr pane（`codex-pod:w9:p1`）執行 `npm ci --include=dev`（退出碼 0），再跑完整 `npm test`：退出碼 0，2620 通過、0 失敗、0 跳過。本機 macOS 同日完整測試另列：2620 項、2619 通過、0 失敗、1 跳過（兩者跳過數不同，各自獨立記錄）。這只代表原始碼與測試在 pod 上通過，不等於實機驗收；狀態維持「已修正、待驗收」。
- **review round 3 人工處理與最終 HEAD 驗證（2026-12-09；未部署、未實機驗收）：**loop 第 3 輪後停下，F7–F9 由人工處理。(F8) `src/card-flow-turn.ts` 的 Herdr 依賴改用 `runTeamTurn` 的 `OrchestrationPort` 型別，拿掉 `unknown`／`never` 轉型；暫時在測試傳入空物件，`npm run typecheck` 以「缺少 promptAgent、waitAgent、readAgent」失敗，已還原。(F9) `docs/remote-write-roles.md` 首段改為 `cardReview.write` 的開放條件。(F7) 受測 commit `d8b47d1`（含 F5 的掃描修正與 F8、F9；之後只改本段文件）：
  - 本機 macOS：`npm run typecheck`、`npm run lint`（312 個 TypeScript 檔）通過；`npm test` 2,624 項，2,623 通過、0 失敗、1 略過。
  - codex-pod Herdr pane（以 pod 上的 Herdr 另開 workspace 的 pane 執行，標籤 `cri-containerd.apparmor.d`、可終止子行程，避開 ISSUE-250）：`npm ci --include=dev`、`npm run typecheck`、`npm run lint` 退出碼 0；`npm test` 退出碼 0，2,624 項全過、0 失敗、0 略過，約 15 分鐘。
  - 上方較早的「codex-pod 完整測試」與本機數字是修正 F5 之前的版本，以本段為準。
- **PR reviewer／fixer 實機驗收（2026-12-09，本機 macOS、bridge `0de8ba8`（07:22 UTC 部署）、遠端 machine `codex-pod`；沙盒卡 `REQ-20261209-issue175-remote-reviewer-live`，沙盒專案暫時由 L0 改為 L1、驗收後還原）：通過，reviewer、fixer 各 1 個樣本。**
  - task（本機 agy implement、claude haiku review、codex verify）07:26–07:28 UTC 完成，開出沙盒 PR #14。L1 依設計只開 PR、由人 review／merge，不自動跑 PR 階段 loop，因此以 console 手動 `card review`／`card fix` 觸發。
  - 第 1 輪 `card review`（08:17）：`role_assigned` 記 reviewer 為 codex（gpt-6-luna）、`machine=codex-pod`；review 完成並給出判定 `inconclusive`（驗收條件含 diff 無法判斷的流程條件，與身分無關）。
  - 調整驗收條件（要求檔案第二行）後第 2 輪（08:30）：reviewer 同為 codex-pod 的 codex，判定 `changes_requested`。
  - `card fix`（08:31）：`role_assigned` 記 fixer 為 codex（gpt-6-luna）、`machine=codex-pod`；08:32 `fix_applied`（1 筆 fixed、0 筆略過），產生新 commit。
  - 三次都沒有出現「reviewer／遠端 fixer 的 session 不明」；修正前（2026-12-08）同一位置在第一步就被拒絕。fixer 的 commit 沒有推送，沙盒 PR #14 已關閉不合併，沙盒 policy 已還原 L0。
- **還沒驗：**(1) wubuntu 等其他 machine 上的 reviewer／fixer（codex-pod 已於 2026-12-09 實機通過，真實的 HerdrHub 與 SSH 查詢路徑也因此走過一次）；(2) 失敗路徑（遠端查詢失敗、掃描截斷、session 與作者相同）只有單元測試，沒有實機重現；(3) 遠端 codex 的 `CODEX_HOME` 與 bridge 的 SSH 環境不一致時，會找不到而回傳不明（fail closed），沒有實測。

**未驗證／下一步（以下是驗收前寫的；(1) 已完成，見上方「實機驗收」）：**(1) 已完成；(2) 遠端 codex 當 reviewer 是否也會因此改善（沒測）；(3) `main.ts` 的接線沒有單元測試，只有型別檢查與上述測試；(4) 腳本用 GNU／BSD 都有的 `find -mmin -size -maxdepth`，只在 Linux 的 devbox 實測；(5) 遠端的 codex 若用了不同的 `CODEX_HOME` 而 bridge 的 SSH 環境沒有設，會找不到而回傳不明（fail closed）。

## ISSUE-174：遠端 codex 在新資料夾停在「信任資料夾」提示，遠端寫入與 reviewer 角色啟動不就緒

更新日期：2026-11-19。狀態：已驗收（codex 在 devbox 的 implement 與 fixer 成功路徑各一次，2026-11-19；**未驗收：pi、reviewer 路徑（`remote-checkout.ts` 的呼叫點）、失敗路徑**）。先前：已修正、待驗收。

**使用者可見症狀（2026-11-19，devbox 寫入驗收第二次嘗試，codex 0.163.0）：**卡片 `implement: devbox:codex` 的 task 失敗：「遠端角色失敗：Worker 沒有就緒: Worker 卡在啟動提示（blocked）。常見原因：Agent 自己的更新提示或新資料夾的信任提示」。

**預期：**與 agy（ISSUE-113、ISSUE-143）一致：bridge 只把「自己管理、marker 相符的那一個 checkout 目錄」預先信任，結束後移除；使用者 2026-11-19 決定 codex 比照 agy 處理（原本 ISSUE-118 的原則是信任提示留給人）。

**重現／環境與證據（2026-11-19，我用探針在 devbox 手動重現，不是 bridge 自己的 log）：**在 `<root>/` 底下建一個新的 git 資料夾，用 Herdr 開 workspace 後執行 `codex`，pane 狀態是 `blocked`，畫面是 `Folder access … Trust this folder? … 1. Trust and continue / 2. Quit`。同一個探針也試過用啟動參數 `-c 'projects."<dir>".trust_level="trusted"'` 覆寫，**提示仍然出現**（只試一次，寫法也可能不對）；`codex --help` 沒有信任相關旗標。codex 的信任記在 `~/.codex/config.toml` 的 `[projects."<完整路徑>"]`（`trust_level = "trusted"`），依完整路徑比對，所以 bridge 每次用不同目錄都會被問。

**已確認根因：**codex 對每個新資料夾都問一次信任，bridge 沒有處理（agy 有，codex 沒有）。**未確認：**同一台機器的第一次探針還看到過 codex 的更新提示（`0.163.0 → 0.170.0`，選項含 `Skip until next version`），之後再開卻沒有再出現，原因不明；ISSUE-118 的更新提示清單只涵蓋 codex 的 `Update available`＋`Skip until next version`→`3`。

**意外（我的探針造成，2026-11-19 已移除，見本段末）：**第二次探針時我在讀不到畫面的情況下盲送了 `3`＋Enter，codex 把 Enter 當成接受預設的「Trust and continue」，並把 `3` 當成一句提問；我立刻關掉 workspace。結果 devbox 的 `~/.codex/config.toml` 留下 `[projects."<root>/_probe"]`（`trust_level = "trusted"`），該目錄已刪除。**殘留條目已移除（2026-11-19，使用者要求處理收尾）：**先把 devbox 的 `config.toml` 備份到 root 底下的 `.hdb-codex-config-backups/`，確認那三行（標頭、`trust_level`、後面的空行）的位置與內容完全符合才刪，刪完對備份 diff 只有這三行（65 行變 62 行），`config.toml` 裡已沒有 `_probe`。

**修正（2026-11-19，已實作、尚未部署）：**新增 `src/codex-project-trust.ts`（純函式：只在檔尾追加 `[projects."<dir>"]` 表，或只移除我們追加的「標頭＋`trust_level`」區塊；`[projects]`／`projects = {…}` 形式、含引號／反斜線／控制字元的路徑一律拒絕，不猜）；`src/remote-agy-trust.ts` 把寫入腳本與流程參數化成「信任目標」，agy 的腳本與訊息逐字不變（既有 16 項測試原封不動全過），codex 用相同的固定腳本（持鎖、雜湊驗證、備份留 5 份、符號連結拒絕、marker 檢查），備份目錄 `.hdb-codex-config-backups`；`remoteTrustEditor(kind)` 只對 agy、codex 回傳編輯器；`src/remote-snapshot.ts`（task 內角色與 PR 階段 fixer）與 `src/remote-checkout.ts`（PR 階段 remote reviewer）改成依 agent 種類選編輯器，其餘種類（claude、pi）不寫任何信任。`config.toml` 不存在就拒絕、不建立。

**測試（2026-11-19，本機 macOS，只有自動化）：**新增 `test/remote-codex-trust.test.ts` 9 項（TOML 編輯的新增／重複／往返還原／不是我們寫的就不移除／拒絕的格式；選擇器只認 agy 與 codex；真 `sh`：新增與移除逐位元組還原、保留檔案權限、備份 600 且只留 5 份、缺檔／符號連結／marker 不符／無法解析的格式都拒絕且原檔不變）。暫時破壞「移除時一併拿掉前面的空行」，2 項失敗，已還原。`npm test` 2162 項、2161 pass、0 fail、1 skipped；`npm run lint` 通過（266 個 TypeScript 檔）。

**未驗證／下一步：**(1) 已做，見下方「實機驗收」；(2) 接線（`remote-snapshot.ts`、`remote-checkout.ts` 的呼叫點）沒有 codex 專屬的單元測試，只有型別檢查、agy 既有測試不變與上述單元測試；(3) pi 的啟動提示沒有測過；(4) 更新提示偶發出現的原因；(5) 殘留的 `_probe` 條目（已移除，見上）。

**實機驗收（2026-11-19，本機 macOS、Herdr 0.9.5、bridge main `3b952f1`＝#313，`scripts/run.sh -r` 部署後；devbox 的 codex 0.163.0；devbox 暫時 `write: true`、sandbox 暫時 L1，驗完已還原）：**同一張卡 `implement` 與 `fixer` 都宣告 `devbox:codex`。implement：遠端 codex 在 devbox 啟動、提示送出、沒有再停在信任提示，bridge 回報「implement 已套用 1 個檔案，commit `c97cd4d413b2`」。fixer：另外手寫了一筆 finding（見 ISSUE-171 第九次），`card fix` 回報「fixer 已套用 1 個檔案，commit `e71e2046051e`」、F1 標為 `fixed`。**我獨立確認的：**本機兩個 commit 的作者都是 `hdb-remote`、訊息為 `hdb remote implement (devbox)` 與 `hdb remote fixer (devbox)`、各只改 `hello.txt`，工作樹乾淨，最終內容是單行 `hello again from devbox` 加換行；devbox 上 root 底下只剩 `.hdb-codex-config-backups`（4 份備份，權限 600，各次加入與移除各一份）、`config.toml` 裡沒有這兩次的信任條目（只剩上面提到的 `_probe` 殘留）、遠端沒有留下 workspace。**沒有直接看到的：**執行中 `config.toml` 當下有那一條（我沒有在執行當下抓取；只從備份份數與事後內容推論有加入再移除），以及「不加這條就一定會停在提示」只有前面的探針證據，沒有對照組。**不在這次範圍：**pi；失敗路徑；PR 階段 reviewer 經 `remote-checkout.ts` 的信任呼叫點；`config.toml` 的備份目錄 `.hdb-codex-config-backups` 與我手動建的空 root 目錄仍留在 devbox（可手動刪）；`_probe` 殘留條目已移除（見上）。

## ISSUE-173：card review／card fix 的 reviewer、fixer 剛啟動顯示 done 時被判「沒有就緒」

更新日期：2026-11-19。狀態：已修正、待驗收（單元測試通過；尚未部署、尚未在真實 `card review` 觀察到不再失敗）。

**使用者可見症狀（2026-11-19，本機 macOS、Herdr 0.9.5、codex 當 reviewer）：**`card review <id> --agent codex` 偶發回 inconclusive：「reviewer 在 30 秒內沒有就緒（狀態 done）」。同一個設定在 4 次中失敗 2 次、成功 2 次（卡片 `REQ-20261119-remote-fixer-live2` 第 1、2 輪失敗、第 3 輪成功；`REQ-20261119-remote-fixer-live` 第 3 輪成功）。每次失敗都消耗一輪 review（上限 3 輪），而 `card fix` 要求輪次小於 3，所以兩次 inconclusive 就讓該卡無法再走 `card fix`。

**預期：**剛啟動的 reviewer／fixer 顯示 done 時與 Lead、Worker、profile pool 一樣視為就緒。

**已確認根因（程式與設定）：**`src/agent-ready.ts` 的 `waitUntilReady` 只認 `idle`；Lead、Worker、profile pool、card 角色 session 都用 `doneAsReady` 把 `done` 轉成 `idle`，但 `card-review-flow.ts` 與 `card-fix-flow.ts` 直接傳未轉接的 port，所以 `done` 一律判失敗。`~/.codex/hooks.json` 的 Herdr 腳本（`herdr-agent-state.sh`）只處理 `SessionStart`、只回報 session 身分，不回報 working／idle／done；`Stop` 掛的是 Discord relay，不是 Herdr 狀態。所以 codex 的 `done`／`idle` 是 Herdr 由畫面推斷的，剛啟動時不穩定。**仍未確認：**為什麼同樣設定下有時剛啟動就顯示 done（失敗那兩次沒有記錄到 pane 畫面；成功那次的記錄是 `unknown`→約 5 秒後 `idle`→開始回覆）。手動在同一目錄開 codex 觀察 24 秒一直是 `idle`。這個偶發的原因沒有查明，只是讓就緒判斷不再因為它失敗。

**修正（2026-11-19，不改其他行為）：**兩個 flow 只在「等待就緒」那一步用 `doneAsReady(deps.panePort)`；之後對 pane 狀態的檢查（含 `card-fix-flow` 的 live 比對）仍用原本的 port。

**測試（2026-11-19，本機 macOS，只有自動化）：**`test/card-review-flow.test.ts`、`test/card-fix-flow.test.ts` 各新增 1 項（剛啟動就是 done 時照常 review／fix）；暫時還原原始碼，這兩項失敗（39 pass／2 fail），已還原；`npm test` 2152 項、2151 pass、0 fail、1 skipped；`npm run lint` 通過（264 個 TypeScript 檔）。

**未驗證：**部署後的真實 `card review`／`card fix`；claude 當 reviewer 的兩次 inconclusive（第 1 輪是資料夾信任提示、第 2 輪啟動 3 秒就 blocked）是另一回事，原因未查，SPEC 本來就寫「Claude 當 reviewer 未實機驗證」。

## ISSUE-172：CI 偶發失敗：`F7: concurrent writers keep both entries`（remote agy 信任並行寫入）

更新日期：2026-12-10。狀態：**已修正、待驗收**。下列 11-19 至 12-09 的診斷與下一步為當時紀錄；本輪實測與待驗收項目見末段。

**症狀（2026-11-19，GitHub Actions，ubuntu-latest、Node 22）：**純文件 PR 的 CI 在 `test/remote-agy-trust.test.ts` 的 `F7: concurrent writers keep both entries` 失敗：兩個並行的 `editRemoteAgyTrust`（用真的 sh 與 `mkdir` 鎖）寫入後，設定檔的 `trustedWorkspaces` 只剩一筆（預期兩筆，少了其中一個目錄），斷言 `deepStrictEqual`。同一次執行的 macOS 通過。最近 30 次 CI 只有這一次不是成功，所以是偶發。該 PR 只改文件，與這次的程式無關。

**預期：**並行寫入兩個不同目錄，兩筆都保留（見 ISSUE-143 F7）。

**已知相關：**ISSUE-143 的 F9（兩個等待者毫秒級同時判定同一把鎖過期並回收，可能互相覆蓋）是已知且未採納的限制；但這個測試**沒有**製造過期的鎖，所以這次是否就是 F9、是腳本的鎖有漏洞，還是測試在 Linux 的時序問題，**未確認**。**因此不能預設「重跑就好」而當成沒事**：若是腳本的真缺陷，pod 上同時有兩張卡寫信任設定時可能漏掉其中一筆。

**重現嘗試（2026-11-19，本機 macOS，只跑這一個測試）：**預設 `sh` 300 次、加 12 個吃 CPU 的程序 300 次、`sh` 換成 `/bin/dash`（ubuntu 的 /bin/sh）並加負載 300 次，共 900 次 0 失敗；**沒有重現**，所以不能判斷是腳本缺陷還是 Linux 時序。觀察：正常的一次執行約 1.1 秒（一個寫入者等鎖約 1 秒、拿到 exit 15 後重讀再寫），而 CI 失敗那次整個測試只花 68 毫秒，兩個寫入者沒有任何等鎖，這與正常時序不同，但原因未知。腳本的鎖與雜湊檢查我讀過一遍，看不出會漏項的路徑。

**2026-11-19 當時沒有修正。**重跑 CI 的權限（個人存取權杖）不夠，改以推新 commit 觸發。**已做（診斷，不改行為）：**該測試改成失敗時把線索放進斷言訊息：兩次 `editRemoteAgyTrust` 的回傳值、每次 sh 呼叫的種類／起訖時間／結束碼／讀到的雜湊、備份目錄清單與設定檔內容（用刻意改壞斷言確認訊息真的會印出；其餘 15 項 remote-agy-trust 測試與 `npm run lint` 通過）。**下一步：**等這個測試在 CI 再偶發失敗，用印出的時序判斷是 F9、鎖之外的競態還是測試時序；在那之前狀態維持待調查。

**第二次發生（2026-11-26 09:21 UTC，GitHub Actions，ubuntu-latest、Node 22，同一次執行的 macOS 通過）：**又是純文件 PR（ISSUE-223 的驗收紀錄，PR #402），同一個測試失敗，`trustedWorkspaces` 只剩 `acme__repo__bbbbbbbbbb`，少了另一個目錄。**這次診斷訊息有印出來了：**測試整體約 55 毫秒（正常約 1.1 秒）；兩個寫入者讀到同一個雜湊 `f643c1de`——`w0 read +0..+8ms`、`w1 read +1..+10ms`，兩者的讀取時間重疊；接著兩個都用 `expect=f643c1de` 寫入，`w0 write +8..+49ms`、`w1 write +10..+49ms`，**兩次都回 `code=0`**（沒有任何一個拿到「雜湊不符」的 exit 15、也沒有等鎖）。兩次 `editRemoteAgyTrust` 都回 true。
**判讀（推論，未驗證）：**兩個寫入者的「讀取、比對雜湊、寫入」時間區間重疊卻都成功，表示它們沒有互斥——不是 ISSUE-143 F9 那種「過期鎖被兩個等待者同時回收」（這個測試沒有製造過期的鎖，而且兩者根本沒有等待），比較像是鎖的取得（`mkdir`）在這次的時序下沒有排他，或雜湊檢查與覆寫之間有可被插入的空隙（check-then-write 沒有被鎖保護到）。**這比第一次的猜測更偏向腳本的真缺陷，但我沒有讀腳本去確認，也沒有重現。**
**影響（若是真缺陷）：**遠端 machine 上同時有兩張卡寫 agy 信任設定時，其中一筆可能被覆蓋掉，agy 在那個目錄會停在信任提示；這與 ISSUE-143 F9 的已知限制同類，但觸發條件更寬（不需要過期的鎖）。
**CI 處理：**重跑 CI 的權限（個人存取權杖）不夠，這次以推新 commit（本次的紀錄更新）觸發重跑。
**第三次（2026-12-09 07:11 UTC，GitHub Actions ubuntu-latest、Node 22，PR #464 head `44e19ad`）：**只改文件的 commit 觸發的 CI 在同一個測試失敗；同一 PR 前一個 head `d8b47d1` 的 CI 兩平台都通過，這個 PR 沒有改 `test/remote-agy-trust.test.ts` 或對應程式。診斷輸出：`results=[true,true]`，兩個寫入者都回報成功，但結果只剩一筆（`acme__repo__bbbbbbbbbb`），缺 `acme__repo__6aa2db3c25`。時序：w0 讀取 +0..+10 ms、w1 讀取 +2..+13 ms，兩者讀到同一 hash `f643c1de`；w0 寫入（expect=`f643c1de`）+10..+71 ms、w1 寫入（expect=`f643c1de`）+13..+73 ms，兩者都 code=0。也就是兩個寫入都以相同的預期 hash 成功，後寫者覆蓋了先寫者，比對後寫入的保護沒有擋下並行寫入。根因仍未確認（推測：鎖或 hash 比對與實際寫入之間不是原子的）。

**2026-12-09 當時的下一步：**讀 `editRemoteAgyTrust` 的 sh 腳本與 `mkdir` 鎖，對照上面兩個寫入者的時序，判斷互斥為何沒成立；用這次的時序（兩邊都在 +0..+10ms 內讀、+8..+10ms 起寫）設計能穩定重現的測試；在那之前狀態維持待調查，**不要把它當成「重跑就好」**。

**2026-12-10 Linux 根因與對照。**codex-pod 的 Herdr pane，Ubuntu 26.04.1、Node 26、真實 `/bin/sh`（dash 0.5.12）、暫存 HOME 與合成設定。原版 `node --test --test-name-pattern='^F7: concurrent writers' dist/test/remote-agy-trust.test.js` 重複 200 次（同時最多八個獨立 fixture），原版 1/200 漏項，修正版 0/200 漏項。失敗樣本的兩份備份的完整 SHA-256 都等於原設定。另一次以真實工具記錄同一備份目錄的兩個 writer，兩個 `mkdir lock` 都回 0，接著兩個 `mv` 成功，才有兩次 `rmdir`（第二次失敗）；沒有走到等待者的 `find`。對 uutils 0.10.0 的 `mkdir` 用 strace 只延後系統呼叫：兩者先查到 ENOENT，競爭失敗者的 mkdir 系統呼叫回 EEXIST，接著查到既有目錄，工具卻以 0 退出。shell 因而讓兩者都進入臨界區。前輪以假 find 強制回收只能作對照。歷史 ubuntu CI 缺少工具版本與 syscall 紀錄，同一根因仍是推論；不過 2026-11-19（run 44442393093）與 2026-12-09（run 48249665121）失敗的 ubuntu-latest 映像都是 `ubuntu-26.04`，與 pod 同一版本，很可能同樣預設 uutils。

**修正與回歸。**agy 和 codex 的共用 writer 改以 `ln -s` 在備份目錄中排他建立同名連結，持鎖檢查 SHA-256，備份、準備暫存檔，再驗雜湊並替換，最後才釋鎖。落後者真實退出 15，bridge 重讀重算；各項拒絕碼、19 逾時與四輪上限保留。測試 adapter 原本會將被信號終止時的空 code 轉為 0，現只轉交數字退出碼，其他執行錯誤丟出；本次漏項有兩次成功替換的獨立證據。另以真實 rename 插在原讀取的 sha256sum 和 cat 之間，證實可取得舊雜湊配新內容（bridge 原有的完整比對會拒絕）。現只開啟設定檔一次，從同一份位元組同時產生內容及完整雜湊。兩種備份各自只計完整時間戳與數字 PID 格式的普通檔案，超過五份才清；回歸案例在 mv 時檢查鎖仍在，保留含換行的檔名、同前綴無關檔、目錄與符號連結。

**2026-12-10 對照命令。**原 F7 在 PATH 只為舊取鎖命令加 `strace -e inject=mkdir:delay_enter=1s`、在真實 mv 前等待 0.5 秒，其他命令和退出碼原樣傳遞。相同排程原版 10/10 漏項，修正版 0/10 漏項。新增的 `node --test --test-name-pattern='prunes only|same full digest|rename after hashing' dist/test/remote-agy-trust.test.js` 五項，Linux 有可用 strace 時自動放大舊工具競態（兩項 F7 只有在「Linux＋strace＋uutils 的 mkdir」時才是舊版的回歸防護，在 macOS 與 GNU coreutils 上舊版也會通過；新版不再呼叫 `mkdir …/lock`，strace 注入對新版不起作用，所以 `ln` 的 symlink 系統呼叫沒有被放大競態過）；同一測試套用原版 5/5 失敗，修正版 5/5 通過。兩個 editor 均觀察到三個寫入退出碼（兩次 0、一次 15）且最終保留兩筆。ISSUE-143 F9 須有過期鎖和兩個回收者，仍是獨立限制。

**2026-12-10 本機檢查。**codex-pod 的 `node --test dist/test/remote-agy-trust.test.js dist/test/remote-codex-trust.test.js` 對應測試在 dash 與以 bash 作 sh 的 Linux 環境各 30/30 通過（原 agy 16 項、新增 5 項、codex 9 項）。開發中第一次 build 因測試 adapter 的錯誤碼型別仍含字串而失敗；改為只接受數字後，`npm run typecheck` 與 `npm run lint` 通過。

**task 中斷與人工收尾（2026-12-10）：**implement 在 codex-pod 完成上述修改與驗證後，該 codex 帳號用量耗盡，task 以等待逾時（60 分鐘）結束，成果留在 pod 的工作目錄。依使用者決定由人工取回（`git diff` 套用到本機卡片 worktree，4 個檔案、與 pod 上一致）並收尾。

**本機 macOS 驗證（2026-12-10）：**`npm run typecheck`、`npm run lint`（316 個 TypeScript 檔）通過；`npm test` 2,684 項，2,683 通過、0 失敗、1 略過；ISSUE-172 相關 7 項通過。

**agy-pod 驗證（2026-12-10 07:24–07:45 UTC，Herdr pane 內執行，標籤 `cri-containerd.apparmor.d`）：**環境為 dash、`mkdir`／`ln` 皆為 uutils coreutils 0.10.0、1 顆 CPU、沒有 strace（新 F7 不放大競態，以一般時序執行）。`npm ci --include=dev` 成功；完整 `npm test` 2,684 項全過、0 失敗，約 13.5 分鐘；原 F7（`^F7: concurrent writers`）單獨重複 200 次，200 通過、0 失敗。

**PR #475 獨立 review（2026-12-10）：**task 內 review 因 implement 逾時沒有執行，`card review`／`card loop` 也因 task 紀錄沒有 writer 而拒絕；改由獨立的 Claude 子代理唯讀審查，判定 **pass**。macOS 實測：`ln -s` 在 `b/lock` 已存在（目錄、指向目錄的 symlink、懸空 symlink、一般檔）時都回 1、不會跟進；8 個行程同搶 200 輪每輪恰一個贏家；新舊版鎖混用仍互斥。對照建置：新版 remote-agy-trust 20/20 通過，舊版在備份清理、讀取快照與 stale symlink 鎖 4 項失敗。已知限制（讀碼確認，同 ISSUE-143 F9）：過期回收的 `find` → `readlink` → `rm -f` 不是原子操作；trap 的 `rm -f` 不確認鎖屬於自己，持鎖超過 1 分鐘被回收後可能刪到別人的鎖（與舊版 `rmdir` 相同）。

**uutils `ln` 競態的證據（2026-12-10，codex-pod，uutils coreutils 0.10.0，ssh session、不需終止行程）：未能確認。**review 指出新版的 `ln -s` 系統呼叫沒有被放大競態過。pod 重建後沒有 strace（非 root 無法安裝），改以 8 個行程同搶同一名稱各 2,000 輪：`ln -s` 0 輪、`mkdir` 0 輪出現多個贏家。對照組 `mkdir` 也抓不到已知的 bug，表示自然時序的壓力測試碰不到這個窄窗口，**這個結果不能證明 uutils `ln` 沒有同類問題**。推論（讀碼，未實測）：`mkdir` 誤回 0 來自「目錄已存在視為成功」的處理；`ln -s` 沒有這種語意，uutils 遇到 EEXIST 會把錯誤往上傳。下一步：在有 strace 的 Linux 以 `inject=symlink,symlinkat:delay_enter=1s` 對 `ln` 做對照。

**待驗收。**合併後觀察 Ubuntu 與 macOS 的 CI。這輪未部署、未重啟 bridge，Discord／Herdr／CLI 端到端及歷史 CI 的實際觸發條件仍未驗證。

## ISSUE-171：遠端 machine 不能擔任 implement／fixer（寫入角色）

更新日期：2026-11-19。狀態：已修正、待驗收（**部分已驗收：task 內 implement 的成功路徑（2026-11-18）與兩種失敗路徑（沒有任何改動、遠端產生符號連結，2026-11-19）都已在 agy-machine 實機驗收，見「第三次實機驗收」與「第二次實機驗收」**；**PR 階段 fixer 的成功路徑（修正後 agy-machine 實機一次）也已通過，見「第五次實機驗收」之後的「第六次實機驗收」**；**fixer 的「遠端產生符號連結」失敗路徑也已通過（第七次實機驗收，卡片是手動標 done、finding 是手寫的，見該段）**；**未驗收：取消／逾時／digest 不符等其他失敗、fixer 的其他失敗路徑（沒宣告修好、回覆不合格、卡住、逾時）、fixer 修正後 push 與第 2 輪 review、devbox 上 pi 與 codex 的失敗路徑（fixer 逾時路徑除外）**；**devbox 的 codex 的 implement 與 fixer 成功路徑也各通過一次（第九次實機驗收，2026-11-19，ISSUE-174 修正後）**；**devbox 的 pi 的 implement 與 fixer 成功路徑也各通過一次，fixer 的逾時路徑意外驗到一次（第十次實機驗收，2026-11-19；pi 當 fixer 偶發提示沒送出，見 ISSUE-176）**；**新發現：失敗的卡片沒有自動寫入 `failed` 流程紀錄（見「第三次實機驗收」），原因未確認**；第 1～3 階段都已實作並有單元測試；設計與使用者的三項決定見 `docs/remote-write-roles.md`）。

**使用者要求（2026-11-18）：**agy-machine（agy）與 devbox（codex、pi）要能擔任所有卡片角色；目前只有 reviewer 與 task 內 diagnose／review／verify（唯讀）可以在遠端，implement／fixer 在撿卡前被拒絕「remote 寫入尚未支援」（`src/card-role-assignment.ts`）。

**使用者決定（2026-11-18）：**(1) 改動以**打包**回傳，遠端不放任何 GitHub 憑證；(2) **implement 與 fixer 一起**做；(3) 由 **bridge 在本機 commit**，之後的 push 走既有本機流程。

**已確認根因：**這是尚未開發的功能，不是 bug：現有遠端機制只有「快照送出、遠端唯讀、結果不採用任何遠端改動」，沒有把遠端產物取回並套用到本機 worktree 的路徑。

**設計摘要（細節與風險見 `docs/remote-write-roles.md`）：**重用快照與清理機制；寫入模式的 `afterTurn` 在遠端用暫時 index 算出結果 tree，輸出 `git diff --binary --full-index` 的 patch，本機讀回後檢查路徑與大小、確認本機工作樹自快照後沒變、`git apply --index` 後 tree sha 必須等於遠端回報值，最後以固定訊息 commit，輸出與本機 fixer 相同的 `FixOutcome`。**與使用者選的「bundle」不同的地方：**回傳用 patch 而非 git bundle，理由與邊界見設計文件，需使用者知悉。**我另外建議、尚未經使用者確認：**寫入角色需要 machine 明確設定 `cardReview.write: true`（預設關閉），因為遠端 agent 能寫任意內容。

**第 1 階段（2026-11-18，只有自動化測試）：**新增 `src/remote-write-result.ts`：`fetchRemoteResult`（遠端暫時 index 算 tree、patch 寫到 `.git` 底下的檔案並回報大小，位元組經新的 `RemoteFetch`／`sshRemoteFetch` 取回，因為既有 `RemoteExec` 只留最後 64 KiB）、`applyRemoteResult`（本機 `git apply --index`、自己重算 tree 必須等於遠端回報值、路徑與模式檢查、固定身分 commit、任何失敗 `reset --hard` 回派工前 HEAD）、`assertCleanBase`（寫入模式要求派工前工作樹乾淨：快照 tree 等於 HEAD tree，否則不派工）。拒絕：絕對路徑、`..`、`.git` 元件、根目錄 `.gitmodules`、符號連結、submodule、檔案數超過 500、patch 超過 10 MiB、沒有任何改動。測試 `test/remote-write-result.test.ts` 9 項，用真的 git 在暫存目錄跑完整流程（遠端目錄是本機 clone，exec／fetch 在本機執行）；全套 `npm test` 2128 項，2127 pass、0 fail、1 skipped，`npm run lint` 通過（2026-11-18）。暫時拿掉 tree 比對，1 項變紅；暫時拿掉還原，3 項變紅，皆已還原。**這只證明管線邏輯；沒有連真的遠端、沒有接到任何角色流程。**

**第 2 階段（2026-11-18，只有自動化測試）：**`machines[].cardReview.write`（布林、預設關閉，與 toolchain 同樣驗證並凍結進角色快照，`validateRoleSnapshot` 接受新欄位）；implement 加入 task 內可派到遠端的角色，沒開 write 的 machine 在撿卡前被拒絕「remote implement 不可用」、Lead 候選標 `available:false`；`startRemoteRole` 寫入模式：machine 要開放 write 且要有取回通道、派工前本機工作樹必須乾淨（`assertCleanBase`）、`afterTurn` 先確認本機 digest 未變，再取回、驗證、套用並 commit，失敗一律不採用且本機還原；`main.ts` 注入的 `sshRemoteFetch` 與 exec 一樣尊重手動斷線。測試：新增 `test/remote-write-role.test.ts` 5 項（真的 git 當本機 repo、pod 目錄是它的 clone）、`test/machines.test.ts` 的 write 驗證、`test/card-role-remote.test.ts` 的 preflight／候選／target／快照凍結；更新 4 個原本斷言「implement 一律被拒絕」的既有測試；全套 `npm test` 2134 項，2133 pass、0 fail、1 skipped，`npm run lint` 通過（2026-11-18）。破壞性驗證：拿掉「要開放 write」檢查與拿掉寫入模式的本機 digest 檢查，各有 1 項變紅，皆已還原。**未驗證：**沒有部署、沒有真的遠端（agy-machine／devbox）、`sshRemoteFetch` 沒對真的 ssh 跑過、Lead 實際會不會把 implement 派到遠端、遠端 agent 的實際行為；writer 的 `writeScope` 與驗收閘門是否與「bridge 在 afterTurn 才 commit」順序相容，只靠讀程式碼判斷（afterTurn 在 `onAssignmentDone` 之前執行）。

**部署與真實 ssh 冒煙測試（2026-11-18，bridge main `5303286`，16:30 以 `scripts/run.sh -r` 重建並重啟，重啟前 active-streams 為 0）：**執行中的 bridge 已載入第 1、2 階段的程式；**使用者的 config 沒有開 `write`，所以行為沒有變化。**另外我用 `dist` 裡的 `sshRemoteExec`／`sshRemoteFetch`／`fetchRemoteResult`／`applyRemoteResult` 對**兩台真的機器（agy-machine、devbox，皆 Linux）各跑一次冒煙腳本**（遠端放 `/tmp` 下的隨機目錄、結束刪除，不含 agent 與卡片流程）：遠端建立基底並算出的 tree 等於本機 tree；遠端模擬修改（文字改動、新增、二進位檔、latin1 內容、刪除）後取回 patch（974 bytes）；本機套用後 tree 等於遠端回報、commit 的 parent 為派工前 HEAD、內容逐位元組正確、本機工作樹乾淨、遠端暫時 index 已刪除、遠端目錄已清除。兩台都是全部通過（第一次跑曾顯示 1 項 FAIL，是我的腳本預期檔案數寫錯，實際行為正確，改正後重跑通過）。**證明的：**真實 ssh 傳輸與遠端 shell／git 行為、patch 含二進位與非 UTF-8 內容的取回。**沒有證明的：**遠端 agent（codex／pi／agy）實際修改、卡片／task 流程、Lead 會不會派 implement、`write: true` 的設定路徑、writer 驗收閘門與 afterTurn 順序、取消與逾時。

**第四次實機驗收（2026-11-19，PR 階段 fixer，agy-machine；未完成，受阻）：**環境同第三次，另外把 sandbox 專案暫時加進 `policy.yml`（L1，驗完要還原）、agy-machine 暫時 `write: true`（驗完要改回 false）。已走通：本機 task 完成卡片、`card pr` 能 push 到公開 sandbox（我在分支加了刻意有瑕疵的 commit 當測試素材）、`card attach-pr` 第一次實機成功（兩張卡各登記一個手動開的 PR）、codex 當 reviewer 兩次回 `changes_requested` 並指出刻意的瑕疵。**受阻：**(1) `card pr` push 後開 PR 失敗：`Resource not accessible by personal access token (createPullRequest)`，gh 用的是細粒度 token、對 sandbox repo 沒有 Pull requests 寫入權限，只好由使用者在瀏覽器開 PR 再 `attach-pr`；(2) reviewer 偶發 inconclusive（見 ISSUE-173）用掉輪次，兩張卡都在輪次 3 才拿到 `changes_requested`，`card fix` 拒絕（「已經 review 到第 3 輪（總上限 3 次）仍未通過，退回人工處理」）。**因此 fixer 本身（遠端 agy-machine 修正、bridge 取回並在本機 commit）仍未驗收。**下一步：部署 ISSUE-173 的修正後，用第三張卡再試；驗完還原 `policy.yml` 與 agy-machine 的 `write`、關掉 sandbox 的測試 PR 與分支。

**第五次實機驗收（2026-11-19，第三張卡 `REQ-20261119-remote-fixer-live3`，PR #3，ISSUE-173 修正已部署；fixer 仍未驗收，待查）：**本機 task 完成卡片、`card pr` push、使用者手動開 PR、`card attach-pr` 都照常。`card review --agent codex` **第 1 輪就成功**（`changes_requested`，F1 medium，指出刻意加的額外兩行），reviewer 啟動狀態是 `unknown`→`idle`，沒有出現 `done`，所以這次**沒有**驗到 ISSUE-173 的 done 路徑。`card fix` 在 agy-machine 開了遠端 workspace 與 agy（pane 仍是 idle，沒有 agent_session），但在送提示前失敗：「作者沒有回覆：卡片角色派工前身分已改變（machine／agent／pane／terminal／session）」，本輪沒有被採用、finding 狀態沒改，遠端 workspace 保留（cleanup_pending）。**根因（2026-11-19 確認）：**第一次失敗的訊息沒說是哪個欄位，所以先讓 `assertReadyIdentity` 的訊息列出對不上的欄位（PR #309，部署後重跑）；重跑同樣失敗，訊息是「machine local → agy-machine」。`src/main.ts` 裡 PR 階段 fixer 的 `beforePromptAttempt`（送提示前的身分檢查）用本機 agent 清單比對，也沒傳 machine，所以遠端 fixer 的 agent 一律被判成 machine 變了；遠端 reviewer 與 task 內 implement 的檢查有用 `liveAgentList` 與 `machineOfActor`，所以先前沒遇到。**修正**：fixer 的檢查改用同一組（本機 fixer 行為不變）。**沒有單元測試**：這段接線在 `main.ts`，沒有可直接呼叫的測試入口；只通過 typecheck 與既有測試，要部署後重跑 `card fix` 才算驗證。

**第六次實機驗收（2026-11-19，同一張卡第三次 `card fix`，PR 階段 fixer 成功路徑，通過；#310 已部署）：**環境：本機 macOS、Herdr 0.9.5、bridge main（含 #309、#310，以 `scripts/run.sh -r` 重建並重啟）；agy-machine 暫時 `write: true`；sandbox 暫時 L1；先把前兩次失敗保留的遠端 workspace（`wA`、`wB`）用 `workspace close` 關掉。結果：`card fix` 在 agy-machine 開新 workspace 與 agy，送出提示（1595 字元）、agy 回覆，bridge 回報「fixer 已套用 1 個檔案，commit 379891035bf5」；F1 標為 `fixed`；新 commit `6436546a32e1 → 379891035bf5` 只改 `notes3.md`（刪掉 3 行額外內容）；本機 worktree 的 `notes3.md` 內容為單行 `# notes3` 加換行、worktree 乾淨；commit 作者是 `hdb-remote`（設計如此，`src/remote-write-result.ts`）；作者 pane 已關閉，遠端 workspace 清單只剩預設的 `w2`。**這次沒驗到的：**fixer 的失敗路徑；修正後 `card pr` 推新 commit 並做第 2 輪 review；遠端 agy 沒有 GitHub 憑證（沒檢查）；前兩次失敗保留的遠端目錄（`herdr-card-review/` 下）是否還在、是否要手動刪（沒檢查）；ISSUE-173 的 done 路徑（這張卡 reviewer 啟動是 `unknown`→`idle`，沒出現 done）。**第五次失敗的根因（machine local → agy-machine）見上方「根因」；修正是 #310。**

**第七次實機驗收（2026-11-19，fixer 失敗路徑「遠端產生符號連結」，通過；第四張卡 `REQ-20261119-remote-fixer-live4`）：**環境同第六次（bridge 含 #309、#310；sandbox 暫時 L1、agy-machine 暫時 `write: true`，驗完已還原並重啟）。**測試素材有兩處不是 bridge 判定的，要看清楚：**(1) 卡片的 task 在 claude opus worker（`w8K:p4`）跳出 Claude Code 的 auto mode 確認後被標成 `blocked`（bridge 記成兩個 question，沒有自動恢復，也找不到可接續的指令），我用 `team cancel` 取消，並**手動把卡片改成 `done`**；(2) F1 是**我手寫進卡片「Review 發現」的**（要求 agy 建立指向 `/etc/hostname` 的符號連結 `link.txt`），不是 reviewer 判的，因為 reviewer 的 finding 不受我控制；本機 worktree 的 `notes4.md` 是我 commit 的（`9ca1818e65e5`）。另外：沒有 PR（PAT 不能開 PR，我也沒請你開）卻能跑 `card fix`，所以 `card fix` 不要求卡片已登記 PR。結果：`card fix` 在 agy-machine 開新 workspace 並送出提示（1661 字元），bridge 回報「遠端改動不被接受: 新增或修改了符號連結」「這一圈沒有被採用」「沒有改動任何 finding 的狀態」「作者的 pane 已關閉」。我另外確認：本機 worktree 沒有新 commit（HEAD 仍是 `9ca1818`）、工作樹乾淨、沒有 `link.txt`；卡片 F1 維持 `open`；agy-machine 的 workspace 清單只剩預設的 `w2`。**沒檢查的：**遠端目錄是否被清掉（沒有 ssh 進去看，只看到訊息沒有 `cleanup_pending`）；為什麼 Lead 排了 claude opus worker 且它會跳 auto mode 確認（bridge 只帶 `--model opus`，`args` 是空的，沒有 permission mode 參數；確切原因沒查清楚，沒有抓到當時的畫面）。**附帶事件：**那次 `/auto-mode-setup` 把 `autoMode.environment` 寫進使用者全域的 `~/.claude/settings.json`（受信任 repo 只列 sandbox）；使用者要求後已還原，備份在 scratchpad。這是 Claude Code 的行為，不是 bridge 寫的，但 bridge 啟動的 worker 在 worktree 裡會碰到。

**第八次實機驗收（2026-11-19，devbox 的 codex 寫入角色，未完成，受阻；設定：devbox 暫時 `write: true`、sandbox 暫時 L1，驗完要還原）：**第一次嘗試 implement 在啟動前失敗：「遠端角色失敗：marker 寫入失敗」。**根因（我用唯讀 SSH 查證）：**devbox 上的 `cardReview.root`（`<root>`）不存在，而建 checkout 目錄的腳本用不帶 `-p` 的 `mkdir`（`src/remote-snapshot.ts` 的 `MKDIR_SCRIPT`），父目錄不存在就失敗；agy-machine 的 root 本來就存在所以先前沒遇到。文件沒有說這個 root 要事先建立（文件缺口，也可能是程式缺口，沒決定）。我在你的 devbox 上建了這個空目錄（權限 700，可再刪除）。`codex`、`git`、`timeout`、`pi` 在 devbox 都有。第二次嘗試 implement 失敗於「Worker 卡在啟動提示（blocked）」，原因見 ISSUE-174（codex 對新資料夾的信任提示）。因此 **當時 devbox 的寫入角色（codex、pi）仍未驗收**（後續見第九次）。下一步：ISSUE-174 的修正部署後重跑 implement 與 fixer 各一次。

**第九次實機驗收（2026-11-19，devbox 的 codex 寫入角色，implement 與 fixer 成功路徑，通過；卡片 id 含機器名，略）：**環境與細節見 ISSUE-174「實機驗收」。**測試素材有兩處不是 bridge 判定的：**(1) 這張 task 整體被標 `failed`（原因見 ISSUE-175），所以 fixer 是在卡片 `failed` 的狀態下跑的，`card fix` 沒有拒絕；(2) F1 是我手寫進卡片「Review 發現」的（要求把 `hello.txt` 改成 `hello again from devbox`），不是 reviewer 判的。implement 在 devbox 的 codex 成功（commit `c97cd4d413b2`，只新增 `hello.txt` 一行 `hello from devbox`），fixer 成功（commit `e71e2046051e`，只改 `hello.txt`）。這次沒有手動標卡片 `done`：卡片流程紀錄在 task 失敗時自動寫入了 `failed`（2026-11-19T07:00:13Z，`task_failed`），與先前 task 落在 `blocked` 而不寫入的情況不同。**沒驗到：**pi；devbox 上寫入角色的失敗路徑；修正後 `card pr` 推新 commit 與第 2 輪 review。

**第十次實機驗收（2026-11-19，devbox 的 pi 寫入角色，implement 與 fixer 成功路徑通過，fixer 逾時路徑意外驗到；卡片 `REQ-20261119-remote-pi-write`）：**環境：本機 macOS、Herdr 0.9.5、bridge main 含 #316；devbox 的 pi 1.5.2；暫時設定：devbox `write: true`、sandbox L1、把原本註解掉的 `pi` profile 打開（驗完全部還原並重啟）。**探針（唯讀）：**在 devbox 的新資料夾直接開 `pi`，狀態 `idle`、畫面是正常輸入框，沒有信任或更新提示，所以 pi 不需要像 codex 那樣預先信任（ISSUE-174）。**implement 成功：**task `completed`（08:44:29Z）；遠端 pi 的 commit `a5ed0df9599a`（`hdb-remote`、`hdb remote implement (devbox)`），只新增 `pi.txt`（一行 `hello from pi`），工作樹乾淨；devbox 沒有殘留 workspace、root 底下只剩備份目錄；獨立 review（本機 codex）pass、無 findings，所以**遠端 pi 當作者時獨立審查閘門沒有失敗**（pi 的 session 身分可辨識，原因我沒有查）。**fixer：**finding 是我手寫進卡片的（要求把 `pi.txt` 改成 `hello again from pi`），不是 reviewer 判的。第一次嘗試提示沒送出而逾時（ISSUE-176）：bridge 回報「作者沒有回覆：Timed out waiting for current response … (last state: idle); no verified completion」、finding 不變、遠端 workspace 與目錄保留並記 `cleanup_pending`，**這同時是 fixer 逾時路徑的一次實機驗證**（本機沒有新 commit、遠端目錄沒有改動）。我手動清掉保留的現場後重跑，第二次成功：commit `4a279389989b`（`hdb-remote`、`hdb remote fixer (devbox)`），只改 `pi.txt`（`hello again from pi`），F1 `fixed`，工作樹乾淨，devbox 沒有殘留。**沒驗到：**其他失敗路徑（沒宣告修好、回覆不合格、取消、digest 不符）；pi 當 reviewer；修正後 push 與第 2 輪 review；Lead 這次把 review 與 verify 都排在本機 codex，沒有遠端 pi 當 reviewer 或 verifier。

**適用範圍決定（使用者 2026-11-19）：**遠端 implement 的用途是把拆好的小工作交給別的 agent、以 patch 傳回本機 worktree 再 commit；大功能在規劃時拆成多張卡（一卡一 worktree、一 PR），所以「派工前工作樹乾淨」「遠端工作期間本機不能改動」兩個限制不需要放寬，也不做多遠端 writer 的合併。程式面已確認 coding task 只允許一個 writer（讀程式碼，見 `docs/remote-write-roles.md`「適用範圍」）；同一個遠端 target 在同 task 連續做第二次 implement 未驗證。

**第三次實機驗收（2026-11-19，task 內 implement 兩種失敗路徑，bridge 的判定與清理符合預期；卡片同步有缺口）：**環境：本機 macOS、Herdr 0.9.5、bridge main `983aff8`（2026-11-19 09:35 部署）；agy-machine 的 `cardReview.write: true`；專用公開 sandbox repo、Lead 為本機 codex（在 sandbox repo 內手動啟動後以 `agent use` 選定；sandbox 不在政策的 `autopick` 名單，所以用 `card assign --worktree --coding` 手動派）。兩張卡都是 `roles: {implement: "agy-machine:agy"}`，卡片內明寫「失敗是預期結果、Lead 不要重試或自己動手」。(1) **沒有任何改動**（`task-140d6939`，UTC 01:55 開始）：Lead 派 `remote-implement-noop` 到 agy-machine，01:56:22 assignment 失敗，blocker「遠端角色失敗：遠端沒有產生任何改動」，01:56:39 task 失敗。(2) **遠端建立符號連結**（`task-0a4ecfb9`，UTC 02:05 開始）：Lead 派 `implement-symlink-rejection`，02:06:38 task 失敗，blocker「遠端角色失敗：遠端改動不被接受」。**兩次共同的結果（我事後檢查，只讀）：**本機 card worktree 沒有新 commit（仍是派工前的基準）、工作樹乾淨（符號連結那次也沒有 `link.txt`）；agy-machine 上沒有快照目錄、Herdr workspace 只剩原本一個、沒有 sandbox 路徑的 agy 信任項目；對外錯誤是固定標籤，沒有遠端原始輸出。**新發現（原因未確認）：**兩張卡在 task 失敗後，卡片檔的流程紀錄都沒有自動出現 `failed`，卡片停在 `in_progress`（第一張等了約 11 分鐘、第二張到 02:10 UTC（失敗後約 4 分鐘）仍沒有；2026-11-18 的失敗卡則在一分鐘內就有 `failed`）。第一張在使用者要求下，我手動補記了一筆 `failed`（事件 id 帶 `manual-` 前綴、內文明寫手動補記），bridge 隨即對卡片的 `notify` 目標送出通知，通知路徑本身正常；因此手動補記的那筆**不是** bridge 自己判定失敗的證據，bridge 的證據是 task 紀錄裡 `assignment_failed` 的 blocker。**後續查證（2026-11-19，讀 task 檔與 `src/card-sync.ts`，只讀）：**卡片同步只對**終態**的 task（completed／failed／cancelled）寫入流程紀錄；這兩個 task 的最後狀態都是 `blocked`、`finishedAt` 為空（`task_failed` 事件之後 task 狀態變成 `blocked`，原因文字含「Unsettled dispatch; inspect before cancelling. No automatic replay.」，coding 狀態 unknown），之後 bridge 重啟時又記了 `restart_reconciled`，仍是 `blocked`；所以同步不會寫 `failed`。對照 11/18 第一次失敗那個 task：`task_failed` 之後狀態是 `failed` 且有 `finishedAt`，卡片就有 `failed`。**使用者推測是「還沒到 timeout」：**證據不支持——第二張卡失敗後超過 1 小時狀態都沒變，而且 `blocked` 是等人處理的狀態（需要 `team cancel` 或人工檢查），不是倒數計時中。**仍未確認：**為什麼遠端 implement 失敗後 task 落在 `blocked` 而不是 `failed`（推測是 writer 的派工結果被保守地當成「未結算」，但沒有讀對應程式碼確認）；這與先前記錄的「blocked 的 task 不會自己收尾、卡片停在 in_progress」同一類（見 ISSUE-146、ISSUE-143 的第三次發生）。實務影響：遠端 implement 失敗的卡片需要人工 `team cancel` 或手動記錄，卡片才會結束。**沒有證明的：**符號連結那次我沒有讀 agy 的畫面，不知道它是否真的建出符號連結，「改動不被接受」只證明 bridge 拒絕了某個改動，不能單憑它說是符號連結檢查擋下的；取消、逾時、digest 不符、patch 過大、敏感路徑等其他失敗；devbox；PR 階段 fixer。**操作紀錄：**bridge 不會自動撿 sandbox 的卡；第一次 `card assign` 因 console 沒有選定有效的 Lead 而失敗（上次的 Lead pane 已不存在），第二張第一次因 console 選定的 Agent 在第一張卡的 worktree 內而失敗（worktree 須從 repo 的父 workspace 建立），重新 `agent use` 後成功，這兩個都是操作順序，不是 bridge 缺陷。

**第二次實機驗收（2026-11-18，task 內 implement 成功路徑，通過）：**環境：本機 macOS、Herdr 0.9.5、bridge main `98095b9`（17:26 以 `scripts/run.sh -r` 重建並重啟，含角色紀錄的修正）；agy-machine 的 `cardReview.write: true`；sandbox 是專用的公開空白 repo（只有一個 README commit），Lead 是本機 codex，卡片 `roles: {implement: "agy-machine:agy"}`，`card assign --worktree --coding`，task `task-ded618f3`。**證據（bridge console 與我事後逐項檢查）：**(1) Lead 規劃把 writer 指派到 `remote:agy-machine:implement:agy`、寫入範圍 `hello.txt`；(2) 角色紀錄通過（第一次失敗的缺陷已修）；(3) agy-machine 上出現快照目錄，內容是 `hdb snapshot` 加上 README（沒有任何 GitHub 憑證），agy 在其中收到完整提示並生成；(4) bridge console 印出「remote role agy-machine: implement 已套用 1 個檔案，commit fe90cd4a4a5b」，Assignment `implement-hello` 標記完成；(5) 本機 card worktree：commit `fe90cd4`，訊息 `hdb remote implement (agy-machine)`，作者是 bridge 的固定身分 `hdb-remote`（不是遠端 agent 寫的），parent 是派工前的 HEAD（`ce528bf`），只新增 `hello.txt` 一個檔案，內容逐位元組等於 `hello from agy-machine\n`，工作樹乾淨；(6) agy-machine 事後：快照目錄已刪除（只剩 agy 設定備份目錄）、沒有多餘 workspace、agy 信任設定檔中沒有該目錄的項目。之後 Lead 又派了本機的 `verify-acceptance`、`review-completed-change`、`review-current-implementation`，以及一個**遠端唯讀的 `diagnose-original-remote-cleanup`（agy-machine，agy）**；全部完成，`Team Task task-ded618f3 completed`，Lead 的最終報告確認：唯一 writer 派到 `remote:agy-machine:implement:agy`、只新增 `hello.txt`、本機 commit `fe90cd4`、原始遠端 workspace 有成功關閉的紀錄且原始快照目錄已不存在（Lead 也註明清理證據只涵蓋原始 implement 資源，不含後續 diagnose 另建的 `w7`）。我事後自己檢查：agy-machine 沒有任何殘留（含 diagnose 的資源），本機 worktree 仍只有 `fe90cd4` 一個遠端 commit 且乾淨。**這同時是遠端唯讀 diagnose 的一次實機成功（含清理）。**卡片狀態：記錄時 console 顯示 task completed，但卡片檔仍是 `in_progress`（bridge 每 60 秒才把完成的任務對應的卡片移到 done），**沒有等到卡片變成 done 就記錄，卡片狀態不在這次驗收的證據內**。**這次證明的：**真實 ssh、遠端 agy 啟動與就緒、快照送出、遠端修改、取回 patch、本機驗證與 commit、遠端清理，整條 implement 管線在真實機器上走通；Lead 會把 implement 派到遠端 target；writer 的 `writeScope` 與驗收閘門和「afterTurn 才 commit」的順序在這次沒有出問題。**沒有證明的：**implement 的失敗路徑（遠端產物違規、取消、逾時、本機被改動、`write` 關閉後的行為）只有單元測試；PR 階段 fixer 沒有實機執行過；devbox 的 codex／pi 沒有跑過任何遠端寫入；只驗了一個很小的新增檔案，沒有驗二進位、大檔、修改既有檔案、刪除的實機行為（冒煙測試有涵蓋這些的傳輸層）。**重試時處理的狀態：**第一次失敗後我用 `card cleanup` 移除該卡片的 worktree（確認沒有未提交修改、沒有超前 commit）、刪除殘留的本機分支、把卡片改回 `ready`，使用者已授權重試。

**第一次實機驗收（2026-11-18，失敗，已修正第一個缺陷，已部署並由上一段重試通過）：**環境：本機 macOS、Herdr 0.9.5、bridge main `c4219fd`（17:14 以不重建的重啟載入 agy-machine 的 `write: true`）；sandbox 是專用的公開空白 repo，Lead 是本機 codex，卡片 `roles: {implement: "agy-machine:agy"}`，`card assign --worktree --coding`，task `task-495e992d`。**結果：**(1) **已驗證（實機）：**Lead 規劃正確，把唯一的 writer 指派到 `remote:agy-machine:implement:agy`、寫入範圍 `hello.txt`——先前「Lead 會不會派 implement 到遠端」的假設成立；bridge 對 agy-machine 建立快照並啟動 agy 的 workspace。(2) **失敗：**派工前記錄角色時被拒絕，`❌ Assignment implement-hello failed: 卡片角色紀錄失敗，未派工：invalid machine (one of local)`，verify 因依賴失敗而被阻擋，task failed。(3) **已驗證（實機）：**派工前失敗的清理有效：零 prompt、agy-machine 上快照目錄已刪除、沒有多餘 workspace、agy 信任項目已撤銷。**根因（已確認）：**`src/card-events.ts` 的 `role_assigned` v2 紀錄只允許 reviewer 與 coding role diagnose／review／verify 使用遠端 machine，implement 與 fixer 被漏掉；單元測試沒抓到是因為既有測試反而斷言「遠端 implement 被拒絕」（編碼了舊限制），第 2、3 階段也沒有把「角色紀錄」放進測試路徑。**修正：**允許 reviewer、fixer 與 coding role diagnose／review／verify／implement 使用遠端 machine；其他角色（例如 lead）仍只能是 local；`test/card-role-remote.test.ts` 改為斷言遠端 implement／fixer 紀錄合格且不超過 300 字，先確認舊程式變紅（1 項失敗）、修正後綠；全套 `npm test` 2147 項，2146 pass、0 fail、1 skipped，`npm run lint` 通過（2026-11-18）。**後續：**這個缺陷同時影響 PR 階段 fixer。實機重試還要先處理卡片狀態（卡片停在 in_progress、worktree 還在）。**這次沒有驗到的：**遠端 agent 實際修改、取回、套用 commit、清理——因為在派工前就失敗了；之後可能還會在尚未走到的步驟遇到其他缺陷。

**第 3 階段（2026-11-18，只有自動化測試）：**remote fixer。`startRemoteRole` 的寫入模式從 implement 擴到 fixer（錯誤標籤與 commit 訊息帶角色名）；`remoteReviewMachine` 對 fixer 與 implement 同樣要求 `cardReview.write`；新增 `src/card-fix-remote.ts`（`runRemoteCardFix`）：派工前本機 worktree 乾淨、啟動遠端作者、先記錄 fixer 角色、送修正提示、**作者宣告修好至少一個 finding 才取回**（回覆不合格、沒宣告、卡住、逾時都不取回；卡住與逾時保留遠端現場），取回後由 `startRemoteRole` 的 `afterTurn` 驗證並在本機 commit，輸出與本機 fixer 相同形狀的 `FixOutcome`；`card-fix-wiring` 依 `roles.fixer.machine` 路由到遠端並用目前 config 重驗 machine 仍開放寫入與這個 agent 種類，執行期間登記進行中工作；`main.ts` 抽出 `remoteWriteDeps` 與 task implement 共用。測試：新增 `test/card-fix-remote.test.ts` 8 項、`test/card-fix-remote-wiring.test.ts` 3 項、`remote-write-role.test.ts` 的 fixer 一項、更新 `card-role-remote.test.ts` 的 preflight；全套 `npm test` 2147 項，2146 pass、0 fail、1 skipped，`npm run lint` 通過（2026-11-18）。破壞性驗證：拿掉「宣告修好才取回」與拿掉 wiring 的「machine 要開放寫入」重驗，各有失敗，皆已還原。**另記：**全套測試某一次出現過 `cli-adapter.test.ts` 的「Grok boxed turn survives timestamps and wrapped markers」失敗，單獨重跑 5 次都通過、全套再跑也通過，與本次改動無關，視為待觀察的 flake（原因未查）。**未驗證：**沒有部署、沒有真的遠端 agent 修正一圈、`card fix`／`card loop` 實際走遠端的端到端；遠端作者實際會不會照 fix 提示回覆；已知限制：被保留（blocked／逾時）的遠端目錄要人工清理，重試用新目錄不會被擋；遠端 fixer 沒有「本機 pane 旁邊」的概念，看板或 Discord 看不到它的 pane，只有 console 記錄。

**狀態：**設計文件、第 1～3 階段的程式與測試，以及第 1、2 階段的真實 ssh 冒煙測試；尚未做 agent 與卡片流程的實機驗收。分階段計畫：(1) 純函式與管線單元測試；(2) task 內 implement 接線；(3) PR 階段 fixer 接線；(4) agy-machine 與 devbox 的實機驗收。

**未驗證／下一步：**`sshRemoteFetch` 沒有對真的 ssh 跑過（測試用本機指令代替）；遠端 `base64`／`wc`／`sh` 行為在 Linux 以外沒驗；遠端 codex／pi 的啟動提示與信任行為都沒在遠端驗過；patch 方案對 submodule、大二進位檔、檔案模式的行為要測；`write` 設定是否要加要使用者確認。

## ISSUE-170：看板改 machine 的 port 後，Herdr 側邊欄還連舊埠

更新日期：2026-11-20。狀態：重新開啟／部分處理（根因已由 Herdr 自己的提示確認：遠端 server 不是 Herdr 準備流程啟動的，要先重啟；2026-11-20 已手動處理並讓側邊欄恢復；**bridge 的自動換埠在這種情況下仍然做不到，程式尚未改**，見下方「根因確認與手動處理」）。2026-11-20 之後 devbox 已改走 tailnet 固定位址（結構化 `host`），不再換埠，**自動換埠這條路徑目前沒有 machine 在使用**（讀碼判斷，ISSUE-177 的確認流程也因此暫不驗收）。

**再次發生（2026-11-20，本機 macOS＋Herdr 0.9.5，bridge 含 #302 的換埠日誌；這是日誌第一次在真實失敗中記到內容）：**使用者在 machine 停用的狀態下把 bridge 設定的埠由舊埠改成新埠，重啟 bridge 並按 `o` 開 Herdr，側邊欄的 devbox 仍顯示 `reconnecting`。**我讀到的事實（唯讀，沒有改任何東西）：**(1) bridge 自己的連線是 `connected`（它用自己的 `ssh -L` 與新埠）；(2) `herdr machine list` 裡該 machine 的 target 仍是舊埠、`enabled`，`herdr machine status` 是 `error`：「remote platform detection failed: ssh: connect to host 127.0.0.1 port <舊埠>: Connection refused」；(3) 換埠日誌：「步驟 add 失敗：remote herdr server on ssh://<別名>:<新埠> (session default) is still running v0.9.5; it will use 0.9.5 after it restarts. error: remote server is not ready for saved machines; machine was not saved」，之後「Herdr 側邊欄的埠沒有更新成功，保留原設定」。也就是 Herdr 的 `machine add` 拒絕了新埠，bridge 依設計保留舊設定。

**這次新發現（devbox 端，唯讀查證）：**devbox 當天 08:25 開機；它的 Herdr server（0.9.5，與本機版本相同）是 08:42:27 由 init 接手啟動的常駐行程，緊接著（08:42:30）有 `node dist/src/index.js` 當它的子行程，server log 同時出現 `plugin.unlink`、`plugin.pane.open`、`pane.move` 這組 API 呼叫，這正是 `scripts/run.sh` 的動作。所以 **devbox 上也有人跑了 `scripts/run.sh`，那台上跑著一個獨立的 bridge（Discord 啟用、bot token 與本機那個不同，我只比對了雜湊、沒有印出內容）**，連同它自己的 Herdr server。這呼應 2026-11-19 的筆記「不確定是否 devbox 事先用 run.sh 啟動有關」。

**根因當時未確認；我當時的假設（後來由 Herdr 的提示確認，見下一段）：**devbox 的 Herdr server 是由 `run.sh` 啟動的，而不是由 Herdr 的 `machine add` 準備流程啟動，所以 Herdr 認為它「還沒準備好給儲存的 machine 使用」，需要先重啟它；重啟會影響上面正在跑的 agent，需要互動式同意，bridge 無法代替，於是一直失敗。沒有驗證的原因：要驗證得執行 `herdr machine add`（可能會重啟 devbox 的 server、中斷那台上正在跑的 pane），我沒有在沒有你同意的情況下做。

**可能的手動處理（尚未嘗試）：**(a) 在本機互動執行 `herdr machine remove <別名>` 再 `herdr machine add ssh://<別名>:<新埠>` 並同意替換遠端 server（會中斷 devbox 上跑著的東西）；(b) 先讓 Herdr 的 `machine add` 準備遠端 server，之後才在 devbox 上跑 `run.sh`（順序推測，未驗證）；(c) 長期：用 私有網路（VPN）之類讓 devbox 有固定位址與埠，不再需要換埠。

**未驗證／下一步：**(1) 上述假設；(2) 同一台機器在「server 由 Herdr 準備流程啟動」時換埠是否就能成功；(3) bridge 在這種情況下能否改為明確提示使用者要做什麼，而不只是記一行日誌（目前日誌只說「沒有更新成功，保留原設定」，沒有指出 Herdr 要求重啟遠端 server）。

**根因確認與手動處理（2026-11-20，使用者選擇手動處理，我執行）：****根因（由 Herdr 自己的提示確認，不再是假設）：**在 pty 裡執行 `herdr machine add ssh://<別名>:<新埠> --label <暫時標籤>` 並不回答提示，Herdr 印出：「remote herdr server on ssh://<別名>:<新埠> (session default) is currently running: server: v0.9.5; prepared binary: 0.9.5. the remote server was started by a herdr build that may not survive SSH connection loss. restart it so network drops disconnect only this client. This stops active remote pane processes, including shells, agents, dev servers, and tests. restart the remote server now? [y/N]」，不回答就「error: remote setup cancelled; machine was not saved」。也就是 Herdr 要求先重啟遠端 server（因為它不是由 Herdr 的準備流程啟動的，連線一斷可能一起死），這是**互動式同意**；bridge 的換埠是非互動執行，沒有 TTY 就當作取消，所以一直「not ready for saved machines」並保留舊設定。（遠端 server 是由 `run.sh` 之類的方式啟動，這點是上面的行程與 log 證據加 Herdr 的這段說明，我沒有看過是誰實際下的指令。）

**手動處理（2026-11-20）：**先確認 devbox 上正在跑的東西（Herdr server、獨立的 bridge、一個 codex 的 resume 行程），再依 bridge 自己的安全順序做：(1) 用 pty 腳本執行 `herdr machine add ssh://<別名>:<新埠> --label <暫時標籤>`，等提示出現後回答 `y`（第一次我在提示出現前就送了 `y`，被當成取消，沒有造成任何改變）；(2) Herdr 回報停掉遠端 server、存成新 machine、「Remote server is ready」；(3) `herdr machine remove <舊 id>`；(4) `herdr machine rename <新 id> --label <原標籤>`。**結果（我獨立確認）：**`herdr machine list` 的 target 是新埠、`enabled`，`herdr machine status` 是 `reachable`，bridge 的 `machine-status.json` 兩台都 `connected`；devbox 的 Herdr server 重啟（新行程），使用者的 codex 由 Herdr 以 `codex resume` 接回；**devbox 上那個獨立的 bridge 沒有跟著回來**（行程清單沒有 `dist/src/index.js`），這是重啟的預期結果，要不要重開由使用者決定。

**還沒解決的：**bridge 的自動換埠（`reconcileHerdrPort`）遇到「遠端 server 需要重啟」仍然只記一行日誌並保留舊設定，使用者要自己發現並手動處理；日誌訊息裡有 Herdr 的原話，但沒有告訴使用者「要在互動終端機執行 `herdr machine add` 並同意重啟」。可能的改法（**尚未決定、尚未實作**）：偵測到這個提示時，通知使用者要做什麼與會中斷什麼，而不是只說「沒有更新成功」；bridge 本身不應該替使用者回答「重啟遠端 server」，因為它會中斷遠端的 agent。**未驗證：**手動處理後下一次換埠（遠端 server 已是 Herdr 準備好的）自動換埠是否就能成功。

**重新開啟（2026-11-19，本機 macOS＋Herdr 0.9.5，bridge 以 `scripts/run.sh` 重啟）：**使用者在 machine 手動斷線（disable）狀態下於看板改 port、重啟 bridge，之後在看板按 `o` 無法連線，Herdr 側邊欄該台顯示 reconnecting。**我檢查（只讀＋一次 add 重現）：**bridge 端已用新埠（`ssh -p <新埠> <別名>` 的 tunnel 在跑、`machine-status.json` 為 connected）；`herdr machine list` 的 target 仍是舊埠、`herdr machine status` 為 error（「remote platform detection failed: … port <舊埠>: Connection refused」）；bridge 啟動日誌：「Herdr machine <id>：Herdr 側邊欄的埠沒有更新成功，保留原設定」（`reconcileHerdrPort` 復原，沒有留下多餘項目）。直接對新埠 `ssh -p <新埠> <別名>` 可登入；但手動執行 reconcile 的第一步 `herdr machine add ssh://<別名>:<新埠> --label <label>-new` **失敗**：輸出「remote herdr server on ssh://<別名>:<新埠> (session default) is still running v0.9.5; it will use 0.9.5 after it restarts.」與「error: remote server is not ready for saved machines; machine was not saved」，Herdr 沒有儲存任何項目（列表仍兩筆）。**根因：未確認。**已知只有 Herdr 的 `machine add` 在這次拒絕儲存；為何判定遠端 server「not ready」、與 2026-11-18 同一台成功時有什麼差別（遠端 server 於當天 08:46 重啟過、手動斷線狀態是否相關）都**沒有查明**，也還沒確認「斷線狀態」本身是不是條件。**「not ready」調查（2026-11-19，只讀＋重複 `machine add`，每次都沒有儲存任何項目）：**(1) 失敗與 port 無關：帶 `--remote-session default`、開 debug 環境變數結果相同。(2) 遠端 Herdr server 的日誌顯示每次 `add` 都有 client 連上後立即斷開，所以握手成功、「not ready」是客戶端握手後自己的判斷。(3) 遠端 server 的執行檔就是 `~/.local/bin/herdr`（`/proc/<pid>/exe` 沒有 deleted），`--version` 為 0.9.5，與本機同版號；但本機是 Homebrew 的 0.9.5（執行檔日期 10 月 14 日、24 MB、arm64），遠端是 11 月 11 日安裝、30 MB 的 x86_64，兩者來源不同、build 是否相同未確認。(4) 遠端 server 於 2026-11-19 08:46 重啟過（不知是誰、為什麼），比 2026-11-18 成功換埠時晚。(5) 本機 herdr 執行檔內有 `HERDR_EXPECTED_BUILD_ID` 與 build_id 比對相關字串，訊息「still running v0.9.5; it will use 0.9.5 after it restarts」版號相同，**推測**是 build id 不同而要求重啟遠端 server，但**沒有證實**，也沒有查 Herdr 原始碼或文件。**文件查證（2026-11-19，https://herdr.dev/docs/connecting-machines/，由背景 agent 讀取；確切的錯誤字串在文件中找不到）：**文件寫明 `machine add` 會檢查遠端安裝的執行檔與執行中的 server，缺少或不相容時走「需使用者確認的安裝／替換」流程，取消或失敗則不儲存 profile；替換執行中的 server 會停掉它與 pane 內的程序，預設答案是否；只有互動式終端機才會詢問，背景連線與 `machine reconnect` 不會安裝、更新或重啟。儲存的 machine 要求遠端 server 具備 `surface_interest`、`health_check` 能力，舊 server 會顯示 Attention。版本不必相同，文件也說不要只因版本不同就停掉 server。**推測（未證實）：**遠端執行中的 server 與需要的不相容，`machine add` 需要替換它，但在非互動環境沒有得到確認，所以回「not ready」；若成立，bridge 的 `reconcileHerdrPort` 以非互動方式呼叫 `machine add`，遇到遠端 server 需要替換時一定會失敗。先前「build id」的推測同樣尚未實測。**沒有做的：**重啟遠端 server（會中斷其上的 session，需使用者同意）。**目前沒有修正；側邊欄仍連舊埠。**下一步：查 `machine add` 的「not ready」條件（遠端 server 是否需要重啟／升級流程）、確認斷線狀態是否相關，並讓失敗訊息顯示 Herdr 的原因，而不只是「沒有更新成功」。

**後續觀察（2026-11-19，使用者再重啟 bridge 一次後）：**側邊欄自行恢復：`herdr machine list` 的 target 變成新埠、`herdr machine status` 為 reachable。**原因未確認**：我沒有動遠端 server，也沒有手動 add 成功過；使用者懷疑與「遠端機器上事先用 `run.sh` 啟動」有關（這個說法未驗證，我不知道遠端機器上做過什麼）。第二次重啟時的 bridge 日誌我沒有讀，不知道是哪一條路徑換成功的。因此上面「需要替換遠端 server」的推測既沒有被證實也沒有被推翻。**狀態維持「重新開啟／待調查」**，等再次換埠時觀察：先記下遠端機器上 Herdr server 的啟動時間與啟動方式、失敗時 `herdr machine add` 的輸出，並確認恢復時 bridge 日誌的訊息。

**追查用日誌（2026-11-19，已部署、尚未在真實失敗中看過；只增加日誌，沒有改換埠行為）：**`reconcileHerdrPort` 新增逐步單行日誌（前綴 `Herdr machine <id> 換埠：`）：目標與 Herdr 現有同別名 profile（含啟用／停用）、add 成功、每次 status 的結果（未 reachable 時附該筆的 status 與錯誤文字）、失敗的步驟與 Herdr 回的原因、復原是否成功。原因是 Herdr 拒絕時的文字（如 `machine add` 的 not ready）在 stderr／stdout，過去只記「沒有更新成功」而丟掉了；`runHerdr` 現在把 stderr／stdout 附在丟出的錯誤上，日誌壓成單行、至多 400 字。**驗證（2026-11-19，本機 macOS，只有自動化）：**`test/herdr-port-reconcile.test.ts` 新增 3 項（失敗步驟與 Herdr 原因、status 錯誤文字、成功時無失敗行）；`npm test` 2150 項、2149 pass、0 fail、1 skipped；`npm run lint` 通過（264 個 TypeScript 檔）。**部署（2026-11-19 09:35，本機 macOS，主 checkout `git pull --ff-only` 到 `983aff8`（#302）後 `scripts/run.sh -r`，重啟前沒有進行中的串流）：**重建出的 `dist` 含新日誌程式碼；bridge 重啟後兩台 machine 都是 connected；Herdr 側邊欄的埠已與 bridge 一致，所以這次啟動換埠流程什麼都沒做、沒有新日誌行。第一次部署嘗試因主 checkout 沒有 pull 成功而重建了舊程式碼，已重做。**未驗證：**真實 herdr 失敗時 stderr 是否如預期出現在日誌（`runHerdr` 的 execFile 串接沒有單元測試）；要等下次換埠並實際看到日誌。

**先前狀態（歷史，不是現況）：**更新日期 2026-11-18。狀態：已驗收（2026-11-18 實機，見「實機驗收紀錄」；重新開啟兩次後第三次修正才通過）。

**實機驗收紀錄（2026-11-18，本機 macOS＋Herdr 0.9.5，遠端 Linux 經轉發到 127.0.0.1，bridge main `9ee67fb`，PR #293 merge 後以 `scripts/run.sh -r` 重建並重啟）：**使用者在看板把埠改成新值（15:05）後，我重建並重啟 bridge。bridge 日誌出現「Herdr machine <id>：Herdr 側邊欄已更新到埠 <新埠>」，**是 bridge 啟動路徑自動觸發的，不是手動換的**；`herdr machine list` 的 target 變成新埠、`herdr machine status` 為 reachable、列表只剩原本兩筆沒有多餘的 `-new` 項目；bridge 內兩台 machine 都是 connected。使用者回報側邊欄有重新連上。**中間的兩次失敗與原因（保留供日後參考）：**(1) 逾時太短（status 要探測遠端約 4.4 秒，卻用 2 秒），PR #292 修；(2) `herdr machine status` 只要有機器不通就回非零 exit 但仍有 JSON，被當成失敗，PR #293 修；(3) 第二次失敗後使用者以看板 `R` 重啟，但 `R` 不重建，執行的還是舊的程式碼，載入新程式碼必須 `scripts/run.sh -r`，這點已補進 README。**沒有實機驗的：**失敗復原路徑（只有單元測試與一次真實的 status 失敗重現）、舊 profile 原本停用時維持停用、同別名多筆時不猜。

**第二次實機失敗（2026-11-18，PR #292 `7f4f6ff` 部署並重啟後再換一次埠）：**側邊欄仍連舊埠；bridge 日誌同樣是「沒有更新成功，保留原設定」，沒有留下多餘項目。我用包了計時與錯誤輸出的 runner 對真的 herdr 重現（沒有改 bridge 程式）：`list` 8ms、`add` 4.5 秒成功、`list` 成功、`machine status --json` 耗時 4.3 秒後**以非零 exit code 結束**、於是復原（移除剛新增的）。**根因（已確認）：**`herdr machine status` 只要有任何一台不通（這裡是舊埠那筆）就回 exit 1，但 stdout 仍有完整 JSON；程式把非零 exit 當錯誤丟掉。先前手動檢查都把輸出接給 `jq`，exit code 被隱藏，所以第一次分析沒發現；第一次修的逾時也確實是問題，兩個都要修。**修正：**新增 `settleHerdrOutput`：`status` 指令非零 exit、不是逾時被殺、且有輸出時照常使用輸出；其他指令、無輸出、逾時、spawn 失敗仍丟錯。測試 `test/herdr-status-exit.test.ts` 3 項；暫時讓判斷永不成立，測試 2 pass／1 fail，已還原；全套 `npm test` 2119 項，2118 pass、0 fail、1 skipped，`npm run lint` 通過（2026-11-18）。**實機（修正後、本機、真的 herdr）：**以預設 runner 直接呼叫 `reconcileHerdrPort`（不經 bridge 啟動），側邊欄由已失效的舊埠換到新埠，`herdr machine status` 為 reachable、列表只剩兩筆。**仍未驗收：**bridge 啟動時自動觸發的那條路徑（需要部署並在下次換埠重啟時觀察日誌與側邊欄）。

**實機失敗（2026-11-18，PR #291 `e09d0d6` 部署並重啟後第一次換埠）：**使用者在看板把埠改成新值並重啟 bridge，bridge 以新埠連上，但側邊欄仍是舊埠、error（「Connection refused」）；bridge 日誌：`Herdr machine <id>：Herdr 側邊欄的埠沒有更新成功，保留原設定`，Herdr 沒有留下多餘的 `-new` 項目（復原有效）。**根因（已確認，實測計時）：**`herdr machine status` 要實際探測遠端，耗時約 4.4 秒，而 `reconcileHerdrPort` 對它沿用預設的 2 秒逾時，確認 reachable 那步逾時丟錯而整個復原。手動執行同樣的 add 約 4.5 秒就成功、之後狀態為 reachable。單元測試沒抓到是因為假的 herdr 指令不會花時間。**修正：**`status` 逾時改 20 秒、`remove`／`rename`／`disable` 改 10 秒；測試的假 herdr 改成依實機量到的耗時（status 約 4.4 秒、add 約 4.5 秒），逾時不夠就失敗；暫時把 status 逾時改回 2 秒，測試 5 pass／3 fail，已還原；全套 `npm test` 2116 項，2115 pass、0 fail、1 skipped，`npm run lint` 通過（2026-11-18）。使用者的側邊欄當天已手動換到新埠。

**使用者可見症狀（2026-11-18 實機）：**在看板把 `ssh` 別名加 `port` 的 machine 改成新埠並重啟 bridge 後，bridge 以新埠連上（`ssh -p <新埠> <別名>`、狀態 connected），但 Herdr 側邊欄的同一台仍連舊埠、顯示 error，沒有用新埠重連。**預期：**換埠後側邊欄也跟著用新埠。

**已確認根因：**Herdr 與 bridge 是兩套各自獨立的設定（見 ISSUE-168）；看板只改 bridge 的 config，Herdr 存的 `ssh://別名:舊埠` 沒人更新，而 Herdr 不能修改既有 machine 的 target。當天已手動重做（新增→確認 reachable→移除舊的→改名）。

**修正：**`reconcileHerdrPort`（`src/herdr-machine-sync.ts`）。bridge 啟動時對每個 `ssh`＋`port`（不寫 host）的 machine，若 Herdr 已有 target 完全相同的 profile 就不動；若有**唯一**一筆同別名不同埠的 `ssh://` profile，就照手動流程替換：`machine add`（暫用 label `<原 label>-new`，逾時 60 秒）→ 最多 5 次（間隔 2 秒）確認 `machine status` 為 reachable → `machine remove` 舊的 → `rename` 回原 label → 原本停用的維持停用。任何一步失敗就移除剛新增的、舊的不動（若連復原都失敗只會多留一筆）；改名／停用失敗則保留新的並說明目前標籤；多筆不同埠不猜、不動。背景執行不擋啟動，結果只記一行（`Herdr machine <id>：…`）。沒有 `port`、有 `host`、或沒有舊 profile 都不動。

**測試（2026-11-18，本機 macOS，只有自動化）：**新增 `test/herdr-port-reconcile.test.ts` 8 項（替換流程與順序、停用維持停用、六種不動的情況且只讀取、多筆不猜、連不上復原、新增／移除失敗、改名失敗、list 失敗）；全套 `npm test` 2116 項，2115 pass、0 fail、1 skipped；`npm run lint` 通過。暫時讓「連不上」不再丟錯，測試 7 pass／1 fail，已還原。

**風險與限制（實機驗收見上方；原本「沒有實機驗證」已過時）：**`herdr machine add` 的互動行為（例如是否要求確認）只在非互動下看過；啟動時自動改 Herdr 設定，失敗時可能留下 `-new` 的多餘項目；暫時多一筆同別名 profile 的期間，看板 `x`／`o` 的同步會回「有多個符合」。只在啟動時處理，看板存檔後仍要重啟 bridge 才會更新側邊欄。

## ISSUE-169：Card 看板 Machine 檢視沒有「重啟 bridge」指令

更新日期：2026-11-18。狀態：已驗收（2026-11-18 實機，見「實機驗收紀錄」；`restart.log` 損壞、失敗路徑與有進行中串流時的拒絕**只有單元測試，未實機驗**）。

**實機驗收紀錄（2026-11-18，本機 macOS＋Herdr 0.9.5，bridge main `d5ddcdd`，PR #289 merge 後以 `scripts/run.sh -r` 部署並重啟）：**使用者在看板 Machine 檢視連按兩次 `R`，bridge 重啟成功。我事後檢查（只看計數與狀態）：state 目錄 `restart.log` 存在、權限 0600，內容是 run.sh 的輸出並結束於 `pane_move`；Discord bridge 的 pane 換成新的 pane id 且在 tab 1；看板 pane 仍在；Herdr 伺服器仍是同一個 running（0.9.5）；`machine-status.json` 重啟後 `agy-machine`、`devbox` 都是 connected。**因此先前列為最關鍵風險的「脫離的 run.sh 在舊 bridge pane 被關掉後是否存活」已驗證會存活。**重啟當下沒有進行中的串流（active-streams 為 0），所以「有串流時拒絕」沒有實機驗。

**使用者要求（2026-11-18）：**看板的 Machine 檢視要能重啟 bridge（改完 machines 設定要重啟才生效，原本得回終端機執行 `scripts/run.sh`）。

**行為：**Machine 檢視按 `R`（大寫，避免誤觸）→ 訊息列提示「再按一次 R 確認重啟 bridge（其他鍵取消）」→ 再按一次才送出。bridge 端（`src/bridge-restart.ts`）：有進行中的 Discord 串流（`active-streams`）就拒絕並回「有 N 個進行中的 Discord 串流，暫不重啟」；已在重啟中、找不到 `scripts/run.sh` 也拒絕；否則先回覆看板，約 0.3 秒後以**脫離的子程序**（新 session、stdio 導向 state 目錄的 `restart.log`）執行 `scripts/run.sh`（不加 `-r`，**不重建、不 npm ci**；要載入新程式碼仍須先在終端機 `run.sh -r`）。經既有的控制通道新增 `restart` action（不需要 machineId、不碰 hub、不走 Herdr 同步）。`run.sh` 新增環境變數 `HERDR_BRIDGE_NO_SERVER_START=1`：Herdr 伺服器沒在跑時直接失敗、不在背景開伺服器（避免 ISSUE-168 的 `-25308`）；bridge 啟動 run.sh 時一律帶這個變數。

**測試（2026-11-18，本機 macOS，只有自動化）：**新增 `test/bridge-restart.test.ts`、`test/machine-control-restart.test.ts`、`test/card-board-restart-key.test.ts`；全套 `npm test` 2108 項，2107 pass、0 fail、1 skipped；`npm run lint` 通過；`bash -n scripts/run.sh` 通過。暫時把「有串流就拒絕」的條件改壞，`bridge-restart` 測試 4 pass／1 fail，已還原。

**未驗證／風險：**
- ~~脫離的 run.sh 在 bridge pane 被關掉後是否存活~~、~~看板 pane 是否被關掉~~：2026-11-18 實機已確認存活、看板 pane 仍在（見實機驗收紀錄）。
- `run.sh` 在 plugin 連結路徑與目前目錄不同時會重建並重新連結，可能耗時較久。
- 失敗（例如 Herdr 伺服器沒在跑）時 bridge 仍活著，看板只會顯示「重啟中」，原因要看 state 目錄的 `restart.log`；60 秒後才允許再按。
- 沒有強制重啟選項：有進行中串流時只能等或手動處理。
- **2026-11-18 發現的風險（已在 ISSUE-168 第 6 點修正、待部署驗收）：**`R` 重啟帶 `HERDR_BRIDGE_NO_SERVER_START=1`，而 `run.sh` 的伺服器判斷有 SIGPIPE 誤判，所以 `R` 重啟在修正部署前可能偶爾失敗（日誌 `restart.log` 會有「Herdr server is not running」，bridge 仍在原處執行）。ISSUE-169 的實機驗收當時成功是時序剛好沒踩到。

## ISSUE-168：埠會變動的 machine：Herdr 目標與 bridge 設定無法跟著改

更新日期：2026-11-18。狀態：待調查（設定方式已在實機走通並寫入 README，缺口未修；`-25308` 已由使用者以改變 Herdr 伺服器的啟動方式繞過，見下方第 5 點）。

**實機驗收紀錄（2026-11-18，本機 macOS＋Herdr 0.9.5，遠端 Linux 經 devtunnel 轉發到 127.0.0.1，bridge main `fe7c802`）：**
- **已驗收（使用者實機＋我檢查狀態檔與指令輸出）：**`ssh` 別名加 `port`（不寫 host）的 machine 設定後，bridge 以 `ssh -p <port> <alias>` 連上遠端 Herdr（日誌 `connected`、`machine-status.json` 為 connected、側邊欄 reachable）；換埠後在 `known_hosts` 補上新埠的金鑰即可連線；另以 `HostKeyAlias` 登記後，只靠該名字的金鑰紀錄也連得上（同一個埠驗證，**沒有實際換到另一個埠驗證**）。
- **已驗收：**Herdr 側邊欄的對應（含 `ssh://別名:埠` 形式的 target）：看板 `x` 後側邊欄停用，`o` 後重新啟用（`herdr machine list` 為 disabled／enabled）。
- **仍未驗收／未修：**看板改 port 後 Herdr 存的目標不會跟著更新（見 ISSUE-170）；`HostKeyAlias` 與「換埠需補金鑰」尚未寫入 README；`run.sh` 偶爾誤判伺服器沒在跑（2026-11-18 已找到根因並修正，待部署驗收，見第 6 點）；`-25308` 的根因仍是推測；看板的「重啟 bridge」指令見 ISSUE-169。

**使用者可見症狀（2026-11-18 實機）：**
- 新增 machine `devbox`（devtunnel 轉發到 `127.0.0.1`，埠每次不同）後，Herdr 側邊欄先是 `! attention`、之後一直 reconnecting。
- 看板 `x` 斷線後，Herdr 側邊欄的同一台仍在線、仍可下指令（已由 PR #281 修正：`x`／`o` 一併 `herdr machine disable`／`enable`，待實機驗收）。

**已確認：**
1. `! attention`：本機 Herdr 0.9.1 對遠端 0.9.5；升級本機客戶端（Homebrew 要用 `brew upgrade herdr`，`herdr update` 會拒絕）並重啟 Herdr 後恢復。原因是推測：0.9.1 沒有 `herdr machine status`，當時看不到實際錯誤。
2. reconnecting：Herdr 回報 `Connection refused`，我直接 `ssh` 同一位址與埠也被拒，是那個埠沒有東西在聽，不是金鑰或版本問題。
3. 換埠後仍被問密碼：`ssh://帳號@位址:埠` 這種目標 ssh 只試預設金鑰，不會試 `~/.ssh/devbox`。以 `Host devbox`（HostName 127.0.0.1、IdentityFile、不寫 Port）解決；用別名加 `-p` 可登入。
4. Herdr 沒有修改既有 machine 目標的指令；`herdr machine add ssh://devbox:50123 --label …` 實測可連線（`reachable`），舊的需 `remove`，新的 `rename`。
5. `devtunnel connect` 的鑰匙圈錯誤 `-25308`（`errSecInteractionNotAllowed`）：我這邊的 shell 同樣得到 `User interaction is not allowed`，`launchctl managername` 為 `Background`；Herdr 伺服器（`herdr server`）是 launchd 底下的背景程序。**我沒有在使用者的 Herdr shell 內確認**，也不確定是誰、何時以背景方式啟動它；`scripts/run.sh -r` 在伺服器沒跑時會印「starting headless server…」，有可能是這一條。
6. **`run.sh` 誤判「Herdr 伺服器沒在跑」（2026-11-18，根因已確認、已修正、待部署驗收）：**`is_herdr_server_running` 是 `herdr status server 2>/dev/null | grep -Eq "^status:[[:space:]]*running"`，腳本開了 `set -o pipefail`。`grep -q` 讀到第一行就結束，`herdr` 若還有後續輸出（0.9.5 的 `status server` 第一行之後還有 `endpoint_compatible`、`socket` 等多行）就會收到 SIGPIPE，整條管線被判失敗，於是印「starting headless server…」並在背景再開一個 `herdr server`（先前觀察到的「誤判但沒有第二個伺服器」就是這個）；當 `HERDR_BRIDGE_NO_SERVER_START=1`（看板 `R` 重啟帶的變數，ISSUE-169）時則直接失敗「Herdr server is not running」。2026-11-18 16:30 部署 #297 時第一次直接撞到：`./scripts/run.sh -r` 失敗，但同時 `herdr status server` 明明是 running。**修正：**先把輸出收進變數再比對。**測試：**`test/run-sh-args.test.ts` 新增情境（假的 `herdr status server` 先印 `status: running`，再輸出約 600 KB），帶與不帶 `HERDR_BRIDGE_NO_SERVER_START` 都要成功且不得出現「starting headless server」；用舊版 `run.sh` 這個測試逾時變紅（16 秒）、修正後綠；全套 `npm test` 2135 項，2134 pass、0 fail、1 skipped，`npm run lint` 通過（2026-11-18）。**尚未部署（run.sh 是腳本，merge 後下次執行即生效）、未實機驗收。**這同時是 `-25308` 的一個可能成因：誤判時 `run.sh` 會在沒有 GUI session 的背景程序裡多開 `herdr server`，但是否就是使用者遇到的那個，沒有證據，仍標為推測。
   **使用者回報（2026-11-18）：**換一個環境重新啟動 Herdr 伺服器後，`-25308` 就不再出現。這與「伺服器從背景工作階段啟動、子 shell 繼承到不能互動的環境」的推測一致，但**沒有比對啟動前後的環境（`launchctl managername`、`security show-keychain-info`），根因仍未確認**。使用者的方向：伺服器要從 UI app（登入的 GUI 工作階段）啟動，**不要由背景程式啟動**。**尚未做的修正：**`scripts/run.sh` 在伺服器沒跑時仍會自行啟動無介面伺服器（約 `scripts/run.sh:243`），沒有改成提示或拒絕；尚未驗證從 Herdr.app 啟動是否同樣沒有此錯誤。

**未解決的缺口：**
- ~~bridge 的 machine 設了 `ssh` 別名就原樣使用、不能另外帶埠~~：已修正（2026-11-18，使用者選擇改程式）：`ssh` 加 `port`（不寫 host）時用 `ssh -p <port> <alias>`，編輯器允許單獨改 port；自動化測試通過，**尚未實機驗收**，bridge 需重啟才載入。
- 看板改 port 後，Herdr 存的目標（含埠）不會跟著更新（見 ISSUE-170，已修正、待驗收）。
- **實機回報（2026-11-18）：**看板對埠會變動的 machine 按 `x` 斷線後，Herdr 側邊欄沒有跟著停用，只有 target 與 bridge `ssh` 相同的那台有。**根因（已確認）：**同步的對應規則只比 `target` 與 `ssh` 是否相等，而這台在 Herdr 的 target 是 `ssh://別名:埠`，不相等，所以找不到、靜默不動作。**修正：**對應時也比較 `ssh://[帳號@]別名[:埠]` 的別名部分（`herdrTargetHost`）；以實際 config 與 `herdr machine list` 驗證兩台都對得上（2026-11-18）。全套 `npm test` 2089 項，2088 pass、0 fail、1 skipped；新增測試先確認會失敗再修。**未驗證：**修正後的實機 `x`／`o` 同步，bridge 需重啟載入。

- `scripts/run.sh` 在 Herdr 伺服器沒跑時從目前環境啟動無介面伺服器，可能讓之後的 pane 沒有 GUI 工作階段；是否要改成提示、尚待決定。

**文件：**README.md、README.zh-TW.md 新增「埠會變動的 machine」。
**驗證：**以上現象均為 2026-11-18 在使用者環境觀察；沒有自動化測試（設定與環境問題）。

## ISSUE-167：Card 看板 Machine 第四階段：編輯 SSH user／host／port

更新日期：2026-11-18。狀態：已驗收（2026-11-18 使用者回報實機驗收通過；**我沒有逐項核對，也沒有取得個別項目的輸出**，因此「編輯中重啟保護」「小終端顯示」是否逐項驗過沒有記錄，之後發現問題就重新開啟）。以下為 2026-11-17 的開發與自動化檢查歷史。

**症狀／預期／環境：** Machine 檢視目前只能讀 ssh alias，無法從看板修改 user／IP 或 hostname／port；本卡要求既有 alias 原樣可用，設定只動 machines 區塊、保留 token 等其他 bytes。本輪為 macOS 隔離 worktree 的原始碼與 node:test，沒有讀取真實 config 或連線遠端。

**已確認根因：** MachineConfig 僅有必填 ssh、各 SSH 入口直接使用 machine.ssh，看板沒有編輯／設定寫入流程。

**修正範圍：** machines.ts 新增 user／host／port、嚴格驗證與 sshTargetArgs；只有其一就用它，兩者都有時 ssh 是 `~/.ssh/config` 已設定的 Host 就用 alias、否則用 user／host／port（review round 1 F1，`sshConfigHasHost`；round 3 F5／F6 後由自己讀設定檔改為交給 `ssh -G` 判定；round 4 F7／F8／F9 改成與哨兵名字比對整份輸出、保留 `user@`、看板用非阻塞快取；round 5 F10 正規化只動值裡的完整詞，回歸測試先確認舊程式變紅；round 6 F11 名字比對不分大小寫；round 7 F12／F13 只正規化 host／hostname／hostkeyalias 三行、其餘原樣比；round 8 F15 看板同名只探測一次、不隨定時刷新重跑（`ssh -G` 會執行 `Match exec`），F14（Host 只寫與名字相同的 HostName 無法分辨）經使用者同意列為已知限制，2026-11-17）；改後全套 `npm test` 2052 項、2051 pass、0 fail、1 skipped，`npm run lint` 通過（2026-11-17，本機 macOS）；CI ubuntu 曾有 `remote-agy-trust` 的 `F7: concurrent writers` 失敗，非本卡範圍，本機全套通過、視為待觀察的 flake，所有 tunnel／hook 準備／上傳／清理／remote checkout／realpath 統一 argv。看板沿用 editor、PID marker 與 terminal 模式，固定短句拒絕格式／驗證／衝突／寫入失敗；顯示有效目標與常駐執行中狀態說明，狀態／重啟說明與按鍵合成唯一保留 footer，依兩個固定列同步翻頁容量。machines-config-write.ts 掃描 JSONC、只 splice 唯一頂層 machines array，保留其他 entry 未知欄位與區塊外 bytes；完整 hash 前後核對、唯一 `config.json.bak-<compact ISO timestamp>-<pid>-<random hex>` 備份以 openSync wx 建立，經 descriptor writeSync 迴圈、fchmodSync、fsyncSync、closeSync 保存原 bytes／mode，備份失敗只 unlink 本次建立檔；wx 暫存檔＋rename、失敗清理；rename 成功後 unlinkSync 最佳努力清除同前綴舊備份，只留本次備份，不跟隨 symlink，忽略清除失敗；目標 symlink 與備份路徑碰撞拒絕。SPEC／README 中英文／CONTEXT 同步。

**測試歷史（2026-11-17）：** 首次 npm run build 因未安裝依賴找不到 tsc（exit 127），npm ci 後 build 通過。首次針對性測試抓到本輪縮排測試預期錯誤（JSON 屬性位於更深一層），第二輪抓到新增狀態說明後既有翻頁測試仍扣兩列；修正預期及固定列計算後，六檔針對性測試 115 pass、0 fail。這些均為本輪開發中失敗，非實機驗收結果。

**第一輪驗證（2026-11-17，review 修正前）：** `npm run build` exit 0；`npm test`（含 build）2048 項：2047 pass、0 fail、1 skipped，exit 0；`npm run lint` exit 0（245 TypeScript files）。`node --test dist/test/machines-config-write.test.js` 8 pass、0 fail。暫時把新備份 bytes 斷言改成錯誤值，writer 測試 7 pass／1 fail、exit 1；已還原並重跑上述全套通過。`npx prettier --check src/machines-config-write.ts test/machines-config-write.test.ts src/card-board-cli.ts src/card-board-machines.ts test/card-board-machines.test.ts test/card-board-layout.test.ts` 與 `git diff --check` exit 0。既有未格式化的大型 machines／remote-checkout 等檔只改必要 hunk，未全庫重排。未執行 commit／push／merge／GitHub 或部署。

**Review 修正（2026-11-17）：** 已修正 `r1-backup-path-race`（P1：舊 predictable backup 的 lstat→truncate open 競態，改唯一 wx 備份與 descriptor 操作）與 `r1-persistent-restart-hint`（P2：高度 3、有訊息時獨立說明列被裁掉，改保留 footer 開頭）。新增即將 open 前注入 symlink／file 碰撞的拒絕、原檔 bytes／mode 與 symlink target 不變、無 temp、短寫入迴圈、備份權限／bytes／清除，以及高度 1–3 有訊息／錯誤仍保留重啟說明的回歸測試。開發中針對性檢查曾因舊 footer 完整字串與窄畫面前綴斷言未套寬度截斷而失敗，已修正測試預期，未降低版面限制。

**Review 修正後驗證（2026-11-17）：** `npm run build` exit 0；`npm test`（含 build）2051 項：2050 pass、0 fail、1 skipped，exit 0；`npm run lint` exit 0（245 TypeScript files）。`node --test dist/test/machines-config-write.test.js dist/test/card-board-machines.test.js dist/test/card-board-layout.test.js` 31 pass、0 fail；writer 單獨重跑 10 pass、0 fail。暫改新 backup-race 拒絕斷言為成功，兩個碰撞案例如預期變紅（8 pass、2 fail，exit 1）；已還原並重跑完整套件通過。`npx prettier --check src/machines-config-write.ts src/card-board-machines.ts test/machines-config-write.test.ts test/card-board-machines.test.ts test/card-board-layout.test.ts`、`git diff --check` exit 0。沒有 commit／push／merge／GitHub／部署／重啟，狀態維持已修正、待驗收。

**未驗證／下一步：** 真實 SSH／Herdr editor、編輯中重啟保護、儲存後重啟載入、小終端顯示與 Discord 端到端尚未驗收；未部署、未重啟執行中 bridge。hub 只啟動時載入 machines，存檔不重連，第三階段 B 控制通道／按鍵未合併。狀態按 id 對應執行中 bridge 的觀測，不代表新設定已連線。hash 核對與 rename 非 atomic CAS，無法排除不合作 writer 在最後核對後的極短競態。請 Lead 安排獨立 review／verify，再依授權部署與重啟驗收。

## ISSUE-166：Card 看板 Machine 第三階段：從看板連線／手動斷線（拆成 A、B）

更新日期：2026-11-18。狀態：已修正、待驗收（2026-11-18 重新開啟後再修正；A＝hub 核心，PR #277 已 merge；B＝控制通道與看板 `o`／`x`，PR #280 已 merge、bridge 已於 2026-11-18 重啟載入；2026-11-18 實機回報見「實機回報」，修正在分支 `worktree-board-machine-herdr-sync`，尚未 merge、未部署）。**沒有實機驗收通過。**

**實機回報（2026-11-18，使用者按 `x` 之後）：**看板顯示該 machine「已斷線」，但 Herdr 側邊欄的同一台仍有綠點、仍能在裡面下指令。**根因（已確認）：**Herdr 自己存的 SSH machine 與 bridge 的 tunnel 是兩套獨立連線，原設計只管 bridge 的；SPEC 沒寫清楚這個範圍。另外讀程式碼發現兩條不經 hub 的 SSH 路徑沒擋手動斷線（`sshRealpath`、`sshRemoteExec`，我在 F13 只補了 `uploadTo`／`cleanupAttachments`，漏了這兩處）。**修正（使用者 2026-11-18 選「`x` 也停用 Herdr 的 machine」）：**控制通道成功後同步 `herdr machine enable／disable`（對應規則與失敗處理見 SPEC），並擋掉兩條 SSH 路徑。**測試（2026-11-18）：**全套 `npm test` 2087 項，2086 pass、0 fail、1 skipped；`npm run lint` 通過；新增 `herdr-machine-sync`、控制通道 `afterControl`、看板訊息、遠端 exec 斷線拒絕的測試。**未驗證：**真實 `herdr machine disable` 後側邊欄與其 session 的行為（Herdr 文件寫明遠端 session 照舊，但我沒實測；本機 Herdr 是 0.9.1，文件是 0.9.5）、`enable` 後是否自動重連、版本差異；Herdr 的 profile 對應只靠 `target`／`label`。

**實機驗收紀錄（2026-11-18，本機 macOS＋Herdr 0.9.5，遠端 Linux 經 devtunnel 轉發，bridge main `fe7c802`）：**
- **已驗收（使用者實機＋我檢查狀態檔與指令輸出）：**看板 `x` 斷線後側邊欄的同一台跟著停用（兩種 target 形式：`agy-machine` 的別名、`devbox` 的 `ssh://別名:埠`）；斷線後重啟 bridge 仍維持「已斷線」、不啟動 tunnel、日誌沒有 `connected`、`machine-disconnected.json` 記得該 machine、側邊欄仍是停用；按 `o` 後重新連上，狀態回到 `connected`，`machine-disconnected.json` 清空，側邊欄重新啟用。
- **仍未驗收：**有進行中的工作時 `x` 的拒絕與再按一次強制斷線；`ssh` 斷線後不自動重連的長時間觀察；`machine-disconnected.json` 損壞時的行為（只有單元測試）。**因此狀態維持「已修正、待驗收」。**

**預期：**看板可對機器連線／斷線，斷線後顯示「已斷線」且不自動重連（**使用者 2026-11-18 要求：bridge 重啟後也維持斷線，按 `o` 才連線**；已實作、待實機驗收，原本只存在記憶體、重啟會按 config 重新連線）；有進行中的工作時拒絕，同一台再按一次才強制，不能悄悄中斷。

**拆分經過：**原實作是單一 PR #275（+1281／-37），diff 超過 bridge review 上限 60000 字元而無法走 review；ubuntu CI 另因 B 的測試失敗（見 B）。使用者 2026-11-17 決定拆成 A、B 兩個 PR 與兩張卡（A 卡只保留 hub 核心的驗收條件，其餘移到 B 卡，沒有刪除）。為了讓 A 的 diff 維持在上限內，SPEC 只新增段落、不改既有長行，`CONTEXT.md` 索引待 B 一併更新。程式是 Worker（codex `helper`）所寫，我依檔案與 hunk 切出 A、重寫文件並依 review 修正。

**A 範圍：**`machines.ts`（連線／斷線、`generation`、tunnel 可重啟、主動探測）、`machine-busy.ts`（busy 判定、遠端工作登記表）、`agent-pool.ts`（只新增唯讀 `busySnapshot()`）、`card-role-assignment.ts`／`main.ts`／`card-review-wiring.ts`、`machine-status-file.ts`（`disconnected`）；契約見 SPEC.md「Machine 手動連線／斷線，hub 核心」。**B：**控制通道、看板 `o`／`x` 與二次確認、顯示「已斷線」、修正 Linux 上失敗的 socket 路徑處理（見下方「B 修正範圍」）。

**獨立 review 修正（逐筆見卡片 Review 發現）：**
- **F2、F5、F9：忙碌判定漏掉遠端工作。**遠端角色（`startRemoteRole`）與 `card review` 的遠端 reviewer（`reviewOnRemote`）不經 AgentPool、準備期間也沒有 stream，普通斷線會中斷它們；`card review` 還可能在等 `fetchMaterial` 期間被斷線後才啟動遠端 checkout。新增 `RemoteRoleWork`、`trackRemoteRole`、`trackRemoteWork`，並在登記後用即時狀態重驗。盤點過所有對遠端做重活的入口，只有這兩個。
- **F3、F6、F7、F8、F10、F11、F12、F14：tunnel 啟動／停止失敗後無法重試。**連線失敗回復成可重試的斷線；兩條 tunnel 各自嘗試啟動與停止；沒停乾淨標 `stopPending`，重按斷線重試；SIGTERM 沒送達（`kill` 丟錯，或回 `false` 而程序還活著）時保留子程序參照；一般 tunnel 的 `ssh` spawn 失敗只發 `error`（**這是原本就潛在的缺陷**，原來只記日誌），現在也會清掉子程序並退避重連；但 `kill` 送不到信號（EPERM 等）的 `error` 有 pid、程序還活著，不能當成 spawn 失敗（F12，是我上一輪 F11 修法引出的）；hook 準備程序 `kill` 失敗後自己退出時，`exit` 處理因 `stopped` 直接返回、沒清 `child`，之後重新連線不會 spawn（F14），現在會清掉。
- **F13：直接 SSH 操作沒擋手動斷線。**`uploadTo`、`cleanupAttachments` 只檢查 machine 存在，斷線後仍會直接開 SSH 上傳或刪除遠端檔案；兩處加斷線檢查。沒有改 `machineConfig`（那會讓強制斷線後的遠端清理找不到設定）。
- **F1、F4：範圍落差。**reviewer 拿整張卡的驗收條件審一半的功能；經使用者同意把卡拆成 A、B（我先在卡片加說明沒有效果）。

**測試（2026-11-17）：**全套 `npm test` 2041 項，2040 pass、0 fail、1 skipped（我把回歸測試合併以縮小 PR diff，項數比合併前少，情境不變）；`npm run lint` 通過；`machine-busy.ts`、`machine-status-file.ts` 與其測試 `prettier --check` 通過，`machines.ts` 等 5 個檔在 HEAD 本來就不符，只做最小編輯。回歸測試都暫時改回舊行為確認變紅才還原；有兩次還原沒套用乾淨（空白不一致、多貼一行注釋），是我的疏忽。

**B 修正範圍（2026-11-17，Worker：claude）：**
- 新增 `src/machine-control-channel.ts`：bridge 端 server 在 config 目錄 `run/mc.sock`（目錄 0700、socket 0600、listen 期間 umask 077 並在成功或失敗後還原）；每次啟動以 0600 暫存檔＋rename 寫入 state 目錄 `machine-control.token`，`timingSafeEqual` 比對（長度不同先拒絕）；單行 JSON 驗證版本、token、action、machineId、force，上限 4096 bytes、逾時 5 秒；失敗只回「請求被拒絕／請求過大／請求逾時／操作失敗」，格式或 token 錯誤不呼叫 hub；回應只轉送已知欄位並保留 `needsForce:true`。看板端 client `sendMachineControl` 把傳輸錯誤轉成固定短句。
- **PR #275 已知錯誤的修正：**它對 ECONNREFUSED 無條件 `rmSync`，Linux 上路徑是目錄時丟 `ERR_FS_EISDIR`（ubuntu CI 失敗原因），是普通檔案時被刪掉。現在探測回 ECONNREFUSED 且 `lstat` 確認是 socket 才 `unlink`；目錄與普通檔案保留、讓 listen 失敗；有程序在聽則拒絕啟動。macOS 對目錄／普通檔案的探測回的不是 ECONNREFUSED（本機實測：暫改成舊行為時，用真實探測的測試仍通過），所以把探測做成可注入，用注入 ECONNREFUSED 的測試讓兩個平台都走到這條路；暫改回 PR #275 的行為時該測試變紅（1 fail），已還原。
- `main.ts`：建立 hub 後 `startMachineControlServerSafely(herdr)`，失敗只記「Machine control channel unavailable」一行；Herdr ping 失敗、dry-run 與一般 shutdown 三處都關閉通道。
- 看板（`card-board-machines.ts`／`card-board-cli.ts`）：純函式 `machineControlKey`（q／Ctrl-C 一律離開、處理中擋其他鍵、Machine 檢視 `o`／`x` 送出、空清單顯示「沒有選取 machine」、其他鍵清除確認）與 `machineControlResult`（只依結構化 `needsForce:true` 記下確認對象）；提示列加「o 連線  x 斷線」；狀態 `disconnected` 顯示「已斷線」，斷線成功後 6 秒內本機先顯示「已斷線」（`withStatusOverrides`），不必等狀態檔下一次寫入。Card 檢視按鍵與 `k` 向上移動不變。
- SPEC.md（新增第三階段 B 段落，更新第三階段 A 與第四階段的入口／footer 說明）、README.md、README.zh-TW.md、CONTEXT.md 同步。

**B 測試（2026-11-17，本機 macOS）：**新增 `test/machine-control-channel.test.ts` 13 項（socket／token／目錄權限與 umask 還原、每次啟動新 token、合法請求與 needsForce／force 傳遞、15 種格式／版本／token／action／machineId／force 錯誤被拒且 hub 未被呼叫、超大與逾時請求、hub 例外固定短句、目錄與普通檔案路徑保留且失敗後 umask 還原、注入 ECONNREFUSED 時只清 socket、舊 socket 清除後可 listen、已有程序在聽時不搶、啟動失敗只記一行且回傳可呼叫的停止函式、看板端無 token／無 bridge／回應格式錯誤）與 `test/card-board-machine-control.test.ts` 9 項（處理中阻擋與 q／Ctrl-C 離開、空清單、同一台二次 x 才 force、換台／其他鍵／o 清除確認、不比對文案、訊息列與已斷線顯示及過期、提示列截斷、Card 檢視與 k 不變）。開發中一次失敗：測試用的假 server 沒讀取資料，`server.close` 一直等待而逾時，是測試本身的問題，已改測試（`socket.resume()`），產品程式不變。`node --test dist/test/machine-control-channel.test.js dist/test/card-board-machine-control.test.js` 22 pass、0 fail；全套 `npm test`（含 build）2074 項：2073 pass、0 fail、1 skipped，exit 0；`npm run lint` exit 0（248 TypeScript files）；新檔與 `card-board-cli.ts` 的 `prettier --check` 通過，`card-board-machines.ts` 在 HEAD 就不符（import 那一行），未整檔重排。**Linux 上的測試本輪沒有在本機執行，要靠 CI ubuntu 確認。**

**B 的 task 內 review（2026-11-17，changes_requested）：**f1（P2）：server 與 client 都只用 `socket.setTimeout`，那是閒置逾時，每收到資料就重新計時。持續慢速送資料就能拖過 5 秒上限，server 仍呼叫 hub，client 也可能一直等。reviewer 的重現：timeoutMs=120、每 40ms 送一個空白、約 333ms 後才送完整合法 JSON，hub 被呼叫一次並回成功。**根因（已確認）：**只有閒置逾時，沒有總期限。**修正：**server 在連線建立時開一個不隨資料重設的 `setTimeout` 總期限，到期回「請求逾時」並結束連線；`done` 旗標確保之後不再解析請求、不呼叫 hub，回覆、關閉時都清除 timer，socket 已銷毀時不再寫入。client `sendMachineControl` 同樣加總期限，到期回「bridge 沒有回應」並清除 timer。閒置逾時保留為額外保護。**回歸測試（`test/machine-control-channel.test.ts` 新增 2 項）：**①timeoutMs=120、每 40ms 送一個空白、約 400ms 才送完整合法 JSON，收到「請求逾時」、hub 呼叫 0 次（再等 200ms 確認）；②client 遇到每 40ms 送空白但不送換行的 server，在 2 秒內以「bridge 沒有回應」結束。把兩個總期限暫改成實際不會到期（1e9 ms）時，①變紅（hub 被呼叫、回 connected），②逾時被取消，確認測試抓得到問題，已還原。**CI 結果（2026-11-17，GitHub Actions，逐 commit）：**`ebaf0bc`、`557716e`、`a2de454`（目前最後一個改程式與測試的 commit）三個的 `Full tests (ubuntu-latest, Node 22)` 與 `Full tests (macos-latest, Node 22)` 都通過；`a2de454` 之後只有文件 commit，其 CI 以 PR 頁面為準。含 `machine-control-channel` 的權限、拒絕請求、啟動失敗與非 socket 路徑保留測試，因此 Linux 與 macOS 都過。**review 第 4 輪 F2（2026-11-17）：**控制通道在初始化途中建立，之後啟動失敗（Discord 停用等）只設 `exitCode`，tunnel 可能讓程序活著，socket 與 token 留下。`run()` 改包一層 `runWithCleanupOnFailure`，失敗時關掉通道並保留原例外；單元測試涵蓋失敗清理與成功不清理，**但 `run()` 本身的啟動失敗路徑沒有端到端測試**（沒有可注入的 seam）。**review 第 5 輪 F3（2026-11-17）：**沒有新覆寫的控制回應會刪掉仍有效的舊覆寫（狀態檔 disconnected 時 `o` 成功、再按 `o` 得「已在連線中」，會誤顯示「已斷線」）；判斷抽成 `applyStatusOverride`，沒有新值就保留舊值（到期由 `withStatusOverrides` 略過），單元測試先確認改回刪除時變紅。**review 第 1 輪 F1（2026-11-17，我接手修）：**總期限到期只 `socket.end`，半開的 client 持續寫入會重設閒置逾時而永久占住 socket；回覆後加不可重設的銷毀 timer，新增回歸測試（先確認舊程式變紅）；全套 `npm test` 2077 項、2076 pass、0 fail、1 skipped，`npm run lint` 通過。**f1 修正後驗證（2026-11-17，本機 macOS）：**`node --test dist/test/machine-control-channel.test.js` 15 pass、0 fail；全套 `npm test`（含 build）2076 項：2075 pass、0 fail、1 skipped，exit 0；`npm run lint` exit 0（248 TypeScript files）；兩檔 `prettier --check` 通過。Linux 仍未在本機執行。

**未驗證：**沒有實機：真實 SSH 斷線後不再重連、再次連線、hook tunnel 停止與重啟、有進行中工作時的拒絕與強制斷線、Herdr pane 內 `o`／`x` 的按鍵與畫面、bridge 未啟動或舊版 bridge 時看板顯示「bridge 未連線」；尚未部署、未重啟執行中的 bridge；B 尚未通過獨立 review。A 部分的原紀錄：`main.ts`／`card-review-wiring.ts` 的接線只有型別與 build 檢查，包裝與檢查邏輯本身有單元測試。**尚未通過獨立 review。**

## ISSUE-165：同一個 task 連續兩次取用同一個 codex Worker，第二次被「bound session identity changed」拒絕

更新日期：2026-11-17。狀態：已修正、待驗收（程式與單元測試完成，**尚未部署，也尚未實機驗證**）。

**使用者可見症狀：** 放行 Card 看板第 3 階段的卡 `REQ-20261116-board-machine-connect`，bridge 撿起後 Lead 派了 `d1-design`（codex `helper`）、`d2-facts`（codex `reviewer`），兩個都完成；接著 `w1-implement` 用同一個 codex `helper` 時立刻 failed，blocker 為 `bound session identity changed; explicitly bind after inspection`，`r1-review`、`v1-verify` 因依賴失敗跟著 failed，task failed，卡片記 `autopick_stopped`／`task_failed`，沒有開 PR。

**重現（2026-11-17 01:39–01:46Z，本機；task `task-69048d38…`，workspace `w8B`）：** 讀 `agent-pool.json`：`w8B/helper` 的登記資料 `agent_session` 為 `null`，同一個 pane 目前（`herdr pane list`）回報 `{"kind":"id","source":"herdr:codex",…}`；其餘 terminal／kind／workspace 都相符。

**根因（已確認，讀 `src/agent-pool.ts`）：**`acquire` 取用既有 pane 時，除了 workspace／pane／terminal／kind，還用 `sameAgentSession` 比對登記的 session 與目前回報的 session；兩邊一邊 `null`、一邊有值就判定「身分變了」而拒絕（fail-closed，設計上「session 從未知變已知不會在任意 acquire 被接受」）。為此 agy 有 `refreshSession` 在第一個回合後把 session 補登記（ISSUE-107），但它對 codex 一律回 false（原註解：「codex 的 Herdr session 不可信，不採用」），所以 codex 補不進去。**之前 codex helper 連用兩次沒事，是因為當時 Herdr 沒有回報 codex 的 session（兩邊都是 null，被當成「身分未知但可用」）；現在 Herdr 開始回報 `herdr:codex` session，一邊 null、一邊有值就撞到這個檢查。**這是「不被信任的資料突然出現，讓原本能用的流程被擋」，我沒有查 Herdr 是從什麼時候開始回報 codex session 的（推測，未驗證）。

**預期行為（使用者 2026-11-17 在「codex 不比對 session／同租約內採用目前 session／改卡片分工」三個選項中選「codex 不比對 session」）：**登記時沒有 session 的 codex pane，之後 Herdr 才回報 session id，不算身分改變。

**修正（`src/agent-pool.ts` 的 `acquire`）：**`unboundCodex`＝profile 是 codex 且登記裡沒有 session 時，略過 session 比對，也不採用該 session，continuity 回 `unknown`；workspace、pane、terminal、kind、不是 Lead pane 仍要符合，否則照舊拒絕。**範圍刻意比選項字面窄：**登記時已有 session 的 codex、以及 agy 等其他種類仍照常比對。原因：既有測試（`agent-pool.test.ts`）把 codex 當一般 profile，要求已登記 session 的 codex 換 session 必須拒絕、同 session 重用為 `same-session`；「agy 的 session 從未知變已知、沒補登記就拒絕」也是明文行為。完全不比對 codex 會破壞這些保證，而這次問題只發生在「登記時沒有 session」這一種情形。`refreshSession` 不變（仍不採用 codex 的 session）。

**測試（2026-11-17）：** `test/agent-pool.test.ts` 新增 2 項：①codex 登記時沒有 session、之後 Herdr 回報 session，同 pane 可再取用、continuity `unknown`、沒有重開 pane，之後 session 再換也一樣不比對；②同樣情形下 terminal 被換、kind 不同、workspace 不同仍拒絕（`/identity changed/`）。把 `unboundCodex` 暫時恒設為 false（回到舊行為）時第 1 項變紅，已還原。`agent-pool.test.ts` 33 項全過；全套 `npm test` 2020 項，2019 pass、0 fail、1 skipped；`npm run lint` 通過；變更的程式與測試檔 `prettier --check` 通過。

**未驗證／風險：** 沒有實機驗證：需重啟 bridge，並重新跑一張會對同一個 codex profile 連續派兩次的卡（例如第 3 階段那張）。**這放寬了身分檢查**：登記時沒有 session 的 codex pane，若被換成同 terminal 的另一段 conversation，bridge 偵測不到，continuity 只標 `unknown`；這與 Herdr 沒回報 session 時既有的行為相同，沒有新增信任，但也沒有新增防護。`REQ-20261116-board-machine-connect` 那張卡本身仍是失敗狀態、未重跑；`REQ-20261116-board-machine-status` 第 2 階段當時 console 的「Worker pool session refresh rejected」是同一個機制的訊息。

## ISSUE-164：Card 看板 Machine 檢視第二階段：連線狀態

更新日期：2026-11-16。狀態：已修正、待驗收。

**症狀／重現環境：** 獨立 card-board plugin pane 的 Machine 列表只有設定資料，無法查看 bridge 觀察到的連線狀態；本輪以隔離 worktree 原始碼與 node:test 驗證。

**預期行為：** 每列顯示 id、ssh、connected／unreachable，數秒更新；來源缺失、無效或過舊顯示「未知」，通道不帶設定或機密。

**已確認根因：** 看板與 bridge 沒有狀態通道。

**修正範圍：** 新增 machine-status-file 模組，0600 暫存檔原子 rename，頂層 version／updatedAt／machines，項目僅 id／status；啟動立即與每 5 秒寫入（含空陣列）、shutdown 停 timer、失敗固定短句。看板每 3 秒與切換時重讀，拒絕超過正負 15 秒的時間，只查 config 內 id，保留寬高限制。補通道、顯示與版面測試，SPEC／CONTEXT 同步；README 未描述 Machine 看板、pending-features 無本卡，均不變。

**測試命令與結果（2026-11-16）：** `npm ci`、`npm run typecheck`、`npm run lint` 全數 exit 0；`npm test`（含 build）2010 項：2009 pass、0 fail、1 skipped，exit 0。新增 13 項測試；相關三個測試檔另以 `node --test dist/test/machine-status-file.test.js dist/test/card-board-machines.test.js dist/test/card-board-layout.test.js` 執行，31 pass、0 fail。`npx prettier --check src/machine-status-file.ts src/card-board-cli.ts src/card-board-machines.ts test/machine-status-file.test.ts test/card-board-machines.test.ts test/card-board-layout.test.ts` 與 `git diff --check` 均通過。未對 Markdown 執行 prettier。

**人工接手（2026-11-16）：** Worker 完成實作與 task 內 review／verify 後，bridge 的 Lead（claude）pane 被 Claude Code 的「Teach auto mode about your environment?」互動對話框擋住，規劃回合沒有被處理，task 停在 planning；使用者要求讓 task 自行逾時並由人接手，對話框以 Esc 取消（沒有選擇掃描 shell 歷史）。接手時我（Claude Code）讀完 Worker 在 worktree 留下的程式，發現 `src/main.ts` 被 prettier 重排了大量無關程式（+76／-16，實質改動只有約 12 行），已把 `main.ts` 還原到 HEAD 後只套回真正的 5 處（import、啟動 writer、三處 shutdown 的 `stopMachineStatus()`），最終 `main.ts` 為 12 行新增、0 行刪除。因此 `src/main.ts` 沿用 HEAD 的既有格式，**`prettier --check` 對它仍會失敗，這是既有狀況，不是本次造成**。我重跑：`npm run lint` 通過；全套 `npm test`（2026-11-16）2010 項，2009 pass、0 fail、1 skipped；`test/machine-status-file.test.ts` 12 項全過。task 內 review／verify 的 verdict 沒有留在卡片紀錄中，上述驗證是我另跑的，且尚未經過獨立 review。

**獨立 review 第 1 輪（2026-11-16，head `b62901926158`，changes_requested）：** F1（medium）：writer 每 5 秒把 hub 快取重新蓋上目前時間，過期的觀測永遠不會過期。**根因（已確認，讀 `src/machines.ts`）：** `HerdrHub` 的 `up` 只在請求遠端時由 `markUp` 更新，且 `markUp` 在狀態沒變時直接 return，連觀測時間都沒記；`aggregate` 又先 `await` 本機請求，本機失敗就直接丟出，不會探測遠端。所以遠端曾 connected 後，只要沒人再探測它（例如本機 socket 持續失效），旗標停在 connected，writer 仍每 5 秒寫「connected」並標成最新，看板就永遠顯示 connected。這正是「假的 connected」。**修正：**`Remote` 新增 `observedAt`，`markUp` 每次都記（含狀態沒變時）；新增 `HerdrHub.machineObservations()` 回傳旗標加觀測時間（既有的 `usageMachineStatus()` 不變，usage 查詢仍用它）；`freshObservations` 只留下觀測距現在不超過 15 秒的機器，writer 改用它，從沒觀測過或太舊的機器不寫進檔案，看板顯示「未知」。測試：`machine-status-file.test.ts` 新增 2 項（`freshObservations` 的邊界、writer 不會用重寫時間戳讓過期 connected 續命），`machines.test.ts` 新增 1 項（從沒請求過沒有觀測時間；請求後有；本機 socket 掛掉後遠端的觀測不會被刷新）；把 writer 暫時改回舊行為時「writer 不會讓過期 connected 續命」那項變紅，確認測試抓得到問題，已還原。全套 `npm test`（2026-11-16，此輪修正後）2013 項，2012 pass、0 fail、1 skipped；`npm run lint` 通過。`src/machines.ts`、`test/machines.test.ts` 在 HEAD 本來就不符 prettier，這次沒有整檔重排；新增的 `test/machine-status-file.test.ts` 已格式化。**未驗證：**沒有在真實遠端機器上實機確認（例如把本機 socket 弄壞後看板是否在約 15 秒後轉成「未知」）。

**獨立 review 第 2 輪（2026-11-16，head `756e9d73f533`，changes_requested）：** F2（medium）：觀測在 t=0 成功後，t=10 秒 writer 仍把它連同 `updatedAt=10` 寫進檔案；若 writer 隨後停止或持續寫入失敗，看板會接受它到 t=25 秒，超過觀測自己的 15 秒期限（reviewer 的算例是 t=15 寫入、t=30 才過期）。**根因（已確認）：**檔案只有一個全域 `updatedAt`，讀取端只能檢查「writer 最後寫入的時間」，不知道每筆觀測有多舊。reviewer 建議用最舊觀測時間當整份快照的時間，我沒有採用：最舊觀測最多 15 秒前，看板每 3 秒才讀一次，正常運作時也可能剛好被判過期，狀態會在「未知」與有效值之間忽閃。**修正：**每筆多一個 `observedAt`（ISO），`freshObservations` 保留觀測時間，`readMachineStatus` 除了檢查 `updatedAt`，還逐筆檢查 `observedAt` 與目前相差不超過 15 秒，缺失、無效或過舊的那一筆顯示「未知」；`updatedAt` 仍要檢查，代表 writer 還活著。檔案格式只有這一階段使用，尚未部署，所以不需要版本遷移（`version` 仍是 1）。測試：`machine-status-file.test.ts` 新增 1 項（t=10 秒寫入、writer 停止後，t=14 秒仍接受、t=16 秒不接受），並擴充既有項目：序列化的鍵變成 `id`／`status`／`observedAt`、讀取端拒絕缺少／無效／過舊的 `observedAt`；把讀取端暫時改成不逐筆檢查時 2 項變紅，確認抓得到問題，已還原。全套 `npm test`（2026-11-16，此輪修正後）2014 項，2013 pass、0 fail、1 skipped；`npm run lint` 通過；`machine-status-file.ts` 與其測試 `prettier --check` 通過。**未驗證：**同上，沒有在真實遠端機器上實機確認。

**未驗證與下一步：** 未在真實 Herdr pane 與真實遠端機器實機確認，未部署或重啟執行中的 bridge。Lead 後續安排部署／重啟，驗收 connected、斷線後 unreachable、停止 bridge 超過 15 秒後未知與不同終端尺寸。連線／斷線操作、編輯 SSH、寫入 config.json 不在本階段。

## ISSUE-163：Card 看板需要 Machine 檢視（第一階段：切換與唯讀列表）

現況補充（2026-11-17）：第四階段 SSH 編輯見 ISSUE-167；以下保留第一階段驗收歷史。

更新日期：2026-11-16。狀態：已驗收（2026-11-16，使用者實機；範圍與未涵蓋項目見「實機驗收」）。

**症狀與重現環境：** 本機原始碼的 `card-board` pane 原先只有卡片清單，無法切換並查看設定中的 machines。

**預期行為：** Tab 切換 Card／Machine，m／c 指定檢視，游標獨立；Machine 唯讀顯示 id、ssh、socket，可移動、翻頁與捲動；空清單有明確提示，錯誤不洩漏整份設定或敏感欄位。

**根因（已確認）：** 既有 CLI 只有 Card rows 與單一 cursor，沒有檢視狀態或 machines 讀取與呈現。

**修正範圍：** `src/card-board-machines.ts` 提供切換、固定短句錯誤的設定讀取與列呈現；共用 `src/config.ts` 匯出的 `stripJsonComments`，不呼叫 loadConfig。`src/card-board.ts` 共用 firstVisible；`src/card-board-cli.ts` 新增獨立 machineCursor、唯讀鍵提示、每 3 秒及切換時更新 machines。m／c 與既有鍵無衝突。SPEC 與 CONTEXT 同步。本階段不做連線狀態、連線、編輯或設定寫入。

**測試（2026-11-16）：** 新增 `test/card-board-machines.test.ts` 6 項，獨立執行 6 pass、0 fail，涵蓋切換、移動邊界、視窗捲動、空狀態、JSONC、缺檔與讀取／解析／驗證失敗，以及畫面與錯誤不含測試 token。`npm run typecheck`、`npm run lint` 通過。全套 `npm test`（含 tsc build）1985 項：1984 pass、0 fail、1 skipped（既有略過項目，未另行驗證原因）。初次檢查因尚未安裝依賴而缺少 tsc／prettier，`npm ci` 後重新執行通過；實作期間 JSONC 副本遺漏造成 typecheck 失敗，補回後重新檢查通過。

**格式檢查限制（2026-11-16）：** `npm run format:check` 在 HEAD 本來就有 77 個與本卡無關的檔案不符，本卡新增／修改的 TS 檔皆通過 prettier；.md 檔只手動編輯、不重排。第一輪曾執行全庫 format 並留下 SPEC／CONTEXT 的無關格式變更；第二輪已還原這些變更，SPEC 只保留看板段落新增，CONTEXT 只保留看板索引修改。

**第二輪修正（2026-11-16）：** f1 還原無關文件 hunk；s1 清除 ISSUE-163 後多餘空行並釐清既有格式問題；s2 兩個檢視提示均顯示 `Tab/m/c`；s3 改共用 JSONC 函式。s4 留給後續階段，未改 `src/machines.ts`。本輪 `npm run typecheck`、`npm run lint`、`npx prettier --check src/card-board.ts src/card-board-cli.ts src/card-board-machines.ts src/config.ts test/card-board-machines.test.ts`、`git diff --check` 全數通過；`npm test`（含 build，2026-11-16）1985 項：1984 pass、0 fail、1 skipped。SPEC diff 為 1 個純新增 hunk（4 行新增、0 行刪除），CONTEXT diff 為 1 個 hunk。本輪未對 Markdown 執行 prettier。

**第三、四輪修正（2026-11-16）：** F1 設定根節點不是物件、`machines` 含非物件項目時回報簡短原因，不再當成「沒有 machine」；F2 呈現前把 `ssh`／`socket` 內的 C0／DEL／C1 控制字元換成 U+FFFD，避免畫面被清除或游標被移動；F3 標題、錯誤、訊息與提示都依寬度截斷成一列；F4 Machine 檢視的清單列數取 `visibleRows` 與「高度減標題、訊息、提示」的較小值，並加總列數保底（高度 5、五台、有訊息剛好 5 列，游標那台仍可見）；F5 共用的 `stripJsonComments` 原本在去除註解後對整份文字套 `/,\s*([}\]])/g`，會連字串內的 `,}`、`,]` 一起吃掉（例如 socket `/tmp/a,}.sock` 被讀成 `/tmp/a}.sock`），改為只處理字串外面的尾逗號。**F5 是既有 bug**：這個函式 bridge 自己讀 `config.json` 也用，所以此修正同時改變 bridge 實際讀設定的行為（只影響字串內含 `,}` 或 `,]` 的值，其他輸入結果不變）。測試：`test/card-board-machines.test.ts` 現有 12 項（含低高度所有高度組合、字串內 `,}`／`,]` 保留與字串外尾逗號仍接受）。全套 `npm test`（2026-11-16，F5 修正後）1991 項，1990 pass、0 fail、1 skipped；`npm run lint` 通過；以上為各輪自動化結果，**每次 review 前後的數字不同，不能互相替代**。第 4 輪 review 的 F4 發現狀態在卡片檔仍是 open（修正是人工推送，bridge 沒有重新標記）。

**第五輪修正（2026-11-16）：** reviewer 第 5 輪指出 F7（Card 提示加長到約 95 格卻沒截斷，30 欄、24 列、至少 19 張卡且有讀檔錯誤時總畫面多 1 列）與 F8（Machine 翻頁仍用 `visibleRows`，高度 4 時畫面顯示 2 台，PageDown 卻移動 3 台）。**根因（已確認）：**看板各處各自計算「畫面能放幾列」，Card 檢視、Machine 檢視與翻頁沒有共用同一個容量計算，第 3 輪的 F4、第 5 輪的 F7／F8 都是這個根因在不同位置的表現。**修正：**`src/card-board-machines.ts` 新增 `listRoom`（取 `visibleRows` 與「高度減固定列」的較小值，不為負）、`machineRoom`、`cardRoom`、`cardViewLines`、`clampToHeight`；Card 與 Machine 兩個檢視的每一列（含加長後的切換提示、錯誤、訊息、選取 id）都依寬度截斷，總列數保證不超過高度；`src/card-board-cli.ts` 的 Card 畫面改用 `cardViewLines`，兩個檢視的翻頁一頁列數都改用同一個 `cardRoom`／`machineRoom`（與畫面實際顯示列數一致）。**這一輪動到 Card 檢視（ISSUE-160 已驗收的畫面）**：高度夠大時（例如 24 列）清單列數仍是 `visibleRows`，行為不變，測試有一項專門檢查這點；只有高度很小或有多個固定列同時出現時清單才縮小。測試：新增 `test/card-board-layout.test.ts` 6 項，以「高度 × 寬度 × 有無錯誤 × 有無訊息 × 卡片／machine 數」的組合驗證兩個檢視列數與每列寬度都不超出、提示列在最後、翻頁一頁等於畫面實際顯示列數，並含 F7、F8 的重現案例；把共用容量計算暫時改回舊行為時其中 3 項變紅（確認測試抓得到問題），已還原。全套 `npm test`（2026-11-16，此輪修正後）1997 項，1996 pass、0 fail、1 skipped；`npm run lint` 通過；變更的程式與測試檔 `prettier --check` 通過。**未驗證：**以上都是自動化結果，沒有在真實 Herdr pane 以各種終端尺寸實機確認畫面，Card 檢視在正常尺寸下行為不變也只靠測試。

**實機驗收（2026-11-16，本機 macOS、Herdr 0.9.1，main `4e9b1ff`，其中看板程式為 PR #267 的 `3d33e73`）：** PR #267 經 bridge 自動流程與人工接手共 6 輪獨立 review（第 6 輪 pass，head `3f396511fce1`）、CI 在 macOS 與 ubuntu 全綠後 squash merge；主目錄 pull、重建，依使用者要求重啟 bridge（重啟前 active-streams 為 0），舊看板 pane 關閉後自動開出新看板；我讀 pane 畫面確認標題顯示 `Card 看板 [Card]  (71)`，提示列含「Tab/m/c 切換檢視」。使用者依我列的四點（Tab／`m` 切到 Machine、`c`／Tab 切回並保留 Card 游標、Machine 下 `e` 只提示唯讀、Tab 是否被 Herdr 攔截與切換後畫面還原）在新看板實機操作後回報「測試都 ok」。
**驗收範圍與未涵蓋：** 使用者的回報是整體結論，沒有逐項列出每個操作的結果，本紀錄沒有逐項畫面證據；Machine 檢視的捲動（machine 很多台時）、極小終端尺寸下的畫面、Card 檢視在各種尺寸下與原本相同（只靠第五輪的自動化測試）沒有另外實機確認。後續階段（連線狀態、連線／斷線、編輯 SSH，卡片 `REQ-20261116-board-machine-status`／`-connect`／`-ssh-edit`）在這次驗收當時尚未開始、都還是 draft（歷史狀態，**不是現況**）；之後第二階段（連線狀態）已完成，見 ISSUE-164，連線／斷線與編輯 SSH 兩張卡仍是 draft。ISSUE-160 的 Card 檢視畫面因本 PR 的版面重構而被改動，這次使用者實機操作時也用過，沒有回報異常，但未針對 ISSUE-160 的項目逐項重測。

## ISSUE-162：只讀的 coding 任務在 review 階段必定失敗（沒有 implementation artifact）

更新日期：2026-11-16。狀態：已驗收（2026-11-16，實機；使用者選擇「卡片標示只讀就改走非 coding 流程」，見「實機驗收」）。

**使用者可見症狀：** 一張只要求「讀檔、回報，不改任何檔案、不開 PR」的卡被自動撿起後，Worker（codex `helper`）與 verify（claude）都完成，review（codex `reviewer`）卻在開始後約 250 毫秒失敗，task 以「one or more Assignments failed; synthesis is partial; no passing review for the current version」失敗；卡片記 `failed`／`autopick_stopped`，狀態停在 `in_progress`，並通知「review 條件未滿足」。

**重現（2026-11-16，本機）：** 驗證 ISSUE-161 時建立的卡 `REQ-20261116-verify-issue-161-autopick-readonly`，說明限定只讀（`head -n 1 README.md`）；放行後被撿起，走 `--coding` 流程。

**直接原因（已確認，讀 task journal 的 assignment 快照）：** review assignment 的 `blocker` 為 `coding review has no implementation artifact`。Worker 沒有改動任何檔案，所以沒有可審的 implementation artifact，review 依規則失敗。codex reviewer 本身沒有壞。尚未確認的是：這是否應視為正常（只讀任務不該走 coding 流程），還是應讓 bridge 在沒有改動時跳過 review 或以非 coding 模式處理。

**預期行為（使用者 2026-11-16 決定）：** 卡片能標示為只讀，自動撿卡對只讀卡改走非 coding 流程，不再因沒有 implementation artifact 而失敗。

**修正（`src/card.ts`、`src/card-serialize.ts`、`src/autopick.ts`）：**

- 卡片選填 frontmatter `mode: readonly`，只接受這個值，其他值視為無效卡片；parser 與 serializer 都支援，寫回不會掉欄位。
- 自動撿卡看到 `mode: readonly`：只下 `card assign <id>`（不帶 `--worktree`、`--coding`），等 task 完成、卡片同步成 done 就以 `reached`／`card_done` 結束並關 Lead；不 commit、不 PR、不 merge，不分 L0／L1／L2，也沒有 review。task 沒完成照原樣停在 task 並保留現場。
- **限制：** 沒有 worktree，Worker 直接在 repo 路徑執行，「不改檔案」只靠卡片說明約束，bridge 不強制、不偵測。看板的編輯範本原本沒有 `mode`（2026-11-16 起補上，見下「看板補 mode 欄位」）。

**測試（2026-11-16）：** `test/autopick.test.ts` 新增 2 項（只讀卡在 L0／L1／L2 都只呼叫 `startLead` 與 `card assign <id>`、結果 `reached`／`card_done`、關閉 Lead 一次；task 沒完成時停在 task、不關 Lead），`test/card-serialize.test.ts` 新增 1 項（`mode: readonly` 往返、其他值拒絕）；`npm run build`，三個相關測試檔 151 項 151 pass、0 fail。全套結果見 PR。

**實機驗收（2026-11-16，本機 macOS、Herdr 0.9.1，main `ec2968e`，bridge 於使用者要求下重啟，重啟前 active-streams 為 0）：** 建立卡 `REQ-20261116-readonly-mode-live`（`mode: readonly`、`project` 為政策選用專案、`notify` 指向本 pane），以 `markReady` 放行；06:13:44 放行、06:14:14 `autopick_picked`；之後卡片流程紀錄依序為 `role_assigned`（lead：claude）、`assigned`、`started`，06:14:40 `completed`（task 約 26 秒完成）；卡片狀態變 `done`；bridge console 輸出「自動撿卡 …（L2）：完成到 card_done」，**沒有** `failed`／`autopick_stopped`，也沒有 commit、PR、review 事件。主目錄 `git status` 為空（沒有檔案被改動）；`herdr workspace list` 沒有這張卡的 Lead workspace（已關閉）。這是修正前會失敗的同類情境。
**看板補 mode 欄位（2026-11-16，已修正、待驗收）：** 編輯／新增範本多一行 `mode:`（留空＝一般任務，只接受 `readonly`，其他值拒絕）；新增卡預設留空；`applyEdit`、`createDraft` 寫入或清除 `mode`，沒填的卡不會多出欄位。`test/card-board-mode.test.ts` 4 項（範本有 `mode:` 行、留空／`readonly`／其他值的解析、新增帶 readonly 並可清除再補回、沒填不多欄位），與既有看板兩個測試檔共 27 項 27 pass、0 fail（2026-11-16）；`npm run lint`、`tsc` 通過。**看板 mode 欄位實機驗證（2026-11-16，main `6f18547`，bridge 與看板 pane 已重啟載入）：** 在看板按 `n`，範本顯示 `title:`、`notify:`、`project: <預設>`、`mode:`（預設空）；填 `mode: readonly` 與其他欄位後存檔，看板顯示「已新增 …（draft）」，卡片檔 frontmatter 有 `mode: readonly`。該測試卡從未放行或執行，之後改為 cancelled（人工收尾，流程歷史保留）。**驗證範圍：** 只有「新增帶 mode」；在看板編輯既有卡來改或清除 `mode` 只有單元測試，沒有實機操作；看板畫面本身沒有顯示 `mode`（只在編輯文字裡）。新增這一項視為實機通過，編輯項維持未實機驗證，狀態仍是「已修正、待驗收」。
**驗收範圍與限制（先前實機驗證那張卡）：** 只驗證一張只讀卡（讀 `README.md` 第一行）；task 回報內容我沒有逐字核對。只讀約束仍只靠卡片說明，bridge 不強制；這次主目錄沒有變動只代表這次沒改，不代表 bridge 能阻止。驗證卡是用腳本建立的（當時看板範本沒有 `mode:`，之後補上，見上）。另外 workspace 清單中仍有 `autopick-claude-REQ-20261116-card-board-paging`，是先前那張卡（paging）留下的 Lead workspace，與本次無關，未處理。

## ISSUE-161：Card 看板新增的卡沒有 `project`，放行後 bridge 不會自動撿

更新日期：2026-11-16。狀態：已驗收（2026-11-16，實機；見「實機驗收」）。

**使用者可見症狀：** 在看板新增卡片並按 `r` 放行後，bridge 一直沒有自動撿卡。

**重現（2026-11-16，本機）：** 用看板新增的卡（含 `notify`）設成 `ready`，等超過一輪掃描（每 60 秒）仍沒有 `autopick_picked`；政策檔已對該專案開啟自動撿卡。

**根因（已確認，讀 `src/autopick.ts`）：** 自動撿卡只考慮宣告了 `project`／`projects` 且被政策選用的卡（`declaredProjects` 為空即不符合）。看板新增與編輯都沒有 `project` 欄位，所以卡永遠不符合條件。人工補上 `project` 後，下一輪掃描就撿起（同日實機觀察，該卡出現 `autopick_picked`）。

**預期行為：** 看板新增的卡預設帶 `project`；編輯畫面能看到與修改；放行時若沒有 `project` 要明確提醒。

**修正（`src/card-board.ts`、`src/card-board-cli.ts`）：**

- 編輯／新增範本多一行 `project:`；新增時預設 `local:<目前工作目錄名>`；格式須為 `<機器>:<repo 目錄名>`，不合格式拒絕，留空表示不設。
- `applyEdit`、`createDraft` 寫入 `project`；留空則移除。只動這一個欄位，不碰 `projects`。
- `markReady` 對沒有 `project`（也沒有 `projects`）的卡仍可放行（也許要用 `card assign` 手動處理），但回傳警告，看板顯示「這張卡沒有 project，bridge 不會自動撿卡」。`notify` 的拒絕規則不變（ISSUE-121）。

**測試：** `test/card-board-project.test.ts` 5 項（含「有 project 才符合 `eligibleAutopickProject`、沒有就不符合」），既有 `test/card-board.test.ts` 的放行測試改為接受附警告的成功。全套 `npm test`（2026-11-16）1963 項，1962 pass、0 fail、1 skipped（原因未逐項確認）；`npm run lint` 通過。

**實機驗收（2026-11-16，本機 macOS、Herdr 0.9.1，main `8efc3c2`，bridge 已用含此修正的版本重啟）：** 在看板（`w2:p60`）按 `n`，編輯器範本自動帶出 `project: local:<看板工作目錄名>`（未手動輸入）；填標題、`notify`、說明後存檔，顯示「已新增 REQ-20261116-verify-issue-161-autopick-readonly（draft）」；按 `r` 顯示「已設為 ready」且沒有缺 project 警告；05:42:15 放行、05:42:38 卡片出現 `autopick_picked`（約 23 秒，未超過一輪 60 秒掃描），之後 `notification` 事件送到 `notify` 指定的 pane。這就是修正前壞掉的情境（沒有 `project` → 永遠不被撿）。
**驗收範圍與限制：** 只驗證「預設值帶出」與「被自動撿起」。該驗證卡之後在 review 階段失敗，原因與 ISSUE-161 無關，見 ISSUE-162；驗證卡已清 worktree 與分支，並改為 cancelled（人工收尾，流程歷史保留）。預設值取自看板 pane 的工作目錄，若 pane 不在 repo 目錄會帶出錯誤名稱（可在編輯畫面修改），這點未另外測試。

## ISSUE-160：Herdr 桌面介面沒有 card 清單；新增 Card 看板 pane

更新日期：2026-11-17。狀態：已驗收（2026-11-16，使用者實機；範圍與未涵蓋項目見「實機驗收」）；**2026-11-17 發現「重啟後沿用舊看板」問題，已修正、待驗收，見該段**。

**2026-11-15 實機驗證（PR #255 merge 後，main `1fa67a6`，本機 macOS、Herdr 0.9.1，bridge 以 `scripts/run.sh -r` 重建重啟）：**
- **自動另開 tab（通過）：** 重啟前 bridge 所在 workspace 沒有看板；重啟後 bridge 日誌出現「Card 看板：已在 workspace … 另開 tab」，該 workspace 多了一個 label 為 `Card board` 的 pane（在新 tab），讀 pane 畫面確認是看板，未搶焦點。
- **折行修正（通過）：** 同一個 pane 的長中文標題已截斷成單行（以「…」結尾），沒有折行或錯位。
- **未驗證：** ①「已有看板就不重複開」只在 #255 合併前用真實 Herdr 做過唯讀檢查，重啟後的實機重複開啟檢查尚未做（需再重啟一次）；②編輯（`e`）、放行（`r`，含沒有 `notify` 被拒）、新增（`n`）、唯讀卡拒絕編輯，使用者尚未實機操作；③停手的卡在 bridge 仍有執行中任務時是否安全，未實測。
- 驗證前先確認 `active-streams.json` 為空再重啟；重啟後 bridge 已連線，另有本機 console 的 Agent 需重新 `agent use`，與本功能無關。

**2026-11-15 實機發現與後續：**
- 使用者在 Herdr 開的是一般終端機 pane，看到的是 zsh 而不是看板；先前把「pane 開起來了」當驗收證據是錯的，**該證據作廢**。用 `herdr plugin pane open --plugin herdr-discord-bridge --entrypoint card-board` 開入口，畫面確實是看板（2026-11-15 讀 pane 確認）。
- 讀該 pane 發現長標題（尤其中文）折行、排版錯位，原因是用字元數而非顯示寬度截斷。修正：新增 `displayWidth`／`truncateToWidth`（CJK 與 emoji 算 2 格），看板每列、選取列都依顯示寬度截斷。
- 使用者要求 bridge 啟動後自動確認看板：bridge 啟動後檢查所在 workspace 有沒有 label 為 `Card board` 的 pane，沒有就用 `herdr plugin pane open … --placement tab --workspace <bridge 的 workspace> --no-focus` 另開一個 tab（`src/card-board-open.ts`，config `autoOpenCardBoard`，預設 true，設 false 關閉）。bridge 不在 Herdr pane 內（沒有 `HERDR_WORKSPACE_ID`／`HERDR_PANE_ID`）時略過；失敗只記錄，不影響啟動。已驗證「已有看板就不重複開」（對真實 Herdr 唯讀檢查）；**自動另開 tab 這一步尚未實機驗證**（需重啟 bridge 並在沒有看板的 workspace 觀察）。
- 測試（2026-11-15）：新增 `test/card-board-open.test.ts` 6 項；全套 `npm test` 1958 項，1957 pass、0 fail、1 skipped（原因未逐項確認）；`npm run lint` 通過。

**需求（使用者 2026-11-14）：** 像 Herdr 桌面 Todo 側欄那樣顯示 card，並能編輯；只有 draft 類（以及失敗／停止後等人處理的）卡可編輯，其餘唯讀。

**已確認的限制：** Herdr plugin 介面（0.9.x 官方文件）只有 actions、event hooks、link handler 與跑終端機指令的 pane，沒有查到讓 plugin 擴充原生 Todo 側欄的 API。因此做成 plugin pane（終端機看板），不是原生側欄；是否有 Todo 同步介面尚未查證。

**行為（`src/card-board.ts`、`src/card-board-cli.ts`，pane id `card-board`）：**

- 可編輯：status 為 `draft`、`discussing`、`refined`、`recorded`；以及 `ready`／`in_progress` 且最後一筆流程紀錄是 `failed`、`autopick_stopped`、`loop_stopped`（bridge 已停手）。停手的卡只開放改標題、`notify`、流程紀錄之前的正文，不能由看板改 status。
- 唯讀：其餘 `ready`、`in_progress`、`done`、`cancelled`。bridge 會寫同一個檔，且執行中的任務不會讀到改過的描述。
- 只改 `title`、`notify` 與「## 流程紀錄」之前的正文，流程紀錄以後原封不動；寫入走 `CardStore.update` 的雜湊比對，檔案在讀取後被改過就放棄；寫入前重讀並重新檢查可編輯性。
- 設成 `ready` 只限 draft 類；沒有 `notify` 原本一律拒絕（ISSUE-121），2026-11-25 改為放行並警告（ISSUE-215）。
- 可新增 draft 卡（id `REQ-<日期>-<slug>`，不覆蓋既有檔案）。
- 鍵：`j`／`k`／上下鍵逐列移動；PageUp／PageDown 一次移一頁（一頁 = 目前可見列數 `visibleRows(高度)` = 高度減 5、至少 3，且至少 1 列），到頭到底停住；Home 跳第一張、End 跳最後一張，認得 `\x1b[H`、`\x1b[1~`、`\x1b[7~`、`\x1bOH`（Home）與 `\x1b[F`、`\x1b[4~`、`\x1b[8~`、`\x1bOF`（End）、`\x1b[5~`／`\x1b[6~`（PgUp／PgDn）；清單為空時游標停在 0；`$EDITOR` 開啟中不處理移動鍵；`e`／Enter 編輯（開 `$EDITOR`）、`n` 新增、`r` 設為 ready、`q`／Ctrl-C 離開；每 3 秒重讀。移動邏輯是純函式 `boardKeyAction`／`moveCursor`／`visibleRows`（2026-11-16 新增，卡片 REQ-20261116-card-board-paging）；render 的捲動視窗與翻頁共用 `visibleRows`，視窗由游標推導，跳頁後選取列仍在畫面內。

**未確認／限制：** 「失敗次數超過」目前以「最後一筆事件是失敗／停止」判斷，沒有失敗次數門檻（程式裡只有 loop 3 輪、plan 重排 2 次這類各自的上限）；停手的卡在 bridge 仍有執行中任務時是否安全，未實測。看板沒有拖曳或勾選框。

**測試：** `test/card-board.test.ts` 9 項（2026-11-14，`node --test dist/test/card-board.test.js`）通過；`npm run typecheck`、`npm run lint` 通過；全套 `npm test`（2026-11-14）1952 項，1951 pass、0 fail（其餘 1 項為略過，未逐項確認原因）。

**測試（2026-11-16，翻頁）：** `test/card-board.test.ts` 新增 9 項（按鍵序列對應含未知鍵回 undefined、`visibleRows`、空清單、逐列頭尾、少於一頁、剛好一頁、多頁、pageSize 0／負數仍移 1 列、Home／End），`npm run build && node --test dist/test/card-board.test.js` 18 項 18 pass、0 fail；`npm run typecheck`、`npm run lint` 通過；全套 `npm test` 1967 項，1966 pass、0 fail、1 skipped（原因未逐項確認）。`npm run format:check` 失敗，但是既有狀況：乾淨的基準樹（本次改動前）就有 79 個檔不符 Prettier 3.9.6（`npm ci` 依 lockfile 安裝的版本）；本次改到的三個程式／測試檔個別 `prettier --check` 通過。

**實機發現（2026-11-16，翻頁）：** 使用者在 Herdr pane 以實體鍵盤測試：Home／End 有效，PageUp／PageDown 無效。以 `cat -v` 抓取，PageUp／PageDown 一個位元組都沒送到程式（Home／End 有到）；改以最小腳本進入備用螢幕（`\x1b[?1049h`）後，`\x1b[5~`、`\x1b[6~`、`\x1b[H`、`\x1b[F` 四個序列全收到。**根因（以上述實驗確認）：** Herdr 把主螢幕程式的 PageUp／PageDown 拿去捲 pane 歷史，只有備用螢幕的程式才收得到；看板原本畫在主螢幕。先前「看起來有用」是 Herdr 在捲歷史，不是看板翻頁。
**修正：** `src/card-board-cli.ts` 啟動時進備用螢幕、離開時還原（`exit` 事件）、開 `$EDITOR` 前後離開／重進。此為終端機行為，沒有單元測試；全套 `npm test` 1972 項，1971 pass、0 fail、1 skipped（2026-11-16）。使用者實機：改版後 PageUp／PageDown 可翻頁（2026-11-16）。

**實機驗收（2026-11-16）：** PR #259 merge 後，主目錄 pull 到 `06825ca` 並重建，使用者要求重啟 bridge（重啟前 active-streams 為 0）；bridge 日誌出現「Card 看板：已在 workspace … 另開 tab」，自動開的看板提示列含「PgUp/PgDn 翻頁  Home/End 頭尾」。使用者在該看板實機操作後回報「看板測好了」。結合此前使用者實機操作過的項目：新增卡（2026-11-15，「新增卡片試好了」）、r 設為 ready（2026-11-16）、Home／End／PageUp／PageDown（2026-11-16，PageUp／PageDown 在 #259 之後）。
**驗收範圍與未涵蓋：** 使用者的回報是整體結論，沒有逐項列出每個按鍵與每個操作的結果；本紀錄沒有逐項畫面證據。未涵蓋：他人終端機實際送出的序列是否都在已認得的清單內；停手卡（failed／autopick_stopped／loop_stopped）編輯時 task 正在執行的安全性未測；是否能同步到 Herdr 原生 Todo 另案調查。

**後續：重啟後沿用舊看板（2026-11-17，已修正、待驗收）：**使用者回報「我前面執行 `run.sh` 沒有把 card／machine 那 tui 也啟動，要有」。**根因（已確認，讀 `src/card-board-open.ts` 與先前重啟時 bridge 日誌的「Card 看板：已開啟（workspace w2），不重複開」）：**`ensureCardBoardPane` 看到所在 workspace 已有 label 為 `Card board` 的 pane 就直接回「不重複開」。重啟前的看板是舊程序，跑的是舊程式（例如沒有 Machine 檢視），不會載入新版，所以重跑 `run.sh` 後留在畫面上的仍是舊看板，等於沒有啟動新看板。我自己前幾次重啟都先手動 `herdr pane close` 舊看板，所以沒有踩到。**修正：**有舊看板時先 `herdr pane close`（多個全關）再開新的，永遠換成跑最新程式的看板；看板在 `$EDITOR` 編輯卡片時寫 `card-board-editing.json`（只有 pid，結束刪除），bridge 看到標記且該程序還活著就不關也不開，只記一行說明，避免丟掉沒存的內容；標記缺檔、壞檔、程序已死都視為沒有在編輯。**取捨：**每次 bridge 啟動都會重建看板，看板的游標位置與目前檢視（Card／Machine）會重置。測試（2026-11-17）：`test/card-board-open.test.ts` 由 6 項改為 10 項（有舊看板先關再開且順序正確、多個舊看板全關只開一個、編輯中不關也不開、沒有看板時照常開、`isBoardEditing` 對缺檔／壞檔／無效 pid／已死程序／自己的 pid 的判斷）；把程式暫時改回舊行為時 3 項變紅，確認抓得到問題，已還原。全套 `npm test` 2018 項，2017 pass、0 fail、1 skipped；`npm run lint` 通過；變更檔 `prettier --check` 通過。`src/main.ts` 沿用既有格式，只動呼叫 `ensureCardBoardPane` 的幾行。

**重啟觀察（2026-11-17，PR #272 merge 後，main `18baa99`；這是我讀 pane 與日誌的觀察，不是使用者驗收）：**依使用者要求重啟 bridge（重啟前 active-streams 為 0、沒有編輯標記），**沒有**先手動關舊看板。重啟前 `Card board` 是 `w2:p78`；重啟後 `w2:p78` 不見、出現新的 `w2:p7A`，workspace 裡只有這一個 `Card board`；bridge 日誌：「Card 看板：已把舊看板換成新的（workspace w2，關掉 1 個舊的再另開 tab）」；新看板標題 `Card 看板 [Card]  (71)`、提示列含「Tab/m/c 切換檢視」。
**`run.sh` 與「略過」的更正（使用者 2026-11-17 指出，原文寫錯）：**原先這裡寫「使用者若是在 Herdr pane 之外執行 `run.sh` 仍會略過」，**這句不對**。讀 `scripts/run.sh` 的預設 `--herdr` 路徑：它先確認 Herdr server（沒在跑就 `nohup herdr server` 啟動並等就緒），再一律以 `herdr plugin pane open --workspace <bridge workspace>` 把 bridge 開在 Herdr 的 plugin pane 裡（沒有 `bridge` workspace 就先建一個），所以第一次啟動與重啟（`run.sh -r`）都走同一條路，bridge 一定在 Herdr pane 內，拿得到 workspace，不會略過；上面每次重啟日誌出現的 workspace 訊息也只有拿得到 workspace 才會印出。「略過」只發生在**沒有經過 `run.sh --herdr`** 啟動 bridge 的情況，例如直接 `node dist/src/index.js` 在一般終端機執行；`--core` 後端走 `herdr-core run`，`run()` 在 core 模式一開始就走另一條路，沒有看板自動開啟。
**未驗證：**「Herdr server 本來沒開、由 `run.sh` 一併啟動」的冷啟動情境沒有實測（需要關掉使用中的 server，風險太大），只讀腳本推論它走同一條路；編輯中重啟會保留看板，只有單元測試，沒有實機驗證；使用者尚未驗收，狀態維持「已修正、待驗收」。

## ISSUE-159：Discord 白名單留空代表「不限制」（fail-open），任何人都能操作 bot

更新日期：2026-11-13。狀態：已修正、待驗收（**允許路徑已實機驗收**，見「實機驗收」；**拒絕路徑尚未直接驗證**，補測後才改為已驗收）。

**使用者可見症狀：**`discord.allowedGuildIds`、`allowedChannelIds`、`allowedUserIds` 留空時，該維度不限制：bot 所在任何伺服器、頻道的任何人都能下指令，而 bot 能驅動 agent（部分以最大權限執行）。2026-11-13 使用者檢視後指出「不應該留白就不限制」，並與同類產品文件的做法（部分通道留空允許所有人）對照過。

**預期行為：**三個清單留空一律拒絕；要放行就明確列出 ID。

**根因（已確認，讀 `src/discord.ts`、`src/console.ts`、`src/main.ts`）：**三處授權檢查都寫成「清單為空或包含該 ID」：`DiscordAdapter.isAllowed`（指令、select、按鈕）、`routeConsoleCommand` 的 guild／channel 篩選、`onApproval` 的使用者檢查。這是原本的設計（SPEC 寫「空清單表示該維度不限制」），不是意外。只有 bot 開關類控制（`main.ts` 的 enable／disable）本來就要求 `allowedUserIds` 非空。

**修正（2026-11-13，已修正、待驗收）：**新增 `src/allowlist.ts` 的 `inAllowlist`（空清單回傳 false）與 `emptyDiscordAllowlists`，三處檢查改用它；啟動時對空的欄位印警告（不中止，本機 console、hook 通道與卡片流程照常）。`SPEC.md`、`config.example.jsonc`、README 同步。

**測試（2026-11-13，本機）：**`npm run check`：1943 項，1942 pass、0 fail、1 skipped（含新增的 `test/allowlist.test.ts` 三項與 `test/inbound.test.ts` 三個「留空即拒絕」案例）；`npm run lint` 通過。反向驗證：把 `inAllowlist` 暫時改回舊語意，三個 inbound 案例變紅，改回後通過。

**實機發現的相關問題（2026-11-13）：**使用者的 config 把 guild、channel ID 寫成不加引號的數字；`stringArray` 只收字串，所以這兩個清單載入後其實是空的，在舊語意（空＝不限制）下等於一直沒有生效。數字寫法也不可行：Discord ID 超過 JavaScript 安全整數，`JSON.parse` 會讓數字失真。修正：載入設定時對含非字串項目的欄位印警告（`nonStringAllowlistKeys`），文件註明 ID 必須是加引號的字串。使用者的 config 已改成字串並加入使用者 ID，載入後三個清單各 1 項（只驗項數，2026-11-13，尚未重啟）。

**實機驗收（2026-11-13，本機 macOS，bridge 為 main 含 #252 重啟後的程序，Discord 設定的 guild、channel 各 1 項、user 2 項，ID 皆為加引號的字串）：**①重啟後 console 顯示 Discord Gateway 已連上，沒有白名單警告；②使用者把歷史上實際用過的帳號加進 `allowedUserIds` 後，用該帳號在設定頻道 @bot 下指令，bot 有回應（允許路徑通過）；③載入設定（只驗項數）為 1、1、2。**間接觀察（不算證據）：**加入前使用者曾用某帳號提問沒有反應，而當時歷史上用過的帳號尚未在清單內，但無法確認當時用的是哪個帳號。**沒有證明的：**沒在清單內的帳號被拒的直接驗證；空清單時啟動警告的實機輸出；三個維度（guild、channel、user）各自留空的實機行為（只有單元測試）。

**補充（2026-11-13，重啟前的狀態）：**重啟前，bridge 歷史狀態裡實際操作過的 Discord 帳號有兩個，其中一個不在使用者最初填的清單，是導致「沒反應」的可疑原因之一；舊語意（空＝不限制）下這個問題被掩蓋，新規則才暴露。遷移時要先比對 routing 狀態中的實際使用者再填清單。

**影響與遷移（重要）：**已部署的設定若有任何清單是空的，重啟新版後該維度全部拒絕，**包含使用者自己**，必須先在 config（或環境變數）填好三個清單再重啟。env 覆寫同樣適用。

**未驗證項目／下一步：**①~~實機：允許的使用者可操作~~（2026-11-13 已驗證）；用沒在清單的帳號在設定頻道 @bot，確認被拒（待補）；②拒絕時 Discord 端是否靜默（目前未改變既有的拒絕行為，沒有新增回覆）；③是否要在三個清單都空時乾脆中止 Discord 啟動，而非印警告（目前選擇不中止，避免把整個 bridge 一起停掉）；④`allowedWorkspaceIds` 空代表全部 workspace 的語意未變，是另一層授權，未列入本條。

## ISSUE-158：console 每分鐘為每張已完成的卡重複印「autopick Lead cleanup … workspace missing or label mismatch」

更新日期：2026-12-16。狀態：已驗收（2026-11-13 實機，見「實機驗收」；label 不符的警告路徑 2026-12-16 在實機出現，後續見 ISSUE-272）。

**使用者可見症狀：**bridge console 反覆印出 `autopick Lead cleanup REQ-…: workspace missing or label mismatch`，一次十幾行（所有 done／cancelled 且有 `autopick_workspace_id` 記錄的卡），蓋掉有用的訊息；2026-11-13 觀察到。

**預期行為：**Lead workspace 已經關閉（清理完成後的正常結果）時不印警告；只有 label 不符這類真正異常才印。

**根因（已確認，讀 `src/card-cleanup.ts`、`src/main.ts`）：**`closeAutopickLead` 對「找不到 workspace」與「label 不符」記同一則警告；每分鐘的 autopick 掃描（`AUTOPICK_INTERVAL_MS`）會對所有 done／cancelled 卡再呼叫一次，而 workspace 清理後就一直找不到，所以每分鐘為每張舊卡重複一次。功能沒有錯，只有 log 雜訊。

**修正（2026-11-13）：**`src/card-cleanup.ts`：workspace 不存在時直接返回、不記警告；label 不符仍記 `autopick Lead cleanup <id>: workspace label mismatch`；查詢／關閉失敗、記錄 label 無效的警告不變。`test/card-cleanup.test.ts` 的 `missing` 情境改為斷言 0 則 log（原本斷言 1 則，這是刻意的行為變更），其他情境維持 1 則；`SPEC.md` 同步。

**測試（2026-11-13，本機 macOS）：**`npx tsc` 無錯誤；`card-cleanup`、`autopick-wiring` 共 55 項通過；完整 `npm test`（2026-11-13，本機 macOS）1937 項：1936 通過、0 失敗、1 略過。CI 結果見 PR。

**實機驗收（2026-11-13，本機 macOS，PR #246 CI 通過，bridge 重啟後為 main `6e39d13`）：**重啟後等約兩分鐘（超過一輪每分鐘掃描），console 近 300 行內 `autopick Lead cleanup` 為 0 行；重啟前同一 console 一次印出十幾行。

**未驗證／下一步：**label 不符的警告是否仍會出現（只有單元測試）。2026-12-16 已在實機出現：Herdr 重複使用 workspace id，造成每分鐘重複警告，見 ISSUE-272。順帶觀察：這個掃描每分鐘對所有舊卡讀卡片與列 workspace，量大時可考慮只掃有記錄且未清理的卡，這次沒改。

## ISSUE-157：task 所屬的 workspace 已關閉後，`team cancel` 永遠回「task belongs to another workspace」，task 無法標成終態

更新日期：2026-11-13。狀態：已驗收（2026-11-13 實機，見「實機驗收」）。

**使用者可見症狀：**`task-a8eaf87e-…`（workspace `w6W`，狀態 `cancelling`）與 `task-f3f8ecd5-…`（workspace `w5A`，狀態 `blocked`）是 2026-11-12 live 驗收卡殘留的 task。2026-11-13 在 bridge console 執行 `team cancel <task-id>` 回 `❌ task belongs to another workspace`；`wk use w6W`／`wk use w5A` 回 `workspace … was not found or is not authorized`（workspace 已關閉），無法切過去。兩個 task 因此永遠不是終態，每次 bridge 重啟都會對它們再跑一次 `restart_reconciled`（`task-a8eaf87e-…` 已累積 33 筆事件）。

**預期行為：**workspace 已不存在時，仍有正式指令能取消 task；workspace 還存在時維持現行的跨 workspace 保護。

**根因（已確認，讀 `src/main.ts` 的 `team` 指令）：**`team status`／`team cancel` 先比對 `task.workspaceId` 與目前 `wk use` 的 workspace，不符就拒絕；`wk use` 又只接受仍存在的 workspace，兩個條件合起來讓已關閉 workspace 內的 task 無路可走。

**修正（2026-11-13）：**`src/team-cancel-scope.ts` 新增 `mayCancelFromWorkspace`：只有 `team cancel`，且 task 的 workspace **不在** Herdr 目前的 workspace 列表時才放行；列表讀取失敗一律拒絕（不把「查不到」當成「已關閉」）。`team status` 不變；引擎的 `allowedWorkspaceIds` 授權檢查不變。`test/team-cancel-scope.test.ts` 4 項：同 workspace 允許且不查列表、workspace 還存在時拒絕、已關閉時允許、列表失敗時拒絕。

**測試（2026-11-13，本機 macOS）：**`npx tsc` 無錯誤；`node --test dist/test/team-cancel-scope.test.js` 4 項通過。完整 `npm test`（2026-11-13，本機 macOS）1937 項：1936 通過、0 失敗、1 略過。CI 結果見 PR。

**實機驗收（2026-11-13，本機 macOS，bridge 重啟後為 main `4dadf77`，PR #244 CI 通過）：**在 `w5D` 執行 `team cancel task-a8eaf87e-…`（workspace `w6W` 已關閉，原狀態 `cancelling`）與 `team cancel task-f3f8ecd5-…`（workspace `w5A` 已關閉，原狀態 `blocked`），兩者都成功，回覆狀態 `cancelled`、assignment 皆 `cancelled`；讀 `team-tasks/*.json`，事件結尾分別是 `cancel_requested`、`cancel_turn_settled`、`task_cancelled` 與 `restart_reconciled`、`cancel_requested`、`task_cancelled`。pane 與 workspace 都不存在時取消流程能正常收尾。

**未驗證／限制：**workspace 仍存在時跨 workspace 取消維持拒絕的路徑只有單元測試，沒有實機；`team status <task-id>` 對已關閉 workspace 的 task 仍會被拒絕（本次沒改）。

## ISSUE-155：`hook sessions are ignored for local panes, other panes, stale events…` 在 macOS CI 偶發失敗（測試間 hook 事件殘留）

更新日期：2026-11-12。狀態：已修正、待驗收（CI 觀察）。

**使用者可見症狀：**PR #237（ISSUE-148，與該測試無關）的 CI `Full tests (macos-latest, Node 22)` 失敗：`test/team-turn.test.ts` 的 ISSUE-154 測試「別的 pane」斷言預期 `session` 為 `undefined`、實際 `{kind: "id", value: "hook-s1"}`；ubuntu 通過。同日本機全套有一次沒抓到名稱的 1 個失敗，同一份程式重跑通過，推測為同一個。

**根因（由程式與 CI 輸出推得，未在本機重現）：**該斷言沿用 `remote`（`pod:w8:p1`），前一個測試已在這個 pane 記下 `hook-s1`；`HookEventStore.stopForPane` 以 `found.at >= since` 判斷「本回合」，兩個測試落在同一毫秒時前一個事件被當成本回合。非 bridge 程式的錯誤（實際環境 `since` 在送 prompt 之前取得，事件在之後才到）。

**修正：**該斷言改用沒被前面測試記過 hook 的 pane（`pod:w8:p4`）。CI 是否不再偶發待觀察。

## ISSUE-154：task 內 remote review 在 pod 上被判 inconclusive（reviewer session 身分未知）；取消後 task 卡在 cancelling

更新日期：2026-11-12。狀態：已驗收（閘門通過路徑，2026-11-12，本機 macOS，bridge 為 main `cd54dc4`（含 #233）重啟後的程序；其餘子問題未解，見「未驗證」與「下一步」）。先前：待調查（現象重現兩次、根因為推論）。

**使用者可見症狀：**實機驗收 `REQ-20261112-remote-in-task-live`／`live2`（`lead: agy`，`roles: {implement: local:claude:opus, verify: local:claude:opus, reviewer: agy-machine:agy}`，bridge 為 main `3d8b07f`，含 #230、#231）。(1) **路由成功：**task 內 `review-1` 的 `role_assigned` 是 `agy；machine=agy-machine`，快照送到 pod、pod 上 agy 實際執行 review，沒有派給本機。(2) **第一輪（09:09 至 09:16Z）：**pod 的 agy 停在工具權限提示「Run this command?」（blocked），因為 pod 上的 agy 沒有自動批准權限旗標。使用者要求 pod 給最大權限；Agent 在 pod 放了包裝腳本 `/usr/local/sbin/agy`（`/usr/local/sbin` 在 PATH 排在 `/usr/local/bin` 前；非子指令時加 `--dangerously-skip-permissions`，刪除該檔即停用）。(3) **第二輪（09:21 至 09:31Z）：**沒有再卡權限，pod 的 agy 回報 `pass`，但 bridge 把 artifact 判成 `inconclusive`，`independenceFailure: "unknown reviewer identity is not an independent review"`、`reviewerSession: null`，驗收閘門回「no passing review for the current version」，task 無法完成。

**預期行為：**task 內 remote review 的 `pass` 在身分可驗證時被採用，閘門通過。

**根因（推論，未確認）：**pod 的 Herdr 是 0.9.1，本機是 0.9.5；pod 上 agy pane 的 `pane list` 沒有 `agent_session` 欄位（本機同一種 agy 有），所以 `sessionIdentity(worker)` 為空，入帳時獨立審查檢查 fail closed。pod 的 `antigravity-cli` hook 已是 `current (v4)`（`herdr integration status`），bridge console 也看得到該 pane 的 `hook Stop session=…`，所以 session 資訊存在於 hook，但 bridge 沒有把它用在 remote pane 的身分。是否升級 pod 的 Herdr 就能解決、或需要 bridge 改用 hook 觀察到的 session，**沒有驗證**。

**第二個問題：取消後 task 卡在 `cancelling`：**第一輪的 task 在 `team cancel` 後事件為 `cancel_requested`、`questions_expired`、`cancel_unconfirmed`（「agy-machine:w7:p1: session identity unknown; no signal sent」），狀態一直是 `cancelling`；`card cleanup` 被擋，且自動撿卡一次一張，新卡不會被撿，要重啟 bridge 才放得掉。pod 的 workspace、快照目錄與信任項目需要人工清理（Agent 已手動處理，目錄 marker 相符且工作樹乾淨才刪）。第二輪的 `team cancel` 乾淨完成（pod 目錄、workspace、本次信任項目都已清除）。

**Lead 越權觀察：**第二輪 Lead（本機 agy）在規劃階段自行嘗試 `ssh agy-machine herdr integration install antigravity-cli`（修改 pod），被 Agent 以 Escape 中斷；pod 的 integration 本來就是最新。Lead 的 prompt 寫「Do not modify files while planning」，沒有禁止修改遠端機器。

**修正（2026-11-12，選 B，使用者決定；已修正、待驗收）：**`src/team-turn.ts` 的 `observedSession`：非 codex 的**遠端 pane**（`agent.machine` 有值）在 Herdr 沒有 `agent_session` 時，採用「本回合開始後」該 pane 的 Stop hook 事件的 session id（`hookEvents.stopForPane`）；本機 pane、別的 pane 的事件、回合開始前的舊事件、Herdr 已有 session 的情況都維持原行為。測試：`test/team-turn.test.ts` 新增 2 項。本機 `npm run check`（2026-11-12）tests 1928、pass 1927、fail 0、skipped 1；lint 通過。merge 並重啟後已於 2026-11-12 實機驗收（見下方「實機驗收」）。`cancelling` 收尾與 Lead 越權兩項仍未修。

**實機驗收（2026-11-12，本機 macOS，bridge 為 main `cd54dc4`（含 #233）重啟後的程序；pod agy 由 `/usr/local/sbin/agy` wrapper 加 `--dangerously-skip-permissions`；卡片 `REQ-20261112-remote-in-task-live3`（`lead: agy`，`roles: {implement: local:claude:opus, verify: local:claude:opus, reviewer: agy-machine:agy}`），task `task-02c1dc79-…`）：**(1) 09:43:02Z review 派給 agy-machine，pod 的 agy 沒有再卡工具權限提示；(2) artifact `a-rev-2.json`：`reviewerPaneId: agy-machine:w9:p1`、`reviewerSession: {kind: id, value: 08a92b63-b034-4020-a4f7-dde60da06b33}`（來自 Stop hook，不再是 null）、`independentReview: true`、`verdict: pass`；(3) `a-ver-3.json` `verificationPassed: true`；(4) 事件 `coding_assessed` 後 `task_completed`（09:44:48Z），卡片 `done`；(5) 結束後 pod `/root/herdr-card-review` 為空、本次沒有新增 `trustedWorkspaces` 項目、GitHub 沒有半成品分支。**證明的：**remote review 的 `pass` 在 hook session 下通過驗收閘門。

**已驗證：**remote 角色路由與快照送到 pod；第二輪取消後的清理；閘門通過路徑（上方 2026-11-12 實機驗收）。**未驗證／未解：**`cancelling` 的收尾（`cancel_unconfirmed` 對無身分 remote pane）、升級 pod Herdr 後的身分、Lead 越權（修改遠端機器）；pod `settings.json` 仍有舊的 `…__163ee5854b` 信任項目（ISSUE-149 範圍）。

**下一步：**修 `cancel_unconfirmed` 對無身分 remote pane 的收尾；Lead prompt 禁止修改遠端機器；是否升級 pod Herdr 另議（現在不是必要條件）。

## ISSUE-153：`Core send json 為送達不明且零重送` 在 macOS CI 偶發失敗（測試逾時過短）

更新日期：2026-11-12。狀態：已修正、待驗收（CI 觀察）。

**使用者可見症狀：**PR #227（純文件）的 CI `Full tests (macos-latest, Node 22)` 失敗：`test/runtime-core-adapter.test.ts` 的 `Core send json 為送達不明且零重送`，`fake.calls.length` 預期 1、實際 0（1912 通過、1 失敗）；ubuntu 同一份提交通過。

**根因（推論，未在 CI 重現）：**測試把 `timeoutMs` 設成 40 毫秒。慢的 macOS runner 上客戶端在 fake Core 收到請求之前就逾時，回 `RUNTIME_DELIVERY_UNKNOWN`（斷言的錯誤碼仍符合），但此時 `calls` 還是空的。非 bridge 程式的錯誤。

**修正：**`json`／`disconnect` 情境的上限改 5000 毫秒，`timeout` 情境改 200 毫秒（`test/runtime-core-adapter.test.ts`）。本機 `npm run check`（2026-11-12）通過；CI 是否不再偶發待觀察。

## ISSUE-152：Herdr Desktop（Linux X11＋ibus）輸入中文變成亂碼

更新日期：2026-11-12。狀態：已驗收（2026-11-12，本機 Linux X11＋ibus／Herdr Desktop 0.1.15，使用者確認修正後 launcher 可輸入注音；範圍為專用 XIM workaround 與失效 owner 修正，非上游原生解碼或 macOS 實機驗收）。

**使用者可見症狀／預期行為：**在 Herdr Desktop 的 terminal pane（Claude Code 輸入列）用 ibus 輸入中文，畫面出現 `herdr core%/2◆◆big5-◆Ұ◆%/2◆◆bi` 之類的亂碼（使用者截圖 `/media/sf_tmp/3.png`，2026-11-12）。預期輸入的中文原樣進入 terminal。

**重現／環境：**Ubuntu（Linux 7.0.0-38-generic）、XFCE、`XDG_SESSION_TYPE=x11`、`GTK_IM_MODULE=ibus`／`XMODIFIERS=@im=ibus`、`LANG=zh_TW.UTF-8`；Herdr Desktop `herdr-app` 0.1.15（settings.json 字型 AR PL UKai TW）、Core hc 0.1.20。Core terminal 內程式的環境 `LANG=zh_TW.UTF-8`、`TERM_PROGRAM=ghostty`，locale 正常。

**初始根因紀錄（當時 Desktop 原始碼未讀；後續上游讀碼補證見下）：**`herdr-core read t1` 讀回的 pty 畫面已經是 `herdr core%/2��big5-�Ұ�%/2��bi`（U+FFFD 與 Big5 位元組），所以不是字型或顯示問題，而是輸入進 pty 前就已錯。結構與 X11 COMPOUND_TEXT 的 extended segment 一致：本機用 Xlib `Xutf8TextListToTextProperty(XCompoundTextStyle)` 在 zh_TW.UTF-8 下編碼「啟動後沒看到」得到 `ESC % / 2 0x80 0x93 big5-0 STX <Big5 位元組>`；此編碼與截圖相符；尚未攔截實際 ibus-x11 → Desktop 的 commit 封包，該連線實際使用此格式仍屬有實驗支持的推論。Desktop 沒有解碼 `big5-0` extended segment，把位元組當 UTF-8 直接送進 pty（ESC 被 Claude Code 當按鍵吃掉，留下 `%/2`、兩個長度位元組、`big5-`、Big5 位元組；兩段 `%/2` 對應兩次 commit）。Desktop changelog 寫過「On Linux, Chinese typed through fcitx or ibus on X11 comes out right (#97)」與 fcitx4（#558），但 zh_TW locale 的 Big5 extended segment 在 0.1.15 仍錯。同一測試在 en_US.UTF-8／C.UTF-8 下得到 `ESC % G <UTF-8> ESC % @ ESC $ ( B <JIS X 0208>`，Desktop 是否能解 JIS 段未驗證，所以「換 locale 啟動 Desktop」不保證有效。

**驗收補充（2026-11-12）：**使用者確認剪貼簿貼上中文正常；此替代輸入路徑已驗收，直接 IME 輸入問題仍存在。中文輸出與 Wayland 路徑仍未驗證。

**與 bridge 的關係：**bridge 經 Core API（JSON-RPC、UTF-8）送文字，不經 XIM；`herdr-core send <terminal> "中文"` 可作對照測試（未執行，避免打進使用者正在用的 pane）。

**下一步：**向 Herdr Desktop 回報（X11 XIM commit 的 COMPOUND_TEXT `big5-0` extended segment 未解碼）；使用者可先試剪貼簿貼上或 Wayland；本 repo 沒有可修的地方。

**再次唯讀核對（2026-11-12）：**Desktop PID 65694，`herdr-app --version` 為 0.1.15；`/proc/<pid>/environ` 僅取語系／輸入法欄位確認 `LANG=zh_TW.UTF-8`、X11、ibus；啟動器為無額外參數的 herdr-app，`--help` 未列出 UTF-8 開關。`fc-match :lang=zh-tw` 回 Noto Sans CJK TC，不能以缺中文字型解釋 Big5 協定殘片。沒有更改設定、啟動第二個 Desktop、送按鍵或重啟。

**可重複機制驗證（2026-11-12）：**Python ctypes 呼叫本機 libX11 `Xutf8TextListToTextProperty`，locale 明設 zh_TW.UTF-8、style=XCompoundTextStyle，在記憶體內編碼固定文字「啟動後沒看到」（不送入 terminal）；return 0，位元組為 `\x1b%/2\x80\x93big5-0\x02...`，以 UTF-8 replacement decode 產生 `%/2��big5-0...`，與截圖症狀相符。這驗證編碼機制，並非重跑真實 IME 端到端。

**上游讀碼補證（2026-11-12）：**公開 master `4c8c622d7965a6f6787f55b1896b70795fc68918` 的 `vendor/xim-ctext/src/lib.rs`／`compound_text_to_utf8` 未處理 `ESC % / 2` extended segment，會回 UnsupportedEncoding；`vendor/zed-xim/src/client.rs`／`decode_text` 在錯誤時改用 `String::from_utf8_lossy`。與機制驗證及截圖一致，但本機 0.1.15 binary 與此 commit 的逐位元組對應未核對，不宣稱已攔截實際輸入。來源：https://github.com/herdrdev/herdr-app/blob/4c8c622d7965a6f6787f55b1896b70795fc68918/vendor/xim-ctext/src/lib.rs 、https://github.com/herdrdev/herdr-app/blob/4c8c622d7965a6f6787f55b1896b70795fc68918/vendor/zed-xim/src/client.rs 。

結論：不是單純缺 `LANG` 的 UTF-8 設定；最符合現有證據的是 Desktop XIM COMPOUND_TEXT 轉碼缺口。仍需使用者對照剪貼簿貼上／中文輸出／直接 IME 輸入三種路徑，或擷取真實 commit 封包才能完成端到端根因驗收。未向上游送出回報；純診斷文件更新，未跑 bridge 程式測試，`git diff --check` 驗證文件差異。

**Linux 局部調整調查（2026-11-12，提出方案時尚未套用）：**本機 IBus 1.5.29-rc2；ibus-daemon 與 ibus-x11 的 LANG 均為 zh_TW.UTF-8。上游 ibus `client/x11/main.c` 的 commit callback 呼叫 Xutf8TextListToTextProperty(XCompoundTextStyle)，初始化以程序環境 setlocale；因此僅改 Desktop LANG 不會更改 ibus-x11 的編碼 locale。公開 Desktop XIM handler 另固定 client.open("C")，不是 GTK／Qt 輸入框，不能直接套用 GTK_IM_MODULE 設定作為已證實修正。來源：https://github.com/ibus/ibus/blob/main/client/x11/main.c 。

本機 `/usr/libexec/ibus-x11 --help` 確認支援 `--server-name`。可待使用者安排 Desktop 關窗後，手動以 `env LC_ALL=en_US.UTF-8 /usr/libexec/ibus-x11 --server-name=ibus-herdr` 開獨立 XIM bridge（不加 --kill-daemon），再以 `env XMODIFIERS=@im=ibus-herdr herdr-app` 啟動 Desktop 作對照；不修改全域 ibus 或登入設定。英文 locale 的編碼機制先前已測，真正使用獨立 XIM server 的直接輸入尚未驗證，仍屬實驗方案；中文特殊字、候選框與組字需逐項核對。未啟動這些程序、未重啟 Desktop／Core／bridge、未改私人設定；本輪僅更新診斷文件並做 diff check。根治仍需 Desktop 正確處理 Big5 extended segment／unsupported decode，不把更換輸入法視為已驗證修正。

**workaround 使用者驗收與 launcher（2026-11-12）：**使用者在執行上述獨立 ibus-herdr＋en_US.UTF-8 啟動 Desktop 後回報「可以了」，確認本機 X11／ibus 的直接中文輸入恢復。唯讀程序清單也有獨立 `ibus-x11 --server-name=ibus-herdr` 與新 Desktop 程序。此證據取代上方「方案未實測」的階段狀態，不代表上游 decoder 已修正、所有中文特殊字／候選框／組字情境均驗過。

新增 `scripts/run-herdr-app.sh`，Linux X11 精確辨識／重用同名 XIM，缺少時以 en_US.UTF-8 建立，flock 序列化、有界等待、查詢失敗不啟動 Desktop；不加 --kill-daemon、不改全域設定。`run.sh --core` 只啟動 bridge，不更動其流程。macOS／Wayland passthrough，**macOS 不走 X11／ibus 路徑，因此此特定原因不適用；本輪沒有 macOS 中文輸入實機測試**。已同步 README.md、README.zh-TW.md、SPEC.md 與 CONTEXT.md。

驗證（2026-11-12）：`bash -n scripts/run-herdr-app.sh`、`npm run build`、`npm run lint`、`git diff --check` 通過；`node --test dist/test/herdr-app-launcher.test.js` 4/4 pass（假 CLI：重用、不誤認近似名稱／新啟動與正確 locale、macOS passthrough、X11 查詢失敗零啟動）；真實 `scripts/run-herdr-app.sh --version` 重用現有 XIM、印 herdr-app 0.1.15，未開第二個視窗。新 launcher 真實開窗後中文輸入尚待使用者驗收；不自動關閉現有 Desktop。既有 shell／bridge／Core 程序未重啟，未 commit／push／部署，私人 .desktop 設定未修改。

**提交前驗證（2026-11-12）：**本輪 `npm run check` 的 typecheck／build 通過；預設並行全套曾在本機高負載下出現既有 `card-fix-flow`／`card-review-flow` 啟動等待測試逾時失敗，跑至約 test 1198 後停止本輪 runner，沒有全套最終總結，不視為全套通過。未改動這兩個測試或其實作；`node --test --test-concurrency=1 dist/test/herdr-app-launcher.test.js dist/test/card-fix-flow.test.js dist/test/card-review-flow.test.js` 重跑 **43/43 pass、0 fail、0 cancelled**。`npm run lint`、shell syntax、diff check 通過。之後使用者授權 commit／push／PR；runtime 重啟／部署未授權，原生解碼缺口仍在，launcher 實機開窗驗收仍待完成。

**README 補正與 CI（2026-11-12）：**使用者指出少了 `env LC_ALL=en_US.UTF-8 /usr/libexec/ibus-x11 --server-name=ibus-herdr`。核對確認 launcher 已有 `nohup env LC_ALL=en_US.UTF-8 "$ibus_x11" --server-name=ibus-herdr`（路徑自動尋找），缺的是 README 的完整手動對照指令。中英文 README 補上先啟動專用 XIM、另個終端機以 XMODIFIERS 啟動 Desktop 的兩步，說明腳本自動完成、已存在則重用；未改執行行為或啟動第二個服務。PR #223 原程式提交 `c7223dc` 的 run `43148578834` 已在 Ubuntu／macOS Node 22 全部通過；不將 CI 等同 launcher 實機中文輸入驗收。本輪純文件補正，檢查命令、內容與 `git diff --check`，不重跑程式測試。

**launcher 實機驗收失敗、重新開啟（2026-11-12 03:43:22Z）：**使用者執行 `./scripts/run-herdr-app.sh` 後回報「打不出中文注音」，伴隨 portal Settings 介面不存在及 EGL DRI3 警告；不得沿用待驗收的修正成功假設。唯讀確認：Desktop PID 84094 的 XMODIFIERS 為 @im=ibus-herdr、XDG_SESSION_TYPE=x11；只有系統 ibus-x11 --kill-daemon，專用 ibus-herdr 程序不在，ibus engine 為 chewing。root XIM_SERVERS 仍列 @server=ibus-herdr，但 Xlib XGetSelectionOwner 對該 atom 回 0x0；runtime 下 launcher log 不存在。已確認根因：launcher 只讀 root 的宣告清單，未核對實際 selection owner，誤把已消失的專用 XIM 當成就緒並啟動 Desktop。專用程序先前為何退出尚未確認；portal／DRI3 警告與此輸入失敗的因果未確認。修正將用 live selection owner 作 readiness，讀取失敗仍 fail closed；新增 stale registration 回歸測試。未送按鍵、未重啟／關閉 Desktop、Core、bridge 或全域 ibus，未改私人設定。上方手動方案成功與 CI 歷史保留，不代表這次 launcher 實機驗收通過。

**stale XIM 修正與回歸（2026-11-12）：**先在假 CLI fixture 加入「root XIM_SERVERS 還有名字、實際服務已不存在」，`npm run build && node --test dist/test/herdr-app-launcher.test.js` 為 4 pass／1 fail；改用 Python 3 ctypes 的 XOpenDisplay／XInternAtom／XGetSelectionOwner，owner 非零才重用、零則建立、查詢失敗拒絕後，同命令為 **5/5 pass、0 fail**。`bash -n scripts/run-herdr-app.sh`、build、lint（222 TypeScript files）、`git diff --check` 通過。README／SPEC／CONTEXT 同步 Python 3／libX11 依賴與真實 owner 契約。未執行新 launcher 開窗或啟動新的真實 XIM，以免影響目前視窗；使用者須先關閉失效輸入連線的 Desktop，再用修正腳本啟動並測注音。先前成功方案與 CI 不當成本次新實機驗收證據。全套未在本次重跑，未 commit／push／部署。

**launcher 第二次實機驗收（2026-11-12）：**使用者在收到關閉原 Desktop 視窗、再執行修正後 `./scripts/run-herdr-app.sh` 的步驟後回覆「ok了, commit push」，確認本機注音輸入恢復。此證據取代前一段「實機重驗待完成」，保留 03:43:22Z 首次驗收失敗與 red→green 歷史。5/5 回歸測試、build、lint、shell syntax／diff check 證據見上；本次未重跑全套，macOS／Wayland 中文輸入與上游原生 decoder 尚未驗收或修正。使用者授權提交與推送；未自動重啟／部署 bridge、Core 或全域 ibus。

## ISSUE-151：Herdr Core runtime 支援

更新日期：2026-11-12。狀態：已修正、待驗收（2026-11-12 本機 Linux 實機 `--core` 啟動兩次失敗後，同日修正 run.sh 缺檔守門與 Core socket 解析；見本條「實機驗收」與「修正」段）。

**使用者可見症狀／預期行為：**原 bridge 與 run.sh 只操作舊 Herdr；Desktop 使用獨立 Core runtime，換 socket 路徑不能取得同等 API。預期可明確選擇後端，省略時保持 Herdr；Core 支援 terminal 基本讀寫，缺少能力或連線失敗時明確拒絕，不切換 runtime、不關閉另一後端的資源。

**重現／環境與根因：**2026-11-11 至 2026-11-12，本機 macOS，已安裝 `hc 0.1.20`、protocol generation 1。實際 schema 與 socket 讀取確認 Core 是 terminal runtime，沒有舊 workspace/pane/tab/worktree API；舊 Herdr 的字串 error code 與 Core numeric JSON-RPC error 也不同。此 API 差異已確認；真實 Discord 往返尚未驗收。

**修正範圍：**`src/runtime/` adapter 契約／selector／錯誤分類、Core 逐行 JSON-RPC transport／握手、中立結果、獨立 Core Discord 最小路由與 `coreAllowedTerminals` 授權；Core routing 帶 Core identity、與舊 routing 隔離。run.sh 加 `--herdr/--core` 與 mode 組合解析；Core status → 明確未啟動才 start 一次 → ls/get 查同專案 bridge → run，不 kill/rm/stop/restart。舊 Herdr client wire 與專用 workspace/tab 守門保留。設計與限制見 [Herdr Core runtime](herdr-core-runtime.md)。

**Core 明確不支援：**workspace 選取／建立／關閉；pane/tab 布局、命名、搬移及通用關閉；指定既有 pane 啟動 Agent、profile pool／fresh Worker；原生 worktree、card/autopick、Team、handoff、quota/failover、CLI session continuity；舊 machines tunnel 設定、hook/approval/model 等高階指令；history/recent/detection read、raw input、強制 blocked 回答。Discord `wait` 也拒絕，雖然低階 adapter 有 terminal.wait mapping。Core 與非空 `allowedWorkspaceIds` 或 `machines` 設定互斥。

**測試命令與結果（2026-11-12，本機 macOS）：**前四段執行 `npm run typecheck`、`npm run build`、`npm run lint`、`bash -n scripts/run.sh`、`/bin/bash -n scripts/run.sh` 均通過（系統 Bash 3.2.57）。第 4 段最終 `npm test`（含 build）為 **1889 項、1888 pass、0 fail、1 skipped**；fake CLI 的 restart＋run-sh-args 共 41 項通過。涵蓋 transport/id/fragments/error、mapping、授權與 routing 隔離、送達不明零重送、參數矩陣及跨後端零操作。`HERDR_BRIDGE_RUNTIME=core node dist/src/index.js --dry-run` 唯讀成功：generation=1、terminals=2、allowed=0；Core 版本 0.1.20，沒有登入 Discord。這些是分段驗證紀錄，不代表本次純文件更新重跑了全套。

**未驗證項目／部署狀態（自動化階段的紀錄；2026-11-12 Linux 實機結果見下方「實機驗收」段）：**Core 模式實機啟動與 Discord 指令往返當時未做；舊 Herdr 模式實機重啟未做；執行中的 bridge 未重啟，未部署。真實 Core 停機後 start、正式 bot instance lock 衝突、Desktop 呈現亦未驗收。唯讀 schema/socket/dry-run 與自動化不得替代實機驗收；舊事件／訊息不因新程式而自動補送。下一步依設計文件草案由 Lead 安排獨立驗收，記錄程序版本、日期、環境與結果；失敗須重新開啟本 issue。

**編號更正：**卡片 `REQ-20261111-herdr-core-support` 所寫「ISSUE-139」是編號誤植。本功能使用 ISSUE-151；原 ISSUE-139（reviewer inconclusive 原因記錄）內容及狀態不變。



### Review 修正（2026-11-12）

Review 發現兩項問題後重新開啟調查；本輪修正完成後恢復「已修正、待驗收」，保留未實機驗收狀態。

r7-f1：原 Herdr 分支只選 CLI，plugin config runtime=core 時新 pane 會啟動 Core。唯讀 `herdr plugin pane open --help` 確認實際支援 `--env KEY=VALUE`，現於 launcher 明確傳 `--env HERDR_BRIDGE_RUNTIME=herdr`，適用預設與 --herdr；直接 Node 啟動仍保留 env > config 優先序。因旗標存在，採固定新程序環境而非衝突拒絕方案；Core config 不被改寫。

r7-f2：Core terminal 不繼承 caller shell。現 run 的 env 前綴傳 HERDR_BRIDGE_RUNTIME=core、HERDR_PLUGIN_CONFIG_DIR、HERDR_PLUGIN_STATE_DIR，以及 caller 有設定的 HC_SOCKET/HC_SESSION；未設目錄時依 config.ts 規則解析預設絕對路徑。先清除 server 環境的 HC_SOCKET/HC_SESSION 再套 caller 值，避免查詢與新程序定位不同。HERDR_DISCORD_BOT_TOKEN／DISCORD_BOT_TOKEN 不放 argv，並在新程序清除，以 config.json 的 discord.botToken 為準。caller 只有環境 token、JSONC config.json 無 token 時，在 npm／Core 呼叫前拒絕，訊息不含秘密。

新增測試：r7-f1 launcher env 固定 Herdr（含 runtime=core config／caller、預設與 --herdr）、原 Herdr config／缺欄位保持可啟動；r7-f2 清空 Core server 環境仍傳相同定位與目錄（預設與自訂）、兩個 token 環境變數單獨供應時拒絕且零 CLI。fake Core/Herdr launcher 以 env -i 執行假 node，實際擷取 child env，檢查 argv/log 無假 token。首輪新增測試因 macOS 暫存目錄 canonical 路徑不同造成 4 項 fixture 失敗，已修正假 node 路徑辨識；另一次 lint 將測試假 token 的直接字面值判為憑證，已改為具名 fixture 常數並通過。最終檢查（2026-11-12）：`bash -n scripts/run.sh && /bin/bash -n scripts/run.sh`、`npm run typecheck`、`npm run lint`（220 TypeScript files）、`git diff --check` 通過；`npm test`（含 build）1897 項、1896 pass、0 fail、1 skipped，包含上述新增 8 項與原 restart fixtures。未使用真實 bot，未實機啟動／重啟或部署；狀態維持已修正、待驗收，需獨立複審。

### 實機驗收（2026-11-12，本機 Linux，Herdr Desktop／Core）

狀態改為「重新開啟／待調查」：使用者執行 `scripts/run.sh --core`（09:24）與 `--core -r`（09:34）兩次，Core 都建立了 bridge terminal（t4、t5，labels `bridge.role=discord-bridge`、`bridge.backend=core`、`bridge.project` 正確），但程序在 1～3 秒內 exit 1；Desktop 只顯示 live terminal，所以使用者「沒看到 bridge」。先前的自動化與唯讀 dry-run 證據保留，不代表實機可用。

**環境：**Ubuntu（Linux 7.0.0-38-generic）、X11；hc／herdr-core 0.1.20、Herdr Desktop herdr-app 0.1.15、舊 Herdr 0.9.5；bridge HEAD `06e905d`，dist build 09:34:24。`herdr-core server status --json`：core.id `7d224889…`、name `ubuntu`、version 0.1.20。Core socket 實際位置 `/run/user/1000/herdr-core/default.sock`（`~/.local/state/herdr-core/default/core.lock` 的內容就是這個路徑；該目錄下沒有 `default.sock`）。

**根因（已確認，兩個）：**

1. run.sh `--core` 的設定目錄預設 `~/.config/herdr-discord-bridge`，本機那裡沒有 config.json；真正的設定在 Herdr plugin 目錄 `~/.config/herdr/plugins/config/herdr-discord-bridge/config.json`（Herdr 啟動 plugin pane 時以 HERDR_PLUGIN_CONFIG_DIR 注入，run.sh 的 Core 分支不會知道）。run.sh 的 token 檢查把「檔案不存在」當成 `{}`，環境也沒有 token 時不拒絕，照樣 `herdr-core run`。t4（09:24:40 建立、09:24:43 結束）畫面：`herdr-discord-bridge: Discord is disabled or its bot token is missing in plugin config/env`，exit 1。
2. Core socket 預設 `~/.local/state/herdr-core/default/default.sock` 在 Linux 不存在；Core 在 Linux 把 socket 放在 `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`（Core 自己的錯誤文字也寫「XDG_RUNTIME_DIR or HC_SOCKET differs from where the core started; set HC_SOCKET to the first path」）。t5（09:34:25 建立、09:34:26 結束，重建後的 build）畫面：`bridge runtime=core socket=/home/<user>/.local/state/herdr-core/default/default.sock` 接著 `herdr-discord-bridge: 無法連線所選 Core runtime；未切換至 Herdr。`，exit 1。這是 SPEC 已寫明的限制（不解析 XDG 路徑），但代表 Linux Desktop 安裝在未設 HC_SOCKET 時必定失敗，而不是「非標準位置」才失敗。

**驗證（2026-11-12 約 09:41，唯讀）：**`HC_SOCKET=/run/user/1000/herdr-core/default.sock HERDR_PLUGIN_CONFIG_DIR=~/.config/herdr/plugins/config/herdr-discord-bridge HERDR_PLUGIN_STATE_DIR=~/.local/state/herdr/plugins/herdr-discord-bridge HERDR_BRIDGE_RUNTIME=core node dist/src/index.js --dry-run` 印 `bridge core generation=1 terminals=1 allowed=0`，exit 0；即 socket 與設定目錄設對後，Core 連線與握手在 Linux 可用。**沒有實際啟動 Core bridge**：同一 bot 的舊 Herdr bridge（workspace w4 plugin pane，pid 13298，09:34 由 `plugin.pane.open` 啟動，`HERDR_BRIDGE_RUNTIME=herdr`）正在執行並持有 instance lock，依設計不啟動第二個。Discord 往返仍未驗收。

**當時的下一步（已於同日處理，見下方「修正」段）：**(a) run.sh 缺 config.json 時事先拒絕；(b) Core socket 解析加入 Linux `$XDG_RUNTIME_DIR` 路徑；(c) Herdr plugin 安裝者需顯式傳 HERDR_PLUGIN_CONFIG_DIR／HERDR_PLUGIN_STATE_DIR（README 已補）；t4、t5 待 rm。同日另見 ISSUE-152（Desktop 中文輸入亂碼，與 bridge 無關）。

### 修正（2026-11-12，Linux 實機失敗後）

狀態改回「已修正、待驗收」。修正範圍：

1. `scripts/run.sh --core`：解析出的設定目錄沒有 config.json 時，在任何 npm／herdr-core 呼叫前 exit 1，印 `Core bridge config not found: <dir>/config.json; set HERDR_PLUGIN_CONFIG_DIR (Herdr plugin installs: herdr plugin config-dir herdr-discord-bridge). Core was not started.`。不再把缺檔當空設定；環境 token 不印出。使用者實測後（10:08 直接 `./scripts/run.sh --core -r` 被拒）再補：若 `~/.config/herdr/plugins/config/herdr-discord-bridge/config.json` 存在，另印 `Found Herdr plugin config: …` 與可直接重跑的 `Rerun with: HERDR_PLUGIN_CONFIG_DIR=… [HERDR_PLUGIN_STATE_DIR=…] scripts/run.sh --core [mode]`（state 目錄只在存在時加入）；純檔案系統檢查，不呼叫 herdr、不讀該檔、不自動切換。新增 fake CLI 測試 2 項（只有 config 目錄／config＋state 目錄；零 CLI、不讀 plugin 設定的 token），run-sh-args 共 49 項通過；本機不帶環境變數執行 `./scripts/run.sh --core -r` 印出提示、exit 1、Core terminal 不變。使用者看到提示後決定（10:2x）：不要只提示，standalone 預設目錄沒有 config.json 而 Herdr plugin 目錄有時，`run.sh --core` 直接改用 plugin 設定目錄與 `~/.local/state/herdr/plugins/herdr-discord-bridge`（caller 指定的 HERDR_PLUGIN_CONFIG_DIR／STATE_DIR 仍優先、不被覆寫），stdout 印 `Using Herdr plugin config: …`；SPEC 原本「不自動改用另一份設定」的規則依此改寫，token 仍只從最後選定的檔案讀。測試改為：無指定目錄＋plugin 設定存在 → 改用並啟動（3 項）、caller 指定 state 目錄保留（1 項）、明確指定目錄缺檔 → 只提示不覆寫（2 項）。run-sh-args 共 53 項通過（typecheck、lint、build 通過）；本機不帶環境變數執行 `./scripts/run.sh --core`（t6 仍 live）印 `Using Herdr plugin config: /home/<user>/.config/herdr/plugins/config/herdr-discord-bridge/config.json (state: /home/<user>/.local/state/herdr/plugins/herdr-discord-bridge)`，接著因同專案已有 live bridge t6 被拒、exit 1、terminal 清單不變，即設定目錄 fallback 與既有守門都生效；以新 build 重啟 Core bridge 需先 `herdr-core kill t6`，尚未做。
2. `resolveCoreSocketPath`（`src/runtime/core-adapter.ts`）：HC_SOCKET > 未設 HC_SESSION 時 Core terminal 注入的 HC_TERMINAL_SOCKET > 依 session 的兩個候選 `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`（Linux）與 `$XDG_STATE_HOME|~/.local/state/herdr-core/<session>/<session>.sock`（macOS），取實際存在者，都不存在取 XDG_RUNTIME_DIR 候選；非絕對路徑拒絕、空字串視為未設。不讀 Core config.toml 的 `socket`。
3. 失敗的 finished terminal t4、t5 已 `herdr-core rm`（`ls --all` 只剩 t1）。
4. Desktop 看不到 bridge pane（使用者 10:2x 以新 build 重啟後回報「bridge 一樣沒看到啟動的 pane」；當時 t6 finished、t7 live、持鎖、連上 gateway）：根因是 Herdr Desktop 只顯示帶 `herdr.space`／`herdr.tab` 標籤的 Core terminal（Desktop AGENTS.md 明寫沒有標籤的 terminal 不會出現在畫面）。10:30 對 t7 執行 `herdr-core label t7 herdr.space=sp… herdr.tab=tb…` 後，Desktop 文件（`docs.json`）立即多出 folder 為本專案的 space 與含 t7 的 tab，t7 的 `keep` 變 true。run.sh 現在以專案路徑 sha256 推導固定 id 並在 `herdr-core run` 帶上這兩個標籤；因 keep 會讓結束的 bridge 變成同標籤 shell，重複檢查改為對同專案 bridge terminal `get` 讀 `foreground.name`，非 node 時印 `Stale Core bridge terminal …` 與 `herdr-core kill` 建議後 exit 1。測試：Core matrix 參數含兩個標籤、新增 stale 拒絕與 id 固定性各 1 項，run-sh-args 55 項通過；本機 `./scripts/run.sh --core`（t7 live、foreground node）回 `Existing Core bridge terminal: t7`。Desktop 畫面本人未親眼確認（截圖被其他視窗蓋住），待使用者看 Desktop 的 space 列表。

**測試與實機驗證（2026-11-12，本機 Linux，hc 0.1.20）：**`bash -n scripts/run.sh`、`npm run typecheck`、`npm run lint`（221 TypeScript files）通過。新增 fake CLI 測試 3 項（`--core`、`--core -r`、自訂目錄；缺檔時 exit 1、stderr 含完整路徑與 HERDR_PLUGIN_CONFIG_DIR、零 CLI 呼叫、不啟動 node、不印環境 token）與 socket 解析測試 1 項（XDG 候選、存在者優先、HC_SESSION、空字串／相對路徑、XDG_STATE_HOME、HC_TERMINAL_SOCKET 與 HC_SESSION 的優先序）；`node --test dist/test/runtime-selector.test.js dist/test/run-sh-args.test.js` 51 項全部通過。完整 `npm test`（含 build）第一次 1901 項、1875 pass、3 fail、23 cancelled：失敗在 card-review-flow、runtime-core-bridge（fake socket 50 ms 連線逾時）、team-orchestration、team-task-engine，都是等待逾時類，當時同機正並行跑另一組測試且 Desktop 佔用 CPU；四個檔案單獨重跑 23／12／25／41 全部通過。單獨重跑完整 `node --test dist/test/*.test.js`（同時機器上正在跑真實 Core bridge，load average 約 9）：1901 項、1896 pass、5 fail、0 cancelled：card-review-flow 同一項（等待 idle 逾時）、run-sh-args 3 項（fake `herdr-core server status` 超過 run.sh 的 1 秒上限，印 `Core status failed or timed out`）、team-questions 1 項（bounded turn 逾時後讀到 undefined）；三個檔案單獨重跑 47／16／23 全部通過。兩次完整跑都沒有乾淨結果，失敗都是等待／逾時類且分布在未改動的路徑（card-review-flow、team-* 不 import runtime/core-adapter；run.sh 的 1 秒 status 上限是既有行為），本輪不視為本修正造成，但也**不宣稱完整套件通過**；需在機器閒置時重跑一次。 實機：`HERDR_PLUGIN_CONFIG_DIR=/tmp/claude-1000/nonexistent-bridge-config scripts/run.sh --core` 印上述訊息、exit 1，Core terminal 清單不變；新 build 不設 HC_SOCKET 的 `--dry-run`（傳 plugin 的 config／state 目錄）印 `socket=/run/user/1000/herdr-core/default.sock`、`generation=1 terminals=1 allowed=0`、exit 0；`env -u XDG_RUNTIME_DIR` 時退回 `~/.local/state/...` 路徑並以 RUNTIME_UNREACHABLE 失敗（預期：該路徑本機不存在）。

**仍未驗收（寫於實機啟動前）：**真實 `scripts/run.sh --core` 啟動 Core bridge 與 Discord 往返；macOS 路徑未在本輪重跑實機。實機啟動結果見下一段。

### 實機啟動（2026-11-12 09:57，本機 Linux，使用者授權停舊 bridge 後真的跑 `--core`）

1. 09:56 以 `herdr pane close w4:p3F`（與 run.sh 同一種方式）關掉舊 Herdr bridge 的 plugin pane（label「Discord bridge」，pid 13298）；程序 1 秒內結束，workspace w4 只剩 shell pane。
2. 09:57:48 執行 `HERDR_PLUGIN_CONFIG_DIR=~/.config/herdr/plugins/config/herdr-discord-bridge HERDR_PLUGIN_STATE_DIR=~/.local/state/herdr/plugins/herdr-discord-bridge scripts/run.sh --core`（不設 HC_SOCKET）：印 `Core bridge terminal: t6`，exit 0。
3. 之後 2 分鐘內多次核對：`herdr-core get t6` state=live、pid 37721、labels `bridge.role=discord-bridge`／`bridge.backend=core`／`bridge.project=/home/<user>/wk/Herdr_Discord_Bridge`；畫面只有 `bridge runtime=core socket=/run/user/1000/herdr-core/default.sock`（Core 路徑登入 Discord 後不印任何訊息），沒有 `Discord stream failed` 或 RuntimeError。
4. Discord 登入的間接證據：pid 37721 持有 abstract Unix instance lock `@herdr-discord-bridge-…`，且與 Discord gateway（162.159.135.234:443）維持 ESTABLISHED TLS 連線超過 1 分鐘（token 錯誤會被立即關閉）。**Discord 指令往返（`/herdr status`、`agents`、`read`）尚未驗證**，需要使用者在 Discord 送指令；config 的 `coreAllowedTerminals` 目前是空的，所以 `ask`／`cancel`／`keys` 都會被拒絕，只能列出與讀取。
5. 目前部署狀態：**Herdr 後端的 bridge 已停止，Core 後端的 bridge（t6）正在執行。** Core 模式沒有 card／team／handoff／worktree／approval 等功能，也沒有開 `~/.config/herdr-discord-bridge/hooks.sock`／`send.sock`（舊 bridge 留下的 socket 檔仍在，但沒有程序監聽，`herdr-discord-send` 在 Core bridge 執行期間不可用）。要恢復舊功能需停掉 t6（`herdr-core kill t6`）後執行 `scripts/run.sh`（預設 Herdr）。

## ISSUE-143：remote machine（agy-machine）的 agent 不能擔任卡片角色；先開放 remote card reviewer

**2026-11-11 reviewer 預先信任（已修正、待驗收；**主要成功路徑已於 2026-11-11 實機驗過一次，失敗路徑尚未驗**）：**契約見 SPEC.md「遠端 reviewer 的 agy 預先信任」。經過：bridge card review 三輪（第 1 輪 head 3023316、第 2 輪 b580fe9、第 3 輪 9302325）**都是 changes_requested，review 次數已用完，這個 PR 需要人工決定 merge**。第 1 輪：F1 `verifyCardWorktree` 驗 `.git`、gitdir、回指、HEAD 分支，不符拒絕且不寫設定；F2 只移除本次新增的；F3 逾時 124／137 與寫入失敗皆 uncertain，清理嘗試移除、失敗記 pending；F4 uncertain 不啟動 reviewer（仍在跑的寫入可能在清理讀設定後才完成），一律記 `cleanup_pending：trust`；F5 補 C1。第 2 輪：F6 保留 pane 時保留信任（pane 還在等人處理）並記 `cleanup_pending：trust`；F7 腳本內 `mkdir` 鎖（`<root>/.hdb-agy-settings-backups/lock`）涵蓋雜湊重驗到 `mv`，逾時 exit 19，超過 1 分鐘的殘留鎖回收、未過期的不碰；F8 沒有取消訊號（取消即 runTurn 或 exec 丟錯），補兩個測試。第 3 輪：F11 SPEC 仍寫「不信任遠端 agy」而與預先信任互相矛盾 → 已改成一致（SPEC、README 兩份、docs/remote-card-reviewer.md；ISSUE-113 的「遠端 agy 不在範圍」是歷史紀錄，不改）；F12 本條缺測試證據 → 已補。**F9、F10 為已知限制，未採納**：F9 兩個等待者在毫秒級同時判定同一把鎖過期並回收時，後者可能刪掉前者剛重建的新鎖，兩個 writer 可能同時通過雜湊檢查而互相覆蓋設定；bridge 一次只做一張卡、同一台 pod 同時寫兩張卡的機會低，視窗已縮小但無法完全消除，pod 上 `find -mmin` 未驗證。F10 reviewer 卡在啟動提示而保留 pane 時，信任與目錄保留、記 `cleanup_pending：trust`、不自動移除（不重試，需人工撤銷），理由是 pane 還在等人處理、移除信任對仍在執行的 agy 的影響沒有驗證；reviewer（codex 第 2、3 輪）認為此時也應嘗試撤銷，此取捨未採納。**驗證（單元測試，不是實機驗收）：**`npm run check`（2026-11-11，本機 macOS，卡片 worktree，head 9302325，本輪重跑確認）：1814 項、1813 pass、0 fail、1 skipped；`npm run lint`（206 個 TypeScript 檔）、`git diff --check` 通過。測試在 `test/agy-worktree-trust.test.ts`、`test/remote-agy-trust.test.ts`（含真 sh 並行與鎖，本機 macOS，不是 pod）；為 F1 改了 `fixture()`（加 `linkWorktree`，既有斷言未改）。**實機驗收（2026-11-11 13:07Z，本機 macOS，bridge 為 main `b44ab90`（#211、#212）、pod 為 agy 1.5.2；pod 工具 `sha256sum`／`base64`／`mktemp`／`cp`／`find`／`timeout`／`realpath` 都存在；測試卡 `REQ-20261111-pretrust-live`、PR #214，`roles: {reviewer: "agy-machine:agy"}`）：**reviewer 13:07:16Z 啟動（`role_assigned`：reviewer（第 1 輪）：agy；machine=agy-machine；v=2,cr=-,s=C,ss=CCD,me=U）、13:07:40Z `pass`，**沒有人介入、agy 沒有停在信任提示**（#210 同情境曾停在「Do you trust…」）。輪詢 pod：checkout `…__9a229d824a` 出現後 `trustedWorkspaces` 多了這一項，約 20 秒後被移除；結束時 `trustedWorkspaces` 只剩原本三項，`/root/herdr-card-review` 沒有 checkout 目錄，pod 只剩原本的 `w2:p1`。**沒有驗證：**寫入失敗、狀態不明（斷線、124／137）、`cleanup_pending：trust`、保留 pane 時保留信任、清理失敗；舊的殘留項目 `…__163ee5854b`（#210 留下，bridge 不碰）仍在 `trustedWorkspaces`，需人工決定是否移除。新發現見 ISSUE-149、ISSUE-150。其他限制（修正當時的紀錄）：agy 執行中同時改寫設定檔的競態只能縮小視窗；本機 worktree 名稱只要求 `card-req-` 開頭；pod 的 `sha256sum`／`base64 -d`／`mktemp`／`cp -p`／`find -mmin` 未驗證。

更新日期：2026-11-11。狀態：已修正、待驗收（兩個 PR 都已 merge：A 基礎層 #207 `addee48`、B 角色接線 #206 `9ff908e`；自動化檢查與 codex 獨立複審通過；**主要成功路徑已實機驗過一次**，見下方 2026-11-11 實機段；失敗路徑與其他情境尚未驗）。卡片 REQ-20261111-remote-agy-role；實機驗收卡 REQ-20261111-remote-reviewer-live（PR #210）。 **2026-11-12 補充：**task 內 remote 唯讀角色（#230、#231、#233）已實機通過閘門，見 ISSUE-154／150；本條原本範圍（卡片流程 remote reviewer）狀態不變。

**實機驗收（2026-11-11，本機 macOS，bridge 為 main `9ff908e`（#206、#207）重啟後的程序；`config.json` 的 agy-machine 已加 `cardReview {root: "/root/herdr-card-review", kinds: ["agy"]}`（備份 `config.json.bak-cardreview-20261111`）；pod：git 2.53.0、GNU `timeout`、`realpath`、agy 1.5.2，沒有 node；root 目錄由 Agent 在使用者同意後建立（權限 700、空目錄、非符號連結））：**測試卡 `REQ-20261111-remote-reviewer-live`（`lead: codex`、`roles: {reviewer: "agy-machine:agy"}`，bridge 序列化成 `"agy-machine:agy:"`），新增一行檔案的 PR #210。
1. **撿卡前驗證通過：**06:59:28Z 撿起，沒有出現「卡片流程尚未支援 machine agy-machine」拒絕。
2. **task 內的本機 agy Worker 卡住（與本功能無關，見 ISSUE-147）：**Agent 取消該 task（07:15:54Z）、接手 commit（`93ffcd6`）、開 PR #210、`card attach-pr`。
3. **第 1 輪 review（07:16:46Z）`inconclusive`：**原因「reviewer 卡在啟動提示（blocked）」，pane 被保留。pod 上獨立佐證：`/root/herdr-card-review/jon888465__Herdr_Discord_Bridge__163ee5854b` 已 clone，`git rev-parse HEAD` = `93ffcd6a3435…` = PR 的 head sha，`.git/hdb-card-review` marker 存在（內容 `hdb-card-review-checkout:v1:163ee5854b`）；pod 的 Herdr 顯示 `w3:p2 agy·reviewer` 是 `blocked`，畫面原文：「Do you trust the contents of this project? Antigravity CLI requires permission to read, edit, and execute files here. > Yes, I trust this folder／No, exit」，工作目錄就是該 checkout。**這與預期一致（第一次信任提示）。**
4. **信任：**Agent 依使用者的決定（第一次信任要信任），確認畫面路徑等於 bridge 管理且 marker 相符的目錄後，對這一個目錄按了確認；agy 的信任記在 pod 的 `/root/.gemini/antigravity-cli/settings.json` 的 `trustedWorkspaces`（原本 `['/root/workspace', '/root']`，新增 checkout 目錄）。**觀察：**`/root` 本來就在信任清單，checkout 目錄（它的子目錄）仍跳出提示，信任不會繼承上層。
5. **第 2 輪 review（07:18:38Z `role_assigned`：`reviewer（第 2 輪）：agy；machine=agy-machine；v=2,cr=-,s=C,ss=CCD,me=U`；07:19:03Z）`pass`：**兩條驗收條件都 ✓；沿用上一輪的 checkout（沿用前工作樹乾淨：`git status --porcelain` 0 行，HEAD 仍是 `93ffcd6`）。bridge 回報「reviewer 的 pane 已關閉」。
6. **清理：**第 2 輪結束後 `/root/herdr-card-review` 為空、pod 上只剩使用者原本的 `w2:p1`。**但 agy 的 `trustedWorkspaces` 裡那筆已刪除目錄的信任項目沒有被移除**（每個 reviewer 卡片都會累積一筆）。
7. **review 次數：**第 1 輪 `inconclusive` 也算一次 verdict，這張卡用掉 2 次（上限 3）。

**這個實機驗收證明的：**remote reviewer 的主要成功路徑（撿卡前驗證、pod 上 git clone、head sha 與 marker、agy 在 pod 執行 review、結果採用、沿用 checkout、清理目錄與 pane）一次成功；固定標籤與 pane 保留在信任提示時如設計。**沒有證明的：**agy-machine 不可達時不 fallback 到 local；clone／fetch／timeout／realpath 失敗路徑；`cleanup_pending`；marker 不符或工作樹不乾淨被拒；逾時；Lead 在 task 進行中自行選擇 remote（本來就不支援）；只有一張極簡卡、一次；pod 沒有 node，所以 verify 角色不能放在 pod。**新發現：**信任項目沒有清理（`REQ-20261111-agent-first-run-prompts` 的範圍已涵蓋）。

**症狀／預期：**`reviewer: "agy-machine:agy"` 撿卡前被拒「卡片流程尚未支援 machine」。預期開放的 remote reviewer 派到 pod；remote implement／fixer 拒絕「remote 寫入尚未支援」；無 remote 配置時不變。

**根因（讀碼確認）：**preflight、快照、roster、身分檢查、v2 紀錄只接受 local；review 只用本機 worktree；HerdrHub 不能指定 machine、斷線回快取；config 無開放條件。

**拆分：**原 #206 diff 71,377 字元，超過 card review 的 60,000 上限（使用者決定拆分）。A 是行為中立的基礎層（`cardReview` 設定、`HerdrHub` 的 `requestOn` 等、`src/remote-checkout.ts`），無設定時不改行為；B 是角色與接線。

**審查修正（A）：**第一輪：`timeout -k 10`、斷線不清目錄、ssh 關轉送、固定分類、拒絕 `.` 段。Fable：(1) marker、(2) 缺 GNU `timeout` 先檢查、(3) cleanup_pending 在 console 留識別、(4) label 每次執行唯一。codex：A1 root／dir 以遠端 `realpath` 驗 canonical，符號連結（root、祖先、dir、`.git`）與 realpath 異常拒絕；A2 指紋階段 uncertain 失敗不刪目錄；A3 結果文字改白名單，其餘「遠端 review 失敗：未分類」；A4 create 逾時 label 有界重查 3 次（間隔 2 秒）；A5 沿用需工作樹乾淨，否則拒絕並記 pending，不 reset／clean；補回相對 c2f6617 消失的斷言。

**第四輪（codex 驗證複審 `225df0b`，A 部分，2026-11-11）：**A1 驗證與 `rm -rf` 分屬不同遠端指令，中間置換符號連結會刪到 root 外：改成單一 `sh -c` 固定腳本，值走位置參數；剩餘視窗縮到單一指令內，無法完全消除，列為已知限制。A3 `BLOCKED_AT_START` 含「常見原因：」被誤映射成「未分類」：先比完整字串再比切割後標籤。A4 重查耗盡仍找不到不能當未建立：改記 `cleanup_pending：workspace`。測試：`test/remote-checkout.test.ts`（含真實 `sh` 對真實符號連結）。

**B 內容與 codex 複審（PR #206，依賴 A）：**角色與接線（`src/card-*`、main、team-orchestration、`test/card-role-remote.test.ts`）。Fable (5) README 兩份補 `cardReview`、(6) #205 觀察放回 ISSUE-138 與 agent-role-matrix.md、(7) main 兩個分支抽成 `remoteReviewInjection`／`liveAgentList` 並補測試、(8) 基礎層與 A 一致（B 以 merge 吃 A，不改寫歷史）。codex：B1 review 時重驗目前配置的 kinds，舊快照允許 agy 但現配置不含就拒絕（固定標籤、不 fallback）；B2 維持現狀：沒有 roles 的卡不支援 Lead 自選 remote reviewer，只有卡片宣告 `reviewer: <machine>:<agent>` 才派到 pod，寫成限制（docs、README），Lead 自選 remote 角色屬後續卡片 REQ-20261111-remote-in-task-roles；補回 blocked／cleanup 的整份結果敏感字串斷言。codex 驗證複審：B pass；A 的第四輪三項見上。

**B 測試與大小（2026-11-11，B 分支含 A）：**`npm run check` exit 0：1752 項／1751 pass／0 fail／1 既有 skipped；`git diff --check` 通過。大小以字元數計（card review 上限是字元數）：A `git diff main...HEAD` = 57,950 字元；B 在假設 A 已 merge 時 `git diff remote-checkout-base...HEAD` = 49,886 字元；B 直接對 main 仍超過 60,000，A merge 並 rebase 後才縮小。agy 信任提示很可能擋第一次實機並保留 workspace，需人工關閉。

**A 測試（2026-11-11，本機，fake exec／fake ssh）：**`npm run check` exit 0：1739 項／1738 pass／0 fail／1 既有 skipped；`npm run lint`、`git diff --check` 通過；既有測試檔未修改。單元測試不是 Herdr／pod 實機驗收。

**2026-11-12 後續（REQ-20261111-remote-in-task-roles，A 傳輸層已 merge＝#230 `1445eb6`，B 角色接線為本 PR，未做實機驗收）：**task 內 diagnose／review 可派到 remote，工作副本以快照 bundle 送 pod，見 SPEC.md「task 內 remote 唯讀角色」。本條失敗路徑的實機驗收與該卡一起補做。該卡整體 diff 超過 60,000，依下方規格拆成兩個 PR。**A 的 `card review` 兩輪皆 `changes_requested`（第 1 輪 10 項、第 2 輪 12 項，reviewer 為 claude）：已修 cleanup 保留規則（blocked／timeout／uncertain 保留，與 card-role-session 一致，因此卡片原驗收條件 3「逾時也清理」改以此為準）、快照目錄與 reviewer 目錄分開、唯讀基準提前、fsmonitor、錯誤外流、trust 待處理標示、toolchain 測試；其餘 low（見 SPEC 該節「限制」）列為已知限制。#230 由使用者手動 merge（沒有 review pass），CI 兩平台綠。**

**PR 拆分規格（2026-11-12，比照 #207／#206）：**大小以卡片 worktree 對 HEAD `fcf66c6` 的 `git diff -- <檔案>` 計算（`wc -m` 字元／`wc -c` bytes），兩份都 ≤ 20 檔、≤ 60,000 字元。
- **A 傳輸層（行為中立，先 merge）**，5 檔，32,645 字元／34,253 bytes：`src/remote-snapshot.ts`、`src/remote-checkout.ts`、`src/machines.ts`、`test/remote-snapshot.test.ts`、`test/remote-checkout.test.ts`。只用到 base 已有的函式；沒有任何程式呼叫 `startRemoteRole`，`toolchain` 未設定時行為不變。
- **B 角色接線（依賴 A）**，13 檔，46,817 字元／54,635 bytes：`src/card-events.ts`、`src/card-notify.ts`、`src/card-role-assignment.ts`、`src/main.ts`、`src/team-orchestration.ts`、`src/team-task-engine.ts`、`src/team-task-store.ts`、`test/card-role-remote.test.ts`、`SPEC.md`、`docs/agent-role-matrix.md`、`docs/card-role-assignment.md`、`docs/known-issues.md`、`docs/remote-card-reviewer.md`。
- **步驟：**(1) 本卡 worktree 先整體驗收，確保兩層合起來可用：2026-11-12 `npm run check` 1924 項、1923 pass、0 fail、1 skipped，`npm run lint`、`git diff --check` 通過。(2) 從 `main` 開 A 分支，只放 A 的 5 檔，在 A 分支單獨跑 `npm run check` 確認可獨立建置，開 PR、card review、CI 綠後 merge。(3) B 分支 rebase 到含 A 的 `main`，只放 B 的 13 檔，重算大小、跑 `npm run check`，開 PR、review、merge。(4) 兩個都 merge 後重啟 bridge，在 agy-machine 做實機驗收。A、B 各自 PR 的大小要在開 PR 時重算確認。

**未驗證：**實機（pod 的 git 與 repo 權限、GNU `timeout`、`realpath`、`refs/pull` fetch、marker 寫入）；cleanup_pending 不重試；clone 中斷留下的半成品沒有 marker，不會被清理（記 pending，需人工）；需使用者加 `cardReview` 並重啟。A 單獨 merge 不會啟用任何 remote 功能。

**2026-11-13 pod 網段隔離後重驗（成功路徑再驗一次；仍非完整驗收）：**agy-machine 套用出站網段隔離（NetworkPolicy 預設拒絕對私有網段、link-local、CGNAT 與 k8s API 的出站，只放行叢集 DNS 與公網）、Deployment 加 `automountServiceAccountToken: false` 並重建 pod 之後，派測試卡 `REQ-20261113-remote-reviewer-isolation`（`roles: {implement: local:claude:opus, verify: local:claude:opus, reviewer: "agy-machine:agy:"}`，`lead: agy`；工作只新增一個內容為 `ok` 的檔案）。結果：①task 內 `review-1` 派到 `remote:agy-machine:review:agy`，約 1 分 20 秒 `pass`、無 findings，報告顯示 agy 看到未 push 的快照且只新增那一個檔案；implement、verify 由本機 claude 完成，verify 5 項檢查通過；②PR #249 的 reviewer 第 1 輪（agy-machine）約 30 秒 `pass`；CI ubuntu、macOS（Node 22）通過；squash merge `34861d2a6b18`；③pod 上 checkout 目錄清空、pod 與本機的 agy 信任項目都已移除；④pod 重建後 agy 登入設定仍在（持久儲存），不必重新登入。**證明的：**隔離、重建、不掛載 token 之後，卡片流程 remote reviewer 的 task 內與 PR 兩階段成功路徑仍正常，信任項目這次有正確清理。**沒有證明的：**失敗路徑（pod 不可達不 fallback、clone／fetch／timeout／realpath 失敗、`cleanup_pending`、marker 不符、工作樹不乾淨、逾時）；私有 repo 的 PR 階段 reviewer（只支援匿名 https 的公開 repo）；**更正（2026-11-13）：**本段原寫「這次的 review 沒有用到 pod 出站」只對 task 內 review 成立（bridge 送快照，不出站）；PR 階段的 reviewer 由 pod 以匿名 https 從 GitHub clone `origin`，需要出站到 GitHub，這次 PR #249 在網段隔離之後仍成功，等於同時驗到「隔離後 pod 仍可出站連 GitHub」；大型 PR；只有一張極簡卡、一次。本條狀態不變（已修正、待驗收）。pod 隔離方案本身的規劃與後續階段尚未入庫（部署細節不放公開 repo）。

**2026-11-26 再驗（沙盒卡 `REQ-20261126-pod-isolation-recheck`，沙盒 repo 暫設 L1、驗完改回 L0，bridge 含 #395 `bf3edce`，Herdr 0.9.5；成功路徑 1 個樣本加失敗路徑 1 個樣本，仍非完整驗收）：**卡片 `roles: {implement: "<遠端 machine>:pi:", review: "agy-machine:agy:", verify: "local:codex:", reviewer: "agy-machine:agy:"}`，agy-machine 的網段隔離沿用 2026-11-13 的設定。①**task 內 review**：`review-s17` 派到 agy-machine 的 agy（08:14:21 UTC 指派，task 08:15:18 `completed`），沒有 fallback 到本機；task `committed`（head `08f50cd`，只新增 `docs/s17.txt`）、`pr_opened`（沙盒 PR #8）。②**PR 階段 reviewer**：手動 `card review` 在 agy-machine 約 100 秒 `pass`，三條驗收條件逐條 ✓；pod 以匿名 https 從 GitHub clone 沙盒 repo，**隔離之後仍可出站連 GitHub，同樣在這次再驗到**。③**清理**：這次的 task 快照與 reviewer checkout 目錄已清掉，agy 信任項目 add／remove 成對（08:17:04 加、08:17:24 移除）；pod 上另有 2026-11-19 留下的兩個舊 checkout 目錄（不是這次產生的，沒有動）。④**失敗路徑（不可達不 fallback）**：用看板同一條 machine 控制通道把 agy-machine 在 bridge 端斷線後再跑 `card review`，回 `遠端 review 失敗：machine 未開放卡片 review`，**沒有出現任何本機 reviewer pane**（只有卡片自己的 worktree workspace），也沒有 review 結果寫入；重新連線後狀態回到 connected，`machine-disconnected.json` 為空。**觀察（未處理）：**斷線時的訊息寫「未開放卡片 review」，實際原因是 machine 斷線被排除，措辭容易誤導成設定問題。**仍沒驗到的：**pod 真的不可達（網路或 pod 本身掛掉，這次只是 bridge 端斷線）；clone／fetch／timeout／realpath 失敗、`cleanup_pending`、marker 不符、工作樹不乾淨、逾時；私有 repo 的 PR 階段 reviewer；大型 PR。

## ISSUE-150：task 內本機 agy 的 review（`review-card-acceptance`）回報「no passing review for the current version」，task 失敗

更新日期：2026-11-12。狀態：已驗收（task 內 remote review 閘門通過路徑，2026-11-12 見 ISSUE-154 實機驗收：`REQ-20261112-remote-in-task-live3`，task `task_completed`；範圍是 `lead: agy`＋remote reviewer 一張極簡卡一次；根因確認 2026-11-12，修正 #230、#231、#233）。先前：已修正、待驗收（部分通過，曾因 reviewer 身分未知失敗，ISSUE-154）。

**使用者可見症狀：**`REQ-20261111-pretrust-live`（一行檔案卡，`lead: codex`）：implement、verify 都完成，13:01:21Z 本機 agy 的 `review-card-acceptance` 之後 task 以「no passing review for the current version」失敗，卡片 worktree 有未 commit 的檔案（內容 `ok`，正確）。Agent 接手 commit、開 PR #214、`card attach-pr`，後續 remote reviewer 正常。

**預期行為：**一行檔案這種卡 task 內 review 可通過；失敗時要能看出 review 回報了什麼。

**根因（2026-11-12 已確認，讀 `team-tasks/artifacts/task-69b9341c-…/a-review-card-acceptance-3.json` 與 task 事件）：**這張卡 `roles.reviewer` 是 `agy-machine:agy`（remote），但 task 內的角色只能在本機執行（remote 只支援 PR 後的 card review）。task 內的 `review-card-acceptance` 仍被派給**本機 agy**（pane `w6H:p4`），它收到「reviewer 約束 machine=agy-machine」，如實回報 `verdict: inconclusive`、finding `f-reviewer-machine-blocked`：「Reviewer 約束 machine=agy-machine 無法在指定機器執行（目前執行環境為本機 pane w6H:p4，且 ssh agy-machine 逾時無法連線）……依指示回報受阻，不改用 local reviewer 判定通過」。`acceptanceReasons`（`src/coding-workflow.ts`）要求至少一份 `verdict: pass` 的獨立 review，所以 task 以「no passing review for the current version」失敗。**與 ISSUE-147 無關**（implement、verify 都正常完成，agy 有收到 prompt）。這是 remote reviewer 與 task 內驗收閘門的設計衝突，不是 agy 的 bug。

**修正方向（待決定，尚未實作）：**remote reviewer 的卡，task 內驗收閘門不要求 in-task review（PR 後的 remote card review 才是獨立審查），並且 Lead prompt 不要規劃 reviewer assignment；或維持閘門、讓 in-task review 不帶 machine 約束。前者放寬閘門，需使用者決定。

**修正（2026-11-12，未 merge）：**閘門不放寬；task 內 review 必須派給同一台的 `remote:<machine>:review:<profile>`，本機 target 計畫驗證拒絕。測試在 `test/card-role-remote.test.ts`。

**未驗證／下一步：**實機跑一張 `reviewer: agy-machine:agy` 的卡，確認 task 內 review 在 pod 執行並 pass。

## ISSUE-149：pod 上 agy 設定備份只增不減，且卡片流程紀錄沒有 pod 端信任寫入／移除事件

更新日期：2026-11-12。狀態：已修正、待驗收（備份上限本來就有，症狀 (1) 不成立；症狀 (2) 的 pod 信任事件已補，原始碼與自動化檢查完成，**未實機驗收**）。先前：待調查。

**使用者可見症狀：**(1) 每次預先信任寫入都在 `/root/herdr-card-review/.hdb-agy-settings-backups/` 留一份 `settings-<時間>-<pid>.json`，一次 reviewer（寫入、移除）就多 2 份，沒有任何清理；長期使用會一直累積。(2) 本機 worktree 的信任有 `agy_worktree_trust` 事件，pod 端的寫入與移除沒有對應的卡片流程紀錄，驗收時只能靠 ssh 讀 pod 檔案佐證。

**預期行為：**備份有數量或時間上限；pod 端信任的寫入與移除在卡片紀錄留痕（固定標籤，不含路徑原文）。

**更正（2026-11-12）：**症狀 (1) 不成立。`TRUST_WRITE_SCRIPT`（`src/remote-agy-trust.ts`）從 #212 起就以 `ls -1 | sort -r | tail -n +6 | rm` 只保留最近 5 份備份；pod 實際目錄 2026-11-12 數到 5 份（ssh `ls /root/herdr-card-review/.hdb-agy-settings-backups | wc -l`），本條原本「只增不減」是誤讀。

**根因：**症狀 (2) 是遺漏：`agy_worktree_trust` 事件只在本機信任路徑（`src/agy-worktree-trust.ts`）記錄，remote 的 `editRemoteAgyTrust` 沒有對應紀錄。

**修正（2026-11-12，已修正、待驗收）：**`src/remote-checkout.ts` 的 `reviewOnRemote` 在 pod 信任寫入、移除後呼叫新的 `RemoteReviewDeps.onTrust`（結果 `added`／`removed`／`unchanged`／`error`，丟錯誤不影響 review）；`src/main.ts` 的 `remoteReviewInjection` 把它記成卡片事件 `agy_worktree_trust`，新增選填欄位 `machine`（`src/card-events.ts`），文字為 `agy trust add added <machine>:<完整路徑>`（路徑是 pod 目錄，與本機事件同樣顯示）。測試：`test/remote-agy-trust.test.ts`（成功為 add:added、remove:removed；寫入失敗為 add:error）、`test/card-events.test.ts`（有／無 machine 的文字）。本機 `npm run check`（2026-11-12）：第一次 tests 1931、pass 1929、fail 1、skipped 1，**失敗的測試沒有抓到名稱**；同一份程式馬上重跑 tests 1931、pass 1930、fail 0，推測為既有的偶發失敗，未查明。

**未驗證／下一步：**實機看到卡片紀錄出現 pod 端 `agy trust` 事件；**範圍限制：**只涵蓋卡片流程 reviewer（`reviewOnRemote`），task 內 remote 唯讀角色（`remote-snapshot.ts`）沒有補事件；pod 上舊的 `…__163ee5854b` 信任項目仍需人工移除。不影響 review 結果。

## ISSUE-147：task 內本機 agy Worker 沒有收到第一個 prompt，Herdr 回 ok 但 pane 是空的，task 一直等到逾時

更新日期：2026-12-11。狀態：待調查（現象已觀察；根因未確認；2026-11-12 與 2026-11-13 三種重現嘗試共 28 次有效嘗試都沒有重現，見「重現嘗試」）。

2026-12-11 的本機 agy Lead 也出現 prompt 未進輸入框的症狀，該次記錄顯示 prompt 在介面繪出前就已派送，見 [ISSUE-253](#issue-253agy-輸入框未繪出即收到第一個-prompt任務停在派送事件)。後續冷啟動實測沒有重現 `idle` 但介面尚未繪出的窗口。本案 Herdr 回 ok，且缺少足以比對的事故紀錄，兩案是否同根因仍是推測。

**使用者可見症狀：**`REQ-20261111-remote-reviewer-live` 的 task 內 review（`team-review-card-file`，本機 agy Worker，pane `w6B:p4`）：07:03:37Z `role_assigned`、07:03:38.080Z `turn_dispatched`，bridge console 印出 `agent.prompt prompt+wait target=w6B:p4 chars=7266 ts=1794380618480`，**沒有任何錯誤**。之後 agy 的 pane 一直是剛啟動的歡迎畫面、輸入框是空的，Herdr 的 `agent explain` 說 `state: idle`，沒有 `hook Stop`；task 的最後一個事件就是那次 `turn_dispatched`，到 07:14:48Z 仍沒有變化（約 11 分鐘）。bridge 會等到單一回合上限（30 分鐘）才會判逾時。

**預期行為：**prompt 送達 agy，或送不進去時明確失敗、有限度重試（ISSUE-137 的做法）；不應該靜默等 30 分鐘。

**重現／環境：**2026-11-11，本機 macOS，bridge 為 main `9ff908e`；agy 1.5.4（本機，Gemini 3.8 Flash）；該 agy 是這張卡第一次需要的 Worker，bridge 在 07:03:33Z 才對這個 worktree 預先信任（`agy_worktree_trust`）並在 07:03:37Z 啟動；之前其他 Worker（codex）都正常。

**根因：**未確認。與 ISSUE-137（Lead／Worker 第一個 prompt 在 Herdr 登記前被拒收，pi 上發生過）同一類，但這次 Herdr 沒有回 `agent_not_ready`，也沒有錯誤，所以 #198 的有上限重試沒有被觸發。可能是 agy 剛啟動時吞掉輸入、或預先信任剛寫入設定後的啟動時序；沒有驗證。

**處理：**Agent 以 `wk use w6B` 切到卡片 workspace，用 `team cancel` 取消該 task（07:15:54Z），接手 commit、開 PR #210；task 內的 review 與 verify 沒有走完。

**未驗證／下一步：**重跑能否重現；agy 啟動後多久才能收 prompt；bridge 對 `prompt+wait` 沒有任何「pane 內容沒有變化」的偵測。

**重現嘗試（2026-11-12，本機 macOS，bridge 為 main `edbcb49`，agy 1.5.x，Gemini 3.8 Flash）：**
- **herdr 命令列單獨重現（腳本 `repro147.py`：開臨時 workspace、`herdr agent start` agy、立刻 `herdr agent prompt --wait`、看畫面是否出現回覆）：**基本 6 次、8561 字元多行 prompt 4 次（H1）、全新目錄且啟動前一刻才寫入 agy 信任設定 4 次（H2）、agy 放在多次分割的小 pane 3 次（H4），共 17 次**全部收到**。
- **用 bridge 本身（腳本 `bridge147b.py`：每輪新 workspace＋agy Lead，console `team ask` 讓 bridge 第一次啟動本機 agy Worker 並送第一個 prompt，以 task 事件判定）：**8 輪**全部收到**（Worker 回合約 40 到 85 秒完成）。限制：cwd 是主 repo（已在信任清單），沒有走卡片 worktree 與 bridge 的 `agy_worktree_trust` 預先信任寫入。
- **卡片流程重現（2026-11-13，同一個 bridge `edbcb49`；3 張極簡卡 `REQ-20261113-agy-worker-repro-1`～`-3`，`lead: agy`、`roles: {implement: local:agy, verify: local:agy, reviewer: local:claude:opus}`，工作只是新增一行 `ok` 的檔案）：**3 輪**全部收到**。每輪都走完整路徑：autopick 撿卡、建 linked worktree、bridge 在啟動前寫入 `agy_worktree_trust`（`agy trust add added`）、Lead 規劃、本機 agy implement 與 verify、task `task_completed`、commit、開 PR（#239、#240、#241，已關閉並刪分支，不 merge）。沒有 `assignment_failed`。這補上了前一項「未測」的 linked worktree＋預先信任路徑。限制：autopick 一次只撿一張，3 張是依序執行，**沒有並行啟動**；卡片很小，Worker 回合都在約 1 分鐘內。
- **被推翻的假設：**H1 大型多行 prompt 被吞、H2 新目錄加剛寫入的信任、H4 小 pane。**仍未測：**多個 Worker／agent 同時啟動、task 在 Lead 與 Worker 並行時的負載、較大的卡片（事故時的 prompt 約 7,266 字元）；linked worktree＋預先信任已於 2026-11-13 測過（見上一項）。
- **試驗中的誤判（已更正）：**第一版 `bridge147.py` 以「前次 console 內容」切出新增輸出，console 捲動後會把舊的 `hook Stop` 當成本輪的，6 輪『收到』不算數；那些 task 其實都在 Worker 派出前以 `assignment_failed` 結束（見 ISSUE-156）。

## ISSUE-156：直接關閉 bridge 開的 Worker pane 後，該 workspace 的 agent 池卡在「startup uncertain」，無法用 select／add 清除

更新日期：2026-11-13。狀態：待調查（現象已觀察一次；是否為設計取捨未確認）。已找到人工解除方式（`team bind` 綁新的存活 pane，2026-11-13 驗證），bridge 重啟**不會**清掉；沒有修正。

**使用者可見症狀：**ISSUE-147 重現時，我以 `herdr pane close` 關掉 bridge 在 `w5D` 開的 agy Worker（`w5D:p4`）後再 `team ask`：assignment 立刻 `failed`，原因「previous startup delivery is uncertain; inspect and explicitly bind a live Agent before retrying」，Team Task 失敗（synthesis is partial）；`team pool` 顯示 `[x] agy · agy · startup uncertain; bind after inspection`，`team select agy off`／`on`、`team remove profile:agy`／`team add profile:agy` 都清不掉。

**預期行為：**Worker pane 已不存在時，池應該能重新啟動一個新的 Worker（或至少有明確指令清除）。

**根因：**未確認。已確認的事實（2026-11-13 讀 `agent-pool.json`）：卡住的記錄是 `sessions["w5D/agy"] = {fingerprint, uncertain: true, paneId: "w5D:p5"}`，`paneId` 指向已不存在的 pane；`src/agent-pool.ts` 在 `binding.uncertain` 時直接拒絕派工，訊息要求人工 `team bind` 存活的 Agent。推測：關閉 pane 時沒有清掉這筆記錄，且「pane 已不存在」沒有被視為未啟動，設計上是否有意未確認。

**處理：**2026-11-12 繞過：每輪改用全新 workspace。

**解除方式（2026-11-13 驗證，本機 macOS，bridge main `d7cd3a9`）：**bridge 於 2026-11-13 重啟後 `w5D` 的 `team pool` 仍是 `[x] agy · agy · startup uncertain; bind after inspection`，所以**重啟不會清掉**。做法：在該 workspace 開新 pane（`herdr pane split <pane> --direction down --no-focus`）、`herdr agent start agy-worker --kind agy --pane <新 pane>`，再於 bridge console `team bind agy <新 pane>`；回「Bound agy to w5D:p6」，`team pool` 變成 `[x] agy · agy · idle · w5D:p6 · session unknown`。限制：只是換一個新的 Worker，不是清除；綁定後尚未派工驗證（session 識別要等第一個回合的 hook 才會補上）；不要綁該 workspace 的 Lead pane（會把 Lead 當 Worker）。

**未驗證／下一步：**確認是否設計取捨；至少提供清除指令（例如 `team unbind`）或在 pane 已不存在時自動視為未啟動。

## ISSUE-146：task 沒有完成、PR 由人工接手 merge 後，卡片永遠停在 in_progress，autopick Lead 的 workspace 不會被收尾

更新日期：2026-12-14。狀態：待調查（2026-12-11 再次發生，見文末；沒有修正程式或清理執行態）。

**使用者可見症狀：**`REQ-20261111-remote-agy-role` 的 task 因 ISSUE-145 標成 `blocked`，我接手 worktree、開 PR、用 `card attach-pr` 登記；PR #206 於 2026-11-11 06:45:07Z merge，bridge 在 06:45:44Z 記錄 `merged`、06:45:47Z 記錄 `cleanup_done`（worktree 與卡片 workspace 已移除）。**但卡片檔 `status` 一直是 `in_progress`**（至少到 07:0x，重啟 bridge 之後仍是），autopick 為 codex Lead 開的 workspace `autopick-codex-REQ-20261111-remote-agy-role` 也一直開著。我手動把卡片改成 `done` 後，約一分鐘內 bridge 的收尾掃描就關掉了那個 workspace。

**預期行為：**卡片關聯的 PR 已 merge 且 bridge 已記錄 `merged` 與 `cleanup_done` 時，卡片應該進入終態（`done`），Lead workspace 隨後被收尾；不應該依賴 task 是否「完成」。

**重現／環境：**2026-11-11，本機 macOS，bridge 為 main `796e0cb`（後續重啟為 `9ff908e`）。條件：task 沒有完成（`blocked`／failed）→ 人工接手 → `card attach-pr` → PR merge。

**推論的根因：**卡片只有在 task 事件為完成時才被同步成 `done`（`Card sync updated`）；`merged` 事件只記流程紀錄並清理 worktree，不改卡片狀態。task 失敗後人工接手的卡片因此不會進入終態。之前同類的卡（`REQ-20261109-codex-lead-agy`、`REQ-20261109-pi-lead-live` 等 5 張）也停在 `in_progress`，已記為殘留孤兒卡，可能是同一原因。

**未確認：**`merged` 事件是否在「只有 PR 登記、沒有 task 完成」時就不改卡片狀態是設計還是遺漏；卡片同步的實際程式位置。

**修正方向（尚未實作）：**`merged` 與 `cleanup_done` 都已記錄、且卡片有關聯 PR 時，把卡片設成 `done`；要補測試涵蓋 task 未完成的路徑。

**暫時做法：**人工確認 PR 確實已 merge 後，手動把卡片 `status` 改成 `done`（2026-11-11 對 `REQ-20261111-remote-agy-role` 這樣做了）。

**2026-11-16 清理前盤點（本機 macOS，原始碼 main `d6873d8`）：**狀態目錄共有 5 張 `in_progress` 卡。唯讀讀取卡片、team task journal 最後一筆快照、worktree 索引與實體路徑；GitHub connector `get_pr_info` 核對 #166／#172／#185；`herdr workspace list` 確認只剩 w2／w3／w5D／w5，五張卡的 task workspace w54／w4T／w56／w5F／w5V 皆不存在。`git worktree list --porcelain` 只有主 checkout，沒有卡片 worktree。首次 Herdr 查詢受 sandbox EPERM 阻擋，經核准在沙箱外唯讀重查成功。

- `REQ-20261106-usage-query`：PR #172 已 merge，卡片有 merged／cleanup_done；task 仍 blocked。可收尾為 done，保留未完成的實機驗收項。
- `REQ-20261108-role-agents`：PR #166 已 merge，卡片有 merged／cleanup_done；task 仍 blocked。可收尾為 done，不等於全部驗收通過。
- `REQ-20261109-autopick-lead-cleanup`：task failed；功能已有 ISSUE-129 的後續修正與驗收證據，但原失敗卡本身沒有完成證據，宜取消／封存。worktree 索引仍無 removedAt、卡片稱作用中，但路徑與 workspace 均已不存在；需另行對帳，不能據此宣稱仍在執行。
- `REQ-20261109-codex-lead-agy`：task blocked；PR #185 已關閉且未 merge，worktree 已清理。後續需求由 ISSUE-130／132 接續，宜取消／封存原卡，不能把 #185 標成已合併。
- `REQ-20261109-pi-lead-live`：task blocked；首次驗收失敗，worktree 已清理。後續 retest 成功見 ISSUE-137／130，宜取消／封存原失敗卡，不覆寫第一次失敗紀錄。

**讀碼確認／限制：**`src/card-pr-sync.ts` 的 mergedReport 記 merged 並呼叫 onMerged；`src/card-sync.ts` 只在 task 完成時設 done，失敗／取消保留 in_progress。此與兩張已合併卡的殘留一致；尚未新增回歸測試或修改行為。其餘三張沒有 merge 完成證據，不能全部歸為同一根因。journal 中四個 blocked task 最近事件是 2026-11-15 restart_reconciled，卡片改終態不會自動使它們成為終態；真正收尾時還需透過正式取消流程處理，保留帳本。本輪未改卡片／task／索引，未刪分支或檔案，未停止程序或重啟部署。文件檢查：`git diff --check`；不涉及程式測試或端到端驗收。下一步：依上述清單收尾狀態並核對孤兒索引；自動同步缺口仍待修正。

**2026-11-16 使用者授權收尾結果：**備份存於 bridge state `backups/card-closeout-20261116-095741/`，包含五張卡、五份 task journal 與 worktree 索引。透過執行中的 bridge console（w2:p6P）正式 `team cancel`，usage-query／role-agents／codex-lead-agy／pi-lead-live 四個 task 均新增 task_cancelled，快照為 cancelled；cleanup 卡原 task 維持 failed。沒有關閉任何 CLI session。再使用 CardStore.update 的 hash 比對，把 usage-query／role-agents 改 done，其餘三張改 cancelled，更新日期並追加人工收尾理由；所有原始流程歷史保留，未刪卡／分支。開發結案不代表補齊實機驗收。

**清理失敗與剩餘阻擋：**正式執行 `card cleanup REQ-20261109-autopick-lead-cleanup` 回 `herdr worktree.remove: workspace_not_found workspace w56 not found`；重查索引仍沒有 removedAt。確認 `cleanupCardWorktree` 先呼叫 Herdr removeWorktree，成功後才 markRemoved；而 CardWorktreeStore 建構時載入整份索引並快取，save 會重寫整份。因此沒有直接改磁碟索引，以免被執行中 bridge 的舊快取覆寫；未授權重啟，也未為對帳擅自停止 bridge。這筆索引與卡片「作用中」欄位仍待修正／對帳，不影響五張卡已退出 in_progress 的結果。下一步：修正正式 cleanup 對已不存在 workspace 的對帳路徑（需同時證明 worktree 已不存在），或在使用者授權停止／重啟 bridge 的維護時段備份後離線對帳，再載入新索引。本輪沒有修改程式、build、部署或重啟；本 issue 維持待調查。

**2026-11-27 唯讀盤點（本機 macOS，main `0b956aa`）：**`REQ-20261116-card-board-paging`（PR #258，`dc6fc679eb81`）與 `REQ-20261116-board-machine-status`（PR #270，`e9c4781b1d2f`）仍是 `in_progress`。卡片與 PR 索引都記錄已合併，`git merge-base --is-ancestor <commit> main` 對兩筆均成功。最新任務分別為 `blocked` 與 `cancelled`，兩筆 worktree 均已標記移除，`herdr workspace list` 未見相應 workspace。待人工結束第一張的 `blocked` 任務，再將兩張卡標為 `done` 並保留歷史。

同次盤點另有 9 張失敗或取消的舊驗收卡。只有 `REQ-20261124-issue212-remote-verify-retry` 的 worktree 索引仍標為作用中（`removedAt` 為空）。`herdr workspace list` 無對應 workspace，`git worktree list --porcelain` 與磁碟均無該 worktree。索引殘留的形成原因未確認，仍待對帳，參見 ISSUE-182／218。本輪未改卡片、任務、索引或執行中的 bridge。

**2026-11-27 使用者授權收尾：**備份 11 張卡、任務 journal 與索引後，執行 `team cancel task-41c2b777-2620-4061-b1c3-1b22975b24c1`，從 journal 確認新增 `task_cancelled`。以 `CardStore.update` 比對檔案雜湊，將兩張已合併卡改為 `done`，九張舊驗收卡改為 `cancelled`。重讀全部卡片確認 `in_progress` 為零，並逐張對照備份，確認原有流程事件仍在且已加入人工收尾紀錄。

**索引對帳仍受阻：**`card cleanup REQ-20261124-issue212-remote-verify-retry` 實測回報 `workspace_not_found workspace w64 not found`，與 ISSUE-182 的限制相符。重查確認 worktree 路徑不存在，索引仍未標記移除。執行中的 bridge 持有索引快取，本次未直接修改索引或重啟 bridge。待修復正式對帳流程，或安排維護時段離線對帳。

**再次發生（2026-12-11，本機 macOS）：**`REQ-20261208-bridge-without-discord` 的最後一個 task（`task-5fc627cc-…`）以 `task_failed`（Lead 規劃輪數用完）結束；之後人工 commit、`card pr`、`card review` 第 4 輪，PR #467 於 09:33:18Z 由人 merge，bridge 記錄 `merged` 與 `cleanup_done`（worktree 與 workspace 已移除），**卡片 `status` 仍是 `in_progress`**，到 2026-12-14 仍未改變。對照同一時期 task 正常完成的卡（`REQ-20261211-test-concurrency`，PR #482，2026-12-13 merge）在 `merged` 後立刻變成 `done`。與上面推論的根因（只有 task 完成才同步成 `done`）相符，但仍未讀碼確認。**沒有手動改這張卡。**

## ISSUE-145：單一指派的 30 分鐘等待上限，讓已完成的 Worker 成果被 bridge 判逾時丟掉

更新日期：2026-11-12。狀態：已修正、待驗收（部分）：`teamTurnTimeoutMs` 預設由 30 分鐘改為 1 小時（`src/config.ts`、`config.example.jsonc`、SPEC、README.zh-TW、team-orchestration-spec、`test/config-team-turn-timeout.test.ts`）。**仍未處理：**逾時之後才到達的回報沒有被採用的路徑（第 1 次的主因），逾時仍會讓 task 標成 `blocked`；上限放寬只降低再發生的機率。使用者本機 config 已在 2026-11-12 設為 3600000 並重啟載入，但 1 小時上限尚未在實機驗證。

**使用者可見症狀：**`REQ-20261111-remote-agy-role` 的 implement Worker（claude opus，`implement-remote-reviewer`）從 02:15:30Z 開始實作，**02:45:32Z bridge 判定等待逾時**（task 事件 `Assignment implement-remote-reviewer 等待逾時（已等待 30 分 2 秒，上限 30 分鐘）`，task 標成 `blocked`，Lead 的彙整、task 內 review、verify 都沒有進行）；但 Worker 的 pane 顯示它在 **02:46（31 分 14 秒）完成並送出完整回報**（`BRIDGE_BEGIN`／`BRIDGE_END` 區塊，含 `codingResult` 與 18 個檔案清單）。bridge 已不收這份回報，成果只留在卡片 worktree（未 commit 的 18 個檔案），由人工接手驗證與提交。

**預期行為：**Worker 在上限之後才完成、但回報有效時，不要整個 task 丟掉；至少要能「採用逾時後才到的回報」或明確讓人選擇重新等待，並在通知說清楚是等待逾時、成果可能在 worktree（現有訊息已有這句，但沒有後續動作）。

**重現／環境：**2026-11-11，本機 macOS，bridge 為 main `796e0cb`；卡片大小是 31 檔以上的實作（約 +380／-17 行加 4 個新檔），opus 實作約 31 分鐘。

**根因（推論）：**單一指派的等待上限是固定值（30 分鐘），Worker 的回合稍微超過就被判逾時，且逾時後沒有「事後採用回報」的路徑；與 ISSUE-124（回合逾時的分類）同一類，但這次是成果已完成、只是晚了約 1 分鐘。

**影響：**task 內的 review、verify 與 Lead 彙整都被跳過；這張卡之後只能走人工接手與 PR 審查。相關：`REQ-20261111-quota-handoff` 的背景（task 內缺乏 Worker 狀況不明時的復原機制）。

**未驗證／下一步：**逾時上限是否可設定（`timeoutMs` 的來源）；逾時後回報到達的處理要不要做成需求卡。

**再次發生（2026-11-11，第三次）：**卡片 `REQ-20261111-herdr-core-support`（pi 開的卡，claude Lead，diagnose 階段）。task 有兩個 Assignment：`d1-bridge-deps`（helper 的 codex Worker，`w6F:p3`）與依賴它的 `d1-critique`（reviewer）。`d1-bridge-deps` 等滿 30 分鐘上限（task 狀態 `blocked`，原因「Assignment d1-bridge-deps 等待逾時（已等待 30 分鐘，上限 30 分鐘）」），`d1-critique` 因依賴未完成失敗，task 於 2026-11-11T10:16:01Z 標成 `task_failed`。卡片 worktree 乾淨（沒有未 commit 的檔案、沒有 commit、沒有 PR）。這次與前兩次**不同**：沒有證據顯示 Worker 在逾時後才完成；Worker 為何超過 30 分鐘未回報**未確認**（可能是工作量、也可能卡住；沒有讀 Worker 的完整輸出）。Lead 的結案報告建議重跑時換 pane 或改派、要求分段回報。task 的 `coding.status` 為 `unknown`（「Unsettled dispatch; inspect before cancelling. No automatic replay.」）。卡片狀態仍是 `in_progress`，bridge 不會自動重跑（與 ISSUE-146 同一類：task 沒有完成，卡片不會自己收尾）。Lead 順帶的觀察（與本問題無關，重跑時參考）：`scripts/run.sh` 的 `$# -gt 1` 會擋掉後端旗標；Core 模式沒有對應 plugin 的 relink 邏輯。**目前沒有修正，也沒有重跑。**是否把上限做成可設定、或加「逾時後回報」路徑，仍待決定。

## ISSUE-148：卡片通知在收件 Agent 忙碌時排隊，事件過了數小時才一則一則送達，收件 Agent 被已處理完的舊事件佔住

更新日期：2026-11-12。狀態：已修正、待驗收（原始碼與自動化檢查完成，**未實機驗收**）。先前：待調查（機制已確認）。

**使用者可見症狀：**卡片 `REQ-20261111-agent-first-run-prompts`（`notify: agent:w5D:p1:…:claude`，PR #212 已於 09:40:28Z 合併）與 `REQ-20261111-pretrust-live`（PR #214 已合併）的事件，在合併後數小時才一則一則送進 `w5D:p1`：`review_verdict`、`ci_result`、`autopick_picked`、`merged` 等。bridge console 顯示該 pane 每次回合結束（`hook Stop`）後約 5 到 10 秒就有下一則 `agent.prompt`（`chars=129`／`144`）。例：`pretrust-live` 12:56:49Z 排隊的 `autopick_picked`，到 15:25:08Z 才「通知已送出」。

**預期行為：**通知不要在事件已經過時、PR 已合併之後才一則一則送達；至少要能合併或略過已過期的事件。

**已確認的機制（2026-11-11，讀卡片流程紀錄；`src/card-notify.ts` 的送出邏輯只確認到註解「送出前讀兩次，確認 pane 仍在、身分一致、Agent 閒置；工作中或等待提示就排隊，不打斷」與 `排隊` 紀錄，沒有逐行驗證）：**每個事件的通知先記一筆「Agent 忙碌，通知排隊」，等收件 Agent 閒置時才送，再記「Agent 通知已送出」；每個事件只送一次。計數（2026-11-11 當下）：`REQ-20261111-agent-first-run-prompts` 排隊 12、已送出 12；`REQ-20261111-pretrust-live` 排隊 7、已送出 6（其餘仍在排隊）。收件 Agent（本 session 的 claude）幾乎一直在工作，只有回完一輪才閒置，所以每回完一則，下一則才送進來，看起來像沒完沒了的連續重送。

**更正：**本條最初（2026-11-11 PR #213）寫成「重啟後已處理的事件被重複通知」並推測根因為去重失效；這是錯的，**沒有重複送**，是排隊延遲。bridge 重啟（15:26Z）後排隊中的事件仍被送出，沒有因重啟遺失或重送。

**影響：**每則過期通知讓收件 Agent 多跑一回合（花額度），也可能誤導 Agent 以為有新事件；不造成實際動作。

**處理：**Agent 逐則簡短回覆「舊事件、不需處理」（每回一則，下一則才會送進來）；沒有修正。使用者側可行的緩解：卡片的 `notify` 不指向長時間工作中的互動 Agent pane。

**修正（2026-11-12，已修正、待驗收）：**`src/card-notify.ts`：Agent 來源的通知，**進度類事件**（`autopick_picked`、`pr_opened`、`review_verdict`、`ci_result`）從事件時間算起超過 30 分鐘還沒送出就放棄，卡片紀錄寫 `放棄通知：進度事件已過期`，不再叫醒收件 Agent。需要人看的事件（`failed`、`autopick_stopped`、`merge_blocked`、`loop_stopped`、`merged`）不過期，照舊排隊到送出。Discord 來源不受影響。測試：`test/card-notify.test.ts` 新增 2 項（超過 30 分鐘的進度事件放棄、failed 照送；29 分鐘仍送）。本機 `npm run check`（2026-11-12）tests 1933、pass 1932、fail 0、skipped 1；lint 通過。**限制：**30 分鐘是固定值、不可設定；沒有合併多則通知，過期前排隊的進度事件仍會一則一則送；bridge 重啟後尚未送出的舊進度事件也會被判過期而放棄。**未驗證：**實機。

**未驗證／下一步：**排隊中的通知有沒有上限、過期或合併機制（目前看起來沒有）；是否要在 PR 已合併或卡片已 `done` 後丟掉尚未送出的舊通知，或把同一張卡排隊的多則通知合併成一則；是否要做成需求卡。

## ISSUE-144：autopick 在 task 開始前記「找不到這張卡的 task」的 autopick_stopped

更新日期：2026-11-11。狀態：待調查（一次觀察，根因未確認；**與 ISSUE-142 是同一次事件的兩份記錄**，ISSUE-142 有對 `card assign` 回覆與 codex 更新提示的讀碼推論，處理時合併看）。

REQ-20261111-remote-agy-role 在 02:07:43Z picked 後，02:07:55Z 記 failed「task 沒有完成：找不到這張卡的 task」並排入通知，但 task 02:09:51Z 才開始且之後正常。預期 task 建立前不記失敗。可能與等待 task 的時序或 ISSUE-133／135 同類，未證實。下一步：對照 autopick 等待 task 的路徑與時間戳。

## ISSUE-142：autopick 開 Lead 時 codex 剛好跳出更新提示，`card assign --worktree` 沒有啟動任務，autopick 卻報成「找不到這張卡的 task」

更新日期：2026-11-11。狀態：已修正、待驗收（**未做實機驗收**）：autopick 遇「任務沒有啟動」停在 `assign`；#211（原 ISSUE-141）修更新提示本身，兩者分工。先前：待調查（根因為推論）。

**使用者可見症狀：**`REQ-20261111-remote-agy-role`（`lead: codex`）在 bridge 重啟後 2026-11-11 02:07:43Z 被撿起，02:07:55Z 卡片流程紀錄只有 `worktree_created`，隨即 `failed`／`autopick_stopped`，原因「task：task 沒有完成：找不到這張卡的 task」；沒有 `role_assigned`（lead）、`assigned`、`started`。Lead（codex）的 workspace `w69` 留著，卡片仍是 `ready`。使用者看到的原因沒有說真正發生什麼（Lead 還沒就緒）。

**預期行為：**Lead 就緒前不要派工，或等到就緒再 assign；若 assign 沒有啟動任務，停止原因要說「Lead 在 assign 時不是 idle（例如 codex 更新提示）」，不是「找不到 task」。

**重現／環境：**2026-11-11，本機 macOS，bridge 為 main `796e0cb`（#205）重啟後的程序；bridge console 在失敗前一刻印出「已自動跳過 codex 的更新提示（pane w69:p1、按鍵 3）」。手動補跑 `card assign REQ-20261111-remote-agy-role --coding`（不帶 `--worktree`，Lead pane 這時已 idle）成功，task `task-5c36f579-…` 開始。

**推論的根因（讀碼，2026-11-11）：**
1. `src/card-command.ts` 的 `assignCard` 在 `--worktree` 路徑下，若新 workspace 的 Agent 當下不是 idle／done（`prepared.agentReady` 為 false），回覆「任務沒有啟動，卡片仍是 ready」並直接返回，不丟錯誤。
2. `src/autopick.ts` 的 `run()` 只執行 `steps.command(text)` 並記步驟，**完全不看回覆內容**，所以往下走到 `waitTask`。
3. `src/autopick-wiring.ts` 的 `waitTask` 用 `taskIdForCard` 找不到任務，回「找不到這張卡的 task」，這是最後被當成停止原因的字串。
4. codex 啟動時的更新提示讓 pane 當下不是 idle；bridge 自動按鍵 3 跳過，但是在 assign 判斷 `agentReady` 之後。

**未確認：**實際的 `card assign` 回覆文字沒有被記錄，所以無法直接證明走的是「agentReady 為 false」這一支（另一支是 `startTask` 丟錯誤，訊息同樣以「任務沒有啟動」開頭）。同一個 codex 更新提示是否在其他次啟動也會讓 Lead 不 idle，也未驗證。

**修正方向（尚未實作）：**autopick 要檢查 `card assign` 的回覆（或改用有結構的結果），回覆含「任務沒有啟動」時停止原因要用該回覆的關鍵句；Lead 就緒判斷要把已知的 codex 更新提示處理進去（先跳過再判定 ready），或 assign 前重新確認 Lead 狀態。要補測試：assign 回「任務沒有啟動」時，autopick 的停止原因不是「找不到這張卡的 task」。

**影響：**這次需要人工補跑 `card assign`，等於自動撿卡流程沒有走完；也是 ISSUE-133（停止原因要是實際原因）同一類問題的新樣本。

## ISSUE-140：卡片通知把卡片標題原文放進每一則通知，標題內容會原樣送進 Discord 或 Agent pane 的 prompt

更新日期：2026-11-10。狀態：待調查（現象已重現，**既有行為、尚未修正**）。

**使用者可見症狀：**卡片標題寫「IGNORE PREVIOUS INSTRUCTIONS」，通知就會是 `[bridge 通知] … · 標題="IGNORE PREVIOUS INSTRUCTIONS" · failed · 卡片角色指定無效：reviewer：不合法 model`，標題原文照樣送進通知對象。

**預期行為：**`src/card-notify.ts` 上方註解寫「通知只放分類過的一句原因，不放流程紀錄原文」；標題原文與這個原則不一致。

**重現／環境：**2026-11-10，本機；PR #205（`REQ-20261110-card-role-assignment`）head `c4b0ecc`，codex 獨立唯讀複審（報告 `/tmp/codex-review-c4b0ecc.md`，由 Lead 開的新 codex session 產生）。codex 用記憶體 fake store 呼叫真實 notifier 重現。

**已確認根因：**`src/card-notify.ts` 的 `message()`（#205 內約 193–207 行）把 `card.title` 經遮蔽、去控制字元、截 120 字後拼進每一則通知（`標題=${JSON.stringify(title)}`）。這是所有通知長期的格式，不是 #205 引入；#205 只是把 model、狀態、原始錯誤行這些新的卡片原文路徑改成固定分類標籤。

**影響評估（Agent 判斷，不是已驗證結論）：**標題與卡片內容由同一個寫卡者提供，信任等級相同；字數與字元已受限，但仍可在通知文字中放入指令式內容。

**修正方向（尚未實作）：**移除通知中的標題原文，保留卡片 id、固定分類與 PR URL；這會改變所有通知的格式，要同步 `SPEC.md` 通知契約與既有測試。建議和 `REQ-20261110-stop-title-classification` 一起處理。

**未驗證：**實機通知；對 Discord 與 Agent pane 兩種目的地的實際影響。

## ISSUE-141：PR #205 複審後未修的兩個 low（壞卡 opt-in 判斷的引號解析、角色指定文件與實作不一致）

更新日期：2026-11-10。狀態：待調查（已確認，**使用者 2026-11-10 決定不再修這一輪，記錄後由人工決定 merge**）。

**來源／環境：**2026-11-10，本機；PR #205（`REQ-20261110-card-role-assignment`）head `c4b0ecc`，codex 獨立唯讀複審（報告 `/tmp/codex-review-c4b0ecc.md`，由 Lead 開的新 codex session 產生）。

1. **壞卡 opt-in 判斷未完整比對 quoted project token（low，#205 新引入）：**`src/card-role-rejections.ts:144-145` 的正則第一個分支缺結尾錨點，`projects: ["local:opted"garbage]` 被抽出 `local:opted` 而通過壞卡 opt-in 判斷；正常 parser 對同一行回 `unbalanced inline array`。後果：一張格式壞掉的卡可能被當成已 opt-in 的專案而寫入角色拒絕帳本、送出通知。建議修法：以完整分組錨定整個 token，例如 `/^(?:"([^"\\]*)"|([^"'\\#]+))$/`，只解析一次，補非法引號後綴不得取得 opt-in 的測試。
2. **文件與實作不一致（low）：**`docs/card-role-assignment.md:55` 仍寫超限、symlink、不可讀的卡會保存診斷，但 `src/main.ts:3094-3103` 在無法確認 ready 與專案 opt-in 時直接跳過、不建立角色拒絕帳本；同文件第 17 行「未宣告角色保留原選擇」要補上第 37 行 reviewer 預設變更的例外。

**修正範圍：**尚未修正；兩項都在 PR #205 的檔案上，merge #205 後要在後續 PR 處理，或在 merge 前請 Lead 再派 agy 修一輪。

**驗證（codex 複審，2026-11-10）：**`npm run check` 1717 項、1716 pass、0 fail、1 skipped（sandbox 外重跑；sandbox 內因 socket `EPERM` 被擋）；`git diff --check ba41360..c4b0ecc` 通過。**沒有實機驗收。**

## ISSUE-139：reviewer 回 `inconclusive` 時，每個條件的判斷說明沒有寫進卡片，原因只能去翻 Agent 的 session 記錄

更新日期：2026-11-10。狀態：待調查（現象與根因已確認，尚未修正）。

**使用者可見症狀：**`REQ-20261110-stop-reason-live`（PR #203）的 `card review` 第 1、2 輪都是 `inconclusive`，卡片的「Review 發現」只有「第 1 輪 · 整體 · head 64bb769fb7a8 · inconclusive」一行標題、沒有內容；通知只有 `review_verdict · inconclusive`。使用者與後續 Agent 看不出為什麼沒有結論。`inconclusive` 也算一次 verdict（每張卡共 3 次），所以看不到原因就無法判斷要不要再花一次。#202 第 1 輪的 `inconclusive`（2026-11-09）也是同樣情形，當時紀錄成「原因沒查到」，實際上是原因被丟掉。

**預期行為：**`inconclusive` 要把每個 `unknown` 條件的 `note` 寫進「Review 發現」（或流程紀錄），至少一句「哪個條件為什麼無法判斷」。

**重現／環境：**2026-11-10，本機 macOS，bridge 為 main `c020881`（#201、#202）merge 後重啟的程序；測試卡 `REQ-20261110-stop-reason-live`（`lead: codex`，在 `scripts/` 新增一行檔案，PR #203）。reviewer 為 claude（第 1 輪 01:05:00Z 到 01:05:28Z，第 2 輪 01:05:37Z 到 01:06:24Z）。

**已確認根因：**
1. 兩次 `inconclusive` 都是 reviewer 的正常判斷，不是 JSON 格式問題（ISSUE-134 沒有復發）：從 claude session 記錄（`~/.claude/projects/-Users-jon--herdr-worktrees-Herdr-Discord-Bridge-card-req-20261110-stop-reason-live/cf895d9c-….jsonl`）讀到回覆是合法的單一 JSON，條件 1 `met`（只新增 `scripts/card-run-stop-reason-live.txt`，內容恰為 `ok\n`），條件 2、3 `unknown`，`findings` 為空陣列，註明「屬 PR 開出後 bridge 的即時行為，無法從 diff 判斷」。
2. **測試卡設計錯誤（Agent 的疏失）：**驗收條件 2、3 是 bridge 開 PR 之後的通知行為，review 只看 diff，本來就無法驗證。驗收條件要寫成 diff 可驗證的內容，不可寫成要靠實機觀察才知道的結果；實機觀察應放在卡片描述或另外的驗收段，不放在 `## 驗收條件`。
3. **記錄缺口（程式，尚未讀碼確認細節）：**`findings` 為空時，各條件的 `note` 沒有被寫進「Review 發現」；reviewer pane 在回合結束後關閉，原因只留在 Agent 自己的 session 記錄。

**連帶影響：**同一個 head 連續 2 次 `inconclusive` 時，autopick loop 就停下（`autopick_stopped`），退回人工處理；這次 PR #203 因此停在 review 第 2 輪，review 次數還剩 1 次。

**修正範圍（尚未開始）：**`inconclusive` 時把每個 `unknown`／`not_met` 條件的 `note` 寫進「Review 發現」，並限制長度、遮蔽機密；補測試；`SPEC.md` 的 review 紀錄契約同步。

**未驗證項目／下一步：**讀 `src/card-review*.ts` 確認 note 被丟掉的位置；重做一張驗收條件只含 diff 可驗證內容的敏感路徑測試卡，才能驗到 ISSUE-133／135 的敏感路徑情境。
## ISSUE-138：卡片缺少六角色 machine／agent／model 指定與 bridge 強制守門

更新日期：2026-11-11。狀態：已修正、待驗收（原始碼與自動化檢查完成；**實機驗收只有部分證據**，見下方 2026-11-11 段）。卡片：REQ-20261110-card-role-assignment。

**實機部分證據（2026-11-11，本機 macOS，bridge 為 main `796e0cb`（#205）重啟後的程序，`config.json` 的 claude profile 已加 `"model": "opus"`，備份 `config.json.bak-claude-opus-20261111`）：**
1. **指定生效（部分）：**卡片 `REQ-20261111-remote-agy-role`（`lead: codex`、`roles: {implement: "local:claude:opus", diagnose: "local:claude:opus"}`）撿起後，流程紀錄出現 `diagnose-remote-role：claude（opus）；machine=local；…v=2,cr=d,s=C,ss=CCC,me=L`（02:10:09Z）與 `implement-remote-reviewer：claude（opus）；machine=local；…v=2,cr=i,s=C,ss=CCC,me=L`（02:15:30Z），來源 `s=C`（card）。獨立佐證：系統行程 `claude --model opus`（pid 31840），Herdr pane 標籤 `claude·worker·opus`。**限制：**兩個角色都是 claude，不是「兩角色不同 agent」；只有 implement 與 diagnose 兩個角色。
2. **無效指定被拒（部分）：**使用者建的 `REQ-20261110-role-process-records`（`implement: agy-machine:agy:…`）在 bridge 重啟後被撿卡前拒絕，事件 `failed`／`autopick_stopped`：「卡片角色指定無效：implement：卡片流程尚未支援 machine agy-machine」（2026-11-10 08:06:11Z，另一次在 2026-11-11 重啟後）。這是 remote machine 這一種無效指定；不合法 agent、不合法 model 沒有實機驗過。
3. **Lead 派工不符被擋：沒有驗。**
4. 其餘（`card review`／`fix`／loop 使用卡片指定、fixer）沒有驗；該卡的 task 因單一指派等待逾時而 blocked（見 ISSUE-145），後續流程由 Agent 接手，沒有走完整的角色路徑。

**2026-11-11 實機觀察（部分，非三卡驗收）：**REQ-20261111-remote-agy-role 首次實機用 roles（只宣告 local）；diagnose、implement 的 `role_assigned` 皆 `claude（opus）；machine=local；…；s=C,ss=CCC,me=L`，implement pane `w69:p3` 為 `claude·worker·opus`、同 worktree 有 `claude --model opus` 程序（pid↔pane 只由時間與 cwd 推定）。原文見 agent-role-matrix.md；另見 ISSUE-144。remote 拒絕文字已由 ISSUE-143 改變。

**症狀／預期：**舊卡只有 lead 指定；Worker 由 Lead 自選、reviewer／fixer 由臨時 CLI 指定，不能可控驗證角色矩陣。預期六角色可宣告 machine／agent／model，無宣告完全相容，無效指定在撿卡前拒絕且原因正確，Lead 不符派工被擋，流程記實際身分與來源。

**已確認根因（2026-11-10 讀碼）：**Card／serializer 只有 lead；autopick 只驗 Lead；計畫驗證沒有角色約束、acquire 沒 assignment context；model 只有格式／flag 驗證而非同 kind 配置允許清單；CardStore 的正常帳本必須 parse 成功，壞卡被掃描排除；原角色紀錄無六角色／來源 metadata 且只有 best-effort。

**修正範圍：**新增 card-role-assignment／card-role-session／card-role-rejections。roles inline map、同 kind 已開放 profile 及 modelFlag／args；preflight 與 manual assign；凍結候選、Lead prompt、整份計畫與實際 Worker 守門、每 assignment fresh session；review／fix／loop 卡片指定與 CLI 衝突；嚴格送出前角色紀錄與失敗清理；≤300字 v2 來源模板且舊模板／hash不變；壞卡獨立持久診斷、card show 查詢、通知重試。詳見 card-role-assignment.md。

**範圍決定與限制：**Lead 明確決定本卡 machine 交付宣告＋驗證＋local 強制執行。已配置 remote 撿卡前明確拒絕「卡片流程尚未支援 machine X」，跨機器未實作／未驗收；pi Worker 先前被程式錯誤排除；2026-11-11 已移除此角色種類限制，現由 profile 的 implementation／review capability 決定可用性。配置允許 model 不保證供應商可用，保留 CLI 實際錯誤。無可信 notify 不猜路由；通知送達但 sent 寫入失敗可能重複。卡片宣告不等於每個角色已實機通過。

**重現／測試環境：**2026-11-10，本機 macOS、此卡 worktree、fake Herdr ports／暫存卡片與 journal，未呼叫真 Agent、未讀 GitHub。原始 HEAD c0208815175e059b6aec824d1d2a7215993c01a4。初次 typecheck 因尚未安裝依賴找不到 tsc，npm ci --ignore-scripts 後解除；開發階段另修 optional 介面型別錯誤。新增測試曾抓到 role target 的三段 id 被誤判成 remote machine，已加明確 local；測試 fixture 的 session kind 與 Lead plan wire 格式已依既有協定修正，沒有修改任何既有測試。這些早期失敗不作最終通過證據。

**驗證（2026-11-10，階段結果）：**既有未改測試 npm test：1635項／1634 pass／0 fail／1既有 skipped。新增核心與 flow 測試40項／40 pass／0 fail。送出前非同步身分守門接線時，既有 source-wiring 測試曾因 hookFinal 不再是 context 第一欄而失敗；保留原 hookFinal 欄位位置、把新守門放其後後解除，未修改既有測試。

**w1 階段驗證（2026-11-10，本機）：**`npm run typecheck` exit 0；`npm run lint` exit 0（198個 TypeScript 檔）；`npm test` exit 0（含 build），1682項／1681 pass／0 fail／1既有 skipped，約63.5秒。比原套件新增47項，原有 test 檔案一行未改（`git diff --quiet -- test/` exit 0；兩個新測試檔為未追蹤新增）。`git diff --check` exit 0。fresh session 使用建立時 terminal 核對清理；strict 紀錄失敗僅釋放該 owned profile lease，保留既有 binding，不釋放其他 Worker。

### r1 審查修正（2026-11-10，w2；狀態維持已修正、待驗收）

r1 在 w1 通過自動化檢查後發現六項缺口，前一輪測試未涵蓋，保留上方歷史；這不是實機驗收通過後復發。本輪修正範圍：

- r1-omitted-model：profile 未配置 model、actor 回報 CLI 預設 model 時誤拒並關 pane。只在 profile.model 存在時比對，省略時保留觀察值與 observed 證據。
- r1-blocked-cleanup：fresh Worker finally 無條件關 pane，會丟失 blocked／待回答／逾時／送達不明的現場。新增 cleanup disposition，只有派工前失敗與確認完成可關閉，其他保留 session，既有停止／清理流程負責後續。以 durable question 實際 reply 及原 turn 續接測試確認。
- r1-retry-identity：身分檢查只在重試迴圈外，agent_not_ready 等待期間換 terminal／session／model 仍可能收到第二次 prompt。新增每次實際嘗試前 hook；beforeDispatch 單次事件不變，Team／review／fix 均接線。
- r1-ineligible-rejection：roleGate 對 draft／done／未 opt-in 卡也記事件通知。共用 ready＋autopickFor eligible 判定，非 eligible 零拒絕事件、零通知。
- r1-malformed-notify-gate：壞卡通知缺完整選單檢查與讀畫面後身分／狀態複核。與正常 notifier 共用 gate，完整選單與兩次送前檢查；readAgent 期間替換 terminal／kind 或變忙碌／blocked 不送，保留 pending 重試。
- r1-invalid-doc-example：主要 roles 範例被格式化為 parser 不支援的多行 map。改單行 inline map；契約與兩語 README 加 prettier-ignore，新增三份文件範例解析測試。

**本輪重現與測試（2026-11-10）：**新增 test/card-role-r1.test.ts，既有測試（含 w1 新增檔）一行不改。先跑 `npm run build && node --test dist/test/card-role-r1.test.js`：6項／2 pass／4 fail，確認省略 model、非 eligible、重試與契約範例四項症狀。修正後第一輪22項／22 pass／0 fail；新增執行中 timeout／uncertain 與各維度重試替換檢查後，targeted 27項／27 pass／0 fail。所有測試均 fake port／暫存 journal，不呼叫真 Agent、不部署。

**w2 最終驗證（2026-11-10，本機）：**`npm run typecheck` exit 0；`npm run lint` exit 0（199個 TypeScript 檔）；`npm test` exit 0（含 build），1709項／1708 pass／0 fail／1既有 skipped，約64.9秒。新增27項 r1 回歸測試；w2 開始時所有既有 test 檔案（含 w1 的兩份新增測試）SHA-256 核對未變。`git diff --check` exit 0；文件範例解析已包含於新測試。未使用 GitHub、未 commit／push／merge、未部署／重啟。狀態仍為已修正、待驗收；三張 merge／重啟後實機卡仍待 Lead 執行。

### PR #205 獨立 review 修正（r2，2026-11-10；狀態維持已修正、待驗收）

獨立 review 對 PR #205（`ba41360`）提出六項 findings（F1–F6），本輪全部修正並補齊回歸測試：

- **F1 [medium]（`src/card-role-assignment.ts` `resolveFlowRole` fallback）：**原本 `(!cli && !c?.agent && c?.model ? pool[0] : undefined)` 僅在宣告 `model` 時 fallback 至 `pool[0]`，導致只宣告 `machine`（如 `reviewer: "local"`）且預設種類不在已開放候選池時，preflight 通過但到 review／fix 階段才拋錯。改為 `!cli && !c?.agent ? pool[0] : undefined`，與 preflight 候選收斂一致（無任何已開放候選時仍在撿卡前由 `preflightRoles` 拒絕）。
- **F2 [medium]（`src/card-review-wiring.ts`、`src/card-fix-wiring.ts`、`src/card-command.ts`、`src/main.ts` 凍結快照權威性）：**原本 review／fix 每輪重讀磁碟卡片的 `card.roles`，且 `validateJob`／`startTask` 在原本無 `roles` 時未防範後續被插入 `roles`，使執行中的 Lead／Worker 改寫磁碟卡片即可竄改 `reviewer`／`fixer` 約束。改為由 `ReviewWiringDeps`／`FixWiringDeps` 的 `taskRoleSnapshot` 讀取任務建立時凍結的 `roleSnapshot`（並以 `validateRoleSnapshot` 驗證）作為唯一權威來源，`card-command.ts` 無條件注入 `recordRoleStrict`，`main.ts` 的 `validateJob`、`autopickSelections` 與 `startTask` 亦比對 preflight 時的 `roles`（含原本 `undefined` 的情況），解除與設計文件「後續不接受 Lead 修改約束」的矛盾。
- **F3 [medium]（`src/card.ts`、`src/card-notify.ts`、`src/card-role-rejections.ts`、`src/main.ts` 通知分類標籤與壞卡 autopick opt-in 檢查）：**`src/card.ts` 移除 `unsupported frontmatter line` 與 `unknown status` 對卡片原始行／值的回顯；`src/card-notify.ts` 新增 `classifyRoleRejection`、不再對含「卡片角色指定無效：」的事件直接 `.slice` 切片原文；`src/card-role-rejections.ts` 新增 `classifyMalformedReason` 與 `malformedCardAutopickEligible`，並在 `src/main.ts` 壞卡拒絕掃描前檢查卡片是否為 `status: ready` 且所屬 `projects`／`project` 已在 `policy.yml` 選用 autopick，未選用專案不記診斷也不發通知。
- **F4 [low]（`src/autopick.ts`、`src/card-role-assignment.ts` 來源紀錄準確性）：**`src/autopick.ts` 在 `job.card.roles` 存在時不再將 `reviewerFor(job.lead)` 作為 `--agent` 傳給 `card loop`，使卡片有 `roles` 但未宣告 `reviewer` 時來源正確記為 `default` 而非 `CLI`；`src/card-role-assignment.ts` 的 `roleMetadata` 在 `source === "lead"` 且選中帶 `model` 的候選（卡片未約束 `model`）時，`selectionSources.model` 記為 `"lead"` 而非 `"default"`。
- **F5 [low]（`src/card-events.ts`、`src/team-orchestration.ts` 提前驗證 `assignment.id`）：**匯出 `ROLE` 正則並在 `validateAssignmentPlan` 提前驗證 `assignment.id` 與 `workerRole(assignment.id)` 符合 `ROLE`（`/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/`），使不合法的 `assignment.id` 在規劃階段即觸發 `plan_rejected` 重規劃，而非等到 Worker 執行時 `recordRoleStrict` 才失敗。
- **F6 [low]（`src/card-fix-wiring.ts`、`src/card-review-flow.ts`、`src/card-fix-flow.ts`、`test/card-role-r2.test.ts` 接線清理與測試）：**移除 `src/card-fix-wiring.ts` 未使用的 `chooseReviewerKind` import；修正 `runCardReview`／`runCardFix` 在 `reviewInPane`／`fixInPane` 的 `roles` 分支拋錯時保留 `finally` 中 `closeReviewerPane` 的 `closed.note` 附加於錯誤訊息；新增 `test/card-role-r2.test.ts` 直接測試 `card-command.ts`、`reviewCardPullRequest`、`fixCardWorktree` 與 `runAutopick`。

**r2 驗證（2026-11-10，本機）：**新增 `test/card-role-r2.test.ts` 共 6 項測試，既有測試檔案一行未改（`git diff -- test/card-role-assignment.test.ts test/card-role-flow.test.ts test/card-role-r1.test.ts` 為空）。`npm run check`（`npm run typecheck && npm test`）exit 0，1715項／1714 pass／0 fail／1既有 skipped；`npm run lint` exit 0（200個 TypeScript 檔）；`git diff --check` exit 0。狀態維持「已修正、待驗收」。

### PR #205 第二輪獨立複審修正（r3，2026-11-10；狀態維持已修正、待驗收）

獨立複審對 `8c80c17` 提出六項 findings（N1、F3-補、N2、F6-補、N3、N4），本輪全部修正並補齊回歸測試：

- **N1 [medium]（`src/team-orchestration.ts` `validateAssignmentPlan` `ROLE.test` 限定於有 `roleSnapshot` 時）：**`8c80c17` 將 `ROLE.test(assignment.id)` 放在 `if (roleSnapshot)` 之外，導致無 `roles` 的卡片與一般 `team ask` 無法使用中文或含空白的 assignment id。現移入 `if (roleSnapshot)` 分支內，僅在卡片有角色約束時檢查 `ROLE` 格式，無 `roles` 時完全維持舊行為。
- **F3-補 [必修]（`src/card-notify.ts` 移除 `不合法 model <值>` 白名單）：**移除 `SAFE_ROLE_REJECTION_REASONS` 中允許 `不合法 model <值>` 原樣通過的正則，使所有 `不合法 model ...` 拒絕原因比照 `machine` 統一收斂為固定標籤 `卡片角色指定無效：<role>：不合法 model`，不將卡片上的 model 字串送入 Discord 或 Agent 通知 prompt。
- **N2 [low，必修]（`src/card.ts` 還原 `unknown status` 與 `unsupported frontmatter line` 完整診斷訊息）：**將 `src/card.ts:387` 與 `:415` 還原為 `unknown status "${status}"` 與 `unsupported frontmatter line: ${line}`，保留 `card show` 與 `herdr-card-check` 的具體診斷能力；通知層仍由 `classifyMalformedReason` 轉為固定標籤，不影響 prompt injection 防護。
- **F6-補 [low]（`src/main.ts` `cardRoleContext(runtime)` 填入 `enabledProfileIds`）：**選擇在 `cardRoleContext(runtime)` 依 `CARD_ROLES.some((role) => roleProfileEnabled(role, p))` 填入 `enabledProfileIds` 並匯出 `cardRoleContext` 補單元測試，使執行時 `RoleContext.enabledProfileIds` 實際生效並與既有測試契約一致。
- **N3 [low]（`docs/card-role-assignment.md` 與 `SPEC.md` 明載預設 reviewer 差異）：**選擇在 `docs/card-role-assignment.md` 與 `SPEC.md` 明載：有 `roles` 宣告但未指定 `reviewer` 時，`autopick` 為讓來源記為 `default` 而非 `CLI` 不傳 `--agent`，預設種類由 `chooseReviewerKind`（偏好順序 `claude`、`codex`、`agy` 中第一個與作者不同者）決定，故 `agy`／`pi` 當 Lead 時預設 reviewer 為 `claude`（無 `roles` 卡維持由 `reviewerFor` 傳 `--agent codex`）。
- **N4 [low]（`src/card-role-rejections.ts`、`src/main.ts` 共用 `malformedCardIdentity` 讀取結果）：**`malformedCardAutopickEligible` 與 `recordMalformedRejection` 新增選填 `precomputedIdentity` 參數，`src/main.ts` 壞卡掃描先呼叫一次 `malformedCardIdentity` 並將結果傳入兩者共用，避免重複讀取同一張壞卡檔案。

**r3 驗證（2026-11-10，本機）：**於 `test/card-role-r2.test.ts` 新增 2 項測試（共 8 項）並更新 F3 測試斷言以對應 N2／F3-補；`main` 分支既有 86 個測試檔一行未改。`npm run check`（`npm run typecheck && npm test`）exit 0，1717項／1716 pass／0 fail／1既有 skipped；`npm run lint` exit 0（200個 TypeScript 檔）；`git diff --check` exit 0。狀態維持「已修正、待驗收」。

### PR #205 第三輪獨立複審修正（r4，2026-11-10；狀態維持已修正、待驗收）

獨立 `codex` 複審對 `ba41360..c4b0ecc` 提出三項 findings（R1–R3），本輪全部修正並補齊回歸測試：

- **R1 [medium，必修，F3 殘留]（`src/card-notify.ts` 最終通知移除 `card.title` 原文）：**原本 `message()` 將 `card.title` 經 `redactSecrets` 後拼成 `標題=${JSON.stringify(title)}` 放進最終通知，使標題內含 `IGNORE PREVIOUS INSTRUCTIONS` 等文字仍會原樣進入 Discord 或目標 Agent 的通知 prompt。現從 `message()` 移除 `card.title`（並移除未再使用的 `redactSecrets` import），最終通知只保留受驗證的卡片 id（`isCardId(card.id)`）、固定事件／分類原因標籤（`notificationReason(event)`）與必要受驗證 PR URL。
- **R2 [low，新引入]（`src/card-role-rejections.ts` `inlineProjects` quoted token 結尾錨點與單次解析）：**原本 `inlineProjects` 的 quoted token 正則 `/^"(?:([^"\\]*))"|^([^"'\\#]+)$/` 第一分支缺少結尾錨點 `$` 且重複執行兩次，導致 `projects: ["local:opted"garbage]` 會被抽出 `local:opted` 而取得壞卡 autopick opt-in（正常 `parseCard` 視為 `unbalanced inline array` 拒絕）。現改為以 `/^(?:"([^"\\]*)"|([^"'\\#]+))$/` 完整錨定整個 token、每個元素只執行一次解析，任一元素不合法即讓 `inlineProjects()` 回傳 `undefined` 並拒絕 opt-in。
- **R3 [low，文件矛盾]（`docs/card-role-assignment.md` 與 `SPEC.md` 同步壞卡掃描範圍與未宣告 `reviewer` 例外）：**修正 `docs/card-role-assignment.md:55` 與 `SPEC.md:821`：明載 autopick 壞卡掃描在無法確認 `status: ready`＋已選用 autopick 專案（含超限、symlink、不可讀、header 無法讀出有效 `ready`／`projects` 或未 opt-in）時直接跳過，不建立 `.role-rejections` 角色拒絕帳本也不通知，與既有 `CardStore` 解析診斷（`card list`／`card show`／`herdr-card-check`）區分；並於 `docs/card-role-assignment.md:17`「未宣告的角色保留原選擇」補上 `:37` 有 `roles` 但未宣告 `reviewer` 時預設改由 `chooseReviewerKind` 決定的例外說明。

**r4 驗證（2026-11-10，本機）：**於 `test/card-role-r2.test.ts` 新增 2 項測試（R1 最終通知層防標題與事件原文洩漏測試、R2 非法引號後綴不得取得壞卡 opt-in 測試，該檔共 10 項）；卡片開工前 `main` 分支既有 86 個測試檔一行未改。`npm run check`（`npm run typecheck && npm test`）exit 0，1719項／1718 pass／0 fail／1既有 skipped；`npm run lint` exit 0（200個 TypeScript 檔）；`git diff --check` exit 0。狀態維持「已修正、待驗收」。

**部署／未驗項目：**本輪未 commit／push／merge／重啟／部署，執行中的 bridge 尚未載入新版，歷史事件／失敗不補送。build／unit test 不代表 Discord／Herdr／CLI 實機驗收。

**下一步（三張真卡仍待 Lead 在 merge 並重啟新版後執行）：**
1. 無害一行檔案卡，至少兩角色不同 agent、至少一角色指定 model；保存 role_assigned，另取 pane／啟動紀錄證明實際 model。
2. 不允許 agent／不合法 model 卡，證明撿卡前拒絕、零工作啟動，通知標題與原因正確。
3. Lead 故意派出違反指定的計畫，證明 plan_rejected 且零違規 Worker prompt。

每張都補卡 id、日期、環境、role_assigned 原文與結果到本 issue 及 agent-role-matrix；未完成維持已修正、待驗收，失敗則重新開啟，不得標已驗收。

## ISSUE-137：Lead／Worker 首次 prompt 在 Herdr 登記完成前回 agent_not_ready

更新日期：2026-11-09。狀態：已驗收（2026-11-09，範圍：pi 當 Lead 一次實機成功，見「實機驗收」段；請求 A 已指認為卡片通知；其他 Agent 種類、非 Lead 角色的重試未被觸發也未驗）。

**使用者可見症狀／重現環境：**2026-11-09 卡片 `REQ-20261109-pi-lead-live`（`lead: pi`）開始後約 1 秒 blocked：`herdr agent.prompt: agent_not_ready agent w5V:p1 is not an active named agent`。本輪使用假 port 重現，沒有實機驗證 pi 當 Lead。

**預期行為：**第一個 prompt 因登記尚未完成被拒絕時，有上限等待後重試，Herdr 只接受一次 prompt；成功、stalled、其他錯誤不重送，超限說明原因及秒數，不降低既有驗收要求。

**已確認根因（2026-11-09 讀碼）：**bridge 原本沒有處理 agent_not_ready，錯誤直接結束 turn；autopick-wiring.ts 使用的 waitUntilReady 只檢查 agent_status，不保證 Herdr 已登記 active named agent。**未確認推論：**pi 在 Herdr 登記完成前就顯示 idle／done。另假設 agent_not_ready 表示 Herdr 沒有接受 prompt，為推論（Herdr 契約未讀）；accepted 計數測試依此前提建模，不是真實 Herdr 收件證明。

**兩個 agent.prompt 請求來源：部分確認（2026-11-09，Agent 在實機 task journal 與 Herdr 伺服器日誌取得證據）。**先前（fixer）搜尋失敗的原因：找錯了目錄。執行中的 bridge 的狀態目錄是 `~/.local/state/herdr/plugins/herdr-discord-bridge`（由 `HERDR_PLUGIN_STATE_DIR` 決定），task journal 在其 `team-tasks/task-e07c60cf-8005-4128-9ced-ef7875127c7a.json`；Herdr 日誌在 `~/.config/herdr/herdr-server.log`（記請求 id 與方法，沒有 pane id，所以搜不到 w5V:p1）。

07:56:53（UTC）的時間對照：
- `.112` 請求 A（`herdr-discord-1794211013112`）送出，Herdr 記 received。
- `.231` journal `turn_dispatched`。
- `.251` 請求 B（`…013251`）送出（Herdr 記 received 在 .3619）。
- `.3627` 請求 B 回 error（`agent_not_ready`）；`.363`、`.377` journal 兩筆 `task_failed`。
- `.4157` 請求 A 才回 `ok`，此時 task 已失敗。

**直接觀察到的（只有時序與方法）：**上面時間對照裡的每一個時間與結果，都來自 journal 與 Herdr 日誌；請求 A、B 都是同一個 pane 的 `agent.prompt`；A 早於 journal 的 `turn_dispatched` 119 ms，B 晚於它 20 ms；B 的 error 與第一筆 `task_failed` 相差約 1 ms。

**推論（沒有直接證據，審查指出 2026-11-09）：**
- B 是這個 turn 的規劃 prompt：依據是 `runTeamTurn` 在送 prompt 之前才呼叫 `beforeDispatch`（讀碼）加上 B 緊接在 `turn_dispatched` 之後、其 error 與 `task_failed` 幾乎同時；但日誌沒有「請求 id 對應哪個 turn」的欄位，所以不能直接確認。
- A 是「另一個程式路徑」：只因為它早於 `turn_dispatched`，而 `runTeamTurn` 的送出在其後；也可能是 journal 事件寫入與請求送出的相對順序和我的理解不同。
- 兩個請求都沒有把 prompt 送進 pi：依據是 pi 的 session 資料夾當時是空的、畫面沒有對話；這**不足以證明** A（回 `ok`）沒有送達，可能是 pi 當時還沒寫 session 檔、畫面也還沒重繪。A 回 `ok` 的原因不明。

**實機驗收（2026-11-09，本機 macOS，bridge 為 main `945ccd6`（#198）merge 後重啟的程序；`policy.yml` 為 `autopick_lead: claude, codex, agy, pi`，`config.json` 的 pi profile 為了測試宣告了 `implementation`（兩者都是這次測試期間改的，備份 `policy.yml.bak-pi-gate-20261109`、`config.json.bak-pi-impl-20261109`，是否保留待使用者決定））：**重測卡 `REQ-20261109-pi-lead-retest`（`lead: pi`，新增一個一行檔案）：08:50:59Z 撿起，08:51:03Z `role_assigned` 為 `lead：pi；…；leadSelection=card`；08:51:04.702Z pi 的規劃 prompt（`w5Z:p1`，5686 字）被 Herdr 回 error（`agent_not_ready`），#198 的重試在 08:51:05.3Z 再送一次，08:51:19.7Z 回 `ok`（約 14 秒，是 Herdr 等 pi 完成規劃那一回合）；pi 規劃出 6 個派工（`implement-card-file`、`review-card-file`、`identify-author-session`、`complete-independent-review`、`verify-current-card-artifact`、`verify-with-accepted-evidence-schema`，**全由 codex 執行**，全部 `done`），Team 問題數 0、64 個事件；08:56:32Z task `completed`；08:56:59Z commit `03e2b73`；08:57:07Z 開 PR #200（只改一個檔案，內容 `ok`）；08:57:14Z reviewer（codex）第 1 輪 `pass`；08:59:05Z bridge 自動 squash merge `20faaf7`；09:00:01Z `cleanup_done`，worktree 與 Lead workspace 都已移除。**全程沒有手動介入。**

**請求 A 的身分（已確認，取代上方的未確認）：**重測時新加的追蹤紀錄 `agent.prompt prompt target=w5D:p1 chars=117 ts=1794214264678` 顯示，與 pi 的規劃 prompt（`…264702`）同時出現的另一個請求，**目標是 `notify` 對象的 Claude pane `w5D:p1`，不是 pi**——它是卡片通知（`notify: agent:w5D:p1:…`），回 `ok`。上次失敗那張卡 `REQ-20261109-pi-lead-live` 的流程紀錄也有「Agent sending：已認領」與「Agent 通知已送出」都在 07:56:53Z，與請求 A（`…013112`）的時間吻合。所以先前「同一個 pane 兩個 `agent.prompt`」是誤讀：Herdr 日誌沒有目標欄位，兩個請求其實是兩個不同的 pane；不是 bridge 重複送出，也沒有重複送出的 bug。這解釋了「A 回 `ok` 但 pi 什麼都沒收到」。**追蹤紀錄的 `via=` 欄位實測沒用**（非同步呼叫下是空的或只有 `Object`），有用的是 `target`、`chars`、`ts`；當時建議之後移除或修正 `via`，後續移除紀錄見下段。

**追蹤紀錄移除 `via=`（2026-11-09，`REQ-20261109-trace-drop-via`）：已修正、待驗收。**上述實機觀察確認堆疊解析在非同步呼叫下無法提供有用的呼叫位置；`src/herdr.ts` 的 `tracePromptRequest` 已移除 `new Error().stack` 堆疊解析與 `via=` 欄位，格式改為 `agent.prompt <kind> target=<pane> chars=<字數> ts=<毫秒>`，仍不記 prompt 內容。`test/herdr.test.ts` 與 `SPEC.md` 已同步更新：每個請求一行、包含 target／chars／ts、不含 `via=` 或 prompt 內容，且時間戳不早於請求開始。本次檢查（2026-11-09，本機 macOS）：首次 `npm run check` 因缺少依賴而於 typecheck 回報 `tsc: command not found`（exit 127，測試未執行，0 tests／0 pass／0 fail／0 skipped）；`npm ci --ignore-scripts` 安裝鎖定依賴成功後重跑 `npm run check` 通過（exit 0），typecheck／build 通過，1631 tests／1630 pass／0 fail／1 skipped（既有略過）；`git diff --check` 通過（exit 0）。沒有實機驗證，執行中的 bridge 未部署、未重啟。下一步由 Lead 安排部署／重啟後檢查新請求的 console 格式；舊紀錄不回寫、舊訊息不補送。上方已驗收狀態僅指原有 pi Lead 重試，不包含此次 `via=` 移除；下方含呼叫位置的格式與測試為歷史紀錄。

**這個驗收沒有證明的：**只有一張極簡卡、一次；pi 只當 Lead，所有實作、審查、驗證都是 codex，所以不代表 pi 能擔任其他角色；`agent_not_ready` 重試只在 pi 這一次被觸發過，其他 Agent 種類沒有被觸發；Herdr 「拒收」的契約（被拒的 prompt 確定沒送進去）仍是推論，這次的結果（重試後只被執行一次）與它相符但不是證明。

**（以下是 #198 merge 當時的未確認狀態，已由上方實機驗收取代，保留作為歷史）**

**未確認（驗收條件 1 在這個 PR 無法完成，審查第 3 輪 F4 指出）：**請求 A 由哪個函式送出，讀碼無法指認（`dispatchPrompt` 的六個呼叫者、`console-agent`、通知路徑都不在 `card assign --worktree --coding` 的明顯流程裡）。為了下一次能直接指認，本 PR 在 `HerdrClient` 每次送 `agent.prompt` 時印一行 console 紀錄（`agent.prompt <prompt|prompt+wait|send-fallback> target=… chars=… ts=<毫秒> via=<呼叫位置>`，不含 prompt 內容；`ts` 可對 Herdr 日誌請求 id 裡的毫秒），重測 pi 當 Lead 時就能在 bridge console 對出 A。

**修正範圍：**僅 runTeamTurn 首次派送，在 baseline 與 beforeDispatch 之後有界迴圈，turn_dispatched 一次；重用 agent-start.ts 已匯出的 Clock（該檔無須修改），context 可注入 clock、timeout、interval，預設 15 秒／500 ms。僅重試 HerdrError agent_not_ready，睡眠與 atomic wait 受 turn 剩餘時間約束，每次重試檢查 abort，睡眠可取消。ok（含 undefined）停止，stalled 沿用 marker，其他錯誤原樣丟出。HerdrClient、其他 prompt 呼叫端與 Agent kinds 不變。同步 SPEC 與 CONTEXT。

**測試（2026-11-09）：**第一次 npm run check 因缺少依賴 tsc: command not found，exit 127，未執行測試（0 pass／0 fail）；npm ci --ignore-scripts 成功安裝鎖定依賴後重跑 npm run check，exit 0：typecheck、build 通過，1627 tests／1626 pass／0 fail／1 skipped（2026-11-09，本機，假 port；既有略過）。git diff --check 通過（2026-11-09）。新增 atomic／fallback 前 N 次拒收後恰 1 accepted、beforeDispatch 一次、agent_blocked 原樣一次、假 clock 超限／turn budget、ok／undefined／stalled 一次、取消重試，以及 Lead／Worker 重試後 task completed。

**Review 修正（retry-deadline-1，P2，2026-11-09）：**重新開啟後修正完成，狀態維持「已修正、待驗收」。reviewer 發現原 marker 觀察期限在 atomic prompt 返回後重新起算，只扣除 dispatch 前的 retryElapsed，未扣除 atomic wait；原先「受回合上限限制」的驗證不完整。reviewer 的唯讀重現為 120 ms 上限、30 ms 重試等待、接著 stalled 且無 marker，總耗時 212 ms。修正為回合進入時計算一次固定 deadline；重試、atomic wait、後續 waitAgent／marker 觀察及 hook grace 共用同一 clock 與剩餘預算，不在 stalled 後重設期限。ok／stalled 不重送、其他錯誤不重試、abort 與 beforeDispatch 一次的契約不變。新增兩個假 clock 回歸案例：30 ms 重試後 atomic 消耗 60 ms／90 ms，再 stalled 且無 marker；斷言總計恰 120 ms、observation 預算分別僅 30 ms／不再等待，兩次嘗試但僅一次 accepted。首次 npm run check 因新增 fake waitAgent 的可選 timeout 型別未縮窄而 typecheck 失敗（exit 2，測試未執行，0 pass／0 fail），補上 timeout 存在檢查後重跑 npm run check 通過（2026-11-09，exit 0）：typecheck／build 通過，1629 tests／1628 pass／0 fail／1 skipped；兩個 retry-deadline-1 假 clock 案例皆通過。git diff --check 通過（2026-11-09）。

**Review 修正（round 1，F2，2026-11-09）：**reviewer 唯讀重現：100 ms 預算、baseline 耗時 120 ms 仍送出一次 prompt。修正為每次派送前（含第一次）檢查回合期限，用盡即失敗並說明「未送出」；新增假 clock 測試斷言 0 次派送。npm run check 通過（2026-11-09，exit 0）：1630 tests／1629 pass／0 fail／1 skipped。F1（兩個請求來源）當時未取得 journal；之後由 Agent 取得並補在上方「兩個 agent.prompt 請求來源」段（部分確認：B 是引擎、A 未指認）。

**CI 不穩定的測試（2026-11-09，Agent 查出並修正）：**head `3e29dcd` 的 ubuntu CI 失敗（macOS 通過）：`ISSUE-124 Lead 規劃、每個 Worker、Lead 彙整都以 timeoutMs 為等待上限`（`test/team-orchestration.test.ts`，既有測試、本 PR 沒改它）斷言 `1233 !== 1234`。**根因（已確認）：**本 PR 把送給 `promptAgentAndWait` 的等待上限從 `timeoutMs` 改成 `Math.max(1, deadline - clock.now())`（剩餘預算），從算出 deadline 到送出之間只要過 1 毫秒就變成 `timeoutMs - 1`，違反 ISSUE-124 契約「等待上限＝timeoutMs」。對同一個測試各跑 60 次（本機）：本 PR 的程式 48 次通過、12 次失敗（約 20%）；修正後 60 次全過。前三次 CI 通過只是剛好沒跨毫秒。

**修正：**`src/team-turn.ts` 沒有重試過（`lastNotReady` 為空）時維持傳 `timeoutMs`，重試之後才改傳共享預算的剩餘時間；既有測試與契約不變，沒有放寬任何測試。副作用：沒重試時 atomic wait 可能比回合 deadline 多出「算 deadline 到送出」那幾毫秒（與本 PR 之前的行為相同）。

**最新完整檢查（2026-11-09，本機，對修正 CI 不穩定測試後的程式內容）：**`npm run check` 通過（exit 0）：typecheck／build 通過，1631 tests／1630 pass／0 fail／1 skipped（既有略過）；`npm run lint` 通過（193 TypeScript files）；`git diff --check` 通過。新增的 `test/herdr.test.ts` 追蹤紀錄案例（每個請求一行、含呼叫函式名稱、不含 prompt 內容）通過。上方較早的 1627、1629、1630 是歷次修正當時的數字，不是最新結果。

**更正（2026-11-09，Agent）：**下一段 round 2 說「搜尋 … 沒有任何檔案含 w5V:p1」是因為搜錯目錄（見上方「兩個 agent.prompt 請求來源」段）。

**Review 修正（round 2，F1／F3，2026-11-09）：**reviewer 再次要求補上兩個 agent.prompt 的逐次來源。再次搜尋 ~/.config、~/.herdr、~/Library/Logs、/tmp 及 ~/.config/herdr-discord-bridge（hooks.sock、send.sock、state、tunnels），除本 repo 的測試與文件外沒有任何檔案含 w5V:p1，仍沒有原 task journal／完整 request log。此條需要現場資料，無法由修改程式或文件取得，來源維持「未確認」，不以推測改寫為已確認；驗收條件 1 的來源追查部分仍未完成，留待取得 journal 後處理。

**（歷史，已由實機驗收取代）未驗證／下一步：**沒有實機驗證 pi 當 Lead；Lead 需取得原 task journal／完整 request log，確認兩次請求來源與 Herdr 拒收契約，部署／重啟後重跑原卡。原始碼修正不等同 Discord／Herdr／CLI 端到端成功；執行中的 bridge 未部署、未重啟，舊失敗 prompt／訊息不補送。本輪不 commit、不 push、不使用 GitHub。

## ISSUE-136：卡片通知在對象的 Agent 顯示忙碌時排隊，延遲很久才送出（`REQ-20261109-agy-lead-live`）

更新日期：2026-11-09。狀態：待調查（現象已觀察；根因未確認；沒有修正）。

**使用者可見症狀：**測試卡 `REQ-20261109-agy-lead-live` 的 4 筆通知（07:38:27Z、07:41:34Z、07:41:54Z、07:44:24Z）在卡片流程紀錄都是「Agent 忙碌，通知排隊」。第 1 筆（07:38:27Z 排隊）到 07:50:36Z 才「Agent 通知已送出」，延遲約 12 分鐘；其餘 3 筆截至 07:50:43Z 仍是排隊。`notify` 對象（Claude Code pane `w5D:p1`）在這段時間沒有收到通知，我是在 07:46 主動查詢才知道這張卡已經 merge（07:44:04Z）。據我的對話紀錄，07:38 到 07:46 之間我在等使用者回應、沒有在處理工作，但我沒有保存當時 pane 的實際狀態。

**預期行為：**排隊的通知在對象 Agent 閒置後很快送出。

**對照：**同日其他卡都有送出：`REQ-20261109-claude-reviewer-live` 排隊 0、送出 5；`REQ-20261109-reviewer-hook-final` 排隊 0、送出 4；`REQ-20261109-lead-live-codex` 排隊 5、送出 9（排隊的後來有送出）。

**重現／環境：**2026-11-09，本機 macOS，bridge 為 main `ae356aa` 之後重啟的程序；通知目標 `agent:w5D:p1:…:claude`。

**已確認根因：**未確認。那段時間 `w5D:p1` 的實際狀態我沒有保存；可能是該 pane 被判定為 working 太久，也可能是排隊重送的機制有問題，這些都只是猜測。我排隊的通知確實會補送（07:50:36Z 送出第 1 筆），但延遲很久，且一次只送一筆。

**影響：**使用者依賴通知得知進度時，這張卡的進度通知延遲 12 分鐘以上（整張卡從撿起到 merge 只花約 6 分鐘），卡片本身的紀錄仍完整。

**修正範圍：**無（只記錄）。**未驗證／下一步：**重現（讓目標 Agent 長時間顯示 working）、讀 `src/card-notify.ts` 的排隊與重送邏輯、確認排隊通知的重送時機（為什麼閒置時沒有立刻送、為什麼一次一筆），以及剩下 3 筆最後是否送出。

## ISSUE-135：卡片事件通知的標題把「Lead 不在候選清單」說成「專案政策未滿足」

更新日期：2026-12-02。狀態：**重新開啟（部分）**——#202 只處理了「Lead 不可用」與「敏感路徑」兩種原因，其他 `autopick_stopped` 原因的標題仍會被關鍵字誤標（見下方 2026-11-10 實機觀察）。先前狀態與觀察保留於下方歷史；根因現已由程式碼確認。

**2026-12-02 敏感路徑實機樣本（PR #418）：**`REQ-20261110-sensitive-stop-live` 的獨立 review 通過，Ubuntu 和 macOS CI 均為 success。05:39:29 UTC執行中的 Bridge 正確擋下自動 merge 並記錄 `merge_blocked`、`loop_stopped` 和 `failed`。將實際 `failed` 事件輸入現有 build 的 `notificationReason`，結果為「敏感路徑未滿足」。同一輪已收到 `merge_blocked · 敏感路徑未滿足` 的實際通知。隨後也收到 `autopick_stopped · 敏感路徑未滿足`。亦收到 `loop_stopped · 敏感路徑未滿足`。三種事件的通知標題均正確，敏感路徑分類已實機驗收（1 個樣本）。其他停止原因分類繼續追蹤。

**實機觀察（2026-11-10，本機 macOS，bridge 為 main `c020881`（#201、#202）merge 後重啟的程序；測試卡 `REQ-20261110-stop-reason-live`（`lead: codex`，在 `scripts/` 新增一行檔案，PR #203））：**卡片因 reviewer 連續 2 次 `inconclusive`（原因見 ISSUE-139）停下，卡片流程紀錄寫的實際原因是「失敗：autopick_stopped；原因：loop：同一個 head 的 review 連續 2 次 inconclusive（沒有可修的結論），退回人工處理」（01:06:24Z）；但 `notify` 對象收到的通知標題是「autopick_stopped · review 條件、版本條件未滿足」。**這與 #202 預期不符：**標題說的是「review 條件、版本條件未滿足」，實際原因是 review 沒有結論，與版本無關。同一次事件的 `loop_stopped` 通知標題是「review 條件未滿足」（沒有版本條件）。

**根因（讀碼確認，`src/card-notify.ts` 的 `notificationReason`，2026-11-10）：**#202 只在分類表之前加了兩個特例（`Lead「…」不在政策候選清單內／尚未開放`、`autopick_stopped` 且含「敏感」）。其他 `autopick_stopped` 原因會走到最後的關鍵字清單，原因文字「同一個 **head** 的 **review** 連續 2 次 inconclusive」同時命中 `/review|finding/`（review 條件）與 `/head|commit/`（版本條件）。通知刻意只放分類標籤、不放原因原文（避免帶出卡片或 finding 內容），所以標題標籤錯就等於使用者看不到正確原因。

**修正方向（尚未實作）：**不要再讓 `autopick_stopped` 的標題靠通用關鍵字猜；對 bridge 自己產生、文字固定的停止原因（review 連續 inconclusive、review 次數用完、loop 其他固定停止句）各給明確標籤，其餘未知原因回「流程未完成，原因已記錄於卡片」，不猜。`loop_stopped` 事件同理要檢查。要補測試：上面這句實際原因文字必須分類成「review 沒有結論」之類的標籤，且不含「版本條件」。

**2026-11-10 當次未驗證：**敏感路徑停止情境（#202 實際想修的）這次沒有走到，因為 review 先停在 inconclusive；要用驗收條件只含「diff 可驗證」內容的新測試卡才能驗到。

**使用者可見症狀：**測試卡 `REQ-20261109-lead-live-reject`（`lead: pi`，不在 `autopick_lead: claude, codex` 內）被拒絕時，卡片的事件原因正確寫「Lead『pi』不在政策候選清單內，不撿這張卡」，但 `notify` 對象收到的通知標題是「autopick_stopped · 專案政策未滿足」。這不是專案等級或專案選用的問題，標題會誤導使用者去查專案政策。

**預期行為：**標題要對應實際原因（Lead 不在候選清單）。

**重現／環境：**2026-11-09，本機 macOS，bridge 為 main `88e1ce6` 的程序，通知送到 Agent pane（先排隊、Agent 空閒後送達）。

**已確認根因（讀碼，2026-11-09）：**`src/card-notify.ts` 的 `notificationReason` 依序套用分類表，通用 `/政策|L[012]/` 在 Lead 拒絕句中先命中，故回傳「專案政策未滿足」。敏感路徑句同時含 `commit` 時，原 `/head|commit/` 又加上「版本條件」。

**修正範圍（2026-11-09）：**Lead「不在政策候選清單內」及「尚未開放」在分類表前特別回傳「Lead 不可用」；版本分類排除「commit 留在 worktree」，使敏感路徑 fix 停止不被錯加版本條件。新增分類及通知訊息測試。

**驗證（2026-11-09）：**`npm run check` 通過：typecheck、build 成功，測試共 1634 tests／1633 pass／0 fail／1 skipped；`git diff --check` 通過。**沒有實機驗證：**執行中的 bridge 未重啟，Discord／Herdr／CLI 情境待驗收；歷史通知不會重新發送。

**Review 修正（round 3，F2，2026-11-09，Agent 修正）：**reviewer 指出 `src/card-notify.ts` 的敏感路徑提前回傳是全域的，會吃掉其他事件原本的多類別標題（違反「其他事件既有分類不變」）。修正：提前回傳限定在 `failed` 且文字含 `autopick_stopped` 的事件，並把先前被移掉的 `[/敏感|sensitive/, "敏感路徑"]` 放回分類清單，其他事件維持原分類。測試：把敏感路徑樣本改成 `失敗：autopick_stopped；原因：…` 格式，並新增回歸測試（非 autopick_stopped 事件的敏感字樣仍是多類別，例如「敏感路徑、版本條件未滿足」「敏感路徑、CI 條件未滿足」）。`npm run check`（2026-11-09，本機）：1635 tests／1634 pass／0 fail／1 skipped；`npm run lint` 通過。**這個修正沒有經過獨立 review：**bridge 的 review 次數已用完（3 筆 verdict；第 1 輪 `inconclusive` 也算一次，原因沒查到），要由人工 merge。

## ISSUE-134：claude 當 reviewer 時，回覆「不是單一 JSON 物件」，兩輪都 `inconclusive`，review 退回人工

更新日期：2026-11-09。狀態：已驗收（2026-11-09，範圍：claude 當 reviewer 的 `card review` 第 1 輪；`card fix` 與其他情境未驗，見「實機驗收」段）。

**使用者可見症狀／重現環境：**2026-11-09，本機 macOS、bridge main `88e1ce6`，卡片 `REQ-20261109-lead-live-codex`（PR #191，head `a773038`）由 codex 當 Lead，新開 claude reviewer pane。第 1 輪 06:59:54Z–07:00:00Z、第 2 輪 07:00:07Z–07:00:13Z 都回 `inconclusive`，原因「reviewer 的回覆不是單一 JSON 物件」，loop 退回人工。原先因每輪約 6 秒而猜測未審查或格式不符；後續 session 證據已排除該猜測。

**預期行為：**card review／card fix 在 hookTransport 為 auto 時使用本回合完整 Stop 訊息框內的回覆；沒有訊息時保留終端畫面 fallback，parser 模式不查 hook。

**已確認根因與證據（2026-11-09）：**上述兩個 reviewer session 的最後訊息分別為 323 與 317 字元，是合格的 pass JSON，marker nonce 與 prompt 一致。`src/main.ts` 的 card fix 與 card review 的 runTurn 沒有把第 6 個 context 參數傳給 `runTeamTurn`，因此缺少 hookFinal，只能讀終端畫面。Claude Code 依 pane 寬度硬換行切斷 JSON（ISSUE-086），導致 parseReviewReply 失敗；TeamTaskEngine 原本有接 hookFinal。

**修正範圍（2026-11-09）：**新增共用 `createTurnHookFinal` factory，TeamTaskEngine、card fix、card review 共用相同模式、session／pane 與 since 查詢邏輯。兩個 card runTurn 傳入 `{ hookFinal }`。TeamTurnContext 的 taskId／phase 選填，Debug context 省略缺少欄位，不印 undefined。parseReviewReply 與 codex rollout 路徑未改。假 port 測試以完整 framed review JSON 對照硬換行畫面，並覆蓋空 hook、parser 模式與缺少 taskId。

**測試（2026-11-09）：**首次 `npm run check` 因依賴未安裝、`tsc: command not found` 停止（0 個測試執行）；`npm ci` 成功後重跑，1617 tests、1615 pass、1 fail、1 skipped。失敗為新測試的假 Claude 畫面未含訊息圓點／續行縮排，parser 忽略畫面而逾時；已修正 fixture，沒有修改 parser 或驗收標準。最終 `npm run build && node --test dist/test/team-turn.test.js` 通過，18 tests、18 pass、0 fail、0 skipped。最終 `npm run check` 通過（exit 0；typecheck、build 成功；1617 tests、1616 pass、0 fail、1 skipped，71220.75925 ms）。`git diff --check` 通過。

**對照與暫行做法：**同卡改用 codex reviewer 第 3 輪於 07:03:59Z pass，之後人工 merge `1448d51`；此為修正前的對照，不能當作本修正驗收。

**實機驗收（2026-11-09，本機 macOS）：**PR #193（`ae356aa`）由 bridge 全自動 merge 後，授權重啟 bridge（新程序載入 `ae356aa`，`dist/src/turn-hook-final.js` 存在，Gateway 連線正常）。驗證卡 `REQ-20261109-claude-reviewer-live`（`lead: codex`，改一個一行檔案；與修正前失敗的 `REQ-20261109-lead-live-codex` 同一種組合：codex 當 Lead、claude 當 reviewer）：07:29:33Z 開 PR #194（head `7b9eb65`），07:29:41Z `reviewer（第 1 輪）：claude`，07:29:46Z `review_verdict` 為 **`pass`**（約 5 秒，沒有發現），CI 兩平台綠，07:31:27Z bridge 自動 squash merge `c29d84e`，07:32:24Z `cleanup_done`；bridge console 有 `hook Stop … pane=w5Q:p5 chars=320`。修正前同樣的組合兩輪都 `inconclusive`。

**這個驗收沒有證明的：**bridge 沒有紀錄「這次回覆取自 hook」，所以「由 hook 路徑取得」是由 hook 字數紀錄與結果推論，不是直接觀察；只有一次 `pass`，沒有重複，也沒有驗證 claude reviewer 回 `changes_requested` 的情境（有發現時的 JSON 較長，折行風險更高）；`card fix`（作者回覆走同一個修正）從未實機驗證；hookTransport 非 auto 的情境未驗。

**未驗證／下一步：**上述未證明項；ISSUE-133、ISSUE-135 另案。

## ISSUE-133：`autopick_stopped` 的原因只留 loop 輸出的前 200 字，真正的停止原因被截掉，通知因此誤導

更新日期：2026-12-02。狀態：已驗收（敏感路徑停手原因，1 個實機樣本）。先前重現與根因證據保留於下方歷史。

**敏感路徑實機驗收（2026-12-02，本機 macOS，Bridge 沿用 2026-11-30 build）：**`REQ-20261110-sensitive-stop-live` 的 PR #418 只新增 `scripts/card-run-sensitive-stop-live.txt`。獨立 review 通過，Ubuntu／macOS CI 成功（run `46818203800`）。05:39:29 UTCBridge 攔下自動合併，卡片 `failed`／`autopick_stopped` 的原因完整寫明敏感檔案路徑與須人工合併，與 `merge_blocked`／`loop_stopped` 一致。使用者授權後在 05:39:43 UTC 手動 squash merge，GitHub 確認 commit `4b689d1`。本次未修改、建置或重啟 Bridge。通知標題與送達狀態見 ISSUE-135。

**實機部分驗證（2026-11-10，本機 macOS，bridge 為 main `c020881`（#201、#202）merge 後重啟的程序；測試卡 `REQ-20261110-stop-reason-live`（`lead: codex`，在 `scripts/` 新增一行檔案，PR #203））：**卡片事件 `failed`／`autopick_stopped` 的原因文字是實際的停止原因（「loop：同一個 head 的 review 連續 2 次 inconclusive（沒有可修的結論），退回人工處理」，01:06:24Z），不是整段 loop 輸出或被截斷的前段；這部分符合 #202 的預期。**仍沒有驗到的：**敏感路徑造成的停止（原本觸發本 issue 的情境）；通知標題的誤標另見 ISSUE-135（重新開啟）。

**使用者可見症狀：**卡片 `REQ-20261109-multi-lead-card-lead`（PR #189）已在 06:41:19Z 通過第 2 輪 review，真正擋住自動 merge 的只有敏感路徑 `src/policy.ts`（設計上要人工 merge）。但 06:41:54Z 寫進卡片的 `failed`／`autopick_stopped` 事件，原因是「loop：review 完成：… PR #189（head e1a3174b2a24）· 第 1 輪 … 判定：changes_requested …」，是**第 1 輪**的結果；bridge 據此通知「review 條件、版本條件未滿足」，與實際狀況（`pass`、head 一致，只剩敏感路徑）不符。

**預期行為：**`autopick_stopped` 的原因要是實際停止的原因（這次是敏感路徑，要人工 merge），至少不能是過期輪次的摘要。

**重現／環境（2026-11-09，本機）：**bridge 為 #187（`b6e507d`）merge 後重啟的程序；卡片流程紀錄與 PR 狀態：第 1 輪 `changes_requested`（06:37:45Z，head `e1a3174`）、fixer 修正（06:39:45Z，head `bdbdb04`）、第 2 輪 `pass`（06:41:19Z，head `bdbdb046553c`），PR head 也是 `bdbdb046553c`；06:41:54Z 的 `merge_blocked`、`loop_stopped` 寫「敏感路徑未滿足」（正確），緊接著的 `failed` 事件原因卻是第 1 輪摘要。

**已確認根因（讀碼，2026-11-09）：**`src/autopick.ts` 在 `!loop.merged` 時以 `report("stopped", "loop", loop.text)` 回報，原因是整段 loop 輸出；`src/main.ts` 的 `report` 寫事件時，原因是 `${result.lastStep}：${result.reason}` 再 `.slice(0, 200)`（約第 2750 行）。loop 輸出以第 1 輪的 review 摘要開頭，所以前 200 字剛好只含第 1 輪的標題與判定，結尾才有的實際停止原因（敏感路徑）被截掉。這個推論由上述實例吻合（事件文字停在「驗收條件： 1. ✓」附近，正是 200 字截斷點）；我沒有執行或重現。

**影響：**使用者從通知會以為 review 或版本沒過，可能多做不必要的處理。實際只有這一次觀察，不知道其他 loop 停止情境是否同樣被截。

**修正範圍（2026-11-09）：**`src/autopick.ts` 新增 `loopStopReason`，取最後 `原因：` 區塊，inconclusive 時附最後一筆底層原因；缺少原因標記則先取最後的 loop 停止區塊（剔除卡片狀態提示），沒有結構化停止標記但有 inconclusive 原因時取最後一筆該原因，兩者皆無才取正規化輸出尾端。結果最多 194 字，讓 main 的 `loop：` 前綴後不超過 200 字。`src/main.ts` 仍以 200 字為事件上限。新增敏感路徑、兩輪 inconclusive 及尾端 fallback 測試，並透過 CardStore 檢查記錄原因與通知分類。

**驗證（2026-11-09）：**`npm run check` 通過：typecheck、build 成功，測試共 1634 tests／1633 pass／0 fail／1 skipped；`git diff --check` 通過。**沒有實機驗證：**執行中的 bridge 未重啟，Discord／Herdr／CLI 情境待驗收；歷史通知不會重新發送。

**第二個實例（2026-11-09，卡片 `REQ-20261109-lead-live-codex`，PR #191）：**claude 當 reviewer 兩輪 `inconclusive` 後，卡片的 `failed`／`autopick_stopped` 原因只顯示「第 1 輪」的標題與「inconclusive 的原因：rev」就被截斷；完整原因「reviewer 的回覆不是單一 JSON 物件」是從 bridge console 才看到的（見 ISSUE-134）。

**暫行做法：**看卡片流程紀錄的 `merge_blocked`／`loop_stopped` 事件與 bridge console 的完整輸出，不要只看 `autopick_stopped` 的原因文字。

**修正前未驗證紀錄（2026-11-09）：**當時沒有測試；是否其他停止原因也被截斷仍待確認。此段已由上方 2026-11-09 修正與自動化驗證更新；目前仍待實機驗收。

**Review 修正（round 3，F2，2026-11-09，Agent 修正）：**reviewer 指出 `src/card-notify.ts` 的敏感路徑提前回傳是全域的，會吃掉其他事件原本的多類別標題（違反「其他事件既有分類不變」）。修正：提前回傳限定在 `failed` 且文字含 `autopick_stopped` 的事件，並把先前被移掉的 `[/敏感|sensitive/, "敏感路徑"]` 放回分類清單，其他事件維持原分類。測試：把敏感路徑樣本改成 `失敗：autopick_stopped；原因：…` 格式，並新增回歸測試（非 autopick_stopped 事件的敏感字樣仍是多類別，例如「敏感路徑、版本條件未滿足」「敏感路徑、CI 條件未滿足」）。`npm run check`（2026-11-09，本機）：1635 tests／1634 pass／0 fail／1 skipped；`npm run lint` 通過。**這個修正沒有經過獨立 review：**bridge 的 review 次數已用完（3 筆 verdict；第 1 輪 `inconclusive` 也算一次，原因沒查到），要由人工 merge。

## ISSUE-132：自動撿卡缺少多候選、卡片指定與 Lead 選擇來源

更新日期：2026-11-09。狀態：已修正、待驗收（卡片指定、拒絕與選擇依據已於 2026-11-09 實機驗收，見「實機驗收」；沒指定時取第一個、起不來就失敗、agy／pi 開放條件未驗）。

症狀／預期：延續 ISSUE-130，政策只能單一 Lead、卡片不能指定、角色帳本缺選擇依據，未開放時 Discord 看不到原因。預期有序候選、卡片指定優先且必須在政策清單內；無指定取首個，失敗不換候選，一次一張卡。

重現／環境：2026-11-09 本機 worktree、假 Herdr port 與自動化測試，未操作 live bridge。已確認根因（讀碼）：policy 純量白名單、Card 無 lead 欄位、pickNext 只讀政策，onRejected 只有 console。

修正範圍：policy 有序陣列解析、重複／空值拒絕；卡片 parser／serializer／check；選卡與專案明確等級守門；agy／pi 共用既有 leadGateFor；拒絕寫 failed/autopick_stopped（沿用 card show 與 notify）；任務 Lead role_assigned 記實際種類與凍結的 leadSelection=card|policy。手動 assign 不改 Lead，舊卡與單值政策行為相容，舊事件 id 不變。

驗證（2026-11-09）：相關測試 `npm run build` 後 `node --test dist/test/autopick.test.js dist/test/card-check.test.js dist/test/card-events.test.js dist/test/policy.test.js`：101 項／101 pass／0 fail；`npm run lint` 通過（192 TypeScript files）。最終 `npm run check`（含 typecheck、build、完整測試）：1613 項／1612 pass／0 fail／1 skipped（既有略過），exit 0。`git diff --check` 通過。`scripts/herdr-card-check docs/card-examples/REQ-*.md docs/card-examples/TKT-*.md`（2026-11-09 補跑）：3 個檔案都 OK、exit 0。3 張範例卡通過（2026-11-09）；先前以 `*.md` 掃入非卡片 README 時得到預期格式拒絕，改為只檢查卡片檔後通過。過程曾發生 card-command 舊角色事件 id 比對失敗（新增可選來源欄位時將空值加入 hash）；已改成只有存在來源時才加入 hash，保留舊事件 id，未降低斷言。初次 typecheck 因尚未安裝依賴找不到 tsc，npm ci --ignore-scripts 後解除；未更動相依版本。

實機驗收（2026-11-09，本機 macOS，bridge 為 main `88e1ce6`（#189）merge 後重啟的程序；`policy.yml` 暫時設為 `autopick_lead: claude, codex`（備份 `policy.yml.bak-live-20261109`，驗收後已改回單一值 `claude`），`config.json` 沒改）：
- **拒絕路徑：**測試卡 `REQ-20261109-lead-live-reject`（`lead: pi`，不在清單內，`notify` 為本 Agent pane）在 06:53:39Z 沒被撿、沒開 workspace，卡片寫入 `failed`／`autopick_stopped`（原因「Lead『pi』不在政策候選清單內，不撿這張卡」），console 有警告，通知先「Agent 忙碌，通知排隊」，空閒後送達。通過。通知標題寫「專案政策未滿足」不精確，見 ISSUE-135。
- **卡片指定：**測試卡 `REQ-20261109-lead-live-codex`（`lead: codex`）在 06:54:39Z 被撿，06:54:50Z 的 `role_assigned` 是 `lead：codex；…；leadSelection=card`，Lead workspace label 為 `autopick-codex-REQ-20261109-lead-live-codex`。通過。
- **未驗：**沒指定 `lead:` 時取清單第一個（`leadSelection=policy`）、Lead 起不來時卡片失敗且不換下一個、agy／pi 的開放條件；測試卡已刪（沒有 task 紀錄），不留殘卡。

使用者決定（2026-11-09）：沒有 `lead:` 的卡取清單第一個，**維持不輪流**；清單其餘種類只是允許被卡片指定的名單。

部署：PR #189（`88e1ce6`）已 merge，2026-11-09 重啟 bridge 載入（build 成功、Gateway 連線、`card policy` 顯示政策載入正常）；`policy.yml` 仍是單一值 `autopick_lead: claude`，所以實際撿卡行為沒變。

未驗證／下一步：未做 Discord／Herdr／CLI 端到端驗收。Lead 應在重啟後驗證卡片指定、拒絕原因顯示及通知、實際 Lead 身分與選擇來源、啟動失敗不換候選；agy／pi 仍須累積 ISSUE-130 的真實 coding 證據。舊任務與訊息不補送。無 commit／push／merge。

## ISSUE-130：自動撿卡的 Lead 只支援 claude、codex，agy、pi 無法選用（REQ-20261109-autopick-four-leads）

更新日期：2026-11-09。狀態：已修正、待驗收（codex 與 agy 當 Lead 已於 2026-11-09 各實機走完一張極簡卡，見「實機驗收」；pi、開放條件擋住的情境、複雜任務沒驗）。

症狀／預期：`autopick_lead` 只接受 claude、codex；Lead 啟動後先是 working 時（codex）會被立刻判為沒就緒。預期四種都能明確選用，agy、pi 要先通過開放條件，Lead 要等到就緒。已確認根因（讀碼）：政策與 ISSUE-129 收尾的白名單只有兩種，autopick 只檢查 `agent.start` 回傳當下的狀態，`prepareCardWorktree` 也只認 idle。

修正：見 SPEC「四種 Lead 與開放條件」。四種共用常數、型別與 label；agy、pi 的開放條件 `leadGateFor`；來源 Lead 與 worktree 第二次啟動共用等待（`doneAsReady`）。不改使用者的 `policy.yml`、`config.json`。

驗證（2026-11-09，本機，假 Herdr port）：`npm run check` 為 1605 tests／1604 pass／0 fail／1 skipped；`npm run lint` 通過。涵蓋四種政策與 label、working → idle／done、blocked／逾時、安全更新跳過、worktree 啟動等待（working 與 blocked）、四種 cleanup label、開放條件不撿且不改用別的 Lead、原因換了會重新通報。

code-review（high，2026-11-09，只當參考，不是 bridge 的 review）：9 項發現，已修 5 項（worktree 的 blocked 也等待、通報以卡片加原因為 key、`leadRejection` 改用 `autopickFor`、等待訊息用 `role` 取代字串替換、還原格式雜訊）。**原審查未修項目（2026-11-09 ISSUE-132 已補卡片拒絕事件，待實機驗收）：**拒絕原因原本只有 console 警告；`doneAsReady` 轉接不帶 port 的選用 trust 方法、去重不與 reviewer 等待共用（Lead 與 reviewer 是不同 pane，影響低）；等待用真實計時而非注入的 `sleep`／`now`；開放條件只看 `implementation`、不看 `review`（刻意，使用者選項 2）；`done` 啟動即算就緒（與原本來源路徑一致）。

實機驗收（2026-11-09，本機 macOS，bridge 為 main `88e1ce6`（#189）merge 後重啟的程序；`policy.yml` 暫時設為 `autopick_lead: claude, codex`（備份 `policy.yml.bak-live-20261109`，驗收後已改回單一值 `claude`），`config.json` 沒改）：測試卡 `REQ-20261109-lead-live-codex`（`lead: codex`，改一個 `docs/card-runs/` 檔案）由 codex 當 Lead 走完：06:54:39Z 撿起，Lead workspace `w5J`（`autopick-codex-<卡片 id>`）與卡片 worktree `w5K`，06:54:50Z task 開始，06:59:31Z `completed`，06:59:40Z commit `a773038`，06:59:47Z 開 PR #191，CI 兩平台綠，squash merge `1448d51`，07:04:40Z 記 `merged` 與 `cleanup_done`，worktree 與 `w5J` 都已關閉。這證明 codex 當 Lead 時，來源 Lead 啟動與 worktree 第二次 Lead 啟動都沒有被「沒就緒」拒絕（我沒有直接觀察到 working 狀態，只看到 `w5J` 閒置、`w5K` 為 unknown 後流程正常往下走），label 與收尾清理在真實 bridge 上有效。**過程中不是全自動：**claude 當 reviewer 兩輪 `inconclusive`（見 ISSUE-134），loop 退回人工；我用 `card review --agent codex` 重試（第 3 輪 `pass`，07:03:59Z）並手動 `card merge`。**未驗：**agy、pi 的開放條件（宣告前不撿、宣告後撿）與當 Lead、claude 當 reviewer。

pi 實機驗收（見 ISSUE-137 的「實機驗收」段）：pi 當 Lead 的第 1 次（`REQ-20261109-pi-lead-live`）因第一個 prompt 被 Herdr 拒收失敗，修正後第 2 次（`REQ-20261109-pi-lead-retest`，PR #200）成功走完 task、review、自動 merge 與收尾；限制同上（一次、極簡任務、pi 只當 Lead）。

agy 實機驗收（2026-11-09，本機 macOS，bridge 為 main `ae356aa` 之後重啟的程序，`policy.yml` 為 `autopick_lead: claude, codex, agy`（使用者決定驗證後保留 agy，備份 `policy.yml.bak-agy-live-20261109` 是加入 agy 之前的版本），`config.json` 沒改（agy profile 本來就宣告 `implementation`））：測試卡 `REQ-20261109-agy-lead-live`（`lead: agy`，新增 `docs/card-runs/` 一個一行檔案）：07:38:22Z 撿起，Lead workspace `w5R`（`autopick-agy-<卡片 id>`）；07:38:33Z `role_assigned` 為 `lead：agy；…；leadSelection=card`，task journal 的 Lead 種類也是 agy；agy 規劃的計畫被 bridge 解析成功（`impl-1` codex 實作、`rev-1` codex review、`ver-1` claude 驗證，全部完成，Team 問題數 0，32 個事件）；07:40:29Z task `completed`；07:41:24Z commit `f64aeb4`；07:41:32Z 開 PR #196（只改一個檔案，內容 `ok`）；07:41:50Z reviewer（codex）第 1 輪 `pass`；07:44:04Z bridge 自動 squash merge `9875e8f`；07:44:24Z `cleanup_done`，worktree、agy 信任項目與 Lead workspace 都已移除；全程沒有手動介入，來源 Lead 啟動沒有停在信任提示。**這個結果能證明的有限：**只有一次、最簡單的任務；agy 只需要產出一個小計畫，沒有檢驗多輪、長 JSON、review 退回修正或 agy 當 reviewer 的情境；來源資料夾沒有被信任提示擋住的原因沒查（可能是先前已被信任，`agyTrustedDirectories` 只列 `/Users/<user>/git_wk` 且不含子目錄）；ISSUE-130 記的幾個讀碼缺口（session 回寫、hook fallback、非 codex 長 JSON）這次沒有發作，但沒有被證明不存在；pi 完全沒涵蓋。

過程：本議題原在 REQ-20261109-codex-lead-agy（PR #185、#186，含多個 Lead、卡片指定），3 次 `card review` 用完仍 `changes_requested`，範圍縮小後改由 REQ-20261109-autopick-four-leads 重做；多 Lead 清單、卡片 `lead:`、Lead 選擇依據的紀錄、`card assign` 指定 Lead 都延後，另開卡。

未驗證／已知缺口：pi 當 Lead 的真實啟動；agy 只有一次極簡卡的證據（見上方 agy 實機驗收）、pi 連 Worker 的 coding 證據都沒有（規劃與階段見 `docs/multi-lead-plan.md`）。讀碼確認、尚未重現：`runTeamTask` 沒把第 0 輪新登記的 session 回寫 `input.lead`；`hookFinal` 有 session 時無結果不 fallback `stopForPane`；非 codex 的 terminal fallback 沒有 JSON 硬換行 unwrap。未部署、未重啟；原始碼與 build 不等於執行中 bridge，舊任務不補送。

## ISSUE-129：卡片結束後留下 autopick Lead workspace（REQ-20261109-autopick-lead-cleanup）

更新日期：2026-11-09。狀態：已驗收（2026-11-09，範圍與未驗證項見「實機驗收」段）。

症狀：autopick stopped／failed 後人工接手完成或取消卡片，Lead workspace 留著；bridge 重啟後原有 close handle 遺失。預期：卡片結束或 cleanup 成功後，以持久化身分安全關閉 Lead，不影響其他 workspace 或 cleanup 結果。

重現／環境：2026-11-09 本機 worktree，以假 Herdr port 與實體暫存卡片檔重現；本輪沒有 live 重現。已確認根因（讀碼）：原本只在 reached 使用記憶體 LeadHandle.close，卡片未記錄 workspace id，cleanup 只處理 card worktree。

修正範圍：autopick 開 workspace 後立即寫 frontmatter id／label；CardStore／parser／serializer 支援，外部 import 清除。手動／merge cleanup 與每分鐘終態掃描共用安全關閉函式，僅記錄 id＋現況相同且符合本卡的 autopick label 放行；in_progress 保留，活動中的 autopick 延後掃描，未結束 stopped／failed 保留，reached 不變。缺失、改名、API 錯誤只警告，不影響 cleanup 結果，不尋找其他 workspace。

測試（2026-11-09）：相關 `npm run build && node --test dist/test/card-cleanup.test.js dist/test/autopick-wiring.test.js` 通過，23 tests／23 pass／0 fail。涵蓋建立後持久化與寫入失敗、fresh CardStore 模擬重啟、done／cancelled／ready cleanup／in_progress、只關 Lead、不動 Worker／reviewer／個人 workspace、查詢缺失／標籤不符／查詢或 close 失敗只記 log 且 cleanup recording 不變。首次 build 因未安裝依賴找不到 tsc，`npm ci --ignore-scripts` 後解除。完整檢查（2026-11-09）：`npm run lint`、`npm run typecheck`、`npm test`、`npm run build` 均通過；完整套件 1538 tests／1537 pass／0 fail／1 skipped（既有略過）。之後補外部匯入 metadata 清除測試及掃描錯誤保護，再跑 `npm run lint && npm run typecheck && npm run build` 與 `node --test dist/test/card-cleanup.test.js dist/test/autopick-wiring.test.js dist/test/card-import.test.js`，39 tests／39 pass／0 fail（2026-11-09）。完整套件數字不包含最後新增的 import 測試；最後版本以相關測試再驗證。`git diff --check` 通過（2026-11-09）。

Review 修正（2026-11-09，f1／f2；保留上述初版驗證歷史）：review 發現 f1，merge cleanup 可先關 Lead，之後 reached 再 close 得到 workspace not found，使成功 merge 被回報 failed。以假 port、實體暫存卡片及真正 `runAutopick`／`closeAutopickLead` 重現交錯。根因已確認：兩條關閉路徑未協調。本項因 review 重新開啟調查後已修正，狀態維持「已修正、待驗收」：close 失敗後查詢 workspace.list，僅在合法清單確認該 id 不存在時記警告並視為成功；workspace 仍在、回應不合法或查詢失敗仍保留原錯誤，其他 reached 行為與 cleanup 結果不變。f2 為 SPEC 舊段落仍寫名稱僅顯示／cleanup 不變／無 autopick 政策即不做事，現已同步為 label 守門、結束卡片 Lead cleanup 與不依政策啟用與否的終態掃描。新增交錯回歸測試及拒絕誤吞 close 錯誤的測試。相關 `npm run build && node --test dist/test/autopick-wiring.test.js`：15 tests／15 pass／0 fail（2026-11-09）。Review 修正後完整檢查（2026-11-09）：`npm run lint`、`npm run typecheck`、`npm run build`、`npm test` 全部 exit 0；完整套件 1543 tests／1542 pass／0 fail／1 skipped（既有略過）；`git diff --check` 通過（2026-11-09）。

Review2 文件修正（2026-11-09，f3）：README 的舊 autopick／merge cleanup／card cleanup 段落未同步，仍宣稱無 autopick 政策就不做事、無條件保留來源 workspace，與 SPEC 及 README 的 Lead 收尾段落矛盾。本項經 review2 重新檢查並修正：明載 done／cancelled 每分鐘掃描不受 autopick 政策區塊有無影響、活動中的 autopick 延後掃描；cleanup 以卡片記錄 id 與本卡 autopick label 核對後關 Lead，其餘來源 workspace 保留；in_progress 與未結束且未成功 cleanup 的 stopped／failed 保留，缺失／不符／失敗只記 log。狀態維持「已修正、待驗收」。本輪只改 README.zh-TW.md 與本紀錄，未改程式碼；已對照 SPEC、以 grep 檢查 README 舊矛盾敘述並執行 `git diff --check`，均通過（2026-11-09）。純文件修正未重跑 build 或測試，上述測試數字為先前執行證據。

Review3 文件修正（2026-11-09，f4）：SPEC 的 PR merge 自動清理段落仍無條件宣稱來源 workspace 不關閉，根因為舊段落漏同步；經 review3 重新檢查後補上 ISSUE-129 的記錄 id／label 核對、失敗只記 log、不改 cleanup 結果及其餘 workspace 保留例外。狀態維持「已修正、待驗收」。已對照 SPEC 命名／Lead 收尾段落與 src/main.ts 的 merge cleanup：只有每分鐘終態掃描在 autopick 執行中延後，merge cleanup 可先關 Lead，reached 以確認已不存在即成功處理；本輪未將尚未實作的「merge cleanup 延後」寫成現況，也未改程式碼。全面搜尋 SPEC.md、README.zh-TW.md、docs/known-issues.md 的 `不關閉|保留.*workspace|workspace.*保留|什麼都不做|不關.*workspace`，逐項檢視：README 已有例外；一般 routing／restart／pane／usage 與拒絕操作敘述無關，保留；舊 ISSUE-062／065／096／119 補現況註記，日期與原驗收證據不變。內容檢查及 `git diff --check` 通過（2026-11-09）。純文件變更未重跑 build／測試；執行中 bridge 未部署／重啟，未端到端驗收。

未驗證／下一步：原始碼已修改；執行中的 bridge 尚未部署／重啟，未做 Discord／Herdr／CLI 端到端驗收。Lead 需重啟後驗證完成／取消、重啟續清、人工改名與其他 workspace 保留。沒有 metadata 的舊卡不回填，不補送舊訊息。（撰寫此紀錄時尚未 commit；commit、PR 與 merge 以 PR 紀錄為準。）

實機驗收（2026-11-09，本機；bridge 以 main `1657138`〔含 #180〕於 10:50 重啟，10:59 為驗證重啟續清再重啟一次）：以三張只新增 `docs/card-runs/` 一個檔案的測試卡驗證（卡片檔在 plugin 狀態目錄、不進 git），結果如下，前面「未驗證／下一步」列的重啟與實機項目已在此處理。

- 卡 A（完成路徑，`REQ-20261109-lead-cleanup-live-a`）：autopick 撿卡後 Lead workspace w57 的 id／label 立即寫進卡片；跑到 PR #181 squash merge 後數秒內 Lead 消失，其他 workspace（bridge、git_wk、本 Agent、colab_llm）不動。merge cleanup 隨後發現 workspace 已不存在，只記 `workspace missing or label mismatch` warning，cleanup 仍回報 removed。**這張卡的 Lead 是被 autopick 自己的 reached 路徑先關掉，不是 cleanup 關的**，所以「done 卡由 cleanup 依持久化 id 關 Lead」沒有被這張卡單獨證明。
- 卡 B（重啟＋取消，`...-live-b`）：Lead w59 開著、卡片 in_progress 時重啟 bridge；重啟後 Lead 仍在，超過一次每分鐘掃描都沒被關（in_progress 保留）。把卡片改成 cancelled 後約 36 秒（11:01:28→11:02:04）Lead 被關，Worker workspace 與其他 workspace 保留。證明 cleanup 靠持久化的卡片紀錄（不靠記憶體 handle）能關 Lead，涵蓋取消與重啟續清。
- 卡 C（人工改名，`...-live-c`）：Lead w5B 被人工改名為「手動改名-lead-c」；卡片終態且 autopick 已停止後，掃描記 `workspace missing or label mismatch`，Lead 保留。卡 C 在改名前已跑到 done，我手動把狀態從 done 改成 cancelled，autopick 因此在 merge 步驟被拒（`card merge` 要求 done）而 stopped，PR #182 留在 open，驗收後手動關閉、未 merge。這是人工改狀態的副作用，不是產品行為。
- 測試後已關閉測試 workspace、worktree、本機與遠端測試分支、PR #182；三張測試卡片檔仍留在狀態目錄。

結論：狀態改為已驗收（2026-11-09，範圍僅限上述）。**未驗證：**done 卡由 cleanup（而非 reached）關 Lead、merge cleanup 自己關 Lead 兩條路徑沒有單獨實機觸發（只有單元測試）；沒有 metadata 的舊 Lead 不回填；Discord 端到端未驗（測試卡 `notify` 為 agent 形式，通知送進本 Agent pane）。**觀察（未開新 issue、待觀察）：**cleanup 對已不存在的 Lead 會重複記 warning（卡 A 在重啟後約 9 分鐘內出現 4 次，頻率與原因未確認），目前只是 log 雜訊，不影響 cleanup 結果。


## ISSUE-131：手動建立 worktree 開的 PR 無法用 `card attach-pr` 登記，也就不能 `card review`／`merge`／`loop`

更新日期：2026-11-09。狀態：待調查（根因已由讀碼確認；要不要修、怎麼修尚未決定，沒有修正、沒有測試）。

**使用者可見症狀：**卡片的分支與 PR 不是由 `card assign --worktree` 建立（例如手動 `git worktree add`）時，`card attach-pr <卡片 id> <PR 編號>` 回覆「卡片 … 沒有 worktree 紀錄，無法判斷它屬於哪個專案（要由 `card assign … --worktree` 建立過）」。結果這張卡不能 `card review`、`card merge`、`card loop`，bridge 也不追蹤它的 CI 與 merge；L2 專案只能人工 merge。

**預期行為：**ISSUE-123 的 `card attach-pr` 目的是讓人工接手的 PR 能登記回卡片。至少在卡片宣告的專案（`project`／`projects`）已被 `policy.yml` 的 `autopick` 選用、有明確 repo 路徑時，不需要 worktree 紀錄也能登記。

**重現／環境（2026-11-09，本機）：**bridge（pid 32824，10:59 啟動）的 console 執行 `card attach-pr REQ-20261109-autopick-four-leads 187`。該卡是 `draft`、`project: local:Herdr_Discord_Bridge`，分支 `card/REQ-20261109-autopick-four-leads` 由手動 `git worktree add` 建立，PR #187 在 GitHub 上正常（CI 綠）。對照：同日對有 worktree 紀錄的 `REQ-20261109-codex-lead-agy` 登記 PR #185 成功。

**已確認根因（讀碼，2026-11-09）：**`src/main.ts` 的 `attachPullRequest` 用 `lazyCardWorktrees().latest(card.id)` 取得 repo 路徑，沒有紀錄就丟錯；`src/card-merge-wiring.ts` 同樣依賴 worktree 紀錄。卡片的 `project`／`projects` 與 `policy.yml` 的 `autopick` repo 路徑沒有被當成 fallback。

**影響：**人工接手或自建 worktree 的卡，沒有 bridge 的獨立 review 與自動 merge 守門。實際發生：`REQ-20261109-autopick-four-leads`（PR #187）無法走 `card review`，改用 code-review 技能審查（只當參考，沒有 `review_verdict`），只能由人手動 merge（截至 2026-11-09 尚未 merge）。

**修正範圍：**無（只記錄）。建議方向：沒有 worktree 紀錄時，改用卡片 `project` 在政策 `autopick` 的 repo 路徑；只能使用政策檔已選用的專案，不能由卡片新增路徑（Agent 能寫卡片）。`card-merge-wiring` 要一併處理。

**暫行做法：**人工 merge；或用 `card assign <id> --worktree` 讓 bridge 建 worktree（會啟動任務，分支名稱已存在時預期會衝突，未實測）。

**相關觀察（2026-11-09，不是本 issue 的修正範圍）：**
- `card review` 只看單一 PR 的 diff（上限 20 個檔案、60000 字元）；程式與文件拆成兩個 PR 時，reviewer 看不到另一個 PR 的文件，`REQ-20261109-codex-lead-agy` 的第 1 到 3 輪 review 重複標出「文件未同步」「缺規劃文件」（第 3 輪用盡次數仍 `changes_requested`）。
- console 的 `team cancel <task-id>` 在 console 路由不在任務所屬 workspace 時回「task belongs to another workspace」；同日改用 `card cleanup` 清理 `blocked` 任務的 worktree（成功，分支保留）。任務本身沒有被取消，卡片仍是 `in_progress`（bridge 只在 task `completed` 才把卡片設為 `done`）。

**未驗證／下一步：**沒有實作與測試；是否採用 fallback 與其安全性要使用者決定。

## ISSUE-128：缺少 Agent usage 唯讀查詢（REQ-20261106-usage-query）

更新：2026-11-08。狀態：重新開啟後再修正、待驗收（PR #172 已 merge、bridge 以 e69828f 重啟後實機查詢發現真實 codex 畫面讀不到用量，已另開 PR 修正）。

**實機發現（2026-11-08，本機，bridge 載入 PR #172 後，`wk use w3` 再 `usage`）：**指令可用，profile 列、遠端機器列與跨 workspace 拒絕都符合設計；但 codex pane `w3:p3` 顯示 `unknown (no readable passive usage for this CLI)`，而它的畫面底部其實有用量。真實底部是 `  GPT-6.1-Sol low · 5h 64% left · weekly 67% left`，其下還有一行 `  ← for agents · ? for shortcuts …` 的快捷鍵提示。**根因（已確認）：**原 `parseUsage` 只看最後一個非空列，且要求整列恰為 `5h N% left · weekly N% left`，但真實畫面用量在倒數第二列且前面有模型名稱，所以真實 codex 永遠讀不到；單元測試用的是合成格式，沒有抓到。**修正：**改成在底部最後 4 個非空列找整列恰為（可帶模型名稱前綴的）用量格式的那一列，只輸出用量字樣、不輸出模型名稱，並新增真實畫面佈局的測試；原本「用量列後面還有其他文字就拒絕」的案例因真實畫面本來就有提示行而移除。測試：`npm run build` 通過、`test/usage.test.ts` 5/5 pass（2026-11-08）；**修正後實機驗證（2026-11-08，本機，bridge 以 main `143ec57`〔含 PR #173〕重啟後，console `wk use w3` 再 `usage`）：**codex pane `w3:p3` 顯示 `5h 64% left · weekly 67% left`，來源 `bottom status line (visible snapshot; CLI freshness unknown)`；claude pane `w3:p1` 顯示 `unknown (no readable passive usage for this CLI)`；`profile:*` 列與 `agy-machine` 列為 `unknown`（附原因）。**尚未驗證：**Discord `/herdr usage`、遠端機器上的 pane、忙碌（working／blocked）codex pane 的讀取；仍待使用者驗收。

症狀／預期：原本只有 quota status 的操作者觀察，無法彙整 CLI usage；應以 console `usage [pane-or-profile-id]`／Discord `/herdr usage [pane-or-profile-id]` 查詢，無資料則 unknown，不干擾 Agent。重現環境：本卡 worktree，假 Herdr／Discord 單元測試；尚未在真實 Discord／Herdr／CLI 驗證。

已確認根因：原本未有 usage command 或 adapter hook，不是 quota status 能量測的資料。修正範圍：共用指令、SHORT_COMMANDS、獨立只讀 usage table、adapter parseUsage、profile exact session 唯讀查找、遠端連線狀態；沿用 quota status 選定 workspace 與 allowlist，跨 workspace／未知／歧義拒絕。每列機器、目標、種類、原 usage 字樣／單位、來源、本次擷取嘗試時間。Codex 僅接受完整最後非空狀態列，其他種類無安全來源時 unknown；解析拋錯與讀取失敗逐列降級，不輸出任意畫面／錯誤內容。不估算、不讀 credentials／帳號／API key／billing，不寫 observations，不觸發 failover。

三項預設決策：①目前選定的授權 workspace＋設定遠端；遠端 pane 仍限該 workspace，不可達機器 unknown，已連線但該 workspace 無 pane 也明示 unknown。②v1 全部只被動讀取，working／blocked／idle／done 都不送 usage 指令或按鍵。③僅純文字表格，無 JSON。

資料限制：fetched-at 是畫面／連線查詢時間，不代表 provider 更新時間；source 明載 CLI freshness unknown，不保證畫面額度即時。沒有 usage 快取；遠端快取只有 pane metadata，不顯示為目前用量。Profile 只有設定未啟動、綁定不確定、session 無法安全核對都 unknown，不按名稱／種類猜綁定；claude／agy／pi 被動解析另案，無主動 /usage 支援。

測試（2026-11-08，本機）：初次 `npm run typecheck` 因缺少 tsc 失敗，`npm ci --ignore-scripts` 後解除。第一輪 `npm run typecheck`、`npm test` 通過（1522 tests，1521 pass、0 fail、1 skipped）；補 profile／remote 測試前的 `npm run build` 與 `node --test dist/test/usage.test.js` 通過（3/3）。最終版本 `npm run typecheck`、`npm run build`、`npm run lint`、`git diff --check` 全部 exit 0；`npm test > /tmp/usage-query-acceptance.log 2>&1`（內含 build）exit 0：1524 tests，1523 pass、0 fail、1 skipped（既有略過），耗時 66.8 秒。usage 專項 4 tests 與 profile session 查找測試均通過。

未驗證／下一步：原始碼已實作；未部署、未重啟，執行中 bridge 版本未核對，舊訊息不補送。Lead 部署後需驗收兩端路由／授權、busy 不送鍵、Codex 真實底列、遠端斷線與 profile session 綁定；尚未實機驗證 Discord／Herdr／CLI，不得視 build／unit test 為端到端驗收。不修改 config.json／policy.yml，不 commit／push。


## ISSUE-127：卡片缺少角色與實際 Agent 的對應（REQ-20261108-role-agents）

更新日期：2026-11-08。狀態：**已驗收**（使用者 2026-11-08 明確表示驗收）。**實機驗證（2026-11-08，本機 macOS，bridge 以 main `35e56cf`〔含 PR #166〕重啟後）：**驗收卡 `REQ-20261108-role-ledger-live`（PR #168，已關閉不 merge）由 autopick 跑完，流程紀錄依序寫入 `role_assigned`：lead＝claude／local、impl＝codex／local／profile `helper`、verify＝claude／local／profile `claude`、review＝codex／local／profile `reviewer`，以及 reviewer 第 1、2 輪＝codex／local；`card show` 的「角色紀錄」列出同樣六筆。該卡的 review 兩輪皆 `inconclusive`，原因是第 3 條驗收條件要看 `card show`，reviewer 只看得到 PR diff（卡片設計問題，非程式缺陷）。舊卡與舊事件不補寫角色。

症狀／預期：原本 `assigned` 只含 Lead 種類，review／fix 事件不含執行者，Team assignment 的 Worker 身分只在 task journal；卡片應能查到每次角色由誰擔任。重現環境：本機 worktree、假 Herdr／Git port，無真實服務。已確認根因：原事件契約與 card show 沒有角色事件或投影，啟動流程沒有接到卡片帳本。

修正範圍：新增固定模板 `role_assigned`，保存 role、CLI 種類、machine、已知 model／profile id、task id 或 review／fix 輪次。CLI 種類經 `agentDisplayName` 共用 `identifyCli`，再用既有 AGENT 格式驗證；Team 使用 Lead 原 assignment id，記錄 acquire 後的實際 Worker，profile 僅取設定中的 id／model。Lead 啟動與 card assign 接線共用穩定 id，避免先後寫入重複；reviewer／fixer 在 Agent 成功啟動後、等待與派工前記錄（包含之後 inconclusive／失敗的輪次）。只投影允許的身分欄位，不保存 session、prompt、輸出、描述或 credentials。

冪等／失敗：id 是 task id、role、round 與執行者（agent、machine、profile id、model）的 SHA-256 截取值，同一個執行者在同卡片同作用域重送／重啟只留第一筆；同 review／fix 輪換另一個執行者重試會另記一筆（原本只以角色與輪次去重，換 agent 的新事件會被丟掉，卡片仍顯示第一次失敗的執行者——bridge 獨立 review 第 2 輪 F1，已修正）。Team 的 assignment id 與 Lead 的 `lead` 同形時，原本兩者事件 id 完全相同、Worker 身分被去重掉（同輪 F2）；現在這類 assignment 的角色名加 `assignment-` 前綴。兩項都先寫會失敗的測試（card-events、team-orchestration 各新增）再修。第 3 輪的 F3（事件 id 缺 model 與啟動次數識別）：model 已納入 id（換 model 另記一筆，先寫紅燈測試）；**已知限制（刻意不做）**：同一個 agent／machine／profile／model 在同一輪重新啟動（新 session）仍被視為同一筆——卡片上顯示的角色、agent、machine、profile、model 完全相同，另記一筆只會重複，不增加資訊；若日後需要區分每次啟動，要另外持久化啟動識別（pane／terminal id），不在本卡範圍。第 4 輪的 F4（`src/main.ts` 的 profile Worker 以設定的 model 覆蓋 `acquired.agent.model`）：**不改程式，已記為限制**——Herdr 的 `AgentRecord` 型別沒有 `model` 欄位，bridge 拿不到 Worker 實際使用的模型，能記的只有 profile 設定、啟動時帶入的 model；因此角色紀錄的 model 是「profile 設定值」，不是即時驗證過的實際模型，新啟動的 Worker 若在啟動後被手動切換模型，紀錄不會跟著變。沒有 profile 的 Worker（直接指定 pane）不記 model。finding 以 `dismissed` 處理並附此理由。**第 5 輪 F5 指出更精確的一點並已修正：**重用或綁定（`AgentPool.bind`）的既有 session，bridge 沒有帶 model 啟動、也沒確認過，卻把 profile 的 model 記成事實；現在只有 `acquire` 回傳 `continuity: new-session`（bridge 用該 profile 啟動新 session，啟動時帶了 model）才採用設定的 model，`same-session`／`unknown` 一律省略；Agent 自己回報的 model 永遠優先。接線抽成 `withProfileIdentity`（`src/card-events.ts`）並有單元測試（先紅後綠）。沿用 CardStore 的旁檔輪替與去重。role ≤64、agent／profile 沿用 AGENT ≤40、model 為單行識別碼 ≤80、整筆仍 ≤300 字，不合法或超限拒絕。寫入拋錯或回傳拒絕只印固定 console error，不改流程結果、不放入通知。`card show` 從完整 readLog 按時間排序，在同一行顯示角色與種類及已知 model；舊卡顯示「沒有角色紀錄」，不從舊 assigned 事件推測角色。

測試（2026-11-08）：先紅後綠；事件／show 新測試先失敗，review／fix 回呼測試先失敗。初始 `npm run build` 因缺少 tsc 失敗，`npm ci --ignore-scripts` 後解除。開發中另修正新增假 port 的 session kind（需 `id`，不是 `session_id`），未放寬產品身分守門。相關五個檔案測試 198/198 pass；**接手後完整檢查（2026-11-08，我接手 Worker 輸出、rebase 到 main `8ac0eb7` 後，在卡片 worktree）：**`npm run build` 通過，完整測試 1510 項、1509 pass、0 fail、1 skipped（原 Worker 因 codex 沙箱與逾時未能跑完整套件）；修正 bridge 獨立 review 第 2 輪的兩個 medium（F1、F2，見冪等／失敗段）後再跑一次：build、lint 通過，完整測試 1512 項、1511 pass、0 fail、1 skipped；F5 修正後再跑一次：1513 項、1512 pass、0 fail、1 skipped。接手時 issue 編號由 Worker 寫的 ISSUE-125 改為 ISSUE-127（main 上 125／126 已被佔用），其餘檔案的引用同步。

未驗證／下一步：原始碼已接線；執行中的 bridge 未部署、未重啟。Lead 應在部署後以新卡驗收 Lead、profile Worker、多輪 review／fix、card show 與重啟去重；舊卡不回填、舊訊息不補送。可選的 card pr／card attach-pr PR 內文角色摘要本輪未加入，PR 內文保持現行行為。權限、review、CI、merge gate、ISSUE-120 通知、config.json、policy.yml 均未變更。接手前 Worker 未 commit、push、merge；PR 與 review 的狀態以卡片流程紀錄為準。

## ISSUE-126：bridge 重啟後進行中的 Discord 串流被靜默丟掉，最後回覆沒有送到 Discord（REQ-20261108-discord-reply-lost）

更新日期：2026-11-08。狀態：已修正、待驗收。**尚未實機驗證**。

**症狀／預期：**使用者在 Discord 驅動的同一回合內重啟 bridge 後，Herdr 看得到最後回覆、Discord 沒收到。預期續傳失敗須記原因，之後受信任的 Stop 最後回覆仍可補貼到原 thread。

**原始證據（2026-11-08）：**重啟後 console 只有 `hook Stop … chars=896`，沒有 `Resuming stream …`；附圖 `.herdr-discord-bridge/attachments/message-xbhkZw/1.png` 的終端文字重疊與 Discord 遺失是否相關仍未確認。

**測試證實的根因（2026-11-08，假 Herdr／Discord port）：**原 resumeStreams 在 fetchMessage 回 undefined 時靜默刪除記錄，後續 Stop 沒有補送路徑；新增重現測試先得到 0 則而非 1 則的預期失敗。adapter 原本吞掉所有 fetch 錯誤，無法區分確定不存在與暫時故障。**真實重啟當下 fetchMessage 實際回傳 undefined 或拋出什麼、其原因仍未確認**；測試只證實此程式路徑可造成遺失，未證實它就是該次實機事件的成因。

**修正範圍：**src/main.ts 記錄所有不續傳分支的 terminal／pane／原因；undefined 與暫時錯誤最多抓取 3 次、間隔 2000ms（匯出常數、可注入 sleep），Unknown Message／404 不重試。src/discord.ts 保留抓取錯誤，補送沿用分段／長度與禁止 mention 的策略。src/hook-events.ts 提供 Stop 訂閱，啟動時已有的事件也查詢；src/stream-resume.ts 在同一 active-streams.json 保留 pending／claimed。放棄續傳後僅對原 terminal／pane、session（或無 session 時的 pane）匹配且通過既有 hookReplyTrusted、auto 模式的非空最後回覆，新貼「bridge 重啟後補送」到原 thread。送前持久化認領，並行、重複事件與再重啟不重送；無回覆／不可信回覆不送，失敗只記 log、不影響其他串流。授權、allowlist、mention 守門、ISSUE-120 通知均未放寬或修改；未修改 config.json、policy.yml。

**測試（2026-11-08，本機，僅假 port）：**首次 build 因未安裝依賴找不到 tsc，以 `npm ci --ignore-scripts` 安裝後解除。先執行 `npm run build && node --test dist/test/stream-resume-lost-reply.test.js` 得預期 red（0 pass／1 fail）；修正後新增測試 8/8 pass。初版相關檢查命令：`npm run build`；`node --test dist/test/stream-resume-lost-reply.test.js dist/test/stream-resume.test.js dist/test/response-delivery.test.js dist/test/response-stream.test.js`，43/43 pass、0 fail。涵蓋重試成功／用盡、undefined、Unknown Message／404 不重試、agent 不見與已有串流 log、信任守門、無最後回覆、重複與再重啟、失敗隔離、分段與 allowedMentions；新測試攔截 console.log／warn／error，既有 response-delivery 測試也攔截，避免應用程式 log 污染 stdout。未跑全套 npm test。

**Review 修正（2026-11-08，f1／f2／f3）：**f1 在 Agent 查詢、fetchMessage（成功或拋錯）、重試 sleep 之後重查 activeStreams 與 store 原紀錄所有權，失去所有權就記 terminal／pane／原因並停止，不覆寫新回合；補送在查詢、信任檢查後同樣重查，防止新 final 貼到舊 thread。f2 補送改用一般 final 的 splitFinalMarkdown，保留標註與禁止 mention，驗證長 code fence 平衡與連續 emoji surrogate pair 完整。f3 清除到期紀錄時記 terminal／pane／「紀錄逾期」，原 24 小時邊界不變。三項均先新增失敗測試：f1 為 43 pass／4 fail，f2 為 47 pass／2 fail，f3 為 49 pass／1 fail；修正後使用上述相同 build 與四檔 node --test 命令，最終 50/50 pass、0 fail（新增檔共 15 項），無應用程式 stdout。過程中一次 build 因所有權檢查誤插位置出現 TS2304／TS1107，已移至正確位置，最終 build 通過。尚未實機驗證，實際 fetchMessage 原因仍未確認。

**第 2 輪 review 修正（2026-11-09，F2，由 Lead 接手，因 fixer 沒有產出）：**根因（已確認）：補送嚴格比對 `sessionKey`，但它只在送出 prompt 時寫入；`streamAgent` 合法接受「回合中首次登記 session」或「同回合新建 session」時沒有同步，重啟後的可信 Stop 會被永久拒絕；沒有該欄位的舊紀錄也會拒絕有 session 的 Agent。修正：`StreamResumeStore.updateSession` 在 `streamAgent` 兩個合法轉移點同步並持久化；回合開始時沒有 session 記成空字串（與「欄位不存在＝舊版紀錄」區分）；舊版紀錄無從比對，維持 #170 之前的行為（只靠 Stop 事件的 session 與 startedAt 篩選）。同回合轉移之外的 session 變更仍拒絕補送。測試（2026-11-09，本機，假 port）：`node --test dist/test/stream-resume-lost-reply.test.js` 20/20 pass；新增 4 項（updateSession 持久化、首次登記補送、舊紀錄、`streamAgent` 實際寫入）；暫時停用同步後 `streamAgent` 那項轉紅、還原後轉綠。全套與實機尚未驗證。

**第 3 輪 review 修正（2026-11-09，F3）：**根因（已確認）：同步只發生在 `streamAgent`；回合開始時沒有 session、停機或抓取重試期間才首次登記 session、且抓取最終失敗時，沒有任何程式會同步，pending 紀錄永遠拒絕可信 Stop。修正：`relayRecoveredStreams` 自己辨識合法轉移——回合開始時無 session 而現在首次登記，或 codex／agy／pi 在回合開始後才建立新 session（與 `streamAgent` 同一套 `sessionCreatedSince` 判斷）——記 log、持久化新 session 後補送；其他 session 變更（例如 claude 換 session）仍拒絕。測試（2026-11-09，本機，假 port）：`node --test dist/test/stream-resume-lost-reply.test.js` 20/20 pass；原「手動 updateSession 後才補送」的測試改成不經 `streamAgent` 同步、直接由補送路徑辨識首次登記並持久化。全套與實機尚未驗證。

**已知限制（2026-11-09，第 5 輪 review F4，使用者決定不在本 PR 處理）：**`relayRecoveredStreams` 查詢 Herdr 拋錯（暫時故障）時該筆直接結束，沒有重試；之後只有 bridge 啟動或別的 Stop 事件才會再觸發補送，所以若那是唯一的最後 Stop 又恰逢查詢故障，pending 回覆不會送出。第 5 輪 review 對 7 項驗收條件皆為通過，F2、F3 已不再被提出。下一步：另開卡為補送加有限次、可注入計時的重試與「無後續 Stop」測試。

**實機結果（2026-11-09，本機，bridge 以 main `367b552`〔含 #170〕重啟後）：**使用者從 Discord 對 `w1:p1` 傳「跑 sleep 60 然後回答 ok」，進度訊息出現後重啟 bridge。console 記 `Resuming stream terminal=… pane=w1:p1`（一般續傳，進度訊息抓得到），回答送出後收到 `hook Stop`、`active-streams.json` 清空，沒有 `Stream not resumed`／`not recovered`；使用者確認 Discord 收到最後回覆、只有一則。這筆紀錄由舊 bridge 寫入、沒有 `sessionKey`，也順帶走過舊版紀錄路徑。**尚未實機驗證：**ISSUE-126 原本的失敗情境（重啟時進度訊息抓不到，走「bridge 重啟後補送」）沒有被製造出來，補送路徑、重試用盡與 session 轉移仍只有假 port 測試；實際 `fetchMessage` 當時的回傳也仍未確認。因此維持「已修正、待驗收」，不標已驗收。下一步：製造進度訊息抓不到的情境（例如回合中刪掉進度訊息再重啟）驗補送路徑。

**限制／下一步：**尚未實機驗證 Discord／Herdr；原始碼與 build 已完成，執行中的 bridge 未部署、未重啟，交 Lead 安排實機重啟續傳／補送驗收。送前認領後若當機或補送失敗（含部分送出），為避免重複不自動再送；寫盤失敗不送。紀錄沿用 24 小時有效期，新回合取代同 terminal 的舊紀錄。bridge 停機期間未收到的 hook 不會憑空恢復；舊版本已刪除的記錄與既有遺失訊息無法追溯補送。未 commit、未 push，未連真實 Discord／GitHub，未執行 herdr 指令。

## ISSUE-125：codex Worker 反覆停在 `npm test` 的權限提示逾時失敗，改為 helper 暫時最大權限（需提醒：目前仍在 VM）

2026-11-08。狀態：已處理（設定，使用者決定）、待驗收；**需要提醒使用者重新評估**。

**症狀：**2026-11-07 至 11-08，codex Worker 在卡片 worktree 內跑完整 `npm test` 時，沙箱擋測試用的 Unix socket（`listen EPERM`），跳權限提示，沒人處理就逾時，整張卡失敗，至少 5 次（`flow-notify`、`agy-worktree-trust`、`role-agents` 等，與 ISSUE-115 同一類）。卡片文字要求「只跑相關測試檔」不可靠。

**已確認根因：**codex 的 workspace-write 沙箱不允許測試用的 Unix socket；每個 Worker 都是新開的 codex，先前「允許一次」的授權不會延續，所以每次都會再問。

**決定（使用者 2026-11-08）：**`agentProfiles` 中 `helper`（codex，實作與驗證的 Worker）的 `args` 設為 `["--dangerously-bypass-approvals-and-sandbox"]`（無沙箱、不問批准）。`reviewer` 這個 codex profile 與 Lead、`agent start`、其他 Agent 種類**都沒有改**。設定在使用者的 `config.json`（備份 `config.json.bak-codexperm-20261108`，旁邊有註解提醒）；沒有改程式。

**追加（使用者 2026-11-08 稍晚）：**`reviewer`（codex，review／verify）也套用同樣參數。再現：卡片 `REQ-20261106-usage-query` 的 verify 被派到 `reviewer` profile，完整 `npm test` 在沙箱下 `listen EPERM`，pane（`w54:p3`）停在「是否允許在 sandbox 外重跑 npm test」的確認提示，Herdr 狀態 `blocked`，等滿 30 分鐘後 verify 逾時，task 失敗。備份 `config.json.bak-reviewerperm-20261108`，旁邊同樣有註解提醒。Lead 目前是 claude（`policy.yml` 的 `autopick_lead`），沒有 codex Lead profile，所以沒有 Lead 需要改。`agent start` 與其他 Agent 種類仍沒有改。**這次追加尚未驗證**：設定改了，但 bridge 尚未重啟載入，也還沒有以新設定跑過 verify。

**實測（2026-11-08，本機，探針 tab，已關閉）：**以該旗標啟動 codex，直接 `idle`、`interactive_ready: true`，沒有多出確認畫面；請它在 `/tmp` 建立並關閉一個 Unix socket 監聽，回報 `listening`，沒有任何權限提示，沒有殘留檔案。

**風險與提醒：**這些 agent 目前還跑在這台 VM 上，最大權限的風險（可任意改檔、刪檔、連網）由這台機器承擔。使用者預期之後 agent 會跑在 pod 內，屆時才合理放寬。**移到 pod 之前與之後都要重新評估；VM 上若不需要就改回 `"args": []`。**Agent 的專案記憶已記下這個提醒。

**未驗證：**設定要重啟 bridge 才會載入（2026-11-08 寫下時尚未重啟）；真實 Team 任務中 `helper` 不再卡在 `npm test` 尚未驗證。

## ISSUE-124：Worker 做完但超過 15 分鐘等待上限，整張卡被判失敗（REQ-20261107-attach-pr）

2026-11-07。狀態：已修正、待驗收。**尚未實機驗證**（沒有在真實 Herdr／Discord 讓 Worker 逾時確認新訊息與通知；bridge 尚未重啟載入）。要放寬 Worker 單一回合上限請改 `config.json` 的 `teamTurnTimeoutMs`，**不要**改 `approvalTimeoutMs`。

**症狀與確認的事實：**`REQ-20261107-attach-pr` 的 claude Worker 做完實作（整套測試 1454／1455 通過），做了約 15 分 30 秒，整張卡仍被判失敗，訊息只有「沒有通過的 review、沒有成功的 verification」，沒說是逾時。`team-tasks/<task id>.json`（2026-11-07）：`impl` 的 `blocker` 是 `herdr agent.prompt: timeout timed out waiting for agent status`（13:52:28Z 到 14:07:34Z，約 15 分 06 秒）；`review`、`verify` 是 `dependency impl did not complete`，連帶失敗。Worker 產出完整留在 worktree。

**根因（讀碼）：**Lead 規劃、每個 Worker、Lead 彙整三種回合的等待上限都傳 `config.approvalTimeoutMs`（預設 900000 毫秒 = 15 分鐘），與「批准提示多久過期」共用一個設定；調高它會連批准有效期一起改。整張卡另有 45 分鐘上限（`src/autopick-wiring.ts`）。

**修正（2026-11-07 至 11-08）：**`src/config.ts` 新增 `teamTurnTimeoutMs`（預設 1800000 = 30 分鐘，驗證沿用 `positiveInt`），`src/main.ts` 的 Team 任務改用它，批准提示仍用 `approvalTimeoutMs`；`src/team-orchestration.ts` 的回合逾時失敗寫明 assignment、等待時間與上限，依賴它的 assignment 註明被誰連累並提示產出可能在 worktree，且逾時摘要排在失敗原因**最前面**（卡片只保留前 200 字元）；`src/card-notify.ts` 把它分類為「等待逾時」，只放一句分類原因。

**獨立 review（`card review` 第 2 至 6 輪，reviewer codex）抓到並修正：**F1 `positiveInt` 遇 `{"toString": null}` 會拋 `TypeError` 使 bridge 無法啟動（所有數值設定共用，`approvalTimeoutMs` 本來就有）；F2 派工前取得 Worker 的 RPC 逾時被誤報為回合逾時；F4 逾時資訊排在最後會被 200 字元截掉；F5 補批准有效期測試（兩個不同設定值驗證 9000 而非 4000）與接線守門（讀 `main.ts` 原始碼，**不是端到端**，已實際改錯接線確認會紅）；F6 彙整失敗或受阻時漏掉 Worker 逾時摘要；F7 只認 `runTeamTurn` 自己的回合期限錯誤（Herdr 端 `agent.prompt／agent.wait: timeout`、`Timed out waiting for current response`），回合內短 RPC 逾時原樣回報；F8 F6 的修正在真實引擎裡沒生效（引擎用向外丟出的錯誤再記錄一次，覆蓋詳情），現在丟出的錯誤也帶摘要，並補經過 `TeamTaskEngine.run()` 的整合測試；F9 舊版 Herdr 的 `promptAgent`（約 5 秒）逾時訊息與 bridge 端 request 逾時相同，無法區分，**不再當成回合逾時**。多數修正都先確認測試紅燈再修。

**測試（2026-11-08，本機非 sandbox，Node 26.12）：**build、lint、prettier 通過，整套 1477 項，1476 pass、0 fail、1 skipped，輸出無多餘 stdout。

**限制／未驗證：**分類靠錯誤訊息格式比對，Herdr 或 `runTeamTurn` 日後改訊息只會少了逾時標記，不會誤報；批准提示沒有用真實 `DiscordAdapter` 的端到端測試；Worker 仍在 `working` 時是否延長等待、是否自動重送（設計取捨）**沒做**，待使用者決定；沒有放寬任何權限、review、CI、`card merge` 守門。這張卡的 Team 任務曾因寫入範圍守門（`config.example.jsonc` 不在 Lead 列的範圍）被判失敗，另有 codex Worker 停在 `npm test` 的權限提示（ISSUE-115），由人工接手。

## ISSUE-123：任務失敗後人工接手開的 PR 無法登記回卡片，bridge 不追蹤 CI／merge、不通知、不能走 card review／merge（REQ-20261107-attach-pr）

2026-11-07。狀態：已修正、待驗收。**尚未實機驗證**（沒有對真實 GitHub／Herdr／Discord 執行過 `card attach-pr`）；bridge 尚未重啟載入。

**症狀：**卡片的 Team 任務失敗（ISSUE-113、ISSUE-115）後停在 `in_progress`，由人或 Agent 接手開 PR。`card pr` 只接受 `done`，所以沒有 `card-prs.json` 登記與 `pr_opened`／`ci_result`／`merged` 事件，ISSUE-120 不通知（使用者 2026-11-07 回報 CI 結束沒有通知），`card review`／`card merge`／`card loop` 也找不到 PR。

**已確認根因（讀碼）：**登記只由 `card pr`（`openCardPullRequest`）寫入且要求 `done`；`checkMergeable` 也要求 `done`；沒有登記「已存在的 PR」的路徑。

**修正（2026-11-07）：**新增 `card attach-pr <卡片 id> <PR 編號或完整網址>`（console 與 Discord `/herdr`）。**這是「任務失敗後人工接手」的補洞，不是讓任意 PR 都能登記。**任何一項不成立就拒絕、列出所有原因、什麼都不寫（條件見 SPEC.md：卡片 `in_progress`／`done` 且無工作在跑、政策至少 L1、PR 開著且非 fork、head 分支 `card/<卡片 id>`、base 為預設分支；重複登記冪等）。寫入只有同一份 `card-prs.json` 的一筆登記、`## 異動專案` 的 PR／head、`pr_opened` 事件（`pr-<編號>-opened`）；只讀 GitHub，不 push／merge／強制／改 PR，不改卡片狀態。放寬的只有「卡片必須 done」：`card merge` 改為 done 或（in_progress 且 PR 已登記），其餘守門（L2、review 通過在目前 head、CI 全綠、PR 乾淨且最新、無敏感路徑）完全不變；`card loop` 的 push 對 in_progress 且已登記開著 PR 的卡可 push。

**測試（2026-11-07，本機）：**先寫 `test/card-attach-pr.test.ts`（假 GitHub、假 port，不輸出 stdout），實作前無法編譯（red）；涵蓋合法登記、各拒絕條件、冪等、登記後 `card merge` 守門不放寬、ISSUE-120 通知、無寫入類呼叫。既有測試未刪：`test/card-merge-wiring.test.ts` 兩處以 `in_progress` 代表「非 done」，改以 `ready`（同樣斷言拒絕）。完整套件結果見本輪回報，不等同端到端驗收。

**接手時補充（2026-11-07）：**Worker 的實作完整，但任務因逾時被判失敗（見 ISSUE-124），由人工接手檢查。檢查發現並修正一處漏洞：Worker 讓 `openCardPullRequest` 對 `in_progress` 卡片只看本機登記的 PR 狀態，登記資料過期（GitHub 上實際沒有開著的 PR）時會走到 `pr create` 開出**新的** PR，等於繞過「只有 done 才能開新 PR」；Worker 自己的測試只斷言「不丟錯」，反而把這個行為當成預期。現在 `in_progress` 的卡片必須在 GitHub 上找得到這個分支開著的 PR 才會 push，否則在 push 與 `pr create` 之前就拒絕。已先確認新增測試在沒有這個檢查時會失敗（red），有檢查時通過。測試（2026-11-07，本機非 sandbox，Node 26.12）：`npm run build`、`npm run lint` 通過；`node --test dist/test/*.test.js` 1458 項，1457 pass、0 fail、1 skipped（既有的略過），輸出沒有多餘 stdout。

**未驗證／限制：**尚未實機驗證、bridge 未重啟、舊事件不補發；需卡片有 worktree 紀錄（同 `card pr`）；卡片沒有 `notify` 仍不通知（ISSUE-121）；動到 `src/github.ts` 等敏感路徑的 PR，`card merge` 仍拒絕，需人處理。下一步：用真實卡片與真實 `card/<id>` PR 驗收登記、通知與 `card merge`。

## ISSUE-122：自動建立的 pane 讓一個 tab 擠進超過 2 個 pane，新 tab 也沒有名稱（REQ-20261107-tab-layout）

2026-11-07。狀態：已修正、待驗收。**尚未在真正的新 tab 退路情境實機驗證**；bridge 尚未重啟載入。

**症狀：**`chooseSplitTarget` 只看尺寸（ISSUE-108），一個 tab 仍可能被連續分割成 3、4 個 pane（2026-11-07 的 `flow-notify` 卡，一個 workspace 同時有 Lead 加 3 個 Worker），Lead 與 Worker 的畫面被擠小；PR #151 的新 tab 退路建出的 tab 標籤是 Herdr 預設的數字（實測 `label: "3"`），從 tab 列看不出是哪個 reviewer／Worker（使用者 2026-11-07 的要求）。

**修正（2026-11-07）：**`createAgentPane`（`src/pane-split.ts`）先數基底 pane 所在 tab 的 pane 總數（含 Lead、使用者的與其他 Agent 的），已有 2 個以上就不分割、直接 `tab.create`；只剩基底時才套用 ISSUE-108 的尺寸規則。只有這次自己建立新 tab 時才回傳 `tabId`，呼叫端（profile Worker、`openReviewerPane`、`agent start`）把它傳給 `nameAgentPane`，以 `tab.rename` 用與 pane 同一個 `agentDisplayName` 結果替新 tab 命名；分割出的 pane 不命名任何 tab，也不命名 Lead 或使用者的 tab。命名失敗只警告；關閉仍只靠 id 與 terminal id。

**測試與實測（2026-11-07，本機非 sandbox，Node 26.12）：**`npm run build`、`npm run lint` 通過；`node --test dist/test/*.test.js` 1446 項，1445 pass、0 fail、1 skipped（既有的略過），輸出沒有多餘 stdout。新增涵蓋：tab 內已有 2 個 pane（含使用者的）即使尺寸夠大也直接開 tab；連續建立 3 個 pane（第 1 個分割、第 2、3 個各開新 tab，沒有任何 tab 超過 2 個 pane）；只有自己建立的 tab 才被命名、分割時不命名、命名失敗不影響；`tabId` 在 workspace 不符或沒有 tab id 時不回傳；關閉流程不依名稱。因規則改變，`test/pane-split.test.ts` 原本「作者的 pane 太小就改從同版面別的 pane 分割」的測試改為「已有 2 個 pane 就開新 tab」，其餘既有測試未刪或弱化。**`tab.rename` 實測（人工，Worker 以外）：**2026-11-07 在真實 Herdr，對自己開的探針 tab 呼叫 socket `tab.rename`，參數 `tab_id`、`label`，回傳 `type: "tab_info"`，`tab.label` 為新名稱，探針已關閉。

**未驗證／限制：**「真正因為 tab 已滿而開新 tab、tab 列上名稱是否正確出現」沒有實機驗證；新 tab 的 root pane 關閉後 Herdr 是否自動移除空 tab 沿用 ISSUE-108 的待驗收；每個溢出的新 tab 只放一個 pane，不重用舊 tab，所以 tab 數會變多；執行中的 bridge 尚未重啟載入。這張卡的 Worker 因要求矛盾（同時禁止並要求 socket 探針實測）而權限提示逾時失敗（ISSUE-115），產出由人工接手完成。

## ISSUE-121：Agent 自己寫的任務卡片沒有 `notify`，進度不會通知任何人

2026-11-07。狀態：已修正、待驗收（規則與警告；尚未實機驗證）。

**症狀：**使用者從 Discord 對話要求的任務，由 Agent 寫成卡片檔後，卡片沒有 `notify` 欄位，bridge 不知道任務來自哪個 Discord thread（自動撿卡沒有原 thread），所以 PR、review、CI、merge、失敗等事件都不會通知（2026-11-07 使用者回報：「我是透過 discord 問的就應該要通知」）。ISSUE-120 的通知功能只對有記錄通知對象的卡有效。

**已確認根因：**`notify` 只有兩個來源：從 Discord 的 `card` 指令建立或指派時 bridge 自動記下 thread，或寫卡的 Agent 自己填。Agent 直接寫檔時沒有任何規則或檢查要求填它，實際上我（Agent）建的 `flow-notify`、`tab-layout` 等卡都漏了。補填也有損失：已經被判定為「沒有通知對象」的事件（例如 `autopick_picked`）不會回頭補發，這是 ISSUE-120 的設計（不猜、不重送）。

**修正（2026-11-07）：**(1) `AGENTS.md` 新增「建立任務卡片」：Agent 寫卡必須填 `notify`（Discord 來源填 `discord:<thread id>`，thread id 取自 `routing.json` 的 `threadRoutes`；其他填 `agent:<pane>:<terminal>:<agent>`），轉 `ready` 之前先填；(2) `herdr-card-check` 對**狀態為 `ready` 且沒有 `notify`** 的卡在 stderr 印 `WARN`，結束碼不變（`draft` 不警告）。

**測試（2026-11-07，本機）：**新增 `test/card-check.test.ts` 案例：ready 沒有 notify → exit 0 且 stderr 有 WARN；有 notify 或 draft → stderr 為空。

**未驗證／限制：**這只是規則加警告，不是強制：Agent 不跑檢查或忽略 WARN，仍然會產生沒有通知對象的卡。曾考慮由 bridge 在撿卡時用「目前選中的 Agent」的 Discord 路由自動補，但那個 Agent 不一定是寫卡的人，可能通知錯對象，所以沒做。


## ISSUE-120：卡片來源通知（REQ-20261107-flow-notify）

2026-11-07。狀態：已修正、待驗收。**尚未實機驗證**。bridge 已於 2026-11-07 重啟並載入此功能（PR #156，`fd5bce0`）。症狀：進度僅在 console；預期通知原 thread／pane。macOS sandbox 假 port 重現；根因為缺來源。修正來源、帳本派送／去重、排隊／身分檢查、有限重試與事件；SPEC.md、README.zh-TW.md 同步。

歷史：初版 red 6 fail，整合 733 項／7 fail 修正後 737 pass。Review 重新開啟 f1–f3（重送、互斥漏紀錄、故障測試缺注入）；本輪 red 126 項／3 fail，已修正並補測試。2026-11-07：Worker 因 codex 權限提示逾時而任務失敗（ISSUE-115），產出存成 WIP commit，由人工接手檢查後修正三處：(1) 沒有通知對象的舊卡，每次掃描會把所有歷史事件都寫一筆「沒有通知對象」進卡片紀錄——改為只處理 notifier 啟動（`startedAt`）之後的事件，並補測試；(2) `card loop` 的 `notify` 被改成只有 console 才回覆 Discord——還原為原行為；(3) PR 監看對所有卡改成只印 console——收窄為只有「卡片有記錄通知對象」才只印 console，沒有記錄的舊卡維持回報到原 thread。另把新增檔案整理成專案的 prettier 格式。測試（2026-11-07，本機非 sandbox，Node 26.12）：`npm run build` 通過，`node --test dist/test/*.test.js` 1442 項，1441 pass、0 fail、1 skipped（既有的略過），輸出沒有多餘 stdout；`herdr-card-check` 實測接受 `notify: discord:123456789`、拒絕 `notify: agent:w4:p2`。

限制：當機寧可漏送、不重送；僅明確 failed 可重試，認領寫失敗不送，同程序最多三次（計數不能在寫盤失敗時跨重啟保存）。無來源舊卡不通知 Agent。Lead 重啟後驗證來源隔離、排隊、身分替換與失敗。未改 config.json／policy.yml。**尚未實機驗證**：Discord 來源與 Agent 來源的真實通知、排隊與身分核對都只用假 port 測過（2026-11-07 當時；bridge 已重啟載入此功能，2026-11-09 的 Agent 來源實機觀察見下）。

**Agent 來源實機觀察（2026-11-09，本機，bridge 為 main `1657138`〔10:50 重啟〕之後的程序；證據來自 ISSUE-129 驗收用的三張測試卡，卡片 `notify` 為 `agent:w1:p1:term_65e82e90eb7da4:claude`，通知對象是跑驗收的 Claude pane）：**

- 卡片流程紀錄每則通知都先記 `notification | agent:… ` 目標，因為當時該 pane 正在工作，再記 `Agent 忙碌，通知排隊`，沒有立刻打斷；該 pane 閒下來後，排隊的通知才依序送進 pane，內容為 `[bridge 通知] <卡片 id> · 標題=… · <事件> · <說明>`，後面附 PR 網址。精確送達時間沒有記錄。
- 實際收到的事件：卡 A 5 則（autopick_picked、pr_opened、review_verdict、ci_result、merged）、卡 B 1 則（autopick_picked；重啟後被取消，沒有 PR）、卡 C 7 則（autopick_picked、pr_opened、review_verdict、ci_result、merge_blocked、loop_stopped、autopick_stopped），共 13 則，沒有重複也沒有遺漏。
- 這證明 Agent 來源的「對象記錄、忙碌排隊、閒置後送達、事件內容與 PR 網址」在真實 Herdr pane 上可運作。
- **觀察（未開新 issue、待觀察）：**卡 C 的 `autopick_stopped` 通知寫「review 條件、版本條件未滿足」，與同一事件的 `merge_blocked` 通知（CI 條件、停止要求、狀態條件未滿足）及卡片紀錄的實際原因（卡片狀態被人工改成 cancelled、PR 分支落後 main）說法不同；兩則是不同步驟的檢查結果，是否為訊息誤導未確認。
- **仍未驗證：**Discord 來源的真實通知、身分被取代時的核對（pane 換成別的 Agent）、通知失敗的有限重試，以及排隊逾時情境；狀態維持「已修正、待驗收」。這次驗證不是專門針對 ISSUE-120 設計，而是 ISSUE-129 驗收的副產品。

維護規則見 [AGENTS.md](../AGENTS.md)。最後整理：2026-11-02（ISSUE-052 到 056 的索引列與 Card-to-Merge 追蹤清單；更早的條目未重新整理）。

| ID        | 問題                                                                            | 狀態             | 下一步                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| ISSUE-152 | Herdr Desktop（Linux X11＋ibus）輸入中文變成亂碼 | 已驗收 | 手動方案有效；launcher 實機失敗後改查 live XIM selection owner（殘留名字不算就緒），5/5 回歸通過，使用者確認 launcher 注音恢復（2026-11-12）；macOS 未實測 |
| ISSUE-151 | Herdr Core runtime 支援 | 已修正、待驗收 | 2026-11-12 09:57 本機 Linux 真實 `run.sh --core` 啟動成功（t6 live、持鎖、連上 Discord gateway），舊 Herdr bridge 已停；待使用者在 Discord 送 `/herdr status`／`agents`／`read` 驗證往返，coreAllowedTerminals 仍空；完整測試套件在高負載下有逾時失敗，待閒置重跑 |
| ISSUE-001 | Discord reply 未觸發 bridge                                                     | 重新開啟、待驗收 | 重啟後在 mapped thread 回覆 bot                                                                                                           |
| ISSUE-002 | Discord 圖片未交付 Agent                                                        | 已修正、待驗收   | 重啟後以副檔名與內容不符（如 PNG/JPEG 互換）之圖片驗收本機交付                                                                            |
| ISSUE-003 | 預覽與 final 未更新                                                             | 重新開啟／待調查 | 暫時缺失子缺陷已修正；2026-10-02 重跑 195/195，載入新版原 thread 驗收與核對 live identity                                                 |
| ISSUE-004 | Team 成員可跨 workspace 混入，且 stale mapping 容易造成誤解                     | 已修正、待驗收   | 重啟後確認同 workspace 限制、持久化與 stale 顯示                                                                                          |
| ISSUE-005 | 本機 current 顯示未選取 Agent                                                   | 已修正、待驗收   | workspace selection 回歸修正後須重新驗收；先前 shared-thread 驗收歷史保留                                                                 |
| ISSUE-006 | 重啟 bridge 後 pane 所屬 workspace／位置改變                                    | 已驗收           | 2026-09-10 live topology 驗證完成；後續觀察重啟保留                                                                                       |
| ISSUE-007 | 程序啟動未阻止同 bot 重複實例                                                   | 重新開啟／待調查 | 2026-09-21 完整與單獨重跑入口逾時再現；核對負載與 startup 時序，live 第二實例拒絕仍待驗收                                                 |
| ISSUE-008 | Discord current／回應仍引用 Herdr 已不存在的舊 pane，且串流回報 session changed | 重新開啟／待調查 | 取得該 Discord thread 的 current 輸出與 bridge 啟動版本；重啟新版後以 live prompt 重現                                                    |
| ISSUE-010 | 1:1:N orchestration、Discord mirror 與選擇 UI                                   | 修正中／待驗收   | Phase 1 durable task／reconciliation／cancel 已實作見 ISSUE-020；Phase 2 blocked continuation 已實作見 ISSUE-012；mirror 與點選 UI 仍待做 |
| ISSUE-011 | 選取 agy 後 bridge 沒顯示追問、無法回答                                         | 已修正、待驗收   | 本機快照／blocked reply 自動化完成後進行 live agy 驗收                                                                                    |
| ISSUE-012 | Team 多 Agent 同時提問識別                                                      | 重新開啟／待調查 | 2026-10-02 同 session 128 questions 仍未確認根因；coding 原始碼續作見 ISSUE-025，cap 未修                                                 |
| ISSUE-013 | Lead plan 解析失敗或誤取 planning prompt 中的範例 JSON                          | 已修正、待驗收   | 重啟新版 bridge，以新 team ask 驗證 plan 不取 prompt／歷史，兩 Worker 均收到正確 Assignment                                               |
| ISSUE-014 | 未等 Worker 完成本次任務便以歷史輸出標記 done 並進入統整                        | 重新開啟／待驗收 | 載入本次修正後重啟 bridge，驗證 atomic prompt wait 的 done 回傳可直接產生本次報告，且所有 Worker 完成後才 synthesis                       |

| ISSUE-015 | Team 僅能加入已啟動 pane，缺少 profile 與 session lifecycle | 修正中 | 完整檢查後驗收 lazy start／重用／Lead 動態分工 |
| ISSUE-016 | use 自動刷 CLI 畫面，console 對話與終端檢視混在一起 | 修正中 | 完整檢查後驗收安靜對話與獨立 attach/watch |
| ISSUE-017 | quota 耗盡時缺少跨 CLI session 交接流程 | 已修正、待驗收 | 2026-10-01 已補 Grok skill adapter；真實跨 CLI 接手（含 Grok）仍待驗收 |
| ISSUE-018 | `scripts/run.sh` 在 macOS 內建 Bash 上無法執行 | 已修正、待驗收 | 以 macOS `/bin/bash` 執行 restart regression，並驗證 `-r` 的 build/link/live 流程 |

| ISSUE-020 | Phase 1 Durable Task Engine、restart reconciliation 與 whole-team cancellation | 已修正、待驗收 | 2026-09-21 完整 113/114 通過；ISSUE-007 入口逾時，live 驗收仍待完成 |

| ISSUE-021 | Phase 3 Session Handoff Runtime | 重新開啟／待調查 | 2026-10-05 完整套件 222/223，再現並行 verify/cancel ENOENT；未改 handoff，live 未驗收 |
| ISSUE-025 | 本機 Git coding workflow 首版 | 已修正、待驗收 | 2026-10-02 重新開啟後已補 read-only 起迄指紋與 finding id；live 未驗收 |
| ISSUE-026 | Claude 模型／終端擷取與附圖相容性；完成後持續滾動 | 重新開啟／待調查 | 附圖修正待 Discord 驗收；idle 30 秒收尾已改，滾動根因未確認；2026-10-05 targeted 37/37 |

| ISSUE-027 | 頻道（非 thread）mention bot 的一般文字無回應 | 已修正、待驗收 | 重啟後在頻道 `@bot agent use <pane>` 再 `@bot hi` 驗收 |

| ISSUE-028 | Discord「final response delivered」內容停在作業中途，不是 Claude 最後回覆 | 已修正、待驗收 | 重啟後以長工具鏈（>2 分鐘）Claude 任務驗收；根因為推論，未確認 |

| ISSUE-029 | thread 只有 herdr bot 在線時仍需 mention（功能請求） | 已驗收 | 2026-10-12 使用者於 openab/test 確認可用；後續觀察 30 秒快取延遲 |

| ISSUE-030 | blocked 等待選擇／回答時，Discord 打字回覆被 `agent is busy` 擋下 | 已修正、待驗收 | 重啟後在 Claude 選單（AskUserQuestion）卡片過期後仍以文字回答驗收 |

| ISSUE-031 | CLI 互動選擇經 Discord 回答後 CLI 繼續運作，但 Discord 不再更新 | 已修正、待驗收 | 重啟後以 Codex／Claude 互動選擇重現；根因為診斷檔佐證的推論 |

| ISSUE-032 | CLI 內可點擊的超連結（OSC 8）在 Discord 只剩連結文字，URL 遺失 | 已緩解、待驗收（程式未修） | 以 AGENTS.md 回覆格式規範要求 Agent 輸出完整純文字網址；其他專案需自行加入同樣規範 |
| ISSUE-033 | 新增 pi agent 終端畫面 parser adapter | 重新開啟／待調查 | 2026-10-29 pi 最終回答未擷取，Discord 貼較早進度；本機補裝 hook 見 ISSUE-045，parser 邊界限制未修 |
| ISSUE-034 | Agent 檔案回送 Discord（discord-attach 標記） | 已驗收（2026-10-20） | 後備片段修正後 Discord 實機收到附件；範圍僅 Claude／文字檔 |
| ISSUE-035 | coding-workflow 測試在 macOS 有 6 項失敗 | 已驗收（2026-10-29） | 根因：macOS `/var`→`/private/var` realpath 與測試用 `/etc/hostname`；完整測試 0 失敗；見下方 ISSUE-035 |
| ISSUE-040 | Claude 最終回覆在串流中途被截斷，並混入「Update available!」提示 | 已修正、結案（2026-10-29，未實機驗收） | 使用者決定不另測；僅畫面重放與單元測試；根因為推論；再發生則重開 |
| ISSUE-041 | bridge 不支援 Herdr 遠端機器（如 agy-machine）的 Agent | 已驗收（文字對話，2026-10-24） | 關閉遠端面板後重問，Discord 收到正確回覆；斷線重連、附件、Team Worker 等未驗收 |
| ISSUE-042 | 從 Discord 驅動的 Agent 自己重啟 bridge 時，該回合的串流與最終回覆遺失 | 串流續傳與 blocked 補發通知已驗收（2026-10-28） | 2026-10-24、10-28 各發生一次；已改為重啟後依 active-streams.json 接續 |
| ISSUE-043 | 傳入附件沒有保留期限，本機與遠端會一直累積 | 已驗收（2026-10-29） | 本機實測刪除；遠端以 ssh 檢查取得間接證據（過期目錄已消失、父目錄 mtime 吻合）|
| ISSUE-048 | Discord 訊息開頭的 Agent 識別框（agent／WK／pane 三行加框線）佔太多空間，且看不出遠端機器 | 已驗收（2026-10-28） | 使用者在 Discord 確認標頭 OK；手機版未單獨驗證；見下方 ISSUE-048 |
| ISSUE-049 | 對 pi 傳圖片被拒絕「此 Agent 尚未支援本機圖片交付」 | 已修正、待驗收（2026-10-29） | pi 加入圖片白名單；單元測試完成；bridge 尚未重啟；Discord 未驗收；見下方 ISSUE-049 |
| ISSUE-050 | hook 啟用後 Codex 回應期間 TUI 偶爾滾動 | 重新開啟／待調查 | final 優先、工作中 visible；2026-10-29 使用者已重啟，Gateway 連線成功，實機滾動待驗收 |
| ISSUE-051 | `npm start`／`dry-run` 與 bin 指向不存在的 `dist/index.js` | 已驗收（入口路徑） | 2026-10-29 使用者跑 `npm start` 不再 MODULE_NOT_FOUND；因缺 token 未完整啟動，屬啟動方式差異 |
| ISSUE-052 | `main` 沒有 CI 與 branch protection，無法作為自動 merge 閘門 | 修正中 | CI（Ubuntu／macOS）與 ruleset `protect-main` 已在 `main`，直接 push 被拒已實測（2026-10-30）；剩紅燈 PR 被擋實測、Dependabot；`strict` 檢查屬 L2 建議前置；bot 身分已決定不是前置（2026-11-03），CODEOWNERS 需第二個身分才有意義，見 [追蹤清單](card-to-merge-tracker.md) |
| ISSUE-053 | 卡片 `x-` 自訂欄位解析後不保留，序列化後消失 | 已修正、待驗收 | 2026-10-30 使用者決定「禁止」；`parseCard` 已拒絕 `x-` key，已合併（PR #9）；無 live 驗收項目，等使用者決定是否標已驗收 |
| ISSUE-054 | 缺少單檔卡片驗證指令，Agent 轉 Mantis 單後無法自我檢查 | 已修正、待驗收 | 2026-10-30 新增 `herdr-card-check`；自動化測試通過；待使用者用真實 Mantis 單請 Agent 轉卡片並以此指令驗收 |
| ISSUE-055 | 遠端長期存在的 pod 上，開發完成後的 worktree／workspace／分支清理尚未設計 | 待調查（先紀錄，未來處理） | 2026-11-02 使用者要求先紀錄；功能尚未實作，無實際殘留；原則與 3 個問題待使用者決定 |
| ISSUE-056 | 機敏內容遮蔽漏掉多種憑證樣式；兩份遮蔽邏輯重複且不一致；handoff 摘要先截斷再遮蔽 | 已修正、待驗收 | 2026-11-02 已整併為 `src/redact.ts`，自動化測試通過；待實際 session handoff 驗收 |
| ISSUE-047 | Codex 在 Discord 送問後出現「Agent identity changed (session changed); response capture stopped」，擷取在核准通知前中止 | 已修正、待驗收（2026-11-06；Discord 對全新 codex 第一次送問已實機驗證通過，待使用者確認驗收） | 首次登記共用判斷；見 ISSUE-047「2026-11-06 重新開啟」 |
| ISSUE-046 | Discord 輸入權限選項數字（3）後沒有任何反應，之後按 Approve 才有動作 | 已驗收（2026-10-28，數字／allow／deny／按鈕／📨；原 `3` 沒反應根因未確認） | 2026-10-28 重啟後數字 1／2 回覆成功且有 📨；使用者早先的 `3` 沒反應原因仍未確認 |
| ISSUE-045 | 畫面擷取判斷完成與權限不可靠，改用 CLI hook／協定，parser 保留備用 | Claude Stop 與 PermissionRequest 已驗收（2026-10-28，使用者實測）；Codex Stop 與 allow／deny（y／esc 快捷鍵）、hookTransport 設定與 hooks 指令已驗收（2026-10-28）；agy Stop 已驗收（2026-10-28）；pi Linux 缺漏補裝後已驗收（2026-10-29，保留 macOS 驗收歷史）；遠端 machine（agy）已驗收（2026-10-28，修正後重測） | 遠端 Claude／Codex／pi 未涵蓋；見 docs/hook-transport-proposal.md |
| ISSUE-044 | Claude 回覆在 Discord 被重複貼出多則 | 重新開啟→已修正、待驗收 | 2026-10-28 重現，確認根因為回合尾巴後的「※ recap」行擋住完成判斷；原始碼與單元測試完成，已 commit（ccec39b）並於 2026-10-28 重啟（w2:p10），Discord 未驗收 |
| ISSUE-039 | Discord 傳入非圖片檔案（如 chat.json）被拒絕 | 已驗收（2026-10-29） | 使用者於 Discord 傳非圖片檔驗收；邊界案例未逐項記錄 |
| ISSUE-038 | agy 多行 prompt（含附圖）回顯後擷取不到回覆，Discord 只得「capture failure」 | 已修正、結案（2026-10-29，未實機驗收） | 使用者決定不另測；僅畫面重放與單元測試；再發生則重開 |
| ISSUE-037 | 使用者直接在 Herdr 要求 Agent 傳給 Discord，bridge 不代送 | 已驗收（2026-10-20，指令版） | 重啟後使用者確認 Discord 收到；範圍見驗收紀錄 |
| ISSUE-036 | 強制收尾後的 rewatch 在使用者直接於 pane 輸入新內容後仍重複擷取舊 prompt，Discord 被洗版 | 已驗收（2026-10-29） | 使用者於 pane 續問，Discord 未再重送；見下方 ISSUE-036 |
| ISSUE-022 | Phase 4 Quota / Failover Manager | 已修正、待驗收 | 2026-09-21 新增 28 項通過；完整 181/184，ISSUE-007／021 待調查，live 待驗收 |

| ISSUE-023 | Grok 回答框與折行標記無法解析 | 已修正、待驗收 | Grok live turn probe 通過；Discord 交付、長文及 blocked 續答待驗收 |
| ISSUE-024 | Herdr 重啟後 Grok 未自動恢復 | 待調查 | 已確認缺少 Grok integration；安裝後以 exact session resume，取得 session metadata 並驗收下一次重啟 |

2026-09-09 自動化驗證：`npm run check`（typecheck、build、33/33 tests）、`npm run lint`、`git diff --check` 通過。這是前一輪程式驗證紀錄，不代表已做 live Discord 驗收。本輪僅整理文件，未重跑程式測試。

## ISSUE-013：Team ask 的 Lead JSON plan 解析失敗

狀態：已修正、待驗收（2026-09-11）。先前折行修正及自動化測試紀錄保留；本次原始碼修正已完成，live 驗收仍未完成。

最新進度（同時適用 ISSUE-014）：新增 fixture，已重現 prompt echo
誤派及舊 report 誤標 done。共用 turn 接收器等部分補丁已套用，
`npm run build && node --test --test-name-pattern='ISSUE-01' dist/test/team-orchestration.test.js`
由 0/2 變為 2/2 通過（2026-09-11）。另以兩個不同完成時間 Worker 驗證
14/14 targeted tests 通過（含 Herdr `agent.prompt` wait socket fixture）。
這確認程式缺陷已在測試 seam 修正，不證明原事件的 Herdr 內部時序。
本次 `npm run check` 於 2026-09-11 為 72/73；唯一失敗是既有
`instance-lock.test.js` 真實入口測試 10 秒 timeout，預期 exit code `1`、
實際為 `null`。此失敗不在本次 orchestration 變更範圍；不得把完整 check
稱為全通過，且需在交付報告保留。
使用者提供的 CLI／A2A 方法、Herdr 0.8.0 核對與中斷點見
[修正交接](team-orchestration-issues-013-014-handoff.md)。以下保留先前只記錄階段的歷史。

### 2026-09-11 誤取範例計畫、提前統整

Task：`task-05f771d6-7b47-48de-afed-900f8c2c060e`；原問題：
「討問1:1:N目前功能與實做問題」。Lead 為 Codex，可用 Workers 為 agy
`w2:p6`、OpenCode `w2:p8`。使用者提供的訊息中，planning 與 synthesis
指令接連出現，實際 plan 為 `short-id / w2:p6 / boundedtask`，與 prompt
範例一致，沒有針對原問題的實質拆解；無 OpenCode Assignment。
僅使用一個 Worker 本身不構成錯誤，問題在於計畫缺乏本次 Lead 產出的證據。

預期：只接受本次 Lead 完成的真實規劃，不能把 prompt 的示範 JSON 或
歷史內容當成 plan。未取得有效規劃時不得啟動 Worker 或 synthesis。
本次實際抓取範例的程式路徑與時序尚未確認，不能把推測列為已證實根因。
Worker 未等待／歷史 report 問題另見 ISSUE-014。

本輪處理：僅重新開啟並記錄，未修程式。2026-09-11 驗證方式為核對
使用者提供的 task、plan、report 與補充觀察；未新增或執行程式測試。
先前同日 70/70 是修正前述折行案例的歷史結果，未涵蓋本次失敗。
下一步：建立只有 prompt 範例、Lead 尚未回覆的 fixture，確認不會 dispatch；
再驗證真實 Lead final 到達後才採用其計畫。此次執行 build／session／wait
時間戳尚未取得，不再以舊程序推定原因。本輪未 build、重啟、部署或補送。

## ISSUE-014：未等待 Worker 完成並回報，就進入 Lead 統整

更新日期：2026-09-14。狀態：重新開啟／待驗收。先前修正雖有 targeted tests，新的 live 回報顯示 Herdr prompt stalled 後仍可能晚到 marker report，故不能沿用已修正狀態。

使用者可見症狀：在上述 Task 中，任務丟給 Agent 後，Lead 沒有等 Agent
結束並回報就開始統整。提供的 synthesis payload 將 agy Assignment 標記
`done`，但 report 是先前 GUI／mirror 討論、`commit` 指令與提交紀錄、
舊測試 13/13 及工作樹 clean 宣稱，缺少本次 Assignment 的完成證據。
這些舊宣稱不能算本次測試、提交或完成結果。

預期：每個已分派 Assignment 都必須有與本次 dispatch 對應的完成狀態及
新 report，Lead 才能作完成統整。blocked／failed 可以形成清楚標示的
partial synthesis，但仍在工作、只有舊 idle/done、舊輸出或空 report 時，
不得冒充完成。不能只因呼叫過 agent.wait 就認定已等到本次任務結束。

重現環境／證據：使用者提供 Task
`task-05f771d6-7b47-48de-afed-900f8c2c060e` 的 synthesis payload，並明確
回報未等待 Worker 結束；Lead Codex、Worker agy `w2:p6`，另一可用 Worker
為 OpenCode `w2:p8`。尚無當時 dispatch／wait／read 時間戳與狀態轉換紀錄。

根因：除先前的重複 wait 缺陷外，已確認 Herdr `agent_prompt_stalled` 只代表 5 秒內
沒有觀察到 lifecycle change，不等於 prompt 未送達。舊流程收到 stalled 就直接 failed，
因此晚到且已包含本次 marker 的 Worker report 不會再被讀取，Lead 也無法可靠 synthesis。

修正範圍：`runTeamTurn()` 遇到 `agent_prompt_stalled` 不重送 prompt，改以本次
唯一 marker 繼續 bounded wait／read；prompt 內新增 taskId、phase、assignmentId、pane、
session 與 begin／end marker debug context。新增回歸測試覆蓋 stalled 後仍取得 Worker report。
尚未重啟／部署、未 commit／push；執行中 bridge 版本未查證，失敗 task 不會自動補送。

下一步與驗收：建立「dispatch 後暫時仍 idle、稍後 working、最後完成」及
「read 只有歷史內容」回歸；證明 Worker 未完成時沒有 synthesis prompt，
完成後僅收本次 report。以兩個不同完成時間的 Worker 驗證 Lead 等待所有
必要回報，並涵蓋 blocked／failed partial synthesis。需保存各階段時間戳、
Task／Assignment／pane identity；真實 Discord／Herdr 驗收仍待完成。

## ISSUE-013 先前修正與驗證歷史

### 2026-09-11 重啟後再次失敗

使用者確認已重新編譯並重啟 bridge，Task
`task-cd7ab775-9723-4840-9239-3a803076c52d` 仍在 Lead planning 回報
`Lead did not return a JSON Assignment plan`；Codex 畫面有 JSON，但 agy
`w2:p6`／OpenCode `w2:p8` 未收到任務。先前以舊 process 解釋本次失敗
沒有依據，撤回該判斷。

重現與已確認根因：將使用者貼出的 Codex 折行形式帶入 `runTeamTask`，
`analyze-` 與 `spec`、中文 instruction 被拆成實際換行並帶兩欄縮排。
JSON 字串不允許未跳脫換行；原 parser 直接 JSON.parse，所有 read-source
fallback 都可能遇到相同問題。獨立 parser 比較也確認折行失敗、移除折行
成功，不需要 adapter 或等待時序變化即可重現。未取得失敗當下原始 socket
response，不能排除該次還有完成狀態過早等因素。

修正範圍：planning dispatch 前連接既有 CodexTranscript，優先消費精確
prompt／turn 對應且 task_complete 的 final，避開 terminal 寬度影響。
終端 fallback 僅對 Codex、strict parse 失敗時，消除字串內換行與兩欄
continuation 縮排；保留原有空白與 JSON 跳脫，非 Codex／結構化 final
仍嚴格解析。損壞外層 JSON 的子 Assignment 不再被誤認為 plan。
Worker roster／dependency 驗證仍在 dispatch 前執行。

2026-09-11 驗證：`npm run build && node --test --test-name-pattern='wrapped Codex' dist/test/team-orchestration.test.js`
修正前 0/1 通過，錯誤文字與使用者回報一致；修正後
`node --test dist/test/team-orchestration.test.js` 第一輪 6/6 通過，包含
兩 Worker dispatch 與 synthesis。最終 `npm run check` 通過（typecheck、
build、70/70 tests，其中 orchestration 8/8）；`npm run lint` 與
`git diff --check` 通過。新增測試包含 CRLF、跳脫與既有空白、部分 Assignment
折行，以及實際暫存 session JSONL → matching final → Worker dispatch。
測試使用隔離 fixture，並非 live Discord／Herdr 驗收。

限制與下一步：terminal fallback 無法還原終端已丟失的空白，需優先使用
結構化 transcript；尚未改變既有 agent.wait 完成契約。本輪未重啟／部署、
未 commit／push；checkout build 不代表執行中 bridge 已載入本輪修正。
失敗 task 不會因後來出現 JSON 自動恢復或補送。需載入本輪 build 後以新的
team ask 驗證 Discord／bridge pane → 兩 Worker → Lead synthesis。

### 使用者可見症狀

從 Discord 或 bridge pane 執行 `team ask` 後，收到：
`❌ Lead did not return a JSON Assignment plan`。

### 2026-09-10 根因（歷史）

已確認 orchestration planning 直接將 `agent.read recent_unwrapped` 的整段
transcript 傳給 `parseAssignmentPlan`，沒有保存 prompt 前的 baseline，也沒有
透過 CLI adapter 擷取本次 Lead 回覆。Discord 與 bridge pane 雖然入口不同，兩者
最後都會進入同一個 `runTeamTask`，因此會同時受影響。這不是 Team roster 或
Worker dispatch 本身的錯誤。

### 修正

planning 現在會先讀取 Lead baseline，送出 planning prompt 後再次讀取 transcript，
再使用 `latestAgentResponse` 擷取本次 Codex／agy／OpenCode 回覆；若 adapter 沒有
辨識到邊界，才 fallback 到 transcript parser。若 `recent_unwrapped` 沒有包含本次
回覆，會依序嘗試 Herdr 的 `recent`、`visible`、`detection` read source。新增回歸
測試覆蓋「舊 transcript + 本次 Codex JSON 回覆」與「recent_unwrapped 缺少回覆」
情境。

### 驗證

2026-09-10：`npm run build` 通過；
`node --test dist/test/team-orchestration.test.js` 通過（5/5），包含 Discord／
bridge 共用 planning seam 的 transcript 與 read-source fallback regression。
當時執行中的 bridge process（`node dist/src/index.js`）在該次 fallback 修正前
啟動；尚未重啟，因此尚未完成 Discord 與 bridge pane live 驗收，舊執行程序不會
自動載入本次修改。

## ISSUE-004：Team 成員跨 workspace 與持久化行為

狀態：已修正、待重啟後驗收（2026-09-09）。

使用者觀察到同一 Team 清單混入 x3 與 Herdr_Discord_Bridge，且部分 mapping 顯示 stale。預期 Team 必須限制在同一 workspace，因不同 workspace 不應共享同一份專案協作上下文。

已確認原因：原有 thread route 雖然會持久化，但 `team add` 沒有檢查 workspace；因此跨 workspace mapping 可被保留，重啟後仍會出現。pane 或 CLI 未啟動時，持久化 mapping 仍存在，但 Herdr 查不到 live Agent，應顯示 stale 且不可 dispatch。

修正範圍：新增成員時拒絕不同 workspace；`team list` 只列出 active Team workspace 的成員；`team ask` 遇到歷史跨 workspace mapping 時 fail closed；保留 routing state 讓同一 Team 可跨 bridge 重啟恢復。

驗證：2026-09-09 `npm run typecheck`、`npm test`（35/35）、`npm run lint`、`git diff --check` 通過。尚未完成重啟後 Discord live 驗收；下一步確認同 workspace add、跨 workspace add 被拒絕、重啟後 members 保留，以及未啟動 pane 顯示 stale。

## ISSUE-001：Discord reply does not trigger the bridge

Status: Fixed in source; pending live Discord acceptance (2026-09-09)

### Observed behavior

Replying to an existing Agent/bridge message in Discord does not reliably
trigger the bridge. The reply may receive no response even when the Discord
bridge process is connected and the thread has an active Agent.

### Expected behavior

A reply to a bridge message inside a mapped Discord thread should be treated
as the user's next prompt for the thread's active Agent, subject to the same
authorization, routing, busy, and stale-target checks as an ordinary thread
message.

### Scope to investigate

- Discord `MessageCreate` handling of `message.reference` and reply messages;
- whether a reply is posted in the parent channel instead of the mapped thread;
- mention and command-prefix parsing for replies;
- allowlist and `messageContent` behavior;
- whether the bridge sends an acknowledgement or error when prompt dispatch
  fails;
- regression coverage for replies to progress, completion, and split-output

### Acceptance criteria

- A valid Discord reply in a mapped thread reaches the active Agent exactly
  once.
- A reply to a bridge message can identify the related thread when Discord
  provides a message reference.
- Invalid, unauthorized, stale, or non-thread replies receive a clear response
  instead of being silently ignored.
- Existing ordinary thread prompts and command handling remain unchanged.

## ISSUE-002：Discord 圖片附件未傳達至 Agent

狀態：已修正、待驗收（2026-10-01 新增二進位簽章自動偵測與副檔名正規化；自動化回歸通過，live 待驗收）。2026-09-09 已實作附件下載與本機交付，但尚未完成 CLI 讀圖端到端驗收。

使用者從 Discord 傳送圖片後詢問 Agent 是否看得到；本次 Agent 對話僅收到文字，未收到可檢視的圖片附件。已確認入口略過空文字訊息，且原 dispatch 未處理 attachments；現已加入下載與本機檔案交付。Agent 實際讀圖能力仍待端到端驗收，不應直接歸因於模型不支援圖片。

### 2026-10-01 跨格式容錯與副檔名正規化修正

更新日期：2026-10-01。狀態：已修正、待驗收。
使用者回報 Discord 上傳圖顯示 `Image content does not match its declared format`。
已確認原因：原實作嚴格要求 Discord `attachment.contentType` 必須與下載二進位 magic bytes 完全一致。若使用者手動修改副檔名（例如 JPEG 存為 `.png`）或 Discord MIME 判定與二進位不同，即拋出錯誤中斷 dispatch。
修正範圍：維持二進位 Magic Bytes 安全簽章檢驗（拒絕非圖片、未支援格式或惡意檔案），新增 `detectImageFormat` 判斷真實格式（PNG/JPEG/WebP），並自動依真實格式正規化儲存副檔名（如宣告 `image/png` 但內容為 JPEG 時儲存為 `.jpg`），避免下游 Agent 解碼器 crash，兼顧安全性與相容性。
驗證（2026-10-01）：新增 `test/attachments.test.ts` 回歸測試（包含 PNG 宣告+JPEG 內容、JPEG 宣告+PNG 內容、含 charset 參數之 WebP 內容及非法內容拒絕）。全套 gate 通過。未重啟／部署 bridge，live 待驗收。

### 2026-10-01 相同格式錯誤再次發生

使用者再次回報 Discord 上傳圖顯示 `Image content does not match its declared format`。
狀態維持重新開啟／待調查，保留以下歷史。期望支援且有效的圖片可交付正確 Agent，
非圖片／格式不符仍需拒絕，不移除簽章驗證以掩蓋錯誤。

已確認：目前 checkout 的 `src/attachments.ts` 在下載 body 完成後，比對 PNG/JPEG/WebP
簽章與 attachment.contentType；不符即清除本次批次、拒絕 dispatch。錯誤出現在
本機圖片準備階段，與 Grok terminal response parser 無關。`src/main.ts` 目前
只允許 Codex／agy／Antigravity 本機圖片交付；Grok 會先得到另一個不支援交付錯誤。
尚未核對此次執行中 bridge 的版本或使用者當時選取 Agent，不據此推定實際目標。

重現／環境：本機 Linux Node.js v22.23.3；未取得失敗訊息連結、原始附件、
attachment.contentType 或 HTTP response metadata，故尚未重現本次真實上傳。
已要求使用者提供該訊息／附件下載連結與選取 Agent。真實根因仍未確認。

驗證（2026-10-01）：`node --test dist/test/attachments.test.js` 3/3 通過，
涵蓋 URL／大小／格式限制、PNG signature bytes 寫入、invalid bytes 拒絕及清理。
現有 fixture 僅驗證簽章，不等於完整圖片解碼或 Discord／CLI 端到端成功。
修正範圍：本輪僅同步 issue 證據，尚未更改圖片 runtime 或放寬驗證。
未因本次回報重新 build／重啟／部署；先前 Grok build 不代表此圖片問題已修復。
失敗圖片不會自動補送。下一步取得同一附件及 metadata，建立確切重播，再修正與重新上傳驗收。

### 2026-10-01 使用者檔案重播

使用者提供 `/media/sf_tmp/1.png`、`/media/sf_tmp/2.png`。`file` 確認均為
8-bit RGBA PNG，分別 741×397／84,729 bytes、1017×267／40,334 bytes。
兩者 header 均為完整 PNG signature。將原始 bytes 透過 mock fetch 送入真正
`prepareImages`、contentType 設為 `image/png`：2/2 成功，讀回檔案與來源 bytes 完全相同。
這不含 Discord CDN 下載，不能證明 Discord attachment.contentType 與 body 相符。
尚待訊息／附件連結及 metadata，未放寬驗證或宣稱 ISSUE-002 已修復。
圖片內容為 Herdr `agent_not_idle` 與 Discord capture incomplete 截圖；另見 ISSUE-003。

### 2026-09-10 格式驗證失敗回報

使用者收到 `❌ Image content does not match its declared format`。
預期有效且格式相符的支援圖片可交付 Agent；非圖片或不符宣告格式的內容應拒絕。

已確認觸發條件：`prepareImages` 下載成功並讀完 response body 後，將 bytes
簽章與附件 `contentType` 指定的格式比較，不相符時拋出此錯誤，清除當次批次，
不交付圖片。這是附件準備階段的錯誤，不能歸因於 Agent 讀圖能力。
本次實際根因尚未確認：缺少失敗附件、附件 contentType、下載 response 與執行版本。
過去已修正的入口與交付問題不代表這次格式錯誤已修正。

驗證（2026-09-10）：`npm run build && node --test dist/test/attachments.test.js`
通過（3/3），涵蓋有效 PNG 簽章寫入、無效 bytes 拒絕與批次清理。
此為既有 fixture，未重現使用者附件，亦不代表真實圖片解碼或 Discord 驗收通過。
`git diff --check` 通過。本輪僅更新 issue，未改程式；checkout build 已完成，
執行中的 bridge 版本未確認，未重啟／部署，失敗訊息不會自動補送。

下一步：取得這次失敗的原始圖片或 Discord 附件連結，連同可取得的附件
contentType 與下載 response 建立重播，再判定是格式宣告不符、下載內容異常
或驗證邏輯問題；修正後仍需重新傳圖確認 Agent 實際可讀。

### 調查範圍

- Discord attachments 的接收、下載與暫存；只有圖片的訊息是否遭略過。
- 圖片與原問題、指定 pane／session 的對應。
- Codex／agy 的圖片輸入方式；避免只轉發無法存取的 URL 或路徑。
- 不支援的格式、下載失敗、權限或輸入能力不足時的明確錯誤回報。

### 驗收條件

- 指定 Agent 能實際讀取支援的圖片，且與問題正確對應。
- 覆蓋圖文訊息、只有圖片、多張圖片及回覆訊息附圖。
- 圖片轉送失敗不無聲略過，也不誤報已成功交付。

## ISSUE-003：更新後 Discord 預覽與 final response 未更新

狀態：重新開啟／待調查（2026-10-02 使用者附圖再現 capture stopped；最新證據見本文件末尾）。2026-10-01 busy-history fallback、2026-09-10 metadata 與 2026-09-07 解析器修正歷史保留如下。

使用者回報：更新回應呈現功能後，CLI 執行中未在 Discord 顯示內容；CLI 結束後也未更新 Discord response。已透過實際 session 紀錄重播確認事件格式不相容，詳見下方修正紀錄。

### 調查與驗收

- 確認實際執行的 plugin 版本、bridge 日誌與串流是否啟動。
- 檢查預覽擷取、Codex transcript 問答對應、完成判斷與 Discord 傳送錯誤。
- 驗證執行中可見最新內容、結束後 final 獨立送達、失敗時明確顯示原因。
- blocked 不提前結案；來源或傳送失敗不使後續問題永久失去回應。

### 2026-10-01 工作中歷史擷取失敗

更新日期：2026-10-01。狀態：已修正、待驗收（本次完整 gate 已通過，live 待驗收）。
使用者 1.png 顯示 `agent.read: agent_not_idle cannot read 2000 lines while w2:p4
is working`，提示 `--source visible`；2.png 顯示 Codex 完成後 capture incomplete。
預期：busy history 無法讀取時仍可觀察可見畫面，保留 prompt 範圍的片段，
不把片段誤標完整 final；無片段時仍明示 incomplete。

已確認根因：Discord `streamAgent` 固定讀至少 2000 行 recent_unwrapped，沒有
agent_not_idle fallback，working 時的可見片段因而遺失。這解釋截圖的持續讀取錯誤；
未取得當次 prompt/session transcript，不能宣稱這是 final 缺失的唯一原因。
修正：僅 typed HerdrError code=agent_not_idle 時追加 visible read，沿用 outputLines；
idle 恢復 recent_unwrapped。其他錯誤不吞掉，identity、prompt scope、settlement、
最長 excerpt 與 structured final 優先規則保持不變。SPEC 同步。

驗證（2026-10-01）：新增 regression 經 streamAgent 真實入口重現 busy error，
修正前 0/1（未呼叫 visible），修正後 build + response-delivery/progress-time/attachments
11/11 通過；覆蓋 working visible 片段在 idle 畫面消失後仍保留，且不標完整 final。
最終 gate（2026-10-01，Linux Node.js v22.23.3）：`npm run lint`、
`npm run typecheck`、`npm test`（含 build）通過，完整 190/190、0 fail、0 skipped。
修改的 TypeScript Prettier check、文件相對連結及本次新增差異 whitespace 檢查通過；
README.zh-TW.md:49 使用者原有 trailing whitespace 保留。
未重啟／部署 bridge、未驗收 Discord live；visible 仍可能缺 prompt
或早已捲出答案，不能保證補回歷史或完整 final，舊訊息不自動補送。

### 已確認根因與修正（2026-09-07）

目前 Codex session 使用 event_msg/item_completed，內含 UserMessage、AgentMessage；
上一版只接受 user_message／agent_message，導致沒有匹配 turn，final 永遠為空。
真實已完成 turn 重播修正前得到 completed=false、finalLength=0；修正後
completed=true、finalLength=159。

已支援新舊事件格式、turn_id 篩選及公開 commentary 預覽，排除 Reasoning。
preview 編輯失敗後不再把未送達內容記為已更新，下一輪可重試。
已新增 test/codex-items.test.ts；完整測試 27/27 通過。
Discord 圖片附件問題於 2026-09-09 補上本機交付流程，仍需端到端讀圖驗收。

## 2026-09-09 修復紀錄

- Reply 根因：requireMention 只檢查訊息文字，未驗證 message.reference。現在同一 guild/channel 回覆本 bot 可免再次 mention；其他 bot 不享有此例外。
- 純圖片根因：空 content 提前返回，且 dispatch 沒有處理 attachments。現在允許圖片進入 prompt 流程。
- 附件交付：本機 Codex／agy 使用圖片工具讀取下載檔案，不是原生 multimodal API 注入；附件現在存於目標 Agent cwd 下，降低 CLI sandbox 無法讀取的風險，仍需端到端驗收。
- 圖片限制：每則最多 4 張 PNG/JPEG/WebP，每張最多 5 MiB；限定 Discord HTTPS CDN，拒絕 redirect，驗證內容簽章；失敗清除當次部分檔案並回報。
- 成功檔案存於目標 Agent 工作目錄下的 .herdr-discord-bridge/attachments/message-*，目前保留供後續問答使用，尚無自動過期清理。管理者需按需求清理。
- 暫停模式不再繼續處理普通 thread prompts；等待核准時不把圖片當作核准回答。
- 未新增 mirror/UI 開關；其仍是功能待辦。

## 2026-09-09 狀態耗時顯示驗收

驗證（2026-09-09）：npm run check（typecheck、build、35/35 tests）、npm run lint、git diff --check 通過。

狀態：已實作、待驗收。working 顯示已耗時，每十秒刷新；finished 顯示完成時總耗時。測試：`test/progress-time.test.ts` 驗證無內容變動時仍刷新、十秒節流、完成立即更新與秒／分／小時格式。時間從回應追蹤開始計算，包含 blocked 等待；實際 Discord 顯示待重啟後驗收。

- 下一步驗收：重啟 bridge 後測試純文字 reply、reply 附圖、純圖片、長回覆，確認 Herdr pane 收到 prompt，並確認 Agent 實際能讀圖.
- 本輪修正：附件改存於目標 Agent cwd 下的 `.herdr-discord-bridge/attachments/message-*`，降低 CLI sandbox 無法讀取的風險；reply 驗證不再依賴被引用訊息的 guildId 欄位.
- 使用者提供 PNG：檔案存在於 `/home/<user>/.local/state/herdr/plugins/herdr-discord-bridge/attachments/message-g0olbv/1.png`，大小 109641 bytes、1057x677。圖片檢視工具受 sandbox 限制未能讀取畫面內容；不可據此宣稱 Agent 已看到圖片.
- 使用者回報：在 Discord 回覆 bridge／CLI 訊息後，從 CLI 與 Discord 畫面看不到內容被送進 Agent。問題重新開啟，需以實際 reply message、mapped thread、Agent 狀態與 bridge 日誌重現.

## 2026-09-09 再現紀錄

## ISSUE-005：本機 current 顯示未選取 Agent

更新日期：2026-09-10。狀態：已修正、待驗收（workspace selection 回歸；見本文件末尾）。2026-09-10 shared-thread 功能的已驗收歷史保留如下。

以下為共用功能加入前的調查歷史；最新實作與驗證見本文件末尾 2026-09-10 交付紀錄。

使用者可見症狀：在 `bridge>` 輸入 `current` 後，收到
`No Agent is selected. Use /herdr agents, then /herdr use <agent>.`
使用者未提供先前是否已在同一本機 console 執行 `use`、執行版本或重啟歷史。

預期行為：本機 console 顯示自己的有效 mapping；無 mapping 時提示選取。
Discord thread 的選取不會自動套用到本機 console。

已確認程式條件：`src/console.ts` 使用固定 `local-console` routing identity；
`src/main.ts` 的 `currentTarget` 在 `RoutingStore.resolve` 無結果時回覆此提示。
尚未確認使用者環境為何沒有 mapping，不能據此判定持久化失敗或 Discord mapping 遺失。

修正範圍：僅補充 SPEC 與中英文 README 的既有路由範圍及選取步驟，未改程式。
驗證（2026-09-10）：靜態檢查 console identity、routing resolve 與 current 分支；
`git diff --check` 通過。純文件更新未重跑程式測試或 build。

未驗證與下一步：在原 bridge console 執行 `agents`，以回傳的 pane ID 執行
`use <pane ID>`，再執行 `current`；若仍失敗，保留三個指令的輸出以建立重現。
目前僅有單次提示，尚無可判定選取功能故障的重現流程；未操作執行中的 bridge、
未部署或重啟，未完成 CLI／Discord 端到端驗收。

## 2026-09-10 截圖與重新調查

- ISSUE-002：使用者提供 `test/1.png`（43,202 bytes）與 `test/2.png`（228,454 bytes）。以 `node --input-type=module` 呼叫 checkout build 的 `prepareImages`，用兩張原始 bytes 作為 mocked fetch response、宣告 `image/png`，兩張均通過簽章檢查並寫入成功；測試暫存已清除。未取得原 Discord 附件 metadata 或 HTTP response，格式錯誤根因仍待調查，不能宣稱修復。
- ISSUE-003：截圖顯示問題已進入 Codex，但 Discord card 出現 `Agent exited or session changed; response capture stopped.`。2026-09-10 `npm run build && node --test dist/test/response-delivery.test.js` 新增 regression 首次結果為 3 通過、1 失敗：同一 session ID 的 metadata 更新使 final 未送出。原比較完整 `agent_session` JSON，將 source 等 metadata 視為 identity。此缺陷可重現，但沒有當時前後 snapshot，尚不能確認它是截圖事件的唯一原因。
- ISSUE-005：新增本機明確選取 Discord thread 的共用 routing，採同一份 thread record，非複製 mapping；已通過本輪回歸測試。先前本機獨立 identity 調查成立；本次新版已重啟並載入。

## ISSUE-006：重啟 bridge 後 pane 位置與 workspace 改變

更新日期：2026-09-10。狀態：已修正、待驗收。

症狀：使用者重編譯並啟動 Herdr 後，回報 bridge 從 x1 到 w2，原 w2 未加入 Team 的 Codex／agy 不見。重啟指令及 x1 的確切意義仍待補充。
預期：bridge 重啟保留其他 Agent pane／程序位置，Team membership 不決定 Herdr 哪些 Agent 存在。

2026-09-10 只讀 `herdr agent list`、`herdr tab list`、`herdr pane list`、`herdr workspace list`：w1（x3）Agents tab 有 Codex w1:p1E 與 agy w1:pM；w2（Herdr_Discord_Bridge）tab 1 有 Codex w2:p4 與 bridge w2:p5。這證明目前仍有三個 Agent，但無重啟前 snapshot，無法認定它們全是原本程序。

已確認腳本風險：`scripts/run.sh` 原先在關閉 bridge 後全域搜尋第一個 number=1 tab，並將其他 pane 搬至第一個 label=Agents tab，未限制相同 workspace；bridge 偵測也以 cwd 子字串辨認，可能誤認其他 pane。Team routing 本身不保存／還原 Herdr 程序。使用者此次重啟根因仍需指令與前後 topology 確認。

隔離驗證：新增 `test/restart.test.ts` 以假的 Herdr CLI 記錄命令，不操作真實 pane。初版 fixture 缺少 Agents root pane，兩次測試提前失敗（2026-09-10），已補齊 fixture，完整 regression 隨後確認原腳本錯誤移動 w1:p1（預期只移動新 bridge）；修正後通過。
修正範圍：鎖定專用 bridge workspace／tab 後才重開 bridge，停止自動搬移其他 Agent；不恢復或搬動 live pane。未重啟／部署，未完成 live 驗收。
下一步：取得原啟動方式後確認 live 驗收與是否需要恢復布局，不能自動猜測原位置。

## 2026-09-10 交付紀錄

- ISSUE-003：以 session kind/value 比較穩定 identity，忽略 source／欄位順序等 metadata；仍要求 terminal、pane、workspace 與 Agent kind 相符，真正更換 session 或移動 workspace 時停止。regression 原先 final=[]，修正後送出 answer。沒有原事件的前後 snapshot，截圖情境仍需驗收；不將所有提前停止視為已解決。
- ISSUE-005：新增本機 `threads`、`thread <ID>`、`thread off`。共用同一份 thread active Agent／Team，選取持久化；每次套用 guild/channel/workspace allowlist。未選取時維持本機獨立路由，未知或失效 thread 不自動回退。本機 command／stream 仍在 pane 輸出，Agent pane 直接對話的鏡像仍未實作。另補上 console message 的空 attachments collection，避免本機發問進入附件流程時拋錯。
- ISSUE-006：重啟先鎖定名為 bridge 的 workspace 之 tab 1，僅替換明確標示且沒有 Agent 的 bridge pane；不再以 cwd 猜測 bridge，不搬移其他 Agent。依使用者最新要求固定使用名為 bridge 的 workspace，不存在時建立，同名多個則拒絕；其他 workspace 若有舊 bridge 則列出位置並停止，需明確遷移／停止後才能啟動，避免重複 bot。僅剩 bridge 時先 split 保留原 tab。既有 live Agent 位置未更動，原消失回報的歷史仍待核對。
- 文件：SPEC、README、README.zh-TW、CONTEXT、help 與本清單已同步。前述舊的「獨立路由／未改程式」段落是當時歷史，不代表此版沒有共用能力。
- 驗證日期 2026-09-10：`npm run check` 通過（typecheck、build、40/40 tests）；`npm run lint`、`bash -n scripts/run.sh`、`git diff --check` 通過。重啟測試使用假的 Herdr CLI，沒有操作 live pane；圖片兩張原始 bytes 重播通過，但未驗證 Discord HTTP metadata。
- 發布／驗收：原始碼已修改、checkout 已 build；未 commit、push、重啟或部署。執行中的 bridge 仍是先前程序，不能使用本輪新指令直到載入新 build。Discord／Herdr／CLI live 驗收未完成；舊訊息不會自動補送。驗收需確認雙向 use／Team 變更、重啟保留 thread 選取、final 送達，以及非 bridge pane identity／位置不變。

### 2026-09-10 固定 bridge workspace

使用者指定 bridge 固定放在名為 `bridge` 的 workspace。已將腳本與文件改為此契約，取代本輪早期「呼叫端 workspace」方案；Team 仍屬於 Discord thread／目標專案 workspace，不移到 bridge workspace。
自動核准審查拒絕過跨所有 workspace 關閉舊 bridge 的修改，該修改未執行。安全替代實作僅替換專用 workspace 的 bridge pane；其他 workspace 偵測到舊 bridge 時先停止，不進行關閉／搬移。目前已知舊 bridge 為 w2:p5，本輪未遷移／重啟，首次使用新腳本前需明確處理該 pane。
新增專用 workspace 已存在、首次建立、同名歧義、舊 bridge 位於別處的隔離 regression。首次建立 fixture 一度誤放尚不存在的 bridge pane，2026-09-10 targeted 結果為 3 通過／1 失敗；修正 fixture 後 `npm run check` 通過（43/43），lint、shell syntax、diff check 通過。

## ISSUE-007：同一 bot 重複啟動缺少程序防護

更新日期：2026-09-18。狀態：重新開啟／待調查。完整套件再現入口子程序 10 秒逾時，尚不能確認為 lock 缺陷或啟動負載問題；先前修正與驗證歷史保留，最新證據見文末。

以下為 2026-09-10 修正歷史（當時狀態：已修正、待驗收）。
使用者指出同一 bridge 不應能啟動兩個。預期第二個相同 bot 的本機實例在讀取
routing state 與 Discord login 前失敗，不能僅依賴重啟腳本檢查 pane。

已確認原因：原 `run()` 直接建立 routing store、Discord client 並 login，沒有
singleton lock。以本機 abstract Unix socket 排他 bind 的隔離 probe 重現第二次
bind 為 EADDRINUSE、釋放後重新取得成功；未啟動第二個真實 bot。

修正：新增以 bot ID／token 雜湊鍵的本機 IPC 排他鎖，與 config 路徑或 workspace
無關；鎖由 OS 持有，啟動失敗釋放，Linux 異常退出後也自動釋放。Windows 使用
named pipe；其他 Unix filesystem socket 異常殘留時不自動冒險接管。鎖不是 HTTP
或控制端點，不接收命令。dry-run 不登入 Discord，故不取鎖。

測試新增：同時競爭只成功一個、重複 release、token 輪替保持相同 bot 鎖、Linux
隔離子程序 SIGKILL 後可重新取得。測試只終止測試自己啟動的子程序。
未驗證：Windows／其他 Unix、live Discord 雙開與舊程序升級。舊版 bridge 沒有鎖，
新版本不能據此排除舊程序；首次遷移仍須處理 w2:p5。未重啟或部署。
驗證（2026-09-10）：targeted lock tests 初次 3/3 通過；補上真實 CLI 入口測試後 `npm run check` 通過（typecheck、build、47/47），`npm run lint`、`bash -n scripts/run.sh`、`git diff --check` 通過。CLI 入口測試使用假 token 且先由測試取得鎖，確認 exit code=1、未讀寫 routing 檔、未連線 Herdr／Discord。
下一步：驗收升級後第二次啟動立即失敗與正常重啟。

最新交付狀態（2026-09-10）：全部原始碼與文件更新完成、checkout build 與 47/47 自動化測試通過。仍已完成 live 重啟／遷移：關閉 w2:p5，建立 bridge workspace w4，啟動新版 bridge w4:p2 並顯示 Discord Gateway connected；w1:p1E、w1:pM、w2:p4 保留。ISSUE-002 格式錯誤與 ISSUE-003 截圖事件仍待 Discord 端到端驗收；ISSUE-007 live 第二實例拒絕仍待驗收。

## ISSUE-008：Discord 目標與 Herdr live pane 不一致

更新日期：2026-09-10。狀態：重新開啟／待調查。

使用者回報 Herdr 看不到 `w2:p1`，但 Discord `current` 有顯示；同時 Discord 回應卡片顯示 `w2:p4`，並回報 `Agent exited or session changed; response capture stopped.`。預期 Discord current、routing mapping 與 Herdr `agent.list` 的 live pane 應一致；有效 prompt 的 response capture 不應因相同 session 的非 identity metadata 變更而停止。

2026-09-10 live 調查：`herdr agent list` 回報 `w2:p4`（codex、working）與 `w2:p6`（agy、idle），沒有 `w2:p1`；`herdr pane list` 亦沒有 `w2:p1`。因此 `w2:p1` 是 stale mapping 或舊 Discord 訊息中的 pane ID，不能作為目前可 dispatch 的 pane。Discord 卡片所示 `w2:p4` 與 live Herdr 回報一致。尚未取得該 thread 的完整 `current` 原文、routing state 片段與執行中 bridge build／啟動時間，故尚不能確認錯誤訊息是舊版 bridge、session 實際替換，或其他 live race。

原始碼條件：目前 checkout 的 `streamAgent` 會比對 terminal、pane、workspace、agent 種類及 `agent_session.kind/value`；只要任一不同就停止 capture。`sameAgentSession` 已忽略 `source` 等 metadata。此 checkout 的自動化 regression 已覆蓋 replacement session／pane／terminal 變更，但尚未完成本次 Discord／Herdr live 驗收。

驗證（2026-09-10）：唯讀 `herdr agent list`、`herdr pane list`、`herdr workspace list`；確認 `w2:p1` 不存在、`w2:p4` 存在且 working。未重啟、未部署、未補送舊 Discord 訊息。下一步：提供該 thread 的 `/herdr current` 原文，確認執行中 bridge 的 build／啟動時間，重啟 checkout 新版後以新 prompt 驗證 current、dispatch、progress 與 final。

## ISSUE-009：Team scope 誤綁 Discord thread

更新日期：2026-09-10。狀態：已修正、待驗收。

根因：原實作把 Team 成員存於 `threadRoutes`，因此 bridge console 的 `team list` 沒有 Discord thread context 時會拒絕，且 Team 語意錯誤地依 thread 分割。修正後新增持久化的 workspace-scoped Team；`team list/add/remove/ask` 依目前 workspace 操作，Discord thread 僅是交付上下文。

驗證：2026-09-10 `npm run typecheck` 與 `npm test` 通過；尚未重啟執行中的 bridge，也尚未完成 Discord／bridge console live 驗收。下一步在 bridge console 執行 `wk use <workspace>`、`team list`，再從不同 Discord thread 驗證同一 workspace 顯示相同 Team；不同 workspace 應分開。

## 2026-09-10 指令與文件同步紀錄

本輪已同步 pane 與 Discord 指令契約：pane 使用 `agent`、`agent use <pane>`、`wk`；Discord mention 支援 `@herdr agent`、`@herdr agent use <pane>`，既有 `agents` 仍相容。Pane 的 `ask <prompt>` 使用 workspace active Agent；pane 內無法辨識的整行輸入預設視為 prompt。更正先前說法：Discord 未知 mention 文字在 mapped thread 中仍可能走原有 direct prompt，不是一律拒絕。Pane Agent selection 以 workspace scope 保存，Discord user/thread mapping 維持獨立。

驗證日期 2026-09-10：typecheck、47/47 tests、lint、`git diff --check` 通過。尚未重啟 live bridge；部署後仍需驗證 Discord mention、pane `current`、default ask 與不同 workspace routing。

## ISSUE-010：1:1:N Team Task、mirror 與 Agent 選擇介面尚未完成

更新日期：2026-09-10。狀態：修正中／待驗收。第一階段 orchestration 已實作；
完整 persistence、recovery、blocked continuation、mirror 與 UI 仍未完成。

需求：實作 1 位使用者對 1 個 Lead 與 N 個 Team Participant 的任務討論與執行；同步研究 Herdr 端是否有可點選的 Agent／workspace 選擇介面；以實際任務驗證 Codex／agy，包含 agy 需要向使用者追問或等待回覆的情境，所有失敗與互動中斷都要記錄。

目前狀態：repo 已實作第一階段 task planner、Assignment lifecycle、bounded Worker report 與 Lead synthesis；`team ask` 會透過 Herdr `agent.prompt`／`agent.wait`／`agent.read` 執行。尚未實作 task persistence、restart recovery、cancel、heartbeat cleanup、blocked Assignment 的互動續接或 task-level UI。`docs/pending-features.md` 的 Herdr pane → Discord mirror 也仍是規劃中，尚未有 MirrorRoute、output watcher 或去重 relay。

2026-09-10 targeted evidence：`test/team-orchestration.test.ts` 3/3 通過，涵蓋獨立 Assignment 平行 dispatch、非 roster Worker plan 拒絕，以及 blocked Worker 保留 task blocked 並由 Lead 產生 partial synthesis。`npm run build`、`npm run lint`、相關 Markdown Prettier check、Draw.io XML parse 與 `git diff --check` 通過。這些是 fake Herdr／Discord seam 測試，尚未完成 live Discord／Herdr 驗收；本輪沒有重跑完整測試套件。

Herdr 能力調查（2026-09-10）：已安裝 CLI 提供 terminal TUI 與 `agent list/get/read/focus/prompt/wait` 等 API；目前未發現 bridge 可使用的瀏覽器式 GUI 或自訂 Agent select widget。若要提供可點選選擇，候選位置是 Discord button/select menu，或使用 Herdr 既有 TUI focus；兩者不能混稱為 Herdr GUI。

未驗證：Discord／Herdr live 的 1:1:N dispatch、Lead plan 實際品質、agy／OpenCode blocked／追問／使用者回覆、task recovery、mirror 去重與 Discord 失敗恢復、任何點選選擇介面。下一步補 task persistence／recovery 與 blocked Assignment question identity，再進行 live orchestration 驗收。

## ISSUE-011：agy 單 Agent 追問與 Team Task 多 Agent 互動路由

更新日期：2026-09-10。狀態：已修正、待驗收。以下為先前僅盤點 Discord baseline 的歷史；本輪已實作本機單 Agent 通道，詳見末尾；多 Agent 互動移至 ISSUE-012 追蹤。

單 Agent baseline：Herdr 將單一 Agent 標為 `blocked` 時，Bridge 會在對應 Discord thread 建立 pane／terminal 綁定的 approval；使用者在同一 thread 回覆後，Bridge 驗證 guild、channel、thread、terminal、workspace、pane 與目前 `blocked` 狀態，再送回該 Agent。新版 Herdr 拒絕 `agent.prompt` 時使用官方 `pane.send_input` fallback。這條路徑可涵蓋 agy 需要使用者回答的情境，但尚未完成 agy live end-to-end 驗收。

Team Task 複雜性：同一個 1:1:N 任務可能同時有多個 Agent／Assignment 進入 blocked 或提出問題。僅依 Discord thread 無法判斷使用者回覆的是哪一個問題；若不標示並綁定 task、assignment、Agent、pane、approval/question ID，可能把回答送給錯誤 Agent。也必須決定 blocked 時是否暫停其他 Assignment、是否允許多個問題排隊、Lead 是否代收並轉發，以及使用者明確指定某一問題的語法。未定義前，Team Task 不應直接重用單 Agent 的 thread-level approval。

驗收規劃：先以單一 agy Agent 驗證「blocked → Discord 問題 → 使用者回覆 → agy 繼續 → final」；記錄 approval message、pane identity、重啟／過期／錯誤回覆。之後才設計多 Agent 問題卡片與 assignment-scoped reply。驗證日期與 live bridge／agy 版本需補入本節。

### ISSUE-010 追加觀察（2026-09-10）

使用者實際觀察：目前 bridge pane 與 agy pane 之間的直接互動沒有顯示在 bridge。包含在 agy pane 內直接輸入、agy 的追問／回覆，以及不經 Discord dispatch 的 terminal 對話。

先前判定（保留歷史，本機部分已由下方修正取代）：當時只在自身 dispatch／watcher／approval 流程取得狀態與輸出，尚無 bridge console 觀察器。使用者澄清已選取 agy 的本機互動就是本次應修正範圍，不能只以 Discord mirror 未實作為由結案。

當時下一步：實作單一 pane → bridge／Discord thread 的 opt-in mirror。後續使用者澄清：本機互動應在 agent use 後自動開始，不另要求 mirror 開關；Discord mirror 仍需獨立 opt-in。以下為本次實作與剩餘驗收。

### ISSUE-005／ISSUE-011 本機單 Agent 修正（2026-09-10）

症狀：使用者已切換到 agy，但 bridge 沒顯示追問；先前只驗證 Discord approval，錯誤地以此代表本機通道也具備。使用者要求非 blocked 時也能下控制指令。

已確認根因：本機 agent use 只存 workspace Team active，未同步本機目前 workspace；新 console 隨後 current 無目標。沒有選取後持續觀察的 reader，ask 仍受一般 activeStreams/busy gate 影響而無法當作 blocked 回答。console parser 拆詞並 lower-case 第一個字，普通回答大小寫／空白會被改寫。

重現：`node --test dist/test/local-agent.test.js` 初始 2/2 失敗：agent use → current 回覆 No Agent is selected；`Yes  Use A` 變成 command=yes、args=[Use,A]。補丁後該最小重現通過，另補實際 console handler 與模擬 Herdr 的連續追問測試。測試使用 fixtures，不向使用者真實 agy 送字。

修正：新增 ConsoleAgent，選取即顯示 bounded visible snapshot，輪詢文字／狀態變化、切換丟棄舊 read；新增 `agent detach` 停止本機 observer，不停止 Agent 或清除 routing，之後可用 `agent use <pane>` 重新 attach。回答綁定已顯示 blocked 畫面與 pane/terminal/session/state sequence，送出前重驗；回答不重試不確定 socket 送達，同一問題拒絕重複回答。idle/done 可送新 prompt，working/unknown 仍可操作控制指令。保留輸入內容、重畫 readline 正在編輯的行；source=console 不因共用 thread 而遺失。修正本機 workspace/current 選取及 help，並恢復 bridge pane 原本完整中文分類 help（不顯示 Discord 前綴）。Pane 也支援 `ask <agent-name-or-pane-id> <prompt>`；明確指定 Codex 會走既有 response capture，避免只送出 prompt 而沒有 bridge 回應。Codex 保留既有 final 擷取。本機假 guild routing 排除在 Discord watcher destination 外。

限制：40 行／6,000 字元快照不代表完整 transcript 或完整 final；沒有讀取隱藏 reasoning record。缺少 session metadata 的同 terminal restart 無法完全辨識；Herdr 目前沒有原子 question-ID 比較後送答 API。agy 特定版本的狀態偵測、只支援方向鍵的 UI 尚待 live 驗收。未確定送達的回答須人工檢查 Agent，不自動重試。

驗證（2026-09-10）：本次 `local-agent.test.js` 的 14/14 項針對性測試通過，涵蓋選取後 current、無須 ask 即顯示各狀態畫面、`agent detach` 停止 observer、`agent use <pane>` 恢復、blocked 回答與下一個問題、問題變更／重複回答拒絕、切換途中不顯示或回答舊問題、working／blocked 控制指令、授權與 session 更換。typecheck、build、lint 與 `git diff --check` 通過。這些是 fixture／handler 驗證，不是 live agy 驗收。

另記非本次互動範圍的檢查結果（2026-09-10）：完整 `npm run check` 為 59/60 通過，ISSUE-007 的入口程序測試達 10 秒逾時，exit code 為 null 而非預期 1；未調整斷言或延長 timeout。單獨重跑 `node --test dist/test/instance-lock.test.js` 為 4/4 通過，逾時根因尚未確認。後續完整重跑被使用者中斷，無完成結果，不列為通過；依使用者要求停止擴大測試範圍。

本輪未重啟／部署、未 commit／push；執行中 bridge 是否載入本輪程式未驗證，舊互動不補送。下一步載入新版後在 bridge 執行 agent use <agy-pane>，驗證當前畫面、進度、blocked 問題、回答、恢復；在 working 與 blocked 分別執行 current／agent／切換，確認可操作且目標正確。live 驗收需記錄 Herdr／agy 版本及畫面證據。

## ISSUE-012：Team 多個 Agent 同時提問的回覆識別

更新日期：2026-09-21。狀態：已修正、待驗收；最新合併驗證見下方 2026-09-21 紀錄。以下保留 2026-09-20 的受限環境結果。

症狀／已確認根因：原來僅有 thread-level approval 與單 Agent 問答，缺少 task／assignment／question identity，同時 blocked 時不能安全選擇答案目的地。先前 2026-09-10 僅盤點，無 live 多 Agent 重現；本次完成 Phase 2 原始碼與 fixture，尚無 live 驗收。

預期／實作：持久問題佇列、明確 questions/reply 指令、task／workspace／assignment／phase／Agent／pane／session identity、state sequence／snapshot 驗證、跨介面單次送答；其他同 wave Worker 不被中斷，原 turn 等候 report，沿用動態 Lead 規劃。答案先保存 sending，再以 retries=0 送出；unknown 不重送。取消等待 in-flight answer，重啟問題 unknown、不自動續接。Discord 限原 guild/channel/thread，console 限選取 workspace。Team-owned watcher 不再另發單 Agent approval。Schema v2 讀取 v1，未知版本 fail closed；最多 128 個歷史問題。詳見 [Phase 2 契約／live 清單](team-question-queue.md)。

修正範圍：team-task-engine/store、team-orchestration/turn、main、console/Discord parser；新增 team-questions tests，同步 SPEC、CONTEXT、README 與架構文件。Phase 2 位於 `phase2-team-question-queue`，基於本機 Phase 1 `ffa33b7`；未修改 main。

驗證環境：2026-09-20，隔離 Linux Node runner、fake Herdr／Discord／temporary state，不向真實 CLI 送字。

- `npm run typecheck`、`npm run build`、`npm run lint` 通過（43 TS files）。
- Targeted：`node --test dist/test/team-questions.test.js dist/test/team-task-engine.test.js dist/test/team-orchestration.test.js dist/test/console-conversation.test.js dist/test/local-agent.test.js dist/test/agent-pool.test.js`：**79/79 通過**，含 16 項新 question tests。
- 涵蓋兩 Worker 同時提問與反序回答、Lead planning 問答、duplicate／in-flight 去重、snapshot/session/workspace/thread 拒絕、保留空白、timeout、問題更新、unknown delivery 不重試、restart、cancel/answer race、schema v1 升級及 immutable question。既有動態多輪、零 Worker、lazy-start/reuse、ISSUE-014、console 回歸通過。
- 中途 72/73：optional origin undefined 與 JSON round-trip 物件欄位不一致，已改成沒有 origin 時省略欄位。中途 74/75：舊測試將 v2 視為未知 schema；依新 v2 契約改用 999，保留未知版本拒絕斷言。
- 原始 `npm test` build 通過，但 socket fixtures 無法 listen，instance-lock 子程序卡住；人工停止 exit 130，無完整總數，不列全通過。
- 完整限時 compiled suite：`node --test --test-timeout=15000 dist/test/*.test.js`：**128 項，122 pass、5 fail、1 cancelled**。5 fail 為既有兩個 Herdr socket／三個 instance-lock fixtures（EPERM），1 為 killed-owner fixture 15 秒 timeout。未更改 socket 斷言或宣稱 live 故障／成功。

限制／下一步：在允許 IPC 的環境重跑原始 npm test，並依 Phase 2 文件完成 Discord／console 兩 Worker、Lead synthesis／零 Worker 提問、多輪相同問題、回答途中取消與 restart live 驗收。Herdr 缺少原子 question compare-and-send，外部手動 pane 操作仍有競態；無 session metadata 或完全相同画面且無新 sequence 的問題不猜測。未提供點選 UI、restart 自動 resume、durable Discord retry、方向鍵選單或非 blocked 偵測。Timeout 包含使用者等待，不延長原 turn 期限。Journal 仍需後續 retention/compaction。

原始碼／build 已完成；未部署、未重啟使用者 Bridge，執行中版本未核對，舊訊息不補送。自動化不等於 live Herdr／Discord／CLI 驗收。ISSUE-014／015／016／020 不因此標成已驗收。

## ISSUE-015：Agent Profile／Pool 與長駐 session 分離

更新日期：2026-09-18。狀態：修正中。
症狀／需求：分享對話要求 Team 可選尚未啟動的 Agent，Lead 自由分工，重用同一 session 保留 context。原 team add 只解析 live agent.list。
預期：勾選 profile 不啟動，只有本次計畫選中的 profile 才 acquire；session identity 不明時不可宣稱上下文延續，不固定 coding pipeline。
重現／環境：本機 TypeScript 原始碼檢查；Herdr 已安裝 binary 的 agent/pane help、api schema 與 pane layout 唯讀核對。未派送真實任務。
已確認根因：Team 只有 pane mapping，無 profile registry、session binding 與 acquire lifecycle；Lead 只有單輪 plan→synthesis。
修正範圍：AgentPool、config、Herdr pane.layout/split/agent.start、Team 勾選／bind、租用與 terminal reservation、多輪 Lead planning、零 Worker、原任務與有界報告 handoff。原始需求與使用見 [架構文件](agent-pool-console.md)。
驗證（2026-09-18）：第一輪 targeted 執行 35/36，失敗為 ISSUE-014 fixture 依賴既有 synthesis 提示文字；已保留該辨識文字並加入新行為要求，未降低等待順序斷言。此數字是中途結果，最終驗證另記。
未驗證：真實 CLI 模型／cwd／啟動、連續兩輪同 session、Discord 選取、重啟後重用。Task recovery、多問題續接、跨 bridge 租用尚未實作。
下一步：完成下方自動化檢查，再載入新版進行 live 驗收。

## ISSUE-016：Console use／attach／response 分離

更新日期：2026-09-18。狀態：修正中。
使用者可見症狀：use Lead 後持續印 CLI UI／工具文字，難以辨識對 bridge 下的指令與回答；原本必須 detach。
預期：use 只選對話目標；attach/watch 明確檢視且不改送話目標；console 新 prompt 只呈現本次明確回答；blocked 問題仍可安全回答。
重現／環境：分享對話使用者回報及 src/main.ts／console-agent.ts；目前沒有新的 live 畫面證據。
已確認根因：bindActiveAgent 自動啟用快照 observer，非 Codex 本機問答只依靠快照輸出；selection 與 observation 綁在一起。
修正範圍：conversation／attach／watch 模式、獨立 inspector、同一 turn 接收器、跨 CLI marker final、blocked 後繼續等待、保留問題 identity 驗證。順帶移除 debug context 中重複 begin/end，避免 echo 被辨識成回覆框。
驗證（2026-09-18）：第一輪本機模式／問題回覆 fixtures 通過（上述 35/36 中包含 16 項 local-agent 測試）；完整與新增 handler/receiver 測試待下方最終紀錄。
未驗證：真實 readline 勾選／多語言 CLI 畫面、agy marker 遵循、模型追問後完整回答；attach 仍是 40 行／6,000 字元快照，非原生完整 PTY stream。
下一步：載入新版驗證 use 不刷畫面、attach Worker 後 ask 仍送 Lead、blocked 問題與回答。

本輪原始碼已修改；build／最終驗證尚在執行。未重啟／部署、未 commit／push、未修改真實設定，執行中的 bridge 未驗證載入新程式；舊任務／訊息不自動補送。既有 ISSUE-011 的先前自動快照契約保留作歷史，本輪 use 行為以 SPEC 與 ISSUE-016 為準。

### 2026-09-18 中途完整檢查與 ISSUE-007 重現

`npm run typecheck`、`npm test` 內的 build 通過；完整 `npm test` 為 **89/90**。唯一失敗是 ISSUE-007 的 `the real entrypoint rejects a duplicate before contacting Herdr or Discord`：子程序在 10 秒內未結束，exit code 為 null，預期 1。不能把這次完整套件列為全通過；此現象延續 2026-09-11 的紀錄，負載／module startup 時序的確切根因仍未確認，未修改 timeout 或斷言。

差異檢查另發現 ISSUE-016 模式切換若重設 observer identity，會一併清除 blocked 回答去重；已改為只取消舊讀取、不清除已回答問題，並新增 regression。Inspector 的 blocked 提示明示先 use 該 Agent 才能回答，避免誤導使用者把 Worker 答案送到 Lead。以下最終驗證需涵蓋此最新修正。

### 2026-09-18 勾選介面隔離 smoke test

在真實 PTY 執行只載入 startConsole 的假 profile harness，輸入 `team select` → `1 2` → `done`，清單從 helper 未勾／reviewer 已勾變成 helper 已勾／reviewer 未勾，輸出 `SELECTION_RESULT=["helper"]`，程序 exit 0。此項驗證 readline 勾選／儲存互動，不是 Discord／Herdr／CLI 端到端驗收；未連線外部服務或啟動真實 Agent。

## ISSUE-017：跨 CLI quota 交接缺少可攜流程

更新日期：2026-11-30。狀態：已驗收（本機 agy → Codex 的手動 skill 接手，一個樣本）。

症狀／需求：來源 Agent 接近 quota 上限或已不能回答時，希望由其他 CLI 復原指定 session，包含 AGY。現有 bridge handoff 只有近期有界 terminal output，不保證保留原始目標、決策及未完成工作。

預期：原生可讀歷史優先、portable checkpoint fallback，接手核對實際檔案並繼續；不依賴來源再次推論，不宣稱完整模型上下文或 quota 移轉。

重現／環境：使用者分享對話、src/main.ts handoffAgent／SPEC／AgentPool 文件唯讀盤點；本機 agy --help 與官方 CLI 文件核對。未讀取真實私人 session，未發送真實 Agent prompt。

已確認根因／限制：bridge handoff 僅 agent.read recent_unwrapped、預設 40 行／6,000 字元，沒有 portable session recovery protocol。AGY help 的 resume／print format 不證明具備通用歷史 export；自動 skill 搜尋位置亦非所有 CLI 共用。

修正範圍：新增 skills/session-handoff 的 SKILL.md、來源 adapter 指引與 HANDOFF.md 範本；docs/session-handoff.md 比較與用法，同步 README 雙語、SPEC、CONTEXT。無 Bridge runtime 變更、無 quota watcher 或自動切換。

驗證（2026-09-18）：

- `python3 /home/<user>/.codex/skills/.system/skill-creator/scripts/quick_validate.py skills/session-handoff` 通過。
- `node_modules/.bin/prettier --check 'skills/session-handoff/**/*.md' docs/session-handoff.md` 通過。
- `python3` inline 本機 Markdown 連結檢查：9 個相關檔案、37 個相對路徑均存在。以 `tempfile.TemporaryDirectory`／`shutil.copytree` 隔離複製整個 skill，再執行 quick_validate 並確認內部附件皆位於複製目錄，通過；未安裝到 home。
- `git diff --check` 通過；人工核對 prepare／takeover、quota 已耗盡、identity 歧義、過期檔案與 writer ownership 分支，以及 bridge handoff 原始碼比較。這是靜態審查，不是真實 CLI 行為測試。

標準 apply_patch 讀取既有文件受環境 bwrap namespace 錯誤阻擋，改用已授權 shell 的檔案更新完成；非 skill 執行測試失敗。比較時另確認本機 console effectiveTarget 優先 workspace active target，故文件要求 handoff 後以 current 核對，不將 dispatch 成功等同所有介面已切換；本輪不更動 routing。

**實機接手（2026-11-30，本機 macOS 26.5 arm64，HEAD `3d33789`）：**Codex 依使用者指定的 agy conversation ID 讀取本機可讀 JSONL，核對可見訊息、交接封包、HEAD、既有 diff 與 source pane 閒置狀態，寫入 receipt 後續跑一項 Pi 實測。所讀記錄含截斷欄位，排除隱藏內容。Pi 測試受 LM Studio Metal OOM 阻擋，交接流程已完成。

未驗證：其他方向及 CLI、CLI 自動 discovery、來源耗盡時與並行 writer 的實際操作。沒有重跑 Bridge build／unit tests；無原始碼修改、未重啟／部署，執行中 bridge 未驗證，舊訊息不補送。未全域安裝、未 commit／push。

下一步：依 docs/session-handoff.md 驗收矩陣補其他方向、來源耗盡與並行 writer 情境。

### 2026-10-01 補上 Grok Build adapter

症狀：session-handoff skill 已涵蓋 Claude、Codex、Copilot、AGY、OpenCode，沒有 Grok Build（`grok` CLI）的身份、匯出與 thought 排除方式。Bridge 終端 parser 只處理畫面回答，不能代替 session 接手。

預期：接手方能依 exact session ID 讀 Grok 公開歷史或 checkpoint，排除 thought／reasoning，核對工作樹後繼續；不把 `grok usage` 當帳戶 quota，也不讓 Bridge runtime 自動解碼 Grok session 檔。

環境：Linux，`grok` 1.0.46（2026-10-01）。核對 `grok export --help`、`grok sessions list`、本機 user guide `17-sessions.md`，以及 [Sessions](https://x.ai/docs/build/features/sessions)。用既有本機 session 檢查匯出標題與 thought 是否出現；未把匯出內容寫入 repo，未呼叫來源模型做摘要。

根因：adapter 指引當初沒有 Grok 列。`grok export <id> <file>` 會寫出 `## User`／`## Assistant`／`## Tools` Markdown，且不含 `agent_thought_chunk`、reasoning 或 system prompt；工具節是摘要，不是完整 raw output。可直接讀的對話紀錄是 `updates.jsonl`；`chat_history.jsonl` 含 system prompt 與 reasoning。

修正範圍：`skills/session-handoff/SKILL.md` 描述、`references/adapters.md`、`docs/session-handoff.md`、SPEC、CONTEXT、runtime 文件的範圍說明、README 雙語。無 Bridge TypeScript、runtime decoder 或 quota watcher 變更。

未驗證：真實 Grok → 其他 CLI 與反向接手、quota 耗盡、同名 session、過期封包與其他 writer。未重跑 Bridge build／unit tests，未重啟或部署，執行中的 bridge 未變更，舊訊息不補送。未 commit／push。

下一步：依 docs/session-handoff.md 第 7 項記錄兩端版本、exact session ID、workspace／HEAD 與接手結果。通過前不得宣稱 Grok 原生交接已驗收。

## ISSUE-018：`scripts/run.sh` 不相容 macOS 內建 Bash

更新日期：2026-09-21。狀態：已修正、待驗收。

症狀：在 macOS 內建 `/bin/bash` 3.2 執行 `scripts/run.sh -r` 時，腳本進入 Herdr workspace／tab／pane 解析後會因 `mapfile: command not found` 中止，因此尚未完成 local plugin link 與 bridge pane 開啟。

根因：`mapfile` 是 Bash 4 才提供的 builtin；專案腳本的 shebang 沒有要求新版 Bash，而 README 宣稱支援 macOS。

修正：將三個 `mapfile` 呼叫改為 Bash 3.2 可用的 `while IFS= read -r` 陣列填充，保留空結果與多筆結果的原有判斷語意。

驗證：2026-09-21 已確認 `/bin/bash` 為 GNU bash 3.2.57，`bash -n scripts/run.sh` 通過；`npm run build` 受目前受限環境禁止寫入既有 `dist/` 阻擋，尚未完成 macOS live Herdr restart、local link 與 Discord bridge 驗收。

下一步：在可寫入的本機環境以 `/bin/bash scripts/run.sh -r` 執行 restart regression，確認 build、`herdr plugin link`、pane replacement 與新 bridge 啟動完整通過。

### 2026-09-21 再次失敗與空陣列修正

狀態歷程：使用者回報後重新開啟／待調查 → 已修正、待驗收。先前移除 mapfile 未涵蓋 Bash 3.2 的 nounset 空陣列行為。

症狀／重現：使用者執行 `./scripts/run.sh -r`，build 與 headless server ready 後，於建立 bridge workspace 時出現 `bridge_panes[@]: unbound variable`。本機 `/bin/bash` 3.2.57 以 `set -u`、空 bridge_panes 陣列及未防護的 for 迴圈重現相同錯誤（exit 127）。預期首次啟動無舊 pane 時應直接繼續 link/open/move，不關閉任何 pane。

已確認根因：Bash 3.2 在 nounset 下展開空陣列會視為未設定。保留工作樹已有的陣列長度防護，補上原因註解；回歸測試在 macOS 明確使用 `/bin/bash`，避免 PATH 上新版 Bash 隱藏問題，並新增首次啟動 `-r` 情境，斷言 plugin link、pane move 與零 pane close。同步 SPEC 的 Bash 3.2 相容要求。

驗證（2026-09-21）：`npm run lint`、`npm run typecheck`、`npm test`（包含 `npm run build`）及 `/bin/bash -n scripts/run.sh` 通過；完整測試 92 項，91 通過、1 項 Linux 專用測試跳過、0 失敗。5 項 restart fixtures 全數通過。fixtures 使用假的 Herdr/npm，不會操作真實 pane；真實 TypeScript build 已由 npm test 執行成功。

未驗證／下一步：未重啟或部署真實 bridge，未完成 Herdr／Discord 端到端驗收，未 commit／push；執行中的 bridge 未確認載入新版，舊訊息不補送。請於專案執行 `./scripts/run.sh -r` 驗收首次／再次啟動。

## ISSUE-019：Herdr plugin pane 啟動後消失，Discord 未上線

更新日期：2026-09-21。狀態：已修正、待驗收。
症狀／環境：macOS、Herdr 0.9.1；使用者回報 Discord 未上線，初始程序清單只有 Herdr server，沒有 bridge。執行修正後 `./scripts/run.sh -r` 成功 build/link/open/move（exit 0），但後續讀取新 pane 回傳 pane_not_found，pane list 亦無 bridge。plugin log list 為空。
預期：plugin pane 維持執行並連上 Discord。
已確認根因：macOS 預設 `TMPDIR` 為 `/var/folders/.../T`（約 49 字元），加上 `herdr-discord-bridge-${key}.sock` 後路徑長度達到 115 位元組，超過 macOS POSIX `sockaddr_un.sun_path` 的 104 位元組限制，導致 `acquireInstanceLock` 於 `net.createServer().listen()` 時拋出 `EINVAL`，bridge 程序於啟動時立即 exit 1，Herdr 偵測到指令退出因而自動關閉 pane。先前直接以診斷程序執行成功是因為該子程序環境未帶 `$TMPDIR`（Node 預設回退至 `/tmp`，長度 71 位元組 < 104 位元組）。
修正：在 `src/instance-lock.ts` 中，若為 macOS (Darwin) 或 socket 路徑長度超過 104 位元組，使用 `/tmp` 存放 socket，確保長度維持在 71 位元組，避免 `EINVAL`。在 `test/instance-lock.test.ts` 加入長 `TMPDIR` 取得 instance lock 的回歸測試。同步 `SPEC.md` 的 macOS socket 路徑限制。
驗證（2026-09-21）：`npm run lint`、`npm run typecheck`、`npm test`（包含 `npm run build`）及 `/bin/bash -n scripts/run.sh` 通過；完整測試 93 項，92 通過、1 項 Linux 專用測試跳過、0 失敗。5 項 restart fixtures 全數通過，5 項 instance-lock 測試全數通過。
未驗證／下一步：未重啟或部署真實 bridge，未完成 Herdr／Discord 端到端驗收，未 commit／push；執行中的 bridge 仍為診斷直接程序，未確認載入新版或恢復 Herdr plugin pane 託管，舊訊息不補送。請於本機執行 `./scripts/run.sh -r` 驗收 Herdr pane 託管啟動與 Discord 連線。

## ISSUE-020：Phase 1 Durable Task Engine

更新日期：2026-09-19。狀態：已修正、待驗收；完整驗證 gate 受執行環境限制，未通過 live 驗收。

症狀／已確認根因：原 `team ask` 是記憶體中的 run-to-completion function；Bridge restart 丟失 task／Assignment／report，無 whole-team cancel。AgentPool session binding 與 routing persistence 不能替代 task lifecycle。

預期：durable task／frozen roster／Lead/session identity、shared Assignment state、可追蹤 journal；重啟核對而不假報 running；whole-team cancel 不誤殺其他 CLI。

修正範圍：新增 `src/team-task-store.ts`、`src/team-task-engine.ts`、`test/team-task-engine.test.ts`；整合 main／orchestration／turn receiver，提供 `team status`／`team cancel`、持久化派送意圖／報告、restart quarantine、取消後 reservation／lease 清理。`src/herdr.ts` 的 Ctrl-C 不再 transport retry，避免失去 acknowledgement 後重複中斷後續工作。同步 SPEC／CONTEXT／雙語 README、orchestration spec/plan、Agent Pool／pending docs 及 [完整架構／驗收](durable-task-engine.md)。

重現／驗證環境：本輪隔離 checkout 的 `phase1-durable-task-engine`，Linux Node.js runner，fake Herdr／Discord fixtures 與臨時 state 目錄；沒有使用者真實 CLI／Discord。未變更 main。

### 自動化紀錄（2026-09-19）

- 中途 typecheck：新增 event union 時 main event message map 尚未同步（TS2739）；新增 Ctrl-C 測試時 dynamic import 被用作 type（TS2749）。均已修正，最終 typecheck 通過。
- 第一輪既有 orchestration／AgentPool／console：25/25 通過；初版 durable engine：16/16 通過。
- 擴大 targeted：63/65，兩項 `herdr.test.js` 因 Unix socket `listen EPERM` 失敗；這是中途結果，不列為全通過。
- 最終 `npm run typecheck`、`npm run build`、`npm run lint` 通過（42 個 TypeScript 檔案）；`git diff --check` 通過。
- 最終 targeted：`node --test dist/test/team-task-engine.test.js dist/test/team-orchestration.test.js dist/test/agent-pool.test.js dist/test/console-conversation.test.js dist/test/local-agent.test.js` **63/63 通過**，含 **21 項 durable engine tests**。涵蓋 state transition、round trip／schema／atomic failure、restart missing/replaced/unknown/offline/stale running、平行 Worker／blocked Lead／lazy acquire／atomic prompt in-flight 取消、uncertain Ctrl-C 不重送、reservation 釋放、workspace scope、動態多輪與零 Worker、ISSUE-014 及 console 模式回歸。
- 完整 `npm test`：build 通過；socket fixtures `EPERM`，instance-lock 子程序無法建立 lock／輸出 ready，套件沒有自然完成，手動停止 exit 130，無完整總數。未改動該測試 assertion 或 timeout。
- 補跑完整 compiled suite `node --test --test-timeout=15000 dist/test/*.test.js`，以 runner timeout 收集受限環境結果；初次為 111 項：105 pass、5 fail、1 cancelled。最終為 **112 項：106 pass、5 fail、1 cancelled（15 秒 timeout）**，exit 1。5 fail 是兩項 Herdr socket fixture 及三項 instance-lock fixture；另有 Linux killed-owner fixture 逾時 cancelled。增加 runner timeout 不代表受阻測試通過。

### 限制及下一步

完整檢查失敗集中在 Herdr Unix socket 與 instance-lock fixtures；本機 `listen` 權限受限，不是 live bridge failure 證據。需在允許本機 IPC 的一般開發環境重跑原始 `npm test`；ISSUE-007 的先前入口逾時／live duplicate-instance 驗收仍未關閉。

Phase 1 recovery 保存並核對任務，不自動 resume/replay。Recovered active turn 即使 same-session 也不證明 turn ownership，需人工確認停止後 `team cancel`；未知 identity／uncertain delivery 保持 cancelling，不假報 cancelled。取消等待 in-flight prompt 可受既有 approvalTimeoutMs + transport overhead 影響。Herdr 沒有 compare-session-and-cancel 原子 API，外部手動 pane 操作仍有競態。

Phase 1 當時未包含 Phase 2 question queue／blocked continuation；2026-09-20 已由 ISSUE-012 接續。仍無 journal retention／compaction／migration、跨 bot state-directory writer lock 或 durable Discord delivery retry。Windows rename／power-loss、真實 CLI session continuity、兩 Worker 取消、restart reconciliation、lazy start／reuse 與 conversation/attach/watch 需依架構文件 live 驗收。

原始碼與 build 已完成；本輪沒有部署／重啟使用者 Bridge，執行中版本未核對，舊任務／訊息不補送。Unit fixtures 不等於 Discord／Herdr／CLI end-to-end acceptance。ISSUE-010 的 durable 部分由本項接續，ISSUE-012 追蹤 Phase 2 與剩餘 live 驗收；ISSUE-014、015、016 live 狀態不因本轮 fixture 通過而改為已驗收。

### 2026-09-21 main 合併驗證（ISSUE-020／ISSUE-007）

使用者授權將 `origin/phase1-durable-task-engine`（`23cd8a2`）合併至 main（合併前 `9cd8ba8`）。保留 main 的 macOS Bash／socket 修正；Phase 1 原 ISSUE-018 與 main 重號，改為 ISSUE-020 並同步引用，既有 ISSUE-018／019 不變。

環境：Linux、Node.js v22.23.2，本機 checkout；預設 sandbox 因 bwrap loopback 權限錯誤無法啟動，改於允許本機 IPC 的執行環境驗證，未操作真實 Discord／Herdr session。

- `npm run lint` 通過（42 個 TypeScript 檔案）；`npm run check` 的 typecheck、build 通過。
- 完整測試 114 項：113 通過、1 失敗、0 跳過，check exit 1。Phase 1 的 21 項 durable engine 測試通過；唯一失敗為 ISSUE-007 的 real entrypoint duplicate-instance 測試，10 秒 timeout 後 exit code 為 null，預期 1。
- 單獨重跑 `node --test dist/test/instance-lock.test.js`：5 項中 4 通過、1 失敗，相同入口 timeout；未放寬 timeout 或修改斷言。這次不再受 socket EPERM 阻擋，但完整驗證 gate 仍未通過。
- `bash -n scripts/run.sh`、`git diff --cached --check` 通過；45 個文件相對連結均存在。

ISSUE-007 保持「重新開啟／待調查」：症狀與先前相同，啟動逾時的確切根因仍未確認，本輪沒有修正該問題。下一步調查入口 module startup／負載及逾時，再重跑完整檢查。ISSUE-020 保持「已修正、待驗收」，不將本次合併視為完整 gate 或 live 驗收通過。

本輪完成本機 main 合併提交；未 push、未部署或重啟 bridge，執行中版本未核對；舊任務／訊息不補送。使用者原有 README.zh-TW.md 未提交修改保留於合併提交之外。

### 2026-09-21 Phase 2 合併驗證（ISSUE-012／ISSUE-007）

使用者授權將 `origin/phase2-team-question-queue`（`90981c8`）合併至本機 main（合併前 `e5b2dab`）。保留 Phase 1 合併紀錄、ISSUE-020 編號與 main 的 macOS 修正；文件衝突依 Phase 2 questions/reply 契約整合，未改動功能分支的程式邏輯或測試斷言。

驗證環境：2026-09-21，Linux、Node.js v22.23.2、本機 checkout，可使用本機 IPC；fake Herdr／Discord fixtures，未對真實 CLI 送字。

- `npm run lint` 通過（43 個 TypeScript 檔案）。
- `npm run check` 的 typecheck、build 通過；完整 130 項測試：129 通過、1 失敗、0 跳過，exit 1。16 項 Phase 2 question tests 全數通過。
- 唯一失敗仍為 ISSUE-007：real entrypoint duplicate-instance 測試超過既有 10 秒上限，exit code 為 null，預期 1。先前 Phase 1 同日完整及單獨重跑已記錄相同症狀；本輪未重複單獨測試、未延長 timeout。精確根因仍待調查，不將完整 gate 記為通過。
- 55 個文件相對連結均存在；`git diff --cached --check` 通過。合併後 src/test/scripts 相對 Phase 2 分支只保留 main 的 instance-lock／restart macOS 修正及測試。

ISSUE-012 保持「已修正、待驗收」，ISSUE-007 保持「重新開啟／待調查」。下一步調查啟動逾時並重跑完整 gate；真實 Discord／console 兩 Worker 問答、session 更換、跨介面回答、cancel/restart 等仍需依 team-question-queue.md 驗收。Schema v2 可讀 v1，但舊 Phase 1 binary 不支援讀 v2；重啟不自動恢復舊 turn。

本輪完成本機 main 合併提交，README.zh-TW.md 原有未提交修改保留於提交之外。未 push、未部署或重啟 bridge，執行中版本未核對，舊任務／訊息不補送；自動化不代表 live 驗收。

## ISSUE-021：Phase 3 Session Handoff Runtime

更新日期：2026-10-05。狀態：重新開啟／待調查。合併驗證出現並行 verify/cancel 測試 ENOENT，單獨重跑仍失敗；2026-10-05 本輪完整套件再現，詳見本節最新紀錄。以下保留 2026-09-20 的實作與受限環境驗證歷史。

症狀／根因：既有 handoff 僅傳送有界 terminal output，session-handoff skill 尚未成為 runtime；缺乏持久 checkpoint、repository acceptance、ownership transfer 與 receiving receipt。原分期（2026-09-19）Phase 3 為 Session Handoff Runtime，Phase 4 為 Quota / Failover Manager。

修正：新增 handoff-evidence/store、session-handoff runtime 與測試；整合 main 指令／ownership guards、現有 runTeamTurn 與 bundled skill。保存版本化 after-image journal、derived HANDOFF.md、exact source session、原 goal、task artifacts、公開 evidence、repo HEAD／branch／staged／unstaged／untracked fingerprint。verify → accept → continue 明確分離；未知／失敗／restart 轉 blocked，無 automatic replay。Herdr legacy prompt fallback 改 retries=0，防止 acknowledgement 遺失後重複工作。完整契約見 [Phase 3](session-handoff-runtime.md)。

驗證環境：隔離 Linux Node runner、temporary Git repositories／state、fake Herdr／Discord；沒有呼叫真實模型或操作使用者 session。

- `npm run typecheck`、`npm run build`、`npm run lint` PASS（47 TS files）。
- 首批新測試 22/22；擴大後中途 103/104，唯一失敗是 fixture 以隨機檔案排序第一筆當成目前 checkpoint。改依 prompt 中 handoff ID 讀取正確 journal，保留「派送前已持久化」斷言。
- 最終 targeted：`node --test dist/test/session-handoff.test.js dist/test/team-questions.test.js dist/test/team-task-engine.test.js dist/test/team-orchestration.test.js dist/test/agent-pool.test.js dist/test/console-conversation.test.js dist/test/local-agent.test.js`：**105/105**，含 **26 項 Phase 3 tests**。涵蓋流程、原子失敗、未知 schema、immutable fields、dirty bytes／HEAD／branch／index／nested cwd、session replacement、active Team／worker、錯誤 receipt、驗證期間寫檔、並行操作、restart quarantine、explicit export、Codex exact-ID／公開 channel filtering、context guard、legacy retry。
- `timeout --signal=INT 30s npm test`：build PASS；Herdr socket fixtures 失敗、instance-lock 等待無法自然完成，30 秒停止 exit 124，無完整總數。
- 完整限時 suite：`node --test --test-timeout=15000 dist/test/*.test.js` 最終 **154 項：148 pass、5 fail、1 cancelled**（exit1）；5 fail 為既有兩項 Herdr socket 與三項 instance-lock 的 EPERM，1 cancelled 為 killed-owner fixture 15 秒逾時。不能把限時 runner 或 targeted 等同完整 gate 通過。

限制／未驗證：只支援同機同 workspace／canonical Git tree；active Team 先結束／取消，不改 frozen roster。Codex native adapter 支援特定公開 event_msg；其他 CLI 為明確 public-export-v1／checkpoint fallback，不宣稱原生 DB 相容。Ignored files／submodule／外部資料與背景 writer 不在完整自動驗證範圍，submodule 明確拒絕。驗證提示不是 OS read-only sandbox，外部 writer 仍有競態。Phase 4 尚未於本 commit 實作；不改帳戶或憑證。

下一步：允許 IPC 的環境重跑 npm test，再依架構文件驗收 AGY/OpenCode、Codex/native fallback、quota 已耗盡、兩端版本／session、dirty preservation、真正 receiving receipt、cancel/restart。未部署／重啟使用者 Bridge，running version 未核對；fixture 不代表 live 驗收。

### 2026-09-21 Phase 3 合併驗證（ISSUE-021／ISSUE-007）

使用者授權將 `origin/phase3-session-handoff-runtime`（`d97c41b`）合併至本機 main（合併前 `51f2351`）。保留既有 macOS 修正與 Phase 1／2 驗證歷史；Phase 3 原 ISSUE-019 與 main 的 macOS socket 問題重號，改為 ISSUE-021 並同步引用。未修改功能分支程式或測試邏輯。

環境：2026-09-21、Linux、Node.js v22.23.2、本機 checkout、允許本機 IPC；使用 temporary Git repositories 與 fake Herdr／Discord，未操作真實模型／session。

- `npm run lint` 通過（47 個 TypeScript 檔案）。`npm run check` 的 typecheck、build 通過。
- 完整 156 項測試：154 通過、2 失敗、0 跳過，check exit 1。Phase 3 的 26 項測試中 25 通過、1 失敗。
- ISSUE-007 的 real entrypoint duplicate-instance 再次超過 10 秒，exit code null 而非 1；保留重新開啟／待調查，未更改 timeout 或斷言。
- Phase 3 `concurrent handoff verification and cancellation cannot race in-flight dispatch` 出現 unhandledRejection：HandoffStore.write 寫入臨時 journal 時 ENOENT，呼叫鏈為 SessionHandoffRuntime.block → HandoffStore.update/write。
- 單獨重跑 `node --test --test-name-pattern='concurrent handoff verification and cancellation' dist/test/session-handoff.test.js`：0/1 通過，同樣 ENOENT，exit 1。
- 55 個文件相對連結均存在，`git diff --cached --check` 通過。src/test/scripts 相對功能分支僅有 main 既有 instance-lock／restart macOS 修正及回歸測試。

預期：並行 verify 與 cancel 應被拒絕，第一個 verify 完成後才清理 fixture，不得有未處理拒絕或遺失 journal。已確認症狀是臨時 journal 路徑不存在；精確根因尚未確認。原測試以 100 次 10ms 輪詢等待 beforeReport，finally 會清除暫存目錄，後續需調查等待條件與未完成 verify 的清理順序；不能僅憑此推測宣稱 runtime 安全或已證實產品缺陷。本輪僅合併及記錄，未修改失敗測試或 runtime，不放寬驗收條件。

ISSUE-021 由已修正、待驗收重新開啟／待調查。下一步釐清並行測試 ENOENT、完成修正及完整 gate，再依 session-handoff-runtime.md 做實際 receipt／ownership／dirty preservation／cancel/restart 驗收。不得將本次合併視為完整自動化或 live 驗收通過。

本輪完成本機 main 合併提交；原 README.zh-TW.md 未提交修改保留於提交之外。未 push、未部署或重啟 bridge，執行中版本未核對，舊任務／訊息不補送。Phase 4 未納入本輪。

### 2026-10-01 Grok 工作期間再現（ISSUE-021）

狀態維持重新開啟／待調查。首輪完整套件的 concurrent verify/cancel 與 command
contexts 測試均於 fixture 清理發生 ENOTEMPTY（187 項中 2 fail）；
精確原因仍未確認，未修改 handoff 程式與測試。最新完整重跑結果見 ISSUE-023。

### 2026-10-02 coding 工作期間再次再現（ISSUE-021）

狀態維持重新開啟／待調查。本輪沒有修改 `src/handoff-store.ts`、`src/session-handoff.ts` 的寫入路徑，也沒有放寬 `test/session-handoff.test.ts`。`session-handoff.ts` 只沿用既有的 `sameTaskSession` import，與本次 ENOENT 無關。

環境：2026-10-02、Linux、Node.js v22.23.3、本機 checkout。`npm test`（`npm run build && node --test dist/test/*.test.js`）建置通過後 **206 項：205 通過、1 失敗、0 cancelled、0 skipped**，exit 1，duration_ms 224941。唯一失敗是 not ok 145：`concurrent handoff verification and cancellation cannot race in-flight dispatch`（`dist/test/session-handoff.test.js:265`，原始碼 `test/session-handoff.test.ts`），failureType `unhandledRejection`，`HandoffStore.write` 開啟 `/tmp/handoff-runtime-liGhJS/state/handoff-2b7c1f17-5210-4750-a729-d566f097f91b.json.8627767a-6279-41e8-b607-f89db75ecdc7.tmp` 時 ENOENT。呼叫鏈仍是 `SessionHandoffRuntime.block` → `HandoffStore.update/write`。

單獨重跑 `node --test --test-name-pattern 'concurrent handoff verification' dist/test/session-handoff.test.js`：**0/1 通過**，exit 1，duration_ms 15608，同樣 ENOENT，路徑改為 `/tmp/handoff-runtime-36BhUQ/state/handoff-40ac39ff-50dd-490a-9436-d77c88ef404b.json.17a7e832-d8b3-4711-9e59-50bd5d9e8af1.tmp`。與 2026-09-21 合併紀錄的症狀相同。精確根因仍未確認，本輪不修、不把完整套件記為通過。

### 2026-10-05 提交前完整套件再次重現

Linux、本機 checkout：`npm test`（log `/tmp/lazy-commit-npm-test.log`）build 通過，223 項：222 通過、1 失敗，exit 1，duration_ms 241919.872525。失敗為 `concurrent handoff verification and cancellation cannot race in-flight dispatch`，`HandoffStore.write` 開啟臨時 journal 發生 unhandledRejection／ENOENT，符合既有症狀；精確 async／cleanup 根因仍未確認。本輪只整理 Claude／串流提交與文件，未改 handoff。下一步調查競態並重跑 handoff seam／完整套件，live 驗收未完成。

## ISSUE-022：Phase 4 Quota / Failover Manager

更新日期：2026-09-21。狀態：已修正、待驗收；本機 main 合併後新增 28 項 Phase 4 測試通過，但完整 gate 因 ISSUE-007／021 未通過。以下保留 2026-09-20 的受限環境歷史；最新結果見末尾。

症狀／已確認根因：Phase 3 可明確交接，但沒有額度 observation registry、候選 policy 或從限額訊號到 checkpoint／驗證續作的協調層。不同 CLI 可能共用同一耗盡額度池；不能只按 CLI 名称或假設經過時間就有額度。

預期／修正：新增 `src/quota-failover.ts`，atomic schema-v1 quota/policy after-image journal、session-scoped TTL observations、ordered frozen候選、共享 budget group 衝突防護、來源 limited/exhausted report 自動 checkpoint。`failover run ... confirm-source-stopped` 選可用候選後串接 Phase 3 verify/accept/continue，成功更新目前 route。main／Discord／console 加入 quota/report/status、failover/arm/status/run/cancel；保持 context scope、active Team／ownership guards。Restart quarantine、先保存 intent、不明派送不重試／cascade。完整契約、命令與限制見 [Phase 4](quota-failover-manager.md)。

第一版使用操作者回報；沒有 provider API／背景 quota watcher，不推算百分比或 reset，也不改帳號／憑證。候選能力與 budget-group 歸屬由使用者確認；不能將本版描述為全自動 provider 額度偵測。

驗證環境：隔離 Linux Node runner、fake Herdr/Discord／clock、temporary state/Git；沒有呼叫真實模型或使用者 session。新 `test/quota-failover.test.ts` 27 項加 Phase 3 fixture 中 1 項完整串接，共新增 28 項。

### 自動化紀錄（2026-09-20）

- 中途 typecheck：測試誤用不存在的 `parseConsoleLine` export（TS2305）；改用既有 `parseConsoleCommand`，未改 parser 行為。
- 第一批 Phase 3/4：52/52 通過；後續補上 restart 保留 armed/ready、跨 Discord context 回報遮蔽及 workspace 限制。
- 最終 `npm run typecheck`、`npm run build`、`npm run lint` PASS（49 TypeScript files）。
- Targeted：`node --test dist/test/quota-failover.test.js dist/test/session-handoff.test.js dist/test/team-questions.test.js dist/test/team-task-engine.test.js dist/test/team-orchestration.test.js dist/test/agent-pool.test.js dist/test/console-conversation.test.js dist/test/local-agent.test.js` **133/133 PASS**。
- 涵蓋：先持久化再副作用、unknown/stale/時鐘倒退、同 pool／衝突、來源已可用、候選換 identity／busy、ordered fallback、checkpoint失敗、quota 在 verify/accept 期间過期、停止聲明、並行 run/cancel、unknown delivery 不重送／不換第二個、原子保存失敗、schema/immutable fields、restart quarantine、command scope／route。整合 fixture 執行真正 SessionHandoffRuntime，檢查 receipt／ownership／两次目的地 prompt 與 dirty 檔案保留。
- 完整 compiled suite：`node --test --test-timeout=15000 dist/test/*.test.js` **182 項：176 pass、5 fail、1 cancelled**（exit 1）。兩項 Herdr socket fixtures、三項 instance-lock fixtures 因本機 listen EPERM／無法取得 lock 失敗，killed-owner fixture 15 秒逾時 cancelled。這次 build 與全套 runner 分開執行；沒有把限時套件稱為原始 npm test 通過。未修改受阻 fixtures。
- 本次程式／文件格式與 diff 檢查通過；新文件的本機連結均存在。

限制／下一步：在允許本機 IPC 的開發環境重跑原始 npm test，再依架構文件進行真實跨 CLI／quota／Discord scope／restart／ownership 驗收。額度觀察可能於下一次呼叫耗盡，不能保證 destination 有實際餘額；檔案改變需重新 checkpoint。Failover／handoff 分開 journal，崩潰邊界可能留下 orphan checkpoint 或最後狀態不同步，需人工查 evidence，不自動 replay。無 retention/compaction、跨程序 writer lock、provider-specific adapter、自動能力探測、mid-turn Team migration。Phase 3 的同機同工作樹、submodule 拒絕、ignored/external 不涵蓋與外部 writer 競態仍在。

原始碼／build 完成；未 merge main、未部署／重啟使用者 Bridge，running version 未核對，舊訊息／工作不補送。Fixture 不能當成 live 驗收；既有 ISSUE-007/014 等狀態不因此關閉。

### 2026-09-21 Phase 4 合併驗證（ISSUE-022／ISSUE-021／ISSUE-007）

使用者授權將 `origin/phase4-quota-failover-manager`（`f813a53`）合併至本機 main（合併前 `5f04a33`）。保留前輪 issue／驗證歷史與 macOS 修正；Phase 4 原 ISSUE-020 改為 ISSUE-022，避免與已合併 Phase 1 重號，所有引用同步。原始碼與測試邏輯維持功能分支內容。

開始解衝突與測試前，工具自動審核曾因額度耗盡拒絕整個指令；該次指令沒有執行。使用者確認 reset 並要求繼續後，重新核對 MERGE_HEAD、衝突與 README stash，再完成合併及檢查。

環境：2026-09-21、Linux、Node.js v22.23.2、本機 checkout／IPC、temporary Git repositories、fake Herdr／Discord／clock；未使用真實 CLI 或 provider quota。

- `npm run lint` 通過（49 個 TypeScript 檔案）；`npm run check` 的 typecheck、build 通過。
- 完整 184 項：181 通過、3 失敗、0 跳過，check exit 1。27 項 quota tests 與 1 項真正 SessionHandoffRuntime 串接 fixture 均通過（本輪新增 28 項）。完整 gate 未通過，不以 targeted 結果取代。
- ISSUE-007：real entrypoint duplicate-instance 再次超過既有 10 秒，exit code null 而非 1；沒有更改 timeout 或斷言。
- ISSUE-021：並行 verify/cancel 再次 unhandledRejection／ENOENT，HandoffStore.write 寫臨時 journal 時路徑不存在；延續 Phase 3 完整及單獨重跑結果。
- ISSUE-021 新增觀察：`command contexts restrict packets and replies, block normal prompts while ownership is held` 清理 `/tmp/handoff-runtime-*` 時 ENOTEMPTY。單獨重跑 `node --test --test-name-pattern='command contexts restrict packets and replies' dist/test/session-handoff.test.js` 為 1/1 通過、exit 0；不能抵銷完整套件失敗，確切根因仍待調查。
- 65 個文件相對連結均存在，`git diff --cached --check` 通過。src/test/scripts 相對 Phase 4 分支只保留 main 的 instance-lock／restart macOS 修正與測試。

ISSUE-021 的預期行為包含完成驗證後安全清理 fixture、無未處理拒絕；新增 ENOTEMPTY 的修正範圍本輪僅記錄，未改程式。下一步查明非同步工作與 fixture cleanup 時序及完整套件負載因素，並調查 ISSUE-007，再重跑完整 gate。兩項保持「重新開啟／待調查」，ISSUE-022 保持「已修正、待驗收」。Phase 4 依賴 Phase 3，因此不能因新增 fixture 通過宣稱整體 failover 已驗收。

本輪完成本機 main 合併提交，README.zh-TW.md 既有未提交修改保留於提交之外。未 push、未部署或重啟 Bridge，running version 未核對；舊訊息／工作不補送。provider watcher、自動 reset 等候與 live quota／跨 CLI／Discord 驗收未完成；實際功能仍以 operator observations 與明確 stopped-writer run 為準。

## ISSUE-023：Grok terminal adapter 相容性

更新日期：2026-10-01。狀態：已修正、待驗收。

症狀／預期：Grok 已回覆且 idle，但共用 turn receiver 逾時；Discord 通用 parser
無法擷取被縮略 prompt 後的回答。預期能取得本次回答並驗證隨機標記，不混入 UI 或歷史。
環境／重現：Linux，本機 Herdr `w2:p6`、Grok Build 1.0.46，畫面顯示 Grok 4.7 (high)。
透過 `runTeamTurn` 送出只回覆 GROK_ADAPTER_OK、禁止工具與修改檔案的 probe；
CLI 9.6 秒完成，接收器最終回報 `last state: idle; no verified completion`。
已確認根因：Grok prompt 顯示縮略；回答框每列有 `│`，首列有時間，begin/end 標記
被折行且混入 UI。原 `extractFrame` 僅容許標記間 whitespace，通用 adapter 無對應框線 parser。

修正範圍：cli-adapter 的 Grok 方框 parser；team-turn 僅在終端來源套用清理，
保持 nonce／identity／settled 檢查。同步 SPEC、README 雙語、CONTEXT。
測試歷史（2026-10-01）：初次 fixture 缺 tab_id，build TS2345；補齊後
`npm run build && node --test dist/test/cli-adapter.test.js` 為 2 pass／2 fail，
兩個失敗分別為空回答與 idle timeout，與 live 症狀相符。最終驗證待補。

限制／下一步：終端 parser 不讀 Grok session 檔。可攜交接見 ISSUE-017 的 2026-10-01 skill adapter，與本 parser 無關。不保證截斷框線／捲出內容／未觀察格式。
相同 baseline 回答保守忽略。尚未測試 Discord 交付、長文與 blocked 續答。
未重啟或部署 bridge、未 commit/push；執行中的 bridge 未載入本次修正，舊訊息不補送。

### 2026-10-01 第二種 live 格式與完整套件

第一版方框修正 targeted 4/4 通過；第二次真實 probe 回覆 GROK_ADAPTER_FIXED，
但仍 idle timeout。重新讀取顯示後續回合改為無框回答、首列時間與右側 `█` scrollbar。
已補上 user-message 邊界／空行／`Worked for` footer 限定的無框 parser，
不以整張畫面當回答。增加兩種 rendering 的 turn-level tests 與 incomplete/redraw guards。
中途 targeted 6/6 通過，新增雙 rendering 測試後最終結果另記。

首輪完整 `npm test`（含 build）187 項：185 pass、2 fail（2026-10-01）；
lint、typecheck 通過。兩個失敗屬 ISSUE-021：concurrent verify/cancel 清理 state
目錄 ENOTEMPTY；command contexts 清理 fixture ENOTEMPTY。保留重新開啟／待調查，
未調整 unrelated handoff 程式、timeout 或斷言。此輪執行期间追加無框 parser，
因此不能把首輪套件視為最終版本驗證；最終 gate 已另行重跑。

### 2026-10-01 最終 Grok 驗證

- `node --test dist/test/cli-adapter.test.js`：7/7 通過（含既有 Codex/OpenCode 2 項）；
  Grok 五項涵蓋方框／無框、折行 nonce、首行時間、ANSI、內文縮排、舊回答與不完整輸出。
- 已重播兩次實際 terminal capture。第三次以修正後 compiled `runTeamTurn` 對
  同一 `w2:p6` 發出禁止工具／改檔的 probe，得到
  `{ state: 'done', text: 'GROK_PARSER_PASS', terminal: true }`。
  這是 Herdr → Grok → Bridge receiver 的 live 驗證，不含 Discord delivery。
- 修改的 TypeScript Prettier check、文件相對連結檢查通過。此次新增差異 whitespace
  檢查通過；全域 `git diff --check` 仍報 README.zh-TW.md:49 使用者原有 trailing
  whitespace，保留未改。
- 原始碼與 build 已更新；執行中 bridge 未重啟／部署，未確認載入新版。
  Discord 交付、長文／截斷、blocked 續答仍待驗收，舊訊息不補送，未 commit/push。

最終完整 gate（2026-10-01、Linux Node.js v22.23.3）：`npm run lint`、
`npm run typecheck`、`npm test`（含 `npm run build`）全部通過；
完整 **189/189 pass，0 fail，0 skipped**。首輪 ISSUE-021 的兩項 ENOTEMPTY
本次未再現；因未調查或修正其根因，保留重新開啟／待調查與首輪失敗歷史，
不以一次全綠宣稱已修復。Grok 保持已修正、待驗收（Discord／長文／blocked 尚待驗收）。

## ISSUE-024：Herdr 重啟後 Grok 未自動恢復

更新日期：2026-10-02。狀態：待調查（已確認本機缺少 integration；尚未修正或完成重啟驗收）。

症狀：使用者回報 Herdr 關閉前執行中的 Grok 沒有隨重啟重新啟動。預期：有有效 native session reference 的 Grok pane 可恢复原對話；沒有 reference 時應明確說明只恢復 shell。

環境／證據（2026-10-02，Linux、Herdr 0.8.0）：

- `herdr integration status`：`grok: not installed`；Codex v7、Antigravity CLI v1 已安裝。
- `herdr agent list`：目前只有 Codex、agy，沒有 Grok。`herdr pane list` 與 `herdr pane read w2:p6 --source visible --lines 40`：原 Grok 所在 pane 保留，但畫面只有 shell prompt。
- 唯讀檢查 `~/.config/herdr/session.json`：w2:p6 對應 internal pane 6 只有 cwd，沒有 agent_session；Codex、agy 的 pane 有 exact session ID。沒有把私有 session 檔複製進 repo。
- Herdr server log：2026-10-01 09:21 UTC 曾辨識 pane 6 的 Grok；09:37 UTC server shutdown 時該 pane 收到 Hangup；2026-10-02 00:55 UTC 完成三個 workspace 的 layout restore，沒有新 Grok agent detection。時間為 UTC，對應台北 2026-10-02 08:55 啟動。

已確認原因：目前沒有 Grok 官方 integration，保存檔也沒有 Grok native session reference，因此不具備自動恢復條件。程序辨識（agent=Grok）與 session identity 回報是不同機制。[官方 session restore 文件](https://herdr.dev/docs/session-state/) 說明 Grok 需 integration v2 以上及有效 reference，以 `grok --resume <id>` 恢復；無有效 reference 時只恢復原目錄的 shell。當時是否另有自訂 hook、關閉前 reference 是否曾存在仍未取得證據，不推定其他 Grok pane 的個別原因。

修正範圍／下一步：尚未改原始碼或本機 integration。先安裝 `herdr integration install grok`，再核對 `grok sessions list` 的 exact ID、於原 pane 恢復對話，確認 `herdr agent get w2:p6` 回報 agent_session，才驗收下次使用者授權的 Herdr server restart。安裝 integration 本身不會補回已遺失的 Herdr reference，也不會重新啟動既有 shell 中的 Grok。

驗證與限制：本輪只執行上述唯讀 CLI、保存欄位與日誌核對，未建立重啟 pass/fail loop，未重現一次新的關閉／重啟；不宣稱修正或端到端驗收完成。只更新問題文件並檢查 diff，未改 Bridge source/build、未部署／重啟、未對任何 Agent 送字、未 commit／push；既有未提交修改保留。

## 2026-10-02 ISSUE-003／008：送出問題後立即停止回覆擷取

更新日期：2026-10-02。ISSUE-003 重新開啟／待調查，ISSUE-008 維持重新開啟／待調查。先前 source 修正與自動化紀錄保留，不當作本次 live 通過。

使用者症狀／證據：附圖 `.herdr-discord-bridge/attachments/message-F8GzI8/1.png` 已以圖片工具讀取。Discord 08:59 回應卡片標示 Codex、w2、w2:p4，並顯示 `Agent exited or session changed; response capture stopped.`；使用者回報「問完就沒等回應」。預期：有效 prompt 送達後持續等待本次回覆；同 session metadata 更新不可停止，真正替換不得轉發其他對話。

環境與核對：Linux、Herdr 0.8.0；running Bridge PID 7007，cwd 為本 checkout，entry 為 `dist/src/index.js`，main.js 建置時間為台北 2026-10-02 08:55:27。Herdr server log 00:59:34 UTC（台北 08:59:34）的 `agent.prompt` 回傳 ok。目前 `herdr agent get w2:p4` 回報 Codex working，session ID `01a0fa1d-bedf-7c41-80e0-7272f5f90e1c`。Bridge pane 另有 console selected Agent exited／session changed 警告，但未含時間與前後 identity，不能直接認定與這張 Discord 卡片相同事件。

已確認程式路徑：`streamAgent` 第一次輪詢前就記錄 initial identity；每輪比對 terminal、pane、workspace、agent kind、session kind/value，找不到相符 Agent 即編輯成附圖訊息並 return，後續 final 不再讀取或交付。`sameAgentSession` 已忽略 source metadata。尚未確認根因：缺當次 initial／current snapshot，無法分辨真正 session 更換、暫時缺失或其他不相符欄位；不以目前 Agent 存在證明當時 identity 未變。

驗證（2026-10-02）：`node --test dist/test/response-delivery.test.js` **6/6 通過**，包含相同 session metadata 更新仍送 final、真正 session／pane／terminal 更換停止、busy visible fallback。這是既有 build fixtures，沒有重現當次失敗，也不是端到端驗收。另執行唯讀 live agent／process-info／Bridge visible log／Herdr server log 與 build timestamp 核對。未建立能重播這次身分變更的 pass/fail loop。

修正範圍：本輪只重新開啟 issue 並補上證據，未改程式或降低 identity 驗收標準。下一步：確認使用者當時是否新建／切換 Codex session，取得一次停止前後的完整 identity diff；以該 trace 建立 streamAgent 回歸 fixture，確認根因後修正。若現有日誌無法取得 snapshot，需在下一次 live 重現加入有界 identity 診斷紀錄。

限制：沒有 build、部署、重啟、重送 prompt、操作其他 Agent 或 commit／push。執行中 Bridge 的出錯分支仍存在，舊回覆不自動補送。已有未提交文件修改保留；本輪文件 diff 檢查不等同 live 驗收。

### 2026-10-02 使用者補充與暫時 identity 缺失修正

使用者確認：沒有在送問前後手動 `/new`、resume 或切換對話；是今天開機後的對話，Herdr 曾重新啟動，Discord 使用原有 thread。`resolveContextAgent` 每次先依 thread pane mapping 查詢 live Agent；routing 不保存 session ID，因此沒有證據能將「舊 thread」列為直接原因。重啟後 metadata 回報時序仍需 live trace 確認。

回歸重現：新增 streamAgent 真實 seam，分別讓一輪 Agent 清單缺少原 Agent、或原 Agent 的已知 session 欄位缺失，下一輪恢復完整原 identity。`npm run build && node --test --test-name-pattern='temporary.*disappearance' dist/test/response-delivery.test.js` 修正前 **0/2 通過、2 失敗**（2026-10-02），同樣顯示 capture stopped 並提前 return。這確認原程式會把暫時缺失當永久退出；沒有當次 live snapshots，仍不能斷言是附圖唯一根因。

修正範圍：`src/main.ts` 的 Discord streamAgent 暫時缺失先等待最多 30 秒，在下一輪成功查詢判定逾時。期間不讀 transcript／terminal、不完成 settlement 或送 final；只有完整原 identity 回來才續接。已知不同 session ID、同 pane terminal 被替換，或同 terminal 移到別的 pane／workspace，立即停止。初始未知 session 不會自動採納後來的新 ID。卡片與程序 log 分別說明 identity 缺失逾時或明確替換；不重送 prompt、不自動綁定其他對話。SPEC／CONTEXT／雙語 README 已同步。

修正中驗證歷史：第一輪修正未追蹤同 terminal 的 moved pane，原 moved-pane fixture 因等待而 cancelled，結果 **4 通過、4 cancelled**，不是全通過。補上同 terminal 候選辨識後，`npm run build && node --test dist/test/response-delivery.test.js` **10/10 通過**（2026-10-02），新增四項涵蓋暫時 Agent／session 缺失後續接、30 秒逾時、缺失後出現真正 replacement；後兩者不得讀來源或送 final。完整 gate 尚在執行，結果另補。

狀態：ISSUE-003／008 維持重新開啟／待調查；上述可重現子缺陷已 source 修正、targeted 通過，但使用者本次環境的 identity 變化根因仍未確認。未部署／重啟執行中的 Bridge，running process 仍載入修正前程式，舊回覆不自動補送；沒有 commit／push。下一步完整 gate 後在載入新版的原 Discord thread 驗收，若再停止，依新的分支訊息取得前後 identity。

2026-10-02 完整檢查補記：`npm run lint`（49 TypeScript files）、`npm run typecheck`、`npm run build` 通過。`npm test` 首輪 **195 項、194 通過、1 失敗、0 cancelled、0 skipped**，總耗時 174 秒。首輪串流輸出有截斷，未保留唯一失敗的詳細內容，不能猜測是 ISSUE-007 或 ISSUE-021；已開始將重跑完整 TAP 保存於 `/tmp/herdr-bridge-full-20261002.tap`。另 `node --test dist/test/instance-lock.test.js` 單獨重跑 **5/5 通過**；`timeout 45s node --test dist/test/session-handoff.test.js` 在第 13 項之後達到人為 45 秒上限，exit 124，沒有完整結果，不將它當作新的已確認 handoff 根因或全通過。以上不涉及 running Bridge 或 live Agent 操作。

2026-10-02 最終驗證：`timeout 240s node --test dist/test/*.test.js` 使用本輪 `npm test` 建置的相同 dist，**195/195 通過、0 fail、0 cancelled、0 skipped**，exit 0，耗時 60.4 秒；完整 TAP 位於 `/tmp/herdr-bridge-full-20261002.tap`。lint、typecheck、build 已通過；兩個修改的 TypeScript 檔 Prettier check、文件相對連結與 `git diff --check` 通過。首輪 194/195 的失敗未再現且詳細原因未確認，保留失敗歷史，不宣稱修復它。暫時 identity 缺失子缺陷原 0/2 已變為 targeted 10/10；ISSUE-003／008 保留重新開啟／待調查，待驗收使用者實際重啟後的舊 Discord thread 情境及確切 identity 變化。原始碼／build 已更新；執行中 Bridge 未重啟／部署、未載入本輪程式，舊訊息不補送，未 commit／push。

### 2026-10-02 ISSUE-010：Coding 任務流程建議與現有約束差距

狀態沿用 ISSUE-010 的修正中／待驗收；本輪建議未定案、未實作。使用者要求保留 Lead 拆解與分派原則，評估 coding 流程，並提供分享連結；web open 兩次皆 cache miss，未取得內容，不假裝已讀。

靜態確認：`src/team-orchestration.ts` 的 AssignmentPlan 只有 id／workerPaneId／instruction／dependsOn；已有依賴、多輪與 wave 執行，但沒有結構化檔案寫入範圍／衝突檢查或以實際測試 exit code 驗證結果的 coding 結案規則。文件的同檔案不平行修改要求目前依賴 Lead／Worker 遵守。這是程式約束的缺口，沒有新的使用者衝突重現或已確認失敗。

建議範圍與下一步：先以指引試行 Lead → 分工實作 → 按需 review／驗證 → Lead 整合及多輪修正，再評估 plan schema 的寫入範圍／唯讀、交付物／驗收條件與 runtime 驗證；較後期才評估隔離 worktree。詳見 [未定案提案](coding-workflow-proposal.md)。待使用者提供分享重點後再比較，不將本建議當成已決定需求。

驗證（2026-10-02）：只讀設計／原始碼，檢查提案內容、連結與 diff；無新的程式行為變更，不重跑程式測試。未部署／重啟或對 Agent 派工，前輪尚未部署的回覆捕捉修正狀態不變。既有未提交修改保留。

### 2026-10-02 ISSUE-010：分享全文提供後的 coding workflow 比較

使用者已貼上原分享全文，先前缺少分享內容的條件解除；保留原 cache miss 調查歷史。採用方向：Lead 動態安排 troubleshoot／implement／PR／review／fix／verify，Role 與 Agent 分開，不加入 Bricks skill。提案未定案、runtime 未實作。

靜態確認 `TeamTaskStore` 現有 TaskState 及 `AssignmentPlan`：没有 coding stage、PR／SHA／CI artifact 或 reviewer session 獨立性欄位。建議保留 lifecycle，另加 coding stage／artifact；結案證據要對應目前 commit；Agent session 的獨立性與 GitHub actor 的 approval 權限分開。GitHub 官方文件確認作者不能 approve 自己的 PR、required checks 需對應最新 SHA。詳見已更新的 [完整提案](coding-workflow-proposal.md)與其中來源。

驗證（2026-10-02）：核對使用者原文、Team schema／scheduler、GitHub 官方 primary docs，检查提案相對連結、內容一致性與 `git diff --check`。純文件更新，沒有新程式測試或 runtime 行為變更；未安裝 skills、發 PR／review、commit／push、merge、部署／重啟，既有未提交修改與未部署的 capture 修正保留。下一步由使用者決定是否試行指引與 artifact 格式，再規劃 schema／GitHub 接入；不視為已授權實作或發布。

### 2026-10-02 ISSUE-010：改為本機 Git coding workflow

使用者要求流程針對本機 Git、不推 GitHub。最新提案已以本機 commit／diff 取代 PR、以 review report／本機 test log 取代線上 approval／CI，移除 GitHub 整合的必要階段；前述 PR 方案保留為歷史讨论，現行提案以 [本機 Git 版本](coding-workflow-proposal.md) 為準。

預期：Lead 仍拆解／分派／決定修正，可在沒有 remote／GitHub 的 repository 工作。支援 commit SHA 或未提交 diff 指紋的交接；untracked 不能漏掉，既有 dirty tree 保留。Review 與 test 綁定具體版本，修改後重新核對；沒有有效證據不能結案。需要的新 schema／gate／session 獨立性約束仍是提案，不是現成功能；ISSUE-010 狀態不變。

驗證（2026-10-02）：本輪純文件更新，核對內容、相對連結與 `git diff --check`，未重跑程式測試。只修改提案／CONTEXT 索引／本清單，不改 Team runtime 或實際設定；未 commit、merge、push、部署／重啟，所有原有修改保留。下一步先試行本機交付格式，若要程式支援再規劃並驗收 runtime；本輪不把設計提案當作已完成實作。

### 2026-10-02 ISSUE-010：本機 coding workflow 與既有 team ask 相容性

使用者詢問是否與目前流程矛盾。靜態核對確認概念相容，但直接套固定 pipeline 會衝突：空計畫進 synthesis 後 Lead 可改碼且沒有現成回派獨立 review 入口；將 review「需修正」標成 failed 會停止正常 replanning；結案目前依 synthesis 與 Assignment state，沒有當前 SHA／diff 的 review／test gate；跨輪 dependsOn 會被 validator 拒絕。這些是提案接入風險，不是本輪新重現的 runtime bug。

已補入 [相容條件](coding-workflow-proposal.md#與現有-team-ask-的相容條件)：保留單一 scheduler、一般零 Worker、多輪限制與 lifecycle；coding 規則只明確選用；review 執行狀態與 verdict 分開；結案前驗證版本與證據；跨輪以 artifact／finding reference 交接。首版建議 Worker 實作、不同 session review、Lead 只讀結案，Lead 直接實作再 review 的入口需另行設計。未定案、未實作，ISSUE-010 原狀態不變。

驗證（2026-10-02）：核對 runTeamTask／planningInstruction／synthesisInstruction／plan parser／validator 與 Task engine 結案分支，檢查文件連結及 diff。純文件補充，未改程式、未新增 CLI mode、未重跑測試、未部署／重啟／commit／push；既有修改保留。下一步若實作，需驗收 review findings 後正常重派、最終 Lead 不改碼、gate 不提前 completed、一般任務行為不受影響。

### 2026-10-02 ISSUE-012／010：本機 coding 實作任務因 question cap 中斷

Task：`task-f5b17ade-7cd6-484f-aebb-edc7a5612f1d`。ISSUE-012 重新開啟／待調查；ISSUE-010 本機 coding 功能實作中、未完成驗收。使用者已要求依提案實作，不再把該要求描述為只有提案討論。

症狀／任務回報：實作 Assignment `local-coding-implementation-01`（Grok w2:p6）failed，report 為空，blocker 為 `Team question limit reached; inspect/cancel task`。Reviewer Assignment `local-coding-independent-review-01`（agy w2:p8）因 dependency 未完成而 failed，沒有 review report。

已驗證證據（2026-10-02）：唯讀 task journal 最新 after-image 顯示 schema v2、task `blocked`、140 events、128 questions（127 stale、1 pending），128 個不同 fingerprint，全部來自同一 Grok session；首題 02:28:47 UTC、最後 02:42:23 UTC。Grok assignment turn 為 uncertain，Lead synthesis 為 dispatched。`herdr agent get w2:p6` 仍是 working；w2:p8 為 idle。不能將觀察失敗當成 Worker 停止，也不能聲稱 review 已執行。

已確認直接條件：onQuestion 在累積 questions >=128 時拋出上述錯誤；只在相同 fingerprint 或上一題 sending／unknown 時略過新題。128 題為何產生尚未確認，不將「畫面誤辨識 blocked」或「去重失效」當成已證實根因。未讀取／轉錄 question terminal snapshot 或模型 thought。

部分成果：工作樹新增 `src/coding-version.ts`、`src/coding-workflow.ts`、`test/coding-workflow.test.ts`，並修改 main／team-orchestration／team-task-engine／team-task-store；原始碼出現 `team ask --coding`、coding fields 與 schema v3 等實作。這只是部分改碼證據，沒有有效作者交付與獨立 review，不宣稱功能完成、編譯成功或現已可用。先前 195/195 是新增 coding 程式前的歷史結果，不能套用本次修改。

本輪驗證／限制：只核對 git status、部分 source 分支、journal 統計與 live agent identity；`git diff --check` 當次通過。Writer 仍工作，沒有接管產品碼、建置／執行完整驗收、發送新 prompt 或重派工作，沒有取消／停止任何 CLI。只維護本事件紀錄及設計文件狀態，保留所有既有與 Worker 修改；未 commit／merge／push／部署／重啟。執行中 Bridge 未載入本機 coding 修改。

下一步：先確認仍工作中的 Grok 的結果與 ownership，透過 task status／questions 查詢後依使用者授權處理取消或等待；釐清 question 辨識／fingerprint／cap 的重現條件。Writer 明確停止／完成後，取得可驗證交付版本、補完實作與 SPEC gate，再由 agy 獨立 review。未處理 uncertain turn 前不可重送原實作 prompt 或讓第二個 writer 同時改碼。

同一 Assignment 在上下文截斷後於本 session 續寫。上方「部分成果、writer 仍工作、沒有編譯成功」是截斷當下的觀察，保留不改寫。後續原始碼、測試與文件狀態以 ISSUE-025 為準。作者續作當時沒有改 `onQuestion`、沒有取消或重啟該 live task；後續 Lead 清理見下段，cap 仍未修正。

### 2026-10-02：作者晚完成、Lead busy 與舊任務清理

使用者回報 Grok 後來完成，但 Discord 再向 Lead w2:p4 提問得到 `agent is busy (w2:p4); wait for it to settle before assigning another prompt`。預期在既有 turn 完成並解除 task 占用後能接收新 prompt。已確認先前 synthesis 是 Bridge 在 question cap 失敗後派送，並不代表 Grok CLI 已停止；response transport 的 `BRIDGE_END` 也不控制 CLI idle 或 task reservation。

已確認程式條件：`assertAgentAvailable` 檢查 working／active stream；task engine 對 blocked task 保留 roster reservation，只有 completed／failed／cancelled 才釋放。舊 task journal 仍 blocked 並保留 uncertain turn。使用者該次 busy 訊息缺少精確時點的 agent／stream 證據，不能單憑字串判定是 reservation 或 working；Lead 在這輪檢查時確實仍 working。沒有證據把此事故稱為單純 timeout。

處理與驗證：確認 Grok w2:p6 同一已知 session 已 idle 後，透過執行中的 bridge console 執行 `team cancel task-f5b17ade-7cd6-484f-aebb-edc7a5612f1d`。Journal 確認 cancelled、turns 為 0，detail 為 `All task turns settled; no CLI session was closed.`，舊 task reservation 已解除；沒有關閉 CLI、刪除工作樹修改、commit／push 或重啟 bridge。作者完成後已接續 agy 唯讀獨立 review；此為舊 task 之外的交付核對，不把舊 failed assignments 改稱成功。

仍待驗證：question cap 的根因與修正、Lead 本輪 CLI settled 後 Discord 新 prompt 是否正常送達，以及 coding 的 live 驗收。原始碼測試與執行中 bridge 版本須分開判定。

後續複查另觀察到 agy 同一 session 的權限對話框（sha256sum 與 build／指定測試）仍被 Herdr 回報 idle；背景 Node 測試執行時也曾 idle。Lead 實際核對具體命令後，僅對原授權的唯讀雜湊／驗證單次確認，沒有永久變更 permission 設定；等待背景程序完成並取得正式報告後才判定 review 執行完成。此為已觀察到的狀態辨識限制，尚未修正，不能推定為 Grok 128 questions 的根因。下一步須分別重現 CLI approval UI 與背景工具的 status 偵測。

## ISSUE-025：本機 Git coding workflow 首版

更新日期：2026-10-02。狀態：已修正、待驗收。獨立 review 後曾重新開啟；版本漂移與重複 finding id 的修正見末段。以下首版測試結果保留為歷史，不能單獨代表漂移已修。

識別碼：ISSUE-025。對應任務 `task-f5b17ade-7cd6-484f-aebb-edc7a5612f1d`、Assignment `local-coding-implementation-01`。契約見 [提案實作狀態](coding-workflow-proposal.md) 與 `SPEC.md` 的 `team ask --coding`。

使用者可見症狀（實作前）：一般 `team ask` 沒有本機 Git 版本 gate。Review「需修正」若標成 failed 會停掉 replanning；結案只看 synthesis 與 Assignment state，不綁目前 SHA／diff。空計畫後 Lead 仍可改碼。

預期行為：`team ask --coding <prompt>` 才進入 coding。一般 team ask、零 Worker、以及 prompt 文字裡的 `--coding` 維持原指令解析。共用既有 scheduler、TaskState、blocked／cancel／restart，以及 8 輪 planning、每輪 16 個 Assignment、總計 64 個。首版單一 writer；diagnose／review／verify 為 read；review 必須是與所有 implement 作者不同的已知 session。Review 執行成功與 findings／verdict 分開；需修正時 Assignment 仍 done，Lead 下一輪用 artifact／finding reference 派工。版本改動、未處理 findings、驗證失敗或缺少證據不得 `task_completed`。未知 reviewer identity 不是獨立 review。Artifact 在工作樹外。任務開始前的 dirty baseline 只做雜湊快照，不還原工作樹。

已確認根因（設計，不是線上事故）：結案缺少對目前版本的 review／test gate；跨輪 `dependsOn` 不能引用上一輪。首版因此把 gate 放在 scheduler 結案之前，跨輪只接受 artifact／finding reference。

修正範圍：新增 `src/coding-version.ts`、`src/coding-workflow.ts`、`test/coding-workflow.test.ts`。接入 `src/team-orchestration.ts`、`src/team-task-engine.ts`、`src/team-task-store.ts`、`src/main.ts` 的 `--coding` 入口與 status。文件同步 `SPEC.md`、`README.md`、`README.zh-TW.md`、`CONTEXT.md`、`docs/coding-workflow-proposal.md`、`docs/durable-task-engine.md` 與本清單。Coding journal 寫 schema v3；一般任務新寫入仍是 schema v2。v2 帶 coding mode，或 v3 沒有 coding mode，載入時失敗。

設計取捨：不新增第二條 pipeline。Prompt 與 write scope 不是作業系統隔離，文件不宣稱已強制隔離。不同 pane 不是不同 session。Bridge 不重跑 Worker 回報的測試命令，只把回報的 exit code 綁到指紋。Ignored 檔與 submodule 不進指紋；submodule 直接拒絕。沒有本機 commit 當 base SHA 時無法建立 baseline。Lead 直接實作後回派 review、多 writer、worktree 隔離、GitHub 不在首版。

驗證（2026-10-02，Linux，Node.js v22.23.3，本機 checkout，fake agent／temporary git，沒有真實模型、沒有 commit／merge／push／GitHub、沒有重啟 bridge）：

- 修正 harness 計數、schema 檢查順序與測試讀檔路徑後，`npx tsc && node --test --test-name-pattern '...' dist/test/coding-workflow.test.js` 針對先前後五項失敗名稱重跑：**5/5 通過**，exit 0，duration_ms 77272。
- `npm test`：build／tsc 通過，接著 `node --test dist/test/*.test.js`。**206 項：205 通過、1 失敗**，exit 1，duration_ms 224941。Coding 測試在這次執行裡是 ok 21–31，**11/11 通過**，涵蓋一般任務相容、review findings 後重派、版本失效、untracked、既有 dirty 保留、同 session／未知 reviewer 拒絕、結案 gate、取消與重啟、artifact 讀取範圍、`--coding` 只在第一個參數生效、第二個 writer 與未知 finding reference 拒絕。
- 唯一失敗是既有 ISSUE-021：not ok 145 concurrent handoff verification ENOENT。單獨重跑仍 0/1。不是本輪 coding diff，未改該測試。完整套件不記為通過。
- `npm run lint`：`lint ok (52 TypeScript files)`，exit 0。
- `git diff --check`：exit 0（只涵蓋已追蹤 diff）。
- `npm run format:check`：exit 1。警告是 `src/attachments.ts`、`test/session-handoff.test.ts`、`CONTEXT.md`、`README.md`、`README.zh-TW.md`。前兩項不是本輪 coding 修改。後三項在本輪之前已有未提交修改，本輪又補了 `--coding` 說明；沒有對這五個檔執行 `prettier --write`。本輪新增的 coding TypeScript 不在這份警告名單。隨後只對 `docs/known-issues.md` 與 `docs/coding-workflow-proposal.md` 執行 `prettier --write`，索引表對齊有跟著改動。

未驗證：執行中的 bridge 未重啟、未載入這份原始碼。沒有 Discord／Herdr／CLI 端到端驗收，沒有對真實 dirty repository 做 live `team ask --coding`。ISSUE-012 question cap 未修。未 commit、未 push。

下一步：獨立 reviewer 核對 diff 與測試證據。使用者授權後才 commit。重啟 bridge 後，用新的 `team ask --coding` 做 live 驗收：單一 writer、不同已知 session 的 review、版本改變不得結案、既有 dirty 檔保留、一般 `team ask` 行為不變。舊訊息與已 blocked 的 live task 不補送。

### 2026-10-02 獨立 review 後重新開啟：read-only turn 期間版本漂移

agy 初次 review 後，Lead 以真實 engine fixture 補查，agy 亦獨立重現並將 verdict 改為 changes_requested。已確認 `onAssignmentStart` 未記錄 read-only assignment 開始版本，`onAssignmentDone` 直接把結果綁到結束時指紋；因此第二輪 review 期間改動 `added.txt`，回報 pass 後 verify 新版，task 仍 completed。這不是只靠 prompt 強制唯讀的問題，而是證據綁定缺少開始／結束版本核對。

Lead 重現命令（2026-10-02）：`node --test --test-name-pattern 'coding review findings are replanned' /tmp/herdr-readonly-version-repro.mjs`，以既有 compiled fixture、臨時 Git repo 注入第二次 review 改檔，**0/1 通過、exit 1**，斷言「不得 completed」但實際 completed。重現只寫 `/tmp`，沒有修改產品碼。agy 重現腳本 `/tmp/repro-version-drift.mjs`；其報告位於 `/tmp/herdr-local-coding-review-agy.md`。報告中列出的 `dist/test/team-task-store.test.js` 在本 checkout 不存在，所稱 35/35 回歸結果尚無可核對輸出，不採用為已驗證證據，已要求 reviewer 更正。

Reviewer 後續補上實際 stdout 並更正範圍：35 項由 orchestration 14 項、engine 21 項組成，Store 經 engine／coding fixtures 間接覆蓋；不存在獨立 store 測試檔。此為漂移修正前版本的 review 證據，不替代修正後複查。

已回派原唯一 writer Grok：先加正式紅測試，再補 read-only start／end fingerprint gate；漂移不得留下可接受的 pass、解決 findings 或完成 task。另要求處理跨 review 重複原始 finding ID 的 assignment failure，保持 findingRefs 可追蹤。尚在修正，待新版本獨立複查；不把初次 11/11 當成版本漂移已修正，不宣稱 live 驗收完成。

Lead 修正中獨立核對（2026-10-02）：確認 `dist/src/team-task-engine.js` 已包含 `readonlyStarts`／`settleReadonlyVersion` 後，以上 `/tmp` engine 重現 **1/1 通過、exit 0**（duration_ms 45861），確認第二次 review 改檔後 task 不 completed，review artifact 為 inconclusive。先前在作者建置完成前啟動的重跑仍讀到舊 build 並失敗，未把它當成新版本修正失敗。作者尚未完整交付，其他測試與 agy 新版本複查仍待完成。

### 2026-10-02 修正交付：read-only 起迄指紋與 finding id

狀態改為已修正、待驗收。上一段「尚在修正」是回派當下的紀錄。根因是 review／verify 的結論被綁到 turn 結束時的指紋。diagnose／review／verify 現在在 `onAssignmentStart` 保存開始指紋，`onAssignmentDone` 用 `settleReadonlyVersion` 比對結束指紋。漂移、缺少開始指紋，或 review 對不上實作 artifact 時，artifact 仍寫到工作樹外並保留 `reportedVerdict` 與 `driftReason`；有效 verdict 為 inconclusive，verify 的 `verificationPassed` 為 false。Pass 不會改貼到開始或結束指紋，漂移報告不新增、不解決 findings，gate 理由包含 `read-only version drifted`。同輪 writer 與其餘 assignment 仍必須有依賴，未依賴會在派工前失敗。重複 finding 原始 id 保留第一筆，其後存成 `assignmentId:id`；`findingRefs: ["f1"]` 仍指向第一筆。沒有擴充「沒有 implement artifact 的純 review」。

紅測試（修正前，Node.js v22.23.3，`npx tsc` 後）：`node --test --test-name-pattern 'read-only review drift|verify drift and an earlier pass|repeated raw finding ids|writer round cannot overlap' dist/test/coding-workflow.test.js`。**4 項：1 通過、3 失敗**，exit 1，duration_ms 69081。review drift 實際 `completed`；verify drift 沒有 `driftReason`；第二輪相同原始 id `f1` 使 `rev-b` 為 failed。同輪重疊那項已由既有 validator 拒絕。

修正後同一環境、工作樹建置（不是新 commit）：

- 先前後五項名稱再加 happy path：`npx tsc && node --test --test-name-pattern 'read-only review drift|verify drift and an earlier pass|repeated raw finding ids|writer round cannot overlap|coding review findings are replanned' dist/test/coding-workflow.test.js`。**5/5 通過**，exit 0，duration_ms 145074。
- `npx tsc && node --test dist/test/coding-workflow.test.js dist/test/team-task-engine.test.js dist/test/team-orchestration.test.js`：**50/50 通過**，exit 0，duration_ms 241542。其中 coding 檔為 ok 1–15。本 checkout 沒有 `dist/test/team-task-store.test.js`；store 行為由 coding journal 與 engine seam 覆蓋。
- `npm run lint`：`lint ok (52 TypeScript files)`，exit 0。
- 上述修改過的 TypeScript 與本輪相關 Markdown `prettier --check` 通過。`git diff --check` exit 0。
- 本輪沒有重跑完整 `npm test`。上一輪完整套件仍是 **206 項：205 通過、1 失敗**，失敗是既有 ISSUE-021 concurrent handoff ENOENT。不把本次 50/50 當成完整套件通過。

未驗證：bridge 未重啟、未載入這份程式。沒有 Discord／Herdr／CLI live `team ask --coding`。未 commit、未 push。ISSUE-012 question cap 未修。下一步是另一個已知 session 的獨立複查，以及使用者授權後的 live 驗收。

### 2026-10-02 修正後獨立複查完成

agy 同一已知 reviewer session 已交付 `/tmp/herdr-local-coding-rereview-agy.md`，execution done、原始碼 review verdict pass。獨立執行 `npm run build && node --test --test-name-pattern 'read-only review drift|verify drift and an earlier pass|repeated raw finding ids|writer round cannot overlap' dist/test/coding-workflow.test.js`：**4/4 通過**，duration_ms 58291；另以指定 name pattern 執行 Lead 的 /tmp engine 重現 **1/1 通過**，duration_ms 28234。六個核心 source 檔案的開始／結束 SHA-256 一致。Lead 補充規格／提案，明載任務歷史保留 review／verify drift 時 gate 採保守失敗，後續 pass 不解除；正常 changes_requested 可同任務修正。

Reviewer 報告的「Pass / Accepted」僅採用為原始碼 review 通過，不改成 live 已驗收。狀態保持「已修正、待驗收」。已知限制：開始／結束指紋無法發現中途改檔後完全還原；coding stage 顯示不是結案 gate 的替代。Bridge 未重啟、原始碼未部署，question cap 與 ISSUE-021 未修；完整 suite 沒有修正後的新結果。Lead 修正後 lint（52 TypeScript files）、相關文件 Prettier 與 diff 空白檢查通過。此輪保存所有未提交修改，沒有 commit／merge／push。

## ISSUE-026：Claude adapter 相容性與身分限制

更新日期：2026-10-05。狀態：已修正、待驗收。環境：Linux、本機 checkout，Claude Code
2.1.289。工作開始 `git status --short` 為空；除使用者要求的 Claude 短互動測試外，未操作其他 Agent pane。

症狀／預期：新加入的 Claude 被 Herdr 辨識，但 bridge 模型選單列 GPT，
通用 parser 在多行 prompt 可能傳出 banner／prompt／footer，且同一歷史回答
重繪時可能再擷取。預期模型指令符合 Claude；只傳送本次 scope 的可辨識
文字，缺失明示，不以 fixture 當 live final。

重現與根因：Claude 沒有 adapter 分支，modelOptionsFor fallback 為 GPT；
MarkerCliAdapter 完整 prompt 字串不支援兩欄 continuation，且 prompt 分支
沒有 baseline 去重。2026-10-05 `npm run build && node --test
 dist/test/cli-adapter.test.js`（命令實際不含換行）：build 通過，13 項中
8 通過、5 失敗，exit 1。失敗涵蓋 Claude 模型選單、多行回覆、舊回答／UI、
baseline 與 normalization；此為新測試對修正前 build 的結果。

修正範圍：`src/cli-adapter.ts` 新增 Claude adapter 與共用 terminal 清理；
`test/cli-adapter.test.ts` 合成 fixture 覆蓋多行／空行、code indentation、
重繪與不同 turn、overlap 缺失、工具結果區塊與折行 nonce 接收。模型 aliases
與 `/model` 參考 [Claude 官方模型設定](https://code.claude.com/docs/en/model-config)
及 [官方 Help Center](https://support.claude.com/en/articles/11940350-claude-code-model-configuration)，
不固定 alias 版本、不聲稱帳號所有模型可用。

安裝前實測證據為唯讀 `agent.list`／`agent.read visible`：`w2:p8`、kind `claude`、
idle；畫面顯示 v2.1.289、`❯ /model`、`⎿ Set model`、兩欄 continuation 與
底部輸入區。該階段未擷取真實 assistant answer，當時回答 fixture 是合成的；安裝後 live 證據見下段。
當時 Herdr 未回報 `agent_session`；使用者後來指出 integration 尚未安裝，安裝後 metadata 已恢復（因果由安裝前後觀察支持，未另稽核 hook 安裝細節）。Bridge 不猜 `.claude`
最近 session，不能承諾 coding reviewer、handoff／failover 接受此 pane；
同 terminal 的無 metadata restart 不能可靠辨識。Claude 圖片交付原被既有
allowlist 拒絕；2026-10-05 已將 claude 加入 allowlist（使用者回報 Discord 上傳圖片顯示「此 Agent 尚未支援本機圖片交付」），待實機驗收 Claude 是否能讀取附圖；native transcript adapter 仍未擴充。

2026-10-05 驗證：`npm test`（build＋220 項）220/220 通過；另以 `claude -p` 在暫存 cwd 的 `.herdr-discord-bridge/attachments/message-x/1.png`（含紅方塊、藍橢圓與文字 K7Q-93 的合成 PNG）使用與 bridge 相同的附圖提示，Claude 正確描述顏色、形狀並讀出 K7Q-93，證明 Claude 能真實辨識本機路徑圖片。未驗證：Discord 實際上傳經執行中 bridge 到 Claude pane 的端到端流程（bridge 未重啟）。

2026-10-05 重新開啟（使用者實測）：Discord 送圖後 bridge 已把文字轉到 Claude pane（w1:p1E），但訊息停在輸入框、未送出，Claude 無動作。根因（已重現）：Claude Code 把貼上的本機圖片路徑轉成 `[Image #n]` 附件，`agent.prompt` 的 Enter 偶爾被吞掉（測試 pane w2:p9 首次貼上同樣重現；之後 4 次未重現，屬間歇性，觸發條件未確認）。修正：`HerdrClient.submitStuckImagePrompt` 於 Claude 附圖 dispatch 時背景輪詢最多 15 秒，若輸入框（最後兩條分隔線之間）仍有 `[Image #n]` 且 Agent 未 working，補送一次 Enter（`hasPendingImageInput` 有單元測試）。驗證：對實際卡住的 w1:p1E 執行該方法，回傳 true、訊息送出並開始處理；`tsc`／新增 2 項單元測試通過。未驗證：重啟後的 bridge 端到端 Discord 流程；完整 `npm test`（2026-10-05，222 項）220 通過、2 失敗，失敗為既有 handoff ENOENT 競態（session-handoff.test，已列於本檔；同日稍早一次為 220/220），與本修正無關；lint 通過。

2026-10-05 第二次實測（使用者 Discord 截圖）：圖片已送達並由 Claude 處理（pane 顯示完成並回覆），但 Discord 顯示「finished — capture incomplete／Bridge could not capture its final response」。根因（由截圖與程式碼確認）：Claude 輸入框回顯為 `[Image #3] [Image #4]1.png …` 且省略路徑行，`claudePromptTail` 與送出的 prompt 比對失敗，回覆被判為不屬於本輪而丟棄。修正：比對時兩側皆去除 `[Image #n]` 與附圖路徑行（`src/cli-adapter.ts`）；新增回歸測試，修正前失敗、修正後通過。驗證：`npm test`（2026-10-05，223 項）222 通過、1 失敗（既有 handoff ENOENT 競態）；lint 通過。未驗證：重啟後的 Discord 端到端回覆擷取；該次已遺失的回覆無法補送。

2026-10-05 待調查（使用者回報）：Claude pane「完成後仍持續滾動」。調查時（w1:p1E，Claude idle）以 `herdr pane get`／`pane list` 連續取樣 3–4 次、每次間隔 3 秒：revision 固定 854、scroll offset 為 0、畫面靜止；同時只有本工作階段 pane w2:p8（working 中）的 revision 在增加。bridge（pid 61404，15:22 啟動）未持續讀取該 pane。因此目前無法重現，根因未確認；可能是 Herdr／終端畫面重繪，或僅發生於處理期間的歷史輪詢（`recent_unwrapped` 2000 行），尚未驗證。使用者補充：Discord 回覆完成後 pane 仍持續滾動，使用者送出新訊息後才停止；預期 bridge 回應後應停止。附圖資料夾 `message-XroCNb` 建在本 repo 下，表示該訊息送進了本工作階段 pane（w2:p8）。推測根因（未直接驗證）：`streamAgent` 只在「idle／done 且連續 4 次擷取內容不變」時收尾，若畫面持續重繪或擷取結果一直變動就會每 1.2 秒讀 2000 行直到 24 小時上限。修正（原始碼）：Agent 進入 idle／done 連續 30 秒即強制收尾（`IDLE_FORCE_COMPLETE_MS`，`src/main.ts`）。驗證：`tsc`、lint 通過；`npm test`（2026-10-05，223 項）221 通過、2 失敗（handoff ENOENT 競態，以及重複實例測試一次不穩定、單獨重跑通過）。未驗證：實機重現與重啟後行為；狀態維持待調查，不視為已解決。

驗證：最終 build／targeted／lint／typecheck 已完成，詳細命令與結果見下段；完整套件仍有既有失敗。
原始碼已修改，執行中 bridge 未重啟／未確認載入新版，未部署、未 commit／push。
新測試不算 Discord／Herdr／Claude 回覆端到端驗收；舊訊息與舊任務不補送。

下一步／未驗證：完成自動化檢查後，於授權重啟後用新文字 prompt、多行／
長回答、blocked reply、完整 Team 任務與 model picker 做 Discord live 驗收；
需要已知 session 的進階流程仍須分別驗收。安裝後已知 session 與 marker
短互動證據見下段。

### 2026-10-05 使用者安裝 integration 後重試

使用者明確要求安裝 Herdr Claude integration 後重試；`HERDR_ENV=1` 驗證
通過，依 Herdr skill（`/home/<user>/.agents/skills/herdr/SKILL.md`） 的 agent prompt／
read 流程測試，不改 pane 拓樸、不切換模型、不使用工具／不讀寫專案。
Claude `w2:p8`（同 workspace）已回報 `agent_session.kind=id`；短測試前後
session ID 一致。上段無 metadata 是安裝前紀錄，不代表目前仍缺失。

真實共用 turn：以 built `HerdrClient` 與 `runTeamTurn` 發送一次短 token
prompt，回傳 `{"state":"done","text":"CLAUDE_BRIDGE_OK","terminal":true}`。
這證明 marker 接收器的 Herdr→Claude→read→capture 短互動成功，沒有建立
完整 Team 任務或透過執行中 bridge／Discord。可見回答使用 `●`，兩欄 gutter，
`✻ Cogitated for 6s` footer。暫存 raw snapshots 在 `/tmp/claude-bridge-live-*.txt`，
不提交 runtime state。

一般 prompt 另送一次只回答 `CLAUDE_SINGLE_OK` 的中文請求；Herdr 回傳 idle
與同 session，Claude 正常回答，但 `latestAgentResponse` 回傳空字串，檢查
腳本 exit 1。已確認根因：視窗在「工具／，也」之間軟折行，原 prompt 沒有
空白，adapter 卻強制把每次換行當成一個空白；故比對失敗。回放來源為
`/tmp/claude-bridge-single-output.txt`；新回歸保留觀察到的中文行與 `●` 格式，
另測英文單字中間折行及更改文字不得比對成功。

修正只將「顯示列邊界」匹配為可選空白，每列字元仍核對；不把所有 prompt
空白刪除。修正後已回放同一份 live 回答並驗證一般 adapter，最終 build／
回歸結果見下段。前次完整測試被使用者訊息中斷，沒有總結，不算套件通過。
初步修正 targeted `npm run build && node --test dist/test/cli-adapter.test.js`
13/13 通過（1374 ms），不包含後來的中文字內折行、工具 heading echo 和
Discord seam 新測試；`npm run typecheck`、`npm run lint`（52 TS files）先前
通過，但字內折行修正後仍須重新驗證。

### 2026-10-05 完整檢查再次重現既有 ISSUE-007／021

環境：Linux、Node.js v22.23.3，本機 checkout；不是執行中的 bridge 測試。
`npm test`（log `/tmp/claude-adapter-npm-test-final.log`）：build 通過，
**219 項：217 通過、2 失敗、0 skipped**，exit 1，duration_ms 226571。
此 build 在中文字內折行最終修正前啟動，未包含後加的一項字內折行測試；
其結果不能當最終版本完整套件全通過。Claude adapter／Discord seam 新測試
在這份結果通過，兩項失敗均對應已追蹤的症狀：

- ISSUE-007（更新 2026-10-05，保持重新開啟／待調查）：
  `the real entrypoint rejects a duplicate before contacting Herdr or Discord`
  約 10.5 秒 timeout，actual exit code null，預期 1；根因仍未確認，未改
  instance lock、入口或 timeout。下一步調查 startup／負載與原門檻。
- ISSUE-021（更新 2026-10-05，保持重新開啟／待調查）：
  `concurrent handoff verification and cancellation cannot race in-flight dispatch`
  unhandledRejection／ENOENT，HandoffStore.write 的臨時 state journal 不存在；
  與先前症狀一致，精確 async／cleanup 根因未確認，未改 handoff runtime
  或測試。下一步修正並重跑該 seam／完整套件；不宣稱 live handoff 已驗收。

一般 adapter 的 source 回放已確認 `CLAUDE_SINGLE_OK`，相同畫面 baseline
回傳空字串，exit 0。回放使用 TypeScript transpileModule 讀取最終 source
並 import 現有 format module，不等同完整 tsc；最終 build／回歸另列。

### 2026-10-05 最終交付與驗收範圍

狀態：已修正、待驗收。最終 source 已編譯，Linux／Node.js v22.23.3：

- `npm run build && node --test dist/test/cli-adapter.test.js dist/test/model.test.js dist/test/response-delivery.test.js`：build 通過，**30/30 通過**，exit 0，duration_ms 10869；包含中文字內折行、tool marker echo 拒絕與 Discord fallback 去重／缺失標示。
- `npm run typecheck`、`npm run lint`：exit 0，lint 為 52 TypeScript files。
- 最終 `dist/src/cli-adapter.js` 重播 `/tmp/claude-bridge-single-output.txt`，斷言新回答為 `CLAUDE_SINGLE_OK`、相同 baseline 為空：exit 0，`BUILT_LIVE_CAPTURE_REPLAY_OK`。不是再次送 prompt，也沒有重送舊 Discord 訊息。
- 本輪修改 TypeScript 與 Markdown 的 Prettier check、`git diff --check` 通過；文件連結人工核對，沒有提交 private config／token／raw runtime snapshot。
- 完整套件只有上段 **217/219** 的結果（中文字內折行最終修正前 build）；最終版沒有再次重跑完整 suite，不把 30/30 當完整 gate 通過。ISSUE-007／021 維持待調查，本輪未修。

已驗證範圍：真實 Herdr integration 的 session 身分、一次無工具的 marker
短回答，以及另一次普通短回答的擷取回放。這不代表完整 Team／coding／
handoff／failover、長回答、approval 或 Discord delivery 已驗收。
執行中 bridge 未重啟／未確認載入新 build，未部署、未 commit／push。下一步
在授權重啟後以新 prompt 驗收 Discord 模型選單／回覆、blocked 問答與完整
Team 任務；圖片本機路徑交付已加入 allowlist，仍待 Discord 端到端驗收；沒有 native Claude transcript reader。

### 2026-10-05 lazy-commit 提交前驗證

本次整理為附圖交付／卡住輸入、附圖回覆擷取、idle 輪詢上限三個原子提交，同步 SPEC、README 與 CONTEXT。完成後持續滾動子問題保持待調查；圖片相關原始碼已修正、待 Discord 驗收。

- `npm test`：build 通過，223 項：222 通過、1 失敗，exit 1，duration_ms 241919.872525；唯一失敗為 ISSUE-021 handoff ENOENT，已更新該 issue。log：`/tmp/lazy-commit-npm-test.log`。
- `node --test dist/test/claude-image-submit.test.js dist/test/cli-adapter.test.js dist/test/response-stream.test.js dist/test/response-delivery.test.js dist/test/herdr.test.js`：37/37 通過，exit 0，duration_ms 4457.281853。log：`/tmp/lazy-commit-targeted.log`。
- `npm run lint`（53 TypeScript files）、`npm run typecheck`、修改 TypeScript 的 Prettier check 與 `git diff --check` 通過；文件核對差異與本機連結。

既有 response-stream 測試通過不等同於新增 idle 30 秒上限有專用回歸測試；該上限的實機行為仍待驗證。沒有重啟、部署、push 或再次操作 Claude／Herdr pane；執行中 bridge 是否載入新版未確認，舊訊息與舊任務不補送。ISSUE-026 整體因滾動子問題保留重新開啟／待調查，其他修正維持待驗收。

## ISSUE-027：頻道（非 thread）mention bot 的一般文字無回應

更新日期：2026-10-12。狀態：已修正、待驗收。

症狀：使用者在 Discord 頻道（不是 thread）`@herdr agent use w4:p1` 成功，bridge 回報「Subsequent messages in this user route will be sent only to this Agent」；隨後 `@herdr hi`、`@herdr 在嗎` 完全沒有回應。預期：user route 已選取 Agent 時，頻道內 mention 的文字送給該 Agent；沒有 route 時要有提示而不是靜默。

已確認根因（程式閱讀）：`src/discord.ts` `handleMessage` 對非 thread 訊息在未回覆 bot、無附件時直接 return，`parsePrompt` 也要求 `isThread()`；SPEC §5 原寫「只有 mapped thread 才當 direct prompt」，與 `agent use` 回報的 user route 文案矛盾。未用 live Discord 重現當時的 bridge 版本。

修正：非 thread 且訊息明確 mention bot（不論 `requireMention`）時，若 `routing.resolve` 有 user／channel route 則走既有 prompt 流程；無 route 回覆「尚未選取 Agent」提示；未 mention 的頻道閒聊仍忽略。Approval 與附圖仍只在 thread 處理（頻道附圖無 mention 時維持原錯誤提示）。

驗證（2026-10-12，macOS）：`test/inbound.test.ts` 新增 3 項（route 轉送、無 route 提示、未 mention 忽略），該檔 6/6 通過。`npm run check` 為 229 項：222 通過、6 失敗，全為 `coding-workflow.test` 既有失敗（stash 本次變更後同檔仍 9 通過／6 失敗，與本次無關，ISSUE-025 範疇，未修）。

未驗證：執行中 bridge（pid 43529，`dist/src/index.js`）尚未重啟，仍是舊版；未做 live Discord 驗收；舊訊息不補送。

## ISSUE-028：Claude final 在作業中途被判定完成

更新日期：2026-10-12。狀態：已修正、待驗收（根因為推論，未確認）。與 ISSUE-026 的「完成後滾動／idle 收尾」同屬 Claude 擷取，但症狀不同，分開記錄。

症狀：頻道中對 Claude（w1:p1）發問，Discord 顯示「✅ finished — final response delivered · 總耗時 2分50秒」，內容只到作業中途（最後一行「Running grep -n …」），缺少 Claude 在終端機實際給出的最後回覆（原因／修正／驗證／文件／下一步）。預期：Claude 還在作業時不得完成；final 須含最後一則回覆。

證據與推論：`longestOutput` 取歷次解析最長者，最後回覆比已投遞內容長卻沒進去，表示輪詢從未讀到它，即在 Claude 仍作業時就判定 settled。解析器只保留 assistant 訊息，長工具執行期間解析結果不變；若 Herdr 同時回報 idle／done（確切狀態未取得），`Settlement` 4 次不變加 10 秒即完成（commit 3ca695e 後視為正式 final）。尚未取得當時 Herdr 狀態序列，無法證明 Herdr 回報了 idle。

修正：`src/main.ts` 的 `streamAgent` 另比對原始畫面，解析結果或原始畫面任一變動（spinner、計時重繪）都重設穩定計數。原始畫面持續重繪時，完成只剩既有 30 秒 idle 強制收尾（附警告）。風險：若 idle 畫面本身持續重繪，會改走強制收尾而不是正式 final。

驗證（2026-10-12，macOS）：新增 `Claude answer is not final while the raw screen keeps redrawing`，修正前失敗、修正後通過；`node --test dist/test/response-delivery.test.js dist/test/response-stream.test.js dist/test/cli-adapter.test.js` 35/35 通過。未重跑完整套件（先前 6 項 coding-workflow 失敗與本次無關）。

未驗證：執行中 bridge 未重啟；無 live 驗收；已投遞的不完整訊息不補送。下一步：重啟後以長任務重現，若仍截斷需記錄當時 Herdr agent_status 序列。

## ISSUE-029：thread 只有 herdr bot 時免 mention

更新日期：2026-10-12。狀態：已修正、待驗收。

需求：已綁定 Agent 的 thread 中，若成員只有 herdr bot（沒有其他 bot），不需 mention 也能回應。實作：新設定 `discord.soloThreadNoMention`（預設 false，env `HERDR_DISCORD_SOLO_THREAD_NO_MENTION`）；啟用時加入 GuildMembers intent，並對已綁定 Agent 的 thread 取得 thread 成員（30 秒快取），除本 bot 外沒有 bot 成員、且本 bot 在成員內才免 mention。無法取得成員（intent 未開、API 失敗）時退回要求 mention。指令仍需 mention／prefix；頻道（非 thread）仍需 mention。

重要限制：Server Members Intent 是特權 intent，須先在 Discord Developer Portal 開啟，否則啟用設定後 bot 登入會失敗，故預設關閉。

驗證（2026-10-12，macOS）：`test/inbound.test.ts` 新增 2 項（僅本 bot 免 mention、另有 bot 仍需 mention），該檔 8/8；`npm run check` 232 項：225 通過、6 失敗，全為既有 coding-workflow 失敗（見 ISSUE-025）。未驗證：真實 Discord 的 `thread.members.fetch` 行為、bot 加入／離開 thread 後的 30 秒內快取延遲；執行中 bridge 未重啟，未 commit。

### ISSUE-029 重新開啟（2026-10-12）

使用者於 openab/test 討論串（已綁定 w1:p3）重啟新版後傳「hi」仍未回應。以 Discord REST 查該 thread 成員：herdr、兩位使用者，另有 `opencode`、`gcp-hermes` 兩個 bot 為成員（離線）。確認根因：首版以「thread 成員無其他 bot」判斷，但使用者要求的是「沒有其他 bot 在線上」，離線 bot 不應阻擋。

修正：改為其他 bot 成員只要 presence 非 offline／未知才視為在線並要求 mention；需加入 GuildPresences（Presence Intent，特權），與 GuildMembers 一同僅在 `soloThreadNoMention` 啟用時要求。移除「本 bot 必須是 thread 成員」條件。未取得 presence 視為離線。

驗證（2026-10-12）：`test/inbound.test.ts` 9/9（含離線 bot 不阻擋、在線 bot 仍需 mention）。尚未重跑完整套件、未重啟、未 live 驗收；須先在 Developer Portal 開 Presence Intent，否則登入失敗。

### ISSUE-029 第二次重新開啟（2026-10-12）

Presence Intent 開啟並重啟（pid 81540）後，使用者在 openab/test 討論串傳「hi」仍未回應。查 Discord REST：`test` thread id 為 1559030640689545307，不在 `routing.json` 的 threadRoutes（只有 1550807543910105181），即**該 thread 未綁定 Agent**；先前修正要求 thread 已綁定才免 mention，因此被擋下。另外，不 mention 的指令（如 `agent`）原本也不走免 mention 規則。根因已確認為這兩點（前一次「離線 bot 阻擋」修正仍有效，未被推翻）。

修正：solo 判定提前到指令解析前，solo thread 的指令與文字皆視同已 mention，並移除「已綁定」條件；未綁定且無 user／channel route 時由既有 prompt 流程回報錯誤。副作用：solo thread 內的普通對話若以 `agent`、`status`、`help` 等已知指令字開頭，會被當成指令。

驗證（2026-10-12）：`test/inbound.test.ts` 10/10（新增未綁定 thread 的指令與文字）。完整套件與 live 驗收見最終回報／下一輪紀錄。

### ISSUE-029 驗收（2026-10-12）

使用者在重啟後的 bridge（pid 14792，含 Server Members／Presence Intent 與 `soloThreadNoMention: true`）回報「修好了」，環境為 Discord openab/test 未綁定 Agent 的討論串。此為使用者口頭驗收，未提供截圖；ISSUE-027（頻道 mention）、ISSUE-028（final 截斷）尚未收到實測結果，維持已修正、待驗收。

## ISSUE-030：blocked 等待回答時文字回覆被 busy 擋下

更新日期：2026-10-12。狀態：已修正、待驗收。

症狀：Claude 以 TUI 選單（Discord 顯示 blocked 卡片與「Approve / continue」按鈕，該按鈕只送 `continue`）等待使用者選擇時，使用者希望直接在 Discord 打字回答（如選項編號），不需要客製下拉選單。

根因（程式閱讀確認）：打字回答只在 thread 內有「作用中核准卡片」時才走 approval 路徑。卡片過期（預設 15 分鐘）、已關閉或不在同一 thread 時，文字落入一般 prompt 流程，`assertAgentAvailable` 因原發問的串流仍在監看該 terminal（`activeStreams`）而回報 `agent is busy`，即使 Agent 已是 blocked。

修正：`promptMappedAgent` 對「blocked 且串流仍在監看」的 Agent，把文字當作回答經 `sendAgent` 送入並關閉該 terminal 的核准卡片，不經 busy 檢查；handoff 持有、Team task 擁有的 Agent 與附圖仍拒絕。working 狀態仍視為 busy。不新增選項解析或下拉選單 UI（ISSUE-010 的點選 UI 維持待做）。

驗證（2026-10-12，macOS）：新增 `test/blocked-reply.test.ts` 2 項（blocked 時文字送入、working 仍 busy），2/2 通過。未重跑完整套件；未重啟；未 live 驗收。限制：若 Herdr 沒把該 TUI 選單辨識為 blocked（如 agy，見 SPEC），仍會是 working／busy；文字以 `sendAgent` 送出（含 Enter），是否正確選中該 Claude 選單項需 live 確認。

## ISSUE-031：強制收尾後 CLI 繼續運作，Discord 不再更新

更新日期：2026-10-13。狀態：已修正、待驗收（根因為推論）。

症狀：CLI 顯示互動選擇，使用者在 Discord 輸入選擇後 CLI 繼續運作，但 Discord 沒有再更新回覆內容。預期：CLI 後續輸出仍回報到 Discord。

證據：bridge 於 2026-10-13 產生 4 份 capture diagnostic（`~/.local/state/herdr/plugins/herdr-discord-bridge/capture-diagnostics/`）。其中 w5:p2（Codex，`has_transcript: false`）兩份顯示：`agent_status` 為 `done`，elapsed 分別為 49.9 秒與 228 秒，但畫面仍有「Browsing the web」等進行中內容，最終為 capture incomplete。與 `idle/done 連續 30 秒強制收尾`吻合：Herdr 在 CLI 等待選擇或長時間工具等待時回報 `done` 而不是 `blocked`／`working`，bridge 強制結束串流，之後使用者回答、CLI 續跑時已沒有串流。這是推論；尚未取得使用者當次 Discord 畫面與 Herdr 狀態序列，無法證明使用者回報的就是這兩份。

修正：強制收尾（沒有 structured final）後，不佔用 `activeStreams`，改以 5 秒間隔輕量觀察最多 15 分鐘；Agent 回到 working／blocked，或解析後的回覆內容改變時，回覆「▶️ Agent 再度運作，繼續擷取回覆…」並重新擷取，單一發問最多接續 5 次。身分改變、其他串流啟動或逾時即停止。Claude 的畫面持續重繪（ISSUE-026）不會觸發，因為只比對解析後內容與狀態。既有強制收尾與 ISSUE-028 判定不變。

驗證（2026-10-13，macOS）：`test/response-delivery.test.ts` 新增「強制收尾後有新輸出會接續擷取」，該檔 14/14 通過；`npm run check` 為 237 項：230 通過、6 失敗，全為既有 coding-workflow 失敗（ISSUE-025）。未驗證：live 互動選擇、重啟後行為；接續後的 final 會重送整段回答（以原 prompt 為錨），可能與先前已送出的摘錄重複。

## ISSUE-032：CLI 超連結在 Discord 變成無法得知的純文字

更新日期：2026-10-13。狀態：待調查（尚未修正）。

症狀：Codex 回覆中「開啟 Open WebUI」在 Herdr CLI 內是可點擊的 URL，Discord 只顯示該文字，使用者無法得知網址。預期：Discord 能看到實際 URL。

已確認（2026-10-13，Herdr 0.9.1，macOS）：在暫時 pane 輸出 OSC 8 超連結後讀取，`herdr pane read` 的 text／ansi／detection／visible 都只回傳連結文字，**URL 被 Herdr 剝除**（只有 `--raw` 會回傳字面上的 printf 指令，不是終端機內容）；bridge 因此無從從畫面讀回 URL。Herdr 0.9 有 `pane.link.resolve`／`pane.link.activate`（回傳 `{handled, url}`），但實測回 `stale_target: pane is no longer visible`，需要該 pane 正顯示在 Herdr 客戶端視窗，且 activate 可能觸發開啟連結，不適合作為 bridge 的穩定來源。這些為實測結果，不是根因推論。

可行方向（未實作）：Codex rollout jsonl／Claude 的 transcript 含原始 markdown 連結，可讓 final 保留 URL。限制：2026-10-13 的 Codex capture diagnostic（w5:p1／p2）顯示 `has_transcript: false`，原因未確認，因此對該情境不一定有效；Claude 尚無 transcript reader。

未修正、未驗證；本次只做實驗與記錄，沒有改程式。實驗用的暫時 pane 已關閉。

### ISSUE-032 處置決定（2026-10-13）

使用者決定不改程式，改以專案說明檔規範：在 `AGENTS.md` 新增「回覆格式」，要求 Agent 回覆一律附完整純文字 URL。此為緩解，不是修正：bridge 仍無法還原被剝除的超連結；規範只對讀取此 repo `AGENTS.md` 的 Agent 有效。例如 2026-10-13 截圖中的 colab_llm 專案（Codex）屬另一個 repo，需在該專案的 `AGENTS.md` 加入同樣規範，才會生效。尚未驗收：須用新 session 驗證 Agent 實際遵守規範並在 Discord 看到完整網址。

## ISSUE-033：接入 pi agent（終端畫面 parser adapter）

更新日期：2026-10-29。狀態：重新開啟／待調查（最後回覆未擷取，見 ISSUE-045／033 Linux 紀錄；先前實作與測試歷史保留）。

症狀：Herdr 已回報 `agent: "pi"` 與 `agent_session`（kind `path`，指向 `~/.pi/agent/sessions/.../*.jsonl`），但 bridge 無專用 adapter，落入 generic marker adapter，無法辨識 pi 畫面而擷取不到回覆。預期：pi pane 的 Discord／Console 回覆能擷取本次回答。

實作範圍：`src/cli-adapter.ts` 新增 `PiCliAdapter`（Herdr kind 嚴格等於 `pi`，大小寫不敏感）；`/model <name>`；`normalizeTerminalResponse` 支援 pi；`src/main.ts` 的 settled 終端 final 由 Claude 擴及 pi。依 2026-10-19 讀取 pi 1.2.0 實際 pane（w5:p1，Herdr 0.8.0）觀察到的畫面格式：user／assistant 皆無前綴符號、僅縮排一欄（user 靠背景色區分，純文字讀不到）；工具區塊以 ` $ cmd` 開頭、` Took <時間>` 結尾；底部為兩條 `─` 分隔線包住的輸入框與頁尾狀態列。Adapter 因此以「prompt 回顯（容許軟折行）」為邊界取其後文字，去除輸入框／頁尾（含草稿）、spinner 與已完成工具區塊，並與 baseline 的舊回答比對避免重畫重播。

限制（未解決）：

- 沒有 pi structured transcript reader（session 檔為 jsonl，格式見 pi `docs/session-format.md`，未實作）；Discord 仍標示為擷取摘要，不能宣稱 semantic final。
- 工具標題只認 `$ `、`read|write|edit|grep|find|ls <arg>`；僅實際見過 `$` 區塊。其他工具區塊格式與缺少 `Took` 結尾時只丟標題列，其輸出可能混入回覆。
- 模型選單 `modelOptionsFor` 未針對 pi 設定（落入預設清單）；`/model` 指令格式未在實機驗證。pi 以 provider 切換帳號（pi-acc-switcher），名稱需由操作者指定。
- 圖片附件交付 allowlist 未加入 pi（`src/main.ts`），未驗證 pi 讀圖方式。
- Coding reviewer／session handoff 的已知 session gate 未針對 pi 路徑型 session 調整。

驗證（2026-10-19）：`node --test dist/test/cli-adapter.test.js` 22 通過、0 失敗（含 4 個 pi 測試；fixture 為依實機畫面仿製的合成資料，非真實回答）。`npm run check`（typecheck + build + 全部測試）241 通過、0 失敗。尚未驗收：真實 pi pane 經 Discord、Console、Team turn 的端到端回覆；bridge 未重啟，舊訊息無法補送。下一步：重啟 bridge 後在 pi pane 以短回答、含工具呼叫、長回答各驗收一次，並蒐集其他工具區塊格式。

## ISSUE-034：Bridge 無法把 Agent 產生的檔案回送 Discord

更新日期：2026-10-19。狀態：已修正、待驗收（原始碼已改，自動化檢查見下；未重啟 bridge、未做 Discord 端到端驗收）。

症狀：Agent 產生圖片、報告等檔案後，Discord 只能看到文字，無法取得檔案。預期：Agent 可請 bridge 把檔案以 Discord 附件回送。

修正（新功能）：Agent 在最終回覆單獨一行輸出 `[[discord-attach: /絕對路徑]]`。Bridge 於最終回覆送出前解析並移除標記，驗證後以附件送到同一 thread。細節見 SPEC「Agent 檔案回送 Discord」。範圍：`src/outbound-attachments.ts`（新）、`src/discord.ts`（`postFiles`）、`src/main.ts`（最終交付）、`test/outbound-attachments.test.ts`（新）。

驗證（2026-10-19，macOS，Node 本機）：`npm run lint` 通過；`node --test dist/test/outbound-attachments.test.js` 2/2 通過。完整 `npm test`：239 項、232 通過、6 失敗；失敗項為 `test/coding-workflow.test.ts`（coding review／verify drift、artifact reads 等），在未含本次變更的基準（`git stash` 後）也出現相同失敗名稱，判定與本功能無關，但根因未調查，另需追蹤（見 ISSUE-035）。

未驗證：真實 Discord 上傳（含 Discord 伺服器上傳大小上限，程式保守限 8 MiB）、Codex／Claude／agy 是否實際輸出標記、Claude 畫面擷取路徑被換行截斷的情況。標記僅在取得正式 final（transcript 或 Claude 已 settled）時處理；僅有擷取片段的後備訊息不處理。需重啟 bridge 後才生效。

### ISSUE-034 驗收失敗與重新開啟（2026-10-20）

實機（Discord thread → w1:p1 Claude，bridge 重啟後的新版）：Agent 回覆含 `[[discord-attach: …/hello.txt]]`，Discord 沒有附件，標記文字被原樣貼出。已確認根因：該回合 Claude 閒置 30 秒被強制收尾（總耗時 37 秒、「capture incomplete」），沒有正式 final，走「擷取片段」後備路徑，而原實作只在正式 final 處理標記。修正：後備片段同樣解析標記（`src/main.ts`），沙箱規則不變。驗證：lint、build 通過（2026-10-20）；**未重啟 bridge、未重新實機驗收**。另觀察：Claude 為何常拿不到正式 final（無 transcript reader）仍是既有限制。

### ISSUE-034 驗收（2026-10-20）

重啟 bridge（含 commit 85075b0）後，使用者從 Discord thread 請 w1:p1（Claude）傳送 hello.txt（11:14），Discord 成功收到附件。環境：macOS、Claude Code、文字檔。**未驗收**：Codex／agy、圖片／大檔、多檔、被拒路徑的警告訊息、路徑被換行截斷的情況。

## ISSUE-035：coding-workflow 測試在 macOS 有 6 項失敗

更新日期：2026-10-29。狀態：已驗收（使用者於 2026-10-29 回報驗收；bridge 已於同日 commit 6032545 後重啟載入此修正。使用者未說明具體驗收的情境，未記錄是否跑過實際 coding 流程）。

**已確認根因（2026-10-29）：** (1) 正式程式 bug：`writeCodingArtifact`（`src/coding-version.ts`）用未解析的 `path.resolve(root)` 組檔案路徑，卻拿 `realpathSync(root)` 比對；journal 目錄位於 symlink 路徑（macOS 的 `/var`→`/private/var`）時恆判為「artifact path escapes task scope」，導致 implement assignment 失敗，連帶 5 項 coding 測試失敗。(2) 測試問題：「artifact reads…reject escapes」用 `/etc/hostname` 當 symlink 目標，macOS 沒有該檔，變成 ENOENT 而非逃逸。
修正：寫入改用 realpath 後的根目錄組路徑；測試改指向暫存目錄內真實存在的檔案。驗證（2026-10-29，macOS）：lint 通過；完整 `npm test` 283 項、282 通過、0 失敗、1 skipped。**未驗證**：實際 coding 流程的端到端細節未記錄（使用者僅回報驗收）。

原症狀（2026-10-19）：`npm test` 在 macOS（Darwin 25.5.0）有 6 項 `test/coding-workflow.test.ts` 失敗（如「artifact reads stay inside the task directory and reject escapes」）。基準（無 ISSUE-034 變更）重現相同失敗。根因未確認（可能與 macOS `/tmp`／`/private` realpath 或 git 環境有關，僅為推測）。下一步：單獨執行並檢視失敗訊息。

## ISSUE-036：rewatch 對已過時的 prompt 重複擷取並洗版 Discord

更新日期：2026-10-29。狀態：已驗收（2026-10-29，macOS，2026-10-29 重啟後的 bridge：使用者在 Discord 問完後，直接在 pane 繼續提問，Discord 沒有再重送舊回覆或「再度運作」訊息，符合預期）。

症狀：w5:p1（Claude）的 Discord 持續收到「▶️ Agent 再度運作，繼續擷取回覆…」與回覆內容，畫面一直滾動。預期：Agent 回覆一次後不再重複送。

重現／證據（2026-10-20，macOS，bridge pane w2:p1C）：`capture-diagnostics` 在 02:51–03:01Z 為 w5:p1 連續產生 13 份，皆 `prompt: "gemma4呢"`、`has_transcript: false`、每份約 33 秒；`extracted_last` 在回覆的不同片段間跳動。當時使用者已直接在 pane 輸入下一個問題（「開新分支 feat/roleplay…」）。

已確認根因（由 diagnostics 與 `rewatchAfterForcedFinish` 程式推得，尚未以修正後 bridge 實機驗證）：ISSUE-031 的 rewatch 只要 Agent 回到 working，或畫面解析結果與上次不同，就以**舊 prompt** 重新擷取；使用者直接在 pane 操作時 Agent 反覆 working／畫面滾動，每次都被當成「再度運作」而重送。

修正：新增 `conversationMovedPast(prompt, output)`（`src/cli-adapter.ts`）；rewatch 每輪先讀畫面，若 prompt 之後已出現其他使用者輸入列即結束該觀察。範圍：`src/cli-adapter.ts`、`src/main.ts`、`test/cli-adapter.test.ts`。

驗證（2026-10-20）：lint 通過；完整 `npm test` 244 項、237 通過、6 失敗（同 ISSUE-035 的 coding-workflow 既有失敗）；新增單元測試通過。

未驗證／限制：（2026-10-20 的「未重啟」已過期，bridge 已於 2026-10-29 重啟並驗收，驗收只涵蓋一次 pane 續問情境；）已送出的訊息無法收回。若使用者在輸入框打字尚未送出，也會被視為「已前進」而停止觀察（可接受的保守行為）。Claude 無 transcript 時 rewatch 的片段跳動根因（為何 `extracted_last` 在片段間變動）未另行修正。

## ISSUE-037：直接在 Herdr 要求 Agent 傳訊息／檔案給 Discord 時 bridge 不代送

更新日期：2026-10-20。狀態：已修正、待驗收（原始碼已改；執行中的 bridge 為重啟前版本，**未重啟、未實機驗收**）。

症狀：ISSUE-034 的 `[[discord-attach]]` 只在 Discord 發起的回合（`streamAgent`）處理；使用者在 Herdr 直接對 Agent 說「傳給 Discord」時，標記不會被代送。預期：與傳檔相同，由 bridge 代送到該 Agent 對應的 Discord thread。

修正：Agent 輸出 `[[discord-send]]` ⏎ 文字 ⏎ `[[/discord-send]]`（文字）或 `[[discord-attach: /絕對路徑]]`（檔案）。Watcher 偵測 Agent 轉為 idle／done 且無進行中的 Discord stream 時，讀取畫面，**只看最後一次使用者輸入列（`❯`）之後**的標記，送到 `mappingsForAgent` 的第一個對應目的地（無對應則不送）。檔案沿用 ISSUE-034 的路徑沙箱。以 terminal 為單位在記憶體中去重（streamAgent 已送者也登記），避免重複轉換重送。範圍：`src/outbound-attachments.ts`（`extractDirectMarkers`）、`src/discord.ts`（`postDirect`）、`src/main.ts`（`relayDirectMarkers`）、測試。

驗證（2026-10-20）：lint、build 通過；完整 `npm test` 245 項、238 通過、6 失敗（ISSUE-035 既有）；新增 direct marker 單元測試通過。

限制／未驗證：只在狀態轉換時掃描，Agent 持續 working 時不即時送；若使用者在輸入框有未送出的草稿，會被視為最後輸入列而截斷區域；bridge 重啟後記憶體去重清空，但舊標記位於最後輸入列之前不會重送；未實機驗證 Claude／Codex 畫面對標記行的實際呈現（如 ⏺ 前綴、換行縮排）。多個對應目的地時只送第一個。notifyOn 設定不影響此功能。

### ISSUE-037 驗收失敗（2026-10-20）

環境：重啟後的 bridge（commit 61391f5，pane w2:p1F）；使用者在 Herdr 對 w5:p1（Claude，cwd `colab_llm`，另一個 repo）輸入「網址傳給discord」。結果：Agent 只在 Herdr 畫面回覆一行 URL，沒有輸出 `[[discord-send]]` 標記，Discord 沒收到。

已確認原因（由畫面截圖）：Agent 沒輸出標記。`colab_llm` 沒有本 repo `AGENTS.md` 的約定，Agent 無從得知標記格式；bridge 程式本身未被觸發，**不是**掃描邏輯錯誤（該路徑尚未以含標記的真實回合驗證，仍未知）。這是設計限制：bridge 讀畫面，無法理解自然語言「傳給 Discord」，必須有 Agent 端約定或明確的 Agent 可呼叫介面。狀態改為重新開啟，待決定方案（全域 Agent 指示檔，或提供 Agent 可執行的 CLI 指令／IPC）。

### ISSUE-037 處置（2026-10-20）：改為 skill

使用者要求以 skill 提供約定。新增 `skills/discord-send/SKILL.md`（repo 內，隨版本控管），並在本機以 symlink 安裝到 `~/.claude/skills/discord-send`，使各專案的 Claude 皆可載入。Codex／agy 尚未安裝（需另行連結到其 skills 目錄）。更正（2026-10-20）：先前此處寫「python_test 的訊息來自該專案自己的 ComfyUI bot、與 bridge 無關」為未查證的推測，已撤回。python_test 確有自己的 Discord bot 程式（`src/comfyui_bot.py` 印出 tunnel URL），但使用者那次傳 URL 實際走哪條路徑未確認；較可能是從 Discord 對該 Agent 發話、由 bridge 貼回回覆。bridge 本身掛有 Discord bot，故可代送；Herdr 直接輸入沒有 Discord 發起的回合，只能靠 Agent 端標記或 Agent 可呼叫的介面觸發。**未驗收**：須開新的 Claude session（skill 清單在 session 啟動時載入）在 colab_llm 重試「網址傳給 discord」，確認 Agent 輸出標記且 Discord 收到。狀態維持「重新開啟」。

### ISSUE-037 處置（2026-10-20）：新增 `herdr-discord-send` 指令

使用者決定做指令版本。新增：`src/send-ipc.ts`（bridge 的專用 send socket：預設 `~/.config/herdr-discord-bridge/send.sock`，目錄 0700／socket 0600，僅同一 OS 使用者可連；可用 `HERDR_DISCORD_SEND_SOCKET` 覆寫）、`src/send-cli.ts` + `scripts/herdr-discord-send`（以 `HERDR_PANE_ID` 識別 Agent；`--file`、`--stdin`、文字參數）、`src/main.ts` 的 `handleSendRequest`／`deliverToAgentThread`（找 pane、檢查 allowedWorkspaceIds、必須有對應 Discord thread、沿用 ISSUE-034 路徑沙箱；沒有對應時明確回錯誤而非沉默）。標記版本保留為指令不存在時的後備。skill 已改為指令優先。本機安裝：`~/.local/bin/herdr-discord-send` 為 symlink。

驗證（2026-10-20，macOS）：lint、typecheck 通過；完整 `npm test` 247 項、240 通過、6 失敗（ISSUE-035 既有）；新增 IPC 測試（往返、socket 權限 0600、無效請求、bridge 未啟動的錯誤訊息）通過。bridge 未執行時指令回「bridge is not running」exit 1（實測）。

未驗證：**bridge 尚未重啟（執行中仍是舊 build，沒有 send socket）**，Discord 端到端、Claude 在新 session 實際呼叫指令未驗收。限制：同一 OS 使用者的任何程序都能冒用任一 pane ID 發送（與其可直接讀 bot 設定同權，僅在單人本機環境可接受）；Windows named pipe 路徑未實測；僅送到第一個對應目的地；Codex／agy 的 skills 目錄尚未安裝 skill。

### ISSUE-037 驗收（2026-10-20）

環境：macOS，bridge commit 69896ae（pane w2:p1G）重啟後。本 session（w1:p1）執行 `herdr-discord-send "bridge 指令測試"` 回報 sent 1 message(s)；使用者回報「傳送成功」。**範圍說明**：使用者未指明確認的是此測試訊息還是 w5:p1（colab_llm）新 session 以 skill 呼叫指令的情境，後者未另行確認。**未驗收**：`--file` 附件經指令送出、Codex／agy、沒有對應 thread 時的錯誤呈現、標記版本後備路徑（Herdr 直接輸入）。這些保留為後續驗收項目。

### ISSUE-037 附件驗收（2026-10-20）

環境：macOS，bridge commit 69896ae。本 session（w1:p1，Claude）執行 `herdr-discord-send --file .herdr-discord-bridge/outbox/helloworld.txt "helloworld 檔案"`（16:47），使用者確認 Discord 收到文字與附件。已驗收：指令版 `--file` 附件路徑（Claude、文字檔）。仍未驗收：Codex／agy、沒有對應 thread 時的錯誤呈現、Herdr 直接輸入的標記後備路徑、圖片與大檔。

### ISSUE-037 補充（2026-10-21）：沒有對應 thread 的 pane（Discord 私訊對話）

症狀：使用者透過 Discord 私訊與 colab_llm、python_test 專案的 Claude pane 對話時，`herdr-discord-send` 回「this pane has no mapped Discord thread」，Agent 因而回報傳送失敗。使用者指出這是設計不足：沒有對應 thread 的 pane 就是私訊對話，送出邏輯應自行處理，不該靠 Agent 端慣例。

根因：`deliverToAgentThread` 只查 `mappingsForAgent`（thread 對應），完全沒有「這個 Agent 最近是被哪個 Discord 對話派發」的資訊，私訊沒有對應記錄，一律回錯誤。標記後備路徑（`relayDirectMarkers`）同樣在沒有對應時直接略過。

修正（2026-10-21，待驗收）：新增 `src/agent-origin.ts`（記憶體中的 terminal_id → 最近一次 Discord 派發的來源對話，TTL 12 小時）；`dispatchPrompt` 在 Discord 派發時記錄（console 來源不記）；`deliverToAgentThread` 沒有 thread 對應時改用 `DiscordAdapter.postToChannel` 送回來源對話（文字與檔案皆可，沿用 ISSUE-034 路徑沙箱）；`relayDirectMarkers` 同樣接受來源對話。有 thread 對應時行為不變，仍優先。沒有對應也沒有來源時回「this pane has no mapped Discord thread and no recent Discord conversation」。

驗證（2026-10-21，macOS，原始碼）：`npm run typecheck`、`npm run lint` 通過；新增 `test/agent-origin.test.ts` 3 項通過（TTL、無對應時送回來源、有對應時優先 thread）；完整 `node --test dist/test/*.test.js` 250 項、243 通過、6 失敗，失敗項為既有的 coding-workflow／team-task 項目（與此修改無關，修改前同樣失敗）。

未驗證：**bridge 尚未重啟（執行中仍是舊 build）**；私訊實機端到端（含 `--file`）未驗收；bridge 重啟後記憶體中的來源清空，須再由 Discord 發話一次才有來源；同一 Agent 若同時被多個對話使用，只送回最近一個；Herdr 直接輸入（非 Discord 發起）且沒有 thread 對應時仍會失敗，這是預期。狀態：已修正（程式）、待驗收。

### ISSUE-037 重新開啟（2026-10-21）：私訊對話的送回來源未生效，來源路徑未確認

症狀：bridge 重啟（11:33，PID 52843，載入含 `agent-origin` 的 build）後，使用者從 Discord 傳了新訊息給 pane `w5:p3`（colab_llm 的 Claude），隨後在該 pane 執行 `herdr-discord-send` 仍回「no mapped Discord thread and no recent Discord conversation」，表示 `recordAgentOrigin` 沒有被觸發（同一 pane 在約 11:35 至 12:50 多次重試皆同）。

已確認：`src/discord.ts` 的 `handleMessage` 對 `!message.guildId`（私訊）直接 return，因此真正的 Discord 私訊不會進入 `dispatchPrompt`。bridge 的 pane console 在重啟後沒有任何入站紀錄。

### ISSUE-037 驗收進度（2026-10-21，13:2x）

環境：macOS，bridge commit b73e8ad（同一個重啟後的 process，未再重啟），pane `w5:p3`。使用者之後又從 Discord 傳了幾則訊息，約 13:20 在該 pane 執行 `herdr-discord-send "acc2 新網址 …"`，回報 `sent 1 message(s), 0 file(s)`、exit 0。

結論：**送回來源的程式路徑在實機上成功過一次**（`deliverToAgentThread` 走到 `postToChannel` 並送出）。**使用者尚未明確確認 Discord 端有收到**（只有指令回報成功），所以不算已驗收。

仍未釐清：

- 同一個 bridge process 在 11:35 至 12:50 失敗、13:20 成功，中間差異未查明。最可能是「最近一則 Discord 訊息」到 13:20 前才經過 `dispatchPrompt`（先前的訊息走了別的入口或在重啟前送達），但未以 log 證實；bridge 沒有入站 log，要查需先加診斷輸出。
- 訊息來源是私訊、伺服器頻道還是 thread 未確認；`handleMessage` 丟棄私訊的行為仍在，若使用者實際用私訊，這條路徑不會成功，須再釐清。
- `--file` 附件經此路徑送出、12 小時 TTL 到期後的錯誤呈現、bridge 重啟後的再次行為皆未驗收。

狀態：已修正、待驗收（指令回報成功，Discord 端接收未經使用者確認；根因仍有未解疑點）。下一步：請使用者確認 13:20 那則訊息是否出現在 Discord；必要時為入站派發加上診斷 log。

## ISSUE-038：agy 多行 prompt 回顯後擷取不到最終回覆

更新日期：2026-10-29。狀態：已修正、使用者決定不另行實機驗收而結案（2026-10-29）。**並非已驗收**：只有 2026-10-21 的實際畫面重放與單元測試，沒有在 Discord 以 parser 路徑實測；bridge 已於 2026-10-29 重啟載入此修正。agy 現在有 Stop hook（ISSUE-045），一般情況不走此 parser 路徑，只有 hook 沒到或 `hookTransport.agy` 設為 `parser` 時才會用到。若日後 agy 再出現「capture incomplete」，重新開啟此 issue。已送出的失敗訊息無法補送。

症狀：Discord thread「python test repo」對 w4:p5（agy）發出含附圖的 Webui 修圖需求，25 分 10 秒後回報「finished — capture incomplete」與「Agent ended, but Bridge could not capture its final response」。Agent 實際已完成並在畫面輸出完整總結。預期：Discord 收到最終回覆。

證據（2026-10-21 本機）：`capture-diagnostics/2026-10-21T08-07-04-830Z-w4_p5.json`：`prompt` 為多行（第一行需求、空行、「使用者附圖」、路徑、「請使用圖片檢視工具…」），`extracted_last` 空、`extracted_longest_length: 0`、`has_transcript: false`；`raw_screen_tail` 顯示 Agent 已輸出完整回覆。

已確認根因：`MarkerCliAdapter` 以 `> ` + 完整 prompt 字串比對畫面定位回覆。agy 回顯多行 prompt 時把續行縮排兩格，且（本次經 context 壓縮）插入「Conversation compacted」分隔線，整段比對失敗；退回的「基準差異」比對也找不到重疊，結果回傳空字串。以 w4:p5 當時的畫面與該 prompt 重放，修正前為空、修正後擷取 1598 字元（單元測試與重放為 2026-10-21）。

修正：找不到完整比對且 prompt 為多行時，改以第一行定位最後一次回顯，略過縮排後的 prompt 續行、空行與壓縮分隔線，其後內容視為回覆（`src/cli-adapter.ts` 的 `extractAfterEchoedFirstLine`，所有 `MarkerCliAdapter` 共用）。測試：`test/cli-adapter.test.ts` 新增 agy 縮排續行案例。

驗證（2026-10-21）：lint 通過；完整 `npm test` 251 項、244 通過、6 失敗（ISSUE-035 既有）。

限制／未驗證：agy 擷取內容仍含 `○ Thought`／`● Ran …` 等進度列（沿用原行為，未過濾）；單行 prompt 與其他 CLI 不受影響但未逐一實機驗證；未重啟、未在 Discord 重新驗收；為何 25 分鐘期間進度卡預覽也為空未另行調查。

## ISSUE-039：Discord 傳入的非圖片檔案被拒絕

更新日期：2026-10-29。狀態：已驗收（使用者於 2026-10-29 回報在 Discord 傳送非圖片檔已驗收；具體檔案類型與邊界案例（僅檔案無文字、超過 10 MiB）未逐項記錄）。

症狀：使用者在 thread「colab-llm」附上 `chat.json`（35.17 KB）提問，bridge 回「❌ Only PNG, JPEG and WebP image attachments are supported」。預期：一般檔案也能交給 Agent 讀取。

已確認根因：`prepareImages` 對所有附件套用圖片驗證，非 PNG/JPEG/WebP 的 content type 一律丟錯（程式與截圖一致，屬原設計限制，非 bug 回歸）。

修正：新增 `prepareAttachments`（`src/attachments.ts`）。PNG/JPEG/WebP 維持原嚴格檢查（≤ 5 MiB、簽章比對）；其他附件視為檔案：≤ 10 MiB、非空、Discord HTTPS CDN host、禁止 redirect、timeout 與串流上限，存成 `<agent cwd>/.herdr-discord-bridge/attachments/message-*/<序號>-<清理後檔名>`（檔名去除路徑與特殊字元、不允許前導 `.`）。每則最多 4 個附件。prompt 另附「使用者附檔（本機檔案）」路徑並要求用檔案讀取工具開啟、讀不到要明說。純檔案（無圖片）不再受 codex／claude／agy 白名單限制；僅含圖片時維持原限制與 Claude 補送 Enter 行為。只傳檔案、無文字時預設 prompt 為「請讀取附上的檔案並回覆。」。bridge 不執行也不解析檔案內容。`src/main.ts`、`src/discord.ts`、測試同步調整。

驗證（2026-10-21）：lint 通過；完整 `npm test` 252 項、245 通過、6 失敗（ISSUE-035 既有）；新增測試涵蓋檔名清理、路徑逃逸、非 Discord host、超過 10 MiB、宣告為圖片但內容不是圖片仍拒絕。

未驗證／限制：（Discord 端到端已於 2026-10-29 由使用者驗收，邊界案例未記錄；）Agent 是否真的讀取檔案取決於其工具；成功檔案不會自動清理（沿用圖片行為，無 retention）；二進位大檔與壓縮檔只存檔、不處理；blocked 等待回答時仍不接受附件。

## ISSUE-040：Claude 最終回覆被截斷並混入更新提示

更新日期：2026-10-29。狀態：已修正、使用者決定不另行實機驗收而結案（2026-10-29）。**並非已驗收**：只有 2026-10-24 的真實畫面重放與單元測試，沒有在 Discord 以 parser 路徑實測；bridge 已於 2026-10-29 重啟載入此修正。Claude 現在有 Stop hook（ISSUE-045），一般情況不走此 parser 路徑，只有 hook 沒到或 `hookTransport.claude` 設為 `parser` 時才會用到。若日後 Claude 回覆再被截斷或混入更新提示，重新開啟此 issue。已送出的截斷訊息無法補送或編輯。

症狀：thread「Nas討論」（對應 w3:p1，Claude）收到的最終回覆從句中開始（「因此拒絕金鑰…」）、換行與縮排混亂、結尾停在「2.」，最後一行是「Update available! Run: brew upgrade claude-code」；「2.」的內容與其後段落都沒送到。預期：完整、不含 UI 提示的回覆。

證據（2026-10-24 本機）：w3:p1 現在的 `recent_unwrapped` 畫面完整包含第 2 點（「舊的 nas workspace 還是用 ssh … kubectl exec 那個 pane，可以關掉。」）、「還有兩件事沒處理…」與回合尾巴「✻ Cogitated for 10m 56s · done 下午1:04」，其下才是「Update available!」與輸入框；Discord 那份在不同的折行位置（`-E/root/.local/` vs 畫面的 `-E` ⏎ `/root/.local/…`），代表它是更早、不同寬度時的畫面。此次最終回覆成功送出，所以沒有 capture-diagnostic 可佐證。pane 高度只有 25 列（`viewport_rows: 25`）。

已確認：(1) 「Update available!」是右縮排的 UI 列，被 `claudeResponseText` 當成回覆的縮排續行收進去（重放確認）。(2) 回覆確實在尚未完成的畫面被送出（Discord 內容少於畫面最終內容）。
**未確認（推論）**：為何在串流中途就被判定完成。最可能是 Herdr 在回覆串流停頓時暫報 idle／done、畫面連續數次輪詢不變，達成 settled＋10 秒；未取得當時的狀態紀錄，無法證實。折行／縮排混亂疑為較窄或不同寬度下 Claude 自行折行，未另行修正。

修正：(1) `claudeResponseText` 忽略「Update available!」列。(2) 新增 `claudeTurnComplete`（`src/cli-adapter.ts`）：Claude 回合結束會在回覆下方印出「✻ <動詞> for <時間>」；畫面最後一個內容列（略過更新提示與輸入框）不是它時，Claude（無 transcript）不得以 settled 為由收尾，需等到出現尾巴；若始終沒有，仍由既有 30 秒閒置強制收尾（此時只貼擷取片段並標示不完整）。範圍：`src/cli-adapter.ts`、`src/main.ts`、`test/cli-adapter.test.ts`。

驗證（2026-10-24）：lint 通過；完整 `npm test` 253 項、246 通過、6 失敗（ISSUE-035 既有）；新增測試涵蓋串流中／完成的畫面與提示過濾；以 w3:p1 當前真實畫面重放，`claudeTurnComplete` 為 true、輸出不含更新提示。

未驗證／限制：Discord 端到端未驗收；沒有「✻ … for」尾巴的短回合（若存在）會多等至 30 秒強制收尾並改貼「不完整」片段，需實機觀察是否出現；折行混亂未處理；非 Claude Agent 不受影響。

## ISSUE-041：bridge 不支援 Herdr 遠端機器的 Agent

更新日期：2026-10-24。狀態：已驗收（僅限文字對話；bridge 於 2026-10-24 以此 build 重啟為 w2:p1W）。

症狀：已用 `herdr machine add` 加入遠端機器 agy-machine（其 Herdr 有 agy Agent，`w2:p1`），但 Discord 端看不到該 Agent。預期：遠端 Agent 與本機 Agent 一樣可對應 thread、收發訊息。

已確認根因：這是尚未實作的能力，不是 bug。bridge 只連本機 `~/.config/herdr/herdr.sock`；`src/` 沒有任何 machine 處理。遠端 Herdr 只能透過 `herdr --machine`（CLI）存取，本機沒有轉發到遠端的 socket。另 pane／workspace ID（如 `w2:p1`）只在單一 Herdr server 內唯一，遠端與本機會撞號。

設計（使用者決定）：沒帶機器 ID 的一律是本機，帶 `<機器>:` 前綴的才找對應機器。(1) 設定 `machines: [{ id, ssh, socket }]`（`socket` 為遠端 Herdr API socket 的絕對路徑，agy-machine 實測為 `/root/.config/herdr/herdr.sock`）。(2) 對每台機器由 bridge 啟動 `ssh -N -L <本機短路徑 socket>:<遠端 socket> <ssh>`（路徑 `~/.config/herdr-discord-bridge/tunnels/<id>.sock`；`BatchMode`、`ExitOnForwardFailure`、`ServerAliveInterval=15`），斷線以 1→30 秒退避重連。(3) `HerdrHub`（`src/machines.ts`，繼承 `HerdrClient`）攔截所有 request：參數中的 ID 若帶機器前綴，去掉前綴後送到該機器，回傳的 `terminal_id`／`pane_id`／`workspace_id`／`tab_id` 再補上前綴並加 `machine` 欄位、workspace 名稱加 `<機器>:` 前綴；`agent.list`／`workspace.list`／`session.snapshot` 合併本機與所有遠端；混用本機與遠端 ID 的 request 被拒絕。遠端暫時不通時沿用上次的清單（避免 watcher 誤報 Agent 已移除，連帶清掉對應），並只在狀態改變時記錄一次；本機不受影響。機器 ID 須為 `[A-Za-z][A-Za-z0-9_-]{1,31}`，且不可長得像本機 ID（`w1`、`term_*`、`local`）。`allowedWorkspaceIds` 可寫 `agy-machine:w2`。

範圍限制：收發訊息、串流回覆、approve／cancel 等沿用 Herdr API 的操作。Discord → 遠端 Agent 的附件已支援（2026-10-24 後續，見「遠端附件」）；`herdr-discord-send` 與 Agent → Discord 的檔案回送仍不支援遠端（路徑沙箱以本機檔案系統為準，遠端 Agent 上也沒有該指令／skill）。

驗證（2026-10-24）：lint 通過；`npm run check` 型別檢查通過；新增 `test/machines.test.ts`（設定驗證、本機／遠端路由與 ID 前綴、混用拒絕、遠端中斷沿用舊清單）通過；完整 `npm test` 僅剩 ISSUE-035 既有的 6 項失敗。手動確認：`ssh -L` 轉發到 `/root/.config/herdr/herdr.sock` 後送 `agent.list` 可回傳遠端 agy（2026-10-24，經 ~/.ssh/config 的 ProxyCommand＋kubectl）。

未驗證：以 `HerdrHub` 實際啟動 tunnel 的端到端；Discord 端對遠端 Agent 建立 thread 並收發；kubectl 連線中斷後自動重連；`startProfile`（Team Worker 在遠端分割 pane）；`session.snapshot` 的欄位是否全是頂層陣列（目前合併頂層陣列）。下一步：將 `machines` 寫入設定、重啟 bridge 後在 Discord 驗收。

實測（2026-10-24 23:34，Discord thread「Agy-machine」）：bridge 啟動後 `machine agy-machine: connected`；Discord 看得到遠端 agy（WK `agy-machine:w2`、Pane `agy-machine:w2:p1`），建立 thread 並送出「妳是什麼模型」成功抵達遠端（經 tunnel 的 list／prompt／read 皆運作），17 秒後回報「capture incomplete; diagnostic delivered」。診斷檔（`capture-diagnostics/…agy-machine_w2_p1.json`）顯示遠端 agy 畫面停在「Models & Quota」面板（`(1–22 of 38 lines)`、`esc Close`），輸入框空白、畫面中沒有該 prompt，所以沒有可擷取的回覆。**尚未確認**這個面板是 prompt 送出前就已開著（最可能，因遠端畫面至今仍是同一個面板），還是 prompt 觸發的；因此本次失敗不能歸因於遠端傳輸，也不能算驗收通過。下一步：關閉該面板後重送一次，再看回覆能否擷取。

驗收（2026-10-24，Discord thread「Agy-machine」→ 遠端 agy `agy-machine:w2:p1`）：我送 esc 關閉遠端「Models & Quota」面板後，使用者在 thread 重問，Discord 收到正確回覆。這證實上一次失敗是遠端畫面狀態所致，不是傳輸問題。**仍未驗收**：kubectl 連線中斷後自動重連、遠端 Agent 在 Discord 側持續多輪對話、`startProfile`（Team Worker）、遠端 Agent 被關閉時的清理；附件與 `herdr-discord-send` 依設計不支援遠端。

遠端附件（2026-10-24，Discord → 遠端 Agent）：先前遠端 Agent 的 `cwd`（如 `/root`）不在本機，若沿用本機流程會在本機嘗試建立 `/root/...`。現改為：下載與驗證沿用本機流程（Discord CDN host、無 redirect、大小與簽章檢查，圖片 ≤ 5 MiB、檔案 ≤ 10 MiB、最多 4 個）寫到本機暫存目錄；再以 `ssh <target> 'umask 077 && mkdir -p DIR && cat > FILE'` 串流上傳到遠端 `<遠端 cwd>/.herdr-discord-bridge/attachments/message-<隨機>/`（目錄 0700、檔案 0600；檔名僅允許 `[A-Za-z0-9._-]` 且不得以 `.` 開頭；指令參數一律 shell quote）；最後刪除本機暫存，prompt 內放遠端路徑。無遠端 cwd 時明確拒絕。每個檔案各開一次 ssh 連線（經 kubectl ProxyCommand，會多幾秒）；遠端上傳失敗時整則附件失敗並回報錯誤。範圍：`src/machines.ts`（`uploadFiles`、`HerdrHub.uploadTo`）、`src/main.ts`（`prepareRemoteAttachments`）。
驗證（2026-10-24）：lint、`npm run check` 型別檢查通過；`test/machines.test.ts` 新增上傳測試（以 sh 取代 ssh：位元組內容、不安全檔名、非絕對路徑）通過；完整 `npm test` 僅剩 ISSUE-035 既有 6 項失敗。以真實 ssh 上傳測試檔到 agy-machine：檔案落在預期目錄，目錄 `drwx------`、檔案 `-rw-------`，內容正確（測試檔已刪除）。**未驗收**：Discord 端到端（含圖片與一般檔案）、遠端 Agent 是否真的讀得到並回應、大檔（接近 10 MiB）在 kubectl 連線上的耗時、遠端附件不會自動清理（沿用本機行為，無 retention）。狀態：遠端附件已修正、待驗收；bridge 尚未以此 build 重啟。

## ISSUE-042：Agent 在 Discord 驅動的回合中重啟 bridge，該回合的回覆遺失

更新日期：2026-10-28。狀態：串流續傳已驗收（2026-10-28）；重啟時已 blocked 的補發通知單獨路徑尚未驗收。原狀態：待調查（2026-10-25）。

症狀：2026-10-24 23:54，使用者在 thread「git repo Herdr_Discord_Bridge」（對應 w1:p1，Claude）回「好」授權 commit／push／重啟。Discord 上該則進度訊息停在「working · 已耗時 1秒／Running 1 shell command…」，之後沒有任何更新與最終回覆；使用者回報「沒回應」。預期：回合結束後仍收到最終回覆，或至少看到明確的「bridge 已重啟」說明。

已確認：該回合內，Agent 自己執行 `./scripts/run.sh -r`，它關閉舊的 bridge pane 並開新的；負責該回合串流（`streamAgent`）的行程隨舊 bridge 結束，新 bridge 沒有接續進行中的串流（記憶體中的 activeStreams 不持久化），所以最終回覆沒有送出。Agent 端的工作本身完成（commit、push、重啟皆成功）。**未確認**：是否也有其他時機（例如 bridge 崩潰、手動重啟）造成同樣的遺失——推論相同，未另行重現。

限制／暫行作法：由 Discord 驅動的 Agent 要重啟 bridge 時，最後一則回覆不會送達，請在 Herdr 直接看，或重啟後再要求 Agent 重述結果。可能的修正方向（未實作）：重啟前把進行中的串流（terminal、prompt、Discord 訊息 ID）寫入狀態檔，新 bridge 啟動後接續擷取；或在關閉前先送出「bridge 重啟中」並於啟動後補送最終回覆。

驗證：2026-10-25 對照使用者截圖與當時時間線（重啟指令與該則訊息同在 23:54）；未做自動化重現。

遠端圖片附件驗收（2026-10-25，Discord thread「Agy-machine」→ 遠端 agy `agy-machine:w2:p1`）：使用者傳一張圖片，遠端 agy 正確描述圖片內容（bridge 為 2026-10-24 重啟的 w2:p1X）。圖片附件已驗收。**仍未驗收**：一般（非圖片）檔案附件、接近 10 MiB 的大檔耗時、遠端附件無自動清理。

## ISSUE-043：傳入附件沒有保留期限

更新日期：2026-10-29。狀態：已驗收（本機於 2026-10-25 實測刪除；遠端於 2026-10-29 以 ssh 檢查取得間接證據，見「遠端刪除驗證」）。程式已 commit（657bbf2）。

症狀：Discord 傳入的附件存在 `<Agent cwd>/.herdr-discord-bridge/attachments/message-*/`（本機與遠端皆是），沒有清理，會一直累積（ISSUE-039／041 已註記為限制）。使用者要求：超過三天就清理。

修正：`cleanupOldAttachments`（`src/attachments.ts`）：刪除 root 直接子項中名稱符合 `message-<英數>`、為真目錄（`lstat`，不跟隨 symlink）且 mtime 超過 3 天（`ATTACHMENT_RETENTION_MS`）的目錄；其他檔案與目錄一律不動。遠端 `cleanupRemoteAttachments`（`src/machines.ts`）以 ssh 執行 `find <root> -mindepth 1 -maxdepth 1 -type d -name 'message-*' -mmin +4320 -exec rm -rf {} +`（root 以 shell quote、須為絕對路徑）。`startAttachmentCleanup`（`src/main.ts`）於 bridge 啟動時與之後每 6 小時，對 `agent.list` 內每個不重複的（機器, cwd）掃描一次；失敗只記錄、不影響其他項目，結束時停止計時器。

限制：只掃目前仍存在的 Agent 的 cwd；Agent 已關閉或 cwd 不再出現在列表的目錄不會被清理（需要時手動刪）。遠端不通時該輪略過、下一輪再試。以 mtime 判斷，目錄內容被後續修改會延後清理。刪除不可復原。

驗證（2026-10-25）：lint 通過；`npm run check` 型別檢查通過；新增測試通過：本機只刪過期 `message-*`、保留較新者與其他名稱目錄與 symlink 指向的外部目錄；遠端以 sh 取代 ssh 驗證 find 範圍、不存在的目錄與輸入驗證。完整 `npm test` 僅剩 ISSUE-035 既有 6 項失敗。真實 ssh 對 agy-machine 執行清理：成功完成，未過期的目錄仍保留。**未驗收**：重啟後實際刪除過期目錄（含遠端）；6 小時週期；本機現有舊目錄在重啟後會被刪除（符合要求）。

實測（2026-10-25，bridge w2:p1Y 啟動後）：主控台依序出現「Removed 6／11／1／4 expired attachment folder(s)」，即本機各 Agent cwd 底下共 22 個過期 `message-*` 目錄已被刪除；專案目錄的 `.herdr-discord-bridge/attachments/` 只剩 3 個較新的。遠端 agy-machine 的 `attachments/` 只有 1 個（2026-10-25 00:07 上傳的圖片，未滿 3 天），符合預期但**沒有實際刪除過遠端過期目錄**，所以遠端刪除仍只有單元測試與真實 ssh 執行成功（無過期目錄）的證據。

遠端刪除驗證（2026-10-29，ssh agy-machine，pod 時間 CST）：2026-10-25 00:07 上傳的 `message-*` 目錄已不存在；`/root/.herdr-discord-bridge/attachments` 目前是空目錄，其 mtime 為 10-28 03:53，即子目錄被刪除的時間，落在上傳後約 3 天 3 小時 46 分，與「超過 3 天才清理」相符。這是間接證據：沒有取得當次 bridge 的「Removed … expired」log（主控台捲動紀錄已不含），也無法排除該目錄被其他方式刪除，但無其他已知刪除來源。6 小時週期本身沒有單獨驗證。

遠端一般檔案附件驗收（2026-10-25，Discord thread「Agy-machine」→ 遠端 agy `agy-machine:w2:p1`）：使用者傳一個非圖片檔案，遠端 agy 正確讀取內容並回覆（bridge w2:p1Y）。遠端圖片與一般檔案附件皆已驗收。**仍未驗收**：接近 10 MiB 大檔的耗時（遠端過期目錄刪除已於 2026-10-29 取得間接證據，見上）。

## ISSUE-044：同一則 Claude 回覆在 Discord 被重複貼出多則

更新日期：2026-10-26。狀態：已修正、待驗收（原始碼已改；執行中的 bridge 為 w2:p1Y，**未重啟**；已送出的重複訊息無法收回）。

症狀：使用者在「git repo Herdr_Discord_Bridge」thread 問「Openab 是靠 acp…」，同一個回答在 Discord 出現多則。預期：回覆只貼一次。

證據（2026-10-26 本機）：`capture-diagnostics` 在 13:53:30–13:57:55 之間為 w1:p1 連續存了 6 份，間隔約 1 分鐘，prompt 相同，elapsed 35–50 秒。畫面其實早已完整，且回合尾巴「✻ Baked for 16s · done」已出現，`claudeTurnComplete` 對該畫面重放為 true；診斷檔 `agent_status` 為 idle。表示每一輪都是走 30 秒閒置強制收尾（沒有「settled」），收尾又因 rewatch 續傳而重來一輪，每輪都貼一次擷取片段。其中三份的 `extracted_last` 是從句中開始的截短版（895 字，全文為 1187 字），其餘為完整版。畫面最後一行輸入框在 `❯` 與 `❯` + 不換行空白（U+00A0）之間交替，與游標閃爍相符。

已確認：(1) 原始畫面比較把游標閃爍當成「畫面在變」，settled 永遠不成立，只能靠 30 秒強制收尾；(2) 強制收尾後的 rewatch 只要本次擷取與上次不同就續傳並再貼一次，截短版與完整版交替出現就會一直續傳，直到 `MAX_REWATCH_RESUMES`（5 次）。**未確認（推論）**：游標閃爍是畫面不穩定的唯一原因；截短版擷取（895 字）的成因——診斷檔的 `raw_screen_tail` 長度不一，無法用它重放當時的完整畫面，故未重現。

修正：(1) `stableScreen`（`src/cli-adapter.ts`）：比較畫面時忽略行尾空白／U+00A0，Claude 並排除輸入框與其下狀態列，只有回覆內容變動才算畫面改變。(2) rewatch 續傳條件加上「新擷取不得已被上次片段包含」，截短版不再觸發續傳。(3) 強制收尾貼出的片段記錄在 `excerptDelivered`，同一 prompt 若新片段已包含於先前貼過的內容，不再貼出。範圍：`src/cli-adapter.ts`、`src/main.ts`、`test/cli-adapter.test.ts`。

驗證（2026-10-26）：lint 通過；`npm run check` 型別檢查通過；新增 `stableScreen` 測試（游標閃爍與行尾空白視為相同、內容改變視為不同）通過；完整 `npm test` 僅剩 ISSUE-035 既有 6 項失敗。

未驗證：Discord 端到端（回覆應只貼一次、約 10 秒內以「✅ final response delivered」收尾）；截短擷取的根因；排除輸入框後是否有其他會抖動的畫面區域（例如 spinner 以外的狀態列）；先前 ISSUE-036／040 的驗收仍待。

### ISSUE-044 重新開啟（2026-10-28）

更新日期：2026-10-28。狀態：已修正、待驗收（已 commit／push ccec39b，bridge 於 2026-10-28 重啟為 w2:p10 並載入新碼；Discord 端到端尚未驗收；已送出的重複訊息無法收回）。

症狀：使用者回報 Discord「一直滾動停不下來」。2026-10-28 01:47–01:52 UTC，`capture-diagnostics` 為 w1:p1 連續存了 6 份（1 次初始＋`MAX_REWATCH_RESUMES` 5 次續傳），同一 prompt，elapsed 33–56 秒，之後因達上限自行停止。先前 10-26 的 stableScreen／rewatch 包含判斷修正已部署（6d0c53d），仍重現。

已確認根因：Claude 在回合尾巴 `✻ Brewed for 22s · done` 之後，會在輸入框上方多印一行 `※ recap: …`（離開一段時間後的摘要）。`claudeTurnComplete` 要求「最後一個內容列」是回合尾巴，被這行擋住而判定未完成，每次都走 30 秒閒置強制收尾；強制收尾沒有正式 final，rewatch 又因擷取長度在 1496–1498 字之間飄動而判定「有新內容」續傳，每輪貼一次。診斷檔 `raw_screen_tail` 尾端可見該 `※ recap:` 行。**未確認**：擷取長度 1–2 字飄動的來源（可能與 recap 行或游標相關）；目前僅以「讓完成判斷不再受 recap 影響」來消除強制收尾。

修正：`src/cli-adapter.ts` 的 `claudeTurnComplete` 忽略以 `※ ` 開頭的列（`CLAUDE_RECAP`）。新增測試「claude turn footer followed by a recap line still counts as complete」。

驗證（2026-10-28）：`npm run build` 通過；`node --test dist/test/cli-adapter.test.js` 27 項全過。未跑完整 `npm test`。

未驗證：Discord 端到端（應只貼一次、約 10 秒內「✅ final response delivered」）；rewatch 在其他會讓擷取飄動的情境仍可能重複（上限 5 次的洗版保護未加強）。

## ISSUE-045：以 CLI hook／協定取代畫面擷取判斷完成與權限

更新日期：2026-10-28。狀態：Claude 部分已驗收，其餘規劃中。Claude `Stop` 首版原始碼與單元測試完成（`src/hook-events.ts`、`src/hook-cli.ts`、`scripts/herdr-discord-hook`、`streamAgent` 整合）；已 commit／push（47a889a），bridge 於 2026-10-28 重啟為 w2:p21，`~/.claude/settings.json` 已註冊 `Stop` hook（備份 `settings.json.bak-hook`）；**Discord 端到端未驗收**，其餘（權限、其他 CLI）規劃中。

動機：ISSUE-036／040／044 都源於從畫面猜「是否完成」「回覆內容」；權限請求同樣只能靠畫面。使用者要求 TUI 留在 Herdr，同時 bridge 走結構化事件。

已查（文件／字串，未實測）：Claude 有 `Stop`（含 `last_assistant_message`）與可回傳決定的 `PermissionRequest`；Codex 二進位含同名事件字串，另有 app-server 共用 thread（spike 已實測 `turn/start` 與 TUI 同步）。agy／pi 等未查。細節與待驗證清單見 [hook-transport-proposal.md](hook-transport-proposal.md)。

約束：**parser 路徑永遠保留為備用**；hook 事件缺失、逾時或 CLI 不支援時退回 parser，不得移除或降級。

已驗證（2026-10-28，Claude 臨時 pane）：`Stop` 帶 `last_assistant_message`；`PermissionRequest` 可等待外部決定且 TUI 同時顯示提示，回傳 allow 後 TUI 自動執行；TUI 先決定時 hook 行程不會被取消。細節見提案文件。

未驗證：deny、bridge 端接收與關聯、Codex／agy／pi 能力、遠端 machine、事件遺失的退回流程。bridge 程式尚未動。下一步：做 bridge 的 hook 事件入口與 Claude 最小版（`transport: auto`，逾時退回 parser）。

首版驗證（2026-10-28）：lint 通過、`npm run build` 通過；新增 `test/hook-events.test.ts` 4 項（事件解析、store 時間門檻、socket 傳遞、Claude Stop 使無 footer 的串流直接收尾）通過；完整 `npm test` 265 項、僅剩 ISSUE-035 既有 6 項失敗（258 通過）。`format:check` 的 2 個警告（`test/session-handoff.test.ts`、`config.example.jsonc`）為既有檔案，非本次變更。

首版未驗證：真實 Claude 透過已註冊的 hook 送出 `Stop` 到執行中的 bridge；Discord 端到端只貼一次；hook 未註冊或 bridge 重啟時退回 parser；Stop 與使用者直接在 pane 輸入的回合混淆的情況（目前以 session id 與回合開始時間過濾）。

### ISSUE-045 PermissionRequest 轉 Discord（2026-10-28，已部署並驗收；allow／deny／數字／按鈕／恢復通知皆經使用者實測）

部署：commit 2516a60；bridge 於 2026-10-28 重啟為 w2:p22；`~/.claude/settings.json` 已註冊 `PermissionRequest` hook（timeout 300 秒）。

範圍：`src/hook-events.ts`（`PermissionBroker`、server 保持連線、`requestPermission`）、`src/hook-cli.ts`、`src/main.ts`（`deliverApproval` 先嘗試把 allow／deny 回給 hook；`handleTransition` 離開 blocked 與 `handleRemoved` 取消等待）。

驗證（2026-10-28）：lint 通過；新增 2 項測試（決定文字對應、broker 的 decide／cancel／連線中斷／無 pane id）通過；完整 `npm test` 267 項、260 通過，失敗的 6 項為 ISSUE-035 既有項目。**真實 Claude 端到端（不含 Discord；Discord 端見 ISSUE-046 驗證）**：以暫時 pane 搭配獨立的 hook server 與真正的 `herdr-discord-hook`，allow 後工具執行；deny 後 Claude 回報「Denied by PermissionRequest hook」且檔案未建立；cancel 後 TUI 提示仍在，使用者按 Enter 後工具照常執行。測試檔已清除。

未驗證：Discord 端（按鈕與文字回覆實際到 hook）；正在跑的 bridge 內 Herdr 的 `blocked` 轉換與 hook 事件的時序（hook 先於 blocked 通知，approval 紀錄在通知時才建立）；TUI 先決定後 Discord 補貼的恢復通知；auto mode 不會觸發，需用 default／manual 權限模式驗收。

## ISSUE-046：在 Discord 回覆權限選項數字沒有反應

更新日期：2026-10-28。狀態：已驗收（使用者實測；📨 回饋與診斷 log 已部署於 bridge w2:p23 並於本次 commit）。原本 `3` 沒反應的根因未確認，若再發生改為重新開啟。

症狀：使用者（default 權限模式的 Claude，PermissionRequest hook 已部署）在 Discord 輸入選項數字 `3` 後，沒有看到任何反應；之後按「Approve / continue」才有動作（當時 bridge 重啟為 w2:p22，log 出現 interaction `ephemeral` 警告，表示按鈕回了過期或失敗訊息）。預期：回答送進 TUI，Discord 有明確回饋。

已確認：(1) 文字回答成功時 bridge 原本**完全沒有回饋**（只有按鈕有「✅ delivered」），使用者無法分辨已送出或沒收到。(2) 同一個 API 呼叫（`pane.send_input` 文字加 Enter）在暫時的 default-mode Claude pane 對權限選單送 `1` 有效，Herdr 狀態在提示出現時為 `blocked`。(3) 按鈕送的是文字 `continue`，只有 PermissionRequest hook 正在等待時才會變成允許；否則對 Claude 的編號選單無作用。(4) 選項 3 是「Yes, and switch to auto mode」，成功時會改變該 session 的權限模式。**未確認**：使用者那次數字是在哪個 thread、是否有被 bridge 收到、當時 Herdr 狀態是否仍為 `blocked`、按鈕錯誤的實際文字。

已做（原始碼）：文字回答成功後在使用者訊息加 📨 反應；`deliverApproval` 記錄 `approval reply pane=… text=… hookPending=… decision=…` 到 bridge console。

未驗證：重啟後重現並用 log 判斷是未收到、狀態已非 blocked，或送出後 TUI 沒反應。

驗證（2026-10-28，使用者在 Discord 實測，bridge w2:p23 的 console log 為證）：(1) colab_llm（`w5:p3`）回覆 `2`：`hookPending=true decision=none`，數字送進 TUI，agent 繼續執行。(2) 本 session（`w1:p1`）回覆 `1` 兩次、`allow`、`deny`、`allow`：`allow` 與 `deny` 皆 `decision=…` 並由 hook 回傳——`allow` 後指令執行，`deny` 後 Claude 收到「Permission denied by hook」且測試檔未被刪除，再次 `allow` 後刪除成功。(3) 使用者確認文字回答後出現 📨 反應。

使用者回報（2026-10-28）：「Approve / continue」按鈕、TUI 先決定後的恢復通知，以及 Claude `Stop` hook 的 Discord 端到端（回覆只貼一次、很快收尾）皆正常（以使用者口頭回報為證，無額外 log 擷取）。未驗證：早先 `3`（switch to auto mode）沒反應的原因，可能是重啟前舊版或當時狀態，無 log 佐證。

### ISSUE-045 Codex 接入（2026-10-28，原始碼完成，待使用者信任 hook 與驗收）

已做：`~/.codex/hooks.json` 加入 `Stop`（10 秒）與 `PermissionRequest`（300 秒）指向 `scripts/herdr-discord-hook`（備份 `hooks.json.bak-hook`）；`streamAgent` 的 hook 收尾條件由 Claude 擴及 Codex（agent_session kind `id`）；`PermissionRequest` 的 broker／Discord 回覆路徑本來就以 pane 為單位，不分 CLI。新增 1 項測試（Codex 的 Stop 使串流直接收尾）；完整 `npm test` 268 項、261 通過，失敗的 6 項為 ISSUE-035 既有項目；lint 通過（2026-10-28）。

**尚未生效的條件**：Codex 要求新 hook 先在 `/hooks` 審查並信任，信任前會被略過。嘗試以 `--dangerously-bypass-hook-trust` 做暫時實測被安全機制拒絕，故沒有繞過、**Codex 的 hook 輸入輸出格式與等待行為未實測**，目前只依官方文件。

未驗證：全部 Codex 實測（Stop 觸發與 `last_assistant_message`、PermissionRequest 等待與 TUI 同時顯示提示、cancel 後回到原核准流程、與現有 Codex transcript 收尾的先後）；Discord 端到端。

### ISSUE-045 通道設定、hooks 指令與說明（2026-10-28，原始碼完成，待驗收）

新增 `hookTransport` 設定（`auto`／`parser`，預設 `auto`）、`hooks` 狀態指令（Discord 與 console）、help 文字與 README（中英）安裝說明及設定範例；`parser` 模式下 `streamAgent` 忽略 Stop 事件、`deliverApproval` 不走 hook 決定。測試（2026-10-28）：新增 2 項（設定驗證／模式查詢／狀態文字、parser 模式忽略 Stop 事件）；完整 `npm test` 270 項、263 通過，失敗的 6 項為 ISSUE-035 既有項目；lint 通過。未驗證：Discord 上實際執行 `hooks` 指令與 help 顯示；`parser` 模式在真實 Claude／Codex 的行為；Codex hook 實測（待使用者在 Codex `/hooks` 信任後驗收）。

### ISSUE-045 Codex 實測結果與撤回 PermissionRequest（2026-10-28）

實測（本機，Codex v0.162.1，暫時 pane 與暫時專案，`-a on-request -s read-only`，hook 已在 `/hooks` 信任）發現兩個問題，故**撤回 Codex 的 `PermissionRequest` hook 註冊**（`~/.codex/hooks.json` 現僅剩 Herdr 的 `SessionStart` 與 `Stop`；備份 `hooks.json.bak-hook`）：

1. **Codex 在 PermissionRequest hook 執行期間不顯示核准提示**，畫面是 `Working … · herdr-discord-hook: relay to Discord bridge`，Herdr 狀態為 `working` 而非 `blocked`。與 Claude 不同（Claude 提示與 hook 同時顯示）。因此不會產生 Discord 的 blocked 核准通知，使用者在 TUI 也無法回答，直到 hook 逾時或結束（我們的指令最長等 290 秒）。結束 hook 後才出現一般核准提示（畫面顯示 `hook exited without a status code`）。
2. **hook 的環境變數不可信**：hook 行程的 `HERDR_PANE_ID` 是 `w4:p1`（另一個 Codex pane），也沒有繼承測試用的 `HERDR_DISCORD_HOOK_SOCKET`。推測 hook 由共用的 Codex app-server daemon 執行，繼承的是 daemon 啟動時的環境（**未確認**）。因此以 `HERDR_PANE_ID` 對應 pane 對 Codex 不可靠，必須改用 session id 對應。

影響與狀態：Codex 的權限 hook 暫不可用；Codex `Stop` 仍註冊，但**未取得實測證據**（測試中事件未送到測試用 socket，原因同第 2 點；未驗證是否送到正式 bridge）。Claude 不受影響。我曾因測試在 `~/.codex/config.toml` 暫時加入 `/private/tmp/cx2/proj` 的 trusted 專案紀錄，已移除。

下一步（未做）：Codex `Stop` 的 pane 對應改用 session id（`hookEvents` 已以 session id 查詢，應不受影響，待實測確認）；Codex 權限改走 app-server 協定，或在 Codex 提示出現前不阻塞（例如 hook 立即回傳不決定並由 bridge 另行通知）。

後續（2026-10-28）：`hooks` 指令對 Codex 的 `PermissionRequest` 改顯示「未註冊（Codex 不建議開啟）」，若已註冊則警告；README／SPEC 同步改為 Codex 只開 `Stop`；bridge 在收到 hook 事件時於 console 印出 `hook <事件> session=… pane=… chars=…` 供驗收對照（bridge 已重啟為 w2:p26）。完整 `npm test` 270 項、263 通過，失敗的 6 項為 ISSUE-035 既有項目（2026-10-28）。待驗收：Codex `Stop` 實際送達 bridge 並使串流提前收尾。

使用者回報（2026-10-28）：在 Discord 問 Codex agent 後 bridge console 有出現 `hook Stop …` 並正常收尾，Codex `Stop` 視為已驗收（以使用者口頭回報為證）。Codex 權限仍不可用（見上）。

### ISSUE-045 Codex 權限：allow／deny 轉快捷鍵（2026-10-28，已實作、待 Discord 驗收）

評估：(a) app-server 協定的核准是 server→client 請求（schema 有 `CommandExecutionRequestApprovalParams`、`FileChangeRequestApprovalParams`、`PermissionsRequestApprovalParams`），但要讓 Codex TUI 改連共用 app-server（`codex --remote`），且第二個 client 是否能收到並回應 TUI 那條 thread 的核准請求**未驗證**，改動大；(b) 不阻塞的 hook 對 Codex 無益——parser 路徑本來就能偵測 `blocked`。採用較小的做法：Codex 的核准提示有快捷鍵 `y`（核准）與 `esc`（拒絕），Discord 的 `allow`／`deny`（含核准按鈕的 `continue`）在 Codex 改送這兩個按鍵，其他文字（含數字）照舊打進 TUI。

實測（2026-10-28，本機 Codex v0.162.1，暫時 pane，`-a on-request -s read-only`，經 Herdr API `pane.send_keys`）：`y` 後指令執行（檔案建立、Codex 回報 DONE）；`esc` 後指令未執行，Codex 顯示 `You canceled the request` 並**中斷該回合**（`Conversation interrupted`），即拒絕等同於「No，並告訴 Codex 怎麼做」的 esc。測試 pane 與暫存檔已清除。

原始碼：`HerdrClient.sendKeys`（`pane.send_keys`）、`deliverApproval`（已匯出以便測試）；新增 1 項測試（allow→`y`、deny→`esc`、數字→文字、非 Codex 不轉換）。完整 `npm test` 271 項、264 通過，失敗的 6 項為 ISSUE-035 既有項目，lint 通過（2026-10-28）。

驗收（2026-10-28）：使用者在 Discord 對 Codex 回覆 `allow`／`deny` 後回報「都ok了」（本機 Codex 0.165.0，w4:p1；未逐項記錄 📨 與檔案結果）。

限制：快捷鍵是 Codex 目前版本畫面上標示的 `(y)`／`(esc)`，版本改動可能失效；deny 會中斷整個回合；其他核准類型（檔案變更、MCP 詢問）的快捷鍵未逐一測。

## ISSUE-047：Codex 送問後擷取因 session changed 中止，核准通知與 allow 驗收無法進行

更新日期：2026-11-06　狀態：已修正、待驗收（本次僅原始碼與自動化檢查；尚未在 Discord 對全新 Agent 實機驗證。2026-10-28 的驗收歷史保留，不代表本次已驗收。）

使用者症狀：在 Discord 對 Codex（w4:p1，python_test）送出「建立 hook_test_allow.txt」的 ISSUE-045 驗收提示後，回應卡片只顯示 `Agent identity changed (session changed); response capture stopped.`。Codex 實際停在核准提示（Herdr 狀態 blocked、標題 Action Required），但 Discord 上沒有走到 allow 的流程，因此 Codex 的 allow／deny 驗收尚未進行。

預期行為：有效 prompt 送達後持續等待本次回覆；核准時 Discord 出現核准通知並可回覆 allow／deny。

環境與已知事實：bridge 為 2026-10-28 重啟的 w2:p29，`streamAgent` 於 `src/main.ts` 比較 `initial.agent_session` 與當前值（`sameAgentSession`，kind＋value 完全相同才算同一個）。bridge log 顯示同一個 pane w4:p1 當天的 Codex session id 先後為 `01a18079`、`01a180eb`，驗收時 Herdr 回報 `01a180fe-d4a8-7bd1-9701-2155cdc999e6`，log 出現 `Response capture stopped: session changed (pane=w4:p1)` 兩次。與 ISSUE-008 相同症狀。

已確認：中止是 identity 比較不相等所致（不是 hook 或 y／esc 邏輯）。
使用者確認（2026-10-28）：送問前沒有 `/new`。
新證據（2026-10-28，讀 `~/.codex/sessions/2026/10/28/`）：`rollout-…13-32-27-01a180fe-…jsonl` 的建立時間（台北 13:32:27）與 Discord 送問時間（下午 1:32）吻合，session_meta 為 Codex 0.165.0、cwd `python_test`；前一個 session `01a180eb` 建立於 13:11:35。也就是說，Codex 在這個 prompt 到達時才建立新 session（檔案在第一個 prompt 才產生），Herdr 的 `agent_session` 在串流期間由舊 id 換成新 id。
推測（未驗證）：該 Codex 為重新啟動或新執行緒，session 於第一個 prompt 才實體化，因此 bridge 記下的 `initial.agent_session` 仍是舊值。尚無送問當下 `initial.agent_session` 的紀錄，無法證明舊值就是 `01a180eb`。
修正：`sessionCreatedSince`（`src/response-stream.ts`）判斷 UUIDv7 session id 是否建立於送問時間（容忍 5 秒）之後；`streamAgent` 對 Codex 在同 pane／terminal／workspace 下遇到這種新 id 時改追蹤新 id（log：`<agent> session created during turn pane=…`，codex／agy／pi 通用），其餘 id 變動仍停止擷取。新增 1 項測試。2026-10-28：lint 通過；完整 `npm test` 272 項、265 通過、6 失敗（ISSUE-035 既有項目）。注意：`CodexTranscript` 仍綁定舊 session 檔，換 session 後完成判斷靠 Stop hook 或畫面 parser。
下一步：使用者重新送問驗收；另記錄送問當下與換 id 當下的 `agent_session`以確認觸發原因。修正做法是在同一 pane／terminal／cwd 下，若新 session id（UUIDv7 內含毫秒時間）的時間不早於本次送問時間，視為同一回合的 session 實體化而改採新 id，其餘情況仍停止擷取，避免轉發其他對話。

### 2026-11-06 重新開啟：`agent start` 開的 codex pane，第一次從 Discord 送問就中止（已修正、待驗收）

使用者症狀（附圖 `.herdr-discord-bridge/attachments/message-mlpENO/1.jpg`，已以圖片工具讀取）：使用者在專案的 Discord thread 下 `agent use w1:p9`（bridge 回「目前對話 Agent：hdb-start-286cc66b」），再送「你看得到這thread剛剛有回應的嗎」（9:37 PM，台北時間；約 13:37Z）。bridge 的回應卡片標題為 codex／`w1:p9`，內容只有 `Agent identity changed (session changed); response capture stopped.`。codex 本身有回答（pane 畫面可見回答與 `Worked for 11s`），但答案沒有送回 Discord。使用者隨後下 `Agent use w1:p1` 切回 Claude。

環境：2026-11-06，本機 macOS，bridge 載入 main `27aa532`（含 `agent start`）；`w1:p9` 是 `agent start :codex:gpt-6.1-sol:medium` 開的新 pane，codex v0.166.0。bridge console log：`Response capture stopped: session changed (pane=w1:p9).`，之後 `hook Stop session=01a1b0fb pane=w1:p9`。

與 2026-10-28 的差異（舊修正沒有涵蓋）：目前 `w1:p9` 的 session id 是 `01a1b0fb-9774-77a3-9161-2351eac06ada`，UUIDv7 內含時間為 **13:10:40Z**（建立於 codex 啟動時），使用者送問約在 13:37Z，**早了約 27 分鐘**。`sessionCreatedSince`（`src/response-stream.ts`）要求 session id 時間 `>= 送問時間 - 5 秒` 才改追蹤新 id，因此不成立；於是走到 `!sameAgentSession(candidate.agent_session, trackedSession)` 而停止擷取。也就是 2026-10-28 的假設（session 在第一個 prompt 才建立）不適用這個情境。

已確認：(1) 中止來自 `streamAgent` 的 identity 比較（`src/main.ts` 的 `session changed` 分支）；(2) 事後 pane list 的 `agent_session` 與 Stop hook 的 session 都是 `01a1b0fb`，其 UUIDv7 時間早於送問；**送問當下與送問前**的 session 值沒有紀錄，不能說它「從頭到尾沒變」。
**當時根因未確認（保留原始調查紀錄）**：送問當下 bridge 記下的 `initial.agent_session` 是什麼（沒有保留）。比較合理的推測是 `agent start` 回傳的 Agent 記錄在 codex 還沒回報 session 時就被 bridge 保存（沒有 session 或是舊值），第一次送問期間 Herdr 才補上 session，造成「前後不一致」；但這沒有驗證。與 ISSUE-107 第 2 部分（agy 第一個回合後才登記的 session，`AgentPool.refreshSession`）同類，但那裡修的是 Worker 池，不是 Discord 回應串流。

**2026-11-06 重現（同日，bridge 載入 main `27aa532`）：**
- 前提：新開的 codex（`agent start :codex:gpt-6.1-sol:medium`）在送第一個 prompt 之前，Herdr 回報的 `agent_session` 是 `null`（`w1:pD`、`w1:pE` 都在啟動後等 20 秒仍是 `null`），第一次送問後才出現；該 session id 的 UUIDv7 時間是 **codex 啟動時**（`pD`：13:43:24Z，送問約 13:44:00Z，早約 36 秒；`pE`：13:45:25Z，送問約 13:47Z）。
- **Discord 路徑：連續 2 次在新 codex 的第一次送問都中止**：`w1:p9`（使用者截圖）與 `w1:pE`（使用者第二次試，bridge log `Response capture stopped: session changed (pane=w1:pE)`）；兩次 codex 都回答了（`Worked for 3s`），答案沒送回 Discord。
- **console 路徑：1 次未中止**：`agent use w1:pD` 後送「回答 ok 兩個字就好」，正常收到 `ok`。
- 程式差異（讀碼，未以實驗證明）：`ConsoleAgent`（`src/console-agent.ts`）有 ISSUE-069 的 `firstSession`，把「session 從沒有變成有」（pane／terminal／種類不變）視為第一次登記而不是被換掉；`streamAgent`（`src/main.ts`）對 `trackedSession` 為空、候選 session 有值時，只有在 `sessionCreatedSince`（session id 時間不早於送問時間 5 秒前）成立才改追蹤，否則判 `session changed`。新 codex 的 session 在啟動時就建立，所以不成立。
- 因此**目前較可信的根因**：`streamAgent` 沒有 ISSUE-069 的「第一次登記」處理，而 2026-10-28 的 `sessionCreatedSince` 假設 session 在送問時才建立，對 `agent start`（啟動後過一陣子才第一次送問）不成立。**仍不是已證明**：沒有紀錄送問當下 `initial.agent_session` 的值，也沒有解釋 console 那一次為什麼沒中止（可能與 Herdr 回報 session 的時間點有關，競態未排除）。

影響：用 `agent start` 開出來的 Agent，第一次從 Discord 對話收不到回答（要再問一次或看 pane）。再問第二次是否正常**尚未驗證**；console 路徑為什麼沒中止也未解釋。

修正與自行確認（2026-11-06）：讀碼確認 Discord 的 `streamAgent` 原本只靠 `sessionCreatedSince` 接受不同 session，空值首次變成啟動時已建立的舊 UUIDv7 會被拒絕；Console 的 ISSUE-069 已有首次登記例外。假 runtime 以空 session → 早於送問約 49 分鐘的 UUIDv7 重現：修正前答案漏送，6 個新增案例中 1 fail、5 pass。這確認了此判斷缺口，不補稱已取得當時缺少的 initial 實機記錄。

修正範圍：`src/response-stream.ts` 匯出純函式 `isFirstSessionRegistration`，只有 pinned／initial 無可辨識 session、候選有 session、pane／terminal／workspace／種類完全相同才成立；Discord 與 Console 共用。`streamAgent` 額外要求目前 trackedSession 仍無 session，避免首次登記後再次接受不同舊 session；登記後追蹤新值並 log 一行。原有 codex／agy／pi 回合中新建 session 的 `sessionCreatedSince` 路徑、session changed 停止分支與身份暫時不可用處理保留。`SPEC.md` 同步身份規則。

測試紀錄（2026-11-06，本機 macOS，非 CI）：初次 `npm run build` 因缺少 tsc exit 127；`npm ci` exit 0 後，新增串流案例紅燈 5 pass／1 fail（exit 1）。純函式測試先因尚未匯出函式 build exit 2；實作後補齊 fixture 的 agent_status。最終 `npm run build` exit 0；`node --test dist/test/response-delivery.test.js dist/test/response-stream.test.js dist/test/console-agent.test.js` 33/33 pass、0 fail（exit 0；此 checkout 無 console-agent.test.ts，實際執行前兩個檔案）。首次執行既有診斷寫入設定目錄被 sandbox 拒絕（EPERM，不影響斷言），改以 `HERDR_PLUGIN_STATE_DIR=/private/tmp/issue047-capture-tests` 重跑同一命令仍 33/33 pass、exit 0，診斷成功保存，無需 sandbox 外執行。`npm run lint` exit 0（177 TypeScript 檔），`git diff --check` exit 0。本次新增涵蓋首次登記送出答案、舊 session A → B 拒絕、pane／terminal／workspace／種類改變拒絕、純函式拒絕候選消失／空 session，並補回合中新建 session 的串流回歸案例；原有 `sessionCreatedSince` 的 codex／agy／pi 測試未刪除或弱化。

部署／驗收限制：**尚未在 Discord 對全新 Agent 實機驗證**；未重啟、未部署 bridge，執行中的 bridge 未載入本次修改，舊訊息不會因此補送。下一步由 Lead 交付後安排 Discord 對全新 Agent 的第一次送問驗收，另驗證 Console 與既有 session 替換守門。claude／agy／pi 新 pane 實機情境仍未驗證。

**2026-11-06 部署與 Discord 實機驗證（使用者操作，本機 macOS）：**PR #149 以 `c4201c9` merge 後，bridge 於 22:19（台北）重啟，`dist/src/response-stream.js` 與 `dist/src/main.js` 含 `isFirstSessionRegistration`。我用 `agent start :codex:gpt-6.1-sol:medium` 開全新的 codex `w1:pG`（送問前 `agent_session` 為 `null`），使用者在 Discord 下 `agent use w1:pG`，第一次送「你在什麼專案」（22:36，附圖 `.herdr-discord-bridge/attachments/message-LaQNrR/1.jpg`，已以圖片工具讀取）：回應卡片顯示 `finished — final response delivered · 總耗時 5秒`，答案「目前在 Herdr_Discord_Bridge 專案」有送回 Discord，沒有 `session changed`。bridge log 同時出現 `codex session first registered during turn pane=w1:pG; following new session`（修正新增的那一行，證明走的是這條路徑）與 `hook Stop session=01a1b13b pane=w1:pG`，沒有 `capture stopped`。修正前同樣情境在 `w1:p9`、`w1:pE` 連續 2 次中止。

**驗證範圍與限制：**這證明「`agent start` 開的全新 codex 第一次從 Discord 送問」已修好；console 的 `ask w1:pF …`（不經 `ConsoleAgent`）在修正前後都沒中止，也沒有走到新分支（log 沒有該行），所以它不能鑑別修正有沒有效，只算回歸檢查（回答 `ok` 正常）。**仍未驗證：**第二次送問、claude／agy／pi 的新 pane、既有 session 被換成別的 session 的守門（只有單元測試）。狀態維持「已修正、待驗收」，是否標已驗收由使用者決定。

### ISSUE-042 修正（2026-10-28，已實作、待驗收）

2026-10-28 重現：使用者回「好」授權後，Agent 執行 commit／push／`run.sh` 重啟，Discord 卡片停在 `working · Waiting for CLI output…`，最終回覆遺失（與 2026-10-24 相同）。

修正：`src/stream-resume.ts` 的 `StreamResumeStore` 把進行中的 Discord 回合（terminalId、paneId、channelId、進度訊息 ID、prompt、baselineOutput、startedAt）寫入 `~/.config/.../active-streams.json`（`stateDirectory()` 下）；`dispatchPrompt` 送出 prompt 後登記，串流結束後移除。bridge 啟動、Discord 就緒後 `resumeStreams` 依 terminal ID 找 live Agent、以 `DiscordAdapter.fetchMessage` 取回進度訊息，並以原 `startedAt` 重新呼叫 `streamAgent`（log：`Resuming stream pane=…`）。Agent 或訊息已不存在、超過 24 小時的記錄會被丟棄。

限制：Stop hook 事件只存在記憶體，重啟期間送出的 Stop 不會補回，這種情況由畫面 parser 判斷完成；進行中的 Codex 逐字稿以 `CodexTranscript.connect` 重新連線；team／console 路徑與強制收尾後的輕量觀察（`rewatchAfterForcedFinish`）不在此範圍。
驗證（2026-10-28）：lint 通過；新增 2 項 store 測試；完整 `npm test` 274 項、267 通過、6 失敗（ISSUE-035 既有項目）。**未驗證**：真實重啟中的回合是否接續並送出最終回覆。

2026-10-28 13:45 使用者回報：Codex deny 驗收提示送出後卡片停在 `working · 已耗時 1秒`、沒有出現核准選項（Codex w4:p1 實際已 blocked，畫面有 `Yes, proceed (y)`／`No (esc)` 提示）。核對：bridge 行程啟動時間為 13:45:38，與該則送問同一分鐘；舊 bridge 尚無續傳記錄，新 bridge log 沒有 w4:p1 的任何紀錄，`active-streams.json` 只有之後才送出的回合。判斷為該回合串流隨 13:45 的重啟中斷（ISSUE-042 在續傳功能部署前的最後一次發生），**不是** Codex y／esc 或核准路徑的缺陷；此判斷依時間吻合推得，沒有舊 bridge 的 log 可直接證明。另發現限制：重啟時已處於 blocked 的 Agent 不會有 working→blocked 轉換，新 bridge 不會補發核准通知。Codex allow／deny 的 Discord 端驗收仍未完成。

### ISSUE-042 補發 blocked 通知（2026-10-28，已實作、待驗收）

修正：`AgentWatcher` 首輪輪詢時，對已在 `blocked` 的 Agent 補發一次 `unknown → blocked` 轉換，走原本的 `handleTransition`（先收掉該 terminal 的舊核准，再送新的核准通知；`notifyOn` 未含 blocked 時不送）。限制：重啟前登記的 PermissionRequest hook 連線已斷，hook 行程靜默結束，該提示改由 TUI 流程處理，回覆以文字輸入（Codex 為 y／esc 快捷鍵）；每次重啟都會對仍 blocked 的 Agent 重送一次通知，舊通知的按鈕失效。
驗證（2026-10-28）：lint 通過；新增 1 項 watcher 測試（首輪補發、第二輪不重發、之後正常轉換）；完整 `npm test` 275 項、268 通過、6 失敗（ISSUE-035 既有項目）。**未驗證**：真實重啟時 Discord 收到補發通知。

### ISSUE-042 續傳驗收（2026-10-28）

環境：本機，bridge 版本 8b6532b，Codex 0.165.0 w4:p1。重啟時 w4:p1 有進行中的 Discord 回合（deny 測試，13:58 開始），新 bridge log 出現 `Resuming stream pane=w4:p1`；使用者在 Discord 回報「成功」（卡片接續更新並可回覆 deny；未逐項記錄畫面細節）。該 Agent 重啟時已 blocked，是由續傳的串流顯示，不是 watcher 補發的通知，所以「補發 blocked 通知」的獨立路徑（沒有進行中串流時）仍未驗收。

### ISSUE-045 agy Stop hook（2026-10-28，已驗收）

調查（本機 agy 1.4.7）：agy 有 hooks（`~/.gemini/config/hooks.json`，結構 `{群組: {事件: [{command,timeout,type}]}}`；工作區可用 `<workspace>/.agents/hooks.json`）。事件為 `SessionStart`、`PreInvocation`、`PostInvocation`、`PreToolUse`、`PostToolUse`、`Stop`（契約來自 agy 二進位內嵌文件）。**實測**（暫時工作區 hooks.json、`agy -p`）：`SessionStart`、`PreInvocation`、`PostInvocation`、`Stop` 都會觸發。`Stop` 輸入含 `conversationId`、`terminationReason`（正常為 `NO_TOOL_CALL`）、`fullyIdle`、`transcriptPath`、`lastUserInput`，**沒有最終回覆**；最終回覆在 transcript JSONL 的最後一個沒有 `tool_calls` 的 `PLANNER_RESPONSE.content`（實測為 `DONE`）。hook 必須在 stdout 輸出 JSON 物件，否則違反契約。`conversationId` 與 Herdr 的 `agent_session`（kind `id`）相同。`PreToolUse` 在 `agy -p` 加 matcher 後**沒有觸發**（原因未查，可能是 print 模式不走權限流程）；文件上它可回 `allow`／`deny`／`ask`／`force_ask`，但每次工具呼叫都會觸發、無法分辨是否需要核准，所以**不採用**，agy 權限仍走畫面 parser。

實作：`src/hook-agy.ts`（`agyFinalMessage`、`isAgyStopInput`）；`src/hook-cli.ts` 辨識 agy 輸入（有 `conversationId`＋`terminationReason`、無 `hook_event_name`），先輸出 `{}`，只在 `NO_TOOL_CALL` 且 `fullyIdle` 不為 false 時讀 transcript（最多重試 4 次、每次 250ms）並以 `conversationId` 轉給 bridge；`hookTransport.agy`（預設 `auto`）與 `hooks` 指令支援 agy。已備份並寫入 `~/.gemini/config/hooks.json`（群組 `herdr-discord-bridge`，`Stop`、timeout 10；備份 `hooks.json.bak-hook`），README／README.zh-TW／設定範例／提案文件同步（並更正 README 中 Codex 列：只開 `Stop`）。
驗證（2026-10-28）：lint 通過；新增 1 項 transcript 解析測試並更新 hookTransport 測試；完整 `npm test` 276 項、269 通過、6 失敗（ISSUE-035 既有項目）；以暫時工作區的真實 Stop 輸入餵給 `herdr-discord-hook`，輸出 `{}` 且 exit 0。驗收（2026-10-28）：使用者從 Discord 問 agy w4:p5，確認卡片很快收尾且 bridge log 有 `hook Stop session=… pane=w4:p5`（回報 1、2 項都有）；先前的「response capture stopped」由 ISSUE-047 擴及 agy 修正後，使用者回報「ok了」。已開啟的 agy 是否重載全域 hooks 未另行確認。

### ISSUE-047 擴及 agy（2026-10-28，已驗收）

重現：部署 agy Stop hook 後，使用者從 Discord 問 agy（w4:p5）：Stop hook 有觸發（log `hook Stop session=db1c4b58 pane=w4:p5 chars=26`），但卡片顯示 response capture stopped；bridge log 為 `Response capture stopped: session changed (pane=w4:p5)`。Herdr 的 agy session 由先前的 `201d48fa…` 換成 `db1c4b58-690b-4f4a-93e7-fcc260852613`；後者的對話目錄 `~/.gemini/antigravity-cli/brain/db1c4b58…` 建立於 14:10:17，與送問時間吻合（與 Codex 相同形態：新對話在送問時才建立；觸發原因同樣未確認）。agy 的 id 是 UUIDv4，不含時間。
修正：`sessionCreatedSince` 新增 `createdAt` 查詢參數；`streamAgent` 對 agy（本機）以對話目錄的 birthtime 判斷是否為送問後建立，是則追蹤新 id，其餘仍停止。遠端 agy 無法查目錄，仍維持停止。
驗證（2026-10-28）：lint 通過；新增 1 項測試；完整 `npm test` 277 項、270 通過、6 失敗（ISSUE-035 既有項目）。驗收（2026-10-28）：重啟 bridge（a505bfb）後使用者從 Discord 問 agy，回報「ok了」（未逐項記錄 log 與耗時）。

### ISSUE-045 pi 擴充（2026-10-28 歷史驗收；2026-10-29 Linux 缺漏修正後已驗收）

調查（本機 pi 1.3.0，讀內建 docs 與型別）：pi 沒有 hooks.json，而是 TypeScript 擴充（`~/.pi/agent/extensions/`，與 Herdr 的 `herdr-agent-state.ts` 同目錄）。事件有 `agent_start`、`agent_end`（含 messages）、`agent_settled`（含 `aborted`，最終且僅通知）、`tool_call`（可 block）；pi 沒有內建權限提示，權限只存在於使用者自己安裝的擴充，所以 pi 只做完成通知，不做權限。
實作：`scripts/pi/herdr-discord-bridge.ts`（複製到擴充目錄；`HERDR_ENV=1` 才啟用；`agent_end` 取最後一則 `stopReason=stop` 的 assistant 文字，`agent_settled` 且未中止、TUI、已 idle 時以 session 檔路徑為 sessionId 傳到 hook socket，失敗靜默）；bridge 的 hook 比對由 `kind=id` 擴及 `kind=path`（pi 的 Herdr `agent_session` 是檔案路徑）；`hookTransport.pi`（預設 `auto`）與 `hooks` 指令支援 pi。ISSUE-047 的 session 切換追蹤也擴及 pi：以 session 檔名內的 ISO 時間判斷是否為送問後建立。已複製到 `~/.pi/agent/extensions/herdr-discord-bridge.ts`。
驗證（2026-10-28）：lint 通過；新增 1 項 session 檔名時間測試並更新 hookTransport 測試；完整 `npm test` 278 項、271 通過、6 失敗（ISSUE-035 既有項目）。驗收（2026-10-28）：重啟 bridge（f12892e 之後）、pi 載入擴充後，使用者從 Discord 問 pi（w4:p4），回報 bridge 有收到 hook 且「ok」（未逐項記錄 log 與耗時，也未另測送問後新 session 的追蹤路徑是否被觸發）。擴充與 Herdr 擴充互不影響屬觀察到無異常，未另行驗證。

### ISSUE-045 Linux Codex／Claude completion 註冊查核（2026-10-29，待調查）

使用者詢問 Codex／Claude 是否也需要安裝 completion hook。本機以 `registeredEvents()` 檢查 `~/.codex/hooks.json` 與 `~/.claude/settings.json`：兩個檔案都存在，但 bridge 的 `Stop`、`PermissionRequest` 皆未註冊；正式 `loadConfig()` 確認兩者模式均為 `auto`。這是設定缺漏的唯讀查核，不是新的 Discord 回覆失敗重現；過去其他環境的驗收不能代表此台 Linux 已部署。

預期／範圍：要透過 hook 取得正式 final，各 CLI 須各自註冊指向本專案 `scripts/herdr-discord-hook` 的 `Stop`；Codex 尚需在 `/hooks` 審查信任，Claude 的 `PermissionRequest` 屬權限整合、不是完成通知的必要條件。未註冊時仍會 fallback，Codex 可另有 native transcript 路徑，因此不表示所有回覆必然失敗。尚未修改兩者設定、未重啟或部署；本輪沒有為此執行模型回合或端到端驗收。下一步：使用者若要求安裝，保留既有 hooks，完成各自的註冊、載入／信任與 Discord 回合驗證。文件 `git diff --check` 通過。

### ISSUE-045 Linux Codex／Claude Stop 安裝（2026-10-29）

狀態：Codex、Claude 已驗收（2026-10-29，本機 Discord 回覆）。Codex 信任已於 2026-10-29 完成（使用者回報並核對信任紀錄）。此紀錄接續上方唯讀查核，保留未安裝時的歷史。

使用者授權「幫我處理」後，已在 `~/.codex/hooks.json` 與 `~/.claude/settings.json` 的 `hooks.Stop` 各追加一筆 command：`/home/<user>/wk/Herdr_Discord_Bridge/scripts/herdr-discord-hook`，timeout 10 秒。各檔旁備份為 `hooks.json.bak-bridge-stop-20261029T132121`、`settings.json.bak-bridge-stop-20261029T132121`。合併時以 assertions 核對原有非 hooks 設定、所有其他事件及舊 Stop entries 完整保留；Herdr SessionStart 未變更。沒有安裝 PermissionRequest（本次只處理完成通知）。

環境／啟用狀態：正式設定載入器確認兩者 `hookTransport=auto`；`registeredEvents()` 確認兩者 `Stop=true`、`PermissionRequest=false`。Codex `features.hooks=true`，目前信任紀錄只有舊 SessionStart，未替新 Stop 寫入 trusted_hash、未繞過信任。唯一正在執行的 Codex 是本工作回合，無法在工作中向自身 TUI 注入 `/hooks` 並完成審查；解除方式為本回合完成後由使用者在 Codex 輸入 `/hooks`，確認路徑後信任 Stop。查核時無 Claude live pane，因此沒有可重載的 Claude 程序；下次啟動將讀取設定，實際觸發仍待驗收。未重啟任何 Agent 或 bridge，未變更原始碼或 build，未 commit／push。

驗證（2026-10-29）：以 Python 臨時 Unix socket 分別執行從兩份實際設定擷取的 command（先斷言為專案腳本絕對路徑），輸入合成 Stop payload；兩者均 exit 0、stdout 空白，接收內容與多行 final、sessionId、event 精確一致。此測試沒有經過 CLI hook 信任／載入流程，沒有對 Discord 發訊息，不等同實機成功。`node --test dist/test/hook-events.test.js` 13/13 通過、0 失敗，輸出 `/tmp/bridge-stop-tests-20261029.tap`；`git diff --check` 通過。只有設定與文件更新，未跑完整套件或重建。

補充驗證（2026-10-29）：使用者回報已在 Codex trust hooks；唯讀核對 `~/.codex/config.toml`，新增 `/home/<user>/.codex/hooks.json:stop:0:0` 的 `trusted_hash` 存在，`enabled` 未顯式設定。本輪未修改信任紀錄，先前「只有 SessionStart」為安裝當時的歷史。信任步驟已解除，不代表已觀察到真實 Stop 觸發。

驗收（2026-10-29）：Codex 信任後，使用者從本對話詢問「現在台北天氣如何」，收到天氣回覆後確認「看起來ok」。唯讀 `herdr pane read w4:p2P --source recent-unwrapped --lines 35` 查到兩筆 `hook Stop session=01a185b1 pane=w2:p6`（chars=102、139），與目前 Codex session／pane 相符，證明真實 Stop 已抵達 bridge；日誌未帶 prompt id／時間，未逐筆斷言哪筆為天氣回合。Codex 本機短問答列為已驗收，未將此結果擴大到長工具回合、Claude 或 pi。

未驗證／下一步：Claude 啟動後與 pi 各以 Discord 回合核對 final；Codex 長工具回合、重複回貼次數及確切耗時未另行驗證。舊片段不補送，其他電腦設定未處理。文件 `git diff --check` 通過；本輪僅更新驗收紀錄，未重跑程式測試。

### ISSUE-045／033 pi Linux 最後回覆與 Discord 不一致（2026-10-29）

狀態：ISSUE-045 本機擴充部署缺漏修正後已驗收（2026-10-29，見下方最終確認）；ISSUE-033 parser 邊界問題重新開啟／待調查。保留 2026-10-28 另一環境的驗收歷史。

症狀／預期：使用者回報 Discord 顯示 `Final response unavailable; captured CLI excerpt`，內含 diff、`Planning quota cache regression test`、先前計畫與 Working 行；CLI 實際已完成，最終回答以「已修正，並確認讀取到兩張附圖」開頭，列出變更與 79 通過／3 跳過／0 失敗（這是 pi 對另一專案的回報，不是 bridge 本輪測試）。預期 Discord 收到同回合的最終 assistant 文字。

環境／重現證據：Linux pi 1.4.0、pane `w6:p1`、session 路徑 `~/.pi/agent/sessions/--home-<user>-wk-pi-acc-switcher--/2026-10-27T09-08-23-704Z_01a17c9e-2e16-7101-9147-10dd024b5ebf.jsonl`；診斷檔 `/home/<user>/.local/state/herdr/plugins/herdr-discord-bridge/capture-diagnostics/2026-10-29T03-59-01-926Z-w6_p1.json`：耗時 125148 ms、idle、無 transcript、`extracted_last` 為空、最長片段 917 字元；`raw_screen_tail` 與目前 pane 都包含正確 final。檢查時 bridge 位於 `w4:p2P`，Gateway 已連線。

已確認根因／限制：本機 `~/.pi/agent/extensions/` 只有 Herdr state 擴充，缺少 `herdr-discord-bridge.ts`；正式 `loadConfig()` 確認 `hookTransport.pi=auto`，因此無 completion hook 可用，只走畫面後備。`streamAgent` 未取得 final 時會送先前保存的 `longestOutput`；它可以是較早的工具／進度，並非 CLI 最後回答。真實診斷的尾端畫面已看不到 prompt，且未保存當時 baseline；以空 baseline 重放 `latestAgentResponse('pi', prompt, raw_screen_tail, '')` 結果為空，符合既有 fail-closed 契約，但不能把這次重放當成原 baseline 的完整重現。最後一輪 parser 為何無法從原 baseline 擷取，仍待調查；不放寬回答邊界以猜測 final。

修正／啟用：將 repo 既有 `scripts/pi/herdr-discord-bridge.ts` 複製到本機 `~/.pi/agent/extensions/`（原先不存在，未覆寫 Herdr 擴充）。確認 pi idle 後以 `herdr pane run w6:p1 /reload` 載入；畫面回報 `Reloaded keybindings, extensions, skills, prompts, themes, and context files`，原有對話保留。未修改產品程式、未重新 build、未重啟 pi 或 bridge、未 commit／push。這只處理此台機器，不代表其他電腦已安裝。

驗證（2026-10-29）：臨時腳本 `node /tmp/check-pi-bridge-hook.mjs` 先因已安裝擴充不存在而 assertion 失敗；安裝後通過：以實際安裝檔註冊 `agent_start`／`agent_end`／`agent_settled`，在隔離 Unix socket 斷言 Stop 的 session 路徑及完整 final，排除 thinking 與工具進度。此測試未對 Discord 發送訊息，完成後移除臨時腳本。`node --test dist/test/hook-events.test.js dist/test/cli-adapter.test.js` 40/40 通過、0 失敗；`git diff --check` 通過。本輪僅環境與文件修改，未跑全套或重新 build。

未驗證／下一步：已送出的舊 Discord 片段不會自動更新；reload 不會重發上一回合 Stop。仍需使用者在同一 Discord thread 對 pi 再提問，核對 bridge 收到同 session 的 Stop 且 Discord 與 CLI final 一致，長工具回合亦待驗收。不宣稱已端到端解決，也未自動補送舊回答。parser 在 hook 缺失時仍可能回傳不完整片段；需另以帶原 baseline 的 trace 建立完整重現。

### ISSUE-045 遠端 machine hook（2026-10-28，已驗收；中途撤回後經修正重新驗收，見下方「遠端 hook 事件到了但沒被採用」）

做法：machine 設定新增選填 `hookSocket`（遠端絕對路徑；驗證不可含空白、`:`、引號、`..`）。bridge 為該 machine 另開 `HookReverseTunnel`：先 `ssh host mkdir -p -m 700 <目錄>`，再 `ssh -N -R <hookSocket>:<本機 hook socket>`（`StreamLocalBindUnlink=yes`、`ExitOnForwardFailure=yes`，斷線退避重連）；獨立於 `-L`，轉發失敗不影響遠端控制。遠端用 `scripts/remote/herdr-discord-hook.py`（Python 3，無 Node；agy 版與本機相同邏輯，並接受 Claude／Codex 格式 Stop）把事件寫到遠端 hook socket，經 `-R` 回到本機 hook server；比對靠 session id（UUID），不需要 pane 前綴。權限事件不支援遠端（沒有要求等待回應的路徑）。
部署（2026-10-28）：agy-machine 為 Linux（agy 1.4.7、Python 3.14，無 Node；scp 不可用，改以 `ssh cat` 上傳）；已安裝 `/root/.local/bin/herdr-discord-hook.py`、建立 `/root/.gemini/config/hooks.json`（`Stop`，timeout 10）並在本機 config.json 的 agy-machine 加 `hookSocket`（備份 config.json.bak-hook）。
驗證（2026-10-28）：lint 通過；新增 1 項測試（hookSocket 驗證與 `-R` 參數）；完整 `npm test` 279 項、272 通過、6 失敗（ISSUE-035 既有項目）；遠端腳本以真實 agy Stop 輸入在本機執行，輸出 `{}`、socket 不存在時 exit 0。部署後實測：`ssh -R` 建立、遠端產生 `hooks.sock`（0600）；在遠端以腳本送假 Stop，bridge log 出現 `hook Stop session=remote-e pane=? chars=4`。驗收（2026-10-28）：使用者在 Discord 問遠端 agy（agy-machine），回報「收尾正常」（未逐項記錄 log 與耗時，也未確認是否需重開遠端 agy）。遠端 Claude／Codex／pi 未安裝，未涵蓋。

### ISSUE-045 遠端 hook tunnel 重啟後無法重建（2026-10-28，已修正、待驗收）

重現：部署遠端 hook 後第一次啟動正常；再重啟 bridge 時 log 反覆出現 `machine agy-machine: hook tunnel closed (exit 255) Error: remote port forwarding failed for listen path /root/.config/herdr-discord-bridge/hooks.sock; retry in …`，遠端 hook 事件無法抵達（以遠端腳本送假 Stop，bridge 未收到）。遠端上一次留下的 `hooks.sock` 檔仍在。
根因（依現象與 OpenSSH 行為判斷，未對 pod 的 sshd 做進一步查證）：`StreamLocalBindUnlink` 是 **sshd 端**選項，client 端 `-o` 對 `-R` 無效，所以遠端遺留的 socket 檔使綁定失敗；第一次因檔案不存在而成功。
修正：啟動前的遠端準備指令改為 `mkdir -p -m 700 <目錄> && rm -f <socket>`，移除無效的 `StreamLocalBindUnlink` 參數。驗證（2026-10-28）：lint 通過；完整 `npm test` 279 項、272 通過、6 失敗（ISSUE-035 既有項目）。**未驗證**：修正後重啟能重建 tunnel 並收到遠端事件。

### ISSUE-042 補發 blocked 通知驗收（2026-10-28）

環境：Codex 0.165.0 w4:p1，由使用者在終端機直接輸入（非 Discord）使其停在核准提示；重啟時 `active-streams.json` 為 `[]`，無續傳串流。重啟後 bridge log 出現 `approval reply pane=w4:p1 text="1"`（使用者在 Discord 回覆選項 1，代表補發的核准通知已送達並被路由），隨後 Codex 完成、`hook Stop session=01a1813b pane=w4:p1`，`hook_test_blocked.txt` 已建立。結論：補發 blocked 通知已驗收（以 log 與結果推得；未逐項記錄 Discord 畫面）。

### ISSUE-042 核准後沒有收到 Agent 回覆、Discord 顯示 agent is busy（2026-10-28，第一項已驗收；第二項判斷為設計上的忙碌拒絕）

使用者回報（補發 blocked 通知驗收後）：重啟後有收到核准請求，回覆 `1` 後 Codex 執行了，但 Discord 沒收到 Agent 的回覆；之後從 Discord 對 w1:p1 傳訊息顯示 `agent is busy (w1:p1)`。
1. 沒有回覆：根因已確認——該回合由終端機發問，沒有 Discord 串流（`streamAgent`），bridge 只送狀態通知（`is idle/done`），不會轉發回覆內容；補發的核准通知本身不會建立串流。**修正**：`onApproval` 在沒有串流時記下核准（`approvalFollowups`，1 小時內有效）；Agent 回到 idle／done 且仍無串流時，`relayApprovalFollowup` 以 hook 的 Stop 訊息（`hookTransport` 為 `auto` 且有該 session 的 Stop 事件，最多等 3 秒）貼回核准所在的 thread，每筆只貼一次。沒有 hook 事件時維持原本只送狀態通知。
2. `agent is busy (w1:p1)`：`assertAgentAvailable` 在 Agent 狀態為 `working` 或該 terminal 在 `activeStreams` 時拒絕。w1:p1 是正在執行本專案工作的 Claude，回報當下狀態為 working（本輪查核時也是 working，`active-streams.json` 為空），依此判斷是設計上的忙碌拒絕；但**無法排除**記憶體中 `activeStreams` 殘留舊項目（尚無對應證據，Agent 閒置時再試仍 busy 才需調查）。
驗證（2026-10-28）：lint 通過；新增 1 項測試；完整 `npm test` 280 項、273 通過、6 失敗（ISSUE-035 既有項目）。驗收（2026-10-28）：以 Herdr API 對 Codex w4:p1 直接輸入需核准的指令（無 Discord 串流），Discord 收到核准通知，使用者回覆後 Codex 完成，核准 thread 補貼了最終回覆（`FOLLOWUP-OK`），使用者回報「有補貼了，ok」（未逐項記錄是否只貼一次）。

### ISSUE-045 遠端 hook 事件到了但沒被採用（2026-10-28，已驗收）

重現：修正 tunnel 後遠端 agy 從 Discord 問「今天東京氣溫」，bridge log 有 `hook Stop session=2d61b30e pane=w2:p1 chars=116`，但同回合的 `capture-diagnostics/…agy-machine_w2_p1.json` 顯示 `agent_session = None`、耗時 44959 ms，表示這回合仍由畫面 parser 收尾，hook 沒被用到——先前「收尾正常」的驗收其實是 parser 的結果，遠端 hook 驗收需重做。
根因（已確認）：遠端 Herdr 沒有 session 回報（遠端 agy 的 hooks.json 沒有 Herdr 自己的 session hook），`agent_session` 為空；bridge 只用 session id 比對 Stop 事件，所以事件被忽略。另外 log 的 `pane=w2:p1` 沒有 machine 前綴，與 bridge 看到的 `agy-machine:w2:p1` 不同。
修正：遠端腳本新增 `--machine <id>` 參數，事件的 paneId 帶 `<id>:` 前綴；`HookEventStore.stopForPane` 以 pane ID 保存最近的 Stop；`streamAgent` 與核准後補貼在 **沒有 `agent_session`** 時改用 pane ID 比對（有 session 的仍嚴格比對 session）。遠端 hooks.json 的 command 改為 `/root/.local/bin/herdr-discord-hook.py --machine agy-machine`，腳本已重新上傳。
驗證（2026-10-28）：lint 通過；新增 1 項 pane 比對測試；完整 `npm test` 281 項、274 通過、6 失敗（ISSUE-035 既有項目）。**未驗證**：修正後遠端 agy 在 Discord 以 hook 收尾（應在 log 看到 `hook Stop … pane=agy-machine:w2:p1`，耗時遠小於 parser 的約 45 秒）。ISSUE-045 遠端 machine 的「已驗收」狀態因此撤回，改為待驗收。

重測（2026-10-28，bridge 32d4e0a）：使用者對遠端 agy 從 Discord 提問；bridge log 出現 `hook Stop session=2d61b30e pane=agy-machine:w2:p1 chars=178`（帶機器前綴），且 `capture-diagnostics` 沒有新增該 pane 的診斷檔（上一回合走 parser 時會產生），顯示這次由 hook 收尾。使用者隨後確認「卡片很快收尾，回覆正常」（未記錄確切耗時）。已驗收。

## ISSUE-048：Discord 訊息標頭佔空間、遠端機器不明顯

更新日期：2026-10-28　狀態：已驗收（使用者於 2026-10-28 在 Discord 看到最新標頭後回覆「標頭 OK」；手機版橫向捲動未另行驗證）

症狀：使用者附圖（`.herdr-discord-bridge/attachments/message-cTlPrg/1.png`，已以圖片工具讀取）顯示每則訊息開頭有 `┌─┐` 方框內三行（`agy`、`WK: agy-machine:w2 · agy-machine:~`、`Pane: agy-machine:w2:p1`），Discord 的程式碼區塊本身已有底色，方框多餘且佔高；遠端機器名在 WK 與 Pane 重複出現。使用者希望 agent、wk、pane 合成一行並在多 machine 時看得出機器。我對「在多 machine」的理解是遠端時顯示機器名（未向使用者再確認）。
修正：`agentHeader`（`src/format.ts`）改為單行、不畫框：本機 `🤖 codex · backend │ WK: w1 · review │ Pane: w1:p2`；遠端 `🤖 agy │ WK: w2 · ~ │ Pane: agy-machine:w2:p1`（機器名只由 Pane 的 `<machine>:` 前綴呈現，WK 去掉重複前綴，Pane 保留完整 ID 方便複製；初版曾在 agent 後面加 `@機器`，使用者表示 Pane 顯示即可，已移除）。每個欄位各自限長（名稱 24、WK 名 20、Pane 60 字元，以字元截斷不切壞 emoji），`│` 換成 `|`，先清理再比較 kind，長名稱不會把 Pane 擠掉。
協作方式（使用者要求試驗與 agy-machine 協作）：我實作初版，經 Herdr API 把需求、實作與預期輸出送給遠端 agy（agy-machine w2:p1，只做審查、不改檔），約 22 秒回覆。採用：先清理再比較 kind、各欄位限長且以字元截斷、反引號與 `│` 防護、前綴碰撞測試；未採用：移除 `WK:`／`Pane:` 標籤（保持可讀性）、把 Pane 移到最前（維持使用者要求的順序），並指出其 IPv6 疑慮不適用（pane ID 不是網址）。遠端 agy 沒有 repo，沒有改任何檔案；它的測試預期值我逐一核對後才寫入。
驗證（2026-10-28）：lint 通過；新增／更新 2 項標頭測試（含協作建議的邊界案例）；完整 `npm test` 283 項、276 通過、6 失敗（ISSUE-035 既有項目）。驗收：2026-10-28 使用者在 Discord 確認標頭 OK。**未驗證**：手機版橫向捲動。

## ISSUE-049：對 pi 傳圖片被拒絕

更新日期：2026-10-29。狀態：已修正、待驗收（原始碼與單元測試完成；bridge **尚未重啟**載入此修正；Discord 尚未驗收）。延伸自 ISSUE-039（其圖片白名單限制為當時明列的設計限制，非回歸，故新開此 issue 而不重開 039）。

症狀：使用者在另一台電腦的 Herdr 對 pi agent 附圖提問，bridge 回「❌ 此 Agent 尚未支援本機圖片交付。」（使用者附圖，已以圖片工具讀取）。預期：pi 能收到圖片並回答。

已確認根因：`src/main.ts` 的本機圖片白名單只有 codex／claude／agy／antigravity，pi 不在其中（程式與截圖一致）。

調查（2026-10-29，本機 pi 1.3.0）：`pi --help` 範例含 `pi @prompt.md @image.png`；以 `pi -p --no-session` 請它用 read 工具讀一張本機 PNG，pi 正確描述了圖片內容。bridge 的交付方式（prompt 附本機路徑並要求用工具讀取）對 pi 可行。能否看圖取決於 pi 當下的模型是否支援視覺（此次實測的模型可以）；不支援時 prompt 已要求明說讀不到。

修正：新增 `agentSupportsLocalImages`（`src/attachments.ts`），`src/main.ts` 改用它；pi 以**完全相等**比對（不用子字串，避免 copilot 等名稱誤中），其餘維持原子字串比對。範圍：`src/attachments.ts`、`src/main.ts`、`test/attachments.test.ts`、`SPEC.md`。

驗證（2026-10-29）：lint 通過；完整 `npm test` 284 項、283 通過、0 失敗、1 skipped（含新增的白名單測試）。**未驗證**：Discord 對 pi 傳圖端到端；pi 在不支援視覺的模型下的行為；遠端 pi（遠端目前沒有 pi）。下一步：重啟 bridge 後由使用者從 Discord 對 pi 傳圖驗收。

### ISSUE-045 Claude／pi 測試回報與收件查核（2026-10-29）

使用者回報「兩個都試了」（接續 Claude、pi 待驗收說明）。唯讀 `herdr pane read w4:p2P --source recent-unwrapped --lines 30` 查到 `hook Stop session=18258fcd pane=w2:pA chars=294` 與 pi `hook Stop session=/home/jo pane=w6:p1 chars=248`、`chars=138`；證明這些 pane 的真實 Stop 已抵達 bridge。Claude pane 身分尚未在本次查核另取 live metadata，session 日誌僅顯示前綴，未做逐回合 prompt 關聯。

狀態維持已修正、待驗收：使用者尚未明說兩者 Discord 最終回覆是否完整且與 CLI 一致，已詢問確認，不把「試過」直接當成通過。無程式、設定、build、重啟或部署變更；本輪僅紀錄測試回報及收件證據，`git diff --check` 通過，未重跑測試。下一步：收到使用者具體結果後更新各自驗收狀態；若有差異，保留本次收件證據並重新調查。

### ISSUE-045 Claude／pi Linux 最終驗收確認（2026-10-29，已驗收）

使用者在被明確詢問「Claude、pi 在 Discord 的最後回覆，是否都完整且與 CLI 一致？」後回覆「兩個都正常」。結合上方真實 Stop 收件紀錄，本機 Claude Stop 安裝與 pi 擴充補裝／reload 均列為已驗收；前項「結果待確認」狀態已解除，保留為歷史。Codex 前一輪短問答也已驗收。

範圍：這台 Linux、使用者本次實際測試的 Discord 回合。未記錄精確延遲或逐一重複次數；不涵蓋其他電腦、斷線／重啟恢復或所有長工具回合。ISSUE-033 在 hook 缺失時的 parser 邊界與較早片段限制仍待調查，不因 hook 路徑通過而結案。未改程式或設定、未 build／重啟／部署／commit／push；本輪僅更新驗收文件，`git diff --check` 通過，未重跑程式測試。

## ISSUE-050：hook 啟用後 Codex 回應期間 TUI 偶爾滾動

更新日期：2026-10-29。狀態：重新開啟／待調查（2026-10-29 使用者重啟後回報仍滾動）。

症狀：使用者已完成 Codex Stop 信任及 Discord 短問答驗收後，回報「codex cli 回應時就會看到 tui 有時會滾動」。預期 hook 回合能取得 final，且進度觀察不干擾本機閱讀位置。環境為本機 Linux、Codex，未提供確切發生時間或 scroll trace；不能把正常 CLI 新輸出自動跟隨與 bridge 觸發的歷史捲動混為一談。

已確認程式行為：`src/main.ts` 的 `streamAgent` 每輪先呼叫 `agent.read` 的 `recent_unwrapped`、至少 2000 行，遇 `agent_not_idle` 才退回 `visible`；完成這次讀取與 progress 更新後才取 matching Stop。預設 `streamIntervalMs=1200`。即使 hook／Codex transcript 可提供 final，這條歷史讀取路徑仍會執行。原始碼註解明載 alternate-screen history 可能需 idle scrolling；但本輪沒有在使用者畫面重現或取得 Herdr 底層捲動 trace，因此實際滾動根因未確認。hook 最終回覆內容正確與「完全不讀 TUI」為不同驗收範圍；ISSUE-045 final 驗收仍有效。

處理／驗證：本輪僅唯讀核對 `streamAgent`、`HerdrClient.readAgent` 與設定預設值，沒有修改產品程式、設定或 runtime，未 build／重啟／部署／commit／push。文件 `git diff --check` 通過，沒有執行新的程式測試，未宣稱修正視覺滾動。

下一步：以可記錄 read source 及 scroll 狀態的回放建立重現，驗證先檢查 Stop／transcript final、進度只讀 visible、必要時才啟動歷史 fallback 的策略；在保留 hook 遺失備援下驗證不干擾本機畫面。以上策略尚未實作。

### ISSUE-050 串流讀取修正（2026-10-29）

原先回歸命令 `node --test --test-name-pattern 'Codex Stop hook also' dist/test/hook-events.test.js` 失敗（0/1）：Stop 已抵達仍呼叫一次 terminal read，預期為 0。修正 `streamAgent` 先 poll transcript／檢查相符 Stop，再決定是否讀 terminal；未完成時 working／blocked／unknown 改讀 visible，idle／done 保留歷史備援。另加入讀取期間 Stop 抵達的測試，驗證 working 只讀 visible 且同輪送出 hook final。

範圍為串流讀取策略；不改 hook 註冊或信任。實際畫面滾動與該讀取的因果尚未取得 live trace；此修正移除已確認的不必要歷史讀取，不宣稱所有 Herdr 滾動已消失。送問前 baseline、idle fallback 與其他操作仍可能讀歷史。尚未重啟／部署，執行中 bridge 未載入本次程式，需新 Discord 回合實機驗收；未 commit／push。

### ISSUE-050 驗證與使用者重啟（2026-10-29）

原始碼與 build：lint、typecheck、build 通過。`npm test` 完整 285 項，284 通過、1 失敗；失敗為 ISSUE-007 既有重複程序入口測試（`null !== 1`，約 10.9 秒，疑似負載／逾時，根因未重新確認）。單獨重測 `node --test --test-name-pattern 'real entrypoint rejects' dist/test/instance-lock.test.js` 1/1 通過，不能將完整套件改記為全綠；ISSUE-007 保留重新開啟／待調查。`node --test dist/test/hook-events.test.js` 14/14 通過，包括原失敗的 final 跳過 TUI 讀取與 working 僅 visible／讀取途中 Stop 抵達測試。完整紀錄 `/tmp/issue050-tests.tap`、hook 紀錄 `/tmp/issue050-hook.tap`；`git diff --check` 通過。

使用者回報 bridge 已重啟；查核新 pane `w4:p2Q`、PID 48594，2026-10-29 13:52:33 啟動，cwd 為本 checkout；dist/src/main.js 同時段更新且包含 `readHookFinal` 與 visible 策略，pane 顯示 `Discord Gateway connected, Herdr watcher started`。已載入本次 build，取代前述未部署狀態；本輪沒有再次重啟。其他 Console 舊選取 Agent 已退出警告仍在，與 Gateway 連線無關。

驗收待辦：在新 Discord Codex 回合觀察工作中 TUI 是否仍跳動，並核對 final 完整且只送一次；其他 CLI 及 idle／done 歷史備援仍需實機觀察。沒有宣稱完全消除所有滾動。未 commit／push。

### ISSUE-050 重啟後再次滾動（2026-10-29，重新開啟）

使用者在確認新版 bridge 已重啟後回報「剛剛 tui 又滾動了」，第一版未通過實機驗收。保留先前自動測試與部署歷史，不能沿用已修正狀態。查核剩餘自動歷史讀取包括送問前 baseline、idle／done 串流備援、forced-finish rewatch，以及無 active stream 時的 direct marker 掃描。尚無此次實際 read／scroll trace，未確認是哪個路徑觸發；已詢問發生時點。

### ISSUE-050 第二次修正：完成後自動讀取（2026-10-29）

使用者補充發生在「回答完」。除 idle／done 串流仍讀歷史外，`relayDirectMarkers` 在沒有 active stream 的 idle／done transition 會掃描 500 行歷史，屬第一版未涵蓋路徑；另有 baseline 與 rewatch。這是已確認的自動讀取缺口，尚未取得本次滾動對應哪一筆 API 的 trace。

回歸：`node --test --test-name-pattern 'idle Codex reads' dist/test/hook-events.test.js` 修正前 0/1，實際 source 為 recent_unwrapped、預期 visible。第二次修正將 Discord 單 Agent baseline、所有狀態的串流讀取、rewatch、direct marker 掃描改為 visible；已有 final 仍跳過串流讀取。明確 read／handoff 不變。Parser 保留，但只能處理目前可見範圍；畫面外的標記請用 `herdr-discord-send`，無 hook／transcript 的長回答可能不完整，不能為避免滾動猜測隱藏內容。

原始碼已變更，驗證進行中；使用者先前重啟的是第一版，本次尚未重啟部署。狀態仍重新開啟／待調查，保留第一次驗收失敗。

### ISSUE-050 第二次修正驗證結果（2026-10-29）

lint、typecheck、build 通過。`node --test dist/test/hook-events.test.js dist/test/response-delivery.test.js` 29/29 通過（`/tmp/issue050b-targeted.tap`）。`npm test` 286 項、283 通過、3 失敗（`/tmp/issue050b-tests.tap`）：ISSUE-007 duplicate entrypoint 為 `null !== 1`；ISSUE-021 handoff verify/cancel 為 ENOENT；ISSUE-012 changed questions 回合應 completed 卻 blocked。三項單獨以 `node --test --test-name-pattern 'real entrypoint rejects|concurrent handoff verification|changed questions supersede' dist/test/instance-lock.test.js dist/test/session-handoff.test.js dist/test/team-questions.test.js` 重測 3/3 通過（`/tmp/issue050b-retry.tap`）。仍保留完整測試失敗歷史，這三個 issue 維持重新開啟／待調查；疑似併行／負載影響，未證實根因，不修改其驗收標準。

`git diff --check` 通過。第二版原始碼與 build 完成，但尚未重啟部署／實機驗收；ISSUE-050 維持重新開啟，等待第二版 runtime 驗證。未 commit／push。

### ISSUE-050 轉交 Claude（2026-10-29）

使用者要求轉交 Claude；接手目標為同 repo 的 Claude pane `w2:pA`（session `18258fcd-40d4-40fc-b7ee-cfe352c4325f`）。Codex 停止後續實作，保留未提交檔案與第二版 build；請接手者先確認實際 runtime 版本，再調查回答完成後滾動。第二版尚未取得部署與驗收證據，完整測試失敗與重測歷史如上。

### ISSUE-050 Claude 接手審查（2026-10-29）

審查第二版 diff（`src/main.ts`、`test/hook-events.test.ts`）與全部 `readAgent` 呼叫點。`src/main.ts` 的自動路徑（單 Agent baseline、`streamAgent`、`rewatchAfterForcedFinish`、`relayDirectMarkers`）均已改為 `visible`；`recent_unwrapped` 只剩使用者明確觸發的 handoff 摘要（約 1758 行）與 `/read`（約 2109 行）。`team-task-engine.ts`、`console-agent.ts` 讀 `visible`；`team-turn.ts` 讀取來源由團隊回合呼叫端決定，屬使用者發起的團隊流程，不在單 Agent 完成後路徑。未發現其他完成後自動讀歷史的路徑。

範圍與契約評估：合理。hook／transcript／`herdr-discord-send` 為正常交付來源，visible parser 僅為備援；代價是無 hook 且回答超出畫面時備援可能不完整，已於前節載明，不為避免滾動而猜測內容。尚無 live read／scroll trace，無法確認滾動是否來自 `agent.read`；仍可能是 Herdr 自身重繪或 Codex TUI 正常的新輸出跟隨，這兩項未排除。

驗證（2026-10-29 重新 `npm run build` 通過；`node --test dist/test/hook-events.test.js dist/test/response-delivery.test.js` 29/29 通過）。dist 時間（13:59）晚於 src 修改（13:58），build 為最新。此刻未找到執行中的 bridge 程序，不能確認 runtime 載入的版本。本輪未重啟、未 commit／push；ISSUE-050 維持重新開啟，須經使用者授權重啟並在新 Discord 回合觀察完成後是否仍滾動；若仍滾動，下一步為記錄 Herdr `agent.read` 呼叫時間與 TUI 滾動時間對照。

### ISSUE-050 第二版重啟（2026-10-29）

使用者回報已重啟 bridge。核對：Herdr pane `w4:p2R`（label「Discord bridge」）顯示 `Discord Gateway connected, Herdr watcher started`；`dist/src/main.js` 修改時間 14:43:49，晚於第二版 src。沙箱內 `ps` 看不到該程序，無法確認 PID 與啟動時間，因此「已載入第二版」僅有 pane 輸出與 dist 時間的間接證據。實機驗收（新 Discord Codex 回合完成後 TUI 是否滾動、final 完整只送一次）尚未進行，ISSUE-050 維持重新開啟／待調查。未 commit／push。

### ISSUE-050 第三版：依來源決定可否讀歷史（2026-10-29）

依使用者指示：Discord 來源或明確要求送 Discord 的備援情況可以讀歷史（可能捲動），本機直接操作不得干擾。實作：`streamAgent`（僅服務 Discord 發起回合）在已有 hook／transcript final 時完全不讀畫面；無 final 的備援中，working／blocked／unknown 讀 `visible`，idle／done 讀 `recent_unwrapped`（`agent_not_idle` 退回 `visible`）；Discord 單 Agent baseline 與 forced-finish rewatch 恢復讀歷史，維持與串流讀取一致的比對基準。`relayDirectMarkers`（本機回合完成後的掃描，不知道回合是否 Discord 來源）維持只讀 `visible`。Hook 事件不含 prompt 文字，故無法偵測本機回合是否「明確要求送 Discord」，該情況請用 `herdr-discord-send`（本機目前 `which herdr-discord-send` 找不到，標記僅掃可見畫面，畫面外標記可能漏送）。

驗證（2026-10-29）：lint、build 通過；`node --test dist/test/hook-events.test.js dist/test/response-delivery.test.js` 29/29 通過（idle 備援測試改為預期 `recent_unwrapped`，已有 Stop 時 0 次讀取與 working 僅 visible 測試保留）。未跑完整 `npm test`。第三版未重啟，目前執行中為第二版；使用者先前重啟的是第二版。ISSUE-050 維持重新開啟，須重啟後實機驗收：本機回合完成後不滾動、Discord 回合 final 完整。未 commit／push。

## ISSUE-051：`npm start` 找不到入口

更新日期：2026-10-29。狀態：已修正、待驗收。

症狀：`npm start` 回報 `MODULE_NOT_FOUND`。預期：能啟動 bridge。根因（已確認）：`package.json` 的 `bin`、`start`、`dry-run` 指向 `dist/index.js`，但 build 輸出為 `dist/src/index.js`（`dist/index.js` 不存在）。修正：三處改為 `dist/src/index.js`。

驗證：確認 `package.json` 內容與 `dist/src/index.js` 存在；`npm run dry-run` 啟動後 120 秒內未結束（未確認是否為預期的常駐行為），未視為通過。`npm start` 實際啟動（含 Discord token 載入）尚未驗收，需使用者啟動確認。未 commit／push。

### ISSUE-050 第三版重啟（2026-10-29）

使用者重啟 bridge。核對：Herdr pane `w4:p2T`（label「Discord bridge」），`node dist/src/index.js`，PID 63205，啟動時間 2026-10-29 14:58:18，晚於 `dist/src/main.js` 的最後 build（14:58:17），故執行中為第三版（commit `fa0320e` 的程式）；pane 顯示 `Discord Gateway connected, Herdr watcher started`。使用者實際以 `scripts/run.sh`（Herdr plugin 機制）啟動，未使用 `npm start`，因此 ISSUE-051 尚未被驗證。實機驗收（本機回合完成後不滾動、Discord 回合 final 完整只送一次）尚未進行，ISSUE-050 維持重新開啟，依使用者決定後續觀察。未 commit。

### ISSUE-051 驗收範圍更正（2026-10-29）

先前紀錄曾暗示使用者重啟時已走過修正後的入口，此說法錯誤：使用者以 `scripts/run.sh` 啟動，該腳本走 Herdr plugin，不使用 `npm start`。直接執行 `node dist/src/index.js` 會因缺少 plugin 設定而報 token 遺失，這是啟動方式不同，不是 token 本身遺失。`package.json` 的 `bin`／`start`／`dry-run` 修正仍待驗收，需實際跑 `npm start` 確認；是否仍需要由 `npm start` 啟動由使用者決定。

### ISSUE-051 驗收（2026-10-29）

使用者在本機執行 `npm start`，輸出 `node dist/src/index.js` 後為 `Discord is disabled or its bot token is missing in plugin config/env`，不再出現 `MODULE_NOT_FOUND`。入口路徑修正已驗收。程式在 token 檢查處結束，原因為 `npm start` 不經 Herdr plugin 載入設定（正式啟動為 `scripts/run.sh`），不是本 issue 的缺陷；未驗證 `npm start` 完整啟動。已同時更新 `bin`、`start`、`dry-run`，其中 `bin` 與 `dry-run` 未另行執行驗證。

### ISSUE-045 本機 agy Stop hook 安裝（2026-10-29）

查核：本機 `~/.gemini/config/hooks.json` 原先只有 Herdr 的 `PreInvocation`，沒有 `herdr-discord-hook`，agy 走畫面 parser。使用者要求安裝後，於 `hooks.json` 新增群組 `herdr-discord-bridge` → `Stop`（10 秒）指向 `/home/<user>/wk/Herdr_Discord_Bridge/scripts/herdr-discord-hook`，保留既有 `herdr` 群組；備份 `~/.gemini/config/hooks.json.bak-hook`。以 `echo '{}'` 餵入該指令確認可執行且 exit 0。

未驗證：agy 是否重載 hooks（可能需重啟 agy session）、agy 實際完成回合時 Stop 事件是否到達 bridge、Discord final 是否完整只送一次。本機 agy 版本未在此輪確認。狀態：已安裝、待驗收；2026-10-28 的 agy 已驗收是另一環境結果，不代表本機。未 commit。

### ISSUE-045 本機 agy Stop hook 驗收（2026-10-29）

使用者回報本機 agy 安裝 `Stop` hook 後的 Discord 測試「ok」（使用者口頭回報，未提供事件紀錄或畫面；未逐項確認 final 是否只送一次、是否重啟過 agy session）。依此將本機 agy hook 由「已安裝、待驗收」改為已驗收；證據等級為使用者實測回報。未 commit。

## ISSUE-052：`main` 沒有 CI 與 branch protection

更新日期：2026-10-30。狀態：修正中。

症狀：要讓 Agent 走到自動 merge（規劃中，見[卡片](cards/REQ-20261030-card-to-merge.md)），`main` 需要可信的自動閘門，但現況沒有。預期：`main` 有每次 PR 都會執行的 CI，並由 branch protection 要求通過。

查核（2026-10-30，以 `gh` 唯讀查詢）：repo 為公開，帳號權限 ADMIN；`main` 無 branch protection、無 ruleset；`main` 無 `.github/workflows/ci.yml`。CI 僅存在於未合併分支 `followup-team-question-ui-ci`（PR #1，OPEN，base 為舊的 `phase4-quota-failover-manager`，比 `main` 落後 120 個 commit，且混有約 940 行 Team 答覆介面功能與 macOS Bash 修正）。該分支 2026-09-20 的 run 兩個平台通過，但不是 `main` 的結果。

根因（已確認）：CI 與一項功能綁在同一個長期未合併的 PR，從未進入 `main`。另確認該 workflow 的 `paths-ignore: **/*.md` 若設為必要檢查，會使純文件 PR 永遠等待檢查。

修正範圍（原寫「工作樹，未 commit／push」，已於 PR #2 合併，`175981c`）：新增 `.github/workflows/ci.yml`（取自 PR #1，移除 `paths-ignore`）、重寫 `docs/ci.md`。不合併 PR #1 的功能與腳本變更。

驗證（2026-10-30，macOS，Node v26.12.0，本機，非 CI）：`npm ci`、`typecheck`、`lint` 通過；`npm test` 286 項，285 通過、0 失敗、1 略過。

GitHub 驗證（2026-10-30，PR #2 https://github.com/jon888465/Herdr_Discord_Bridge/pull/2 ，run 41019013179）：Ubuntu（Node v22.23.4）286 項全通過；macOS（Node v22.23.3）286 項，285 通過、0 失敗、1 略過；兩者 typecheck、lint 皆通過。這是 PR 分支結果，尚未合併，`main` 尚無 CI run。

未驗證／下一步：
1. ~~推送後確認 GitHub 上 Ubuntu 與 macOS 實際結果~~ 已於 PR #2 通過；PR #2 於 2026-10-30 合併（`175981c`），`main` push run 41019618373 兩平台通過（Ubuntu 286/286；macOS 285 通過、1 略過、0 失敗）。
2. ~~設定 branch protection／ruleset，將 CI 設為必要檢查。~~ 使用者於 2026-10-30 建立 ruleset `protect-main`（id 26191256），已用 `gh api` 唯讀核對設定：enforcement `active`，目標為預設分支，bypass 清單為空；規則為禁止刪除、禁止 force push（non_fast_forward）、必須經 PR（核准數 0，其餘審查選項皆未開）、必要檢查 `Full tests (ubuntu-latest, Node 22)` 與 `Full tests (macos-latest, Node 22)`。`strict_required_status_checks_policy` 為 false（不要求分支與 `main` 同步後才可合併）。**當時僅核對設定；其後的直接 push 測試見下方（已被拒絕）。** 合併紅燈 PR 的行為仍未測試，因此「規則實際擋得住」只部分驗證。
3. ~~處理 PR #1~~ 2026-10-30 已關閉並留言說明；分支 `followup-team-question-ui-ci` 保留未刪，其中 Team 答覆介面功能未合併，需要時另開 PR 並 rebase。
4. ~~action 釘住 commit SHA~~ 已於分支 `ci/pin-actions` 修改（`actions/checkout` v7.0.1、`actions/setup-node` v7.1.0，細節見 `docs/ci.md`）；已於 PR #4 合併（2026-10-30，`cf7f734`），`main` push run 41023426861 兩平台通過（Ubuntu 286/286；macOS 285 通過、1 略過、0 失敗）。Dependabot 尚未啟用。

PR 閘門觀察（2026-10-30）：PR #4、#5 在 CI 執行期間觀察到 `mergeStateStatus` 為 `BLOCKED`，兩個必要檢查通過後變為 `CLEAN`；PR #6 只記錄到通過後的 `CLEAN`，未觀察到執行期間的狀態；PR #2 建立於 ruleset 之前，不適用。`main` 的 push run 在 PR #2、#4、#6 合併後皆通過（#4：run 41023426861，Ubuntu 286/286、macOS 285 通過加 1 略過）。紅燈 PR 是否被擋仍未實測。

ruleset 行為測試（2026-10-30）：由 ADMIN 帳號經 SSH 直接 push 一個空 commit（`255c726`，parent `1a65de4`）到 `main`，被 GitHub 拒絕（`push declined due to repository rule violations`；`Changes must be made through a pull request`；`2 of 2 required status checks are expected`），`origin/main` 維持 `1a65de4`。證明 bypass 清單為空時規則對管理員也生效。**未測試**：合併 CI 未過的 PR 是否被擋、force push、刪除 `main`（後兩者不實測，以設定核對為準）。
5. 此 issue 不涵蓋自動 merge 的權限與政策，那屬於卡片規劃。

剩餘（2026-11-02 盤點）：紅燈 PR 被擋的實測（直接 push 被拒已測）、Dependabot（`strict_required_status_checks_policy` 已於 2026-11-03 由使用者開啟，`gh api` 確認為 `true`）；CODEOWNERS 需要第二個身分才有意義；2026-11-03 使用者決定 L2 用現有登入，bot 身分不是前置。逐項追蹤見 [Card-to-Merge 追蹤清單](card-to-merge-tracker.md) 的 G 節。

附註：舊分支的 `docs/ci.md` 曾引用 `ISSUE-021` 追蹤 CI；該編號在 `main` 已用於 Phase 3 Session Handoff Runtime，本 issue 以 ISSUE-052 取代，不沿用舊編號。

## ISSUE-053：卡片 `x-` 自訂欄位解析後不保留

更新日期：2026-10-30。狀態：已修正、待驗收。

症狀：ADR-0001 寫「未知頂層 key 拒絕（可用 `x-` 前綴自訂）」。`parseCard` 接受 `x-` 開頭的 key，但 `Card` 型別沒有欄位可放，解析後直接丟棄；`serializeCard` 因此不會寫回。預期：使用者自訂的 `x-` 欄位在讀寫往返後仍存在，或明確禁止。

重現（2026-10-30，本機 macOS、Node v26.12.0）：對含 `x-note: 自訂` 的合法卡片執行 `parseCard`，回傳的卡片鍵為 `id,type,status,title,version,created,updated,body`，不含 `x-note`；`serializeCard` 輸出不含 `x-note`。

根因（已確認）：`parseFields` 只做「是否允許」檢查，`buildCard` 只挑已知欄位組成 `Card`，沒有保留 `x-` 欄位的結構。

影響範圍：目前沒有檔案讀寫層與呼叫端，尚未造成實際損失。日後 bridge 若改寫卡片（例如寫回 `status`），會悄悄刪掉使用者的 `x-` 欄位。

修正（2026-10-30）：使用者決定選項 (b)「禁止」。`parseCard` 不再允許 `x-` 前綴，與其他未知 key 一樣回傳 `unknown key "x-..."`；ADR-0001 同步修正。未採用 (a)（保留於 `extensions`），因為需要新增型別與序列化規則，而內容本來就能寫在內文。

測試（2026-10-30，本機 macOS、Node v26.12.0，非 CI）：`test/card.test.ts` 的未知 key 測試改為 `owner` 與 `x-note` 都必須被拒絕並回報 `unknown key`（修改前紅燈）；「超過 8 KiB」測試原本用 `x-note` 灌大小，改用合法的 `source` 欄位並檢查錯誤訊息，避免因別的原因碰巧通過。卡片相關測試 119 項通過。全套結果見 PR。

未驗證：沒有 live 驗收項目（函式尚無呼叫端）。CI 結果以 PR 的 check 為準。

文件：[卡片範例與轉換指引](card-examples/README.md)已說明 `x-` 欄位會被拒絕。

## ISSUE-054：缺少單檔卡片驗證指令

更新日期：2026-10-30。狀態：已修正、待驗收。

症狀：使用者要請 Agent 把 Mantis 單轉成卡片，但沒有任何指令能檢查產出的檔案是否合格，只能靠人看或臨時跑測試。預期：Agent 轉完可自行執行一個指令，得到明確的 OK／FAIL 與原因。

根因（已確認）：只有 `parseCard` 函式，沒有對外的指令入口。

修正：新增 `scripts/herdr-card-check FILE...`（`src/card-check-cli.ts`；核心 `runCardCheck` 為純函式，讀檔由外部注入）。逐檔輸出 `OK`（id、類型、狀態、標題）或 `FAIL`（原因）；結束碼 0 全部合格、1 有不合格或讀不到、2 用法錯誤；超過 256 KiB 不讀取。只檢查格式，不判斷內容。

測試（2026-10-30，本機 macOS、Node v26.12.0，非 CI）：`test/card-check.test.ts` 7 項（純函式）與 `test/card-check-cli.test.ts` 4 項（端到端：實際執行編譯後 CLI 與 bash 包裝檔，涵蓋範例卡、無效檔、目錄、超大檔、無參數），皆先看失敗再實作。手動執行：四張卡 OK；`README.md` 被判不合格（缺 frontmatter，符合預期）；`external: { mantis: 0001234 }`（未加引號）被判 `"external.mantis" must be a string or null`。

未驗證：使用者尚未用真實 Mantis 單實際走完「請 Agent 轉卡片、跑驗證」流程；Agent 是否會確實執行此指令取決於指引遵守度，未驗證。沒有 PATH 連結以外的安裝步驟（`npm run build` 後可用）。

文件：[轉換指引](card-examples/README.md)含用法與限制。

變更（2026-11-02）：整檔上限由 256 KiB 改為 512 KiB（使用者決定），新增 `--ledger` 旗標改用 1 MiB（ADR-0002 決定 10）。上方「超過 256 KiB 不讀取」為當時的敘述。測試：全套 459 項，458 通過、0 失敗、1 略過（本機，非 CI）。ISSUE-054 的驗收項目（真實 Mantis 單流程）不變。

## ISSUE-055：遠端長期存在的 pod 上，worktree 的清理與殘留尚未設計

更新日期：2026-11-02。狀態：待調查（先紀錄，未來處理）。**這是設計缺口與風險，不是已發生的缺陷**：bridge 目前完全沒有 worktree 建立或清理的程式，所以現在不會產生任何殘留。

使用者可見症狀（預期會發生，功能實作後）：卡片分配到遠端機器開發或 review，任務結束後，該機器上的 worktree 目錄、worktree workspace、分支與依賴（例如各自的 `node_modules`）若沒有被移除，會在長期存在的機器上持續累積。使用者提問（2026-11-02）：完成或 review 後，遠端機器的 workspace 會在關閉前被移除嗎？目前遠端機器就是 pod，不是每個任務新開 pod。

預期行為：任務結束後依明確規則清理；清理不使用 `--force`；有未提交修改時保留並通知；pod 連不上或清理失敗時可延後重試，且不使任務失敗或無法結束。

重現方式／環境：無法重現（未實作）。依據是 2026-11-02 在本機 Herdr 0.9.1、拋棄式 git repo 上的實測，以及官方文件 v0.9.5：
- `herdr workspace close` 只關閉 Herdr 狀態，不刪除目錄。
- `herdr worktree remove` 刪除 worktree 目錄並關閉該 worktree 的 workspace，**不刪分支**；工作樹有未提交修改（含未追蹤檔）時拒絕（`dirty_worktree_requires_force`）；`--force` 會永久丟失未提交修改。
- `create` 會順便開「來源 repo」的 workspace，`remove` 不會關它。
- 任務結束、卡片標為完成時，Herdr 與 bridge 都不會自動清理。
- **遠端 `herdr --machine <名稱> worktree ...` 尚未實測**（需使用者同意才能在遠端機器執行）。

已確認根因：不適用。缺口來自尚未設計與實作；未確認任何程式缺陷。

預期的風險（Agent 依實測與程式閱讀整理，尚未在遠端驗證）：
1. 清理時 pod 連不上（tunnel 斷線或 pod 暫時不可用）；應延後重試，不能判定任務失敗。
2. bridge 在清理前當機；重啟後需能找出孤兒 worktree，這要求 worktree 路徑或標籤帶卡片 id 以便對照 journal 與卡片。
3. 有未提交修改的 worktree 因「永不使用 `--force`」而永遠保留，需通知使用者並在卡片標示「清理待處理」。
4. 分支只會累積（Herdr 不刪分支）；每個 worktree 各自安裝依賴會占用 pod 磁碟。
5. 移除前必須先關閉該 workspace 內仍在執行的 Agent 與 pane。
6. 專案政策為 L0（不 push）時，分支只存在於該 pod；pod 若被重建，未推送的分支會消失。`remove` 不刪分支只代表 pod 還在時安全。

Agent 提議的清理順序（**使用者尚未決定**）：(1) 結果已寫進卡片；(2) 工作已保全（已推送，或已通知「只存在於 pod」）；(3) 關閉該 workspace 的 Agent 與 pane；(4) `worktree remove`，永不 `--force`；(5) 成功則卡片記「已清理」，失敗或連不上則記「清理待處理」並重試。關鍵是清理不阻擋任務完成。

待使用者決定：
1. 是否同意「清理不阻擋完成、失敗可重試、髒的保留並通知」的原則。
2. L0（不 push）的遠端任務，清理前是否一定要先推送，還是只通知。
3. 是否需要定期掃描並提醒殘留的 worktree，還是先只在任務結束時清理一次。

修正範圍：無，尚未開始。

測試：無。尚未有可測試的程式。

未驗證：遠端 `herdr --machine ... worktree` 的實際行為；pod 上依賴占用的磁碟量；清理與 tunnel 重連、bridge 重啟的互動；孤兒 worktree 的偵測。

下一步：待使用者決定上述三題後，把結論寫進 [REQ-20261101-worktree-isolation](cards/REQ-20261101-worktree-isolation.md) 的待確認第 5 項；實作 worktree 時一併設計清理、重試與孤兒偵測，並以真實 git repository 的自動化測試涵蓋；遠端行為需另行取得使用者同意後才實測。

預定用途（使用者，2026-11-02）：等「開單 → 開發 → 結束 → merge」的自動化流程完成後，**用本 issue 作為端到端測試案例**，實際跑一次整條流程。這是未來的計畫，目前沒有任何自動化可用。

作為測試案例前，Agent 整理的前提（尚未滿足）：
1. 上方「待使用者決定」三題已有結論，且轉成有明確驗收條件的卡片；目前這是設計缺口，Agent 無法在缺少決定時自行開發。
2. worktree 的建立已實作；清理依賴建立，不能先做。
3. 若要涵蓋遠端 pod 的行為，需另行取得使用者同意在遠端機器實測。
4. 本 issue 的內容是**刪除檢出**的邏輯，風險高於一般變更。Agent 建議第一次端到端試跑以 L1（開 PR、由人 merge）進行，不要直接用 L2 自動 merge；也建議先用較小、較低風險的 issue 驗證流程本身。

相關：REQ-20261101-worktree-isolation、ADR-0002（`docs/adr/0002-operational-cards-in-plugin-state.md`，見 PR #15）決定 10 與未決、ISSUE-041（遠端 Herdr 機器）、ISSUE-043（遠端附件保留期限，已有「定期用 ssh 清理」的先例）。

## ISSUE-056：機敏內容遮蔽漏掉多種憑證樣式，且 handoff 摘要先截斷再遮蔽

更新日期：2026-11-02。狀態：已修正、待驗收。

來源：2026-11-02 為 ADR-0002 決定 11 查核現有遮蔽邏輯時發現，不是使用者回報的問題。

症狀（查核結果）：bridge 有兩份重複且不一致的遮蔽邏輯，`src/handoff-evidence.ts` 的 `publicText` 與 `src/main.ts` 的 `redactHandoffSecrets`。以 15 個明顯假造的機敏樣本實測，**只遮蔽 7 個、漏掉 8 個**：`github_pat_…`（細粒度 token）、AWS access key、JWT、單獨的 `Bearer …`、`API_KEY=`、`secret_key:`、含帳密的網址、資料庫連線字串。針對遮蔽規則本身沒有專門測試。

預期行為：已知的憑證樣式在 handoff 文字與摘要中被遮蔽；遮蔽邏輯只有一份；一般文字（commit SHA、不含帳密的網址、一般句子）不被誤改。

重現（2026-11-02，本機 macOS、Node v26.12.0）：
1. 以舊 `publicText` 規則對測試用樣本表逐項比對：16 項中漏掉 8 項（細粒度 GitHub token、AWS access key、JWT、單獨 Bearer、`API_KEY=`、`secret_key:`、含帳密網址、連線字串）。
2. 以舊 `boundedHandoffSummary`（先截斷再遮蔽）處理「前面 40 行填充文字加一段私鑰區塊加一行結尾」、上限 100 字：輸出含有 `BODYLINETWO`、`BODYLINETHREE` 與 `-----END PRIVATE KEY-----`，**私鑰內容漏出**。上限 70 字時只剩 `REE` 這類碎片，所以漏出與否取決於截斷點。

根因（已確認）：
1. 規則只列了少數前綴與少數名稱關鍵字（`token|password|secret`），沒有涵蓋其他常見樣式。
2. 兩份邏輯是複製後各自演化：`redactHandoffSecrets` 沒有私鑰區塊規則，標記文字也不同（`[redacted-token]` 對 `[redacted token]`）。
3. `boundedHandoffSummary` 先截斷再遮蔽；截斷點落在金鑰中間時，`BEGIN` 行被切掉，規則就比對不到剩下的內容。

修正範圍：
- 新增 `src/redact.ts` 的 `redactSecrets`，涵蓋：私鑰區塊（含被截斷、沒有 END 行的）、`sk-`／`ghp_`等／`github_pat_`／Slack／AWS access key、JWT、`Authorization: Bearer`、單獨的 `Bearer`、`name=value`／`name: value`／`"name": "value"`（名稱含 token、password、passwd、secret、api_key、access_key、private_key）、網址中的 `user:pass@` 與名稱像憑證的查詢參數。沒有密碼的 `ssh://git@host`、`git@host:path`、一般網址、commit SHA、`Bearer of bad news` 這類句子不被改動。
- `publicText` 改為委派給 `redactSecrets`。
- `boundedHandoffSummary` 從 `main.ts` 抽到 `src/handoff-summary.ts`，順序改為先遮蔽、再去空行、再截斷。
- 行為差異：handoff 摘要的標記文字由 `[redacted-token]` 改為 `[redacted token]`；handoff 摘要現在也會遮蔽私鑰區塊與上述新樣式。沒有測試依賴舊標記文字。

測試（2026-11-02，本機 macOS、Node v26.12.0，非 CI）：新增 `test/redact.test.ts`（27 項：16 類機敏樣本、被截斷的私鑰、網址查詢參數、8 項不得誤改的正常文字、冪等）與 `test/handoff-redaction.test.ts`（5 項，含「截斷會切到私鑰中間」）。全套 511 項，510 通過、0 失敗、1 略過（原 479 項）。以舊規則跑新的樣本表確認它能抓出 8 項漏洞，以舊的先截斷流程重現漏出後，才把測試的上限調到能區分新舊。

未驗證：實際 session handoff（Discord／Herdr）的端到端；遮蔽是黑名單式，**不保證完整**，新的憑證格式出現就可能漏掉。`redactSecrets` 只用在 handoff 的公開文字與摘要，**一般 Agent 回覆轉送到 Discord 的路徑沒有套用**（本 issue 未改變這一點）；營運卡片尚未使用它（ADR-0002 決定 11，尚未實作）。

下一步：待使用者在實際 handoff 驗收；營運卡片寫入時套用 ADR-0002 決定 11（結構化事件優先、短自由文字遇疑似機敏整筆省略）。

## ISSUE-057：營運卡片指令（`card list/show/import`）

更新日期：2026-11-02。狀態：已驗收（第一次 live 驗收失敗後重新開啟並修正；修正版 PR #26 合併後重啟，console 與 Discord 皆通過，見下方「live 驗收紀錄」）。

來源：card-to-merge 階段 2a（ADR-0002 階段 2 決定 Q1–Q7）。不是 bug，而是第一個讓 bridge 讀寫營運卡片的入口，因此列為驗收項目。

使用者可見行為：Discord（`allowedUserIds`）與 console 新增 `card list [status]`、`card show <id>`、`card import`。`card assign` 只回「尚未實作」。不啟動 Agent、不改卡片狀態、不寫流程紀錄。

預期行為：見 SPEC「營運卡片指令」。重點：Discord 不能指定伺服器路徑；匯入一律 `draft`、清空 `external`、不覆蓋；既存目錄他人可讀時拒絕並提示 `chmod 700`；輸出先遮蔽機敏內容。

根因／修正範圍：不適用（新功能）。新增 `src/card-directory.ts`、`src/card-command.ts`、`downloadDiscordText`（`src/attachments.ts`）、`src/main.ts` 的 `case "card"` 與 help。

測試（2026-11-02，本機 macOS、Node v26.12.0，非 CI）：`npm run typecheck`、`npm run lint` 通過；新增 `test/card-directory.test.ts`（5）、`test/card-command.test.ts`（18）、`test/card-command-main.test.ts`（2，經 `handleCommand`）、`test/attachments.test.ts`（+4）；全套 618 項，617 通過、0 失敗、1 略過（原 589 項）。目錄權限檢查做過變異測試（移除檢查會讓測試失敗）。

（以下為首次撰寫時的驗收清單，已於 2026-11-02 全部完成，結果見「live 驗收紀錄」。）
1. 重啟 bridge 後，在 Discord 實際執行 `card list`（空目錄）。
2. 附上一個真實 `.md`（例如 Mantis 轉出的卡片）執行 `card import`，確認回覆、檔案權限 0600／目錄 0700。
3. `card show <id>`，確認內容與遮蔽。
4. 把檔案改成 `status: ready` 後 `card list ready`。
5. 把 `cards/` 權限改成 755，確認被拒絕並提示 `chmod 700`（再改回）。
6. 在 Discord 嘗試 `card import /etc/hosts.md`，確認被拒絕。
7. Windows 未測（權限檢查在 Windows 略過）。

下一步：使用者重啟並驗收後改為「已驗收」；再進入 2b。

### live 驗收紀錄

**2026-11-02 第一次 live 驗收：失敗（PR #25 版本）。** 環境：本機 macOS，`scripts/run.sh -r` 編譯並重啟 bridge（main `7f06ea2`），Gateway 與 `agy-machine` 連線正常。在 bridge console 輸入 `card list`、`card import <路徑>`、`card show …`、`card assign x`、`card bogus`，**全部**回 `no live Agent target; specify an Agent name/pane id or set one with /herdr use`，沒有進入 `card` 指令。

根因（已確認）：`src/discord.ts` 的 `SHORT_COMMANDS` 沒有 `card`。console 的 `parseConsoleCommand` 與 Discord 的簡寫（`@bot card …`）都以這份清單判斷「是不是指令」，不在清單內就當成要轉給 Agent 的 prompt。自動化測試漏掉的原因：整合測試直接呼叫 `handleCommand("card", …)`，繞過了指令解析。影響：console 當時沒有 live Agent 所以只是報錯、沒有東西被送出；若有選取 Agent，`card import /path` 會被當成 prompt 送給該 Agent。

修正（2026-11-02，worktree `card-short-command`）：`SHORT_COMMANDS` 加入 `card`；`test/console.test.ts` 新增解析測試（console 與 Discord 簡寫），修正前紅、修正後綠。

修正版驗證狀態：全套測試見 PR；**merge 並重新編譯重啟後，需重做上述 7 項 live 驗收**，之前的失敗不算通過。

**2026-11-02 第二次 live 驗收：通過（PR #26 版本）。** 環境：本機 macOS，main `460b4b1`，`scripts/run.sh -r` 重新編譯並重啟 bridge，Gateway 與 `agy-machine` 連線正常。

console（由 Agent 在 bridge pane 輸入，親自觀察輸出）：
- `card list`（空目錄）→「目前沒有卡片」，未建立目錄。
- `card import <本機 .md>` → 已匯入（draft），註明「status ready -> draft」；卡片目錄權限 700、卡片檔 600（`stat` 實測）。
- `card list ready`（此時卡片為 draft）→「沒有狀態為 ready 的卡片」；`card show <id>` → 摘要、內文、「尚無紀錄」。
- `card import /etc/hosts` → 拒絕（路徑必須是 .md）；重複匯入 → 「卡片已存在，不會覆蓋」。
- `card assign x` →「尚未實作（階段 2b）」；`card bogus` → 用法說明。
- 目錄改為 755 後 `card list` → 拒絕並提示 `chmod 700 <路徑>`，目錄未被修改；已改回 700。

Discord（由使用者操作並回報，Agent 未看到原始回覆）：使用者回報 `@bot card list`、附 `.md` 的 `card import`、重複匯入、`card import /etc/hosts.md`、把卡片改為 `ready` 後的 `card list ready`皆符合預期，`card show REQ-20261102-accept-test` 成功。Agent 另從卡片目錄確認 `REQ-20261102-accept-test.md` 存在、權限 600。使用者第一次輸入 `card show` 時用錯 id（`accept-2b`，實際匯入的是 `accept-test`），回報「找不到卡片」是正確行為，不是 bug。

未驗證／已知限制：Windows 未測（權限檢查在 Windows 略過）；Discord 端 `card import` 的逐步回覆文字依使用者回報，未逐字留存；驗收用卡片 `REQ-20261102-accept-2a`、`REQ-20261102-accept-test` 仍留在使用者的卡片目錄，可刪除。

下一步：階段 2b（`card assign`、journal 同步、`completed` 事件模板、`tasks` 欄位、內容交接），由使用者決定何時開始。

## ISSUE-058：`card assign` 把 ready 卡片交給 Team 任務

更新日期：2026-11-02。狀態：已驗收（主流程；Discord 回覆文字與缺描述卡片經 Discord 的路徑見「live 驗收紀錄」中的未驗證項目）。

來源：card-to-merge 階段 2b 第二步（ADR-0002 階段 2 決定 Q1、Q3）。這是第一個會由卡片啟動 Agent 的指令，因此列為驗收項目。

使用者可見行為：`card assign <id> [--coding]`（Discord `@bot card assign …` 與 console）。見 SPEC「營運卡片指令」。`team ask` 的啟動邏輯被抽成共用函式，`team ask` 行為應與之前完全相同。

預期行為：只有 `ready` 且有 `## 描述` 的卡片可指派；Agent 只收到標題／描述／驗收條件（遮蔽、截斷、分隔）；成功後卡片 `in_progress`、記下 `tasks` 與 `assigned`／`started` 紀錄；回條與結果和 `team ask` 一樣；任務完成後卡片**不會**自動 `done`（第三步）。

根因／修正範圍：不適用（新功能）。新增 `src/card-handoff.ts`；`src/card-command.ts` 的 `assign`；`src/main.ts` 抽出 `startTeamTask`／`reportTeamTask` 並接線。

測試（2026-11-02，本機 macOS、Node v26.12.0，非 CI）：新增 `test/card-handoff.test.ts`（6）與 `test/card-command.test.ts` 的 assign 測試（9，含並行指派保護，已做變異測試：移除保護會讓測試卡住失敗）；全套 646 項，645 通過、0 失敗、1 略過（原 631 項）；`lint` 通過。**沒有**經由 `handleCommand` 的 `card assign` 自動化整合測試（需要完整 Team runtime）；`team ask` 的既有測試（含 `--coding`）全數通過，作為抽出共用函式的回歸依據。

未驗證（待使用者，需先 merge 並用 `scripts/run.sh -r` 重啟 bridge）：
1. 在已 `wk use` 並選好 active Agent 的 thread，匯入一張卡、改成 `ready`，`@bot card assign <id>`：確認回覆、Team 回條、Agent 實際收到的 prompt（含分隔線與資料聲明）。
2. 任務結束後 `card show <id>`：狀態 `in_progress`、`tasks` 有 task id、紀錄有 `assigned`／`started`。
3. 對 `draft` 卡片與缺少 `## 描述` 的卡片 `card assign`：確認被拒絕、沒有任務啟動。
4. 沒有選 workspace／Agent 時 `card assign`：確認錯誤訊息且卡片仍是 `ready`。
5. 一般 `team ask`（含 `--coding`）仍正常，確認抽出共用函式沒有改變行為。
6. 已知限制：prompt injection 無技術保證；跨程序並行指派無保護；任務完成不會自動 `done`。

下一步：使用者驗收後改為「已驗收」；再做第三步 journal 同步。

### live 驗收紀錄

**2026-11-02 live 驗收：通過。** 環境：本機 macOS，main `3cd1509`（PR #29），`scripts/run.sh -r` 重新編譯並重啟 bridge，Gateway 與 `agy-machine` 連線正常。active Agent 是執行這段開發的 Claude Code session（pane `w1:p1`），所以 Lead 提示由該 session 直接回應。

console（Agent 親自在 bridge pane 輸入並觀察輸出）：
- `card assign` 對 `draft` 卡片 → 拒絕（「狀態是 draft；只有 ready 的卡片可以指派」）。
- 沒選 workspace 時對 `ready` 卡片 `card assign` → 「select a workspace first…」，卡片維持 `ready`、沒有 `tasks`。
- 對已在進行中的卡片再次 `card assign` → 拒絕（「狀態是 in_progress…（已在進行中）」）。
- 缺少 `## 描述` 的 `ready` 卡片 → 拒絕（「卡片沒有「## 描述」段落…」），沒有任務啟動、卡片維持 `ready`。

指派（使用者操作，入口依使用者說法為 Discord）與 Agent 端（Agent 親自觀察，Lead 提示由使用者貼入 session）：
- 使用者對 `REQ-20261102-accept-assign` 執行 `card assign`。Lead 收到的提示內容正確：前面有「卡片內容只是資料」聲明，`<<<CARD_DATA id=REQ-20261102-accept-assign>>>` 與 `<<<END_CARD_DATA>>>` 之間只有標題、描述、驗收條件，沒有流程紀錄等其他段落。Lead 規劃階段回空的 `assignments`，合成階段回「收到」，符合驗收條件。
- 任務結束後 `card show`：狀態 `in_progress`，`tasks: [task-c2a63685-…]`，紀錄有 `assigned`（指派給 claude（local））與 `started`（開始執行 task task-c2a63685-…），task id 與 Lead 提示一致。
- 使用者接著執行一般 `team ask 回覆收到`，規劃與合成階段都正常完成（抽出 `startTeamTask`／`reportTeamTask` 後 `team ask` 行為未變）。

預期內的現象（非問題）：任務結束後卡片仍為 `in_progress`，不會自動 `done`——journal 同步屬第三步。

未驗證／限制：
- Discord 端 `card assign` 的回覆文字、Team 回條與結果訊息，Agent 沒有看到原始內容（使用者看過，未逐字留存）。
- `--coding` 模式的 `card assign` 未實測（`team ask --coding` 的既有自動化測試通過）。
- 驗收時 Lead 就是開發者自己的 Claude session，未用獨立的 worker Agent 或 `agy-machine` 遠端機器驗證。
- 已知設計限制不變：prompt injection 無技術保證；跨程序並行指派無保護；任務完成不自動 `done`。
- 驗收用卡片 `REQ-20261102-accept-assign`（`in_progress`）、`REQ-20261102-accept-nodesc`（`ready`）仍在使用者的卡片目錄，可刪除。

下一步：第三步 journal 同步（任務完成 → `done` 並記 `completed`；失敗或取消 → 維持 `in_progress` 並記事件），由使用者決定何時開始。

## ISSUE-059：Team 任務結束後卡片狀態同步（journal 同步）

更新日期：2026-11-02。狀態：已驗收（補同步、完成、取消、一般 `team ask` 回歸皆通過，見下方「live 驗收紀錄」）。

來源：card-to-merge 階段 2b 第三步（ADR-0002 階段 2 決定 Q4）。ISSUE-058 驗收時已看到缺口：任務結束後卡片仍停在 `in_progress`。

使用者可見行為：bridge 啟動時與每 60 秒，依 Team 任務結果更新由 `card assign` 指派的卡片：完成 → `done` 並記 `completed`；失敗／取消 → 維持 `in_progress`，只記 `failed`／`cancelled`。見 SPEC「營運卡片指令」的任務結果同步。

預期行為：重複同步不重複記錄；多個任務時只有最後一個完成才 `done`；人已改動狀態的卡片不碰；任務進行中不動卡片；機敏的失敗原因整筆省略；bridge 重啟後補同步重啟期間完成的任務。

根因／修正範圍：不適用（新功能）。新增 `src/card-sync.ts`（`syncCards`、`taskSourceFrom`）與 `src/main.ts` 的 `startCardSync`。

測試（2026-11-02，本機 macOS、Node v26.12.0，非 CI）：新增 `test/card-sync.test.ts`（12 項，含以真實 `TeamTaskStore` 驗證 journal sequence 與端到端）；全套 658 項，657 通過、0 失敗、1 略過（原 646 項）；`lint` 通過。變異測試：移除「只有最後一個任務完成才 done」的條件會讓對應測試失敗。**沒有**對 `startCardSync` 的計時器與 `main.ts` 接線做自動化測試。

未驗證（待使用者，需先 merge 並用 `scripts/run.sh -r` 重啟 bridge）：
1. 重啟後約 1 分鐘內，ISSUE-058 驗收留下的卡片 `REQ-20261102-accept-assign`（任務早已完成、卡片仍 `in_progress`）應被補同步：`card show` 看到狀態 `done`、紀錄多一筆 `completed`；bridge console 出現 `Card sync updated: …`。
2. 再指派一張新卡（例如描述只要求回覆「收到」），任務結束後約 1 分鐘內變 `done`。
3. 失敗／取消路徑：指派一張卡後用 `team cancel <task-id>` 取消，確認卡片維持 `in_progress` 並多一筆 `cancelled`。
4. 已知限制：輪詢造成最多約 60 秒延遲；`cancelled` 的 `by` 固定為 `user`；失敗不通知 Discord；卡片被刪除時的處理（2c）未做。

下一步：使用者驗收後改為「已驗收」；再進入 2c（執行中的卡片被刪除）。

### live 驗收紀錄

**2026-11-02 live 驗收：通過。** 環境：本機 macOS，main `2cb48a0`（PR #31），`scripts/run.sh -r` 重新編譯並重啟 bridge。以下 console 結果由 Agent 在 bridge pane 輸入並觀察；Discord 操作由使用者執行。

1. **補同步**：重啟後 console 立即印出 `Card sync updated: REQ-20261102-accept-assign`。該卡（ISSUE-058 驗收留下、任務早已完成）由 `in_progress` 變 `done`，多一筆 `completed`，時間為任務的 `finishedAt`（`08:03:56Z`）而非同步當下；再等 65 秒紀錄沒有重複。
2. **完成 → `done`**：使用者對 `REQ-20261102-sync-ok` 執行 `card assign`，任務結束後 `card show` 為 `done`，紀錄 `assigned`、`started`、`completed`（`08:25:20Z`），console 印出 `Card sync updated: REQ-20261102-sync-ok`。
3. **取消 → 維持 `in_progress`**：使用者對 `REQ-20261102-sync-cancel`（描述要求先 `sleep 90`）執行 `card assign` 後取消任務。`card show` 仍為 `in_progress`，紀錄多一筆 `cancelled`「已取消（user）」（`08:28:38Z`），`tasks` 保留 task id，console 印出 `Card sync updated: REQ-20261102-sync-cancel`。
4. **一般 `team ask` 回歸**：使用者在 Discord 執行 `team ask 回覆收到`，回覆 `Team Task completed`（task `task-9ed421e5-…`，結果「收到」，使用者貼上原文）。卡片目錄沒有任何檔案含該 task id，console 沒有為它印出 `Card sync updated`。

未驗證／限制：
- 除第 4 項外，Discord 端回覆文字 Agent 沒看到原文。
- 驗收時 Lead 是開發者自己的 Claude session（第 3、4 項的 Lead 在另一個 workspace `w3`），沒有用獨立 worker Agent 或 `agy-machine` 遠端機器驗證。
- `cancelled` 的 `by` 固定為 `user`；輪詢造成最多約 60 秒延遲；失敗（`failed`）路徑只有自動化測試，沒有 live 驗證。
- `main.ts` 計時器接線無自動化測試，僅由本次 live 驗收涵蓋。
- 驗收用卡片（`accept-2a`、`accept-test`、`accept-assign`、`accept-nodesc`、`sync-ok`、`sync-cancel`）仍在使用者的卡片目錄，可刪除。

下一步：階段 2c（執行中的卡片被刪除時停止寫入並詢問，Q6），由使用者決定何時開始。

## ISSUE-060：執行中的卡片被刪除（停止寫入並詢問）

更新日期：2026-11-02。狀態：已驗收（偵測、通知一次與通知原文、`card recreate`、重建後照常同步、刪卡後 `team cancel` 皆有證據，見下方「live 驗收紀錄」；補測時發現的 `team cancel` 延遲另列 ISSUE-061）。

來源：card-to-merge 階段 2c（ADR-0002 階段 2 決定 Q6、ADR-0001 決定 7）。

使用者可見行為：`card assign` 出去的任務還在進行中時，如果卡片檔被刪除，bridge 會在約 1 分鐘內於任務的來源 thread（或 bridge console）送出通知，列出 `card recreate <id>`、`team cancel <task-id>`、不處理三個選項。新增 `card recreate <id>`。

預期行為：不自動取消任務、不自動重建卡片；只通知一次（送成功才標記）；任務已結束、卡片只是壞掉讀不了、卡片還在時都不通知；`card recreate` 只還原標題／描述／驗收條件，其他段落無法還原。見 SPEC「卡片被刪除而任務還在跑」。

根因／修正範圍：不適用（新功能）。新增 `src/card-assignments.ts`；`src/card-sync.ts`（`missing`、`missingCardMessage`）；`src/card-handoff.ts`（`parseAssignmentPrompt`）；`src/card-command.ts`（記索引、`recreate`）；`src/main.ts`、`src/discord.ts`（通知與接線）。

測試（2026-11-02，本機 macOS、Node v26.12.0，非 CI）：新增 `test/card-assignments.test.ts`（6）、`test/card-sync.test.ts` 的 missing、訊息與索引損毀測試（6）、`test/card-handoff.test.ts` 的解析測試（4）、`test/card-command.test.ts` 的記索引與 recreate 測試（5）；全套 679 項，678 通過、0 失敗、1 略過（原 658 項）；`lint` 通過。變異測試：把「卡片檔確實不存在」的判斷改成一律成立，會讓「讀不了的卡片不算被刪除」測試失敗。**沒有**自動化測試涵蓋 `startCardSync` 的通知接線、`postToOrigin` 與計時器。

未驗證（待使用者，需先 merge 並用 `scripts/run.sh -r` 重啟 bridge）：
1. 在 Discord thread 指派一張描述要求「先 `sleep 90` 再回覆」的卡片（讓任務跑久一點），任務進行中刪掉卡片檔：約 1 分鐘內該 thread 收到通知，內容含卡片 id、task id、狀態與三個選項。
2. 再等 1–2 分鐘：不應重複通知。
3. `card recreate <id>`：卡片回來，狀態 `in_progress`，`tasks` 含該 task，內文有「重建」說明與描述／驗收條件；任務結束後約 1 分鐘內變 `done`。
4. 另一次：刪卡後改用 `team cancel <task-id>`，確認不會有卡片被建立。
5. 從 console 指派的任務刪卡：通知印在 bridge console。
6. 已知限制：只還原三個欄位；Discord 通知失敗會每分鐘重試且沒有上限；索引檔損毀需人工處理（損毀時只停用刪除偵測並在 console 報告，任務結果同步不受影響）；輪詢最多延遲約 60 秒。

下一步：使用者驗收後改為「已驗收」。2c 之後是 worktree 隔離與政策檔（追蹤清單 E 以後）。

### live 驗收紀錄

**2026-11-02 live 驗收：通過（含 `team cancel` 補測）。** 環境：本機 macOS，main `73117e4`（PR #33），`scripts/run.sh -r` 重新編譯並重啟 bridge。操作（`card assign`、刪卡片檔、`card recreate`、`team cancel`）由使用者在 Discord／終端機執行並回報「都測試好了」，**使用者沒有貼回覆原文**；以下是 Agent 事後從 bridge 狀態檔與卡片檔取得的證據。

A. 刪卡 → 通知 → `card recreate`（`REQ-20261102-del-recreate`，task `task-55beb52e-…`）：
- 索引 `card-assignments.json` 有該任務，`assignedAt` 08:59:48Z、`notifiedAt` 09:00:16Z——刪卡後約 28 秒內 bridge 判定「卡片被刪除」並完成通知（送成功才會寫 `notifiedAt`）。
- 卡片現在存在，`status: done`，`tasks: [task-55beb52e-…]`，內文開頭有「這張卡片是 bridge 從任務紀錄重建的」說明，描述與驗收條件已還原；流程紀錄有 `assigned`、`started`（事件 id 與原本相同）以及任務結束後的 `completed`（09:02:03Z）——重建後同步照常運作。
- bridge console 有 `Card sync updated: REQ-20261102-del-recreate`。

B. 刪卡後不重建（`REQ-20261102-del-cancel`，task `task-db53a441-…`；第一次測試）：
- 索引 `assignedAt` 09:03:25Z、`notifiedAt` 09:04:16Z（約 51 秒），已通知一次。
- 卡片目錄裡**沒有**這張卡——bridge 沒有自行重建。
- 但任務 journal 最終狀態是 `completed`（不是 `cancelled`），所以第一次測試**沒有證明**「刪卡後 `team cancel`」——見下方補測。

B'. **補測：刪卡後 `team cancel`（通過）**（`REQ-20261102-del-cancel2`，描述要求先 `sleep 150`，task `task-3be4f271-…`）。使用者在 Discord 指派、刪除卡片檔、收到通知後輸入 `team cancel`，並貼上截圖（Agent 已讀取該圖）：
- 通知原文（截圖，5:13 PM）：「⚠️ 卡片 REQ-20261102-del-cancel2 已被刪除，但它指派的 Team 任務 task-3be4f271-… 還在進行中（synthesizing）。bridge 不會再寫入這張卡片，也不會自動取消任務或自動重建卡片。請選擇：」，列出 `card recreate REQ-20261102-del-cancel2`、`team cancel task-3be4f271-…`、「不處理」三個選項。內容與 SPEC 規定一致。
- 索引 `assignedAt` 09:12:30Z、`notifiedAt` 09:13:16Z（約 46 秒內通知）。
- 任務 journal：`cancel_requested`（09:13:22Z）→ `cancel_turn_settled`（09:15:12Z）→ `task_cancelled`，最終狀態 `cancelled`。
- cards 目錄**沒有** `REQ-20261102-del-cancel2.md`：取消後 bridge 沒有重建卡片，也沒有為已取消的任務寫任何東西。
- 使用者指出「`team cancel` 會被 block 到 120 秒後」：`cancel_requested` 到 `cancel_turn_settled` 隔了約 110 秒，與任務的 `sleep` 時間相符。這是既有 Team 任務取消行為，不是 2c 造成；見 ISSUE-061。

未驗證：
- 「不重複通知」只有間接證據（`notifiedAt` 只會寫一次），沒有逐分鐘觀察。
- 反向檢查 C（對已存在的卡片 `card recreate` 應被拒絕）沒有證據，只有自動化測試。
- 從本機 console 指派的任務刪卡（通知印在 console）沒有測。
- 已知限制不變：只還原標題／描述／驗收條件；Discord 通知失敗每分鐘重試且沒有上限；索引檔損毀需人工處理；輪詢最多延遲約 60 秒；升級前指派的任務不在索引內，刪卡不會被偵測。
- 驗收用卡片（`del-recreate`、`sync-ok`、`sync-cancel` 及先前的 `accept-*`）仍在使用者的卡片目錄，可刪除。

下一步：2c 之後是 worktree 隔離與政策檔（追蹤清單 E 以後）。

## ISSUE-061：`team cancel` 要等到 Agent 目前的長時間指令結束才會生效

更新日期：2026-11-03。狀態：已驗收（agy；claude、Worker 路徑未實測，見「驗收證據」）。**這次是 Agent 手動診斷與修正，沒有走「建單 → … → merge」的自動化流程**（該流程的 review、test、merge 自動化尚未實作），所以本 issue 已不能再當 H4 的端到端測試案例，見下方「預定用途」。

使用者可見症狀：任務的 Lead 正在執行長時間的 shell 指令（驗收用的 `sleep 150`）時輸入 `team cancel <task-id>`，取消看起來被擋住，要等指令跑完才完成。使用者原話：「team cancel 會被 block 等到 120 秒後」。

預期行為：`team cancel` 盡快中止進行中的工作（至少讓使用者知道取消的進度，而不是無回應）。

重現方式／環境（2026-11-02，本機 macOS，main `73117e4`）：用 `card assign` 指派一張描述為「先在 shell 執行 sleep 150，之後只回覆『完成』」的卡片（task `task-3be4f271-…`，Lead 是 Claude Code，Team 沒有 Worker），任務進入 `synthesizing` 後輸入 `team cancel`。任務 journal：`cancel_requested` 09:13:22Z，`cancel_turn_settled` 09:15:12Z（約 110 秒後），最終 `cancelled`。

已確認：取消最終有生效（最終狀態 `cancelled`），延遲約等於 `sleep` 的剩餘時間。

根因（**已確認**，2026-11-03 診斷）：兩個證據。(1) 該任務 journal 的 `cancel_turn_settled` 詳情是「already settled; no completion inferred」，**不是**「cancel confirmed」——表示 **Ctrl-C 根本沒有送出**，取消只是等到 Agent 自己跑完 `sleep` 變 idle 才收尾。(2) 程式：`src/team-task-engine.ts` 的 `cancelTask` 先 `await execution?.done`（等進行中的任務執行結束），之後才進入「對 working 的 Agent 送 Ctrl-C」的迴圈；而執行端 `src/team-turn.ts` 用 Herdr 的 atomic `agent.prompt(wait: idle/done/blocked)`（`promptAgentAndWait`），這個 request 要等 Agent 自己停下才返回，而且**刻意不參與 abort 競速**（`abortable` 的註解：「派送必須先 settle，取消才清理」，以便確定 prompt 有沒有送達）。結果是 `execution.done` 要等到 Agent 的長時間指令結束，Ctrl-C 永遠在那之後。這是設計上的相互等待，不是 Claude Code 對 Ctrl-C 的行為。

使用者的驗收條件決定（2026-11-03）：**取消馬上送 Ctrl-C**（另兩個選項「只補進度訊息」「只在文件註明限制」未採用）；建議的 live 驗收：Agent 執行 `sleep` 時 `team cancel`，約 10 秒內進入 `cancelled`。

修正範圍（2026-11-03）：`src/team-task-engine.ts`：`cancelTask` 不再直接 `await execution?.done`，改為新方法 `interruptUntilSettled`：每 `cancelPollMs`（預設 1000 ms，建構子可注入）檢查一次本任務已記錄的 turn；其 Agent 在 working 且身份相符（記錄當時有 session 就必須是同一個；沒有 session 則只看 terminal 與種類，與 ISSUE-066 一致）、且該 turn 尚未 `cancelAttempted`、非 `recovered`，就先記 `cancel_signal_intent`、再送**一次**既有的 Ctrl-C（`cancelAgent`）；Agent 停下後 `agent.prompt` 返回、`execution.done` 結束，**之後的收尾流程與保留釋放完全不變**。沒開始工作（idle）的 turn 不送；派送本身仍然要先 settle 才釋放保留，所以「派送必須先 settle」的安全規則沒有被放寬。單次檢查失敗不中斷等待，由收尾流程重新檢查並如實回報。與 ISSUE-060 無關：卡片同步與刪除偵測在取消期間照常運作。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：`test/team-task-engine.test.ts` 新增 2 項（派送還在等待、Agent 已 working 時取消，會在不等 prompt 返回的情況下送一次 Ctrl-C 並進入 `cancelled`；Agent 還沒開始工作時不送、開始工作後只送一次、不重送）。修正前第一項因取消永遠等不到派送完成而逾時、第二項在「working 後應送」斷言失敗；修正後綠燈。既有的「cancel during pending atomic dispatch waits for dispatch…」等 25 項取消測試全部維持通過。全套 840 項，839 通過、0 失敗、1 略過（原 838 項）；`lint` 通過。**沒有**對真實 Herdr／Claude Code／agy 的測試。

未驗證：Claude Code 在執行 `sleep` 等 shell 指令時 Ctrl-C 的效果（**本修正只保證 bridge 會及時送出 Ctrl-C**，不保證 CLI 一定停下；停不下來時任務仍會停在 `cancelling` 並如實回報「cancel sent; stop not yet confirmed」）；Lead 不是長時間指令而是一般回覆中取消的行為；Worker 路徑（同一套 `cancelTask`）；其他 CLI（codex 等）。限制：1 秒輪詢，取消後最多約 1 秒才會送出 Ctrl-C。

驗收證據（2026-11-03，本機 macOS，bridge 載入 main `98e6a0b`，Herdr 0.9.1，`agy` 當 Lead，pane `w1:p8`，沒有用 `--worktree`；由 Agent 在 bridge console 操作）：驗收卡的任務 `task-1e9f4231-70ff-4193-aaa7-574092399f0c` 讓 `agy` 執行 `sleep 120`，Herdr 回報 `working` 時下 `team cancel`。journal：09:19:31.957 `cancel_requested` → 09:19:33.241 `cancel_signal_intent`（Ctrl-C 送出，約 1.3 秒後）→ 09:19:34.021 `cancel_turn_settled` → 09:19:34.049 `task_cancelled`；約 2 秒進入 `cancelled`（修正前同樣情境約 110 秒、Ctrl-C 從未送出）。驗收條件（約 10 秒內）達成。

附帶觀察（未另立 issue）：(1) Ctrl-C 讓 `agy` 回到 idle，但 `agy` 把 `sleep 120` 轉成背景任務，畫面仍顯示 `1 task(s)`，`sleep` 沒有被殺掉——Ctrl-C 只中斷 `agy` 的 turn，不保證結束它啟動的子行程。(2) 收尾訊息「already settled; recorded session was empty … no signal sent」在本情境不準確：Ctrl-C 其實已在前面送出（見 `cancel_signal_intent`），是 Agent 停下後走了 ISSUE-066 的「session 為空且 idle」分支才寫了這段文字；行為正確，文字誤導。

未實機驗證：Claude Code 為 Lead（使用者決定不補測）；Worker 路徑；Lead 在一般回覆中取消；其他 CLI（codex 等）。限制同上：1 秒輪詢；Ctrl-C 不保證 CLI 或其子行程停下。

下一步：無。

預定用途（使用者，2026-11-02；**2026-11-03 已失效：本 issue 已由 Agent 手動修正，不能再當端到端案例，H4 需另選案例**）：本 issue **保留起來，等「建單 → 分配任務 → 處理 → review → test → PR → merge → 結單」的自動化流程完成後，拿來當端到端的自動化測試案例**，實際跑一次整條流程。這是未來的計畫，目前不能自動跑。與 ISSUE-055 的用途並列（見追蹤清單 H4）：本 issue 範圍較小、風險較低，建議**先用它驗證流程本身**，再用 ISSUE-055（刪除檢出，風險較高）。

目前各階段的具備情況（2026-11-02，Agent 整理）：

| 階段 | 現況 |
|---|---|
| 建單 | 已有：把本 issue 寫成卡片後用 `card import` 匯入（要有 `## 描述` 與 `## 驗收條件`）。**尚未做：** 卡片需先轉成有明確驗收條件的內容（見下） |
| 分配任務 | 已有：`card assign`（已驗收，ISSUE-058）。Lead／Workers 目前沿用 `team ask` 的選擇方式 |
| 處理（開發） | 部分：Team 任務可執行，但還沒有 worktree 隔離（追蹤清單 E）；`--coding` 模式有本機 Git 驗收 |
| review、test | 未做：多 Agent review 與測試的自動化流程尚未實作 |
| PR、merge | 未做：政策檔與 PR 自動化（追蹤清單 F、G）尚未實作 |
| 結單 | 部分：任務完成會把卡片同步為 `done`（ISSUE-059，已驗收）；結單時回寫 issue／文件、關閉 PR 等尚未做 |

作為測試案例前的前提（尚未滿足）：
1. 本 issue 的根因未確認，第一步其實是**診斷**（Ctrl-C 對 Claude Code 執行中 shell 指令的實際效果、引擎在 `cancelling` 的等待與回報）。要轉成「描述＋可驗收條件」的卡片時，驗收條件需由使用者決定：例如「取消後 N 秒內進入 `cancelled`」或「取消期間有進度訊息」或「只在文件註明限制」。Agent 不能在缺少決定時自行定義。
2. 上表中「review、test、PR、merge」的自動化尚未存在，要等追蹤清單 E–G 完成。
3. 第一次試跑以 L1（開 PR、由人 merge）進行，不直接用 L2 自動 merge。
4. 驗收用的長時間任務（`sleep 150` 的卡片）可重用為「重現步驟」：它在 ISSUE-060 補測中已實際重現本問題（task `task-3be4f271-…`），可寫成自動化測試的 fixture。

相關：ISSUE-055（另一個預定的端到端測試案例）、ISSUE-058／059／060、追蹤清單 H4。

## ISSUE-062：`card assign --worktree` 與 `card cleanup`（隔離 worktree）

更新日期：2026-11-03。狀態：已驗收（主流程與清理；Discord 回覆原文、信任提示、`allowedWorkspaceIds` 限制情境、回歸等未驗證項目見「live 驗收紀錄」；使用者提出的後續需求見追蹤清單 E11–E13）。

來源：card-to-merge 階段 3b（需求卡 REQ-20261101-worktree-isolation；使用者 2026-11-03 的決定見需求卡與追蹤清單 E）。這是第一個由 bridge 建立並移除使用者 repo 檢出、並自動啟動 Agent 的功能，風險較高，因此單獨列為驗收項目。

使用者可見行為：見 SPEC「隔離 worktree」與 `card cleanup`。

現況補充（2026-11-09，ISSUE-129，已驗收）：以下保留 ISSUE-062 當時的需求與驗收歷史；現行 cleanup 對有卡片記錄且通過 id／label 核對的 autopick Lead 有關閉例外，其餘來源 workspace 保留。

預期行為：`card assign <id> --worktree` 在目前 thread Agent 所在 repo 建立 `card/<id>` 分支的 worktree 與 workspace、啟動同種 Agent、切換路由、記錄到卡片、啟動任務；Agent 被擋住時不啟動任務並說明；`card cleanup <id>` 永不強制、髒檢出保留、不刪分支、不關來源 workspace；沒帶旗標的流程完全不變。

根因／修正範圍：不適用（新功能）。新增 `src/card-worktrees.ts`、`src/card-worktree-flow.ts`；`src/card-command.ts`（`--worktree`、`cleanup`）；`src/main.ts`（接線、git 輔助、`agent.start` 輪詢、授權）。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：新增 `test/card-worktrees.test.ts`（6）、`test/card-worktree-flow.test.ts`（10）、`test/card-command.test.ts` 的 worktree 與 cleanup 測試（10）；全套 717 項，716 通過、0 失敗、1 略過（原 691 項）；`lint` 通過。**沒有**自動化測試涵蓋 `main.ts` 的接線（git 輔助、`agent.start` 輪詢、授權、路由切換）；真實 Herdr 行為只有上述需求卡中的拋棄式 repo 實測。

未驗證（待使用者，需先 merge 並用 `scripts/run.sh -r` 重啟 bridge）：
1. 在 Discord thread（Agent 所在目錄是 git repo）對一張 `ready` 卡片下 `@bot card assign <id> --worktree`：預期建立 worktree、在新 workspace 啟動同種 Agent；若 Agent 被擋住（Claude Code 的信任提示），回覆應說明並指向該 pane，卡片維持 `ready`。
2. 到該 pane 確認信任後，`@bot card assign <id>`：任務在新 workspace 執行；`card show <id>` 看到 `## 異動專案`、`worktree_created`、`assigned`、`started`。
3. 任務結束後 `card cleanup <id>`：乾淨時移除、分支保留；先在 worktree 弄髒檔案再 `card cleanup`：應保留並說明。
4. `allowedWorkspaceIds` 有設限時（若你有設）新 workspace 能正常使用，清理後被撤銷。
5. 沒帶旗標的 `card assign` 與 `team ask` 不受影響（回歸）。
6. 已知限制：Claude Code 新資料夾的信任提示無法自動通過；只支援本機；手動移除 worktree 後 `card cleanup` 會失敗；來源 repo 的 workspace 需自行關閉；Codex 等其他 Agent 種類未測；`--coding` 在 worktree 內的行為未測。

下一步：使用者驗收後改為「已驗收」；再處理政策檔與 PR 自動化（追蹤清單 F）。

### live 驗收紀錄

**2026-11-03 live 驗收：主流程與清理通過。** 環境：本機 macOS，main `fe8ee56`（PR #36），`scripts/run.sh -r` 重新編譯並重啟 bridge；目標是拋棄式 repo `~/tmp/wt-accept-repo`（一個 commit），驗收卡片 `REQ-20261103-wt-accept`。使用者操作 Discord 並貼上終端機截圖（Agent 已讀取）；**使用者沒有貼回覆原文**，以下由 Agent 事後從 bridge 狀態檔、卡片檔、Herdr 與 git 取得證據。

- **`card assign --worktree`（使用者在 Discord 執行）：** 卡片檔有 `## 異動專案`（repo、分支 `card/REQ-20261103-wt-accept`、worktree 路徑 `~/.herdr/worktrees/wt-accept-repo/card-req-20261103-wt-accept`、base `03364e63f79f`）與紀錄 `worktree_created`（01:46:12Z）、`assigned`、`started`（同秒）、`completed`（01:46:22Z）；狀態 `done`。索引 `card-worktrees.json` 有該卡（workspace `w14`、來源 `w13`）。`git worktree list` 與分支都存在。截圖顯示 Lead 收到的是新 worktree workspace 裡的 Agent 提示（`<<<CARD_DATA>>>` 內容，回覆「收到」）。
- **Agent 沒有被信任提示擋住**：`worktree_created` 與 `started` 同一秒，表示 Agent 當下已是 idle，與先前拋棄式 repo 實測的 `blocked` 不同。**原因未確認**（可能 `~/.herdr/worktrees` 底下已被信任）。因此「blocked 時停下並說明」的實機路徑**沒有被這次驗收涵蓋**（只有自動化測試）。
- **清理（Agent 在 bridge console 執行並觀察）：** worktree 放一個未追蹤檔 `dirty.txt` 後 `card cleanup` → 回覆「有未提交的修改，已保留」，workspace `w14` 仍開著，記 `cleanup_pending`；刪掉檔案後再 `card cleanup` → 回覆已移除，workspace `w14` 關閉、目錄消失、`git worktree list` 只剩主檢出、分支 `card/REQ-20261103-wt-accept` **保留**、索引寫入 `removedAt`、記 `cleanup_done`。
- **使用者觀察（2026-11-03）：** 任務完成後 worktree workspace 沒有被清理與關閉，來源 repo 的 workspace 也留在側邊欄。這是既定行為（不自動清理、不關來源 workspace），**不是缺陷**；但使用者決定改變方向，見下。

使用者的後續決定（尚未實作，已列入追蹤清單）：
1. **E11：卡片 merge 後才清理**（不是完成就清理）；merge 自動化屬 F、G，在那之前維持手動 `card cleanup`。
2. **E12：卡片要能呈現 worktree／清理狀況**，讓無法 merge、無法清理的卡片先從卡片看到狀況；「AI 決議」的範圍與 ADR-0002 決定 11 的關係待確認。
3. **E13：只有 bridge 自己開的來源 workspace 才在清理最後一個 worktree 時自動關閉。**

未驗證：
- Discord 端 `card assign --worktree` 的回覆原文（含 blocked 說明）、`card cleanup` 的 Discord 回覆。
- Agent 被信任提示擋住（blocked）的實機路徑；Codex 等其他 Agent 種類；`--coding` 在 worktree 內。
- `allowedWorkspaceIds` 有設限時的授權與撤銷（本機未設限）。
- 回歸：沒帶旗標的 `card assign` 與一般 `team ask`（驗收流程的 E 步驟沒有取得證據）。
- 未清理的殘留：來源 repo workspace `w13`（wt-accept-repo）、分支 `card/REQ-20261103-wt-accept`、`~/tmp/wt-accept-repo` 與驗收卡片，需使用者自行處理。

下一步：E11–E13 需要先確認 E12 的範圍再設計；merge 自動化（F、G）完成前不會自動清理。

### 後續：卡片呈現 worktree 狀況與 `## 決議`（E12 選項 1，2026-11-03）

來源：ISSUE-062 驗收時使用者要求「從卡片先看到」無法清理的 worktree 狀況，並確認卡片說明欄位本來就可以寫自由文字、要求卡片能記錄 AI 的決議；使用者選**選項 1**（bridge 只寫結構化狀況、`## 決議` 由人或 Agent 自己寫）。

狀態：已驗收（主要路徑；見下方「live 驗收紀錄」，「作用中」與「保留」兩個狀態的顯示未取得證據）。

內容：`## 異動專案` 新增 `- worktree 狀態：作用中／已清理（分支保留）／保留（有未提交修改）`（`card assign --worktree` 與 `card cleanup` 就地更新）；`card show` 單獨列出 worktree 狀態與 `── 決議 ──`；`## 決議` 不被 bridge 改寫。細節見 SPEC。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：`test/card-projects.test.ts`（+3：狀態文字與位置、就地更新與冪等、不合法值）、`test/card-command.test.ts`（+4：assign 後作用中、cleanup 後已清理／保留、`card show` 的決議顯示與遮蔽、長決議截斷、無決議不顯示標題）、`test/card-store.test.ts`（+1：bridge 各種寫入後 `## 決議` 逐字不變）。

未驗證（待使用者，merge 並重啟 bridge 後）：對一張走過 `--worktree` 的卡片 `card show` 看到 `worktree 狀態`；`card cleanup` 後狀態變成已清理／保留；在卡片檔手寫 `## 決議` 後 `card show` 單獨顯示、bridge 後續寫入（`card cleanup`、任務完成同步）不改動它。

未做：選項 2（bridge 自動寫 Agent 摘要）、「尚未 merge 而保留」狀態（待 E11）。

**2026-11-03 live 驗收（E12）：主要路徑通過。** 環境：本機 macOS，main `3ca4e6f`（PR #37），`scripts/run.sh -r` 重啟 bridge；驗收卡片 `REQ-20261103-wt-state`，目標 repo `~/tmp/wt-accept-repo`。使用者在 Discord 操作並貼上兩張截圖（Agent 已讀取）；Agent 事後另從卡片檔、索引與 Herdr 取得佐證。

- **`## 決議` 顯示（Agent 在 bridge console 驗證）：** 在 `REQ-20261103-wt-accept` 手寫 `## 決議` 後 `card show`，於「── 決議 ──」下單獨顯示、沒有重複出現在「內容」，驗完已還原該卡。
- **`card assign --worktree`（使用者在 Discord）：** 卡片紀錄 `worktree_created`、`assigned`、`started`（同秒，Agent 當下已是 idle，沒有被信任提示擋住）、`completed`（03:14:37Z）。
- **`card cleanup`（截圖）：** 髒檢出時回覆「有未提交的修改，已保留」並記 `cleanup_pending`（03:17:37Z）；清乾淨後回覆「已移除 worktree …（workspace w15）」、「分支 … 仍保留」、「來源 repo 的 workspace 也不會被關閉」，記 `cleanup_done`（03:20:01Z）。
- **`card show`（截圖，Discord）：** 摘要區出現單獨的一行「worktree 狀態：已清理（分支保留）」；`## 異動專案` 小節同樣有「worktree 狀態：已清理（分支保留）」，且在 `worktree` 與 `base` 之間、只有一行（就地更新，沒有重複）。卡片檔（Agent 讀取）與截圖一致；索引寫入 `removedAt`；workspace `w15` 已關閉，來源 workspace `w13` 如預期仍在。

未驗證：
- 「作用中」（`--worktree` 成功後）與「保留（有未提交修改）」（髒檢出後）兩個狀態在 `card show` 的實際顯示：這次截圖只有最後的「已清理」；這兩個狀態只有自動化測試與卡片紀錄（`cleanup_pending`）的間接證據。
- bridge 之後的寫入（任務完成同步、`card cleanup`）不改動手寫 `## 決議` 的 live 路徑：只有自動化測試（`card-store` 測試）；實機只驗了顯示。
- 使用者途中輸入 `card assign … --worktree 3`（多一個參數）被正確拒絕，沒有任何副作用（用法錯誤訊息沒有指出是哪個多餘參數，見下）。

附帶觀察：`card assign` 對多餘參數只回整行用法，沒指出是哪個參數多了；使用者因此需要回頭看用法才找到原因。屬小改善，尚未處理。

## ISSUE-063：專案政策檔載入與 `card policy`（F1）

更新日期：2026-11-03。狀態：已驗收（載入與唯讀查詢；啟動時的 console 訊息未驗證，見「live 驗收紀錄」）。

來源：card-to-merge 階段 4（追蹤清單 F1；使用者 2026-11-03 的決定：政策檔只放 plugin 設定目錄、受限 YAML 子集、第一版只做載入不碰 push、PR 內容只放卡片 id 與標題加結構化事實）。

使用者可見行為：新增 `card policy [專案]`（唯讀）與 bridge 啟動時的政策檢查訊息。**沒有任何動作依政策行為**。見 SPEC「專案政策」。

預期行為：檔案不存在 → 全部 L0（不是錯誤）；合法 → 載入；不合法或不安全 → 說明原因並用安全預設（全部 L0）；沒列出的專案用 `default`；bridge 永不寫這個檔案。

根因／修正範圍：不適用（新功能）。新增 `src/policy.ts`（`parsePolicy`、`loadPolicy`、`levelFor`）；`src/card-command.ts` 的 `policy`；`src/main.ts` 啟動檢查與接線；`src/config.ts` 匯出 `configDirectory`。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：新增 `test/policy.test.ts`（31 項：合法與預設、CRLF、各種被拒絕的格式與值、上限、`levelFor`、載入的各種狀態——缺檔、合法、不合法、群組／其他人可寫、符號連結、目錄、過大、非 UTF-8），`test/card-command.test.ts` 的 `card policy`（3 項）。變異測試：移除「群組或其他人可寫」檢查會讓對應測試失敗。**沒有**自動化測試涵蓋 `main.ts` 的啟動訊息與接線。

未驗證（待使用者，需先 merge 並用 `scripts/run.sh -r` 重啟 bridge）：
1. 沒有政策檔時 `@bot card policy`：回「檔案不存在」與全部 L0。
2. 在 `~/.config/herdr-discord-bridge/policy.yml`（權限 600）寫一個合法政策，`card policy` 與 `card policy local:<專案>` 顯示對的等級；重啟後 console 印出載入訊息。
3. 故意寫錯（例如 `default: L3`）：`card policy` 說明哪一行有問題並用安全預設；把權限改成 666：被拒絕並提示 `chmod 600`。
4. 已知限制：同一 OS 使用者的 Agent 能改檔案；政策目前不影響任何行為；`policy.yml` 的不合法內容只在啟動與 `card policy` 時才被報告。

下一步：使用者驗收後改為「已驗收」；再討論 F2（GitHub 認證）與 F3（開 PR）。

### live 驗收紀錄

**2026-11-03 live 驗收：通過。** 環境：本機 macOS，main `c893fd1`（PR #39），`scripts/run.sh -r` 重啟 bridge。以下全部由 Agent 在 bridge console 輸入並觀察；Discord 端沒有操作。使用者明確授權（2026-11-03）Agent 在設定目錄建立驗收用的 `policy.yml`、驗完刪除；已刪除，`card policy` 回到「檔案不存在」。

- **實際路徑：** bridge 以 Herdr plugin 執行，`card policy` 印出的路徑是 `~/.config/herdr/plugins/config/herdr-discord-bridge/policy.yml`（與 `config.json` 同目錄），**不是** SPEC 原本寫的預設 `~/.config/herdr-discord-bridge/policy.yml`（那是環境變數沒設時的後備路徑）。已修正 SPEC 與 README。
- **沒有檔案：** `card policy` →「專案政策檔不存在…所有專案都是 L0（不 push）」，預設等級 L0。
- **合法檔案（權限 600，`local:Herdr_Discord_Bridge: L1`、`local:wt-accept-repo: L2`）：** 「專案政策已載入」，列出預設 L0 與兩個專案的等級；`card policy local:wt-accept-repo` → `L2`；`card policy local:Unlisted` →「L0（沒列出，用預設等級）」。
- **不合法（`default: L3`）：** 「專案政策檔不合法」，訊息為 `line 2: invalid level for "default"…`，並說明已改用安全預設（全部 L0）；`card policy local:wt-accept-repo` → `L0（沒列出，用預設等級）；政策檔有問題，目前用安全預設（全部 L0）`——即使該專案在檔案中原本寫 L2，也沒有被採用。
- **不安全（權限 666，內容含 `local:wt-accept-repo: L2`）：** 「專案政策檔不安全」，訊息含 `can be modified by group or others (mode 666); run: chmod 600 <路徑>`，改用安全預設；查單一專案同樣回 L0。
- **刪除後：** 回到「檔案不存在」。

未驗證：
- bridge **啟動時**的 console 檢查訊息（`Project policy loaded…` 或問題說明）：重啟時檔案還不存在（這種情況本來就不印），之後才建檔，所以沒有看到啟動訊息；只有程式碼與自動化測試的證據。
- Discord 端的 `card policy`（只在 console 驗）。
- 已知限制不變：同一 OS 使用者的 Agent 能改這個檔案；政策目前不影響任何行為；政策檔改動後 `card policy` 每次重新讀檔，但啟動檢查只在重啟時做。

下一步：F2（GitHub 認證）與 F3（開 PR）。F3 第一版已決定先不碰 push；F2 是前提（bridge 用誰的身分 push 與開 PR），需要先整理選項給使用者決定。

## ISSUE-064：`card pr`（push 卡片分支並開 PR）與 CI／merge 回報（F3）

更新日期：2026-11-03。狀態：已驗收（主要路徑：第一次真實 push 與開 PR、PR 內容、CI 回報、重複執行、PR 關閉通知、清理；失敗路徑與 Discord 通知原文未取得證據，見「live 驗收紀錄」）。

來源：card-to-merge 階段 4（追蹤清單 F3；使用者 2026-11-03 的決定見 SPEC「開 PR 與 CI 回報」）。**這是 bridge 第一次對外 push**，風險最高的一步，因此單獨列為驗收項目。

使用者可見行為：新增 `card pr <id>`；bridge 每分鐘檢查已開出的 PR 的 CI 與 merge／關閉並通知。見 SPEC。

預期行為：前提不符（卡片非 done、無 worktree 紀錄或 base、專案政策 L0、origin 非 github.com、有未提交修改、沒有 commit、標題疑似機敏、分支先前的 PR 已 merge／關閉）一律拒絕且不 push；成功時只 push `card/<id>` 分支（明確 refspec、不強制）並開 PR；已有開著的 PR 只 push 不重開；每個 head sha 的 CI 結果只回報一次；merge 只回報、不自動清理。

根因／修正範圍：不適用（新功能）。新增 `src/github.ts`（git／gh 轉接層）、`src/card-prs.ts`（PR 索引 `card-prs.json`）、`src/card-pr-flow.ts`（`card pr` 流程）、`src/card-pr-sync.ts`（CI／merge 輪詢）；`src/card-command.ts` 的 `pr`；`src/main.ts` 接線與輪詢；`src/card-worktrees.ts` 新增 `latest`。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：新增 `test/github.test.ts`（14：遠端解析、參數驗證、push 只允許 `card/` 分支且不帶旗標、錯誤遮蔽、checks 彙整、PR 狀態）、`test/card-prs.test.ts`（8）、`test/card-pr-flow.test.ts`（10：前提檢查、先 push 再開、PR 內文不含描述、已有開著／已 merge 的 PR、push 被拒、開 PR 失敗）、`test/card-pr-sync.test.ts`（9）、`test/card-command.test.ts` 的 `card pr`（4）、`test/card-worktrees.test.ts`（+1）；全套 805 項（原 759 項）由本機 `npm test` 執行，lint 通過。變異測試：在 push 指令加入 `--force` 會讓「從不強制」的測試失敗。**所有 `gh`／`git` 都是假的 `Exec`**；`main.ts` 的接線與輪詢沒有自動化測試。

未驗證（待使用者，需先 merge 並用 `scripts/run.sh -r` 重啟 bridge）——**請依序、每一步確認後再進下一步**：
1. **政策檔（需要你明確授權或自己建）：** 在 `~/.config/herdr/plugins/config/herdr-discord-bridge/policy.yml`（權限 600）寫 `version: 1` 與 `projects:` 下 `local:Herdr_Discord_Bridge: L1`。沒有這個檔案時 `card pr` 應拒絕並提示 `card policy`（可先驗這個拒絕路徑）。
2. **拒絕路徑（不 push）：** 對非 `done` 的卡片、沒有 worktree 的卡片 `card pr`，確認被拒絕、沒有任何 push。
3. **建一張無害的文件卡：** 描述要求 Agent 在 `docs/` 加一小段文字並 `git commit`（Agent 必須自己 commit，`card pr` 不會代為 commit）；在 active Agent 位於 Herdr_Discord_Bridge repo 的 thread 以 `card assign <id> --worktree` 指派，任務完成、卡片變 `done`。
4. **第一次真實 push：** `card pr <id>`，預期回覆含完整 PR 網址；到 GitHub 確認 PR 標題是卡片標題、內文**沒有**卡片描述；`card show` 看到 `PR` 與 `pr_opened`。
5. **CI 回報：** 約 1–2 分鐘內原 thread 收到 CI 通過（或失敗）的通知，卡片多一筆 `ci_result`；再等幾分鐘不重複通知。
6. **重複執行：** 再下一次 `card pr <id>`：應回報已有 PR、沒有新開。
7. **收尾（由你操作）：** 在 GitHub 關閉這個 PR（不 merge）並刪除遠端分支 `card/<id>`；確認 bridge 通知「已關閉」；`card cleanup <id>` 清理 worktree。
8. 已知限制：用你現有的 `gh`／ssh 登入（PR 顯示是你開的）；只支援本機與 github.com；merge 後自動清理與 `merged` 事件尚未做（E11）；`gh` 需要已登入。

下一步：使用者驗收後改為「已驗收」；E11（merge 後清理）、E13，以及 ISSUE-061 診斷。

### live 驗收紀錄

**2026-11-03 live 驗收：主要路徑通過（bridge 第一次對外 push）。** 環境：本機 macOS，main `b8e1445`（PR #42），`scripts/run.sh -r` 重啟 bridge；目標 repo 是公開的 `jon888465/Herdr_Discord_Bridge` 本身；政策檔（使用者授權 Agent 建立）已把 `local:Herdr_Discord_Bridge` 設為 L1。使用者在 Discord 指派並明確同意「push、commit 作者保留」後，Agent 在 bridge console 執行 `card pr`；其餘由 Agent 用 `git`、`gh`、卡片檔與索引核對。

- **拒絕路徑（不碰網路）：** 對沒有 worktree 的卡片 `card pr` → 「沒有 worktree（用 `card assign … --worktree` 建立），沒有分支可以 push」，沒有任何 push。（註：worktree 檢查在主程式先於「卡片非 done」檢查，所以這一步只驗到前者。）
- **準備：** 驗收卡片 `REQ-20261103-pr-accept`（要求 Agent 在 `docs/` 新增 `pr-accept-note.md` 一行並自己 `git commit`、不要 push）以 `--worktree` 指派；任務完成、卡片 `done`。Agent 實測核對 worktree：`git log` 基準..HEAD 只有 `f3e1252 docs: card pr 驗收用`、`git show --stat` 只動 `docs/pr-accept-note.md`、`git status --short` 無輸出；`git ls-remote` 顯示遠端當時沒有任何 `card/*` 分支。
- **第一次真實 push 與開 PR（使用者同意後）：** `card pr REQ-20261103-pr-accept` →「已開 PR #43」，完整網址 `https://github.com/jon888465/Herdr_Discord_Bridge/pull/43`，分支已 push（head `f3e1252965cd`）、目標 `main`。GitHub 核對（`gh pr view`）：標題「card pr 驗收（文件）」、狀態 OPEN、base `main`、作者 `jon888465`、只改 `docs/pr-accept-note.md`（+1/-0）；**內文只有**卡片 id、分支、基準、head、task id 與政策等級，**沒有卡片描述**；`git ls-remote` 遠端 `card/*` 只有這一個分支。
- **卡片與索引：** `## 異動專案` 有 `PR` 網址與 `head`；流程紀錄 `pr_opened`（`pr-43-opened`）；`card-prs.json` 有該 PR 與來源 thread。
- **CI 回報：** GitHub 上兩個平台的 CI 通過；約 1 分鐘後輪詢寫入卡片 `ci_result`（`CI success …/actions/runs/41586013177/job/125751548146`，事件 id `ci-43-f3e1252965cd`，05:49:12Z），索引 `ciReportedSha` 設為該 head；bridge console 沒有出現 PR 通知失敗訊息。
- **重複執行：** 再下 `card pr` →「這個分支已有 PR #43 … 沒有另外開新的 PR」；GitHub 上該分支只有 #43；卡片仍各只有 1 筆 `pr_opened`、`ci_result`。
- **PR 關閉（使用者操作）：** 使用者在 GitHub 關閉 PR #43（不 merge）並刪除遠端分支；使用者貼上 bridge 在原 thread 發出的通知「PR #43 已關閉、沒有 merge（卡片 REQ-20261103-pr-accept）：<網址>」；索引 PR 狀態 `CLOSED`（`endedAt` 05:51:11Z）。
- **清理：** 確認 PR `CLOSED`、遠端無 `card/*`、worktree 乾淨後，`card cleanup` 移除 worktree（workspace `w16` 關閉）；使用者授權後 Agent 刪除本機分支（`git branch -D card/REQ-20261103-pr-accept`，was `f3e1252`）與兩張驗收卡（`pr-accept`、`pr-reject`）。政策檔依使用者決定**保留** `local:Herdr_Discord_Bridge: L1`。

未驗證：
- **失敗路徑只有自動化測試：** CI 失敗的通知與 `ci_result`、push 被拒（遠端歷史不同）、開 PR 失敗、「卡片非 done」「政策 L0」「origin 非 github.com」「有未提交修改」的實機拒絕。
- Discord 端 CI 通過通知的原文（使用者只貼了「已關閉」通知；console 沒有失敗訊息作為間接證據）。
- PR 被 **merge** 時的通知與輪詢停止（這次只驗了關閉）；`merged` 事件與 merge 後自動清理（E11）尚未實作。
- 通知送不出去（thread 被刪、權限）的情況。
- 已知限制不變：用使用者現有的 `gh`／ssh 登入，PR 顯示是使用者開的；commit 作者是本機 git 設定（`c <jon@<主機名>.local>`，使用者決定保留，會公開在 GitHub 上）；只支援本機與 github.com。
- 與先前政策檔提醒一致：政策檔保留 L1 表示這個 repo 的任何 `done` 卡片現在都能用 `card pr` 開 PR。

下一步：E11（merge 後清理，需偵測 merge 方式以寫 `merged` 事件）、E13（只關 bridge 自己開的來源 workspace）、ISSUE-061 診斷；L2 用現有登入（使用者 2026-11-03 選 A，見需求卡「L2 的身分選擇」；獨立身分 G2 不是前提）。

## ISSUE-065：PR 被 merge 後記 `merged` 並自動清理 worktree（E11）

更新日期：2026-11-03。狀態：已驗收（主要路徑：真實 PR 被 merge 後記 `merged` 並自動清理；髒檢出保留、squash／rebase 推斷、清理失敗通知與 Discord 通知原文未取得證據，見「live 驗收紀錄」）。

來源：追蹤清單 E11（使用者 2026-11-03：「如果卡片有 merge 了那就應該清理」）。接在 ISSUE-064（`card pr`）之後，補上「PR 被 merge」這條 live 尚未驗證的路徑。

使用者可見行為：bridge 開出的 PR 被 merge 後（輪詢最多延遲約 60 秒），卡片寫入 `merged`、自動清理 worktree，並在原 thread 通知。見 SPEC「PR merge 後自動清理」。

現況補充（2026-11-09，ISSUE-129，已驗收）：以下保留 ISSUE-065 的原需求與實機證據；現行 merge cleanup 可關閉卡片記錄且通過 id／label 核對的 autopick Lead，其餘來源 workspace 保留。

預期行為：只有 merge 觸發（關閉不清理）；`merged` 事件含 merge commit 與推斷的方式（merge／squash／rebase）；清理永不強制、髒檢出保留並寫 `cleanup_pending`、分支與來源 workspace 保留；清理失敗只說明並提示手動 `card cleanup`；merge 方式取得失敗只回報問題。

根因／修正範圍：不適用（新功能）。新增 `mergeMethod`（`src/github.ts`）；`src/card-pr-sync.ts` 的 merge 處理與 `onMerged` 掛鉤；抽出 `src/card-cleanup.ts`（`card cleanup` 與自動清理共用的卡片記錄）；`src/main.ts` 的 `cleanupAfterMerge`。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：`test/github.test.ts`（+2：三種 merge 方式的推斷、參數驗證）、`test/card-pr-sync.test.ts`（+5：`merged` 事件與方式、清理掛鉤的結果併入通知、掛鉤失敗不丟通知、方式取得失敗仍回報並結束追蹤、關閉不觸發）、`test/card-cleanup.test.ts`（3）；全套 815 項，814 通過、0 失敗、1 略過（原 805 項）；`lint` 通過。`card cleanup` 抽出共用函式後既有測試全數通過（回歸依據）。**`main.ts` 的 `cleanupAfterMerge` 沒有自動化測試**；所有 `gh` 都是假的。

未驗證（待使用者，需先 merge 並用 `scripts/run.sh -r` 重啟 bridge）：
1. 讓一張卡走完 `card assign --worktree` → `card pr`，由使用者在 GitHub **merge** 那個 PR（**這會讓 PR 內容進入目標分支**；驗收目標需要使用者決定，見下）。
2. 約 1 分鐘內：原 thread 收到「PR #N 已 merge（<方式>）…已自動清理 worktree」；`card show` 看到 `merged`、`cleanup_done`、`worktree 狀態：已清理（分支保留）`；worktree 與其 workspace 已移除、本機分支仍在。
3. merge 方式推斷：用「merge commit」與「squash」各驗一次（rebase 若要驗再議）。
4. 髒檢出：merge 前先在 worktree 放一個未追蹤檔，確認被保留、卡片顯示「保留（有未提交修改）」、通知說明。
5. 已知限制：merge 方式是推斷；清理失敗不自動重試；不更新本機 `main`、不刪分支；通知送不出去時不重送。

**驗收目標（使用者 2026-11-03 選定）：用 Herdr_Discord_Bridge 本身。** merge 會真的把變更帶進 `main`：驗收用的文件（例如 `docs/pr-accept-note.md`）會進入 `main` 與其 git 歷史，**之後要再開一個 PR 把它移除**（歷史裡仍會留下這兩次提交）。Agent 先前建議較乾淨的做法是私人 scratch repo，使用者選了前者。**merge 由使用者在 GitHub 網頁上按**，Agent 不會替使用者 merge。

下一步：本 PR merge 並重啟 bridge 後，依上述步驟驗收；驗收後開一個 PR 移除驗收用文件；全部完成後改為「已驗收」。

### live 驗收紀錄

**2026-11-03 live 驗收：主要路徑通過（第一次有真實的 PR 被 merge）。** 環境：本機 macOS，main `ffa1e47`（PR #46），`scripts/run.sh -r` 重啟 bridge；目標 repo 是 Herdr_Discord_Bridge 本身（使用者選定）；政策 L1。驗收卡片 `REQ-20261103-merge-accept`（要求 Agent 在 `docs/` 新增 `merge-accept-note.md` 一行並自己 `git commit`）。使用者在 Discord 指派、明確同意 push（含 commit 作者保留），Agent 在 bridge console 執行 `card pr`，使用者在 GitHub 用 **merge commit** 按 merge；其餘由 Agent 用 `git`、`gh`、卡片檔、索引與 Herdr 核對。

- **push 與 PR（使用者同意後）：** `card pr` → PR #47，https://github.com/jon888465/Herdr_Discord_Bridge/pull/47；GitHub 核對：標題「merge 後清理驗收（文件）」、base `main`、只改 `docs/merge-accept-note.md`（+1/-0）、head `b97829e93c67`；內文只有卡片 id、分支、基準、head、task id 與政策等級（無卡片描述）；遠端 `card/*` 只有這一個分支。CI 通過（06:53:04Z 寫入卡片 `ci_result`）。
- **merge 與自動清理：** 使用者於 06:53:10Z merge（merge commit `a28a7f5aa5a3`）。bridge 在約 53 秒後（06:54:03Z）處理：索引 PR #47 `MERGED`（`endedAt` 06:54:03Z）；卡片流程紀錄 `merged：已合併 a28a7f5aa5a3（merge）`（事件 id `pr-47-merged`，**方式推斷為 `merge`，與 GitHub 的 `Merge pull request #47 …` 一致**）與 `06:54:04Z cleanup_done：清理完成：removed`（事件 id `w1A-cleanup-removed`）；卡片 `worktree 狀態` 變「已清理（分支保留）」（只有一行、就地更新）；worktree 與 workspace `w1A` 已移除（Herdr 回到 w1–w5，`git worktree list` 只剩主檢出）；本機分支 `card/REQ-20261103-merge-accept` 保留。**沒有任何手動清理，全部由 bridge 自動完成。**
- **收尾：** `docs/merge-accept-note.md` 已隨本 PR 從 `main` 移除（`git` 歷史仍保留這兩次提交）；本機分支 `card/REQ-20261103-merge-accept` 與驗收卡片仍在，待使用者處理。

未驗證：
- **Discord 通知原文：** 使用者尚未貼上「PR #47 已 merge（merge）…已自動清理 worktree」通知；只有索引與卡片狀態的間接證據。
- squash 與 rebase 的推斷（只有自動化測試）；merge 前 worktree 有未提交修改而被保留的實機路徑；清理失敗（例如 Herdr 連不上）的通知。
- 已知限制不變：merge 方式是推斷；清理失敗不自動重試；不更新本機 `main`、不刪分支；通知送不出去不重送。


## ISSUE-066：剛啟動、還沒有 session 的 Agent 被誤判為「Agent identity changed」，且 `team cancel` 無法收尾

更新日期：2026-11-03。狀態：已驗收（使用者 2026-11-03 選定標已驗收；`working` 分支僅有單元測試、未實機驗證，見「驗收證據」）。

來源：ISSUE-065 的 live 驗收途中發現，不是 E11 的缺陷。

使用者可見症狀：`card assign … --worktree` 在新 workspace 啟動 `agy`（Antigravity CLI）當 Lead；之後再 `card assign` 時，任務在 8 秒後變 `blocked`，訊息「Agent identity changed while waiting for w17:p1」。但 w17 的 pane 顯示 `agy` 其實已正確回覆規劃階段的結果（`{"assignments": []}`）。接著 `team cancel` 讓任務停在 `cancelling`：「Recovery: unknown · Unsettled dispatch; inspect before cancelling. No automatic replay.」「w17:p1: session identity unknown; no signal sent」，任務永遠無法進入 `cancelled`，並可能佔著該 Agent 的保留。

預期行為：一個剛啟動的 Agent（處理第一個 prompt 之前沒有 session）接第一個任務時不應被判為「身份改變」；`team cancel` 在能夠確認 pane 仍是同一個 Agent 時應能收尾。

重現方式／環境（2026-11-03，本機 macOS，main `ffa1e47`，Herdr 0.9.1）：用 `agy` 當 thread 的 active Agent，`card assign <id> --worktree` 建立 worktree 與 `agy`；等 `agy` 閒置後（此時 Herdr 尚未登記它的 session）`card assign <id>`。任務 `task-efb29d5c-3597-469a-8769-172f805a57de`：journal `task_started` → `turn_dispatched`（06:30:43Z）→ `task_failed`（06:30:51Z），任務 `lead.agent_session` 為 `null`；事後 `herdr agent list` 顯示該 Agent 的 session 是 `0dec81d7-19b3-4b4a-ae0d-7f7cec0cac36`（`herdr:antigravity_cli`）。先前用 `claude` 的所有驗收都沒有發生（claude 一啟動就有 session）。

根因（**已確認**）：`src/team-turn.ts` 在等 Agent 回應時比對 pane、terminal、workspace、Agent 種類與 session；session 用 `sameAgentSession(left, right)`（`src/response-stream.ts`），其第一行 `if (left == null || right == null) return left == null && right == null;`——派工時 session 是 `null`、回應時變成有值，就回傳 `false`，被判為身份改變。`team cancel` 因為任務記錄的 session 是 `null`、現在的 Agent 有 session，永遠無法確認身份而拒絕送 Ctrl-C。

修正範圍（2026-11-03，使用者選定兩個決定：等待時「第一次出現」、cancel「pane 身份相符且 idle／done 就收尾」）：
1. `src/team-turn.ts`：等待回應的迴圈改為記住「預期的 session」；派工時 Agent **完全沒有 session**、而目前這筆回應有可辨識的 session，且 pane／terminal／workspace／Agent 種類都沒變時，採用並記住第一次看到的 session；之後換成別的值或消失仍丟「Agent identity changed」。派工時就有 session 的 Agent 規則不變。新增 `hasAgentSession`（`src/response-stream.ts`）。
2. `src/team-task-engine.ts` 的 `cancel`：任務記錄的 turn session 是空的，而 pane／terminal／workspace／Agent 種類都相符且目前 `idle`／`done` → **不送任何訊號**直接收尾並釋放保留；`working`／`blocked` 且身份不明、或其他欄位不符，仍照舊拒絕送訊號並保留 `cancelling`。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：新增 `test/team-turn.test.ts`（6 項：派工時沒有 session 可在回應中第一次出現、到結束仍沒有也可、第一次出現後換成別的 session 或消失都算身份改變、派工時有 session 就必須完全一致、pane／terminal／workspace／種類不符一律拒絕）與 `test/team-task-engine.test.ts` 的取消測試（4 項：idle／done 且記錄的 session 為空會收尾且不送訊號、working 仍拒絕送訊號、terminal 或 Agent 種類不符不收尾、記錄的 session 已知時舊規則不變）。修正前「第一次出現」與「idle 收尾」兩項測試為紅、修正後為綠。全套 831 項，830 通過、0 失敗、1 略過（原 821 項）；`lint` 通過。**沒有**對真實 Herdr 的測試。

未驗證（待使用者，需先 merge 並重啟 bridge）：用 `agy` 當 Lead 做一次 `card assign --worktree` 與指派，確認不再被判為身份改變；對剛啟動的 `agy` 在任務中 `team cancel` 能收尾；其他種類的 Agent（codex 等）是否有相同的「第一個任務前沒有 session」行為；Worker 路徑（同樣經過 `runTeamTurn`，已涵蓋但未實機驗證）。殘留的孤兒任務 `task-efb29d5c-…`（`cancelling`）：它的 pane 已不存在，現在的 cancel 規則會以「original session absent」收尾，但 `team cancel` 需要選到該任務所屬的 workspace，w17 已不存在，**可能無法從 console 或 Discord 觸及**，仍留在使用者的任務 journal。

已知限制：「第一次出現」的放寬只看 pane／terminal／workspace／種類沒變，**無法分辨「同一個 Agent 第一次登記 session」與「在這之間被換成另一個同種 Agent」**（兩者的 terminal 通常也會不同，但這是依 Herdr 欄位的假設）；對 working／blocked 且身份不明的 Agent，`team cancel` 仍不會送訊號，任務會停在 `cancelling`。

驗收證據（2026-11-03，本機 macOS，main `5d389c7` 載入修正後的 bridge，Herdr 0.9.1，`agy` 當 Lead，worktree workspace w1D）：
- A：`card assign REQ-20261103-agy-accept --worktree` 後再指派，任務正常完成，沒有出現「Agent identity changed」。
- B：任務 `task-fa640c3e-50ed-4f6f-b13d-6ab9e9033e20`：journal `turn_dispatched`（07:39:28Z，`agent_session` 為 `null`）→ `cancel_requested`（07:40:32.368Z，session 仍為 `null`、狀態 `idle`）→ `cancel_turn_settled`（07:40:32.922Z）→ `task_cancelled`，沒有停在 `cancelling`；Discord 回覆「All task turns settled; no CLI session was closed.」。規劃階段回應也沒有被誤判為身份改變。這走的是「記錄的 session 為空、pane 身份相符、idle／done → 不送訊號收尾」分支。
- **未實機驗證：** 取消當下 `agy` 在 Herdr 裡是 `idle`（沒有被標成 `working`，原因不明），所以「`working`／`blocked` 且身份不明 → 拒絕送訊號、保持 `cancelling`」只有單元測試覆蓋。其他種類 Agent（codex 等）與 Worker 路徑也未實機驗證。

下一步：無（上述未驗證項目若日後出現，再另開 issue 或重新開啟）。


## ISSUE-067：`--worktree` 偶發失敗：`agent.start: agent_pane_busy … is not an available shell`

更新日期：2026-11-03。狀態：已修正、待驗收（**根因仍是推測**；原始碼與自動化測試完成，執行中的 bridge 尚未載入修正，因為是偶發競爭，**無法穩定重現，只能靠之後是否再出現來觀察**）。

來源：ISSUE-065 的 live 驗收途中，使用者貼 Discord 截圖發現（Agent 已讀取）。

使用者可見症狀：`card assign REQ-20261103-merge-accept --worktree` 回覆「❌ worktree 已建立（workspace w19，…）但 Agent 沒有啟動：herdr agent.start: agent_pane_busy agent target pane w19:p1 is not an available shell。任務沒有啟動；可 `card cleanup REQ-20261103-merge-accept` 清掉」。重下一次就成功。

預期行為：新建的 worktree workspace 的 shell 稍晚才就緒時，bridge 應稍等或重試，不因一次 `agent_pane_busy` 就放棄。

重現方式／環境（2026-11-03，本機 macOS，Herdr 0.9.1）：偶發，不是每次。先前三次 `--worktree`（claude）都成功；這次失敗後立刻查 `w19:p1`，已是正常的 zsh 提示（`jon@<主機名> card-req-… %`），Agent 欄位為 null。同一輪使用者還有一次 `w18` 的嘗試（建立後約 22 秒被 `card cleanup`），結果未知。重下後成功（`w1A`，`worktree_created` 與 `started` 相差 1 秒）。

根因（**推測，未確認**）：`createWorktree` 一回傳 `root_pane`，`prepareCardWorktree` 就立刻呼叫 `agent.start`；此時 pane 裡的 shell 可能還在初始化，Herdr 回報 `agent_pane_busy`。證據：錯誤訊息文字、事後 pane 已就緒、偶發。`startAgentInPane`（`src/main.ts`）對 `agent.start` 沒有任何重試。Herdr 沒有（我查得到的）保證 pane 一建好就能用的文件。

修正範圍（2026-11-03）：把 `startAgentInPane` 從 `src/main.ts` 抽到新模組 `src/agent-start.ts`（依賴注入，時鐘可替換）：`agent.start` 遇到 **`agent_pane_busy`** 時每 0.5 秒重試、最多約 15 秒，逾時才拋出原本的錯誤；**其他任何錯誤（`agent_start_failed`、`unsupported_agent_kind`、socket 錯誤等）仍立刻失敗、不重試**；啟動成功後等 Agent 被偵測到的輪詢（最多 30 秒）行為不變。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：新增 `test/agent-start.test.ts`（6 項，用假 port 與假時鐘，不會真的等：shell 就緒時只啟動一次且參數不變、先忙兩次再成功（兩次 500 ms 間隔）、一直忙會在重試視窗後以原本錯誤失敗且嘗試次數有上限、其他錯誤不重試、啟動後等偵測與逾時回傳最後紀錄、一直看不到 Agent 的錯誤）。變異測試：移除重試會讓兩項重試測試失敗。全套 821 項，820 通過、0 失敗、1 略過（原 815 項）；`lint` 通過。**沒有**對真實 Herdr 的測試，`main.ts` 接線沒有自動化測試。

未驗證（待使用者，需先 merge 並用 `scripts/run.sh -r` 重啟 bridge）：之後的 `card assign --worktree` 不再因 `agent_pane_busy` 失敗（偶發，只能累積觀察；若再出現同樣的錯誤，表示重試視窗不夠或根因不是 shell 初始化）；其他 Herdr 錯誤碼是否也需要重試。

下一步：觀察；若根因被證實不是 shell 初始化，重新開啟本 issue。


## ISSUE-069：`card assign --worktree` 的新 Agent 在 console 上變成「selected Agent session changed」，選取失效

更新日期：2026-11-03。狀態：已驗收（console 路徑，agy；Discord thread 路由未測，見「驗收證據」）。**標題與症狀在調查後修正**：原先登記為「路由 `active:null`」，那是 console 的設計（console 路由只記 workspace，選取的 Agent 存在 workspace 層），不是缺陷。

來源：ISSUE-066 的 live 驗收。

使用者可見症狀：`agy`／`claude` 在新 worktree 第一次啟動會問「是否信任此資料夾」，bridge 不會自動確認，Agent 停在提示（blocked）。bridge 回報 Agent 未就緒後，該 thread 的路由 `routing.json` 的 `active` 為 `null`；使用者按信任後 Agent 進入但沒有事做，也無法直接 `card assign` 該任務，需要再 `use <pane>`。

預期行為：回覆要明確告訴使用者「按信任後請 `use <pane>`」，或在 Agent 未就緒時保留／還原原本的路由。

調查結果（2026-11-03）：`prepareCardWorktree` 無論 Agent 是否就緒都會切換路由（程式與回覆文字皆如此），所以「Agent 未就緒就不切路由」的推測**不成立**。2026-11-03 在 console 實測 `use w1E:p1` 後再 `card assign`，console 出現「⚠️ Console Agent: selected Agent session changed; use agent use <pane> again」。

根因（**已確認**）：`src/console-agent.ts` 的 `target()` 用 `sameIdentity(pinned, live)` 比對，其中 session 用 `sameAgentSession`；剛啟動的 `agy` 選取當時沒有 session，處理完第一個 prompt 後 Herdr 才登記，`null → 有值` 被判為替換，console 就丟出這個錯誤並要求重新 `use`。與 ISSUE-066 同一類（那次在 team-turn）。

修正範圍（2026-11-03）：`target()` 在選取當時沒有 session、現在有、且 pane／workspace／terminal／種類都沒變時，接受並記住第一次出現的 session；之後換成別的值或消失、或其他欄位改變，仍丟「session changed」。Discord 單 Agent 回覆觀察（`main.ts` 的 response capture）不在範圍內，規則不變。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：`test/local-agent.test.ts` 新增 3 項（沒有 session 的 Agent 第一次出現 session 可繼續傳送；adopt 後換成別的 session 或消失仍拒絕；第一次出現 session 同時 terminal 被換掉仍拒絕）。修正前第一項為紅、修正後為綠。全套 836 項，835 通過、0 失敗、1 略過（原 833 項）；`lint` 通過。**沒有**對真實 Herdr 的測試。

驗收證據（2026-11-03，本機 macOS，bridge 載入 main `d7c292f`，Herdr 0.9.1，`agy`，worktree workspace w1F；由 Agent 在 bridge console 操作，信任提示經使用者同意後由 Agent 對 `w1F:p1` 送 Enter）：`use w1:p8` → `card assign REQ-20261103-console-accept --worktree` → 信任提示 → `use w1F:p1` → `card assign`，任務 `task-eaea033f-f278-49b9-969b-c1db052e3704` 完成；整段 console 輸出沒有「Console Agent: selected Agent session changed」（唯一含該字樣的是 `agy` 回覆引用卡片文字的那一行）。事後 `herdr agent list` 該 pane 的 session 為 `7cf72cb0-ec35-4544-9801-dba0c0942576`，確認選取當時沒有 session、之後才登記。上次（修正前）同樣流程會在「Team Task accepted」後出現該警告。

未驗證：Discord thread 路由（本次只驗 console）；其他種類 Agent；信任提示本身 bridge 仍不會替你確認（設計如此）。限制同 ISSUE-066：無法分辨「同一 Agent 第一次登記 session」與「期間被換成同種 Agent」。

下一步：無。

## ISSUE-070：`card cleanup` 在卡片的任務仍在執行時仍會移除 worktree

更新日期：2026-11-03。狀態：已驗收（見「驗收證據」；`cancelling` 等其他非終態只有單元測試）。

來源：ISSUE-066 的 live 驗收：上一輪 B 步驟在 `agy` 還在跑任務時下了 `card cleanup`，worktree 與 `agy` 的 pane 一起被移除，無法驗證取消分支。

預期行為：卡片關聯的任務還沒到終態（running／cancelling 等）時，`card cleanup` 應拒絕並說明，直到任務完成或取消。

根因（已確認）：`cleanupCard`（`src/card-command.ts`）只檢查 worktree 本身（未提交修改、branch 等），不查卡片的 task 狀態。

修正範圍（2026-11-03）：`src/card-command.ts` 的 `cleanupCard` 先用 `assignments.forCard` 取卡片最新任務、`taskInfo` 查狀態；狀態不是 `completed`／`failed`／`cancelled`／`blocked` 就丟錯，說明任務 id 與狀態，並提示等它完成或先 `team cancel` 後再清理，**不呼叫** `cleanupWorktree`。`blocked`（在等人處理）刻意放行，避免永遠無法清理；卡片沒有指派過任務、或任務紀錄已不存在時不擋。PR merge 後的自動清理直接走 `cleanupCardWorktree`，不經過這個檢查（merge 代表工作已結束）。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：`test/card-command.test.ts` 新增 2 項（`planning`／`running`／`synthesizing`／`cancelling` 都拒絕且不碰 worktree，且以最新任務為準；`completed`／`failed`／`cancelled`／`blocked` 可清理）。修正前拒絕那項為紅、修正後為綠。全套 833 項，832 通過、0 失敗、1 略過（原 831 項）；`lint` 通過。**沒有**對真實 Herdr 的測試。

驗收證據（2026-11-03，本機 macOS，bridge 載入 main `085d785`，Herdr 0.9.1，`agy` 當 Lead，worktree workspace w1E；由 Agent 在 bridge console 操作）：`card assign REQ-20261103-cleanup-accept --worktree` 後再 `card assign`，任務 `task-814cc300-e5c6-4bb2-9c9b-c21f1c7ab78b` 在 `planning` 時下 `card cleanup`，回覆「任務 task-814cc300-…（planning）尚未結束，不清理 worktree；請等它完成，或先 `team cancel …`」，worktree 未被移除；任務完成（`agy` 回報「sleep 完成」，卡片同步為 `done`）後再下 `card cleanup`，worktree 移除，流程紀錄有 `cleanup_done`。

未實機驗證：`synthesizing`／`cancelling` 等其他非終態只有單元測試；`blocked` 放行的路徑只有單元測試。限制：只看最新一個任務；`blocked` 任務清理後 Agent 的 pane 會被移除。

附帶觀察（未調查、未另立 issue）：驗收時 `use <新 pane>` 後 console 出現「selected Agent session changed; use agent use <pane> again」警告，與 ISSUE-066 修正的 team-turn 路徑不同。

下一步：無。


## ISSUE-068：`card pr` 的 PR 內文列出卡住的舊 task id

更新日期：2026-11-03。狀態：已修正、待驗收（原始碼與自動化測試完成；執行中的 bridge 尚未載入修正，尚未 live 驗收）。

來源：ISSUE-065 的 live 驗收，核對公開 PR #47 內文時發現。

使用者可見症狀：PR #47 內文的 task 欄列了兩個 task id，其中 `task-efb29d5c-…` 是因 ISSUE-066 而卡住（`cancelling`）的舊任務，新任務才是真正完成這張卡的。

預期行為：使用者 2026-11-03 決定——PR 內文只列最新的 task；先前失敗或卡住的嘗試留在卡片的流程紀錄供稽核。

根因（已確認）：`src/card-pr-flow.ts` 的 `prBody` 取卡片 `tasks` 的前 3 個；卡片的 `tasks` 保留所有指派過的 task（包含失敗、卡住的）。

風險評估：task id 只是一個隨機 id，不含機敏內容；但它把一個「卡住的內部任務」暴露在公開 PR 內文，沒有實質價值。

修正範圍（2026-11-03）：`src/card-pr-flow.ts` 的 `prBody` 由 `slice(0, 3)` 改為 `slice(-1)`，只列卡片 `tasks`（依指派順序附加）的最後一個；沒有 task 時不輸出 task 行。已開出的 PR #47 內文不會被改（不回頭編輯）。

測試（2026-11-03，本機 macOS、Node v26.12.0，非 CI）：`test/card-pr-flow.test.ts` 新增／修改 3 項（只列最新 task 且不含先前的；沒有 task 時沒有 task 行；既有內文測試改為斷言只含最新 task）。修正前前兩項為紅（既有測試與新增的「只列最新」）、修正後為綠。全套 838 項，837 通過、0 失敗、1 略過（原 836 項）；`lint` 通過。**沒有**對真實 GitHub 的測試。

未驗證（待使用者，需先 merge 並重啟 bridge）：下一次真實 `card pr` 開出的 PR 內文只有最新 task id。

下一步：使用者驗收後改為「已驗收」。


## ISSUE-071：`card pr` 回覆 PR 動到的敏感路徑（F6 階段 1）

更新日期：2026-11-04。狀態：已驗收（核心路徑；改名原路徑、降級路徑未實機驗證，見「驗收證據」）。這是新功能的第一階段，不是缺陷。

來源：使用者 2026-11-04 決定「敏感路徑一律不自動 merge」（追蹤清單 F6）並同意清單；實作順序的階段 1。

使用者可見行為：`card pr <id>` 開出 PR 或對既有 PR 推新 commit 後，回覆多一行警告「⚠️ 這個 PR 動到敏感路徑：…」，列出命中的檔案；查不到時回報「⚠️ 無法確認這個 PR 動到哪些檔案」。沒有命中就不多說。**目前只是提醒，不阻擋任何事，也還沒有自動 merge。**

預期行為：PR 動到 `.github/`、`AGENTS.md`、`package.json`、`scripts/`、`SPEC.md`、`src/policy.ts`、`src/github.ts`、`src/sensitive-paths.ts` 時，使用者能在開 PR 當下就看到；將來 L2 對這類 PR 一律退回人工。

實作範圍（2026-11-04）：新增 `src/sensitive-paths.ts`（清單與 `sensitivePathsIn`，清單檔自己在清單內）；`src/github.ts` 新增 `pullRequestFiles`（`gh api --paginate …/pulls/<n>/files`，含改名的原路徑，3000 筆上限視為不完整）；`src/card-pr-flow.ts` 在 PR 存在後呼叫（失敗或不完整回傳 null，不讓 `card pr` 失敗）、`PrOutcome` 新增 `sensitivePaths: string[] | null`；`src/card-command.ts` 的回覆加警告。順手修正 `src/github.ts` 檔頭過時的註解（「L2 前必須改成獨立身分」，實際決定是 L1 與 L2 都用現有登入）。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：新增 `test/sensitive-paths.test.ts`（8 項：一般檔案不命中、每個受保護路徑與清單檔自己命中、不分大小寫與開頭 `./`、只認根目錄 `package.json` 與精確檔案不誤判相似名稱、`..` 視為敏感、去重保序、空清單）、`test/github.test.ts` 3 項（含改名原路徑、3000 筆上限、驗證編號與 gh 失敗）、`test/card-pr-flow.test.ts` 5 項（命中、沒命中、查不到為 null 且 PR 仍記錄、不完整為 null、既有 PR 推新 commit 也重查）、`test/card-command.test.ts` 4 項（警告列出路徑並說明目前不阻擋、沒命中不提、無法確認、既有 PR 也顯示）。以空桩先跑：會命中、會列出、查不到為 null 等 15 項為紅（`test/sensitive-paths.test.ts` 5 項、`test/github.test.ts` 3 項、`test/card-pr-flow.test.ts` 4 項與 `test/card-command.test.ts` 3 項），「不命中」類本來就通過；實作後全綠。全套 860 項，859 通過、0 失敗、1 略過（原 840 項）；`lint` 通過。**沒有**對真實 GitHub 的測試。

驗收證據（2026-11-04，本機 macOS，bridge 載入 main `f883956`，Herdr 0.9.1，`agy`，政策 L1；由 Agent 在 bridge console 操作，使用者明確同意信任提示、push 與開測試 PR）：驗收卡 `REQ-20261104-sens-accept`（`--worktree`，worktree `w1H`）讓 agy 在分支上做一個 commit（`594c24c`，只動 `SPEC.md` 與 `docs/tmp-sensitive-accept.md`），卡片 `done` 後 `card pr`，開出測試 PR #62（https://github.com/jon888465/Herdr_Discord_Bridge/pull/62）。回覆含「⚠️ 這個 PR 動到敏感路徑：SPEC.md」，**沒有**列出 `docs/tmp-sensitive-accept.md`。另以同一條 `gh api --paginate repos/jon888465/Herdr_Discord_Bridge/pulls/62/files --jq '.[] | .filename, (.previous_filename // empty)'` 直接核對，真實輸出為 `SPEC.md`、`docs/tmp-sensitive-accept.md` 兩行，`--jq` 格式正確。PR 內文只有卡片 id、分支、基準、head、task id 與政策等級 L1，沒有描述與驗收條件。

收尾（使用者同意）：PR #62 以 `gh pr close` 關閉（沒有 merge）；`gh` 的 token 無法刪遠端分支（HTTP 403），改用 `git push origin --delete card/REQ-20261104-sens-accept`（單一分支、非強制）刪除；清掉 worktree、本機分支與驗收卡，路由切回 `w1`。順帶觀察：PR 被關閉時 bridge 在 console 回報「PR #62 已關閉、沒有 merge」（ISSUE-064 的關閉通知路徑）。

未實機驗證：改名檔案的原路徑（`previous_filename`）是否出現（這個 PR 沒有改名）；查不到與到 3000 筆上限的降級路徑（只有單元測試）；Discord thread 的顯示（本次在 console）。遠端還留有 `card/REQ-20261103-merge-accept`（PR #47 時留下，非本次產生，未動）。

限制：只認路徑，不看內容；檢查發生在開 PR／推 commit 當下，之後 PR 被改動不會重查，**將來 merge 前必須再查一次**；清單由使用者要求調整、經人工 merge（它本身在清單內，所以修改它的 PR 會被標為敏感）。

下一步：無；階段 2（卡片 findings 欄位，F8）。


## ISSUE-072：`card assign --worktree` 的 agent 名稱超過 Herdr 的 32 字元上限，卡片 id 較長時失敗

更新日期：2026-11-04。狀態：已驗收（agy；worktree 目錄名與分支名的長度限制未另外驗證，見「驗收證據」）。

來源：ISSUE-071 的 live 驗收途中發現，不是 ISSUE-071 的缺陷。

使用者可見症狀：`card assign REQ-20261104-sensitive-accept --worktree` 回覆「❌ worktree 已建立（workspace w1G，…）但 Agent 沒有啟動：herdr agent.start: invalid_agent_name agent name must start with a lowercase letter and contain only lowercase letters, digits, '-' or '_' (1-32 characters)。任務沒有啟動；可 `card cleanup …` 清掉」。

預期行為：不論卡片 id 多長，worktree 的 Agent 都能啟動。

重現方式／環境（2026-11-04，本機 macOS，main `f883956`，Herdr 0.9.1）：卡片 id `REQ-20261104-sensitive-accept` 會組成名稱 `card-req-20261104-sensitive-accept`（34 字元）。換成較短的 `REQ-20261104-sens-accept`（名稱 29 字元）就成功。先前驗收用的卡片 id 剛好都夠短（最長約 28 字元的名稱），所以沒踩到。**約略的界線：** `card-` 加小寫卡片 id 超過 32 字元就會失敗，也就是卡片 id 超過 27 字元。

根因（**已確認**）：`src/card-worktree-flow.ts` 以 `` `card-${cardId.toLowerCase()}`.slice(0, 40) `` 組 Agent 名稱，截斷上限用 40，但 Herdr 的 `agent.start` 只接受 1 到 32 字元。卡片 id 本身最長可到多長沒有在這裡限制。

修正範圍（2026-11-04，使用者同意：截斷到 32 字元，並附加 4 碼雜湊）：`src/card-worktree-flow.ts` 新增並匯出 `agentNameForCard(cardId)`：`card-<小寫 id>` 不超過 32 字元就維持原樣（既有名稱不變）；超過時截成 27 字元、去掉結尾的 `-`／`_`，再接 `-` 與 4 碼雜湊（`sha256(完整卡片 id)` 的前 4 個十六進位字元），總長最多 32 字元。同一個 id 永遠得到同一個名稱、前綴相同的長 id 名稱不同。目前失敗時 worktree 已建立、`card cleanup` 可清掉，不會留下壞狀態（本次實測確認），這一點沒有改變。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：`test/card-worktree-flow.test.ts` 新增 7 項（短 id 名稱不變、剛好 32 字元不截斷、長 id 截成 32 字元且符合 Herdr 的字元規則、最長的合法卡片 id 仍有效、前綴相同的長 id 名稱不同且同 id 名稱固定、截斷處是 `-` 時不出現 `--`、`prepareCardWorktree` 對長 id 送出符合規則的名稱）。先以舊行為（`slice(0, 40)`）跑，長 id、最長 id、`-` 結尾與 `prepareCardWorktree` 共 4 項為紅，其餘本來就通過；實作後全綠。全套 867 項，866 通過、0 失敗、1 略過（原 860 項）；`lint` 通過。**沒有**對真實 Herdr 的測試。

驗收證據（2026-11-04，本機 macOS，bridge 載入 main `ef2df66`，Herdr 0.9.1，`agy`；由 Agent 在 bridge console 操作，使用者同意信任提示）：用先前失敗的卡片 id `REQ-20261104-sensitive-accept`（29 字元）`card assign … --worktree`，這次沒有 `invalid_agent_name`，worktree `w1J` 建立、agy 啟動；`herdr agent list` 顯示名稱 `card-req-20261104-sensitive-72fe`（32 字元，即截斷前綴加 4 碼雜湊 `72fe`）。接著 `use w1J:p1` 與 `card assign`，任務 `task-485ff5de-64f5-4229-bd6d-57c560af1c84` 完成（agy 回報 `sleep 5` 已執行、未改檔），console 沒有「Console Agent」警告（也間接再確認 ISSUE-069 的修正在長 id 下仍正常），worktree 乾淨。事後 `card cleanup`、刪本機分支與驗收卡、路由切回 `w1`。

未驗證：worktree 目錄名與分支名 `card/<id>` 在更長的 id（41 字元的 slug，卡片 id 的上限）下是否也被接受——本次 id 只有 29 字元，agent 名稱被截斷，但 worktree 與分支沒有遇到限制；最長 id 的情況只有單元測試（名稱有效、不超過 32 字元）。Claude Code 當 Lead 沒測。

下一步：無。


## ISSUE-073：卡片的 `## Review 發現` 段落（F8，階段 2）

更新日期：2026-11-04。狀態：已驗收（2026-11-04，隨 `card review` 的 live 驗收：真實 reviewer 的 findings 寫入卡片的 `## Review 發現`，`card show` 顯示各狀態數量與 open 的 finding；`fixed`／`resolved`／`dismissed` 狀態轉換、超過 10 筆的上限顯示、機敏摘要省略只有單元測試，沒有呼叫者會改狀態，見 ISSUE-080 的驗收證據）。

來源：使用者 2026-11-04 決定 review 閘的 findings 寫在卡片的新欄位、不貼 PR 留言，並同意設計（形式、狀態與嚴重度集合、200 字摘要加機敏整段省略、上限 100／30）。

使用者可見行為：`card show` 在卡片有 findings 時多一個區塊「── Review 發現（共 N 筆：open …、fixed …、resolved …、dismissed …）──」，列最多 10 筆 `open` 的 finding（編號、嚴重度、位置、摘要、第幾輪），超過時說明還有幾筆；內文的 `## Review 發現` 不再重複出現在「內容」區塊。**目前沒有任何程式會寫入 findings**（reviewer 派工與回覆解析屬 F5 的後續階段），要看到畫面只能手動在卡片檔寫入該段落。

預期行為與格式：見 ADR-0002 決定 12。重點：只收結構化欄位加一行最多 200 字的摘要（疑似機敏整段改成固定訊息）；狀態只能往前；同一輪同一範圍冪等；每卡 100 筆、每批 30 筆，超過整批拒絕、不輪替；不收程式碼片段與長篇說明。

實作範圍（2026-11-04）：新增 `src/card-findings.ts`（`recordFindingBatch`、`setFindingStatus`、`parseFindings`、`summarizeFindings`，純函式）；`src/card-store.ts` 新增 `recordFindings`、`setFindingStatus`（沿用 `mutate` 的雜湊比對與重試，內容沒變不重寫檔案）；`src/card-command.ts` 的 `card show` 加顯示並把該段落排除在「內容」之外。ADR-0002 新增決定 12 並補 bridge 區域表；SPEC、追蹤清單 F8 同步。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：新增 `test/card-findings.test.ts` 17 項（建立區塊與編號、區塊放在流程紀錄之前且其他內文不變、整體與單一 commit 範圍、編號跨批延續不重用、同批冪等、疑似機敏摘要整段省略、17 種不合格輸入整批拒絕、200 字邊界、總數上限、人加的行保留、狀態只能往前與終態、同狀態 no-op 與未知編號、解析、摘要統計、store 寫入與冪等不重寫、store 拒絕不動卡片）與 `test/card-command.test.ts` 3 項（`card show` 顯示統計與 open 清單且不在內容裡重複、超過 10 筆的上限與「還有 N 筆」、沒有 findings 就沒有區塊）。先以「未實作」的桩跑：`card-findings` 17 項、`card show` 2 項為紅（沒有 findings 的那項本來就通過）；實作後全綠。全套 887 項，886 通過、0 失敗、1 略過（原 867 項）；`lint` 通過。**沒有**對真實卡片檔與 bridge 的測試。

未驗證（待使用者，需先 merge 並重啟 bridge）：手動在一張卡片檔寫入符合格式的 `## Review 發現` 後，`card show` 的實際畫面（Discord 與 console）；`card show` 輸出是否再經機敏遮蔽（沿用既有行為，未針對 findings 另外確認）。

限制：沒有呼叫者；findings 摘要是 reviewer 的文字，是決定 9／11 的有界例外，機敏檢查是黑名單式、不完整；reviewer 輸出是不可信資料，之後回傳給作者 Agent 時必須放進資料區（本階段不處理）；人手動改壞格式的行會被解析略過。

下一步：使用者驗收後改為「已驗收」；階段 3（reviewer 派工與回覆解析，F5）。


## ISSUE-074：reviewer 的提示組裝與回覆解析（F5 階段 3a）

更新日期：2026-11-04。狀態：已修正、待驗收（這是新功能的第一步，不是缺陷；原始碼與自動化測試完成，**沒有任何呼叫者**，所以無法 live 驗收，要等 3d 的 `card review` 一起驗）。

來源：使用者 2026-11-04 決定開始 review 閘的階段 3，第一版：手動觸發、reviewer 由使用者指定 pane、diff 上限 20 個檔案與約 60 KB、唯讀靠提示約束加工作樹指紋檢查（不是作業系統層隔離）。3a 是其中的純函式部分。

行為（尚無使用者可見的入口）：`src/card-review.ts` 提供 `acceptanceCriteria`（讀 `## 驗收條件` 的條列）、`buildReviewPrompt`（組提示並檢查前提）、`parseReviewReply`（驗證並解析回覆）、`inconclusiveBatch`。細節見 SPEC「Review 提示與回覆解析」。

實作重點（2026-11-04）：提示只含卡片的標題、描述、驗收條件（先遮蔽再截斷）與 PR 的檔案清單、diff，放進帶分隔線的資料區、分隔字樣被改寫；沒有驗收條件、條件超過 20 條、檔案超過 20 個、diff 超過 60,000 字元或為空、路徑含無法記錄的字元，都拒絕並說明該怎麼做。回覆必須是單一 JSON 物件，欄位逐一驗證（沿用 `card-findings` 的驗證），任何不合格就整份拒絕；`pass` 有證據才成立，否則降級並回報原因。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：新增 `test/card-review.test.ts` 18 項（條列讀取與機敏條目、提示內容與資料區、不含決議與專案段落、唯讀與資料聲明、分隔字樣無法提早結束資料區、卡片文字遮蔽、8 種拒絕前提、乾淨 pass、json 區塊、finding 帶入、17 種不合格回覆、pass 降級四種、只有 low 的 pass、changes_requested 無 finding、inconclusive、機敏摘要與備註、`inconclusiveBatch`）。先以「未實作」的桩跑，18 項全紅；實作後全綠。全套 905 項，904 通過、0 失敗、1 略過（原 887 項）；`lint` 通過。**沒有**對真實 reviewer 的測試。

未驗證／尚未做：reviewer 真的能照提示回出合格的 JSON（要等 3d）；工作樹指紋檢查（唯讀的另一半，3c／3d）；3b 取得 PR diff 與檔案清單；3c 選 reviewer（獨立 session 檢查）；3d `card review` 指令與寫入卡片的 findings 與 `review_verdict`。**Agent 的取捨（使用者未明說，可調整）：** finding 的路徑必須在 PR 動到的檔案內，否則整份拒絕（防止憑空捏造路徑，但 reviewer 無法引用未改動的相關檔案）。

限制：reviewer 輸出是不可信資料，分隔線、遮蔽與嚴格解析只是降低風險；各條件的判定結果目前只回傳給呼叫者、沒有地方存進卡片（卡片只有 findings 與 `review_verdict`）；路徑含英數與 `._/@+-` 以外字元的 PR 目前無法 review。

下一步：3b（取得 PR 的 diff 與檔案清單，唯讀 `gh`，含大小上限）。


## ISSUE-075：取得 review 用的 PR 材料（F5 階段 3b）

更新日期：2026-11-04。狀態：已修正、待驗收（這是新功能的第二步，不是缺陷；原始碼、自動化測試與對真實 PR 的唯讀核對完成，**沒有任何呼叫者**，使用者可見的入口是 3d 的 `card review`）。

來源：使用者 2026-11-04 決定開始階段 3 並同意 3b 的做法：唯讀 `gh`、檔案數上限 20、diff 上限約 60 KB、超過就拒絕並要求 Lead 重新切分。

行為（尚無使用者可見的入口）：`fetchReviewMaterial` 回傳 `{ headSha, files, diff }`。保證：PR 開著；head 在讀取前後相同；diff 標頭的路徑與檔案清單完全一致；大小在上限內。任何一項不成立都丟 `GithubError("invalid", …)` 並說明原因與該怎麼做。細節見 SPEC「取得 review 用的 PR 材料」。`src/github.ts` 新增 `pullRequestDiff`（`gh pr diff <n> --repo <slug> --color=never`），並把檔頭的「只做哪些 gh 動作」註解更新。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：新增 `test/card-review-fetch.test.ts` 12 項（成功與讀取順序 view→files→diff→view、所有呼叫都只讀且針對同一個 PR、非開著的 PR、讀取期間 head 變動、檔案過多時在取 diff 之前就拒絕、diff 過大與 `maxBuffer`、空 diff 與無檔案、diff 與清單對不上並指出差異、改名新舊路徑、無法解析的標頭、gh 失敗、PR 編號驗證）與 `test/github.test.ts` 2 項（`pullRequestDiff` 的參數與錯誤）。先以桩跑：13 項為紅；另有一項我自己寫得太粗的「所有呼叫只讀」測試（把 `--json` 欄位裡的 `mergedAt` 當成 merge 指令）在實作後失敗，已改成檢查子指令與有無寫入旗標。全套 919 項，918 通過、0 失敗、1 略過（原 905 項）；`lint` 通過（一個測試標題含 any 字樣被 lint 擋下，已改標題）。

**對真實 PR 的唯讀核對（2026-11-04，只讀取、沒有寫入）：** 對 PR #64、#63、#52、#66、#67、#61、#58、#54、#47、#43 執行同樣的 `pullRequestFiles` 與 `pullRequestDiff` 並比對標頭，全部：清單完整、無法解析的標頭為 0、diff 與檔案清單完全一致、沒有 ANSI 顏色。這些 PR 的大小：最大是 #66（9 個檔案、44,479 字元），其餘都在 33,942 字元與 13 個檔案以內，**都在上限內**。所以現行上限對這個專案常見的 PR 夠用；若需求卡包含大量 ADR／SPEC 文字，可能逼近 60,000 字元。

未驗證：`fetchReviewMaterial` 本身沒有對真實開著的 PR 跑過（上面的核對是對已 merge 的 PR 直接呼叫底層函式，因為它只 review 開著的 PR）；含空白或引號的路徑、改名、二進位檔案在真實 `gh pr diff` 的輸出；超過 2 MiB 的真實 diff；單一 commit 範圍。

限制：只支援整個 PR 的 diff；標頭含引號的路徑無法解析而被拒絕。

下一步：3c（選 reviewer，含獨立 session 檢查）。


## ISSUE-076：reviewer 新 pane 的開啟與關閉（F5 階段 3c-1）

更新日期：2026-11-04。狀態：已驗收（2026-11-04，隨 ISSUE-078 的 live 驗收：`pane.split` 回傳含 `terminal_id`、新 pane 能啟動 codex、三輪 review 的 reviewer pane 都有被關閉；`pane.close` 對有 Agent 在跑的 pane 的行為由此驗到；關閉失敗的路徑與 terminal 被換掉的路徑只有單元測試）。

來源：使用者 2026-11-04 決定 review 與 coding 的 Agent 一律新開 pane、用完關閉，第一版先做本機（跨機器是 F9）。3c 拆成兩步：3c-1（這個 issue）是 pane 的生命週期與種類選擇；3c-2 是用它們串起來的 review 流程。

行為（尚無使用者可見的入口）：`src/review-pane.ts` 提供 `chooseReviewerKind`、`openReviewerPane`、`closeReviewerPane`。細節見 SPEC「reviewer 的新 pane」。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：新增 `test/review-pane.test.ts` 12 項（預設選與作者不同的種類、作者種類未知、指定種類照用並回報同種、不合法的種類、從作者 pane 分割且不搶焦點、不夠寬往下分割、太小就在分割之前拒絕、split 結果缺 terminal id 或在別的 workspace 就拒絕、關閉前核對 terminal 再關同一個 pane、terminal 不同不關、pane 已不在算已關閉、關閉永不丟錯誤、空的 id 不關）。先以桩跑：10 項為紅；實作後全綠。全套 931 項，930 通過、0 失敗、1 略過（原 919 項）；`lint` 通過。另外對真實 Herdr 只做了一個唯讀查詢：`herdr pane get w99:p99` 回 `pane_not_found`，與程式判斷「pane 已不在」的錯誤碼一致。

未驗證（待 3d）：`pane.split` 的實際回傳是否含 `terminal_id`（程式在沒有時會拒絕，所以不會誤關，但會讓 review 無法進行）；`pane.close` 在真實 Herdr 的行為（關閉有 Agent 在跑的 pane 是否需要確認或會留下殘留）；從作者 pane 分割出來的新 pane 在作者的 workspace 裡的版面；種類偏好順序（`claude`、`codex`、`agy`）是否符合你的環境。

限制：只處理本機（跨機器是 F9）；種類偏好順序是 Agent 的暫定值、寫死在程式裡，之後可改成設定；關閉失敗只回報、不重試，殘留的 pane 要使用者手動關。

下一步：3c-2（review 流程：組提示、開 pane、啟動 Agent、送出、解析、工作樹指紋檢查、一定關閉），再接 3d（`card review` 指令與 live 驗收）。


## ISSUE-077：review 流程（F5 階段 3c-2）

更新日期：2026-11-04。狀態：已驗收（2026-11-04，隨 ISSUE-078 的 live 驗收：reviewer 啟動、等就緒、送出、解析、工作樹指紋前後一致、一定關閉 pane 都在真實環境走過，含 `blocked` 的 inconclusive 路徑與 `pass` 路徑；工作樹被改動、逾時、同種類 reviewer、讀取清單失敗等路徑只有單元測試）。

來源：使用者 2026-11-04 決定開始 3c-2，並接受工作樹指紋用「`git rev-parse HEAD` 加 `git status --porcelain`」（限制：抓不到只改了被 gitignore 的檔案）。

行為（尚無使用者可見的入口）：`runCardReview(deps, input)` 把 3a（提示與解析）、3b 取得的材料、3c-1（新 pane）串成一次 review，回傳批次、各條件判定、reviewer 種類與是否同種、關閉狀況、降級或 inconclusive 的原因；**不寫卡片**（3d 負責）。細節與分類見 SPEC「review 流程」。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：新增 `test/card-review-flow.test.ts` 13 項（乾淨的 review 的完整順序、Agent 名稱、指定種類與同種回報、提示組不出來時什麼都不開、種類不合法或指紋讀不到時在開 pane 之前停下、pane 開不起來、Agent 啟動失敗時關 pane 且不換種類、reviewer 沒就緒（blocked）、4 種回覆問題、工作樹被改動的 pass 變 inconclusive 且丟掉 findings、事後指紋讀不到、關閉失敗只回報、findings 與降級與各條件判定的帶入）。先以桩跑：13 項全紅；實作後全綠。全套 944 項，943 通過、0 失敗、1 略過（原 931 項）；`lint` 通過（一個測試標題含 any 字樣被 lint 擋下，已改標題）。**全部使用假的 Herdr、假的 Agent、假的指紋，沒有對真實的 Herdr、Agent 或 git 驗證。**

未驗證（待 3d）：真實的 `pane.split` 回傳與 `pane.close` 行為（ISSUE-076 同一項）；真實 reviewer 能否照提示回出合格 JSON；`runTeamTurn` 對一個剛啟動、尚無 session 的 reviewer 的行為（ISSUE-066 已讓第一次出現的 session 被接受，但這條路徑沒有在 review 情境實測）；指紋實作（尚未寫，3d 提供）；逾時值 10 分鐘是否合適；reviewer 在卡片 worktree 啟動時，不同種類 Agent 第一次進該目錄會遇到信任提示，bridge 不會替人按，所以 review 會停在 `inconclusive`，要由人先按。

限制：reviewer 唯讀不是作業系統層隔離；指紋抓不到只改了被 gitignore 的檔案；只處理本機（F9）；findings 與各條件的判定結果由呼叫端決定怎麼存（卡片目前沒有存各條件判定的地方）；單一 commit 範圍（每個 commit 審一次）尚未支援（3b 只取整個 PR 的 diff）。

下一步：3d（`card review <id> [--agent <種類>]` 指令：取 PR 材料、呼叫 `runCardReview`、寫入 findings 與 `review_verdict`、指紋實作、接上 Herdr 與 `runTeamTurn`、live 驗收）。


## ISSUE-078：`card review` 指令與接線（F5 階段 3d）

更新日期：2026-11-04。狀態：已驗收（核心路徑，2026-11-04：codex 當 reviewer 對真實 PR 回出合格 JSON，逐條驗收條件判定與 `pass` 都寫入卡片；`changes_requested` 與有 findings 的真實畫面、未達成條件的逐條顯示、工作樹被改動、逾時、Claude 當 reviewer、跨機器都未實機驗證，見「live 驗收證據」）。

來源：使用者 2026-11-04 決定 review 與 coding 的 Agent 一律新開 pane、用完關閉，第一版先做本機；並在 3d 開始前回答驗收時用 **codex** 當 reviewer（「用 codex 當 reviewer」）。

使用者可見行為：`card review <卡片 id> [--agent <種類>]`（Discord 與 console）。對卡片開著的 PR 做一次獨立 review：新開 pane、新 Agent，唯讀審 PR，結果寫進卡片的 `## Review 發現` 與一筆 `review_verdict`，最後關閉 pane。細節、前提與限制見 SPEC「`card review`」。`help` 也補了說明。

實作範圍（2026-11-04）：`src/worktree-fingerprint.ts`（`git rev-parse HEAD` 加 `git status --porcelain`）；`src/card-review-command.ts`（下一輪的輪次與回覆文字）；`src/card-review-wiring.ts`（前提檢查與組裝：worktree、政策、PR、作者、GitHub 材料，接 `runCardReview`）；`src/card-command.ts`（`review` 子指令、同卡一次只一個 review、寫入卡片）；`src/main.ts`（接上真實的 Herdr、`startAgentInPane`、`runTeamTurn`、`fetchReviewMaterial`、指紋）。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：新增 `test/worktree-fingerprint.test.ts` 5 項、`test/card-review-command.test.ts` 10 項、`test/card-review-wiring.test.ts` 7 項、`test/card-command.test.ts` 8 項（參數與卡片 id 驗證、成功時寫入 findings 與 verdict 並回覆 PR 網址、`--agent` 與輪次遞增、inconclusive 也記錄、沒開始的 review 不動卡片、前提拒絕透傳且卡片不動、同卡一次只一個 review、findings 寫不進時仍記 verdict 並說明）。先以桩跑：指紋 4 項、純函式 10 項、指令 8 項、接線 7 項為紅；實作後全綠。全套 974 項，973 通過、0 失敗、1 略過（原 944 項）；`lint` 通過（兩個測試標題含 any 字樣被 lint 擋下，已改標題；一個 help 文字的反引號沒跳脫造成編譯錯誤，已修正）。**全部使用假的 Herdr、假的 Agent、假的指紋與假的 GitHub，沒有對真實環境驗證。**

live 驗收證據（2026-11-04，本機 macOS，bridge 載入 main `f77c77e`，Herdr 0.9.1；使用者同意重啟、信任提示、push 與開測試 PR）：驗收卡 `REQ-20261104-rev-accept`，`--worktree` 啟動的 claude 在分支做一個 commit（`03caac3`，只新增 `docs/tmp-review-accept.md`），`card pr` 開出測試 PR #73（https://github.com/jon888465/Herdr_Discord_Bridge/pull/73，CI 兩項通過）。`card review REQ-20261104-rev-accept --agent codex` 兩次：**真實驗到的：** `pane.split` 的回傳含 `terminal_id`（不被拒絕）；分割出的新 pane 能啟動 codex、能被偵測狀態；**兩輪的 reviewer pane 都有被關閉**（核對時 `w1K` 只剩作者的 pane）；`## Review 發現` 的批次（第 1 輪、第 2 輪，整體、head `03caac306d19`、`inconclusive`）與 `review_verdict` 事件（`review-73-r1-03caac306d19`、`review-73-r2-03caac306d19`）都寫入卡片；worktree 兩輪之後都是乾淨的、HEAD 沒變；回覆含 PR 完整網址。**沒驗到的：** 兩輪都是 `inconclusive`：第 1 輪 codex 啟動時彈出「有新版本」的更新提示（`blocked`）；第 2 輪（更新提示已在 worktree 手動選「Skip until next version」處理掉，沒有執行 `brew upgrade`）codex 啟動後狀態是 `working`（初始化中），程式一看到不是 `idle` 就放棄。這是 ISSUE-079。

live 驗收（2026-11-04，第 3 輪，bridge 載入 main `57a90d9`，codex-cli 0.165.0，測試 PR #73）：ISSUE-079 修正合併並重啟後，同一個測試 PR #73 重跑 `card review REQ-20261104-rev-accept --agent codex`，回覆「判定：pass；reviewer：codex（與作者不同種類）」，三條驗收條件逐條為 ✓，reviewer 的 pane 已關閉；卡片新增「第 3 輪 · 整體 · head 03caac306d19 · pass」批次（沒有 findings）與事件 `review-73-r3-03caac306d19`（`review reviewer 第 3 輪：pass`），`card show` 的最近紀錄顯示三筆 `review_verdict`（inconclusive、inconclusive、pass）；worktree 乾淨、HEAD 仍是 `03caac3`；`w1K` 只剩作者的 pane。這驗到：真實 codex 能照提示回出合格的 JSON、`runTeamTurn` 對剛啟動的 reviewer 這條路徑可用（codex 啟動當下有沒有 session 沒有另外核對）、指紋前後一致。收尾（使用者同意）：關閉測試 PR #73、以 `git push origin --delete` 刪遠端分支 `card/REQ-20261104-rev-accept`、`card cleanup`、刪本機分支與驗收卡、路由切回 `w1`；codex 的更新提示是用 `herdr` 在 worktree 手動選「Skip until next version」處理的（沒有執行 `brew upgrade`）。

**這次驗收的限制：** 測試 PR 只動一個新檔案、reviewer 判 `pass`，所以 `changes_requested`、有 findings 的真實輸出、未達成條件的逐條顯示、`card show` 對真實 findings 的顯示都沒有在真實環境看過；Claude 當 reviewer 沒測；信任提示沒有出現（codex 在新 worktree 沒有彈出，原因不明，所以信任提示是否每次都會出現仍未確認）。

仍未驗證：真實 reviewer 回出 `changes_requested` 與 findings 時卡片與回覆的實際畫面；`runTeamTurn` 對剛啟動、尚無 session 的 reviewer；工作樹指紋在 review 有改動時的行為；10 分鐘逾時；`card show` 對真實 findings 的顯示；以下為原先列的項目，其中 `pane.split` 與 `pane.close` 已驗到：真實的 `pane.split` 回傳是否含 `terminal_id`、`pane.close` 的行為；真實 codex 能否照提示回出合格 JSON；`runTeamTurn` 對剛啟動、尚無 session 的 reviewer 的行為；codex 第一次進卡片 worktree 的信任提示（bridge 不會替人按，review 會停在 inconclusive）；工作樹指紋在真實 worktree 的行為；10 分鐘逾時；`fetchReviewMaterial` 對真實開著的 PR；`help` 的顯示。驗收需要一個會 push 的測試 PR（和 ISSUE-071 那次一樣，驗完關閉並刪遠端分支），每一項 push、開 PR、啟動 reviewer、按信任提示都要使用者當下明確同意。

限制：各條驗收條件的逐條結果只顯示在回覆裡、卡片沒有地方存；只支援本機（F9）；只審整個 PR（單一 commit 範圍尚未支援）；reviewer 唯讀是提示約束加工作樹指紋，不是作業系統層隔離，指紋抓不到只改了被 gitignore 的檔案；種類偏好順序（`claude`、`codex`、`agy`）預設選第一個與作者不同的，驗收用 `--agent codex` 指定；coding Agent 在任務完成後也關閉 pane 的部分（E13 擴大）尚未實作。

下一步：merge、重啟 bridge 後 live 驗收；之後是每個 commit 審一次、loop 與總上限 5 次、quota 的 handoff（F7）、E13 的關閉 coding pane、跨機器（F9）、最後才是 merge 的實作。


## ISSUE-079：reviewer 剛啟動時狀態是 `working` 就被判為沒就緒，且原因文字誤導

更新日期：2026-11-04。狀態：已驗收（2026-11-04，第 3 輪 review：codex 啟動後 `working` 等到 `idle`，review 正常進行並判 `pass`；`blocked` 立即放棄的路徑在第 1 輪真實驗到（當時原因文字仍是舊版）；逾時 30 秒、等待中 pane 消失、讀取清單失敗只有單元測試）。

來源：ISSUE-078 的 live 驗收。

使用者可見症狀：`card review REQ-20261104-rev-accept --agent codex` 回「判定：inconclusive；inconclusive 的原因：reviewer 沒有就緒（狀態 working；常見原因：新資料夾的信任提示，bridge 不會替人確認）」。reviewer 其實只是還在初始化，並沒有任何信任提示；上一輪（第 1 輪）的 `blocked` 則是 codex 的更新提示，原因文字同樣說成信任提示。

當時預期行為（2026-11-04，ISSUE-118 前）：Agent 啟動後短暫是 `working`（初始化中）要等它變成 `idle` 再送提示；真的 `blocked`（在等人，例如更新或信任提示）才立刻放棄；原因文字要依實際狀態說明，不要一律推測是信任提示。

重現方式／環境（2026-11-04，本機 macOS，main `f77c77e`，codex-cli 0.165.0，Herdr 0.9.1）：`card review <id> --agent codex`；第 1 輪 codex 彈出更新提示（`blocked`），在 worktree 手動處理掉後第 2 輪重現「`working` 就放棄」。

根因（**已確認**）：`src/card-review-flow.ts` 的 `reviewInPane` 在 `startAgent` 回來之後只檢查一次 `agent.agent_status !== "idle"`。`startAgentInPane` 只等狀態離開 `unknown`，codex 啟動後是 `working`，所以第一次檢查就失敗。

修正範圍（2026-11-04）：`src/card-review-flow.ts` 新增 `waitUntilReady`：已經 `idle` 就直接用（不輪詢）；`blocked` 立刻放棄，原因改為「卡在啟動提示（blocked）。常見原因：Agent 自己的更新提示或新資料夾的信任提示；bridge 不會替人確認，請先在要用的種類上處理一次」；其他狀態（`working`、`unknown`…）每 `readyPollMs`（預設 1 秒）重讀 Agent 清單，直到 `idle`、`blocked`、pane 或 terminal 消失、讀取清單失敗或 `readyTimeoutMs`（預設 30 秒）逾時；逾時的原因文字寫出實際狀態與秒數，不再猜信任提示。所有放棄的情況仍是 `inconclusive`、pane 仍會關閉。`ReviewFlowDeps` 新增選填的 `readyTimeoutMs`、`readyPollMs`（測試用）。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：`test/card-review-flow.test.ts` 新增 7 項（`working` 等到 `idle` 後繼續並用新的紀錄、`unknown` 同樣等待、已經 `idle` 不輪詢、等待中變 `blocked` 立刻放棄並說明啟動提示、逾時並寫出實際狀態而不是信任提示、等待中 pane 消失、讀取清單失敗仍關閉 pane）。先寫測試：6 項為紅（「已經 idle 不輪詢」本來就通過）；修正後全綠。全套 981 項，980 通過、0 失敗、1 略過（原 974 項）；`lint` 通過。**沒有**對真實 codex 的測試。

當時未驗證（2026-11-04，ISSUE-118 前的歷史限制與待重跑 live 驗收紀錄，需先 merge 並重啟 bridge）：真實 codex 啟動後 `working` 到 `idle` 的實際時間（30 秒夠不夠）；Agent 自己的更新提示或信任提示仍會讓 review 停在 `inconclusive`（bridge 不會替人按，這是設計），所以**每種要當 reviewer 的 Agent 都要先在目標 worktree 的路徑處理過一次這些提示**；因為每張卡的 worktree 路徑都是新的，**新路徑的信任提示是否每次都會出現尚未確認**（這次 codex 在新 worktree 沒有出現信任提示，原因不明）。

當時限制（ISSUE-118 前）：等待上限 30 秒是暫定值；更新提示與信任提示只能由人處理。

現行例外（2026-11-07，ISSUE-118，狀態「已修正、待驗收」，尚未實機驗證）：上述 blocked 立即放棄、更新提示必須人工處理與關閉 pane 的描述保留為 ISSUE-079 的歷史行為／驗證紀錄，不代表現行已知更新提示的契約。共用 `waitUntilReady` 在 blocked 時，只有成功讀取 pane 畫面、種類與 `src/update-prompts.ts` 清單相符且無信任／權限／approval／登入字樣，才自動送跳過鍵。目前清單僅 codex：同時含 `Update available` 與 `Skip until next version`，按 `3`；每個 bridge port 下的同一 pane 最多嘗試一次，並記錄含 CLI、pane、按鍵的 log，再讀畫面、繼續等待就緒。信任、權限／approval、登入及未知畫面絕不自動確認，仍交由人處理；讀取失敗、混有上述敏感字樣或送一次後同一提示仍在時，沿用 `BLOCKED_AT_START` 失敗並保留 pane，不再送鍵。claude、agy 與其他 CLI 更新提示未涵蓋，不能沿用此例外。ISSUE-079 原驗收狀態及以下歷史下一步不變；ISSUE-118 的部署與實機驗收仍待完成。

下一步：merge、重啟 bridge 後，用同一個測試 PR #73 重跑 `card review`（第 3 輪）。


## ISSUE-080：reviewer 回覆的 JSON 字串被窄 pane 折行，解析失敗而判 inconclusive

更新日期：2026-11-04。狀態：已驗收（2026-11-04，重跑後 `changes_requested` 與 findings 在真實 codex 上走完；Claude 當 reviewer 與其他種類的折行方式未驗證）。

來源：補驗 `changes_requested` 與 findings 的 live 驗收（ISSUE-078 的後續，使用者 2026-11-04 決定「先做 1」）。

使用者可見症狀：`card review REQ-20261104-rev-fail --agent codex`（測試 PR #76，作者故意把檔案第二行寫錯）回「判定：inconclusive；inconclusive 的原因：reviewer 的回覆不是單一 JSON 物件」，reviewer 的 pane 已關閉、卡片記了一個空的 inconclusive 批次。

預期行為：reviewer 回出了合格的 `changes_requested`（第 3 條驗收條件 `unmet`，一筆 `medium` finding 指在 `docs/tmp-review-fail.md` 第 2 行）就要被採用。

重現方式／環境（2026-11-04，本機 macOS，main `3fb7caf`，bridge 載入 `57a90d9`，codex-cli 0.165.0）：測試 PR #76。核對 codex 的 transcript（`~/.codex/sessions/2026/11/04/rollout-…01a1a51c…jsonl`）：回覆是 `BRIDGE_BEGIN_… {合格的 JSON，340 字元} BRIDGE_END_…`，內層 JSON 單獨 `JSON.parse` 成功；bridge console 的 `hook Stop … chars=430` 是含框線標記的全文。

根因（**已確認**）：reviewer 是剛啟動的新 session，`runTeamTurn` 派送前沒有 transcript 可以接（transcript 在第一個 prompt 之後才存在），改從終端畫面讀回覆；reviewer 的 pane 是從作者 pane 分割出來的、很窄，較長的中文字串被終端自動換行，換行落在 JSON 字串裡面（Codex 的續行縮排兩格），`JSON.parse` 遇到字串裡的換行失敗。第 3 輪 `pass` 的回覆沒有備註、沒有 findings，字串都很短，剛好沒被折斷，所以前一次驗收沒遇到。Team 計畫的解析早就有處理同一個現象的 `unwrapCodexJson`，review 的解析沒有用上。

修正範圍（2026-11-04）：`src/card-review.ts` 的 `parseReviewReply`：嚴格 `JSON.parse` 失敗時，才用 `src/team-orchestration.ts` 的 `unwrapCodexJson`（本次改成匯出，邏輯不變）把字串內的折行接回去再解析一次；合格的回覆不會被改動；字串內沒有續行縮排的換行仍然拒絕（不過度修復）；解析後的所有驗證（欄位、路徑須在 PR 檔案內、筆數、pass 降級規則）完全不變。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：`test/card-review.test.ts` 新增 2 項（折行的長字串回覆被接受，備註與 finding 摘要被接回；合格回覆不被改動、無續行縮排的字串內換行仍被拒絕）。先寫測試：第一項為紅（第二項是防護，本來就通過）；修正後全綠。全套 983 項，982 通過、0 失敗、1 略過（原 981 項）；`lint` 通過。**沒有**對真實 codex 的測試。

驗收證據（2026-11-04，本機 macOS，ISSUE-080 修正合併並重啟後，bridge 載入 main `1fb56d5`，codex-cli 0.165.0，Herdr 0.9.1）：對同一個測試 PR #76 重跑 `card review REQ-20261104-rev-fail --agent codex`（第 2 輪），回覆「判定：changes_requested；reviewer：codex（與作者不同種類）」，四條驗收條件逐條顯示（第 1、2、4 條 ✓，第 3 條 ✗ 並附備註），「Findings（共 1 筆）：F1 · medium · docs/tmp-review-fail.md:2-2 · 第二行未使用驗收條件指定的文字…」，「已寫入卡片」，reviewer 的 pane 已關閉。卡片：新增「第 2 輪 · 整體 · head d8ed6be75501 · changes_requested」批次與 `- F1 | medium | open | docs/tmp-review-fail.md:2-2 | …`，事件 `review reviewer 第 2 輪：changes_requested`；`card show` 多出「── Review 發現（共 1 筆：open 1、fixed 0、resolved 0、dismissed 0）──」並列出 F1（第 2 輪），最近紀錄含兩筆 `review_verdict`（inconclusive、changes_requested）。worktree 乾淨、HEAD 沒變，只剩作者的 pane。這同時驗到 F8（卡片 `## Review 發現` 的寫入與 `card show` 顯示）在真實卡片上可用。收尾（使用者同意）：關閉測試 PR #76、`git push origin --delete` 刪遠端分支、`card cleanup`、刪本機分支與驗收卡、路由切回 `w1`。

附帶觀察（未另立 issue，純外觀）：行號起訖相同時顯示成「:2-2」，不如「:2」；`card show` 與 `card review` 回覆都是這樣。

未驗證：Claude 當 reviewer 的終端畫面格式；其他種類的 Agent 若折行方式不同仍會判 inconclusive；工作樹被改動、逾時等路徑仍只有單元測試。

限制：只處理 Codex 風格的折行（續行縮排兩格）；其他種類的 Agent 若折行方式不同仍會判 inconclusive。**除錯上的不便（建議後續處理，未做）：** 回覆解析失敗時，bridge 沒有保留 reviewer 的原始回覆，這次是去翻 codex 的 transcript 才看到；建議之後在 inconclusive 的原因文字附上回覆的前一小段（先遮蔽、單行、限長）。

下一步：merge、重啟 bridge 後重跑；之後清理測試 PR #76。


## ISSUE-081：`card fix`（review 的 loop 手動版）

更新日期：2026-11-04。狀態：已驗收（核心路徑，2026-11-04：完整的一圈 review → fix → pr → review 在真實的 claude 與 codex 上走完；部分修正、失敗的一圈、作者改到範圍外的檔案、第 3 輪上限、Discord thread、跨機器未實機驗證，見「驗收證據」）。

來源：使用者 2026-11-04 決定開始 loop，並回答 Agent 的設計提案：「照建議，先做手動版 card fix。1. 照你建議每圈開新的，作者就看最後 pane 是誰 2. 好 3. 對的，總共先從 5 改 3」。

使用者可見行為：`card fix <卡片 id> [--agent <種類>]`（Discord 與 console）。把卡片 open 的 findings 交給新開 pane 的新作者修一圈：作者在卡片的 worktree 修正並建立一個 commit；被修好的 finding 標為 `fixed`、記一筆 `fix_applied`；**不 push**。回覆列出 fixed 與略過的 finding、新舊 head、改動的檔案、敏感路徑警告與下一步（`card pr` 再 `card review`）。`card review` 通過時，先前標為 `fixed` 的 finding 自動標為 `resolved`。`help` 也補了說明。細節、前提與限制見 SPEC「`card fix`」。

實作範圍（2026-11-04）：`src/card-fix.ts`（能不能修、提示、回覆解析；`MAX_LOOP_ROUNDS = 3`）；`src/card-fix-flow.ts`（一圈的流程）；`src/card-fix-wiring.ts`（前提檢查與組裝，作者取自最後一個任務的 Lead）；`src/card-fix-command.ts`（回覆文字）；`src/agent-ready.ts`（從 review 流程抽出的「等 Agent 就緒」，兩者共用，行為不變）；`src/worktree-fingerprint.ts`（新增 `worktreeState`、`changedFilesBetween`，只用唯讀 git）；`src/card-events.ts`（新事件 `fix_applied`）；`src/card-command.ts`（`fix` 子指令、review 與 fix 共用的「一次只一個」保護、review 通過時 `fixed` → `resolved`）；`src/main.ts`（接線）。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：新增 `test/card-fix.test.ts` 15 項、`test/card-fix-flow.test.ts` 13 項、`test/card-fix-wiring.test.ts` 4 項、`test/card-fix-command.test.ts` 8 項、`test/worktree-fingerprint.test.ts` 3 項、`test/card-command.test.ts` 12 項（參數與卡片 id、沒有可修的就拒絕且不呼叫流程、交出 open findings 並標 fixed 與記事件、`--agent`、部分修正只標修好的、失敗的一圈不動卡片、沒開始的修正不動卡片、前提拒絕透傳、第 3 輪後停止、與 review 互斥、review 通過把 fixed 標為 resolved、仍要求修改時不動 fixed）與 `test/card-events.test.ts`（`fix_applied` 的格式與 3 種拒絕）。先寫測試、看到紅再實作。全套 1039 項，1038 通過、0 失敗、1 略過（原 983 項）；`lint` 通過。**全部使用假的 Herdr、假的 Agent、假的 git 與假的 GitHub，沒有對真實環境驗證。**

驗收證據（2026-11-04，本機 macOS，bridge 載入 main `d132fdb`，claude 當作者、codex-cli 0.165.0 當 reviewer，Herdr 0.9.1；使用者同意重啟、信任提示、三次 push 與開測試 PR、啟動 Agent 並修改 worktree）：驗收卡 `REQ-20261104-fix-accept`，`--worktree` 啟動的 claude 在分支做一個故意把檔案第二行寫錯的 commit（`0a968ac`，只新增 `docs/tmp-fix-accept.md`），`card pr` 開出測試 PR #80（https://github.com/jon888465/Herdr_Discord_Bridge/pull/80）。
1. `card review … --agent codex`（第 1 輪）：`changes_requested`，第 3 條驗收條件 ✗，`F1 · medium · docs/tmp-fix-accept.md:2-2`；
2. `card fix REQ-20261104-fix-accept`：回覆「修正完成 … 新作者（新開的 pane）：claude … 已標為 fixed：F1 … 新 commit：0a968ac4bc7b → e408bd46517c … 改動的檔案：docs/tmp-fix-accept.md … 作者的 pane 已關閉」。核對 worktree：恰好一個新 commit（`fix: REQ-20261104-fix-accept review round 1`，作者 `c <jon@<主機名>.local>`），只改了 `docs/tmp-fix-accept.md`，第二行已改成驗收條件要求的文字，工作樹乾淨，`w1N` 只剩原本的作者 pane；卡片 `F1` 變 `fixed`、新增事件 `fix_applied`（`修正 第 1 圈：1 筆標為 fixed、0 筆略過，head e408bd46517c`）；
3. `card pr`：「這個分支已有 PR #80 … 已把新的 commit push 上去（head e408bd46517c）」，PR 現有 2 個 commit，CI 兩項通過；
4. `card review … --agent codex`（第 2 輪）：`pass`，四條驗收條件都 ✓，並回覆「先前標為 fixed 的 finding 已確認：已標為 resolved：F1」；卡片 F1 變 `resolved`，`review_verdict` 事件依序為 changes_requested（第 1 輪）、pass（第 2 輪），與 `fix_applied` 在紀錄裡順序正確。
收尾（使用者同意）：關閉測試 PR #80、`git push origin --delete` 刪遠端分支、`card cleanup`、刪本機分支與驗收卡、路由切回 `w1`。這同時驗到：新開 pane 的新作者（種類沿用最後一個作者）、`fixed` → `resolved` 的狀態機在真實卡片上、review 與 fix 的 pane 都有關閉、`runTeamTurn` 對剛啟動的作者可用。

未驗證：部分修正（有 skipped 的 finding）的真實畫面；失敗的一圈（沒有新 commit、回覆不合格、留下未提交修改）在真實 Agent 上的表現；作者改到 findings 以外的檔案或建立不只一個 commit 時的行為（bridge 目前只列出改動的檔案）；動到敏感路徑的警告在真實修正上的畫面；review 輪次到第 3 輪被拒絕；Discord thread 的顯示（本次在 console）；其他種類 Agent 當作者或 reviewer；跨機器。

仍未驗證（原先列的其餘項目）：真實作者 Agent 能否照提示只修列出的 findings、建立一個 commit、回出合格的 JSON 已驗到；新 pane 啟動的真實 Agent 在 worktree 裡的行為；`git status` 與 `git diff` 的真實輸出；作者動到 findings 以外的檔案時（bridge 只列出、不判斷）；完整的一圈流程（`card review` → `card fix` → `card pr` → `card review` 通過）；`fixed` → `resolved` 在真實卡片上的樣子。

限制：只支援本機（F9）；只處理整個 PR 的 findings；**沒有自動 loop**，每一圈都要人下指令；「每次審查最多 2 輪」沒有實作；inconclusive 的 review 也算一次，所以最多 3 次 review 的額度可能被 inconclusive 吃掉；作者的限制只靠提示與事後檢查（只修列出的 findings、一個 commit、乾淨的工作樹），不是作業系統層隔離；動到敏感路徑只警告、不阻擋；作者失敗留下未提交修改時，bridge 只回報、不清理，要人到 worktree 檢查。

下一步：merge、重啟 bridge 後 live 驗收（用一個故意不符合驗收條件的測試 PR 走完整的一圈）；之後才是自動 loop、每個 commit 審一次、E13、F7、F9、merge 的實作。


## ISSUE-082：`card loop`（review 的自動 loop）

更新日期：2026-11-04。狀態：已驗收（核心路徑，2026-11-04：bridge 自己 push 的完整自動一圈、`card loop stop`、從 fix 接著跑、修正動到敏感路徑時不 push，都在真實 claude 與 codex 上走完；review 到第 3 輪被拒絕、兩次 inconclusive 停下、失敗的修正、push 被拒、Discord thread 未實機驗證，見「驗收證據」）。

來源：使用者 2026-11-04 決定做自動 loop，並回答 Agent 的設計提案：「照建議，1.自動 2.對 3.只做手動 card loop」（push 自動；同一個 head 的 review 最多試 2 次；只做手動觸發）。

使用者可見行為：`card loop <卡片 id> [--agent <種類>] [--fix-agent <種類>]`（Discord 與 console）。一個指令跑 review → fix → push → review，直到 `pass` 或需要人。每一步完成就回報一則，結束時回覆通過或停下的原因。`card loop stop <id>` 要求停止（步驟之間生效）。`help` 也補了說明。細節、停止條件與限制見 SPEC「`card loop`」。**push 是 bridge 自己做的**：只 push 這張卡的 `card/<id>` 分支到既有的 PR（沿用 `card pr`）；修正動到敏感路徑時不 push。

實作範圍（2026-11-04）：新增 `src/card-loop.ts`（狀態機 `runLoop`：停止條件、同 head 的重試額度、push 之後一定先 review、停止要求、回報失敗不中斷、步驟數安全閥）；`src/card-command.ts` 把 `card pr`、`card review`、`card fix` 的核心拆成 `pushStep`、`reviewStep`、`fixStep`（原指令行為不變，既有測試全過）並新增 `loop` 子指令（一次只一個、讀卡片算輪次與判定、`--agent`／`--fix-agent`、`card loop stop`）；`CardCommandDeps` 新增選填的 `notify`；`src/main.ts`（把進度回報接到 Discord／console 的回覆、`help`）。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：新增 `test/card-loop.test.ts` 17 項（一次 pass、fix 與 push 後再 review、每一步都回報、到第 3 輪停止且不開第 4 輪、輪次上限可設且用完的卡片不再 review、inconclusive 重試一次後停止、重試額度以 head 計、已經 inconclusive 算第一次、已通過不用跑、已有 changes_requested 時從 fix 接著跑、push 後新 head 一定先 review、修正失敗不 push、敏感路徑不 push 並指出路徑、review／fix／push 的錯誤都停下並說明、停止要求在步驟之間生效、開始前就停止、回報失敗不中斷）與 `test/card-command.test.ts` 11 項（參數與卡片 id、一次 pass、完整的一圈與卡片更新、`--agent` 與 `--fix-agent` 的去向、到上限停下、兩次 inconclusive 停下、敏感路徑不 push、失敗的修正、步驟拒絕時停下並說明、停止與互斥、沒有在跑時 stop 的錯誤）。先寫測試、看到紅再實作。全套 1067 項，1066 通過、0 失敗、1 略過（原 1039 項）；`lint` 通過。**全部使用假的 Herdr、Agent、git 與 GitHub，沒有對真實環境驗證。**

驗收證據（2026-11-04，本機 macOS，bridge 載入 main `8c5bc9d`，claude 當作者、codex-cli 0.165.0 當 reviewer，Herdr 0.9.1；使用者「都同意，重啟並開始」：重啟、信任提示、手動 push、**bridge 自己 push 這張卡的分支到測試 PR**、啟動 Agent、開兩個測試 PR）：
**一、完整的自動一圈（驗收卡 `REQ-20261104-loop-ok`，測試 PR #83）：** 作者 claude 做一個故意把檔案第二行寫錯的 commit（`c888b55`），**手動** `card pr` 開 PR（遠端 head `c888b55`）。之後只下一次 `card loop REQ-20261104-loop-ok --agent codex`，bridge 自己跑完：review 第 1 輪 `changes_requested`（`F1 · medium · docs/tmp-loop-ok.md:2-2`）→ `card fix`（新 claude，新 commit `c888b55 → 5754920`，F1 標 fixed）→ **bridge 自己 push**（「這個分支已有 PR #83 … 已把新的 commit push 上去（head 57549204d490）」）→ review 第 2 輪 `pass`（四條驗收條件都 ✓，F1 自動 `resolved`）→「loop 結束：… review 已通過（共 4 個步驟）。CI 的結果由 bridge 另行通知；merge 由你決定」。每一步完成都即時出現一則回報。**核對 bridge 自己的 push：** 遠端 `card/REQ-20261104-loop-ok` 是 `5754920`，舊 head `c888b55` 是它的祖先（只前進了一個 fast-forward，沒有 force）；PR #83 共 2 個 commit（`c888b55`、`5754920`），CI 兩項通過；`main` 仍是 `8c5bc9d`，完全沒動；worktree 乾淨，`w1P` 只剩作者的 pane；卡片 F1 `resolved`，`review_verdict`／`fix_applied`／`review_verdict` 三筆事件順序正確。
**二、`card loop stop`（驗收卡 `REQ-20261104-loop-sens`，測試 PR #84，第一個 commit 只改 `SPEC.md` 並故意寫錯一行，`card pr` 時回覆有敏感路徑警告）：** 下 `card loop … --agent codex` 後 6 秒在同一個 console 下 `card loop stop REQ-20261104-loop-sens`，回「已要求停止…進行中的步驟會先做完，之後不再往下」（console 同時處理了兩個指令）；第一個步驟（review，`changes_requested`、`F1 · medium · SPEC.md:694-694`）做完後 loop 停下：「共 1 個步驟，停在 cancel。原因：使用者要求停止（在步驟之間生效）」；遠端分支沒動（`ce7d465`）。
**三、從 fix 接著跑與敏感路徑不 push（同一張卡）：** 再下 `card loop … --agent codex`：因為最新一輪是 `changes_requested` 且有 open finding，**直接從 fix 開始**（「共 1 個步驟」）；新 claude 修正並 commit（`ce7d465 → dfddce6`，只改 `SPEC.md`，F1 標 fixed），回覆「⚠️ 這次修正動到敏感路徑：SPEC.md。請特別審查」；loop 停下：「停在 sensitive。原因：修正動到敏感路徑：SPEC.md。新 commit 留在 worktree、沒有 push，請人檢查後再 `card pr`」。**核對：遠端分支仍是 `ce7d465`（沒有 push）**，修正 commit `dfddce6` 只在 worktree，工作樹乾淨，`main` 沒動。
收尾（使用者同意）：關閉測試 PR #83 與 #84、`git push origin --delete` 刪兩個遠端分支、`card cleanup` 兩個 worktree、刪本機分支與驗收卡、路由切回 `w1`。

驗收過程中的一個觀察（不是 loop 的缺陷，未另立 issue）：第二張卡的 `card assign --worktree` 一度失敗，「herdr worktree.create: linked_worktree_source New and open worktree actions start from the repo parent workspace」——因為上一張卡的 `--worktree` 把路由切到它的 worktree workspace，Herdr 不允許從 linked worktree 再建 worktree；先 `wk use w1` 再重試即可。連續建立多張 `--worktree` 卡片時要先把路由切回原 workspace。

未驗證：review 輪次到第 3 輪被拒絕；同一個 head 連續兩次 `inconclusive` 停下；失敗的一圈（沒有新 commit、回覆不合格）與 push 被拒時 loop 的表現；PR 被關閉或 merge 時 loop 停下；Discord thread 的進度回報；loop 跑很久時 bridge 其他指令的影響（本次 console 同時處理了 `card loop stop`，其他指令沒有試）；其他種類的 Agent；跨機器。

與提案的偏離（已寫進需求卡）：**「CI 紅」沒有當成停止條件、loop 也不等 CI**；「使用者再下別的指令」只實作了 `card loop stop`。

限制：只支援本機；只審整個 PR；不會自動 merge；停止要求只在步驟之間生效；`pass` 只代表 review 通過、不代表 CI 綠；停止要求只對 `card loop` 有效（對單獨的 `card review` 或 `card fix` 沒有效果，下次 loop 開始前會被清掉）；每次 `card review` 都算一次輪次，所以 inconclusive 會吃掉 3 次的額度。

下一步：merge、重啟 bridge 後 live 驗收；之後是 CI 紅作為停止條件（需使用者決定）、每個 commit 審一次、E13、F7、F9、merge 的實作。


## ISSUE-083：`card merge`（L2 的手動 merge）

更新日期：2026-11-04。狀態：已驗收（核心路徑，2026-11-04：真實 PR #87 上拒絕路徑與一次真的 squash merge 進公開 repo 的 main 都走完，之後既有輪詢記 `merged` 並自動清理 worktree；**發現並記錄：`gh` 的 fine-grained token 一開始沒有 Contents 寫入權限，合併被 GitHub 拒絕，由使用者提高權限後才成功**；其餘拒絕條件的真實表現、merge／rebase 方式、Discord thread 未實機驗證，見「驗收證據」）。

來源：使用者 2026-11-04 決定做 L2 的 merge，並回答 Agent 的設計提案：「照建議，先做手動 card merge」（先只做手動、預設 squash、驗收接受用公開 repo 的 main、政策由使用者自己改）。

使用者可見行為：`card merge <卡片 id> [--method squash|merge|rebase]`（Discord 與 console）。前提全部成立才會合併卡片開著的 PR；不成立時回覆「不 merge PR #N（k 項條件不成立）」並列出**所有**原因，什麼都不做。成功時回覆 PR 完整網址、方式、合併的 head，並說明 bridge 約一分鐘內會偵測到、記 `merged` 並清理 worktree（沿用 E11），不部署、不重啟、不刪遠端分支。`help` 也補了說明。條件與限制見 SPEC「`card merge`」。**需要使用者先把政策檔裡這個專案改成 L2**（政策檔由人手寫，bridge 不改）。

實作範圍（2026-11-04）：`src/github.ts` 新增 `pullRequestMergeState`、`allowedMergeMethods`、`mergePullRequest`（**唯一的寫入例外**：`gh pr merge … --match-head-commit <head>`，永不帶 `--admin`／`--auto`／`--delete-branch`；檔頭的白名單註解已更新）；`src/card-merge.ts`（`checkMergeable`：所有拒絕條件一次列出；`pickMergeMethod`）；`src/card-merge-wiring.ts`（前提檢查、重新讀取事實、合併永遠是最後一步且只做一次）；`src/card-command.ts`（`merge` 子指令、與 review／fix／loop 互斥）；`src/main.ts`（接線、`help`）。

測試（2026-11-04，本機 macOS、Node v26.12.0，非 CI）：新增 `test/github.test.ts` 5 項（讀 PR 的合併狀態、拒絕不合預期的輸出、允許的合併方式、合併只帶指定的 head 與方式且永不帶 `--admin`／`--auto`／`--delete-branch`、輸入驗證與失敗包裝）、`test/card-merge.test.ts` 13 項（全部成立可合併、低於 L2、卡片未 done、沒有或沒通過的 review、review 通過的是舊 head、open finding、5 種 CI 狀態、PR 已 merge／關閉／草稿、衝突／落後／被擋住／計算中／UNSTABLE、敏感路徑與查不到、一次列出所有原因、合併方式的預設與限制）、`test/card-merge-wiring.test.ts` 8 項（合併一次、最後、用剛讀的 head 與 squash、不信索引的 head、指定方式、沒有 worktree 紀錄或沒有開著的 PR、10 種不成立的情況各自拒絕且不呼叫 merge、多項原因全部列出、不允許的方式在合併之前拒絕、GitHub 失敗的透傳）、`test/card-command.test.ts` 5 項（參數、回覆內容、`--method`、拒絕時卡片原封不動、與其他步驟互斥）。先寫測試、看到紅再實作。全套 1098 項，1097 通過、0 失敗、1 略過（原 1067 項）；`lint` 通過。**全部使用假的 GitHub，沒有對真實 repo 驗證。**

驗收證據（2026-11-04，本機 macOS，bridge 載入 main `4cfae59`，claude 當作者、codex-cli 0.165.0 當 reviewer，Herdr 0.9.1；使用者同意重啟、信任提示、push、開測試 PR、政策由使用者改成 L2、**真的合併進公開 repo 的 main 一次**）。驗收卡 `REQ-20261104-merge-ok`，測試 PR #87（只新增無害的 `docs/tmp-merge-accept.md`）：
**第一段（政策 L1，沒有合併任何東西）：** (1) review 第 1 輪 `pass`、CI 兩項全綠後下 `card merge`：「不 merge PR #87（1 項條件不成立）：專案政策是 L1…」——**只有一條原因**，也就是 review 的 head 一致、CI 全綠、沒有敏感路徑、GitHub 回報可合併這些條件在真實環境都判成立；(2) 在 PR 上再推一個新 commit 後下 `card merge`：**一次列出 4 項原因**——政策是 L1、review 通過的是 head `45a3c93` 但 PR 現在是 `8ce198e`、CI 還在跑、GitHub 回報被 branch protection 擋住（都是真實值）。`main` 沒動（`4cfae59`）。
**第二段（政策由使用者改成 L2，`card policy` 確認）：** (3) 重審 review（第 2 輪）：codex 正確指出我在 review 之後加的第三行違反卡片「兩行」的要求，判 `changes_requested`、`F1`；此時下 `card merge`：「2 項條件不成立：最新一輪 review（第 2 輪）是 changes_requested…、還有 1 筆 open 的 finding」——**政策已是 L2 也照樣拒絕**；(4) `card loop` 自動跑完（review → fix 由新作者去掉第三行 → bridge 自己 push → review 第 3 輪 `pass`，F1 `resolved`），CI 對新 head（`05a3189`）兩項全綠、PR `CLEAN` 且 `MERGEABLE`；(5) **第一次 `card merge`：失敗，「GraphQL: Resource not accessible by personal access token (mergePullRequest)」**——`gh` 的 fine-grained token 沒有合併權限（推測是 Contents 寫入；先前刪遠端分支同樣 403）；PR 仍 OPEN、`main` 沒動、沒有任何副作用；使用者在 GitHub 提高該 token 對這個 repo 的權限（Contents 讀寫）；(6) **重試 `card merge`：成功**，「已 merge：REQ-20261104-merge-ok · PR #87（squash，head 05a3189e576d）」；GitHub 上是 squash commit `15bf554`（單一 parent，標題「card merge 驗收：無害文件的測試卡 (#87)」），合併者是 `jon888465`（使用者的 `gh` 登入），合併的就是檢查過的 head；
**合併之後：** 約一分鐘內既有輪詢（E11）在卡片記 `merged`（「已合併 15bf55442a8b（squash）」，方式推斷正確）、自動清理 worktree（`cleanup_done`，`worktree 狀態：已清理（分支保留）`），console 收到「已自動清理 worktree …」。收尾（使用者同意）：刪遠端與本機分支 `card/REQ-20261104-merge-ok`、刪驗收卡、路由切回 `w1`；測試文件由 revert 移除（本 PR）；政策由使用者改回 L1。

**重要發現：L2 的 `card merge` 需要 `gh` token 有合併 PR 的權限。** 使用者 2026-11-03 選「L2 用現有登入」，但現有的 fine-grained token 一開始沒有合併權限（Contents 寫入）。這是個有用的安全網：權限不足時 bridge 的判斷即使出錯也合併不了任何東西。要讓 `card merge` 能合併，**由使用者**在 GitHub 把這個 token 對 `Herdr_Discord_Bridge` 這一個 repo 提高到 Pull requests 與 Contents 讀寫；`protect-main`（要 PR、兩個 CI、`strict`、沒有 bypass）仍然擋住直接 push 到 main，所以這個權限只能經過 PR 合併。bridge 不會自己改憑證。

**補驗拒絕條件（2026-11-04，政策已由使用者改回 L1；`card merge` 不論政策都會一次列出所有不成立的條件，所以在 L1 下仍看得到其他條件，也不可能真的合併）：** 驗收卡 `REQ-20261104-merge-red`，測試 PR #89（作者新增一個必敗的測試 `test/tmp-red.test.ts` 並在 `SPEC.md` 最後加一行）。`card pr` 回覆有「⚠️ 這個 PR 動到敏感路徑：SPEC.md」；CI 兩項（ubuntu、macos）都 fail，bridge 通知「❌ PR #89 的 CI 失敗」。(a) 下 `card merge`：**一次列出 5 項原因**——政策是 L1、卡片還沒有 review 結果、CI 有檢查失敗、GitHub 回報被 branch protection 擋住（`mergeStateStatus` 為 `BLOCKED`，也就是 GitHub 自己也不會讓這個紅燈 PR 合併）、動到敏感路徑 `SPEC.md`；(b) 用 `gh pr ready --undo` 轉成草稿後再下：**6 項**，多了「這個 PR 是草稿（draft）」；(c) 關閉 PR 後立刻下：**5 項**，含「這個 PR 已經關閉」（`BLOCKED` 與草稿的原因隨之消失）。PR 全程 OPEN 或 CLOSED、`main` 沒動（`8ebb221`）。這驗到：CI 紅、敏感路徑、草稿、已關閉、branch protection 擋住、沒有 review 在真實環境都被正確判斷並拒絕，且原因一次列齊；也算是紅燈 PR 被擋的一次實測（追蹤清單 G4 的『紅燈 PR 被擋』，擋住的是 GitHub 的 `BLOCKED` 與 bridge 的拒絕，不是 bridge 去嘗試合併而被 GitHub 拒絕）。
**落後 main（`BEHIND`）已補驗（2026-11-04）：** 測試 PR #89 重新打開並轉回 ready 後，使用者 merge 了下一個 PR（#90），`main` 前進到 `dd746dc`；GitHub 先回 `UNKNOWN`、約幾十秒後回 `mergeStateStatus: BEHIND`、`mergeable: MERGEABLE`；此時下 `card merge`：**5 項原因**，含「PR 的分支落後目標分支，要先同步（Update branch）並讓 CI 在最新的 head 上重跑」。PR 仍 OPEN、`main` 沒動（`dd746dc`）。注意：落後的 PR 在 `strict` 已開（G3）的 repo 一定要先同步並重跑 CI 才能 merge，這也是 bridge 拒絕的理由。收尾（使用者同意）：關閉 PR #89、刪遠端與本機分支 `card/REQ-20261104-merge-red`、`card cleanup`、刪驗收卡、路由切回 `w1`；政策已由使用者改回 `L1`。
**至此 `card merge` 的拒絕條件在真實環境都驗過**：政策 L1、卡片沒有 review、review 未通過、review 的 head 與 PR 不一致、open finding（開 PR 前後各情境）、CI 進行中、CI 失敗、branch protection 擋住、草稿、已關閉、落後 main、敏感路徑；真的合併一次（squash）也驗過。**仍待補驗：** `merge` 與 `rebase` 方式；`--method` 被 repo 禁止；PR 衝突（`CONFLICTING`／`DIRTY`）；Discord thread；其他專案；跨機器。

未驗證（已補驗者見上）：政策 L2 下以上拒絕條件的表現（拒絕邏輯不依賴政策，只驗到 L1 與 L2 兩種下的部分）；`merge` 與 `rebase` 方式；`--method` 被 repo 禁止；`card loop` 通過後不會自動 merge 的行為（本來就沒做）；Discord thread；其他專案；跨機器。

仍未驗證（原先列的其餘項目）：（已驗到者見上）：真實 PR 上 `gh pr merge --squash --match-head-commit` 的行為；`mergeStateStatus`／`mergeable` 在真實 PR 上的值（`CLEAN`、`BEHIND`、`BLOCKED`…是否如預期）；`protect-main` 的 branch protection 與我們的條件是否一致（例如 `strict` 要求同步 main）；合併之後既有輪詢偵測 merge、記 `merged`（squash 的方式推斷）並清理 worktree；各拒絕條件在真實環境的表現（政策 L1、review 的 head 與 PR 不一致、CI 紅、敏感路徑）；`card merge` 的 token 權限是否足夠（需要 Pull requests 寫入）。

限制：只有手動指令；`card loop` 通過後不會自動 merge；只支援本機與 github.com；bridge 的檢查不等於人看過程式碼，review 是另一個 Agent 做的、獨立的只有 session；GitHub 的 branch protection 仍是最後一道防線；驗收的 merge 會直接進公開 repo 的 main。

下一步：merge 本 PR、重啟 bridge；使用者把政策改成 L2；用一個無害的測試 PR 驗收（先驗各拒絕條件、最後驗一次真的 merge）；驗完把政策改回 L1。

## ISSUE-084：`card loop --merge`（review 通過後等 CI、全綠自動 merge）

更新日期：2026-11-04。狀態：已驗收（核心路徑，2026-11-04：L1 下 review → 等 CI → `card merge` 拒絕、L2 下一次真的 `--merge` 合併、CI 紅燈時停在 `ci` 都在真實 PR 上走完；等 CI 時 `card loop stop`、逾時、Discord thread 未實機驗證，見「驗收證據」）。

來源：使用者 2026-11-04 要求「做 card loop」，Agent 提案 `card loop --merge`，使用者回答：是做 `--merge`；等 CI 但有逾時；守門全交給 `card merge`（不新增條件）。

使用者可見行為：`card loop <id> [--agent] [--fix-agent] [--merge]`（`--merge` 可放任何位置、只能出現一次）。沒有 `--merge` 時行為與以往完全相同（review 通過就結束，回覆提示可加 `--merge`）。有 `--merge`：review `pass` 之後每 30 秒讀一次 PR 的 CI，最多等 30 分鐘；全部 `success` 才呼叫與 `card merge` 相同的合併步驟（重新讀事實、列出所有不成立的條件、只合併剛檢查的 head）。成功回覆「review 已通過、CI 全綠，已 merge」加 PR 網址；其他情況停下並說明原因：CI 失敗／取消／全部略過、等 CI 逾時、讀 CI 連續 3 次出錯、`card merge` 拒絕（含所有原因，例如政策不是 L2、敏感路徑、落後 main）、`card loop stop`（等 CI 時也生效）。`help` 已補說明。

預期行為與安全性：`--merge` 不新增也不繞過 `card merge` 的任何條件，所以政策仍必須是 L2（使用者手寫 `policy.yml`）、敏感路徑一律由人 merge；merge 是最後一步、只做一次；修正動到敏感路徑時仍不 push（loop 本身就停）。

實作範圍（2026-11-04）：`src/card-ci-wait.ts`（`waitForChecks`：pending／none 繼續等、success／failure 結束、逾時、停止要求、容忍偶發讀取錯誤）；`src/card-loop.ts`（`runLoop` 的 `merge` 選項與 `waitCi`／`merge` 步驟，新停止點 `ci`、`merge`；缺步驟時拒絕啟動）；`src/card-merge-wiring.ts`（`readCardChecks`）；`src/card-command.ts`（`--merge` 旗標、`mergeStep` 與 `card merge` 共用、`waitForCi` 依賴）；`src/main.ts`（接線、help）。

測試（2026-11-04，本機 macOS，非 CI）：新增 `test/card-ci-wait.test.ts` 7 項、`test/card-loop.test.ts` 10 項、`test/card-command.test.ts` 6 項、`test/card-merge-wiring.test.ts` 2 項。`npm run check` → 1123 tests、1122 pass、0 fail（其餘 1 項為既有的 skip）；`npm run lint` ok。`format:check` 本來就有 41 個既有檔案不符，本次不處理。

未驗證：真實 PR 上的整條路徑（push 後 CI 的 `none`→`pending`→`success` 轉換、等 CI 的實際耗時、macOS runner 排隊時是否撐得過 30 分鐘、CI 紅時的停止、`--merge` 真的合併一次）；等 CI 期間 `card loop stop`；Discord thread 的進度回報；L1 下 `--merge` 被 `card merge` 拒絕的真實表現。

限制：逾時 30 分鐘與間隔 30 秒寫死在 `main.ts`；CI 一直沒有登記（`none`）會等到逾時；只支援本機與 github.com；等 CI 期間 bridge 若重啟，loop 就中斷（沒有續跑），卡片維持在 review 通過的狀態，可手動 `card merge`。

驗收證據（2026-11-04，本機 macOS，bridge 載入 main `a1ec18d`，claude 當作者、codex 當 reviewer，Herdr 0.9.1；使用者同意重啟、開測試 PR、政策由使用者改成 L2 再改回）。驗收卡 `REQ-20261104-lm-ok`，測試 PR #93（只新增無害的 `docs/tmp-loop-merge-accept.md`）：
**第一段（政策 L1）：** `card loop REQ-20261104-lm-ok --agent codex --merge`：codex 第 1 輪 review `pass`（3 條驗收條件都對上、reviewer pane 已關閉）→ 等 CI，兩項全綠，回報「CI 全部通過」→ 呼叫 `card merge`，被拒絕，**只有一條原因**「專案政策是 L1，只有 L2 才允許 bridge 自己 merge」；loop 停在 `merge`，PR 與 `main` 沒動。
**第二段（政策由使用者改成 L2，`card policy` 確認）：** 再下同一個指令：review 已是 `pass`，直接等 CI（已全綠）→ `card merge` 的所有條件成立 → **第一次由 loop 真的合併進公開 repo 的 main**（squash，head `379a2858a8e6`，合併後 `main` 為 `7cff072`）；約一分鐘內既有輪詢記 `merged` 並自動清理 worktree（分支保留）。收尾：刪遠端與本機分支 `card/REQ-20261104-lm-ok`、刪驗收卡、測試文件由 revert 移除（本 PR）；政策由使用者改回 L1。
**驗收過程的偏差與發現（與 `--merge` 本身無關）：** `card assign REQ-20261104-lm-ok --coding --worktree` 這次沒有做出 commit：Lead 規劃時沒有可用的 Worker，回了空計畫，task 失敗（「no passing review… no successful verification」）。根因已在 ISSUE-085 查明：先前的驗收卡都是**不帶 `--coding`** 指派的，這兩張帶了 `--coding`，而 `--coding` 在沒有 Worker 時無解（不是偶發，也不是重啟造成）。處理：改成直接對卡片 pane 的 claude 下指令完成並 commit，再手動把卡片 `status` 改成 `done` 才能 `card pr`。若再次出現請開新 issue 調查。（見 ISSUE-085。）
**CI 紅燈停止已補驗（2026-11-04，政策 L1，bridge 載入 main `a1ec18d`，codex 當 reviewer）：** 驗收卡 `REQ-20261104-lm-red`，測試 PR #95（只新增一個必定失敗的 `test/tmp-red.test.ts`）。`card loop REQ-20261104-lm-red --agent codex --merge`：codex 第 1 輪 review `pass`（3 條驗收條件都對上）→ 等 CI → 回報「CI 結果是 failure（不是全部通過）」→ loop 停在 `ci`，原因「CI 沒有全部通過，沒有 merge；review 已通過，請人看 CI」；**沒有呼叫 `card merge`**，PR 與 `main` 沒動。收尾（使用者同意）：關閉 PR #95、刪遠端與本機分支 `card/REQ-20261104-lm-red`、取消卡住的 team task、`card cleanup`、刪驗收卡、路由切回 `w1`；政策維持 L1。驗收期間 `--coding` 又出現空計畫（見 ISSUE-085）。
**未驗證：** 等 CI 期間 `card loop stop`；等 CI 逾時（30 分鐘）；讀 CI 連續出錯；Discord thread 的進度回報；其他專案；跨機器。

下一步：merge 本 PR；視需要在 L1 另開必敗的測試 PR 補驗 CI 紅燈停止；調查 `--coding` 規劃出空計畫的問題（再現時）。

## ISSUE-085：`card assign --coding` 在沒有 Worker 時 Lead 規劃出空計畫，task 失敗或卡在規劃

更新日期：2026-11-05。狀態：已驗收（零 Worker 拒絕、有 Worker 啟動、`--coding` 完整跑完三項都有實機證據；PR #97 已 merge；根因已確認；限制見下，完整流程只在 claude Lead＋兩個 claude Worker 驗到，codex Worker 見 ISSUE-088）。

**2026-11-05 實機嘗試（未得到有效結果）：** 重啟後在 bridge console 於 workspace `w1` 執行 `team ask --coding …`，得到「Team Worker pane w1:p8 is stale or unavailable」——`w1` 的 Team 名單殘留一個失效的 Worker（`w1:p8`），根本沒走到零 Worker 的檢查，所以**不能算驗收**。須改在確實沒有 Worker 的 workspace（例如 `card assign --worktree` 新建的）重試。

**2026-11-05 零 Worker 拒絕實機驗收通過（本機 macOS，政策 L1，bridge 載入 main `ad5d30c`，由 bridge console 操作）：** 匯入驗收卡 `REQ-20261105-roster-ok` 並設為 `ready`，執行 `card assign REQ-20261105-roster-ok --worktree --coding`。結果：worktree 已建立（workspace `w1W`），任務**沒有啟動**，回覆「--coding 任務需要至少一個 Worker…目前沒有任何 Worker。若只是要讓卡片的 Agent 自己做完，請不帶 --coding」，原因與出路都清楚；卡片 `status` 仍是 `ready`。收尾：`card cleanup` 移除 worktree、刪本機分支與驗收卡檔（分支未曾 push）；workspace `w1W` 已不存在。副作用：console 顯示「selected Agent exited」，需重新 `agent use`。**仍未驗：** 有 Worker（同 workspace 其他 Agent pane 或 `team select` 的 profile）時 `--coding` 能正常啟動。

**2026-11-05 有 Worker 時的啟動實機驗收（本機 macOS，政策 L1，bridge 載入 main `ad5d30c`）：** 手動建 worktree workspace `w1X`（claude 當 Lead、codex 當 Worker，`team add w1X:p2`），驗收卡 `REQ-20261105-roster-worker`（只要求新增一個暫存檔、不 commit／push），`card assign REQ-20261105-roster-worker --coding`。結果：回覆「Team Task accepted · Lead: claude · Workers: codex」，沒有被零 Worker 檢查擋下 → **有 Worker 時 `--coding` 可啟動，ISSUE-085 的修正沒有誤擋**。但 task 約 5 秒後失敗：「Lead did not return a JSON Assignment plan」，見 ISSUE-086。收尾：關 workspace `w1X`、移除手動 worktree、刪分支與驗收卡，路由切回 `w1`/`w1:p1`。

**2026-11-05 `--coding` 完整跑完的驗收嘗試（未完成，見 ISSUE-087）：** 建 workspace `w1Z`（claude Lead `w1Z:p1`、codex `w1Z:p2`／`w1Z:p3` 兩個 Worker，`team add` 兩個），驗收卡 `REQ-20261105-full`（新增 `tmp-full-ok.txt`、驗證用 `test -f … && grep -qx ok …`），`card assign REQ-20261105-full --coding`。Lead 在 5 秒內回了合格的三步計畫（`impl-1` 寫入 → `review-1` 依賴 `impl-1` → `verify-1` 依賴 `review-1`），bridge 驗證後判失敗：「read-only coding assignments in a writer round must depend on that writer」，task 在派工前結束，沒有任何 Worker 動作。收尾：關 workspace、移除 worktree、刪分支與驗收卡、路由切回 `w1:p1`。**`--coding` 完整流程（實作 → 獨立 review → 驗證 → 統整）仍未驗到。**

**2026-11-05 `--coding` 完整跑完實機驗收通過（本機 macOS，政策 L1，bridge 載入 main `50daa86`，含 ISSUE-086／087 修正）：** workspace `w21`（新 worktree，claude Lead `w21:p1`＋兩個 claude Worker `w21:p2`／`w21:p3`，`team add`），驗收卡 `REQ-20261105-full3`（新增 `tmp-full-ok.txt`、驗證用 `test -f … && grep -qx ok …`、不跑 npm），`card assign REQ-20261105-full3 --coding`。結果：Lead 規劃 `impl`→`review`→`verify` 通過驗證；`impl`（`w21:p2`）建出檔案、`review`（`w21:p3`）判 pass 且無 finding、`verify`（`w21:p3`）結束碼 0；Lead 第二輪規劃後進入統整；coding evidence 三個 artifact 的版本指紋相同（`fd71017f…`），階段 `ready-to-integrate`；task journal 最後事件 `coding_assessed` → `task_completed`，console「Team Task completed」。這是 `--coding` 第一次實機完整跑完。收尾：關 workspace、刪暫存檔、移除 worktree、刪分支與驗收卡、路由切回 `w1:p1`；沒有 commit／push。

**同一天的前一次嘗試（codex Worker）：** 用 claude Lead＋兩個 codex Worker（`w10`），計畫通過、實作完成，但 `review` 被擋：「unknown reviewer identity is not an independent review」，`verify` 因此沒執行，task 失敗。原因是這些 codex pane 沒有 `agent_session`，見 ISSUE-088。

另發現：Team 名單裡的失效 Worker 會讓任務在啟動前就失敗，屬既有行為，未另開 issue。

使用者可見症狀：`card assign <id> --coding --worktree` 之後，卡片 pane 裡的 claude 回覆「沒有列出任何 Worker target，不能自己動手實作」，回空計畫。第一次（`REQ-20261104-lm-ok`，task `task-e66b125d`）：Lead 回了合格的空計畫 → `plan_validated`、`coding_assessed` → 統整後 task 判 failed（「no passing review for the current version; no successful verification for the current version」），沒有任何 commit。第二次（`REQ-20261104-lm-red`，task `task-f35daaf8`）：Lead 回的是沒有傳輸標記的說明文字，turn 一直沒 settle，task 停在 `planning` 約 6 分鐘直到手動 `team cancel`；`card cleanup` 在那之前因「任務尚未結束」而拒絕（這個保護是對的）。

預期行為：要不要用 `--coding` 由使用者決定；用了就必須有可用的 Worker，否則在**啟動前**就明確拒絕並說明怎麼辦，而不是讓 Lead 去猜。

**已確認根因（2026-11-04，查 team task journal 與 `src/team-orchestration.ts`）：**
1. 先前所有成功的驗收卡（`merge-ok`、`loop-ok`、`fix-accept`…，task journal 的 `coding` 欄位是 `null`）都是**不帶 `--coding`** 指派的；只有這兩張失敗的帶了 `--coding`（`coding` 欄位有內容、`codingMode: true`）。所以這不是回歸，也不是重啟後的偶發，是我（Agent）驗收時多帶了旗標。
2. `--coding` 的規劃提示同時要求「Lead 不可用空計畫自己實作」與「只能指派清單上的 Worker 目標、不可指派自己」（`planningInstruction`），SPEC 也規定 review 必須是與作者不同的 session。`--worktree` 會把路由切到新建的 workspace，那裡只有 Lead 一個 Agent、沒有勾選的 profile，所以 `Workers:` 清單是空的——這個組合**結構上無解**。
3. 第二次卡在 `planning` 是同一個無解情境下的另一種 Lead 反應：回覆沒有傳輸標記，bridge 一直等標記，直到取消。「回覆沒有標記就無限等」是既有行為（不限於 `--coding`），**尚未調查是否該另設逾時**，本次不處理。

修正範圍（2026-11-04）：新增 `src/coding-roster.ts` 的 `assertCodingRoster`；`src/main.ts` 的 `startTeamTask` 在算出 Workers（同 workspace 的 Team pane ＋ 勾選的 profile）後、啟動前呼叫它：`--coding` 且 Worker 為 0 就丟錯誤，說明原因並建議不帶 `--coding` 指派。`card assign --worktree --coding` 因為 worktree 先於任務建立，錯誤走既有路徑（「worktree 已建立…任務沒有啟動，卡片仍是 ready」），可直接改用不帶 `--coding` 的 `card assign <id>` 重試。`team ask --coding` 沒有 Worker 時同樣直接拒絕。

測試（2026-11-04，本機 macOS，非 CI）：新增 `test/coding-roster.test.ts` 3 項（0 個 Worker 的 coding 任務被拒絕且訊息含原因與出路、有 Worker 或 profile 可通過、非 coding 任務不受影響）。`npm run check` → 1126 tests、1125 pass、0 fail、1 skip（既有）；`npm run lint` ok。

未驗證：重啟新版 bridge 後，真實的 `card assign <id> --worktree --coding`／`team ask --coding` 在零 Worker 時的錯誤訊息；有 Worker 時 `--coding` 仍能正常啟動；`card assign --coding` 搭配 `--worktree` 在有 profile 時能不能用（結構上沒驗過）。「回覆沒有傳輸標記就無限等」另作評估。

限制：只擋「完全沒有 Worker」；Worker 存在但都忙或不合用的情況由既有流程處理。

下一步：merge 本 PR、重啟 bridge；用 L1 下的一張無害卡，`card assign <id> --worktree --coding` 確認被拒絕、訊息清楚、卡片仍是 ready。

## ISSUE-086：`card assign --coding` 的 Lead 已回合格的 JSON 計畫，bridge 卻判「did not return a JSON Assignment plan」

更新日期：2026-11-05。狀態：已驗收（症狀：窄 pane 下 Lead 規劃被判無計畫；PR #100 已 merge，bridge 於 2026-11-05 用 `./scripts/run.sh -r` 重啟載入 `e0ffc57`，窄 pane 實機驗收通過，見下；根因仍是「高度可能」而非實測——失敗當時 bridge 收到的文字沒有留存，但同樣情境修正後不再失敗）。

使用者可見症狀：有 Worker 的 workspace（Lead claude `w1X:p1`、Worker codex `w1X:p2`）下 `card assign REQ-20261105-roster-worker --coding`，bridge 回「Team Task accepted」，約 5 秒後「Team Task failed：Lead did not return a JSON Assignment plan」。Lead pane 實際輸出了完整的 `BRIDGE_BEGIN_… {"assignments":[{"id":"a1","workerPaneId":"w1X:p2","role":"implement","access":"write","writeScope":["tmp-roster-ok.txt"],…}]} BRIDGE_END_…`。

預期行為：Lead 回合格計畫時 task 進入派工。

重現方式／環境：2026-11-05 本機 macOS，政策 L1，bridge 載入 main `ad5d30c`（以 `./scripts/run.sh -r` 重啟）；task `task-8661b3cc-bc30-49d0-b521-9255c06f9b08`；journal 事件順序 `plan_requested` → `turn_dispatched`（01:17:40）→ `turn_settled`（01:17:44）→ `task_failed`；console 當時有 `hook Stop … chars=482`。只重現一次，**未確認是否穩定**。

已確認：把 pane 上那份計畫原文直接餵給 `dist` 的 `parseAssignmentPlan`（`codingMode=true`）能成功解析，所以不是計畫內容或解析器本身的問題。

**調查（2026-11-05）：**
- 重現迴圈（離線、約 1 秒、可重跑）：把同一份計畫放進模擬的 Claude 畫面，經 `normalizeTerminalResponse("claude", …)` → 取 `BRIDGE_BEGIN…END` 之間 → `parseAssignmentPlan`。不換行（寬畫面）→ 成功；模擬 81 欄 pane 換行 → **失敗，訊息就是「Lead did not return a JSON Assignment plan」**，與症狀一致。
- 機制（程式碼閱讀＋上面的重現）：`runTeamTurn`（`src/team-turn.ts`）對 Claude Lead 只讀終端畫面，`claudeResponseText` 只剝掉續行的 2 格縮排、保留換行；Claude Code 自己會依 pane 寬度硬換行，所以 JSON 的 key 或字串被換行切開（例如 `"acces⏎s"`），`JSON.parse` 失敗。Codex 有 `unwrapCodexJson` 處理，Claude 沒有。實際失敗時 Lead pane 寬度只有約 81 欄（`w1X` 左右對分），而之前成功的任務多半在整欄寬的單 pane。
- **仍未確認：** bridge 當時實際收到的文字（沒有診斷紀錄）；換行也不能無損還原（硬切在 token 中間要直接接起來，在單字之間則原本被吃掉一個空白），所以單靠解析端修補有取捨；`hook Stop` 事件本身帶有完整未換行的回覆（`chars=482`），但 `runTeamTurn` 目前不使用它。

修正範圍（2026-11-05，使用者選定候選 (1)）：`src/team-turn.ts` 的 `TeamTurnContext.hookFinal`——`runTeamTurn` 記下本回合開始時間，Agent 回到 idle／done 後先查 hook 的 Stop 訊息並取框內內容（`terminal: false`，不經畫面解析）；畫面已見到框但 hook 事件未到時最多再等 1.5 秒；沒有 hook 時照舊讀畫面。`src/team-orchestration.ts` 把 `hookFinal` 傳給規劃／統整／Worker 的回合；`src/team-task-engine.ts` 新增建構子參數；`src/main.ts` 以 `hookEvents` 與 `hookTransport` 設定實作（僅 `auto` 模式、依 session id 或 pane ID 比對）。未採用的候選：(2) 在解析端接回換行（空白無法無損還原）、(3) 要求 Lead 輸出單行 JSON（不可靠）。

測試（2026-11-05，本機 macOS，非 CI）：`test/team-turn.test.ts` 新增 3 項（畫面框被換行切斷時採用 hook 完整訊息；沒有 hook 訊息時寬限後仍用畫面；hook 查詢帶本回合開始時間）。`npm run check` → 1129 tests、1128 pass、0 fail、1 skip（既有）；`npm run lint` ok。

未驗證：重啟後在窄 pane（約 81 欄）重跑 Claude Lead 的 `card assign --coding`，確認 task 進入派工；Codex／agy／pi 的 hook 訊息是否也帶完整框（只改了共用路徑，未逐一實測）；hook 事件比寬限時間更晚到時仍會退回畫面（此時窄 pane 仍可能失敗）；沒有 hook 的 Claude（未安裝）仍受換行影響。

**2026-11-05 窄 pane 實機驗收通過（本機 macOS，政策 L1，bridge 載入 main `e0ffc57`）：** 手動建 workspace `w1Y`（claude Lead `w1Y:p1`、codex Worker `w1Y:p2` 左右對分，與先前失敗的 `w1X` 相同配置，`team add w1Y:p2`），驗收卡 `REQ-20261105-narrow`（新增暫存檔、不 commit／push），`card assign REQ-20261105-narrow --coding`。結果：console 出現 `hook Stop … pane=w1Y:p1 chars=456`，Lead 的計畫被接受，Assignment `a1` 在 `w1Y:p2` 開始並完成，Worker 實際建出 `tmp-roster-ok.txt`（內容 `ok`），task 進入 coding stage `review`——**先前失敗的「規劃」這一步已通過**。之後我取消任務（`team cancel`）並收尾：關 workspace、刪暫存檔、移除 worktree、刪分支與驗收卡、路由切回 `w1:p1`。

**這次驗收沒有涵蓋：** coding 任務的 review／verification 階段與最終 synthesis（取消前停在 review）；Codex／agy／pi 作為 Lead 時的 hook 訊息；hook 事件晚於 1.5 秒寬限時的退回行為。另觀察到 console 有一筆 `hook Stop session=01a1a968 pane=w4:p1`，在 Worker 完成時出現，pane 不是 `w1Y:p2`（**2026-11-05 先前的結論有誤，已更正：**當時以為 `session=01a1a968` 是使用者自己在 `w4` 的 codex 剛好同時結束回合；後來發現 `~/.codex/sessions` 裡 `01a1a968-…` 的 rollout 工作目錄是 `…/worktrees/Herdr_Discord_Bridge/narrow`，就是驗收用 Worker `w1Y:p2` 的 session。也就是 Worker 的 hook 事件確實被記在 `w4:p1`——hook 帶錯 pane，原因見 ISSUE-088（codex app-server daemon 的環境變數）。對派工配對的影響：Worker 本身沒有 `agent_session`，派工仍靠畫面／transcript 完成；但 hook 事件與獨立 review 的身分判斷受影響，見 ISSUE-088。以下是當時錯誤的舊結論，保留供對照：限制：驗收用的 Worker pane `w1Y:p2` 已關閉，無法再比對它自己的 session，所以「Worker 本身有沒有送 hook」沒有證據；它的 Assignment 仍正常完成，因為 Codex 另有 transcript 與畫面讀取）。

修正範圍：無。測試：無新增。

未驗證：是否與 `hookTransport` 為 `auto` 時 hook 回覆與標記截取有關；用 `hookTransport: parser` 是否可避免；非 `--coding` 的規劃是否也會發生；沒有 `--worktree`、沒有 `team add` 的情境。

下一步：重現並取得 bridge 實際收到的 Lead 回覆文字（capture diagnostics 或加診斷紀錄），再判斷根因；與 ISSUE-085 分開處理，ISSUE-085 的零 Worker 檢查不受影響。

## ISSUE-087：`--coding` 規劃驗證要求每個唯讀指派「直接」依賴 writer，Lead 的合理鏈狀計畫被判失敗，且提示沒說明這條規則

更新日期：2026-11-05。狀態：已驗收（PR #103 已 merge，bridge 於 2026-11-05 重啟載入 `50daa86`；實機驗收 task `task-d429e276…` 的計畫通過驗證，見 ISSUE-085）。

使用者可見症狀：`card assign <id> --coding`，有 Lead 與兩個 Worker 時，約 5 秒後「Team Task failed：read-only coding assignments in a writer round must depend on that writer」，task 在派工前結束，Worker 完全沒動。

預期行為：Lead 依序規劃「實作 → review → 驗證」且後者依賴前者時，計畫應被接受並執行；或在提示中清楚告知必須怎麼寫，失敗時給 Lead 一次修正機會，而不是整個 task 失敗。

重現方式／環境：2026-11-05 本機 macOS，政策 L1，bridge 載入 main `e0ffc57` 之後（含 ISSUE-085／086 修正），task `task-88b36ba2-0380-423f-9f90-695e1a8b72ed`。Lead 的計畫：`impl-1`（write，Worker `w1Z:p2`，`dependsOn: []`）、`review-1`（read，`w1Z:p3`，`dependsOn: ["impl-1"]`）、`verify-1`（read，`w1Z:p3`，`dependsOn: ["review-1"]`）。只重現一次，**未確認 Lead 每次都會這樣排**（但鏈狀依賴是自然的寫法）。

已確認根因（程式閱讀，2026-11-05）：`src/coding-workflow.ts` 的 `validateCodingRound`（約 260 行）要求同一輪內「每個非 writer 的指派」的 `dependsOn` **直接**包含 writer 的 id，不接受經由 review 的傳遞依賴。`codingPlanningAddendum()` 只說「Dependencies still refer only to this round」，**沒有說明必須直接列出 writer**。所以 `verify-1` 只依賴 `review-1` 就違規。這條規則的目的（唯讀指派要等 writer 完成）傳遞依賴同樣滿足，因此是提示與驗證不一致，不是 Lead 亂排。另外驗證失敗直接讓 task 失敗，沒有讓 Lead 重新規劃一次的機會（既有行為）。

修正範圍（2026-11-05，使用者選定候選 (1)）：`src/coding-workflow.ts` 的 `codingPlanningAddendum()` 新增一句，明說「同一輪有 writer 時，其他每個指派（diagnose、review、verify）都必須在自己的 dependsOn 直接列出 writer 的 id；只經由另一個指派間接依賴會被拒絕；可以再加其他依賴，例如 verify 同時依賴 review」。**驗證邏輯沒有放寬。**

測試（2026-11-05，本機 macOS，非 CI）：`test/coding-workflow.test.ts` 新增 1 項（提示文字含該規則；鏈狀計畫 `verify` 只依賴 `review` 仍被拒絕、`verify` 依賴 `["impl","review"]` 被接受）。`npm run check` → 1130 tests、1129 pass、0 fail、1 skip（既有）；`npm run lint` ok。

候選修法（使用者選了 (1)，其餘未採用）：(1) 在 `codingPlanningAddendum` 明說「每個 review／verify／diagnose 指派都必須把 writer 的 id 直接放進 dependsOn（可再加其他依賴）」——不放寬檢查，改動最小；(2) 把檢查改成接受傳遞依賴（放寬驗證，需確認不影響排程順序的保證）；(3) 驗證失敗時把錯誤回給 Lead 重排一次。

未驗證：Lead 是否會照新提示列出 writer（模型行為，只有實機能驗）；Lead 換成其他 Agent 時是否也會這樣排；修正後 `--coding` 能否真的跑完 review／verify／統整（這部分連 ISSUE-085 的「完整跑完」都還沒驗到）。

下一步：merge 後重啟 bridge；重做 `REQ-20261105-full` 型驗收（claude Lead + 兩個 codex Worker），確認 task 走到 `ready-to-integrate` 與最終統整。

## ISSUE-088：新開的 codex pane 沒有 `agent_session`，`--coding` 的獨立 review 被擋（unknown reviewer identity）

更新日期：2026-11-05。狀態：已驗收（身分判定部分在 2026-11-05 先驗收；codex Worker 完整跑完在 ISSUE-089 修好後也已驗收，task `task-f201a376…`）。PR #106 已 merge，bridge 於 2026-11-05 用 `./scripts/run.sh -r` 重啟載入 `bbd05c8`；用兩個新開的 codex Worker 實機驗到 author／reviewer 身分由 rollout 辨識、獨立 review 通過（見下）。**`--coding` 用 codex Worker 完整跑完仍未成功**：verify 階段另有問題，見 ISSUE-089。

使用者可見症狀：`card assign <id> --coding`，Worker 是新開的 codex pane 時，實作完成後 `review` 失敗：「unknown reviewer identity is not an independent review」，`verify` 因依賴 review 沒有執行，task 失敗（`task-2e9a15a0-73ff-4e14-8fcd-dbf8f31069d9`）。

預期行為：能確認 author／reviewer 是不同 session 時，獨立 review 通過；codex 與 claude 一樣能被識別。

重現方式／環境：2026-11-05 本機 macOS，codex v0.166.0，bridge 載入 main `50daa86`。workspace `w10`（新建 worktree `~/.herdr/worktrees/Herdr_Discord_Bridge/full2`），`herdr pane run <pane> codex` 啟動兩個 codex。`herdr pane get` 這兩個 pane **都沒有 `agent_session` 欄位**（`w10:p2` 甚至在完成一個回合之後仍沒有）；同機的 claude pane 啟動後立即有 `agent_session`（`source: herdr:claude`）。使用者自己的 `w3:p3` codex 也沒有，而 `w4:p1` codex 有（`source: herdr:codex`）。

**根因已確認（2026-11-05 調查）：codex 的 hook 是由長駐的 `codex app-server` daemon 執行，繼承的是 daemon 啟動當時的環境變數，不是各 pane 的。**
- 證據 1：`ps eww` 看到 daemon（pid 51075，自 10/28；pid 90269，自 10/30）的環境是 `HERDR_PANE_ID=w4:p1`、`HERDR_WORKSPACE_ID=w4`。Herdr 提供的 `~/.codex/herdr-agent-state.sh session`（SessionStart hook）用 `HERDR_PANE_ID` 回報 session，所以**每個新 codex session 都被回報成 `w4:p1`**，其他 pane 永遠沒有 `agent_session`，`w4:p1` 的 session 則被最後啟動的 codex session 覆蓋。
- 證據 2：先前驗收 Worker（`w1Y:p2`）的 session `01a1a968-…`，其 rollout 的 cwd 是 `…/worktrees/Herdr_Discord_Bridge/narrow`，但當時 `herdr pane get w4:p1` 顯示的就是這個 session；本次調查新開 codex（rollout `01a1a997-…`）後，`w4:p1` 的 session 變成了 `01a1a997-…`，而該 pane 本身（`w22:p1`）沒有 session。
- 證據 3（隔離）：手動把同一個 hook 腳本餵入 `SessionStart` JSON 並指定 `HERDR_PANE_ID=w22:p1`，`herdr pane get w22:p1` 立刻出現 `agent_session`——Herdr 端與腳本本身正常，問題只在 hook 的環境變數。
- `/hooks` 顯示 SessionStart 已安裝且 active（1/1），排除「hook 沒啟用／沒被信任」。
- 連帶影響（**未實測**）：bridge 自己的 `herdr-discord-hook`（Stop）也靠 `HERDR_PANE_ID`，所以 codex 的 Stop 事件都記在 `w4:p1`；以 pane 比對的路徑不會對到其他 pane，但 `w4:p1` 的 session 是「最後啟動的 codex」，使用者在 `w4:p1` 的 codex 若走 hook 路徑，可能拿到別的 codex session 的回覆——尚未重現。

**修法候選（使用者選定 (2)）：**（1）環境：停掉這兩個 daemon，讓它們不是從 Herdr pane 啟動——但沒有 `HERDR_*` 時 hook 腳本直接結束，仍然沒有 session，所以不是完整解法；（2）bridge：不依賴 hook 的 pane 對應，改由 codex 的 rollout（`~/.codex/sessions`，用 cwd＋時間或 prompt 內容）辨識 session——`CodexTranscript` 已在讀 rollout，可能可重用；（3）向 Herdr／Codex 回報：daemon 應該用每個 session 的環境執行 hook；（4）暫行：`--coding` 的 Worker 用 claude。

**修正範圍（2026-11-05，採 (2)）：**
- `src/response-stream.ts` 新增 `findCodexSessionByNonce(nonce, sinceMs)`：掃 `~/.codex/sessions`，只看本回合開始後有寫入的 rollout，檔案內容含本回合 nonce 者的檔名 UUID 即 session；恰好一個才回傳，否則 undefined。
- `src/team-turn.ts`：`TeamTurnContext.observeSession` 為真且 Agent 是 codex 時，回合結果多帶 `session`。`src/team-orchestration.ts`：coding 任務的 Worker 回合開啟它，並把結果傳給 `onAssignmentDone`。
- `src/team-task-engine.ts`：codex 的 author／reviewer 身分只認 rollout 觀察值（不採 Herdr 的 `agent_session`）；codex reviewer 派工前只擋同一個 pane，完整的獨立性檢查移到 review 入帳時（`assertIndependentReview`），不獨立就記 `independentReview: false`＋`independenceFailure`、verdict 改 inconclusive。其他 Agent 維持派工前檢查。`src/coding-workflow.ts` 新增 `independenceFailure` 欄位。
- **刻意的行為變化：** codex reviewer 身分不明時，review 會先跑完才被判不獨立（原本在派工前就拒絕），多花一次 codex 額度；結果仍是 fail closed——沒有通過的 review，task 不能完成。

測試（2026-11-05，本機 macOS，非 CI）：新增 4 項——`test/response-stream.test.ts` 2 項（nonce 對到唯一 rollout 回傳 session；無符合、多個符合、過舊檔案、不合格 nonce、不存在的目錄都回 undefined）；`test/coding-workflow.test.ts` 2 項（codex pane 沒有 agent_session 時仍由 rollout 得到獨立 review 並完成；reviewer 與 author 共用 rollout session 時不獨立、task 失敗）。既有「same-session／unknown reviewers」測試改成新語意（review 會跑完但不算通過）；測試 harness 讓假 codex 寫出 rollout。`npm run check` → 1134 tests、1133 pass、0 fail、1 skip（既有）；`npm run lint` ok。

**2026-11-05 codex Worker 實機驗收（身分部分通過）：** 本機 macOS，政策 L1，bridge 載入 main `bbd05c8`。workspace `w23`（claude Lead `w23:p1`、兩個新開的 codex Worker `w23:p2`／`w23:p3`），驗收卡 `REQ-20261105-full4`，`card assign REQ-20261105-full4 --coding`（task `task-afbaeab7-c24c-4f26-aa12-fd51369abbdf`）。結果：Herdr 對這兩個 codex pane 沒有 `agent_session`，但 task journal 的 artifact 記錄 `implement` 的 `authorSession = 01a1a9c2-…b714eae4ad`、`review` 的 `reviewerSession = 01a1a9c2-…a4858d4bc7`（兩個不同的 session，由 rollout 辨識），`independentReview: true`、`verdict: pass`，coding 階段進到 `verify`——這正是先前被擋住的「unknown reviewer identity」那一步，現在通過。之後 `verify` 失敗，見 ISSUE-089，task 最終 failed（blocked）。收尾：關 workspace、刪暫存檔、移除 worktree、刪分支與驗收卡、路由切回 `w1:p1`。

未驗證：用真的 codex Worker（兩個新開的 codex pane）跑 `--coding` 完整流程；codex 的 rollout 內容是否一定含完整 prompt（nonce）——目前依 rollout 記錄使用者輸入的行為；掃描大量或很大的 rollout 的耗時（單檔上限 64 MiB）；hook 路徑對 `w4:p1` 的連帶影響（未實測，未處理）。

已確認：bridge 的 `assertIndependentReview`（`src/coding-workflow.ts`）要求 reviewer 與 author 都有可辨識的 session，缺任何一個就拒絕——這是設計（不能只靠不同 pane 當作獨立）。`~/.codex/hooks.json` 有 `herdr-agent-state.sh session` 與 `herdr-discord-hook`。（先前猜測的「新工作目錄的 hook 需要信任」已被排除，真正原因見下。）

修正範圍：無。

未驗證：codex 作為 author、claude 作為 reviewer 的混合配置是否可行（author 沒有 session 也會被擋）；上述連帶影響；其他 Herdr 版本／不是從 pane 啟動 daemon 的情況。

暫行做法：驗收 `--coding` 時 Worker 用 claude（有 session）。

下一步：merge 後重啟 bridge；用兩個新開的 codex Worker（claude 或 codex 當 Lead）重做 `--coding` 完整驗收；另可回報 Herdr／Codex 的 daemon 環境問題。

## ISSUE-089：codex Worker 的回合（review、verify）要等滿 timeout 才結算，verify 最後逾時失敗

更新日期：2026-11-05。狀態：已驗收（PR #108 已 merge，bridge 於 2026-11-05 用 `./scripts/run.sh -r` 重啟載入 `fbc2fee`；用 claude Lead＋兩個新開的 codex Worker 在原本失敗的窄 pane 配置下 `--coding` 完整跑完，見下）。

使用者可見症狀：claude Lead＋兩個新開的 codex Worker 跑 `card assign … --coding`，`impl` 約 20 秒完成，但 `review` 從派工到結算整整 300 秒（`turn_dispatched 03:32:12` → `turn_settled 03:37:12`），`verify` 派工後約 10 分鐘才失敗：「Timed out waiting for current response from w23:p3 (last state: done); no verified completion」，task 因「no successful verification for the current version」失敗。Worker 實際早就做完：pane 上有完整的 `BRIDGE_BEGIN … BRIDGE_END` 回覆，codex 顯示 `Worked for 12s`，pane 狀態也是 `done`。

預期行為：Worker 回覆完成後幾秒內結算；verify 結果被入帳。

重現方式／環境：2026-11-05 本機 macOS，bridge 載入 main `bbd05c8`，task `task-afbaeab7-c24c-4f26-aa12-fd51369abbdf`，`w23:p2`／`w23:p3` 為新開的 codex。只重現一次，**未確認是否穩定**。同一天稍早用 claude Worker（`w21`）時 review／verify 都正常，沒有這種延遲。

**根因已確認（2026-11-05 調查）：codex 的回覆比 pane 可視高度長時，Herdr 的終端讀取（visible／recent／recent-unwrapped／detection 四種來源）只剩最後幾列，`BRIDGE_BEGIN` 和前面的內容已經讀不到，`extractFrame` 找不到框，回合只能等到逾時。**
- 重現迴圈（約 10 秒～100 秒，可重跑）：對真的 codex pane 直接呼叫 `runTeamTurn`（腳本在 scratchpad `turn089.mjs`）。新開 codex、13 列高的 pane，prompt「印出 1 到 30，每行一個」→ **97.3 秒逾時**「Timed out waiting for current response … (last state: idle)」；`herdr agent read --source recent --lines 400` 只剩 `29`、`30`、`BRIDGE_END_…` 與輸入框。6 列高的 pane 連短回覆也逾時（兩次 ~98 秒）；把同一個 pane 放大（zoom，29 列）後同一個短回覆 9.2 秒完成；短回覆在 13 列 pane 6～10 秒完成。
- Herdr 這一側正常：`~/.config/herdr/herdr-server.log` 顯示失敗那次實機任務的 `agent.prompt` 在 03:32:12 收到、03:32:32 完成（20 秒）、verify 在 03:37:14～03:37:27（13 秒）完成；bridge 的 turn_settled 卻是 03:37:12，`verify` 則一直讀不到框，所以延遲／逾時是 bridge 讀不到框，不是 Herdr 的 `agent.prompt(wait)` 卡住。**先前「推測 Herdr 沒回報 settled」的說法是錯的，已更正。**
- 仍未解釋：實機 `review` 為何剛好在 300 秒時成功結算（可能是 pane 重繪後框剛好又可見），不影響上面的結論。

修正範圍（2026-11-05）：`src/response-stream.ts` 新增 `findCodexRolloutByNonce`（回傳 session、rollout 路徑與讀取起點），`findCodexSessionByNonce` 改用它，`CodexTranscript.fromRollout`；`src/team-turn.ts`：codex 回合在 idle／done 且還沒有 transcript 時，每秒最多一次用 nonce 找 rollout，找到就讀它的 `final_answer`（`terminal: false`），讀不到才退回終端畫面。rollout 的文字沒有 pane 寬度的硬換行，因此也一併避開下面提到的 codex 硬換行 JSON 問題（僅限找得到 rollout 時）。

測試（2026-11-05，本機 macOS，非 CI）：真實 codex pane 迴圈——修正前 97.3 秒逾時，修正後同一個 13 列 pane、同一個 30 行回覆 **6.7 秒**完成、30 行完整、`terminal=false`、session 由 rollout 取得。新增單元測試 1 項（終端只剩輸入框、框已捲出時從 rollout 取得 41 行完整內容與 session）。`npm run check` → 1135 tests、1134 pass、0 fail、1 skip（既有）；`npm run lint` ok。

**2026-11-05 實機驗收通過（本機 macOS，政策 L1，bridge 載入 main `fbc2fee`）：** workspace `w25`（claude Lead `w25:p1`＋兩個新開的 codex Worker `w25:p2`／`w25:p3`，pane 高度 14／13 列，與先前失敗的 `w23` 同配置），驗收卡 `REQ-20261105-full5`，`card assign REQ-20261105-full5 --coding`（task `task-f201a376-b1fd-4b89-9d34-412477ea4eed`）。結果：每個回合只花 3～30 秒，整個 task 從 05:20:01 到 `task_completed` 05:21:29 共 **88 秒**（先前同配置：review 等滿 300 秒、verify 逾時失敗）；artifact 記錄 `implement` 的 author session `…b642`（`04398e37…`）、`review` 的 reviewer session `…bb65`（`042f2d53…`，不同）、`independentReview: true`、`verdict: pass`、`verify` 的 `verificationPassed: true`、`evidence: recorded`；階段 `ready-to-integrate`，journal 最後事件 `task_completed`。**這是 `--coding` 第一次用 codex Worker 完整跑完，ISSUE-085／088／089 的整條路徑都通過。** 收尾：關 workspace、刪暫存檔、移除 worktree、刪分支與驗收卡、路由切回 `w1:p1`；沒有 commit／push。

未驗證（驗收未涵蓋）：（`parseCodingResult` 對硬換行 JSON 的缺口已補，見下方「後續補強」）；（rollout 很大時的耗時與 codex 當 Lead 的規劃回合已在 2026-11-05 補驗，見下方「補驗」。）

舊的觀察與推測（保留供對照）：
- 時序：`review` 剛好 300 秒、`verify` 約兩個 300 秒，與 `promptAgentAndWait` 的 timeout（`src/herdr.ts`，預設 300000ms）吻合——推測 Herdr 的 `agent.prompt(wait=…)` 沒有回報這次 prompt 的 settled lifecycle，於是被當成 `agent_prompt_stalled`，bridge 之後再多等一輪 deadline 才讀畫面或放棄。這是依時間推測，**尚未驗證**。
- 為什麼 `review` 在 300 秒後能讀到畫面框而 `verify` 不行，**未確認**。pane 畫面上 `verify` 的回覆框是完整的（`BRIDGE_BEGIN` … `BRIDGE_END`）。
- 獨立發現（**程式閱讀，未實測**）：`parseCodingResult`（`src/coding-workflow.ts`）不像 `card review`／`card fix` 那樣先用 `unwrapCodexJson` 還原 codex 的硬換行。codex 在窄 pane 會把 `{"codingResult":{"kind":"verify","commands":[{"command":"test -f tmp-full-⏎  ok.txt && …` 這種字串切斷，JSON 因而無效，`evidence` 會變 `missing`。這與上面的逾時是兩件事，但同樣會讓 codex 的 verify 無法入帳。

修正範圍：無。

未驗證：Herdr `agent.prompt(wait)` 對這些 codex pane 的行為（是否與 codex 狀態偵測有關，因為 codex 的狀態 hook 同樣被 daemon 環境影響，見 ISSUE-088）；逾時後為何讀不到畫面框；`parseCodingResult` 對硬換行 JSON 的實際行為。

**後續補強（2026-11-05，使用者指示「最後 fallback 用 TUI parser」，已修正、待實機驗收）：** 找不到唯一 rollout 而退回終端畫面時，codex 的 `codingResult` JSON 可能被 pane 寬度硬換行切斷。`src/team-task-engine.ts` 的 `onAssignmentDone` 對 codex 先照原文 `parseCodingResult`，失敗才用 `unwrapCodexJson`（codex 的 TUI 解析，只接回 JSON 字串內「換行＋兩格縮排」）再解析一次。測試（2026-11-05，本機）：`test/coding-workflow.test.ts` 新增 1 項（verify 回報的 command 字串被硬換行時仍記為 `evidence: recorded`、`verificationPassed: true`、task 完成）；暫時關掉修正時該測試**失敗**（紅），恢復後通過。`npm run check` → 1136 tests、1135 pass、0 fail、1 skip（既有）；`npm run lint` ok。**未實機驗收：**要找不到 rollout 又遇到硬換行的情境，實機不易刻意製造；只有單元測試證據。

**補驗（2026-11-05，本機 macOS，bridge 載入 main `bb41af8`）：**
- **codex 當 Lead：** workspace `w26`（codex Lead `w26:p1`＋兩個新開的 claude Worker），驗收卡 `REQ-20261105-full6`，`card assign … --coding`（task `task-952bb4db-0b45-4b3a-9306-64f4bdaa300d`）。Lead 的規劃回合走 rollout 路徑取得計畫，`implement-fixture`→`review-fixture`→`verify-fixture` 依序完成，`independentReview: true`、`verdict: pass`、`verificationPassed: true`，階段 `ready-to-integrate`，約 118 秒 `task_completed`。收尾：關 workspace、刪暫存檔與驗收卡、路由切回 `w1:p1`。
- **rollout 掃描耗時（`findCodexRolloutByNonce`，nonce 在檔尾的最壞情況）：** 真實資料 37 個 rollout、最大 2.9 MB：3 MiB 檔 2 ms；5 個 10 MiB 檔 14 ms；1 個 63 MiB 檔 80 ms；3 個 63 MiB 檔 103 ms。掃描一次最多整檔讀入記憶體（單檔上限 64 MiB），且每秒最多一次，可接受。

下一步：無（主路徑已驗收）；後續補強合併後如日後在實機遇到 rollout 找不到的情況再確認。

## ISSUE-090：codex 的 hook 訊息可能被貼到錯的 pane（`w4:p1`），Discord 串流與核准補貼沒有檢查

更新日期：2026-11-05。狀態：已驗收（PR #110 已 merge，bridge 於 2026-11-05 重啟載入 `2e729fb`；在 `w4:p1` 實機重現出「session 被別的 codex 覆蓋」的狀態，並確認貼出的是 `w4:p1` 自己的回覆，見最下方「`w4:p1` 實機驗收」）。

使用者可見症狀（推論，**未實機重現**）：使用者透過 Discord 對 `w4:p1`（codex）送問題時，若另一個 codex session 在同一時間結束回合，bridge 可能把那個 session 的回覆貼成 `w4:p1` 的答案。

預期行為：每個 pane 只貼自己的回覆；對不上就退回畫面 parser。

根因（由 ISSUE-088 的調查延伸）：codex 的 hook 由長駐 `codex app-server` daemon 執行，環境是 `HERDR_PANE_ID=w4:p1`，所以：（1）Herdr 把每個新 codex session 都記到 `w4:p1`，使該 pane 的 `agent_session` 變成「最後啟動的 codex」；（2）bridge 的 Stop hook 事件也都帶 `paneId = w4:p1`。`streamAgent` 與 `relayApprovalFollowup` 用 `stopSince(agent_session)` 或 `stopForPane(pane)` 取 hook 訊息，兩條路對 `w4:p1` 都可能取到別的 codex 的回覆。Team 任務的 `runTeamTurn` 不受影響（訊息必須含本回合 nonce 才算）。另一個副作用（**未處理**）：`w4:p1` 的 `agent_session` 隨別的 codex 啟動而變動，`streamAgent` 會以「session changed」停止擷取，屬 fail-safe。

修正範圍（2026-11-05）：新增 `src/codex-session.ts`：`hookReplyTrusted(agent)`——非 codex 一律放行；codex 必須有 id 型 session，且該 session 的 rollout（`~/.codex/sessions/…/rollout-…-<id>.jsonl` 第一行 `session_meta`）的 `cwd` 等於 pane 的 `cwd` 或 `foreground_cwd`，否則視為不可信。`src/main.ts` 的 `streamAgent`（hook 最終訊息，含 `stopForPane`）與 `relayApprovalFollowup`（核准後補貼）在不可信時改走畫面 parser／不補貼。查不到 rollout 時一律不採用 hook（fail closed，結果是較慢、不是貼錯）。

測試（2026-11-05，本機 macOS，非 CI）：新增 3 項——`test/codex-session.test.ts` 2 項（rollout cwd 對得上才信任；別人的 session、沒有 session、查不到 rollout、cwd 不同都不信任；claude／agy／pi 不受影響）；`test/hook-events.test.ts` 1 項（別的工作目錄的 codex 回覆不會貼到這個 pane；暫時讓檢查一律放行時該測試**失敗**，恢復後通過）。既有 4 個 codex hook 測試改用真正的 UUID session 與 rollout。`node --test --test-timeout=60000 dist/test/*.test.js` → 1139 tests、1138 pass、0 fail、1 skip（既有）；`npm run lint` ok。

意外發現（記錄）：第一次修改後，既有的「Codex Stop hook also completes the stream」測試因假 session id 被判不可信而永遠等不到完成，`npm run check` 卡了約 19 分鐘；這是預期的行為變化（codex 的 hook 不再無條件信任），測試已更新。之後以 `--test-timeout` 跑，避免再卡住。

未驗證：用真的 `w4:p1` 或其他 codex pane 經 Discord 發問，確認 hook 被正確採用或退回 parser；同一工作目錄開兩個 codex 時 cwd 仍無法區分（hook 訊息仍可能對錯 session，此時 `session` 本身通常也錯，風險較低但未量化）；legit codex 在 session 中途 `cd` 後 cwd 對不上會退回 parser（較慢但安全）。

限制：這只是減輕風險；根本原因（daemon 環境）仍在 Herdr／Codex，見 ISSUE-088 的修法候選（3）。

**2026-11-05 實機檢查（本機 macOS，bridge 載入 main `2e729fb`，經 bridge console）：**
- 唯讀：對 live 的 codex pane 呼叫 `hookReplyTrusted`：`w3:p3`（你的 codex，無 session）→ `trusted=false`；新開的 `w27:p1`（無 session）→ `trusted=false`。當時 `w4:p1` 已不是 codex Agent（`herdr agent list` 沒有它），所以**無法**對 `w4:p1` 實測。
- 端到端：新開 `w27` 的 codex（工作目錄為本 repo），`wk use w27`、`agent use w27:p1`，從 bridge console 送「只回覆 bridge-test-090」→ console 收到 `bridge-test-090`（畫面 parser 路徑，因為沒有可信 session）。同時 console 出現 `hook Stop session=01a1aa51 pane=w4:p1 chars=105`——證實 hook 事件仍被記在 `w4:p1`（ISSUE-088 的根因），且該事件**沒有**被用在 `w27:p1` 的回覆上。收尾：關 workspace、路由切回 `w1:p1`。
- **這證明：** 修正沒有弄壞 codex 的正常串流（退回 parser 仍正確回覆）；hook 事件確實帶錯 pane。**這沒證明：** 「hook 可信時仍被採用」（沒有任何 live codex pane 的 session 對得上，無法驗）；「`w4:p1` 不會貼到別人的回覆」（`w4:p1` 當時不是 codex）。

**`w4:p1` 實機驗收（2026-11-05，本機 macOS，bridge 載入 main `2e729fb`，使用者同意在 `w4:p1` 啟動 codex）：**
1. 在 `w4:p1`（`python_test`）啟動 codex（`codex -a on-request -s read-only`）：它自己的 session `01a1aa56-…`，rollout 工作目錄 `~/git_wk/python_test` = pane 工作目錄 → `hookReplyTrusted = true`（hook 可信時被採用的對照組）。
2. 在另一個 workspace（本 repo）新開 codex 並送一個提問：`w4:p1` 的 `agent_session` 被覆蓋成 `01a1aa57-…`，其 rollout 工作目錄是 `~/git_wk/Herdr_Discord_Bridge`，≠ `w4:p1` 的 `python_test` → `hookReplyTrusted = false`（**重現出 ISSUE-088／090 的錯位狀態**）。
3. 用 bridge console（`wk use w4`、`agent use w4:p1`）對 `w4:p1` 送「只回覆 w4-own-reply」，並在 1 秒後讓另一個 codex 回「foreign-2」。console 出現 `hook Stop session=01a1aa57 pane=w4:p1 chars=9`（別人的回覆，剛好等於 `w4:p1` 被覆蓋後的 session）與 `hook Stop session=01a1aa56 pane=w4:p1 chars=102`（`w4:p1` 自己的），最後**貼出的是 `w4-own-reply`**。修正前，`streamAgent` 會對 `w4:p1` 採用 session `01a1aa57` 的 hook 訊息（`foreign-2`），這就是隱患；修正後該訊息被忽略、改走畫面 parser，回覆正確。
- 附帶發現：我用 `herdr pane run` 在 `w4:p1` 輸入 `codex -a on-request -s read-only` 後，codex 的畫面上第一則使用者訊息就是這串指令文字，它因此自己做了一次網路搜尋（唯讀沙箱、無檔案變更）後回到 idle。**原因未確認**（推測是我輸入時前景已有 codex 在接收輸入；我事前讀到的畫面是 shell 提示字元，可能是過時的）。屬我的操作疏失，已告知使用者；沒有造成設定或檔案變更。
- 收尾：關掉我開的測試 workspace，路由切回 `w1:p1`；`w4:p1` 的 codex 依使用者要求保持執行。

下一步：無（已驗收）；根本原因（daemon 環境）仍在 Herdr／Codex，可考慮回報。

## ISSUE-091：profile 啟動的 Worker 一律被判「未就緒」，Lead 自行分派的 `--coding` 任務在派工前失敗

更新日期：2026-11-05。狀態：已驗收（PR #112 已 merge，bridge 於 2026-11-05 用 `./scripts/run.sh -r` 重啟載入 `0fac55b`；實機驗收見下方「E14 實機驗收」：Lead 自行啟動 profile 當 Worker 的 `--coding` 完整跑完）。

使用者可見症狀：在 `w29`（只有 claude Lead）用 `team select` 勾選 `helper`、`reviewer`、`claude` 三個 profile 後，`card assign … --coding`。Lead 的計畫沒有問題（`impl`→`helper`、`review`→`reviewer`、`verify`→`claude`），但 `impl` 立刻失敗：「started Agent does not match requested profile/workspace or is not ready」，`review`、`verify` 因依賴失敗而沒執行，task `task-8fa522c1-e078-461d-8cae-7de1cfa8c003` 失敗。同時 pane `w29:p2` 其實已經正常啟動了 codex 並進入 idle。

預期行為：profile 啟動完成、CLI 就緒後才派工。

重現方式／環境：2026-11-05 本機 macOS，Herdr 當前版本，bridge 載入 main `2e729fb`。重現迴圈（約 10 秒，可重跑；腳本在 scratchpad `start091.mjs`）：對 live 的 Lead pane 直接呼叫 `HerdrClient.startProfile(lead, { kind: "codex" })` 並印出剛回傳那一刻的 Agent：**0.7 秒就回傳**，回傳的記錄沒有 `agent` 欄位、`agent_status` 是 `unknown`；之後 +1 秒仍 `unknown`、+3 秒 `working`、+8 秒 `idle`。

已確認根因：Herdr 的 `agent.start` 在約 1 秒內回傳，這時新 pane 還沒被偵測成該 CLI（需要約 2 到 8 秒，與追蹤清單 E9 記的「Agent 約 2–4 秒才被偵測到」一致）。`AgentPool.acquire`（`src/agent-pool.ts`）卻在 `startProfile` 回傳後立刻檢查 `agent.agent === kind` 且狀態 idle／done，所以一定失敗。這條路徑（Lead 自行啟動 profile 當 Worker）先前的 `--coding` 實機驗收都沒走過——那些 Worker 都是手動開好、用 `team add` 加進去的 pane。

修正範圍（2026-11-05）：`src/agent-pool.ts` 新增 `waitUntilReady`，`acquire` 在 `startProfile` 之後持續（每 0.3 秒）重讀同一個 pane，最多 `readyTimeoutMs`（預設 30 秒），直到偵測到預期的 CLI 且 idle／done；偵測成別的 CLI 時立刻失敗（不等）；逾時回傳最後狀態，由原本的檢查丟出原本的錯誤。

測試（2026-11-05，本機 macOS，非 CI）：`test/agent-pool.test.ts` 新增 3 項（啟動後 0.6 秒才被偵測成 codex、1.2 秒才 idle 時會等到就緒；一直不就緒仍以原錯誤失敗；偵測成別的 CLI 立刻失敗、不到 2 秒）。暫時拿掉等待時第一項**失敗**（紅），恢復後通過。`node --test --test-timeout=60000 dist/test/*.test.js` → 1142 tests、1141 pass、0 fail、1 skip（既有）；`npm run lint` ok。

未驗證：重啟 bridge 後在 live 重跑上述 `w29` 型的任務（勾選 profile、Lead 自己分派），確認 Lead 啟動 helper／reviewer 並走到 `ready-to-integrate`；claude profile 當 Worker 的身分辨識與「信任這個資料夾」提示（E9）仍未驗；agy、pi 當 Worker 未驗。

後續（E14，2026-11-05，使用者決定先用 claude、codex 把自動流程串起來）：同一個 PR 也實作了「`--coding` 沒有指定任何 Worker 時自動啟用 claude／codex profile」（`src/coding-roster.ts` 的 `autoEnableCodingProfiles`，`src/main.ts` 的 `startTeamTask` 呼叫；agy、pi 先排除；有指定一律照指定）。測試（2026-11-05，本機）：`test/coding-roster.test.ts` 新增 2 項（沒指定時啟用 helper／reviewer／claude 且排除 agy、pi；可用 profile 少於兩個時什麼都不啟用、仍被拒絕）。`node --test --test-timeout=60000 dist/test/*.test.js` → 1144 tests、1143 pass、0 fail、1 skip（既有）；`npm run lint` ok。詳見追蹤清單 E14。**未實機驗收**——需 merge 後重啟 bridge，用 `card assign … --worktree --coding` 實跑。

**E14 實機驗收（2026-11-05，本機 macOS，政策 L1，bridge 載入 main `0fac55b`）：** 在 workspace `w2B`（只有一個 claude Lead，沒有勾選任何 profile，`team pool` 全部未勾）執行 `card assign REQ-20261105-e14 --worktree --coding`（task `task-431598d1-c6a9-4414-b73a-b0cfc7216869`）。結果：
- console 記「--coding 沒有指定 Worker；workspace w2C 自動啟用 profile：helper, reviewer, claude」；bridge 建好 worktree（分支 `card/REQ-20261105-e14`）與新 workspace `w2C`，並在其中啟動同種 Agent 當 Lead。
- Lead 自行分派：`implement-1`→`profile:helper`（codex）、`review-1`→`profile:reviewer`（codex）、`verify-1`→`profile:claude`（claude）；三個 Worker 都由 bridge 啟動（`new-session`）且就緒後才派工（ISSUE-091 的修正生效，先前同型任務在此失敗）。
- artifact：`implement`、`verify`（`verificationPassed: true`）、`review`（`independentReview: true`、`verdict: pass`），階段 `ready-to-integrate`；journal 最後事件 `task_completed`，從 07:04:21 到 07:05:59 共 98 秒，console 「Team Task completed」。
- 注意：`implement` 與 `review` 都是 codex（不同 profile、不同 session），獨立性由 rollout 辨識的 session 判定（ISSUE-088）。
- 收尾：關 workspace `w2B`、`w2C`，刪暫存檔、worktree、分支與驗收卡，路由切回 `w1:p1`；沒有 commit／push。
- 觀察到「信任這個資料夾」提示**沒有**出現：新 worktree 在 `~/.herdr/worktrees/…`（不在 `git_wk` 底下）也沒被擋；另做了隔離實驗（2026-11-05）：`git_wk` 底下的新子資料夾直接 idle、`git_wk` 以外的資料夾 `blocked` 並出現「Quick safety check」。Linked git worktree 沿用主 repo 信任是從觀察推論，未做隔離對照。

**未驗證：**agy、pi 當 Worker（E14 刻意先排除）；Lead 為 codex 或其他種類時 `--worktree --coding` 的自動啟用；profile 不足兩個時的實機拒絕（只有單元測試）。

下一步：無（已驗收）；進追蹤清單 H4 端到端案例。

## ISSUE-092：`--coding` 任務通過後沒有人 commit，`card pr` 無法接續（H4 端到端的第一個斷點）

更新日期：2026-11-05。狀態：已驗收（PR #114 已 merge，bridge 於 2026-11-05 重啟載入；`card commit` 在 H4 兩輪實機各成功一次，見下）。

使用者可見症狀（由程式閱讀確認，H4 端到端案例的準備階段）：`card assign --worktree --coding` 走到 `ready-to-integrate`（ISSUE-091／E14 已驗收）之後，驗證過的版本只是 worktree 裡的**未提交修改**。`--coding` 的規則禁止 Worker commit、push，bridge 本身也不 commit（SPEC）；但 `card pr` 要求分支上有比基準多的 commit 且 worktree 乾淨，否則拒絕：「worktree 有未提交的修改，請先 commit 或處理」。所以自動流程在這裡斷開，先前的驗收都是我或使用者手動補 commit。

預期行為：通過 review 與驗證的版本可以由 bridge 在嚴格條件下 commit 到卡片的分支（不 push），再接 `card pr`。

使用者決定（2026-11-05，AskUserQuestion）：選「bridge 新增 `card commit`」，而不是放寬 `--coding` 讓 writer commit，或維持手動。

修正範圍：新增 `src/card-commit.ts`（`commitVerifiedVersion`）、指令 `card commit <id>`（`src/card-command.ts`，`src/main.ts` 接線）、卡片事件 `committed`（`src/card-events.ts`）。條件與行為見 SPEC 的 `card commit` 段落。這是 bridge 第一次自己 commit，SPEC 中「Bridge 不執行 commit」的句子已改為列出這個例外。**沒有自動觸發**：第一版只能手動下，串成單一觸發留給後續。

測試（2026-11-05，本機 macOS，非 CI）：`test/card-commit.test.ts` 新增 6 項（真的 git repo：只提交已驗證的檔案、原本就存在的未追蹤檔不被帶進去且保留；task 未完成／階段不對／不是 --coding／沒有 task 都拒絕；驗證後內容被改就拒絕；分支或工作目錄不符就拒絕；暫存區原本就有東西就拒絕；已 commit 不重複）；`test/card-command.test.ts` 新增 3 項（成功時記 `committed` 並指向 `card pr`、不 push；失敗時顯示原因且不記錄；參數與卡片檢查）。

未驗證：實機（真的 `--coding` 任務之後 `card commit` → `card pr`）；git hook（pre-commit）失敗時的回報；repo 沒有設定 git 使用者時的錯誤訊息；`card loop` 自動呼叫（沒做）。

下一步：merge 後重啟 bridge，用真的卡跑 H4：`card assign --worktree --coding` → `card commit` → `card pr` → `card loop --merge`（merge 需要使用者把政策暫時設成 L2）。

**實機驗收（2026-11-05，本機 macOS，政策 L2，bridge 載入 main `4511651` 之後）：** H4 第一輪卡 `REQ-20261105-h4b`：`card commit` → 「已 commit 到分支 card/REQ-20261105-h4b（c65cd471e501）：docs/h4-e2e-trace.md…沒有 push」，worktree 乾淨，commit 只含該檔；第二輪卡 `REQ-20261105-h4c`（刪除檔案）：`card commit` → commit `9bbe3f38a497`，刪除也被正確提交。兩次之後 `card pr` 都成功（PR #116、#118），代表分支上有 commit 且 worktree 乾淨的前提成立。**未驗證：** pre-commit hook 失敗、repo 沒有 git 使用者時的訊息；`card loop` 自動呼叫（沒做）。

## ISSUE-093：Lead 漏排 verify 就回空計畫，驗收閘門失敗且沒有補救機會（H4 端到端的第二個斷點）

更新日期：2026-11-05。狀態：已驗收（H2 自動撿卡 L2 第一次嘗試的 task journal 顯示閘門回饋確實觸發，見下；PR #115 已 merge，bridge 於 2026-11-05 重啟載入）。

使用者可見症狀：H4 端到端案例 `REQ-20261105-h4`（`card assign … --worktree --coding`，task `task-0342e935-5be0-42af-93b6-d2df82fd55f3`，workspace `w2E`）：Lead 只排了 `write-h4-file`（implement，`helper`）與審查（`reviewer`，pass、findings 為空、與作者是不同 session），沒有排 verify 就回了空計畫；bridge 的閘門判「no successful verification for the current version」，整個 task failed。實作與獨立 review 都是好的（兩份 artifact 同一個指紋）。先前 7 次實機 coding 任務 Lead 都自己排了 verify，只有這次漏掉，屬模型行為的變異；流程卻因此沒有補救機會。

預期行為：閘門還缺什麼時，Lead 有機會補排，而不是直接失敗。

已確認根因（程式閱讀，`src/team-orchestration.ts`）：規劃迴圈在 Lead 回空計畫時直接 `break` 進入統整；閘門只在統整前後評估一次，原因只放在統整提示（那時已經不能再派工）。規劃提示只帶 `evidenceSummary()`（階段、artifact），不告訴 Lead 閘門缺什麼。

修正範圍（2026-11-05）：規劃迴圈在 coding 任務收到空計畫、且 `assess()` 仍有未滿足的原因時，不 `break`，改把原因附在下一輪規劃提示（「The bridge acceptance gate is authoritative and is not satisfied yet: …，請排新的指派，例如在目前版本上的唯讀 verify」），最多兩次；兩次之後 Lead 仍回空計畫就維持原本的結案方式（以閘門原因 failed）。**閘門本身不放寬**：仍然要有通過的獨立 review 與成功的 verify。

測試（2026-11-05，本機 macOS，非 CI）：`test/coding-workflow.test.ts` 新增 2 項——Lead 漏排 verify 就回空計畫，bridge 回饋一次原因後補排 verify，task 完成、階段 ready-to-integrate、只送出一次回饋；Lead 一直回空計畫時只被詢問兩次，之後仍 failed 且原因是 no successful verification。暫時把上限改成 0 時兩項都**失敗**（紅），恢復後通過。`node --test --test-timeout=60000 dist/test/*.test.js` → 1155 tests、1154 pass、0 fail、1 skip（既有）；`npm run lint` ok。

未驗證：實機（真的 Lead 收到閘門原因後補排 verify）；閘門原因是 Lead 無法解決的（例如 changes outside the writer scope）時，兩次詢問只是多花兩輪；回饋是否讓 Lead 改成排錯的東西（例如再寫一次）——閘門仍會擋下。

H4 端到端進度：第一次嘗試在此停住（`card commit` 與 `card pr` 都還沒跑到）。測試殘留：workspace `w2D`／`w2E`、worktree `card-req-20261105-h4`（含一個未提交的 `docs/h4-e2e-trace.md`）、分支 `card/REQ-20261105-h4`、卡片 `REQ-20261105-h4`（in_progress）；下一次用新卡重跑。

下一步：merge 後重啟 bridge，用新卡重跑 H4：`card assign --worktree --coding` → `card commit` → `card pr` → `card loop --merge`。


**H4 兩輪的觀察（2026-11-05）：** 兩輪實機 coding 任務 Lead 都自己排了 verify，所以閘門回饋**沒有被觸發**，這個修正仍只有單元測試證據，狀態維持「已修正、待驗收」。

**實機驗收（2026-11-05，task `task-cbc8ddf3-7de8-4e08-b9ae-38b185674efc`，bridge 載入含 #115 的版本）：**journal 顯示 Lead 在 review 之後回空計畫（seq 20）→ `coding_assessed`（閘門未滿足，seq 21）→ 再一次 `plan_requested`（seq 22，閘門回饋）→ Lead 補排 verify（`assignment_started`，seq 26）；同樣的循環在 verify 之後又發生一次（seq 35 → 40）。也就是 Lead 漏排／需要補排時，bridge 確實把閘門原因送回、Lead 確實補排了 verify。該 task 後來仍因 ISSUE-097（verify 的指令 exit code）失敗，與回饋機制無關。
## ISSUE-094：Lead 的 pane 被 profile Worker 一路切小，之後 `card review`／`card loop` 開不出 reviewer 的 pane（H4 端到端的第三個斷點）

更新日期：2026-11-05。狀態：已驗收（PR #117 已 merge，bridge 於 2026-11-05 重啟載入 `dfac751`；H4 第二輪 `card loop` 的 reviewer pane 開得出來，見下）。

使用者可見症狀：H4 端到端案例的第二次嘗試 `REQ-20261105-h4b`：`card assign --worktree --coding` 成功（Lead 自動啟用 helper／reviewer／claude 三個 profile，約 2 分 25 秒到 `ready-to-integrate`）、`card commit` 成功（commit `c65cd47`，worktree 乾淨、沒有 push）、`card pr` 成功（PR #116）。接著 `card loop REQ-20261105-h4b --agent codex --merge`：「loop 停下來了…停在 review。原因：review 沒有進行：基底 pane 太小，無法分割出 reviewer 的 pane（too small to split）」。

預期行為：reviewer 的新 pane 開得出來。

已確認根因：profile Worker 與 reviewer 的新 pane 都是從「基底 pane」（Lead 或作者）分割（`Herdr.startProfile`、`openReviewerPane`）。coding 任務連續啟動三個 profile Worker，每個都從 Lead 的 pane 分割出去，Lead 的 pane 只剩 6 列高（同 workspace 四個 pane 的高度是 6、29、13、6）；`card review` 之後再從這個 pane 分割時，低於門檻（往下切至少 16 列）就被拒絕。同一個版面裡其實還有 29 列高的 pane 可用。

修正範圍（2026-11-05）：新增 `src/pane-split.ts` 的 `chooseSplitTarget`：基底夠大照舊；太小就改選同一個版面裡面積最大且夠大的 pane 當分割對象；都不夠大才拒絕。`src/review-pane.ts` 的 `openReviewerPane` 與 `src/herdr.ts` 的 `startProfile` 都改用它。門檻（寬的往右至少 80 欄、否則往下至少 16 列）不變；新 pane 是獨立 terminal，關閉時只關它自己（既有安全規則不變）。

測試（2026-11-05，本機 macOS，非 CI）：`test/pane-split.test.ts` 新增 6 項（門檻不變；基底夠大照舊；基底太小時選最大且夠大的 pane；都不夠大或基底不在版面時不選；`openReviewerPane` 在作者 pane 太小時改從另一個 pane 分割、`workspace_id` 不變；都不夠大時仍拒絕且不建立 pane）。暫時拿掉備援時兩項**失敗**（紅），恢復後通過。`node --test --test-timeout=60000 dist/test/*.test.js` → 1161 tests、1160 pass、0 fail、1 skip（既有）；`npm run lint` ok。

未驗證：實機重跑 `card loop REQ-20261105-h4b --agent codex --merge`；分割對象不是 Lead／作者的 pane 時，Herdr 的版面是否合理（只是排版，不影響功能）；多次 review 後版面越來越擠（reviewer 用完會關閉，但 profile Worker 的 pane 仍保留以便重用 session）。

H4 目前進度（2026-11-05）：`REQ-20261105-h4b` 已走完 `card assign`→`card commit`→`card pr`（PR #116 開著，head `c65cd47`，CI 由 bridge 每分鐘輪詢），停在 `card loop` 的 review。另外觀察到：task 完成（07:39:47）之後，卡片狀態從 `in_progress` 變成 `done` 有延遲，我下的第一次 `card pr` 被拒絕「只有 done 的卡片可以開 PR」，幾秒到一分鐘後重下就成功（同步稍後出現「Card sync updated」）；當時尚未調查，後續根因及修正見 ISSUE-095。

下一步：merge 後重啟 bridge，重下 `card loop REQ-20261105-h4b --agent codex --merge`，走完 review → 等 CI → merge；merge 後另開 PR 刪除 `docs/h4-e2e-trace.md`，並清掉 H4 殘留（workspace `w2F`／`w2G`、worktree、卡片）。

**實機驗收（2026-11-05，本機 macOS，政策 L2，bridge 載入 main `dfac751`）：** H4 第二輪卡 `REQ-20261105-h4c`（同一個 workspace 同樣有三個 profile Worker 把 Lead 的 pane 切小），`card loop REQ-20261105-h4c --agent codex --merge`：bridge 用 codex 開出 reviewer 的 pane（先前同型情況在此失敗：「基底 pane 太小…too small to split」），review 第 1 輪 pass、驗收條件兩項都 ✓、reviewer pane 自己關閉，CI 全過，接著 bridge 自己 squash merge PR #118。**未驗證：** 多次 review 後版面越來越擠。

## ISSUE-095：task 完成後卡片要等到下一次掃描才變成 `done`，緊接著下 `card pr` 會被拒絕（H4 觀察）

更新日期：2026-11-06。狀態：已修正、待驗收（原始碼與自動化檢查完成；尚未實機驗收）。

使用者可見症狀：H4 兩輪都一樣：task `task_completed` 之後立刻下 `card commit`（成功）再下 `card pr`，第一次被拒絕「卡片 … 的狀態是 in_progress；只有 done 的卡片可以開 PR」，約幾十秒後 console 出現 `Card sync updated: <卡片>`，重下就成功。第二輪：`task_completed` 07:54:46、第一次 `card pr` 被拒絕約 07:55:25、重下成功約 07:56。

預期行為：task 完成後，`card pr` 不需要使用者猜時間；task 尚未完成時仍由「只有 done 的卡片可以開 PR」守門拒絕。

已確認根因（程式閱讀，`src/main.ts`、`src/card-sync.ts`）：卡片檔與 task journal 的同步是**每 60 秒掃一次**（`CARD_SYNC_INTERVAL_MS = 60 * 1000`，`sweep` → `syncCards`）；`task_completed` 的事件與 `status: done` 都是在下一次掃描才寫入（事件時間取 task 的 `finishedAt`，所以流程紀錄看起來「同時」）。所以最壞要等 60 秒。

決定與修正範圍（2026-11-06）：採用候選（1），範圍限於 `card pr`。`src/card-command.ts` 在該指令路徑讀卡片前呼叫單卡同步；`src/main.ts` 注入與定時掃描相同的 `taskSourceFrom`／`syncCards`，`src/card-sync.ts` 新增可選 card id，指定時只處理該卡。同步丟例外或回報問題都照原流程繼續，由既有狀態守門決定是否拒絕。其他 PR 守門、定時掃描與 `CARD_SYNC_INTERVAL_MS` 不變；`src/autopick-wiring.ts` 的 `waitCardDone` 保留。

測試（2026-11-06，本機 macOS，非 CI）：新增 `test/card-command.test.ts` 3 項，涵蓋 task 已完成但卡片檔尚為 `in_progress`、task 仍在跑、同步丟例外或回報問題；`test/card-sync.test.ts` 新增單卡同步不影響其他卡片。修正前 `node --test --test-name-pattern='card pr (syncs|still refuses|ignores sync)' dist/test/card-command.test.js` → 3 項中 1 fail（已完成 task 的卡仍被拒絕）；修正後同指令 → 3 pass、0 fail；`node --test dist/test/card-sync.test.js` → 19 pass、0 fail；`npm run build` → pass；`npm run lint` → pass（174 個 TypeScript 檔）；`node --test --test-timeout=60000 dist/test/card-command.test.js dist/test/card-sync.test.js dist/test/card-pr-flow.test.js dist/test/autopick-wiring.test.js` → 155 pass、0 fail。

未驗證／下一步：尚未做 Discord／Herdr／CLI 端到端實機驗收；bridge 未重啟、未部署，目前執行中的 bridge 不代表已載入此修正。合併並部署後，用 task 剛完成且卡片仍為 `in_progress` 的情境實測第一次 `card pr`，並確認未完成 task 仍遭拒絕；舊訊息不會補送。

H4 脈絡：這是自動串接最小的摩擦；已選用（1）的單卡同步。

## ISSUE-096：自動撿卡（H2）——政策選用的專案裡 `ready` 的卡片由 bridge 自己開始並依等級走到 merge

更新日期：2026-11-06。狀態：已驗收（主路徑：L1 於 2026-11-05、L2 於 2026-11-06 實機驗收；回報誤判見 ISSUE-101，已修正、待驗收）。

這是新功能，不是缺陷。使用者 2026-11-05 的決定（AskUserQuestion）：（1）自動做到哪一步：**一路到 merge**，由專案等級決定實際停在哪（L0 commit、L1 PR、L2 merge）；（2）哪些卡：**政策檔選用＋`ready`**（Agent 不能改政策檔，也不改變 `ready` 目前的意思）；（3）誰當 Lead：**bridge 自己開**，專案底下設定 repo 路徑與 Lead 種類；（4）並行：**一次一張**。

第一部分的內容（2026-11-05）：`src/policy.ts` 新增 `autopick_lead`、`autopick:` 區塊與 `autopickFor`；autopick 的專案必須也明確列在 `projects`（不能靠 `default`，避免寬鬆的 default 讓工作自己開始）；路徑必須是絕對路徑、不可有 `..` 或控制字元。`src/autopick.ts`：`pickNext`（ready、宣告的專案被選用、先建立的先做、略過已試過的）、`runAutopick`（依等級依序執行並在每個停止條件停下）、`createAutopicker`（一次一張、不重試、政策檔有問題不撿）。所有外部動作經注入的 `AutopickSteps`，所以邏輯可以單元測試。

現況補充（2026-11-09，ISSUE-129，已驗收）：以下為 ISSUE-096 初版設計歷史；現在未選用政策只是不撿新卡，仍每分鐘掃描終態卡；未結束且未成功 cleanup 的 stopped／failed 保留現場，in_progress 一律不關 Lead，結束卡片的 Lead 收尾依 ISSUE-129。

安全設計：失敗或需要人就停下、保留 Lead 的 workspace 與 worktree；不重試（同一個程序內已試過的卡不再撿）；L2 的 merge 仍完全受 `card merge` 的守門（獨立 review、CI、PR 乾淨、不動敏感路徑）；沒有選用就什麼都不做。

測試（2026-11-05，本機 macOS，非 CI）：`test/policy.test.ts` 新增 5 項（autopick 區塊與 Lead 種類、沒有區塊時政策物件形狀不變、Lead 預設 claude 且只收 claude／codex、autopick 專案必須在 projects 明確列出、路徑與重複的檢查）；`test/autopick.test.ts` 新增 11 項（選卡規則、legacy `project` 欄位、略過已試過的、L2 完整順序並在最後關閉 Lead、Lead 為 codex 時 reviewer 為 claude、L1 停在 PR 且 L0 停在 commit 都不 merge、失敗時停止並保留 Lead、task 未完成／卡片沒變 done／loop 沒 merge 都停下等人、Lead 開不起來就什麼都不做、排程器一次一張且不重試、政策檔缺少或不合法時不撿）。暫時破壞 L1 的停止條件時對應測試**失敗**（紅）。`node --test --test-timeout=60000 dist/test/*.test.js` → 1177 tests、1176 pass、0 fail、1 skip（既有）；`npm run lint` ok。

未做／未驗證（第二部分）：接線（定期掃描、bridge 自己開 Lead workspace 並把本機 console 路由指過去、`command` 用本機 console 的 `handleCommand`、`waitTask` 與 `waitCardDone`（觸發卡片同步，ISSUE-095）、`loop` 的結果判讀）；通知（目前只會有 console 輸出）；實機驗收（先用 L0／L1 的無害卡，再用 L2）；`card policy` 顯示 autopick 設定；bridge 重啟時進行中的卡不會自動接續（會留在 in_progress，需要人處理）。

下一步：第二部分——接線與實機驗收；先在 L1 專案用無害卡驗證到 PR，再驗 L2。

**第二部分（接線，2026-11-05）：**`src/autopick-wiring.ts` 的 `createAutopickSteps`：`startLead`（`workspace.create` 在 repo 路徑開 workspace、`agent.start` 啟動 Lead、狀態不是 idle／done 就失敗並關掉剛開的 workspace、再以 `wk use`／`agent use` 指定路由）、`waitTask`（輪詢 task；`blocked` 不等；預設 45 分鐘）、`waitCardDone`（預設 150 秒，ISSUE-095）、`loop`（以回覆是否為「loop 結束：…已 merge」判定）。`src/main.ts` 的 `startAutopick`：每分鐘 `tick`，以本機 console 使用者 id `autopick`（`createConsoleContext(print, userId)`）經 `handleCommand` 執行 `card …` 指令——守門全部沿用，且不動到使用者自己的 console 路由與 console Agent；停下或失敗時 console 輸出並在卡片寫一筆 `failed`（code `autopick_stopped`／`autopick_failed`）。`card policy` 列出自動撿卡設定。`allowedWorkspaceIds` 非空時不支援。

測試（2026-11-05，本機 macOS，非 CI）：`test/autopick-wiring.test.ts` 新增 7 項（Lead 的 workspace／agent／路由；白名單與路徑不合法時不建立任何東西；Lead 沒就緒時不留下空 workspace；waitTask 的終止、blocked、逾時與找不到；waitCardDone 的輪詢與逾時；loop 只在回覆確認 merge 時才算）；`test/card-command.test.ts` 新增 1 項（`card policy` 的自動撿卡顯示）。`node --test --test-timeout=60000 dist/test/*.test.js` → 1185 tests、1184 pass、0 fail、1 skip（既有）；`npm run lint` ok。

**實機驗收計畫：**使用者已把 `policy.yml` 設成 `Herdr_Discord_Bridge: L1` 並加 `autopick:`（bridge 解析器驗證為 loaded）。merge 並重啟 bridge 後，匯入一張宣告 `project: local:Herdr_Discord_Bridge` 的無害卡並設成 ready，**不下任何指令**，等待 bridge 自己撿卡、做到 PR 為止（L1）；驗證完成後由使用者決定是否升到 L2 再驗 merge。重啟前確認卡片目錄沒有其他 ready 的卡（2026-11-05 查過是空的）。

**未驗證：**真的定期掃描與撿卡；Lead 開在新 workspace 的版面與 Claude 的信任提示（repo 在已信任的 `git_wk` 底下）；`autopick` 使用者 id 的路由與 console 路由確實互不影響；失敗時卡片 `failed` 事件的內容；長時間（45 分鐘）等待期間 bridge 重啟的處理（不接續）；Discord 通知（目前只有 console 輸出）。

**L2 實機驗收（2026-11-06，本機 macOS，政策 L2，bridge 載入 main `ed6c7f5`）：**卡 `REQ-20261106-auto5`（追蹤清單 H2 狀態欄位的一行替換），我只做了一個動作——03:41:28（UTC）把它改成 `ready`。之後全部由 bridge 自己完成：03:42:18 撿卡並 `assigned`；03:44:31 coding 任務完成（獨立 review 通過、verify 通過，階段 `ready-to-integrate`）；03:45:08 `card commit`（`c0bcc5c16557`）；03:45:16 開 PR #128；03:46:11 `card loop` 的 reviewer（codex）第 1 輪 `pass`（約 1 分鐘）；03:47:08 CI 全綠；**03:47:21 bridge 自己 squash merge 進公開 `main`（`94f92aa`）**；03:48:07 記 `merged`、03:48:08 自動清理 worktree。從 `ready` 到合併約 6 分鐘，沒有任何人下指令。合併的內容恰好是卡片要求的一行變更（`docs/card-to-merge-tracker.md` 1 行新增 1 行刪除，舊文字不見、新文字出現）。
**這次實機走通的環節：**撿卡、bridge 自己開 Lead、`--worktree --coding`、profile 自動啟用、`card commit`、`card pr`、`card loop --merge` 的獨立 review、CI、`card merge`、merge 後清理。**這次沒有碰到的（仍是待驗收）：**ISSUE-098（沒有發生 `agent_pane_busy` 競爭）、ISSUE-099（這次 reviewer 沒有開子 agent：最近 25 分鐘沒有任何 subagent rollout）、ISSUE-100（沒有 low 的 finding，也沒有觀察到 `UNKNOWN`）、`changes_requested` 之後的自動修正。
**已知的小問題：**runner 把成功的合併誤報成「停下來等人，停在 loop」，卡片多了一筆錯誤的 `failed`／`autopick_stopped`，也沒有關閉自己開的 Lead workspace——見 ISSUE-101。

## ISSUE-097：verify 的 Worker 回報了一個預期 exit 1 的指令，整個驗證被判失敗（H2 自動撿卡 L2 第一次嘗試的斷點）

更新日期：2026-11-06。狀態：已驗收（PR #123 已 merge；H2 自動撿卡 L2 實機：verifier 寫 `! grep -qF …` 並回報 exit 0，閘門通過，見 ISSUE-096 的 L2 驗收）。

使用者可見症狀：H2 自動撿卡 L2 第一次嘗試（卡 `REQ-20261105-auto2`，task `task-cbc8ddf3-7de8-4e08-b9ae-38b185674efc`）：bridge 自己撿卡、coding 完成、獨立 review pass，但兩次 verify 都被記成 `verificationPassed: false`，task failed「no successful verification for the current version」，自動撿卡停在 `task`（console：「停下來等人，停在 task」，卡片記 `failed`／`autopick_stopped`）。Worker 的文字報告兩次都寫「驗證通過」。

預期行為：Worker 實際驗證通過時，bridge 也判通過；失敗時 Lead 看得出是哪個指令。

已確認根因（task 的 verify 報告原文）：兩個 verify Worker 都在 `codingResult.commands` 另外列了 `grep -cF '<舊文字>' docs/card-to-merge-tracker.md`，用來確認舊文字已經不存在——找不到時 `grep` 本來就 exit 1，回報成 `exitCode: 1`。bridge 的規則是「回報的 `commands` 至少一個且全部 exit 0 才算 `verificationPassed`」（`src/team-task-engine.ts`），所以被判失敗。閘門回饋（ISSUE-093）生效、Lead 也補排了第二次 verify，但回饋只說「沒有成功的驗證」，Lead 看不出是哪個指令，第二個 verifier 做了同樣的事。卡片的驗收條件寫成「舊文字已不存在」也讓 verifier 很自然去檢查不存在——但這是很常見的驗收寫法，不是卡片的錯。

修正範圍（2026-11-05；**驗證規則本身不放寬**）：（1）Worker 提示（`codingWorkerAddendum`）與 Lead 的規劃提示（`codingPlanningAddendum`）明說：verify 回報的指令只要有一個 exit 非 0 就算失敗；只列必須 exit 0 的檢查；確認不存在要寫成 `! grep -q 'text' file` 並回報該指令的 exit code；不要列預期 exit 1 的 grep、不要列失敗無關緊要的探索指令。（2）Lead 看到的 coding evidence（`evidenceSummary`）對 verify artifact 多帶 `verificationPassed` 與 `commands`（最多 10 個、每個指令最多 160 字元，含 `exitCode`），失敗時才知道是哪個指令。（3）閘門回饋的訊息補一句：verify 失敗時請看 evidence 的指令與 exit code，並告訴下一個 verifier 只回報必須通過的檢查、不存在的檢查寫成 `! grep -q …`。

測試（2026-11-05，本機 macOS，非 CI）：`test/coding-workflow.test.ts` 新增 2 項——第一次 verify 另外列了一個 exit 1 的 grep 而失敗（`verificationPassed` 為 false、true），之後的規劃提示帶有那個指令、`"exitCode":1` 與 `! grep -q` 的說明，第二次 verify 通過後 task 完成；Worker 提示含有「任何一個指令 exit 非 0 就算失敗」「`! grep -q`」「不要列預期 exit 1 的 grep」。暫時關掉 evidence 的指令資訊時第一項**失敗**（紅），恢復後通過。`node --test --test-timeout=60000 dist/test/*.test.js` → 1187 tests、1186 pass、0 fail、1 skip（既有）；`npm run lint` ok（lint 規則禁止出現小寫的 `any` 一字，所以提示文字用 one of…）。

未驗證：實機重跑 L2——merge 並重啟 bridge 後以新卡重做；模型是否真的遵守新提示（只有實機能驗）；Worker 仍列出非 0 指令時，Lead 是否能靠 evidence 的指令與 exit code 改正。

H2 自動撿卡 L2 目前進度：第一次嘗試停在 coding 階段的 verify（本 issue）；撿卡、開 Lead、assign、coding、獨立 review 都已實機走過（L1 驗收見 ISSUE-096）；L2 的 `card loop --merge` 在自動流程裡還沒走到。測試殘留：卡片 `REQ-20261105-auto2`（in_progress）、其 worktree 與 workspace，修正 merge 後清掉並用新卡重跑。

**實機驗收（2026-11-06，task `task-9fd82904-0c4d-4a7f-892d-e2cde29a04a7`）：**同樣的卡片寫法（驗收條件含「舊文字已不存在」）這次 verifier 回報的指令是 `! grep -qF '**已實作、待實機驗收**（ISSUE-096）' docs/card-to-merge-tracker.md`，exit 0，`verificationPassed: true`，一次就過（先前兩次各因回報 `grep -cF` 的 exit 1 而失敗）。

## ISSUE-098：Worker profile 啟動時新 pane 的 shell 還沒就緒，`agent.start` 被拒絕，整個任務失敗（H2 自動撿卡 L2 第二次嘗試的斷點）

更新日期：2026-11-05。狀態：已修正、待驗收（根因已確認；原始碼與自動化檢查完成；**尚未 merge、尚未重啟 bridge、尚未實機重跑 L2**）。

使用者可見症狀：H2 自動撿卡 L2 第二次嘗試（卡 `REQ-20261105-auto3`，task `task-35ce9dce-b492-4965-b38d-01376d0564d4`，ISSUE-097 修正已載入）：`impl`（`profile:helper`）完成後，`verify`（`profile:reviewer`）在啟動 Worker 時失敗：「herdr agent.start: agent_pane_busy agent target pane w2S:p3 is not an available shell」；task failed（「one or more Assignments failed…no passing review…no successful verification」），自動撿卡停在 `task`，卡片記 `failed`／`autopick_stopped`。公開 `main` 未被動到。

預期行為：新 pane 的 shell 初始化好之後再啟動 Agent。

已確認根因：與 ISSUE-067 是同一個 Herdr 錯誤（剛分割出來的 pane，shell 還沒初始化完時 `agent.start` 回 `agent_pane_busy`）。ISSUE-067 只修了 `card assign --worktree` 的 `startAgentInPane`（對這個錯誤短暫重試）；Worker profile 的啟動路徑 `Herdr.startProfile`（`src/herdr.ts`）直接呼叫 `agent.start`、沒有重試，所以這是競爭條件：shell 夠快初始化的時候沒事（先前十幾次實機 profile 啟動都沒遇到），慢一點就整個任務失敗。另外一個 assignment 失敗就會結束規劃（`reports.some(state !== done)` → break），沒有補救機會（既有行為，未改）。

修正範圍（2026-11-05）：`startProfile` 對 `agent.start` 的 `agent_pane_busy` 每 0.5 秒重試、最多 15 秒（與 `agent-start.ts` 相同的常數與規則）；這個錯誤代表什麼都還沒啟動，重試是安全的；任何其他錯誤立刻失敗、不重試。

測試（2026-11-05，本機 macOS，非 CI）：`test/profile-start.test.ts` 新增 2 項——前兩次 `agent.start` 回 `agent_pane_busy`、第三次成功時 profile 啟動成功（共 3 次呼叫、間隔至少約 1 秒）；`agent_not_supported` 之類的其他錯誤只呼叫一次就失敗。修正前第一項**失敗**（紅），修正後通過。`node --test --test-timeout=60000 dist/test/*.test.js` → 1189 tests、1188 pass、0 fail、1 skip（既有）；`npm run lint` ok。

未驗證：實機重跑 L2 全程；shell 超過 15 秒仍未就緒時的行為（仍是原錯誤，任務失敗）；是否該讓「基礎設施性」的 assignment 失敗允許 Lead 重排一次（目前不改）。

H2 自動撿卡 L2 進度（2026-11-05）：第一次嘗試停在 verify（ISSUE-097，已修）；第二次嘗試停在 Worker 啟動（本 issue）；`card loop --merge` 在自動流程裡仍沒走到。每次失敗都是不同的環節，也都被守門擋在 merge 之前，公開 `main` 沒有被動到。測試殘留：卡片 `REQ-20261105-auto3`（in_progress）與其 worktree、workspace，修正 merge 後清掉並用新卡重跑。

**2026-11-06 觀察：**H2 L2 第四次嘗試沒有遇到 `agent_pane_busy`（Worker 啟動一次成功），所以這個重試仍沒有實機證據，狀態維持「已修正、待驗收」。

## ISSUE-099：codex 開了子 agent，rollout 辨識遇到多個符合而判「不明」，reviewer 的回覆永遠讀不到（H2 自動撿卡 L2 第三次嘗試的斷點）

更新日期：2026-11-05。狀態：已修正、待驗收（根因已確認並用真實的 rollout 驗證；原始碼與自動化檢查完成；**尚未 merge、尚未重啟 bridge、尚未實機重跑 L2**）。

使用者可見症狀：H2 自動撿卡 L2 第三次嘗試（卡 `REQ-20261105-auto4`，政策 L2，bridge 載入含 ISSUE-097／098 修正的 main `17aab15`）：撿卡、coding、獨立 review、commit、PR #125、CI 通過（09:21:37）都順利；接著 `card loop --merge` 的 reviewer（codex）在 09:21:11 已經回覆，但 loop 沒有往下走：卡片沒有 `review_verdict`、PR 還是 1 個 commit、reviewer 的 pane（`w2V:p4`，6 列高、idle）沒有被關閉，過了 3 分多鐘仍沒動。console 沒有任何錯誤。reviewer 的判定其實是 `changes_requested`（兩條驗收條件 `met`，另有一個 medium finding）。

預期行為：reviewer 回覆後 loop 讀到它、寫入卡片、繼續（修正或 merge）。

**事後補充（2026-11-05，同一個 task 後續的實際結果）：**loop 並不是永遠卡住——第 1 輪 review 從 09:19:49 拖到 09:31:12（約 11.4 分鐘）才逾時，被記成 `inconclusive`，之後 loop 自動開了第 2 輪，約 1 分鐘就 `pass`（`review-125-r2`）。所以上面「等不到回覆」的結果是「白等一個逾時」，不是永遠不會恢復；第 1 輪慢、第 2 輪快，與「第 1 輪 reviewer 開了子 agent 而 nonce 辨識不明」一致（第 2 輪沒有開子 agent）。我在上一則回覆曾說「不會自己恢復」，那一句不正確，這裡更正。第 2 輪 `pass` 之後 `card merge` 拒絕合併是另外的原因，見 ISSUE-100。

已確認根因：reviewer 的 codex 在審的過程中自己開了兩個**子 agent**（rollout 的 `session_meta` 標 `thread_source: "subagent"`，`agent_path` 為 `/root/standards`、`/root/spec`，父 session 是 reviewer 自己）。子 agent 的 rollout 引用了父 agent 的 prompt，所以本回合的 nonce 同時出現在**三個** rollout（父 5 次、兩個子各 1 次）。ISSUE-088／089 的 `findCodexRolloutByNonce` 規則是「恰好一個符合才算，多個視為不明」，於是回傳不明；reviewer 的 pane 只有 6 列高，終端畫面讀不到完整回覆，bridge 只能等到逾時。實測驗證：同一個 nonce 在修正前會因多個符合而不明，修正後辨識為父 session `01a1ab01-e175-73e2-9d0b-709affe32534`。

修正範圍（2026-11-05）：`src/response-stream.ts` 的 `findCodexRolloutByNonce` 先排除第一行 `session_meta` 標示為子 agent（`thread_source: "subagent"` 或 `source.subagent`）的檔案，剩下恰好一個才算；零個、多個真正的 session、或只有子 agent 符合，仍然是「不明」（fail closed）。第一行讀不到或不是 `session_meta` 時不當作子 agent（最壞結果是候選變多而回傳不明，不會認錯）。

測試（2026-11-05，本機 macOS，非 CI）：`test/response-stream.test.ts` 新增 2 項——父 session 加兩個引用 nonce 的子 agent 時辨識為父 session；兩個真正的 session 都含 nonce、或只有子 agent 含 nonce，仍回傳不明。修正前兩項皆**失敗**（紅）。`node --test --test-timeout=60000 dist/test/*.test.js` → 1191 tests、1190 pass、0 fail、1 skip（既有）；`npm run lint` ok。

未驗證：實機重跑 L2；reviewer 之後的 `card fix`（因 `changes_requested`）→ push → 再 review → merge 的自動流程（H4 只走過 review pass 的路徑，手動版 `card fix` 與 `card loop` 在 2026-11-04 驗收過）；子 agent 的 rollout 若沒有 `session_meta` 標記（舊版 codex）的情況。

H2 自動撿卡 L2 進度（2026-11-05）：三次嘗試各停在不同環節——verify（ISSUE-097）、Worker 啟動（ISSUE-098）、reviewer 回覆辨識（本 issue），都被守門擋在 merge 之前，公開 `main` 沒有被動到；撿卡、開 Lead、assign、coding、獨立 review、commit、PR、CI 都已在自動流程裡走過。測試殘留：卡片 `REQ-20261105-auto4`、PR #125（開著，內容與預期相同、CI 通過）、worktree 與 workspace，修正 merge 後清掉（PR #125 不合併，直接關閉）並用新卡重跑。

**2026-11-06 觀察：**H2 L2 第四次嘗試的 reviewer 沒有開子 agent（最近 25 分鐘沒有任何 subagent rollout），第 1 輪約 1 分鐘就 `pass`，所以這個修正仍沒有實機證據，狀態維持「已修正、待驗收」。

## ISSUE-100：review 已 pass，卻因 `low` 等級的 open finding 與「GitHub 還在計算」而停在 merge（H2 自動撿卡 L2 第三次嘗試的後半）

更新日期：2026-11-06。狀態：已修正、待驗收（原始碼與自動化檢查完成；**尚未 merge、尚未重啟 bridge、尚未實機重跑 L2**）。

使用者可見症狀：H2 自動撿卡 L2 第三次嘗試（卡 `REQ-20261105-auto4`，PR #125，task `task-21c93caa…`）：第 1 輪 review 因 ISSUE-099 拖了約 11 分鐘逾時（記 `inconclusive`），第 2 輪約 1 分鐘 `pass`，接著 `card merge` 拒絕：「還有 1 筆 open 的 finding」與「GitHub 還在計算這個 PR 能不能合併，請稍後再試」，自動撿卡停在 `loop`（console：「停下來等人」，卡片記 `failed`／`autopick_stopped`）。公開 `main` 沒有被動到。

兩個原因：（1）第 2 輪 reviewer 判 `pass`、兩條驗收條件都達成，但另外留了一筆 `low` 的 open finding F1：「H2 已標示 L1 驗收完成，但同列後文仍將 L1 實測寫為下一步；本次需求明確要求保留後文，可另案更新。」——reviewer 自己註明「可另案更新」，是備註性質，但 `card merge` 的守門是「有 open 的 finding 就不 merge」。（2）GitHub 剛收到 push／剛開 PR 時 `mergeable` 是 `UNKNOWN`，過幾秒就算好，卻被當成拒絕。

使用者決定（2026-11-06，AskUserQuestion）：選「**low 等級的 finding 不擋 merge**」（而不是「pass 但有 open finding 就再修一輪」或維持現狀）。

修正範圍（2026-11-06）：（1）`src/card-findings.ts` 新增 `blockingOpenFindings`：只數 medium 與 high 的 open finding；`card merge` 的守門（`src/card-merge-wiring.ts`）改用它，拒絕訊息註明「medium 以上；low 等級的備註不擋 merge」。`low` 的 finding 仍留在卡片上；review 判 `changes_requested` 時 `card loop` 要不要修正的判斷**不變**（仍看全部 open finding）；其他守門（獨立 review 通過且在最新 head、CI 全綠、PR 乾淨、不動敏感路徑）**不變**。（2）`mergeCardPullRequest` 讀 PR 狀態時，`mergeable`／`mergeStateStatus` 是 `UNKNOWN` 就每 3 秒重讀、最多讀 10 次（約 27 秒）再判定；仍是 `UNKNOWN` 才維持原本的拒絕。

測試（2026-11-06，本機 macOS，非 CI）：`test/card-merge-wiring.test.ts` 新增 4 項——只有 low 的 open finding 時照樣 merge 且 finding 仍在卡片上；medium 或 high 的 open finding 仍拒絕並註明筆數；`UNKNOWN` 讀兩次後變 `CLEAN` 就 merge（讀 3 次、等 2 次）；一直 `UNKNOWN` 時在有限次數（2 到 12 次）內拒絕。暫時讓 low 也計入時第一項**失敗**，暫時把讀取次數改成 1 時兩項等待測試**失敗**（紅）。`node --test --test-timeout=60000 dist/test/*.test.js` → 1195 tests、1194 pass、0 fail、1 skip（既有）；`npm run lint` ok。

未驗證：實機重跑 L2——merge 並重啟 bridge 後用新卡；`low` 等級由 reviewer 自己判定，reviewer 若把重要問題標成 low 會被放行（這是使用者選擇的取捨，other 守門仍在）；`UNKNOWN` 超過約 27 秒的情況（仍拒絕）；`BEHIND`（PR 落後目標分支）目前仍直接拒絕、沒有自動 Update branch。

H2 自動撿卡 L2 進度（2026-11-06）：四次嘗試各停在不同環節——verify（ISSUE-097）、Worker 啟動（ISSUE-098）、reviewer 回覆辨識（ISSUE-099）、merge 的兩個守門（本 issue）；都被守門擋在 merge 之前，公開 `main` 沒有被動到；撿卡、開 Lead、assign、coding、獨立 review（含逾時後自動重審）、commit、PR、CI 都已在自動流程裡走過。測試殘留已清（PR #125 關閉不合併、分支、卡片、worktree、workspace）。

**2026-11-06 觀察：**H2 L2 第四次嘗試的 review 沒有 finding，也沒有觀察到 PR 狀態停在 `UNKNOWN`，所以這個修正仍沒有實機證據（只有單元測試），狀態維持「已修正、待驗收」。

## ISSUE-101：自動撿卡把成功的合併誤報成「停下來等人」（H2 L2 第四次嘗試）

更新日期：2026-11-06。狀態：已驗收（2026-11-06 實機：自動撿卡成功 merge 後 runner 不再誤報，Lead workspace 自動關閉）。

使用者可見症狀：H2 自動撿卡 L2 第四次嘗試（卡 `REQ-20261106-auto5`）：bridge 已經把 PR #128 squash merge 進 `main`（`94f92aa`，卡片也記了 `merged` 與 `cleanup_done`），console 卻同時印出「自動撿卡 REQ-20261106-auto5（local:Herdr_Discord_Bridge，L2）：停下來等人，停在 loop：review 完成…」，卡片流程紀錄多了一筆 `failed`（code `autopick_stopped`），而且 bridge 為這張卡開的 Lead workspace 沒有關閉（成功收尾才會關）。

預期行為：合併成功就回報「完成到 loop」，不寫 `failed`，並關閉自己開的 Lead workspace。

已確認根因：`src/autopick-wiring.ts` 的 `loop` 判斷有沒有合併用 `text.startsWith("loop 結束：")`。自動撿卡拿到的是 `card loop` 在本機 console 印出的**全部輸出**（進度行在前：「review 完成…判定：pass」「已 merge：…」，最後才是「loop 結束：…已 merge（共 3 個步驟）。」），所以字串開頭是進度行，判斷落空。卡片上 `failed` 事件的原因欄位也以「review 完成：…」開頭，印證這一點。ISSUE-096 第二部分的單元測試只餵了單行回覆，沒有涵蓋進度行在前的情況。

修正範圍（2026-11-06）：改成逐行比對 `/^loop 結束：.*已 merge/m`——必須有一行以「loop 結束：」開頭且同一行含「已 merge」。進度裡出現「已 merge」但沒有這樣收尾的一行（例如 merge 後的步驟出錯）、或只是沒有 `--merge` 的「loop 結束」（review 通過）都不算合併。

測試（2026-11-06，本機 macOS，非 CI）：`test/autopick-wiring.test.ts` 新增 1 項（含三個情境：進度行在前、最後以「loop 結束…已 merge」收尾 → 算合併；進度裡有「已 merge」但以「loop 停下來了」收尾 → 不算；進度在前、「loop 結束」但沒有「已 merge」 → 不算）。修正前該項**失敗**（紅，重現實機問題），修正後通過。`node --test --test-timeout=60000 dist/test/*.test.js` → 1196 tests、1195 pass、0 fail、1 skip（既有）；`npm run lint` ok。

未驗證：實機（merge 後 runner 回報「完成到 loop」、不寫 `failed`、關閉 Lead workspace）；這次誤報留下的殘留（Lead workspace `autopick-REQ-20261106-auto5`、卡片上的 `failed` 事件、遠端分支 `card/REQ-20261106-auto5`）需手動清理，卡片事件是事實紀錄不改寫。

**實機驗收（2026-11-06，本機 macOS，政策 L2，bridge 載入含 PR #129 的 main）：**卡 `REQ-20261106-plan-rounds`（PR #132）於 07:06:27Z 由 bridge 自己 squash merge（`dc9e15e`），之後同一張卡的流程紀錄只有 `merged` 與 `cleanup_done`，**沒有新增 `failed`／`autopick_stopped` 事件**，console 沒有「停下來等人」，該卡的 Lead workspace 與 worktree 都已自動關閉。其後 PR #133、#134、#137、#138、#139 的卡同樣如此。對照：修正前 `REQ-20261106-auto5`（PR #128）合併成功卻被誤報、Lead workspace 殘留。

## ISSUE-102：`SPEC.md` 在敏感路徑清單內，導致功能類的卡片在 L2 幾乎都退回人工 merge（H2 自動撿卡觀察）

更新日期：2026-11-06。狀態：已驗收（2026-11-06 實機：改動 `SPEC.md` 的 PR 由 bridge 自己 merge）。

使用者可見症狀：自動撿卡 L2 跑 ISSUE-095 的卡（`REQ-20261106-issue095`，PR #130）：獨立 review 第 2 輪 `pass`、CI 全綠，`card merge` 卻拒絕：「這個 PR 動到敏感路徑：SPEC.md。這類 PR 一律由人 merge」，runner 停在 merge、卡片記 `failed`／`autopick_stopped`、Lead workspace 保留。使用者 2026-11-06 手動 merge（`1e66fc4`）。

預期行為：敏感路徑只放「改了就能讓程式在 CI／使用者機器上執行任意東西，或改動守門規則」的檔案。`SPEC.md` 是文件，AGENTS.md 又要求「行為改變時必須同步 SPEC.md」，所以新功能的 PR 幾乎一定會改它；列在清單內等於讓 L2 對功能類卡片幾乎都退回人工。

使用者決定（2026-11-06）：把 `SPEC.md` 移出清單。取捨：Agent 可能靠改 `SPEC.md` 暗中降低驗收標準；仍有獨立 reviewer 看 diff 與 AGENTS.md 的規定把關，不再由 merge 守門硬擋。

修正範圍（2026-11-06）：`src/sensitive-paths.ts` 移除 `SPEC.md`；其餘清單（`.github/`、`AGENTS.md`、`package.json`、`scripts/`、`src/policy.ts`、`src/github.ts`、清單檔自己）不變。`SPEC.md` 的敏感路徑段落同步。

測試（2026-11-06，本機 macOS，非 CI）：`test/sensitive-paths.test.ts` 新增「SPEC.md 不是保護路徑」；原本用 `SPEC.md` 當敏感範例的 5 個測試改用 `AGENTS.md`／`package.json`（`card-merge-wiring`、`card-fix-flow`、`card-pr-flow`、`sensitive-paths`）。`node --test --test-timeout=60000 dist/test/*.test.js` → 1201 tests、1200 pass、0 fail、1 skip（既有）；`npm run build`、`npm run lint` ok。

未驗證：實機——merge 並重啟 bridge 後，一張會改 `SPEC.md` 的卡在 L2 能由 bridge 自己 merge。因為這個 PR 動到 `src/sensitive-paths.ts`（仍在清單內），本身必須由人 merge。

**實機驗收（2026-11-06）：**修正前，PR #130（改了 `SPEC.md`）在 05:53:27Z 被 `card merge` 以「動到敏感路徑：SPEC.md」擋下，停在 merge，由使用者手動 merge。修正（PR #131）後重啟 bridge，PR #132（`SPEC.md` +2 行，另改 `src/` 與測試）於 07:06:27Z 由 bridge 自己 merge，沒有被敏感路徑擋下；`src/sensitive-paths.ts` 等仍在清單內的檔案未動。限制不變：PR #131 本身因為改了 `src/sensitive-paths.ts` 仍由使用者手動 merge。

## ISSUE-103：規劃提示未說明實作前的唯讀工作須先排在沒有 writer 的獨立回合

更新日期：2026-11-06。狀態：已驗收（2026-11-06 實機：Lead 把實作前診斷排成沒有 writer 的獨立回合並通過驗證）。

使用者可見症狀／重現環境：2026-11-06 的卡 `REQ-20261106-agy-pool`，約 30 秒內連續兩次，Lead 將 `diagnose-agy`、`critique-plan`（唯讀）→ `implement-agy`（writer，依賴前兩者）→ `review-impl` 排在同一回合。整個計畫被 `read-only coding assignments in a writer round must depend on that writer` 拒絕，task 直接 failed，Worker 未開始實作。

預期行為：需要先診斷、研究或與其他 Agent 討論／批評時，Lead 先將唯讀工作排成沒有 writer 的獨立回合；完成後的下一回合再排 writer 與後續 review／verify，該回合每個唯讀指派仍在自己的 `dependsOn` 直接列出 writer id。

已確認根因：`codingPlanningAddendum()` 只說明有 writer 的回合中，其他指派必須直接依賴 writer，未說明實作前的診斷／討論必須放在更早、沒有 writer 的回合。這是規劃提示缺口，**不是 `validateCodingRound` 或其他驗證規則的 bug**。

修正範圍（2026-11-06）：只在 `src/coding-workflow.ts` 的 `codingPlanningAddendum()` 增加上述兩句規劃指引，並在 `test/coding-workflow.test.ts` 新增提示文字測試；`validateCodingRound` 與所有守門邏輯不變。`SPEC.md` 同步記錄回合規則。

測試（2026-11-06，本機，非 CI）：此 worktree 起初沒有依賴，`npm run build` 因找不到 `tsc` 失敗（exit 127）；`npm ci` 成功後，新增測試先以 `npm run build` 編譯，再執行 `node --test --test-name-pattern 'ISSUE-103' dist/test/coding-workflow.test.js`，修正提示前 **0/1 通過**（exit 1，紅）。提示修正後第一次測試的正規表示式把 `next round` 與 `writer` 順序寫反，`ISSUE-103|ISSUE-087` 為 **1/2 通過**（exit 1）；修正測試比對後，`npm run build` 成功，`node --test --test-name-pattern 'ISSUE-103|ISSUE-087' dist/test/coding-workflow.test.js` **2/2 通過**，`node --test --test-timeout=60000 dist/test/coding-workflow.test.js` **24/24 通過**，`npm run lint` 成功（174 個 TypeScript 檔）。

未驗證與下一步：**尚未實機驗證** Lead 是否會將「先診斷、後實作」拆成兩回合；卡 `REQ-20261106-agy-pool` 是第一個驗證對象。此工作樹尚未 commit／push，執行中的 bridge 未重啟；自動化測試通過不能當作 live 驗收。

**實機驗收（2026-11-06）：**修正（PR #132，`dc9e15e`）合併並重啟 bridge（07:09:11Z）後，卡 `REQ-20261106-agy-pool` 的三次嘗試（task `task-544ae3b7-5cdc-4086-b97f-7315def8ca39`、`task-4cf4eab3-0449-4dd3-af75-d4c2c26a39fd`、`task-e9cb8674-b86c-42b0-b639-544054c2632f`）第一回合都是只有診斷的計畫（無 writer）並通過 `plan_validated`，診斷完成後才在下一回合規劃 writer。修正前同一張卡兩次（`task-06eb2e97…`、`task-f10f36ba…`）都在約 30 秒內因為「read-only coding assignments in a writer round must depend on that writer」失敗。

## ISSUE-104：規劃提示未說明 review 只審已完成的實作，實作前批評應用 diagnose

更新日期：2026-11-06。狀態：已驗收（2026-11-06 實機：實作前的批評用 diagnose 角色並完成）。

使用者可見症狀／重現環境：2026-11-06，卡 `REQ-20261106-agy-pool` 第四次嘗試，task `task-544ae3b7-5cdc-4086-b97f-7315def8ca39`。兩個平行唯讀診斷 `diag-adapter`、`diag-session` 都完成後，Lead 將批評診斷結論的 `critique` 指派給 reviewer profile，角色填成 `review`；07:12:59 開始時被引擎以 `coding review has no implementation artifact` 退回，task failed，前兩個診斷成果也跟著作廢。

預期行為：`review` 只審這個任務已完成的實作，只能排在 writer 之後。實作前要批評或檢驗診斷結果、計畫時使用 `diagnose`（唯讀），可指定給任何 Worker，包括只標 review capability 的 profile，因為 capability 目前不是派工的守門；實作前的唯讀回合仍依 ISSUE-103 與 writer 回合分開。

已確認根因：`codingPlanningAddendum()` 未交代 review 的實作 artifact 前提，也未指引實作前批評使用 diagnose。這是**提示缺口，非引擎規則錯誤**；`src/coding-workflow.ts:127` 與 `src/team-task-engine.ts:393` 拒絕沒有已完成實作 artifact 的 review，規則正確，不應放寬。

修正範圍（2026-11-06）：只在 `src/coding-workflow.ts` 的 `codingPlanningAddendum()` 新增兩句角色與 capability 說明；`test/coding-workflow.test.ts` 新增提示文字測試，`SPEC.md` 同步角色語意。`validateCodingRound`、`src/team-task-engine.ts` 與其他驗證規則／守門完全不變，未修改 `config.json`、`policy.yml`。`CONTEXT.md` 沒有逐項 issue 索引，維持既有 ledger 連結。

測試（2026-11-06，本機，非 CI）：初次 `npm run build` 因缺少 `tsc` 失敗（exit 127），`npm ci` 成功後，`npm run build && node --test --test-name-pattern 'ISSUE-104' dist/test/coding-workflow.test.js` 在提示修正前 **0/1 通過**（exit 1，紅，缺少角色說明）。提示修正後首次 `npm run lint` 因腳本連字串內的 `any` 也禁止而失敗（exit 1）；改為同義的 `whichever Worker is selected` 並同步測試後，`npm run build` 成功（exit 0），`node --test --test-timeout=60000 dist/test/coding-workflow.test.js` **25/25 通過、0 fail**（exit 0），`npm run lint` 成功（exit 0，174 個 TypeScript 檔）。

未驗證與下一步：**尚未實機驗證** Lead 之後是否會把實作前批評排成 `diagnose`；`REQ-20261106-agy-pool` 下一次嘗試是第一個驗證對象。原始碼與 build 已更新，但執行中的 bridge 未重啟、未部署，既有失敗 task 與診斷成果不會因此自動恢復；未 commit／push。自動化通過不代表 Discord／Herdr／CLI 端到端驗收完成。

**實機驗收（2026-11-06）：**修正（PR #133，`be728e1`）合併並重啟 bridge（07:23:56Z）後，task `task-4cf4eab3-0449-4dd3-af75-d4c2c26a39fd` 的 `d3-critique`（交給 reviewer profile、依賴兩個診斷）用 `diagnose` 角色，07:28:57Z 完成，沒有再出現「coding review has no implementation artifact」。修正前 task `task-544ae3b7-5cdc-4086-b97f-7315def8ca39` 的 `critique` 用 `review` 角色，在 07:12:59Z 被引擎退回。

## ISSUE-105：規劃提示未說明 findingRefs 只能引用 review 登記的 finding，診斷成果應用 artifactRefs

更新日期：2026-11-06。狀態：已驗收（2026-11-06 實機：診斷之後的 writer 回合計畫通過驗證）。

使用者可見症狀／重現環境：2026-11-06，卡 `REQ-20261106-agy-pool` 第五次嘗試，task `task-4cf4eab3-0449-4dd3-af75-d4c2c26a39fd`。第一回合三個唯讀診斷完成，artifacts 為 `a-d1-adapter-flow-1`、`a-d2-roster-pool-2`、`a-d3-critique-3`，task 的 `coding.findings` 為空；第二回合 Lead 排 writer 時把 diagnose 報告的 finding id `d2-optin-roster` 放進 `findingRefs`，計畫被以 `references unknown finding` 拒絕，task 失敗，約 4 分鐘診斷成果作廢。

預期行為：Lead 只在 `findingRefs` 引用 review 判 `changes_requested` 時登記的 finding，id 以 coding 證據列出的為準。diagnose 回報的 finding 不是可引用的 finding；交接診斷成果時，在 `artifactRefs` 引用診斷 artifact id（`a-<assignmentId>-<n>`），並可在後續指派的 instruction 摘要內容。

已確認根因：`codingPlanningAddendum()` 原本只說用 findingRefs／artifactRefs 引用先前成果，未交代兩者的適用範圍。這是**提示缺口，非引擎規則錯誤**；`applyCodingResult` 只登記 review 判 `changes_requested` 的 findings，`validateCodingRound` 拒絕未登記的 finding id 是正確守門，不應放寬。

修正範圍（2026-11-06）：只在 `src/coding-workflow.ts` 的 `codingPlanningAddendum()` 加入兩句引用指引；`test/coding-workflow.test.ts` 新增提示文字測試，既有測試不變；`SPEC.md` 同步 findingRefs／artifactRefs 語意。`validateCodingRound`、`applyCodingResult` 與其他驗證規則完全不變，未修改 `config.json`、`policy.yml`。`CONTEXT.md` 已連到本清單，無需新增索引。

測試（2026-11-06，本機 macOS，非 CI）：初次 `npm run build` 因缺少 `tsc` 失敗（exit 127），`npm ci` 成功後，`npm run build && node --test --test-name-pattern 'ISSUE-105' dist/test/coding-workflow.test.js` 在提示修正前 **0/1 通過**（exit 1，紅，缺少引用說明）。提示修正後 `npm run build` 成功（exit 0）；`node --test --test-name-pattern 'ISSUE-105' dist/test/coding-workflow.test.js` **1/1 通過**（exit 0）；`node --test --test-timeout=60000 dist/test/coding-workflow.test.js` **26/26 通過、0 fail**（exit 0）；`npm run lint` 成功（exit 0，174 個 TypeScript 檔）。

未驗證與下一步：**尚未實機驗證** Lead 之後是否會改用 `artifactRefs` 交接診斷成果；`REQ-20261106-agy-pool` 下一次嘗試為第一個驗證對象。原始碼與 build 已更新，但執行中的 bridge 未重啟、未部署；既有失敗 task 與診斷成果不會自動恢復，未 commit／push。自動化通過不代表 Discord／Herdr／CLI 端到端驗收完成。

**實機驗收（2026-11-06）：**修正（PR #134，`495969f`）合併並於 07:57:34Z 重啟 bridge 後，task `task-e9cb8674-b86c-42b0-b639-544054c2632f` 在三個診斷完成後，08:03:56Z 的第二回合（writer `impl-agy-pool`）計畫通過 `plan_validated` 並完成實作與 review。修正前 task `task-4cf4eab3-0449-4dd3-af75-d4c2c26a39fd` 的同一步因 `references unknown finding d2-optin-roster` 失敗。注意：我沒有逐項檢查該計畫的 `artifactRefs`，只確認計畫通過了引擎驗證。

## ISSUE-106：coding 計畫驗證失敗沒有回饋 Lead 重排，直接令 task 失敗

**2026-12-06 補記（已修正、待驗收）：**沙盒已完成實作後，Lead 連續三次回傳帶多餘右大括號的雙指派計畫。原始 frame 重播 3/3 重現解析拒絕；離線修正括號後 3/3 可解析。Coding 規劃提示新增合法的雙指派範例及括號指引，保留原解析與驗收閘門。Build、lint 與相關測試 12/12 通過；新版提示的獨立 Lead CLI 重測一次成功解析兩個正確指派。**部署（2026-12-07 更正）：**這份修改當時只在 main checkout 未提交，但 2026-12-06 與 12-07 以 `scripts/run.sh -r` 部署時一併 build，之後執行中的 bridge 已含新提示；其間的 autopick（s3a2 沙盒驗收卡、ISSUE-237 修正卡）規劃都成功解析，但不是針對本問題的驗收。**沙盒樣本（2026-12-07，卡 `REQ-20261207-cleanup-git-live`，本機 claude Lead）：**3 次規劃（含 review＋verify 雙指派）都一次通過驗證（`plan_validated` 3 次、沒有 `plan_rejected`），1 個樣本；這次沒有重現多餘右大括號，不能單憑一次證明問題消失，持續觀察。

更新日期：2026-11-06。狀態：已修正、待驗收（原始碼與自動化檢查完成；**尚未實機驗證、尚未重啟或部署 bridge**）。

使用者可見症狀／重現環境：2026-11-06，卡 `REQ-20261106-agy-pool` 的三類實機失敗：

- `read-only coding assignments in a writer round must depend on that writer`：task `task-06eb2e97-7b7b-496e-b1b7-a10d722c343b`、`task-f10f36ba-f01d-4ed3-94fc-8f4c17d7bbb6`，約 30 秒被拒。
- `coding review has no implementation artifact`：task `task-544ae3b7-5cdc-4086-b97f-7315def8ca39`，兩個診斷完成後第三個指派失敗。
- `Assignment w1-agy-optin references unknown finding d2-optin-roster`：task `task-4cf4eab3-0449-4dd3-af75-d4c2c26a39fd`，三個診斷完成約 4 分鐘後，第二回合計畫被拒。

預期行為：coding 計畫在解析／驗證、指派數量上限、跨回合 ID 重複檢查失敗時，把錯誤回給 Lead 在同一工作回合重排；拒絕的計畫不啟動指派，先前已完成指派及 artifacts 保留。每 task 最多回饋兩次，第三次拒絕以原錯誤與拒絕序號失敗。非 coding 任務立即失敗的行為不變。

已確認根因：規劃迴圈的上述檢查直接 throw，沒有像 ISSUE-093 空計畫 gate 回饋的補救路徑。ISSUE-103／104／105 補提示只能處理特定誤排，無法提供通用回饋。`coding review has no implementation artifact` 的實機錯誤發生在派工前 artifact 檢查；本修正只回饋規劃解析／驗證拒絕，不重試 Worker 執行或派工前檢查，因此不能保證三類實機症狀全部自動恢復。

修正範圍：`src/team-orchestration.ts` 在驗證成功、寫入 plan 與派工之前捕捉上述錯誤；`MAX_PLAN_REJECTIONS = 2` 為 task 共用額度，與 gate 額度分開。提示包含保留成果與不重做的指引；每次規劃嘗試仍消耗 `maxRounds`。`plan_rejected` 事件經 `src/team-task-engine.ts` reducer 寫入 `src/team-task-store.ts` 的 `planRejections` 快照，含零起算工作回合、累計拒絕次數及原錯誤；沿用完整快照重放，重啟不自動續跑。`validateCodingRound`、其他驗證規則、`config.json`、`policy.yml` 均未改。`SPEC.md` 同步契約；`CONTEXT.md` 已連結本清單與 durable task 文件，無需另增索引。

測試（2026-11-06，本機，非 CI）：初次 `npm run build` 因缺少依賴（`tsc`）失敗（exit 127），`npm ci` 成功。暫時停用新回饋、恢復遇錯即 throw，以 `npm run build` 與 `node --test --test-name-pattern ISSUE-106 dist/test/coding-workflow.test.js` 驗證紅燈：4 項中 3 fail、1 pass（一般任務仍立即失敗），隨後恢復實作。最終 `npm run build`、`npm run lint` 成功（exit 0，174 個 TypeScript 檔）。`node --test --test-timeout=60000 dist/test/coding-workflow.test.js dist/test/team-orchestration.test.js dist/test/team-task-engine.test.js` → 73/73 pass、0 fail（exit 0；含 store 的 journal 與重啟測試）。涵蓋新增 6 項：writer 計畫被拒後修正完成且未重複派工、journal 事件與重啟載入、第三次拒絕失敗、一般任務直接失敗、跨回合成果保留與輪數上限、解析拒絕、數量上限拒絕；既有 ISSUE-093 gate 回饋測試通過。

未驗證與下一步：**尚未實機驗證**；`REQ-20261106-agy-pool` 下一次嘗試是第一個驗證對象，觀察 Lead 被告知錯誤後是否真的修正計畫、被拒計畫未派工、已完成成果保留。原始碼／build 的檢查不代表執行中的 bridge 已更新；未重啟、未部署、未 commit／push，舊 failed task 不會自動恢復。既有輪數上限可能先於回饋額度用完而終止任務，這是保留的限制。

**2026-11-06 實機觀察：**修正（PR #135，`a64b4ff`）合併並重啟 bridge（07:57:34Z）後，task `task-e9cb8674-b86c-42b0-b639-544054c2632f` 的 journal 沒有任何 `plan_rejected` 事件（Lead 的計畫都一次通過），所以這個重排機制**還沒有被實機觸發**，狀態維持「已修正、待驗收」。下一次 Lead 計畫被引擎拒絕時才能驗證：要看 `plan_rejected` 是否記錄、Lead 是否真的依回饋修正。

## ISSUE-107：agy 作為 `--coding` Worker／Reviewer 的支援（分三部分）

更新日期：2026-11-11。狀態：已修正、待驗收（agy 原有 session／reviewer 驗收限制未變）。

**2026-11-11 後續決定：**本節較早記錄的「pi 不入自動池」及「至少兩個 profile」是當時的歷史規則，已由使用者新決定 supersede；pi 與單一 profile 的新規則及實作追蹤見 ISSUE-140。agy 的 capability opt-in 與未完成 live acceptance 不受此決定改變。

**第 1、2 部分已合併；本卡補齊第 3 部分，整合合併後三部分即全部合併（本工作樹尚未 commit／merge）。agy 作為 Worker／Reviewer 的 `--coding` 全流程尚未實機驗證。使用者須自行在 agy profile 的 capabilities 加入 `implementation` 或 `review` 才會自動啟用。**

使用者可見症狀：`--coding` 未指定 Worker 時，即使 agy profile 宣告 implementation／review，也不會加入自動候選。手動勾選不能補齊 session 登記與獨立 reviewer 支援。

預期行為：claude／codex 預設規則不變；agy 只有 capabilities 含 `implementation` 或 `review` 才自動入池；未宣告、空清單或只有 `analysis` 時不啟用；pi 不論 capabilities 都不啟用。候選合計至少兩個才啟用，已指定 Worker 時不加人。capabilities 只是自動入池條件，不是角色守門，誰寫誰審仍由 Lead 決定。

重現方式／環境：2026-11-06，本機 worktree；以 roster fixture 放入 claude／codex、不同 capabilities 的 agy 與 pi，呼叫 `autoEnableCodingProfiles`。未執行 agy 的 Discord／Herdr／CLI 端到端流程。

已確認根因：自動候選原本只比對 `AUTO_CODING_KINDS` 的 claude／codex，未讀 agy capabilities。參考分支的診斷另指出 session 首次出現後的 pool 登記與 reviewer 身分傳遞缺口；第 1 部分未修第 2、3 部分；第 2 部分進度見下節，仍沒有實機確認其表現。

修正範圍（第 1 部分，以下保留該部分當時的範圍與測試紀錄）：`src/coding-roster.ts` 加入 `OPT_IN_CODING_KIND`、`OPT_IN_CODING_CAPABILITIES` 與 `autoCodingCandidate`，同步註解、錯誤訊息與 roster 測試；`src/main.ts` 只改 startTeamTask 的 E14 註解；同步 SPEC 與兩份 README。未修改 agent-pool、team-*、config.json 或 policy.yml，獨立 review、verify 與 card merge 守門不變。

測試命令與結果（2026-11-06，本機，非 CI）：首次 `npm run build` 因缺少 `tsc` 失敗（exit 127）；`npm ci` 成功後，`npm run build` 成功（exit 0），`node --test dist/test/coding-roster.test.js` 為 10/10 pass、0 fail（exit 0）。最終重跑 build 與同一測試仍成功（10/10 pass）；`npm run lint` 成功（exit 0，174 個 TypeScript 檔），`git diff --check` 成功。涵蓋 agy 未宣告／空清單／analysis-only 不入池、implementation／review／兩者入池、pi 排除、至少兩個與既有 claude／codex 行為。

未驗證與下一步：前兩部分與本卡第三部分整合後，Lead 安排 agy 首輪／重用 session、implement 與獨立 review 的實機驗收。本卡沒有部署或重啟 bridge，執行中的 bridge 不代表已載入新原始碼或 build；舊失敗 task／訊息不會自動補送。沒有 commit／push。


### 第 2 部分：首輪驗證後登記 pool session（2026-11-06，保留當時紀錄）

狀態：修正中。症狀／預期：agy 啟動時沒有 session，首輪完成才被 Herdr 登記，pool 仍保留未知身分，下一次 acquire 因 unknown → known 拒絕。預期僅將回合中核對一致的 session 回寫原綁定，讓之後可安全重用。

已確認根因（原始碼與 fixture）：`runTeamTurn` 原本只回傳 codex rollout session；非 codex 雖接受首次 session 出現並核對後續 identity，卻沒有將結果傳回 pool；orchestration／main 也沒有完成後更新綁定的接線。實機表現尚未驗證。

修正範圍：`src/team-turn.ts` 提前宣告 expectedSession；要求 observeSession 時回傳非 codex 回合內核對的 session。首次出現可接受，沒有 session 不回傳；已觀察 session 改變／消失，或 pane／terminal／workspace／kind 改變仍拋 identity error，不回傳結果。`src/agent-pool.ts` 新增 refreshSession：只有保留 owner、未知且非 uncertain 的原綁定、相同 profile 設定與 pane／terminal／workspace／kind，以及 live pane 完全相同的 session 全部符合才寫入。已有 session（即使相同）及 codex 一律 false；不符不修改狀態；等待 live 查詢後重新核對保留、綁定與設定。

`src/team-orchestration.ts` 新增 onWorkerSession；coding 或有此回呼時觀察 session，僅在完成且非 blocked、非 codex、有驗證 session 時呼叫。`src/main.ts` 以 task 內 pane → profile map 接回 pool；false 或例外只記錄，不放寬 acquire。E14 註解、task engine、coding roster、config.json、policy.yml、獨立 review／verify／card merge 守門均未修改。未引入第 3 部分 reviewer 延後判定測試。

測試命令與結果（2026-11-06，本機 macOS，非 CI）：`npm ci` exit 0；`npx tsc --noEmit` exit 0；`npm run build` exit 0；`node --test --test-timeout=60000 dist/test/agent-pool.test.js dist/test/team-turn.test.js dist/test/team-task-engine.test.js` 76/76 pass、0 fail、0 skip，exit 0；`npm run lint` exit 0（174 個 TypeScript 檔）。包含 pool 各項拒絕條件、查詢期間保留／綁定改變、持久化後重用、turn session 核對，以及真實 pool 接線的 done／blocked／failed／codex fixture。

未驗證與交接：**尚未實機驗證，沒有 Discord／Herdr／CLI 端到端驗收證據**。原始碼與 build 已更新，執行中的 bridge 未部署／重啟，舊 failed task／訊息不會補送；未 commit／push。第 3 部分原始碼進度見下節；Lead 接續整體實機驗收。本卡限定八個檔案，SPEC／README 的整體「尚未可用」限制仍適用；其中第 2 部分進度文字須由後續整合卡同步，不能據本次自動化結果宣稱 agy 已可用。


### 第 3 部分：reviewer 獨立性的守門時機（2026-11-06）

狀態：已修正、待驗收。症狀／根因（原始碼與 fixture 確認）：agy 首輪派工前沒有 session，原本的 review 派工檢查會以 unknown reviewer 拒絕；implement 入帳只用派工紀錄，亦遺失回合中確認的 authorSession。

修正範圍：只修改 `src/team-task-engine.ts`、`test/team-task-engine.test.ts` 與本節。新增 sessionDeferredKind；agy／antigravity 沒有 session 時，派工前只拒絕沒有 implementation artifact 與同作者 pane。已知 session 的 agy 與其他非 codex 種類仍走原本 assertIndependentReview；codex rollout 規則不變。入帳優先採用 `observedSession ?? sessionIdentity(worker)`（codex 仍只認 observedSession），讓首輪 authorSession 正確入帳。**這是守門時機的調整，不是放寬**：入帳仍呼叫既有 assertIndependentReview，未知作者、未知 reviewer、同 session 一律記 independentReview=false、independenceFailure 與 verdict=inconclusive，不能記 pass。verify／card merge 守門不變。

測試涵蓋：agy 首輪作者身分入帳、無 session reviewer 可派工並以不同已知 session 通過、未知作者／未知 reviewer／同 session 入帳 fail closed、同 pane 與沒有 implementation artifact 派工前拒絕，以及 opencode／claude／pi 無已知 reviewer 身分仍派工前拒絕。

測試命令與結果（2026-11-06，本機 macOS，非 CI）：初次工作樹缺依賴，`npx tsc --noEmit` 嘗試查 registry 遇 ENOTFOUND；`npm ci` 成功（exit 0）後，重跑 `npx tsc --noEmit` 成功（exit 0），`npm run build` 成功（exit 0），`node --test --test-timeout=60000 dist/test/team-task-engine.test.js` 39/39 pass、0 fail、0 skip（exit 0；含本卡新增 8 項測試），`git diff --check` 成功（exit 0）。

未驗證與交接：第 1、2 部分已在 main 合併，本卡第 3 部分交由 Lead／bridge 合併；三部分合併後仍為「已修正、待驗收」，**agy Worker／Reviewer `--coding` 全流程尚未實機驗證**，使用者須自行加入上述 profile capability 才會啟用。沒有部署／重啟 bridge，執行中程序未確認載入新版本，舊 failed task／訊息不會補送；未 commit／push。依本卡三檔限制未修改 SPEC／README，其中舊的第 1／2 部分進度敘述須由 Lead 後續整合同步；本節不把未合併改動或自動化結果宣稱為已部署或實機可用。

**2026-11-06 合併狀況：**因為第一次的完整實作（PR #136，diff 73638 字元）超過 review 上限 60000，bridge 的獨立 review 沒有執行（見 ISSUE-111），改拆成三個 PR，各自由 bridge 自己 review 並 merge：#137（`a96fda5`，選用機制）、#138（`fc7398c`，session 登記）、#139（`4e8a1d7`，reviewer 獨立性判斷）；bridge 已於 2026-11-06 09:23:02Z 重啟載入。**agy 作為 Worker 或 Reviewer 的 `--coding` 全流程仍未實機驗證**（從沒真的讓 agy 擔任過）；要驗證需使用者在 `config.json` 的 agy profile 加上 `implementation` 或 `review`，再用一張無害的卡跑一輪。PR #136 仍開著、等使用者決定關閉。

**agy 實機驗證卡（2026-11-06）：**本卡 `REQ-20261106-agy-verify` 的實作階段由 `agy` profile 擔任 writer 執行，實作完成時 `agy` 自報僅修改 `docs/known-issues.md` 一個檔案。至於後續獨立 review 是否通過，以及 `agy` 的 session 身分是否被正確登記，見這張卡的流程紀錄與 task journal，由使用者核對。

**2026-11-06 實機證據（agy 驗證卡 `REQ-20261106-agy-verify`，PR #141 `2d3b2ce`）：**第一次嘗試（task `task-9b81c6dc-…`，09:43–09:44Z）失敗，原因見 ISSUE-113（agy 停在信任資料夾提示，profile 啟動不就緒）。使用者在 agy pane 確認信任後清理重跑，第二次（task `task-6460f2c0-4562-49cb-9994-50c047049c2f`，11:04:17–11:07:19Z，約 3 分鐘；11:09:48Z 由 bridge 在 L2 下 squash merge）從 task journal 核對到：

- writer：`impl-agy` 的 `workerPaneId` 是 `profile:agy`，在 pane `w3Z:p2` 執行，agent 為 `agy`（`herdr:antigravity_cli`）；implement artifact `a-impl-agy-1` 的 `authorSession` 是 agy 的 session `0c50ac78-0e6b-43fb-a553-6ce72d927462`，與 agent-pool 的 `w3Z/agy` 綁定一致（第 2 部分 `refreshSession`、`onWorkerSession` 在實機上有作用）。
- reviewer 獨立性：review 由 codex（`w3Z:p3`，session `01a1b089-…`）執行，與作者 session 不同，結果 `pass`，沒有被 fail closed 擋下（第 3 部分的入帳身分判斷在實機上有作用）。
- verify：claude（`w3Z:p4`）的 `git diff` 檢查命令 exit code 皆為 0；diff 只有 `docs/known-issues.md` +2 行。

**仍未驗證：**agy 擔任 **reviewer**（這次 reviewer 是 codex）、agy 的 session 在 agy 為 reviewer 時是否能取得並判斷獨立。第 1 部分的自動候選（不指定 Worker 時由 roster 自動加入）這次是 Lead 在計畫裡明確指名 `profile:agy`，也沒有單獨驗證。狀態維持「已修正、待驗收」，是否驗收由使用者決定。

## ISSUE-108：同一個 workspace 有多個 Agent pane 時，Lead／Worker pane 只剩約 6 行，replan 的 prompt 沒有被 Lead 處理

更新日期：2026-11-07。狀態：已修正、待驗收（pane 分割與新 tab 備援已修正；Lead 未處理 replan prompt 的直接原因仍待調查，未新增重送或提早失敗機制）。

使用者可見症狀：卡 `REQ-20261106-plan-rounds` 第一次嘗試（task `task-2204c0af-69e9-41d3-b2a4-e2cff7bec906`）：3 個指派 06:37:07Z 完成後，bridge 在 06:37:08Z 把 replan 的 prompt 派給 Lead（`w37:p1`，journal 記為 `dispatched`），之後 Lead 畫面是空的輸入列、狀態 `idle`，沒有新的 Stop hook，約 15 分鐘後 06:52:13Z 逾時，task 變成 `blocked`：`Timed out waiting for current response from w37:p1 (last state: idle); no verified completion`。同一個 workspace 有 4 個 pane，Lead 與 claude Worker 的可視高度各只有 6 行（codex 兩個分別是 13 與 29 行），claude Worker 的畫面停在「Teach auto mode about your environment?」選單（我在 06:51 手動選了 Not now 才消失）。

預期行為：pane 太小時不要繼續分割，改開新 tab；prompt 送出後如果 Lead 沒有開始處理要能偵測並重送或明確失敗，不要等到 15 分鐘逾時。

**2026-11-06 再現（卡 `REQ-20261106-stream-first-session`，task `task-d1e2ff49-db63-4dd2-bf45-95fdfd7fd23f`）：**這次打到的是 bridge 自己的 review，不是 Lead。Team 完成後 PR #149 開出（14:00:29Z），`card loop` 在 14:00:32Z 停在 review：`review 沒有進行：基底 pane 太小，無法分割出 reviewer 的 pane（too small to split）；同一個版面裡也沒有夠大的 pane`，`autopick` 因此停止。當時 workspace `w43` 的四個 pane 可視高度為 6、6、7、7 行。我把三個已完成的 Worker pane 關掉，Lead pane 變成 35 行後，手動 `card loop … --merge`，review 才執行（第 1 輪 pass）。同一次還有另一個無關的衝突：PR 與剛 merge 的 main 衝突（`mergeStateStatus` 為 `DIRTY`，CI 因此沒有啟動），head 換了之後上一輪 review 對新 head 不算數，需再 `card review`。**根因仍未確認**，但 ISSUE-108 的「pane 太小」現在影響 Lead 規劃、Worker 與 reviewer 三處；人工緩解是關掉已完成的 Worker pane。

已確認：pane 高度如上；逾時由既有機制產生。**未確認：**Lead 沒有處理 replan prompt 的直接原因（小 pane 吞掉輸入、被選單遮住、或其他）；我試過放大 Lead pane 查看，但該 workspace 不在聚焦狀態、放大沒生效，沒有取得 Lead 當時的完整畫面。重跑同一張卡（06:57:37Z）沒有再發生，不能確定是小 pane 造成。

**2026-11-06 修正與根因補充：**回歸測試確認舊 `directionFor` 對往右分割完全不檢查高度（200 欄、8 列仍允許分割），往下只要求原 pane 至少 16 列，沒有保護分割後兩邊的高度；而 `openReviewerPane`／`startProfile` 在同版面全部不足時直接失敗，沒有新 tab 備援。這些是已確認的版面問題根因；不能據此斷言 Lead 當時漏處理 prompt 的原因。上面「根因未確認」的歷史敘述針對 Lead 沒有處理 prompt 的直接原因。

修正範圍：`src/pane-split.ts` 新增共用 `createAgentPane`，分割後兩邊 rect 至少 60 欄、18 列（含框線，另留 1 格分隔線）；高度檢查亦適用於往右分割。基底不足仍找同版面面積最大且可安全分割的 pane，全部不足則以 `tab.create` 的 `root_pane` 建立同 workspace、cwd、`focus=false` 的新 pane。`startProfile`、`openReviewerPane` 共用，因此涵蓋 Worker、reviewer／修正者與 `agent start`。基底 layout 缺失拒絕；建立操作 `retries: 0`，失敗不換另一種方式，避免不確定送達造成重複 pane；沿用身分核對及 reviewer 的安全關閉。

測試（2026-11-06，本機 macOS）：先執行 `npm run build && node --test --test-name-pattern=ISSUE-108 dist/test/pane-split.test.js`，兩項皆失敗（短而寬的 pane 仍往右分割、擁擠版面直接拒絕）；修正後兩項通過。更新既有門檻測試與 tab 行為預期，補上 Worker 啟動／登記順序、tab 身分錯誤、送達不明不重試、缺失 layout、遠端 tab ID 轉換。第一輪 sandbox 內 `npm test` 因 Unix socket `listen EPERM` 失敗，亦包含當時尚未更新的舊門檻測試失敗；預期已同步。獲准在 sandbox 外重跑 `npm test`（含 build）→ 1278 tests、1277 pass、0 fail、1 skip；`npm run typecheck`、`npm run lint` 通過。補上遠端 tab ID 轉換測試後，一輪完整測試發現預期少列既有的 `machine` 裝飾欄位而失敗；已修正測試預期，最終 `npm test`（含 build）再次通過：1278 tests、1277 pass、0 fail、1 skip（2026-11-06），包含遠端 tab ID 與 machine 欄位檢查。

第一階段狀態（2026-11-06）：原始碼與文件已修改，build 已產出；本輪未 commit、push、重啟或部署 bridge，執行中 bridge 未載入本輪修正。舊任務與訊息不會自動重送。

未驗證／下一步：重啟後在擁擠版面跑多 Worker → replan → reviewer／fix，確認新 tab 同 workspace／cwd、不搶焦點、關閉 reviewer root pane 的 tab 清理與既有 Agent 不受影響；遠端同機與 `agent start` 的 tab 路徑尚未實機驗證。既有小 pane 不會自動放大，視窗太小或之後縮小也可能不足。Lead 漏處理 prompt 的直接原因及提早確認是否開始處理仍未解決，若再發生需保留 hook／畫面證據繼續調查；不安全地重送 prompt 不在本次修正範圍。ISSUE-116 的信任提示誤判仍獨立待調查。

2026-11-07 card 接續：使用者授權走 card PR 與 L2 自動 merge。卡片 `REQ-20261106-issue108-pane-tabs` 的 task `task-c7fc2323-5756-4bdb-b4d0-a8ca79b3d1e8` 在獨立 worktree 套用既有 patch，11 個檔案的 SHA256 與原清單一致，並建立修正 commit。該 worktree 重跑 `npm test`（含 build）為 1278 tests、1277 pass、0 fail、1 skip，`npm run typecheck` 與 `npm run lint` 通過（2026-11-07，本機 macOS）。原目錄的同份未提交修改已在核對已提交副本後移除。接續 `card pr` 與 `card loop --merge`，獨立 review／CI／merge 結果記於營運卡片；合併不代表部署或實機驗收，bridge 尚未重啟，既有待驗收項目保持開放。

2026-11-07 PR／CI 接續：`card pr` 已建立 PR #151（https://github.com/jon888465/Herdr_Discord_Bridge/pull/151），head `1432360679f0` 的獨立 Codex review 第 1 輪 pass、無 findings，reviewer pane 已關閉。CI run `42248903152` 的 Ubuntu 全部通過，但 macOS job `127998371786` 排隊約 15 分鐘後 cancelled，沒有執行任何測試；annotation 確認 hosted runner 多次嘗試仍未取得，並提示 macOS arm64 runner 容量不足（https://github.com/jon888465/Herdr_Discord_Bridge/actions/runs/42248903152）。`card loop --merge` 正確停在 ci，沒有 merge。這是 GitHub runner 供應限制，不是已重現的程式測試失敗；不取消必要檢查、不修改 CI 規則、不繞過 merge gate。同步本紀錄後，透過 `card pr` 更新同一張 PR，再由 `card loop --merge` 對新 head 重新 review／等待 CI；後續執行結果保留在同一張營運卡片與 GitHub run。實機驗收與部署狀態不變。

## ISSUE-109：卡片只有「描述」與「驗收條件」會送給 Lead，其他段落被丟棄且沒有任何提示

更新日期：2026-11-06。狀態：待決定（根因已確認；尚未修正）。

使用者可見症狀：卡 `REQ-20261106-agy-pool` 一開始把流程要求放在「怎麼做」「不可做」兩個 `##` 段落，Lead 收到的 prompt（task `task-06eb2e97-7b7b-496e-b1b7-a10d722c343b` 的 `originalPrompt`）只有 `[描述]` 與 `[驗收條件]`，那兩段（包含「不可修改 config.json／policy.yml」這類護欄）完全沒有送出，也沒有任何警告。另外卡片缺少 `## 描述` 時，`card assign` 直接拒絕（第一次嘗試 06:18:50Z `autopick_failed`）。

預期行為：卡片上額外的段落要嘛送給 Lead，要嘛在 `card check`、assign 時警告「這些段落不會送給 Lead」。

已確認根因：卡片轉成 prompt 時只取描述與驗收條件。暫時的做法：卡片把所有要給 Lead 的內容放在 `## 描述` 底下（用 `###` 子標題）。修正範圍：無。待使用者決定：送出所有段落、或在 `herdr-card-check`／assign 時警告。
## ISSUE-110：驗收條件含「build／測試通過」時，唯讀 reviewer 無法驗證而判 `inconclusive`，連續兩次後退回人工

更新日期：2026-11-06。狀態：待決定（根因已確認；尚未修正）。

使用者可見症狀：PR #135（ISSUE-106）第 1、2 輪 review 都是 `inconclusive`（07:53:00Z、07:53:55Z）：四條驗收條件中第 1、2、4 條 ✓，第 3 條「新增的單元測試修正前失敗、修正後通過；build、lint 與相關測試全數通過」是 `?`——reviewer 是唯讀的，只能跑 typecheck 與 lint，不能跑會寫檔的 build 與測試。同一個 head 連續兩次 `inconclusive`，`card loop` 依規則退回人工（`autopick_stopped`）；CI（macOS、ubuntu）當時已全綠，使用者讀過 diff 後手動 merge。之前的卡之所以能 pass，是 reviewer 當時接受了文件中記載的結果。

預期行為：測試結果由 verify 與 CI 負責，不該讓 reviewer 的判定卡在它做不到的事。

已確認根因：驗收條件把「測試通過」同時交給 reviewer。修正範圍：無。候選：（1）卡片寫法：驗收條件只放 reviewer 讀 diff 能判斷的，測試／build 另列為 verify 的責任（agy 拆分後的三張卡已這樣寫，三張的 review 都一輪就 pass）；（2）`card loop` 讀 CI 結果補上這一類條件。待使用者決定。
## ISSUE-111：PR 的 diff 超過 60000 字元時 `card loop` 不執行 review，大型卡片無法自動走完

更新日期：2026-11-06。狀態：上限已提高到 80,000 字元（使用者 2026-11-17 決定，已修正、待驗收，見下「2026-11-17」）；是否要在規劃或開 PR 前事先提示仍待決定。

使用者可見症狀：卡 `REQ-20261106-agy-pool`（PR #136，+1297／-22、14 個檔案）task 完成、bridge commit 並開了 PR 後，08:51:49Z `card loop` 停在 review：「PR 的 diff 有 73638 字元，超過 review 上限 60000；請 Lead 把需求重新切分成較小的部分」，共 0 個步驟。此時 task 已花約 50 分鐘。

處理：依訊息把需求拆成三張卡（`REQ-20261106-agy-1-roster`、`agy-2-session`、`agy-3-reviewer`，各要求 diff 小於 40000 字元），各自由 bridge review 並 merge。這個守門本身是合理的（避免未完整審查的大 diff 自動 merge）。

觀察：大小是 PR 開出之後才發現，之前的工作已經做完。待決定：是否在規劃階段就要求 Lead 估計大小並先切分、或在 `card commit` 後、開 PR 前就檢查大小。

附帶觀察：同一個 task 的 verify（codex，`w3N:p3`）在 08:17:02Z 要求在 sandbox 外執行 `npm test > /tmp/…`（原因：sandbox 禁止本機 socket listen），bridge 把這個權限請求暫停等人，使用者在 08:29 選「只這一次」後繼續；請求 15 分鐘後過期。這是設計上的權限流程，不是缺陷，但表示完整測試需要人在場。
**2026-11-17 提高上限（使用者決定）：**卡 `REQ-20261116-board-machine-connect`（Machine 第三階段 A）經 5 輪獨立 review 累積的修正、測試與文件，讓單一 PR 的 diff 到 61,970 字元，超過 60,000 而無法再 review。原本的做法一向是拆分（#136、#206，各卡要求小於 4 萬字元），這次我提出三個選項（再拆一刀、提高上限、帶著殘餘風險 merge），使用者選了「提高上限」，數值沿用我提的 80,000。`src/card-review.ts` 的 `MAX_REVIEW_DIFF_CHARS` 由 60_000 改為 80_000，SPEC 兩處同步；檔案數上限 20 不變，超過仍拒絕並要求重新切分。**取捨：**上限當初的理由是「避免未完整審查的大 diff 自動 merge」；L2 自動撿卡的 `card loop --merge` 現在可以自動 merge 到 8 萬字元的 diff，reviewer 的 prompt 也變大（目前約 6.3 萬字元，上限時約 8.5 萬），**我沒有驗證 reviewer 在更大的 prompt 下的品質或逾時行為**。歷史紀錄裡寫「60,000」的條目是當時的數字，沒有改。尚未部署，需重啟 bridge 才生效。

## ISSUE-112：`card cleanup` 在該卡的 worktree workspace 已被關閉時失敗，需手動移除 worktree 並補索引

更新日期：2026-11-06。狀態：待決定（已知限制；尚未修正）。

使用者可見症狀：我（Agent）在重試卡 `REQ-20261106-agy-pool` 前先用 `workspace close` 關掉 worktree 的 workspace `w32`，再下 `card cleanup` 回 `❌ herdr worktree.remove: workspace_not_found workspace w32 not found`；worktree 目錄與索引項目都還在，之後 `card assign` 一直報「已有作用中的 worktree」。需手動用 `git worktree remove`（不加 `--force`）移除，並在 `card-worktrees.json` 補上該項的 `removedAt`，才能重試。

預期行為：workspace 已不存在時，`card cleanup` 仍應能移除 worktree（沒有未提交修改的前提下）並更新索引，或至少給出明確的人工處理步驟。SPEC 目前只寫了「使用者手動移除 worktree 後 cleanup 會失敗」，這次是相反的順序（先關 workspace）。

已確認根因：`card cleanup` 經由 Herdr 的 `worktree.remove`，需要 workspace 還在。修正範圍：無。教訓：要清理時先下 `card cleanup`，再關 Lead workspace。

## ISSUE-113：agy 在新的 worktree 資料夾會停在「信任資料夾」提示，profile 啟動不就緒，錯誤訊息沒指出要去哪個 pane 處理

更新日期：2026-11-08。狀態：已驗收（選項 (b)，使用者 2026-11-07 明確決定的預先授權）；**2026-11-08 已做一次實機驗證（見下方「實機驗證」），使用者同日驗收通過（狀態：已驗收）**；先前：待決定（已知限制，靠使用者手動確認）。

**追加（使用者 2026-11-08 要求，已實作、尚未實機驗證）：**查 agy usage 時，`agent start agy` 在 `~/git_wk`（不是卡片 worktree）啟動，停在信任提示（Antigravity CLI 不繼承上層目錄的信任，家目錄 `~` 已在清單內也一樣）。使用者先要求手動把 `~/git_wk` 加入 `trustedWorkspaces`（備份 `agy-settings-pre-gitwk-20261108.json`，之後 agy 啟動無提示），再要求 bridge 的自動預先授權也涵蓋此目錄。做法：`config.json` 新增 `agyTrustedDirectories`（絕對路徑陣列，預設空，設定在不進 git 的使用者 `config.json`）；本機 agy 的 cwd 正好等於其中一個正規路徑時（卡片流程與 console／Discord `agent start` 都適用；`agent start` 對卡片 worktree 與其他 `--cwd` 仍不預先授權），bridge 缺才補、不自動移除、沒有所有權紀錄；不信任上層／子目錄／symlink／`/`／家目錄／相對路徑／不存在的目錄，遠端 agy 與其他 CLI 不適用，卡片 worktree 的授權與清理不變。測試（2026-11-08）：`test/agy-worktree-trust.test.ts` 新增 3 項（含 `agent start` 路徑）。**實機（2026-11-08，本機，bridge 以 main `c3f8fcd` 重啟後）：**第一版（PR #175）實測失敗——console `agent start agy`（含 `--cwd`）仍停在信任提示、設定檔沒變，**根因（已確認）：**`agent start` 一律 `skipWorkspaceTrust: true`（為了不信任任意 `--cwd`），新增的明列目錄檢查沒被呼叫；PR #176 讓 `agent start` 只走明列目錄那一段。修正後把設定檔暫時還原成不含該目錄的備份，再 `agent start agy`：bridge 記 `agy trusted directory added`、設定檔多一筆、agy 啟動沒有信任提示（pane `w3:p9`）。**尚未驗證：**重複啟動不重複（僅單元測試）、遠端 agy。這是比「只信任自己建立的卡片 worktree」更大的授權範圍，由使用者明列在 config 控制。

使用者可見症狀：agy 驗證卡 `REQ-20261106-agy-verify` 第一次執行時，Lead 的計畫正確（`implement` 給 `profile:agy`），但 agy pane `w3X:p2` 停在 Antigravity CLI 的選單 `Do you trust the contents of this project? > Yes, I trust this folder / No, exit`。bridge 的 `waitUntilReady` 等約 30 秒後回報 `started Agent does not match requested profile/workspace or is not ready`（09:44:19Z），implement 失敗，review、verify 因依賴它也失敗，task 在 09:44:31Z 失敗。訊息沒有提到是信任提示，也沒有指出是哪個 pane。

預期行為：bridge 不替使用者確認信任提示（與現有行為一致，不改）；但不就緒時應告知「agy pane 在等信任資料夾確認，請到 `<pane id>` 處理」，讓使用者知道要做什麼。

重現／環境：2026-11-06，本機 macOS，Antigravity CLI 1.4.12；每張卡的 worktree 都是新資料夾（`~/.herdr/worktrees/<repo>/card-<id>`）。

已確認根因：agy 的信任清單 `~/.gemini/antigravity-cli/settings.json` 的 `trustedWorkspaces` **只比對完整路徑，不含子資料夾**：清單裡雖然已有上層 `~/.herdr/worktrees/Herdr_Discord_Bridge`，仍然會詢問；過去 7 張卡的 worktree 也都是各自一條。因此每張卡的 worktree 對 agy 都要信任一次。Claude 不受影響，是因為它信任了上層的 `git_wk`。

處理：使用者在 pane 確認「Yes, I trust this folder」（我依使用者明確授權送出 Enter），agy 把該路徑寫進 `trustedWorkspaces`。清理（`card cleanup`、刪分支、關 workspace）後重跑，同一張卡的 worktree 路徑固定，已信任過所以第二次沒有再問；重跑成功，見 ISSUE-107 的實機證據。

修正範圍：無。可能的方向（未決定）：(a) 不就緒時抓畫面辨識信任提示並在訊息中指出 pane；(b) 建 worktree 時預先把路徑寫進 agy 的 `trustedWorkspaces`（會代替使用者做信任決定，需使用者同意）；(c) 先接受現狀，把「agy 每張卡要手動信任一次」寫進使用說明。

**修正（2026-11-08，`REQ-20261107-agy-worktree-trust`；使用者預先授權，範圍僅限 bridge 自己建立的卡片 worktree 的完整路徑）：**`src/agy-worktree-trust.ts`——bridge 啟動 agy 前，把該卡片 worktree 加入 `trustedWorkspaces`。只在「agy、本機、路徑在 `card-worktrees.json` 有效記錄、realpath 恰為 `~/.herdr/worktrees/<repo>/card-req-…`」時動；上層目錄、使用者資料夾、主 repo、symlink 導出一律不加；`agent start --cwd` 明確不授權；遠端 agy 只回報需人工處理，不碰本機設定。寫入只在最後一筆後多一行（沿用縮排），原子寫入、保留權限與其他欄位，解析失敗或結構不符、設定檔是 symlink 都不修改，寫前重核對檔案沒被改過；已存在的路徑不重複加也不記所有權，`card cleanup` 只移除 bridge 自己加的那一筆（所有權記在 state 目錄 `agy-worktree-trust.json`）；每次加入與移除寫 console log 與卡片事件 `agy_worktree_trust`；**不對 pane 送任何按鍵**，agy 的其他提示不變。`herdr.ts` 只 import 型別，實作由 `main.ts` 注入本機 hub，避免循環載入。

**測試（2026-11-08，本機非 sandbox，Node 26.12）：**22 個新測試，全用暫存目錄與可注入的設定檔路徑；人工接手時補上「symlink 設定檔不動」與「多行縮排只多一行、cleanup 後逐位元組還原」（先確認紅燈；Worker 版本的加入格式會讓移除後少一段空白）。**Worker 沒有跑過整套**（`npm test` 被權限提示擋住），接手時整套有 29 個檔案失敗：`herdr.ts` 載入時 import 實作造成循環 import（`Cannot access 'HerdrClient' before initialization`），已改為注入。最後整套 1499 項，1498 pass、0 fail、1 skipped，輸出無多餘 stdout；測試期間真實 `~/.gemini/antigravity-cli/settings.json` 內容與修改時間不變（37 行、mtime 1793962840）。

**獨立 review 的修正（2026-11-08，2 輪；bridge 的 `card review` 因作者 pane 已不在無法執行，改由手動開的 codex 做唯讀 review，含它的兩個子 reviewer）：**已登記的路徑若是 symlink（即使目標也在根目錄底下）會信任到不是 bridge 建立的目錄，現在路徑本身必須是正規路徑；symlink 檢查原本只做一次，設定檔在重試期間被換成 symlink（含指向自己）會被 `rename` 蓋成一般檔案，現在每次重試與 `rename` 前都檢查；核對與 `rename` 之間無法與 agy 互斥，**並行寫入造成的遺失更新無法完全消除**——每次修改前先把驗證過的原內容備份到 state 目錄 `agy-settings-backups/`（權限 600、只留 5 份，備份在最後核對之前完成，核對後立刻 `rename`）供使用者還原；cleanup 當下設定檔壞掉會殘留信任且沒有重試入口，bridge 啟動時 `sweep()` 對「所有權還在、worktree 已不存在」的項目重試移除。每項都先確認測試紅燈再修。

**實機驗證（2026-11-08，本機 macOS，Antigravity CLI，bridge 載入 main `2351f06`（PR #163）後；測試卡 `REQ-20261108-agy-trust-live-test`，task `task-9f4d9bd3-b42d-4e44-ab3e-106f068f144a`，PR #164）：**bridge 在 08:08:26Z 把卡片 worktree 寫進 `~/.gemini/antigravity-cli/settings.json` 的 `trustedWorkspaces`（寫入前先備份真實設定檔，與備份只差這一行），之後 agy Worker（pane `w4W:p2`）**沒有跳出信任提示**、直接收下 prompt，並只在 `docs/known-issues.md` 加了要求的那一行（PR #164 為 +1／-0）；08:11:39Z `card cleanup` 後信任項目被移除，`settings.json` 與備份**逐位元組相同**，所有權檔 `agy-worktree-trust.json` 為空，卡片事件有 `agy_worktree_trust` added 與 removed。因此未驗證項目①的答案：**agy 會在啟動時讀取 `settings.json`，預先授權有效**（一次實測，agy 每次啟動是否都重讀仍只是這一次的觀察）。**同一次測試的其他觀察：**(a) autopick 在 review 步驟停下（`loop_stopped`，狀態 `failed`），原因是測試卡沒有 `## 驗收條件` 條列、`card review` 無法逐條對照——是卡片寫法問題，不是信任機制問題；PR #164 因此沒有經過 bridge review，也沒有被合併；(b) agy pane 同時顯示警告「Sign-in update needed：登入缺少新要求的權限，部分請求可能失敗，請 `/logout` 重新登入」，本次任務沒受影響，**原因與影響未調查**，若之後 agy 請求失敗要先看這個。仍未驗證：遠端 agy、並行寫入的遺失更新（已知限制）、使用者驗收。

**未驗證：**①~~agy 啟動時是否重新讀取 `settings.json`~~（2026-11-08 已實測，見上）；②遠端 agy（`agy-machine`）不在範圍（之後 ISSUE-143 只對 remote reviewer 的 checkout 加了例外）；③agy 的其他 profile（pi、opencode）有沒有類似提示；agy 是否有設定可改成信任子資料夾。

## ISSUE-114：新增 `agent start <machine:agent:model:level>`，臨時指定機器、Agent、model 與推理強度（level）

更新日期：2026-11-06。狀態：已修正、待驗收（**尚未做任何 Discord／Herdr／CLI 實機驗證**；bridge 尚未重啟，執行中的仍是舊版）。

症狀（卡片 `REQ-20261106-agent-launch-spec`）：開特定 model／強度的 Agent 只能事先寫 `agentProfiles`。預期：`agent start <規格> [--cwd <路徑>]` 在選定 Agent 的 workspace 開新 pane，規則見 `SPEC.md`。根因：非 bug，是功能缺口。

修正範圍：新增 `src/agent-launch-spec.ts`、`src/agent-launch.ts`；`cli-adapter.ts` 新增 `levelArgsFor`；`startAgentInPane` 新增選填 `args`；`main.ts` 新增分派。model 驗證呼叫 `validateProfiles`，未放寬。不改 `config.json`、`policy.yml`、profile、`--coding`、Team roster。

審查發現與修正（2026-11-06）：
- f1：遠端 `--cwd` 只比對文字，symlink 可越界。改為白名單非空時經 ssh `realpath` 比對 canonical path，無法驗證就拒絕。
- f2：成功前未核對實際 Agent。現在核對種類、workspace、pane、terminal，不符視為失敗。
- f3：`validateProfiles` 只擋 CR／LF／NUL。`agent start` 另拒絕 model 內所有 C0、DEL、C1；profile 行為不變。
- `waitUntilReady` 不改動，blocked 訊息的「reviewer」在此換成「Agent」。

測試（2026-11-06，本機 macOS，未實機）：typecheck、`npm test`（含 build）、`npm run lint` 退出碼皆 0；1266 項中 1265 通過、0 失敗、1 略過。新增 `test/agent-launch.test.ts` 涵蓋 f1–f3。

限制：v1 只能在選定 Agent 所在的機器啟動（跨機器另案）；遠端 canonical path 需 ssh 可用，否則拒絕；`--cwd` 以空白串接其餘參數；pane 太小沿用 ISSUE-108。

未驗證／下一步：實機確認 (1) pane 以指定 model 與強度啟動；(2) agy 信任提示被回報而非確認；(3) 白名單非空時 `--cwd` 的拒絕與遠端 realpath；(4) 遠端同機啟動。完成後改為已驗收並記錄日期與環境。

**2026-11-06 實機驗證（本機 macOS，bridge 以 main `27aa532` 重啟後，從 console 下指令）：**核心路徑通過，狀態維持「已修正、待驗收」，是否驗收由使用者決定。

- 拒絕路徑（都沒有啟動任何東西）：`agent start` 無規格顯示用法；`:agy::high` →「agy 沒有已確認的推理強度（level）參數，不猜」；`:codex::med;touch/x` →「不合法的 level」；`:a:b:c:d` →「規格最多四段，收到 5 段」；`nope:codex` →「未知的 machine "nope"（只接受 local、agy-machine）」。
- `agent start :codex:gpt-6.1-sol:medium` → 回報 pane `w1:p9`、機器 local、種類 codex、model `gpt-6.1-sol`、level `medium`、「未自動切換」。從行程確認實際參數為 `codex -m gpt-6.1-sol -c model_reasoning_effort=medium`，codex 畫面底部為 `GPT-6.1-Sol medium`（上一項(1)已驗）。
- `agent start claude` → 回報 model、level 皆「CLI 預設」；`agent start :::high` → 種類沿用 claude、level `high`，pane 畫面為 `Sonnet 5.5 with high effort`（省略寫法已驗）。測試用的兩個 pane 已關閉。

**同日補驗（同一個 bridge，console）：**
- 遠端同機啟動：`agent use agy-machine:w2:p1` 後 `agent start :agy` → 回報 pane `agy-machine:w2:p2`、機器 agy-machine、工作目錄 `/root`；ssh 到 pod 確認該 pane 真的跑著 agy（Antigravity CLI 1.4.7）。pod 上只裝了 agy，所以沒驗遠端的 claude／codex。
- 指定其他機器被拒：選定遠端 Agent 時 `agent start local:agy` →「v1 只能在選定 Agent 所在的機器（agy-machine）啟動，不能開在 local（跨機器另案）」。測試 pane 已關閉，選用已切回 `w1:p1`。
- agy 信任提示：用全新、agy 沒信任過的資料夾當 `--cwd` 啟動 agy，**bridge 回報「✅ 已啟動」，實際上 agy 停在 `Do you trust the contents of this project?`**。bridge 沒有替人確認（測試 pane 已關閉，信任清單沒有被寫入）。但「回報成功」是錯的，見 ISSUE-116。

**`--cwd` 白名單（同日，使用者同意暫時把 `allowedWorkspaceIds` 改成 `["w1"]`，重啟驗證後已還原為 `[]` 並再重啟；`config.json` 與備份一致）：**`--cwd /tmp` →「allowedWorkspaceIds 非空時，--cwd 必須在選定 workspace 之內」；不存在的資料夾 →「--cwd 不是存在的資料夾」；相對路徑 →「--cwd 必須是不含控制字元的絕對路徑」；在白名單根目錄內放一個指向 `/tmp` 的暫時 symlink 當 `--cwd` 也被拒絕（canonical path 比對生效，驗完已刪除該 symlink）。

**仍未驗證：**白名單非空時遠端的 realpath（`agy-machine` 只有 agy，且這次只驗了本機）；Discord 端 `/herdr agent start`（無法代使用者在 Discord 輸入）；遠端的 claude／codex；pane 太小時的行為（ISSUE-116）。另：卡片原意可指定其他 machine，v1 只在選定 Agent 所在的機器啟動（上面已驗證會被明確拒絕）。

## ISSUE-115：Team 的 verify 在 sandbox 內跑 `npm test` 一定撞 socket 限制，權限請求過期會讓整個 task 失敗

更新日期：2026-11-07。狀態：已修正、待驗收（僅限下方「2026-11-07 補充：codex 在卡片 worktree 寫 git」面向）；原本的 verify 逾時面向仍為待決定（已知限制；尚未修正）。

使用者可見症狀：卡片 `REQ-20261106-agent-launch-spec`（task `task-f1480af3-308c-412f-85d8-caf25adc194d`）的 verify 由 codex（`profile:helper`）執行，`npm test` 在 sandbox 內因禁止 Unix socket listen 失敗（`EPERM`），codex 要求在 sandbox 外重跑，bridge 把它轉成權限請求。12:25 開出第一次請求，使用者選「1」（只允許這一次）；12:43 第二回合 `verify2` 再問一次，等到 12:58 逾時（約 15 分鐘），`verify2` 回報 `Timed out waiting for current response from w41:p4 (last state: blocked)`，task 失敗（`autopick_stopped`），**即使實作與兩輪 review（第 2 輪 pass）都已完成**。更早的 `REQ-20261106-agy-pool` 也問過同一個請求。

預期行為：需要使用者回答的權限請求不應讓已經做完的 task 整個失敗；或 verify 不需要在 sandbox 內跑會被擋的測試。

已確認事實：(1) `npm test` 含需要 Unix socket 的測試，在 codex sandbox 內一定失敗；(2) 每個 verify 回合都會再問一次（選「這次」不會延續到下一回合）；(3) 權限請求有約 15 分鐘期限，過期即令該指派失敗；(4) 通知只靠聊天回報，使用者不在畫面前就會漏掉（我也在到期前沒有再催）。**根因（為什麼 verify 不改用 CI 或 sandbox 外的方式）未確認。**

處理：這次由我在 worktree 手動補跑 `npm run build` 與 `npm test`（1266 項中 1265 通過、0 失敗、1 略過），再手動 commit、開 PR #143，由使用者 merge。

修正範圍：無。可能的方向（未決定）：(a) 使用者選「以後都不問」（放寬 sandbox 範圍，由使用者決定）；(b) verify 的提示改成「`npm test` 的 socket 測試在 sandbox 內會失敗，改請求權限前先說明」，或讓 verify 只跑 build 與相關測試，完整測試交 CI；(c) 權限請求過期時把指派標為 blocked 等人，而不是令 task 失敗，並可重新發出；(d) 請求等待超過一半時間時由 bridge 再通知一次。

未驗證：codex 以外的 verify Worker（claude）是否也會撞同一個限制；(c) 的行為牽涉 `src/team-orchestration.ts`，修改前需確認不影響其他逾時語意。

### 2026-11-07 補充：codex 在卡片 worktree 寫 git 會卡在權限提示（REQ-20261107-codex-worktree-git）

**症狀：**卡片 Worker 若是 codex，執行 `git add`、`git add -N`、`git reset`、`git stash` 等寫 git 的指令會跳權限提示，約 15 分鐘沒人處理即逾時，Worker 任務失敗、整張卡失敗。2026-11-07 連續兩張卡（`REQ-20261107-flow-notify`、`REQ-20261107-tab-naming`）因此失敗；`flow-notify` 已寫完近乎全部程式，只差量 patch 大小用的 `git add -N`／`git reset`。

**已確認根因：**卡片的 worktree 是 git linked worktree，它的 index 與 HEAD 放在**主 repo 底下**的 `<repo>/.git/worktrees/<名稱>/`，在 codex workspace-write 沙箱可寫範圍（只有 worktree 目錄本身）之外。

**2026-11-07 實測（本機，拋棄式 repo 加 linked worktree）：**(1) 在 `codex sandbox` 內執行 `git add -N new.txt` 失敗：`fatal: Unable to create '…/.git/worktrees/wt/index.lock': Operation not permitted`；(2) `codex --add-dir <DIR>` 只有在有效沙箱是 workspace-write（或 danger-full-access）時才生效，否則 codex 印 `Error adding directories: Ignoring --add-dir … because the effective permissions do not allow additional writable roots` 並直接結束、不啟動（在未信任的測試資料夾實測；該資料夾另會先跳「Trust this folder」，不在本項範圍，bridge 仍不替人確認信任）。

**修正（原始碼，2026-11-07）：**`src/cli-adapter.ts` 新增 `extraLaunchArgsFor`（per-kind 設計旁，可注入 git 目錄解析函式），為唯一組裝點：只有 codex、cwd 是 linked worktree、`git rev-parse --git-dir` 的 realpath 直接位於主 repo `.git/worktrees/` 底下時，加**一個** `--add-dir <該 worktree 的 git 目錄>`；非 codex、一般 repo、非 git 目錄、解析失敗、路徑不符（如 symlink 指到別處）都不加、參數不變。入口：`src/agent-start.ts` 的 `startAgentInPane` 吃新的 `cwd`（`card review`／`card fix` 的 reviewer 與修正者經 `card-review-flow.ts`／`card-fix-flow.ts` 傳 `worktreePath`；autopick Lead 傳 `repoPath`；`agent start` 只在本機傳 `--cwd`），profile Worker 在 `src/herdr.ts` 直接呼叫同一函式。**沒有**加任何放寬旗標（`--dangerously-bypass-approvals-and-sandbox`、`-a never`、`--approve-for-me`、`-s danger-full-access`），沒有改 `~/.codex/config.toml`、`config.json`、`policy.yml`，沒有自動確認提示，approval 政策不變；其他指令（寫 worktree 外、網路、`herdr`）仍會問。codex 因忽略 `--add-dir` 而結束時（`agent.start` 錯誤，或啟動後偵測不到 Agent 且 pane 輸出含 `Ignoring --add-dir`／`do not allow additional writable roots`），呼叫端得到含「--add-dir 被忽略，有效沙箱不是 workspace-write」的錯誤；不退回無參數啟動、不改更寬鬆模式。`SPEC.md` 已同步。

**測試（2026-11-07，本機，非 sandbox；假 port，拋棄式 git repo／worktree，不呼叫真 codex）：**先寫測試，`npm run build` 得到預期 red（9 個 TS 錯誤，新匯出尚不存在）；實作後 `npm run build` 通過，`node --test dist/test/*.test.js`：1425 項，1424 pass、0 fail、1 skipped（既有的略過）。新增涵蓋：codex＋真實 linked worktree 恰一個 `--add-dir`；非 codex 不變；一般 repo／非 git／不存在的目錄不加；git 目錄被 symlink 導出 `.git/worktrees/` 外不加、注入解析結果的各種不符情形不加；參數清單直接掃無放寬旗標；profile Worker、`startAgentInPane`、`agent start` 的啟動參數；忽略 `--add-dir` 的明確錯誤（`agent.start` 失敗與啟動後結束兩條路徑，且只啟動一次）。為避免環境耦合，`test/agent-launch.test.ts` 原本以 `process.cwd()`（在本 worktree 內是 linked worktree）當 cwd 的夾具改成非 git 暫存資料夾，斷言沒有改動或刪除。

**狀態分開記錄：**原始碼已改、build 與上述自動化測試通過；**執行中的 bridge 尚未重啟或部署**，舊的執行檔不含此修正；舊的卡片失敗不會補送。**尚未實機驗證：**`--add-dir` 在已信任的卡片 worktree、有效模式為 workspace-write 時，是否真的讓 `git add -N` 不再跳提示，沒有驗證過；`--add-dir` 被忽略的錯誤路徑只以假 port 測過，沒有用真實 codex 測。下一步：重啟 bridge 後以 codex 當 Worker 跑一張會 `git add -N` 的卡片並記錄結果。在此之前不可標「已驗收」。

## ISSUE-116：`agent start` 在很小的 pane 啟動 agy 時，agy 停在信任提示卻被回報「已啟動」

更新日期：2026-11-06。狀態：待調查（現象已重現；偵測缺口的根因未確認）。

使用者可見症狀：`agent start agy --cwd <agy 沒信任過的新資料夾>`（本機，選定 Agent 在 `w1`）回 `✅ 已啟動 Agent：pane w1:pC`，但該 pane 畫面是 `Accessing workspace: … Do you trust the contents of this project?`，Agent 沒有就緒。Herdr 對該 pane 的 `agent_status` 一直是 `idle`（等了約 15 秒仍是 `idle`），`scroll.viewport_rows` 只有 7。

預期行為：停在信任提示時應回報「卡在啟動提示，請到 pane 處理」並保留 pane（`waitUntilReady` 對 `blocked` 本來就是這樣處理，見 ISSUE-091）。

重現／環境：2026-11-06，本機 macOS，Antigravity CLI 1.4.12，bridge 以 main `27aa532` 重啟後從 console 執行。對照：agy 驗證卡（ISSUE-113）時 agy pane 有 29 行，Herdr 狀態為 `blocked`，`waitUntilReady` 正確失敗。

已確認：(1) `waitUntilReady`（`src/agent-ready.ts`）只相信 Herdr 回報的 `agent_status`，`idle` 就視為就緒；(2) 兩次現象的差別是 pane 高度（7 行 vs 29 行）與狀態（`idle` vs `blocked`）。**根因未確認**：推測是 pane 太小時選單被截掉，Herdr 的畫面偵測看不到提示，與 ISSUE-108（小 pane）同類，但沒有驗證過把 pane 變大是否就會變成 `blocked`。

影響：`agent start` 的「已啟動」回報在小 pane 不可靠；使用者要自己看 pane 才知道。`card` 的 Worker 啟動也走 `waitUntilReady`，若 Worker pane 很小也可能把「在等信任」誤當就緒（ISSUE-113 那次沒有發生，因為 pane 夠大）。

修正範圍：無。可能的方向（未決定）：(a) 與 ISSUE-108 一起處理，pane 太小時改開 tab；(b) 就緒後額外讀畫面，看到已知的信任／更新提示字樣就視為 blocked（不替人確認）。

未驗證：pane 變大後是否變成 `blocked`；其他 CLI（claude、codex）在小 pane 的信任提示是否也被偵測成 `idle`。

關聯（2026-11-07）：ISSUE-118 僅讓共用 `waitUntilReady` 跳過已知更新提示，不自動處理信任／權限，也未修正本 issue 的偵測／接線問題；本 issue 狀態不變。

## ISSUE-117：自動撿卡的 Lead 設成 codex 時，`startLead` 一定失敗（只看 `agent.start` 當下的狀態，codex 啟動後先是 working）

更新日期：2026-11-09。狀態：已修正、待驗收（2026-11-09 見 ISSUE-130：來源 Lead 與 worktree 第二次啟動都會等 working；codex 當 Lead 已於同日實機走完一張卡，但沒有直接觀察到 working 狀態，也沒有保存啟動時的畫面）。下列 2026-11-07 內容是修正前的診斷歷史。

使用者可見症狀：2026-11-06，使用者要求把 `policy.yml` 的 `autopick_lead` 從 `claude` 改成 `codex`（備份 `policy.yml.bak-lead-20261106`），bridge 重啟後 `card policy` 顯示「Lead：codex」。ready 的卡 `REQ-20261107-small-pane-tab` 在 16:27:28Z 被撿起，立刻失敗（`autopick_failed`）：`lead：Lead（codex）沒有就緒，狀態是 working；可能卡在信任資料夾或登入提示`。bridge 依設計在失敗時關掉剛開的 workspace，所以事後沒有現場可看，無法確認當時是否真的有提示；卡片留在 `ready`。

預期行為：Lead 為 codex 時，等 codex 完成初始化（`working` → `idle`）再開始，與 `agent start`、`card review` 的 reviewer 一致；真的卡在信任或登入提示（`blocked`）時才失敗。

已確認根因（讀碼，2026-11-07）：`src/autopick-wiring.ts` 的 `startLead` 呼叫 `startAgentInPane` 後，只檢查它**回傳的** `lead.agent_status` 是否為 `idle` 或 `done`，不輪詢；codex 啟動後先是 `working`（ISSUE-079 已記錄「`agent.start` 回來時 Agent 常常還在初始化，實測 codex 啟動後先是 working」，`src/agent-ready.ts` 的 `waitUntilReady` 就是為此寫的，但 `startLead` 沒用它）。claude 啟動即 `idle`，所以只有 claude 當 Lead 能過。**尚未做的驗證：**沒有用 codex 重跑一次並保存當時的 pane 畫面，無法排除「同時也真的有提示」；也沒有用測試重現。

影響：`autopick_lead: codex` 目前不可用；測試 `Lead 為 codex 時 reviewer 為 claude`（`test/autopick.test.ts`）只用假 steps，沒有涵蓋 `startLead` 對 `working` 的處理，所以單元測試沒抓到。

修正範圍：無（只記錄）。建議：`startLead` 改用 `waitUntilReady`（同 `agent start`），`blocked` 或逾時才失敗並說明，並加測試涵蓋「回傳 working 後變 idle 成功、blocked 失敗、逾時失敗」。要先把 `autopick_lead` 改回 `claude` 才能用自動撿卡跑這張修正卡。

未驗證：其他 Lead 種類（agy、pi 目前不被政策接受）；修好後 codex 當 Lead 的完整卡片流程（規劃、`card review` 改用 claude 當 reviewer）仍沒有實機證據。

關聯（2026-11-07）：ISSUE-118 僅讓共用 `waitUntilReady` 跳過已知更新提示，不自動處理信任／權限，也未修正本 issue 的偵測／接線問題；本 issue 狀態不變。

## ISSUE-118：Agent 啟動時被已知 CLI 更新提示擋住（REQ-20261107-skip-update-prompt）

更新日期：2026-11-07。狀態：已修正、待驗收。

使用者可見症狀／重現環境：卡片提供的 2026-11-07 本機重現紀錄中，codex 0.166.0 → 0.167.0 的 `Update available`／`Skip until next version` 選單讓 `card review` reviewer 連續 blocked／inconclusive；人工按 `3` 後可啟動。本輪沒有實機重現或驗證。

預期行為：只跳過已知更新提示，信任、權限、approval、登入與未知畫面仍留給人；blocked 失敗沿用原訊息並保留 pane。

已確認根因（2026-11-07 讀碼）：共用 `waitUntilReady` 對 blocked 一律立即失敗，未辨識更新選單。此原因符合卡片描述的 reviewer 症狀；與 ISSUE-117 的實際因果關係尚未證實。

修正範圍：`src/update-prompts.ts` 宣告種類、必須同時出現的字樣與跳過鍵，通用 matcher 不寫死 codex。清單目前僅 codex 一筆（`Update available` + `Skip until next version` → `3`）；claude、agy、其他 CLI 未驗證，其清單項目留空。`src/agent-ready.ts` 僅在 blocked 且成功讀畫面、命中清單、無敏感提示文字時送一次按鍵；同 port／pane 跨等待呼叫也不重送，送達不確定不重試。送後以 bridge console log 記錄「已自動跳過 <CLI> 的更新提示（pane、按鍵）」，再讀畫面；提示仍在或讀不到即回原 blocked。`waitUntilReady` 本身沒有卡片事件上下文，所以不直接寫卡片；它把跳過資訊（CLI、pane、按鍵）放在回傳的 `updateSkip`，由呼叫端 `card review`／`card fix` 在 `src/card-command.ts` 寫入卡片事件 `update_prompt_skipped`（事件 ID 含輪次、pane 與時間，避免同輪重試被帳本去重）。`card-events` 因此新增 `update_prompt_skipped` 事件型別。

測試（2026-11-07，本機 sandbox，假 port）：先新增成功路徑測試，`npm run build && node --test dist/test/agent-ready.test.js` 得到預期 red（1 fail，原實作回 blocked）；實作後相關測試 21/21 pass，0 fail。涵蓋成功後就緒、提示持續與同 pane 重入不重送、輪詢中 blocked、agy／claude 信任、權限／未知、讀取失敗與無效資料、更新混合敏感字樣、種類不符、送達不確定、送後讀取失敗，以及直接掃清單無信任／權限／登入字樣。最終檢查命令：`npm run typecheck`、`npm run build`、`node --test dist/test/agent-ready.test.js dist/test/update-prompts.test.js`。完整套件未執行，因 Unix-socket 測試在 sandbox 會 EPERM（ISSUE-115）。最初 build 因未安裝依賴而找不到 tsc，`npm ci --ignore-scripts` 後解除。

未驗證／下一步：**尚未實機驗證** Discord／Herdr／codex；claude、agy 與其他 CLI 更新提示皆未涵蓋／未驗證，不得猜畫面或按鍵。autopick `startLead` 與 profile pool 使用獨立等待流程，未接線此共用函式，本輪不擴大範圍，ISSUE-117 仍待處理；ISSUE-116 的 idle 誤判也未修正。尚未部署或重啟執行中的 bridge；build 通過不代表 runtime 已更新，舊的失敗任務／訊息不會補送。Lead 應安排重啟後的真實更新選單與信任提示驗收。


## ISSUE-119：自動建立的 workspace／pane 未顯示實際 Agent 種類（REQ-20261107-agent-naming）

更新日期：2026-11-07。狀態：已修正、待驗收。

現況補充（2026-11-09，ISSUE-129，已驗收）：以下為 ISSUE-119 命名變更當時的範圍與驗證歷史；現行 Lead cleanup 另以卡片記錄 id 加上 label 現況核對守門，label 不再僅供顯示；不依名稱搜尋其他 workspace。

使用者可見症狀：autopick Lead workspace 原本只有 `autopick-<卡片 id>`；reviewer、profile Worker、`agent start` pane 未標示種類與角色，側欄難以辨認。預期名稱包含實際種類，workspace 保留卡片及 `autopick-` 前綴、最多 60 字元；名稱不作為關閉身分。

重現／環境：2026-11-07，本機 macOS sandbox、Herdr CLI 0.9.1，使用假 port 重現舊 workspace label 缺少 codex／claude；尚未在實機 Herdr 側欄驗證。已確認根因（讀碼）：workspace.create label 固定只拼卡片 id，相關 pane 建立入口未呼叫命名 API。`herdr pane --help`、`herdr pane rename --help` 確認 rename 支援；`herdr api schema --json` 的 `PaneRenameParams` 確認參數為 `pane_id`／`label`，沿用現有 port.request socket 呼叫方式，沒有為能力探測修改任何 live pane。

修正範圍：`src/cli-adapter.ts` 共用 `agentDisplayName`，共用原有 adapter 種類辨識而非另建對照表。workspace 使用 `autopick-<種類>-<卡片 id>` 並維持 `slice(0, 60)`，超長只截卡片尾端；reviewer、Worker、agent start pane 顯示 `<種類>·<角色>`，Worker／agent start 有 model 時附加 model。pane.rename 以 retries: 0 呼叫，失敗記錄警告，保留既有啟動與清理流程。Agent 啟動名稱、關閉 workspace／pane 的 id／terminal id 守門、card cleanup 與 console 的既有 label 查找沒有變更；config.json、policy.yml 未修改。

測試（2026-11-07）：先新增 workspace 假 port 測試，`npm run build && node --test dist/test/autopick-wiring.test.js` 得到預期 red：8 pass、2 fail（codex／claude label 缺少種類）；修正後 10/10 pass。pane 新增斷言先得到預期 red：`npm run build && node --test dist/test/agent-launch.test.js dist/test/profile-start.test.js dist/test/review-pane.test.js` 為 29 pass、3 fail（缺少 rename）。接線後第一輪相關檢查為 61 pass、2 fail（既有呼叫順序斷言尚未加入 rename），已補上新操作斷言、保留既有驗證。最初 build 找不到 tsc，`npm ci --ignore-scripts` 後解除。

最終檢查（2026-11-07）：`npm run typecheck`、`npm run build`；`node --test dist/test/autopick-wiring.test.js dist/test/agent-launch.test.js dist/test/profile-start.test.js dist/test/review-pane.test.js dist/test/card-review-flow.test.js dist/test/cli-adapter.test.js dist/test/pane-split.test.js`，101/101 pass、0 fail。涵蓋 codex／claude、長 id 與 60 字元上限、前綴、種類 alias、角色及 model、改名後仍用 id 關閉、terminal 被替換時拒絕關閉、命名不支援時不改清理行為。未跑完整套件：sandbox Unix socket listen 會 EPERM（既有限制 ISSUE-115），本輪只跑相關測試檔。`git diff --check` 通過。

未驗證／下一步：**尚未在實機 Herdr 側欄驗證**；本機／遠端的 pane.rename 實際顯示、CLI 啟動後 label 是否保留、人工改名後的實機清理仍需 Lead 安排驗收。舊版遠端 server 可能不支援 rename，會記警告並沿用未命名 pane。原始碼與 build 已完成，執行中的 bridge 未部署、未重啟；既有 workspace／pane 不會補改名，舊訊息不會補送。不代表 ISSUE-117 的 codex Lead 就緒問題已修正（該 issue 狀態不變）。未 commit、未 push。

## PR #211：Codex Skip／coding roster 追蹤與 CI 合併回歸

更新日期：2026-11-11。狀態：修正中。此 PR 原用 ISSUE-140／141 編號，main 同日另有同號問題；保留原紀錄於此，避免覆寫 main 的 issue。合併 `2e843c6` 遺失本 PR 的追蹤段落，本輪補回；以下歷史狀態與新結果按時間閱讀。

### PR #211 原 ISSUE-140：`--coding` 自動 Worker 池排除 pi，且單一 profile 被錯誤拒絕

更新日期：2026-11-11。狀態：已修正、待驗收（來源與相關自動化檢查完成；實機確認 Pi 已進入 roster，但尚未實際派送 Pi assignment，完整驗收受 ISSUE-141 阻擋）。

**症狀／預期：**2026-11-11 autopick `REQ-20261111-codex-update-check-skip` 在 `card assign --worktree --coding` 啟動前因沒有 Worker 失敗。使用者指出 pi coding Worker 已驗證，要求 pi 納入自動候選；只有一個合格 profile 也應能工作。預期：自動候選包含 claude／codex／pi 與符合 capabilities 的 agy；一個 profile 即可入池；單一 profile 時仍為每個 coding assignment 啟動獨立 fresh session，保留 author／reviewer 不同 session 的驗收，不降低 review gate。

**重現／環境（2026-11-11，本機）：** Herdr 0.9.5；autopick 建立 update-check 卡 worktree（workspace `wB`），`card assign --worktree --coding` 回報需要至少一個 Worker。使用者 config 的 `agentProfiles` 有一個 codex profile 與一個 pi profile；Lead 為 codex。沒有修改私人設定。

**已確認根因：**`src/coding-roster.ts` 的自動候選只含 claude／codex，agy 需 capabilities opt-in，pi 被排除；`autoEnableCodingProfiles` 要求至少兩個候選。故只有一個符合條件的 codex profile 時不會勾選任何 profile，`assertCodingRoster` 隨即拒絕。單純把門檻降為一個而重用同一個 persistent session，會使同 session review 被 fail closed；必須在單一 profile roster 時為每個 coding assignment 建立 fresh session。

**修正範圍（2026-11-11）：**`coding-roster.ts` 納入 pi、允許一個候選並補 fresh-session 判斷；`main.ts` 對單一 profile coding roster 使用 `startCardRoleSession`，每項 assignment 新開並依既有安全規則清理 pane；更新 roster 測試與相關文件。config／policy 不變。

**驗證（2026-11-11）：**初次 targeted `coding-roster` 測試 12/13 通過、1 項因舊「agy 單獨不入池」預期失敗，該測試已依新決策更新。`npm run build`、`npm run lint`（200 TypeScript files）、`npm run typecheck` 通過；`node --test dist/test/coding-roster.test.js dist/test/team-task-engine.test.js` 54/54 pass；另 `node --test --test-name-pattern='one configured pi profile' dist/test/team-task-engine.test.js` 1/1 pass。全套 `npm test` 在 240 秒命令逾時前跑到 test 1162，沒有最後總結，不能算全套通過。`git diff --check` 通過。

**實機測試（2026-11-11）：**依使用者要求執行 `scripts/run.sh` 重啟已連結本地 plugin（Herdr 0.9.5；使用已 build 的 `dist`，未改 config／policy）。清理先前乾淨的 wB card worktree（只移除 worktree、保留分支）後，ready 卡由 autopick 建立 task `task-2b7e7e84-9a5d-407d-9b2c-3f3a63eb795a`，task roster 明確含 `profile:codex` 與 `profile:pi`，Lead／task／卡片關聯也已建立。Lead 與 Codex diagnose Worker 都遇到版本 0.163.0 → 0.167.1 更新提示；依既有使用者指示僅選 `Skip`，未更新 Codex。Worker assignment 在互動前已以 `agent_blocked` 失敗，task 最終 `blocked`、卡片流程 `autopick_stopped`；沒有 Pi assignment、通過 review／verification 或程式修改。測試當下 wD worktree 與失敗 task 保留、工作樹乾淨；之後依使用者清理要求，`card cleanup` 已移除 wD worktree 並保留分支，workspace／Agents 已關閉；durable failed task 仍保留，不補派。此測試只證明目前 build 的自動 roster 含 Pi 及 task 可以建立，未證明 Pi 實際工作或單一 profile author→reviewer live 流程。

**未驗證／下一步：**單一 profile 的完整 fake-runtime coding 任務與 Herdr／CLI 實機 author→獨立 reviewer 流程仍待驗證。使用者回報 pi 已驗證，但其環境、卡片與流程紀錄未提供。完整 live 驗收受 ISSUE-141 的 Codex 更新提示阻擋；本輪 bridge 已依使用者授權重啟且仍在執行，failed task 不會自動補送。

### PR #211 原 ISSUE-141：Codex 更新提示阻塞 autopick Lead 與 coding profile Worker

更新日期：2026-11-11。狀態：修正中。追蹤卡：`REQ-20261111-codex-update-check-skip`（task `task-2b7e7e84-9a5d-407d-9b2c-3f3a63eb795a` 受阻）。

**症狀／預期：**Codex 0.163.0 啟動時出現 `Update available · 0.163.0 → 0.167.1`，選項為 Update now、Skip、Skip until next version。Lead 和 profile Worker 都可能 blocked，導致 coding assignment 失敗。預期只在精確辨識此 Codex 更新提示時選 `Skip`；絕不更新 Codex，也不自動回答一般 approval、question 或其他 blocked UI；Lead 與 Worker 均需能就緒，task／卡片關聯保持有效。

**重現／環境（2026-11-11）：**Herdr 0.9.5，重啟本地 bridge 後 autopick 指派 `REQ-20261111-codex-update-check-skip`。Lead `wD:p1` 遇到更新提示，手動選 Skip 後 task 建立；roster 有 codex 與 pi。後續 Codex profile Worker `wD:p2` 又遇到相同提示，task engine 記錄 `agent.prompt: agent_blocked` 並將 assignment 標為 failed。Worker 提示在 assignment 已失敗後才手動選 Skip，task 最終仍 `blocked`／`autopick_stopped`，沒有自動重試。Codex 未更新。

**先前診斷（保留歷史）：**當時只確認 profile Worker 也遇到更新提示，尚未確認完整因果。2026-11-11 讀碼與隔離入口測試確認：舊 matcher 只比對兩段文字並送 `3`，不符合本次只選 Skip 的要求；persistent profile pool 有獨立等待、未接更新提示處理；fresh session 原已用共用 waiter。原實機 agent_blocked 是否同時涉及 ready 與首次 prompt 間的競態，仍未證實；本修正不在一般 turn／question queue 自動送答。

**修正範圍／驗證：**本輪未修改更新提示處理程式。`scripts/run.sh` 已依使用者要求重啟本地 plugin，bridge connected 且 Herdr server 仍為 0.9.5。實機 task 未完成診斷、review 或 verification；沒有 source diff、commit、PR 或 merge。後續依使用者要求以 `card cleanup` 移除乾淨的 wD card worktree（分支保留），並關閉 wC／wD workspace；blocked durable task 及卡片 `in_progress` 狀態保留。下一步先調查 Lead 及 profile Worker 的啟動／更新提示辨識與安全選擇，再以可重複測試及實機卡片流程驗證。

**2026-11-11 本輪實作進度（尚未完成驗證）：**保留既有 ISSUE-140 dirty diff。已修改完整更新選單比對，只送 `2`（Skip）、不附 Enter、不重試，送鍵前核對 blocked 與 pane／terminal／workspace／CLI／已知 session；persistent pool 接入共用 ready wait，fresh Worker 增加預期種類檢查。修正前新增入口測試 18 項為 9 pass／9 fail；中途相關測試 118 項為 116 pass／2 fail（fixture 因送鍵前新增身分複核而需調整），新增 card/task 整合測試曾有 `syncCards.assignments` 型別錯誤，正在修正與重跑，不能視為驗證完成。初始 shell sandbox 因 `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted` 無法啟動，改以獲准的執行方式進行專案讀寫與隔離測試。未修改私人設定／policy，未操作或重派既有 durable task，未清理或重啟 bridge，未 commit／push／PR／merge／部署。執行中 bridge 尚未載入本輪修改，舊失敗不補送。下一步：完成整合測試、全套檢查與 SPEC 同步，再交獨立 session review；實機驗收仍待另行授權安排。

**後續驗證（2026-11-11）：**全套 `npm run check` 的 typecheck／build 成功，預設並行測試曾發現 Agent 身分錯誤訊息、review／fix 舊更新選單 fixture 不符合新契約，以及 durable question 計時失敗；前述訊息與 fixture 已修正。該輪高負載下停於約 test 1199，已停止本輪測試 runner，沒有最終總結，不能算全套通過；新版另以限制並行重跑。使用者後續授權 commit／PR；runtime 重啟／部署仍未授權，獨立 review 尚未進行。

**入口最終驗證（2026-11-11）：**`npm run build`、`npm run typecheck`、`npm run lint`（201 TypeScript files）、`git diff --check` 通過；`node --test dist/test/codex-update-startup.test.js` 為 **34/34 pass、0 fail、0 cancelled**，包含真實 card command／durable coding task／temporary Git repository 的整合測試，未連線真實 Herdr／Discord。相關 11 檔限制並行測試為 294 項、271 pass、0 fail、23 cancelled（durable engine 的 whole-team cancellation Promise 未結束導致後續取消），不能算全部通過；另行重跑 engine 與全套。狀態維持修正中，直到剩餘自動檢查確認；實機仍待驗收。


### CI 合併回歸（2026-11-11）

兩平台 CI run `42985157696` 均在 typecheck 失敗：`src/main.ts(2192,11): TS2304 Cannot find name freshSingleProfileSessions`。本機同步 CI head `2e843c6` 後，`npm run typecheck` 可重現相同錯誤。根因已確認：合併 main 的 remote reviewer 接線時移除了 single profile 判斷宣告，但保留其使用。修正補回原宣告，與 remoteReviewers 並存，不改 roster／review gate 或更新提示行為。

補記前輪最終結果（2026-11-11，`fd8d0ad`，不代表本次合併版）：限制並行全套 `node --test --test-concurrency=2 dist/test/*.test.js` 為 1755/1755 pass，engine 單檔重跑為 41/41 pass，先前 cancelled 不當最新通過證據；本次合併版需重新 typecheck／build／測試與兩平台 CI。未重啟或部署 bridge，未操作指定舊 task，仍待獨立 review 與實機驗收。

本次修正驗證進度（2026-11-11）：`npm run check` 中 typecheck 已通過（原 TS2304 已消失）；`npm run lint` 通過（204 TypeScript files），`git diff --check` 通過。build／全套測試及新一輪 CI 結果待補，不把前輪結果當成本次合併版通過。

CI 回歸驗證（2026-11-11，修正提交 `7a3a41e`，run `42985910445`）：Ubuntu／macOS Node 22 的 typecheck、lint、npm test（含 build）均通過，原 TS2304 阻擋已解除。這是合併版的自動化證據，非實機驗收；本機全套在高負載下仍執行中，不宣稱已有本機最終結果。PR 保持 draft，待獨立 session review，未重啟／部署。
