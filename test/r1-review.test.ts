import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { AgentsStoreTransaction, Context, Result, Store } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import {
  createAgentsWorld, delegation, events, execution, expectEnded, fixture, footprint, holdBefore, inStore, refusal, runRow, settled,
  terminalEvents, untilBlocked, type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { pausingStore } from "./support/pausing-store.ts"
import { agent, content, unwrap } from "./support/world.ts"

let w: AgentsWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createAgentsWorld(); [one, two] = w.services as [Service, Service] })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

const usage = { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 }
const lone = "a\ud800b"

/** Runs a revision task over the current draft of a language and accepts its proposal. */
async function reviseByRun(f: Fixture, targetLanguage: string, baseRevisionId: string | null, slug: string) {
  const runId = await f.start({ task: { kind: "revision", postId: f.postId, targetLanguage, baseRevisionId } })
  const { leaseToken } = await f.claim(runId)
  const lease = { runId, leaseToken }
  unwrap(await one.reserveStep(f.worker, { ...lease, stepIndex: 0, estimatedInputTokens: 1 }))
  const proposed = unwrap(await one.callRunTool(f.worker, { ...lease, stepIndex: 0, toolCallId: "p", tool: "propose_revision", args: { content: content("Revised", slug) } }))
  if (proposed.kind !== "executed") throw new Error(proposed.kind)
  return unwrap(await one.acceptProposal(f.editor, { proposalId: proposed.proposalId! })).revisionId
}

it("I1: accepting a revision proposal keeps the translation origin of its base", async () => {
  const f = await fixture(w)
  const { operationId } = unwrap(await one.requestTranslation(f.editor, { postId: f.postId, sourceLanguage: "en", sourceRevisionId: f.e1, targetLanguage: "pt-BR", targetBaseRevisionId: f.p1, agent }))
  const { proposalId } = unwrap(await one.completeTranslation(f.worker, { operationId, result: content("Traduzida", "traduzida"), usage }))
  const translated = unwrap(await one.acceptProposal(f.editor, { proposalId })).revisionId
  const revised = await reviseByRun(f, "pt-BR", translated, "revisada")
  const origin = async () => [
    unwrap(await one.getVariant(f.editor, { postId: f.postId, language: "pt-BR" })).translation,
    unwrap(await one.listVariants(f.editor, { postId: f.postId })).find(variant => variant.language === "pt-BR")!.translation,
  ]
  const current = { sourceLanguage: "en", sourceRevisionId: f.e1, currentSourceRevisionId: f.e1, outdated: false }
  expect(await origin()).toEqual([current, current])
  const { revisionId: e2 } = unwrap(await one.saveDraft(f.editor, { postId: f.postId, language: "en", expectedRevisionId: f.e1, ...content("Queues 2", "queues") }))
  const outdated = { ...current, currentSourceRevisionId: e2, outdated: true }
  expect(await origin()).toEqual([outdated, outdated])
  unwrap(await one.acknowledgeSource(f.editor, { postId: f.postId, language: "pt-BR", expectedRevisionId: revised, sourceRevisionId: e2 }))
  expect((await origin())[0]).toEqual({ ...current, sourceRevisionId: e2, currentSourceRevisionId: e2 })

  // Without an origin there is nothing to inherit, with a base or for the first revision of a language.
  await reviseByRun(f, "en", e2, "english")
  await reviseByRun(f, "es", null, "espanol")
  for (const language of ["en", "es"]) expect(unwrap(await one.getVariant(f.editor, { postId: f.postId, language })).translation).toBeNull()
})

