# Pod 隔離執行 agent：規劃

2026-11-13；2026-12-04 補「bridge 移出 macOS，由 agent 操作 bridge」的評估；2026-12-09 補 openab/auth-proxy 調查，並把 pod 公網出站改為未確認。**規劃文件，尚未實作**（第 1 階段已由操作者在自己的叢集手動套用，規則不在本 repo，見下）。本文只寫一般性架構，不放任何位址、主機名、帳號或實際部署配置（公開 repo，PR 歷史無法刪除）。

目標：agent 跑在 Kubernetes pod，bridge 仍是唯一調度者；agent 即使被 prompt injection 或自己出錯，也碰不到內網、叢集控制面與長期憑證。

## 威脅模型

- agent 會執行任意指令與讀寫檔案，視為不可信。
- 要擋的：橫向移動到內網與叢集 API、竊取長期憑證、對外資料外洩、濫用已發出的短效憑證。
- 不在範圍：bridge 主機本身被攻陷、供應商端（模型服務）風險、容器逃逸（需 gVisor 等額外沙箱，列為後續）。

## 目前實際做法（資料流）

- **task 內的 remote 唯讀角色**（diagnose／review／verify，SPEC.md「task 內 remote 唯讀角色」）：bridge 在本機把工作樹做成一個暫時 commit（含未追蹤、不含 ignored），打成 git bundle，經 ssh stdin 送進 pod、`bundle verify` 後 checkout；**不推送到 origin**，pod 不需要任何 GitHub 憑證，也不需要出站到 GitHub。
- **PR 之後的 card reviewer**（ISSUE-143）：pod 以**匿名 https** 從 GitHub clone `origin` 並 checkout PR head；**這一步需要 pod 出站連到 GitHub**，只適用公開 repo，私有 repo 需要下面的 token manager。
- 管理通道：bridge 經 ssh（`kubectl exec` 轉接，pod 不對外開埠）進 pod，轉發 herdr socket 與 hook socket。

## 分階段

| 階段 | 內容 | 狀態 |
|---|---|---|
| 1 | NetworkPolicy 預設拒絕對私有網段、link-local、CGNAT、叢集 API 的出站，只放行叢集 DNS 與公網；Deployment 設 `automountServiceAccountToken: false` | 操作者已手動套用並實測（2026-11-13，連線層與 remote reviewer 成功路徑；規則檔不在本 repo） |
| 2 | egress proxy pod：agent pod 只能連 proxy 與 DNS，proxy 以網域白名單過濾（先只記 log，觀察後再強制） | 規劃 |
| 3 | token manager：以 GitHub App 發短效、限單一 repo 的 installation token | 規劃，等 remote 寫入角色才需要 |
| 4 | remote implement／fixer、非 root；pod 依風險分組長駐，一次性 pod 只用於高風險寫入（見「pod 要不要動態建立」） | 規劃 |
| 5 | 雲端控制平面與 tailnet 存取控管（grants／tag） | 規劃 |

## 借鏡雲端平台的對應

| 雲端做法 | 本方案 |
|---|---|
| VPC 出口只走 NAT／proxy | agent pod 只能連 egress proxy |
| metadata／STS 發短效憑證 | token manager 發短效 GitHub token |
| 每個任務一個 role | 每個任務一把只限單一 repo、最小權限的 token |
| 稽核紀錄 | proxy 與 token manager 的存取紀錄 |

## 第 2 階段：egress proxy

- agent pod 的 NetworkPolicy 改為只允許連 proxy 與 DNS；proxy 用 CONNECT 依網域白名單轉發，**不解密 TLS**（解密需在 agent 安裝自訂憑證，部分 CLI 因憑證釘選會壞，先不做）。
- 白名單只列必要網域（GitHub、模型供應商端點、必要的套件庫）；先 log-only，觀察一段時間再強制。
- **最大風險：**agent CLI 是否尊重 `HTTPS_PROXY`。不尊重時，NetworkPolicy 擋直連會直接失敗。實作前要先在測試 pod 驗證每種 agent。
- proxy 是單點與高價值目標：獨立 namespace、只開必要埠、設定最小化。

## 第 3 階段：token manager

- 以 **GitHub App**（不用個人長期 token）：installation token 1 小時過期，可限定 repo 與權限；App 私鑰只存在 token manager，agent 永遠看不到私鑰。
- **授權由 bridge 決定**「這個任務可取得哪個 repo、什麼權限」，agent 不能自行宣稱。
- 發放方式：(a) pod 內放 git credential helper，向 token manager 取 token；(b) proxy 對 GitHub 網域自動加 `Authorization` 標頭，agent 完全碰不到 token（需要 TLS 解密，列為後續）。先做 (a)。
- agent 向 token manager 證明身分：用限定 audience 的 projected service account token，不重新開啟完整 API 權限。
- 短效 token 在效期內仍可被濫用，所以要配合 GitHub ruleset：agent 只能 push 約定的分支前綴，不能動主線，PR 仍須 review。
- 私鑰至少以 Secret 加 RBAC 保護；後續評估 KMS 或外部 secret store。

## 第 5 階段與 tailnet 的取捨

tailnet 提供節點間網路連通，也能用 Taildrop、ssh、rsync 傳檔，但**傳檔能力不等於該開放 agent 之間互連**：

- 不採 agent 對 agent 直連。維持 hub-and-spoke：所有檔案與指令經 bridge（現行的 bundle 快照就是這個模式），agent 之間互不可達，才不會出現橫向移動路徑。
- 若 pod 要加入 tailnet，要以 tag 與 grants 限縮到只能連 bridge 與必要服務；加入前 NetworkPolicy 需放行 CGNAT 網段，兩邊同時收緊。
- Taildrop 對 tag 節點的支援與 ACL 行為需實測，本文不假設。

## pod 要不要動態建立

結論：**不需要**，預設用少數長駐 pod。

