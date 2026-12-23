import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"
import { createScriptum } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import {
  budget, createAgentsWorld, expectEnded, fixture, footprint, holdBefore, inStore, refusal, terminalEvents, unitModel, untilBlocked,
  type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { blocks, content, unwrap } from "./support/world.ts"

let w: AgentsWorld
let one: Service
let two: Service
const start = Date.parse("2026-05-10T12:00:00.000Z")
beforeAll(async () => { w = await createAgentsWorld({ limits: { maxCostMicros: 1_000_000_000 } }); [one, two] = w.services as [Service, Service] })
beforeEach(() => { w.clock.current = start; w.models.set("quality", unitModel) })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

const done = { durationMs: 10, finishReason: "stop" as const }
/** Claimed run without any reservation. */
async function claimed(f: Fixture, instance = 0, limits?: Record<string, number>) {
  const runId = await f.start(limits ? { limits } : {})
  const { leaseToken } = await f.claim(runId, { instance })
  return { runId, leaseToken }
}

it("G02: two first reservations of a period that fit together are both granted on one period row", async () => {
  const f = await fixture(w, { budget: 40_000 })
  const [a, b] = [await claimed(f, 0), await claimed(f, 1)]
  await w.world.db.fresh("DELETE FROM scriptum_budget_periods WHERE organization_id = $1", [f.org.id])
  const paused = holdBefore(w, "insertBudgetPeriod", 0)
  const first = one.reserveStep(f.worker, { ...a, stepIndex: 0, estimatedInputTokens: 1_000 })
  await paused.arrived
  const second = two.reserveStep(f.worker, { ...b, stepIndex: 0, estimatedInputTokens: 1_000 })
  await untilBlocked(w)
  paused.release()
  expect([unwrap(await first), unwrap(await second)]).toEqual(Array(2).fill({ stepIndex: 0, reservedMicros: 17_000, grantedMaxOutputTokens: 8_000 }))
  expect(await budget(w, f.org.id)).toEqual({ settled: 0, reserved: 34_000 })
  expect(await budget(w, f.org.id, f.agentId)).toEqual({ settled: 0, reserved: 34_000 })
  expect(await w.world.db.fresh("SELECT count(*)::int AS n FROM scriptum_budget_periods WHERE organization_id = $1 GROUP BY agent_id", [f.org.id])).toEqual([{ n: 1 }, { n: 1 }])
})

it("G02: concurrent reservations that fit only once grant one and end the other run as budget_exhausted without a reservation", async () => {
  const f = await fixture(w, { budget: 17_400 })
  const [a, b] = [await claimed(f, 0), await claimed(f, 1)]
  const paused = holdBefore(w, "insertRunStep", 0)
  const first = one.reserveStep(f.worker, { ...a, stepIndex: 0, estimatedInputTokens: 1_000 })
  await paused.arrived
  const second = two.reserveStep(f.worker, { ...b, stepIndex: 0, estimatedInputTokens: 1_000 })
  await untilBlocked(w)
  paused.release()
  expect(unwrap(await first).reservedMicros).toBe(17_000)
  expect(refusal(await second)).toBe("conflict:budget_exhausted")
  await expectEnded(w, f.org.id, b.runId, "failed", "budget_exhausted")
  expect(await inStore(w, tx => tx.listRunSteps(f.org.id, b.runId))).toEqual([])
  expect(await budget(w, f.org.id)).toEqual({ settled: 0, reserved: 17_000 })
})

it.each([["the reservation", 0], ["setBudget", 1]])("G02: setBudget and a reservation serialize on the scope when %s locks first", async (_, holder) => {
  const f = await fixture(w, { budget: 17_000 })
  const run = await claimed(f)
  const reserve = () => one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 1_000 })
  const lower = () => two.setBudget(f.editor, { limitMicros: 9_000, expectedLimitMicros: 17_000 })
  const paused = holdBefore(w, holder === 0 ? "insertRunStep" : "updateBudgetScope", holder)
  const pending = holder === 0 ? [reserve(), undefined] : [undefined, lower()]
  await paused.arrived
  if (holder === 0) pending[1] = lower()
  else pending[0] = reserve()
  await untilBlocked(w)
  paused.release()
  const [reserved, changed] = await Promise.all(pending) as [Awaited<ReturnType<typeof reserve>>, Awaited<ReturnType<typeof lower>>]
  // A ceiling lowered later never invalidates what was granted; lowered first, the grant shrinks to it.
  expect(unwrap(reserved)).toMatchObject(holder === 0 ? { reservedMicros: 17_000, grantedMaxOutputTokens: 8_000 } : { reservedMicros: 9_000, grantedMaxOutputTokens: 4_000 })
  expect(unwrap(changed)).toMatchObject({ limitMicros: 9_000, reservedMicros: holder === 0 ? 17_000 : 0 })
})