const commands: Record<string, (ctx: Context, run: { runId: string; leaseToken: string }) => Promise<Result<unknown>>> = {
  claimRun: (ctx, { runId }) => two.claimRun(ctx, { runId }),
  renewLease: (ctx, lease) => two.renewLease(ctx, lease),
  reserveStep: (ctx, lease) => two.reserveStep(ctx, { ...lease, stepIndex: 1, estimatedInputTokens: 1 }),
  settleStep: (ctx, lease) => two.settleStep(ctx, { ...lease, stepIndex: 0, ...settled }),
  callRunTool: (ctx, lease) => two.callRunTool(ctx, { ...lease, stepIndex: 0, toolCallId: "x", tool: "host:lookup", args: { term: "a" } }),
  recordToolResult: (ctx, lease) => two.recordToolResult(ctx, { ...lease, toolCallId: "effect", status: "ok", bytes: 1 }),
  finishRun: (ctx, lease) => two.finishRun(ctx, { ...lease, outcome: "succeeded" }),
  registerMemoryWrite: (ctx, lease) => two.registerMemoryWrite(ctx, { ...lease, attempt: 1 }),
}
/** An executor the organization knows, presenting a delegation that covers somebody else. */
function uncovered(f: Fixture): Context {
  const id = `worker-2-${randomUUID()}`
  w.world.policy.covers.set(f.worker.delegationId!, new Set([f.worker.actor.id]))
  w.world.policy.grant(f.org.id, `executor:${id}`, execution, ["en", "pt-BR", "es"])
  return { ...f.worker, actor: { id, kind: "agent" } }
}
const openWithEffect = async (f: Fixture) => {
  const run = await f.open()
  unwrap(await one.callRunTool(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId: "effect", tool: "host:lookup", args: { term: "a" } }))
  return run
}

it.each(Object.keys(commands))("I2: %s from an executor outside the delegation is refused and the run goes on", async name => {
  const f = await fixture(w)
  const stranger = uncovered(f)
  const run = await openWithEffect(f)
  const refuseAll = async () => {
    const before = await footprint(w, f.org.id)
    for (const leaseToken of ["wrong", run.leaseToken]) {
      const refused = await commands[name]!(stranger, { runId: run.runId, leaseToken })
      expect(refused).toEqual({ ok: false, error: { code: "access_denied", message: "Access denied", retryable: false } })
    }
    expect(await footprint(w, f.org.id)).toEqual(before)
  }
  await refuseAll()
  // Also while nobody holds the lease, and although the delegation itself is really revoked.
  unwrap(await one.renewLease(f.worker, { runId: run.runId, leaseToken: run.leaseToken }))
  w.clock.advance(61_000)
  await refuseAll()
  const { leaseToken } = await f.claim(run.runId)
  unwrap(await one.renewLease(f.worker, { runId: run.runId, leaseToken }))
  await w.world.policy.revoke(f.org.id, delegation(f.org), execution, ["en", "pt-BR", "es"])
  await refuseAll()
  // The executor that the authority had accepted is the one that shows the revocation.
  expect(refusal(await one.renewLease(f.worker, { runId: run.runId, leaseToken }))).toBe("access_denied:revoked")
  await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
})

it("I2: another covered executor may take over, and the previous one no longer speaks for the delegation", async () => {
  const f = await fixture(w)
  const second = uncovered(f)
  const covers = w.world.policy.covers.get(f.worker.delegationId!)!
  covers.add(second.actor.id)
  const run = await openWithEffect(f)
  w.clock.advance(61_000)
  const next = await f.claim(run.runId, { worker: second })
  // The host moves the delegation from the first worker to the second one.
  covers.delete(f.worker.actor.id)
  await one.advancePolicyVersion(f.org.id)
  const before = await footprint(w, f.org.id)
  for (const [name, command] of Object.entries(commands)) {
    const refused = await command(f.worker, { runId: run.runId, leaseToken: run.leaseToken })
    expect(refusal(refused), name).toBe("access_denied")
  }
  expect(await footprint(w, f.org.id)).toEqual(before)
  unwrap(await one.renewLease(second, { runId: run.runId, leaseToken: next.leaseToken }))
  // The delegator is checked for whoever is covered, holder or not.
  await w.world.policy.revoke(f.org.id, `actor:${f.editor.actor.id}`, ["run.execute"], ["pt-BR"])
  expect(refusal(await one.claimRun(second, { runId: run.runId }))).toBe("access_denied:revoked")
  await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
})

it("I2: a claim that changes the holder between the decision and the locks makes the denial be decided again", async () => {
  const f = await fixture(w)
  const second = uncovered(f)
  const covers = w.world.policy.covers.get(f.worker.delegationId!)!
  covers.add(second.actor.id)
  const run = await openWithEffect(f)
  w.clock.advance(61_000)
  covers.delete(f.worker.actor.id)
  const paused = holdBefore(w, "lockPolicyVersion", 0)
  const renewing = one.renewLease(f.worker, { runId: run.runId, leaseToken: run.leaseToken })
  await paused.arrived
  unwrap(await two.claimRun(second, { runId: run.runId }))
  paused.release()
  expect(refusal(await renewing)).toBe("access_denied")
  expect(await runRow(w, f.org.id, run.runId)).toMatchObject({ state: "running", currentAttempt: 2 })
})

