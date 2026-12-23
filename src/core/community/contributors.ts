import { randomUUID } from "node:crypto"
import type { Check, Meter } from "../command.ts"
import { fail, unsupported } from "../failure.ts"
import type { DomainEvent } from "../store.ts"
import { ANY_LANGUAGE, type Context, type Issue } from "../types.ts"
import { decodePosition, encodePosition, type Position } from "./cursors.ts"
import { policyTools, RETRY, type CommunityDependencies } from "./dependencies.ts"
import { lengthIssues } from "./settings.ts"
import type { CommunityRunner, CommunityStoreTransaction, ContributorRecord } from "./types.ts"

type Commands = Pick<CommunityRunner, "createContributor" | "updateContributor" | "localizeContributor" | "archiveContributor" | "eraseContributor"
  | "listContributors" | "getContributor" | "isMediaReferenced">
/** Publications asked about, one by one, before a profile by slug is taken as unreadable. */
const PROFILE_POSTS = 100

export function createContributorCommands(deps: CommunityDependencies): Commands {
  const { input, command, parse, human, undelegated, actor, rules } = deps
  const { transaction, allows, versioned, authorized } = policyTools(deps)
  const gate = () => { if (!deps.enabled) throw unsupported("The community is off in this instance") }
  const manage = (ctx: Context, language: string): Check => ({ principal: actor(ctx), action: "contributor.manage", language })
  const effective = (issues: Issue[]) => { if (issues.length > 0) fail("invalid_input", "Invalid input", issues) }
  const changed = (contributorId: string, type: string, data: DomainEvent["data"] = {}): DomainEvent => ({ type, postId: null, data: { contributorId, ...data } })

  async function verifyAvatar(tx: CommunityStoreTransaction, org: string, key: string | null | undefined) {
    if (key == null) return
    const [media] = await tx.getMedia(org, [key])
    const refuse = (message: string) => fail("invalid_input", "Invalid avatar", [{ path: "avatarMediaKey", message }])
    if (!media) refuse("Media key is not registered")
    else if (!deps.accepts(deps.avatarImageTypes, media.mimeType)) refuse(`Unaccepted type ${media.mimeType}`)
  }
  /** One event per current publication that shows the contributor, whatever its language, so no cache keeps the old profile. */
  const creditEvents = async (tx: CommunityStoreTransaction, org: string, type: string, contributorId: string, language: string | null) =>
    (await tx.listContributorPublishedPostIds(org, contributorId, language)).map((publication): DomainEvent =>
      ({ type, postId: publication.postId, data: { contributorId, postId: publication.postId, language: publication.language } }))

  /** Finds a contributor, takes the lock of the organization and reads it again, since another command may have erased it. */
  async function locked(tx: CommunityStoreTransaction, org: string, contributorId: string, before?: () => Promise<void>) {
    if (!(await tx.getContributor(org, contributorId))) return fail("not_found", "Contributor not found")
    await before?.()
    await tx.lockContributors(org, "exclusive")
    const contributor = (await tx.getContributor(org, contributorId))!
    return contributor.state === "erased" ? fail("conflict", "The contributor was erased") : contributor
  }
  const patchOf = ({ name, slug, actorId, avatarMediaKey, state, createdBy }: ContributorRecord) => ({ name, slug, actorId, avatarMediaKey, state, createdBy })

  const publicView = (row: ContributorRecord & { bio: string | null }) =>
    ({ contributorId: row.contributorId, name: row.name!, slug: row.slug!, avatarMediaKey: row.avatarMediaKey, bio: row.bio })
  const editorialView = (row: ContributorRecord & { bio: string | null }) =>
    ({ ...publicView(row), state: row.state as "active" | "archived", version: row.version, actorId: row.actorId })

  async function listEditorial(ctx: Context, meter: Meter, language: string, after: Position | null, limit: number) {
    const rows = await authorized(ctx, meter, [{ principal: actor(ctx), action: "contributor.read", language }], tx => tx.listContributors(ctx.organizationId, {
      scope: "editorial", language, limit: limit + 1, after: after && { createdAtKey: after.key, contributorId: after.id, postId: null },
    }))
    const items = rows.slice(0, limit)
    const last = rows.length > limit ? items.at(-1)! : null
    return { items: items.map(editorialView), next: last && { key: last.createdAtKey, id: last.contributorId } }
  }

  /**
   * One read of contributors with a few candidate publications each, and one decision per candidate until the first that the
   * actor may read. A contributor whose candidates were all refused, with others left, ends the call inside it.
   */
  const listPublic = (ctx: Context, meter: Meter, language: string, after: Position | null, limit: number) => versioned(ctx, meter, async version => {
    const org = ctx.organizationId
    const check = { principal: actor(ctx), action: "publication.read" as const, language }
    if (!(await allows(ctx, version, [check]))) return fail("access_denied", "Access denied")
    const rows = await transaction(async tx => await tx.lockPolicyVersion(org) === version ? tx.listContributors(org, {
      scope: "public", language, limit, after: after && { createdAtKey: after.key, contributorId: after.id, postId: after.post ?? null },
    }) : RETRY)
    if (rows === RETRY) return RETRY
    const decisions = new Map<string, boolean>()
    const readable = async (postId: string) => {
      if (!decisions.has(postId)) decisions.set(postId, await allows(ctx, version, [{ ...check, postId }]))
      return decisions.get(postId)!
    }
    const items = []
    let next: Position | null = null
    for (const row of rows) {
      let visible = false
      for (const postId of row.postIds) if (visible = await readable(postId)) break
      next = { key: row.createdAtKey, id: row.contributorId }
      if (visible) items.push(publicView(row))
      else if (row.hasMorePosts) return { items, next: { ...next, post: row.postIds.at(-1)! } }
    }
    return { items, next: rows.length === limit ? next : null }
  })

  const listContributors = (ctx: Context, raw: unknown) => command("listContributors", ctx, async meter => {
    const { language, scope, cursor, limit } = parse(input.listContributors, raw)
    const bound = [ctx.organizationId, scope, language]
    const after = decodePosition("contributors", bound, cursor)
    undelegated(ctx)
    gate()
    await rules(ctx.organizationId)
    const page = scope === "public" ? await listPublic(ctx, meter, language, after, limit) : await listEditorial(ctx, meter, language, after, limit)
    return { items: page.items, cursor: page.next && encodePosition("contributors", bound, page.next) }
  })

  const getContributor = (ctx: Context, raw: unknown) => command("getContributor", ctx, async meter => {
    const lookup = parse(input.getContributor, raw)
    undelegated(ctx)
    gate()
    const org = ctx.organizationId
    await rules(org)
    const { language } = lookup
    const notFound = () => fail("not_found", "Contributor not found")
    const profile = async (tx: CommunityStoreTransaction, found: ContributorRecord | null) =>
      !found || found.state === "erased" ? null : { ...found, bio: await tx.getContributorBio(org, found.contributorId, language) }
    if ("contributorId" in lookup) {
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "contributor.read", language }], async tx =>
        editorialView(await profile(tx, await tx.getContributor(org, lookup.contributorId)) ?? notFound()))
    }
    return versioned(ctx, meter, async version => {
      const check = { principal: actor(ctx), action: "publication.read" as const, language }
      if (!(await allows(ctx, version, [check]))) return fail("access_denied", "Access denied")
      const found = await transaction(async tx => {
        if (await tx.lockPolicyVersion(org) !== version) return RETRY
        const row = await profile(tx, await tx.findContributorBySlug(org, lookup.slug))
        return row && { row, posts: await tx.listContributorPublishedPostIds(org, row.contributorId, language, PROFILE_POSTS) }
      })
      if (found === RETRY) return RETRY
      for (const { postId } of found?.posts ?? []) if (await allows(ctx, version, [{ ...check, postId }])) return publicView(found!.row)
      return notFound()
    })
  })

  return {
    createContributor: (ctx, raw) => command("createContributor", ctx, async meter => {
      const data = parse(input.createContributor, raw)
      human(ctx)
      gate()
      const org = ctx.organizationId
      effective(lengthIssues(await rules(org), [{ path: "name", value: data.name, limit: "contributorName" }, { path: "bio", value: data.bio, limit: "contributorBio" }]))
      const { language, bio } = data
      return authorized(ctx, meter, [manage(ctx, ANY_LANGUAGE), ...(language === undefined ? [] : [manage(ctx, language)])], async tx => {
        await verifyAvatar(tx, org, data.avatarMediaKey)
        await tx.lockContributors(org, "exclusive")
        const contributorId = randomUUID()
        const created = await tx.insertContributor(org, {
          contributorId, name: data.name, slug: data.slug, actorId: data.actorId ?? null, avatarMediaKey: data.avatarMediaKey ?? null, state: "active", version: 1, createdBy: ctx.actor.id,
        })
        if (!created) fail("conflict", "The slug or the actor already belongs to another contributor")
        if (language !== undefined) await tx.setContributorBio(org, contributorId, language, bio!)
        await tx.insertEvents(org, [changed(contributorId, "contributor.created"), ...(language === undefined ? [] : [changed(contributorId, "contributor.localized", { language })])])
        return { contributorId, version: 1 }
      })
    }),

    updateContributor: (ctx, raw) => command("updateContributor", ctx, async meter => {
      const { contributorId, expectedVersion, ...fields } = parse(input.updateContributor, raw)
      human(ctx)
      gate()
      const org = ctx.organizationId
      effective(lengthIssues(await rules(org), [{ path: "name", value: fields.name, limit: "contributorName" }]))
      return authorized(ctx, meter, [manage(ctx, ANY_LANGUAGE)], async tx => {
        const before = await locked(tx, org, contributorId, () => verifyAvatar(tx, org, fields.avatarMediaKey))
        const after = {
          ...patchOf(before), ...(fields.name === undefined ? {} : { name: fields.name }), ...(fields.slug === undefined ? {} : { slug: fields.slug }),
          ...(fields.actorId === undefined ? {} : { actorId: fields.actorId }), ...(fields.avatarMediaKey === undefined ? {} : { avatarMediaKey: fields.avatarMediaKey }),
        }
        if (before.version !== expectedVersion) fail("conflict", "The contributor changed since it was read")
        if (!(await tx.updateContributor(org, contributorId, expectedVersion, after))) fail("conflict", "The slug or the actor already belongs to another contributor")
        const removedMediaKey = before.avatarMediaKey !== after.avatarMediaKey ? before.avatarMediaKey : null
        const profileChanged = before.name !== after.name || before.slug !== after.slug
        await tx.insertEvents(org, [
          changed(contributorId, "contributor.updated"),
          ...(removedMediaKey === null ? [] : [changed(contributorId, "contributor.media_removed", { key: removedMediaKey })]),
          ...(profileChanged ? await creditEvents(tx, org, "contributor.credits_changed", contributorId, null) : []),
        ])
        return { contributorId, version: expectedVersion + 1, removedMediaKey }
      })
    }),

    localizeContributor: (ctx, raw) => command("localizeContributor", ctx, async meter => {
      const { contributorId, language, bio } = parse(input.localizeContributor, raw)
      human(ctx)
      gate()
      const org = ctx.organizationId
      effective(lengthIssues(await rules(org), [{ path: "bio", value: bio, limit: "contributorBio" }]))
      return authorized(ctx, meter, [manage(ctx, language)], async tx => {
        await locked(tx, org, contributorId)
        const before = await tx.getContributorBio(org, contributorId, language)
        if (before === (bio === "" ? null : bio)) return { contributorId, language }
        if (bio === "") await tx.deleteContributorBio(org, contributorId, language)
        else await tx.setContributorBio(org, contributorId, language, bio)
        await tx.insertEvents(org, [
          changed(contributorId, "contributor.localized", { language }), ...await creditEvents(tx, org, "contributor.credits_changed", contributorId, language),
        ])
        return { contributorId, language }
      })
    }),

    archiveContributor: (ctx, raw) => command("archiveContributor", ctx, async meter => {
      const { contributorId } = parse(input.contributorRef, raw)
      human(ctx)
      gate()
      const org = ctx.organizationId
      await rules(org)
      return authorized(ctx, meter, [manage(ctx, ANY_LANGUAGE)], async tx => {
        const contributor = await locked(tx, org, contributorId)
        if (contributor.state === "active") {
          await tx.updateContributor(org, contributorId, contributor.version, { ...patchOf(contributor), state: "archived" })
          await tx.insertEvent(org, changed(contributorId, "contributor.archived"))
        }
        return { contributorId, archived: true }
      })
    }),

    // An erasure depends neither on the switch of the community nor on the settings of the organization.
    eraseContributor: (ctx, raw) => command("eraseContributor", ctx, async meter => {
      const { contributorId } = parse(input.eraseContributor, raw)
      human(ctx)
      if (!deps.supported) throw unsupported("This store does not support the community")
      const org = ctx.organizationId
      return authorized(ctx, meter, [manage(ctx, ANY_LANGUAGE)], async tx => {
        const { version, avatarMediaKey: removedMediaKey } = await locked(tx, org, contributorId)
        await tx.updateContributor(org, contributorId, version, { name: null, slug: null, actorId: null, avatarMediaKey: null, createdBy: null, state: "erased" })
        await tx.deleteContributorBios(org, contributorId)
        // `contributor.erased` ends the sequence: a consumer may forget the old slug when it arrives.
        await tx.insertEvents(org, [
          ...(removedMediaKey === null ? [] : [changed(contributorId, "contributor.media_removed", { key: removedMediaKey })]),
          ...await creditEvents(tx, org, "contributor.credits_removed", contributorId, null),
          changed(contributorId, "contributor.erased"),
        ])
        return { contributorId, removedMediaKey }
      })
    }),

    listContributors: listContributors as CommunityRunner["listContributors"],
    getContributor: getContributor as CommunityRunner["getContributor"],

    isMediaReferenced: raw => deps.hostCall("isMediaReferenced", async () => {
      const { organizationId, key } = parse(input.isMediaReferenced, raw)
      if (!deps.supported) throw unsupported("This store does not support the community")
      return { referenced: await transaction(tx => tx.isMediaReferenced(organizationId, key)) }
    }),
  }
}
