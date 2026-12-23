import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import { createScriptum, type CommunityRunner, type Content, type Context, type PolicyAction, type RevisionComparison, type Scriptum, type Store } from "../src/index.ts"
import { agentPorts } from "../src/core/agents/capability.ts"
import { descriptorHash } from "../src/core/agents/tools.ts"
import { createAuthoringTools } from "../src/mcp/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { createAgentsWorld, events, fixture, inStore, refusal as reasonOf, type AgentsWorld, type Fixture } from "./support/agents.ts"
import { code, community, count, createCommunityWorld, eventsOf, follow, forged, opened, paths, publishRevision, refusal, type Community, type CommunityWorld, type Service } from "./support/community.ts"
import { ask, execute, received, say, scripted } from "./support/executor.ts"
import { agent, blocks, content, unwrap } from "./support/world.ts"

let w: CommunityWorld
let one: Service
beforeAll(async () => { w = await createCommunityWorld(); one = w.services[0]! })
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })

const usage = { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 }
const contributor = async (c: Community, fields: object = {}) => unwrap(await one.createContributor(c.editor, { name: "Ana", slug: `ana-${randomUUID()}`, ...fields })).contributorId
const by = (contributorId: string, role = "author") => ({ contributorId, role })
const draft = (c: Community, credits?: Content["credits"], expectedRevisionId: string | null = c.revisions.en) =>
  ({ postId: c.postId, language: "en", expectedRevisionId, ...content("Next", `next-${randomUUID()}`), ...(credits === undefined ? {} : { credits }) })
const stored = (revisionId: string) => w.world.db.fresh("SELECT contributor_id, role FROM scriptum_revision_credits WHERE revision_id = $1 ORDER BY ordinal", [revisionId])

/** Requested translation of the English revision, with the credits that its source has. */
async function translation(c: Community, credits: Content["credits"]) {
  const current = unwrap(await one.getVariant(c.editor, { postId: c.postId, language: "en" })).revisionId
  const { revisionId } = unwrap(await one.saveDraft(c.editor, draft(c, credits, current)))
  const base = unwrap(await one.getVariant(c.editor, { postId: c.postId, language: "pt-BR" })).revisionId
  const { operationId } = unwrap(await one.requestTranslation(c.editor, { postId: c.postId, sourceLanguage: "en", sourceRevisionId: revisionId, targetLanguage: "pt-BR", targetBaseRevisionId: base, agent }))
  return { operationId, revisionId }
}
const job = async (c: Community, operationId: string) => unwrap(await one.getTranslationJob(c.org.executor, { operationId })).source.credits
const complete = (c: Community, operationId: string, credits: Content["credits"], service: Scriptum = one) =>
  service.completeTranslation(c.org.executor, { operationId, result: { ...content("Traduzido", "traduzido"), ...(credits ? { credits } : {}) }, usage })

/** Another instance over the same data, with its own switches. */
function instance(options: { community?: object; legacy?: boolean; settings?: () => unknown } = {}) {
  const full = createPostgresStore({ pool: w.world.db.pool() })
  const store: Store = options.legacy ? { transaction: full.transaction } : full
  return createScriptum({
    store, policy: w.world.policy, blocks, languages: ["en", "pt-BR", "es"], ...(options.community ? { community: options.community } : {}),
    ...(options.settings ? { communitySettings: { get: async () => options.settings!() as never } } : {}),
  }) as Service
}