it("G02: a reservation is settled in the month that granted it, and a new month inherits the ceiling of the scope", async () => {
  const f = await fixture(w, { budget: 50_000 })
  w.clock.current = Date.parse("2026-05-31T23:59:50.000Z")
  const run = await claimed(f)
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 1_000 }))
  unwrap(await one.setBudget(f.editor, { limitMicros: 60_000, expectedLimitMicros: 50_000 }))
  w.clock.advance(20_000)
  expect(unwrap(await one.settleStep(f.worker, { ...run, stepIndex: 0, usage: { inputTokens: 900, outputTokens: 50 }, ...done }))).toEqual({
    stepIndex: 0, costMicros: 1_000, reservedMicros: 17_000, run: { state: "running", endReason: null },
  })
  expect(await budget(w, f.org.id, null, "2026-05")).toEqual({ settled: 1_000, reserved: 0 })
  expect(await budget(w, f.org.id, null, "2026-06")).toEqual({ settled: 0, reserved: 0 })
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 1, estimatedInputTokens: 0 }))
  expect(unwrap(await one.getBudget(f.editor, {}))).toEqual({ agentId: null, period: "2026-06", limitMicros: 60_000, settledMicros: 0, reservedMicros: 16_000 })
  expect(unwrap(await one.getBudget(f.editor, { period: "2026-05" }))).toMatchObject({ settledMicros: 1_000, reservedMicros: 0 })
})

it("G02: a setBudget that waited across the turn of the month also reaches the month that just opened", async () => {
  const f = await fixture(w, { budget: 50_000 })
  w.clock.current = Date.parse("2026-05-31T23:59:59.000Z")
  const paused = holdBefore(w, "lockBudgetScope", 0)
  const raising = one.setBudget(f.editor, { limitMicros: 90_000, expectedLimitMicros: 50_000 })
  await paused.arrived
  w.clock.advance(5_000)
  const run = await claimed(f, 1)
  unwrap(await two.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 0 }))
  paused.release()
  expect(unwrap(await raising)).toMatchObject({ period: "2026-06", limitMicros: 90_000, reservedMicros: 16_000 })
  expect(unwrap(await one.getBudget(f.editor, { period: "2026-06" }))).toMatchObject({ limitMicros: 90_000 })
})

it("G02: usage above the reservation is recorded in full and ends the active run with a single event", async () => {
  const f = await fixture(w, { budget: 20_000 })
  const run = await claimed(f)
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 100 }))
  expect(unwrap(await one.settleStep(f.worker, { ...run, stepIndex: 0, usage: { inputTokens: 900_000, outputTokens: 8_000 }, ...done }))).toEqual({
    stepIndex: 0, costMicros: 916_000, reservedMicros: 16_100, run: { state: "failed", endReason: "budget_exhausted" },
  })
  await expectEnded(w, f.org.id, run.runId, "failed", "budget_exhausted")
  expect(await budget(w, f.org.id)).toEqual({ settled: 916_000, reserved: 0 })
  expect(unwrap(await one.getRun(f.editor, { runId: run.runId }))).toMatchObject({ costMicros: 916_000, usage: { inputTokens: 900_000, outputTokens: 8_000 } })
})