it.each(["createSkill", "createAgent"] as const)("item 3: concurrent %s with one key gives one row, one event and one conflict", async name => {
  const f = await fixture(w)
  const input = { key: "same", name: "Same" }
  const paused = holdBefore(w, "insertEvent", 0)
  const first = one[name](f.editor, input)
  await paused.arrived
  const second = two[name](f.editor, input)
  await untilBlocked(w)
  paused.release()
  unwrap(await first as never)
  expect(refusal(await second)).toBe("conflict")
  const table = name === "createSkill" ? "scriptum_skills" : "scriptum_agents"
  expect(await w.world.db.fresh(`SELECT count(*)::int AS n FROM ${table} WHERE organization_id = $1 AND key = 'same'`, [f.org.id])).toEqual([{ n: 1 }])
  expect(await events(w, f.org.id, name === "createSkill" ? "skill.created" : "agent.created")).toHaveLength(name === "createSkill" ? 1 : 2)
})

it("item 4: a lone surrogate is refused before PostgreSQL sees it, recorded and counted; a valid pair is kept", async () => {
  const f = await fixture(w, { limits: { maxToolCalls: 7 } })
  const run = await f.open()
  const call = (toolCallId: string, tool: string, args: unknown) => one.callRunTool(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId, tool, args })
  const bad: [string, unknown][] = [
    ["mcp:crm/send", { note: lone }], ["host:lookup", { term: lone }], ["propose_revision", { content: content(lone, "s") }],
    ["propose_revision", { content: { ...content("S", "s"), metadata: { [lone]: 1 } } }],
  ]
  for (const [index, [tool, args]] of bad.entries()) expect(refusal(await call(`bad-${index}`, tool, args)), tool).toBe("invalid_input")
  expect((await inStore(w, tx => tx.listRunToolCalls(f.org.id, run.runId))).map(row => row.situation)).toEqual(Array(4).fill("invalid_input"))
  // The identifiers chosen by the model are text columns: a silent replacement would merge two calls.
  expect(refusal(await call(lone, "host:lookup", { term: "a" }))).toBe("invalid_input")
  const pair = "queue 🚀"
  expect(unwrap(await call("pair", "mcp:crm/send", { note: pair }))).toMatchObject({ kind: "approval_required" })
  expect(unwrap(await one.getRun(f.editor, { runId: run.runId })).approvals).toMatchObject([{ arguments: { note: pair } }])
  expect(unwrap(await call("proposal", "propose_revision", { content: content(pair, "rocket") }))).toMatchObject({ kind: "executed" })
  unwrap(await call("last", "host:lookup", { term: pair }))
  expect(refusal(await call("over", "host:lookup", { term: "a" }))).toBe("conflict:tool_call_limit")

  const g = await fixture(w, { task: "translation" })
  const translating = await g.open()
  expect(refusal(await one.callRunTool(g.worker, { runId: translating.runId, leaseToken: translating.leaseToken, stepIndex: 0, toolCallId: "t", tool: "propose_translation", args: { result: content(lone, "t") } }))).toBe("invalid_input")
  const start = (input: object) => one.startRun(g.editor, { agentId: g.agentId, intentId: randomUUID(), task: { kind: "revision", postId: g.postId, targetLanguage: "pt-BR", baseRevisionId: g.p1, input: input as never } })
  for (const input of [{ brief: lone }, { [lone]: true }]) expect(refusal(await start(input))).toBe("invalid_input")
  unwrap(await start({ brief: pair }))
})

it("item 5: catalog cursors stay valid for the longest multibyte keys, one item per page", async () => {
  const f = await fixture(w)
  const keys = ["界".repeat(199) + "一", "界".repeat(199) + "二", "🚀".repeat(100), "é".repeat(200), "\\\"".repeat(100)]
  for (const key of keys) {
    unwrap(await one.createAgent(f.editor, { key, name: "N" }))
    unwrap(await one.createSkill(f.editor, { key, name: "N" }))
  }
  for (const [list, extra] of [[one.listAgents, 1], [one.listSkills, 0]] as const) {
    const seen: string[] = []
    let cursor: string | null = null
    for (let page = 0; page < 20; page++) {
      const result: { items: { key: string }[]; cursor: string | null } = unwrap(await list(f.editor, { limit: 1, cursor }) as never)
      seen.push(...result.items.map(item => item.key))
      cursor = result.cursor
      if (!cursor) break
    }
    expect(cursor).toBeNull()
    expect(seen).toHaveLength(keys.length + extra)
    expect(new Set(seen)).toEqual(new Set([...keys, ...seen.filter(key => key.startsWith("writer-"))]))
  }
})

