# 專案 Agent 須知

本規則適用於本 repository 內所有 Agent 與協作者；每次處理專案均須遵守。

## 開始工作前

- 閱讀本文件、`SPEC.md`、`CONTEXT.md`、`docs/known-issues.md`，以及本次任務相關的設計、計畫與待辦文件。
- 檢查工作樹，保留使用者及其他 Agent 的既有修改。
- 從 GitHub 拉下新的 commit 後、啟動 Agent 或執行 `npm test`、`scripts/run.sh` 之前，先看會影響本機執行的檔案有沒有變：`git diff ORIG_HEAD -- AGENTS.md CLAUDE.md GEMINI.md .gitignore .claude/ .codex/ .gemini/ .agents/ package.json scripts/ .github/`。有變動要先讀過並確認是預期的修改；看不懂或來源不明就停下來問使用者。
- 區分目前實作與未來提案；不可把規劃中的能力描述為已可使用。

## 必須同步文件

- 新增功能、修正 bug、調整行為或發現限制時，在同一輪工作同步更新相關文件，不能只修改程式或只在聊天中交代。
- `docs/known-issues.md` 是問題與驗收狀態的主要清單：新增問題、重現結果、根因、修正、測試失敗與重新開啟都必須記錄。
- `SPEC.md` 記錄行為契約、限制與驗收要求；實作行為改變時必須同步。不要為了讓失敗測試看似通過而暗中降低驗收標準。
- 依影響範圍同步 `README.md`、`README.zh-TW.md`、`docs/` 下設計／實作計畫／待做文件與 `CONTEXT.md` 索引；不相關文件不必修改。
- 任何日後測試或使用者驗收發現問題，都要更新既有 issue 或新增 issue，即使本輪沒有修正、無法重現或遭阻擋也一樣。
- 同一問題再次發生時，改成「重新開啟／待調查」，保留先前修正與驗證歷史，補上新的環境與結果。不得沿用過期的已解決狀態。

## Issue 與驗證紀錄

每項問題應記錄：識別碼、更新日期、狀態、使用者可見症狀、預期行為、重現方式／環境、已確認根因（未確認就明說）、修正範圍、測試命令與結果、未驗證項目及下一步。

狀態統一使用：

- 待調查／重新開啟：原因或修正尚未確認。
- 修正中：正在處理。
- 已修正、待驗收：程式與相關自動化檢查完成，但實際情境尚未驗收。
- 已驗收：有具體驗收證據，記錄日期、環境與結果。
- 受阻：記錄缺少的條件與解除方式。

不得把 build、unit test 通過等同於 Discord／Herdr／CLI 端到端驗收通過。分別說明原始碼、build、執行中的 bridge、部署／重啟與驗收狀態；未重啟或舊訊息無法補送必須明載。所有測試數字均附日期，不把舊結果當成最新結果。

## 回覆格式（Discord／Herdr bridge）

- 回覆中的 URL 一律以完整純文字網址呈現（如 `https://example.com/path`），不可只給「開啟 xxx」之類的超連結文字。終端機的可點擊超連結（OSC 8）經 Herdr 讀取後只剩文字、網址會遺失，Discord 使用者無法得知（ISSUE-032）。
- 需要說明連結用途時，在文字後面附上完整網址，例如 `Open WebUI：https://example.com/path`。
- 要把訊息、網址或檔案傳給 Discord 時，優先執行 `herdr-discord-send "文字"` 或 `herdr-discord-send --file 路徑`（檔案須在目前專案目錄內、≤ 8 MiB、每次至多 10 個；ISSUE-034／037）。指令不存在時才在最終回覆輸出標記：單獨一行 `[[discord-attach: /絕對路徑]]`，或 `[[discord-send]]`、文字、`[[/discord-send]]` 各佔一行。

## 建立任務卡片

- Agent 自己寫任務卡片檔時，bridge 不知道任務是誰下的，所以**必須自己填 `notify`**；沒填的卡，自動撿卡、PR、review、CI、merge 的進度不會通知任何人，而且已經處理過的事件之後補填也不會補發（ISSUE-121）。
- 對話來自 Discord thread：填 `notify: discord:<thread id>`。thread id 取自 bridge state 目錄 `routing.json` 的 `threadRoutes`，目前這個 pane 的 `discordThreadId`；只讀這個欄位，不要輸出其他內容。
- 不是從 Discord 來的（直接在 Herdr 或終端機下指令）：填 `notify: agent:<pane id>:<terminal id>:<agent>`，數值用 `herdr pane get` 取得，通知會送進該 pane，且只在該 Agent 閒置時送。
- 狀態轉成 `ready` **之前**先填好 `notify`，並執行 `scripts/herdr-card-check` 確認；看到 `WARN` 表示 `ready` 的卡沒有 `notify`，要先補上再放行，不可忽略。
- 從 Discord 的 `card` 指令建立或指派的卡，bridge 會自動記下 thread，不需要手動填。

