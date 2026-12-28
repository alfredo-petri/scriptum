# Run executor

`@alfredo-petri/scriptum/ai` (since 0.6.0) runs an agent run on the [AI SDK](https://ai-sdk.dev/docs). It speaks the whole [worker protocol](agents.md#worker-protocol) for you: claim, reservation, model call, tools, settlement and end. Your host still owns the credentials, the queue, the external tools and the storage of conversations. Use the protocol directly if you prefer another SDK.

## Install

The AI SDK is an optional peer with the range `~7.1.16`: any 7.1.x from 7.1.16 is accepted. Only this entry imports it: without it, everything else works and nothing asks you to install it.

```sh
pnpm add ai@~7.1.16
# or: npm install ai@~7.1.16
pnpm add @ai-sdk/your-provider # the provider of your choice
pnpm add -D @types/json-schema # only if your tsconfig.json does not set skipLibCheck
```

With npm, a project that already has a compatible 7.1.x (for example 7.1.18) satisfies the range and npm keeps it. A project with an exact version outside the range (for example 7.1.15) gets a peer conflict unless the same command installs a compatible one: `npm install github:alfredo-petri/scriptum#v0.6.0 ai@~7.1.16`. Avoid `--legacy-peer-deps`: it accepts an untested SDK version.

## Execute a run

Call it from the worker that takes run IDs from your queue. One call is one attempt.

```ts
const result = await runScriptumAgent({
  scriptum,       // the object returned by createScriptum, not a copy
  context,        // agent context with the delegationId, built by your host
  runId,
  resolveModel: { languageModel: ({ provider, modelId }) => providers[provider](modelId) },
  executeExternalTool, // required if the version has host: or mcp: tools
  cancellation,
  signal,         // optional: worker shutdown
  leaseMs,        // optional: 10,000 to limits.leaseMs
})
```

- **`resolveModel`** receives the provider and model frozen in the run. The model it returns must have exactly that `provider` and `modelId`; otherwise the run ends with `model_error` before any cost. There is no fallback.
- **`executeExternalTool({ tool, args, idempotencyKey, signal, … })`** runs a host or MCP tool after Scriptum allowed the call. Return `{ status, bytes, output? }`: `output` is text for the model, up to 64 KiB, and `bytes` its exact UTF-8 size. Scriptum stores only `status` and `bytes`. If you throw, the model reads a generic error and the reason stays in your process, so log it there. Deduplicate by `idempotencyKey`: after a crash the same call comes again.
- **`cancellation.watch({ organizationId, runId, onCancel })`** connects `run.cancelled` from [`listEvents`](publishing.md#events-for-caches-and-sitemaps), `LISTEN` or your queue, and returns how to stop watching. `onCancel` aborts the model call at once. Without a notice, the renewal of the lease finds the cancellation within a third of the lease.

## Results

`{ outcome, code?, endReason?, retryAt?, steps, usage? }`. `endReason` is present only when the run is over; `steps` and `usage` cover what this call settled.

| `outcome` | Meaning | What to do |
| --- | --- | --- |
| `succeeded` | The model finished. Its proposals wait for a person. | — |
| `awaiting_approval` | A tool call needs a decision. | Enqueue the run again on `run.queued`. |
| `cancelled` with `endReason` | Somebody cancelled the run. | — |
| `cancelled` without `endReason` | Your `signal` stopped this worker; the run goes on. After the final answer of the model it ends as `succeeded` instead. | Enqueue it again after the lease expires. |
| `failed` with `endReason` | The run is over. `code` tells `worker_failed` apart: `model_error`, `tool_error`, `invalid_output`, `invalid_input` or `worker_error`. | Start another run if it is worth it. |
| `failed` with `retryAt` | `code` is `retry_later`: the provider asked for a longer wait. The run goes on. | Enqueue it for [`retryAt`](#failures-of-the-provider). |
| `failed` without `endReason` | This attempt stopped and the run did not: `code` is `lease`, `budget_unconfigured`, `access_denied`, `unavailable` or another error code. | Fix the cause; [`reapRuns`](agents.md#host-jobs) requeues the run. |

A programming error, such as a broken store, is thrown, after trying to record the usage of an answer that had arrived. Errors, events and telemetry never carry prompts, answers, arguments or outputs, and the telemetry and warning loggers of the AI SDK stay off for these calls. One exception: a model of the older v2 specification makes the SDK log one compatibility warning per attempt, with its provider and model ID only. Set `globalThis.AI_SDK_LOG_WARNINGS = false` to silence it.

## What happens in a step

1. The descriptions of the host and MCP tools are compared with the frozen ones. A change ends the run as `tool_changed` before the model is called.
2. The step is reserved. The input is estimated at one token per two bytes, and the granted output is the ceiling given to the model.
3. The model is called once, with `maxRetries: 0`. If the provider does not answer, see [failures of the provider](#failures-of-the-provider). An input estimate above `maxTokensPerStep` ends the run with `model_error`, before any reservation or call.
4. Each tool call goes through `callRunTool`. The model sees each tool under a safe name (`mcp:search/web` becomes `mcp_search_web_` plus a hash); approvals, records and your handler always use the real ID.
5. The conversation is saved, if there is [memory](#memory), and the step is settled with its real usage, even if the run was cancelled or revoked while the tools worked. Real usage above the configured `maxTokensPerStep` is recorded in full up to 1,000,000,000 tokens per input or output and ends an active run with `budget_exhausted`; above that absolute ceiling it is unknown usage (the reserved value is charged) and the run ends with `model_error`, before any tool of that answer runs. A `finishReason: "error"` also settles the real usage and ends the run.

The run ends well when the model stops without asking for a tool. Only proposals count: any other text is discarded.

| What the model or provider did | Result |
| --- | --- |
| Arguments that are not JSON or do not fit the schema | The model reads `invalid_input` and may try again. It counts as a tool call. |
| A tool that the run does not have | The run ends with `tool_error`, before any call of that answer runs. |
| An answer cut by length or a content filter | The run ends with `invalid_output`. |
| `finishReason: "error"` | The run ends with `model_error`, charged with its real usage. |
| A token count above 1,000,000,000 | Unknown usage: the reserved value is charged, and the run ends with `model_error` before any tool of the answer. |

While the model or a tool works, the executor renews the lease. A lost lease, a revocation or the end of the active time aborts the call in flight.

After the abort, `executeExternalTool` has up to 5 seconds to return what it already did, and after a revocation that status and size are [still recorded](agents.md#results-after-a-revocation). Those seconds do not extend the lease: a result that arrives after it is refused. If your handler rejects or stays silent after the signal, nothing is recorded, because nobody knows what it did.

## Failures of the provider

| No answer because | Charged | Then |
| --- | --- | --- |
| The provider refused: status 429, 503 or 529, or no connection (refused, unknown host, connect timeout) | nothing | the same step calls again after a wait |
| Unclear: any other error that the AI SDK marks as retryable, such as 500 or a dropped connection | the reserved value, once per call | a new step calls after a wait; it counts in `maxSteps` |
| Permanent, such as 401 | the reserved value | the run ends with `model_error` |

- **Waits** start at 1 second and double, and are never shorter than `retry-after` (milliseconds, seconds or an HTTP date). Your `signal`, a cancellation, the deadline or a lost lease stops them at once.
- **Three calls in a row without an answer** end the run with `model_error`. An answer starts the count again.
- **A `retry-after` above 60 seconds** stops the attempt without another call: `{ outcome: "failed", code: "retry_later", retryAt }`, without `endReason`. The run stays `running` and keeps its lease until `retryAt`, so an early `runScriptumAgent` only gets `code: "lease"`: no model call, no cost and no attempt spent. Active time does not run meanwhile.

**What your host does with `retry_later`:** enqueue the run for `retryAt`, or do nothing and let [`reapRuns`](agents.md#host-jobs) emit `run.queued` after it. Resuming spends one of `maxAttempts`; on the last attempt the run ends with `model_error` instead of waiting. A wait that would reach the age limit of the run (`maxRunAgeMs`) ends it at once with `max_age`. Meanwhile `cancelRun` works at any time, and `reapRuns` ends the run if its agent is archived.

That a 503 costs nothing is an assumption: providers use it for a request they did not start, but a proxy may also answer it for one that was already running. Such a charge would be missing from the budget, so compare with the invoice of your provider if you see many 503.

If the process dies while it waits after a refusal, nobody can say that the open reservation cost nothing: `reapRuns` charges it.

## Memory

With [`agents.memory`](agents.md#conversation-memory) the executor resumes the exact conversation in any process: it fences the storage after the claim, saves the whole conversation after each answer and before the settlement, and loads the entry of the last answered step that its own worker settled. An attempt that stops before the next answer, for example with `retry_later`, writes that entry again with the outputs of the tools it ran. If that was the final answer, the run ends without another model call. Keep at least the last two entries of a run. It never calls `remove`; retention does.

`save` and `remove` may cross. What decides is the epoch comparison **in your storage**: do it in the same atomic operation as the write, and refuse any epoch below the fence. Then a late `save` either lands before `remove`, which erases it, or is refused.

If your worker stops while a tool is running, the executor still tries to save the conversation before settlement. An interrupted call with no confirmed result stays unanswered. On resumption the next worker asks Scriptum again before retrying it with the same `idempotencyKey`.

Without memory, or if the storage fails or lost the entry, the run restarts from its task and a summary of what was already done. Approved calls keep their arguments and results; other earlier text and outputs are gone. The summary tells the model not to repeat effects, proposals and calls that a person refused; it may read again, and calls without a recorded result are not listed as done. Effects, proposals and costs are never repeated.

## Your own loop

`createRunTools({ scriptum, context, runId, leaseToken, stepIndex, snapshot, executeExternalTool })` returns the same tools as an AI SDK `ToolSet` for one reserved step. `snapshot` is the one from `claimRun`. It rejects with `ToolChangedError`, or with `code: "invalid_input"` for an authoring tool; call `finishRun` with that `code`. Create the tools again for each step, keep `stopWhen` at one step and `maxRetries` at 0, and never add other tools to the set: they would run without authorization, approval or record.

```ts
import { isStepCount, type ToolSet } from "ai"
import { createRunTools, type CreateRunToolsInput } from "@alfredo-petri/scriptum/ai"

// In your worker, spread these options into generateText for just this step.
export async function stepOptions(input: CreateRunToolsInput, grantedMaxOutputTokens: number) {
  const tools: ToolSet = await createRunTools(input)
  return { tools, maxOutputTokens: grantedMaxOutputTokens, maxRetries: 0, stopWhen: isStepCount(1) }
}
```

Settle the step yourself. Stop on a failed settlement, `awaiting_approval` or any `run.endReason`. If the run ended, skip `finishRun`.

## Complete example

Save as `executor.ts` in the [quickstart](quickstart.md#install) project with `ai` installed, and run `DATABASE_URL=postgres://… node executor.ts` on an empty database. The model and the search are simulated: nothing is paid.

```ts
import { APICallError } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import pg from "pg"
import { createScriptum, defineBlocks, type Context, type ModelRegistryPort, type PolicyAction, type Result, type RunMemoryPort, type ToolRegistryPort } from "@alfredo-petri/scriptum"
import { runScriptumAgent, type ExternalToolHandler, type LanguageModelResolver, type RunCancellationPort } from "@alfredo-petri/scriptum/ai"
import { createPostgresStore, migrate } from "@alfredo-petri/scriptum/postgres"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
await migrate(pool)
await pool.query("CREATE TABLE memory (run_id uuid, step int, messages jsonb, PRIMARY KEY (run_id, step)); CREATE TABLE memory_fence (run_id uuid PRIMARY KEY, epoch bigint NOT NULL)")

// Conversation memory: every write compares the epoch in the same statement that locks the fence.
const fenced = async (runId: string, epoch: number, sql: string, values: unknown[]) => {
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
    const { rowCount } = await client.query(`INSERT INTO memory_fence VALUES ($1, $2)
      ON CONFLICT (run_id) DO UPDATE SET epoch = excluded.epoch WHERE memory_fence.epoch <= excluded.epoch`, [runId, epoch])
    if (rowCount !== 1) throw new Error("A newer attempt or a removal owns this memory")
    const { rows } = await client.query(sql, values)
    await client.query("COMMIT")
    return rows
  } catch (error) {
    await client.query("ROLLBACK")
    throw error
  } finally {
    client.release()
  }
}
const memory: RunMemoryPort = {
  fence: async ({ runId, memoryEpoch }) => { await fenced(runId, memoryEpoch, "SELECT 1", []) },
  load: async ({ runId, stepIndex, memoryEpoch }) =>
    (await fenced(runId, memoryEpoch, "SELECT messages FROM memory WHERE run_id = $1 AND step = $2", [runId, stepIndex]))[0]?.messages ?? null,
  save: async ({ runId, stepIndex, messages, memoryEpoch }) => {
    await fenced(runId, memoryEpoch, "INSERT INTO memory VALUES ($1, $2, $3) ON CONFLICT (run_id, step) DO UPDATE SET messages = excluded.messages", [runId, stepIndex, JSON.stringify(messages)])
  },
  remove: async ({ runId, fenceEpoch }) => { await fenced(runId, fenceEpoch, "DELETE FROM memory WHERE run_id = $1", [runId]) },
}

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
const people = new Set<PolicyAction>([
  "post.create", "revision.edit", "revision.read", "proposal.read", "agent.manage", "agent.run", "agent.schedule", "agent.read", "run.read", "run.approve", "budget.manage",
])
const work = new Set<PolicyAction>(["run.execute", "revision.propose", "revision.read"])
let instant = Date.now() // a controllable clock for this example only
const scriptum = createScriptum({
  clock: { now: () => new Date(instant) }, store: createPostgresStore({ pool }), languages: ["en"],
  content: defineBlocks({ nodes: { doc: { content: ["paragraph"] }, paragraph: { content: ["text"] } }, marks: {} }),
  policy: { authorize: ({ principal, action }) => work.has(action) || (principal.type === "actor" && people.has(action)) },
  agents: { enabled: true, models, tools, memory },
})
function ok<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error.code} ${result.error.reason ?? ""}: ${result.error.message}`)
  return result.value
}
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] })
const editor: Context = { organizationId: "acme", actor: { id: "ana", kind: "human" } }
const worker: Context = { organizationId: "acme", actor: { id: "worker-1", kind: "agent" }, delegationId: "ana-writer" }

// 1. A simulated model: it is busy once, searches, and then proposes. In production, return a model of your provider.
type Answer = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>
const answer = (content: Answer["content"], unified: "stop" | "tool-calls"): Answer => ({
  content, finishReason: { unified, raw: undefined }, warnings: [],
  usage: { inputTokens: { total: 800, noCache: 800, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 100, text: 100, reasoning: 0 } },
})
const call = (toolName: string, input: unknown): Answer => answer([{ type: "tool-call", toolCallId: crypto.randomUUID(), toolName, input: JSON.stringify(input) }], "tool-calls")
let busy = true
const model = new MockLanguageModelV4({
  provider: "acme", modelId: "writer-1",
  doGenerate: async ({ prompt, tools = [] }) => {
    if (busy) {
      busy = false
      throw new APICallError({ message: "Overloaded", url: "https://acme.test", requestBodyValues: {}, statusCode: 529, isRetryable: true, responseHeaders: { "retry-after-ms": "10" } })
    }
    const results = prompt.filter(message => message.role === "tool").length
    if (results === 0) return call(tools.find(({ name }) => name.startsWith("mcp_search_web"))!.name, { query: "message queues" })
    if (results === 1) return call("propose_revision", { content: { title: "Queues", slug: "queues", excerpt: "", metadata: {}, document: doc("Queues absorb bursts.") } })
    return answer([{ type: "text", text: "Done" }], "stop")
  },
})
const resolveModel: LanguageModelResolver = { languageModel: () => model }
const executeExternalTool: ExternalToolHandler = async ({ tool, args, idempotencyKey }) => {
  const output = `Queues absorb bursts (${tool}, ${args.query}).` // your MCP client runs here, with idempotencyKey
  return { status: idempotencyKey ? "ok" : "error", bytes: Buffer.byteLength(output), output }
}
// Deliver run.cancelled here from listEvents, LISTEN or your queue.
const cancellation: RunCancellationPort = { watch: () => () => {} }
const execute = (runId: string) => runScriptumAgent({ scriptum, context: worker, runId, resolveModel, executeExternalTool, cancellation })

// 2. A person prepares the agent and schedules it every day.
ok(await scriptum.setBudget(editor, { limitMicros: 5_000_000, expectedLimitMicros: null }))
const { agentId } = ok(await scriptum.createAgent(editor, { key: "researcher", name: "Researcher" }))
const { agentVersionId } = ok(await scriptum.createAgentVersion(editor, {
  agentId, expectedLatestNumber: 0, instructions: "Improve the article with one verified fact.", model: { capability: "write.quality" },
  tools: ["read_task_variant", "propose_revision", "mcp:search/web"], autonomy: "propose", outputs: ["revision"],
}))
ok(await scriptum.activateAgentVersion(editor, { agentId, agentVersionId, expectedCurrentVersionId: null }))
const { postId } = ok(await scriptum.createPost(editor, { language: "en", title: "Queues", slug: "queues", excerpt: "", metadata: {}, document: doc("Queues decouple work.") }))
ok(await scriptum.createAgentSchedule(editor, {
  agentId, agentVersionId, task: { kind: "revision", postId, targetLanguage: "en" }, intervalMinutes: 1_440, startAt: new Date(instant).toISOString(),
}))

// 3. The host scheduler creates the run of this window, and only one.
console.log("created:", ok(await scriptum.runDueAgentSchedules({})).created, "again:", ok(await scriptum.runDueAgentSchedules({})).created)
const { runId } = ok(await scriptum.listRuns(editor, {})).items[0]!

// 4. The first attempt stops at the search; a person approves these exact arguments.
const first = await execute(runId)
console.log("first:", first.outcome, "steps:", first.steps, "cost:", first.usage?.costMicros)
const [approval] = ok(await scriptum.getRun(editor, { runId })).approvals
console.log("approve:", approval!.tool, JSON.stringify(approval!.arguments))
ok(await scriptum.decideApproval(editor, { approvalId: approval!.approvalId, decision: "approved" }))

// 5. The second attempt, in any process, runs the approved call and goes on with the saved conversation.
const second = await execute(runId)
console.log("second:", second.outcome, second.endReason, "steps:", second.steps)
const [proposal] = ok(await scriptum.getRun(editor, { runId })).proposals
console.log("proposal:", proposal!.kind, proposal!.state)
instant += 24 * 60 * 60_000
console.log("next day:", ok(await scriptum.runDueAgentSchedules({})).created)
await pool.end()
```

Expected output: `created: 1 again: 0`, `first: awaiting_approval steps: 1 cost: 3900`, `approve: mcp:search/web {"query":"message queues"}`, `second: succeeded completed steps: 2`, `proposal: revision pending` and `next day: 1`.
