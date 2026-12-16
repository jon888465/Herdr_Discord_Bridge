# 本機 git 流程設計：測試在專案指定的機器跑，通過就本機 merge，遠端只當備份

更新日期：2026-12-16。需求卡：`REQ-20261216-local-merge-flow-design`。

> **狀態：規劃，尚未實作。** 本文件只是設計提案。下文所有「政策等級」「專案設定欄位」「指令」「事件」「鎖」都**目前不存在**，不可使用，也不可當成已有能力。目前實際可用的流程仍是 L0／L1／L2、`card pr`、`card loop --merge`、`card merge`（見 `SPEC.md`），main 只能經 GitHub PR 更新。
>
> 使用者 2026-12-16 只決定了第 1 節的 5 點方向；其餘（等級名稱、設定格式、各階段切分、`protect-main` 怎麼處理）都是**提案或未決問題**，待使用者決定。

## 0. 目標與範圍

**目標：**加速開發。測試在專案指定的機器上跑，通過就在本機 merge 回 main，不必等 GitHub runner 與 PR 流程。

**不做的事：**不放寬任何守門（第 1 節第 4 點）；不改 bridge 對 GitHub 規則的任何假設；不部署、不重啟、不代替使用者驗收。本卡只寫文件，不改 `src/`、`test/`、`scripts/`、`.github/`。

**要解決的痛點（有紀錄可查）：**
- ISSUE-274：`card loop --merge` 期間 main 前進，PR 落後，要同步並多跑一輪 review 與 CI（已以自動同步修正）。
- ISSUE-277：worktree 從本機 HEAD 開分支，本機 main 落後 GitHub 時，PR 一開出就落後。
- ISSUE-281：GitHub CI 的 ubuntu 偶發失敗與 PR 改動無關，loop 停在 CI，目前 token 沒有 Actions 寫入權限，只能推空 commit 重觸發。

## 1. 使用者 2026-12-16 已決定的 5 點

以下是已決定的方向，細節設計見後續各節。

### 1.1 一次只 merge 一張

merge 前先把**最新的本機 main** 合進卡片分支，再跑測試。merge 期間 main 不變，所以不會有「落後 main」的問題。同一時間只允許一張卡在 merge（鎖，見第 3 節）。

### 1.2 跑跟 CI 一樣的指令，在乾淨 worktree 裡

測試在一個乾淨的 worktree 跑（不用開發中的工作目錄），避免殘留的未追蹤檔、build 產物或本機設定讓壞掉的改動也通過。指令與 GitHub CI 相同：目前 `.github/workflows/ci.yml` 是 `npm ci`、`npm run typecheck`、`npm run lint`、`npm test`（見 `docs/ci.md`）。

### 1.3 遠端只當備份

merge 完再推上遠端。遠端 CI 可以事後再跑一次當第二道檢查，**但不等它**。

### 1.4 守門照舊

- **敏感路徑**一樣要人工 merge（清單見 `SPEC.md` 的「敏感路徑檢查」與 `src/sensitive-paths.ts`；查不到或檔案數到上限仍視為敏感）。
- merge 前一樣要由**不同 agent（不同 session）**做 review，判定綁定被 merge 的 commit。
- 失敗**只通知，不硬做**：不帶任何繞過旗標、不自動重試到過、不降低標準。

### 1.5 測試機器由專案設定

- Linux 的專案在 `codex-pod` 或 `agy-pod` 跑，不佔用 Mac；需要 Mac 的在本機跑。
- 兩個都要（例如本 repo：CI 有 macOS 與 ubuntu 兩個檢查）就**平行跑，兩邊都過才 merge**。
- 設定放在專案設定，**由使用者手寫，bridge 不改**。卡片與 agent 只能照設定，**不能自己跳過或減少測試**。

## 2. 新政策等級與專案設定格式（提案，未實作）

### 2.1 與現有政策的關係

現有 `policy.yml`（`SPEC.md`「專案政策」）：L0 只在 worktree／分支工作、不 push；L1 push 分支並開 PR、由人 merge；L2 review、測試與 CI 都過後自動 merge。政策檔位於 plugin 設定目錄、由使用者手寫、bridge 不改；檔案不存在、不合法或不安全時所有專案都是 L0。

**提案：新增一個與 L0／L1／L2 正交的專案選項，不新增等級，也不改變三個等級的語意。** 理由：L2 的授權範圍（review、測試都過後自動 merge，止於 merge）已經涵蓋本流程要的授權；本流程改變的是「merge 的路徑」（GitHub PR 或本機），不是「授權多大」。因此：

- 沒有設定本機流程的專案：行為完全不變（相容）。
- 設定本機流程**且政策為 L2**：才會走本機 merge。L0、L1 設定了也不啟用（不得因為選項而提升授權）。
- 政策檔不存在、不合法或不安全時一律 L0，與現況相同，本機流程自然不啟用。

另一個方案（新增等級 `L3`＝本機 merge）列為未決問題（第 11 節 Q3）。

### 2.2 設定格式提案

放在 `policy.yml` 新的選填頂層區塊（解析器目前只認 `version`、`default`、`projects`、`autopick`、`autopick_lead`、`auto_resume`，所以這是新增欄位，未實作前不可寫進政策檔）。專案名稱沿用 `<機器 id>:<repo 目錄名>`。

```yaml
# 提案格式，尚未實作；以下專案名、機器 id 均為範例
local_merge:
  local:example-repo:
    remote_backup: true        # merge 後是否推遠端；預設 false
    post_merge_remote_ci: true # 是否期望遠端事後再跑 CI；預設 false，只作紀錄與通知，不等
    runners:                   # 至少一個；全部都要過
      - machine: codex-pod     # 或 agy-pod、或 local（本機 Mac）
        label: linux
        command: "npm ci && npm run typecheck && npm run lint && npm test"
        timeout_min: 20
      - machine: local
        label: macos
        command: "npm ci && npm run typecheck && npm run lint && npm test"
        timeout_min: 20
```

