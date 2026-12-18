# 自動拆卡設計：只給功能方向，由 Planner 拆成子卡，核准一次後自動做到全部 merge

更新日期：2026-12-18。需求卡：`REQ-20261216-auto-split-design`。

> **狀態：規劃，尚未實作。** 本文件只是設計提案。下文所有「母卡」「`parent`／`depends_on` 欄位」「核准指令」「Planner 拆卡」「整體驗收」「執行憑證」「平行執行」「租約」「ledger」「上限設定」都**目前不存在**，不可使用，也不可當成已有能力。目前實際可用的仍是單卡流程：`card` 指令、單卡 autopick（一次一張、依 `created` 與 `id` 排序）、`card loop --merge`、敏感路徑守門（見 `SPEC.md`）。
>
> 本文件分四種內容，請分開閱讀：
> - **使用者已決定（2026-12-16）**：第 1 節的 9 項方向。
> - **設計提案**：第 2 至 11 節的細節（欄位名稱、數值、格式、階段切分），是本文作者的建議，**尚未經使用者確認**。
> - **未決問題**：第 12 節，待使用者決定。
> - **實作前必須解決的設計缺口**：第 12.1 節（G1～G9）。本文**尚未解決**這些缺口，相關各節的設計在缺口解決前不完整；對應階段開實作卡之前，必須先補上解法並經 review。

## 0. 目標與範圍

**目標：**使用者只寫「功能方向」與「完成定義（Definition of Done，DoD）」；由 Planner Agent 讀程式碼拆成多張子卡；使用者**核准一次**整份計畫後，bridge 依依賴順序自動把子卡做到 merge；全部 merge 後對照 DoD 做整體驗收，沒過就補卡。

**不做的事：**不放寬任何守門（第 1 節第 7 點）；不部署、不重啟、不代替使用者驗收；本卡只寫文件，不改 `src/`、`test/`、`scripts/`。

## 0.1 背景與前置條件

- **現況：**一張卡一個需求，使用者要自己把大需求拆成小卡、逐張寫驗收條件並放行。autopick 一次只撿一張 `ready` 的卡，前一張走到 merge（或停下）才撿下一張。`card loop --merge` 在 CI 與 review 都過後自動 merge（非敏感路徑、政策為 L2）。
- **前置條件（硬性）：**`REQ-20261216-issue274-loop-behind-main`（ISSUE-274，PR 落後 main 時自動同步）必須先 merge。**前置條件 ISSUE-274 核心路徑已於 2026-12-16 合併並驗收（已滿足）；其餘細節（通知標題寫分支落後、同一次 loop 最多同步 2 次）尚待實機驗收，追蹤見 `docs/known-issues.md`。**子卡一多，每張子卡 merge 都會讓 main 前進，下一張子卡的 PR 就落後；沒有自動同步，loop 會一直停在「落後 main」。本設計**依賴該修正，不重做它**。既有的 review 最多 3 輪、branch sync 最多 2 次維持不變（第 7 節）。
- **verify 與 PR head 的兩階段綁定：**現行 `src/coding-workflow.ts` 在 `card commit`／`card pr` 之前執行 task 內 `review` 與 `verify`，並要求兩者綁定同一 `versionFingerprint`，但**現行規則並未普遍強制 `review` 必須等 `verify` 成功後才派送**（Lead 可平行排程或先 review 再 verify）。「verify 經機器核對通過後才派送 review」是**本設計（Phase 2）新增的守門**，不是現行行為。verify 在開 PR 之前無法比對 PR head。本設計把綁定分兩階段（細節見第 8.6 節）：開 PR 前綁 bridge 擷取的本機工作樹版本指紋；開 PR 後綁 PR head SHA，head 一變即失效重驗。
- **與現行守門的關係：**拆卡與核准只決定「哪些卡、什麼順序」，每張子卡沿用既有單卡核心步驟（隔離 worktree → coding 實作與驗證／審查 → `card commit` → `card pr` → `card loop --merge`），並於 Phase 2 疊加「verify 經機器核對通過後才派送 review」的新守門（第 8 節）；既有的敏感路徑不自動 merge、失敗只通知不硬做等守門一字不改。

## 1. 使用者 2026-12-16 已決定的 9 項方向

以下是已決定的方向；細節設計屬提案，見後續各節。

1. **母卡：**使用者只寫功能方向和完成定義（DoD）。
2. **拆卡：**Planner Agent 讀程式碼，產出子卡，每張附**驗收條件（reviewer 能從 diff 判斷）**、**預計改動的檔案**、`depends_on`。**Planner 要用與寫程式不同種類的 Agent。**
3. **核准一次就放手跑：**子卡先全是 `draft`；使用者在**母卡**上核准一次整份計畫後，就自動執行，**不需要每張子卡再點頭**。
4. **依賴：**autopick 只撿 `depends_on` 都已 merge 的子卡，照現有流程做到 merge。
5. **收尾：**子卡全 merge 後，對照母卡 DoD 跑一次整體驗收；沒過就補卡，回到第 3 步再核准一次。
6. **上限：**每張母卡的子卡數、補卡輪數都有上限，超過就停下問使用者。
7. **守門照舊：**敏感路徑不自動 merge、失敗只通知不硬做，**不因為計畫已核准而放寬**。
8. **執行憑證：**Worker 回報必附執行的指令、結束碼、產出檔路徑；verify 先由機器核對檔案存在、結束碼為 0，對不上標「未驗證」、不進 review。補充：驗收條件能由程式判定就由程式判定，判定不了標 UNVERIFIED；測試全略過、零測試、只有 build 成功一律 UNVERIFIED；CI 摘要帶 commit SHA 並對應 PR head；verify 的 fingerprint 也要對應 PR head。（第 8 節）
9. **併發控制（後續階段）：**之後若讓無依賴的子卡平行跑，用單一全域容量上限加每張母卡委派上限；上限分三層（總數、同時存在、正在執行）；子卡執行用租約（lease）；批次佇列要持久化且 bridge 重啟後可恢復；有防重複派送的 ledger。成本高，排在第 8 點之後；**第一階段維持一次一張。**（第 9 節）

> 「核准一次就放手跑」的意思：核准的對象是**整份計畫**（母卡 DoD、子卡清單、每張子卡內容與依賴）。核准後（待 Phase 4 守門就緒，見第 4.2 節）每張子卡自動進入可被撿卡的狀態，不再有逐卡的人工放行。**這不代表放寬任何守門**：敏感路徑仍要人工 merge、失敗仍只通知。

## 2. 卡片格式新增欄位與既有相容性（提案）

### 2.1 現行格式事實

依 `src/card.ts`：
- 已有 `links.parent`（值須符合 `ID_PATTERN`：`^(REQ|TKT)-\d{8}-[a-z0-9][a-z0-9-]{1,40}$`）。
- 頂層鍵由 `KNOWN_KEYS` 白名單控管，**未知鍵直接拒絕**；`status` 須在 `CARD_STATUSES`（`draft`、`discussing`、`refined`、`recorded`、`ready`、`in_progress`、`done`、`cancelled`）內。
- frontmatter 是受限子集（不引入 YAML 套件），frontmatter 上限 8 KiB；整檔上限預設 512 KiB（匯入），bridge 自管營運卡片最大 1 MiB。
- `src/card-serialize.ts` 負責序列化，並有往返（parse → serialize → parse）一致性檢查。
- `scripts/herdr-card-check` 對單檔做驗證。

### 2.2 新增欄位（提案）

| 欄位 | 位置 | 說明 |
| --- | --- | --- |
| `split` | 頂層新鍵 | 計畫角色標記，允許值 `parent`（母卡）或 `child`（自動拆卡子卡）。僅作標記；是否視為一般卡須同時核對 state 目錄計畫快照（見下文 fail-closed 規則）。 |
| `parent` | 子卡 | 指向母卡 id（`ID_PATTERN`），沿用 `links.parent`（見下）。 |
| `depends_on` | 子卡 | inline 陣列，例如 `depends_on: [REQ-20261218-api-schema, REQ-20261218-api-client]`。 |
| `plan_state` | 母卡 | `planning`／`awaiting_approval`／`approved`／`invalidated`／`executing`／`verifying`／`needs_user`／`completed`。 |
| `plan_round` | 母卡 | 拆卡／補卡輪數，從 1 起算。 |
| `plan_hash` | 母卡 | 已核准計畫的雜湊（第 3 節），核准後才有。 |

**`parent` 的取捨：**
- 方案 A（建議）：**沿用 `links.parent`**，不新增頂層 `parent`。理由：欄位已存在且已有驗證與往返測試；不用改 `KNOWN_KEYS`；舊卡行為不變。缺點：`links` 是外部連結語意，把「計畫結構」放進去略不直觀。
- 方案 B：新增頂層 `parent`，並與 `links.parent` 並存。缺點：兩處可寫同一事實，須規定衝突時以誰為準，且 `herdr-card-check` 要多一條一致性檢查。
- 建議採 A；若使用者偏好 B，則 B 為主、`links.parent` 僅允許與其相同（列為未決問題 Q4）。

