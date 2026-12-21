import { afterAll, beforeAll, expect, it } from "vitest"
import { createScriptum, type Store, type TelemetryEvent } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { blocks, content, createWorld, organization, type World } from "./support/world.ts"

let world: World
beforeAll(async () => { world = await createWorld(1) })
afterAll(async () => { await world?.close() })

it("H06b: an unexpected error is recorded as internal_error and still thrown", async () => {
  const events: TelemetryEvent[] = []
  const healthy = createPostgresStore({ pool: world.db.pool() })
  const broken: Store = {
    transaction: work => healthy.transaction(tx => work({ ...tx, insertPost: async () => { throw new TypeError("store bug") } })),
  }
  const service = createScriptum({ store: broken, policy: world.policy, blocks, languages: ["en"], telemetry: { record: event => { events.push(event) } } })
  const org = organization(world)
  await expect(service.createPost(org.editor, { language: "en", ...content("Queues", "queues") })).rejects.toThrow("store bug")
  expect(events).toEqual([expect.objectContaining({ command: "createPost", outcome: "internal_error" })])
})

it("P03: a telemetry port that rejects asynchronously never surfaces as an unhandled rejection", async () => {
  const unhandled: unknown[] = []
  const listener = (reason: unknown) => { unhandled.push(reason) }
  process.on("unhandledRejection", listener)
  try {
    const service = createScriptum({
      store: createPostgresStore({ pool: world.db.pool() }), policy: world.policy, blocks, languages: ["en"],
      telemetry: { record: (async () => { throw new Error("metrics backend down") }) as never },
    })
    const org = organization(world)
    const created = await service.createPost(org.editor, { language: "en", ...content("Queues", "queues") })
    expect(created.ok).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(unhandled).toEqual([])
  } finally {
    process.off("unhandledRejection", listener)
  }
})
