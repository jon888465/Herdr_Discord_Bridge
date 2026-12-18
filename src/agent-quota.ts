import fs from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isProfileAllowedOnMachine, type AgentProfile } from "./agent-pool.js";
import type { MachineConfig } from "./machines.js";
import type { RemoteExec } from "./remote-checkout.js";
import { remoteQuotaCommand } from "./agent-quota-remote.js";

export interface QuotaWindow {
  name: string;
  windowMinutes: number;
  usedPercent: number | null;
  remainingPercent: number | null;
  resetsAt: string | null;
  stale: boolean;
}

interface Observation {
  status: "ok" | "stale" | "unknown" | "not-applicable";
  source: "codex-rollout" | "claude-quota-cache" | "agy-quota-cache" | "none";
  reason?: string;
  dataAt: string | null;
  windows: QuotaWindow[];
}

interface Entry extends Observation {
  possiblySharedWith?: string[];
  machine: string;
  kind: string;
  profiles: string[];
}

export interface QuotaReport {
  generatedAt: string;
  entries: Entry[];
}

interface Options {
  home?: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  profiles?: AgentProfile[];
  machines?: MachineConfig[];
}

const kinds = ["codex", "claude", "agy", "pi"];
const unknown = (reason: string): Observation => ({
  status: "unknown",
  source: "none",
  reason,
  dataAt: null,
  windows: [],
});

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function iso(ms: number): string | null {
  const date = new Date(ms);
  return finite(date.getTime()) ? date.toISOString() : null;
}

function windowOf(
  name: string,
  minutes: number,
  used: number | null,
  reset: unknown,
  at: number,
  now: number,
): QuotaWindow {
  const percent = used === null ? null : Math.max(0, Math.min(100, used));
  const resetsAt = finite(reset) ? iso(reset * 1000) : null;
  return {
    name,
    windowMinutes: minutes,
    usedPercent: percent,
    remainingPercent:
      percent === null ? null : Math.round((100 - percent) * 10000) / 10000,
    resetsAt,
    stale:
      (resetsAt !== null && now >= Date.parse(resetsAt)) ||
      now - at >= minutes * 60000,
  };
}

function observation(
  source: Observation["source"],
  at: number,
  windows: QuotaWindow[],
): Observation {
  const stale = windows.every((w) => w.stale);
  return {
    source,
    dataAt: iso(at),
    windows,
    status: stale ? "stale" : "ok",
    ...(stale ? { reason: "all windows stale" } : {}),
  };
}

// Work below the selected home without following directory links. Ignore an
// unavailable subtree or a file replaced while the CLI is appending to it.
function directoriesSafe(path: string, home: string): boolean {
  let current = resolve(path);
  for (;;) {
    if (!fs.lstatSync(current).isDirectory()) return false;
    const parent = dirname(current);
    if (current === resolve(home) || parent === current) return true;
    current = parent;
  }
}

function readBounded(path: string, bytes: number, cache: boolean): string {
  const fd = fs.openSync(
    path,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const stat = fs.fstatSync(fd);
    if (
      !stat.isFile() ||
      (cache && ((stat.mode & 0o7777) !== 0o600 || stat.size > bytes))
    )
      return "";
    const start = Math.max(0, stat.size - bytes);
    const buffer = Buffer.alloc(Math.min(bytes, stat.size));
    const count = fs.readSync(fd, buffer, 0, buffer.length, start);
    const data = buffer.toString("utf8", 0, count);
    return start
      ? data.slice(
          data.indexOf("\n") < 0 ? data.length : data.indexOf("\n") + 1,
        )
      : data;
  } finally {
    fs.closeSync(fd);
  }
}