規則（提案）：
- `runners` 的每一項都必須通過才能 merge；`machine` 必須是已設定的機器 id 或 `local`。
- 測試指令只由政策檔提供。**卡片、agent、Lead 都不能新增、刪除、改寫或略過 runner**，卡片 frontmatter 若出現相同欄位一律忽略並在紀錄註明。
- 政策檔解析不合法或機器 id 不存在：該專案的本機流程不啟用（不是退回其他寫入路徑），通知並說明原因。
- **與 CI 跑同一套指令是驗收條件（已決定，第 1.2 點）**：政策檔的指令必須涵蓋 `.github/workflows/ci.yml` 的每個步驟，**政策漏掉 CI 步驟時不得 merge**。政策檔是使用者手寫的單一事實來源，bridge 不自動改它；「如何維持一致」（例如啟動時比對 workflow 並在不一致時拒絕、或由使用者以其他方式保證）是未決問題（Q6）。
- 未列出本機流程的專案不受影響。

## 3. 本機 merge 完整步驟、鎖、失敗還原與事件（提案，未實作）

### 3.1 前置條件（全部成立才開始，不成立就停下並通知）

1. 專案政策為 L2，且有 `local_merge` 設定。
2. 卡片 `done`，同一張卡沒有 review、修正、loop 或 merge 在跑。
3. 卡片分支 head 最新一輪整體 review 為 `pass` 且沒有 medium 以上 open finding，review 者是不同於作者的已知 session（此為進入流程的前置條件，與現行 `card merge` 條件 3、4 同義）。**但這個結果不能直接套用到被 merge 的候選 commit `C`**：`C` 的 SHA 與卡片 head 不同，必須在步驟 5 另行由不同於作者的已知 session 審查 `C`，不可沿用前一個 head 的 review 結果。
4. 卡片分支相對 main 的變更**不命中敏感路徑**；命中或查不到就停下，改人工 merge（第 1.4 點）。
5. 取得 merge 鎖（3.2）。

### 3.2 鎖：同時只有一張在 merge

- 每個 repo 一把鎖，存於 bridge state 目錄（不在 repo 內），內容含卡片 id、開始時間、持有行程 id。
- 取不到鎖：不排隊硬等，回報「另一張卡 `<id>` 正在 merge」並稍後重試（autopick 已讓 ready 卡逐張執行，見 `SPEC.md`）。
- 鎖有逾時與陳舊偵測：持有行程已不存在，或超過所有 runner 的 `timeout_min` 加緩衝仍未釋放，視為陳舊；**陳舊鎖不自動搶**，通知使用者確認後才可清除（避免兩張同時 merge）。
- bridge 重啟：鎖留在 state；重啟後依 `SPEC.md` 的重啟規則，non-terminal 的 merge 一律標為 blocked／待確認，不自動繼續。
- 鎖只保護 bridge 自己的流程；使用者手動在本機 main 上操作不受鎖控制，所以步驟 3 要在持鎖後讀取 main 的 SHA，並在更新 main 的同一個原子操作（3.3 步驟 8 的 `update-ref` 帶 `main_before`）中再比對。

### 3.3 步驟