it("item 6: the server of an MCP descriptor cannot differ from the one in its ID", async () => {
  const f = await fixture(w)
  const base = w.tools.get("mcp:crm/send")!
  const version = (toolId: string) => one.createAgentVersion(f.editor, {
    agentId: f.agentId, expectedLatestNumber: 1, instructions: "", model: { capability: "quality" }, tools: [toolId], autonomy: "propose", outputs: ["revision"],
  })
  for (const [toolId, server] of [["mcp:crm/export", "elsewhere"], ["mcp:crm/export", "cr"], ["mcp:crm", "crm"], ["mcp:crm/", "crm"], ["mcp:/export", ""], ["mcp:crm", undefined]] as const) {
    const { server: _omitted, ...rest } = base
    w.tools.set(toolId, { ...rest, toolId, ...(server === undefined ? {} : { server }) })
    expect(refusal(await version(toolId)), `${toolId} ${server}`).toBe("invalid_input")
  }
  w.tools.set("mcp:crm/export", { ...base, toolId: "mcp:crm/export" })
  unwrap(await version("mcp:crm/export"))
  // Without a separate field, the ID already names the server.
  const { server: _omitted, ...unnamed } = base
  w.tools.set("mcp:mail/send", { ...unnamed, toolId: "mcp:mail/send" })
  unwrap(await one.createAgentVersion(f.editor, { agentId: f.agentId, expectedLatestNumber: 2, instructions: "", model: { capability: "quality" }, tools: ["mcp:mail/send"], autonomy: "propose" }))
})

it("item 7: catalog reads serve any actor without a delegation, people or agents", async () => {
  const f = await fixture(w)
  const { skillId } = unwrap(await one.createSkill(f.editor, { key: "s", name: "S" }))
  const { skillVersionId } = unwrap(await one.createSkillVersion(f.editor, { skillId, expectedLatestNumber: 0, instructions: "" }))
  const reads = (ctx: Context) => Promise.all([
    one.getAgent(ctx, { agentId: f.agentId }), one.listAgents(ctx, {}), one.getAgentVersion(ctx, { agentVersionId: f.agentVersionId }),
    one.listSkills(ctx, {}), one.getSkillVersion(ctx, { skillVersionId }),
  ])
  const robot: Context = { organizationId: f.org.id, actor: { id: "catalog-bot", kind: "agent" } }
  expect((await reads(robot)).map(result => refusal(result))).toEqual(Array(5).fill("access_denied"))
  w.world.policy.grant(f.org.id, "actor:catalog-bot", ["agent.read"], ["*"])
  expect((await reads(robot)).map(result => result.ok)).toEqual(Array(5).fill(true))
  w.world.policy.grant(f.org.id, `actor:${f.worker.actor.id}`, ["agent.read"], ["*"])
  expect((await reads({ ...robot, delegationId: "d" })).map(result => refusal(result))).toEqual(Array(5).fill("access_denied"))
})

