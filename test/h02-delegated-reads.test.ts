import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, Result, Scriptum } from "../src/index.ts"
import { agent, content, createWorld, organization, publishedPair, unwrap, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1)
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })

const usage = { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 }
const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)

it("H02: a delegated executor only reads its translation job, even when its own policy grants editorial reads", async () => {
  const org = organization(world)
  const pair = await publishedPair(service, org)
  const { operationId } = unwrap(await service.requestTranslation(org.editor, {
    postId: pair.postId, sourceLanguage: "en", sourceRevisionId: pair.e1, targetLanguage: "es", targetBaseRevisionId: null, agent,
  }))
  const { proposalId } = unwrap(await service.completeTranslation(org.executor, { operationId, result: content("Colas", "colas"), usage }))
  const reads = ["revision.read", "proposal.read", "publication.read"] as const
  world.policy.grant(org.id, `actor:${org.executor.actor.id}`, [...reads], ["en", "pt-BR", "es"])

  const delegated = (ctx: Context) => Promise.all([
    service.getVariant(ctx, { postId: pair.postId, language: "en" }),
    service.getProposal(ctx, { proposalId }),
    service.getPublished(ctx, { postId: pair.postId, language: "pt-BR" }),
    service.getPublished(ctx, { slug: "filas", language: "pt-BR" }),
  ])
  expect((await delegated(org.executor)).map(code)).toEqual(Array(4).fill("access_denied"))
  expect(code(await service.getTranslationJob(org.executor, { operationId }))).toBe("ok")

  // The same agent without a delegation is decided by the policy alone.
  const direct: Context = { organizationId: org.id, actor: org.executor.actor }
  expect((await delegated(direct)).map(code)).toEqual(Array(4).fill("ok"))
})
