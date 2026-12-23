import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { PolicyAction } from "../src/index.ts"
import { createAuthoringTools } from "../src/mcp/index.ts"
import {
  createAgentsWorld, delegation, events, execution, executor, fixture, footprint, inStore, refusal, revokeExecution, runRow, settled,
  type AgentsWorld, type Service,
} from "./support/agents.ts"
import { content, unwrap } from "./support/world.ts"

let w: AgentsWorld
let service: Service
beforeAll(async () => { w = await createAgentsWorld({ instances: 1 }); service = w.services[0]! })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

const calls = (org: string, runId: string) => inStore(w, tx => tx.listRunToolCalls(org, runId))

it("G01: a run only produces a pending proposal; accepting drafts and publishing stays a separate human decision", async () => {
  expect(service).toHaveProperty("startRun")
  const f = await fixture(w)
  const { runId, leaseToken } = await f.open()
  // Above the 16 KiB cap of external arguments, inside the editorial limits.
  const article = content("Filas revistas", "filas", "x".repeat(20_000))
  const proposed = unwrap(await service.callRunTool(f.worker, {
    runId, leaseToken, stepIndex: 0, toolCallId: "call-1", tool: "propose_revision", args: { content: article },
  }))
  if (proposed.kind !== "executed") throw new Error(`Expected executed, got ${proposed.kind}`)
  const proposalId = proposed.proposalId!
  expect(proposed).toEqual({ kind: "executed", toolCallId: "call-1", proposalId, result: { proposalId, state: "pending", created: true } })
  unwrap(await service.settleStep(f.worker, { runId, leaseToken, stepIndex: 0, ...settled }))
  expect(unwrap(await service.finishRun(f.worker, { runId, leaseToken, outcome: "succeeded" }))).toEqual({ runId, state: "succeeded", endReason: "completed" })

  const proposal = unwrap(await service.getProposal(f.editor, { proposalId }))
  expect(Object.keys(proposal).sort()).toEqual([
    "acceptedRevisionId", "agentId", "agentVersion", "agentVersionId", "decidedBy", "kind", "postId", "proposalId", "result", "runId",
    "state", "targetBaseRevisionId", "targetLanguage", "usage",
  ])
  expect(proposal).toMatchObject({
    kind: "revision", state: "pending", runId, agentId: f.agentId, agentVersionId: f.agentVersionId, agentVersion: "1", targetBaseRevisionId: f.p1, usage: null,
  })
  const read = async () => [
    unwrap(await service.getPublished(f.editor, { postId: f.postId, language: "pt-BR" })).revisionId,
    unwrap(await service.listPublished(f.editor, { language: "pt-BR" })).items.map(item => item.revisionId),
  ]
  expect(await read()).toEqual([f.p1, [f.p1]])
  expect((await events(w, f.org.id)).filter(event => event.type.startsWith("publication.") && event.data.revisionId !== f.p1)).toEqual([])

  const { revisionId } = unwrap(await service.acceptProposal(f.editor, { proposalId }))
  expect(unwrap(await service.getVariant(f.editor, { postId: f.postId, language: "pt-BR" }))).toMatchObject({ revisionId, state: "draft", publishedRevisionId: f.p1 })
  expect(refusal(await service.publish(f.editor, { postId: f.postId, language: "pt-BR", revisionId, expectedPublishedRevisionId: f.p1 }))).toBe("conflict")
  expect(await read()).toEqual([f.p1, [f.p1]])
})

it("G01: no agent context, delegated or not, reaches publication, review, decisions, taxonomy or media", async () => {
  const f = await fixture(w)
  // Even a policy that would allow the agent everything cannot bypass the human requirement.
  const everything: PolicyAction[] = [...execution, "revision.submit", "revision.approve", "publication.publish", "publication.unpublish",
    "publication.schedule", "proposal.decide", "revision.edit", "taxonomy.manage", "media.register", "agent.run", "run.approve", "run.cancel", "run.purge", "budget.manage", "agent.manage"]
  for (const principal of [`actor:${f.worker.actor.id}`, executor(f.org), delegation(f.org)]) w.world.policy.grant(f.org.id, principal, everything, ["en", "pt-BR", "*"])
  const { runId } = await f.open()
  const before = await footprint(w, f.org.id)
  const { delegationId: _omitted, ...undelegated } = f.worker
  const ref = { postId: f.postId, language: "pt-BR", revisionId: f.p1 }
  for (const ctx of [f.worker, undelegated]) {
    const results = await Promise.all([
      service.publish(ctx, { ...ref, expectedPublishedRevisionId: f.p1 }), service.approve(ctx, ref), service.submitForReview(ctx, ref),
      service.acceptProposal(ctx, { proposalId: randomUUID() }), service.rejectProposal(ctx, { proposalId: randomUUID() }),
      service.schedulePublication(ctx, { ...ref, expectedPublishedRevisionId: f.p1, publishAt: new Date(w.clock.current + 60_000).toISOString() }),
      service.unpublish(ctx, { postId: f.postId, language: "pt-BR", expectedPublishedRevisionId: f.p1 }),
      service.createTerm(ctx, { kind: "tag", language: "en", name: "T", slug: "t" }), service.registerMedia(ctx, { key: "img/x" }),
      service.startRun(ctx, { agentId: f.agentId, intentId: "agent", task: { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 } }),
      service.cancelRun(ctx, { runId }), service.decideApproval(ctx, { approvalId: randomUUID(), decision: "approved" }), service.purgeRun(ctx, { runId }),
      service.setBudget(ctx, { limitMicros: 1, expectedLimitMicros: null }), service.createAgent(ctx, { key: "x", name: "X" }),
    ])
    expect(results.map(refusal)).toEqual(Array(results.length).fill("access_denied"))
  }
  expect(await footprint(w, f.org.id)).toEqual(before)
})

