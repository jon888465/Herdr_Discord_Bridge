// 卡片與它的 worktree 的索引（階段 3b）。
//
// 用途：(1) `card cleanup <id>` 找得到要移除哪個 worktree workspace；(2) 只放行「bridge 自己建立並
// 記錄」的 worktree workspace（`allowedWorkspaceIds` 規則，使用者 2026-11-02 決定）；(3) 一張卡
// 同時只能有一個作用中的 worktree。這只是索引，不是權威資料：worktree 是否存在以 Herdr／git 為準。

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isCardId } from "./card.js";
import { workspacePath, type WorkspaceRecord } from "./types.js";

export interface CardWorktree {
  cardId: string;
  /** worktree 自己的 Herdr workspace。 */
  workspaceId: string;
  /** 建立時卡片所在 thread 路由的 workspace；授權以它為前提。 */
  sourceWorkspaceId: string;
  /** worktree 的絕對路徑。 */
  path: string;
  /** 來源 repo 的絕對路徑。 */
  repoPath: string;
  branch: string;
  /** UTC，`YYYY-MM-DDTHH:MM:SSZ`。 */
  createdAt: string;
  removedAt?: string;
}

/** 解開符號連結後的路徑；路徑已不存在時解開仍存在的上層。 */
function canonicalPath(target: string): string {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    return parent === resolved
      ? resolved
      : path.join(canonicalPath(parent), path.basename(resolved));
  }
}

export function samePath(a: string, b: string): boolean {
  return canonicalPath(a) === canonicalPath(b);
}

export interface WorkspaceIdentity {
  label?: string;
  path?: string;
}

export function workspaceCheckoutPath(workspace: WorkspaceRecord): string | undefined {
  const checkoutPath = workspace.worktree?.checkout_path;
  return typeof checkoutPath === "string" && checkoutPath ? checkoutPath : workspacePath(workspace);
}

export function workspaceLabel(workspace: WorkspaceRecord): string | undefined {
  return workspace.label || workspace.name;
}

export function workspaceIdentityOf(workspace: WorkspaceRecord): WorkspaceIdentity | undefined {
  const label = workspaceLabel(workspace);
  const path = workspaceCheckoutPath(workspace);
  return label || path ? { ...(label ? { label } : {}), ...(path ? { path } : {}) } : undefined;
}

export function matchesWorkspaceIdentity(
  workspace: WorkspaceRecord | undefined,
  expected: WorkspaceIdentity & {
    workspaceId: string;
    machine?: string;
    remote?: boolean;
    terminalIds?: readonly string[];
    paneIds?: readonly string[];
  },
): boolean {
  if (!workspace || typeof workspace !== "object" || workspace.workspace_id !== expected.workspaceId)
    return false;
  if (expected.path) {
    if (expected.remote) {
      const actualPath = workspaceCheckoutPath(workspace);
      if (actualPath) {
        if (!path.posix.isAbsolute(actualPath) || !path.posix.isAbsolute(expected.path))
          return false;
        if (path.posix.normalize(actualPath).replace(/\/+$/, "") !==
            path.posix.normalize(expected.path).replace(/\/+$/, ""))
          return false;
      } else if (!expected.label) return false;
    } else if (!isCardWorktreeWorkspace(workspace, { workspaceId: expected.workspaceId, path: expected.path })) {
      return false;
    }
  }
  if (expected.label) {
    const label = workspaceLabel(workspace);
    if (!label || (label !== expected.label && (!expected.machine || label !== `${expected.machine}:${expected.label}`)))
      return false;
  }
  if ((expected.terminalIds?.length || expected.paneIds?.length) && Array.isArray(workspace.agents))
    return workspace.agents.some((agent) =>
      expected.terminalIds?.includes(agent.terminal_id) || expected.paneIds?.includes(agent.pane_id),
    );
  return true;
}

export function isCardWorktreeWorkspace(
  workspace: WorkspaceRecord | undefined,
  worktree: Pick<CardWorktree, "workspaceId" | "path">,
): boolean {
  if (!workspace || typeof workspace !== "object" || workspace.workspace_id !== worktree.workspaceId)
    return false;
  const actualPath = workspaceCheckoutPath(workspace);
  return typeof actualPath === "string" && path.isAbsolute(actualPath) &&
    path.isAbsolute(worktree.path) && samePath(actualPath, worktree.path);
}

