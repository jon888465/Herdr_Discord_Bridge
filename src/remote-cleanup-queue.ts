import type { REMOTE_CLEANUP_ITEMS, REMOTE_CLEANUP_RESULTS } from "./card-events.js";
import type { RemoteReviewDeps } from "./remote-checkout.js";

type CleanupItem = (typeof REMOTE_CLEANUP_ITEMS)[number];
export type RemoteCleanupResult = (typeof REMOTE_CLEANUP_RESULTS)[number];

export interface PendingRemoteCleanup {
  machineId: string;
  workspaceId?: string;
  label: string;
  path: string;
  root: string;
  cardHash: string;
  pending: readonly CleanupItem[];
  cardId?: string;
  trustKind?: string;
  trustUnknown?: boolean;
  directoryUncertain?: boolean;
}

export interface RemoteCleanupOutcome {
  item: PendingRemoteCleanup;
  result: RemoteCleanupResult;
  cleaned: CleanupItem[];
  remaining: CleanupItem[];
}

interface RemoteCleanupDeps extends Pick<RemoteReviewDeps, "closeWorkspace" | "closeWorkspaceLabeled"> {
  isDisconnected(machineId: string): boolean;
  removeTrust?(item: PendingRemoteCleanup): Promise<void>;
  removeCheckout?(item: PendingRemoteCleanup): Promise<void>;
  warn?(message: string): void;
  onResult?(outcome: RemoteCleanupOutcome): void;
}

export function createRemoteCleanupQueue(deps: RemoteCleanupDeps) {
  const active = new Map<string, { item: PendingRemoteCleanup; remaining: Set<CleanupItem> }>();
  const retained = new Map<string, PendingRemoteCleanup>();
  const inFlight = new Map<string, Promise<void>>();
  const keyFor = (item: PendingRemoteCleanup) =>
    JSON.stringify([item.machineId, item.workspaceId, item.label, item.path]);

  const report = (outcome: RemoteCleanupOutcome) => {
    try {
      deps.onResult?.(outcome);
    } catch {
      // A reporting failure must not cause another cleanup attempt.
    }
  };

  const flushItems = async (machineId: string) => {
    for (const [key, { item, remaining }] of active) {
      if (item.machineId !== machineId) continue;
      if (deps.isDisconnected(machineId)) return;
      if (remaining.has("workspace")) {
        try {
          if (item.workspaceId) {
            await deps.closeWorkspace(machineId, item.workspaceId, { label: item.label, path: item.path });
          } else if ((await deps.closeWorkspaceLabeled(machineId, item.label)) === 0) {
            continue;
          }
          remaining.delete("workspace");
        } catch (error) {
          if (error instanceof Error && /workspace 身分不符/.test(error.message)) {
            active.delete(key);
            retained.set(key, { ...item, pending: [...remaining] });
            try {
              (deps.warn ?? console.warn)(`remote cleanup ${machineId}: workspace 身分不符，請人工清理`);
            } catch {
              // A warning failure must not prevent the outcome from being recorded.
            }
            report({ item, result: "identity_mismatch", cleaned: [], remaining: [...remaining] });
          }
          continue;
        }
      }

      const canRemoveTrust = !item.trustUnknown && item.trustKind && deps.removeTrust;
      const canRemoveCheckout = !item.directoryUncertain && deps.removeCheckout;
      if (remaining.has("trust") && canRemoveTrust && !deps.isDisconnected(machineId)) {
        try {
          await canRemoveTrust(item);
          remaining.delete("trust");
        } catch {
          // Retry trust independently of the checkout.
        }
      }
      if (remaining.has("directory") && canRemoveCheckout && !deps.isDisconnected(machineId)) {
        try {
          await canRemoveCheckout(item);
          remaining.delete("directory");
        } catch {
          // Keep the checkout queued for the next sweep.
        }
      }
      if ((remaining.has("trust") && canRemoveTrust) || (remaining.has("directory") && canRemoveCheckout))
        continue;
      active.delete(key);
      report({
        item,
        result: remaining.size ? "partial" : "cleaned",
        cleaned: item.pending.filter((part) => !remaining.has(part)),
        remaining: [...remaining],
      });
    }
  };

  return {
    enqueue(item: PendingRemoteCleanup): void {
      const key = keyFor(item);
      if (active.has(key) || retained.has(key)) return;
      const remaining = new Set(item.pending);
      active.set(key, { item: { ...item, pending: [...remaining] }, remaining });
    },
    list(machineId?: string): PendingRemoteCleanup[] {
      return [...active.values()]
        .filter(({ item }) => machineId === undefined || item.machineId === machineId)
        .map(({ item, remaining }) => ({ ...item, pending: [...remaining] }));
    },
    retained(machineId?: string): PendingRemoteCleanup[] {
      return [...retained.values()].filter((item) => machineId === undefined || item.machineId === machineId);
    },
    machines(): string[] {
      return [...new Set([...active.values()].map(({ item }) => item.machineId))];
    },
    flush(machineId: string): Promise<void> {
      if (deps.isDisconnected(machineId)) return Promise.resolve();
      const running = inFlight.get(machineId);
      if (running) return running;
      const attempt = Promise.resolve().then(() => flushItems(machineId)).finally(() => inFlight.delete(machineId));
      inFlight.set(machineId, attempt);
      return attempt;
    },
  };
}
