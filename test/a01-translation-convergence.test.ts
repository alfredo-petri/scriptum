import { afterEach, expect, it } from "vitest"
import { mcpEntry, uiEntry } from "./support/entries.ts"
import { agent, barrier, content, createWorld, organization, publishedPair, unwrap, type World } from "./support/world.ts"

let world: World | undefined
afterEach(async () => { await world?.close() })

async function createWorldOnce() {
  world = await createWorld(2)
  return world
}

it("A01: equivalent UI and MCP requests converge, a source edit stales the proposal and a revocation blocks publishing", async () => {
  const world = await createWorldOnce()
  expect("gate proof").toBe("intentional failure in postgres shard 2")
  const [ui, mcp] = world.instances as [NonNullable<World["instances"][0]>, NonNullable<World["instances"][1]>]
  const org = organization(world)
  const { postId, e1, p1 } = await publishedPair(ui, org)

  // 1. Release both equivalent requests together, each on its own connection pool.
  const bothReady = barrier(2)
  world.hooks["operation.before-insert"] = () => bothReady()
  const [fromUi, fromMcp] = await Promise.all([
    uiEntry(ui, org.editor).requestTranslation({
      post: postId,
      from: { language: "en", revision: e1 },
      to: { language: "pt-BR", base: p1 },
      agent,
    }),
    mcpEntry(mcp, org.editor).call<{ operationId: string; created: boolean }>({
      name: "request_translation",
      arguments: {
        agent: { model: agent.model, skills: agent.skills, instructions: agent.instructions, version: agent.version },
        target_base_revision_id: p1,
        target_language: "pt-BR",
        source_revision_id: e1,
        source_language: "en",
        post_id: postId,
      },
    }),
  ])
  delete world.hooks["operation.before-insert"]
  const operationId = unwrap(fromUi).operationId
  expect(unwrap(fromMcp).operationId).toBe(operationId)
  expect([unwrap(fromUi).created, unwrap(fromMcp).created].sort()).toEqual([false, true])
  expect(await world.db.fresh("SELECT id FROM scriptum_operations WHERE organization_id = $1", [org.id]))
    .toEqual([{ id: operationId }])

  // The executor reads E1, then is suspended while the source advances to E2.
  const job = unwrap(await mcp.getTranslationJob(org.executor, { operationId }))
  expect(job.source.revisionId).toBe(e1)
  const { revisionId: e2 } = unwrap(await ui.saveDraft(org.editor, {
    postId, language: "en", expectedRevisionId: e1, ...content("Queues, revised", "queues"),
  }))

  // 2. Completing on E1 persists exactly one stale proposal and one creation event.
  const completion = unwrap(await mcp.completeTranslation(org.executor, {
    operationId,
    result: content("Filas (tradução)", "filas", "Filas traduzidas"),
    usage: { inputTokens: 120, outputTokens: 140, costMicros: 900, durationMs: 1500 },
  }))
  expect(completion).toMatchObject({ state: "stale", created: true })
  const proposals = await world.db.fresh(
    "SELECT id, state, source_revision_id, target_base_revision_id FROM scriptum_proposals WHERE organization_id = $1",
    [org.id],
  )
  expect(proposals).toEqual([{ id: completion.proposalId, state: "stale", source_revision_id: e1, target_base_revision_id: p1 }])
  expect(e2).not.toBe(e1)
  const created = await world.db.fresh(
    "SELECT data FROM scriptum_events WHERE organization_id = $1 AND type = 'proposal.created'",
    [org.id],
  )
  expect(created).toEqual([{ data: expect.objectContaining({ proposalId: completion.proposalId, operationId, state: "stale" }) }])
  const accepted = await ui.acceptProposal(org.editor, { proposalId: completion.proposalId })
  expect(accepted).toMatchObject({ ok: false, error: { code: "stale" } })
  expect(unwrap(await ui.getPublished(org.editor, { postId, language: "pt-BR" })).revisionId).toBe(p1)

  // 3. A valid approved target revision cannot be published once the scope is revoked.
  const { revisionId: t2 } = unwrap(await ui.saveDraft(org.editor, {
    postId, language: "pt-BR", expectedRevisionId: p1, ...content("Filas, revisado", "filas"),
  }))
  const ref = { postId, language: "pt-BR", revisionId: t2 }
  unwrap(await ui.submitForReview(org.editor, ref))
  unwrap(await ui.approve(org.editor, ref))
  const publicationsBefore = await world.db.fresh(
    "SELECT revision_id, slug FROM scriptum_publication_history WHERE organization_id = $1 ORDER BY published_at",
    [org.id],
  )
  const eventsBefore = await world.db.fresh(
    "SELECT count(*)::int AS n FROM scriptum_events WHERE organization_id = $1 AND type = 'publication.published'",
    [org.id],
  )
  await world.policy.revoke(org.id, `actor:${org.editor.actor.id}`, ["publication.publish"], ["pt-BR"])
  const denied = await mcp.publish(org.editor, { ...ref, expectedPublishedRevisionId: p1 })
  expect(denied).toMatchObject({ ok: false, error: { code: "access_denied" } })

  const published = unwrap(await ui.getPublished(org.editor, { postId, language: "pt-BR" }))
  expect(published).toMatchObject({ revisionId: p1, title: "Filas", slug: "filas" })
  expect(await world.db.fresh(
    "SELECT revision_id FROM scriptum_publications WHERE organization_id = $1 AND language = 'pt-BR'",
    [org.id],
  )).toEqual([{ revision_id: p1 }])
  expect(await world.db.fresh(
    "SELECT revision_id, slug FROM scriptum_publication_history WHERE organization_id = $1 ORDER BY published_at",
    [org.id],
  )).toEqual(publicationsBefore)
  expect(await world.db.fresh(
    "SELECT count(*)::int AS n FROM scriptum_events WHERE organization_id = $1 AND type = 'publication.published'",
    [org.id],
  )).toEqual(eventsBefore)
})
