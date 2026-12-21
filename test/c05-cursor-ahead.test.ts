import { afterAll, beforeAll, expect, it } from "vitest"
import type { Scriptum } from "../src/index.ts"
import { content, createWorld, organization, unwrap, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1)
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })

it("C05: a cursor ahead of the organization's events (backup older than the consumer) is refused", async () => {
  const org = organization(world)
  for (const slug of ["a", "b", "c"]) unwrap(await service.createPost(org.editor, { language: "en", ...content(slug, slug) }))
  const { cursor } = unwrap(await service.listEvents({ organizationId: org.id, after: null, limit: 100 }))

  // Restoring a backup taken after the first post leaves the consumer's cursor two events ahead.
  await world.db.fresh("DELETE FROM scriptum_events WHERE organization_id = $1 AND position > 1", [org.id])
  await world.db.fresh("UPDATE scriptum_event_positions SET last_position = 1 WHERE organization_id = $1", [org.id])

  const ahead = await service.listEvents({ organizationId: org.id, after: cursor, limit: 100 })
  expect(ahead).toMatchObject({ ok: false, error: { code: "invalid_input", issues: [{ path: "after" }] } })
  expect(unwrap(await service.listEvents({ organizationId: org.id, after: null, limit: 100 })).events).toHaveLength(1)
})
