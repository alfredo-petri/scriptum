import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, expect, it } from "vitest"
import type pg from "pg"
import { migrate, migrationsDirectory } from "../src/postgres/index.ts"
import { createTestDatabase, type TestDatabase } from "./support/database.ts"

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0)) await step() })

async function database() {
  const db = await createTestDatabase()
  cleanup.push(() => db.drop())
  return db
}

function directory(files: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "scriptum-migrations-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  for (const file of files) copyFileSync(join(migrationsDirectory, file), join(dir, file))
  return dir
}

const newTables = [
  "scriptum_skills", "scriptum_skill_versions", "scriptum_agents", "scriptum_agent_versions",
  "scriptum_agent_version_skills", "scriptum_budgets", "scriptum_budget_periods", "scriptum_budget_ledger",
  "scriptum_run_memory", "scriptum_runs", "scriptum_run_attempts", "scriptum_run_steps",
  "scriptum_run_tool_calls", "scriptum_approvals", "scriptum_agent_schedules",
  "scriptum_agent_schedule_triggers", "scriptum_retention_decisions", "scriptum_retention_attempts",
  "scriptum_agent_schedule_resumptions",
]

async function seedCatalog(db: TestDatabase, org: string) {
  const postId = randomUUID()
  const revisionId = randomUUID()
  const agentId = randomUUID()
  const versionId = randomUUID()
  const runId = randomUUID()
  const operationId = randomUUID()
  const toolCallId = `call-${randomUUID()}`
  await db.fresh("INSERT INTO scriptum_posts (organization_id, id, created_by) VALUES ($1,$2,'seed')", [org, postId])
  await db.fresh(`INSERT INTO scriptum_revisions (organization_id,id,post_id,language,state,author_id,title,slug,excerpt,metadata,document)
    VALUES ($1,$2,$3,'en','draft','seed','T','t','','{}','{}')`, [org, revisionId, postId])
  await db.fresh(`INSERT INTO scriptum_agents (organization_id,id,key,name,created_by) VALUES ($1,$2,$3,'Agent','seed')`, [org, agentId, `agent-${agentId}`])
  await db.fresh(`INSERT INTO scriptum_agent_versions (organization_id,id,agent_id,number,instructions,model,autonomy,limits,created_by)
    VALUES ($1,$2,$3,1,'i','{}','propose','{}','seed')`, [org, versionId, agentId])
  await db.fresh(`UPDATE scriptum_agents SET current_version_id=$1 WHERE organization_id=$2 AND id=$3`, [versionId, org, agentId])
  await db.fresh(`INSERT INTO scriptum_runs (organization_id,id,intent_id,intent_payload_hash,delegator_id,agent_id,agent_version_id,agent_version,capability,limits,state,task_kind,post_id,target_language,read_languages)
    VALUES ($1,$2,$3,'h','human',$4,$5,'1','{}','{}','queued','revision',$6,'en',ARRAY['en'])`,
    [org, runId, `intent-${runId}`, agentId, versionId, postId])
  await db.fresh(`INSERT INTO scriptum_run_tool_calls (organization_id,run_id,tool_call_id,tool,step_index,args_hash,situation)
    VALUES ($1,$2,$3,'propose_revision',0,$4,'executed')`, [org, runId, toolCallId, "a".repeat(64)])
  await db.fresh(`INSERT INTO scriptum_operations (organization_id,id,key_hash,payload_hash,delegator_id,post_id,source_language,source_revision_id,target_language,agent,options,limits,generation,status)
    VALUES ($1,$2,$3,'p','seed',$4,'en',$5,'pt-BR','{}','{}','{}','initial','requested')`,
    [org, operationId, `key-${randomUUID()}`, postId, revisionId])
  return { org, postId, revisionId, agentId, versionId, runId, operationId, toolCallId }
}

