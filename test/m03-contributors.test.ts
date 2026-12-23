import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, PublishInput } from "../src/index.ts"
import { code, community, createCommunityWorld, eventsOf, follow, forged, hold, opened, paths, publishRevision, refusal, untilBlocked, type Community, type CommunityWorld, type Service } from "./support/community.ts"
import { content, unwrap } from "./support/world.ts"

let w: CommunityWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createCommunityWorld(); [one, two] = w.services as [Service, Service] })
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })

const contributor = async (c: Community, fields: object = {}) => unwrap(await one.createContributor(c.editor, { name: "Ana Souza", slug: `ana-${randomUUID()}`, ...fields })).contributorId
const credited = (c: Community, contributorId: string, language = "en", fields = {}) => c.publish({ credits: [{ contributorId, role: "author" }], ...fields }, language)
const reader = (c: Community) => c.person(["publication.read"])
const mediaKey = async (c: Community, key = `img/${randomUUID()}`, mimeType = "image/png") => { w.media.set(key, { mimeType, bytes: 1 }); unwrap(await one.registerMedia(c.editor, { key })); return key }
/** Publications with chosen IDs, so tests can order the candidates of a contributor. */
async function posts(c: Community, contributorId: string, amount: number, group: string) {
  const id = (n: number) => `${group}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`
  await w.world.db.fresh(`SET session_replication_role = replica;
    INSERT INTO scriptum_posts (organization_id, id, created_by) SELECT '${c.org.id}', ('${group}0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'a' FROM generate_series(1, ${amount}) i;
    INSERT INTO scriptum_revisions (organization_id, id, post_id, language, state, author_id, title, slug, excerpt, metadata, document)
      SELECT '${c.org.id}', gen_random_uuid(), id, 'en', 'published', 'a', 'T', 't', '', '{}', '{}' FROM scriptum_posts WHERE organization_id = '${c.org.id}' AND id::text LIKE '${group}0000000-%';
    INSERT INTO scriptum_publications (organization_id, post_id, language, revision_id, slug)
      SELECT organization_id, post_id, language, id, id::text FROM scriptum_revisions WHERE organization_id = '${c.org.id}' AND post_id::text LIKE '${group}0000000-%';
    INSERT INTO scriptum_revision_credits (organization_id, revision_id, post_id, language, contributor_id, role, ordinal)
      SELECT organization_id, id, post_id, language, '${contributorId}', 'author', 0 FROM scriptum_revisions WHERE organization_id = '${c.org.id}' AND post_id::text LIKE '${group}0000000-%';
    ANALYZE scriptum_posts, scriptum_revisions, scriptum_publications, scriptum_revision_credits`)
  return id
}
async function measured<T>(work: () => Promise<T>) {
  const since = w.world.policy.requests.length
  const reads: string[] = []
  w.world.before = method => { if (!/PolicyVersion/.test(method)) reads.push(method) }
  try { return { result: await work(), decisions: w.world.policy.requests.length - since, reads } } finally { w.world.before = undefined }
}

