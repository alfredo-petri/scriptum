import { canonical } from "./validation.js";
const FIELDS = ["title", "slug", "excerpt", "metadata", "seo"];
/** Top-level blocks: `content` of a Tiptap document, `blocks` of a host document, or the whole document. */
function topLevel(document) {
    if (document && typeof document === "object" && !Array.isArray(document)) {
        if (Array.isArray(document.content))
            return document.content;
        if (Array.isArray(document.blocks))
            return document.blocks;
    }
    return [document];
}
/** Field changes in a fixed order, then a longest-common-subsequence diff of top-level blocks. */
export function compareRevisions(from, to) {
    const fields = [];
    for (const field of FIELDS) {
        const before = (field === "seo" ? stripUndefined(from.seo) : from[field]);
        const after = (field === "seo" ? stripUndefined(to.seo) : to[field]);
        if (canonical(before) !== canonical(after))
            fields.push({ field, from: before, to: after });
    }
    const a = topLevel(from.document);
    const b = topLevel(to.document);
    const keysA = a.map(canonical);
    const keysB = b.map(canonical);
    const lengths = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            lengths[i][j] = keysA[i] === keysB[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
        }
    }
    const blocks = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && keysA[i] === keysB[j]) {
            blocks.push({ change: "unchanged", fromIndex: i++, toIndex: j++ });
        }
        else if (j < b.length && (i === a.length || lengths[i][j + 1] > lengths[i + 1][j])) {
            blocks.push({ change: "added", fromIndex: null, toIndex: j, block: b[j++] });
        }
        else {
            blocks.push({ change: "removed", fromIndex: i, toIndex: null, block: a[i++] });
        }
    }
    return { fromRevisionId: from.id, toRevisionId: to.id, fields, blocks };
}
const stripUndefined = (value) => JSON.parse(JSON.stringify(value));