it("M02: credits belong to the revision, in order, apart from who wrote it, and are shown with the public profile", async () => {
  const c = await community(w)
  const [ana, bia] = [await contributor(c, { slug: "ana", language: "en", bio: "Bio" }), await contributor(c, { name: "Bia", slug: "bia" })]
  const credits = [by(bia, "editor"), by(ana), by(bia, "author")]
  const { revisionId } = unwrap(await one.saveDraft(c.editor, draft(c, credits)))
  expect(await stored(revisionId)).toEqual(credits.map(({ contributorId, role }) => ({ contributor_id: contributorId, role })))
  expect(await w.world.db.fresh("SELECT author_id FROM scriptum_revisions WHERE id = $1", [revisionId])).toEqual([{ author_id: c.editor.actor.id }])
  for (const change of ["UPDATE scriptum_revision_credits SET ordinal = 9", "DELETE FROM scriptum_revision_credits"]) await expect(w.world.db.fresh(`${change} WHERE revision_id = $1`, [revisionId])).rejects.toThrow(/immutable/)
  expect(unwrap(await one.getVariant(c.editor, { postId: c.postId, language: "en" })).content.credits).toEqual(credits)
  await publishRevision(one, c.editor, { postId: c.postId, language: "en", revisionId }, c.revisions.en)
  const published = async () => unwrap(await one.getPublished(c.editor, { postId: c.postId, language: "en" })).credits
  expect(await published()).toEqual([{ ...by(bia, "editor"), name: "Bia", slug: "bia", bio: null }, { ...by(ana), name: "Ana", slug: "ana", bio: "Bio" }, { ...by(bia), name: "Bia", slug: "bia", bio: null }])
  // A next draft without credits has none, and approval is never inherited.
  const { revisionId: next } = unwrap(await one.saveDraft(c.editor, draft(c, undefined, revisionId)))
  expect(await stored(next)).toEqual([])
  expect(unwrap(await one.getVariant(c.editor, { postId: c.postId, language: "en" }))).toMatchObject({ state: "draft" })
  unwrap(await one.eraseContributor(c.editor, { contributorId: bia, confirm: true }))
  expect((await published())!.map(credit => credit.contributorId)).toEqual([ana])
})

it("M02: a comparison lists credits last, and only when the ordered lists differ", async () => {
  const c = await community(w)
  const [ana, bia] = [await contributor(c), await contributor(c)]
  let base = c.revisions.en
  const save = async (credits?: Content["credits"]) => base = unwrap(await one.saveDraft(c.editor, { ...draft(c, credits, base), ...content("Same", "same") })).revisionId
  const compared = async (from: string, to: string) => unwrap(await one.compareRevisions(c.editor, { postId: c.postId, language: "en", fromRevisionId: from, toRevisionId: to })).fields
  const none = await save()
  const empty = await save([])
  const first = await save([by(ana), by(bia)])
  const same = await save([by(ana), by(bia)])
  const swapped = await save([by(bia), by(ana)])
  const role = await save([by(bia, "editor"), by(ana)])
  expect([await compared(none, empty), await compared(first, same)]).toEqual([[], []])
  expect(await compared(none, first)).toEqual([{ field: "credits", from: [], to: [by(ana), by(bia)] }])
  expect(await compared(first, swapped)).toEqual([{ field: "credits", from: [by(ana), by(bia)], to: [by(bia), by(ana)] }])
  expect(await compared(swapped, role)).toHaveLength(1)
  const other = unwrap(await one.saveDraft(c.editor, draft(c, [by(ana)], base))).revisionId
  expect((await compared(role, other)).map(({ field }) => field)).toEqual(["title", "slug", "excerpt", "credits"])
  const field: RevisionComparison["fields"][number]["field"] = "credits"
  expect(field).toBe("credits")
})