it("item 9: claimRun and listRuns never load the content of the proposals", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const proposed = unwrap(await one.callRunTool(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId: "p", tool: "propose_revision", args: { content: content("Heavy", "heavy", "HEAVY-CONTENT") } }))
  w.clock.advance(61_000)
  const loaded: [string, unknown][] = []
  const base = createPostgresStore({ pool: w.world.db.pool() })
  const spied = { ...base, transaction: <T>(work: (tx: AgentsStoreTransaction) => Promise<T>) => base.transaction(tx => work(Object.fromEntries(
    Object.entries(tx).map(([name, method]) => [name, async (...args: unknown[]) => {
      const value = await (method as (...args: unknown[]) => Promise<unknown>)(...args)
      loaded.push([name, value])
      return value
    }])) as unknown as AgentsStoreTransaction)) }
  const service = (await import("../src/index.ts")).createScriptum({
    store: spied as unknown as Store, policy: w.world.policy, blocks: (await import("./support/world.ts")).blocks, languages: ["en", "pt-BR", "es"], clock: w.clock,
    agents: { enabled: true, models: { describe: async ({ capability }) => w.models.get(capability) ?? null }, tools: { describe: async ({ toolId }) => w.tools.get(toolId) ?? null } },
  })
  const claimed = unwrap(await service.claimRun(f.worker, { runId: run.runId }))
  expect(claimed.progress.proposals).toEqual([{ proposalId: proposed.kind === "executed" ? proposed.proposalId : "", kind: "revision", state: "pending", toolCallId: "p" }])
  expect(unwrap(await service.listRuns(f.editor, {})).items[0]!.counters).toEqual({ attempts: 2, steps: 1, toolCalls: 1, approvals: 0, proposals: 1 })
  expect(loaded.length).toBeGreaterThan(10)
  expect(loaded.filter(([, value]) => JSON.stringify(value)?.includes("HEAVY-CONTENT")).map(([name]) => name)).toEqual([])
})

it("item 10: a provider error ends the run in settleStep; a transient one is settled under another reason and retried", async () => {
  const f = await fixture(w)
  const failed = await f.open()
  const lease = { runId: failed.runId, leaseToken: failed.leaseToken }
  expect(unwrap(await one.settleStep(f.worker, { ...lease, stepIndex: 0, usage: null, durationMs: 1, finishReason: "error" })).run).toEqual({ state: "failed", endReason: "worker_failed" })
  expect(refusal(await one.finishRun(f.worker, { ...lease, outcome: "failed", code: "model_error" }))).toBe("conflict:worker_failed")
  expect(await terminalEvents(w, f.org.id, failed.runId)).toHaveLength(1)
  const retried = await f.open()
  const again = { runId: retried.runId, leaseToken: retried.leaseToken }
  expect(unwrap(await one.settleStep(f.worker, { ...again, stepIndex: 0, usage: null, durationMs: 1, finishReason: "other" })).run.state).toBe("running")
  unwrap(await one.reserveStep(f.worker, { ...again, stepIndex: 1, estimatedInputTokens: 1 }))
})

it.each([["startRun", 0], ["archiveAgent", 1]])("item 12: archiving and starting a run serialize on the agent when %s locks first", async (_, holder) => {
  const f = await fixture(w)
  const start = () => one.startRun(f.editor, { agentId: f.agentId, intentId: "race", task: { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 } })
  const archive = () => two.archiveAgent(f.editor, { agentId: f.agentId, expectedCurrentVersionId: f.agentVersionId })
  const paused = holdBefore(w, holder === 0 ? "insertRun" : "archiveAgent", holder)
  const leading = holder === 0 ? start() : archive()
  await paused.arrived
  const waiting = holder === 0 ? archive() : start()
  await untilBlocked(w)
  paused.release()
  unwrap(await leading as never)
  if (holder === 0) unwrap(await waiting as never)
  else expect(refusal(await waiting as never)).toBe("conflict:agent_archived")
  expect(await w.world.db.fresh("SELECT count(*)::int AS n FROM scriptum_runs WHERE organization_id = $1", [f.org.id])).toEqual([{ n: holder === 0 ? 1 : 0 }])
  expect(await events(w, f.org.id, "agent.archived")).toHaveLength(1)
})

it.each([["activateAgentVersion", 0], ["archiveAgent", 1]])("item 12: archiving and activating serialize on the agent when %s locks first", async (_, holder) => {
  const f = await fixture(w)
  const { agentVersionId } = unwrap(await one.createAgentVersion(f.editor, { agentId: f.agentId, expectedLatestNumber: 1, instructions: "", model: { capability: "quality" }, autonomy: "propose", outputs: ["revision"] }))
  const activate = () => one.activateAgentVersion(f.editor, { agentId: f.agentId, agentVersionId, expectedCurrentVersionId: f.agentVersionId })
  const archive = () => two.archiveAgent(f.editor, { agentId: f.agentId, expectedCurrentVersionId: f.agentVersionId })
  const paused = holdBefore(w, holder === 0 ? "setAgentCurrentVersion" : "archiveAgent", holder)
  const leading = holder === 0 ? activate() : archive()
  await paused.arrived
  const waiting = holder === 0 ? archive() : activate()
  await untilBlocked(w)
  paused.release()
  unwrap(await leading as never)
  // Archiving names the version that was read, so it loses to an activation that got there first.
  expect(refusal(await waiting as never)).toBe(holder === 0 ? "conflict" : "conflict:agent_archived")
  expect(unwrap(await one.getAgent(f.editor, { agentId: f.agentId }))).toMatchObject(holder === 0
    ? { state: "active", currentVersionId: agentVersionId } : { state: "archived", currentVersionId: f.agentVersionId })
})

