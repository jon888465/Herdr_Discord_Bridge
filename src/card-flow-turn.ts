// 卡片 PR 階段 reviewer／fixer 的 runTurn 接線（ISSUE-175）：
// codex 的 session 只認「本回合 nonce 出現在哪個 rollout」（ISSUE-088），所以必須依「實際執行該 agent 的 machine」
// 選查詢方式：本機查本機 rollout，遠端查遠端 rollout。找不到或查詢失敗一律 undefined（呼叫端 fail closed），
// 不回退到本機、前回合 session 或 Herdr agent_session。

import type { AgentRecord } from "./types.js";
import type { OrchestrationPort } from "./team-orchestration.js";
import type { TeamTurnContext, runTeamTurn } from "./team-turn.js";

type TeamTurnResult = Awaited<ReturnType<typeof runTeamTurn>>;

export type CodexSessionFinder = (
  nonce: string,
  since: number,
) => Promise<{ kind: "id"; value: string } | undefined>;

export interface CodexSessionResolvers {
  machineOf: (agent: AgentRecord) => string;
  findLocal: CodexSessionFinder;
  /** 遠端查詢；沒有該 machine 的設定或查詢失敗時回傳 undefined。 */
  findRemote: (
    machine: string,
    nonce: string,
    since: number,
  ) => Promise<{ kind: "id"; value: string } | undefined>;
  /** 是否有可用的遠端通道（沒有 hub 時，只能查本機）。 */
  hasRemote: () => boolean;
}

/** 依 agent 所在 machine 選 resolver；遠端的任何例外都視為「不明」。 */
export function codexSessionFinderFor(
  resolvers: CodexSessionResolvers,
  agent: AgentRecord,
): CodexSessionFinder {
  const machine = resolvers.machineOf(agent);
  if (machine === "local") return resolvers.findLocal;
  // 遠端 agent 沒有遠端通道（例如沒有 HerdrHub）時回傳永遠「不明」的 finder，
  // 不能省略 finder，否則 runTeamTurn 會自己改查本機 rollout。
  if (!resolvers.hasRemote()) return async () => undefined;
  return async (nonce, since) => {
    try {
      return await resolvers.findRemote(machine, nonce, since);
    } catch {
      return undefined;
    }
  };
}

export interface CardFlowTurnDeps {
  runTeamTurn: (
    agent: AgentRecord,
    prompt: string,
    herdr: OrchestrationPort,
    timeoutMs: number,
    lines: number,
    context: TeamTurnContext,
  ) => Promise<TeamTurnResult>;
  /** 與 runTeamTurn 相同的 Herdr 型別：正式接線與測試替身都受型別檢查（PR #464 review F8）。 */
  herdr: OrchestrationPort;
  outputLines: number;
  resolvers: CodexSessionResolvers;
  /** 其餘 context（hookFinal、onReportResend、beforePromptAttempt 等），依 agent 產生。 */
  baseContext: (agent: AgentRecord) => TeamTurnContext;
}

export function makeCardFlowRunTurn(deps: CardFlowTurnDeps) {
  return async (
    agent: AgentRecord,
    prompt: string,
    timeoutMs: number,
    /** flow 傳入的每次派送前核對（ISSUE-266）：排在 baseContext 的核對之後；任一個丟錯就不送出。 */
    turnContext?: Pick<TeamTurnContext, "beforePromptAttempt">,
  ) => {
    const base = deps.baseContext(agent);
    const first = base.beforePromptAttempt;
    const second = turnContext?.beforePromptAttempt;
    const beforePromptAttempt =
      first && second
        ? async () => {
            await first();
            await second();
          }
        : (first ?? second);
    const turn = await deps.runTeamTurn(
      agent,
      prompt,
      deps.herdr,
      timeoutMs,
      deps.outputLines,
      {
        ...base,
        ...(beforePromptAttempt ? { beforePromptAttempt } : {}),
        observeSession: true,
        findCodexSession: codexSessionFinderFor(deps.resolvers, agent),
      },
    );
    return {
      state: turn.state,
      text: turn.text,
      ...(turn.session ? { session: turn.session } : {}),
    };
  };
}