it("M03: a contributor is created, changed, localized, archived and erased; its slug and actor are unique while it lives", async () => {
  const c = await community(w)
  const input = { name: " Ana Souza ", slug: "ana", actorId: "actor-ana", language: "en", bio: " Writes about queues. " }
  const { contributorId, version } = unwrap(await one.createContributor(c.editor, input))
  expect(version).toBe(1)
  for (const fields of [{ slug: "ana" }, { actorId: "actor-ana" }]) expect(code(await one.createContributor(c.editor, { name: "B", slug: "b", ...fields }))).toBe("conflict")
  const other = await community(w)
  expect((await one.createContributor(other.editor, input)).ok).toBe(true)
  const editorial = c.person(["contributor.read"])
  const read = async (language = "en") => unwrap(await one.getContributor(editorial, { contributorId, language }))
  expect(await read()).toEqual({ contributorId, name: "Ana Souza", slug: "ana", avatarMediaKey: null, bio: "Writes about queues.", state: "active", version: 1, actorId: "actor-ana" })
  expect((await read("pt-BR")).bio).toBeNull()

  expect(unwrap(await one.updateContributor(c.editor, { contributorId, expectedVersion: 1, name: "Ana", actorId: null }))).toEqual({ contributorId, version: 2, removedMediaKey: null })
  expect(await read()).toMatchObject({ name: "Ana", slug: "ana", version: 2, actorId: null })
  expect(code(await one.updateContributor(c.editor, { contributorId, expectedVersion: 1, name: "Old" }))).toBe("conflict")
  const second = await contributor(c, { slug: "bia", actorId: "actor-bia" })
  for (const fields of [{ slug: "bia" }, { actorId: "actor-bia" }]) expect(code(await one.updateContributor(c.editor, { contributorId, expectedVersion: 2, ...fields }))).toBe("conflict")

  unwrap(await one.localizeContributor(c.editor, { contributorId, language: "pt-BR", bio: "Escreve." }))
  expect((await read("pt-BR")).bio).toBe("Escreve.")
  for (let turn = 0; turn < 2; turn++) unwrap(await one.localizeContributor(c.editor, { contributorId, language: "pt-BR", bio: "  " }))
  expect((await read("pt-BR")).bio).toBeNull()
  expect(await w.world.db.fresh("SELECT language FROM scriptum_contributor_bios WHERE contributor_id = $1", [contributorId])).toEqual([{ language: "en" }])

  for (let turn = 0; turn < 2; turn++) expect(unwrap(await one.archiveContributor(c.editor, { contributorId }))).toEqual({ contributorId, archived: true })
  expect((await read()).state).toBe("archived")
  expect((await eventsOf(w, c.org.id, "contributor.archived"))).toHaveLength(1)

  unwrap(await one.eraseContributor(c.editor, { contributorId, confirm: true }))
  expect(await w.world.db.fresh("SELECT name, slug, actor_id, avatar_media_key, created_by, state FROM scriptum_contributors WHERE id = $1", [contributorId]))
    .toEqual([{ name: null, slug: null, actor_id: null, avatar_media_key: null, created_by: null, state: "erased" }])
  expect(await w.world.db.fresh("SELECT 1 FROM scriptum_contributor_bios WHERE contributor_id = $1", [contributorId])).toEqual([])
  const refused = [
    one.updateContributor(c.editor, { contributorId, expectedVersion: 4, name: "Back" }), one.localizeContributor(c.editor, { contributorId, language: "en", bio: "Back" }),
    one.archiveContributor(c.editor, { contributorId }), one.eraseContributor(c.editor, { contributorId, confirm: true }),
  ]
  for (const result of await Promise.all(refused)) expect(code(result)).toBe("conflict")
  expect(code(await one.getContributor(editorial, { contributorId, language: "en" }))).toBe("not_found")
  expect(unwrap(await one.listContributors(editorial, { language: "en" })).items.map(item => item.contributorId)).toEqual([second])
  unwrap(await one.createContributor(c.editor, { name: "New", slug: "ana", actorId: "actor-ana" }))
})

it("M03: input is checked before anybody is asked, and the bio comes with its language", async () => {
  const c = await community(w)
  const contributorId = await contributor(c)
  const since = w.world.policy.requests.length
  const create = (fields: object) => one.createContributor(c.editor, { name: "A", slug: "a", ...fields })
  const cases: [Promise<unknown>, string][] = [
    [create({ language: "en" }), "bio"], [create({ bio: "x" }), "language"], [create({ name: " " }), "name"], [create({ slug: "Not Ok" }), "slug"], [create({ avatarMediaKey: "../../a b" }), "avatarMediaKey"], [create({ language: "fr", bio: "x" }), "language"],
    [create({ bio: "x".repeat(2_001), language: "en" }), "bio"], [one.eraseContributor(c.person([]), { contributorId: randomUUID() } as never), "confirm"],
    [one.listContributors(c.editor, {} as never), "language"], [one.listContributors(c.editor, { language: "fr" }), "language"], [one.updateContributor(c.editor, { contributorId, expectedVersion: 0 }), "expectedVersion"],
  ]
  for (const [result, path] of cases) expect(paths(await result as never)).toContain(path)
  expect(w.world.policy.requests).toHaveLength(since)
})

it("M03: a bio needs the right in its own language, and the identity needs it in every one", async () => {
  const c = await community(w)
  const [everywhere, english] = [c.person(["contributor.manage"], ["*"]), c.person(["contributor.manage"], ["en"])]
  const create = (by: Context, fields = {}) => one.createContributor(by, { name: "A", slug: `a-${randomUUID()}`, ...fields })
  expect(code(await create(everywhere, { language: "en", bio: "Hi" }))).toBe("access_denied")
  expect(code(await create(english, { language: "en", bio: "Hi" }))).toBe("access_denied")
  const { contributorId } = unwrap(await create(everywhere))
  expect(code(await one.localizeContributor(everywhere, { contributorId, language: "en", bio: "Hi" }))).toBe("access_denied")
  unwrap(await one.localizeContributor(english, { contributorId, language: "en", bio: "Hi" }))
  unwrap(await create(c.person(["contributor.manage"], ["*", "en"]), { language: "en", bio: "Hi" }))
})