- 效率：目前 pod 的啟動腳本每次重建都會安裝套件、sshd 與 herdr，實測要數分鐘。動態建 pod 若沒有預建映像，每個任務都要等這麼久。
- 隔離不靠「一任務一 pod」：現行每個 assignment 都是新 session、新目錄、用完清理；真正的防線是出站管控、短效憑證與唯讀角色。
- 建議分組：唯讀 reviewer 一組長駐 pod；之後有寫入權限的角色另一組（權限、憑證、白名單各自獨立）。
- 一次性 pod 只用於「寫入角色加不可信 repo」，且必須先有預建映像（把套件、sshd、herdr 烤進映像，啟動不再安裝）。
- 長駐 pod 要處理重啟後的恢復：herdr server 需能自動啟動，bridge 專用的 wrapper 等設定要寫進部署定義，不能只存在容器檔案系統。

## skill 與 agent 設定

- 現況：pod 上沒有任何 skill；唯讀 reviewer 的提示由 bridge 帶入卡片內容與驗收條件，不依賴 skill，目前沒有缺口。
- 需要時的做法：**不要**把個人 skill 整個目錄複製進映像或公開 repo（可能含個人資訊與偏好）；只挑角色需要的，列成白名單。
- 以**唯讀**方式提供（bridge 啟動 agent 前同步，或唯讀 volume／ConfigMap）。skill 是 agent 會照做的指令，agent 若能改自己的 skill 目錄，一次 prompt injection 就會污染之後所有 session。
- 用內容雜湊固定版本，稽核時能知道某次 review 用的是哪一版指令。
- 不同 agent 種類的 skill 位置與格式不同，不能共用一份目錄；實作前逐種確認。
- 持久儲存上的 agent 設定備份會累積（ISSUE-149），沒有清理機制前不要在其中放需要保密的內容。

## agent 登入憑證

agent 自己的登入憑證（例如 agy 的 OAuth 憑證）存放在 pod 的持久儲存，agent 讀得到，是**長期憑證**。token manager 只處理 GitHub token 並不涵蓋這一項。待評估的緩解：

- egress proxy 白名單只放該 agent 供應商所需網域，降低被外送的路徑。
- 評估能否改為由外部注入、或使用範圍更小、可撤銷的憑證。
- 一旦懷疑外洩，流程是撤銷後重新登入，不是清歷史。

目前只確認風險存在，沒有解法；需要使用者決定是否接受或投入改造。候選參考見下節「openab/auth-proxy 調查」：它的憑證代換只支援 API key，不能直接解決訂閱制登入憑證的問題。

### 安全評估（2026-12-09，唯讀檢查與出站實測）

**結論：所有訂閱制（OAuth）agent 都有同一類風險。**本機都存著長期有效的 refresh token，而 agent 與它執行的指令和憑證屬於同一個使用者身分，讀得到。檢查只看檔案權限、欄位名稱與長度，沒有讀出或記錄任何 token 值。

| agent | 憑證位置 | 長期憑證 | 短期憑證格式 |
|---|---|---|---|
| agy（Google 登入） | `~/.gemini/antigravity-cli/antigravity-oauth-token`（agy-pod，權限 600） | refresh token（`1//` 開頭） | access token（`ya29.` 開頭，1 小時）；檔案另含帳號 email |
| codex（ChatGPT 登入） | `~/.codex/auth.json`（codex-pod 與本機，權限 600） | refresh token（`rt.` 開頭） | access／id token 為 JWT（`eyJ` 開頭） |
| claude（Anthropic 登入） | 本機 macOS Keychain（`Claude Code-credentials`），另有 `~/.claude/.credentials.json`（600） | OAuth refresh token（推定 `sk-ant-ort01-` 格式，未讀值確認） | access token（推定 `sk-ant-oat01-` 格式） |

檔案裡都沒有記錄授權範圍（scope），所以外洩後能存取哪些服務未知。

**出站實測（2026-12-09，agy-pod，只送 HEAD 請求、不帶憑證）：**pod 內已設定 `HTTPS_PROXY`。直連 example.com、oauth2.googleapis.com、github.com 都連不上；經 proxy 時 example.com 回 403（被白名單擋），oauth2.googleapis.com 與 github.com 可連。所以 agy-pod 的出站確實強制走 proxy、白名單有生效（見 ISSUE-241）。codex-pod 未實測。

**風險：**

| 威脅 | 現況 | 嚴重度 |
|---|---|---|
| 誰讀得到 | 任何以 agent 使用者身分執行的行程：agent 本身、它執行的工具指令、被 prompt injection 誘導的指令。權限 600 擋不住同一個使用者。 | 高 |
| 外送管道（pod） | 直連被擋，但白名單內的 GitHub 可連。被誘導的 agent 可把 token 貼到 gist、issue 或 PR；proxy 不解 TLS，看不到內容。 | 中高 |
| 經 bridge 外洩 | agent 的回報會寫進卡片、Discord 與 PR 留言；若 agent 把 token 印出來，就會出現在 Discord 或**公開 repo 的 PR**（無法刪除）。原始碼已加上遮蔽（ISSUE-251，2026-12-10；執行中的 bridge 尚未部署此版本，bridge 建立的 PR 含 token 時是送出前拒絕）。 | 中 |
| 持久化 | 家目錄是持久卷，重建 pod 不會讓外洩的 token 失效；能存取節點或叢集的人也讀得到該卷。 | 中 |
| 本機 agent | 本機的 claude、codex、agy、pi 以操作者本人的 macOS 帳號執行，讀得到**所有** agent 的憑證，以及 SSH 金鑰、gh token 等；出站沒有白名單。遮蔽只能防止憑證意外出現在輸出，擋不住惡意讀取。 | 高 |
| 外洩後影響 | 取決於授權範圍（未知）：若只限該 agent 服務，最壞是額度被盜用；若涵蓋雲端專案或其他服務，影響整個帳號。 | 未知 |