it("G02: the grant is the largest whole output that fits, rounded once per step, and stops below 256 tokens", async () => {
  // 3 micros per 1,000 input tokens and 7 per 1,000 output tokens: every step costs a fraction.
  w.models.set("quality", { ...unitModel, pricing: { inputMicrosPerMillion: 3_000, outputMicrosPerMillion: 7_000 } })
  const f = await fixture(w, { budget: 10 })
  const run = await claimed(f)
  // floor((10 * 1e6 - 334 * 3000) / 7000) = 1285; ceil((334 * 3000 + 1285 * 7000) / 1e6) = 10.
  expect(unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 334 }))).toEqual({ stepIndex: 0, reservedMicros: 10, grantedMaxOutputTokens: 1_285 })
  expect(unwrap(await one.settleStep(f.worker, { ...run, stepIndex: 0, usage: { inputTokens: 334, outputTokens: 1 }, ...done })).costMicros).toBe(2)
  expect(unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 1, estimatedInputTokens: 2_069 }))).toEqual({ stepIndex: 1, reservedMicros: 8, grantedMaxOutputTokens: 256 })
  expect(unwrap(await one.settleStep(f.worker, { ...run, stepIndex: 1, usage: null, ...done })).costMicros).toBe(8)
  expect(await budget(w, f.org.id)).toEqual({ settled: 10, reserved: 0 })
  expect(refusal(await one.reserveStep(f.worker, { ...run, stepIndex: 2, estimatedInputTokens: 0 }))).toBe("conflict:budget_exhausted")
  expect(await terminalEvents(w, f.org.id, run.runId)).toEqual([["budget.exhausted", "budget_exhausted"]])
})

it("G02: the agent ceiling and the run ceiling also bound the grant, and an agent without a ceiling is still accounted", async () => {
  const f = await fixture(w, { budget: 100_000 })
  const capped = await claimed(f, 0, { maxCostMicros: 3_000 })
  expect(unwrap(await one.reserveStep(f.worker, { ...capped, stepIndex: 0, estimatedInputTokens: 1_000 }))).toMatchObject({ reservedMicros: 3_000, grantedMaxOutputTokens: 1_000 })
  // The ceiling arrives while a reservation is open: what was reserved before it counts and is released exactly.
  unwrap(await one.setBudget(f.editor, { agentId: f.agentId, limitMicros: 5_000, expectedLimitMicros: null }))
  expect(await budget(w, f.org.id, f.agentId)).toEqual({ settled: 0, reserved: 3_000 })
  const other = await claimed(f)
  expect(unwrap(await one.reserveStep(f.worker, { ...other, stepIndex: 0, estimatedInputTokens: 0 }))).toMatchObject({ reservedMicros: 2_000, grantedMaxOutputTokens: 1_000 })
  unwrap(await one.settleStep(f.worker, { ...capped, stepIndex: 0, usage: { inputTokens: 100, outputTokens: 0 }, ...done }))
  expect(await budget(w, f.org.id, f.agentId)).toEqual({ settled: 100, reserved: 2_000 })
  expect(await budget(w, f.org.id)).toEqual({ settled: 100, reserved: 2_000 })
})

it("G02: without an organization ceiling nothing is reserved, open reservations still settle and the run can resume", async () => {
  const f = await fixture(w, { budget: 50_000 })
  const run = await claimed(f)
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 0 }))
  unwrap(await one.setBudget(f.editor, { limitMicros: null, expectedLimitMicros: 50_000 }))
  unwrap(await one.settleStep(f.worker, { ...run, stepIndex: 0, usage: { inputTokens: 10, outputTokens: 10 }, ...done }))
  const before = await footprint(w, f.org.id)
  expect(refusal(await one.reserveStep(f.worker, { ...run, stepIndex: 1, estimatedInputTokens: 0 }))).toBe("conflict:budget_unconfigured")
  expect(refusal(await one.startRun(f.editor, { agentId: f.agentId, intentId: "none", task: { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 } }))).toBe("conflict:budget_unconfigured")
  expect(await footprint(w, f.org.id)).toEqual(before)
  unwrap(await one.setBudget(f.editor, { limitMicros: 50_000, expectedLimitMicros: null }))
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 1, estimatedInputTokens: 0 }))
})