it("M02: an invalid credit is refused by every command that writes a revision or a proposal, without effect", async () => {
  const c = await community(w)
  const other = await community(w)
  const [ana, archived, erased, foreign] = [await contributor(c), await contributor(c), await contributor(c), await contributor(other)]
  unwrap(await one.archiveContributor(c.editor, { contributorId: archived }))
  unwrap(await one.eraseContributor(c.editor, { contributorId: erased, confirm: true }))
  const invalid: [string, Content["credits"], string][] = [
    ["archived", [by(ana), by(archived)], "credits.1.contributorId"], ["erased", [by(erased)], "credits.0.contributorId"], ["foreign", [by(foreign)], "credits.0.contributorId"], ["unknown", [by(randomUUID())], "credits.0.contributorId"],
    ["role", [by(ana, "ghostwriter")], "credits.0.role"], ["repeated", [by(ana), by(ana)], "credits"], ["too many", Array.from({ length: 17 }, () => by(randomUUID())), "credits"],
  ]
  const { operationId } = await translation(c, [])
  const before = [await count(w, "scriptum_revisions", c.org.id), await count(w, "scriptum_proposals", c.org.id), (await eventsOf(w, c.org.id)).length]
  const head = unwrap(await one.getVariant(c.editor, { postId: c.postId, language: "en" })).revisionId
  for (const [name, credits, path] of invalid) {
    expect(paths(await one.createPost(c.editor, { language: "en", ...content("P", "p"), credits: credits! })), name).toEqual([path])
    expect(paths(await one.saveDraft(c.editor, draft(c, credits, head))), name).toEqual([path])
    expect(paths(await complete(c, operationId, credits)), name).toEqual([`result.${path}`])
  }
  expect([await count(w, "scriptum_revisions", c.org.id), await count(w, "scriptum_proposals", c.org.id), (await eventsOf(w, c.org.id)).length]).toEqual(before)

  // What was valid when it was written is checked again when it is copied or accepted.
  const late = await contributor(c)
  const { revisionId } = unwrap(await one.saveDraft(c.editor, draft(c, [by(late)], head)))
  const translated = await translation(c, [])
  const { proposalId } = unwrap(await complete(c, translated.operationId, [by(late)]))
  unwrap(await one.archiveContributor(c.editor, { contributorId: late }))
  const latest = unwrap(await one.getVariant(c.editor, { postId: c.postId, language: "en" })).revisionId
  expect(paths(await one.restoreRevision(c.editor, { postId: c.postId, language: "en", revisionId, expectedRevisionId: latest }))).toEqual(["credits.0.contributorId"])
  expect(paths(await one.acceptProposal(c.editor, { proposalId }))).toEqual(["credits.0.contributorId"])
  expect(unwrap(await one.getProposal(c.editor, { proposalId }))).toMatchObject({ state: "pending", result: { credits: [by(late)] } })
})

it("M02: acknowledging a source keeps the credits of the translation and checks them again", async () => {
  const c = await community(w)
  const ana = await contributor(c)
  const { operationId } = await translation(c, [by(ana)])
  const { proposalId } = unwrap(await complete(c, operationId, await job(c, operationId)))
  const { revisionId } = unwrap(await one.acceptProposal(c.editor, { proposalId }))
  expect(await stored(revisionId)).toEqual([{ contributor_id: ana, role: "author" }])
  const source = unwrap(await one.saveDraft(c.editor, draft(c, [], unwrap(await one.getVariant(c.editor, { postId: c.postId, language: "en" })).revisionId))).revisionId
  const acknowledge = (expectedRevisionId: string, sourceRevisionId: string) => one.acknowledgeSource(c.editor, { postId: c.postId, language: "pt-BR", expectedRevisionId, sourceRevisionId })
  const { revisionId: acknowledged } = unwrap(await acknowledge(revisionId, source))
  expect(await stored(acknowledged)).toEqual([{ contributor_id: ana, role: "author" }])
  unwrap(await one.archiveContributor(c.editor, { contributorId: ana }))
  const again = unwrap(await one.saveDraft(c.editor, draft(c, [], source))).revisionId
  expect(paths(await acknowledge(acknowledged, again))).toEqual(["credits.0.contributorId"])
})

it("M02: a translator copies the credits of the job; one that expires meanwhile is named, and reading the job again is enough", async () => {
  const c = await community(w)
  const [ana, bia] = [await contributor(c), await contributor(c)]
  const { operationId } = await translation(c, [by(ana), by(bia, "translator")])
  const copied = await job(c, operationId)
  expect(copied).toEqual([by(ana), by(bia, "translator")])
  unwrap(await one.archiveContributor(c.editor, { contributorId: ana }))
  expect(paths(await complete(c, operationId, copied))).toEqual(["result.credits.0.contributorId"])
  w.settings.set(c.org.id, { creditRoles: ["author"] })
  expect(paths(await complete(c, operationId, [by(bia, "translator")]))).toEqual(["result.credits.0.role"])
  expect(await job(c, operationId)).toEqual([])
  w.settings.delete(c.org.id)
  const fresh = await job(c, operationId)
  expect(fresh).toEqual([by(bia, "translator")])
  const done = unwrap(await complete(c, operationId, fresh))
  // A redelivery is the same proposal, whatever happened to its credits or to the switches of the instance.
  unwrap(await one.archiveContributor(c.editor, { contributorId: bia }))
  for (const service of [one, instance(), instance({ community: { enabled: false } })]) {
    expect(unwrap(await complete(c, operationId, fresh, service))).toMatchObject({ proposalId: done.proposalId, created: false })
  }
})