export async function restoreCardWorktreeAuthorization(options: {
  allowed: string[];
  listEntries: () => readonly CardWorktree[];
  listWorkspaces: () => Promise<readonly WorkspaceRecord[]>;
  authorize: (allowed: string[], sourceWorkspaceId: string, workspaceId: string) => void;
  logError?: (message: string) => void;
  formatError?: (error: unknown) => string;
}): Promise<string[]> {
  if (options.allowed.length === 0) return [];
  const log = options.logError ?? console.error;
  const fmt = options.formatError ?? ((error) => error instanceof Error ? error.message : "unknown error");

  let entries: readonly CardWorktree[];
  try {
    entries = options.listEntries();
  } catch (error) {
    log(`Card worktree index unavailable: ${fmt(error)}`);
    return [];
  }
  const active = entries.filter((entry) => !entry.removedAt);
  if (active.length === 0) return [];

  let workspaces: readonly WorkspaceRecord[];
  try {
    workspaces = await options.listWorkspaces();
    if (!Array.isArray(workspaces)) throw new Error("expected an array of workspaces");
  } catch (error) {
    const reason = fmt(error).replace(/[\r\n]+/g, " ");
    log(`Card worktree authorization not restored (Herdr workspace list unavailable): ${reason}`);
    return [];
  }

  const added: string[] = [];
  for (const entry of active) {
    if (!workspaces.some((workspace) => isCardWorktreeWorkspace(workspace, entry))) continue;
    const alreadyAllowed = options.allowed.includes(entry.workspaceId);
    options.authorize(options.allowed, entry.sourceWorkspaceId, entry.workspaceId);
    if (!alreadyAllowed && options.allowed.includes(entry.workspaceId)) added.push(entry.workspaceId);
  }
  return added;
}

interface FileShape {
  version: 1;
  worktrees: CardWorktree[];
  /** ISSUE-221：bridge 讓 Herdr 開出來的 repo 主 workspace（repo 路徑 → workspace id）；使用者自己開的不記。 */
  repoWorkspaces?: Record<string, string>;
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,63}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,80}$/;
const CONTROL = /[\u0000-\u001F\u007F]/;

function validTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    TIME.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function absolute(value: unknown): value is string {
  return (
    typeof value === "string" &&
    path.isAbsolute(value) &&
    value.length <= 1024 &&
    !CONTROL.test(value)
  );
}

function assertEntry(item: unknown, label: string): CardWorktree {
  const entry = item as Partial<CardWorktree> | null;
  if (!entry || typeof entry !== "object")
    throw new Error(`${label}: not an object`);
  if (typeof entry.cardId !== "string" || !isCardId(entry.cardId))
    throw new Error(`${label}: invalid cardId`);
  if (
    typeof entry.workspaceId !== "string" ||
    !WORKSPACE_ID.test(entry.workspaceId)
  )
    throw new Error(`${label}: invalid workspaceId`);
  if (
    typeof entry.sourceWorkspaceId !== "string" ||
    !WORKSPACE_ID.test(entry.sourceWorkspaceId)
  )
    throw new Error(`${label}: invalid sourceWorkspaceId`);
  if (!absolute(entry.path)) throw new Error(`${label}: invalid path`);
  if (!absolute(entry.repoPath)) throw new Error(`${label}: invalid repoPath`);
  if (typeof entry.branch !== "string" || !BRANCH.test(entry.branch))
    throw new Error(`${label}: invalid branch`);
  if (!validTime(entry.createdAt)) throw new Error(`${label}: invalid time`);
  if (entry.removedAt !== undefined && !validTime(entry.removedAt))
    throw new Error(`${label}: invalid removedAt`);
  return {
    cardId: entry.cardId,
    workspaceId: entry.workspaceId,
    sourceWorkspaceId: entry.sourceWorkspaceId,
    path: entry.path,
    repoPath: entry.repoPath,
    branch: entry.branch,
    createdAt: entry.createdAt,
    ...(entry.removedAt ? { removedAt: entry.removedAt } : {}),
  };
}

/**
 * 只有「路徑確定不存在」（ENOENT／ENOTDIR）才回 true；權限等其他錯誤照拋。
 * 用 lstat：路徑上還有東西（含懸空的符號連結）就不算不存在。
 */
export function directoryMissing(target: string): boolean {
  try {
    fs.lstatSync(target);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return true;
    throw error;
  }
}

export interface StaleWorktree {
  cardId: string;
  path: string;
}

export class CardWorktreeStore {
  private worktrees: CardWorktree[] = [];
  private readonly activeSnapshots = new WeakMap<CardWorktree, CardWorktree>();
  private repoWorkspaces: Record<string, string> = {};
  /** 每個對話最後一次列出的舊紀錄（只在記憶體）；確認時只處理看過的項目。 */
  private readonly listedStale = new Map<string, Set<string>>();