**自動拆卡子卡的辨識（重要，fail-closed 規則）：**既有一般卡本來就可以有 `links.parent`（與自動拆卡無關），所以**不可單靠「有沒有 `links.parent`」辨識子卡**。bridge 同時看兩個訊號：A＝卡片帶 `split: child`；B＝該卡在 `<stateDirectory>/plans/` 的**任何現行或歷史快照（含待核准、有效核准、已失效、舊版 revision）或只增不減的 `members.json` 歷史成員紀錄**（第 3.2 節）中存在成員紀錄。需區分「**有快照成員紀錄**」（訊號 B，只看是否列名）與「**快照有效且成員一致才可放行**」（放行條件）。判定規則如下，**只有「A、B 皆無」才走一般佇列；只要 A 或 B 任一存在，一律不得回落一般佇列**：

1. **兩種訊號皆無**（無 `split` 欄位**且**不在任何現行或歷史快照、`members.json` 內，含原本已有 `links.parent` 的既有一般卡）：走既有一般佇列，解析、`card-check` 與 `pickNext` 行為完全不變，不套用依賴、核准或漂移過濾。
2. **可放行（進自動拆卡依賴排程）**：必須同時滿足卡片帶 `split: child`、所屬母卡存在**有效核准**快照且該卡在其成員清單內，並通過未漂移與 `depends_on` 皆已 merge 檢查；受核准、漂移、`depends_on` 守門控管。
3. **其餘皆 fail-closed 停止派送、絕不落入一般佇列：**
   - (i) 有 `split: child` 但無快照紀錄，或所屬快照尚未核准／已失效（含被私自加標記）⇒ 拒絕撿卡、停止派送。
   - (ii) 在**任何**現行或歷史快照（含有效核准、已失效、舊版 revision）或 `members.json` 有成員紀錄，但卡片缺少或被改動 `split: child` 標記 ⇒ 視為異常，**立即停止派送**（絕不落入一般佇列）。**只有屬於「當前有效核准版本」的成員**缺少或被改動 `split: child`，才觸發該當前有效版本的計畫失效與通知（第 3.3 節）；若**僅歷史列名**（舊版 revision、已失效快照或 `members.json`）而不屬於當前有效核准版本，只拒絕該卡派送（不回落一般佇列），**不使當前有效核准版本失效**。因此「快照失效後再移除 `split: child`」仍因存在快照成員紀錄而 fail-closed，不會被當成兩種訊號皆無。

母卡 `split: parent` 亦**不進入**一般單卡 coding autopick 佇列。卡片上的 `split` 欄位只是標記，**不可信**（任何可寫卡片的 Agent 都能寫），真正的成員資格以快照為準；正因如此，不一致時不能退回「當成一般卡」，否則移除標記就能繞過守門。

**`depends_on` 規則：**
- 格式：inline 陣列，每個元素須符合 `ID_PATTERN`；
- 去重（重複元素拒絕，不靜默合併）；
- **禁止自依賴**（元素不得等於自己的 id）；
- 單卡 `depends_on` 長度上限（建議 5）；
- 只允許依賴**同一母卡的兄弟子卡**（跨母卡引用視為錯誤，第 4.5 節）。

### 2.3 核准紀錄不放在卡片 frontmatter

核准者、時間與計畫快照**不寫進卡片欄位**（避免任何可寫卡片的 Agent 偽造核准），放在流程紀錄事件與 state 目錄（第 3 節）。卡片上只留 `plan_state`、`plan_round`、`plan_hash` 供顯示，**bridge 以 state 目錄的快照為準，卡片欄位不可信**。

### 2.4 向後相容

- 無新欄位的既有卡片，其解析、序列化與往返檢查與現在**完全相同**（新欄位皆為選用）；至於 **autopick 行為與現在完全相同，嚴格限定在 A、B 兩種訊號皆無的卡片**（無 `split` 欄位、且未曾出現在 `<stateDirectory>/plans/` 任何快照或歷史成員紀錄中，含原本已有 `links.parent` 的既有一般卡）；只要存在 A 或 B 任一訊號而不可放行，即依第 2.2 節規則 fail-closed 停止派送。
- 新鍵加入 `KNOWN_KEYS` 與解析器；解析結果新增選用屬性，不影響既有呼叫端。
- 新增欄位後 frontmatter 仍受 8 KiB 上限；`depends_on` 長度上限確保不撐爆。
- `scripts/herdr-card-check`：
  - **單檔檢查：**新欄位格式（`ID_PATTERN`、去重、禁自依賴、長度）；`split: parent` 的卡不得有 `parent`；`split: child` 的卡必須有 `parent`；有 `depends_on` 的卡必須是 `split: child`。只有 `links.parent` 而沒有 `split` 的既有一般卡不套用以上子卡規則。
  - **跨檔檢查（新增，僅在有子卡存在時啟動）：**依賴目標存在、同母卡、無環（第 4.5 節）；沒有任何 `split` 欄位的目錄，跨檔檢查不啟動、輸出與現在相同。
  - 既有 `WARN`（`ready` 卡缺 `notify`）維持。母卡與子卡都要填 `notify`。

## 3. 核准方式、核准紀錄與核准後變更處理（提案）

### 3.1 核准指令與權限守門

> 尚未解決的缺口：G7（核准來源無法排除 Agent），見第 12.1 節。

- **指令（提案）：**Discord `card approve-plan <母卡 id>` 與 console 對應指令。核准前 bridge 先顯示計畫摘要：DoD、子卡清單（標題、依賴、預計改動檔案、是否預判碰敏感路徑、**每張子卡實際會執行的專案（`project`／`projects` 解析結果）與目標分支**）、上限使用量、`plan_hash`；核准時須帶 `plan_hash` 前綴（或在摘要訊息上確認），避免核准的內容與看到的不同。
- **權限：**只有「互動 console」或「通過白名單的**非 bot 真人**（Discord）」能核准。**任何 Agent（含 Lead、Planner、Worker、reviewer）都不能核准**；Agent 若嘗試改卡片欄位、呼叫核准指令或在輸出中夾帶標記，一律無效。bridge 以訊息來源（不是內容文字）判定。
- 核准前的 preflight：每張子卡通過 `card-check` 單檔檢查；依賴圖無環、無缺失目標；子卡數與依賴深度在上限內（第 7 節）；每張子卡有 `notify`（由母卡繼承）；子卡數 ≥ 1。任何一項失敗就拒絕核准並說明原因。
- **Phase 3 核准不放行子卡：**核准在 Phase 3 只負責寫入核准事件與 state 快照，**不把子卡轉成 `ready`**；子卡保留 `draft`，以快照標記「已核准」，**不進入現行 `pickNext` 佇列**。直到 Phase 4 在 autopick 實作依賴與漂移過濾守門後，才啟用核准後的自動放行（第 4.2 節、第 10 節）。
- **強制隔離鏈（Phase 1 → Phase 3 → Phase 4，不能只靠核准指令不寫 `ready`）：**解析器一旦接受 `split` 欄位，若有人經既有狀態編輯路徑（例如 `card-board` 按 `r`）或直接改卡片檔把帶 `split` 的卡改成 `ready`，未辨識 `split` 的現行 `pickNext` 仍會撿走。所以**首次封堵在 Phase 1**（`pickNext` 一律跳過帶 `split` 標記的卡、既有狀態編輯入口對帶 `split` 的卡拒絕轉 `ready`）；Phase 3 引入快照與 `members.json` 後把兩道守門擴充至涵蓋列於任一歷史／現行快照或 `members.json` 的卡片（移除 `split` 標記也同樣擋下）；Phase 4 由完整守門接管放行。細節見第 4.2 節。

### 3.2 核准紀錄存放

> 尚未解決的缺口：G3（啟動檢查範圍）、G4（功能方向未納入核准綁定）、G5（多目標綁定），見第 12.1 節。

1. **母卡流程紀錄新增事件（提案）：**`plan_approved`（approver 類型：`discord-user`／`console`，不記 Discord ID 以外的敏感資料；時間；`plan_round`；`plan_hash`）、`plan_invalidated`、`plan_completed`。事件沿用 `src/card-events.ts` 的建構與去敏規則。
2. **state 目錄持久化計畫快照**（`<stateDirectory>/plans/<母卡 id>/round-<n>-rev-<m>.json`，提案）：含 DoD 全文雜湊、`planHash`、每張子卡的**指紋**（標題、描述、驗收條件、預計改動檔案、`depends_on`、角色設定的雜湊，以及**實際執行專案與目標分支**：`project`、`projects`、目標 base 分支與解析後的專案 repo 身分）、子卡清單與順序、核准時間與核准者類型。檔案原子寫入、權限僅本機使用者，**不進 git**（與 ADR-0002「營運資料放 state 目錄」一致）。**不可變寫入與歷史成員保留（避免同輪重新核准覆寫而失去 A、B 訊號）：**
   - (a) 快照檔名同時含輪次與修訂版號：`round-<n>-rev-<m>.json`，**不可變、永不覆寫、永不刪除舊版**。
   - (b) **待核准階段即落盤：**Planner 產出子卡時，立即寫入狀態為 `awaiting_approval` 的初始快照（`round-<n>-rev-0.json`），並同步把子卡 id 寫入**只增不減（append-only）的歷史成員索引** `<stateDirectory>/plans/<母卡 id>/members.json`。
   - (b2) **發布順序：先持久化成員紀錄，再公開子卡：**Planner 產出子卡時，順序固定為 ① 寫入初始快照與 `members.json`（含 fsync／原子改名完成）→ ② 才把子卡檔寫進掃描目錄。若子卡先出現、成員紀錄尚未落盤時 bridge 中斷，該卡之後被移除 `split` 標記改為 `ready`，兩個辨識訊號（`split` 標記、成員紀錄）皆無，會落入一般佇列。反向（成員先寫、子卡未出現）只會留下無對應檔案的成員，無害，重啟後可清理或重新發布。啟動時若發現掃描目錄有帶 `parent` 的子卡但不在 `members.json`，視為異常：拒絕撿取並通知。驗收須測「步驟 ① 與 ② 之間重啟」「子卡出現但成員紀錄缺漏」兩個情境。
   - (c) **核准、同輪重新核准（`plan_revision` 遞增）或補卡（`plan_round` 遞增）：**一律寫入新的不可變快照檔（`round-<n>-rev-<m>.json`），並把新增成員併入 `members.json`；**先前曾列入的子卡 id 永久保留於舊版快照與 `members.json`，絕不移除或覆寫**（即使該子卡在同輪新 revision 被移出計畫清單亦然）。
