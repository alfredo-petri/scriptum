import type { JsonObject } from "../types.ts";
type Outcome = {
    ok: true;
    value: JsonObject;
} | {
    ok: false;
    message: string;
};
export declare function validateToolInputSchema(schema: unknown): Outcome;
export {};
