import { randomUUID } from "node:crypto"
import type pg from "pg"
import { event, lockPolicy, type Ids } from "./0.4.2.ts"
import { agent } from "./0.5.0.ts"

/**
 * Write protocol of the delegated worker in 0.5.0 to 0.7.0, frozen: the order of its locks and the columns it names, over
 * the tables of migration 0004. The files of 0.5.0 and 0.6.0 hold the other writers. None of them knows `allowed_attempt`.
 */
export interface WorkerIds extends Ids { runId: string; agentId: string }
export interface WorkerWriter {
  /** Up to the lock of the run, which every one of these commands takes before it touches a call. */
  lock(client: pg.ClientBase, ids: WorkerIds): Promise<unknown>
  write(client: pg.ClientBase, ids: WorkerIds): Promise<unknown>
}

const hash = "a".repeat(64)
const key = (ids: WorkerIds) => [ids.org, ids.runId]
export async function insertCall(client: pg.ClientBase, ids: WorkerIds, toolCallId: string, tool: string, situation: string) {
  await client.query(`INSERT INTO scriptum_run_tool_calls (organization_id, run_id, tool_call_id, tool, step_index, args_hash, situation, status, bytes, created_at, updated_at)
    VALUES ($1, $2, $3, $4, 0, $5, $6, NULL, NULL, DEFAULT, DEFAULT) ON CONFLICT DO NOTHING RETURNING tool_call_id`, [...key(ids), toolCallId, tool, hash, situation])
}
const approval = (client: pg.ClientBase, ids: WorkerIds, toolCallId: string, state: string) =>
  client.query(`INSERT INTO scriptum_approvals (organization_id, id, run_id, tool_call_id, tool, effect, arguments, state)
    VALUES ($1, $3, $2, $4, 'mcp:crm/send', 'external', '{}', $5)`, [...key(ids), randomUUID(), toolCallId, state])

/** A run in its first attempt with an open step, a budget, an allowed call, an approved one and a pending one. */
export async function seedRun(client: pg.ClientBase, ids: Ids): Promise<WorkerIds> {
  const { agentId, versionId } = await agent(client, ids)
  const run: WorkerIds = { ...ids, runId: randomUUID(), agentId }
  await client.query(`INSERT INTO scriptum_runs (organization_id, id, intent_id, intent_payload_hash, delegator_id, delegation_id, agent_id, agent_version_id, agent_version, capability, limits, state, current_attempt, task_kind, post_id, target_language, read_languages, task_input, started_at, active_since, lease_hash, lease_expires_at)
    VALUES ($1, $2::uuid, $2::uuid::text, 'h', 'ana', 'd', $3, $4, '1', '{}', '{}', 'running', 1, 'revision', $5, 'pt-BR', ARRAY['pt-BR'], '{}', clock_timestamp(), clock_timestamp(), $6, clock_timestamp() + interval '1 minute')`, [...key(run), agentId, versionId, ids.postId, hash])
  await client.query("INSERT INTO scriptum_run_memory (organization_id, run_id, epoch) VALUES ($1, $2, 1)", key(run))
  await client.query(`INSERT INTO scriptum_run_attempts (organization_id, run_id, attempt, lease_hash, executor_id, lease_ms, lease_expires_at)
    VALUES ($1, $2, 1, $3, 'worker', 60000, clock_timestamp() + interval '1 minute')`, [...key(run), hash])
  await client.query(`INSERT INTO scriptum_run_steps (organization_id, run_id, step_index, attempt, estimated_input_tokens, granted_max_output_tokens, reserved_micros)
    VALUES ($1, $2, 0, 1, 1, 1, 10)`, key(run))
  await client.query("INSERT INTO scriptum_budgets (organization_id, limit_micros) VALUES ($1, 1000) ON CONFLICT DO NOTHING", [ids.org])
  await client.query(`INSERT INTO scriptum_budget_periods (organization_id, period, limit_micros, reserved_micros) VALUES ($1, '2026-05', 1000, 10)
    ON CONFLICT DO NOTHING`, [ids.org])
  await insertCall(client, run, "allowed", "host:lookup", "allowed")
  for (const state of ["approved", "pending"]) {
    await insertCall(client, run, state, "mcp:crm/send", state)
    await approval(client, run, state, state)
  }
  return run
}

const lockRun = async (client: pg.ClientBase, ids: WorkerIds) => {
  await lockPolicy(client, ids)
  await client.query("SELECT id FROM scriptum_agents WHERE organization_id = $1 AND id = $2 FOR SHARE", [ids.org, ids.agentId])
  await client.query("SELECT id FROM scriptum_runs WHERE organization_id = $1 AND id = $2 FOR UPDATE", key(ids))
}
const lockAttempt = (client: pg.ClientBase, ids: WorkerIds) =>
  client.query("SELECT attempt FROM scriptum_run_attempts WHERE organization_id = $1 AND run_id = $2 AND attempt = 1 FOR UPDATE", key(ids))
