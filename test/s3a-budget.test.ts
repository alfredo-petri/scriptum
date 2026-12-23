import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import { createScriptum, type AgentsRunner, type Context, type ModelRegistryPort, type PolicyPort, type ScriptumOptions, type ToolRegistryPort } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import type { AgentsStore, AgentsStoreTransaction } from "../src/index.ts"
import { untilBlocked } from "./support/agents.ts"
import { blocks, content, createWorld, organization, unwrap, type World } from "./support/world.ts"

const unwrapTyped = <T>(result: { ok: true; value: unknown } | { ok: false; error: unknown }) => unwrap(result as { ok: true; value: T } | { ok: false; error: unknown }) as T
let world: World
let service!: ReturnType<typeof createScriptum> & AgentsRunner
const models: ModelRegistryPort = { async describe() { return null } }
const tools: ToolRegistryPort = { async describe() { return null } }

const budgetActions = ["budget.manage", "budget.read", "agent.manage", "agent.read"] as const

beforeAll(async () => {
  world = await createWorld(1, { agents: { enabled: true, models, tools } })
  service = world.instances[0] as typeof service
})
afterAll(async () => {
  expect(world.lockViolations).toEqual([])
  await world?.close()
})

function grantBudget(ctx: Context) {
  world.policy.grant(ctx.organizationId, `actor:${ctx.actor.id}`, [...budgetActions], ["*", "en", "pt-BR", "es"])
}

it("S3a budget: setBudget/getBudget exact shape, expected conflicts, null removal and safe bigint bounds", async () => {
  const org = organization(world)
  const ctx = org.editor
  grantBudget(ctx)
  expect(await service.setBudget(ctx, { limitMicros: 100, expectedLimitMicros: 5 })).toMatchObject({ ok: false, error: { code: "conflict" } })
  expect(unwrapTyped<Record<string, unknown>>(await service.setBudget(ctx, { limitMicros: 3_000_000_000, expectedLimitMicros: null }))).toMatchObject({
    agentId: null, limitMicros: 3_000_000_000, settledMicros: 0, reservedMicros: 0,
  })
  expect(await service.setBudget(ctx, { limitMicros: 1, expectedLimitMicros: null })).toMatchObject({ ok: false, error: { code: "conflict" } })
  const updated = unwrapTyped<Record<string, unknown>>(await service.setBudget(ctx, { limitMicros: 5, expectedLimitMicros: 3_000_000_000 }))
  expect(updated).toMatchObject({ agentId: null, limitMicros: 5, settledMicros: 0, reservedMicros: 0 })
  expect(String(updated.period)).toMatch(/^\d{4}-\d{2}$/)
  const got = unwrapTyped<Record<string, unknown>>(await service.getBudget(ctx, {}))
  expect(got).toEqual(updated)
  // Unmaterialized future period returns configured cap and zeros without writing.
  const future = unwrapTyped<Record<string, unknown>>(await service.getBudget(ctx, { period: "2099-01" }))
  expect(future).toMatchObject({ limitMicros: 5, settledMicros: 0, reservedMicros: 0 })
}, 30_000)

it("S3a budget: period validation, absent scope, null cap and agent scope, no write on getBudget", async () => {
  const org = organization(world)
  const ctx = org.editor
  grantBudget(ctx)
  for (const period of ["2024-13", "2024-00", "abcd-01", "2024-1"]) {
    expect(await service.getBudget(ctx, { period })).toMatchObject({ ok: false, error: { code: "invalid_input" } })
  }
  const before = unwrapTyped<Record<string, unknown>>(await service.getBudget(ctx, { period: "2099-01" }))
  expect(before).toMatchObject({ agentId: null, period: "2099-01", limitMicros: null, settledMicros: 0, reservedMicros: 0 })
  const store = createPostgresStore({ pool: world.db.pool() }) as AgentsStore
  const rows = await store.transaction(tx => tx.getBudgetScope(org.id, null, false))
  expect(rows).toBeNull()
  unwrapTyped(await service.setBudget(ctx, { limitMicros: null, expectedLimitMicros: null }))
  expect(unwrapTyped<Record<string, unknown>>(await service.getBudget(ctx, { period: "2099-01" }))).toMatchObject({ limitMicros: null, settledMicros: 0 })
  const scope = await store.transaction(tx => tx.getBudgetScope(org.id, null, false))
  expect(scope?.limitMicros).toBeNull()
  // Limits boundaries accepted/rejected.
  expect(await service.setBudget(ctx, { limitMicros: 1_000_000_000_000_001, expectedLimitMicros: null })).toMatchObject({ ok: false, error: { code: "invalid_input" } })
  const max = unwrapTyped<Record<string, unknown>>(await service.setBudget(ctx, { limitMicros: 1_000_000_000_000_000, expectedLimitMicros: null }))
  expect(max.limitMicros).toBe(1_000_000_000_000_000)
  // Agent scope: unknown agent is not_found; known agent returns agentId.
  expect(await service.getBudget(ctx, { agentId: randomUUID() })).toMatchObject({ ok: false, error: { code: "not_found" } })
  expect(await service.setBudget(ctx, { agentId: randomUUID(), limitMicros: 1, expectedLimitMicros: null })).toMatchObject({ ok: false, error: { code: "not_found" } })
  const agent = unwrapTyped<{ agentId: string }>(await service.createAgent(ctx, { key: `b2-${randomUUID()}`, name: "B" }))
  const agentBudget = unwrapTyped<Record<string, unknown>>(await service.setBudget(ctx, { agentId: agent.agentId, limitMicros: 7, expectedLimitMicros: null }))
  expect(agentBudget).toMatchObject({ agentId: agent.agentId, limitMicros: 7 })
  // Manual persisted total above Number.MAX_SAFE_INTEGER is rejected without truncation.
  const currentPeriod = new Date().toISOString().slice(0, 7)
  await world.db.fresh(`UPDATE scriptum_budget_periods SET settled_micros = 9007199254740992
    WHERE organization_id=$1 AND agent_id IS NULL AND period=$2`, [org.id, currentPeriod])
  expect(await service.getBudget(ctx, { period: currentPeriod })).toMatchObject({ ok: false, error: { code: "invalid_input" } })
})

