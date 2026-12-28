import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import ts from "typescript"
import { expect, it } from "vitest"
import type { AgentsRunner, AgentsStoreTransaction } from "../src/index.ts"
import { projects } from "./projects.ts"

const root = resolve(import.meta.dirname, "..")
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  exports: Record<string, { types: string; default: string }>; dependencies: Record<string, string>
  scripts: Record<string, string>; devDependencies: Record<string, string>; peerDependencies: Record<string, string>; peerDependenciesMeta: Record<string, { optional?: boolean }>
}

/** Single export list of specs 004 and 005: values and types, by subpath. Any change here is a change of the public contract. */
const list = {
  ".": {
    values: ["AGENTS_STORE", "AgentsCapabilityError", "AgentsRetentionRequiredError", "AgentsStoreRequiredError", "COMMUNITY_STORE", "CommunitySettingsError", "CommunityStoreRequiredError", "createRenderer", "createScriptum", "defineBlocks"],
    types: `ANY_LANGUAGE AcknowledgeInput Actor AgentProposalRecord AgentReference AgentScheduler AgentsRunner AgentsStore AgentsStoreTransaction AuthorizationRequest
      BlockCapability BlockSchema BlockSchemaResult BlocksDefinition Checkpoint ClockPort CompareInput CompletionInput CompletionView Content Context CreatePostInput
      CreateTermInput DemoDefinition DocumentFormat DomainEvent DueCursorPosition DueDetailedInput DueDetailedReport DueItemReport DueItemResult DueOutcome DuePage DuePageRow
      DueReport DueRunner DueUtcInstant EditorialTermView ErrorCode EventPage EventView ExecutionLimits Issue JsonObject JsonValue Limits ListEventsInput
      ListPublishedInput ListTermsInput LocalizeTermInput MarkDefinition MediaInfo MediaRecord MediaStoragePort MediaUsage MediaView ModelRegistryPort NodeDefinition
      OperationRecord OperationStatus OperationView PolicyAction PolicyPort Principal ProposalRecord ProposalState ProposalView PublicationRecord PublishInput
      PublishedAlternate PublishedLookup PublishedPage PublishedSummary PublishedView RegenerationRequest RenderMark RenderNode Renderers RestoreInput Result
      RevisionComparison RevisionRecord RevisionRef RevisionState RunMemoryPort SaveDraftInput ScheduleInput ScheduleRecord Scriptum ScriptumError ScriptumOptions Seo
      SeoInput Store StoreTransaction StoredEvent TelemetryEvent TelemetryPort TermAssignment TermKind TermLocalizationRecord TermRecord TermView ToolRegistryPort TranslationJob TranslationRequest TranslationUsage
      UnpublishInput VariantRecord VariantSummary VariantView
      CommentDecisionInsertRecord CommentDecisionRecord CommentHistory CommentInsertRecord CommentOwnItem CommentPublicRow CommentRecord CommentRemoval CommentReportInsertRecord
      CommentReportRecord CommentState CommentThreadRecord CommunityLimits CommunityPreferences CommunityRunner CommunitySettings CommunitySettingsPort CommunityState CommunityStore
      CommunityStoreTransaction ContributorInsertRecord ContributorListRow ContributorRecord ModerationQueueItem ModerationQueueRow PublicCommentItem RemovedCommentMarker ReportReason RevisionCreditRecord`,
  },
  "./postgres": {
    values: ["createPostgresStore", "migrate", "migrationsDirectory"],
    types: "DueCursorPosition DuePage DuePageRow DueUtcInstant MigrateOptions MigrationResult PostgresStoreOptions",
  },
  "./mcp": {
    values: ["createAuthoringTools"],
    types: "AgentAuthoringToolsOptions AgentSchedulerAuthoringToolsOptions AuthoringTool AuthoringToolDescriptor AuthoringToolsOptions CommunityAgentAuthoringToolsOptions CommunityAuthoringToolsOptions CommunityScheduledAuthoringToolsOptions ToolInputSchema",
  },
  "./ai": {
    values: ["ToolChangedError", "createRunTools", "runScriptumAgent"],
    types: `CreateRunToolsInput ExternalToolCall ExternalToolHandler ExternalToolResult FrozenToolDescriptor LanguageModelResolver ModelDescription RunCancellationPort
      RunClaimSnapshot RunTask ScriptumAgentRunOptions ScriptumAgentRunResult ScriptumToolId`,
  },
} as const

const sources = Object.fromEntries(Object.entries(manifest.exports).map(([entry, { types }]) => [entry, join(root, types.replace("./dist/", "src/").replace(/\.d\.ts$/, ".ts"))]))
const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile)
const program = ts.createProgram(Object.values(sources), ts.parseJsonConfigFileContent(config.config, ts.sys, root).options)
const checker = program.getTypeChecker()

function exported(file: string) {
  return checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(file)!)!).map(symbol => symbol.name).sort()
}

it("G10/item 7: every subpath exports exactly the values and types of the single list", async () => {
  expect(Object.keys(manifest.exports)).toEqual(Object.keys(list))
  for (const [entry, { values, types }] of Object.entries(list)) {
    expect(Object.keys(await import(sources[entry]!)).sort(), entry).toEqual([...values].sort())
    expect(exported(sources[entry]!), entry).toEqual([...values, ...types.split(/\s+/)].sort())
    expect(manifest.exports[entry]).toEqual({ types: expect.stringMatching(/^\.\/dist\/.*\.d\.ts$/), default: expect.stringMatching(/^\.\/dist\/.*\.js$/) })
  }
})

