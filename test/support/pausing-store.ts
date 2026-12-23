import type { Store, StoreTransaction } from "../../src/index.ts"

/** Points inside a write transaction where tests pause or inject faults, through the store port only. */
export type Pause = "authorized" | "policy.locked" | "operation.before-insert" | "proposal.inserted" | "event.inserted"

/**
 * Wraps a store so tests can stop at named points without a hook in the public API.
 * `authorized` fires when the write transaction starts to lock the policy version, after the policy decided.
 */
export function pausingStore(
  store: Store,
  pause: (name: Pause) => void | Promise<void>,
  onLockAfterEvent: (method: string) => void = () => {},
): Store {
  return {
    ...store,
    transaction: work => store.transaction(tx => work(watch(wrap(tx, pause), onLockAfterEvent))),
  }
}

/** Methods that never lock or write rows. Anything else after the first event breaks the lock rule. */
const lockFree = (method: string, args: unknown[]) =>
  method === "insertEvent" || method.startsWith("list") || method.startsWith("find") || method === "readPolicyVersion"
  || (method.startsWith("get") && !((method === "getOperation" || method === "getProposal" || method === "getAgentProposal") && args[2] === true))

/** Reports calls that may take locks after the transaction appended its first event (spec 003, lock rule). */
function watch(tx: StoreTransaction, report: (method: string) => void): StoreTransaction {
  let evented = false
  let taxonomyLocked = false
  let policyLocked = false
  let postLocked = false
  const watched = {} as Record<string, unknown>
  for (const [method, fn] of Object.entries(tx) as [string, (...args: unknown[]) => Promise<unknown>][]) {
    watched[method] = async (...args: unknown[]) => {
      if (evented && !lockFree(method, args)) report(method)
      if (method === "lockTaxonomy") taxonomyLocked = true
      if (method === "lockPost" && taxonomyLocked) report("post after taxonomy")
      if (method === "lockPost" && !policyLocked) report("post before policy")
      if ((method === "getSchedule" && args[2] !== "read" || method === "insertSchedule") && !postLocked) report("schedule before post")
      const result = await fn(...args)
      if (method === "lockPolicyVersion") policyLocked = true
      if (method === "lockPost" && args[2] === "update") postLocked = true
      if (method === "insertEvent") evented = true
      return result
    }
  }
  return watched as unknown as StoreTransaction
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