**緩解（由投入小到大）：**
1. pod 上的 agent 改用專用帳號登入，不綁雲端專案、雲端硬碟或付款方式，讓外洩影響只限於該 agent 的額度（建議優先）。
2. 到各服務的帳號設定確認 agent 取得的授權範圍，讓「外洩後影響」可以評估。
3. 收緊 pod 的網域白名單；GitHub 是最實際的外送管道，但遠端 PR review 需要從 GitHub clone，proxy 不解 TLS 也無法只放行特定 repo，取捨較大。
4. bridge 對外輸出前遮蔽已知的 token 格式（卡片 `REQ-20261209-credential-redaction`，ISSUE-251）。**實作狀態（2026-12-10）：**原始碼與本機自動化測試完成（`src/redact-secrets.ts`；獨立 review 後重新開啟並修正八項，見 ISSUE-251；分 PR A（#469）／PR B 兩次合併），執行中的 bridge 尚未部署、未實機驗收，agy-pod 全套測試受阻（pod 沒有 Node.js）。各出口預期：Discord、卡片 review／事件、通知、handoff、journal 是「遮蔽後送出或省略」；bridge 建立的 PR 標題／內文與 commit 是「含 token 時送出前拒絕」。只防意外輸出，擋不住 agent 主動讀取後外送。
5. 外洩應變：在服務的帳號設定撤銷該應用程式的存取權，再重新登入；只刪檔案沒有用。
6. 長期：由代理人持有 refresh token、agent 只拿短效 token（auth-proxy 的設計目標，目前不支援 OAuth）。

**agent 自身沙盒（2026-12-10 補）：**agy 在 agy-pod 上回報自己的沙盒模式無法執行（`fork/exec … operation not permitted`），改以非沙盒模式跑指令；pod 上的 agy wrapper 原本也帶 `--dangerously-skip-permissions`。所以 pod 上 agent 自己那一層的限制實際上不存在，只剩 pod 本身的隔離（非 root、出站白名單）。

**未驗證：**各 token 的授權範圍；codex-pod 的出站；agent 自己的紀錄檔（例如 agy 的 `brain/`、`conversations/`、codex 的 rollout）是否會寫入 token。

### 候選：agent 與執行環境分成兩個 pod（2026-12-10 討論，未實作、未驗證）

**想法：**agent CLI 與它的登入憑證放在 A pod，agent 執行的指令轉到 B pod（執行環境）去跑；B 沒有憑證、出站更嚴。目的是讓被 prompt injection 誘導的指令讀不到、也送不出 OAuth 憑證。

**擋得住的：**
- agent 經 shell 執行的所有指令（`cat`、`curl`、`git`、測試、build）都在 B，B 沒有憑證檔，被誘導的指令讀不到 refresh token，也無法從 B 外送。
- 跑測試、build 等高風險動作與憑證分離。

**擋不住或很難擋的：**
1. **agent 內建的檔案工具：**CLI 的程序必須在有憑證的 A 執行，它內建的讀寫檔工具（非 shell）在 A 上作用，讀得到 A 家目錄的 token。各家情況不同（未逐一查證）：codex 主要靠 shell 讀檔、`apply_patch` 改檔，把 shell 轉到 B 效果最好；claude 有內建讀檔工具，但可用權限設定限制在工作目錄；agy 是否有內建讀檔工具、能否限制範圍未查。
2. **token 在 A 的記憶體裡：**CLI 要呼叫模型就得持有 token。真正讓 agent 程序碰不到憑證，需要 auth-proxy 那種由代理人持有、注入 token 的設計；它目前只支援 API key，不支援訂閱制 OAuth（見下節）。
3. **工作目錄要兩邊共用：**agent 在 A 改的檔案 B 要看得到，兩個 pod 需掛同一個卷（k3s 單節點技術上可行）。

**大致做法（未驗證）：**A pod 放 agent CLI 與憑證，把 SHELL 換成 wrapper，每個指令轉送到 B 執行（ssh 或 `kubectl exec`；注意 ISSUE-250：從容器外 exec 進入的 session 無法送信號，轉送方式要能正確終止子行程）；B pod 放工具鏈、不放憑證、網路更嚴；兩邊共用工作目錄；herdr 與 bridge 不必改，agent 仍在 A 的 Herdr pane。

**只靠 agent 的「專案目錄存取設定」擋不住（2026-12-10 討論）：**
- 這類設定通常只限制 agent 內建的讀寫檔工具；寫程式的 agent 必須能跑 shell，shell 與 agent 同一使用者，`cat` 憑證檔不受工具層限制。
- 各家 CLI 的沙盒多半限制「寫」而非「讀」（例如 codex 的 workspace-write 依公開文件讀取仍開放整個檔案系統，未實測）；claude 較新的 bash 沙盒據說可設定禁讀路徑，是否能在 Linux pod 使用未查證。
- 目前 pod 連這一層都沒有：codex-pod 的 wrapper 帶 `--dangerously-bypass-approvals-and-sandbox`，agy-pod 的 wrapper 帶 `--dangerously-skip-permissions`，且 agy 回報自己的沙盒在 pod 上無法啟動。
- 另有 symlink 跟隨與「token 在 CLI 程序記憶體內」等漏洞。
- 有效的限制必須在作業系統層、涵蓋所有執行路徑（內建工具、shell 與其子行程）：Landlock／seccomp 之類讓 shell 及子行程讀不到憑證（但 CLI 本身要讀得到，需要 CLI 能把 shell 包進另一個受限沙盒，目前沒有現成設定），或讓執行指令的行程用不同 uid／不同容器（即上面的 A／B 拆分），由檔案權限直接擋住。工具層目錄限制只能減少「順手讀到」，擋不住被誘導的刻意讀取。

**評估（2026-12-10 實測後已改判，見下節：改建議同一個 pod 內的 AppArmor exec 轉換）：**能明顯縮小「被誘導的 shell 指令偷 token」這條路，對 codex 最有效，但無法完全隔離憑證；投入不小（wrapper、共用卷、兩套 pod 設定）。建議先做成本最低的緩解（pod 的 agent 改用專用帳號、bridge 輸出遮蔽，見上節），之後若要再收緊，先針對 codex-pod 做「shell 轉送到執行 pod」的原型，並查證 agy、claude 的內建檔案工具能否限制範圍。

### 同一個 pod 內隔離憑證的實測（2026-12-10）

目標：agent CLI 本身讀得到登入憑證，但它開出來的 shell 與所有子行程讀不到。經兩張唯讀調查卡（REQ-20261210-pod-cred-isolation-probe、REQ-20261210-cli-shell-probe）與一次臨時 pod 實測，結果如下。

**核心支援（實測，agy-pod 與 codex-pod 相同）：**kernel 7.0，AppArmor 已啟用，Landlock 可用（ABI 8，非特權即可套用）。

**各 CLI 怎麼開 shell、內建工具在哪裡執行：**