it("M03: an avatar is looked up only for who may manage contributors; the key that leaves is returned and announced", async () => {
  const c = await community(w)
  const foreign = await mediaKey(await community(w))
  const [png, pdf] = [await mediaKey(c), await mediaKey(c, undefined, "application/pdf")]
  const stranger = c.person([])
  const contributorId = await contributor(c)
  const denials = new Set<string>()
  for (const avatarMediaKey of [png, pdf, foreign, "img/unknown"]) {
    for (const attempt of [() => one.createContributor(stranger, { name: "A", slug: "a", avatarMediaKey }), () => one.updateContributor(stranger, { contributorId, expectedVersion: 1, avatarMediaKey })]) {
      const { result, reads } = await measured(attempt)
      denials.add(JSON.stringify(refusal(result)))
      expect(reads).toEqual([])
    }
    if (avatarMediaKey === png) continue
    expect(paths(await one.createContributor(c.editor, { name: "A", slug: "a", avatarMediaKey }))).toEqual(["avatarMediaKey"])
    expect(paths(await one.updateContributor(c.editor, { contributorId, expectedVersion: 1, avatarMediaKey }))).toEqual(["avatarMediaKey"])
  }
  expect(denials.size).toBe(1)
  const next = await mediaKey(c)
  const update = async (expectedVersion: number, fields: object) => unwrap(await one.updateContributor(c.editor, { contributorId, expectedVersion, ...fields })).removedMediaKey
  expect([await update(1, { avatarMediaKey: png }), await update(2, { avatarMediaKey: next }), await update(3, { avatarMediaKey: next, name: "B" }), await update(4, { avatarMediaKey: null }), await update(5, { avatarMediaKey: null })])
    .toEqual([null, png, null, next, null])
  await update(6, { avatarMediaKey: png })
  expect(unwrap(await one.eraseContributor(c.editor, { contributorId, confirm: true }))).toEqual({ contributorId, removedMediaKey: png })
  const announced = (await eventsOf(w, c.org.id, "contributor.media_removed")).map(event => event.data)
  expect(announced).toEqual([png, next, png].map(key => ({ contributorId, key })))
  expect(await w.world.db.fresh("SELECT 1 FROM scriptum_media WHERE organization_id = $1 AND key = $2", [c.org.id, png])).toHaveLength(1)
})

it("M03: a profile is public only through a publication that the reader may read, in the language asked for", async () => {
  const c = await community(w)
  const [shown, hidden, draft] = [await contributor(c, { slug: "shown", language: "en", bio: "Bio" }), await contributor(c, { slug: "hidden" }), await contributor(c, { slug: "draft" })]
  await credited(c, shown)
  const { postId } = await credited(c, hidden)
  unwrap(await one.createPost(c.editor, { language: "en", ...content("Draft", "draft"), credits: [{ contributorId: draft, role: "author" }] }))
  const by = reader(c)
  w.world.policy.denyPost(c.org.id, `actor:${by.actor.id}`, "publication.read", postId)
  const list = async (language = "en") => unwrap(await one.listContributors(by, { scope: "public", language })).items
  expect(await list()).toEqual([{ contributorId: shown, name: "Ana Souza", slug: "shown", avatarMediaKey: null, bio: "Bio" }])
  expect(await list("pt-BR")).toEqual([])
  expect(unwrap(await one.getContributor(by, { slug: "shown", language: "en" }))).toEqual((await list())[0])
  for (const [slug, language] of [["hidden", "en"], ["draft", "en"], ["nobody", "en"], ["shown", "pt-BR"]]) expect(code(await one.getContributor(by, { slug: slug!, language: language! })), slug).toBe("not_found")
  unwrap(await one.archiveContributor(c.editor, { contributorId: shown }))
  expect(await list()).toHaveLength(1)
  unwrap(await one.eraseContributor(c.editor, { contributorId: shown, confirm: true }))
  expect(await list()).toEqual([])
  expect(code(await one.getContributor(by, { slug: "shown", language: "en" }))).toBe("not_found")

  // Without the language nobody reads anything, not even with one post granted.
  const single = c.person([])
  w.world.policy.grantPost(c.org.id, `actor:${single.actor.id}`, "publication.read", "en", postId)
  const empty = await community(w)
  for (const [service, who, slug] of [[one, single, "hidden"], [one, single, "nobody"], [one, empty.person([]), "hidden"]] as const) {
    for (const attempt of [() => service.listContributors(who, { scope: "public", language: "en" }), () => service.getContributor(who, { slug, language: "en" })]) {
      const { result, decisions, reads } = await measured(attempt as () => ReturnType<Service["getContributor"]>)
      expect([code(result), decisions, reads]).toEqual(["access_denied", 1, []])
    }
  }
})