1. 取得鎖，記錄事件 `local_merge_started`（卡片 id、卡片 head、起始時的本機 main SHA）。
2. 檢查本機 main 工作樹乾淨且沒有進行中的 merge／rebase；不乾淨就停下通知，不動它。同時偵測 main 是否在任一工作樹簽出（例如 `git worktree list`）；若有簽出，該工作樹也必須乾淨，**不乾淨就在此步驟拒絕開始合併並通知，main 不變**，不得強制覆蓋使用者的未提交修改。簽出者記下**工作樹路徑**。此處「乾淨」的比較基準是 `main_before`（不是一般 `git status`）：在該工作樹內 `git diff --cached <main_before>` 為空（index 對應 `main_before`），且 `git diff <main_before>` 為空（工作樹檔案對應 `main_before`），且沒有會被 `C` 覆蓋的未追蹤檔案。CAS 之後 HEAD 已是 `C`，若仍用一般 `git status`，尚未同步的乾淨工作樹會被誤判為有變更而跳過同步，所以不可用。
3. 記下 `main_before`（本機 main 的 SHA），這是步驟 8 CAS 比對的期望值，也是步驟 2、9 判定簽出 main 的工作樹是否「乾淨」的比較基準（不是失敗還原的基準；更新前失敗時 bridge 不動 main）。
4. **先做去識別化審核**（第 9 節：作者／committer、訊息、本次 merge 會新增的行），未通過就不建立 `C`。通過後建立**乾淨的暫時 merge worktree**，從 `main_before` 開始，把卡片分支合進去，得到候選 commit `C`（`C` 的 tree 就是 merge 後 main 的內容）。（建立 `C` 前的審核只涵蓋本次合併新增的內容；推遠端時另須複查首次公開的整段卡片分支歷史，見第 9 節。）有衝突就停下通知、不嘗試自動解（與現行「衝突要人工」一致），並還原（3.4）。
5. **審查候選 commit `C`**：由不同於作者的已知 session 審查被 merge 的 `C`（判定綁 `C` 的 SHA，沿用 ISSUE-274 的原則：head 變了就重審）。**合併守門：整體 review 必須為 `pass`，且沒有 medium 以上未解 finding，才可更新 main**（與卡片 head 的前置條件同一標準）。審查範圍與輕量化方式（例如只審 `C` 相對卡片 head 多出的內容）列為未決問題（Q7）；若採差量審查，卡片 head 已 pass 的部分不能替代 `C` 的判定，仍須由審查 session 對 `C` 整體給出 `pass`、確認無 medium 以上未解 finding（含卡片 head 階段遺留的），不得因只審差量而降低「pass／無未解 finding」的條件。**不論採哪種，都必須有針對 `C` 的審查結果，且不可沿用前一個 head 的結果**。更新 main 之前（步驟 7、8）要重新比對該 SHA 等於 `C`。
6. 在各 runner 上測試 `C`（第 4 節）。**全部**通過且結果的 SHA 都等於 `C` 才繼續；任何一個失敗、逾時、結果對不上 SHA，就停下通知並還原。
7. 再次確認敏感路徑與 `C` 的 review 條件仍成立（事實在這一刻重新讀取，不信前面的結果；review 結果綁的 SHA 必須等於 `C`）。
8. 分開「檢查」與「更新」會有空窗，所以**更新前的 SHA 比對就是這一步的原子操作本身**：以 compare-and-swap 更新 ref（`git update-ref refs/heads/main <C> <main_before>`，只有 main 目前仍等於 `main_before` 才更新），不使用 force、不改寫歷史。`update-ref` 帶 `main_before` 成功回傳，即為完成點。`update-ref` **只有回報失敗時才回讀** main 的 SHA；成功回傳不需要回讀，也不能用回讀取代成功回傳作為完成依據。回讀時**分開記錄兩件事**：觀察到的 SHA（只是當下 ref 狀態的事實）與 Git 的診斷訊息（失敗原因的線索）；不得僅憑回讀的 SHA 斷定失敗根因。依回讀結果分流見 3.4。`C` 必須是 `main_before` 的後代（fast-forward），squash 或 merge commit 形式列為未決問題（Q8）；無論哪種，結果 commit 必須就是步驟 6 測過、步驟 5 審查過的 `C`。
9. **main 更新的完成點**定為「步驟 8 的 `update-ref` 帶 `main_before` 成功回傳」的那一刻；此後視為已 merge。本步驟只定義完成點與完成後的記錄（步驟 10），不再做 SHA 比對。（`update-ref` 回報失敗但回讀到 main 等於 `C` 的情況，不是正常完成，依 3.4 路徑 (b) 處理。）**簽出 main 的工作樹同步**：`update-ref` 只前進 ref。簽出 main 的工作樹其 HEAD 因此已等於 `C`，但 index 與檔案仍停在 `main_before`。**不能用 `git merge --ff-only C` 同步**（HEAD 已等於 `C`，Git 會回報 `Already up to date`），也**不能用一般 `git status` 判斷是否乾淨**（相對新 HEAD 會誤判為有變更）。CAS 成功後、同步前，要再確認：該工作樹仍簽出 main，且仍符合步驟 2 的「相對 `main_before` 乾淨」條件（`git diff --cached <main_before>` 為空、`git diff <main_before>` 為空、無會被覆蓋的未追蹤檔案）。符合才在該工作樹內執行 `git read-tree -u -m <main_before> <C>`（三方更新，不使用 `reset --hard`；有衝突就失敗而不覆蓋）。不符合（已改簽別的分支、或有未提交修改）就**不同步**、通知使用者，並標註「簽出 main 的工作樹尚未同步」，不覆蓋使用者修改，也不回退 main。同步失敗同樣處理；下一張卡的步驟 2 會因此拒絕開始，直到使用者處理。同步結果（已同步／未同步及原因）交給步驟 10 記錄。
10. 記錄 `local_merge_done`（`main_before`、`C`、各 runner 結果摘要與 SHA，以及步驟 9 的同步結果：已同步／未同步及原因）。同步失敗不阻擋此記錄（記錄為未同步），也不回退 main。
11. 若 `remote_backup: true`，進入第 5 節的推遠端並記錄 `remote_push_result`；否則略過。**推送失敗不回退 main，只通知（第 5.1 節），仍繼續步驟 12。**
12. 清理暫存資源（暫時 merge worktree、候選暫存分支），最後釋放鎖。卡片寫 `merged`（來源標為本機流程，與 GitHub PR merge 區分；推送失敗則另標「遠端尚未備份」）。**merge 不等於已驗收**，與現行語意相同；不部署、不重啟。

**成功路徑順序（固定，步驟 8～12、3.4 路徑 (a)、3.5 事件清單一致）**：`update-ref` 成功 → 同步簽出 main 的工作樹 → 記錄 `local_merge_done`（內含同步結果：已同步／未同步及原因）→ 視設定推送備份 → 記錄推送結果事件 → 清理暫存資源 → 釋放鎖。

### 3.4 失敗還原

原則：bridge 只在**步驟 8 的 `update-ref` 帶 `main_before` 成功回傳**時，才可宣告「本次更新完成」，這是唯一依據；其他情況一律不宣稱本次操作完成。更新前失敗時 bridge 不寫入 main，也不把 main 移回 `main_before`，只清理自己建立的暫存資源（鎖、候選 commit `C`、暫時 merge worktree）。還原動作只動 bridge 自己建的暫時 worktree 與分支，絕不碰使用者的工作目錄與其他 worktree。

**更新前失敗**（步驟 1～7，含簽出 main 的工作樹不乾淨而在步驟 2 拒絕）：清理上述暫存資源，通知（含原因與 runner 輸出摘要）。

**步驟 8 的三條路徑**（只有 `update-ref` 回報失敗時才回讀 main 的 SHA；「觀察到的 SHA」與「Git 診斷訊息」分開記錄，不憑 SHA 斷定失敗根因）：

- **(a) 正常成功**：`update-ref` 成功回傳。宣告本次更新完成，成功回傳不需回讀。依 3.3 的成功路徑順序：同步簽出 main 的工作樹（步驟 9）→ 記錄 `local_merge_done`（含同步結果）→ 視設定推送備份 → 記錄推送結果事件 → **最後**才清理暫存資源（暫時 worktree、候選暫存分支）並釋放鎖。推送失敗不回退 main，只通知，仍完成清理與釋放鎖（見 5.1）。若只有記錄寫入失敗：main 已前進到 `C`，保留 `C`、不自動 `reset`，補記錄並通知，附 `main_before` 與 `C`，由使用者決定是否回退。
- **(b) `update-ref` 回報失敗，回讀到 `C`**：只記錄「觀察到 main 指向 `C`」這個事實，以及「`update-ref` 曾回報失敗」的異常與 Git 診斷；**不宣稱是本次操作完成的更新**（也可能是別人或別的行程設成 `C`）。**保留**暫存資源、`C` 與相關紀錄供人工確認，通知使用者，**不自動繼續後續步驟**（不推遠端、不寫 `merged`、不同步工作樹、不釋放鎖），由使用者確認後再處理。
- **(c) 狀態未知**（讀不到 SHA，或回讀結果無法判定）：停止、通知、不改動 main，**不清理任何暫存資源**（鎖、`C`、暫時 worktree 全部保留供人工查驗），狀態標為「main 狀態未知，需人工確認」。

