import type { z } from "zod";
import type { Check, CommandRunner, Meter } from "../command.ts";
import type { Store, StoreTransaction } from "../store.ts";
import type { AgentScheduler, AgentsStoreTransaction, Context, JsonObject, ModelRegistryPort, PolicyPort, Principal, Result, TelemetryEvent } from "../types.ts";
import { type schemas } from "../validation.ts";
import type { AgentVersionRecord, RunRecord } from "./contracts.ts";
import { type RunLimits } from "./lifecycle.ts";
export type RunScope = Pick<RunRecord, "taskKind" | "postId" | "sourceLanguage" | "targetLanguage" | "readLanguages">;
type Ids = Pick<Check, "agentId" | "agentVersionId">;
type ModelAnswer = {
    value: Awaited<ReturnType<ModelRegistryPort["describe"]>>;
} | "unavailable";
/** A new queued run, already authorized and validated by its caller. */
export interface QueuedRun {
    delegatorId: string;
    intentId: string;
    intentPayloadHash: string;
    version: AgentVersionRecord;
    scope: RunScope;
    taskInput: JsonObject;
    capability: JsonObject;
    limits: RunLimits;
}
export interface SchedulerDependencies {
    store: Store;
    policy: PolicyPort;
    enabled: boolean;
    /** The store has the primitives of 0.6. */
    supported: boolean;
    scheduleDays: number;
    input: ReturnType<typeof schemas>;
    now(): Date;
    command: CommandRunner;
    parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S>;
    human(ctx: Context): void;
    actor(ctx: Context): Principal;
    authorized<T>(ctx: Context, meter: Meter, checks: Check[], work: (tx: StoreTransaction) => Promise<T>): Promise<T>;
    decide(ctx: Context, checks: Check[]): Promise<boolean[]>;
    startRunChecks(principal: Principal, scope: RunScope, ids: Ids): Check[];
    taskReadChecks(principal: Principal, scope: RunScope, ids: Ids): Check[];
    normalizeTask(task: unknown): {
        taskInput: JsonObject;
        scope: RunScope;
    };
    narrowLimits(ceiling: RunLimits, overrides: {
        [K in keyof RunLimits]?: number | undefined;
    } | undefined): RunLimits;
    describeModel(organizationId: string, capability: string): Promise<ModelAnswer>;
    frozenModel(capability: string, answer: ModelAnswer): JsonObject;
    insertQueuedRun(tx: AgentsStoreTransaction, organizationId: string, run: QueuedRun): Promise<RunRecord | null>;
    /** Applies to one run what `reapRuns` would. */
    reapRun(organizationId: string, run: {
        id: string;
        agentId: string;
    }): Promise<unknown>;
    cursor: {
        encodeList(organizationId: string, id: string): string;
        decodeList(organizationId: string, cursor: string): {
            id: string;
        };
        encodeDue(position: {
            organizationId: string;
            id: string;
        }): string;
        decodeDue(cursor: string): {
            organizationId: string;
            id: string;
        };
    };
    hostBatch<T>(name: string, work: () => Promise<T>): Promise<Result<T>>;
    /** Runs one item, contains its defects and reports it; `unavailable` and `internal_error` are never thrown. */
    hostItem<O extends string>(name: string, work: (onPolicyAttempt: () => void) => Promise<{
        result: O;
        outcome?: TelemetryEvent["outcome"];
    }>): Promise<O | "unavailable" | "internal_error">;
}
/** Ends a schedule and erases its configuration; the caller appends the event after its last lock. */
export declare function endAgentSchedule(tx: AgentsStoreTransaction, org: string, scheduleId: string, at: Date): Promise<{
    type: string;
    postId: null;
    data: {
        scheduleId: string;
    };
}>;
export declare function createScheduler(deps: SchedulerDependencies): AgentScheduler;
export {};
