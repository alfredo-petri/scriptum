import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import pg from "pg"
import { afterAll, beforeAll, expect, inject, it } from "vitest"
import { createScriptum, type EventView, type JsonValue, type Result, type Scriptum } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { doc, image, paragraph, permissiveBlocks, referenceBlocks, text } from "./support/blocks.ts"
import { agent, createWorld, organization, unwrap, type Organization, type World } from "./support/world.ts"

const storage = new Map<string, { mimeType: string; bytes: number }>()
const media = { stat: ({ organizationId, key }: { organizationId: string; key: string }) => storage.get(`${organizationId}|${key}`) ?? null }

let world: World
let one: Scriptum
let two: Scriptum
beforeAll(async () => {
  world = await createWorld(2, { content: referenceBlocks, blocks: permissiveBlocks, media })
  ;[one, two] = world.instances as [Scriptum, Scriptum]
})
afterAll(async () => { await world?.close() })

const fields = (title: string, slug: string, document: unknown = doc(paragraph(text(title)))) =>
  ({ title, slug, excerpt: "", metadata: {}, document: document as JsonValue })
const usage = { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 }

/** Reader that only ever passes back the cursor it was given. */
function reader(service: Scriptum, organizationId: string) {
  let cursor: string | null = null
  const seen: EventView[] = []
  return {
    seen,
    get cursor() { return cursor },
    async read() {
      const page = unwrap(await service.listEvents({ organizationId, after: cursor, limit: 3 }))
      cursor = page.cursor
      seen.push(...page.events)
      return page.events
    },
    async drain() { while ((await this.read()).length > 0) { /* keep reading */ } },
  }
}

const committed = (org: Organization) => world.db.fresh<{ type: string; revision: string | null }>(
  "SELECT type, data ->> 'revisionId' AS revision FROM scriptum_events WHERE organization_id = $1 ORDER BY position", [org.id])
const asRows = (events: EventView[]) => events.map(event => ({ type: event.type, revision: (event.data.revisionId as string | undefined) ?? null }))

function pauseAt(instance: number, name: "policy.locked" | "event.inserted") {
  let release!: () => void
  let reached!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const arrived = new Promise<void>(resolve => { reached = resolve })
  world.hooks[name] = async index => {
    if (index !== instance) return
    delete world.hooks[name]
    reached()
    await gate
  }
  return { arrived, release }
}

async function waitForLockWait() {
  const deadline = Date.now() + 10_000
  for (;;) {
    const [row] = await world.db.fresh<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%scriptum_event_positions%'`)
    if (row!.n > 0) return
    if (Date.now() > deadline) throw new Error("No transaction waited for the event position")
  }
}

async function twoPosts(org: Organization) {
  const x = unwrap(await one.createPost(org.editor, { language: "en", ...fields("X", "x") }))
  const y = unwrap(await one.createPost(org.editor, { language: "en", ...fields("Y", "y") }))
  return { x, y }
}

it("C05: the transaction that got its xid first but appends later is never skipped (review case)", async () => {
  const org = organization(world)
  const { x, y } = await twoPosts(org)
  const cursor = reader(one, org.id)
  await cursor.drain()

  // A locks the policy version first (and so gets the lower xid), then waits.
  const a = pauseAt(0, "policy.locked")
  const writeA = one.saveDraft(org.editor, { postId: x.postId, language: "en", expectedRevisionId: x.revisionId, ...fields("X2", "x") })
  await a.arrived
  // B appends its event first and stays open.
  const b = pauseAt(1, "event.inserted")
  const writeB = two.saveDraft(org.editor, { postId: y.postId, language: "en", expectedRevisionId: y.revisionId, ...fields("Y2", "y") })
  await b.arrived
  a.release()
  await waitForLockWait()
  expect(await cursor.read()).toEqual([])
  b.release()
  await Promise.all([writeA, writeB])
  await cursor.drain()
  expect(asRows(cursor.seen)).toEqual(await committed(org))
  expect(await cursor.read()).toEqual([])
})

