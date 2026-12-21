import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, Result, Scriptum } from "../src/index.ts"
import { createWorld, organization, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1)
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })

const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)

/** Pins the documented order: context → input → delegation → policy → lookup and state (P01, P02). */
it("P01/P02: unknown identifiers, refused languages and delegated contexts answer as documented", async () => {
  const org = organization(world)
  const unknown = randomUUID()
  const refused: Context = { organizationId: org.id, actor: { id: `reader-${randomUUID()}`, kind: "human" } }
  const reads = (ctx: Context) => Promise.all([
    service.getVariant(ctx, { postId: unknown, language: "en" }),
    service.getPublished(ctx, { postId: unknown, language: "en" }),
    service.getPublished(ctx, { slug: "missing", language: "en" }),
    service.getProposal(ctx, { proposalId: unknown }),
    service.listVariants(ctx, { postId: unknown }),
  ])
  // Allowed actor: unknown resources are not_found.
  expect((await reads(org.editor)).map(code)).toEqual(["not_found", "not_found", "not_found", "not_found", "not_found"])
  // Refused actor: the policy is asked first where the language is known, so even unknown IDs are access_denied;
  // proposals are resolved first, and slugs never reveal anything.
  expect((await reads(refused)).map(code)).toEqual(["access_denied", "access_denied", "not_found", "not_found", "not_found"])
  // Delegated context: every read except the translation job is refused, known or not.
  expect((await reads(org.executor)).map(code)).toEqual(Array(5).fill("access_denied"))
  // Input is validated before the delegation check.
  expect(code(await service.getVariant(org.executor, { postId: "not-a-uuid", language: "en" }))).toBe("invalid_input")
  // An invalid context is reported before anything else.
  expect(code(await service.getVariant({ organizationId: "", actor: { id: "x", kind: "human" } }, { postId: "bad", language: "xx" }))).toBe("invalid_input")
})

it("P02: listPublished validates its cursor before refusing a delegated context", async () => {
  const org = organization(world)
  expect(code(await service.listPublished(org.executor, { language: "en", cursor: "not-a-cursor" }))).toBe("invalid_input")
  expect(code(await service.listPublished(org.executor, { language: "en" }))).toBe("access_denied")
})