回讀結果為其他兩種時：

- 讀到 `main_before`：視為更新前失敗，清理暫存資源、通知，不自動重試，記錄 Git 診斷。
- 讀到其他 SHA：外部移動（例如使用者手動動了 main）。不碰 main、不重試，只清理 bridge 自己的暫存資源，回報觀察到的 SHA（與 `main_before` 對照）並通知，由使用者決定。

### 3.5 要記錄的事件（提案）

事件寫進卡片事件紀錄（沿用現有格式與事件 id 慣例，如 `pr-<n>-merged`）；以下名稱為提案：

| 事件 | 內容 |
| --- | --- |
| `local_merge_started` | 卡片 head、`main_before`、取得鎖 |
| `local_merge_candidate` | 候選 commit `C`、合併是否有衝突 |
| `local_test_started`／`local_test_result` | runner label、machine id、受測 SHA、指令摘要、結果、耗時 |
| `local_merge_blocked` | 停下原因（鎖、敏感路徑、review 條件、衝突、測試失敗、main 被動過） |
| `local_merge_done` | `main_before`、`C`、各 runner 結果、簽出 main 工作樹的同步結果（已同步／未同步及原因）；成功路徑順序：`update-ref` 成功 → 同步工作樹 → 本事件 → 推送 → `remote_push_result` → 清理 → 釋放鎖 |
| `remote_push_result` | 見第 5 節 |
| `remote_ci_result` | 見第 5 節 |

事件內容必須符合第 9 節去識別化規則。

## 4. 遠端測試機器：怎麼取得版本、怎麼回報（提案，未實作）

### 4.1 取得要測的版本

遠端機器（`codex-pod`、`agy-pod`）**不放任何 GitHub 憑證**，沿用現有遠端角色的做法（見 `docs/remote-write-roles.md`）：

- 本機對候選 commit `C` 建立快照／bundle（沿用 `src/remote-snapshot.ts` 的 bundle 與驗證 HEAD／tree 的作法，bundle 上限 50 MiB 等限制需重新評估是否適用整個 repo 的測試）。
- 經 ssh stdin 送到遠端，在遠端**全新的乾淨目錄**檢出 `C`，驗證 HEAD 與 tree 的雜湊等於預期值；不符就不跑測試，回報失敗。
- 遠端測試用的目錄每次新建、跑完即清除；blocked、逾時或結果不確定時保留現場供查，記 `cleanup_pending`（沿用現有慣例）。

### 4.2 回報與綁 SHA

- 遠端跑完回報：受測 commit SHA、tree 雜湊、指令、結束碼、通過／失敗／略過數、耗時、輸出尾端摘要。
- bridge 只在**回報的 SHA 與 tree 都等於 `C`** 時才採用；不符一律視為無結果。**結果綁 commit SHA，不綁分支名或卡片 id。**
- 結果的採用範圍只限 `C`：候選 commit 一變（含重新 merge main），所有 runner 結果作廢。
- 逾時、連線中斷、遠端回報格式不合：視為失敗（不是通過），通知，不自動重跑到過。是否允許「同一個 SHA 重跑一次」是未決問題（Q9），預設不重跑，以免用重跑掩蓋不穩定的測試（參考 ISSUE-281）。
- 本機 runner（`local`）同樣在乾淨 worktree 跑，回報格式與遠端相同。

### 4.3 前提與限制

- 遠端機器要能跑完整測試（Linux 工具鏈、Node 版本與 CI 一致）；是否滿足是專案設定與使用者的責任，bridge 不自動安裝。
- `codex-pod`、`agy-pod` 與本機共用 agent 帳號額度；本流程**只用它們跑測試指令**，不派 agent 任務，所以不耗用 agent 額度，但仍受機器可用性影響。
- 兩個以上 runner 平行跑；只要有一個失敗，其餘結果仍記錄，但不 merge。

## 5. 推遠端失敗與事後遠端 CI 紅燈（提案，未實作）

### 5.1 推遠端

merge 完成後（步驟 11）才推；遠端只是備份，**不得因為推送失敗而回退已通過測試的本機 main**。

- 推送失敗（網路、認證、遠端規則拒絕，包含第 6 節的 `protect-main`）：記 `remote_push_result` 為失敗與原因，**通知使用者**，本機 main 保持不動，卡片仍記為 merged（本機）但標註「遠端尚未備份」。不自動重試無上限；最多重試次數列為未決問題（Q10），預設 0 次，由使用者決定重推。
- 推送內容限本機 main 的 fast-forward；**永不 force push**。若遠端 main 已有本機沒有的 commit（有人在 GitHub 上 merge 了），推送會被拒；此時不自動 rebase 或合併，通知並由使用者處理（這是本流程與「仍有人走 GitHub PR」並存時的主要衝突來源，見 7.3）。

### 5.2 事後遠端 CI 紅燈

