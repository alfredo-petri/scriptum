import type { z } from "zod";
import type { Check, CommandRunner, Meter } from "../command.ts";
import type { Store } from "../store.ts";
import type { Context, PolicyPort, Principal, Result } from "../types.ts";
import type { schemas } from "../validation.ts";
import type { CommunityRules } from "./settings.ts";
import type { CommunityStoreTransaction } from "./types.ts";
export declare const POLICY_ATTEMPTS = 3;
export declare const RETRY: unique symbol;
/** What the community commands take from the service that hosts them. */
export interface CommunityDependencies {
    store: Store;
    policy: PolicyPort;
    input: ReturnType<typeof schemas>;
    languages: readonly string[];
    /** The store has the community. */
    supported: boolean;
    /** The community is on in this instance. */
    enabled: boolean;
    rules(organizationId: string): Promise<CommunityRules>;
    avatarImageTypes: readonly string[];
    accepts(types: readonly string[], mimeType: string): boolean;
    command: CommandRunner;
    hostCall<T>(name: string, work: () => Promise<T>): Promise<Result<T>>;
    parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S>;
    human(ctx: Context): void;
    undelegated(ctx: Context): void;
    actor(ctx: Context): Principal;
}
/** Policy and transaction helpers shared by the community commands. No policy is asked inside a transaction. */
export declare function policyTools({ store, policy }: Pick<CommunityDependencies, "store" | "policy">): {
    transaction: <T>(work: (tx: CommunityStoreTransaction) => Promise<T>) => Promise<T>;
    allows: (ctx: Context, policyVersion: number, checks: Check[]) => Promise<boolean>;
    versioned: <T>(ctx: Context, meter: Meter, attempt: (version: number) => Promise<T | typeof RETRY>) => Promise<T>;
    authorized: <T>(ctx: Context, meter: Meter, checks: Check[], work: (tx: CommunityStoreTransaction) => Promise<T>, barrier?: (tx: CommunityStoreTransaction) => Promise<void>) => Promise<T>;
};
