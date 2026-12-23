/**
 * Cursors of the community listings: base64 of the exact position and of a digest of everything the page depends on.
 * They are readable, not secret: they may carry the ID of an item that the page left out, never content or personal data.
 */
type Listing = "contributors" | "comments" | "ownComments" | "moderation";
export interface Position {
    key: string;
    id: string;
    post?: string | null;
}
export declare const encodePosition: (listing: Listing, scope: unknown[], { key, id: item, post }: Position) => string;
export declare const invalidCursor: () => never;
export declare function decodePosition(listing: Listing, scope: unknown[], cursor: string | null | undefined): Position | null;
export {};
