import type { Scriptum } from "../core/service.ts";
import type { CommunityRunner } from "../core/community/types.ts";
import type { AgentScheduler, AgentsRunner, Context, Limits, Result } from "../core/types.ts";
/** JSON Schema of a tool's arguments (draft 2020-12), always an object at the top level. */
export type ToolInputSchema = {
    type: "object";
    [keyword: string]: unknown;
};
/**
 * One authoring tool, ready to mount on your own MCP server. Scriptum ships no transport and no SDK:
 * authenticate the MCP session in your host, build the trusted `Context`, then call `call(context, args)`.
 * Arguments are validated by the same service as every other channel.
 */
export interface AuthoringTool {
    name: string;
    title: string;
    description: string;
    inputSchema: ToolInputSchema;
    annotations: {
        readOnlyHint: boolean;
        destructiveHint: boolean;
        idempotentHint: boolean;
        openWorldHint: false;
    };
    call(context: Context, args: unknown): Promise<Result<unknown>>;
}
export interface AuthoringToolsOptions {
    /** The same enabled languages and limits passed to `createScriptum`, so schemas match server validation. */
    languages: string[];
    limits?: Partial<Limits>;
}
/** Additive descriptor of 0.5.0: every exported authoring tool carries the public authoring mark. */
export interface AuthoringToolDescriptor extends AuthoringTool {
    authoring: true;
}
/** Explicit opt-in for the agent commands of 0.5.0. */
export type AgentAuthoringToolsOptions = AuthoringToolsOptions & {
    agents: true;
    schedules?: false;
};
/** Adds the schedule commands of 0.6.0 to the agent commands. */
export type AgentSchedulerAuthoringToolsOptions = AuthoringToolsOptions & {
    agents: true;
    schedules: true;
};
/** Explicit opt-in for contributors, comments and moderation of 0.7.0. */
export type CommunityAuthoringToolsOptions = AuthoringToolsOptions & {
    community: true;
};
/** Community and agent commands together. */
export type CommunityAgentAuthoringToolsOptions = AuthoringToolsOptions & {
    community: true;
    agents: true;
    schedules?: false;
};
/** Community, agent and schedule commands together. */
export type CommunityScheduledAuthoringToolsOptions = AuthoringToolsOptions & {
    community: true;
    agents: true;
    schedules: true;
};
/**
 * Definitions of the authoring tools over the editorial commands. Host-only calls (`listEvents`,
 * `runDuePublications`, `runDueAgentSchedules`, `reapRuns`, `runDataRetention`, `recoverRetention`,
 * `advancePolicyVersion`, `eraseCommenter`, `isMediaReferenced`, `migrate`) are not tools: they have no user context.
 * With `agents: true` the Automation commands are added, with `schedules: true` those of agent schedules, and with
 * `community: true` those of contributors, comments and moderation; without them the set never grows, whatever the
 * service can do.
 */
export declare function createAuthoringTools(scriptum: Scriptum & AgentsRunner & AgentScheduler & CommunityRunner, options: CommunityScheduledAuthoringToolsOptions): AuthoringToolDescriptor[];
export declare function createAuthoringTools(scriptum: Scriptum & AgentsRunner & AgentScheduler, options: AgentSchedulerAuthoringToolsOptions & {
    community?: never;
}): AuthoringToolDescriptor[];
export declare function createAuthoringTools(scriptum: Scriptum & AgentsRunner & CommunityRunner, options: CommunityAgentAuthoringToolsOptions): AuthoringToolDescriptor[];
export declare function createAuthoringTools(scriptum: Scriptum & CommunityRunner, options: CommunityAuthoringToolsOptions & {
    agents?: never;
    schedules?: never;
}): AuthoringToolDescriptor[];
export declare function createAuthoringTools(scriptum: Scriptum & AgentsRunner, options: AgentAuthoringToolsOptions & {
    community?: never;
}): AuthoringToolDescriptor[];
export declare function createAuthoringTools(scriptum: Scriptum, options: AuthoringToolsOptions & {
    agents?: never;
    schedules?: never;
    community?: never;
}): AuthoringToolDescriptor[];