async function expectReject(db: TestDatabase, sql: string, values: unknown[]) {
  try {
    await db.fresh(sql, values)
  } catch {
    return
  }
  throw new Error(`Expected SQL to be rejected: ${sql.slice(0, 80)}`)
}

let shared: TestDatabase
beforeAll(async () => {
  shared = await createTestDatabase()
  await migrate(shared.pool())
})
afterAll(async () => { await shared?.drop() })

it("G14: migrate validates lockTimeoutMs before the transaction and leaves no schema", async () => {
  const db = await database()
  for (const bad of [0, -1, 1.5, 600_001, "500" as unknown as number, Number.NaN]) {
    await expect(migrate(db.pool(), undefined, { lockTimeoutMs: bad })).rejects.toThrow(/lockTimeoutMs/)
  }
  expect(await db.fresh("SELECT to_regclass('scriptum_migrations') AS name")).toEqual([{ name: null }])
  expect(await migrate(db.pool(), undefined, { lockTimeoutMs: 1 })).toEqual({
    applied: ["0001_editorial_core.sql", "0002_editorial_content.sql", "0003_taxonomy_schedules.sql", "0004_agents.sql", "0005_community.sql", "0006_call_release.sql"],
  })
})

const release05 = () => directory(["0001_editorial_core.sql", "0002_editorial_content.sql", "0003_taxonomy_schedules.sql", "0004_agents.sql"])

it("G14: lock timeout rolls back 0004 fully and a retry completes; a simulated 0.4 writer waits without deadlock", async () => {
  const db = await database()
  const before = directory(["0001_editorial_core.sql", "0002_editorial_content.sql", "0003_taxonomy_schedules.sql"])
  await migrate(db.pool(), before)
  const postId = randomUUID()
  await db.fresh("INSERT INTO scriptum_posts (organization_id,id,created_by) VALUES ('o',$1,'seed')", [postId])

  const writer = await db.pool().connect()
  try {
    await writer.query("BEGIN")
    await writer.query("UPDATE scriptum_posts SET created_by=created_by WHERE organization_id='o' AND id=$1", [postId])
    const timedOut = migrate(db.pool(), release05(), { lockTimeoutMs: 150 })
    await expect(timedOut).rejects.toMatchObject({ code: "55P03" })
    expect(await db.fresh("SELECT to_regclass('scriptum_skills') AS name")).toEqual([{ name: null }])
    expect(await db.fresh("SELECT name FROM scriptum_migrations WHERE name='0004_agents.sql'")).toEqual([])
    await writer.query("ROLLBACK")
  } finally {
    writer.release()
  }
  expect(await migrate(db.pool(), release05(), { lockTimeoutMs: 5_000 })).toEqual({ applied: ["0004_agents.sql"] })

  // A second simulated 0.4 writer holds a row lock while the migration waits; committing it lets 0004 finish.
  const db2 = await database()
  const before2 = directory(["0001_editorial_core.sql", "0002_editorial_content.sql", "0003_taxonomy_schedules.sql"])
  await migrate(db2.pool(), before2)
  const post2 = randomUUID()
  await db2.fresh("INSERT INTO scriptum_posts (organization_id,id,created_by) VALUES ('o',$1,'seed')", [post2])
  const writer2 = await db2.pool().connect()
  try {
    await writer2.query("BEGIN")
    await writer2.query("UPDATE scriptum_posts SET created_by=created_by WHERE organization_id='o' AND id=$1", [post2])
    const pending = migrate(db2.pool(), release05(), { lockTimeoutMs: 5_000 })
    const deadline = Date.now() + 4_000
    for (;;) {
      const waiting = await db2.fresh("SELECT 1 FROM pg_locks WHERE NOT granted AND relation = 'scriptum_posts'::regclass")
      if (waiting.length > 0) break
      if (Date.now() > deadline) throw new Error("The migration never waited for the open writer")
    }
    await writer2.query("COMMIT")
    expect(await pending).toEqual({ applied: ["0004_agents.sql"] })
  } finally {
    writer2.release()
  }
})

