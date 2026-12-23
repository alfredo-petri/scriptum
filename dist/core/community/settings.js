import { z } from "zod";
import { Failure } from "../failure.js";
import { zodIssues } from "../validation.js";
import { COMMUNITY_LIMITS } from "./limits.js";
import { CommunitySettingsError } from "./errors.js";
const LIMIT_NAMES = Object.keys(COMMUNITY_LIMITS);
const role = z.string().regex(/^[a-z]+(?:-[a-z]+)*$/, "Use lowercase letters and hyphens").max(100);
const preferences = {
    threadDefault: z.enum(["open", "closed"]).optional(),
    moderation: z.enum(["policy", "pre"]).optional(),
    replies: z.enum(["one", "none"]).optional(),
    rejectedParentReplies: z.enum(["hidden", "visibleWithoutParent"]).optional(),
    creditRoles: z.array(role).min(1).optional(),
};
const hostOptions = z.object({ ...preferences, enabled: z.boolean().optional(), credits: z.object({ enabled: z.boolean().optional() }).strict().optional() }).strict();
/** Checks the options of the host at start-up; a wrong one never starts the service. */
export function hostCommunity(options, limits) {
    const parsed = hostOptions.safeParse(options ?? {});
    if (!parsed.success)
        throw new Error(`Invalid community options: ${zodIssues(parsed.error).map(({ path, message }) => `${path}: ${message}`).join("; ")}`);
    const ceilings = {};
    for (const name of LIMIT_NAMES) {
        const value = limits[name] ?? COMMUNITY_LIMITS[name].value;
        if (!Number.isInteger(value) || value < 1 || value > COMMUNITY_LIMITS[name].max)
            throw new Error(`Invalid limits.${name}: use an integer from 1 to ${COMMUNITY_LIMITS[name].max}`);
        ceilings[name] = value;
    }
    const { enabled, credits, threadDefault = "open", moderation = "policy", replies = "one", rejectedParentReplies = "hidden", creditRoles = ["author", "editor", "translator", "illustrator", "photographer", "reviewer"] } = parsed.data;
    return { rules: { threadDefault, moderation, replies, rejectedParentReplies, creditRoles, limits: ceilings }, enabled, credits: credits?.enabled === true };
}
/** Reads the rules of an organization. Its settings may only restrict the ones of the host. */
export function communityRules(host, port) {
    const settings = z.object({
        ...preferences,
        limits: z.object(Object.fromEntries(LIMIT_NAMES.map(name => [name, z.number().int().min(1).max(host.limits[name]).optional()])))
            .strict().optional(),
    }).strict().superRefine((value, context) => {
        const refuse = (path, message) => context.addIssue({ code: "custom", path: [path], message });
        if (host.moderation === "pre" && value.moderation === "policy")
            refuse("moderation", "The host reviews every comment");
        if (host.replies === "none" && value.replies === "one")
            refuse("replies", "The host does not allow replies");
        if (host.rejectedParentReplies === "hidden" && value.rejectedParentReplies === "visibleWithoutParent")
            refuse("rejectedParentReplies", "The host hides these replies");
        if (value.creditRoles?.some(name => !host.creditRoles.includes(name)))
            refuse("creditRoles", "Use roles of the host");
    });
    return async (organizationId) => {
        let found;
        try {
            found = await port?.get({ organizationId }) ?? null;
        }
        catch {
            throw new Failure("unavailable", "The community settings could not be read; retry");
        }
        if (found === null)
            return host;
        const parsed = settings.safeParse(found);
        if (!parsed.success)
            throw new CommunitySettingsError(zodIssues(parsed.error));
        const { limits, ...chosen } = parsed.data;
        const defined = (value) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
        return { ...host, ...defined(chosen), limits: { ...host.limits, ...defined(limits ?? {}) } };
    };
}
/** Limits that the organization lowered below what the static check of the input already allowed. */
export function lengthIssues(rules, fields) {
    return fields.flatMap(({ path, value, limit }) => value != null && value.length > rules.limits[limit]
        ? [{ path, message: `Use at most ${rules.limits[limit]} characters` }] : []);
}