| CLI | 決定 shell 的方式 | 內建讀寫檔工具 | 繞過 shell wrapper 的路徑 |
|---|---|---|---|
| claude | `SHELL` 環境變數，檔名須是可辨識的 shell 名稱，否則默默退回預設 shell（實測） | `Read` 在 CLI 行程內執行（實測） | 內建 Read／Edit／Grep 等工具 |
| agy | 從 `PATH` 找 `bash`；只改 `SHELL` 或 passwd 無效（實測） | `read_file` 在 CLI 行程內執行（實測） | 內建工具；直接呼叫 `/bin/sh` 或絕對路徑時攔不到（推測） |
| codex | passwd 的 shell 欄位，不看 `SHELL`（讀碼） | 沒有通用讀檔工具；`apply_patch`、`view_image` 在行程內讀寫檔（讀碼） | 模型在 `exec_command` 帶 `shell: "/bin/sh"`、`"sh"` 或任何無法辨識的字串時，改用 `/bin/sh` 等，繞過 passwd 指定的 wrapper（讀碼） |

**Landlock shell wrapper（實測可行，但會被繞過）：**把 shell 換成先以 Landlock 限制自己再 exec 真 shell 的 wrapper。實測受限的子 shell 讀憑證目錄得到 `Permission denied`，用 symlink 繞到 `/tmp` 也一樣；也讀不到 CLI 的 `/proc/<pid>/{environ,mem}`。`node`、`git`、`npm` 照常可用，但因為 `/usr/local/bin/{node,npm,codex,agy}` 都指向 `~/.local/` 底下，白名單要逐一放行 `~/.local`、`~/.npm`，不能放行整個家目錄。問題是 wrapper 只在 CLI「選中」它當 shell 時才生效，上表的繞過路徑都會漏掉。

**AppArmor exec 轉換（臨時 pod 實測可行，沒有繞過問題）：**容器 profile 以 containerd 預設 profile 為底並拒讀假憑證目錄；假 CLI 的執行檔以 `Px` 轉到可讀憑證的 CLI profile，CLI profile 對它 exec 的任何程式再以 `Px` 轉回容器 profile。以 pod 直接啟動的行程實測：

- CLI 以 bash 內建指令在行程內讀假憑證：成功（模擬內建讀檔工具）。
- `/bin/sh -c cat`、`/bin/bash -c cat`、`dash -c cat`、直接 `cat`：全部 `Permission denied`，子行程標籤切回容器 profile。
- 子行程讀 CLI 的 `/proc/<pid>/environ`、`mem`：`Permission denied`。
- CLI 對子行程送 `kill`：成功。

限制是在 exec 當下由 kernel 套用，不管 CLI 怎麼選 shell、用不用絕對路徑都逃不掉，因此也涵蓋 codex 的 `/bin/sh` 繞過。需要 host 的 root 以 `apparmor_parser` 載入 profile，pod 用 `securityContext.appArmorProfile: Localhost` 指定，並重建 pod。測試用 profile 是依 containerd 預設 profile 重寫的，不是從 host 上實際執行中的那份複製；套到正式 pod 前要先對照。

**順帶確認 ISSUE-250 的機制：**同一個測試改由 `kubectl exec` 執行時，標籤被疊成 `…//&unconfined`，憑證與 `/proc` 照樣擋得住，但 **CLI 對子行程的 `kill` 失敗**；由 pod 直接啟動、沒有疊加時 `kill` 正常。正式環境的 agent 必須由啟動腳本帶起（agy-pod 目前即如此），不能從 exec／ssh session 啟動。

**三種做法都擋不住的：**CLI 內建的讀寫檔工具與 CLI 同一個行程，CLI 必須讀得到 token，這些工具也就讀得到；token 也在 CLI 的記憶體裡。要連這一層都擋，只能讓 token 不在 CLI 讀得到的檔案系統裡（由 proxy 持有並注入；訂閱制 OAuth 能否這樣做未查證）。

**結論與比較：**

| 做法 | shell 及子行程讀憑證 | 繞過路徑 | 內建讀檔工具 | 成本 |
|---|---|---|---|---|
| Landlock shell wrapper | 擋得住（實測） | 有（codex `/bin/sh`、agy 絕對路徑） | 擋不住 | 低，不需 host root |
| AppArmor exec 轉換 | 擋得住（實測） | 沒有（exec 時由 kernel 套用） | 擋不住 | 中，需 host root 與重建 pod |
| A／B 兩個 pod | 擋得住（推測） | 有：轉送同樣是在「選 shell」這一層，與 Landlock wrapper 有一樣的繞過路徑，除非 A pod 內完全沒有其他可執行的 shell | 擋不住（A pod 持有 token） | 高：wrapper、共用卷、兩套 pod，且要處理 ISSUE-250 的信號問題 |

A／B 拆分與 AppArmor 的防護上限相同（都擋不住內建工具），但繞過路徑更多、成本更高，**不再建議**；同一個 pod 內的 AppArmor exec 轉換是目前最好的選項。下一步：為 agy-pod 寫專用 profile（只有真正的 agy 執行檔讀得到 `~/.gemini/antigravity-cli`），驗證 agy 本身、hook 與 Herdr pane 狀態照常，且 `run_command` 讀不到 token；需要修改 agy-pod 的 Deployment 並重建 pod。

### agy-pod 已套用 AppArmor 憑證隔離（2026-12-11）

依上節結論，agy-pod 改用自訂 Localhost profile。profile 與 Deployment 都是 pod 設定，不在 repo。

**設計：**
- `hdb-agy`（主容器）：以 containerd 預設 profile 為底；拒讀寫 `~/.gemini/antigravity-cli/antigravity-oauth-token*` 與 `~/.config/antigravity/credential-user-scope*`；`~/.gemini/`、`~/.gemini/antigravity-cli/`、`~/.config/`、`~/.config/antigravity/` 這幾個目錄本身拒寫（防止整個目錄改名後繞過路徑規則）；同目錄的 `settings.json` 照常可讀寫（bridge 寫入信任設定要用）；信號全部放行；只能 ptrace／讀取同 profile 的行程。執行 `~/.local/bin/agy` 時以 `Px` 切到 `hdb-agy-cli`。
- `hdb-agy-cli`（agy 本身）：可讀寫憑證；重新執行自己時留在本 profile；執行其他任何程式都以 `Px` 切回 `hdb-agy`。
- **no_new_privs 不能開：**`allowPrivilegeEscalation: false` 會開啟 no_new_privs，kernel 因此禁止切到權限更大的 profile（臨時 pod 實測：假 CLI 一執行就 `Operation not permitted`）。改由啟動腳本在 apt 之後移除所有 setuid／setgid 位元，agent 帳號無法經 setuid 程式提權；即使取得 root，AppArmor 不看 uid，照樣讀不到憑證。之後要裝的套件一律寫進 Deployment 的 apt 清單，每次啟動都是「先裝、再清」。