function rolloutFiles(root: string, home: string): string[] {
  const files: { path: string; modified: number }[] = [];
  let budget = 4096;
  function visit(dir: string, depth: number): void {
    if (!budget) return;
    const children: string[] = [];
    const handle = fs.opendirSync(dir);
    try {
      while (budget > 0) {
        const item = handle.readSync();
        if (!item) break;
        budget--;
        const path = join(dir, item.name);
        if (item.isDirectory() && depth < 3 && /^\d{2,4}$/.test(item.name))
          children.push(path);
        if (item.isFile() && /^rollout-.*\.jsonl$/.test(item.name)) {
          try {
            files.push({ path, modified: fs.lstatSync(path).mtimeMs });
          } catch {
            /* rotated */
          }
        }
      }
    } finally {
      handle.closeSync();
    }
    for (const child of children.sort().reverse()) {
      try {
        if (fs.lstatSync(child).isDirectory()) visit(child, depth + 1);
      } catch {
        /* unreadable subtree */
      }
    }
  }
  if (directoriesSafe(root, home)) visit(root, 0);
  return files
    .sort((a, b) => b.modified - a.modified)
    .slice(0, 32)
    .map((f) => f.path);
}

function codexQuota(root: string, home: string, now: number): Observation {
  let newest = -Infinity;
  let result = unknown("no rollout quota");
  for (const file of rolloutFiles(join(root, "sessions"), home)) {
    let data: string;
    try {
      data = readBounded(file, 256 * 1024, false);
    } catch {
      continue;
    }
    for (const line of data.split("\n")) {
      if (!line.includes('"rate_limits"')) continue;
      try {
        const event = record(JSON.parse(line));
        const payload = record(event.payload);
        if (
          event.type !== "event_msg" ||
          payload.type !== "token_count" ||
          typeof event.timestamp !== "string"
        )
          continue;
        const at = Date.parse(event.timestamp);
        if (!finite(at) || at > now || at < newest) continue;
        const limits = record(payload.rate_limits);
        const windows: QuotaWindow[] = [];
        for (const key of ["primary", "secondary"]) {
          const { used_percent, window_minutes, resets_at } = record(
            limits[key],
          );
          if (
            !finite(used_percent) ||
            !finite(window_minutes) ||
            window_minutes <= 0
          )
            continue;
          const name =
            window_minutes === 300
              ? "5h"
              : window_minutes === 10080
                ? "weekly"
                : key;
          windows.push(
            windowOf(name, window_minutes, used_percent, resets_at, at, now),
          );
        }
        if (windows.length) {
          newest = at;
          result = observation("codex-rollout", at, windows);
        }
      } catch {
        /* incomplete JSONL record */
      }
    }
  }
  return result;
}

function cachedQuota(
  kind: "agy" | "claude",
  home: string,
  now: number,
): Observation {
  const dir =
    kind === "agy"
      ? join(home, ".gemini", "antigravity-cli")
      : join(home, ".claude");
  if (!directoriesSafe(dir, home)) return unknown("no quota cache");
  const cache = record(
    JSON.parse(readBounded(join(dir, "quota-cache.json"), 65536, true)),
  );
  const at =
    typeof cache.capturedAt === "string" ? Date.parse(cache.capturedAt) : NaN;
  if (!finite(at) || at > now) return unknown("invalid quota cache");
  const windows: QuotaWindow[] = [];
  if (kind === "claude") {
    const limits = record(cache.rate_limits);
    for (const [key, name, minutes] of [
      ["five_hour", "5h", 300],
      ["seven_day", "weekly", 10080],
    ] as const) {
      const { used_percentage, resets_at } = record(limits[key]);
      if (finite(used_percentage))
        windows.push(
          windowOf(name, minutes, used_percentage, resets_at, at, now),
        );
    }
  } else {
    for (const [name, raw] of Object.entries(record(cache.quota))) {
      if (windows.length === 8) break;
      if (!/^[A-Za-z0-9._-]{1,32}$/.test(name)) continue;
      const minutes = name.endsWith("-5h")
        ? 300
        : name.endsWith("-weekly")
          ? 10080
          : 0;
      const {
        remaining_fraction,
        remaining_amount,
        reset_in_seconds,
        disabled,
      } = record(raw);
      if (
        !minutes ||
        disabled ||
        (!finite(remaining_fraction) && !finite(remaining_amount))
      )
        continue;
      const used = finite(remaining_fraction)
        ? (1 - remaining_fraction) * 100
        : null;
      const reset = finite(reset_in_seconds)
        ? at / 1000 + reset_in_seconds
        : null;
      windows.push(windowOf(name, minutes, used, reset, at, now));
    }
  }
  return windows.length
    ? observation(
        kind === "agy" ? "agy-quota-cache" : "claude-quota-cache",
        at,
        windows,
      )
    : unknown("invalid quota cache");
}

