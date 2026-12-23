import { type ModelMessage, type ToolCallPart, type ToolModelMessage } from "ai";
import type { ClaimedRun } from "../core/agents/views.ts";
import type { JsonObject } from "../core/types.ts";
import type { ToolReply } from "./tools.ts";
type Progress = ClaimedRun["progress"];
/** Instructions of the version, then those of its skills, exactly as they were written. */
export declare const instructionsOf: ({ agentVersion, skills }: ClaimedRun) => string;
export declare const briefing: (claim: ClaimedRun, note: string | null) => ModelMessage;
export declare const reminder: (note: string) => ModelMessage;
/** Conversation of the host's storage. `done` tells that the model had finished and only the end of the run was missing. */
export interface SavedConversation {
    messages: ModelMessage[];
    done: boolean;
}
/** Saved conversation, or null when it is not one: the run then restarts from its task and progress. */
export declare function restored(saved: unknown): SavedConversation | null;
/** Plain JSON, detached from the live conversation. */
export declare const savable: ({ messages, done }: SavedConversation) => unknown;
/** Calls of the model in the conversation, and which of them already have a result; a call alone never counts as answered. */
export declare function callIndex(messages: ModelMessage[]): {
    asked: Map<string, ToolCallPart>;
    answered: Set<string>;
};
export interface Answer {
    toolCallId: string;
    toolName: string;
    reply: ToolReply;
}
export declare const results: (answers: Answer[]) => ToolModelMessage;
/** Restores a call whose conversation was lost, with the arguments that a person approved. */
export declare const restoredCall: (toolCallId: string, toolName: string, input: JsonObject) => ModelMessage;
/** Response of a step without the placeholder of the calls that have no answer yet. */
export declare function withoutUnanswered(messages: ModelMessage[], unanswered: ReadonlySet<string>): ModelMessage[];
/**
 * What earlier attempts did and this conversation does not show: outcomes only, never arguments or content. Only effects,
 * proposals and refusals bind the model; a read may be repeated, and a call without a result is not something done.
 */
export declare function progressNote(progress: Progress, shown: ReadonlySet<string>, tool: {
    name(id: string): string;
    isRead(id: string): boolean;
}): string | null;
export {};