**臨時 pod 實測（比照 agy-pod 的 capabilities，不開 no_new_privs）：**root 與 agent 讀、複製、覆寫憑證都被拒；目錄改名被拒；`settings.json` 以暫存檔加 mv 寫入正常；假 agy 讀得到憑證，它開出的 sh／bash／dash 讀不到，也讀不到它的 `environ`／`mem`；雙向 kill 正常；從 exec 進入、疊加 `//&unconfined` 的 session 也能 kill 且讀不到憑證。

**agy-pod 實機驗收（2026-12-11 00:40–00:58 UTC）：**
- 標籤：PID 1、`herdr server`、pane shell 為 `hdb-agy`；agy 為 `hdb-agy-cli`；ssh session 為 `hdb-agy//&unconfined`。setuid／setgid 檔案 0 個。
- ssh session 讀憑證：`Permission denied`；`settings.json` 可讀。
- 真實 agy 在 Herdr pane 以 `agy -p` 執行：可正常呼叫模型（exit 0）。請它直接讀憑證時，模型自己拒絕；改請它以 `run_command` 執行工作目錄內的檢查腳本，結果：指令的標籤為 `hdb-agy`、讀憑證 `Permission denied`、`/bin/sh`／`/bin/bash`／`/usr/bin/dash` 都讀不到、讀不到 agy 的 `environ` 與 `mem`、`settings.json` 可讀。
- 互動模式：Herdr 偵測得到 agy（agent=agy，cwd 正確；狀態為 blocked，推測是新暫存目錄的信任提示，未確認），Ctrl-C 結束正常。
- ssh session 內 kill 恢復正常（ISSUE-250）。

**仍擋不住：**agy 內建的讀檔工具（`read_file`）與 agy 同一行程，讀得到憑證；token 也在 agy 的記憶體裡。

**未驗證／待辦：**
1. **token refresh 能否寫回：**驗收時 token 檔的修改時間為 00:42 UTC。若 agy 在自己的行程內寫回，不受影響；若交給子行程寫，refresh 會失敗，約一小時後 agy 失效。要在之後使用 agy 時確認修改時間有更新。
2. **NAS 重開機後 profile 要能自動載入：**2026-12-11 已把 profile 放進 host 的 `/etc/apparmor.d/`；`apparmor.service` 為 enabled，且排在 `sysinit.target` 之前，k3s 在其後才啟動，依設定判斷開機時會先載入。尚未實際重開機驗證。沒有載入時，agy-pod 會無法啟動（失敗但不外洩）。
3. **agy 更新後換了執行檔路徑：**新路徑不會切到 `hdb-agy-cli`，agy 讀不到憑證而無法運作（失敗但不外洩），要同步改 profile。
4. **herdr 讀不到 agy 的 `/proc/<pid>/cwd`、`exe`**（臨時 pod 實測為空值，`comm` 可讀）；這次互動測試 Herdr 仍顯示正確的 agent 與 cwd，長期是否影響狀態偵測待觀察。
5. **新 volume 第一次啟動：**`~/.gemini/` 目錄本身拒寫，root 啟動腳本若要建立 `~/.gemini/config` 而 `~/.gemini` 不存在，會失敗；現有 volume 已有該目錄，不受影響。
6. profile 是依 containerd 預設 profile 重寫，不是從 host 上實際執行中的那份複製；尚未逐條對照。
7. codex-pod 尚未套用。

## openab/auth-proxy 調查（2026-12-09，只讀文件與程式，未實際執行）

來源：GitHub `openabdev/auth-proxy` main 分支的 `README.md`、`deploy/k8s/pod.yaml`、`docs/session-plane.md`、`deploy/k8s/netinit/netinit.sh`、`docs/recipes/` 目錄，以及作者的開發紀錄 `https://notes.pahud.dev/auth-proxy-dev-log/`（記錄的是較舊的 commit，與 main 不一致時以 main 為準）。`docs/design/phase1.md` 只讀到前約三分之二。沒有 clone、build 或部署。

### 它怎麼讓 agent 拿不到真正的 key

- **兩把假的 key：**呼叫者金鑰（`apk_` 加 64 個十六進位字元）放在 base URL 路徑 `http://127.0.0.1:18080/ap/<caller-key>/<route>`，從 Secret 唯讀掛給 agent 容器；替身憑證（`aps_` 加 64 個十六進位字元）由 runtime 在註冊 session 時產生，放進 CLI 原本放 key 的環境變數（範例是 `KIRO_API_KEY`）。proxy 兩者都只存 sha256。
- **proxy 換上真正的 key：**每次請求都查 session 登記表（不快取），通過後從只掛在 proxy 容器的 Secret 讀出真正的 key，再以 TLS 送往上游。agent 到 proxy 是 loopback 明文，所以不需要解 TLS 就能換 header。
- **時效：**租約 15 分鐘，runtime 每 30 秒統一續約；絕對上限 12 小時，是寫死的常數，目前不能設定。撤銷是同步的，程序結束或重啟也會撤銷。
- **pod 內依 UID 分權：**agent、proxy、runtime、egress 各用不同 UID，`shareProcessNamespace: false`。root init 容器 `netinit` 只加 `NET_ADMIN`，在 OUTPUT 鏈依 UID 寫入 iptables／ip6tables 規則：agent UID 只能連 loopback 的 proxy 與 egress 兩個埠，其他（含 DNS）一律拒絕；runtime UID 只能回應已建立的連線。`netcheck` 比對實際規則與快照、`netprobe` 以 agent UID 實際試連，任一失敗 proxy 就回 503。
- **session 控制 socket：**權限 0660、群組為 runtime，agent 容器不掛載；runtime 先取一次性、30 秒有效的 nonce，再以只掛給 runtime 的 Ed25519 金鑰簽名證明身分。開發紀錄描述的舊版是 0666、沒有簽名，main 已改。
- **非模型流量（ap-egress）：**只接受 CONNECT，自己解析 DNS 並連到驗證過的位址；拒絕 IP 字面值，以及解析到私有網段、loopback、link-local 的名稱；不解 TLS、不加憑證。附帶的白名單只有 GitHub 與 npm registry。