3. `planHash` ＝ DoD 與全部子卡指紋，以固定順序序列化後的雜湊。**專案綁定：**指紋納入 `project`／`projects` 與目標分支，核准後若這些欄位被改寫（可能把同一計畫派到另一個已啟用的 repo），視同內容被改動而觸發漂移失效（3.3）；autopick **派送前**須再次核對子卡解析出的專案與目標分支等於快照所綁定者，不符就不派送（fail-closed）並通知。

### 3.3 核准後變更（漂移偵測與失效）

bridge 在**每次撿卡前**與每次子卡完成後，重算母卡 DoD 與各子卡指紋，與快照比對：

| 變更 | 處理 |
| --- | --- |
| 母卡 DoD 被改 | 計畫失效（`plan_state: invalidated`） |
| 未執行子卡的內容、驗收條件、預計檔案或 `depends_on` 被改 | 計畫失效 |
| 子卡清單增減（含被取消、被新增） | 計畫失效 |
| 子卡在任何現行或歷史快照（含舊版 revision）或 `members.json` 有成員紀錄，卻缺少或被改動 `split: child` 標記；或卡片僅自行加上 `split: child` 但無快照／`members.json` 紀錄或快照未核准／已失效 | **fail-closed（第 2.2 節 fail-closed 規則）：**立即停止派送、絕不落入一般佇列。前者再分兩種：(a) 該卡屬於**當前有效核准版本**的成員但缺少或被改動 `split: child` ⇒ 視為計畫漂移，觸發**該當前有效核准版本**的計畫失效與通知；(b) 該卡**僅存在於歷史紀錄**（舊版 revision、已失效快照或 `members.json` 歷史成員）而不屬於當前有效核准版本 ⇒ **只拒絕該卡派送（絕不落入一般佇列），不使當前有效核准的新版本計畫失效**。後者（僅自行加上 `split: child` 而不在有效核准版本內）同樣只拒絕該卡派送，不使當前有效版本失效 |
| 已 merge 子卡被改 | 不視為漂移（歷史事實，只記錄） |
| 僅 `status`、`updated`、流程紀錄等 bridge 自己寫的欄位變動 | 不算漂移（不納入指紋） |

**失效後：**
- 對**未執行**的子卡立即**停止自動撿卡**，並通知使用者「計畫已變更，請重新核准」（附差異摘要）。
- **正在執行**的子卡讓它走完當前步驟後停在下一個安全點（不強制中斷 PR 或已推送的分支），不繼續 merge 以外的新工作；merge 是否放行見未決問題 Q5。
- **已 merge 子卡不受影響**，不回滾、不重做。
- 使用者重新核准後寫入新的不可變快照（`plan_round` 不變，`plan_revision` 遞增，檔名 `round-<n>-rev-<m>.json`，舊版保留不覆寫；成員併入只增不減的 `members.json`，被移出清單的舊成員仍保留成員紀錄，見第 3.2 節），已 merge 的子卡指紋沿用，只對剩餘子卡生效。

## 4. autopick 選卡規則（提案）

### 4.1 現況

`src/autopick.ts` 的 `pickNext`：在 `ready` 的卡中，依 `created` 再依 `id` 排序，**一次一張**，並排除 skip 集合（已失敗或已處理過的卡）。前一張走到 merge 或停下才撿下一張。

### 4.2 新增過濾條件

對**屬於某母卡的子卡**，在現有條件之外，另需同時滿足：
1. 母卡 `plan_state` 為 `approved`／`executing`；
2. 計畫**未漂移**（第 3.3 節）；
3. `depends_on` 全部「**已 merge**」；
4. 母卡未因超限或敏感路徑策略處於 `needs_user`。

**fail-closed 成員判定（與第 2.2 節 fail-closed 規則一致）：**
- A、B 皆無（無 `split` 且不在**任何**現行或歷史快照、`members.json` 內，含待核准、有效、已失效與舊版 revision，亦含**已有 `links.parent` 的既有一般卡**）：判斷完全不變，照常可被選取。
- 可放行：帶 `split: child`、母卡有效核准快照列名、未漂移且 `depends_on` 皆已 merge，適用上列 1～4 項過濾。
- 其餘（有 `split: child` 但無快照紀錄或快照未核准／已失效；或在任何現行或歷史快照／`members.json` 有成員紀錄但缺少／被改動 `split: child`）：**一律停止派送，不得落入一般佇列**；**只有屬於當前有效核准版本的成員**缺少或被改動 `split: child`，才觸發該當前有效版本的計畫失效與通知（第 3.3 節）；**僅歷史列名**（舊版 revision、已失效快照或 `members.json`）而不屬於當前有效核准版本者，只拒絕該卡派送（不回落一般佇列），**不使當前有效核准版本失效**。
- 母卡 `split: parent` 不進入一般單卡 coding autopick 佇列。

**排序仍是 `created`＋`id`**，但只在通過過濾的子卡之間比較；子卡通過過濾後與一般 `ready` 卡共用同一個佇列，仍一次一張。

> **放行時機與隔離鏈（Phase 1 → Phase 3 → Phase 4 無縫遞進，各階段可獨立合併的前提）：**子卡在核准前是 `draft`。**核准時不轉 `ready`**——若先合併而核准就批次改 `ready`，現行 `pickNext` 還沒有依賴與漂移過濾，會提前撿走仍有未滿足 `depends_on` 的子卡。而且光是核准指令不寫 `ready` 不夠：解析器一旦接受 `split` 欄位，只要有人經既有狀態編輯路徑（如 `card-board` 按 `r`）或直接改卡片檔把帶 `split` 的卡改成 `ready`，未辨識 `split` 的現行 `pickNext` 仍會當一般卡派送。所以隔離**從首次接受 `split` 欄位的 Phase 1 就開始**，而不是等到 Phase 3：
>
> - **Phase 1（首次接受 `split` 欄位時即封住）：**同步交付針對 `split` 欄位的兩道最小強制隔離守門——(a) `src/autopick.ts` 的 `pickNext` 一律跳過帶 `split` 標記（`split: parent`／`split: child`）的卡片，即使卡片檔被直接改成 `ready` 也不派送；(b) 既有狀態編輯入口（如 `src/card-board.ts` 的 `r` 轉 `ready`）對帶 `split` 欄位的卡片拒絕手動轉 `ready`，提示改走計畫流程。不含 `split` 的既有一般卡（含 `links.parent`）完全不受影響。
> - **Phase 3（引入快照與 `members.json` 後擴充隔離）：**Phase 3 交付拆卡、核准指令、權限守門、核准事件與不可變快照／只增不減 `members.json`；核准不轉 `ready`（子卡維持 `draft`、不進現行佇列）；並將 Phase 1 的 `pickNext` 與狀態編輯入口隔離守門**擴充至同時涵蓋列於 `<stateDirectory>/plans/` 任一歷史／現行快照或 `members.json` 的卡片**——即使移除 `split` 標記，也同樣拒絕手動轉 `ready` 且不派送。
> - **Phase 4（完整守門接管放行）：**實作完整核准、漂移、`depends_on` 與 fail-closed A／B 成員守門（第 2.2 節）後，由該守門**接管** `split: child` 的放行，取代 Phase 1／Phase 3 的一律跳過。
>
> 啟用核准後的自動放行僅在 Phase 4 守門就緒後進行：核准後由 bridge（不是 Agent）把子卡轉 `ready`，或由受守門保護的 `pickNext` 直接撿取已核准快照內的子卡；兩種做法的前提都是過濾已就緒。

### 4.3 「已 merge」的判定

**不能等同於 `status: done`。**`done` 可能出現在 L0（不 push）、L1（開 PR 由人 merge）或 PR 尚未 merge 的情況，這些都不代表程式已進目標分支。判定規則（提案）：