it("G14: SQL metadata covers all new tables, CHECKs, FKs, indexes and triggers", async () => {
  const tables = (await shared.fresh<{ table_name: string }>(`SELECT table_name FROM information_schema.tables
    WHERE table_schema='public' AND table_name LIKE 'scriptum_%' ORDER BY 1`)).map(row => row.table_name)
  for (const table of [...newTables, "scriptum_proposals", "scriptum_posts"]) expect(tables).toContain(table)
  expect(tables).toHaveLength(44)

  const triggers = (await shared.fresh<{ tgname: string }>(`SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal ORDER BY 1`)).map(row => row.tgname)
  for (const trigger of [
    "scriptum_skill_versions_immutable", "scriptum_agent_versions_immutable", "scriptum_agent_version_skills_immutable",
    "scriptum_budget_ledger_immutable", "scriptum_agent_schedule_resumptions_immutable", "scriptum_run_memory_guard",
    "scriptum_runs_guard", "scriptum_run_steps_guard", "scriptum_run_attempts_guard", "scriptum_approvals_guard",
    "scriptum_agent_schedules_guard", "scriptum_retention_decisions_guard", "scriptum_retention_attempts_guard",
    "scriptum_proposals_guard", "scriptum_agents_current_version_check",
  ]) expect(triggers).toContain(trigger)

  const constraintRows = await shared.fresh<{ conname: string; def: string }>(`SELECT conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE connamespace='public'::regnamespace`)
  const constraintNames = new Set(constraintRows.map(row => row.conname))
  const constraintText = constraintRows.map(row => `${row.conname}: ${row.def}`).join("\n")
  for (const check of [
    "scriptum_run_tool_calls_situation_check", "scriptum_run_tool_calls_result_pair_check",
    "scriptum_runs_end_reason_check", "scriptum_proposals_origin_check", "scriptum_proposals_usage_check",
    "scriptum_agent_schedules_scope_check", "scriptum_agent_schedules_input_check", "scriptum_retention_decisions_confirmed_check",
  ]) expect(constraintNames.has(check), check).toBe(true)
  expect(constraintText).toContain("invalid_input")
  expect(constraintText).toContain("agent_archived")
  const scheduleVersionFk = constraintRows.find(row => row.conname === "scriptum_agent_schedules_version_fkey")!
  expect(scheduleVersionFk.def).toContain("(organization_id, agent_id, agent_version_id)")
  const runVersionFk = constraintRows.find(row => row.conname === "scriptum_runs_agent_version_fkey")!
  expect(runVersionFk.def).toContain("(organization_id, agent_id, agent_version_id)")
  expect(await shared.fresh(`SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname IN
    ('scriptum_budgets_org_scope','scriptum_budgets_agent_scope','scriptum_budget_periods_org_scope','scriptum_budget_periods_agent_scope','scriptum_run_steps_reservation_key','scriptum_retention_attempts_current','scriptum_proposals_run_tool_call')`)).toHaveLength(7)
})