### 限制

- **只支援 API key。**憑證來源是 Kubernetes Secret 裡的 key，沒有 OAuth refresh 的實作；`docs/recipes/` 只有 kiro-cli，沒有 Claude Code 或 Codex 的設定。「broker 持有 refresh token、agent 只拿替身 access token」只是設計目標。設計文件中列出訂閱登入不在範圍的原文段落沒有讀到。
- 只以 kiro-cli、假的上游與假的憑證測過；沒有接過真正的上游，也沒在叢集上跑完 12 小時過期。
- 沒有 release，image 仍是佔位值，CI 只能手動觸發。namespace 需要 PSA `privileged`（init 容器要 `NET_ADMIN`）。
- 作者自列：runtime 被攻破時可讀簽名金鑰並自行簽 hello；同 UID 的程序可互相花用替身憑證；簽名比對不是 constant-time；WebSocket 回 501；過期紀錄從不清理。

### 對本專案的意義

- **憑證代換目前用不上：**本專案的 pod 用 agy、codex 的訂閱制 OAuth 登入。改用它等於改成按用量計費的 API key，且 Codex、Claude Code 的設定沒有人驗證過。「agent 登入憑證」的風險仍沒有解法。
- **網路隔離可以借用：**agent 用獨立 UID、iptables owner 規則只准連 loopback 的 proxy、DNS 交給 egress、egress 拒絕 IP 字面值與私有網段、自我檢查失敗就停止服務。這套不依賴 OAuth，也直接回答第 2 階段的最大風險「agent CLI 不尊重 `HTTPS_PROXY`」：直連在 iptables 層就被拒絕，不會繞過 proxy。
- **架構差異：**它是一個 pod 一個 agent 容器；本專案是長駐 pod，經 ssh 與 herdr 跑多個 agent，另有 sshd。UID 與容器怎麼切、herdr 與 ssh 的流量怎麼放行，要另外設計，沒有實測。

## 與 DeerFlow 的比較

2026-11-13，依 bytedance/deer-flow 官方文件（`docs/guide/` 與 `backend/docs/CONFIGURATION.md`）整理；另有一篇第三方介紹文章，內容多為行銷說法，不作依據。**部分段落（CONFIGURATION.md 的沙箱 provider 與網路政策小節、skills 的導出限制）只讀到摘要而非逐字，下表標「摘要」者需再核對原文。**定位不同：DeerFlow 是自帶 Lead 與子代理的一體式引擎；本專案是 bridge 調度既有的 CLI agent，流程以卡片、PR、review、CI 為主。

| 面向 | DeerFlow（官方文件） | 本規劃 |
|---|---|---|
| 沙箱模式 | 三種：local、Docker（AIO）、Docker＋Kubernetes provisioner；**預設是 local**，文件自稱 local「不是強邊界」，host bash 預設關閉 | agent 一律在 pod；沒有「本機直接執行」的隔離宣稱（本機 agent 的權限風險另列於 ISSUE-125） |
| 出站管控 | AIO 預設 open（為相容）；可設 isolated／allowlist，allowlist 可經人工核准卡片臨時放行網域；私網、loopback、link-local、雲端 metadata 位址永不可核准；受限模式只支援本地 Docker，provisioner 模式 fail closed（摘要）；**文件未見 Kubernetes NetworkPolicy** | 第 1 階段 NetworkPolicy 已套用；第 2 階段 proxy 白名單 |
| 憑證 | 沙箱指令刻意不繼承 gateway 的 API key，需明確注入；本機 bash 輸出會脫敏；但 Lark 憑證以唯讀掛載進沙箱、沙箱內程式讀得到，文件承認要等 sidecar broker 完成；**沒有通用 token manager 或短效憑證機制** | 第 3 階段 GitHub App 短效 token；agent 登入憑證缺口見上節 |
| Kubernetes provisioner | 只有定性描述「最強隔離」；pod 的非 root、service account、資源限制、NetworkPolicy、清理細節**文件中沒找到**（指向另一份未讀的 Setup Guide） | 無法逐項比較 |
| Skills | `SKILL.md`（`name`、`description` 必填，另有 `allowed-tools`、`required-secrets` 等）；漸進載入；可依 agent 設白名單（省略＝全部、空清單＝全部停用）；安裝 `.skill` 歸檔要過確定性掃描（私鑰、shell 執行）與 LLM 掃描；`allowed-tools` 文件明講**不是安全邊界** | 白名單、唯讀、雜湊固定版本；唯讀角色由 bridge 強制，不靠 skill 的中繼資料 |
| 子代理驗證 | 「deterministic tool receipts」：回報要引用工具回執，主代理核對；沒引用的標 UNVERIFIED；`acceptance_criteria` 結果為成立／不成立／UNVERIFIED；文件明講回執驗證**不證明未引用敘述的真實性或完整性** | verify 角色回報必須 exit 0 的檢查指令；Lead 彙整是否逐項核對證據待檢視 |
| 並行 | `max_concurrent_subagents`、`max_total_per_run` | 一次一張卡，task 內依賴排序 |
| 安全定位 | 預設只綁 loopback；文件寫「Gateway admin 等同主機上的程式碼執行」；部分 IM 通道 `allowed_users` 留空代表允許所有人 | bridge 以 Discord 允許清單加提及規則限制入口 |

**可借鏡：**

- **網域核准流程：**新網域不是永久開放，而是由人核准並限時放行（對應 Discord 核准訊息）；私網、link-local、雲端 metadata 永不可核准；受限模式不支援時 fail closed。可納入第 2 階段 proxy 設計。
- **沙箱不繼承父程序憑證、明確注入：**對應 token manager 的「只發給該任務需要的」。
- **skill 宣告所需 secrets（`required-secrets`）：**bridge 只注入 skill 宣告的項目。
- **skill 安裝前掃描：**同步白名單 skill 進 pod 之前先做確定性掃描。
- **子代理回報引用回執、否則標未驗證：**可對照 Lead 彙整與 verify 的證據要求。
- **容量控制：**pod 變多時需要並行上限與單任務委派上限。