- 依卡片流程紀錄的 **merged 事件**（`card-pr-sync.ts` 偵測到 PR 已 merge 或 bridge 自己 merge 時寫入）**且**PR 狀態確認為 merged、merge commit 在目標分支上，才算「已 merge」。
- 兩者缺一視為「未 merge」。偵測不到（網路、權限）視為未 merge（保守）。
- **現行順序風險與補查／補記：**現行 `src/card-pr-sync.ts` 的 `syncPullRequests` 先呼叫 `markEnded` 把該 PR 標為結束，之後才在 `mergedReport` 取 `mergeSha`、推斷 `mergeMethod` 並寫入卡片 `merged` 事件。若缺 `mergeSha`、查 API 失敗或寫事件失敗，PR 已標結束而不再被輪詢，子卡會**永久缺 `merged` 事件**、下游永遠不解鎖。本設計要求二選一（Phase 4 實作）：(a) 改為**先成功寫入卡片 `merged` 事件，再標記 PR 同步完結**；或 (b) 在 `card-prs.json` 保留待補記旗標（例如 `mergeEventPending`），後續掃描以**固定事件 id（`pr-<number>-merged`）冪等**補查與補記，並提供手動補同步入口。這讓「已人工 merge 但暫缺事件」的子卡能安全恢復並解鎖下游（驗收見第 10 節 Phase 4）。
- **L0／L1 與 merge：**L0 不 push，無法形成 PR merge。L1 則是 bridge 開 PR、**不自動 merge**（依政策排除），但 L1 的 PR **仍可由人手動 merge**，也就能寫出 merged 事件。因此預設自動拆卡只允許 L2，是**出於自動化流程政策考量**（避免每張子卡都長期等人工 merge、整份計畫長時間停等），**不是 L1 永遠無法 merge**。是否放寬到 L1 見未決問題 Q8。
- 預設政策下 L0／L1 的子卡：**計畫不允許**（preflight 拒絕核准）。

### 4.4 上游失敗或停下時，下游怎麼處理

| 上游狀態 | 下游標記與處理 |
| --- | --- |
| 失敗（Worker 失敗、CI 失敗超過次數、review 3 輪未過） | 下游標 `blocked_by_dependency`（流程事件，不改卡片欄位內容），不撿；通知一次（附上游卡 id 與原因）；**不硬做、不跳過依賴** |
| 取消（`cancelled`） | 同上；且母卡進入 `needs_user`（計畫已不完整，須使用者決定） |
| 停在 review 或 CI | 下游**停等**（尚未 merge）；不超時自動放行 |
| 停在敏感路徑待人工 merge | 見第 6 節 |

被阻擋但**不依賴上游**的子卡不受影響（第 6 節同理）。使用者修好上游並使其 merge 後，下游自動解鎖（不需重新核准，只要計畫未漂移）。

### 4.5 循環依賴偵測

> 尚未解決的缺口：G8（跨輪依賴是否合法），見第 12.1 節。

- **演算法：**對母卡下的子卡圖做**三色 DFS**（白＝未訪、灰＝在堆疊中、黑＝完成），遇灰節點即成環；同時可得拓樸序（也可用 Kahn 演算法輸出可執行順序）。複雜度 O(V+E)，V 受子卡上限約束。
- **涵蓋：**自環、多元環、**缺失目標**（`depends_on` 指向不存在的卡）、**跨母卡引用**（目標的 `parent` 不是同一母卡）。錯誤訊息要列出環上的 id 鏈。
- **執行時機（四處）：**① Planner 拆卡完成後（不合格就退回 Planner 修正，次數有上限）；② 核准 preflight；③ `herdr-card-check` 跨檔檢查；④ autopick 掃描時（防止核准後被改出環；有環視為漂移，計畫失效）。
- **依賴深度：**同時計算最長路徑，超過上限（第 7 節）拒絕。

## 5. 整體驗收與補卡機制（提案）

> 尚未解決的缺口：G4（功能方向未納入核准綁定）、G5（多目標的整體驗收綁定）、G8（跨輪依賴）、G9（重驗沒有上限），見第 12.1 節。

- **觸發條件：**該輪子卡**全部 merge 至目標分支**（依第 4.3 節判定）。尚有子卡失敗或停下時**不觸發**。
- **執行者：**一個**獨立於寫程式與拆卡角色**的驗收角色，加上程式化測試。遵守 `docs/card-role-assignment.md`：角色依擅長分配、reviewer 與寫程式者不同 session、不同 session 才能擔任驗收；驗收角色**不得**與該輪任何子卡的 Worker 或該輪 Planner 是同一個 session（可同種類？須不同 session，種類是否也要不同列為未決問題 Q2）。
- **輸入：**母卡功能方向與 DoD、目標分支**最新 HEAD SHA**、已 merge 子卡清單與每張的摘要（標題、PR、merge commit）、在該 HEAD 上跑的自動化測試結果（含第 8 節的憑證）。
- **輸出：**
  - 逐條 DoD 的判定：`met`／`unmet`／`UNVERIFIED`（不得用「大致符合」）；
  - **綁定 HEAD SHA** 的結構化報告（HEAD 在驗收期間改變 ⇒ 報告作廢，需重驗）；
  - 寫入母卡流程紀錄（事件 `plan_acceptance`，含 SHA、各條判定摘要）。
- **判定：**全部 `met` ⇒ 母卡完成（`plan_state: completed`）。有 `unmet` ⇒ 補卡。只有 `UNVERIFIED`（無 `unmet`）⇒ 不算通過，通知使用者決定（補驗證手段或接受），**不自動宣告完成**。
- **補卡產生流程：**未超過補卡輪數上限 ⇒ Planner 依「unmet 缺口」產出**新一輪 `draft` 補卡**（`plan_round` + 1，同樣附驗收條件、預計檔案、`depends_on`），**回到第 1 節第 3 步：使用者再次核准一次**才執行。超過上限 ⇒ `needs_user`，停下問使用者（第 7 節）。補卡不能修改已 merge 的子卡，只能新增卡。

## 6. 子卡碰到敏感路徑停在 merge 時的處理（提案）

- **守門不放寬：**`src/sensitive-paths.ts` 的敏感路徑清單與 `src/card-merge.ts` 的 `checkMergeable`（命中或查不到 ⇒ 不自動 merge）**完全不變**。計畫已核准不是繞過理由。
- **該子卡：**停在「等待人工 merge」，並通知使用者，內容含**PR 完整網址**與**命中的路徑**（網址以純文字完整呈現）。
- **下游：**依賴它的子卡因「未 merge」自動停等（第 4.4 節），不跳過。
- **無依賴分支（提案）：**繼續完成與它無關的子卡；受阻分支等使用者人工 merge 後，由 `src/card-pr-sync.ts` 偵測到 PR merged、寫入 merged 事件，下游**自動解鎖**接續，不需重新核准。若人工 merge 後 merged 事件因故沒寫成（缺 `mergeSha`、API 或寫入失敗），依第 4.3 節的補查／補記機制（固定事件 id 冪等、手動補同步入口）恢復，不會讓下游永久停住。若所有剩餘子卡都受阻，母卡進入等待狀態並通知一次（不重複洗版）。
- **整張母卡暫停 vs 只停下游：**列為未決問題 Q1。
- **Planner 拆卡建議：**預判並**隔離敏感改動**——把會碰敏感路徑的改動集中成少數獨立子卡、盡量排在依賴鏈末端或與其他子卡無依賴，使受阻範圍最小。Planner 依預計改動檔案與 `src/sensitive-paths.ts` 預判並標示，但**最終以 merge 時實際 diff 為準**（預判錯誤也不放寬）。

## 7. 上限建議預設值與理由（提案）

設定放 `policy.yml`（使用者手寫、bridge 不改；檔案不存在或不合法時使用內建預設，且預設不得被卡片或 Agent 覆寫）。

| 項目 | 建議預設 | 理由 |
| --- | --- | --- |
| 每張母卡子卡總數（含補卡） | 10 | 一次一張下，每張子卡約要完整 review＋CI＋merge；10 張已是一個工作天以上，超過宜重新評估範圍 |
| 單輪拆卡數 | 6–8 | 讓核准時使用者讀得完；超過 8 張的計畫幾乎無法被認真審 |
| 補卡輪數 | 2 | 補兩輪仍未過多半是 DoD 不明確或拆法錯誤，應回到人 |
| 依賴最大深度 | 5 | 深度越大，任何一張失敗阻擋的範圍越大，且序列化等待變長 |
| 單卡 `depends_on` 數 | 5 | 避免依賴圖過密難審 |
| review 輪數 | 3（**不變**） | 現行值 |
| branch sync 次數 | 2（**不變**） | 現行值（ISSUE-274 修正） |

**超限行為：**拆卡或補卡將超過任一上限時，**不產生或不執行超出部分**，母卡進入 `needs_user`，通知使用者「超過哪項上限、目前用量、建議」，等使用者明確指示（調高 `policy.yml`、縮小範圍或取消）。**不自動調整、不自動截斷後繼續。**

## 8. 執行憑證（提案）

> **借鏡 DeerFlow，出處未逐一核對。**本節（與第 9 節）的原始想法來自二手介紹 `https://altsol.tw/deerflow-2-0-github-trending`；2026-12-16 的補充來自 Muse 的研究，Muse 稱已對照 DeerFlow 官方 GitHub 的 `docs/guide/subagents.md`，並指出二手文章已更新到 2.2.0。**這些引用沒有逐一核對**；**實作前，關鍵細節必須自行到官方 repo 核對**，不可僅憑本文。本文的設計是依本 repo 現況改寫的提案，不是複製 DeerFlow。