  constructor(private readonly file: string) {
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    let parsed: FileShape;
    try {
      parsed = JSON.parse(text) as FileShape;
    } catch {
      throw new Error(`card-worktrees file is not valid JSON: ${file}`);
    }
    if (parsed?.version !== 1 || !Array.isArray(parsed.worktrees))
      throw new Error(`card-worktrees file has an unsupported format: ${file}`);
    const activeCards = new Set<string>();
    const activeWorkspaces = new Set<string>();
    for (const [index, item] of parsed.worktrees.entries()) {
      const entry = assertEntry(item, `card-worktrees entry ${index}`);
      if (!entry.removedAt) {
        if (
          activeCards.has(entry.cardId) ||
          activeWorkspaces.has(entry.workspaceId)
        )
          throw new Error(
            `card-worktrees has two active entries for ${entry.cardId} or ${entry.workspaceId}`,
          );
        activeCards.add(entry.cardId);
        activeWorkspaces.add(entry.workspaceId);
      }
      this.worktrees.push(entry);
    }
    // 壞掉的紀錄直接略過（只是清理用的標記，不該讓索引載入失敗）。
    if (parsed.repoWorkspaces && typeof parsed.repoWorkspaces === "object")
      for (const [repo, workspaceId] of Object.entries(parsed.repoWorkspaces))
        if (absolute(repo) && typeof workspaceId === "string" && WORKSPACE_ID.test(workspaceId))
          this.repoWorkspaces[repo] = workspaceId;
  }

  /** 記下「這個 repo 的主 workspace 是 bridge 讓 Herdr 開出來的」。 */
  markRepoWorkspace(repoPath: string, workspaceId: string): void {
    if (!absolute(repoPath) || !WORKSPACE_ID.test(workspaceId)) return;
    this.repoWorkspaces[repoPath] = workspaceId;
    this.save();
  }

  /**
   * 這個 repo 已沒有任何作用中的 worktree 時，交出（並清掉）bridge 開的主 workspace id 讓呼叫端關掉；
   * 還有別的卡在用、或不是 bridge 開的，回傳 undefined。
   */
  releaseRepoWorkspace(repoPath: string): string | undefined {
    const id = this.repoWorkspaces[repoPath];
    if (!id) return undefined;
    if (this.worktrees.some((entry) => entry.repoPath === repoPath && !entry.removedAt)) return undefined;
    delete this.repoWorkspaces[repoPath];
    this.save();
    return id;
  }

  list(): CardWorktree[] {
    return structuredClone(this.worktrees);
  }

  /** 卡片目前作用中（尚未移除）的 worktree。 */
  active(cardId: string): CardWorktree | undefined {
    const found = this.worktrees.find(
      (entry) => entry.cardId === cardId && !entry.removedAt,
    );
    if (!found) return undefined;
    const snapshot = structuredClone(found);
    this.activeSnapshots.set(snapshot, found);
    return snapshot;
  }

  /** 卡片最近的 worktree 紀錄：作用中的優先，否則是最後一筆（可能已清理）。 */
  latest(cardId: string): CardWorktree | undefined {
    const mine = this.worktrees.filter((entry) => entry.cardId === cardId);
    const found = mine.find((entry) => !entry.removedAt) ?? mine.at(-1);
    return found ? structuredClone(found) : undefined;
  }

  activeWorkspaceIds(): string[] {
    return this.worktrees
      .filter((entry) => !entry.removedAt)
      .map((entry) => entry.workspaceId);
  }

  record(
    input: Omit<CardWorktree, "createdAt" | "removedAt">,
    at: string,
  ): void {
    const entry = assertEntry({ ...input, createdAt: at }, "worktree");
    if (
      this.worktrees.some(
        (item) => item.cardId === entry.cardId && !item.removedAt,
      )
    )
      throw new Error(`card ${entry.cardId} already has an active worktree`);
    // ISSUE-218：Herdr 會重用 workspace id。別張卡的作用中紀錄若 worktree 目錄已經不存在，那筆是過期的
    // （目錄被手動或在 bridge 之外移除），標記為已移除後再記新的；目錄還在就仍然拒絕。
    for (const item of this.worktrees) {
      if (item.workspaceId !== entry.workspaceId || item.removedAt) continue;
      if (item.cardId === entry.cardId || fs.existsSync(item.path))
        throw new Error(`workspace ${entry.workspaceId} is already recorded`);
      item.removedAt = at;
    }
    this.worktrees.push(entry);
    this.save();
  }

