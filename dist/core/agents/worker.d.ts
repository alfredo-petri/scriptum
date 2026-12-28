import type { z } from "zod";
import type { CheckedContent, CommandRunner } from "../command.ts";
import type { CreditTools } from "../community/credits.ts";
import type { Store, StoreTransaction } from "../store.ts";
import type { AgentsRunner, Content, PolicyPort, ToolRegistryPort } from "../types.ts";
import { type schemas } from "../validation.ts";
import type { RunStepRecord } from "./contracts.ts";
import type { AgentPorts } from "./capability.ts";
import type { TokenUsage } from "./views.ts";
type Commands = Pick<AgentsRunner, "claimRun" | "renewLease" | "reserveStep" | "settleStep" | "callRunTool" | "recordToolResult" | "finishRun" | "registerMemoryWrite">;
export interface WorkerDependencies {
    store: Store;
    policy: PolicyPort;
    tools: ToolRegistryPort | undefined;
    /** Extra approvals asked by the instance; they only add to the fixed rules. */
    requireApproval: {
        tools: readonly string[];
        effects: readonly string[];
    };
    enabled: boolean;
    /** The store names `markRunToolCallAllowed` in its mark. */
    releasesProven: boolean;
    maxTokensPerStep: number;
    input: ReturnType<typeof schemas>;
    now(): Date;
    command: CommandRunner;
    parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S>;
    validContent(content: Content): Promise<CheckedContent>;
    verifyMedia(tx: StoreTransaction, org: string, checked: CheckedContent): Promise<string[]>;
    verifyTerms(tx: StoreTransaction, org: string, terms: Content["terms"]): Promise<void>;
    contentOf(content: Content): Content;
    credits: CreditTools;
}
/** Usage and cost of the settled steps; a persisted cost outside the safe range makes the total unknown, never rounded. */
export declare function runTotals(steps: RunStepRecord[]): {
    usage: TokenUsage | null;
    costMicros: number | null;
};
export declare function createWorkerCommands(deps: WorkerDependencies): Commands & Pick<AgentPorts, "holdLease">;
export {};