it("G02: settling belongs to the attempt that reserved, once; costMicros from the worker is refused", async () => {
  const f = await fixture(w)
  const run = await claimed(f)
  const usage = { inputTokens: 100, outputTokens: 10 }
  const reserve = { ...run, stepIndex: 0, estimatedInputTokens: 200 }
  const granted = unwrap(await one.reserveStep(f.worker, reserve))
  const before = await budget(w, f.org.id)
  expect(unwrap(await two.reserveStep(f.worker, reserve))).toEqual(granted)
  expect(refusal(await two.reserveStep(f.worker, { ...reserve, estimatedInputTokens: 201 }))).toBe("conflict")
  expect(refusal(await one.reserveStep(f.worker, { ...reserve, stepIndex: 1 }))).toBe("conflict")
  expect(await budget(w, f.org.id)).toEqual(before)
  const settle = { ...run, stepIndex: 0, usage, ...done }
  expect(refusal(await one.settleStep(f.worker, { ...settle, usage: { ...usage, costMicros: 1 } as never }))).toBe("invalid_input")
  expect(refusal(await one.settleStep(f.worker, { ...settle, usage: { inputTokens: 1_000_000_001, outputTokens: 0 } }))).toBe("invalid_input")
  expect(refusal(await one.settleStep(f.worker, { ...settle, leaseToken: "another" }))).toBe("conflict:lease")
  const first = unwrap(await one.settleStep(f.worker, settle))
  const after = await budget(w, f.org.id)
  expect(unwrap(await two.settleStep(f.worker, settle))).toEqual(first)
  expect(refusal(await one.settleStep(f.worker, { ...settle, usage: null }))).toBe("conflict:settled")
  expect(refusal(await one.settleStep(f.worker, { ...settle, stepIndex: 1 }))).toBe("conflict:settled")
  expect(await budget(w, f.org.id)).toEqual(after)
})

it("G02: configured ceilings keep the most expensive step and the period total inside the safe range", async () => {
  const options = (limits: Record<string, number>) => ({ store: createPostgresStore({ pool: w.world.db.pool() }), policy: w.world.policy, blocks, languages: ["en"], limits })
  for (const [key, ceiling] of [["maxTokensPerStep", 1_000_000_000], ["maxPriceMicrosPerMillion", 4_000_000_000], ["maxCostMicros", 1_000_000_000_000_000]] as const) {
    expect(() => createScriptum(options({ [key]: ceiling }))).not.toThrow()
    expect(() => createScriptum(options({ [key]: ceiling + 1 }))).toThrow(key)
  }
  const big = await createAgentsWorld({ instances: 1, limits: { maxTokensPerStep: 1_000_000_000, maxOutputTokens: 1_000_000_000, maxPriceMicrosPerMillion: 4_000_000_000, maxCostMicros: 1_000_000_000_000_000 } })
  try {
    big.models.set("quality", { ...unitModel, maxOutputTokens: 1_000_000_000, pricing: { inputMicrosPerMillion: 4_000_000_000, outputMicrosPerMillion: 4_000_000_000 } })
    const f = await fixture(big, { budget: 1_000_000_000_000_000 })
    const run = await claimed(f)
    const service = big.services[0]!
    expect(unwrap(await service.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 1_000_000_000 }))).toMatchObject({ reservedMicros: 8_000_000_000_000 })
    expect(unwrap(await service.settleStep(f.worker, { ...run, stepIndex: 0, usage: { inputTokens: 1_000_000_000, outputTokens: 1_000_000_000 }, ...done })).costMicros).toBe(8_000_000_000_000)
    // A period that cannot hold one more worst-case step refuses the reservation, whatever the ceiling says.
    await big.world.db.fresh("UPDATE scriptum_budget_periods SET settled_micros = 992000000000001 WHERE organization_id = $1 AND agent_id IS NULL", [f.org.id])
    expect(refusal(await service.reserveStep(f.worker, { ...run, stepIndex: 1, estimatedInputTokens: 0 }))).toBe("conflict:budget_exhausted")
  } finally { await big.close() }
})

