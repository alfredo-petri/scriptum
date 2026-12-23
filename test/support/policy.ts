import type { AuthorizationRequest, PolicyAction, PolicyPort, Principal } from "../../src/index.ts"

const principalKey = (principal: Principal) => `${principal.type}:${principal.id}`

/**
 * Host authority double: grants live outside the database, as in a real host.
 * A revocation changes the grants and then advances the policy version.
 */
export class HostPolicy implements PolicyPort {
  private readonly grants = new Set<string>()
  /** Post-level denials that override language grants. */
  private readonly denials = new Set<string>()
  readonly requests: AuthorizationRequest[] = []
  /** Executors each delegation covers; a delegation without an entry does not look at the executor. */
  readonly covers = new Map<string, Set<string>>()
  /** When set, the authority is unreachable and every decision throws. */
  failure: Error | undefined

  private readonly advance: (organizationId: string) => Promise<number>

  constructor(advance: (organizationId: string) => Promise<number>) {
    this.advance = advance
  }

  grant(organizationId: string, principal: string, actions: PolicyAction[], languages: string[]) {
    for (const action of actions) for (const language of languages) {
      this.grants.add(`${organizationId}|${principal}|${action}|${language}`)
    }
  }

  async revoke(organizationId: string, principal: string, actions: PolicyAction[], languages: string[]) {
    for (const action of actions) for (const language of languages) {
      this.grants.delete(`${organizationId}|${principal}|${action}|${language}`)
    }
    await this.advance(organizationId)
  }

  /** Grants an action on one post only: a request without a post, or about another one, stays refused. */
  grantPost(organizationId: string, principal: string, action: PolicyAction, language: string, postId: string) {
    this.grants.add(`${organizationId}|${principal}|${action}|${language}|${postId}`)
  }

  denyPost(organizationId: string, principal: string, action: PolicyAction, postId: string) {
    this.denials.add(`${organizationId}|${principal}|${action}|${postId}`)
  }

  authorize(request: AuthorizationRequest) {
    this.requests.push(request)
    if (this.failure) throw this.failure
    const { principal } = request
    if (principal.type === "delegation" && this.covers.get(principal.id)?.has(principal.executorId) === false) return false
    if (this.denials.has(`${request.organizationId}|${principalKey(request.principal)}|${request.action}|${request.postId}`)) return false
    const grant = `${request.organizationId}|${principalKey(request.principal)}|${request.action}|${request.language}`
    return this.grants.has(grant) || this.grants.has(`${grant}|${request.postId}`)
  }
}

export const allEditorial: PolicyAction[] = [
  "post.create",
  "revision.read",
  "revision.edit",
  "revision.submit",
  "revision.approve",
  "publication.publish",
  "publication.read",
  "source.read",
  "translation.request",
  "proposal.read",
  "proposal.decide",
]