it("M02: a filter by contributor pages with its own cursor; the listing of 0.4 keeps the old one", async () => {
  const c = await community(w)
  const [ana, bia] = [await contributor(c), await contributor(c)]
  const mine: string[] = []
  for (let n = 0; n < 3; n++) mine.unshift((await c.publish({ credits: [by(ana), by(bia)] })).postId)
  await c.publish({ credits: [by(bia)] })
  const list = (fields: object = {}) => one.listPublished(c.editor, { language: "en", limit: 2, ...fields })
  const pages = await follow(cursor => list({ contributor: ana, cursor }))
  expect(pages.map(page => page.map(item => item.postId))).toEqual([mine.slice(0, 2), mine.slice(2)])
  expect(Object.keys(pages[0]![0]!)).not.toContain("credits")
  const [plain, filtered] = [unwrap(await list()).cursor!, unwrap(await list({ contributor: ana })).cursor!]
  expect([opened(plain).v, opened(filtered).v]).toEqual([1, 2])
  expect(Object.keys(opened(plain)).sort()).toEqual(["f", "k", "l", "o", "p", "t", "v"])
  for (const fields of [{ contributor: ana, cursor: plain }, { cursor: filtered }, { contributor: bia, cursor: filtered }, { contributor: ana, cursor: forged({ ...opened(filtered), v: 1 }) }]) expect(code(await list(fields))).toBe("invalid_input")
  unwrap(await one.eraseContributor(c.editor, { contributorId: ana, confirm: true }))
  for (const contributorId of [ana, randomUUID()]) expect(unwrap(await list({ contributor: contributorId }))).toEqual({ items: [], cursor: null })
  for (const service of [instance({ legacy: true }), instance({ community: { enabled: false } })]) {
    expect(refusal(await service.listPublished(c.editor, { language: "en", contributor: bia }))).toMatchObject({ code: "unavailable", retryable: false })
    expect(unwrap(await service.listPublished(c.editor, { language: "en" })).items).toHaveLength(5)
  }
})

const switches = { on: { credits: { enabled: true } }, "credits off": {}, "community off": { enabled: false, credits: { enabled: true } }, "both off": { enabled: false } }
it.each([...Object.keys(switches), "legacy store"])("M02: with %s there is one answer for new credits, none is needed for an empty list, and reads keep what is stored", async name => {
  const c = await community(w)
  const ana = await contributor(c)
  const { operationId, revisionId } = await translation(c, [by(ana)])
  const { proposalId } = unwrap(await complete(c, operationId, [by(ana)]))
  await publishRevision(one, c.editor, { postId: c.postId, language: "en", revisionId }, c.revisions.en)
  const next = unwrap(await one.requestTranslation(c.editor, { postId: c.postId, sourceLanguage: "en", sourceRevisionId: revisionId, targetLanguage: "es", targetBaseRevisionId: null, agent }))
  const service = name === "legacy store" ? instance({ legacy: true }) : instance({ community: switches[name as keyof typeof switches], settings: () => null })
  const expected = { on: null, "credits off": { code: "invalid_input", retryable: false } }[name] ?? (name === "on" ? null : { code: "unavailable", retryable: false })
  const writes = {
    createPost: (credits: Content["credits"]) => service.createPost(c.editor, { language: "en", ...content("P", "p"), ...(credits ? { credits } : {}) }),
    completeTranslation: (credits: Content["credits"]) => complete(c, next.operationId, credits, service),
  }
  const before = await count(w, "scriptum_revisions", c.org.id)
  for (const [command, write] of Object.entries(writes)) {
    const result = await write([by(ana)])
    if (!expected) { expect(result.ok, command).toBe(true); continue }
    expect(refusal(result), command).toMatchObject(expected)
    if (expected.code === "invalid_input") expect(paths(result)).toEqual([command === "createPost" ? "credits" : "result.credits"])
    expect((await write([])).ok, command).toBe(true)
  }
  expect(await count(w, "scriptum_revisions", c.org.id)).toBe(before + 1)
  const accepted = await service.acceptProposal(c.editor, { proposalId })
  if (expected) expect(refusal(accepted)).toMatchObject(expected)
  else unwrap(accepted)

  expect(unwrap(await service.getTranslationJob(c.org.executor, { operationId })).source.credits).toEqual(expected ? [] : [by(ana)])
  const published = unwrap(await service.getPublished(c.editor, { postId: c.postId, language: "en" }))
  if (name === "on" || name === "credits off") expect(published.credits).toMatchObject([{ contributorId: ana, name: "Ana" }])
  else expect(published).not.toHaveProperty("credits")
  if (name !== "legacy store") {
    expect(unwrap(await service.compareRevisions(c.editor, { postId: c.postId, language: "en", fromRevisionId: c.revisions.en, toRevisionId: revisionId })).fields.at(-1)).toMatchObject({ field: "credits" })
  }
  expect(unwrap(await service.getProposal(c.editor, { proposalId })).result.credits).toEqual([by(ana)])
})

