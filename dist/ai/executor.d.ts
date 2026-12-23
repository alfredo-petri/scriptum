import type { ScriptumAgentRunOptions, ScriptumAgentRunResult } from "./types.ts";
/**
 * Runs one attempt of a run on the AI SDK: claims it, resumes the approved calls and repeats reserve, model, tools and
 * settle until the run ends, waits for a person or stops being ours. It never accepts a proposal nor publishes.
 */
export declare function runScriptumAgent(options: ScriptumAgentRunOptions): Promise<ScriptumAgentRunResult>;