it("G02/item 1: a settlement never loses real usage, even when the period total passes its ceiling", async () => {
  const f = await fixture(w, { budget: 1_000_000_000_000_000 })
  const run = await claimed(f)
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 0 }))
  for (const total of ["999999999999999", "9007199254740990"]) {
    await w.world.db.fresh("UPDATE scriptum_budget_periods SET settled_micros = $2 WHERE organization_id = $1 AND agent_id IS NULL", [f.org.id, total])
    if (total.startsWith("9007")) {
      const orphan = await claimed(f)
      await w.world.db.fresh(`INSERT INTO scriptum_run_steps (organization_id, run_id, step_index, attempt, estimated_input_tokens, granted_max_output_tokens, reserved_micros, created_at)
        VALUES ($1, $2, 0, 1, 0, 256, 50, $3)`, [f.org.id, orphan.runId, w.clock.now()])
      w.clock.advance(61_000)
      unwrap(await one.reapRuns({}))
      expect((await inStore(w, tx => tx.listRunSteps(f.org.id, orphan.runId)))[0]).toMatchObject({ costMicros: 50 })
    } else {
      expect(unwrap(await one.settleStep(f.worker, { ...run, stepIndex: 0, usage: { inputTokens: 1_000, outputTokens: 0 }, ...done })).costMicros).toBe(1_000)
    }
    const [row] = await w.world.db.fresh<{ settled: string }>("SELECT settled_micros::text AS settled FROM scriptum_budget_periods WHERE organization_id = $1 AND agent_id IS NULL", [f.org.id])
    expect(BigInt(row!.settled)).toBe(BigInt(total) + (total.startsWith("9007") ? 50n : 1_000n))
  }
  expect(refusal(await one.getBudget(f.editor, {}))).toBe("invalid_input")
})

// Four micros per token in and out: a step of 700 million tokens costs 2.8 billion, above a 32-bit integer.
const costly = { ...unitModel, pricing: { inputMicrosPerMillion: 4_000_000, outputMicrosPerMillion: 4_000_000 } }
const above = { usage: { inputTokens: 600_000_000, outputTokens: 100_000_000 }, ...done }
const aboveCost = 2_800_000_000

it.each([["the settlement", 0], ["the reservation of another run", 1]])("E6: usage above the ceiling and another reservation serialize on the organization when %s locks first", async (_, holder) => {
  w.models.set("quality", costly)
  const f = await fixture(w, { budget: 2_803_000_000 })
  const [a, b] = [await claimed(f, 0), await claimed(f, 1)]
  const { reservedMicros } = unwrap(await one.reserveStep(f.worker, { ...a, stepIndex: 0, estimatedInputTokens: 100 }))
  const settle = () => one.settleStep(f.worker, { ...a, stepIndex: 0, ...above })
  const reserve = () => two.reserveStep(f.worker, { ...b, stepIndex: 0, estimatedInputTokens: 1_000_000 })
  const paused = holdBefore(w, "insertBudgetLedger", holder)
  const first = holder === 0 ? settle() : reserve()
  await paused.arrived
  const second = holder === 0 ? reserve() : settle()
  await untilBlocked(w)
  paused.release()
  const [settled, reserved] = await Promise.all(holder === 0 ? [first, second] : [second, first]) as [Awaited<ReturnType<typeof settle>>, Awaited<ReturnType<typeof reserve>>]
  expect(unwrap(settled)).toEqual({ stepIndex: 0, costMicros: aboveCost, reservedMicros, run: { state: "failed", endReason: "budget_exhausted" } })
  // The 4 million of its input do not fit in the 3 million that the settlement leaves; granted before, they stand.
  if (holder === 0) expect(refusal(reserved)).toBe("conflict:budget_exhausted")
  const open = holder === 0 ? 0 : unwrap(reserved).reservedMicros
  expect(await budget(w, f.org.id)).toEqual({ settled: aboveCost, reserved: open })
  expect(await budget(w, f.org.id, f.agentId)).toEqual({ settled: aboveCost, reserved: open })
  await expectEnded(w, f.org.id, a.runId, "failed", "budget_exhausted")
})