it("G14: SQL CHECKs for run tool calls, runs, proposals origin combinations and schedules", async () => {
  const org = `org-${randomUUID()}`
  const base = await seedCatalog(shared, org)
  // run_tool_calls: invalid situation, args_hash marker, status/bytes parity.
  await expectReject(shared, `INSERT INTO scriptum_run_tool_calls (organization_id,run_id,tool_call_id,tool,step_index,args_hash,situation)
    VALUES ($1,$2,'bad-tool','x',0,$3,'bogus')`, [org, base.runId, "a".repeat(64)])
  await shared.fresh(`INSERT INTO scriptum_run_tool_calls (organization_id,run_id,tool_call_id,tool,step_index,args_hash,situation)
    VALUES ($1,$2,'json-invalid','x',0,'invalid-json','invalid_input')`, [org, base.runId])
  await expectReject(shared, `INSERT INTO scriptum_run_tool_calls (organization_id,run_id,tool_call_id,tool,step_index,args_hash,situation)
    VALUES ($1,$2,'bad-hash','x',0,'not-a-hash','executed')`, [org, base.runId])
  await expectReject(shared, `INSERT INTO scriptum_run_tool_calls (organization_id,run_id,tool_call_id,tool,step_index,args_hash,situation,status)
    VALUES ($1,$2,'bad-pair','x',0,$3,'executed','ok')`, [org, base.runId, "b".repeat(64)])
  await expectReject(shared, `INSERT INTO scriptum_run_tool_calls (organization_id,run_id,tool_call_id,tool,step_index,args_hash,situation,status,bytes)
    VALUES ($1,$2,'bad-bytes','x',0,$3,'executed','ok',-1)`, [org, base.runId, "b".repeat(64)])

  // runs: end_reason includes agent_archived; scope coherence; immutability and task_input clearing.
  const runId = randomUUID()
  await shared.fresh(`INSERT INTO scriptum_runs (organization_id,id,intent_id,intent_payload_hash,delegator_id,agent_id,agent_version_id,agent_version,capability,limits,state,end_reason,task_kind,post_id,target_language,read_languages,task_input)
    VALUES ($1,$2,'intent','h','human',$3,$4,'1','{}','{}','failed','agent_archived','revision',$5,'en',ARRAY['en'],'{"x":1}')`,
    [org, runId, base.agentId, base.versionId, base.postId])
  await expectReject(shared, `INSERT INTO scriptum_runs (organization_id,id,intent_id,intent_payload_hash,delegator_id,agent_id,agent_version_id,agent_version,capability,limits,state,task_kind,post_id,target_language,read_languages)
    VALUES ($1,$2,'it2','h','human',$3,$4,'1','{}','{}','queued','translation',$5,'en',ARRAY['en'])`,
    [org, randomUUID(), base.agentId, base.versionId, base.postId])
  await expectReject(shared, `UPDATE scriptum_runs SET task_kind='translation' WHERE organization_id=$1 AND id=$2`, [org, runId])
  await shared.fresh(`UPDATE scriptum_runs SET task_input=NULL, purged_at=clock_timestamp() WHERE organization_id=$1 AND id=$2`, [org, runId])
  await expectReject(shared, `UPDATE scriptum_runs SET task_input='{"x":1}' WHERE organization_id=$1 AND id=$2`, [org, runId])
  await expectReject(shared, `UPDATE scriptum_runs SET purged_at=NULL WHERE organization_id=$1 AND id=$2`, [org, runId])
  await expectReject(shared, `UPDATE scriptum_runs SET end_reason='cancelled' WHERE organization_id=$1 AND id=$2`, [org, runId])
  await expectReject(shared, `DELETE FROM scriptum_runs WHERE organization_id=$1 AND id=$2`, [org, runId])

  // proposals: 16 combinations × 2 kinds, only documented combinations accepted.
  const client = await shared.pool().connect()
  try {
    for (const kind of ["translation", "revision"]) {
      for (let mask = 0; mask < 16; mask++) {
        await client.query("BEGIN")
        try {
          const links = [1, 2, 4, 8].map(bit => Boolean(mask & bit))
          const [runBit, toolBit, agentBit, versionBit] = links
          const proposalId = randomUUID()
          const opId = kind === "translation" ? base.operationId : null
          const sourceLanguage = kind === "translation" ? "en" : null
          const sourceRevisionId = kind === "translation" ? base.revisionId : null
          const uniqueOperation = kind === "translation" ? randomUUID() : null
          if (uniqueOperation) {
            await client.query(`INSERT INTO scriptum_operations (organization_id,id,key_hash,payload_hash,delegator_id,post_id,source_language,source_revision_id,target_language,agent,options,limits,generation,status)
              VALUES ($1,$2,$3,'p','seed',$4,'en',$5,'pt-BR','{}','{}','{}','initial','requested')`,
              [org, uniqueOperation, `key-${uniqueOperation}`, base.postId, base.revisionId])
          }
          const sql = `INSERT INTO scriptum_proposals
            (organization_id,id,kind,operation_id,post_id,source_language,source_revision_id,target_language,agent_version,executor_id,run_id,tool_call_id,agent_id,agent_version_id,state,result,usage)
            VALUES ($1,$2,$3,$4,$5,$6,$7,'pt-BR','1','exec', $8,$9,$10,$11,'pending','{}',$12)`
          const params = [
            org, proposalId, kind, uniqueOperation, base.postId, sourceLanguage, sourceRevisionId,
            runBit ? base.runId : null, toolBit ? base.toolCallId : null, agentBit ? base.agentId : null, versionBit ? base.versionId : null,
            kind === "revision" ? null : "{}",
          ]
          const expectedValid = kind === "translation"
            ? (mask === 0 || mask === 15)
            : mask === 15
          if (expectedValid) {
            await client.query(sql, params)
          } else {
            await expect(client.query(sql, params)).rejects.toThrow()
          }
          await client.query("ROLLBACK")
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {})
          throw error
        }
      }
    }
  } finally {
    client.release()
  }
  // revision with usage non-null is rejected; translation with missing operation fields rejected.
  await expectReject(shared, `INSERT INTO scriptum_proposals
    (organization_id,id,kind,operation_id,post_id,source_language,source_revision_id,target_language,agent_version,executor_id,run_id,tool_call_id,agent_id,agent_version_id,state,result,usage)
    VALUES ($1,$2,'revision',NULL,$3,NULL,NULL,'pt-BR','1','exec',$4,$5,$6,$7,'pending','{}','{}')`,
    [org, randomUUID(), base.postId, base.runId, base.toolCallId, base.agentId, base.versionId])
  await expectReject(shared, `INSERT INTO scriptum_proposals
    (organization_id,id,kind,operation_id,post_id,source_language,source_revision_id,target_language,agent_version,executor_id,run_id,tool_call_id,agent_id,agent_version_id,state,result,usage)
    VALUES ($1,$2,'translation',NULL,$3,NULL,NULL,'pt-BR','1','exec',$4,$5,$6,$7,'pending','{}',NULL)`,
    [org, randomUUID(), base.postId, base.runId, base.toolCallId, base.agentId, base.versionId])

  // schedules: scope immutable, task_input cleared only when cancelled, no delete.
  const scheduleId = randomUUID()
  await shared.fresh(`INSERT INTO scriptum_agent_schedules
    (organization_id,id,agent_id,agent_version_id,owner_id,task_input,task_kind,post_id,target_language,read_languages,interval_minutes,anchor_at,start_at,limits,state)
    VALUES ($1,$2,$3,$4,'owner','{"a":1}','revision',$5,'en',ARRAY['en'],15,clock_timestamp(),clock_timestamp(),'{}','active')`,
    [org, scheduleId, base.agentId, base.versionId, base.postId])
  const otherAgent = randomUUID()
  const otherVersion = randomUUID()
  await shared.fresh(`INSERT INTO scriptum_agents (organization_id,id,key,name,created_by) VALUES ($1,$2,$3,'Other','seed')`, [org, otherAgent, `other-${otherAgent}`])
  await shared.fresh(`INSERT INTO scriptum_agent_versions (organization_id,id,agent_id,number,instructions,model,autonomy,limits,created_by)
    VALUES ($1,$2,$3,1,'i','{}','propose','{}','seed')`, [org, otherVersion, otherAgent])
  await expectReject(shared, `INSERT INTO scriptum_agent_schedules
    (organization_id,id,agent_id,agent_version_id,owner_id,task_input,task_kind,post_id,target_language,read_languages,interval_minutes,anchor_at,start_at,limits,state)
    VALUES ($1,$2,$3,$4,'owner','{}','revision',$5,'en',ARRAY['en'],15,clock_timestamp(),clock_timestamp(),'{}','active')`,
    [org, randomUUID(), base.agentId, otherVersion, base.postId])
  await expectReject(shared, `UPDATE scriptum_agent_schedules SET post_id=$1 WHERE organization_id=$2 AND id=$3`, [base.revisionId, org, scheduleId])
  await expectReject(shared, `UPDATE scriptum_agent_schedules SET state='cancelled' WHERE organization_id=$1 AND id=$2`, [org, scheduleId])
  await shared.fresh(`UPDATE scriptum_agent_schedules SET state='cancelled', task_input=NULL, cancelled_at=clock_timestamp() WHERE organization_id=$1 AND id=$2`, [org, scheduleId])
  await expectReject(shared, `UPDATE scriptum_agent_schedules SET state='active', task_input='{}' WHERE organization_id=$1 AND id=$2`, [org, scheduleId])
  await expectReject(shared, `DELETE FROM scriptum_agent_schedules WHERE organization_id=$1 AND id=$2`, [org, scheduleId])
})