### 8.1 現況缺口

`src/coding-workflow.ts` 目前的 Worker 回報是 `codingResult` JSON：implement 只列 `files`；verify 只列 `commands`（指令與 `exitCode`）。

**現行已具備的保護（不重做）：**`src/coding-workflow.ts` 與 `src/team-task-engine.ts` 的 verify 已記錄**起訖工作樹指紋**（`startVersionFingerprint`／`endVersionFingerprint`），且通過條件要求：**至少一筆指令、所有 `exitCode` 為 0、無版本漂移（`!driftReason`）且 evidence 已記錄**。

**現行順序：**現行規則要求 task 內 `review` 與 `verify` 綁定同一 `versionFingerprint`，但**並未普遍強制 `review` 等 `verify` 成功後才派送**。「verify 通過才派 review」是本設計 Phase 2 新增的守門（見 8.4、8.6）。

**真正的缺口：**① 未獨立核對產出檔存在；② 未偵測測試全略過、零測試、只跑 build（例如 0 個測試也會結束碼 0）；③ 未由程式判定可程式化的驗收條件；④ 未把 verify 的指紋與後續 **PR head／CI SHA** 串連核對。「指令存在且結束碼為 0」不等於「驗收條件被驗證」。

### 8.2 憑證格式（欄位）

每個 verify（與 implement 中有執行指令者）回報附一份憑證：

```json
{
  "codingResult": {
    "kind": "verify",
    "commands": [{ "command": "npm test", "exitCode": 0 }],
    "evidence": {
      "version": 1,
      "fingerprint": "<被驗證的工作樹版本指紋；由 bridge 擷取，開 PR 前綁定此值>",
      "headSha": "<開 PR 後才有：PR head SHA>",
      "runs": [
        {
          "command": "npm test",
          "exitCode": 0,
          "outputs": ["artifacts/test-report.json"],
          "tests": { "total": 120, "passed": 120, "failed": 0, "skipped": 0 }
        }
      ],
      "criteria": [
        { "id": "ac-1", "verdict": "met|unmet|UNVERIFIED", "by": "program|agent", "ref": "runs[0]" }
      ]
    }
  }
}
```

欄位：執行的指令、結束碼、產出檔路徑（相對專案根或 task artifact 目錄）、測試統計（total／passed／failed／skipped）、逐條驗收條件判定、對應的 SHA 與 fingerprint。

### 8.3 存放位置

- **外置檔：**完整憑證與產出檔存為 durable task artifact（`<stateDirectory>/` 下該 task 的 artifact 目錄，不進 git、不放進對話文字）。
- **卡片流程紀錄：**只存**摘要**（指令數、是否全部結束碼 0、測試統計、UNVERIFIED 條數、fingerprint、headSha、憑證檔雜湊），沿用 `card-events.ts` 的去敏與長度限制（避免撐大卡片）。

### 8.4 verify 前的機器核對規則

> 尚未解決的缺口：G1（測試數量的可信來源），見第 12.1 節。

bridge 在接受 verify 結果、進入 review 之前，**由 bridge 自己（不是 Agent）**核對：
0. **必要產出不得為空：**必要指令與必要產出檔由專案設定或卡片驗收條件指定；任一必要指令的 `outputs` 為空、或回報的 `outputs` 未涵蓋必要產出，**不可因清單為空就略過存在性檢查**，直接判未驗證。
1. 每個 `outputs` 路徑**存在**，且經正規化後位於允許目錄內（**無路徑逃逸**：拒絕 `..`、絕對路徑、符號連結指向外部）；
2. 所有**必要指令**（由專案設定或卡片驗收條件指定）都出現在 `runs`，且 `exitCode` 為 0。**結束碼與測試統計不採信 Worker 自報**：由可信執行端（bridge 或 bridge 控制的 runner）實際執行並擷取結束碼，測試統計則由 bridge 解析**與本次執行及本次工作樹版本指紋綁定**的測試報告（報告須為本次執行新產生，且記錄的指紋或 commit 與被驗證版本一致；舊報告、mtime 早於本次執行起點、或與版本不符者一律不採用）；Worker 回報值只作對照，與可信擷取值不一致即判未驗證；
3. `fingerprint` 與起訖工作樹指紋一致（無版本漂移）；開 PR 之後另核對 `headSha` 對應當前 PR head（兩階段綁定見 8.6）。

**可執行指令的授權來源與隔離邊界（提案）：**bridge 或其 runner 實際執行的指令，**只能來自受信任的指令設定**，不得直接執行 Planner 產生的命令、卡片文字或 PR 內被修改過的專案檔案：
- **授權來源：**指令以**白名單**形式放在 bridge 設定（state 目錄／bridge 設定檔，不進被審的 PR，且不在 Worker 可寫範圍內），以指令識別名稱（如 `test`、`build`）引用。卡片驗收條件只能**引用白名單中的識別名稱**與參數範本，不能帶入任意命令字串；名稱不在白名單就判未驗證並通知。
- **不信任待審內容：**專案內的 `package.json` scripts、Makefile 等會被 PR 修改的檔案，**以 base 分支（已 merge 版本）為準**；若白名單指令會載入 PR 修改過的腳本，須在隔離環境中執行，且該次結果不得用來取得額外憑證或權限。涉及敏感路徑的變更，其指令一律視為不受信任的程式碼。
- **執行身分與隔離：**由專用的低權限身分在**拋棄式沙盒**（獨立工作樹複本或容器）中執行，預設**無網路**、**不繼承 bridge 與 Agent 的環境變數與憑證**（GitHub token、Discord token 等），檔案系統僅可寫該沙盒工作目錄與指定輸出目錄，不得寫入 bridge state 目錄與其他專案；並設定逾時與資源上限。
- 無法提供上述隔離的環境，**不執行該指令**，該項直接判 UNVERIFIED（fail-closed），不降級為由 Worker 自報。

**結束碼非 0、必要指令缺漏、檔案不存在或指紋／SHA 不符 ⇒ 整份 verify 標「未驗證（UNVERIFIED）」，不進 review。**這條「**verify 經機器核對通過後，才派送 review**（憑證失敗標未驗證、不進 review）」是**本設計（Phase 2）新增的守門**，非現行既有行為（見 8.1）。（兩層 `UNVERIFIED` 的區別見 8.5 與 8.7。）

### 8.5 UNVERIFIED 判定

- **能由程式判定的驗收條件由程式判定**（例如：測試報告中某測試通過、某檔案存在、某指令結束碼為 0、diff 不含某路徑）；**判定不了的**（需語意判斷）明確標 `UNVERIFIED`，**不得由 Worker 自行宣稱通過**。
- **兩個層次的 `UNVERIFIED`：**(a) **整份 verify／憑證層級**——機器核對失敗或觸發強制條件時，整份 verify 判「未驗證」，擋住進 review（8.7）；(b) **個別語意驗收條件層級**——憑證已合格、僅剩確實無法由程式判定的個別條件，保留 `UNVERIFIED` 交 reviewer（8.7）。
- 以下情況**一律強制整份 verify 為 UNVERIFIED，不算通過、不進 review**：
  1. **測試全部略過**（`passed == 0 且 skipped == total`）；
  2. **一個測試都沒跑**（零測試，`total == 0`），即使結束碼為 0；
  3. **只有 build 成功**（只有編譯／打包指令，沒有任何測試或對應驗收條件的指令）；
  4. **缺憑證**、**檔案不存在**或**結束碼非 0**。

### 8.6 CI 摘要與 fingerprint 對應 PR head（兩階段綁定）

現行生命週期是 task 內 `review` 與 `verify`（兩者綁同一 `versionFingerprint`，**現行並未強制 review 等 verify 成功**）→ `card commit` → `card pr` → `card loop --merge`，**開 PR 在兩者之後**，所以「進 review 前比對 PR head」在時序上做不到。本設計**新增**「verify 經機器核對通過後才派送 review」的守門（Phase 2），並把綁定分兩階段：

- **(a) 開 PR 之前（task 內 verify，位於 `card commit`／`card pr` 之前）：**此時沒有 PR。verify 的 `evidence.fingerprint` 綁定 **bridge 擷取的本機工作樹版本指紋**（`versionFingerprint`，以及 `baseSha`／`headSha` 本機資訊）；核對起訖無漂移後，才放行進入 task 內 review 與 `card commit`。
- **(b) 開 PR 之後（`card commit` → `card pr` → `card loop --merge`）：**`card commit` 依已驗證的本機指紋建立 commit，並記錄「已驗證 `versionFingerprint` ↔ commit SHA」對應；推上 PR 後核對 **PR head 等於該已驗證 commit SHA**。
- **PR 後的驗證入口（強制）：**PR head 一確定（`card pr` 建立後，或分支同步／`card fix` 新 push 後），由 bridge 的卡片 review 入口對**固定的 head SHA** 執行 verify（checkout 該 SHA 的乾淨 worktree 重跑必要指令並以可信執行端擷取結果）、把新憑證（含 `headSha`）持久化到 task artifact 並寫入卡片流程紀錄摘要；**派送 PR review 之前，同一入口強制核對**「持久化憑證的 `headSha` 等於當前 PR head」與 8.4 全部規則，缺憑證或不符就不派 review，也不放行 merge。含 ISSUE-274 分支同步後的 review 入口，不另開繞過路徑。
- **head 變更即失效：**只要 PR head 改變（`card fix` 新 push、外部 push 或 ISSUE-274 分支同步），原 verify 憑證與 CI 摘要立即失效，必須針對新 PR head 重新驗證／重跑 CI 後，才能 review pass 或 merge（與 ISSUE-274 自動同步後多跑一輪 review 與 CI 的行為一致）。
- **CI 摘要**必須**帶 commit SHA**，且該 SHA **等於 PR 當前 head**；對不上 ⇒ 視為過期，不採用。

