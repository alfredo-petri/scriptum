import { fail } from "../failure.js";
import { canonical, digest, id } from "../validation.js";
/**
 * Cursors of the community listings: base64 of the exact position and of a digest of everything the page depends on.
 * They are readable, not secret: they may carry the ID of an item that the page left out, never content or personal data.
 */
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const bound = (listing, scope) => digest(["scriptum.cursor", listing, ...scope]).slice(0, 32);
export const encodePosition = (listing, scope, { key, id: item, post }) => `c1.${Buffer.from(canonical({ v: 1, k: listing, s: bound(listing, scope), t: key, i: item, ...(post ? { p: post } : {}) })).toString("base64url")}`;
export function decodePosition(listing, scope, cursor) {
    if (cursor == null)
        return null;
    const invalid = () => fail("invalid_input", "The cursor does not belong to this listing", [{ path: "cursor", message: "Pass back a cursor returned by Scriptum" }]);
    if (!cursor.startsWith("c1."))
        return invalid();
    let body;
    try {
        const parsed = JSON.parse(Buffer.from(cursor.slice(3), "base64url").toString("utf8"));
        if (typeof parsed !== "object" || parsed === null)
            return invalid();
        body = parsed;
    }
    catch {
        return invalid();
    }
    const { v, k, s, t, i, p } = body;
    const valid = v === 1 && k === listing && s === bound(listing, scope) && typeof t === "string" && instant.test(t) && !Number.isNaN(Date.parse(t)) && id.safeParse(i).success
        && (p === undefined || (listing === "contributors" && id.safeParse(p).success));
    return valid ? { key: t, id: i, post: p ?? null } : invalid();
}