it("S3a budget: completeTranslation debits only the organization period before taxonomy and skips without scope row", async () => {
  const org = organization(world)
  // Without a budget scope row, the 0.2 flow works and creates no budget rows.
  const source = unwrapTyped<{ postId: string; revisionId: string }>(await service.createPost(org.editor, { language: "en", ...content("Budget", "budget") }))
  const req = unwrapTyped<{ operationId: string }>(await service.requestTranslation(org.editor, {
    postId: source.postId, sourceLanguage: "en", sourceRevisionId: source.revisionId, targetLanguage: "pt-BR", targetBaseRevisionId: null,
    agent: { version: "a@1", instructions: "i", skills: [], model: "m" },
  }))
  unwrapTyped(await service.completeTranslation(org.executor, {
    operationId: req.operationId, result: content("Orçamento", "orcamento"), usage: { inputTokens: 10, outputTokens: 20, costMicros: 125, durationMs: 5 },
  }))
  const store = createPostgresStore({ pool: world.db.pool() }) as AgentsStore
  expect(await store.transaction(tx => tx.getBudgetScope(org.id, null, false))).toBeNull()

  // With a scope row (even cap NULL), the completion debits only the organization and still succeeds above the cap.
  const ctx: Context = { organizationId: org.id, actor: { id: `budget-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${ctx.actor.id}`, [...budgetActions], ["*"])
  world.policy.grant(org.id, `actor:${org.editor.actor.id}`, [...budgetActions, "taxonomy.manage"], ["*", "en", "pt-BR", "es"])
  unwrapTyped(await service.setBudget(ctx, { limitMicros: 100, expectedLimitMicros: null }))
  const term = unwrapTyped<{ termId: string }>(await service.createTerm(org.editor, { kind: "tag", language: "en", name: "Tag", slug: "tag" }))
  const req2 = unwrapTyped<{ operationId: string }>(await service.requestTranslation(org.editor, {
    postId: source.postId, sourceLanguage: "en", sourceRevisionId: source.revisionId, targetLanguage: "pt-BR", targetBaseRevisionId: null,
    agent: { version: "a@2", instructions: "i", skills: [], model: "m" },
  }))
  const result = content("Orçamento 2", "orcamento-2")
  result.terms = { categories: [], tags: [term.termId] }
  unwrapTyped(await service.completeTranslation(org.executor, {
    operationId: req2.operationId, result, usage: { inputTokens: 10, outputTokens: 20, costMicros: 125, durationMs: 5 },
  }))
  const period = new Date().toISOString().slice(0, 7)
  const budget = unwrapTyped<Record<string, unknown>>(await service.getBudget(ctx, { period }))
  expect(budget).toMatchObject({ limitMicros: 100, settledMicros: 125, reservedMicros: 0 })
  const ledger = await world.db.fresh<{ kind: string; amount: string }>(`SELECT kind, amount_micros::text AS amount FROM scriptum_budget_ledger
    WHERE organization_id=$1 AND agent_id IS NULL AND period=$2`, [org.id, period])
  expect(ledger).toEqual([{ kind: "debit", amount: "125" }])
})

it("S3a budget: completeTranslation locks budget before taxonomy", async () => {
  const org = organization(world)
  const ctx: Context = { organizationId: org.id, actor: { id: `order-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${ctx.actor.id}`, [...budgetActions, "taxonomy.manage", "post.create", "revision.read", "revision.edit", "source.read", "translation.request", "translation.complete"], ["*", "en", "pt-BR", "es"])
  const store = createPostgresStore({ pool: world.db.pool() })
  const calls: string[] = []
  const wrapped = {
    ...store,
    transaction: <T>(work: (tx: AgentsStoreTransaction) => Promise<T>) => store.transaction(tx => work(new Proxy(tx, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver)
        if (typeof value === "function") return (...args: unknown[]) => { calls.push(String(prop)); return value.apply(target, args) }
        return value
      },
    }) as AgentsStoreTransaction)),
  }
  const service2 = createScriptum({
    store: wrapped, policy: world.policy, blocks, languages: ["en", "pt-BR", "es"],
    agents: { enabled: true, models, tools },
  } as ScriptumOptions) as ReturnType<typeof createScriptum> & AgentsRunner
  unwrapTyped(await service2.setBudget(ctx, { limitMicros: 100, expectedLimitMicros: null }))
  const term = unwrapTyped<{ termId: string }>(await service2.createTerm(ctx, { kind: "tag", language: "en", name: "Tag", slug: "tag2" }))
  const source = unwrapTyped<{ postId: string; revisionId: string }>(await service2.createPost(ctx, { language: "en", ...content("Order", "order") }))
  const req = unwrapTyped<{ operationId: string }>(await service2.requestTranslation(ctx, {
    postId: source.postId, sourceLanguage: "en", sourceRevisionId: source.revisionId, targetLanguage: "pt-BR", targetBaseRevisionId: null,
    agent: { version: "a@1", instructions: "i", skills: [], model: "m" },
  }))
  const result = content("Ordem", "ordem")
  result.terms = { categories: [], tags: [term.termId] }
  calls.length = 0
  unwrapTyped(await service2.completeTranslation(org.executor, {
    operationId: req.operationId, result, usage: { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 },
  }))
  const budgetAt = calls.indexOf("lockBudgetScope")
  const taxonomyAt = calls.indexOf("lockTaxonomy")
  const postAt = calls.findIndex(name => name === "lockPost")
  expect(budgetAt).toBeGreaterThanOrEqual(0)
  expect(taxonomyAt).toBeGreaterThan(budgetAt)
  expect(postAt).toBeGreaterThanOrEqual(0)
  expect(postAt).toBeLessThan(budgetAt)
})

