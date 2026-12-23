import type { EndReason } from "./agents/constants.ts";
import type { ErrorCode, Issue, ScriptumError } from "./types.ts";
/** Closed list of `conflict.reason` values (spec 004): every final `endReason` plus the non-final motives. */
export type ConflictReason = EndReason | "lease" | "settled" | "awaiting_approval" | "claim" | "budget_unconfigured" | "not_awaiting_approval" | "not_allowed";
/** Internal error type shared by the core modules; not re-exported from the package entry. */
export declare class Failure extends Error {
    readonly error: ScriptumError;
    constructor(code: ErrorCode, message: string, issues?: Issue[], reason?: ConflictReason, retryable?: boolean);
}
export declare const fail: (code: ErrorCode, message: string, issues?: Issue[]) => never;
export declare const conflict: (reason: ConflictReason, message: string) => never;
/** Something this instance does not offer: repeating the same request cannot help. */
export declare const unsupported: (message: string) => Failure;
