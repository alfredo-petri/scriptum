# Agent integration

Two ways to put a model to work in v0.7.0. Both end in a proposal that a person accepts or rejects; neither can publish.

- **Runs** (since 0.5.0): Scriptum keeps the agent catalog, the budget, approvals and the progress of a run. The ready-made [executor](executor.md) calls the model with the AI SDK, or your own worker drives the [worker protocol](#worker-protocol). [Schedules](#schedules) start runs at an interval.
- **[Translation operations](#translation-operations)** (since 0.2.0): one request, one result. Your host keeps the agent configuration and pays the model on its own.

The core never calls a model, and Scriptum never connects to an MCP server nor stores prompts, model answers and credentials.

## Enable agents

Automation is off by default. Deploy 0.5.0 or later to **every** instance first, because 0.4.x cannot read or decide `revision` proposals; then turn it on:

```ts
const scriptum = createScriptum({
  store: createPostgresStore({ pool }), policy, content, languages: ["en", "pt-BR"],
  agents: { enabled: true, models, tools },
})
```

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | While off, automation commands return `access_denied`. `reapRuns`, `runDataRetention`, `recoverRetention` and `purgeRun` keep working. |
| `models` | required when enabled | `{ describe({ organizationId, capability }) }` returns `{ provider, modelId, maxOutputTokens, pricing: { inputMicrosPerMillion, outputMicrosPerMillion } }`, or `null` when unknown. |
| `tools` | required when enabled | `{ describe({ organizationId, toolId }) }` returns `{ toolId, source, server?, effect, inputSchema, description?, authoring }`, or `null`. |
| `allowedAutonomy` | `["supervised", "propose"]` | Autonomy levels a version may use. |
| `requireApproval` | none | Extra approvals: `{ tools?: string[], effects?: ("propose" \| "external")[] }`. It only adds to the fixed rules. |
| `memory` | none | [Conversation memory](#conversation-memory) kept by your host. |
| `retention` | `true` | Mandatory with the PostgreSQL adapter; `false` only for a custom store without `AgentsStore`. |

Invalid options throw at start-up. Scriptum asks the registries outside its transactions; if one throws, the command returns `unavailable`.

## Catalog

An **agent** is a stable identity with a `key`. Its **versions** are immutable and numbered: instructions, skill versions, model capability, tools, autonomy, `outputs` (`revision`, `translation`) and limits. A **skill** is reusable text with the tools it requires; skills and instructions describe how to work and grant nothing.

1. `createSkill` and `createSkillVersion` (optional), then `createAgent`.
2. `createAgentVersion` with the number you saw in `expectedLatestNumber`. It checks the capability, tools and limits and freezes the tool descriptions.
3. `activateAgentVersion` with the current version you saw (`null` the first time). Runs already started keep their version.

`archiveAgent` stops an agent for good. New runs and claims are refused at once, a running run ends on its next write and `reapRuns` ends the waiting ones.

### Tools and approval

| Tool | Effect | Approval |
| --- | --- | --- |
| `read_task_variant` | `read`: revisions of the task | only if listed in `requireApproval.tools` |
| `propose_revision`, `propose_translation` | `propose`: a pending proposal | in `supervised` autonomy |
| `host:<name>` | `read` or `external` | `external` always |
| `mcp:<server>/<tool>` | always `external` | always |

The ID is what the approver sees, so an MCP descriptor whose `server` differs from the one in its ID is `invalid_input`.

`read` means no effect **and** no data leaving your host: anything that reaches the network is `external`. Tool input schemas use a subset of JSON Schema 2020-12 with an object at the root (`type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, numeric, length and size bounds); unknown properties are refused unless `additionalProperties` allows them.

**Never register authoring tools as run tools.** Tools from `createAuthoringTools` carry `authoring: true`; keep that field when you wrap or rename them. Scriptum refuses them with `invalid_input`, and also any tool with the name of one, even from another MCP server; register that one [under another ID](releases.md#070). The same rule covers any other tool that could publish, approve or decide.

If a tool description, schema, effect or server changes on the host, runs that froze the old one end with `tool_changed`. Create a new version to accept the change.

## Budget

Costs are integers in micros (one millionth of your currency unit). Set a monthly ceiling for the organization first; without it `startRun` and `reserveStep` answer `conflict` with reason `budget_unconfigured`:

```ts
await scriptum.setBudget(editor, { limitMicros: 5_000_000, expectedLimitMicros: null })
await scriptum.setBudget(editor, { agentId, limitMicros: 1_000_000, expectedLimitMicros: null }) // optional
```

Months are UTC and new ones inherit the ceiling. Every model call reserves its worst case and settles its real cost, computed by Scriptum from the reported tokens and the price frozen in the run, rounded up once per step. A lower ceiling applies to the next reservation. Real usage is never truncated: usage above the reservation, and usage above the instance `maxTokensPerStep` up to the absolute ceiling of 1,000,000,000 tokens per input or output, is recorded in full and ends an active run with `budget_exhausted`. `reserveStep` and the configuration still refuse a value above the configured per-step ceiling with `invalid_input`; a token count above the absolute ceiling is treated as unknown usage and ends the run before the answer tools. The usage of `completeTranslation` is added to the organization month without ever being refused.

## Start and follow a run

`startRun(human, { agentId, agentVersionId?, intentId, task, limits? })` queues one run. The same person repeating the same `intentId` gets the same run; another payload is `key_conflict`. Put the `runId` in your own queue.

```ts
{ kind: "revision", postId, targetLanguage, baseRevisionId, readLanguages?, input? }     // baseRevisionId: null for a new language
{ kind: "translation", postId, sourceLanguage, sourceRevisionId, targetLanguage, targetBaseRevisionId, input? }
```

`input` is up to 16 KiB of JSON for your worker. `getRun` shows the full history; the task input and approval arguments appear only to people with the reads of the task, otherwise they are `null` with `hidden: true`. `listRuns` returns metadata only. `cancelRun` ends a run and its pending approvals.

A run is `queued`, `running` or `awaiting_approval`, and ends as `succeeded`, `failed` or `cancelled` with an `endReason`: `completed`, `cancelled`, `worker_failed`, `revoked`, `agent_archived`, `budget_exhausted`, `step_limit`, `tool_call_limit`, `deadline`, `max_age`, `attempts_exhausted` or `tool_changed`.

## Schedules

A schedule starts a run of a **fixed** agent version at an interval, in the name of the person who created it (since 0.6.0):

```ts
await scriptum.createAgentSchedule(editor, {
  agentId, agentVersionId, intervalMinutes: 1_440, startAt: "2027-01-04T06:00:00-03:00",
  task: { kind: "revision", postId, targetLanguage: "pt-BR", input: { brief: "Weekly refresh" } },
  limits: { maxRunAgeMs: 604_800_000 },
})
```

The task has the fields of a run without the revision IDs: each run freezes the revisions that are current when it starts. `intervalMinutes` goes from 15 to 10,080, and `startAt` anchors the windows; a start in the past only sets the anchor. Activating another agent version does not change the schedule: create a new one.

Call [`runDueAgentSchedules`](#host-jobs) from your scheduler. For each schedule whose window is due:

- **At most one run per window**, however many instances call it.
- **No overlap.** If the previous run has not ended, this window is skipped.
- **Only the last missed window** is recovered after a pause.
- **The owner is authorized again.** If the person lost access, no run starts and the schedule is `suspended`.
- **A failure keeps the window due**, for example without a budget or with an unknown model. It is retried on every cycle. Repeated failures emit another `agent_schedule.failed` only when the window or the error code changes. `listAgentSchedules` shows it as a `nextRunAt` in the past.

`resumeAgentSchedule` reactivates a suspended schedule once its owner is allowed again. Another person may call it, but the owner, and so the authority of the runs, never changes. `cancelAgentSchedule` is final and erases the task; runs already started go on. Its MCP tool, `cancel_agent_schedule`, carries `destructiveHint`: ask a person to confirm it first. `reapRuns` cancels the schedules of an archived agent.

A run that nobody can execute any more also holds its schedule, but never beyond its own `maxRunAgeMs` (14 days by default): lower it in `limits` for frequent schedules, and [cancel the run](#stop-a-worker-or-revoke-access) to free the next window at once.

## Worker protocol

This is what the [executor](executor.md) does for you. The worker is an `agent` context with a `delegationId`. The first claim binds that delegation to the run. Keep model and tool calls outside Scriptum calls.

1. **`claimRun({ runId, leaseMs? })`** starts an attempt and returns `leaseToken`, the frozen `snapshot` (task, model, tools, limits), instructions, skills and `progress`. Consume the approved calls in `progress.toolCalls` before calling the model: each has its `stepIndex` and `argsCanonical`. `progress.lastSettledStepIndex` names the only step whose saved conversation you may load: the last one that a worker settled with an answer.
2. **`reserveStep({ runId, leaseToken, stepIndex, estimatedInputTokens })`** before every model call. Start at `progress.nextStepIndex` and pass `grantedMaxOutputTokens` to the model.
3. **`callRunTool({ …, stepIndex, toolCallId, tool, args })`** for every tool call of the answer, while the step is open. If the arguments are not JSON, omit `args` and send `inputError` (any value; the text is not stored).
4. **`settleStep({ …, stepIndex, usage, durationMs, finishReason })`** after the model call. Use `usage: null` when the provider reported nothing: the reserved value is charged. Real usage above the configured `maxTokensPerStep` is accepted up to 1,000,000,000 tokens and charges its real cost; above that absolute ceiling treat it as unknown usage and end the run. Go on only while `run.state` is `running`. `finishReason: "error"` ends the run; see [model errors](#model-errors).
5. **`finishRun({ …, outcome, code? })`** at the end.

`callRunTool` answers one of four kinds:

| `kind` | What to do |
| --- | --- |
| `executed` | A Scriptum tool ran. `result` holds the variant or the proposal; `outcome: "stale"` means that an approved proposal found a newer revision and was dropped. |
| `allowed` | Run the host or MCP tool now, before `validUntil`, and pass `idempotencyKey` to it. Then call `recordToolResult` with `status` and `bytes`, never the output. |
| `approval_required` | Finish the step. `settleStep` moves the run to `awaiting_approval` and closes the lease. |
| `denied` | Tell the model that a person refused (`denied`) or nobody answered (`expired`). |

External effects happen **at least once**: if the worker dies between the effect and `recordToolResult`, the next attempt gets the same call and the same `idempotencyKey`. Deduplicate by it in the target system.

**Call `callRunTool` before every effect of an attempt**, also for a call that a person approved or that an earlier attempt was allowed. Since 0.8.0 each `allowed` is written with the number of its attempt, and an [effect that outlives a revocation](#results-after-a-revocation) can only be recorded with that proof. If you lose the answer, repeat the call: it is authorized again. If the repetition is refused because access was revoked, do not start the effect; if it had already happened, its result can still be recorded.

### Model errors

`settleStep` with `finishReason: "error"` ends the run as `failed` with `endReason: "worker_failed"`. A `finishRun` after it answers `conflict` with reason `worker_failed`. Use it only when you give up. For a provider failure before any answer:

- **It was certainly refused** (429, 503, 529 or no connection): repeat the call inside the same step after a wait. To give up, settle with `usage: { inputTokens: 0, outputTokens: 0 }`, its real usage: that releases the reservation.
- **It may have been charged** (500, a dropped connection, a timeout): settle with `usage: null`, which charges the reserved value, and `finishReason: "other"`. Then wait and reserve the next `stepIndex`. This spends one of `maxSteps`.

Let the waits grow and limit the failures in a row, or a short outage spends the run and the month. The [executor](executor.md#failures-of-the-provider) does all of this, and also keeps the run from being claimed during a long `retry-after`. In your own worker, delay the job yourself: `run.queued` arrives as soon as the lease expires.

### Approvals

A person with `run.approve` and the reads of the task calls `decideApproval({ approvalId, decision })`. An approval is `actionable` once the run is `awaiting_approval`; earlier decisions are `conflict` with reason `not_awaiting_approval`. The run returns to the queue once, when nothing is pending: watch `run.queued` and enqueue it again. After `approvalMs` a decision is `conflict`, and `reapRuns` marks the approval `expired`. Each return from an approval needs a new claim and so **spends one attempt** of `maxAttempts`: raise it for runs with several approval rounds. An approval covers one call with exactly those arguments.

### Leases, retries and limits

Every accepted write extends the lease by the duration granted at the claim; use `renewLease` during long external calls. After the lease expires, the worker gets `conflict` with reason `lease` and must drop what it has not confirmed. Another claim then starts a new attempt with a new token.

Repeat any call whose answer you lost: reservations, settlements, tool calls and results return what was stored. Different values for the same step or `toolCallId` are `conflict`. Invalid arguments (including NUL characters, lone Unicode surrogates and JSON nested beyond 1,000 levels) and Scriptum tools made for the other kind of task count once as a tool call, and repeating them returns the same `invalid_input`.

| Limit | Default | On reaching it |
| --- | --- | --- |
| `maxSteps`, `maxToolCalls` | 20, 50 | `step_limit`, `tool_call_limit` |
| `maxOutputTokens` | 8,000 per step | caps the grant, also bounded by the model |
| `maxCostMicros` | 1,000,000 per run | `budget_exhausted` |
| `maxAttempts` | 5 | `attempts_exhausted` |
| `timeoutMs` | 600,000 of active time (waiting does not count) | `deadline` |
| `maxRunAgeMs` | 14 days since `startRun` | `max_age` |
| `leaseMs`, `allowedSeconds`, `approvalMs` | 60,000, 60, 7 days | lease, external window, approval expiry |

`settleStep` accepts real usage above `maxTokensPerStep` up to the absolute ceiling of 1,000,000,000 tokens per input or output; `reserveStep` and the configuration still reject values above the configured ceiling.

Limits only narrow: instance → version → run. `retentionDays`, `maxTokensPerStep`, `maxPriceMicrosPerMillion` and the community limits belong to the instance. See all ranges in the [reference](reference.md#limits).

### Permissions of a run

Scriptum asks the policy for the delegating person, the executor and the delegation, on every call, with `agentId`, `agentVersionId` and `runId` in the request. All three need:

| Call | Actions |
| --- | --- |
| `claimRun` | `run.execute`, `revision.propose` or `translation.complete` on the target, and every read of the task |
| `callRunTool` | `run.execute` plus what the tool uses; host and MCP tools need every read of the task |
| other worker calls | `run.execute` |

The reads of a `revision` task are `revision.read` in each of its languages; those of a `translation` task are `source.read` on the source and `revision.read` on the target. `read_task_variant` adds the published revision only with `publication.read`.

With [credits](community.md#credits) on, the content of `read_task_variant` and the `source.credits` of `getTranslationJob` hold only credits that a new proposal may repeat, so the worker can copy them as they are. A proposal without `credits` credits nobody.

### Stop a worker or revoke access

These are three different decisions. Change your authority first, then call `advancePolicyVersion`; see [revocation](reference.md#revocation).

| You want to | Deny | What happens to an open run |
| --- | --- | --- |
| Stop one worker | the **executor** (`principal.type: "executor"`) | That worker gets a plain `access_denied` and the run goes on: once the lease expires, another worker covered by the delegation claims it. |
| Move the work to another worker | the old executor, and cover the new one in the **same** delegation | Same as above. A run is bound to the delegation of its first claim, so a new delegation cannot continue it. Take the old worker out of the delegation only after the new one has claimed the run. |
| Withdraw the authority | the **person**, or the **delegation** | It ends as `revoked` on the next write of its current worker, which answers `access_denied` with reason `revoked`. What was already in flight [can still be recorded](#results-after-a-revocation). |

Refusing the delegation for the `executorId` that holds the current attempt is a revocation, not a way to stop that worker: its next write ends the run.

**When you revoke a delegation, call `cancelRun` on the open runs that no live worker holds.** A denied delegation ends the run only when the executor of the current attempt asks. Without that worker nobody can end it that way:

- **The worker is gone.** Other claims get a plain `access_denied`, no attempt starts, and the run waits in the queue until `maxRunAgeMs`.
- **The run was never claimed.** It is not bound to any delegation yet. The revoked one is refused, the run stays `queued`, and any other valid delegation of that person may still claim it. Cancel it if it should not run at all.

Revoking the **person** needs no cancellation: the next claim or write of any covered worker ends the run as `revoked`, also while it is queued.

**A cancelled run refuses the result of an external call in flight.** While the current worker is alive, let its next write end the run as `revoked` if you want that result; the executor renews its lease and so notices by itself. Cancel at once if stopping matters more than the record.

### Results after a revocation

A revocation cannot undo what a worker already started. After it, also when another write has already ended the run as `revoked`, the worker may still report (since 0.8.0 for external calls):

- **the usage of its open step**, with `settleStep`;
- **the `status` and `bytes` of each external call**, once, with `recordToolResult`, if `callRunTool` answered `allowed` for it in this same attempt. An approval or an `allowed` of an earlier attempt is not enough.

The worker itself must still be allowed, and must report before its last lease expires. The answer is `ok` with `run.endReason: "revoked"`: stop there. The run stays ended, no domain event is emitted, and nothing else is authorized. While access stays denied, a repeated or late report gets `access_denied` with reason `revoked`, which does not say whether the result was stored.

Only `revoked` works this way. A run that ended for another reason refuses the result, except for the [archived agent](#catalog), as before.

`getRun` takes no lock, and a result accepted in time may commit after the lease expires. Finding the result is conclusive; not finding it never proves that nothing happened. **In a run that ended, a call without a result has an unknown outcome**: check the target system by its `idempotencyKey`.

## Host jobs

Run these from a trusted scheduler. They have no user context and are not MCP tools.

- `runDueAgentSchedules({ limit?, cursor? })`, every minute or so, if you use [schedules](#schedules): starts the due runs and returns `{ created, skipped, failed, unavailable, internal_error, cursor }`. Watch `run.queued` to enqueue them.
- `reapRuns({ limit?, cursor? })`, every minute or so: requeues runs whose lease expired, ends those past a deadline or of an archived agent, expires approvals, charges orphan reservations and cancels the schedules of archived agents. It returns `{ runs, schedules, cursor }`.
- `runDataRetention({ organizationId, limit?, cursor? })`, daily: erases the content of runs that ended more than `retentionDays` (30) ago.
- `recoverRetention({ organizationId, runId })`: retries one purge that was already decided.

Pass the returned `cursor` back until it is `null`. One item that always fails never holds the others.

## Retention

Retention erases the task input, the approval arguments and your conversation memory of finished runs. It keeps proposals, costs, steps, hashes and events. `purgeRun` does it earlier on a person's request (`run.purge`); confirm it in your UI. If memory exists and the memory port is missing or fails, the purge stays `unavailable` and nothing is marked as erased.

### Conversation memory

To resume with the full conversation, configure `agents.memory` with `fence`, `load`, `save` and `remove`, stored in your database. Call `registerMemoryWrite({ runId, leaseToken, attempt })` before the first `save`, so that retention knows there is something to remove. After every claim call `fence` with the new `memoryEpoch`; your storage must refuse any `load` or `save` with a lower epoch, atomically. Save after the model answers and before `settleStep`, by `stepIndex`, and load only `progress.lastSettledStepIndex`: a step that `reapRuns` had to close was never confirmed by its worker. Without memory, restart the conversation from the task and `progress`: effects are not repeated.

## Example run

Save as `agents.ts` next to the [quickstart](quickstart.md#install) and run `DATABASE_URL=postgres://… node agents.ts` on an empty database. The model and the MCP call are simulated.

```ts
import pg from "pg"
import { createScriptum, defineBlocks, type Context, type ModelRegistryPort, type PolicyAction, type Result, type ToolRegistryPort } from "@alfredo-petri/scriptum"
import { createPostgresStore, migrate } from "@alfredo-petri/scriptum/postgres"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
await migrate(pool)

const models: ModelRegistryPort = {
  describe: async ({ capability }) => capability !== "write.quality" ? null
    : { provider: "acme", modelId: "writer-1", maxOutputTokens: 4_000, pricing: { inputMicrosPerMillion: 3_000_000, outputMicrosPerMillion: 15_000_000 } },
}
const tools: ToolRegistryPort = {
  describe: async ({ toolId }) => toolId !== "mcp:search/web" ? null : {
    toolId, source: "mcp", server: "search", effect: "external", description: "Search the web", authoring: false,
    inputSchema: { type: "object", properties: { query: { type: "string", maxLength: 200 } }, required: ["query"] },
  },
}
// People and workers get separate lists; anything else stays denied.
const people = new Set<PolicyAction>([
  "post.create", "revision.edit", "revision.read", "proposal.read", "proposal.decide", "agent.manage", "agent.run", "run.read", "run.approve", "budget.manage",
])
const work = new Set<PolicyAction>(["run.execute", "revision.propose", "revision.read"])
const scriptum = createScriptum({
  store: createPostgresStore({ pool }), languages: ["en"],
  content: defineBlocks({ nodes: { doc: { content: ["paragraph"] }, paragraph: { content: ["text"] } }, marks: {} }),
  policy: { authorize: ({ principal, action }) => work.has(action) || (principal.type === "actor" && people.has(action)) },
  agents: { enabled: true, models, tools },
})
function ok<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error.code} ${result.error.reason ?? ""}: ${result.error.message}`)
  return result.value
}
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] })
const editor: Context = { organizationId: "acme", actor: { id: "ana", kind: "human" } }
const worker: Context = { organizationId: "acme", actor: { id: "worker-1", kind: "agent" }, delegationId: "ana-writer" }

