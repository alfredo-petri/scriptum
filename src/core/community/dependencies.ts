import type { z } from "zod"
import type { Check, CommandRunner, Meter } from "../command.ts"
import { fail } from "../failure.ts"
import type { Store } from "../store.ts"
import type { Context, PolicyPort, Principal, Result } from "../types.ts"
import type { schemas } from "../validation.ts"
import type { CommunityRules } from "./settings.ts"
import type { CommunityStoreTransaction } from "./types.ts"

export const POLICY_ATTEMPTS = 3
export const RETRY = Symbol("retry")

/** What the community commands take from the service that hosts them. */
export interface CommunityDependencies {
  store: Store
  policy: PolicyPort
  input: ReturnType<typeof schemas>
  languages: readonly string[]
  /** The store has the community. */
  supported: boolean
  /** The community is on in this instance. */
  enabled: boolean
  rules(organizationId: string): Promise<CommunityRules>
  avatarImageTypes: readonly string[]
  accepts(types: readonly string[], mimeType: string): boolean
  command: CommandRunner
  hostCall<T>(name: string, work: () => Promise<T>): Promise<Result<T>>
  parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S>
  human(ctx: Context): void
  undelegated(ctx: Context): void
  actor(ctx: Context): Principal
}

/** Policy and transaction helpers shared by the community commands. No policy is asked inside a transaction. */
export function policyTools({ store, policy }: Pick<CommunityDependencies, "store" | "policy">) {
  const transaction = <T>(work: (tx: CommunityStoreTransaction) => Promise<T>) => store.transaction(tx => work(tx as CommunityStoreTransaction))

  async function allows(ctx: Context, policyVersion: number, checks: Check[]): Promise<boolean> {
    for (const check of checks) {
      let allowed: boolean
      try {
        allowed = await policy.authorize({ organizationId: ctx.organizationId, policyVersion, ...check })
      } catch {
        return fail("unavailable", "The access policy could not decide; retry")
      }
      if (allowed !== true) return false
    }
    return true
  }

  /** Runs `attempt` under the current policy version, again while it answers RETRY because the version moved. */
  async function versioned<T>(ctx: Context, meter: Meter, attempt: (version: number) => Promise<T | typeof RETRY>): Promise<T> {
    for (let number = 1; number <= POLICY_ATTEMPTS; number++) {
      meter.policyAttempts = number
      const outcome = await attempt(await transaction(tx => tx.readPolicyVersion(ctx.organizationId)))
      if (outcome !== RETRY) return outcome
    }
    return fail("unavailable", "Access policy changed during the request; retry")
  }

  /**
   * Decides under one policy version and works in a transaction that holds it. `barrier` takes the lock that comes before
   * the policy in the global order; a write that waited there finds out whether the decision is still current.
   */
  const authorized = <T>(ctx: Context, meter: Meter, checks: Check[], work: (tx: CommunityStoreTransaction) => Promise<T>,
    barrier?: (tx: CommunityStoreTransaction) => Promise<void>): Promise<T> => versioned(ctx, meter, async version => {
    if (!(await allows(ctx, version, checks))) return fail("access_denied", "Access denied")
    return transaction<T | typeof RETRY>(async tx => {
      await barrier?.(tx)
      return await tx.lockPolicyVersion(ctx.organizationId) === version ? work(tx) : RETRY
    })
  })

  return { transaction, allows, versioned, authorized }
}
