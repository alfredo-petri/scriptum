import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, Result, Scriptum } from "../src/index.ts"
import { mcpEntry, mcpEntryFor, uiEntryFor, type Entry } from "./support/entries.ts"
import { agent, content, createWorld, organization, unwrap, type Organization, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1)
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })

type Channel = (service: Scriptum, ctx: Context) => Entry
const usage = { inputTokens: 5, outputTokens: 5, costMicros: 5, durationMs: 5 }
const outcome = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)

/** The same permissions, inputs, limits and errors, driven through one channel. */
async function scenario(channel: Channel, org: Organization) {
  const editor = channel(service, org.editor)
  const executor = channel(service, org.executor)
  const outsider = channel(service, { organizationId: org.id, actor: { id: `outsider-${randomUUID()}`, kind: "human" } })
  const trace: Record<string, string> = {}
  const step = async <T>(name: string, result: Promise<Result<T>>) => {
    const value = await result
    trace[name] = outcome(value)
    return value
  }

  const created = unwrap(await step("createPost", editor.createPost("en", content("Queues", "queues"))))
  await step("createPost.invalidBlock", editor.createPost("en", { ...content("Bad", "bad"), document: { type: "doc", blocks: [{ type: "html" }] } }))
  await step("createPost.titleLimit", editor.createPost("en", content("t".repeat(301), "long")))
  await step("createPost.denied", outsider.createPost("en", content("Nope", "nope")))
  const { postId, revisionId: e1 } = created
  const { revisionId: p1 } = unwrap(await step("saveDraft.firstTarget", editor.saveDraft(postId, "pt-BR", null, content("Filas", "filas"))))
  await step("saveDraft.staleBase", editor.saveDraft(postId, "pt-BR", null, content("Filas", "filas")))
  await step("saveDraft.disabledLanguage", editor.saveDraft(postId, "fr", null, content("Files", "files")))
  await step("publish.beforeApproval", editor.publish(postId, "pt-BR", p1, null))
  await step("approve.outOfOrder", editor.approve(postId, "pt-BR", p1))
  await step("submit", editor.submit(postId, "pt-BR", p1))
  await step("approve.denied", outsider.approve(postId, "pt-BR", p1))
  await step("approve", editor.approve(postId, "pt-BR", p1))
  await step("publish", editor.publish(postId, "pt-BR", p1, null))
  await step("publish.again", editor.publish(postId, "pt-BR", p1, null))

  const form = { post: postId, from: { language: "en", revision: e1 }, to: { language: "pt-BR", base: p1 }, agent }
  const { operationId } = unwrap(await step("request", editor.requestTranslation(form)))
  await step("request.duplicate", editor.requestTranslation(form))
  await step("request.keyConflict", editor.requestTranslation({ ...form, options: { tone: "casual" } }))
  await step("request.denied", outsider.requestTranslation(form))
  await step("request.sameLanguage", editor.requestTranslation({ ...form, to: { language: "en", base: e1 } }))
  await step("job", executor.job(operationId))
  await step("job.byHuman", editor.job(operationId))
  await step("complete.overLimit", executor.complete(operationId, content("Filas IA", "filas"), { ...usage, costMicros: 2_000_000 }))
  const { proposalId } = unwrap(await step("complete", executor.complete(operationId, content("Filas IA", "filas"), usage)))
  await step("complete.redelivery", executor.complete(operationId, content("Outra", "outra"), usage))
  await step("proposal", editor.proposal(proposalId))
  await step("proposal.unknown", editor.proposal(randomUUID()))
  await step("accept.byExecutor", executor.accept(proposalId))
  await step("accept.denied", outsider.accept(proposalId))
  const { revisionId } = unwrap(await step("accept", editor.accept(proposalId)))
  await step("accept.again", editor.accept(proposalId))
  await step("reject.decided", editor.reject(proposalId))
  await step("variant", editor.variant(postId, "pt-BR"))
  await step("published", editor.published("pt-BR", "filas"))
  await step("published.unknown", editor.published("pt-BR", "missing"))
  await step("published.byId", editor.publishedById(postId, "pt-BR"))
  await step("published.byUnknownId", editor.publishedById(randomUUID(), "pt-BR"))
  await step("regenerate", editor.regenerate(operationId, "again-1", e1, revisionId))
  await step("regenerate.staleBase", editor.regenerate(operationId, "again-2", e1, p1))
  return trace
}

