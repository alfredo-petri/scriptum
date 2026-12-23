import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import { createPostgresStore } from "../src/postgres/index.ts"
import { createScriptum, type AgentsRunner, type Context, type JsonObject, type ModelRegistryPort, type ToolRegistryPort } from "../src/index.ts"
import { blocks, createWorld, organization, unwrap, type World } from "./support/world.ts"

let world: World
let service!: ReturnType<typeof createScriptum>
let run!: ReturnType<typeof createScriptum> & AgentsRunner
let modelsCalls = 0
let toolsCalls = 0
const modelDescriptions = new Map<string, { provider: string; modelId: string; maxOutputTokens: number; pricing: { inputMicrosPerMillion: number; outputMicrosPerMillion: number } }>()
const toolDescriptions = new Map<string, { toolId: string; source: "host" | "mcp"; server?: string; effect: "read" | "external"; inputSchema: JsonObject; description?: string; authoring: boolean }>()

const models: ModelRegistryPort = {
  async describe({ capability }) {
    modelsCalls += 1
    return modelDescriptions.get(capability) ?? null
  },
}
const tools: ToolRegistryPort = {
  async describe({ toolId }) {
    toolsCalls += 1
    return toolDescriptions.get(toolId) ?? null
  },
}

beforeAll(async () => {
  world = await createWorld(1)
  service = createScriptum({
    store: createPostgresStore({ pool: world.db.pool() }),
    policy: world.policy,
    blocks,
    languages: ["en", "pt-BR", "es"],
    telemetry: { record: event => { world.telemetry.push(event) } },
    agents: { enabled: true, models, tools },
  })
  run = service as typeof service & AgentsRunner
})
afterAll(async () => { await world?.close() })

function ctx(worldOrg: ReturnType<typeof organization>, id: string): Context {
  world.policy.grant(worldOrg.id, `actor:${id}`, ["agent.manage", "agent.read"], ["*"])
  return { organizationId: worldOrg.id, actor: { id, kind: "human" } }
}

