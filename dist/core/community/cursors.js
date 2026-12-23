import { fail } from "../failure.js";
import { canonical, digest, id, isRealUtcInstant } from "../validation.js";
const bound = (listing, scope) => digest(["scriptum.cursor", listing, ...scope]).slice(0, 32);
export const encodePosition = (listing, scope, { key, id: item, post }) => `c1.${Buffer.from(canonical({ v: 1, k: listing, s: bound(listing, scope), t: key, i: item, ...(post ? { p: post } : {}) })).toString("base64url")}`;
export const invalidCursor = () => fail("invalid_input", "The cursor does not belong to this listing", [{ path: "cursor", message: "Pass back a cursor returned by Scriptum" }]);
export function decodePosition(listing, scope, cursor) {
    if (cursor == null)
        return null;
    if (!cursor.startsWith("c1."))
        return invalidCursor();
    let body;
    try {
        const parsed = JSON.parse(Buffer.from(cursor.slice(3), "base64url").toString("utf8"));
        if (typeof parsed !== "object" || parsed === null)
            return invalidCursor();
        body = parsed;
    }
    catch {
        return invalidCursor();
    }
    const { v, k, s, t, i, p } = body;
    const valid = v === 1 && k === listing && s === bound(listing, scope) && typeof t === "string" && isRealUtcInstant(t) && id.safeParse(i).success
        && (p === undefined || (listing === "contributors" && id.safeParse(p).success));
    return valid ? { key: t, id: i, post: p ?? null } : invalidCursor();
}