it("C05: the mirrored case, lower xid and lower position committing later, is delivered in order", async () => {
  const org = organization(world)
  const { x, y } = await twoPosts(org)
  const cursor = reader(one, org.id)
  await cursor.drain()
  const initial = cursor.seen.length
  const a = pauseAt(0, "event.inserted")
  const writeA = one.saveDraft(org.editor, { postId: x.postId, language: "en", expectedRevisionId: x.revisionId, ...fields("X2", "x") })
  await a.arrived
  const writeB = two.saveDraft(org.editor, { postId: y.postId, language: "en", expectedRevisionId: y.revisionId, ...fields("Y2", "y") })
  await waitForLockWait()
  expect(await cursor.read()).toEqual([])
  a.release()
  const [ra, rb] = await Promise.all([writeA, writeB])
  await cursor.drain()
  expect(asRows(cursor.seen.slice(initial)).filter(row => row.type === "revision.saved").map(row => row.revision))
    .toEqual([unwrap(ra).revisionId, unwrap(rb).revisionId])
  expect(asRows(cursor.seen)).toEqual(await committed(org))
})

it("C05: concurrent writers and a reader in parallel see every committed event exactly once", async () => {
  const org = organization(world)
  const posts = await Promise.all(Array.from({ length: 6 }, (_, index) =>
    one.createPost(org.editor, { language: "en", ...fields(`P${index}`, `p${index}`) }).then(unwrap)))
  const cursor = reader(two, org.id)
  let writing = true
  const reading = (async () => { while (writing) await cursor.read() })()
  await Promise.all(posts.flatMap(({ postId, revisionId }, index) => [
    (index % 2 ? one : two).saveDraft(org.editor, { postId, language: "en", expectedRevisionId: revisionId, ...fields(`Q${index}`, `p${index}`) }),
    (index % 2 ? two : one).saveDraft(org.editor, { postId, language: "pt-BR", expectedRevisionId: null, ...fields(`R${index}`, `r${index}`) }),
  ]))
  writing = false
  await reading
  await cursor.drain()
  expect(asRows(cursor.seen)).toEqual(await committed(org))
  expect(await world.db.fresh("SELECT count(DISTINCT position)::int AS n, max(position)::int AS top FROM scriptum_events WHERE organization_id = $1", [org.id]))
    .toEqual([{ n: cursor.seen.length, top: cursor.seen.length }])
})

it("C05: cursors refuse other organizations and garbage, and every command appends events last", async () => {
  const org = organization(world)
  const other = organization(world)
  const mine = unwrap(await one.listEvents({ organizationId: org.id, after: null, limit: 10 })).cursor
  const refused = [
    await one.listEvents({ organizationId: other.id, after: mine, limit: 10 }),
    await one.listEvents({ organizationId: org.id, after: "c1.bm90LWpzb24", limit: 10 }),
    await one.listEvents({ organizationId: org.id, after: "garbage", limit: 10 }),
    await one.listEvents({ organizationId: org.id, after: null, limit: 1_000 }),
  ]
  expect(refused.map((result: Result<unknown>) => (result.ok ? "ok" : result.error.code))).toEqual(Array(4).fill("invalid_input"))

  // Exercise every write path, including the ones that stale proposals, and check the lock rule on each.
  world.lockViolations.length = 0
  world.policy.grant(org.id, `actor:${org.editor.actor.id}`, ["media.register"], ["*"])
  storage.set(`${org.id}|img/k`, { mimeType: "image/png", bytes: 1 })
  unwrap(await one.registerMedia(org.editor, { key: "img/k" }))
  const { postId, revisionId: e1 } = unwrap(await one.createPost(org.editor, { language: "en", ...fields("E", "e", doc(image("img/k", "K"))) }))
  const ref = { postId, language: "en", revisionId: e1 }
  unwrap(await one.submitForReview(org.editor, ref))
  unwrap(await one.approve(org.editor, ref))
  unwrap(await one.publish(org.editor, { ...ref, expectedPublishedRevisionId: null }))
  const request = { postId, sourceLanguage: "en", sourceRevisionId: e1, targetLanguage: "pt-BR", targetBaseRevisionId: null, agent }
  const { operationId } = unwrap(await one.requestTranslation(org.editor, request))
  const { proposalId } = unwrap(await one.completeTranslation(org.executor, { operationId, result: fields("P", "p"), usage }))
  const { revisionId: p1 } = unwrap(await one.acceptProposal(org.editor, { proposalId }))
  const { operationId: again } = unwrap(await one.regenerateTranslation(org.editor, { previousOperationId: operationId, intentId: "i1", sourceRevisionId: e1, targetBaseRevisionId: p1 }))
  const { proposalId: second } = unwrap(await one.completeTranslation(org.executor, { operationId: again, result: fields("P2", "p"), usage }))
  unwrap(await one.rejectProposal(org.editor, { proposalId: second }))
  const { operationId: third } = unwrap(await one.regenerateTranslation(org.editor, { previousOperationId: operationId, intentId: "i2", sourceRevisionId: e1, targetBaseRevisionId: p1 }))
  unwrap(await one.completeTranslation(org.executor, { operationId: third, result: fields("P3", "p"), usage }))
  const { revisionId: e2 } = unwrap(await one.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: e1, ...fields("E2", "e") }))
  unwrap(await one.restoreRevision(org.editor, { postId, language: "en", revisionId: e1, expectedRevisionId: e2 }))
  expect(world.lockViolations).toEqual([])
  expect((await committed(org)).filter(row => row.type === "proposal.staled")).toHaveLength(1)
})

