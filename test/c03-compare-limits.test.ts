import { afterAll, beforeAll, expect, it } from "vitest"
import type { JsonValue, Scriptum } from "../src/index.ts"
import { permissiveBlocks } from "./support/blocks.ts"
import { createWorld, organization, unwrap, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  // Host-format documents (0.2) have no node limit, only a size limit.
  world = await createWorld(1, { blocks: permissiveBlocks })
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })

const hostDoc = (count: number, prefix: string) =>
  ({ type: "doc", blocks: Array.from({ length: count }, (_, index) => ({ t: `${prefix}${index}` })) }) as JsonValue
const fields = (document: JsonValue) => ({ title: "T", slug: "t", excerpt: "", metadata: {}, document })

async function pair(before: JsonValue, after: JsonValue) {
  const org = organization(world)
  const { postId, revisionId: from } = unwrap(await service.createPost(org.editor, { language: "en", ...fields(before) }))
  const { revisionId: to } = unwrap(await service.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: from, ...fields(after) }))
  return { org, input: { postId, language: "en", fromRevisionId: from, toRevisionId: to } }
}

it("C03: comparing up to 5,000 top-level blocks per side works in the worst case, beyond that it is refused", async () => {
  const worst = await pair(hostDoc(5_000, "a"), hostDoc(5_000, "b"))
  const started = performance.now()
  const diff = unwrap(await service.compareRevisions(worst.org.editor, worst.input))
  expect(performance.now() - started).toBeLessThan(10_000)
  expect(diff.blocks.filter(block => block.change === "removed")).toHaveLength(5_000)
  expect(diff.blocks.filter(block => block.change === "added")).toHaveLength(5_000)

  const shifted = await pair(hostDoc(5_000, "a"), { type: "doc", blocks: [{ t: "new" }, ...(hostDoc(5_000, "a") as { blocks: JsonValue[] }).blocks.slice(0, 4_999)] })
  const moved = unwrap(await service.compareRevisions(shifted.org.editor, shifted.input)).blocks
  expect(moved.map(block => block.change).filter(change => change !== "unchanged")).toEqual(["added", "removed"])

  const large = await pair(hostDoc(5_001, "a"), hostDoc(3, "a"))
  expect(await service.compareRevisions(large.org.editor, large.input))
    .toMatchObject({ ok: false, error: { code: "invalid_input", issues: [{ path: "fromRevisionId" }] } })
})
