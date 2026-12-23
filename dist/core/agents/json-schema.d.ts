import type { Issue, JsonObject } from "../types.ts";
type Outcome = {
    ok: true;
    value: JsonObject;
} | {
    ok: false;
    message: string;
};
export declare function validateToolInputSchema(schema: unknown): Outcome;
/**
 * Validates tool arguments against a schema already canonicalized by `validateToolInputSchema`. Messages name the rule
 * only, never the received value.
 */
export declare function validateArguments(schema: JsonObject, value: unknown, path?: string): Issue[];
export {};