it("M03: the public listing examines a bounded number of publications per call and still reaches everybody", async () => {
  for (const readable of [true, false]) {
    const c = await community(w)
    const people = [await contributor(c), await contributor(c), await contributor(c)]
    const id = await posts(c, people[0]!, 26, "1")
    await posts(c, people[1]!, 1, "2")
    await posts(c, people[2]!, 1, "3")
    const by = reader(c)
    for (let n = 1; n <= (readable ? 25 : 26); n++) w.world.policy.denyPost(c.org.id, `actor:${by.actor.id}`, "publication.read", id(n))
    for (const limit of [1, 2, 100]) {
      const sizes: number[] = []
      const inside: boolean[] = []
      const pages = await follow(async cursor => {
        const { result, decisions, reads } = await measured(() => one.listContributors(by, { scope: "public", language: "en", limit, cursor }))
        expect(decisions).toBeLessThanOrEqual(10 * limit + 1)
        expect(reads).toEqual(["listContributors"])
        const page = unwrap(result)
        sizes.push(page.items.length)
        if (page.cursor) { inside.push(opened(page.cursor).p !== undefined); expect(JSON.stringify(opened(page.cursor))).not.toMatch(/Ana|ana-/) }
        return result
      })
      expect(pages.flat().map(item => item.contributorId)).toEqual(readable ? people : people.slice(1))
      expect(sizes.slice(0, 2)).toEqual([0, 0]) // stopping at an empty page would lose everybody
      expect(inside.slice(0, 2)).toEqual([true, true])
    }
  }
})

it("M03: one readable publication among a thousand costs one decision, and changes inside a contributor neither trap nor repeat", async () => {
  const c = await community(w)
  const [busy, next] = [await contributor(c), await contributor(c)]
  const id = await posts(c, busy, 1_000, "4")
  await posts(c, next, 1, "5")
  const free = await measured(() => one.listContributors(reader(c), { scope: "public", language: "en" }))
  expect(unwrap(free.result).items.map(item => item.contributorId)).toEqual([busy, next])
  expect(free.decisions).toBe(3)

  const by = reader(c)
  for (let n = 1; n <= 1_000; n++) w.world.policy.denyPost(c.org.id, `actor:${by.actor.id}`, "publication.read", id(n))
  const { cursor } = unwrap(await one.listContributors(by, { scope: "public", language: "en" }))
  expect(opened(cursor!).p).toBe(id(10))
  const rest = async () => (await follow(at => one.listContributors(by, { scope: "public", language: "en", cursor: at ?? cursor }))).flat().map(item => item.contributorId)
  // The position itself disappears, and 190 refused publications are enough to walk to the end.
  await w.world.db.fresh(`SET session_replication_role = replica; DELETE FROM scriptum_publications WHERE post_id = '${id(10)}' OR (post_id > '${id(200)}' AND post_id <= '${id(1_000)}')`)
  expect(await rest()).toEqual([next])
  await w.world.db.fresh("SET session_replication_role = replica; DELETE FROM scriptum_publications WHERE post_id::text LIKE '40000000%'")
  expect(await rest()).toEqual([next])
  unwrap(await one.eraseContributor(c.editor, { contributorId: busy, confirm: true }))
  expect(await rest()).toEqual([next])
})

it("M03: a profile by slug asks about 100 publications at most; the listing still reaches it", async () => {
  const c = await community(w)
  const contributorId = await contributor(c, { slug: "busy" })
  const id = await posts(c, contributorId, 101, "6")
  const by = reader(c)
  for (let n = 1; n <= 99; n++) w.world.policy.denyPost(c.org.id, `actor:${by.actor.id}`, "publication.read", id(n))
  expect(unwrap(await one.getContributor(by, { slug: "busy", language: "en" }))).toMatchObject({ contributorId })
  w.world.policy.denyPost(c.org.id, `actor:${by.actor.id}`, "publication.read", id(100))
  const { result, decisions } = await measured(() => one.getContributor(by, { slug: "busy", language: "en" }))
  expect([code(result), decisions]).toEqual(["not_found", 101])
  expect((await follow(cursor => one.listContributors(by, { scope: "public", language: "en", cursor }))).flat()).toMatchObject([{ contributorId }])
})

it("M03: pages follow the creation, exact to the microsecond, whatever happens to the slugs, and cursors are bound", async () => {
  const c = await community(w)
  const people = []
  for (let n = 0; n < 5; n++) people.push(await contributor(c, { slug: `p-${n}` }))
  await w.world.db.fresh(`UPDATE scriptum_contributors SET created_at = timestamptz '2026-01-01 00:00:00.5Z' + n * interval '1 microsecond' FROM unnest($1::uuid[]) WITH ORDINALITY AS o (person, n) WHERE id = person`, [people])
  const by = c.person(["contributor.read"])
  const seen: string[] = []
  let cursor: string | null = null
  for (let turn = 0; ; turn++) {
    const page: { items: { contributorId: string }[]; cursor: string | null } = unwrap(await one.listContributors(by, { language: "en", limit: 2, cursor }))
    seen.push(...page.items.map(item => item.contributorId))
    if (turn === 0) for (const [index, slug] of [[0, "z"], [3, "a"]] as const) unwrap(await one.updateContributor(c.editor, { contributorId: people[index]!, expectedVersion: 1, slug }))
    if (!page.cursor) break
    cursor = page.cursor
  }
  expect(seen).toEqual(people)
  const first = unwrap(await one.listContributors(by, { language: "en", limit: 2 })).cursor!
  const other = await community(w)
  for (const attempt of [
    one.listContributors(by, { language: "pt-BR", cursor: first }), one.listContributors(c.editor, { language: "en", scope: "public", cursor: first }),
    one.listContributors(other.editor, { language: "en", cursor: first }), one.listContributors(by, { language: "en", cursor: forged({ ...opened(first), p: "x" }) }),
  ]) expect(code(await attempt as never)).toBe("invalid_input")
})

