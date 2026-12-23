import { randomUUID } from "node:crypto"
import { z } from "zod"
import { createScriptum } from "../../src/index.ts"
import type { Content, Context, Scriptum, TelemetryEvent } from "../../src/index.ts"
import { createPostgresStore, migrate } from "../../src/postgres/index.ts"
import { createTestDatabase, type TestDatabase } from "./database.ts"
import { pausingStore, type Pause } from "./pausing-store.ts"
import { allEditorial, HostPolicy } from "./policy.ts"

export const blocks = z.object({
  type: z.literal("doc"),
  blocks: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("paragraph"), text: z.string() }),
    z.object({ type: z.literal("code"), language: z.string(), text: z.string() }),
  ])),
})

export const agent = {
  version: "translator@3",
  instructions: "instructions@7",
  skills: ["terminology@2", "tone@1"],
  model: "provider/model-a",
}

export function content(title: string, slug: string, text = title): Content {
  return {
    title,
    slug,
    excerpt: `${title} excerpt`,
    metadata: { reading: 3 },
    document: { type: "doc", blocks: [{ type: "paragraph", text }] },
  }
}

export function barrier(parties: number) {
  let arrived = 0
  let release!: () => void
  const all = new Promise<void>(resolve => { release = resolve })
  return async () => {
    arrived += 1
    if (arrived === parties) release()
    await all
  }
}

export interface World {
  db: TestDatabase
  policy: HostPolicy
  /** Independent service instances, each with its own connection pool. */
  instances: Scriptum[]
  hooks: Partial<Record<Pause, (instance: number) => void | Promise<void>>>
  telemetry: TelemetryEvent[]
  /** Store calls that could take locks after a transaction appended its first event. */
  lockViolations: string[]
  /** Runs before every store primitive, so a test can stop an instance between two locks. */
  before?: ((method: string, instance: number, args: unknown[]) => void | Promise<void>) | undefined
  close(): Promise<void>
}

/** Extra service options, such as the block registry and the media storage port. */
export type WorldOptions = Record<string, unknown>

export async function createWorld(instanceCount = 2, extra: WorldOptions = {}): Promise<World> {
  const db = await createTestDatabase()
  try {
    await migrate(db.pool())
  } catch (error) {
    await db.drop()
    throw error
  }
  const hooks: World["hooks"] = {}
  const telemetry: TelemetryEvent[] = []
  const lockViolations: string[] = []
  const instances: Scriptum[] = []
  const world: World = { db, policy: undefined as never, instances, hooks, telemetry, lockViolations, close: () => db.drop() }
  const policy = new HostPolicy(organizationId => instances[0]!.advancePolicyVersion(organizationId))
  for (let index = 0; index < instanceCount; index++) {
    instances.push(createScriptum({
      store: pausingStore(createPostgresStore({ pool: db.pool() }), name => hooks[name]?.(index), method => { lockViolations.push(method) },
        (method, args) => world.before?.(method, index, args)),
      policy,
      blocks,
      languages: ["en", "pt-BR", "es"],
      telemetry: { record: event => { telemetry.push(event) } },
      ...extra,
    }))
  }
  world.policy = policy
  return world
}

export interface Organization {
  id: string
  editor: Context
  executor: Context
}

/** An organization with a human editor allowed everything and a delegated translation executor. */
export function organization(world: World, editorId = `editor-${randomUUID()}`): Organization {
  const id = randomUUID()
  const executorId = `executor-${randomUUID()}`
  const delegationId = `delegation-${randomUUID()}`
  const languages = ["en", "pt-BR", "es"]
  world.policy.grant(id, `actor:${editorId}`, allEditorial, languages)
  for (const principal of [`actor:${editorId}`, `executor:${executorId}`, `delegation:${delegationId}`]) {
    world.policy.grant(id, principal, ["source.read", "translation.complete"], languages)
  }
  return {
    id,
    editor: { organizationId: id, actor: { id: editorId, kind: "human" } },
    executor: { organizationId: id, actor: { id: executorId, kind: "agent" }, delegationId },
  }
}

export function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!result.ok) throw new Error(`Expected success, got ${JSON.stringify(result.error)}`)
  return result.value
}

/** Post with English original E1 and Brazilian Portuguese P1 published. */
export async function publishedPair(service: Scriptum, org: Organization) {
  const ctx = org.editor
  const { postId, revisionId: e1 } = unwrap(await service.createPost(ctx, { language: "en", ...content("Queues", "queues") }))
  const { revisionId: p1 } = unwrap(await service.saveDraft(ctx, {
    postId, language: "pt-BR", expectedRevisionId: null, ...content("Filas", "filas"),
  }))
  const ref = { postId, language: "pt-BR", revisionId: p1 }
  unwrap(await service.submitForReview(ctx, ref))
  unwrap(await service.approve(ctx, ref))
  unwrap(await service.publish(ctx, { ...ref, expectedPublishedRevisionId: null }))
  return { postId, e1, p1 }
}