it("M02/A10: commands without credits never ask for the settings of the organization; with credits a broken port is told apart from a wrong answer", async () => {
  const c = await community(w)
  const ana = await contributor(c)
  const { operationId, revisionId } = await translation(c, [])
  const credited = await c.publish({ credits: [by(ana)] })
  for (const settings of [() => { throw new Error("down") }, () => ({ creditRoles: [] })]) {
    let asked = 0
    const service = instance({ community: { credits: { enabled: true } }, settings: () => { asked += 1; return settings() } })
    unwrap(await service.createPost(c.editor, { language: "en", ...content("P", `p-${randomUUID()}`), credits: [] }))
    unwrap(await service.getTranslationJob(c.org.executor, { operationId }))
    unwrap(await service.getPublished(c.editor, { postId: credited.postId, language: "en" }))
    unwrap(await service.listPublished(c.editor, { language: "en", contributor: ana }))
    unwrap(await service.compareRevisions(c.editor, { postId: c.postId, language: "en", fromRevisionId: c.revisions.en, toRevisionId: revisionId }))
    expect(asked).toBe(0)
    const write = () => service.createPost(c.editor, { language: "en", ...content("P", "p"), credits: [by(ana)] })
    if (settings.toString().includes("throw")) expect(refusal(await write())).toMatchObject({ code: "unavailable", retryable: true })
    else await expect(write()).rejects.toMatchObject({ name: "CommunitySettingsError", code: "community_settings_invalid" })
    expect(asked).toBe(1)
  }
})

const manage: PolicyAction[] = ["contributor.manage", "contributor.read"]
async function agents(options: Parameters<typeof fixture>[1] = {}) {
  const a = await createAgentsWorld({ extra: { community: { credits: { enabled: true } } } })
  const f = await fixture(a, options)
  a.world.policy.grant(f.org.id, `actor:${f.editor.actor.id}`, manage, ["*"])
  const service = a.services[0] as typeof a.services[0] & CommunityRunner
  const create = async (slug: string) => unwrap(await service.createContributor(f.editor, { name: slug, slug })).contributorId
  return { a, f, service, create }
}
const close = async (a: AgentsWorld) => { expect(a.world.lockViolations).toEqual([]); await a.close() }
const callTool = (a: AgentsWorld, f: Fixture, run: { runId: string; leaseToken: string }, toolCallId: string, tool: string, args: unknown) =>
  a.services[0]!.callRunTool(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId, tool, args })