it("S3a budget: completeTranslation holds the budget lock before a taxonomy barrier without deadlock", async () => {
  const org = organization(world)
  const ctx: Context = { organizationId: org.id, actor: { id: `barrier-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${ctx.actor.id}`, [
    ...budgetActions, "taxonomy.manage", "post.create", "revision.read", "revision.edit",
    "source.read", "translation.request", "translation.complete",
  ], ["*", "en", "pt-BR", "es"])
  const baseStore = createPostgresStore({ pool: world.db.pool() })
  let releaseTaxonomy!: () => void
  const gate = new Promise<void>(resolve => { releaseTaxonomy = resolve })
  let reachTaxonomy!: () => void
  const reached = new Promise<void>(resolve => { reachTaxonomy = resolve })
  let paused = false
  let armed = false
  const wrapped = {
    ...baseStore,
    transaction: <T>(work: (tx: AgentsStoreTransaction) => Promise<T>) => baseStore.transaction(tx => work(new Proxy(tx, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver)
        if (prop === "lockTaxonomy") {
          return async (...args: unknown[]) => {
            if (armed && !paused) { paused = true; reachTaxonomy(); await gate }
            return (value as (...a: unknown[]) => Promise<unknown>).apply(target, args)
          }
        }
        return typeof value === "function" ? (...args: unknown[]) => value.apply(target, args) : value
      },
    }) as AgentsStoreTransaction)),
  }
  const service2 = createScriptum({
    store: wrapped, policy: world.policy, blocks, languages: ["en", "pt-BR", "es"],
    agents: { enabled: true, models, tools },
  } as ScriptumOptions) as ReturnType<typeof createScriptum> & AgentsRunner
  unwrapTyped(await service2.setBudget(ctx, { limitMicros: 100, expectedLimitMicros: null }))
  const term = unwrapTyped<{ termId: string }>(await service2.createTerm(ctx, { kind: "tag", language: "en", name: "Barrier", slug: "barrier" }))
  const source = unwrapTyped<{ postId: string; revisionId: string }>(await service2.createPost(ctx, { language: "en", ...content("Barrier", "barrier-post") }))
  const req = unwrapTyped<{ operationId: string }>(await service2.requestTranslation(ctx, {
    postId: source.postId, sourceLanguage: "en", sourceRevisionId: source.revisionId, targetLanguage: "pt-BR", targetBaseRevisionId: null,
    agent: { version: "a@1", instructions: "i", skills: [], model: "m" },
  }))
  const result = content("Barreira", "barreira")
  result.terms = { categories: [], tags: [term.termId] }
  armed = true
  const completing = service2.completeTranslation(org.executor, {
    operationId: req.operationId, result, usage: { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 },
  })
  await reached // budget scope and period locks are already held here
  const updating = service2.setBudget(ctx, { limitMicros: 200, expectedLimitMicros: 100 })
  await untilBlocked({ world }) // PostgreSQL confirms that the other command waits for that lock
  releaseTaxonomy()
  const [done, updated] = await Promise.all([completing, updating])
  expect(done).toMatchObject({ ok: true })
  expect(updated).toMatchObject({ ok: true, value: { limitMicros: 200 } })
})