## 下一步建議

- 任務完成時，主動列出一項具體、可執行的下一步建議，並清楚指出哪些工作已完成、哪些仍待驗收；若沒有合理後續工作，直接說明即可。

## 去識別化審核（commit、push、開 PR 之前）

本 repo 是公開的。推上 GitHub 的 commit、PR 標題與內文、review 留言，即使之後 squash、改寫或刪分支，仍會留在 PR 頁面與 `refs/pull/*`，無法自行清除。所以**每次 commit 之前**都要對要提交的內容做去識別化審核，不能先推再補修。

- **審核範圍：**本次 commit 的新增行、commit 訊息、PR 標題與內文。Agent 產生的程式、測試、文件、卡片內容與實機紀錄都算。
- **commit 的作者與 committer：**也在審核範圍內。git 沒有設定 `user.name`／`user.email` 時，會自動用「本機帳號@主機名」當作者，等於公開主機名。commit 前用 `git log -1 --format='%an <%ae> | %cn <%ce>'` 確認是 GitHub 的 noreply 信箱（`<id>+<帳號>@users.noreply.github.com`），不是 `.local` 或其他本機名稱；不是就先停下回報，不要推送。
- **不得出現：**
  - IP 位址（含私有網段與 VPN 網段）、主機名稱、內部網域。
  - 個人帳號、email、家目錄的絕對路徑（例如 `/Users/<帳號>/…`、`/home/<帳號>/…`）。
  - 實際部署配置：namespace、Deployment 名稱、儲存空間大小、SSH 設定、白名單內容等。
  - Discord 的 thread、channel、使用者 id。
  - token、金鑰與任何祕密。
- **改用中性寫法：**環境寫「本機 macOS」「遠端 machine」，或沿用 repo 既有的 machine id（例如 `codex-pod`、`agy-pod`）；路徑寫 `~/…`、`<repo>/…` 或相對路徑。
- **不算識別資訊：**repo 已公開的名稱（GitHub 帳號與 repo 名稱，例如沙盒 repo `hdb-write-sandbox`；config 裡的 machine id）、文件用的範例 IP（`192.0.2.x` 等 RFC 5737 位址）、測試裡明顯是假的路徑（例如 `/home/user`）。這些不需要改寫。
- **審核方式：**只掃描**本次新增的行**，再人工讀過一次。不要掃整個檔案：`SPEC.md`、`docs/known-issues.md` 與測試本來就有範例 IP 和路徑，掃整檔一定會命中，與本次改動無關。掃描範例（已 commit 的分支換成 `git diff <base>..HEAD`；未追蹤的新檔另外用 `git diff --no-index /dev/null <檔案>` 加進來，不要用 `git add -N`，它會改動暫存區）：

  ```sh
  git diff --cached | grep '^+' | grep -nE '([0-9]{1,3}\.){3}[0-9]{1,3}|/Users/|/home/|@[A-Za-z0-9.-]+\.[a-z]{2,}'
  ```

  命中不等於違規，要逐筆判斷；掃描也只能抓固定格式，主機名、帳號、部署名稱要靠人工判斷。所以**不要把這個掃描寫成 verify 的 `! grep` 必過檢查**，在報告裡列出命中與判斷結果即可。
- **PR 的驗證段落**寫明已做去識別化審核。
- **發現已推送的識別資訊：**立刻停下並回報使用者，不要自行 force push 或改寫歷史。祕密要先作廢重發，不能只靠清歷史。

## 交付前

- 依「去識別化審核」檢查要提交的內容。
- 執行與變更相關的檢查；程式變更依 `SPEC.md` 完成所需驗證。純文件更新檢查內容、連結與差異，不必重跑程式測試。
- 清除文件矛盾，例如同時寫「根因已確認」與「尚未確認根因」。
- 確認 issue 狀態、spec、實作及測試證據一致；未完成驗收的項目留在清單。
- 最後回報改動、驗證、文件與剩餘限制。不可僅因程式已改就宣稱全部問題解決。
- Commit、push、重啟與部署依使用者授權執行；文件同步本身不授權這些動作。
