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
  before: (method: string, args: unknown[]) => void | Promise<void> = () => {},
): Store {
  return {
    ...store,
    transaction: work => store.transaction(tx => work(watch(wrap(tx, pause), onLockAfterEvent, before))),
  }
}

const asksLock = (args: unknown[]) => args.some(arg => arg === true || arg === "update" || arg === "share" || arg === "skip")
/** Methods that never lock or write rows. Anything else after the first event breaks the lock rule. */
const lockFree = (method: string, args: unknown[]) =>
  method === "insertEvent" || method === "readPolicyVersion" || (/^(list|find|get)/.test(method) && !asksLock(args))

/** Global order of the Automation locks (spec 004); a lock may only be taken for the first time after the ones before it. */
const ORDER = ["policy", "post", "agent", "agent schedule", "run", "memory", "decision", "approval", "agent budget", "organization budget", "taxonomy"]
function lockName(method: string, args: unknown[]): string | null {
  if (method === "lockPolicyVersion") return "policy"
  if (method === "lockPost") return "post"
  if (method === "lockAgent") return "agent"
  if (method === "getAgentSchedule" && args[2] !== "read") return "agent schedule"
  if (method === "getRun" && args[2] !== "read") return "run"
  if ((method === "getRunMemory" && args[2] === true) || /RunMemory(Required|Epoch)$/.test(method) || method === "sealRunMemory") return "memory"
  if (method === "getRetentionDecision" && args[2] === true) return "decision"
  if ((method === "listRunApprovals" || method === "getApproval" || method === "findApprovalByToolCall") && args.at(-1) === true) return "approval"
  if (method === "lockBudgetScope") return args[1] === null ? "organization budget" : "agent budget"
  if (method === "lockTaxonomy") return "taxonomy"
  return null
}

/** Reports calls that may take locks after the transaction appended its first event, or out of the global order. */
function watch(tx: StoreTransaction, report: (method: string) => void, before: (method: string, args: unknown[]) => void | Promise<void>): StoreTransaction {
  let evented = false
  let taxonomyLocked = false
  let policyLocked = false
  let postLocked = false
  let sharedPostOnly = false
  const taken = new Set<string>()
  const watched = {} as Record<string, unknown>
  for (const [method, fn] of Object.entries(tx) as [string, (...args: unknown[]) => Promise<unknown>][]) {
    watched[method] = async (...args: unknown[]) => {
      await before(method, args)
      if (evented && !lockFree(method, args)) report(method)
      if (method === "lockTaxonomy") taxonomyLocked = true
      if (method === "lockPost" && taxonomyLocked) report("post after taxonomy")
      // `listVariants` only shares the post and reads; the policy lock is due as soon as a transaction locks or writes more.
      if (method === "lockPost" && !policyLocked) {
        if (args[2] === "share") sharedPostOnly = true
        else report("post before policy")
      } else if (sharedPostOnly && (method === "insertEvent" || !lockFree(method, args))) {
        report("post before policy")
        sharedPostOnly = false
      }
      if ((method === "getSchedule" && args[2] !== "read" || method === "insertSchedule") && !postLocked) report("schedule before post")
      const lock = lockName(method, args)
      if (lock && !taken.has(lock)) {
        const later = [...taken].find(other => ORDER.indexOf(other) > ORDER.indexOf(lock))
        if (later) report(`${lock} after ${later}`)
        taken.add(lock)
      }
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