it("M02: a proposal of a run finds its repeated call before it checks credits, checks them once, and the acceptance checks them again", async () => {
  for (const task of ["revision", "translation"] as const) {
    const { a, f, service, create } = await agents({ task })
    try {
      const ana = await create("ana")
      const [tool, field] = task === "revision" ? ["propose_revision", "content"] : ["propose_translation", "result"]
      const args = (credits?: Content["credits"]) => ({ [field!]: { ...content("T", "t"), ...(credits ? { credits } : {}) } })
      const run = await f.open()
      expect(reasonOf(await callTool(a, f, run, "bad", tool!, args([by(randomUUID())])))).toBe("invalid_input")
      expect(reasonOf(await callTool(a, f, run, "role", tool!, args([by(ana, "ghost")])))).toBe("invalid_input")
      const first = unwrap(await callTool(a, f, run, "good", tool!, args([by(ana)])))
      expect(first).toMatchObject({ kind: "executed", result: { created: true } })
      const { proposalId } = first as unknown as { proposalId: string }
      unwrap(await service.archiveContributor(f.editor, { contributorId: ana }))
      expect(unwrap(await callTool(a, f, run, "good", tool!, args([by(ana)])))).toMatchObject({ proposalId, result: { created: false } })
      expect(await inStore(a, tx => tx.listRunProposalRefs(f.org.id, run.runId))).toHaveLength(1)
      const view = unwrap(await service.getProposal(f.editor, { proposalId }))
      expect(view.result.credits).toEqual([by(ana)])
      expect(Object.keys(view)).not.toEqual(expect.arrayContaining(["toolCallId"]))
      expect(paths(await service.acceptProposal(f.editor, { proposalId }))).toEqual(["credits.0.contributorId"])

      // Without credits nobody is credited: neither the agent, nor its owner, nor who accepts.
      const plain = unwrap(await callTool(a, f, run, "plain", tool!, args())) as unknown as { proposalId: string }
      const { revisionId } = unwrap(await service.acceptProposal(f.editor, { proposalId: plain.proposalId }))
      expect(await a.world.db.fresh("SELECT 1 FROM scriptum_revision_credits WHERE revision_id = $1", [revisionId])).toEqual([])
      expect(JSON.stringify([await events(a, f.org.id), a.world.telemetry])).not.toContain(ana + '","role')
    } finally { await close(a) }
  }
})

it("Round 16, item 8: a run on a revision that credits an archived contributor reads only credits it may repeat, and its proposal is valid", async () => {
  const { a, f, service, create } = await agents()
  try {
    const [active, gone] = [await create("active"), await create("gone")]
    const { revisionId } = unwrap(await service.saveDraft(f.editor, { postId: f.postId, language: "pt-BR", expectedRevisionId: f.p1, ...content("Creditada", "creditada"), credits: [by(gone), by(active, "editor")] }))
    unwrap(await service.archiveContributor(f.editor, { contributorId: gone }))
    const runId = await f.start({ task: { baseRevisionId: revisionId } })
    let read: Content | undefined
    const model = scripted(ask(["read", "read_task_variant", { language: "pt-BR" }]), options => {
      const output = received(options)[0]![1] as unknown as { value: { current: { content: Content } } }
      read = output.value.current.content
      return ask(["propose", "propose_revision", { content: { ...read, title: "Melhor" } }])
    }, say())
    expect(await execute(a, f, runId, { model })).toMatchObject({ outcome: "succeeded" })
    expect(read!.credits).toEqual([by(active, "editor")])
    const [proposal] = await inStore(a, tx => tx.listAgentProposalsByRun(f.org.id, runId))
    const accepted = unwrap(await service.acceptProposal(f.editor, { proposalId: proposal!.id }))
    expect(await a.world.db.fresh("SELECT contributor_id, role FROM scriptum_revision_credits WHERE revision_id = $1", [accepted.revisionId])).toEqual([{ contributor_id: active, role: "editor" }])
  } finally { await close(a) }
})

it("M02: credits may be given by whoever edits a revision, and only a manager handles contributors", async () => {
  const c = await community(w)
  const ana = await contributor(c)
  const writer = c.person(["revision.edit"])
  unwrap(await one.saveDraft(writer, draft(c, [by(ana)])))
  const agentContext: Context = { organizationId: c.org.id, actor: { id: "robot", kind: "agent" } }
  w.world.policy.grant(c.org.id, "actor:robot", manage, ["*", "en"])
  expect(code(await one.createContributor(agentContext, { name: "R", slug: "r" }))).toBe("access_denied")
  expect(code(await one.createContributor(writer, { name: "R", slug: "r" }))).toBe("access_denied")
})