/** Host that keeps pages in a cache, knows the slugs of its contributors and only hears about changes from the events. */
function host(c: Community) {
  const cache = new Map<string, unknown>()
  const slugs = new Map<string, string>()
  let cursor: string | null = null
  const by = c.person(["publication.read"], ["en", "pt-BR", "es"])
  const page = async (postId: string, language: string) => {
    const key = `page:${postId}:${language}`
    if (!cache.has(key)) cache.set(key, unwrap(await one.getPublished(by, { postId, language })).credits)
    return cache.get(key)
  }
  const profile = async (contributorId: string, slug: string, language: string) => {
    slugs.set(contributorId, slug)
    const key = `profile:${slug}:${language}`
    if (!cache.has(key)) { const result = await one.getContributor(by, { slug, language }); cache.set(key, result.ok ? result.value : null) }
    return cache.get(key)
  }
  return {
    cache, slugs, page, profile,
    /** Consumes the log in small pages; the map entry goes away only with the last event of the contributor. */
    async sync(limit = 2) {
      const missing: string[] = []
      for (;;) {
        const read: { events: { type: string; postId: string | null; data: Record<string, unknown> }[]; cursor: string } = unwrap(await one.listEvents({ organizationId: c.org.id, after: cursor, limit }))
        for (const { type, postId, data } of read.events) {
          const contributorId = data.contributorId as string
          if (type.startsWith("contributor.") && type !== "contributor.created" && slugs.size > 0 && !slugs.has(contributorId)) missing.push(type)
          if (type.startsWith("contributor.")) for (const key of [...cache.keys()]) if (key.startsWith(`profile:${slugs.get(contributorId)}:`)) cache.delete(key)
          if (type.startsWith("contributor.credits_") || type === "publication.published") cache.delete(`page:${postId}:${data.language}`)
          if (type === "contributor.erased") slugs.delete(contributorId)
        }
        cursor = read.cursor
        if (read.events.length === 0) return missing
      }
    },
  }
}

it("M03: a new name, slug or bio reaches every page that shows it, in every language, disabled ones included, and only then", async () => {
  const c = await community(w)
  const contributorId = await contributor(c, { slug: "old", language: "en", bio: "Old bio" })
  const [en, es] = [await credited(c, contributorId), await credited(c, contributorId, "es")]
  const cached = host(c)
  await cached.sync()
  expect(await cached.page(en.postId, "en")).toMatchObject([{ name: "Ana Souza", bio: "Old bio" }])
  expect(await cached.page(es.postId, "es")).toMatchObject([{ name: "Ana Souza", bio: null }])
  await cached.profile(contributorId, "old", "en")
  const changes = async (since: number) => (await eventsOf(w, c.org.id, "contributor.")).slice(since).map(({ type, postId, data }) => [type, postId, data.language])
  // An instance that no longer enables Spanish still announces the Spanish page.
  const { createScriptum } = await import("../src/index.ts")
  const { createPostgresStore } = await import("../src/postgres/index.ts")
  const { blocks } = await import("./support/world.ts")
  const narrow = createScriptum({ store: createPostgresStore({ pool: w.world.db.pool() }), policy: w.world.policy, blocks, languages: ["en"], community: { credits: { enabled: true } } })
  let since = (await eventsOf(w, c.org.id, "contributor.")).length
  unwrap(await narrow.updateContributor(c.editor, { contributorId, expectedVersion: 1, name: "New" }))
  expect((await changes(since)).sort()).toEqual([["contributor.credits_changed", en.postId, "en"], ["contributor.credits_changed", es.postId, "es"], ["contributor.updated", null, undefined]].sort())
  await cached.sync()
  expect(await cached.page(en.postId, "en")).toMatchObject([{ name: "New" }])
  expect(await cached.page(es.postId, "es")).toMatchObject([{ name: "New" }])
  since = (await eventsOf(w, c.org.id, "contributor.")).length
  unwrap(await one.updateContributor(c.editor, { contributorId, expectedVersion: 2, slug: "new", actorId: "someone" }))
  unwrap(await one.localizeContributor(c.editor, { contributorId, language: "en", bio: "New bio" }))
  unwrap(await one.updateContributor(c.editor, { contributorId, expectedVersion: 3, name: "New", actorId: null }))
  expect((await changes(since)).map(([type, postId]) => [type, postId])).toEqual([
    ["contributor.updated", null], ...[en.postId, es.postId].sort().map(postId => ["contributor.credits_changed", postId]), ["contributor.localized", null], ["contributor.credits_changed", en.postId], ["contributor.updated", null],
  ])
  await cached.profile(contributorId, "old", "en")
  await cached.sync()
  expect(cached.cache.has("profile:old:en")).toBe(false)
  expect(await cached.page(en.postId, "en")).toMatchObject([{ slug: "new", bio: "New bio" }])
  expect(JSON.stringify(await eventsOf(w, c.org.id))).not.toMatch(/Old bio|New bio|Ana Souza|"old"|"new"/)
})

