// task 內 remote 唯讀角色：工作副本快照 bundle 經 ssh stdin 送到 pod；不推送到 origin、不動分支與 index。細節只進 console。

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isProfileAllowedOnMachine, type AgentProfile } from "./agent-pool.js";
import { AGENT_ONLY_SHELL, doneAsReady, waitUntilReady } from "./agent-ready.js";
import { REMOTE_CLEANUP_ITEMS } from "./card-events.js";
import { disconnectedMachineFromReason } from "./autopick.js";
import { assertFreshProfile } from "./card-role-assignment.js";
import { settleWorkingAgent } from "./lead-settle.js";
import { assertReadyIdentity, type RoleCleanupReason } from "./card-role-session.js";
import { captureCodingTree, digest } from "./coding-version.js";
import { remoteTrustEditor } from "./remote-agy-trust.js";
import { applyRemoteResult, assertCleanBase, fetchRemoteResult, type RemoteFetch } from "./remote-write-result.js";
import { GIT, LONG_MS, MARKER_FILE, RemoteFailure, SHA, SHORT_MS, assertRemoteValue, cardHash, githubOriginRepo, markerContent, must } from "./remote-checkout.js";
import { remoteCheckoutDir, remoteFingerprint, removeRemoteCheckout, verifyCheckoutPath, type RemoteExec, type RemoteReviewDeps } from "./remote-checkout.js";
import type { PendingRemoteCleanup } from "./remote-cleanup-queue.js";
import type { MachineConfig } from "./machines.js";
import type { AgentRecord } from "./types.js";

export const MAX_BUNDLE_BYTES = 50 * 1024 * 1024;
const REF = /^refs\/hdb-snapshot\/[0-9a-f]{16}$/;
/** 固定身分與時間：同樣的內容與 HEAD 得到同一個快照 sha。 */
const IDENTITY = Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap((w) => [[`GIT_${w}_NAME`, "hdb-snapshot"], [`GIT_${w}_EMAIL`, "hdb-snapshot@invalid"], [`GIT_${w}_DATE`, "@0 +0000"]]));

export type LocalGit = (args: string[], env?: Record<string, string>) => string;
export const localGit = (cwd: string): LocalGit => (args, extra = {}) =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-C", cwd, ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_OPTIONAL_LOCKS: "0", ...extra },
  });

export const treeDigest = (cwd: string): string => digest(JSON.stringify(captureCodingTree(cwd)));

export type LocalSnapshot = { sha: string; tree: string; ref: string; bundle: string; bytes: number; digest: string; dispose(): void };

/** 暫時 index 做快照 commit（含未追蹤）；前後指紋不同作廢；bundle 只含 origin 沒有的物件，超過上限不送。 */
export function createLocalSnapshot(cwd: string, git: LocalGit = localGit(cwd), maxBytes = MAX_BUNDLE_BYTES, digestOf = treeDigest): LocalSnapshot {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hdb-snapshot-"));
  const ref = `refs/hdb-snapshot/${randomBytes(8).toString("hex")}`;
  let refMade = false;
  const dropRef = () => {
    if (refMade) {
      try {
        git(["update-ref", "-d", ref]);
        refMade = false;
      } catch (error) {
        console.error(`remote snapshot: 暫時 ref 刪除失敗 ${ref}: ${String(error)}`);
      }
    }
  };
  const dispose = () => (dropRef(), fs.rmSync(tmp, { recursive: true, force: true }));
  try {
    const before = digestOf(cwd);
    const env = { GIT_INDEX_FILE: path.join(tmp, "index") };
    git(["read-tree", "HEAD"], env);
    git(["add", "-A"], env);
    const tree = git(["write-tree"], env).trim();
    // ISSUE-216：工作樹乾淨（tree 等於 HEAD）且 HEAD 還沒推到 origin（例如 bridge 剛 commit 的遠端寫入交付）時，
    // 直接用 HEAD 當快照；多包一層空的 hdb snapshot commit 會讓遠端 verifier 的 HEAD 看不到交付。
    const head = git(["rev-parse", "HEAD", "HEAD^{tree}"]).trim().split("\n");
    const cleanUnpublished = head[1] === tree && git(["rev-list", "-n1", "HEAD", "--not", "--remotes=origin"]).trim() !== "";
    const sha = cleanUnpublished ? head[0]! : git(["commit-tree", "--no-gpg-sign", tree, "-p", "HEAD", "-m", "hdb snapshot"], IDENTITY).trim();
    if (!SHA.test(tree) || !SHA.test(sha)) throw new RemoteFailure("快照建立失敗", "sha");
    if (digestOf(cwd) !== before) throw new RemoteFailure("快照已作廢", "建立快照時本機工作樹改變");
    git(["update-ref", ref, sha]);
    refMade = true;
    const bundle = path.join(tmp, "snapshot.bundle");
    git(["bundle", "create", bundle, ref, "--not", "--remotes=origin"]);
    dropRef();
    const bytes = fs.statSync(bundle).size;
    if (bytes > maxBytes) throw new RemoteFailure("快照 bundle 超過大小上限", `${bytes} bytes`);
    return { sha, tree, ref, bundle, bytes, digest: before, dispose };
  } catch (error) {
    dispose();
    throw error instanceof RemoteFailure ? error : new RemoteFailure("快照建立失敗", String(error));
  }
}