it("G10/item 7: the names of the executor stay in ./ai", () => {
  const names = exported(sources["./ai"]!)
  for (const entry of [".", "./postgres", "./mcp"]) expect(exported(sources[entry]!).filter(name => names.includes(name)), entry).toEqual([])
})

it("item 7: the public documentation comments sit on what they describe", () => {
  const comment = (entry: string, name: string) => {
    const symbol = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(sources[entry]!)!)!).find(item => item.name === name)!
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
    return ts.displayPartsToString(target.getDocumentationComment(checker))
  }
  expect(comment("./postgres", "migrate")).toMatch(/^Applies pending SQL migrations in one transaction/)
  expect(comment("./postgres", "MigrateOptions")).not.toMatch(/Applies pending/)
  expect(comment(".", "MediaStoragePort")).toMatch(/^Host storage/)
  expect(comment(".", "AGENTS_STORE")).toMatch(/^Marker of the optional Automation store/)
})

it("G10: the AI SDK is an optional peer that only ./ai imports", () => {
  expect(manifest.peerDependencies.ai).toBe("~7.1.16")
  expect(manifest.devDependencies.ai).toBe("7.1.16")
  expect(manifest.peerDependenciesMeta.ai).toEqual({ optional: true })
  expect(manifest.dependencies).not.toHaveProperty("ai")
  const importers = readdirSync(join(root, "dist"), { recursive: true, encoding: "utf8" })
    .filter(file => /\.(js|d\.ts)$/.test(file) && /from "(ai|@ai-sdk)[/"]|import\("(ai|@ai-sdk)/.test(readFileSync(join(root, "dist", file), "utf8")))
  expect(importers.length).toBeGreaterThan(0)
  expect(importers.filter(file => !file.startsWith("ai/"))).toEqual([])
})

it("E7: every pull request runs the executor on 7.1.16; the latest 7.1.x runs on a schedule and never blocks an unrelated one", () => {
  const workflow = (name: string) => readFileSync(join(root, ".github", "workflows", name), "utf8")
  const [required, latest] = [workflow("ci.yml"), workflow("ai-latest.yml")]
  expect(required).toContain("name: Executor on AI SDK 7.1.16")
  expect(required).toContain("pnpm test:executor")
  expect(required).not.toContain("npm view")
  expect(latest).toMatch(/^ {2}schedule:\n {4}- cron: /m)
  expect(latest).toMatch(/^ {2}pull_request:\n {4}paths:/m)
  expect(latest.indexOf('pnpm add --save-dev "ai@$latest"')).toBeGreaterThan(0)
  for (const command of ["pnpm type-check", "pnpm test:executor"]) expect(latest.indexOf(command)).toBeGreaterThan(latest.indexOf("ai@$latest"))
  const suites = readdirSync(join(root, "test")).filter(file => /^g10-.*\.test\.ts$/.test(file))
  for (const suite of suites) expect(projects.executor).toContain(`test/${suite}`)
  expect(manifest.scripts["test:executor"]).toBe("vitest run --project executor")
})

it("doubles written for 0.5 still compile", () => {
  const reapRuns: AgentsRunner["reapRuns"] = async () => ({ ok: true, value: { runs: { examined: 0, processed: 0, skipped: 0, unavailable: 0, internal_error: 0 }, cursor: null } })
  type Progress = Extract<Awaited<ReturnType<AgentsRunner["claimRun"]>>, { ok: true }>["value"]["progress"]
  const progress: Progress = {
    nextStepIndex: 0, usage: null, costMicros: 0, proposals: [], denied: [], expired: [],
    toolCalls: [{ toolCallId: "a", tool: "host:a", situation: "executed", status: "ok", bytes: 1 }],
  }
  const store = (tx: Omit<AgentsStoreTransaction, "listDueAgentSchedules" | "getLatestAgentScheduleTrigger" | "listReapItems">): AgentsStoreTransaction => tx
  expect([reapRuns, progress, store]).toHaveLength(3)
})

it("doubles written for 0.7 still compile, and a release is never an input of a new call", () => {
  type Call = NonNullable<Awaited<ReturnType<AgentsStoreTransaction["getRunToolCall"]>>>
  const store = (tx: Omit<AgentsStoreTransaction, "markRunToolCallAllowed">): AgentsStoreTransaction => tx
  const call: Call = {
    runId: "r", toolCallId: "a", tool: "host:a", stepIndex: 0, argsHash: "h", situation: "allowed", status: null, bytes: null, createdAt: new Date(0), updatedAt: new Date(0),
  }
  const input: Parameters<AgentsStoreTransaction["insertRunToolCall"]>[2] = { toolCallId: "a", tool: "host:a", stepIndex: 0, argsHash: "h", situation: "allowed", status: null, bytes: null }
  // @ts-expect-error a store may build its statement from this record, so it never gets a column that it does not know
  const release: keyof typeof input = "allowedAttempt"
  expect([store, call, input, release]).toHaveLength(4)
})
