import type { Store, StoreTransaction } from "../../src/index.ts"

/** Points inside a write transaction where tests pause or inject faults, through the store port only. */
export type Pause = "authorized" | "policy.locked" | "operation.before-insert" | "proposal.inserted" | "event.inserted"

/**
 * Wraps a store so tests can stop at named points without a hook in the public API.
 * `authorized` fires when the write transaction starts to lock the policy version, after the policy decided.
 */
export function pausingStore(store: Store, pause: (name: Pause) => void | Promise<void>): Store {
  return {
    transaction: work => store.transaction(tx => work(wrap(tx, pause))),
  }
}

function wrap(tx: StoreTransaction, pause: (name: Pause) => void | Promise<void>): StoreTransaction {
  return {
    ...tx,
    async lockPolicyVersion(organizationId) {
      await pause("authorized")
      const version = await tx.lockPolicyVersion(organizationId)
      await pause("policy.locked")
      return version
    },
    async insertOperation(organizationId, operation) {
      await pause("operation.before-insert")
      return tx.insertOperation(organizationId, operation)
    },
    async insertProposal(organizationId, proposal) {
      await tx.insertProposal(organizationId, proposal)
      await pause("proposal.inserted")
    },
    async insertEvent(organizationId, event) {
      await tx.insertEvent(organizationId, event)
      await pause("event.inserted")
    },
  }
}
