import { Failure, fail, unsupported } from "../failure.ts"
import type { RevisionRecord, StoreTransaction } from "../store.ts"
import type { Content, Issue, PublishedView } from "../types.ts"
import type { CommunityRules } from "./settings.ts"
import type { CommunityStoreTransaction } from "./types.ts"

type Credits = NonNullable<Content["credits"]>

/** Credits of a write, checked as far as possible without the database. */
export interface CheckedCredits {
  credits: Credits
  /** Path of the list in the input that the caller sent. */
  path: string
  /** Kept until the write knows that it is not repeating an earlier one. */
  violation: Failure | null
}

export function createCredits(deps: {
  supported: boolean
  /** The community is on in this instance. */
  enabled: boolean
  /** The host also turned credits on. */
  credits: boolean
  rules(organizationId: string): Promise<CommunityRules>
}) {
  const community = (tx: StoreTransaction) => tx as CommunityStoreTransaction
  const active = deps.enabled && deps.credits
  const listed = (credits: Content["credits"]): Credits => (credits ?? []).map(({ contributorId, role }) => ({ contributorId, role }))

  /** Checks a new list against the instance and the organization. An empty one is no list: nothing is read for it. */
  async function check(organizationId: string, credits: Content["credits"], path = "credits"): Promise<CheckedCredits | null> {
    if (!credits?.length) return null
    const refuse = (violation: Failure): CheckedCredits => ({ credits, path, violation })
    if (!deps.enabled) return refuse(unsupported("The community is off in this instance, so revisions take no credits"))
    const invalid = (issues: Issue[]) => refuse(new Failure("invalid_input", "Credits are not valid", issues))
    if (!deps.credits) return invalid([{ path, message: "Credits are off in this instance" }])
    const { creditRoles, limits } = await deps.rules(organizationId)
    if (credits.length > limits.creditsPerRevision) return invalid([{ path, message: `Use at most ${limits.creditsPerRevision} credits` }])
    if (new Set(credits.map(({ contributorId, role }) => `${contributorId} ${role}`)).size !== credits.length) return invalid([{ path, message: "Credit each contributor once per role" }])
    const roles = credits.flatMap(({ role }, index) => creditRoles.includes(role) ? [] : [{ path: `${path}.${index}.role`, message: "Unknown credit role" }])
    return roles.length > 0 ? invalid(roles) : { credits, path, violation: null }
  }
  /** As `check`, for input whose refusal does not have to wait. */
  async function checkNow(organizationId: string, credits: Content["credits"]) {
    const checked = await check(organizationId, credits)
    if (checked?.violation) throw checked.violation
    return checked
  }

  /** Inside the write: shares the lock with archive and erasure, and finds every contributor active. It comes after the taxonomy. */
  async function verify(tx: StoreTransaction, organizationId: string, checked: CheckedCredits | null) {
    if (!checked) return
    if (checked.violation) throw checked.violation
    await community(tx).lockContributors(organizationId, "shared")
    const found = await community(tx).getContributors(organizationId, [...new Set(checked.credits.map(({ contributorId }) => contributorId))])
    const usable = new Set(found.filter(({ state }) => state === "active").map(({ contributorId }) => contributorId))
    const issues = checked.credits.flatMap(({ contributorId }, index) => usable.has(contributorId) ? [] : [{ path: `${checked.path}.${index}.contributorId`, message: "Contributor not found or not active" }])
    if (issues.length > 0) fail("invalid_input", "Credits are not valid", issues)
  }
  async function attach(tx: StoreTransaction, organizationId: string, revisionId: string, credits: Content["credits"]) {
    if (credits?.length) await community(tx).insertRevisionCredits(organizationId, revisionId, listed(credits).map((credit, ordinal) => ({ ...credit, ordinal })))
  }

  const of = async (tx: StoreTransaction, organizationId: string, revisionId: string): Promise<Credits> =>
    deps.supported ? listed(await community(tx).getRevisionCredits(organizationId, revisionId)) : []
  /** A revision with its credits, if it has any. */
  async function withCredits<R extends RevisionRecord | null>(tx: StoreTransaction, organizationId: string, revision: R): Promise<R> {
    const credits = revision ? await of(tx, organizationId, revision.id) : []
    return credits.length > 0 ? { ...revision, credits } : revision
  }

  /** Publishing waits for a change of the profiles that the revision shows, and the other way round. */
  async function holdProfiles(tx: StoreTransaction, organizationId: string, revisionId: string) {
    if ((await of(tx, organizationId, revisionId)).length > 0) await community(tx).lockContributors(organizationId, "shared")
  }

  /** Credits as a published page shows them; undefined while the community is off. */
  async function published(tx: StoreTransaction, organizationId: string, revisionId: string, language: string): Promise<PublishedView["credits"]> {
    if (!deps.enabled) return undefined
    const credits = await of(tx, organizationId, revisionId)
    const profiles = new Map<string, { name: string; slug: string; bio: string | null }>()
    for (const { contributorId, name, slug } of await community(tx).getContributors(organizationId, [...new Set(credits.map(credit => credit.contributorId))])) {
      if (name !== null && slug !== null) profiles.set(contributorId, { name, slug, bio: await community(tx).getContributorBio(organizationId, contributorId, language) })
    }
    return credits.flatMap(credit => profiles.has(credit.contributorId) ? [{ ...credit, ...profiles.get(credit.contributorId)! }] : [])
  }

  /**
   * Roles in force, for a reader that will copy the credits of a source into a new result. It reads the settings only when
   * the source has credits; null means that no credit may be copied.
   */
  const rolesFor = async (organizationId: string, credited: () => Promise<boolean>): Promise<readonly string[] | null> =>
    active && await credited() ? (await deps.rules(organizationId)).creditRoles : null
  /** Credits that a new result may copy now: active contributors in the roles in force. The others would make it invalid. */
  async function copyable(tx: StoreTransaction, organizationId: string, credits: Content["credits"], roles: readonly string[] | null): Promise<Credits> {
    if (!roles || !credits?.length) return []
    const found = await community(tx).getContributors(organizationId, [...new Set(credits.map(({ contributorId }) => contributorId))])
    const usable = new Set(found.filter(({ state }) => state === "active").map(({ contributorId }) => contributorId))
    return listed(credits).filter(({ contributorId, role }) => usable.has(contributorId) && roles.includes(role))
  }

  return { active, check, checkNow, verify, attach, of, withCredits, holdProfiles, published, rolesFor, copyable }
}
export type CreditTools = ReturnType<typeof createCredits>