it("G01: tools outside the version and invalid arguments are recorded once, counted and never executed", async () => {
  const f = await fixture(w, { tools: ["read_task_variant", "host:lookup"], limits: { maxToolCalls: 8 } })
  const { runId, leaseToken } = await f.open()
  const cases: [string, unknown, unknown?][] = [
    ["publish_revision", { postId: f.postId }], ["propose_revision", { content: content("X", "x") }], ["host:unknown", {}],
    ["host:lookup", {}], ["host:lookup", { term: 3 }], ["host:lookup", { term: "a", extra: true }], ["host:lookup", undefined, "Unexpected end of JSON"],
  ]
  for (const [index, [tool, args, inputError]] of cases.entries()) {
    w.world.telemetry.length = 0
    const call = { runId, leaseToken, stepIndex: 0, toolCallId: `bad-${index}`, tool, args, ...(inputError ? { inputError } : {}) }
    const result = await service.callRunTool(f.worker, call)
    expect(refusal(result), tool).toBe("invalid_input")
    expect(w.world.telemetry.map(event => [event.command, event.outcome])).toEqual([["callRunTool", "invalid_input"]])
    // The same call again: same answer, no new row, count or telemetry.
    const before = await footprint(w, f.org.id)
    expect(await service.callRunTool(f.worker, call)).toEqual(result)
    expect(await footprint(w, f.org.id)).toEqual(before)
    expect(w.world.telemetry).toHaveLength(1)
    expect(refusal(await service.callRunTool(f.worker, { ...call, args: { term: "fixed" }, inputError: undefined }))).toBe("conflict")
  }
  const rows = await calls(f.org.id, runId)
  expect(rows.map(row => [row.situation, row.status, row.bytes])).toEqual(cases.map(() => ["invalid_input", null, null]))
  expect(rows.at(-1)!.argsHash).toBe("invalid-json")
  expect(JSON.stringify(rows)).not.toContain("Unexpected end")
  // Seven of the eight calls are spent: one more is accepted, the next one ends the run.
  expect(unwrap(await service.callRunTool(f.worker, { runId, leaseToken, stepIndex: 0, toolCallId: "ok", tool: "host:lookup", args: { term: "queue" } }))).toMatchObject({ kind: "allowed" })
  expect(refusal(await service.callRunTool(f.worker, { runId, leaseToken, stepIndex: 0, toolCallId: "over", tool: "host:lookup", args: { term: "queue" } }))).toBe("conflict:tool_call_limit")
})

it("G01: real authoring descriptors, renamed or wrapped, are refused at version, claim and call with invalid_input", async () => {
  const f = await fixture(w)
  const authoring = createAuthoringTools(service, { languages: ["en", "pt-BR", "es"] })
  expect(authoring.every(tool => tool.authoring === true)).toBe(true)
  const version = (tools: string[]) => service.createAgentVersion(f.editor, {
    agentId: f.agentId, expectedLatestNumber: 1, instructions: "x", model: { capability: "quality" }, tools, autonomy: "propose", outputs: ["revision"],
  })
  for (const name of ["publish_revision", "approve_revision", "accept_proposal", "reject_proposal"]) {
    const { description, authoring: mark } = authoring.find(tool => tool.name === name)!
    for (const toolId of [`host:${name}`, `host:renamed-${name}`]) {
      w.tools.set(toolId, { toolId, source: "host", effect: "external", inputSchema: { type: "object" }, description, authoring: mark })
      expect(refusal(await version([toolId])), toolId).toBe("invalid_input")
    }
    // The name alone is enough when a host drops the mark.
    w.tools.set(`mcp:cms/${name}`, { toolId: `mcp:cms/${name}`, source: "mcp", server: "cms", effect: "external", inputSchema: { type: "object" }, authoring: false })
    expect(refusal(await version([`mcp:cms/${name}`]))).toBe("invalid_input")
  }

  const original = w.tools.get("host:lookup")!
  const run = await f.open()
  const waiting = await f.start()
  try {
    w.tools.set("host:lookup", { ...original, authoring: true })
    const before = await footprint(w, f.org.id)
    expect(refusal(await service.claimRun(f.worker, { runId: waiting }))).toBe("invalid_input")
    expect(await footprint(w, f.org.id)).toEqual(before)
    const call = { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId: "marked", tool: "host:lookup", args: { term: "a" } }
    expect(refusal(await service.callRunTool(f.worker, call))).toBe("invalid_input")
    expect(await calls(f.org.id, run.runId)).toMatchObject([{ toolCallId: "marked", situation: "invalid_input" }])
    expect(refusal(await service.callRunTool(f.worker, call))).toBe("invalid_input")
    expect(refusal(await service.callRunTool(f.worker, { ...call, args: { term: "b" } }))).toBe("conflict")
    expect((await runRow(w, f.org.id, run.runId)).state).toBe("running")
  } finally { w.tools.set("host:lookup", original) }
})