it("M02: the model is offered credits only while the instance takes them", () => {
  const offered = (service: Scriptum) => {
    const ports = agentPorts(service)!
    const fields = (tool: "propose_revision" | "propose_translation", field: string) =>
      Object.keys((ports.toolSchema(tool) as { properties: Record<string, { properties: object }> }).properties[field]!.properties)
    return [fields("propose_revision", "content"), fields("propose_translation", "result")]
  }
  const usual = ["title", "slug", "excerpt", "metadata", "document", "seo", "terms"]
  for (const fields of offered(instance({ community: { credits: { enabled: true } } }))) expect(fields).toEqual([...usual, "credits"])
  for (const off of [instance(), instance({ community: { enabled: false, credits: { enabled: true } } }), instance({ legacy: true })]) for (const fields of offered(off)) expect(fields).toEqual(usual)
})

it("M02: an empty list of credits is still accepted from a model while they are off", async () => {
  const a = await createAgentsWorld()
  try {
    const f = await fixture(a)
    const run = await f.open()
    expect(unwrap(await callTool(a, f, run, "empty", "propose_revision", { content: { ...content("T", "t"), credits: [] } }))).toMatchObject({ kind: "executed" })
    expect(reasonOf(await callTool(a, f, run, "some", "propose_revision", { content: { ...content("T", "t"), credits: [by(randomUUID())] } }))).toBe("invalid_input")
  } finally { await close(a) }
})

it("M11: the 17 names of the community tools are refused in new agent versions, a version frozen before them goes on, and another ID is the way out", async () => {
  const a = await createAgentsWorld()
  try {
    const f = await fixture(a)
    const service = a.services[0]!
    const names = createAuthoringTools(service as typeof service & CommunityRunner, { languages: ["en"], community: true }).slice(29).map(tool => tool.name)
    expect(names).toHaveLength(17)
    const register = (toolId: string) => a.tools.set(toolId, { ...a.tools.get("mcp:crm/send")!, toolId, server: "github" })
    let number = 1
    const version = async (toolId: string) => {
      const result = await service.createAgentVersion(f.editor, {
        agentId: f.agentId, expectedLatestNumber: number, instructions: "", skillVersionIds: [], model: { capability: "quality" }, tools: [toolId], autonomy: "propose", outputs: ["revision"],
      })
      if (result.ok) number += 1
      return result
    }
    for (const name of names) {
      register(`mcp:github/${name}`)
      expect(await version(`mcp:github/${name}`), name).toMatchObject({ ok: false, error: { code: "invalid_input", issues: [{ path: "tools" }] } })
    }
    register("mcp:github/issue_comments")
    const { agentVersionId } = unwrap(await version("mcp:github/issue_comments"))

    // As 0.6.0 left it: the same version, with a name that was free then.
    const toolId = "mcp:github/list_comments"
    const [row] = await a.world.db.fresh<{ tools: Record<string, unknown>[] }>("SELECT tools FROM scriptum_agent_versions WHERE id = $1", [agentVersionId])
    const described = a.tools.get(toolId)!
    const frozen = { ...row!.tools[0]!, toolId, hash: descriptorHash(described, toolId, row!.tools[0]!.inputSchema as never) }
    const client = await a.world.db.pool().connect()
    try {
      await client.query("SET session_replication_role = replica")
      await client.query("UPDATE scriptum_agent_versions SET tools = $2 WHERE id = $1", [agentVersionId, JSON.stringify([frozen])])
      await client.query("RESET session_replication_role")
    } finally { client.release() }
    unwrap(await service.activateAgentVersion(f.editor, { agentId: f.agentId, agentVersionId, expectedCurrentVersionId: f.agentVersionId }))
    const run = await f.open()
    expect(unwrap(await callTool(a, f, run, "call", toolId, { note: "x" }))).toMatchObject({ kind: "approval_required" })
  } finally { await close(a) }
})