it("M03: an erasure announces every page over several pages of the log and ends with its own event, so no cache keeps the name", async () => {
  const c = await community(w)
  const avatarMediaKey = await mediaKey(c)
  const contributorId = await contributor(c, { slug: "gone", avatarMediaKey })
  const pages = []
  for (const language of ["en", "pt-BR", "es", "en", "es"]) pages.push({ ...await credited(c, contributorId, language), language })
  const cached = host(c)
  await cached.sync()
  for (const { postId, language } of pages) expect(await cached.page(postId, language)).toMatchObject([{ name: "Ana Souza" }])
  await cached.profile(contributorId, "gone", "en")
  const since = (await eventsOf(w, c.org.id)).length
  unwrap(await one.eraseContributor(c.editor, { contributorId, confirm: true }))
  await contributor(c) // another transaction right after it
  const types = (await eventsOf(w, c.org.id)).slice(since).map(event => event.type)
  expect(types).toEqual(["contributor.media_removed", ...Array(5).fill("contributor.credits_removed"), "contributor.erased", "contributor.created"])
  expect((await cached.sync()).filter(type => type !== "contributor.created")).toEqual([])
  expect(cached.slugs.size).toBe(0)
  expect(JSON.stringify([...cached.cache])).not.toMatch(/Ana|gone/)
  for (const { postId, language } of pages) expect(await cached.page(postId, language)).toEqual([])
  expect(code(await one.updateContributor(c.editor, { contributorId, expectedVersion: 1 }))).toBe("conflict")
})

it("M03: a media key counts while anything alive names it, whoever may see that, and the usage view says when it is incomplete", async () => {
  const c = await community(w)
  const org = c.org.id
  const referenced = async (key: string) => unwrap(await one.isMediaReferenced({ organizationId: org, key })).referenced
  const [unused, avatar, image] = [await mediaKey(c), await mediaKey(c), await mediaKey(c)]
  expect([await referenced(unused), await referenced("img/unknown")]).toEqual([false, false])
  expect(code(await one.isMediaReferenced({ organizationId: org, key: "a b" }))).toBe("invalid_input")
  const [a, b] = [await contributor(c, { avatarMediaKey: avatar }), await contributor(c, { avatarMediaKey: avatar })]
  unwrap(await one.archiveContributor(c.editor, { contributorId: b }))
  await c.publish({ seo: { imageMediaKey: image } }, "es")
  expect([await referenced(avatar), await referenced(image)]).toEqual([true, true])

  const usage = async (actions: Parameters<typeof c.person>[0], languages: string[]) => {
    const by = c.person(actions, languages)
    w.world.policy.grant(org, `actor:${by.actor.id}`, ["media.read"], ["*"])
    return unwrap(await one.getMediaUsage(by, { key: avatar }))
  }
  expect(await usage(["contributor.read"], ["*"])).toEqual({ key: avatar, revisions: [], publications: [], contributorsVisible: true, contributors: [{ contributorId: a, state: "active" }, { contributorId: b, state: "archived" }].sort((x, y) => x.contributorId < y.contributorId ? -1 : 1) })
  expect(await usage(["contributor.read"], ["en"])).toEqual({ key: avatar, revisions: [], publications: [], contributors: [], contributorsVisible: false })
  expect(code(await one.getMediaUsage(c.person([]), { key: avatar }))).toBe("access_denied")

  expect(unwrap(await one.eraseContributor(c.editor, { contributorId: a, confirm: true })).removedMediaKey).toBe(avatar)
  expect(await referenced(avatar)).toBe(true)
  unwrap(await one.eraseContributor(c.editor, { contributorId: b, confirm: true }))
  expect(await referenced(avatar)).toBe(false)
})