### 8.7 標為「未驗證」後的處理

**(a) 整份 verify／憑證層級的「未驗證」——擋住 review 與 `ready-to-integrate`：**當機器核對失敗（缺憑證、必要指令缺漏、任一結束碼非 0、產出檔不存在或路徑逃逸、版本指紋／SHA 不符）或觸發強制不通過條件（測試全部略過、零測試、只有 build 成功）時，整份 verify 判為「未驗證」，**一律擋住、不進 review、不 merge**。
- **回交修正：**把原因（缺哪個指令、哪個檔案、哪條條件）回交給 Worker 補驗證；有**次數上限**（建議 2 次，與 review 輪數分開計算）避免無窮迴圈；超過 ⇒ 子卡失敗，只通知，不硬做。

**(b) 個別語意驗收條件層級的 `UNVERIFIED`——憑證合格後交由 reviewer 判斷：**當整份執行憑證已通過上述所有機器核對、所有可程式化驗收條件皆通過，只剩**確實無法由程式判定**（明確標示為非程式判定）的個別語意條件時，這些條件保留 `UNVERIFIED`（Worker 不得自行宣稱通過），**可進入獨立 review**，由 reviewer 對照 diff 判斷，pass 仍須綁定 SHA；不靜默放行。這些條件到母卡整體驗收時仍會被列出；若母卡整體驗收仍有無法驗證的 DoD 條目，**不自動完成**，交由使用者決定（第 5 節）。

兩者不衝突：(a) 是整份憑證不合格而不進 review；(b) 是憑證合格後、個別語意條件交給 reviewer。

### 8.8 與現有 Worker 回報格式的向後相容

> 尚未解決的缺口：G6（Phase 2 的守門無法單獨驗收），見第 12.1 節。

- `evidence` 是 `codingResult` 內**選用**新欄位；舊格式（只有 `commands`／`files`）仍可被解析，結果等同「無憑證」。
- **過渡期（建議）：**未啟用自動拆卡的卡，缺憑證只記錄警告，不擋 review；**屬於已核准計畫的子卡**，缺憑證才依 8.4 擋住。是否擴大到所有卡列為未決問題 Q3。
- 既有「`commands` 任一 `exitCode` 非 0 即驗證失敗」規則不變；本節只在其上**再加**更嚴格的條件。

## 9. 平行執行（後續階段，提案，不在第一階段）

> **後續階段。第一階段維持一次一張**，本節排在第 8 點執行憑證之後。**借鏡 DeerFlow，出處未逐一核對**：來源為二手介紹 `https://altsol.tw/deerflow-2-0-github-trending` 與 Muse 2026-12-16 的研究；**實作前須自行核對官方 repo**。以下均為提案，成本高，且會牽動 worktree、`card loop --merge` 與 main 競爭，未經使用者決定不動工。

### 9.1 容量模型

- **單一全域容量上限**（整個 bridge 同時能有多少子卡在跑）＋**每張母卡的委派上限**（同一母卡同時最多幾張），兩者都要滿足才可派送。
- 第一階段等價於「全域上限＝1」，與現行 autopick 單卡佇列一致，所以可無縫過渡。

### 9.2 三層上限

1. **總數上限：**每張母卡子卡總數（第 7 節）。
2. **同時存在上限：**同時處於「已派送、尚未結束」（含等待 review／CI／人工 merge）的子卡數，避免占住 worktree 與額度。
3. **正在執行上限：**同一時間真正有 Agent 在執行的子卡數（受 Agent 額度與機器負載約束，需與 `herdr-agent-quota` 類資訊與 `docs/card-role-assignment.md` 的角色分配一致）。

### 9.3 子卡執行租約（lease）

> 尚未解決的缺口：G2（durable task 落盤與派送的順序，影響 9.3～9.5），見第 12.1 節。

- 派送時取得租約：`owner`（bridge 實例與 pane／task 識別）、`ttl`、取得時間；
- 執行中定期**續約**；
- 正常結束或失敗時**釋放**；
- **bridge 重啟或 owner 消失**：租約逾 TTL 後可被**回收**，子卡回到可撿狀態前須先以 `intent` 的專屬 `taskId`／`dispatchId` 精確比對持久化 task，並輔以 worktree、PR、分支實際狀態（避免重複建 PR 或覆寫），並通知；核對規則見 9.5。
- 租約防止兩個 worker 搶同一張子卡（含同一 bridge 重啟後的舊與新 loop）。
- **世代檢查必須與寫入原子結合（避免檢查後暫停的 TOCTOU）：**只在副作用「之前」檢查世代不夠——舊 owner 可能在檢查通過後暫停，新 owner 回收租約後，舊 owner 恢復仍會送出動作。因此：
  - (a) **狀態寫入端原子驗證：**對租約、佇列、ledger、子卡狀態的每次寫入，由**儲存層在同一個原子操作內**驗證「呼叫者世代 = 當前租約世代」（條件式寫入／compare-and-swap，或持檔案鎖後讀取驗證再寫入），不符則整筆拒絕；呼叫端不得先讀世代再另行寫入。
  - (b) **外部副作用以防重或序列化補足：**派送 Agent、轉 `ready`、開 PR、merge 這類無法在儲存層原子驗證世代的外部操作，須帶 fencing token（世代號）與冪等鍵（9.5）；merge 以 PR head SHA 為前提條件（head 變了就失敗）；同一子卡的外部操作經**單一序列化執行點**（每張子卡一把互斥鎖，鎖內再驗證世代）依序執行，並在操作完成後立刻再驗證世代，若已失效就記錄為「失效 owner 疑似已送出」，交 9.5 的核對流程確認、不重複執行。
  - (c) 驗收：測試須涵蓋「舊 owner 在檢查後暫停、租約被回收、舊 owner 恢復」情境，確認其狀態寫入被拒、外部操作最多只發生一次。
- **原子取得與回收、世代（fencing）驗證：**取得與回收租約須為原子的比較並交換（compare-and-swap）操作，每次成功取得（含回收後重新取得）使租約**世代號（generation）遞增**。租約逾期只代表「可被回收」，**不代表舊 owner 已停止**；舊 owner 可能在逾期後恢復執行。因此**派送 Agent、寫入任務／ledger／子卡狀態、轉 `ready`、merge 等每一次更新前，都必須驗證自己持有的世代號等於當前租約世代**，不符一律拒絕並放棄該動作，使失效 owner 無法與新 owner 同時派工或覆寫狀態。

### 9.4 可持久化的批次佇列

- 佇列存於 `<stateDirectory>/plans/` 下（與第 3.2 節快照同位置家族），原子寫入；每筆有子卡 id、狀態（queued／leased／done／blocked）、租約、嘗試次數，以及當次嘗試預先分配的 `taskId`／`dispatchId`（9.5）。
- **bridge 重啟後可恢復**：讀回佇列、回收逾期租約、依 ledger 兩階段狀態核對後續跑（9.5），不以「ledger 有同鍵紀錄」直接當成已派送。
- **與現有機制的關係：**現行 autopick 是單卡佇列、`auto_resume` 針對「中斷的單一 task」；批次佇列是其上層，**不取代**單卡 task 的接續邏輯，只決定「下一張派哪張」。第一階段批次佇列的內容永遠是「至多一張在跑」。

### 9.5 防重複派送紀錄（dispatch ledger）與重啟核對

單純「先寫 ledger（write-ahead），同鍵未失敗就不重派」有漏洞：剛寫完 ledger 就重啟時，工作其實沒送出，卻被誤認為已送出而**永久卡死**。因此 ledger 採**兩階段狀態**：

1. **`intent`**：派送**前**先寫，欄位含 `dispatchId`、冪等鍵（母卡 id＋子卡 id＋`plan_round`＋嘗試序號）、**由 bridge 預先分配的唯一 `taskId`（`intent.taskId`）**、子卡 id、lease owner、時間。`taskId` 與 `dispatchId`／冪等鍵**一起落盤**。
2. **`dispatched`**：以**同一個預先分配的 `taskId`** 實際建出 durable task 後，轉為 `dispatched`。**建立 durable task（durable task journal 與 `card-assignments.json`）時，強制使用該預先分配的 `taskId`，並持久化保存相同的 `dispatchId`／冪等鍵**，使 ledger 與 task 儲存之間有跨儲存的持久化關聯識別。
3. 終態：`completed`／`failed`／`aborted`（含 `aborted_unconfirmed`）。

**派送前查 ledger：**同一冪等鍵已有 `dispatched`（且未失敗）⇒ 不重派；已有 `intent` ⇒ **不可直接視為已送出**，須先依下列規則核對。