/** 建目錄與 marker 同一指令，之後失敗都有 marker 可清。 */
const MKDIR_SCRIPT = `mkdir -- "$1" || exit 1; { mkdir -- "$1/.git" && printf %s "$2" > "$1/.git/${MARKER_FILE}"; } || { rm -rf -- "$1"; exit 1; }`;

/** pod：目錄須不存在；HEAD 與 tree 須等於快照；取消在步驟之間中止。 */
export async function prepareRemoteSnapshot(
  exec: RemoteExec,
  input: { root: string; dir: string; owner: string; repo: string; cardHash: string; snapshot: Pick<LocalSnapshot, "sha" | "tree" | "ref" | "bundle"> },
  onOwned: () => void,
  maxBytes = MAX_BUNDLE_BYTES,
  signal?: AbortSignal,
): Promise<void> {
  const { dir, snapshot: snap } = input;
  assertRemoteValue("dir", dir);
  assertRemoteValue("cardHash", input.cardHash);
  if (!SHA.test(snap.sha) || !SHA.test(snap.tree) || !REF.test(snap.ref)) throw new RemoteFailure("參數不合法", "snapshot sha／ref");
  const url = assertRemoteValue("url", `https://github.com/${input.owner}/${input.repo}.git`);
  const file = `${dir}/.git/hdb-snapshot.bundle`;
  const probe = await exec(["timeout", "-k", "1", "5", "true"], SHORT_MS);
  if (probe.code !== 0) throw new RemoteFailure("遠端缺少 timeout", `exit ${probe.code}`);
  if (await verifyCheckoutPath(exec, input.root, dir)) throw new RemoteFailure("快照目錄已存在");
  await must(exec, ["sh", "-c", MKDIR_SCRIPT, "sh", dir, markerContent(input.cardHash)], "marker 寫入失敗");
  onOwned();
  const step = async (argv: string[], label: string, ms = SHORT_MS) => (signal?.throwIfAborted(), must(exec, argv, label, ms));
  await step([...GIT, "init", "--quiet", "--", dir], "clone 失敗");
  await step([...GIT, "-C", dir, "remote", "add", "origin", url], "clone 失敗");
  await step([...GIT, "-C", dir, "fetch", "--no-tags", "--no-recurse-submodules", "--quiet", "origin"], "clone 失敗", LONG_MS);
  signal?.throwIfAborted();
  if ((await exec(["sh", "-c", 'head -c "$2" > "$1"', "sh", file, String(maxBytes + 1)], LONG_MS, snap.bundle)).code !== 0) throw new RemoteFailure("bundle 傳送失敗");
  await step([...GIT, "-C", dir, "bundle", "verify", "--quiet", file], "bundle 驗證失敗");
  // 讀 bundle 走 file transport，只在這一步開放。
  await step([...GIT, "-c", "protocol.file.allow=always", "-C", dir, "fetch", "--no-tags", "--quiet", file, `${snap.ref}:refs/hdb/snapshot`], "fetch 失敗", LONG_MS);
  await step([...GIT, "-C", dir, "checkout", "--quiet", "--detach", "refs/hdb/snapshot"], "checkout 失敗");
  const [head, tree] = (await must(exec, [...GIT, "-C", dir, "rev-parse", "HEAD", "HEAD^{tree}"], "讀取 HEAD 失敗")).trim().split("\n");
  if (head !== snap.sha || tree !== snap.tree) throw new RemoteFailure("HEAD 與快照 sha 不符");
  await must(exec, ["rm", "-f", "--", file], "bundle 刪除失敗");
}