**驗證了本規劃的方向：**即使是這類產品，文件也承認沒有 token manager、沙箱內可讀憑證要等 broker、provisioner 的出站與 pod 安全設定沒有寫明；第 3 階段的短效、限 repo 的 GitHub App token 與第 1 階段的 NetworkPolicy 是目前沒看到同類做法的部分（僅依已讀文件，不代表它們沒做）。

**要提防的：**local 模式（預設）等於沒有隔離；IM 通道使用者白名單留空的語意必須明確。本專案的 Discord 授權檢查（`src/discord.ts`）對 `allowedGuildIds`、`allowedChannelIds`、`allowedUserIds` 都是「留空＝不限制該維度」（fail-open），只有 bot 開關這類控制要求使用者 ID 在清單內；部署時三者都應填寫，是否改成留空即拒絕列為後續待決項目（尚未決定、未實作）。

## 目標情境：bridge 移出 macOS，由 agent 操作 bridge（2026-12-04 評估，未實作）

使用者想要的形態：bridge server 改跑在一台由 ChatGPT（Codex）agent 操作的專用機器（下稱「agent 主機」），由它連到 pod，不再需要 macOS 主機；使用者也透過這個 agent 監控進度、提建議、改卡片、派工，偶爾讓它直接開發。本節是安全評估與前置條件，**沒有任何實作**，也沒有實機驗證。

這個形態會改變上面的威脅模型：原本把「bridge 主機本身被攻陷」列為不在範圍，現在 bridge 主機上直接跑著一個會讀外部內容（PR、review 留言、pod 回傳結果）的 agent，**bridge 主機被 prompt injection 操控變成主要風險**。

### 目前 pod 的隔離程度

依本文件與 `docs/remote-lead.md` 整理，叢集規則不在 repo，沒有逐項實測。

| 項目 | 現況 |
|---|---|
| 網路 | 第 1 階段：擋私有網段、叢集 API、link-local。公網出站**未確認**：操作者的沙盒卡描述 agy-pod 只能經 egress proxy 的網域白名單出站，但實機驗收沒有結果（ISSUE-241）；codex-pod 是否經 proxy，repo 沒有紀錄。兩者都沒實測前，以「可能全開」評估風險 |
| 叢集憑證 | 不掛 service account token |
| GitHub 憑證 | pod 上沒有；程式碼經 bundle 送入，PR 階段 reviewer 用匿名 https |
| agent 登入憑證 | 長期 OAuth 憑證放在持久儲存，agent 讀得到，沒有解法（見「agent 登入憑證」） |
| 執行身分 | 2026-12-06 實測 codex-pod：agent 以非 root 帳號執行（家目錄路徑仍是 `/root`，檔案屬於該帳號）；agy-pod 未查。沒有 gVisor 等額外沙箱 |
| 生命週期 | 長駐、多任務共用；每個任務新 session、新目錄，但家目錄、agent 設定、shell 設定會留到下一個任務 |
| codex 權限 | `helper`、`reviewer` profile 帶 `--dangerously-bypass-approvals-and-sandbox`（ISSUE-125），pod 是唯一的邊界 |
| 唯讀角色 | 靠 `afterTurn` 指紋比對，是事後偵測，不是事前禁止寫入 |
| 控制方向 | hub-and-spoke：只有 bridge 經 ssh 進 pod，pod 連不回 bridge，agent 之間互不可達 |

### 各角色放在 pod 的評估

| 角色 | 評估 | 原因 |
|---|---|---|
| review／verify／diagnose（唯讀） | 可接受 | 就是現有隔離的設計對象；最壞情況是外洩程式碼（公開 repo）與 agent 登入憑證 |
| 遠端 Lead（ISSUE-225 第 1、2 階段） | 尚可 | Lead 在 pod 上唯讀，只回指派計畫 JSON，由 bridge 解析執行；被誘導最多排出壞計畫，後面仍有不同種類的 verify／review、PR、CI |
| implement／fixer（寫入；第 3、4 階段未完成） | 需先補強 | 寫入結果以 patch 帶回 bridge 主機的 worktree，之後在 bridge 主機上跑 `npm test` 與本機 verify：產生程式的 pod 有隔離，**執行程式的 bridge 主機沒有** |
| 有控制權的 Lead（監控、改卡、派工、開發） | 目前不可行 | 需要下 bridge 指令與改卡片，等於開一條 pod 往 bridge 的控制通道，打破 hub-and-spoke；加上公網出站可能全開（未確認，見上表）與可寫的長駐家目錄，一次 prompt injection 就能持續操控整套流程 |

### 隔離 pod 擋不住的路徑

1. **L2 自動 merge：**非敏感路徑（例如一般 `src/`）的 PR 在 L2 會自動 merge。implement 寫入惡意程式並騙過 review、verify、CI，就會進主線，之後以 bridge 的身分執行。與 agent 跑在哪裡無關。
2. **長駐 pod 被汙染：**前一個任務改了 agent 設定、skill 目錄或 shell 設定，會影響下一個任務（含 reviewer）。agent 帳號對自己的家目錄（含 agent 設定）可寫，又放在持久儲存，「skill 唯讀」目前擋不住；非 root 只擋得住改系統檔，擋不住改自己的設定。
3. **公網出站：**若沒有網域白名單，agent 登入憑證與任務內容可以直接送往任意外部網站；即使有白名單，仍可經白名單內的網域（例如 GitHub）送出，而且 proxy 不解 TLS、看不到內容。
4. **pod 產生的程式在 bridge 主機上執行：**見上表 implement／fixer。

### bridge 主機由 agent 操作時的前置條件

agent 與 bridge 若以同一個身分跑在同一台機器，agent 讀得到 `policy.yml`、`config.json`（Discord bot token、GitHub 憑證）、連 pod 的 ssh 設定與 state 目錄，可以自己把 repo 升成 L2、直接 merge、直接進 pod；等於沒有任何分權。所以：

