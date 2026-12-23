type Listing = "contributors" | "comments" | "ownComments" | "moderation";
export interface Position {
    key: string;
    id: string;
    post?: string | null;
}
export declare const encodePosition: (listing: Listing, scope: unknown[], { key, id: item, post }: Position) => string;
export declare function decodePosition(listing: Listing, scope: unknown[], cursor: string | null | undefined): Position | null;
export {};
