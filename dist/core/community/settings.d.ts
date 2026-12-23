import type { Issue, Limits } from "../types.ts";
import type { CommunityLimits, CommunityPreferences, CommunitySettingsPort } from "./types.ts";
export type CommunityCeilings = Required<CommunityLimits>;
/** Preferences and limits in force for one organization. */
export interface CommunityRules extends CommunityPreferences {
    limits: CommunityCeilings;
}
/** `createScriptum.community`: preferences of the host and the switches of the instance. */
export type CommunityOptions = Partial<CommunityPreferences> & {
    enabled?: boolean;
    credits?: {
        enabled?: boolean;
    };
};
/** Checks the options of the host at start-up; a wrong one never starts the service. */
export declare function hostCommunity(options: CommunityOptions | undefined, limits: Limits): {
    rules: CommunityRules;
    enabled: boolean | undefined;
    credits: boolean;
};
/** Reads the rules of an organization. Its settings may only restrict the ones of the host. */
export declare function communityRules(host: CommunityRules, port: CommunitySettingsPort | undefined): (organizationId: string) => Promise<CommunityRules>;
/** Limits that the organization lowered below what the static check of the input already allowed. */
export declare function lengthIssues(rules: CommunityRules, fields: {
    path: string;
    value: string | null | undefined;
    limit: keyof CommunityLimits;
}[]): Issue[];
