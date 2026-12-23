import { afterAll, beforeAll, expect, it } from "vitest"
import type { RunMemoryPort } from "../src/index.ts"
import { createAgentsWorld, events, fixture, footprint, inStore, refusal, runRow, type AgentsWorld, type Service } from "./support/agents.ts"
import { unwrap } from "./support/world.ts"

/** Host storage with the monotonic fence the port asks for. */
const stored = new Map<string, { fence: number; messages: Map<number, unknown> }>()
const slot = (runId: string) => stored.get(runId) ?? stored.set(runId, { fence: 0, messages: new Map() }).get(runId)!
const guard = (runId: string, epoch: number) => {
  if (epoch < slot(runId).fence) throw new Error("fenced")
}
const memory: RunMemoryPort = {
  async fence({ runId, memoryEpoch }) { guard(runId, memoryEpoch); slot(runId).fence = memoryEpoch },
  async load({ runId, stepIndex, memoryEpoch }) { guard(runId, memoryEpoch); return slot(runId).messages.get(stepIndex) ?? null },
  async save({ runId, stepIndex, messages, memoryEpoch }) { guard(runId, memoryEpoch); slot(runId).messages.set(stepIndex, messages) },
  async remove({ runId, fenceEpoch }) { slot(runId).fence = fenceEpoch; slot(runId).messages.clear() },
}

let w: AgentsWorld
let service: Service
beforeAll(async () => { w = await createAgentsWorld({ instances: 1, memory }); service = w.services[0]! })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

it("G15: the claim moves the epoch, the write only registers the obligation, and the purge fences both attempts", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const lease = { runId: run.runId, leaseToken: run.leaseToken }
  const row = () => inStore(w, tx => tx.getRunMemory(f.org.id, run.runId, false))
  expect(await row()).toMatchObject({ required: false, epoch: 1, sealedAt: null })
  for (let time = 0; time < 2; time++) expect(unwrap(await service.registerMemoryWrite(f.worker, { ...lease, attempt: 1 }))).toEqual({ memoryEpoch: 1 })
  expect(await row()).toMatchObject({ required: true, epoch: 1 })
  const before = await footprint(w, f.org.id)
  expect(refusal(await service.registerMemoryWrite(f.worker, { ...lease, attempt: 2 }))).toBe("conflict:lease")
  expect(refusal(await service.registerMemoryWrite(f.worker, { ...lease, leaseToken: "other", attempt: 1 }))).toBe("conflict:lease")
  expect(await footprint(w, f.org.id)).toEqual(before)
  const key = { organizationId: f.org.id, runId: run.runId }
  await memory.fence({ ...key, memoryEpoch: 1 })
  await memory.save({ ...key, stepIndex: 0, messages: ["private"], memoryEpoch: 1 })

  w.clock.advance(61_000)
  const second = await f.claim(run.runId)
  expect(second.memoryEpoch).toBe(2)
  expect(second.snapshot.memoryEpoch).toBe(2)
  await memory.fence({ ...key, memoryEpoch: 2 })
  await expect(memory.save({ ...key, stepIndex: 1, messages: [], memoryEpoch: 1 })).rejects.toThrow("fenced")
  unwrap(await service.finishRun(f.worker, { runId: run.runId, leaseToken: second.leaseToken, outcome: "succeeded" }))
  expect(unwrap(await service.purgeRun(f.editor, { runId: run.runId }))).toMatchObject({ purged: true, alreadyPurged: false })
  expect(await row()).toMatchObject({ required: true, epoch: 3, sealedAt: expect.any(Date) })
  // A late save of the last attempt cannot bring the content back.
  await expect(memory.save({ ...key, stepIndex: 1, messages: [], memoryEpoch: 2 })).rejects.toThrow("fenced")
  expect(stored.get(run.runId)!.messages.size).toBe(0)
  expect(refusal(await service.registerMemoryWrite(f.worker, { runId: run.runId, leaseToken: second.leaseToken, attempt: 2 }))).toBe("conflict:completed")
  expect(await events(w, f.org.id, "run.purged")).toHaveLength(1)
  expect(await runRow(w, f.org.id, run.runId)).toMatchObject({ taskInput: null, state: "succeeded", taskKind: "revision", readLanguages: ["pt-BR"] })
})
