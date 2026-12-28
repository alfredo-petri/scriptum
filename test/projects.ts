/** Explicit project and shard map for the Scriptum test suite. Keep this file and the guard test in sync. */
export const postgresVersions = ["16", "18"] as const

export const projectNames = ["node", "dom", "postgres", "executor", "docs"] as const
export type ProjectName = (typeof projectNames)[number]

/** Declared exceptional outcomes; an undeclared skip/todo or base test removal fails the gate. */
export interface ExpectedTestException {
  project: ProjectName
  file: string
  groups: readonly string[]
  title: string
  reason: string
}

export const expectedSkips: readonly ExpectedTestException[] = []
export const expectedRemovals: readonly ExpectedTestException[] = []

export const databaseProjects: readonly ProjectName[] = ["dom", "postgres", "executor"]
export const databaseEnabled = (project: ProjectName) => databaseProjects.includes(project)

/** Vitest runtime environment for each project; only dom replaces the default node runtime with happy-dom. */
export const vitestEnvironments = ["node", "happy-dom"] as const
export type VitestEnvironment = (typeof vitestEnvironments)[number]
export const environmentOf: Record<ProjectName, VitestEnvironment> = {
  node: "node",
  dom: "happy-dom",
  postgres: "node",
  executor: "node",
  docs: "node",
}

/** Groups of files run by one Vitest shard. PostgreSQL projects run every shard on both versions. */
export const shards: Record<ProjectName, readonly (readonly string[])[]> = {
  node: [
    [
      "test/ci-regressions.test.ts",
      "test/h11-check-dist.test.ts",
      "test/s3b-exports.test.ts",
      "test/test-projects.test.ts",
    ],
  ],
  dom: [
    [
      "test/c07-tiptap-proof.test.ts",
    ],
  ],
  postgres: [
    [
      "test/a03-operation-identity.test.ts",
      "test/a04-concurrency.test.ts",
      "test/a05-editorial-path.test.ts",
      "test/a06-isolation-revocation.test.ts",
      "test/a07-entry-parity.test.ts",
      "test/a08-migration.test.ts",
      "test/c02-returned-media-keys.test.ts",
      "test/c03-compare-limits.test.ts",
      "test/c04-undeclared-attributes.test.ts",
      "test/c05-cursor-ahead.test.ts",
      "test/c05-event-cursor.test.ts",
      "test/c06-authoring-parity.test.ts",
      "test/c10-acknowledge.test.ts",
      "test/c11-unpublish.test.ts",
      "test/e8-migration.test.ts",
      "test/g01-proposal-separation.test.ts",
      "test/g02-budget-worker.test.ts",
      "test/g07-run-approvals.test.ts",
      "test/g09-schedules-parity.test.ts",
      "test/g14-migration.test.ts",
      "test/g15-worker-memory.test.ts",
      "test/h03-published-slug-policy.test.ts",
      "test/h06b-unexpected-errors.test.ts",
      "test/h08-schema-parity.test.ts",
      "test/h09-removed-migration.test.ts",
      "test/harness.test.ts",
      "test/m03-contributors.test.ts",
      "test/m04-comment-creation.test.ts",
      "test/m09-order-of-checks.test.ts",
      "test/m12-migration.test.ts",
      "test/m12-query-plans.test.ts",
      "test/p09-followups.test.ts",
      "test/p18-teardown.test.ts",
      "test/p22-legacy-proposal-events.test.ts",
      "test/r1-review.test.ts",
      "test/s3a-proposals.test.ts",
      "test/s3a-regressions.test.ts",
      "test/s3a-runs.test.ts",
    ],
    [
      "test/a01-translation-convergence.test.ts",
      "test/a02-redelivery.test.ts",
      "test/c01-public-content.test.ts",
      "test/c02-media.test.ts",
      "test/c03-compare-restore.test.ts",
      "test/c04-format-migration.test.ts",
      "test/c08-taxonomy.test.ts",
      "test/c09-schedules.test.ts",
      "test/e8-late-results.test.ts",
      "test/g03-run-revocation.test.ts",
      "test/g05-run-idempotency.test.ts",
      "test/g06-run-archive-cancel.test.ts",
      "test/g08-run-limits.test.ts",
      "test/g09-agent-schedules.test.ts",
      "test/g13-agents-parity.test.ts",
      "test/g14-upgrade-data.test.ts",
      "test/h02-delegated-reads.test.ts",
      "test/h06-telemetry-isolation.test.ts",
      "test/h07-version.test.ts",
      "test/m01-comment-authorship.test.ts",
      "test/m05-moderation-races.test.ts",
      "test/m06-comment-listings.test.ts",
      "test/m07-erasure.test.ts",
      "test/m11-community-parity.test.ts",
      "test/m13-locks-and-races.test.ts",
      "test/m16-community-settings.test.ts",
      "test/p01-error-order.test.ts",
      "test/p20-due-runner.test.ts",
      "test/p21-due-runner-rotation.test.ts",
      "test/r1-host-runners.test.ts",
      "test/s3a-budget.test.ts",
      "test/s3a-catalog.test.ts",
      "test/s3a-ports.test.ts",
      "test/s3a-reap.test.ts",
      "test/s3a-retention.test.ts",
      "test/s3a-store-primitives.test.ts",
      "test/s3b-mandatory.test.ts",
    ],
  ],
  executor: [
    [
      "test/g10-executor.test.ts",
      "test/g10-executor-states.test.ts",
      "test/g10-memory.test.ts",
      "test/g10-run-tools.test.ts",
      "test/m02-credits.test.ts",
    ],
  ],
  docs: [
    [
      "test/docs/naming.test.ts",
      "test/docs/readonly.test.ts",
    ],
  ],
}

/** Files of each project, in declaration order. */
export const projects: Record<ProjectName, readonly string[]> = {
  node: shards.node.flat(),
  dom: shards.dom.flat(),
  postgres: shards.postgres.flat(),
  executor: shards.executor.flat(),
  docs: shards.docs.flat(),
}

export function projectOfFile(file: string): ProjectName | undefined {
  return projectNames.find(project => projects[project].includes(file))
}

export function shardOfFile(file: string): { project: ProjectName; shard: number } | undefined {
  const project = projectOfFile(file)
  if (!project) return undefined
  const index = shards[project].findIndex(shard => shard.includes(file))
  return index < 0 ? undefined : { project, shard: index + 1 }
}

export const resultFile = (project: ProjectName, shard: number, postgres?: string) =>
  `results-${project}-${shard}${postgres ? `-pg${postgres}` : ""}.json`
