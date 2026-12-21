import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, Scriptum, TranslationRequest } from "../src/index.ts"
import { allEditorial } from "./support/policy.ts"
import { agent, content, createWorld, organization, publishedPair, unwrap, type Organization, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1)
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })

const count = async (org: Organization) => (await world.db.fresh<{ operations: number; events: number }>(`
  SELECT (SELECT count(*)::int FROM scriptum_operations WHERE organization_id = $1) AS operations,
         (SELECT count(*)::int FROM scriptum_events WHERE organization_id = $1) AS events`, [org.id]))[0]

async function setup() {
  const org = organization(world)
  const pair = await publishedPair(service, org)
  const base: TranslationRequest = {
    postId: pair.postId, sourceLanguage: "en", sourceRevisionId: pair.e1,
    targetLanguage: "pt-BR", targetBaseRevisionId: pair.p1, agent,
    options: { tone: "technical", glossary: { queue: "fila", worker: "worker" } },
  }
  return { org, pair, base }
}

it("A03: reordered properties and explicit defaults converge on one operation", async () => {
  const { org, base } = await setup()
  const first = unwrap(await service.requestTranslation(org.editor, base))
  const reordered = {
    options: { glossary: { worker: "worker", queue: "fila" }, tone: "technical" },
    agent: { model: agent.model, version: agent.version, skills: agent.skills, instructions: agent.instructions },
    targetBaseRevisionId: base.targetBaseRevisionId,
    targetLanguage: "pt-BR",
    sourceRevisionId: base.sourceRevisionId,
    sourceLanguage: "en",
    postId: base.postId,
    limits: { timeoutMs: 120_000, maxOutputTokens: 8_000, maxCostMicros: 1_000_000 },
  }
  const again = unwrap(await service.requestTranslation(org.editor, reordered))
  expect(again).toMatchObject({ operationId: first.operationId, created: false })
  expect(await count(org)).toMatchObject({ operations: 1 })
})

it("A03: the same key with another payload conflicts without writing", async () => {
  const { org, pair, base } = await setup()
  unwrap(await service.requestTranslation(org.editor, base))
  const before = await count(org)
  const changedOptions = await service.requestTranslation(org.editor, { ...base, options: { tone: "casual" } })
  expect(changedOptions).toMatchObject({ ok: false, error: { code: "key_conflict" } })
  const changedSkills = await service.requestTranslation(org.editor, { ...base, agent: { ...agent, skills: ["tone@1"] } })
  expect(changedSkills).toMatchObject({ ok: false, error: { code: "key_conflict" } })
  expect(await count(org)).toEqual(before)

  // Only the target base moved: the initial generation conflicts; regeneration is explicit.
  const { revisionId: t2 } = unwrap(await service.saveDraft(org.editor, {
    postId: pair.postId, language: "pt-BR", expectedRevisionId: pair.p1, ...content("Filas 2", "filas"),
  }))
  const moved = await service.requestTranslation(org.editor, { ...base, targetBaseRevisionId: t2 })
  expect(moved).toMatchObject({ ok: false, error: { code: "key_conflict" } })
})

it("A03: an explicit regeneration creates one new operation per intent", async () => {
  const { org, pair, base } = await setup()
  const first = unwrap(await service.requestTranslation(org.editor, base))
  const intent = { previousOperationId: first.operationId, intentId: "regen-1", sourceRevisionId: pair.e1, targetBaseRevisionId: pair.p1 }
  const regenerated = unwrap(await service.regenerateTranslation(org.editor, intent))
  expect(regenerated.created).toBe(true)
  expect(regenerated.operationId).not.toBe(first.operationId)
  const repeated = unwrap(await service.regenerateTranslation(org.editor, intent))
  expect(repeated).toMatchObject({ operationId: regenerated.operationId, created: false })
  expect(await world.db.fresh(
    "SELECT regenerates_operation_id FROM scriptum_operations WHERE organization_id = $1 AND id = $2",
    [org.id, regenerated.operationId],
  )).toEqual([{ regenerates_operation_id: first.operationId }])
  expect(await count(org)).toMatchObject({ operations: 2 })
  // A stale base never opens a regeneration.
  const outdated = await service.regenerateTranslation(org.editor, { ...intent, intentId: "regen-2", targetBaseRevisionId: null })
  expect(outdated).toMatchObject({ ok: false, error: { code: "conflict" } })
  expect(await count(org)).toMatchObject({ operations: 2 })
})

it("A03: varying actor, language, agent version or source revision never reuses an operation", async () => {
  const { org, pair, base } = await setup()
  const other: Context = { organizationId: org.id, actor: { id: "editor-two", kind: "human" } }
  world.policy.grant(org.id, "actor:editor-two", allEditorial, ["en", "pt-BR", "es"])
  const ids = new Set<string>()
  ids.add(unwrap(await service.requestTranslation(org.editor, base)).operationId)
  ids.add(unwrap(await service.requestTranslation(other, base)).operationId)
  ids.add(unwrap(await service.requestTranslation(org.editor, { ...base, targetLanguage: "es", targetBaseRevisionId: null })).operationId)
  ids.add(unwrap(await service.requestTranslation(org.editor, { ...base, agent: { ...agent, version: "translator@4" } })).operationId)
  const { revisionId: e2 } = unwrap(await service.saveDraft(org.editor, {
    postId: pair.postId, language: "en", expectedRevisionId: pair.e1, ...content("Queues 2", "queues"),
  }))
  ids.add(unwrap(await service.requestTranslation(org.editor, { ...base, sourceRevisionId: e2 })).operationId)
  expect(ids.size).toBe(5)
  expect(await count(org)).toMatchObject({ operations: 5 })
})