1. **bridge 與 agent 分開身分：**bridge 以獨立 OS 帳號或容器執行；policy、config、憑證、state 目錄由 bridge 帳號擁有，agent 帳號不可讀寫。policy 維持使用者手寫，agent 改不到。
2. **agent 只經 Gateway 操作 bridge：**白名單工具對應既有 `card` 指令（查詢、建立 draft 卡、設 ready、觸發 `card review`），參數驗證；**不開放** pane 送字、shell、修改 policy、merge、重啟與部署。
3. **寫入類動作要人確認：**Gateway 先回傳待確認動作，使用者在 Discord 確認後才執行；agent 被誘導也無法自行完成。
4. **agent 自己開發：**在獨立 clone 與 worktree，用獨立的 GitHub 身分（只限本 repo 的 fine-grained token 或 GitHub App，不能 merge、不能繞過 ruleset），只能開 PR；commit 作者用 noreply 並做去識別化審核。
5. **GitHub 端強制：**以 CODEOWNERS 加「需要 code owner review」讓敏感路徑非得使用者核准；評估是否把 `src/` 也納入，堵住上面的 L2 路徑。現在「敏感路徑要人 merge」只由 bridge 程式擋，持有 merge 權的 token 可以繞過。
6. **pod 產生的程式不在 bridge 主機執行：**verify 與 `npm test` 移進 pod 或可丟棄的 runner。
7. **Discord 授權填滿：**`allowedGuildIds`、`allowedChannelIds`、`allowedUserIds` 目前留空即不限制（見上節），三者都要填。
8. **稽核與緊急停止：**每次 Gateway 呼叫寫入卡片流程紀錄並通知 Discord；設頻率上限；一個開關同時停掉 Gateway、agent 的 GitHub 憑證與 autopick。
9. **資料外送：**agent 看得到的內容都會送到模型供應商，Gateway 回傳前遮蔽路徑、位址與 id，diff 只回摘要。若 agent 由供應商雲端（例如手機 App 的 connector）呼叫，Gateway 需要公開 HTTPS 入口：用 tunnel 加 OAuth，只允許使用者一個帳號，本機不開埠。

### 建議順序

1. GitHub 端 CODEOWNERS 與 code owner review（不論 bridge 放哪裡都值得做）。
2. pod 補強：確認每個 pod 都以非 root 執行（codex-pod 已是）、agent 設定與 skill 唯讀掛載、寫入角色每任務重置家目錄或用一次性 pod、第 2 階段 egress proxy。
3. verify 與 `npm test` 移出 bridge 主機。
4. bridge 搬到 agent 主機，與 agent 分開身分；agent 先只經 Gateway 做唯讀監控。
5. 開放建立 draft 卡、設 ready、派工，經 Discord 確認。
6. 最後才開放 agent 自己開發。

不建議：讓 pod 內的 agent 擔任有控制權的 Lead。pod 維持唯讀角色與只產生計畫的遠端 Lead；控制權留在 bridge 與 Gateway。

### 未確認

- agent 主機的實際形態：agent 在該機執行或由供應商雲端操作、能否限制在指定 OS 帳號，都未確認。
- bridge 在非 macOS 主機上執行（Herdr、hook socket、`scripts/run.sh`）沒有驗證過。
- Gateway、確認流程、bridge 與 agent 分帳號都沒有設計細節與實作。

## 未驗證項目

- 各 agent CLI（agy 等）是否支援經 proxy 出站（若改用 auth-proxy 式的 UID 加 iptables 規則，不支援的 CLI 會直接連不上，而不是繞過 proxy）。
- agy-pod、codex-pod 目前實際的出站設定（ISSUE-241）。
- proxy 白名單的完整網域清單（需觀察 log 才知道）。
- NetworkPolicy 對 proxy 的行為在目前叢集 CNI 的實測。
- token manager 與 bridge 的認證方式與租約回收。
- 私有 repo 的 PR 階段 reviewer 流程（目前只支援匿名 https 的公開 repo）。
- 各種 agent 的 skill 位置與格式、是否有「信任子資料夾」之類的限制。
- agent 登入憑證的外部注入或更小範圍憑證是否可行。
- 預建映像與長駐 pod 自動恢復（herdr server 自動啟動）的做法。
  - **第一筆實機證據（2026-12-11，pod 所在主機重開機一次）：**主機重開機前確認 bridge 沒有進行中的遠端任務（`active-streams.json` 為空、沒有執行中的 Team 任務）。重開機後 codex-pod、agy-pod 都由部署定義裡的啟動腳本自動恢復，沒有人工介入：herdr server 以 agent 身分自動啟動，`herdr pane list` 正常回應，bridge 的 `machine-status.json` 兩台都回到 `connected`。從 pod 重新啟動到 bridge 恢復連線約 4 分鐘。
  - **期間 bridge 顯示 `unreachable` 的原因：**bridge 經 ssh 連進 pod 時使用的 sshd 設定 `/etc/hdb-sshd/sshd_config`，由啟動腳本在 apt 安裝（含 `openssh-server`）之後才產生；在那之前 ssh 會因找不到 `sshd` 或設定檔而失敗。設定檔產生後，bridge 自動回到 `connected`。
  - **agy-pod 首次 apt 連不上 egress proxy：**啟動 log 出現連不上 egress proxy、抓不到套件索引的錯誤，推測是 proxy pod 比 agy-pod 晚就緒；啟動腳本既有的 apt 重試（最多 5 次）接手，sshd 等套件最後都裝好。
  - **重開機後原本的 agent session 會結束：**codex-pod 上原本閒置的 codex session 不會保留，herdr 還原的 pane 只剩 shell；之後 bridge 派工會開新 session。這是預期行為，但代表重開機前未完成的遠端工作會中斷。
  - **仍未驗證：**這只是一個樣本；沒有測試 bridge 在恢復期間收到派工的行為，也沒有預建映像（恢復時間主要花在每次重新安裝套件）。
- DeerFlow 的 Provisioner Setup Guide、`SECURITY.md`、compose 檔與 `config.example.yaml` 尚未讀取；其文件對「CLI 憑證目錄是否預設掛載」前後自相矛盾，未核實。

## 後續

每階段開獨立卡片與 PR，並依 AGENTS.md 更新 `docs/known-issues.md`、`SPEC.md`；實機驗證與單元測試分開記錄。