const readCall = (client: pg.ClientBase, ids: WorkerIds, toolCallId: string) =>
  client.query(`SELECT organization_id, run_id, tool_call_id, tool, step_index, args_hash, situation, status, bytes, created_at, updated_at
    FROM scriptum_run_tool_calls WHERE organization_id = $1 AND run_id = $2 AND tool_call_id = $3 FOR UPDATE`, [...key(ids), toolCallId])
const setCall = (client: pg.ClientBase, ids: WorkerIds, toolCallId: string, set: string) =>
  client.query(`UPDATE scriptum_run_tool_calls SET updated_at = clock_timestamp(), ${set} WHERE organization_id = $1 AND run_id = $2 AND tool_call_id = $3`, [...key(ids), toolCallId])
async function renew(client: pg.ClientBase, ids: WorkerIds) {
  await client.query("UPDATE scriptum_runs SET updated_at = clock_timestamp(), lease_expires_at = clock_timestamp() + interval '1 minute' WHERE organization_id = $1 AND id = $2", key(ids))
  await client.query("UPDATE scriptum_run_attempts SET lease_expires_at = clock_timestamp() + interval '1 minute' WHERE organization_id = $1 AND run_id = $2 AND attempt = 1 AND ended_at IS NULL", key(ids))
}
const lockBudget = async (client: pg.ClientBase, ids: WorkerIds) => {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`scriptum.budget:${ids.org}:*`])
  await client.query("SELECT id FROM scriptum_budgets WHERE organization_id = $1 AND agent_id IS NULL FOR UPDATE", [ids.org])
  await client.query("SELECT id FROM scriptum_budget_periods WHERE organization_id = $1 AND agent_id IS NULL FOR UPDATE", [ids.org])
}

export const writers: Record<string, WorkerWriter> = {
  "callRunTool, new call": {
    lock: lockRun,
    async write(client, ids) {
      await lockAttempt(client, ids)
      await readCall(client, ids, "new")
      await insertCall(client, ids, "new", "host:lookup", "allowed")
      await renew(client, ids)
    },
  },
  // 0.7.0 answers `allowed` to a known call without writing to it.
  "callRunTool, approved call": {
    lock: lockRun,
    async write(client, ids) {
      await lockAttempt(client, ids)
      await readCall(client, ids, "approved")
      await renew(client, ids)
    },
  },
  recordToolResult: {
    lock: lockRun,
    async write(client, ids) {
      await lockAttempt(client, ids)
      await readCall(client, ids, "allowed")
      await setCall(client, ids, "allowed", "situation = 'executed', status = 'ok', bytes = 6")
      await renew(client, ids)
    },
  },
  // Cancels a pending call after it locked the budget: the opposite order of a run that ends with an open step.
  "settleStep after a revocation": {
    lock: lockRun,
    async write(client, ids) {
      await lockAttempt(client, ids)
      await client.query("SELECT step_index FROM scriptum_run_steps WHERE organization_id = $1 AND run_id = $2 AND step_index = 0 FOR UPDATE", key(ids))
      await client.query("SELECT id FROM scriptum_approvals WHERE organization_id = $1 AND run_id = $2 FOR UPDATE", key(ids))
      await lockBudget(client, ids)
      await client.query("UPDATE scriptum_run_steps SET cost_micros = 5, input_tokens = 1, output_tokens = 1, duration_ms = 1, finish_reason = 'stop', settled_at = clock_timestamp() WHERE organization_id = $1 AND run_id = $2 AND step_index = 0 AND settled_at IS NULL", key(ids))
      await client.query("UPDATE scriptum_budget_periods SET settled_micros = settled_micros + 5, reserved_micros = greatest(reserved_micros - 10, 0) WHERE organization_id = $1 AND agent_id IS NULL", [ids.org])
      await client.query("INSERT INTO scriptum_budget_ledger (organization_id, period, run_id, kind, amount_micros) VALUES ($1, '2026-05', $2, 'settle', 5)", key(ids))
      await end(client, ids)
    },
  },
  "finishRun with an open step": {
    lock: lockRun,
    async write(client, ids) {
      await lockAttempt(client, ids)
      await setCall(client, ids, "pending", "situation = 'cancelled'")
      await lockBudget(client, ids)
      await client.query("INSERT INTO scriptum_budget_ledger (organization_id, period, run_id, kind, amount_micros) VALUES ($1, '2026-05', $2, 'settle', 10)", key(ids))
      await end(client, ids)
    },
  },
}

async function end(client: pg.ClientBase, ids: WorkerIds) {
  await setCall(client, ids, "pending", "situation = 'cancelled'")
  await client.query("UPDATE scriptum_approvals SET state = 'cancelled' WHERE organization_id = $1 AND run_id = $2 AND state = 'pending'", key(ids))
  await client.query("UPDATE scriptum_run_attempts SET ended_at = clock_timestamp(), end_reason = 'revoked' WHERE organization_id = $1 AND run_id = $2 AND attempt = 1 AND ended_at IS NULL", key(ids))
  await client.query("UPDATE scriptum_runs SET updated_at = clock_timestamp(), state = 'failed', end_reason = 'revoked', ended_at = clock_timestamp(), active_since = NULL, lease_hash = NULL, lease_expires_at = NULL WHERE organization_id = $1 AND id = $2", key(ids))
  await event(client, ids, "run.failed")
}
