# Agent integration

Two ways to put a model to work in v0.5.0. Both end in a proposal that a person accepts or rejects; neither can publish.

- **Runs** (since 0.5.0): Scriptum keeps the agent catalog, the budget, approvals and the progress of a run. Your worker calls the model and drives the [worker protocol](#worker-protocol).
- **[Translation operations](#translation-operations)** (since 0.2.0): one request, one result. Your host keeps the agent configuration and pays the model on its own.

Scriptum never calls a model, connects to an MCP server or stores prompts, model answers and credentials.

## Enable agents

Automation is off by default. Deploy 0.5.0 to **every** instance first, because 0.4.x cannot read or decide `revision` proposals; then turn it on:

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

**Never register authoring tools as run tools.** Tools from `createAuthoringTools` carry `authoring: true`; keep that field when you wrap or rename them. Scriptum refuses them with `invalid_input`. The same rule covers any other tool that could publish, approve or decide.

If a tool description, schema, effect or server changes on the host, runs that froze the old one end with `tool_changed`. Create a new version to accept the change.

## Budget

Costs are integers in micros (one millionth of your currency unit). Set a monthly ceiling for the organization first; without it `startRun` and `reserveStep` answer `conflict` with reason `budget_unconfigured`:

```ts
await scriptum.setBudget(editor, { limitMicros: 5_000_000, expectedLimitMicros: null })
await scriptum.setBudget(editor, { agentId, limitMicros: 1_000_000, expectedLimitMicros: null }) // optional
```

Months are UTC and new ones inherit the ceiling. Every model call reserves its worst case and settles its real cost, computed by Scriptum from the reported tokens and the price frozen in the run, rounded up once per step. A lower ceiling applies to the next reservation. Real usage above the reservation is always recorded and ends the run with `budget_exhausted`. The usage of `completeTranslation` is added to the organization month without ever being refused.

## Start and follow a run

`startRun(human, { agentId, agentVersionId?, intentId, task, limits? })` queues one run. The same person repeating the same `intentId` gets the same run; another payload is `key_conflict`. Put the `runId` in your own queue.

```ts
{ kind: "revision", postId, targetLanguage, baseRevisionId, readLanguages?, input? }     // baseRevisionId: null for a new language
{ kind: "translation", postId, sourceLanguage, sourceRevisionId, targetLanguage, targetBaseRevisionId, input? }
```

`input` is up to 16 KiB of JSON for your worker. `getRun` shows the full history; the task input and approval arguments appear only to people with the reads of the task, otherwise they are `null` with `hidden: true`. `listRuns` returns metadata only. `cancelRun` ends a run and its pending approvals.

A run is `queued`, `running` or `awaiting_approval`, and ends as `succeeded`, `failed` or `cancelled` with an `endReason`: `completed`, `cancelled`, `worker_failed`, `revoked`, `agent_archived`, `budget_exhausted`, `step_limit`, `tool_call_limit`, `deadline`, `max_age`, `attempts_exhausted` or `tool_changed`.

## Worker protocol

The worker is an `agent` context with a `delegationId`. The first claim binds that delegation to the run. Keep model and tool calls outside Scriptum calls.

1. **`claimRun({ runId, leaseMs? })`** starts an attempt and returns `leaseToken`, the frozen `snapshot` (task, model, tools, limits), instructions, skills and `progress`. Consume the approved calls in `progress.toolCalls` before calling the model: each has its `stepIndex` and `argsCanonical`.
2. **`reserveStep({ runId, leaseToken, stepIndex, estimatedInputTokens })`** before every model call. Start at `progress.nextStepIndex` and pass `grantedMaxOutputTokens` to the model.
3. **`callRunTool({ …, stepIndex, toolCallId, tool, args })`** for every tool call of the answer, while the step is open. If the arguments are not JSON, omit `args` and send `inputError` (any value; the text is not stored).
4. **`settleStep({ …, stepIndex, usage, durationMs, finishReason })`** after the model call. Use `usage: null` when the provider reported nothing: the reserved value is charged. Go on only while `run.state` is `running`. `finishReason: "error"` ends the run; see [model errors](#model-errors).
5. **`finishRun({ …, outcome, code? })`** at the end.

`callRunTool` answers one of four kinds:

| `kind` | What to do |
| --- | --- |
| `executed` | A Scriptum tool ran. `result` holds the variant or the proposal; `outcome: "stale"` means that an approved proposal found a newer revision and was dropped. |
| `allowed` | Run the host or MCP tool now, before `validUntil`, and pass `idempotencyKey` to it. Then call `recordToolResult` with `status` and `bytes`, never the output. |
| `approval_required` | Finish the step. `settleStep` moves the run to `awaiting_approval` and closes the lease. |
| `denied` | Tell the model that a person refused (`denied`) or nobody answered (`expired`). |

External effects happen **at least once**: if the worker dies between the effect and `recordToolResult`, the next attempt gets the same call and the same `idempotencyKey`. Deduplicate by it in the target system.

### Model errors

`settleStep` with `finishReason: "error"` ends the run as `failed` with `endReason: "worker_failed"`. A `finishRun` after it answers `conflict` with reason `worker_failed`. Use it only when you give up. For a transient error, such as a timeout or a rate limit, either:

- repeat the model call inside the same step, before `settleStep`, and settle the usage of all tries together; or
- settle the step with `finishReason: "other"` (and `usage: null` if the provider reported nothing), then reserve the next `stepIndex`. This spends one of `maxSteps`.

### Approvals

A person with `run.approve` and the reads of the task calls `decideApproval({ approvalId, decision })`. An approval is `actionable` once the run is `awaiting_approval`; earlier decisions are `conflict` with reason `not_awaiting_approval`. The run returns to the queue once, when nothing is pending: watch `run.queued` and enqueue it again. After `approvalMs` a decision is `conflict`, and `reapRuns` marks the approval `expired`. Each return from an approval needs a new claim and so **spends one attempt** of `maxAttempts`: raise it for runs with several approval rounds. An approval covers one call with exactly those arguments.

### Leases, retries and limits

Every accepted write extends the lease by the duration granted at the claim; use `renewLease` during long external calls. After the lease expires, the worker gets `conflict` with reason `lease` and must drop what it has not confirmed. Another claim then starts a new attempt with a new token.

Repeat any call whose answer you lost: reservations, settlements, tool calls and results return what was stored. Different values for the same step or `toolCallId` are `conflict`. Invalid arguments (including NUL characters and lone Unicode surrogates) count once as a tool call, and repeating them returns the same `invalid_input`.

| Limit | Default | On reaching it |
| --- | --- | --- |
| `maxSteps`, `maxToolCalls` | 20, 50 | `step_limit`, `tool_call_limit` |
| `maxOutputTokens` | 8,000 per step | caps the grant, also bounded by the model |
| `maxCostMicros` | 1,000,000 per run | `budget_exhausted` |
| `maxAttempts` | 5 | `attempts_exhausted` |
| `timeoutMs` | 600,000 of active time (waiting does not count) | `deadline` |
| `maxRunAgeMs` | 14 days since `startRun` | `max_age` |
| `leaseMs`, `allowedSeconds`, `approvalMs` | 60,000, 60, 7 days | lease, external window, approval expiry |

Limits only narrow: instance → version → run. `retentionDays`, `maxTokensPerStep` and `maxPriceMicrosPerMillion` belong to the instance. See all ranges in the [reference](reference.md#limits).

### Permissions of a run

Scriptum asks the policy for the delegating person, the executor and the delegation, on every call, with `agentId`, `agentVersionId` and `runId` in the request. All three need:

| Call | Actions |
| --- | --- |
| `claimRun` | `run.execute`, `revision.propose` or `translation.complete` on the target, and every read of the task |
| `callRunTool` | `run.execute` plus what the tool uses; host and MCP tools need every read of the task |
| other worker calls | `run.execute` |

The reads of a `revision` task are `revision.read` in each of its languages; those of a `translation` task are `source.read` on the source and `revision.read` on the target. `read_task_variant` adds the published revision only with `publication.read`.

Revoking the person or the delegation ends the run as `revoked` on the next write, which answers `access_denied` with reason `revoked`. A settlement or an external result that was already in flight is still recorded. An executor that your policy refuses, alone or as the `executorId` of the delegation, gets a plain `access_denied` and the run goes on.

A denied delegation counts as revoked only when the executor of the current attempt asks. If that worker is gone, other claims are refused without a reason and the run waits until `maxRunAgeMs`; use `cancelRun` to end it sooner. See [revocation](reference.md#revocation).

## Host jobs

Run these from a trusted scheduler. They have no user context and are not MCP tools.

- `reapRuns({ limit?, cursor? })`, every minute or so: requeues runs whose lease expired, ends those past a deadline or of an archived agent, expires approvals and charges orphan reservations. Pass the returned `cursor` until it is `null`.
- `runDataRetention({ organizationId, limit?, cursor? })`, daily: erases the content of runs that ended more than `retentionDays` (30) ago.
- `recoverRetention({ organizationId, runId })`: retries one purge that was already decided.

## Retention

Retention erases the task input, the approval arguments and your conversation memory of finished runs. It keeps proposals, costs, steps, hashes and events. `purgeRun` does it earlier on a person's request (`run.purge`); confirm it in your UI. If memory exists and the memory port is missing or fails, the purge stays `unavailable` and nothing is marked as erased.

### Conversation memory

To resume with the full conversation, configure `agents.memory` with `fence`, `load`, `save` and `remove`, stored in your database. Call `registerMemoryWrite({ runId, leaseToken, attempt })` before the first `save`, so that retention knows there is something to remove. After every claim call `fence` with the new `memoryEpoch`; your storage must refuse any `load` or `save` with a lower epoch, atomically. Save after the model answers and before `settleStep`, by `stepIndex`, and load only settled steps. Without memory, restart the conversation from the task and `progress`: effects are not repeated.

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

A retry is not a regeneration. To ask for a different translation on purpose, call `regenerateTranslation` with the previous `operationId`, a new `intentId` and the current source and target revisions. Each `intentId` creates one new operation (reusing the previous agent, options and limits); repeating the same `intentId` returns that operation. Earlier proposals are preserved. If only the target revision moved, a new initial request conflicts: regenerate explicitly. Never turn a timeout or conflict into an automatic regeneration.

## Permissions of operations

`getTranslationJob` and `completeTranslation` require an agent context with a delegation. Scriptum asks the policy separately for the delegating human (taken from the stored operation, not from the worker), the executor and the delegation, for `source.read` on the source language and `translation.complete` on the target; all three must allow. A context with a `delegationId` reads only through `getTranslationJob`: `getVariant`, `getProposal` and `getPublished` return `access_denied` for it, whatever the policy grants (since 0.2.1). Agents can never accept, reject, approve or publish. Skills and instructions describe how to work; they grant nothing.

## Limits and usage of operations

Each request freezes `maxOutputTokens`, `maxCostMicros` and `timeoutMs` (defaults 8,000, 1,000,000 and 120,000). Enforce them in the worker; Scriptum rejects a completion whose reported usage exceeds them with `invalid_input` and no proposal. Reported usage is stored with the proposal and emitted to your [telemetry port](reference.md#telemetry), without prompts or content.

## Not in this release

Agent schedules and a ready-made executor are planned for 0.6.0. The playground, the HTTP server and the MCP server that mounts the [authoring tools](reference.md#authoring-mcp-tools) stay in your host.