it("item 12: two starts of one intent that race on the insert return one run; another payload is a key conflict", async () => {
  const f = await fixture(w)
  const input = { agentId: f.agentId, intentId: "race", task: { kind: "revision" as const, postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 } }
  for (const [change, expected] of [[{}, "same"], [{ limits: { maxSteps: 2 } }, "key_conflict"]] as const) {
    const intentId = `race-${expected}`
    // The first insert is done and uncommitted: the second one waits on the unique intent, past its own lookup.
    const paused = holdBefore(w, "insertRunMemory", 0)
    const first = one.startRun(f.editor, { ...input, intentId })
    await paused.arrived
    const second = two.startRun(f.editor, { ...input, intentId, ...change })
    await untilBlocked(w)
    paused.release()
    const { runId } = unwrap(await first)
    if (expected === "same") expect(unwrap(await second)).toEqual({ runId, state: "queued", agentId: f.agentId, agentVersionId: f.agentVersionId })
    else expect(refusal(await second)).toBe("key_conflict")
    expect((await events(w, f.org.id, "run.queued")).filter(event => event.data.runId === runId)).toHaveLength(1)
  }
  expect(await w.world.db.fresh("SELECT count(*)::int AS n FROM scriptum_runs WHERE organization_id = $1", [f.org.id])).toEqual([{ n: 2 }])
})

it.each([["completeTranslation", 0], ["propose_translation", 1]])("item 12: both translation flows on one post share the lock order when %s goes first", async (_, holder) => {
  const f = await fixture(w, { task: "translation" })
  const { termId } = unwrap(await one.createTerm(f.editor, { kind: "tag", language: "en", name: "T", slug: "t" }))
  const terms = { categories: [], tags: [termId] }
  const run = await f.open()
  const { operationId } = unwrap(await one.requestTranslation(f.editor, { postId: f.postId, sourceLanguage: "en", sourceRevisionId: f.e1, targetLanguage: "pt-BR", targetBaseRevisionId: f.p1, agent }))
  const complete = () => one.completeTranslation(f.worker, { operationId, result: { ...content("A", "a"), terms }, usage })
  const propose = () => two.callRunTool(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId: "p", tool: "propose_translation", args: { result: { ...content("B", "b"), terms } } })
  const paused = holdBefore(w, holder === 0 ? "insertProposal" : "insertAgentProposal", holder)
  const leading = holder === 0 ? complete() : propose()
  await paused.arrived
  const waiting = holder === 0 ? propose() : complete()
  await untilBlocked(w)
  paused.release()
  unwrap(await leading as never)
  unwrap(await waiting as never)
  expect(await w.world.db.fresh("SELECT state, run_id IS NOT NULL AS run FROM scriptum_proposals WHERE organization_id = $1 ORDER BY run", [f.org.id]))
    .toEqual([{ state: "pending", run: false }, { state: "pending", run: true }])
})

it("item 12: the lock guard of the suites reports a deliberate inversion and a write after the event", async () => {
  const f = await fixture(w)
  const reported: string[] = []
  const watched = pausingStore(createPostgresStore({ pool: w.world.db.pool() }), () => {}, method => { reported.push(method) })
  await watched.transaction(async raw => {
    const tx = raw as AgentsStoreTransaction
    await tx.lockPolicyVersion(f.org.id)
    await tx.lockBudgetScope(f.org.id, null)
    await tx.lockAgent(f.org.id, f.agentId, "share")
    await tx.insertEvent(f.org.id, { type: "test", postId: null, data: {} })
    await tx.lockAgent(f.org.id, f.agentId, "update")
  })
  await watched.transaction(async tx => {
    await tx.lockPost(f.org.id, f.postId, "share")
    await tx.insertEvent(f.org.id, { type: "test", postId: null, data: {} })
  })
  expect(reported).toEqual(["agent after organization budget", "lockAgent", "post before policy"])
})