- 遠端 CI（若 `post_merge_remote_ci` 為 true）只當第二道檢查，**不等待、不阻擋**下一張卡的 merge。
- **通用前提：所選的推送目的地已可觸發事後 CI**，P6 才適用；不是 P5 的前提。**做法 A**（若獲准直接推 `main`）：現行 `ci.yml` 已對 `main` 的 push 觸發，P6 可直接適用。**做法 B**（推備份分支）：現況不成立，現行 `.github/workflows/ci.yml` 的 push 只觸發 `main`，推到備份分支（做法 B）**不會**觸發 CI。要事後 CI 必須先修改 workflow（例如加入備份分支的 push 觸發，屬 `.github/` 變更，本卡不做）或取得 dispatch 權限（目前 token 沒有 Actions 寫入權限，見 ISSUE-281）。這是做法 B 採用 P6 的額外前提，由 Q14 決定；P5（推遠端備份）不依賴它，可獨立交付與驗收。若做法 B 且 Q14 決定只備份、不跑事後 CI，則不做 P6，本節紅燈處理不適用（推送失敗的處理仍適用，見 5.1）。
- 紅燈時：通知使用者，附 commit SHA、失敗的檢查名稱與連結（完整純文字網址）；**預設不自動回退**，也不自動開修復卡。理由：自動回退是對 main 的破壞性動作，且 ISSUE-281 顯示 ubuntu 偶發失敗與改動無關，貿然回退會誤傷。
- 為降低誤判，通知時要先比對：本機 runner 對同一 SHA 是否已在對應平台通過；若是，標註「可能為偶發失敗（參考 ISSUE-281）」，建議先重新觸發一次，而不是回退。
- 是否在「連續紅燈」或「兩邊本機都過、遠端平台也紅」時提供一個**需使用者確認**的回退指令，列為未決問題（Q11）。任何回退都必須使用者明確授權，且以新 commit 反向（revert）進行，不改寫歷史。
- 事後紅燈期間，下一張卡可以照常 merge；但若新 commit 之前已有紅燈，通知中要註明「基準已有未解決的遠端紅燈」。

## 6. `protect-main` 目前限制與做法（**未決問題，不可假設規則會被修改**）

### 6.1 現況（依 `docs/ci.md`、`docs/merge-gates.md` 記錄；線上現行設定需再核對）

本 repo 的 GitHub ruleset `protect-main`：
- main 只能經 PR 更新；
- 兩個 CI 檢查（macOS、ubuntu）都通過；
- 分支必須與 main 同步（strict）；
- 不允許 force push；
- 沒有例外名單（2026-10-30 記為 active、無 bypass；2026-10-30 一次管理員直接 push 被拒）。

所以照現況「本機 merge 後直接推 main」會被 GitHub 拒絕。**本設計不假設這條規則會被修改**；以下做法都需要使用者決定，部分需要使用者自己在 GitHub 上動作。

### 6.2 可行做法與取捨

| 做法 | 內容 | 優點 | 缺點／風險 |
| --- | --- | --- | --- |
| A. 放寬規則 | 直接推 `main` 的**必要條件**：取得**涵蓋所有阻擋條件**的適用例外（PR 要求、必要 CI 檢查、與 main 同步、禁止 force push 等，例如在 ruleset 為特定身分加上涵蓋這些條件的例外），或調整**所有**會阻擋該推送的規則。只移除其中一項（例如只拿掉必要 CI 檢查或只拿掉 PR 要求）仍會被其餘規則擋下，不算可行。具體放寬哪些、是否值得，由使用者決定 | 與本設計的原貌最接近，main 在遠端與本機一致 | **削弱 main 的保護**，bridge 或其憑證被盜用就能直接改 main；規則由使用者修改，bridge 不改；與 `docs/merge-gates.md` 的「merge 入口」前提衝突，要重做稽核 |
| B. 改推別的分支 | 本機 merge 後推到備份分支（例如 `backup/main`），不推 `main` | 不碰 `protect-main`；遠端仍有備份；事後 CI **需先改 workflow 觸發條件或取得 dispatch 權限**（現行 push 只觸發 `main`，見 5.2） | 遠端 `main` 不再前進，GitHub 上的預設分支會過時；其他協作者與 GitHub PR 流程看到的是舊 main；需要定期用 PR 把備份分支帶回 main，等於又回到 PR 流程 |
| C. 只用於沒有這類規則的專案 | 本機流程只對沒有 main 保護規則的 repo 啟用；本 repo 維持現行 PR 流程 | 最保守；不改任何現有規則；各專案各自選擇 | 本 repo 得不到加速（本卡最想解決的痛點之一）；兩條流程並存要維護 |
| D. 本機 merge 後仍開 PR 但不等 CI | 本機測試通過後，bridge 推卡片分支並開 PR，由規則允許的條件 merge | 與現行規則相容 | 仍受「兩個檢查通過且與 main 同步」限制，無法不等 CI；等於沒有加速，只是多了本機預測試 |
| E. 只在本機 main 前進，遠端 main 由使用者定期用 PR 同步 | 本機 main 先行，使用者另開一個合併 PR（一次帶多張卡）過 protect-main | 不改規則；吞吐量高 | 本機與遠端 main 長期分岔；PR 會很大，review 與敏感路徑檢查不易；GitHub 上的歷史與本機不同（squash 後 SHA 不一致） |

**目前沒有推薦的決定**；若只能先選一個保守起點，C（只用於沒有保護規則的專案）不需要改任何規則；驗收對象須是**另一個已確認沒有此類規則的測試 repo**（`hdb-write-sandbox` 依 ISSUE-274 記錄設有 PR、必要 check 與 strict 規則，**不是**這種例子）。本 repo 要採用哪種，**交使用者決定**（Q1）。

## 7. 與 ISSUE-274、277、281 的關係

### 7.1 ISSUE-274

ISSUE-274（`REQ-20261216-issue274-loop-behind-main`，PR #507 已 merge，核心路徑 2026-12-16 已驗收）讓 `card loop --merge` 在唯一拒絕原因是 `BEHIND` 時，以 GitHub Update branch 同步、新 head 重跑 review 與 CI、再 merge，同一次 loop 最多同步 2 次。通知標題與同步上限兩項尚未實機驗收。

**關係：**
- **本機流程從根本避開落後 main**：一次只 merge 一張，merge 前先把最新本機 main 合進卡片分支再測，merge 期間 main 不變（第 1.1 點）。
- **仍走 GitHub PR 的專案**（沒有設定本機流程，或使用者選擇做法 C／D）**繼續使用 ISSUE-274 的自動同步**，行為不變。本設計不得移除或削弱它。
- 兩條流程共存時，同一個 repo 的同一張卡只能走其中一條，由政策檔是否設定 `local_merge` 決定，不由卡片或 agent 選擇。

### 7.2 ISSUE-277