**重啟或租約逾期回收時，對停在 `intent`（未確認派送）的紀錄**，必須以該筆 `intent` 的**專屬 `taskId`／`dispatchId` 精確比對** durable task store 與 `card-assignments.json`；**不得靠「這張卡有沒有任何 task、worktree 或 PR」模糊推斷**（同一張子卡可能留有先前嘗試的舊 task）。worktree／PR 狀態只作輔助確認。分三種情況：
- **(1) 寫帳後未派送：**查無匹配該專屬 `taskId`／`dispatchId` 的持久化 task（**即使同卡已有先前其他舊 `taskId` 的紀錄，也不會誤認**）⇒ 把該筆 `intent` 標為 `aborted_unconfirmed`、釋放租約，以**新嘗試序號與新 `taskId`** 安全重派。
- **(2) 已派送但尚未回寫確認：**查到精確匹配該專屬 `taskId`／`dispatchId` 的持久化 task ⇒ 把該筆 `intent` 晉升為 `dispatched`，交由既有 `reconcile`／`auto_resume` 接續，**不重複派送**。
- **(3) 狀態不明或儲存讀取失敗：**保守停下，標 `needs_user` 通知人工，**不盲目重派**。

### 9.6 多卡同時 merge 的競爭風險

- 多張子卡同時就緒時，**main 只能一次前進一個**：先 merge 的讓其餘落後 main，觸發 ISSUE-274 的自動同步，每次同步後要重跑 review／CI（第 8.6 節）。同時 merge 越多，重跑越多、吞吐不一定更好。
- 風險：兩張子卡改到同一檔案造成衝突；同步次數用盡（上限 2）而停下；CI 與額度被同步重跑吃光。
- 建議：merge 階段**序列化**（一次只 merge 一張，其餘排隊），平行只用在「寫程式與 review」階段；Planner 以預計改動檔案**互斥**的子卡才標成可平行。是否全面序列化 merge 列為未決問題 Q6。

## 10. 分階段實作計畫（提案）

> 第 12.1 節的缺口 G1～G9 各自阻擋所列階段開實作卡，須先在本文補上解法並經 review。

每階段都能**單獨成卡、單獨 PR、單獨 merge**，並符合「每張卡改動不超過 20 檔／80,000 字元」的上限。順序有依賴；每階段完成前，後續階段的能力一律不可描述為可用。

| 階段 | 交付範圍 | 涉及模組 | 自動化檢查 | 實機端到端驗收 |
| --- | --- | --- | --- | --- |
| **Phase 1 卡片格式與 card-check** | `split`、`parent`（沿用 `links.parent`）、`depends_on`、`plan_*` 欄位解析／序列化；**同步交付 `split` 最小強制隔離**（`pickNext` 跳過帶 `split` 的卡、狀態編輯入口拒轉 `ready`，第 4.2 節）；單檔＋跨檔（缺失目標、跨母卡、循環）檢查；`SPEC.md` 卡片格式更新 | `src/card.ts`、`src/card-serialize.ts`、`scripts/herdr-card-check`、`src/autopick.ts`（`split` 最小隔離守門）、`src/card-board.ts`（或既有狀態編輯入口）、卡片範例 | 單元測試：新欄位 parse／往返、去重、自依賴、環（自環／多元環）、舊卡不變；**回歸測試：含 `links.parent` 但無 `split: child` 的既有一般卡仍照原流程解析、`card-check` 通過**；**獨立上線驗收（隔離首次封堵）：帶 `split: parent`／`split: child` 的卡片經既有狀態編輯入口嘗試轉 `ready` 時被拒；直接改卡片檔為 `ready` 時 `pickNext` 仍強制不派送；同時不含 `split` 的既有一般卡（含 `links.parent`）照常可解析、轉 `ready` 與被 `pickNext` 選取**；`npm test` | 對真實卡片目錄跑 `herdr-card-check`，舊卡輸出不變、故意造環被抓 |
| **Phase 2 執行憑證與機器核對** | `evidence` 欄位、產出檔核對（含路徑逃逸）、UNVERIFIED 規則（零測試、全略過、只有 build；整份憑證層級與個別語意條件層級分開）、開 PR 前綁本機版本指紋、開 PR 後綁 PR head／commit SHA 並於 head 變更時失效、CI 摘要帶 SHA、回交修正上限 | `src/coding-workflow.ts`、`src/card-merge.ts`（SHA 對應）、card-events 摘要 | 單元測試覆蓋 8.4／8.5 每種強制 UNVERIFIED 與向後相容（舊 `codingResult` 可解析）；**核心案例（「verify 通過才派 review」為本階段新增守門，非現行行為）：(1) 開 PR 前憑證失敗（缺檔、非零結束碼、零測試、全略過、只有 build、本機指紋漂移）不派送 review；(2) PR head 改變後（新 push／`card fix`／分支同步）舊憑證與舊 CI 摘要立即失效；(3) 新 PR head 重新驗證通過且 CI 摘要 SHA 相符後才放行** | 真實 Worker 跑一次 verify：故意零測試／缺檔，確認不進 review 並回交 |
| **Phase 3 Planner 拆卡與單次核准** | Planner 角色與拆卡流程；子卡 draft 產生；核准指令、權限守門、`plan_hash` 快照與漂移偵測；核准事件。**核准時不把子卡轉 `ready`**（保留 `draft`、以快照標記已核准，不進現行 `pickNext` 佇列），確保本階段可獨立合併；交付不可變 `round-<n>-rev-<m>.json`（待核准即落盤）與只增不減 `members.json`；**擴充 Phase 1 的隔離**：`pickNext` 守門與既有狀態編輯入口拒轉 `ready` 擴充至涵蓋列於任一歷史／現行快照或 `members.json` 的卡（含移除 `split` 標記者，第 4.2 節） | `src/card*.ts`、Discord／console 指令層、state 目錄、`src/autopick.ts`（最小隔離守門）、`src/card-board.ts`（或既有狀態編輯入口）、`docs/card-role-assignment.md` 更新 | 權限守門（bot／Agent 被拒）、漂移各情境、preflight 失敗路徑；**核准後子卡仍為 `draft`、現行 `pickNext` 不會撿到、有未滿足依賴的子卡不會被提前放行**；**驗收案例：嘗試經既有狀態編輯路徑（如 `card-board` 按 `r`）把子卡改為 `ready` 被拒；直接修改卡片檔成 `ready` 後 `pickNext` 仍強制不派送；移除 `split` 標記但仍列於快照或 `members.json` 的卡，同樣被拒轉 `ready` 且不派送；待核准階段即落盤初始快照與 `members.json`、同輪重新核准不覆寫舊版快照** | Discord 實際拆一張小母卡、核准、故意改一張子卡驗證失效通知 |
| **Phase 4 autopick 依賴排程與上限／敏感路徑** | `pickNext` 新過濾（核准＋未漂移＋依賴已 merge；**完整守門接管 `split: child` 放行，取代 Phase 1／3 的一律跳過**）、**啟用核准後的自動放行**（過濾就緒後才轉 `ready` 或由 `pickNext` 撿取）、merged 判定與補查／補記（`card-pr-sync.ts` 先寫事件再標結束，或待補記旗標）、下游標記、上限與 `needs_user`、敏感路徑停等與解鎖 | `src/autopick.ts`、`src/card-pr-sync.ts`、`src/card-merge.ts`（僅讀、不放寬）、`policy.yml` 解析 | `pickNext` 表驅動測試（依賴、失敗、done≠merged）、上限與敏感路徑情境；**回歸測試（fail-closed 規則）：兩種訊號皆無（含既有 `links.parent`）走一般佇列、正常被 `pickNext` 選取；任一訊號不一致均 fail-closed 停止派送、不落入一般佇列——包含移除已核准子卡的 `split: child`，以及僅加 `split: child` 但不在快照內；計畫快照失效後再移除子卡 `split: child` 標記，仍因存在快照成員紀錄而 fail-closed 停止派送，不會回落一般佇列**；**同輪重新核准（`plan_revision` 遞增）並移出舊成員子卡後，若該舊成員卡再被移除 `split: child` 標記，仍因保留的歷史快照與 `members.json` 成員紀錄命中訊號 B 而 fail-closed 停止派送，無法回落一般佇列；且該舊成員移除 `split: child` 後被拒派送並不回落一般佇列的同時，不使當前有效核准的新版本計畫失效，新版本中的合格子卡仍可正常派送**；**驗收測試：PR 已人工 merge 但首次寫入 `merged` 事件失敗後，可經補查／補記恢復並解鎖下游子卡**；`checkMergeable` 既有測試不改 | 沙盒 repo 跑 3 張有依賴的子卡到 merge；一張碰敏感路徑，確認停等、通知含 PR 網址與路徑、人工 merge 後自動解鎖 |
| **Phase 5 整體驗收與補卡** | 驗收角色與報告（綁 HEAD SHA）、補卡 Planner 流程、再次核准、補卡輪數上限 | 角色分配、`src/card-events.ts`、Planner／驗收流程 | 報告結構與 SHA 綁定、`met/unmet/UNVERIFIED` 判定、超限停下的測試 | 沙盒母卡：故意讓一條 DoD 未滿足，確認補卡後重新核准並完成 |
| **Phase 6（後續）平行執行** | 容量模型、三層上限、租約、持久化批次佇列、dispatch ledger、merge 序列化 | autopick、state 目錄、worktree 管理 | 租約過期回收、重啟恢復、冪等派送、競爭情境測試；**重啟情境驗收案例：「寫帳後尚未派送即重啟」（`intent` 無匹配其專屬 `taskId`／`dispatchId` 的 task ⇒ `aborted_unconfirmed`、新嘗試序號與新 `taskId` 重派）與「已派送但尚未確認即重啟」（查到精確匹配的持久化 task ⇒ 晉升 `dispatched`、不重複派送）；且須驗證同一張子卡已有舊 task 紀錄時，仍能靠預先分配 `taskId`／持久化 `dispatchId` 精確區分這兩個情境**；另測狀態不明／讀取失敗時 `needs_user` | 兩張無依賴子卡實機平行、期間重啟 bridge 後恢復 |

