import { Failure } from "../failure.ts";
import type { RevisionRecord, StoreTransaction } from "../store.ts";
import type { Content, PublishedView } from "../types.ts";
import type { CommunityRules } from "./settings.ts";
type Credits = NonNullable<Content["credits"]>;
/** Credits of a write, checked as far as possible without the database. */
export interface CheckedCredits {
    credits: Credits;
    /** Path of the list in the input that the caller sent. */
    path: string;
    /** Kept until the write knows that it is not repeating an earlier one. */
    violation: Failure | null;
}
export declare function createCredits(deps: {
    supported: boolean;
    /** The community is on in this instance. */
    enabled: boolean;
    /** The host also turned credits on. */
    credits: boolean;
    rules(organizationId: string): Promise<CommunityRules>;
}): {
    active: boolean;
    check: (organizationId: string, credits: Content["credits"], path?: string) => Promise<CheckedCredits | null>;
    checkNow: (organizationId: string, credits: Content["credits"]) => Promise<CheckedCredits | null>;
    verify: (tx: StoreTransaction, organizationId: string, checked: CheckedCredits | null) => Promise<void>;
    attach: (tx: StoreTransaction, organizationId: string, revisionId: string, credits: Content["credits"]) => Promise<void>;
    of: (tx: StoreTransaction, organizationId: string, revisionId: string) => Promise<Credits>;
    withCredits: <R extends RevisionRecord | null>(tx: StoreTransaction, organizationId: string, revision: R) => Promise<R>;
    holdProfiles: (tx: StoreTransaction, organizationId: string, revisionId: string) => Promise<void>;
    published: (tx: StoreTransaction, organizationId: string, revisionId: string, language: string) => Promise<PublishedView["credits"]>;
    rolesFor: (organizationId: string, credited: () => Promise<boolean>) => Promise<readonly string[] | null>;
    copyable: (tx: StoreTransaction, organizationId: string, credits: Content["credits"], roles: readonly string[] | null) => Promise<Credits>;
};
export type CreditTools = ReturnType<typeof createCredits>;
export {};