  /** REQ-20261216：接續時 Herdr workspace 已關閉、重開後更新作用中紀錄的 workspace id；別張卡仍在用的 workspace 一律拒絕。 */
  updateWorkspaceId(cardId: string, workspaceId: string): CardWorktree {
    if (!WORKSPACE_ID.test(workspaceId))
      throw new Error("invalid workspaceId");
    const entry = this.worktrees.find(
      (item) => item.cardId === cardId && !item.removedAt,
    );
    if (!entry) throw new Error(`card ${cardId} has no active worktree`);
    for (const item of this.worktrees) {
      if (item === entry || item.removedAt || item.workspaceId !== workspaceId)
        continue;
      if (fs.existsSync(item.path))
        throw new Error(`workspace ${workspaceId} is already recorded`);
    }
    const next = this.worktrees.map((item) =>
      item === entry ? { ...item, workspaceId } : item,
    );
    this.save(next);
    entry.workspaceId = workspaceId;
    return structuredClone(entry);
  }

  /** 只更新 active() 當時取得的那筆，即使新紀錄的欄位值完全相同。 */
  markRemoved(snapshot: CardWorktree, at: string): void {
    if (!validTime(at)) throw new Error("invalid time");
    const entry = this.activeSnapshots.get(snapshot);
    if (!entry) throw new Error("unknown worktree snapshot");
    if (entry.removedAt) {
      if (this.worktrees.some((item) => item.cardId === entry.cardId && !item.removedAt))
        throw new Error(`卡片 ${entry.cardId} 已有新的 worktree，保留其紀錄`);
      return;
    }
    this.saveRemovals([entry], at);
  }

  /** 列出「沒有 removedAt 且目錄確定不存在」的項目；不寫入。無法確認的另外列出，永不標記。 */
  listStale(viewer: string): { stale: StaleWorktree[]; unknown: StaleWorktree[] } {
    const stale: CardWorktree[] = [];
    const unknown: CardWorktree[] = [];
    for (const entry of this.worktrees) {
      if (entry.removedAt) continue;
      try {
        if (directoryMissing(entry.path)) stale.push(entry);
      } catch {
        unknown.push(entry);
      }
    }
    this.listedStale.set(viewer, new Set(stale.map(entryKey)));
    const brief = ({ cardId, path }: CardWorktree) => ({ cardId, path });
    return { stale: stale.map(brief), unknown: unknown.map(brief) };
  }

  /** 把同一個對話上次列出、且目錄仍確定不存在的項目標成已移除。只改索引。 */
  confirmStale(viewer: string, at: string): StaleWorktree[] {
    if (!validTime(at)) throw new Error("invalid time");
    const listed = this.listedStale.get(viewer);
    if (!listed)
      throw new Error(
        "沒有可確認的清單（尚未列出，或 bridge 已重啟）；請先下 `card cleanup --stale` 看過清單",
      );
    const marked = this.worktrees.filter((entry) => {
      if (entry.removedAt || !listed.has(entryKey(entry))) return false;
      try {
        return directoryMissing(entry.path);
      } catch {
        return false;
      }
    });
    if (marked.length) this.saveRemovals(marked, at);
    this.listedStale.delete(viewer);
    return marked.map(({ cardId, path }) => ({ cardId, path }));
  }

  private saveRemovals(entries: CardWorktree[], at: string): void {
    const marked = new Set(entries);
    this.save(this.worktrees.map((entry) =>
      marked.has(entry) ? { ...entry, removedAt: at } : entry,
    ));
    for (const entry of entries) entry.removedAt = at;
  }

  private save(worktrees = this.worktrees): void {
    const directory = path.dirname(this.file);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${randomUUID()}.tmp`;
    const body: FileShape = {
      version: 1,
      worktrees,
      ...(Object.keys(this.repoWorkspaces).length ? { repoWorkspaces: this.repoWorkspaces } : {}),
    };
    try {
      fs.writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      fs.renameSync(temp, this.file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
}

function entryKey(entry: CardWorktree): string {
  return JSON.stringify([entry.cardId, entry.path, entry.createdAt]);
}

const shared = new Map<string, CardWorktreeStore>();

/** 同一個檔案在程序內共用一個實例：各自快取再整檔寫回會互相覆蓋對方的更新。 */
export function sharedCardWorktrees(file: string): CardWorktreeStore {
  let store = shared.get(file);
  if (!store) {
    store = new CardWorktreeStore(file);
    shared.set(file, store);
  }
  return store;
}