// 1. A person prepares the budget, the agent and a draft.
ok(await scriptum.setBudget(editor, { limitMicros: 5_000_000, expectedLimitMicros: null }))
const { agentId } = ok(await scriptum.createAgent(editor, { key: "researcher", name: "Researcher" }))
const { agentVersionId } = ok(await scriptum.createAgentVersion(editor, {
  agentId, expectedLatestNumber: 0, instructions: "Improve the article with one verified fact.", model: { capability: "write.quality" },
  tools: ["read_task_variant", "propose_revision", "mcp:search/web"], autonomy: "propose", outputs: ["revision"],
}))
ok(await scriptum.activateAgentVersion(editor, { agentId, agentVersionId, expectedCurrentVersionId: null }))
const { postId, revisionId } = ok(await scriptum.createPost(editor, {
  language: "en", title: "Queues", slug: "queues", excerpt: "", metadata: {}, document: doc("Queues decouple work."),
}))
const { runId } = ok(await scriptum.startRun(editor, {
  agentId, intentId: "improve-queues-1", task: { kind: "revision", postId, targetLanguage: "en", baseRevisionId: revisionId },
}))

// 2. First attempt: the model reads the draft and asks for an external search.
const first = ok(await scriptum.claimRun(worker, { runId }))
let lease = { runId, leaseToken: first.leaseToken }
const { grantedMaxOutputTokens } = ok(await scriptum.reserveStep(worker, { ...lease, stepIndex: 0, estimatedInputTokens: 800 }))
console.log("may write up to", grantedMaxOutputTokens, "tokens")
const read = ok(await scriptum.callRunTool(worker, { ...lease, stepIndex: 0, toolCallId: "read-1", tool: "read_task_variant", args: { language: "en" } }))
console.log("read:", read.kind)
const search = { stepIndex: 0, toolCallId: "search-1", tool: "mcp:search/web", args: { query: "message queues" } }
console.log("search:", ok(await scriptum.callRunTool(worker, { ...lease, ...search })).kind)
const waiting = ok(await scriptum.settleStep(worker, { ...lease, stepIndex: 0, usage: { inputTokens: 750, outputTokens: 90 }, durationMs: 1_200, finishReason: "tool-calls" }))
console.log("run:", waiting.run.state, "cost:", waiting.costMicros)