it("M03: a media key also counts inside proposals, runs, approvals and schedules until their content is erased, by whole value only", async () => {
  const c = await community(w)
  const org = c.org.id
  const referenced = async (key: string) => unwrap(await one.isMediaReferenced({ organizationId: org, key })).referenced
  const run = async (sql: string, values: unknown[] = []) => { const client = await w.world.db.pool().connect(); try { await client.query("SET session_replication_role = replica"); return await client.query(sql, values) } finally { client.release() } }
  const proposal = (mediaKeys: string | null, result: unknown) => run(`INSERT INTO scriptum_proposals (organization_id, id, operation_id, post_id, source_language, source_revision_id, target_language, agent_version, executor_id, state, media_keys, result, usage)
    VALUES ($1, gen_random_uuid(), gen_random_uuid(), $2, 'en', gen_random_uuid(), 'es', 'v', 'w', 'rejected', $3, $4, '{}')`, [org, c.postId, mediaKeys, JSON.stringify(result)])
  await proposal(null, { document: { blocks: [{ text: "see img/part of a text", deep: [{ key: "img/legacy-document" }] }] }, metadata: { a: { b: "img/legacy-metadata" } }, seo: { imageMediaKey: "img/legacy-seo" } })
  await proposal('["img/recorded"]', { document: "img/not-tracked" })
  await proposal("[]", { document: "img/not-tracked" })
  for (const key of ["img/legacy-document", "img/legacy-metadata", "img/legacy-seo", "img/recorded"]) expect(await referenced(key), key).toBe(true)
  for (const key of ["img/part", "img/not-tracked", "img/legacy"]) expect(await referenced(key), key).toBe(false)

  for (const state of ["queued", "running", "succeeded", "failed", "cancelled"]) {
    const key = `img/run-${state}`
    await run(`INSERT INTO scriptum_runs (organization_id, id, intent_id, intent_payload_hash, delegator_id, agent_id, agent_version_id, agent_version, capability, limits, state, task_kind, post_id, target_language, read_languages, task_input)
      VALUES ($1, gen_random_uuid(), $2, 'h', 'a', gen_random_uuid(), gen_random_uuid(), '1', '{}', '{}', $3, 'revision', $4, 'en', ARRAY['en'], $5)`, [org, key, state, c.postId, JSON.stringify({ input: { images: [key] } })])
    expect(await referenced(key), key).toBe(true)
    await run("UPDATE scriptum_runs SET task_input = NULL WHERE organization_id = $1 AND intent_id = $2", [org, key])
    expect(await referenced(key), key).toBe(false)
  }
  for (const state of ["pending", "approved", "denied", "expired", "cancelled"]) {
    const key = `img/approval-${state}`
    await run(`INSERT INTO scriptum_approvals (organization_id, id, run_id, tool_call_id, tool, effect, arguments, state) VALUES ($1, gen_random_uuid(), gen_random_uuid(), $2, 'host:a', 'external', $3, $4)`, [org, key, JSON.stringify({ file: key }), state])
    expect(await referenced(key), key).toBe(true)
    await run("UPDATE scriptum_approvals SET arguments = NULL WHERE organization_id = $1 AND tool_call_id = $2", [org, key])
    expect(await referenced(key), key).toBe(false)
  }
  for (const state of ["active", "suspended"]) {
    const key = `img/schedule-${state}`
    await run(`INSERT INTO scriptum_agent_schedules (organization_id, id, agent_id, agent_version_id, owner_id, task_input, task_kind, post_id, target_language, read_languages, interval_minutes, anchor_at, start_at, limits, state)
      VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), $2, $3, 'revision', $4, 'en', ARRAY['en'], 60, now(), now(), '{}', $5)`, [org, key, JSON.stringify({ input: key }), c.postId, state])
    expect(await referenced(key), key).toBe(true)
    await run("UPDATE scriptum_agent_schedules SET state = 'cancelled', task_input = NULL WHERE organization_id = $1 AND owner_id = $2", [org, key])
    expect(await referenced(key), key).toBe(false)
  }
  // The limit of host documents: only the SEO image is tracked.
  const [seo, body] = [await mediaKey(c), await mediaKey(c)]
  await c.publish({ seo: { imageMediaKey: seo }, metadata: { cover: body } })
  expect([await referenced(seo), await referenced(body)]).toEqual([true, false])
})