it("C05: a dump restored on another server keeps saved cursors exact", async () => {
  const container = inject("postgresContainer")
  if (!container) throw new Error("Set SCRIPTUM_TEST_POSTGRES_CONTAINER to the server container to test restores")
  const context = process.env.SCRIPTUM_DOCKER_CONTEXT ?? "rootless"
  const docker = (args: string[], input?: Buffer) =>
    execFileSync("docker", ["--context", context, ...args], { ...(input ? { input } : {}), maxBuffer: 64 * 1024 * 1024 })

  const org = organization(world)
  const { x, y } = await twoPosts(org)
  const cursor = reader(one, org.id)
  await cursor.drain()
  const saved = cursor.cursor!
  const before = cursor.seen.length
  unwrap(await one.saveDraft(org.editor, { postId: x.postId, language: "en", expectedRevisionId: x.revisionId, ...fields("X2", "x") }))

  // pg_dump runs inside the server's own container, so client and server versions match.
  const database = new URL(world.db.url).pathname.slice(1)
  const dump = docker(["exec", container, "pg_dump", "-U", "postgres", "--format=custom", database])
  const image = docker(["inspect", "--format", "{{.Config.Image}}", container]).toString().trim()
  const password = randomBytes(12).toString("hex")
  // Rootless Docker can race on ephemeral host ports; retry the start a few times.
  let target = ""
  for (let attempt = 1; !target; attempt++) {
    try {
      target = docker(["run", "--detach", "--rm", "--publish", "127.0.0.1::5432", "--env", `POSTGRES_PASSWORD=${password}`, "--label", "scriptum-test=1", image]).toString().trim()
    } catch (error) {
      if (attempt >= 3 || !String((error as { stderr?: unknown }).stderr ?? error).includes("address already in use")) throw error
    }
  }
  const pools: pg.Pool[] = []
  try {
    const port = docker(["port", target, "5432/tcp"]).toString().split("\n")[0]!.split(":").pop()
    const url = `postgres://postgres:${password}@127.0.0.1:${port}/restored`
    const deadline = Date.now() + 30_000
    for (;;) {
      try { docker(["exec", target, "pg_isready", "-U", "postgres", "-h", "127.0.0.1"]); break } catch {
        if (Date.now() > deadline) throw new Error("Restore server did not start")
        await new Promise(resolve => setTimeout(resolve, 250))
      }
    }
    docker(["exec", target, "createdb", "-U", "postgres", "restored"])
    docker(["exec", "-i", target, "pg_restore", "-U", "postgres", "--no-owner", "-d", "restored"], dump)
    const pool = new pg.Pool({ connectionString: url, max: 4 })
    pools.push(pool)
    const restored = createScriptum({ store: createPostgresStore({ pool }), policy: world.policy, content: referenceBlocks, languages: ["en", "pt-BR", "es"] })

    const after = unwrap(await restored.listEvents({ organizationId: org.id, after: saved, limit: 100 }))
    expect(after.events.map(event => event.type)).toEqual(["revision.saved"])
    unwrap(await restored.saveDraft(org.editor, { postId: y.postId, language: "en", expectedRevisionId: y.revisionId, ...fields("Y2", "y") }))
    const next = unwrap(await restored.listEvents({ organizationId: org.id, after: after.cursor, limit: 100 }))
    expect(next.events.map(event => event.type)).toEqual(["revision.saved"])
    const all = unwrap(await restored.listEvents({ organizationId: org.id, after: null, limit: 100 })).events
    expect(all).toHaveLength(before + 2)
  } finally {
    await Promise.all(pools.map(pool => pool.end()))
    docker(["rm", "--force", target])
  }
})