export type RemoteRoleDeps = Pick<RemoteReviewDeps, "machine" | "exec" | "originUrl" | "createWorkspace" | "closeWorkspace" | "closeWorkspaceLabeled" | "panePort" | "startAgent" | "sleep" | "onCleanupPending"> & {
  snapshot?(cwd: string): LocalSnapshot;
  treeDigest?(cwd: string): string;
  /** implement（寫入模式）取回遠端改動用；沒給就不能派 implement。 */
  fetch?(machine: MachineConfig): RemoteFetch;
  localGit?(cwd: string): LocalGit;
};

/**
 * 從遠端角色 `cleanup()` 回傳的說明字串（`（cleanup_pending：workspace、trust、directory）`）取出沒清成的固定項目。
 * 沒有 `cleanup_pending`、不是字串（例如沒有回傳）或沒有認得的項目時回傳空陣列；順序固定為 workspace、trust、directory（ISSUE-235）。
 */
export function remoteCleanupPendingItems(note: unknown): string[] {
  if (typeof note !== "string") return [];
  const marker = note.indexOf("cleanup_pending：");
  if (marker < 0) return [];
  const tail = note.slice(marker + "cleanup_pending：".length);
  return REMOTE_CLEANUP_ITEMS.filter((item) => tail.includes(item));
}

