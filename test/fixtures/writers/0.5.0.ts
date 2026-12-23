import { randomUUID } from "node:crypto"
import type pg from "pg"
import { event, lockPolicy, writers as editorial, type Ids, type Writer } from "./0.4.2.ts"

/** Write protocol of 0.5.0, frozen: 0.4.2 plus the agents of migration 0004. The content still has no `credits`. */
export { seed, validate, type Ids, type Writer } from "./0.4.2.ts"

const lockPostShared = async (client: pg.ClientBase, ids: Ids) => {
  await lockPolicy(client, ids)
  await client.query("SELECT id FROM scriptum_posts WHERE organization_id = $1 AND id = $2 FOR SHARE", [ids.org, ids.postId])
}
export async function agent(client: pg.ClientBase, { org }: Ids) {
  const [agentId, versionId] = [randomUUID(), randomUUID()]
  await client.query("INSERT INTO scriptum_agents (organization_id, id, key, name, created_by) VALUES ($1, $2, $3, 'Writer', 'ana')", [org, agentId, agentId])
  await client.query(`INSERT INTO scriptum_agent_versions (organization_id, id, agent_id, number, instructions, model, autonomy, limits, created_by)
    VALUES ($1, $2, $3, 1, 'i', '{}', 'propose', '{}', 'ana')`, [org, versionId, agentId])
  return { agentId, versionId }
}
async function run(client: pg.ClientBase, ids: Ids) {
  const { agentId, versionId } = await agent(client, ids)
  const runId = randomUUID()
  await client.query(`INSERT INTO scriptum_runs (organization_id, id, intent_id, intent_payload_hash, delegator_id, agent_id, agent_version_id, agent_version, capability, limits, state, task_kind, post_id, target_language, read_languages, task_input)
    VALUES ($1, $2, $3, 'h', 'ana', $4, $5, '1', '{}', '{}', 'queued', 'revision', $6, 'pt-BR', ARRAY['pt-BR'], '{}')`, [ids.org, runId, runId, agentId, versionId, ids.postId])
  await client.query("INSERT INTO scriptum_run_memory (organization_id, run_id) VALUES ($1, $2)", [ids.org, runId])
  return { runId, agentId, versionId }
}
const propose = async (client: pg.ClientBase, ids: Ids) => {
  const { runId, agentId, versionId } = await run(client, ids)
  await client.query(`INSERT INTO scriptum_run_tool_calls (organization_id, run_id, tool_call_id, tool, step_index, args_hash, situation)
    VALUES ($1, $2, 'call', 'propose_revision', 0, $3, 'executed')`, [ids.org, runId, "a".repeat(64)])
  await client.query(`INSERT INTO scriptum_proposals (organization_id, id, kind, post_id, target_language, target_base_revision_id, agent_version, executor_id, agent_id, agent_version_id, run_id, tool_call_id, state, media_keys, result)
    VALUES ($1, $2, 'revision', $3, 'pt-BR', $4, '1', 'worker', $5, $6, $7, 'call', 'pending', '[]', '{}')`, [ids.org, randomUUID(), ids.postId, ids.p1, agentId, versionId, runId])
  await event(client, ids, "proposal.created.run")
}

export const writers: Record<string, Writer> = {
  ...editorial,
  startRun: { waitsOn: "scriptum_posts", lock: lockPostShared, async write(client, ids) { await run(client, ids); await event(client, ids, "run.queued") } },
  propose_revision: { waitsOn: "scriptum_posts", lock: lockPostShared, write: propose },
}
