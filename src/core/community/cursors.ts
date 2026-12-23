import { fail } from "../failure.ts"
import { canonical, digest, id } from "../validation.ts"

/**
 * Cursors of the community listings: base64 of the exact position and of a digest of everything the page depends on.
 * They are readable, not secret: they may carry the ID of an item that the page left out, never content or personal data.
 */
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/
type Listing = "contributors" | "comments" | "ownComments" | "moderation"
export interface Position { key: string; id: string; post?: string | null }

const bound = (listing: Listing, scope: unknown[]) => digest(["scriptum.cursor", listing, ...scope]).slice(0, 32)

export const encodePosition = (listing: Listing, scope: unknown[], { key, id: item, post }: Position) =>
  `c1.${Buffer.from(canonical({ v: 1, k: listing, s: bound(listing, scope), t: key, i: item, ...(post ? { p: post } : {}) })).toString("base64url")}`

export function decodePosition(listing: Listing, scope: unknown[], cursor: string | null | undefined): Position | null {
  if (cursor == null) return null
  const invalid = () => fail("invalid_input", "The cursor does not belong to this listing", [{ path: "cursor", message: "Pass back a cursor returned by Scriptum" }])
  if (!cursor.startsWith("c1.")) return invalid()
  let body: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor.slice(3), "base64url").toString("utf8"))
    if (typeof parsed !== "object" || parsed === null) return invalid()
    body = parsed as Record<string, unknown>
  } catch {
    return invalid()
  }
  const { v, k, s, t, i, p } = body
  const valid = v === 1 && k === listing && s === bound(listing, scope) && typeof t === "string" && instant.test(t) && !Number.isNaN(Date.parse(t)) && id.safeParse(i).success
    && (p === undefined || (listing === "contributors" && id.safeParse(p).success))
  return valid ? { key: t as string, id: i as string, post: (p as string | undefined) ?? null } : invalid()
}