it("E6: repeating a settlement above the ceiling returns the stored one, also after the run ended and the month turned", async () => {
  w.models.set("quality", costly)
  const f = await fixture(w)
  w.clock.current = Date.parse("2026-05-31T23:59:50.000Z")
  const run = await claimed(f)
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 100 }))
  w.clock.advance(20_000)
  const settle = (extra = {}) => two.settleStep(f.worker, { ...run, stepIndex: 0, ...above, ...extra })
  const first = unwrap(await settle())
  expect(first).toMatchObject({ costMicros: aboveCost, run: { state: "failed", endReason: "budget_exhausted" } })
  const before = await footprint(w, f.org.id)
  expect(unwrap(await settle())).toEqual(first)
  expect(refusal(await settle({ usage: { inputTokens: 600_000_001, outputTokens: 100_000_000 } }))).toBe("conflict:settled")
  expect(await footprint(w, f.org.id)).toEqual(before)
  expect(await budget(w, f.org.id, null, "2026-05")).toEqual({ settled: aboveCost, reserved: 0 })
  expect(await budget(w, f.org.id, null, "2026-06")).toEqual({ settled: 0, reserved: 0 })
  await expectEnded(w, f.org.id, run.runId, "failed", "budget_exhausted")
})

it("E6: usage above the ceiling of a run that was already cancelled is recorded without another end", async () => {
  w.models.set("quality", costly)
  const f = await fixture(w)
  const run = await claimed(f)
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 100 }))
  unwrap(await two.cancelRun(f.editor, { runId: run.runId }))
  const settle = () => one.settleStep(f.worker, { ...run, stepIndex: 0, ...above })
  const first = unwrap(await settle())
  expect(first).toMatchObject({ costMicros: aboveCost, run: { state: "cancelled", endReason: "cancelled" } })
  expect(unwrap(await settle())).toEqual(first)
  expect(await budget(w, f.org.id)).toEqual({ settled: aboveCost, reserved: 0 })
  await expectEnded(w, f.org.id, run.runId, "cancelled", "cancelled")
})

it("G12/Q09: the 0.2 completion debits only the organization and can exhaust the next reservation of a run", async () => {
  const f = await fixture(w, { budget: 1_000 })
  const run = await claimed(f)
  const { operationId } = unwrap(await one.requestTranslation(f.editor, {
    postId: f.postId, sourceLanguage: "en", sourceRevisionId: f.e1, targetLanguage: "pt-BR", targetBaseRevisionId: f.p1,
    agent: { version: "t@1", instructions: "i", skills: [], model: "m" },
  }))
  unwrap(await one.completeTranslation(f.worker, { operationId, result: content("T", "t"), usage: { inputTokens: 1, outputTokens: 1, costMicros: 5_000, durationMs: 1 } }))
  expect(await budget(w, f.org.id)).toEqual({ settled: 5_000, reserved: 0 })
  expect(await budget(w, f.org.id, f.agentId)).toEqual({ settled: 0, reserved: 0 })
  expect(refusal(await one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 0 }))).toBe("conflict:budget_exhausted")
})
