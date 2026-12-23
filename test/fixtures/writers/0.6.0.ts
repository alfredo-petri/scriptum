import { randomUUID } from "node:crypto"
import { event, lockPolicy } from "./0.4.2.ts"
import { agent, writers as automation, type Writer } from "./0.5.0.ts"

/** Write protocol of 0.6.0, frozen: 0.5.0 plus agent schedules, over the same migration 0004. */
export { seed, validate, type Ids, type Writer } from "./0.5.0.ts"

export const writers: Record<string, Writer> = {
  ...automation,
  createAgentSchedule: {
    waitsOn: "scriptum_posts",
    async lock(client, ids) {
      await lockPolicy(client, ids)
      await client.query("SELECT id FROM scriptum_posts WHERE organization_id = $1 AND id = $2 FOR SHARE", [ids.org, ids.postId])
    },
    async write(client, ids) {
      const { agentId, versionId } = await agent(client, ids)
      await client.query(`INSERT INTO scriptum_agent_schedules (organization_id, id, agent_id, agent_version_id, owner_id, task_input, task_kind, post_id, target_language, read_languages, interval_minutes, anchor_at, start_at, next_run_at, limits, state)
        VALUES ($1, $2, $3, $4, 'ana', '{}', 'revision', $5, 'pt-BR', ARRAY['pt-BR'], 60, clock_timestamp(), clock_timestamp(), clock_timestamp(), '{}', 'active')`, [ids.org, randomUUID(), agentId, versionId, ids.postId])
      await event(client, ids, "agent_schedule.created")
    },
  },
}