worktree 從本機 HEAD 開分支且不先 `git fetch`（SPEC 明載的設計），本機 main 落後 GitHub 時 PR 一開出就落後。本機流程下「本機 main 是真相」，所以此問題在採用本機流程的 repo 上**變成無關**：卡片分支從本機 main 開始，merge 前再合入最新本機 main 即可。遠端歷史相容性不是整個本機流程的前提，依推送目的地分別判定：(1) **直接推遠端 `main`**（做法 A）：本機 main 必須是遠端 main 的後代（沒有分岔）；若遠端 main 被人用 PR 推進而本機沒有 pull，推送會被拒（5.1），停下通知、不強推。(2) **推備份分支**（做法 B、E）：只要求本機 main 是該備份分支遠端現值的後代；遠端 `main` 與本機 main 分岔是這兩種做法預期的狀態，不阻擋本機 merge。(3) **只在本機合併、不推遠端**：只以本機 main 為基準，不檢查遠端。ISSUE-277 的三個方向（fetch 後以 `origin/<預設分支>` 為基準、維持現狀加文件、落後時只警告）仍待使用者決定，本設計不替它決定。

### 7.3 ISSUE-281

GitHub CI 的 ubuntu 偶發失敗與 PR 改動無關，目前根因未確認。本機流程**不等遠端 CI**，所以不會被它卡住；但這不是修好它：偶發不穩定的測試在 `codex-pod`／`agy-pod` 上同樣可能出現。因此 4.2 預設不自動重跑，以免掩蓋；5.2 紅燈通知要註明可能為偶發。ISSUE-281 的調查仍需要獨立進行。

## 8. 與自動拆卡設計（`REQ-20261216-auto-split-design`）的關係

**現況：**2026-12-16 檢查本 repo，`REQ-20261216-auto-split-design` 的設計文件**尚不存在**（`docs/` 下找不到），本節只能就需求方向討論，細節須等該設計定稿後再核對。「執行憑證」一詞在 `SPEC.md` 與 `docs/known-issues.md` 也沒有現成定義，以下以「某個 commit 上的測試結果紀錄」代稱，待拆卡設計定義後再對齊。

- **merge 吞吐量：**子卡多時，GitHub PR 流程每張都要等 CI 與同步，吞吐量受限於 runner 與 PR 往返。本機流程一次一張、不等遠端，吞吐量取決於「單次 merge＝合入 main 後在各 runner 跑完整測試」的耗時（本 repo 完整測試約數分鐘，實際值待量測）。因為一次只 merge 一張，子卡仍是**序列**merge；若子卡很多，序列瓶頸會變成測試時間而不是 PR 往返。**一次只 merge 一張已決定（第 1.1 點），不提供批次 merge**；子卡多時本設計只談排隊與吞吐量。若日後要改成批次，須另行變更已決定的需求，不在本設計的未決清單內。
- **測試結果能否沿用：**子卡自己的任務內 verify 結果綁的是子卡分支的版本；本機流程的測試結果綁的是合入最新 main 後的候選 commit `C`。兩者**不是同一個 SHA，不能互相沿用**。每張子卡 merge 前仍須在 `C` 上完整測一次；原因是前一張子卡 merge 後 main 已變。若拆卡設計要把子卡的測試結果當成憑證，該憑證必須綁 SHA，且只在 SHA 完全相同時才可沿用（例如父卡合併後沒有再變動時）。
- **敏感路徑與 review：**拆卡後每張子卡各自檢查敏感路徑、各自需要不同 agent review；本機流程不改這點。拆卡造成的「單張改動變小」有利於 review，但不得因此減少測試。

## 9. 去識別化（推遠端的內容與紀錄）

推到遠端的 commit、備份分支、事件紀錄與通知內容，都適用 `AGENTS.md` 的去識別化規則（repo 是公開的，一旦推上去無法自行清除）：

- 不得出現 IP（含私有與 VPN 網段）、主機名稱、內部網域、個人帳號與 email、家目錄絕對路徑、實際部署配置、Discord thread／channel／使用者 id、token 與任何祕密。
- **審核時機在建立候選 commit `C` 之前**（`AGENTS.md` 要求每次 commit 前審核，不能先建立、先更新 main 再補）：本機流程由 bridge 產生 merge commit，建立 `C` 之前就要確認將使用的作者與 committer 是 GitHub noreply 信箱，不是本機帳號加主機名；不符就**不建立 `C`**並通知。此項從 P2 起就要做並驗收（P2 的 dry-run 也會建立候選 commit `C`），不是 P3 或推遠端時才做。
- 事件紀錄與通知只寫 machine id（例如 `codex-pod`、`agy-pod`、`local`）、受測 SHA、結果數字與耗時；runner 的輸出尾端摘要在寫入紀錄或推送前要過濾家目錄路徑與主機名。
- **內容審核同樣在建立 `C` 之前**：對本次 merge 會新增的行、commit 訊息與作者／committer 做審核（涵蓋本次合併產生的內容），偵測到可疑樣式時**不建立 `C`、不更新 main 並通知**，而不是自動改寫。自動掃描只是輔助，仍須人工判斷；推遠端前再檢查一次。自動掃描的範圍與嚴格度待使用者確認（Q13），但「審核在建立 `C` 之前完成、涵蓋作者與訊息」不屬於未決。
- **推送前複查要涵蓋「首次公開」的所有 commit，不只候選 `C`。**採 merge commit 時，備份推送會把遠端尚未持有的卡片分支歷史一併公開；較早提交中的識別資訊即使已在 `C` 的新增行移除，仍會隨歷史公開。因此推送前要列出本次推送會讓遠端首次取得的每一筆 commit（例如 `git rev-list <C> --not <遠端已有的 ref>`），逐筆複查其新增行、訊息、作者與 committer（須為 GitHub noreply 信箱）；任何一筆命中就**不推送**並通知，不自動改寫歷史。這項複查與建立 `C` 前的審核分開做，不能互相取代。
- 若發現已推出的識別資訊：停下並回報使用者，不自行 force push 或改寫歷史；祕密要先作廢重發。