it.each(["localize", "update", "archive"] as const)("M03: %s and the erasure of the same contributor have one order, and no bio survives", async command => {
  for (const first of ["change", "erasure"] as const) {
    const c = await community(w)
    const contributorId = await contributor(c)
    const change = (service: Service) => command === "localize" ? service.localizeContributor(c.editor, { contributorId, language: "en", bio: "Hi" })
      : command === "update" ? service.updateContributor(c.editor, { contributorId, expectedVersion: 1, name: "Other" }) : service.archiveContributor(c.editor, { contributorId })
    const erase = (service: Service) => service.eraseContributor(c.editor, { contributorId, confirm: true })
    // Both read the contributor before either has the lock.
    const paused = hold(w, "insertEvents", 0)
    const entered = hold(w, "lockContributors", 0)
    const winner = first === "change" ? change(one) : erase(one)
    await entered.arrived
    entered.release()
    if (command !== "archive" || first === "erasure") await paused.arrived
    const loser = first === "change" ? erase(two) : change(two)
    if (command !== "archive" || first === "erasure") await untilBlocked(w)
    paused.release()
    expect((await winner).ok).toBe(true)
    if (first === "change") expect((await loser).ok).toBe(true)
    else expect(code(await loser as never)).toBe("conflict")
    expect(await w.world.db.fresh("SELECT name, (SELECT count(*)::int FROM scriptum_contributor_bios b WHERE b.contributor_id = c.id) AS bios FROM scriptum_contributors c WHERE id = $1", [contributorId])).toEqual([{ name: null, bios: 0 }])
  }
})

it.each(["publish", "runDuePublications", "runDuePublicationsDetailed"] as const)("M03: %s of a credited revision crosses a rename and an erasure without leaving an old name in a cache", async command => {
  for (const change of ["rename", "erase"] as const) for (const first of ["publication", "change"] as const) {
    const c = await community(w)
    const contributorId = await contributor(c, { slug: "ana" })
    const { postId, revisionId } = unwrap(await one.createPost(c.editor, { language: "en", ...content("Late", `late-${randomUUID()}`), credits: [{ contributorId, role: "author" }] }))
    const ref: PublishInput = { postId, language: "en", revisionId, expectedPublishedRevisionId: null }
    unwrap(await one.submitForReview(c.editor, { postId, language: "en", revisionId }))
    unwrap(await one.approve(c.editor, { postId, language: "en", revisionId }))
    if (command !== "publish") {
      unwrap(await one.schedulePublication(c.editor, { ...ref, publishAt: new Date(Date.now() + 60_000).toISOString() }))
      await w.world.db.fresh("UPDATE scriptum_schedules SET publish_at = now() - interval '1 minute' WHERE organization_id = $1", [c.org.id])
    }
    const publish = async (service: Service & { runDuePublicationsDetailed?: unknown }) => {
      if (command === "publish") return unwrap(await service.publish(c.editor, ref))
      if (command === "runDuePublications") return expect(unwrap(await service.runDuePublications({ limit: 100 })).executed).toBe(1)
      const detailed = service as unknown as { runDuePublicationsDetailed(input: unknown): Promise<{ ok: true; value: { executed: number } }> }
      return expect(unwrap(await detailed.runDuePublicationsDetailed({ limit: 100, rotation: { cursor: null } })).executed).toBe(1)
    }
    const alter = async (service: Service) => { unwrap(change === "rename" ? await service.updateContributor(c.editor, { contributorId, expectedVersion: 1, name: "Renamed" }) : await service.eraseContributor(c.editor, { contributorId, confirm: true }) as never) }
    const cached = host(c)
    await cached.sync()
    const paused = first === "publication" ? hold(w, "insertEvent", 0) : hold(w, "insertEvents", 0)
    const winner = first === "publication" ? publish(one) : alter(one)
    await paused.arrived
    const loser = first === "publication" ? alter(two) : publish(two)
    await untilBlocked(w)
    paused.release()
    await Promise.all([winner, loser])
    const events = (await eventsOf(w, c.org.id)).filter(event => event.postId === postId).map(event => event.type)
    const announced = change === "rename" ? "contributor.credits_changed" : "contributor.credits_removed"
    expect(events.includes(announced)).toBe(first === "publication")
    await cached.sync()
    expect(await cached.page(postId, "en")).toEqual(change === "rename" ? [expect.objectContaining({ name: "Renamed" })] : [])
  }
})

it("M03: a republication without the credit takes the profile out of the public reads, and a draft alone does not", async () => {
  const c = await community(w)
  const contributorId = await contributor(c, { slug: "ana" })
  const { postId, revisionId } = await credited(c, contributorId)
  const { revisionId: next } = unwrap(await one.saveDraft(c.editor, { postId, language: "en", expectedRevisionId: revisionId, ...content("Next", `next-${randomUUID()}`) }))
  expect(unwrap(await one.getContributor(reader(c), { slug: "ana", language: "en" })).contributorId).toBe(contributorId)
  const listed = async () => unwrap(await one.listContributors(reader(c), { scope: "public", language: "en" })).items.map(item => item.contributorId)
  expect(await listed()).toEqual([contributorId])
  await publishRevision(one, c.editor, { postId, language: "en", revisionId: next }, revisionId)
  expect(code(await one.getContributor(reader(c), { slug: "ana", language: "en" }))).toBe("not_found")
  // Only the current publication counts: the older revision still has the credit.
  expect(await listed()).toEqual([])
})