**每階段共同規範：**不得把 build、unit test 通過等同於端到端驗收通過（見 `AGENTS.md`）；各階段在 `docs/known-issues.md` 開對應 issue 追蹤驗收狀態，實機驗收須記錄日期、環境與結果；部署與重啟另行取得使用者授權。

## 11. 與現行程式的一致性備註

本文對照 `SPEC.md`、`src/autopick.ts`、`src/card.ts`、`src/card-serialize.ts`、`src/card-check.ts`、`src/card-events.ts`、`src/card-merge.ts`、`src/card-pr-sync.ts`、`src/coding-workflow.ts`、`src/sensitive-paths.ts` 與 `docs/card-role-assignment.md`（2026-12-18 當時內容）。實作前須再次核對，若現行程式已變動以程式為準並回頭修正本文。

## 12. 未決問題（待使用者決定）

**Q1　子卡停在敏感路徑待人工 merge 時，整張母卡怎麼辦？**
- A：只停下游依賴它的子卡，無依賴分支繼續（**建議預設**）。
- B：整張母卡暫停，直到人工 merge。
- C：可由 `policy.yml` 設定。

**Q2　整體驗收角色需要與 Planner 或 Worker 不同「種類」，還是只要不同 session？**
- A：不同 session 即可，並避開該輪的 Worker 與 Planner（**建議預設**）。
- B：必須是不同種類的 Agent（較嚴格，額度壓力大）。

**Q3　執行憑證的強制範圍？**
- A：只對已核准計畫的子卡強制，其他卡只警告（**建議預設**，影響小、可逐步推廣）。
- B：所有卡一律強制。
- C：一般卡先只警告，驗證穩定後再強制；**已核准計畫的子卡不適用警告模式，缺憑證一律擋住、不進 review**（與使用者已決定一致）。警告模式只限未啟用自動拆卡的一般卡。

**Q4　`parent` 欄位位置？**
- A：沿用 `links.parent`（**建議預設**）。
- B：新增頂層 `parent`，與 `links.parent` 並存且須一致。

**Q5　計畫失效（漂移）時，已進入 review／CI 的子卡可否 merge？**
- A：不可，停在 merge 前，重新核准後才放行（**建議預設**，最保守）。
- B：可，因為該子卡內容未被改動。

**Q6　平行執行時 merge 是否一律序列化？**
- A：是，一次只 merge 一張（**建議預設**，競爭最小）。
- B：允許多張同時 merge，靠自動同步處理落後。

**Q7　上限預設值是否接受？**（子卡總數 10、單輪 6–8、補卡 2 輪、深度 5、`depends_on` 5）
- A：接受（**建議預設**）。
- B：調整為使用者指定數值。

**Q8　自動拆卡是否只允許 L2 專案？**
- A：只允許 L2（**建議預設**；L0 不 push、無法形成 PR merge；L1 不自動 merge，雖可由人手動 merge，但預設排除是出於自動化流程政策考量、避免長期人工停等，見 4.3）。
- B：L1 也允許，依賴改以「PR 已由人 merge」判定（merged 事件仍須成立），使用者知悉可能長時間停等。

## 12.1 實作前必須解決的設計缺口（2026-12-18 PR review 第 3、4 輪提出，尚未解決）

以下缺口由 PR review 第 3、4 輪指出，**本文目前沒有解法**；在此明列，避免把相關各節誤讀為完整設計。每一項都**阻擋所列階段開實作卡**：該階段的實作卡必須先在本文補上解法、經 review 通過後才能開。

| 編號 | 缺口 | 影響章節 | 阻擋階段 | 解決時至少要回答 |
| --- | --- | --- | --- | --- |
| G1 | **測試數量的可信來源。**8.4 由可信 runner 擷取結束碼，但測試數量仍取自待審程式可產生的報告；報告新建時間與版本指紋只能證明報告對應該次執行，**無法證明測試真的有跑**。 | 8.4、8.5 | Phase 2 | 待審程式無法竄改的測試結果來源（例如由 runner 在測試框架外部計數，或以 base 分支版本的報告器產生）；驗收案例須包含「零測試但產出成功報告」被判 UNVERIFIED。 |
| G2 | **durable task 落盤與派送的順序。**9.3～9.5 允許找不到匹配的持久 task 時以新識別碼重派，但沒有規定 Agent 必須在 durable task 落盤之後才收到派送；若派送已被接收、bridge 在落盤前中斷，恢復時會誤判為未派送而重派。 | 9.3、9.4、9.5 | Phase 6 | 落盤與交付的先後順序；接收端如何去重；journal 與 assignment 只有一處寫入成功時的恢復規則。 |
| G3 | **啟動檢查的範圍與一般卡相容性矛盾。**3.2 (b2) 把「帶 `parent` 但不在 `members.json`」視為異常而拒絕撿取，與 2.2、4.2「既有 `links.parent` 一般卡照常派送」衝突。 | 3.2、2.2、4.2 | Phase 3 | 以 `split` 標記或持久成員紀錄界定檢查範圍（不能只看 `parent`）；驗收案例須包含「重啟後既有 `links.parent` 一般卡仍可派送」。**在解決前，以 2.2、4.2 的相容規則為準，3.2 (b2) 的啟動檢查不得實作成只看 `parent`。** |
| G4 | **功能方向未納入核准綁定。**第 3 節的核准雜湊只含母卡 DoD 與子卡指紋，第 5 節卻以母卡功能方向作為整體驗收輸入；核准後只改功能方向，計畫不會失效，驗收可能依變更後的範圍進行。 | 3.2、3.3、5 | Phase 3 | 功能方向納入 `planHash`、快照與漂移檢查的方式，以及改動後的失效通知。 |
| G5 | **多目標的整體驗收綁定。**第 3 節逐張綁定子卡的實際專案與目標分支，但沒有要求同一母卡的子卡共用同一目標；第 5 節卻只用單一目標分支 HEAD 綁定整體驗收。 | 3.2、5 | Phase 3、Phase 5 | 二擇一：preflight 限定同一母卡只能有單一 repo 與分支；或為每個目標分別記錄 HEAD、測試證據與驗收失效條件。 |
| G6 | **Phase 2 的守門無法單獨驗收。**8.8 只對已核准子卡強制憑證，但 Phase 2 的驗收要證明憑證失敗會擋住 review，而核准要到 Phase 3、子卡派送要到 Phase 4 才交付。 | 8.8、10 | Phase 2 | Phase 2 單獨啟用守門的方式（例如以專案設定對指定卡啟用），或把強制守門的實機驗收移到能派送已核准子卡的階段。 |
| G7 | **核准來源無法排除 Agent。**3.1 允許互動 console 核准，但只以訊息來源拒絕 Agent；若 Agent 能使用與真人相同的 console 入口，指令來源不足以證明使用者本人核准，`plan_hash` 前綴也只綁定內容。 | 3.1 | Phase 3 | Agent 無法代用的核准來源；驗收案例須包含「Agent 經 console 送出正確雜湊仍被拒」。 |
| G8 | **跨輪依賴是否合法。**4.5 限制依賴指向同一母卡並做缺失目標檢查，第 3 節以快照成員控制派送；補卡輪的依賴圖是否包含前輪已 merge 的子卡沒有說明，引用前輪子卡可能被判為缺失目標而無法核准。 | 3、4.5、5 | Phase 4、Phase 5 | 跨輪依賴是否合法；preflight 與排程各從何處取得前輪子卡已 merge 的證據。 |
| G9 | **整體驗收重驗沒有上限。**第 5 節規定驗收期間 HEAD 改變則報告作廢需重驗，但沒有重驗上限或停等條件；共用目標分支持續有其他 PR 合併時，母卡可無限重驗且不消耗補卡輪數。 | 5、7 | Phase 5 | 重驗次數上限、達上限後的停等條件與通知。 |

## 13. 相關文件

- [本機 git 流程設計](local-merge-flow.md)：同日設計文件，格式與守門原則一致。
- [卡片角色分配](card-role-assignment.md)：Planner、驗收角色與獨立 session 的依據。
- `SPEC.md`：卡片格式、自動撿卡、`card loop --merge`、敏感路徑（現行行為契約）。
- `docs/known-issues.md`：ISSUE-274（核心路徑已於 2026-12-16 合併並驗收，其餘細節追蹤於此）與各階段驗收追蹤。