## 10. 分階段實作計畫（每階段可單獨成卡、單獨 merge）

所有階段都尚未開始。**先後順序（開工限制）：Q1 未決前，只做 P0、P1、P2（P2 為 dry-run，不更新 main）。P3 起要等 Q1 決定後才開始。**

**測試 repo 限制的適用階段：**P3、P4 會在本機更新 main 但不推遠端（P3 `remote_backup: false`，P4 只增加 runner），驗收須用已確認沒有 main 保護規則的測試 repo，或不影響本 repo main 的方式（例如拋棄式 clone）。P5 起才推遠端，推送目的地依 Q1 選定的做法決定（放寬規則後推 main、推備份分支，或只用於沒有此規則的專案）。P7 依 Q1、Q2 決定，不受測試 repo 限制約束。

| 階段 | 內容 | 驗收方式 |
| --- | --- | --- |
| P0 | 使用者決定第 11 節 Q1～Q4（至少 `protect-main` 做法與設定放哪裡）。**無程式。** | 使用者的決定寫進本文件與 `docs/known-issues.md`，標明日期 |
| P1 | 政策檔新增 `local_merge` 區塊的**解析與驗證**（只解析，不執行）：欄位檢查、機器 id 檢查、不合法時不啟用；`card policy` 能顯示解析結果。 | 單元測試覆蓋合法／不合法／缺欄位／機器不存在／符號連結等；現有政策檔（沒有此區塊）行為不變的回歸測試；`npm test` 全過 |
| P2 | 乾淨 worktree 的候選 commit 建立與**本機 runner** 測試（只跑 `local`），結果綁 SHA；merge 鎖與事件紀錄；失敗只清理暫時 worktree。**建立 `C` 前的去識別化守門（作者／committer、訊息、新增行）從本階段起納入。先不改 main。**（dry-run 模式） | 單元測試（衝突、測試失敗、鎖被占用、陳舊鎖、main 被動過、作者／committer 不是 noreply 信箱或新增行含識別資訊時不建立 `C`）；在測試 repo 實機 dry-run，確認 main 與工作目錄完全未動、事件與 SHA 正確 |
| P3 | **本機 merge 實際前進 main**（原子 ref 更新）＋守門：L2、對 `C` 的獨立 review 綁 SHA、敏感路徑停下、一次一張、（建立 `C` 前的去識別化審核沿用 P2）；`C` 須取得 pass 且無 medium 以上未解 finding；`remote_backup: false`。**只允許「完整測試矩陣只需要本機」的專案**：設定要求尚未支援的 runner（例如遠端 pod）時必須拒絕更新 main，不得只跑部分測試；待 P4 補上遠端與多 runner 後才放行該類專案。驗收須用已確認沒有 main 保護規則的測試 repo，或不影響本 repo main 的方式（不推遠端）。**需 Q1 已決定後才可開始。** | 測試 repo 實機：一張非敏感卡自動 merge；一張敏感卡被擋；一張測試失敗卡被擋且 main 不變；兩張同時 ready 只有一張 merge；本機 main SHA 等於測過、審查過的 `C`；連續合併兩張卡且 main 已在主工作樹簽出：第一張合併後，在簽出 main 的工作樹內分別驗證 `git diff --cached C` 為空（index 對應 `C`）與 `git diff C` 為空（工作樹檔案對應 `C`），第二張確實完成合併並產生新的 `C`；簽出 main 的工作樹有未提交修改時拒絕開始且不改動 main；設定含遠端 runner 的專案被拒絕更新 main 且 main 不變；審查守門的拒絕案例：`C` 沒有獨立審查、只有舊 SHA（不是 `C`）的 pass、或仍有 medium 以上未解 finding 時，各自被拒絕且 main 不變 |
| P4 | **遠端 runner**（`codex-pod`／`agy-pod`）：快照送出、驗證 HEAD／tree、回報、結果綁 SHA；多 runner 平行、全過才 merge；放行 P3 拒絕的、需要遠端或多 runner 的專案。 | 單元測試（SHA 不符、逾時、格式錯誤、其中一個失敗）；實機：兩個 runner 都過才 merge、一邊失敗不 merge；遠端無任何 GitHub 憑證的檢查 |
| P5 | **推遠端備份**（依 Q1 的決定；可獨立交付與驗收，不以事後 CI 可觸發或 dispatch 權限為前提）與推送失敗處理、推送前的去識別化複查（建立 `C` 前的審核已在 P2）。 | 單元測試（推送前複查命中時拒絕推送、推送被拒時通知且 main 不回退）；測試 repo 實機：推送成功、被拒兩條路徑；紀錄無識別資訊的人工審核 |
| P6 | **事後遠端 CI 紅燈處理**：偵測、通知（含完整純文字網址）、偶發註記；不自動回退。**通用前提：所選的推送目的地已可觸發事後 CI。**做法 A（獲准直接推 `main`）：現行 workflow 已對 `main` 的 push 觸發，P6 可直接適用。做法 B（推備份分支）：現行 push 只觸發 `main`，須先依 Q14 改 workflow 或取得 dispatch 權限；Q14 決定只備份則不做 P6。P5 的推送失敗處理照常驗收。 | 單元測試（紅燈、綠燈、查不到）；實機（僅在事後 CI 已可觸發時）：製造一次紅燈確認通知與不回退 |
| P7 | 依 Q1、Q2 的決定執行：若 Q2 決定在本 repo 啟用，則本 repo（兩個 runner）啟用與實機驗收；若 Q2 決定不啟用，本 repo 維持 PR 流程，P7 不必在本 repo 驗收。另含與 ISSUE-274 自動同步並存的回歸；更新 `SPEC.md`、`README`、`docs/known-issues.md`。 | 啟用時：本 repo 實機端到端一次；ISSUE-274 路徑（未設定本機流程的專案）回歸通過；文件與 issue 狀態一致 |

注意：單元測試與 build 通過**不等於** Discord／Herdr／遠端機器端到端驗收通過，各階段實機驗收要分別記錄日期與環境，依 `AGENTS.md` 的狀態用語。

