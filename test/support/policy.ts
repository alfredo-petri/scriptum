import type { AuthorizationRequest, PolicyAction, PolicyPort, Principal } from "../../src/index.ts"

const principalKey = (principal: Principal) => `${principal.type}:${principal.id}`

/**
 * Host authority double: grants live outside the database, as in a real host.
 * A revocation changes the grants and then advances the policy version.
 */
export class HostPolicy implements PolicyPort {
  private readonly grants = new Set<string>()
  readonly requests: AuthorizationRequest[] = []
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

  authorize(request: AuthorizationRequest) {
    this.requests.push(request)
    if (this.failure) throw this.failure
    return this.grants.has(`${request.organizationId}|${principalKey(request.principal)}|${request.action}|${request.language}`)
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
