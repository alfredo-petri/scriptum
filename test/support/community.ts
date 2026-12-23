import { randomUUID } from "node:crypto"
import { expect } from "vitest"
import type { CommunityRunner, CommunitySettings, Content, Context, PolicyAction, Result, Scriptum } from "../../src/index.ts"
import { content, createWorld, organization, unwrap, type Organization, type World, type WorldOptions } from "./world.ts"

export type Service = Scriptum & CommunityRunner
export type Value<K extends keyof CommunityRunner> = CommunityRunner[K] extends (...args: never[]) => Promise<Result<infer T>> ? T : never

export interface CommunityWorld {
  world: World
  services: Service[]
  /** Settings that the port answers for an organization; a function runs instead, for example to reject. */
  settings: Map<string, CommunitySettings | (() => unknown)>
  /** Organizations that the settings port was asked about. */
  asked: string[]
  media: Map<string, { mimeType: string; bytes: number }>
  close(): Promise<void>
}

const languages = ["en", "pt-BR", "es"]
export async function createCommunityWorld(options: { instances?: number; extra?: WorldOptions } = {}): Promise<CommunityWorld> {
  const settings: CommunityWorld["settings"] = new Map()
  const asked: string[] = []
  const media: CommunityWorld["media"] = new Map()
  const world = await createWorld(options.instances ?? 2, {
    community: { credits: { enabled: true } },
    communitySettings: {
      async get({ organizationId }: { organizationId: string }) {
        asked.push(organizationId)
        const found = settings.get(organizationId)
        return typeof found === "function" ? found() : found ?? null
      },
    },
    media: { stat: ({ key }: { key: string }) => media.get(key) ?? null },
    ...options.extra,
  })
  return { world, services: world.instances as Service[], settings, asked, media, close: () => world.close() }
}

export const readerActions: PolicyAction[] = ["publication.read", "comment.create", "comment.read", "comment.report", "comment.withdraw", "comment.read.own"]

export interface Community {
  org: Organization
  editor: Context
  /** Post published in English and in Brazilian Portuguese. */
  postId: string
  revisions: { en: string; "pt-BR": string }
  /** A person of the organization with the actions of a reader, or the given ones, in every language. */
  person(actions?: PolicyAction[], languages?: string[], id?: string): Context
  moderator(languages?: string[]): Context
  publish(content?: Partial<Content>, language?: string): Promise<{ postId: string; revisionId: string }>
  comment(by: Context, input?: Partial<Parameters<CommunityRunner["createComment"]>[1]>): Promise<Value<"createComment">>
  /** A comment that its author could publish at once. */
  approved(by?: Context, input?: Partial<Parameters<CommunityRunner["createComment"]>[1]>): Promise<string>
}

export async function publishRevision(service: Scriptum, ctx: Context, ref: { postId: string; language: string; revisionId: string }, previous: string | null = null) {
  unwrap(await service.submitForReview(ctx, ref))
  unwrap(await service.approve(ctx, ref))
  unwrap(await service.publish(ctx, { ...ref, expectedPublishedRevisionId: previous }))
}

export async function community(w: CommunityWorld): Promise<Community> {
  const service = w.services[0]!
  const { policy } = w.world
  const org = organization(w.world)
  const { editor } = org
  policy.grant(org.id, `actor:${editor.actor.id}`, ["contributor.manage", "contributor.read", "publication.unpublish", "publication.schedule", "media.register", "media.read"], [...languages, "*"])
  const person: Community["person"] = (actions = readerActions, where = languages, id = `reader-${randomUUID()}`) => {
    policy.grant(org.id, `actor:${id}`, actions, where)
    return { organizationId: org.id, actor: { id, kind: "human" } }
  }
  const publish: Community["publish"] = async (fields = {}, language = "en") => {
    const slug = `post-${randomUUID()}`
    const { postId, revisionId } = unwrap(await service.createPost(editor, { language, ...content("Post", slug), ...fields }))
    await publishRevision(service, editor, { postId, language, revisionId })
    return { postId, revisionId }
  }
  const { postId, revisionId } = await publish()
  const { revisionId: translated } = unwrap(await service.saveDraft(editor, { postId, language: "pt-BR", expectedRevisionId: null, ...content("Filas", `filas-${randomUUID()}`) }))
  await publishRevision(service, editor, { postId, language: "pt-BR", revisionId: translated })
  const comment: Community["comment"] = async (by, input = {}) =>
    unwrap(await service.createComment(by, { postId, language: "en", requestId: randomUUID(), body: "Nice post", displayName: "Leo", ...input }))
  return {
    org, editor, postId, revisions: { en: revisionId, "pt-BR": translated }, person, publish, comment,
    moderator: (where = languages) => person(["comment.moderate"], where, `moderator-${randomUUID()}`),
    approved: async (by, input) => {
      const created = await comment(by ?? person([...readerActions, "comment.publish"]), input)
      expect(created.state).toBe("approved")
      return created.commentId
    },
  }
}