## 11. 未決問題（交使用者決定）

| 編號 | 問題 | 選項與備註 |
| --- | --- | --- |
| **Q1** | **`protect-main` 怎麼處理？**（必決） | 見第 6.2 節：A 放寬規則、B 改推備份分支、C 只用於沒有此規則的專案、D 仍開 PR、E 定期用 PR 同步。**不得假設規則會被修改。**(a) 開工限制：決定前只做 P0～P2；P3 起等 Q1 決定。(b) 測試 repo 限制：P3、P4 在本機更新 main，驗收須用已確認沒有 main 保護規則的測試 repo 或不影響本 repo main 的方式；P5 起才推遠端。(c) P5 的推送目的地依 Q1 選定的做法決定。若選 B，P5 可獨立交付；P6 的通用前提是目的地已可觸發事後 CI：做法 A 直接適用，做法 B 才取決於 Q14。P7 依 Q1、Q2 的決定執行，不受 (b) 約束。 |
| Q2 | 本機流程要不要啟用在本 repo？ | 取決於 Q1；若 Q1 選 C 或 Q2 決定不啟用，本 repo 維持現行 PR 流程，P7 不必在本 repo 驗收；決定啟用才在本 repo 驗收 P7 |
| Q3 | 用「與 L0／L1／L2 正交的選項」（本文提案）還是新增 `L3` 等級？ | 正交選項較不影響既有判斷；新等級較直觀但改動所有檢查等級的地方 |
| Q4 | 設定放 `policy.yml` 新區塊，還是獨立檔案？ | 放同檔共用安全規則（路徑、權限、大小上限）；獨立檔案則要重做一套 |
| Q5 | 遠端 runner 的 bundle 大小上限（目前 50 MiB）是否足夠？ | 需量測；不足時是否允許傳輸方式改變 |
| Q6 | 如何維持政策檔 `command` 與 `.github/workflows/ci.yml` 一致？（「一致」本身是已決定的驗收條件，不在未決範圍） | 例如：每次 merge 前比對並在不一致時拒絕；或其他可驗證的機制。不可選「允許政策漏掉 CI 步驟仍合併」 |
| Q7 | 候選 commit `C` 的審查範圍與方式？（已定：`C` 必須由不同於作者的已知 session 審查、取得 pass 且無 medium 以上未解 finding、更新 main 前比對 SHA；未決的只有審查範圍與方式） | 審整個 `C` 相對 `main_before` 的 diff，或只審 `C` 相對卡片 head 多出的內容；不可沿用前一個 head 的結果，採差量審查也不得降低 pass／無未解 finding 的條件 |
| Q8 | main 前進採 ff-only 的 merge commit，還是 squash？ | 影響歷史形狀與 `merged` 事件的「方式」推斷 |
| Q9 | 同一 SHA 的測試失敗，允許重跑一次嗎？ | 預設不允許；允許則要記錄兩次結果，避免掩蓋不穩定測試 |
| Q10 | 推遠端失敗是否自動重試、最多幾次？ | 預設 0 |
| Q11 | 事後紅燈要不要提供需確認的 revert 指令？ | 預設只通知 |
| Q12 | 子卡多時的排隊順序與吞吐量量測方式？（批次 merge 不在選項內：一次只 merge 一張已決定） | 排隊順序（先進先出或依優先序）；單張 merge 耗時的量測 |
| Q13 | 去識別化自動掃描的範圍與嚴格度？（審核在建立 `C` 前完成已決定） | 只查作者與訊息，或也掃新增行（命中需人工判斷） |
| Q14 | 做法 B 要不要事後 CI？（僅限做法 B；做法 A 已有 `main` push 觸發，不需此決策） | 要則做 P6，額外前提是先修改 `.github/workflows/ci.yml` 的觸發條件或取得 dispatch 權限（不是 P5 的前提）；不要則只當備份，無事後檢查，不做 P6，P5 的推送失敗處理（5.1）照常驗收 |

### 11.1 實作卡要細化的步驟細節（不是方向問題）

設計審查最後兩輪提出、本文件尚未定案的步驟細節。使用者 2026-12-16 決定：設計文件只定方向與驗收條件，下列細節留給 P3 起的實作卡寫清楚並以測試證明，不在本文件繼續修訂。

| 編號 | 細節 | 實作卡要定清楚的 |
| --- | --- | --- |
| D1 | 第 3.3 節步驟 2 用到的 `main_before` 與 `C` 要到步驟 3、4 才取得 | 先固定基準（`main_before`），候選 `C` 建立後才做覆蓋風險檢查 |
| D2 | 更新 main ref 後，已簽出 main 的 index 與工作樹怎麼同步 | 相對 `main_before` 檢查同步前的 index 與工作樹是否乾淨；不能只按新的 HEAD 判斷乾淨而跳過同步 |
| D3 | 成功路徑上的 SHA 回讀、`local_merge_done` 事件、工作樹同步、推送、清理與解鎖的先後順序 | 第 3.3、3.4、3.5 節統一成同一個順序 |
| D4 | 備份推送是選用的 | 推送與 `remote_push_result` 只在啟用備份時執行；推送失敗後仍須清理並解鎖（第 5.1 節） |

## 12. 驗證與文件狀態

- 本文件為設計文件，**未實作任何程式**；沒有跑測試、沒有改設定、沒有 commit、沒有推送、沒有重啟、沒有 GitHub 存取。
- 第 6.1 節對 `protect-main` 的描述取自 `docs/ci.md`、`docs/merge-gates.md` 與卡片內容的記錄，**現行線上設定未在本次核對**。
- `REQ-20261216-auto-split-design` 文件在本 repo 尚不存在（2026-12-16），第 8 節待該設計定稿後重新核對。
- 本文件撰寫時已依 `AGENTS.md` 去識別化規則檢查：不含 IP、主機名、個人帳號與家目錄路徑；`codex-pod`、`agy-pod`、`hdb-write-sandbox` 為 repo 已公開的 machine id 與 repo 名稱。
