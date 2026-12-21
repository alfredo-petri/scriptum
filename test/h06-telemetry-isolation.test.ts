import { afterAll, beforeAll, expect, it } from "vitest"
import { createScriptum, type Scriptum } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { blocks, content, createWorld, organization, type World } from "./support/world.ts"

let world: World
let service: Scriptum
let calls = 0
beforeAll(async () => {
  world = await createWorld(1)
  service = createScriptum({
    store: createPostgresStore({ pool: world.db.pool() }),
    policy: world.policy,
    blocks,
    languages: ["en", "pt-BR", "es"],
    telemetry: { record: () => { calls += 1; throw new Error("metrics backend down") } },
  })
})
afterAll(async () => { await world?.close() })

it("H06a: a failing telemetry port never changes a committed result", async () => {
  const org = organization(world)
  const created = await service.createPost(org.editor, { language: "en", ...content("Queues", "queues") })
  expect(created.ok).toBe(true)
  const postId = created.ok ? created.value.postId : ""
  expect(await world.db.fresh("SELECT count(*)::int AS n FROM scriptum_posts WHERE organization_id = $1 AND id = $2", [org.id, postId]))
    .toEqual([{ n: 1 }])
  const denied = await service.saveDraft(org.editor, { postId, language: "fr", expectedRevisionId: null, ...content("X", "x") })
  expect(denied).toMatchObject({ ok: false, error: { code: "invalid_input" } })
  expect(calls).toBe(2)
})
