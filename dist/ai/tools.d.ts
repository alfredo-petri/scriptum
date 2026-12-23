import { type ToolSet } from "ai";
import { type AgentPorts } from "../core/agents/capability.ts";
import type { EndReason } from "../core/agents/constants.ts";
import type { JsonValue, Result, ScriptumError } from "../core/types.ts";
import type { CreateRunToolsInput } from "./types.ts";
/** A tool of the host is not the one frozen in the agent version any more. */
export declare class ToolChangedError extends Error {
    readonly code: "tool_changed";
    constructor();
}
/** The tools of a run could not be built; `code` is the one `finishRun` records, or `unavailable` to retry. */
export declare class RunToolsError extends Error {
    readonly code: "invalid_input" | "tool_error" | "unavailable";
    constructor(code: RunToolsError["code"], message: string);
}
export declare function portsOf(scriptum: object): AgentPorts;
/** Repeats a worker command while Scriptum is briefly unavailable; every one of them is idempotent. */
export declare function retried<T>(work: () => Promise<Result<T>>, signal?: AbortSignal): Promise<Result<T>>;
/** A command that only matters while the attempt goes on: it is neither waited for nor called again after the signal. */
export declare const whileActive: <T>(work: () => Promise<Result<T>>, signal: AbortSignal | undefined) => Promise<Result<T> | "aborted">;
/**
 * Names shown to the provider: the ID itself when it is already safe, otherwise a readable prefix and a hash of the ID.
 * The same set of IDs always gives the same names, so a saved conversation stays valid in another process.
 */
export declare function toolAliases(ids: readonly string[]): Map<string, string>;
/** What the model reads about one call: a value, or an object with `error`. */
export type ToolReply = JsonValue;
/** How a call ended for the loop: something to tell the model, a person to wait for, or the end of this attempt. */
export type Mediated = {
    reply: ToolReply;
} | {
    pending: true;
} | {
    endReason: EndReason;
} | {
    stop: ScriptumError;
}
/** The attempt was aborted before the call reached a result; the next attempt decides it again. */
 | {
    aborted: true;
};
export interface ToolRequest {
    toolCallId: string;
    tool: string;
    stepIndex: number;
    args?: unknown;
    /** The model sent text that is not JSON. */
    notJson?: boolean;
    signal?: AbortSignal | undefined;
}
export type Mediation = Omit<CreateRunToolsInput, "stepIndex" | "snapshot"> & {
    ports: AgentPorts;
};
/** Waits for a call to the host, with a grace period after the signal aborts. */
export declare function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | "aborted">;
/**
 * The only way from a tool call to an effect. Scriptum authorizes, validates and records the call first; a host or MCP
 * tool runs only after `allowed`, and its result is recorded before the model sees it.
 */
export declare function mediate(host: Mediation, call: ToolRequest): Promise<Mediated>;
/** What the executor needs to know about the calls of one step besides their answers. */
export interface StepTools {
    tools: ToolSet;
    aliases: Map<string, string>;
    /** Calls without an answer for the model: they wait for a person, or were interrupted and will be decided again. */
    unanswered: Set<string>;
    /** Set by the executor before any call runs when the answer names a tool that does not exist. */
    blocked: boolean;
    /** Registers a call whose arguments are not JSON; its answer is given when the SDK executes it. */
    rejectInput(alias: string, toolCallId: string, signal: AbortSignal): Promise<void>;
}
export declare function buildStepTools(input: CreateRunToolsInput, onStop: (stop: {
    error: ScriptumError;
} | {
    crash: unknown;
} | {
    endReason: EndReason;
}) => void): Promise<StepTools>;
/**
 * Tools of one step for the AI SDK: only the ones frozen in the agent version, each behind `callRunTool`. Rejects with
 * `ToolChangedError`, or with an error whose `code` is `invalid_input` for an authoring tool, before returning any tool.
 */
export declare function createRunTools(input: CreateRunToolsInput): Promise<ToolSet>;