it("G14: triggers for memory, steps, attempts, approvals, retention and proposal/pending transitions", async () => {
  const org = `org-${randomUUID()}`
  const base = await seedCatalog(shared, org)

  // run_memory
  const memRun = randomUUID()
  await shared.fresh(`INSERT INTO scriptum_runs (organization_id,id,intent_id,intent_payload_hash,delegator_id,agent_id,agent_version_id,agent_version,capability,limits,state,task_kind,post_id,target_language,read_languages)
    VALUES ($1,$2,'m','h','human',$3,$4,'1','{}','{}','queued','revision',$5,'en',ARRAY['en'])`,
    [org, memRun, base.agentId, base.versionId, base.postId])
  await shared.fresh(`INSERT INTO scriptum_run_memory (organization_id,run_id) VALUES ($1,$2)`, [org, memRun])
  await shared.fresh(`UPDATE scriptum_run_memory SET required=true, epoch=epoch+1, sealed_at=clock_timestamp() WHERE organization_id=$1 AND run_id=$2`, [org, memRun])
  await expectReject(shared, `UPDATE scriptum_run_memory SET required=false WHERE organization_id=$1 AND run_id=$2`, [org, memRun])
  await expectReject(shared, `UPDATE scriptum_run_memory SET epoch=epoch-1 WHERE organization_id=$1 AND run_id=$2`, [org, memRun])
  await expectReject(shared, `UPDATE scriptum_run_memory SET sealed_at=NULL WHERE organization_id=$1 AND run_id=$2`, [org, memRun])
  await expectReject(shared, `DELETE FROM scriptum_run_memory WHERE organization_id=$1 AND run_id=$2`, [org, memRun])

  // run_steps
  await shared.fresh(`INSERT INTO scriptum_run_steps (organization_id,run_id,step_index,attempt,estimated_input_tokens,granted_max_output_tokens,reserved_micros) VALUES ($1,$2,0,1,10,1000,100)`, [org, base.runId])
  await shared.fresh(`UPDATE scriptum_run_steps SET cost_micros=90, settled_at=clock_timestamp() WHERE organization_id=$1 AND run_id=$2 AND step_index=0`, [org, base.runId])
  await expectReject(shared, `UPDATE scriptum_run_steps SET cost_micros=80 WHERE organization_id=$1 AND run_id=$2 AND step_index=0`, [org, base.runId])
  await expectReject(shared, `DELETE FROM scriptum_run_steps WHERE organization_id=$1 AND run_id=$2 AND step_index=0`, [org, base.runId])

  // run_attempts
  await shared.fresh(`INSERT INTO scriptum_run_attempts (organization_id,run_id,attempt,lease_hash,executor_id,lease_ms,lease_expires_at)
    VALUES ($1,$2,1,'hash','exec',60000,clock_timestamp()+interval '1 minute')`, [org, base.runId])
  await shared.fresh(`UPDATE scriptum_run_attempts SET lease_expires_at=lease_expires_at+interval '1 minute' WHERE organization_id=$1 AND run_id=$2 AND attempt=1`, [org, base.runId])
  await shared.fresh(`UPDATE scriptum_run_attempts SET ended_at=clock_timestamp(), end_reason='worker_failed' WHERE organization_id=$1 AND run_id=$2 AND attempt=1`, [org, base.runId])
  await expectReject(shared, `UPDATE scriptum_run_attempts SET end_reason='completed' WHERE organization_id=$1 AND run_id=$2 AND attempt=1`, [org, base.runId])
  await expectReject(shared, `DELETE FROM scriptum_run_attempts WHERE organization_id=$1 AND run_id=$2 AND attempt=1`, [org, base.runId])

  // approvals
  const approvalId = randomUUID()
  await shared.fresh(`INSERT INTO scriptum_approvals (organization_id,id,run_id,tool_call_id,tool,effect,arguments,state)
    VALUES ($1,$2,$3,$4,'read','read','{"x":1}','pending')`, [org, approvalId, base.runId, base.toolCallId])
  await shared.fresh(`UPDATE scriptum_approvals SET state='approved', decided_by='human', decided_at=clock_timestamp() WHERE organization_id=$1 AND id=$2`, [org, approvalId])
  await shared.fresh(`UPDATE scriptum_approvals SET arguments=NULL WHERE organization_id=$1 AND id=$2`, [org, approvalId])
  await expectReject(shared, `UPDATE scriptum_approvals SET state='denied' WHERE organization_id=$1 AND id=$2`, [org, approvalId])
  await expectReject(shared, `UPDATE scriptum_approvals SET arguments='{}' WHERE organization_id=$1 AND id=$2`, [org, approvalId])
  await expectReject(shared, `DELETE FROM scriptum_approvals WHERE organization_id=$1 AND id=$2`, [org, approvalId])

  // retention decisions
  const decId = randomUUID()
  await shared.fresh(`INSERT INTO scriptum_retention_decisions (organization_id,decision_id,run_id,trigger,actor_id,remove_required,fence_epoch,state)
    VALUES ($1,$2,$3,'manual','human',true,1,'authorized')`, [org, decId, base.runId])
  await shared.fresh(`UPDATE scriptum_retention_decisions SET remove_confirmed_at=clock_timestamp() WHERE organization_id=$1 AND decision_id=$2`, [org, decId])
  await expectReject(shared, `UPDATE scriptum_retention_decisions SET remove_confirmed_at=clock_timestamp() WHERE organization_id=$1 AND decision_id=$2`, [org, decId])
  await shared.fresh(`UPDATE scriptum_retention_decisions SET state='completed', completed_at=clock_timestamp() WHERE organization_id=$1 AND decision_id=$2`, [org, decId])
  await expectReject(shared, `UPDATE scriptum_retention_decisions SET state='authorized', completed_at=NULL WHERE organization_id=$1 AND decision_id=$2`, [org, decId])
  await expectReject(shared, `DELETE FROM scriptum_retention_decisions WHERE organization_id=$1 AND decision_id=$2`, [org, decId])

  // retention attempts
  const attemptId = randomUUID()
  // Use a fresh run/decision so unique(org,run) of decisions holds.
  const Run2 = randomUUID()
  await shared.fresh(`INSERT INTO scriptum_runs (organization_id,id,intent_id,intent_payload_hash,delegator_id,agent_id,agent_version_id,agent_version,capability,limits,state,task_kind,post_id,target_language,read_languages)
    VALUES ($1,$2,'r2','h','human',$3,$4,'1','{}','{}','queued','revision',$5,'en',ARRAY['en'])`,
    [org, Run2, base.agentId, base.versionId, base.postId])
  const dec2 = randomUUID()
  await shared.fresh(`INSERT INTO scriptum_retention_decisions (organization_id,decision_id,run_id,trigger,actor_id,remove_required,fence_epoch,state)
    VALUES ($1,$2,$3,'automatic',NULL,true,1,'authorized')`, [org, dec2, Run2])
  await shared.fresh(`INSERT INTO scriptum_retention_attempts (organization_id,attempt_id,run_id,decision_id,attempt,token_hash,attempt_expires_at)
    VALUES ($1,$2,$3,$4,1,'hash',clock_timestamp()+interval '1 minute')`, [org, attemptId, Run2, dec2])
  await shared.fresh(`UPDATE scriptum_retention_attempts SET done_at=clock_timestamp() WHERE organization_id=$1 AND attempt_id=$2`, [org, attemptId])
  await expectReject(shared, `UPDATE scriptum_retention_attempts SET superseded_at=clock_timestamp() WHERE organization_id=$1 AND attempt_id=$2`, [org, attemptId])
  await expectReject(shared, `DELETE FROM scriptum_retention_attempts WHERE organization_id=$1 AND attempt_id=$2`, [org, attemptId])
  // Unique partial current attempt: a second current attempt for the same run is rejected.
  const dec3 = randomUUID()
  const Run3 = randomUUID()
  await shared.fresh(`INSERT INTO scriptum_runs (organization_id,id,intent_id,intent_payload_hash,delegator_id,agent_id,agent_version_id,agent_version,capability,limits,state,task_kind,post_id,target_language,read_languages)
    VALUES ($1,$2,'r3','h','human',$3,$4,'1','{}','{}','queued','revision',$5,'en',ARRAY['en'])`,
    [org, Run3, base.agentId, base.versionId, base.postId])
  await shared.fresh(`INSERT INTO scriptum_retention_decisions (organization_id,decision_id,run_id,trigger,actor_id,remove_required,fence_epoch,state)
    VALUES ($1,$2,$3,'automatic',NULL,false,NULL,'authorized')`, [org, dec3, Run3])
  await shared.fresh(`INSERT INTO scriptum_retention_attempts (organization_id,run_id,decision_id,attempt,token_hash,attempt_expires_at)
    VALUES ($1,$2,$3,1,'h',clock_timestamp()+interval '1 minute')`, [org, Run3, dec3])
  await expectReject(shared, `INSERT INTO scriptum_retention_attempts (organization_id,run_id,decision_id,attempt,token_hash,attempt_expires_at)
    VALUES ($1,$2,$3,2,'h',clock_timestamp()+interval '1 minute')`, [org, Run3, dec3])

  // proposal trigger protects result and final state.
  const propId = randomUUID()
  await shared.fresh(`INSERT INTO scriptum_proposals (organization_id,id,kind,operation_id,post_id,source_language,source_revision_id,target_language,agent_version,executor_id,state,result,usage)
    VALUES ($1,$2,'translation',$3,$4,'en',$5,'pt-BR','1','exec','pending','{}','{}')`,
    [org, propId, base.operationId, base.postId, base.revisionId])
  await expectReject(shared, `UPDATE scriptum_proposals SET result='{"x":1}' WHERE organization_id=$1 AND id=$2`, [org, propId])
  await shared.fresh(`UPDATE scriptum_proposals SET state='rejected', decided_by='human', decided_at=clock_timestamp() WHERE organization_id=$1 AND id=$2`, [org, propId])
  await expectReject(shared, `UPDATE scriptum_proposals SET state='accepted' WHERE organization_id=$1 AND id=$2`, [org, propId])
  await expectReject(shared, `DELETE FROM scriptum_proposals WHERE organization_id=$1 AND id=$2`, [org, propId])
})