function localQuota(
  kind: string,
  profile: AgentProfile | undefined,
  home: string,
  env: NodeJS.ProcessEnv,
  now: number,
): Observation {
  try {
    if (kind === "codex")
      return codexQuota(env.CODEX_HOME || join(home, ".codex"), home, now);
    if (kind === "claude" || kind === "agy")
      return cachedQuota(kind, home, now);
    if (
      kind === "pi" &&
      (profile?.model?.startsWith("lmstudio/") ||
        profile?.args?.some(
          (arg, i, args) =>
            arg === "--provider=lmstudio" ||
            (arg === "--provider" && args[i + 1] === "lmstudio"),
        ))
    ) {
      return { ...unknown("local model, no quota"), status: "not-applicable" };
    }
    return unknown("no passive quota source");
  } catch (error) {
    if (kind === "codex") return unknown("no rollout quota");
    return unknown(
      (error as NodeJS.ErrnoException)?.code === "ENOENT"
        ? "no quota cache"
        : "invalid quota cache",
    );
  }
}

export function collectAgentQuota(options: Options = {}): QuotaReport {
  const entries: Entry[] = [];
  let generatedAt = new Date().toISOString();
  try {
    const at = options.now?.getTime();
    if (finite(at)) generatedAt = new Date(at).toISOString();
    const now = Date.parse(generatedAt);
    const home = options.home ?? homedir();
    const profiles = options.profiles ?? [];
    function add(machine: string, kind: string) {
      const matching = profiles.filter(
        (p) => p.kind === kind && isProfileAllowedOnMachine(p, machine),
      );
      const groups =
        kind === "pi" && matching.length
          ? matching.map((p) => [p])
          : [matching];
      for (const group of groups) {
        const data =
          machine === "local"
            ? localQuota(kind, group[0], home, options.env ?? process.env, now)
            : unknown("remote reading not implemented");
        entries.push({
          machine,
          kind,
          profiles: group.map((p) => p.id),
          ...data,
        });
      }
    }
    for (const kind of new Set([...kinds, ...profiles.map((p) => p.kind)]))
      add("local", kind);
    for (const machine of options.machines ?? []) {
      for (const kind of machine.cardReview?.kinds ?? []) add(machine.id, kind);
    }
  } catch {
    /* A partial snapshot can still inform planning. */
  }
  return { generatedAt, entries };
}

const REMOTE_FAILURE = "remote quota read failed";

async function remoteCodexQuota(
  exec: RemoteExec,
  now: number,
): Promise<Observation> {
  try {
    const { code, stdout } = await exec([...remoteQuotaCommand], 5000);
    if (code !== 0 || Buffer.byteLength(stdout) > 4096)
      return unknown(REMOTE_FAILURE);
    const output: unknown = JSON.parse(stdout);
    if (!output || typeof output !== "object" || Array.isArray(output))
      return unknown(REMOTE_FAILURE);
    const event = record(output);
    if (Object.keys(event).length === 0) return unknown("no rollout quota");
    if (
      Object.keys(event).some(
        (key) => key !== "timestamp" && key !== "rate_limits",
      )
    )
      return unknown(REMOTE_FAILURE);
    const at =
      typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
    const limits = record(event.rate_limits);
    const windows: QuotaWindow[] = [];
    for (const [key, value] of Object.entries(limits)) {
      if (key !== "primary" && key !== "secondary")
        return unknown(REMOTE_FAILURE);
      const raw = record(value);
      if (
        Object.keys(raw).some(
          (field) =>
            field !== "used_percent" &&
            field !== "window_minutes" &&
            field !== "resets_at",
        )
      )
        return unknown(REMOTE_FAILURE);
      const { used_percent, window_minutes, resets_at } = raw;
      if (
        !finite(used_percent) ||
        !finite(window_minutes) ||
        window_minutes <= 0 ||
        (Object.hasOwn(raw, "resets_at") && !finite(resets_at))
      )
        return unknown(REMOTE_FAILURE);
      const name =
        window_minutes === 300
          ? "5h"
          : window_minutes === 10080
            ? "weekly"
            : key;
      windows.push(
        windowOf(name, window_minutes, used_percent, resets_at, at, now),
      );
    }
    if (!finite(at) || event.rate_limits !== limits || !windows.length)
      return unknown(REMOTE_FAILURE);
    if (at > now) return unknown("no rollout quota");
    return observation("codex-rollout", at, windows);
  } catch {
    return unknown(REMOTE_FAILURE);
  }
}