export const refusal = (result: Result<unknown>) => {
  if (result.ok) throw new Error(`Expected a refusal, got ${JSON.stringify(result.value)}`)
  return result.error
}
export const code = (result: Result<unknown>) => refusal(result).code
export const paths = (result: Result<unknown>) => (refusal(result).issues ?? []).map(({ path }) => path)

/** Stops an instance before a store primitive until released; `about` picks the call by a test on its arguments. */
export function hold(w: { world: World }, method: string, instance: number, about: (args: unknown[]) => boolean = () => true) {
  const arrived = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const previous = w.world.before
  let used = false
  w.world.before = async (name, current, args) => {
    await previous?.(name, current, args)
    if (used || name !== method || current !== instance || !about(args)) return
    used = true
    arrived.resolve()
    await gate.promise
  }
  return { arrived: arrived.promise, release: () => gate.resolve() }
}

export async function untilBlocked(w: { world: World }, count = 1) {
  await expect.poll(async () => (await w.world.db.fresh<{ n: number }>(
    "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"))[0]!.n, { timeout: 15_000, interval: 5 }).toBeGreaterThanOrEqual(count)
}

export const eventsOf = async (w: CommunityWorld, org: string, prefix = "") =>
  unwrap(await w.services[0]!.listEvents({ organizationId: org, after: null, limit: 100 })).events.filter(event => event.type.startsWith(prefix))
export const rowOf = async (w: CommunityWorld, commentId: string) =>
  (await w.world.db.fresh<Record<string, unknown>>("SELECT * FROM scriptum_comments WHERE id = $1", [commentId]))[0]!
export const count = async (w: CommunityWorld, table: string, org: string) =>
  (await w.world.db.fresh<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE organization_id = $1`, [org]))[0]!.n

/** Decoded body of a cursor. */
export const opened = (cursor: string) => JSON.parse(Buffer.from(cursor.slice(3), "base64url").toString("utf8")) as Record<string, unknown>
export const forged = (body: unknown) => `c1.${Buffer.from(JSON.stringify(body)).toString("base64url")}`
/** Follows a listing until `cursor: null`. */
export async function follow<T>(read: (cursor: string | null) => Promise<Result<{ items: T[]; cursor: string | null }>>) {
  const pages: T[][] = []
  for (let cursor: string | null = null; ;) {
    const page: { items: T[]; cursor: string | null } = unwrap(await read(cursor))
    pages.push(page.items)
    if (!page.cursor) return pages
    if (pages.length > 2_000) throw new Error("The listing never ends")
    cursor = page.cursor
  }
}

/** Runs `work` and fails if the policy is ever asked while a transaction of this database waits for the application. */
export async function outsideTransactions<T>(w: CommunityWorld, work: () => Promise<T>): Promise<T> {
  const { policy } = w.world
  const authorize = policy.authorize.bind(policy)
  const open: string[] = []
  policy.authorize = (async (request: Parameters<typeof authorize>[0]) => {
    const [row] = await w.world.db.fresh<{ n: number }>("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'")
    if (row!.n > 0) open.push(request.action)
    return authorize(request)
  }) as unknown as typeof policy.authorize
  try { return await work() } finally { policy.authorize = authorize; expect(open).toEqual([]) }
}
