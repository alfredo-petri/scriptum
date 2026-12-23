import type { LanguageModel } from "ai";
import type { FixedTool, FrozenTool } from "../core/agents/tools.ts";
import type { ClaimedRun, RunTaskShape } from "../core/agents/views.ts";
import type { Scriptum } from "../core/service.ts";
import type { AgentsRunner, Context, JsonObject, TranslationUsage } from "../core/types.ts";
export type RunTask = RunTaskShape;
export type ScriptumToolId = FixedTool;
/** Host or MCP tool as frozen in the agent version. */
export type FrozenToolDescriptor = FrozenTool;
/** What `claimRun` froze for the run: pass it unchanged to `createRunTools`. */
export type RunClaimSnapshot = ClaimedRun["snapshot"];
/** Provider, model, output ceiling and price frozen in the run. */
export type ModelDescription = RunClaimSnapshot["model"];
/** Host port with the credentials: turns the frozen description into a model of the AI SDK. */
export interface LanguageModelResolver {
    /** The returned model must have the same `provider` and `modelId`; anything else ends the run without a call. */
    languageModel(description: ModelDescription): LanguageModel;
}
export interface ExternalToolCall {
    organizationId: string;
    runId: string;
    toolCallId: string;
    /** Frozen ID of the host or MCP tool. */
    tool: string;
    args: JsonObject;
    /** `<runId>:<toolCallId>`: the same call may be delivered again after a crash; deduplicate by it. */
    idempotencyKey: string;
    /** Aborted when the run is cancelled, revoked or out of time, or when the lease is lost. */
    signal?: AbortSignal;
}
export interface ExternalToolResult {
    status: "ok" | "error" | "timeout";
    /** Size of the output, or of the effect when there is no output: an integer from 0 to 2,147,483,647. */
    bytes: number;
    /** Text for the model, up to 64 KiB of UTF-8. Scriptum never stores it; `bytes` must be its exact size. */
    output?: string;
}
export type ExternalToolHandler = (call: ExternalToolCall) => Promise<ExternalToolResult>;
export interface RunCancellationPort {
    /** Calls `onCancel` once `run.cancelled` is delivered for the run; returns how to stop watching. */
    watch(input: {
        organizationId: string;
        runId: string;
        onCancel: () => void;
    }): () => void;
}
export interface ScriptumAgentRunOptions {
    /** The object returned by `createScriptum`, not a copy: its ports are only reachable through it. */
    scriptum: Scriptum & AgentsRunner;
    /** Agent context with the `delegationId` of the run, built by the host and never taken from a payload. */
    context: Context;
    runId: string;
    resolveModel: LanguageModelResolver;
    /** Required when the agent version has host or MCP tools; called only after Scriptum allowed the call. */
    executeExternalTool?: ExternalToolHandler;
    /** Aborts the model call in flight when somebody cancels the run. */
    cancellation: RunCancellationPort;
    /** Stops this execution, for example on shutdown. The run is not cancelled: another worker continues it. */
    signal?: AbortSignal;
    /** Lease asked at the claim, from 10,000 to `limits.leaseMs`. */
    leaseMs?: number;
}
export interface ScriptumAgentRunResult {
    outcome: "succeeded" | "failed" | "awaiting_approval" | "cancelled";
    /** Why it stopped: a `finishRun` code, or the reason or code of the refusal. */
    code?: string;
    /** Present only when the run is over. */
    endReason?: string;
    /** With `code: "retry_later"`: nobody can claim the run before this instant, asked by the provider. */
    retryAt?: Date;
    /** Steps that this execution settled. */
    steps: number;
    /** Usage of those steps, with the cost computed by Scriptum. */
    usage?: TranslationUsage;
}
export interface CreateRunToolsInput {
    scriptum: Scriptum & AgentsRunner;
    context: Context;
    runId: string;
    leaseToken: string;
    /** Step already reserved; create the tools again for every step. */
    stepIndex: number;
    /** Snapshot returned by `claimRun`. */
    snapshot: RunClaimSnapshot;
    executeExternalTool?: ExternalToolHandler;
}