it("G01/G13: run.execute alone is not enough, and the policy is asked exactly for what each command uses", async () => {
  for (const task of ["revision", "translation"] as const) {
    const f = await fixture(w, { task })
    const reads = task === "revision" ? ["revision.read:pt-BR"] : ["source.read:en", "revision.read:pt-BR"]
    const action = task === "revision" ? "revision.propose:pt-BR" : "translation.complete:pt-BR"
    const asked = async (work: () => Promise<unknown>) => {
      w.world.policy.requests.length = 0
      await work()
      const byPrincipal = new Map<string, string[]>()
      for (const request of w.world.policy.requests) {
        expect(request).toMatchObject({ agentId: f.agentId, agentVersionId: f.agentVersionId, runId: expect.any(String), postId: f.postId })
        byPrincipal.set(request.principal.type, [...byPrincipal.get(request.principal.type) ?? [], `${request.action}:${request.language}`])
      }
      expect([...byPrincipal.keys()].sort()).toEqual(["actor", "delegation", "executor"])
      const sets = [...byPrincipal.values()]
      expect(sets.every(set => JSON.stringify(set) === JSON.stringify(sets[0]))).toBe(true)
      return sets[0]
    }
    const runId = await f.start()
    let leaseToken = ""
    expect(await asked(async () => { leaseToken = (await f.claim(runId)).leaseToken })).toEqual(["run.execute:pt-BR", action, ...reads])
    expect(await asked(async () => unwrap(await service.reserveStep(f.worker, { runId, leaseToken, stepIndex: 0, estimatedInputTokens: 1 })))).toEqual(["run.execute:pt-BR"])
    const call = (toolCallId: string, tool: string, args: unknown) => async () => { await service.callRunTool(f.worker, { runId, leaseToken, stepIndex: 0, toolCallId, tool, args }) }
    expect(await asked(call("host", "host:lookup", { term: "a" }))).toEqual(["run.execute:pt-BR", ...reads])
    // The published revision is only consulted, and only asked for, when the task reads exactly that revision.
    expect(await asked(call("read", "read_task_variant", { language: "pt-BR" }))).toEqual(["run.execute:pt-BR", "revision.read:pt-BR", "publication.read:pt-BR"])
    if (task === "translation") {
      expect(await asked(call("read-source", "read_task_variant", { language: "en" }))).toEqual(["run.execute:pt-BR", "source.read:en"])
      expect(await asked(call("propose", "propose_translation", { result: content("T", "t") }))).toEqual(["run.execute:pt-BR", action, "source.read:en"])
    } else {
      expect(await asked(call("propose", "propose_revision", { content: content("T", "t") }))).toEqual(["run.execute:pt-BR", action])
    }
  }

  const f = await fixture(w)
  const waiting = await f.start()
  const { runId, leaseToken } = await f.open()
  for (const lost of ["revision.propose", "revision.read"] as const) {
    await revokeExecution(w, f.org, executor(f.org), lost)
    const before = await footprint(w, f.org.id)
    w.world.telemetry.length = 0
    expect(refusal(await service.claimRun(f.worker, { runId: waiting })), lost).toBe("access_denied")
    const [tool, args] = lost === "revision.propose" ? ["propose_revision", { content: content("T", "t") }] : ["host:lookup", { term: "a" }]
    expect(refusal(await service.callRunTool(f.worker, { runId, leaseToken, stepIndex: 0, toolCallId: "denied", tool, args }))).toBe("access_denied")
    if (lost === "revision.read") {
      expect(refusal(await service.callRunTool(f.worker, { runId, leaseToken, stepIndex: 0, toolCallId: "denied", tool: "read_task_variant", args: { language: "pt-BR" } }))).toBe("access_denied")
    }
    expect(await footprint(w, f.org.id)).toEqual(before)
    for (const event of w.world.telemetry.filter(event => event.command === "callRunTool")) {
      expect(Object.keys(event).sort()).toEqual(["command", "durationMs", "outcome", "packageVersion", "policyAttempts"])
    }
    w.world.policy.grant(f.org.id, executor(f.org), [lost], ["pt-BR"])
  }
})