// 3. A person sees the exact arguments and approves this call only.
const [approval] = ok(await scriptum.getRun(editor, { runId })).approvals
console.log("approve:", approval!.tool, JSON.stringify(approval!.arguments))
ok(await scriptum.decideApproval(editor, { approvalId: approval!.approvalId, decision: "approved" }))

// 4. Second attempt: consume the approved call, then let the model propose.
const second = ok(await scriptum.claimRun(worker, { runId }))
lease = { runId, leaseToken: second.leaseToken }
for (const call of second.progress.toolCalls.filter(item => item.situation === "approved")) {
  const allowed = ok(await scriptum.callRunTool(worker, { ...lease, stepIndex: call.stepIndex!, toolCallId: call.toolCallId, tool: call.tool, args: call.argsCanonical }))
  if (allowed.kind !== "allowed") continue
  const output = "Queues absorb bursts." // your MCP client runs here, with allowed.idempotencyKey
  ok(await scriptum.recordToolResult(worker, { ...lease, toolCallId: call.toolCallId, status: "ok", bytes: Buffer.byteLength(output) }))
}
const stepIndex = second.progress.nextStepIndex
ok(await scriptum.reserveStep(worker, { ...lease, stepIndex, estimatedInputTokens: 900 }))
const proposed = ok(await scriptum.callRunTool(worker, {
  ...lease, stepIndex, toolCallId: "propose-1", tool: "propose_revision",
  args: { content: { title: "Queues", slug: "queues", excerpt: "", metadata: {}, document: doc("Queues decouple work and absorb bursts.") } },
}))
ok(await scriptum.settleStep(worker, { ...lease, stepIndex, usage: { inputTokens: 880, outputTokens: 60 }, durationMs: 900, finishReason: "stop" }))
console.log("finished:", ok(await scriptum.finishRun(worker, { ...lease, outcome: "succeeded" })).endReason)

