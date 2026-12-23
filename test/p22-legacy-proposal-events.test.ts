import { afterAll, beforeAll, expect, it } from "vitest"
import { content, createWorld, organization, publishedPair, unwrap, type World } from "./support/world.ts"

let world: World
beforeAll(async () => { world = await createWorld(1) })
afterAll(async () => { await world?.close() })

it("G11/G12: legacy or 0.4 proposal.* events are normalized on listEvents without rewriting the database", async () => {
  const org = organization(world)
  const service = world.instances[0]!
  const { postId, e1, p1 } = await publishedPair(service, org)
  const agent = { version: "translator@3", instructions: "i", skills: [], model: "provider/model-a" }
  world.policy.grant(org.id, `actor:${org.editor.actor.id}`, ["publication.publish"], ["en"])
  const { operationId } = unwrap(await service.requestTranslation(org.editor, {
    postId, sourceLanguage: "en", sourceRevisionId: e1, targetLanguage: "pt-BR", targetBaseRevisionId: p1, agent,
  }))
  const result = content("Filas 2", "filas-2", "x")
  const { proposalId } = unwrap(await service.completeTranslation(org.executor, {
    operationId, result, usage: { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 },
  }))
  // A 0.4 update leaves the proposal pending; editing the target marks it stale.
  unwrap(await service.saveDraft(org.editor, {
    postId, language: "pt-BR", expectedRevisionId: p1, ...content("Filas 3", "filas-3", "y"),
  }))
  // Instances on 0.4 wrote these events without `kind` and `runId`.
  await world.db.fresh("UPDATE scriptum_events SET data = data - 'kind' - 'runId' WHERE organization_id=$1 AND type LIKE 'proposal.%'", [org.id])
  const page = unwrap(await service.listEvents({ organizationId: org.id, after: null }))
  const proposals = page.events.filter(event => event.type.startsWith("proposal."))
  expect(proposals.map(event => event.type)).toEqual(expect.arrayContaining(["proposal.created", "proposal.staled"]))
  for (const event of proposals) {
    expect(event.data.kind).toBe("translation")
    expect(event.data.runId).toBeNull()
  }
  // The stored database payload remains as written by the legacy writer (no rewrite).
  const [stored] = await world.db.fresh<{ data: Record<string, unknown> }>(
    "SELECT data FROM scriptum_events WHERE organization_id=$1 AND type='proposal.created'", [org.id])
  expect(stored!.data).not.toHaveProperty("kind")
  expect(stored!.data).not.toHaveProperty("runId")
  expect(stored!.data).toMatchObject({ proposalId })
})
