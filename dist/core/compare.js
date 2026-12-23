import { canonical } from "./validation.js";
const FIELDS = ["title", "slug", "excerpt", "metadata", "seo", "terms", "credits"];
/** Top-level blocks: `content` of a Tiptap document, `blocks` of a host document, or the whole document. */
export function topLevel(document) {
    if (document && typeof document === "object" && !Array.isArray(document)) {
        if (Array.isArray(document.content))
            return document.content;
        if (Array.isArray(document.blocks))
            return document.blocks;
    }
    return [document];
}
/**
 * Longest common subsequence edit script in linear memory (Hirschberg). Common prefix and suffix are
 * matched first; inside a changed region removals come before additions, so results are deterministic.
 */
function editScript(a, b) {
    const ops = [];
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start])
        start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA--;
        endB--;
    }
    for (let i = 0; i < start; i++)
        ops.push("=");
    solve(a, start, endA, b, start, endB, ops);
    for (let i = endA; i < a.length; i++)
        ops.push("=");
    return ops;
}
/** Last row of LCS lengths of a[aLo, aHi) against b[bLo, bHi), forward or reversed. */
function lengths(a, aLo, aHi, b, bLo, bHi, reverse) {
    const width = bHi - bLo;
    let previous = new Int32Array(width + 1);
    let current = new Int32Array(width + 1);
    for (let step = 0; step < aHi - aLo; step++) {
        const x = reverse ? a[aHi - 1 - step] : a[aLo + step];
        current[0] = 0;
        for (let j = 1; j <= width; j++) {
            const y = reverse ? b[bHi - j] : b[bLo + j - 1];
            current[j] = x === y ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
        }
        ;
        [previous, current] = [current, previous];
    }
    return previous;
}
function solve(a, aLo, aHi, b, bLo, bHi, ops) {
    if (aHi === aLo) {
        for (let j = bLo; j < bHi; j++)
            ops.push("+");
        return;
    }
    if (bHi === bLo) {
        for (let i = aLo; i < aHi; i++)
            ops.push("-");
        return;
    }
    if (aHi - aLo === 1) {
        let match = -1;
        for (let j = bLo; j < bHi; j++)
            if (b[j] === a[aLo]) {
                match = j;
                break;
            }
        if (match < 0) {
            ops.push("-");
            for (let j = bLo; j < bHi; j++)
                ops.push("+");
            return;
        }
        for (let j = bLo; j < match; j++)
            ops.push("+");
        ops.push("=");
        for (let j = match + 1; j < bHi; j++)
            ops.push("+");
        return;
    }
    const mid = (aLo + aHi) >> 1;
    const left = lengths(a, aLo, mid, b, bLo, bHi, false);
    const right = lengths(a, mid, aHi, b, bLo, bHi, true);
    const width = bHi - bLo;
    let split = 0;
    let best = -1;
    for (let k = 0; k <= width; k++) {
        const total = left[k] + right[width - k];
        if (total > best) {
            best = total;
            split = k;
        }
    }
    solve(a, aLo, mid, b, bLo, bLo + split, ops);
    solve(a, mid, aHi, b, bLo + split, bHi, ops);
}
/** Field changes in a fixed order, then a longest-common-subsequence diff of top-level blocks. */
export function compareRevisions(from, to) {
    const fields = [];
    for (const field of FIELDS) {
        const [before, after] = [from, to].map((revision) => {
            if (field === "credits")
                return stripUndefined(revision.credits ?? []);
            return field === "seo" || field === "terms" ? stripUndefined(revision[field]) : revision[field];
        });
        if (canonical(before) !== canonical(after))
            fields.push({ field, from: before, to: after });
    }
    const a = topLevel(from.document);
    const b = topLevel(to.document);
    const ids = new Map();
    const encode = (blocks) => Int32Array.from(blocks, block => {
        const key = canonical(block);
        let value = ids.get(key);
        if (value === undefined)
            ids.set(key, value = ids.size);
        return value;
    });
    const blocks = [];
    let i = 0;
    let j = 0;
    for (const op of editScript(encode(a), encode(b))) {
        if (op === "=")
            blocks.push({ change: "unchanged", fromIndex: i++, toIndex: j++ });
        else if (op === "-")
            blocks.push({ change: "removed", fromIndex: i, toIndex: null, block: a[i++] });
        else
            blocks.push({ change: "added", fromIndex: null, toIndex: j, block: b[j++] });
    }
    return { fromRevisionId: from.id, toRevisionId: to.id, fields, blocks };
}
const stripUndefined = (value) => JSON.parse(JSON.stringify(value));
