import { fail } from "../failure.js";
export const POLICY_ATTEMPTS = 3;
export const RETRY = Symbol("retry");
/** Policy and transaction helpers shared by the community commands. No policy is asked inside a transaction. */
export function policyTools({ store, policy }) {
    const transaction = (work) => store.transaction(tx => work(tx));
    async function allows(ctx, policyVersion, checks) {
        for (const check of checks) {
            let allowed;
            try {
                allowed = await policy.authorize({ organizationId: ctx.organizationId, policyVersion, ...check });
            }
            catch {
                return fail("unavailable", "The access policy could not decide; retry");
            }
            if (allowed !== true)
                return false;
        }
        return true;
    }
    /** Runs `attempt` under the current policy version, again while it answers RETRY because the version moved. */
    async function versioned(ctx, meter, attempt) {
        for (let number = 1; number <= POLICY_ATTEMPTS; number++) {
            meter.policyAttempts = number;
            const outcome = await attempt(await transaction(tx => tx.readPolicyVersion(ctx.organizationId)));
            if (outcome !== RETRY)
                return outcome;
        }
        return fail("unavailable", "Access policy changed during the request; retry");
    }
    /**
     * Decides under one policy version and works in a transaction that holds it. `barrier` takes the lock that comes before
     * the policy in the global order; a write that waited there finds out whether the decision is still current.
     */
    const authorized = (ctx, meter, checks, work, barrier) => versioned(ctx, meter, async (version) => {
        if (!(await allows(ctx, version, checks)))
            return fail("access_denied", "Access denied");
        return transaction(async (tx) => {
            await barrier?.(tx);
            return await tx.lockPolicyVersion(ctx.organizationId) === version ? work(tx) : RETRY;
        });
    });
    return { transaction, allows, versioned, authorized };
}