export function quotaWindowsPossiblyShared(
  a: QuotaWindow,
  b: QuotaWindow,
): boolean {
  return (
    a.name === b.name &&
    a.windowMinutes === b.windowMinutes &&
    !a.stale &&
    !b.stale &&
    a.resetsAt !== null &&
    b.resetsAt !== null &&
    a.usedPercent !== null &&
    b.usedPercent !== null &&
    Math.abs(Date.parse(a.resetsAt) - Date.parse(b.resetsAt)) <= 5000 &&
    Math.abs(a.usedPercent - b.usedPercent) <= 3 + 1e-12
  );
}

export async function collectAgentQuotaWithRemote(
  options: Options & {
    remoteExec?: (machine: MachineConfig) => RemoteExec;
  } = {},
): Promise<QuotaReport> {
  const report = collectAgentQuota(options);
  const remoteExec = options.remoteExec;
  if (remoteExec) {
    await Promise.all(
      report.entries.map(async (entry) => {
        const machine = options.machines?.find((m) => m.id === entry.machine);
        if (entry.machine === "local" || !machine?.cardReview) return;
        let data = unknown("no remote passive quota source");
        if (entry.kind === "codex") {
          try {
            data = await remoteCodexQuota(
              remoteExec(machine),
              Date.parse(report.generatedAt),
            );
          } catch {
            data = unknown(REMOTE_FAILURE);
          }
        }
        Object.assign(entry, data);
        if (!data.reason) delete entry.reason;
      }),
    );
  }
  for (const a of report.entries) {
    const peers = report.entries.filter(
      (b) =>
        a !== b &&
        a.kind === b.kind &&
        a.windows.some((x) =>
          b.windows.some((y) => quotaWindowsPossiblyShared(x, y)),
        ),
    );
    if (peers.length)
      a.possiblySharedWith = [...new Set(peers.map((b) => b.machine))];
  }
  return report;
}

const advice =
  "Avoid assignments with large expected usage on Agents with low remaining quota; unknown does not mean insufficient.";
export function formatQuotaSummary(report: QuotaReport): string {
  const lines = ["Agent quota snapshot:"];
  for (const entry of report.entries) {
    const current = entry.windows.map((w) =>
      w.stale
        ? `${w.name} stale`
        : `${w.name} ${w.remainingPercent === null ? "unknown" : w.remainingPercent + "% left"}`,
    );
    const value =
      entry.status === "ok"
        ? current.join(", ")
        : `${entry.status} (${entry.reason})`;
    for (const id of entry.profiles.length ? entry.profiles : [""]) {
      const profile = id ? ` [${id}]` : "";
      const shared = entry.possiblySharedWith
        ? ` · 可能共用額度: ${entry.possiblySharedWith.join(", ")}`
        : "";
      const line = `- ${entry.machine} ${entry.kind}${profile}: ${value}${entry.dataAt ? " · data " + entry.dataAt : ""}${shared}`;
      if (
        lines.length >= 38 ||
        lines.join("\n").length + line.length + advice.length + 40 > 4000
      ) {
        return [...lines, "Additional candidates omitted.", advice].join("\n");
      }
      lines.push(line);
    }
  }
  return [...lines, advice].join("\n");
}