it("S3a: skill and agent catalog versions are immutable, validated and activated under locks", async () => {
  const org = organization(world)
  const human = ctx(org, `human-${randomUUID()}`)
  const { skillId } = unwrap(await run.createSkill(human, { key: "tone", name: "Tone" }))
  expect(await run.createSkill(human, { key: "tone", name: "Again" })).toMatchObject({ ok: false, error: { code: "conflict" } })
  const v1 = unwrap(await run.createSkillVersion(human, { skillId, expectedLatestNumber: 0, instructions: "Be clear", requiredTools: ["host:glossary"] }))
  expect(v1.number).toBe(1)
  expect(await run.createSkillVersion(human, { skillId, expectedLatestNumber: 0, instructions: "stale", requiredTools: [] })).toMatchObject({ ok: false, error: { code: "conflict" } })
  expect(unwrap(await run.getSkillVersion(human, { skillVersionId: v1.skillVersionId }))).toMatchObject({ skillId, number: 1, requiredTools: ["host:glossary"] })
  expect(unwrap(await run.listSkills(human, { limit: 10 }))).toMatchObject({ items: [{ skillId, key: "tone", name: "Tone" }], cursor: null })

  const { agentId } = unwrap(await run.createAgent(human, { key: "writer", name: "Writer", description: "Helps" }))
  expect(await run.createAgent(human, { key: "writer", name: "Again" })).toMatchObject({ ok: false, error: { code: "conflict" } })
  modelDescriptions.set("translate.quality", {
    provider: "provider-a", modelId: "model-a", maxOutputTokens: 8_000,
    pricing: { inputMicrosPerMillion: 1_000, outputMicrosPerMillion: 2_000 },
  })
  toolDescriptions.set("host:glossary", { toolId: "host:glossary", source: "host", effect: "read", inputSchema: { type: "object" }, authoring: false })
  toolDescriptions.set("mcp:crm/lookup", { toolId: "mcp:crm/lookup", source: "mcp", server: "crm", effect: "external", inputSchema: { type: "object" }, authoring: false })
  toolDescriptions.set("host:publish", { toolId: "host:publish", source: "host", effect: "external", inputSchema: { type: "object" }, authoring: true })

  // Skill requiring a missing tool is rejected; authoring tools are rejected; mcp cannot declare read.
  expect(await run.createAgentVersion(human, {
    agentId, expectedLatestNumber: 0, instructions: "Write", skillVersionIds: [v1.skillVersionId],
    model: { capability: "translate.quality" }, tools: [], autonomy: "propose", outputs: ["revision"],
  })).toMatchObject({ ok: false, error: { code: "invalid_input" } })
  expect(await run.createAgentVersion(human, {
    agentId, expectedLatestNumber: 0, instructions: "Write", skillVersionIds: [],
    model: { capability: "translate.quality" }, tools: ["host:publish"], autonomy: "propose", outputs: ["revision"],
  })).toMatchObject({ ok: false, error: { code: "invalid_input" } })
  toolDescriptions.set("mcp:bad/read", { toolId: "mcp:bad/read", source: "mcp", effect: "read", inputSchema: { type: "object" }, authoring: false })
  expect(await run.createAgentVersion(human, {
    agentId, expectedLatestNumber: 0, instructions: "Write", skillVersionIds: [],
    model: { capability: "translate.quality" }, tools: ["mcp:bad/read"], autonomy: "propose", outputs: ["revision"],
  })).toMatchObject({ ok: false, error: { code: "invalid_input" } })
  expect(await run.createAgentVersion(human, {
    agentId, expectedLatestNumber: 0, instructions: "Write", skillVersionIds: [],
    model: { capability: "translate.quality" }, tools: [], autonomy: "propose", outputs: ["revision"], limits: { retentionDays: 1 },
  })).toMatchObject({ ok: false, error: { code: "invalid_input" } })
  expect(await run.createAgentVersion(human, {
    agentId, expectedLatestNumber: 0, instructions: "Write", skillVersionIds: [],
    model: { capability: "missing" }, tools: [], autonomy: "propose", outputs: ["revision"],
  })).toMatchObject({ ok: false, error: { code: "invalid_input" } })

  const av1 = unwrap(await run.createAgentVersion(human, {
    agentId, expectedLatestNumber: 0, instructions: "Write", skillVersionIds: [v1.skillVersionId],
    model: { capability: "translate.quality" }, tools: ["host:glossary", "mcp:crm/lookup"], autonomy: "propose",
    outputs: ["translation", "revision"], limits: { maxSteps: 5 },
  }))
  expect(av1.number).toBe(1)
  expect(modelsCalls).toBeGreaterThan(0)
  expect(toolsCalls).toBeGreaterThan(0)
  const got = unwrap(await run.getAgentVersion(human, { agentVersionId: av1.agentVersionId })) as Record<string, unknown>
  expect(got).toMatchObject({
    agentVersionId: av1.agentVersionId, agentId, number: 1, skillVersionIds: [v1.skillVersionId],
    tools: ["host:glossary", "mcp:crm/lookup"], autonomy: "propose", outputs: ["translation", "revision"],
    model: { capability: "translate.quality" },
  })
  expect((got.limits as Record<string, number>).maxSteps).toBe(5)

  // Immutability and concurrency: version rows cannot be updated; competing versions one wins.
  await expect(world.db.fresh("UPDATE scriptum_agent_versions SET instructions='x' WHERE organization_id=$1 AND id=$2", [org.id, av1.agentVersionId])).rejects.toThrow(/immutable/)
  const [a, b] = await Promise.all([
    run.createAgentVersion(human, { agentId, expectedLatestNumber: 1, instructions: "B", skillVersionIds: [], model: { capability: "translate.quality" }, tools: [], autonomy: "propose", outputs: ["revision"] }),
    run.createAgentVersion(human, { agentId, expectedLatestNumber: 1, instructions: "C", skillVersionIds: [], model: { capability: "translate.quality" }, tools: [], autonomy: "propose", outputs: ["revision"] }),
  ])
  expect([a, b].filter(result => result.ok).length).toBe(1)
  expect([a, b].filter(result => !result.ok).map(result => !result.ok && result.error.code)).toEqual(["conflict"])

  expect(await run.activateAgentVersion(human, { agentId, agentVersionId: av1.agentVersionId, expectedCurrentVersionId: randomUUID() })).toMatchObject({ ok: false, error: { code: "conflict" } })
  expect(unwrap(await run.activateAgentVersion(human, { agentId, agentVersionId: av1.agentVersionId, expectedCurrentVersionId: null }))).toMatchObject({ currentVersionId: av1.agentVersionId })
  expect(unwrap(await run.getAgent(human, { agentId }))).toMatchObject({ agentId, state: "active", currentVersionId: av1.agentVersionId })
  expect(unwrap(await run.listAgents(human, { limit: 10 }))).toMatchObject({ cursor: null })
  expect(unwrap(await run.archiveAgent(human, { agentId, expectedCurrentVersionId: av1.agentVersionId }))).toMatchObject({ state: "archived" })
  expect(unwrap(await run.getAgent(human, { agentId }))).toMatchObject({ state: "archived" })
})