async function effects(org: Organization) {
  const [row] = await world.db.fresh(`
    SELECT (SELECT string_agg(language || ':' || state, ',' ORDER BY language, state) FROM scriptum_revisions WHERE organization_id = $1) AS revisions,
           (SELECT string_agg(state, ',' ORDER BY state) FROM scriptum_proposals WHERE organization_id = $1) AS proposals,
           (SELECT string_agg(status || ':' || generation, ',' ORDER BY generation) FROM scriptum_operations WHERE organization_id = $1) AS operations,
           (SELECT string_agg(type, ',' ORDER BY type) FROM scriptum_events WHERE organization_id = $1) AS events,
           (SELECT string_agg(language || ':' || slug, ',') FROM scriptum_publications WHERE organization_id = $1) AS publications`, [org.id])
  return row
}

it("A07: the editor form and the MCP tool entry produce the same outcomes and effects", async () => {
  const viaUi = organization(world)
  const viaMcp = organization(world)
  const uiTrace = await scenario(uiEntryFor, viaUi)
  const mcpTrace = await scenario(mcpEntryFor, viaMcp)
  expect(mcpTrace).toEqual(uiTrace)
  expect(await effects(viaMcp)).toEqual(await effects(viaUi))
  expect(uiTrace).toMatchObject({
    "createPost": "ok", "createPost.invalidBlock": "invalid_input", "createPost.titleLimit": "invalid_input",
    "createPost.denied": "access_denied", "saveDraft.staleBase": "conflict", "saveDraft.disabledLanguage": "invalid_input",
    "publish.beforeApproval": "conflict", "approve.outOfOrder": "conflict", "approve.denied": "access_denied",
    "publish": "ok", "publish.again": "conflict", "request.duplicate": "ok", "request.keyConflict": "key_conflict",
    "request.denied": "access_denied", "request.sameLanguage": "invalid_input", "job": "ok", "job.byHuman": "access_denied",
    "complete.overLimit": "invalid_input", "complete": "ok", "complete.redelivery": "ok", "proposal.unknown": "not_found",
    "accept.byExecutor": "access_denied", "accept.denied": "access_denied", "accept": "ok", "accept.again": "conflict",
    "reject.decided": "conflict", "published.unknown": "not_found", "published.byId": "ok", "published.byUnknownId": "not_found", "regenerate": "ok", "regenerate.staleBase": "conflict",
  })
  expect(mcpEntry(service, viaMcp.editor).tools).toHaveLength(14)
})

/** A channel that adds its own rule or drops an argument must break parity (H12). */
const mutants: Record<string, Channel> = {
  extraRule: (svc, ctx) => ({
    ...mcpEntryFor(svc, ctx),
    proposal: async () => ({ ok: false, error: { code: "access_denied", message: "Channel rule", retryable: false } }),
  }),
  droppedArgument: (svc, ctx) => {
    const entry = mcpEntryFor(svc, ctx)
    return { ...entry, requestTranslation: ({ options: _ignored, ...form }) => entry.requestTranslation(form) }
  },
}

it.each(Object.entries(mutants))("H12: the parity comparison detects a mutated channel (%s)", async (_, mutant) => {
  const viaUi = organization(world)
  const viaMutant = organization(world)
  const uiTrace = await scenario(uiEntryFor, viaUi)
  const mutantTrace = await scenario(mutant, viaMutant)
  const ui = { trace: uiTrace, effects: await effects(viaUi) }
  const mutated = { trace: mutantTrace, effects: await effects(viaMutant) }
  expect(mutated).not.toEqual(ui)
})