// 5. The result is a proposal; accepting it creates a draft and publishes nothing.
if (proposed.kind !== "executed") throw new Error(proposed.kind)
const draft = ok(await scriptum.acceptProposal(editor, { proposalId: proposed.proposalId! }))
console.log("new draft:", draft.revisionId !== revisionId)
await pool.end()
```

Expected output: `may write up to 4000 tokens`, `read: executed`, `search: approval_required`, `run: awaiting_approval cost: 3600`, `approve: mcp:search/web {"query":"message queues"}`, `finished: completed` and `new draft: true`.

## Translation operations

1. **Request.** A human calls `requestTranslation` with the post, source language and revision, target language and current target revision (or `null`), an `agent` reference and optional `options` and `limits`. The agent reference (`version`, `instructions`, `skills`, `model`) is frozen in the operation; Scriptum does not resolve or call it.
2. **Deduplicate.** The operation key is organization + requesting actor + post + source language and revision + target language + agent version + generation. Equivalent requests from any channel return the same `operationId` (`created: false`), whatever the property order. The same key with a different payload (options, skills, model, limits or target base) returns `key_conflict` and writes nothing.
3. **Execute.** Enqueue the `operationId` in your own queue. The worker, acting as an `agent` with a `delegationId`, calls `getTranslationJob` to read the frozen source and configuration, calls the model **outside** any Scriptum call, then reports `completeTranslation` with the structured result and usage.
4. **Decide.** A human accepts or rejects the proposal as described in the [editorial workflow](editorial.md#translations).

## Retries and redelivery of operations

Redeliver freely: the operation is durable. If the model call fails, call `getTranslationJob` again. If `completeTranslation` committed but the response was lost, calling it again returns the existing proposal with `created: false` and its current state; the first confirmed result wins, even if the new model output differs. Two workers completing the same operation also produce exactly one proposal and one `proposal.created` event. A failure while persisting rolls back the proposal, its event and the completion together, so the next attempt starts clean.

Transient persistence failures return `unavailable` with `retryable: true`; retry the same intent.

## Regeneration

An operation created by a run (`propose_translation`) cannot be regenerated: `regenerateTranslation` answers `conflict`, because its instructions stay in the agent version. Start another run instead.

A retry is not a regeneration. To ask for a different translation on purpose, call `regenerateTranslation` with the previous `operationId`, a new `intentId` and the current source and target revisions. Each `intentId` creates one new operation (reusing the previous agent, options and limits); repeating the same `intentId` returns that operation. Earlier proposals are preserved. If only the target revision moved, a new initial request conflicts: regenerate explicitly. Never turn a timeout or conflict into an automatic regeneration.

## Permissions of operations

`getTranslationJob` and `completeTranslation` require an agent context with a delegation. Scriptum asks the policy separately for the delegating human (taken from the stored operation, not from the worker), the executor and the delegation, for `source.read` on the source language and `translation.complete` on the target; all three must allow. A context with a `delegationId` reads only through `getTranslationJob`: `getVariant`, `getProposal` and `getPublished` return `access_denied` for it, whatever the policy grants (since 0.2.1). Agents can never accept, reject, approve or publish. Skills and instructions describe how to work; they grant nothing.

## Limits and usage of operations

Each request freezes `maxOutputTokens`, `maxCostMicros` and `timeoutMs` (defaults 8,000, 1,000,000 and 120,000). Enforce them in the worker; Scriptum rejects a completion whose reported usage exceeds them with `invalid_input` and no proposal. Reported usage is stored with the proposal and emitted to your [telemetry port](reference.md#telemetry), without prompts or content.

## Not included

The queue, the playground, the HTTP server and the MCP server that mounts the [authoring tools](reference.md#authoring-mcp-tools) stay in your host.