/** 失敗不 fallback 本機。cleanup：blocked／timeout／uncertain 保留（與 card-role-session 對同一 RoleCleanupReason 一致）；workspace 沒關成不刪目錄，記 cleanup_pending。 */
export async function startRemoteRole(
  deps: RemoteRoleDeps,
  input: { machineId: string; cardId?: string; role: string; key: string; cwd: string; profile: AgentProfile; name: string; signal?: AbortSignal },
): Promise<{ agent: AgentRecord; continuity: "new-session"; cleanup(reason?: RoleCleanupReason): Promise<string | void>; afterTurn(): Promise<void> }> {
  const { machineId: id, profile } = input;
  const fail = (label: string, detail: unknown = label): Error => {
    console.error(`remote role ${id}: ${label}: ${(detail as Partial<RemoteFailure>)?.detail ?? String(detail)}`);
    return new Error(`遠端角色失敗：${label}`);
  };
  try {
    assertFreshProfile(profile);
  } catch (error) {
    throw fail("profile 不可續接既有 session", error);
  }
  if (!isProfileAllowedOnMachine(profile, id))
    throw fail("profile 不可在這個 machine 使用", profile.id);
  const machine = deps.machine(id);
  const open = machine?.cardReview;
  if (!machine || !open?.kinds.includes(profile.kind)) throw fail("machine 未開放這個 agent 種類");
  if (input.role === "lead" && !open.lead) throw fail("machine 未開放遠端 Lead");
  if (input.role === "lead" && !machine.hookSocket) throw fail("machine 沒有設定 hookSocket，不能當 Lead");
  if (input.role === "verify" && !open.toolchain) throw fail("verify 不可用（machine 沒有工具鏈）");
  // implement／fixer 是寫入角色（ISSUE-171）：machine 要明確開放、要有取回通道；改動由 bridge 取回後在本機 commit。
  const write = input.role === "implement" || input.role === "fixer";
  if (write && !open.write) throw fail(`${input.role} 不可用（machine 沒有開放寫入）`);
  if (write && !deps.fetch) throw fail(`${input.role} 不可用（沒有取回通道）`);
  const origin = githubOriginRepo((await deps.originUrl(input.cwd)).trim());
  if (!origin) throw fail("origin 不是 GitHub repo，不在遠端 clone");
  const exec = deps.exec(machine);
  const { root } = open;
  // task 內快照與 PR 階段 remote reviewer 用不同的目錄名與 marker（key 加前綴），任一邊留下的目錄不會擋住或被另一邊接管。
  const scoped = `task-snapshot:${input.key}`;
  const dir = remoteCheckoutDir(root, origin.owner, origin.repo, scoped);
  const hash = cardHash(scoped);
  const label = `task-${hash}-${randomBytes(4).toString("hex")}`;
  const st = { owned: false, uncertain: false, attempted: false, workspace: "", trust: false, trustUnknown: false };
  const trust = { root, dir, cardHash: hash };
  // agy 與 codex 在新資料夾都會停在「信任資料夾」提示（ISSUE-113、ISSUE-174）；其他種類不寫信任。
  const editTrust = remoteTrustEditor(profile.kind);
  let cleaned: Promise<string> | undefined;
  const cleanup = (reason: RoleCleanupReason = "completed") =>
    (cleaned ??= (async () => {
      if (reason === "blocked" || reason === "timeout" || reason === "uncertain") {
        console.error(`remote role ${id}: cleanup_pending workspace ${st.workspace} directory ${dir}: ${reason}，保留給人處理`);
        return `（cleanup_pending：workspace、${st.trust || st.trustUnknown ? "trust、" : ""}directory）`;
      }
      const pending: PendingRemoteCleanup["pending"][number][] = [];
      let closed = true;
      const byLabel = async () => {
        for (let i = 0; i < 3; i++) {
          if (i) await (deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(2000);
          if ((await deps.closeWorkspaceLabeled(id, label)) > 0) return;
        }
        throw new Error("label not found");
      };
      const close = st.workspace ? deps.closeWorkspace(id, st.workspace, { label, path: dir }) : st.attempted ? byLabel() : undefined;
      await close?.catch(() => (closed = false));
      if (!closed) pending.push("workspace");
      if (editTrust && (st.trust || st.trustUnknown)) {
        if (!closed && deps.onCleanupPending) pending.push("trust");
        else await editTrust(exec, trust, false).catch(() => void pending.push("trust"));
      }
      if (st.trustUnknown && !pending.includes("trust")) pending.push("trust");
      if (st.owned && (st.uncertain || !closed)) pending.push("directory");
      else if (st.owned) await removeRemoteCheckout(exec, root, dir, hash).catch(() => void pending.push("directory"));
      if (pending.length) {
        try {
          deps.onCleanupPending?.({
            machineId: id, ...(input.cardId ? { cardId: input.cardId } : {}), ...(st.workspace ? { workspaceId: st.workspace } : {}),
            label, path: dir, root, cardHash: hash, pending, trustKind: profile.kind,
            trustUnknown: st.trustUnknown, directoryUncertain: st.uncertain,
          });
        } catch {
          /* Reporting pending cleanup must not interrupt the original result. */
        }
      }
      if (pending.length) console.error(`remote role ${id}: cleanup_pending ${pending.join(",")} label ${label}${st.workspace ? ` workspace ${st.workspace}` : ""} directory ${dir}（${reason}）`);
      return pending.length ? `（cleanup_pending：${pending.join("、")}）` : "";
    })());
  let digestAtSnapshot: string;
  let baseTree = "";
  let before = "";
  let agent: AgentRecord;
  try {
    const snap = (deps.snapshot ?? createLocalSnapshot)(input.cwd);
    digestAtSnapshot = snap.digest;
    baseTree = snap.tree;
    try {
      // 寫入模式的 commit 是「HEAD＋遠端 patch」，派工前本機工作樹必須乾淨。
      if (write) assertCleanBase((deps.localGit ?? localGit)(input.cwd), snap.tree);
      await prepareRemoteSnapshot(exec, { root, dir, ...origin, cardHash: hash, snapshot: snap }, () => (st.owned = true), undefined, input.signal);
    } finally {
      snap.dispose();
    }
    input.signal?.throwIfAborted();
    st.attempted = true;
    const ws = await deps.createWorkspace(id, dir, label);
    if (![ws.workspaceId, ws.paneId].every((v) => v.startsWith(`${id}:`))) throw new RemoteFailure("workspace 失敗", "unprefixed id");
    st.workspace = ws.workspaceId;
    if (editTrust)
      try {
        st.trust = await editTrust(exec, trust, true);
      } catch (error) {
        st.trustUnknown = error instanceof RemoteFailure && error.uncertain;
        throw error;
      }
    input.signal?.throwIfAborted();
    // 唯讀基準要在 Agent 啟動之前取（與 card-review-flow 一致），啟動期間寫進 pod 工作樹的檔案不會被算進基準。
    if (!write) before = await remoteFingerprint(exec, dir);
    const args = [...(profile.args ?? []), ...(profile.model ? [profile.modelFlag!, profile.model] : [])];
    const started = await deps.startAgent({ paneId: ws.paneId, kind: profile.kind, name: input.name, ...(args.length ? { args } : {}) });
    const port = deps.panePort(id);
    const readyRole = input.role === "lead" ? "Lead" : "Worker";
    const ready = await waitUntilReady({ panePort: doneAsReady(port), role: readyRole, expectedKind: profile.kind }, { paneId: started.pane_id, terminalId: started.terminal_id }, started.agent_status === "done" ? { ...started, agent_status: "idle" } : started);
    if (!ready.ok) {
      const label = ready.reason.startsWith(`${readyRole} 的 ${AGENT_ONLY_SHELL}`)
        ? AGENT_ONLY_SHELL
        : `${readyRole} 沒有就緒`;
      throw new RemoteFailure(label, ready.reason);
    }
    const readWorker = async () =>
      (await port.listAgentsWithWorkspaceNames()).find((a) => a.pane_id === started.pane_id);
    const live = await readWorker();
    if (!live) throw new RemoteFailure("Worker 就緒後 pane 已不存在");
    if (!live.agent?.trim()) throw new RemoteFailure(AGENT_ONLY_SHELL);
    assertReadyIdentity(started, live, profile.kind, ws.workspaceId, id);
    // ISSUE-214: startup can briefly report working after the readiness check.
    const settled = await settleWorkingAgent(readWorker, live);
    input.signal?.throwIfAborted();
    if (!settled.agent?.trim()) throw new RemoteFailure(AGENT_ONLY_SHELL);
    assertReadyIdentity(live, settled, profile.kind, ws.workspaceId, id);
    if (profile.model && settled.model && settled.model !== profile.model) throw new RemoteFailure("身分不符", "model");
    agent = { ...settled, machine: id, profileId: profile.id, ...(profile.model ? { model: profile.model, modelEvidence: "launch" } : {}) };
  } catch (error) {
    if (error instanceof RemoteFailure && error.uncertain) st.uncertain = true;
    const reason = error instanceof RemoteFailure ? error.label : input.signal?.aborted ? "已取消" : /身分已改變/.test(String(error)) ? "身分不符" : "準備失敗";
    const note = await cleanup("before_dispatch_failure");
    const disconnected = error instanceof Error && error.message === "machine 已斷線"
      ? id : disconnectedMachineFromReason(error);
    throw fail(`${disconnected === id ? `machine 已斷線（${id}）` : reason}${note}`, error);
  }
  const afterTurn = async () => {
    if (write) {
      // 本機工作樹自快照後不能被改動；之後取回、驗證、套用、commit，任何一步失敗都不採用（本機已還原）。
      try {
        if ((deps.treeDigest ?? treeDigest)(input.cwd) !== digestAtSnapshot) throw new RemoteFailure("快照已作廢（本機工作樹已改變），結果不採用");
        const result = await fetchRemoteResult(exec, deps.fetch!(machine), { dir, baseTree });
        const applied = applyRemoteResult((deps.localGit ?? localGit)(input.cwd), { patch: result.patch, expectedTree: result.tree, message: `hdb remote ${input.role} (${id})` });
        console.error(`remote role ${id}: ${input.role} 已套用 ${applied.files.length} 個檔案，commit ${applied.headAfter.slice(0, 12)}`);
      } catch (error) {
        if (error instanceof RemoteFailure && error.uncertain) st.uncertain = true;
        throw fail(error instanceof RemoteFailure ? error.label : "套用遠端改動失敗", error);
      }
      return;
    }
    const after = await remoteFingerprint(exec, dir).catch((error: unknown) => {
      if (error instanceof RemoteFailure && error.uncertain) st.uncertain = true;
      throw fail("唯讀檢查失敗", error);
    });
    if (after !== before) throw fail("遠端工作樹在唯讀角色中被改動，結果不採用");
    let local: string;
    try {
      local = (deps.treeDigest ?? treeDigest)(input.cwd);
    } catch (error) {
      throw fail("唯讀檢查失敗", error instanceof Error ? error.message.split("\n")[0] : "本機讀取失敗");
    }
    if (local !== digestAtSnapshot) throw fail("快照已作廢（本機工作樹已改變），結果不採用");
  };
  // ISSUE-235：回傳清理說明（「（cleanup_pending：…）」或空字串），呼叫端才能把沒清成的項目記到卡片；原本 `void` 掉了。
  return { agent, continuity: "new-session", cleanup: async (reason) => await cleanup(reason), afterTurn };
}
