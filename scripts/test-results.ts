import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  databaseProjects, databaseEnabled, environmentOf, expectedRemovals, expectedSkips, postgresVersions, projectNames,
  projects, projectOfFile, resultFile, shards, type ExpectedTestException, type ProjectName,
} from "../test/projects.ts"

const root = resolve(import.meta.dirname, "..")

export interface AssertionResult {
  ancestorTitles?: string[]
  title?: string
  status?: string
}

export interface TestFileResult {
  name: string
  status?: string
  startTime?: number
  endTime?: number
  message?: string
  assertionResults?: AssertionResult[]
}

export interface TestReport {
  numTotalTests?: number
  numPassedTests?: number
  numFailedTests?: number
  numPendingTests?: number
  numTodoTests?: number
  success?: boolean
  startTime?: number
  testResults?: TestFileResult[]
}

export interface ExpectedResult {
  project: ProjectName
  shard: number
  postgres?: string | undefined
  filename: string
  files: readonly string[]
}

/** Unambiguous test identity: relative file path + ancestor group names (outer to inner) + literal title. */
export interface TestIdentity {
  file: string
  groups: readonly string[]
  title: string
}

export interface InventoryTest extends TestIdentity {
  project?: string
}

export interface RejectedTest {
  identity: TestIdentity
  test: string
  file: string
  command: string
  reason?: string
}

export interface ResultSummary extends ExpectedResult {
  tests: number
  failures: number
  skipped: number
  durationMs: number
  failed: RejectedTest[]
  declaredSkips: RejectedTest[]
  discovered: TestIdentity[]
  executed: TestIdentity[]
  reportedFiles: string[]
  errors: string[]
}

export interface TestInventory {
  ref: string
  tests: InventoryTest[]
}

export function expectedResults(): ExpectedResult[] {
  const expected: ExpectedResult[] = []
  for (const project of projectNames) {
    const shardLists = shards[project]
    const versions: Array<string | undefined> = databaseProjects.includes(project) ? [...postgresVersions] : [undefined]
    for (let index = 0; index < shardLists.length; index += 1) {
      for (const postgres of versions) {
        expected.push({
          project,
          shard: index + 1,
          ...(postgres === undefined ? {} : { postgres }),
          filename: resultFile(project, index + 1, postgres),
          files: shardLists[index]!,
        })
      }
    }
  }
  return expected
}

export function localCommand(project: ProjectName, file: string): string {
  if (project === "docs") return `pnpm exec vitest run -c vitest.docs.config.ts ${file}`
  if (project === "executor") return `pnpm exec vitest run --project executor ${file}`
  return `pnpm test:${project} ${file}`
}

/** Relative to the effective checkout root; already-relative paths stay whole, including docs and nested folders. */
export function normalizeResultPath(path: string, checkoutRoot: string = root): string {
  const value = path.replaceAll("\\", "/")
  if (!value.startsWith("/") && !/^[A-Za-z]:\//.test(value)) return value.startsWith("./") ? value.slice(2) : value
  const base = checkoutRoot.replaceAll("\\", "/").replace(/\/+$/, "")
  if (value === base) return ""
  if (value.startsWith(`${base}/`)) return value.slice(base.length + 1)
  return value
}
const formatSeconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`

export function readReport(file: string): TestReport {
  return JSON.parse(readFileSync(file, "utf8")) as TestReport
}

function parseIdentity(value: unknown): TestIdentity | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as { file?: unknown; groups?: unknown; title?: unknown }
  if (typeof record.file !== "string" || typeof record.title !== "string" || !Array.isArray(record.groups) ||
      !record.groups.every(group => typeof group === "string")) return undefined
  return { file: record.file, groups: [...record.groups], title: record.title }
}

export function readInventory(file: string): TestInventory {
  const data = JSON.parse(readFileSync(file, "utf8")) as { ref?: unknown; tests?: unknown }
  if (typeof data.ref !== "string" || !Array.isArray(data.tests)) throw new Error(`invalid inventory: ${file}`)
  const tests: InventoryTest[] = []
  for (const item of data.tests) {
    const identity = parseIdentity(item)
    if (!identity) throw new Error(`invalid inventory test identity in ${file}`)
    const project = (item as { project?: unknown }).project
    if (project !== undefined && (typeof project !== "string" || project.length === 0)) throw new Error(`invalid inventory project in ${file}`)
    tests.push({ ...identity, ...(typeof project === "string" ? { project } : {}) })
  }
  return { ref: data.ref, tests }
}

type CountMap = Map<string, { identity: TestIdentity; count: number }>
const identityKey = (identity: TestIdentity) => JSON.stringify([identity.file, identity.groups, identity.title])
const identityLabel = (identity: TestIdentity) => {
  const groups = identity.groups.map(group => `[${group}]`).join(" > ")
  return groups ? `${groups} > ${identity.title}` : identity.title
}
const displayIdentity = (identity: TestIdentity) => `${identity.file}: ${identityLabel(identity)}`
const sameExceptionIdentity = (entry: ExpectedTestException, identity: TestIdentity) =>
  entry.file === identity.file && entry.title === identity.title &&
  entry.groups.length === identity.groups.length && entry.groups.every((group, index) => group === identity.groups[index])
const countsOf = (entries: readonly TestIdentity[]): CountMap => {
  const result: CountMap = new Map()
  for (const entry of entries) {
    const key = identityKey(entry)
    const current = result.get(key)
    if (current) current.count += 1
    else result.set(key, { identity: entry, count: 1 })
  }
  return result
}

type EnvKey = "16" | "18" | "single"
type ProjectEnvCoverage = Map<ProjectName, Map<EnvKey, number>>
interface IdentityCoverage {
  identity: TestIdentity
  projects: ProjectEnvCoverage
}

interface CandidateCoverage {
  byProject: Map<ProjectName, Map<EnvKey, CountMap>>
  byContext: Map<string, CountMap>
  presentProjectContexts: Set<string>
  unavailableProjectContexts: Set<string>
  unavailableContexts: Set<string>
  unavailable: boolean
}

const envLabel = (env: EnvKey) => env === "single" ? "single" : `PG${env}`
const projectEnvironments = (project: ProjectName): EnvKey[] =>
  databaseEnabled(project) ? [...postgresVersions] as EnvKey[] : ["single"]
const projectContextId = (project: ProjectName, env: EnvKey) => `${project}|${env}`
const contextId = (runtime: string, env: EnvKey) => `${runtime}|${env}`
const structuralError = /^(?:missing result:|unreadable result:|missing file |unexpected file |duplicate file )/

function coverageLabel(projectsCoverage: ProjectEnvCoverage): string {
  const parts: string[] = []
  for (const project of [...projectsCoverage.keys()].sort()) {
    const envs = projectsCoverage.get(project)!
    const ordered = (["16", "18", "single"] as EnvKey[]).filter(env => envs.has(env))
    if (ordered.length === 0) continue
    parts.push(`${project}[${ordered.map(env => `${envLabel(env)}x${envs.get(env)!}`).join(", ")}] (${environmentOf[project]})`)
  }
  return parts.length > 0 ? parts.join(" + ") : "none"
}

function baseCoverage(projectsCounts: Map<ProjectName, number>): ProjectEnvCoverage {
  const result: ProjectEnvCoverage = new Map()
  for (const [project, count] of projectsCounts) {
    const envs = new Map<EnvKey, number>()
    for (const env of projectEnvironments(project)) envs.set(env, count)
    result.set(project, envs)
  }
  return result
}

function mergeCounts(target: CountMap, source: CountMap): void {
  for (const [key, entry] of source) {
    const current = target.get(key)
    if (current) current.count += entry.count
    else target.set(key, { identity: entry.identity, count: entry.count })
  }
}

/** Aggregates candidate coverage by project context and by Vitest runtime context across shards. */
function analyzeCandidateCoverage(rows: ResultSummary[], errors: string[]): CandidateCoverage {
  const coverage: CandidateCoverage = {
    byProject: new Map(), byContext: new Map(), presentProjectContexts: new Set(),
    unavailableProjectContexts: new Set(), unavailableContexts: new Set(), unavailable: false,
  }
  const scopes = new Map<string, { project: ProjectName; shard: number; rows: ResultSummary[] }>()
  for (const row of rows) {
    const scopeKey = `${row.project}|${row.shard}`
    const scope = scopes.get(scopeKey) ?? { project: row.project, shard: row.shard, rows: [] }
    scope.rows.push(row)
    scopes.set(scopeKey, scope)
    const env: EnvKey = row.postgres ? row.postgres as EnvKey : "single"
    const runtime = environmentOf[row.project]
    const pContext = projectContextId(row.project, env)
    const rContext = contextId(runtime, env)
    if (row.errors.some(error => structuralError.test(error))) {
      coverage.unavailable = true
      coverage.unavailableProjectContexts.add(pContext)
      coverage.unavailableContexts.add(rContext)
      continue
    }
    coverage.presentProjectContexts.add(pContext)
    const discovered = countsOf(row.discovered)
    const projectMap = coverage.byProject.get(row.project) ?? new Map<EnvKey, CountMap>()
    const projectCounts = projectMap.get(env) ?? new Map<string, { identity: TestIdentity; count: number }>()
    mergeCounts(projectCounts, discovered)
    projectMap.set(env, projectCounts)
    coverage.byProject.set(row.project, projectMap)
    const contextCounts = coverage.byContext.get(rContext) ?? new Map<string, { identity: TestIdentity; count: number }>()
    mergeCounts(contextCounts, discovered)
    coverage.byContext.set(rContext, contextCounts)
  }

  for (const [, scope] of [...scopes].sort(([a], [b]) => a.localeCompare(b))) {
    const envs = projectEnvironments(scope.project)
    const rowByEnv = new Map<EnvKey, ResultSummary>()
    let unavailable = false
    for (const env of envs) {
      const row = scope.rows.find(item => (item.postgres ? item.postgres as EnvKey : "single") === env)
      if (!row) {
        errors.push(`missing result scope: ${scope.project} shard ${scope.shard}${env === "single" ? "" : ` PostgreSQL ${env}`}`)
        coverage.unavailable = true
        coverage.unavailableProjectContexts.add(projectContextId(scope.project, env))
        coverage.unavailableContexts.add(contextId(environmentOf[scope.project], env))
        unavailable = true
        continue
      }
      if (row.errors.some(error => structuralError.test(error))) {
        unavailable = true
        continue
      }
      rowByEnv.set(env, row)
    }
    if (unavailable || rowByEnv.size !== envs.length) continue
    const countsByEnv = new Map<EnvKey, CountMap>()
    for (const [env, row] of rowByEnv) countsByEnv.set(env, countsOf(row.discovered))
    if (envs.length > 1) {
      const reference = envs[0]!
      const referenceCounts = countsByEnv.get(reference)!
      for (const env of envs.slice(1)) {
        const current = countsByEnv.get(env)!
        const keys = new Set([...referenceCounts.keys(), ...current.keys()])
        for (const key of [...keys].sort()) {
          const left = referenceCounts.get(key)
          const right = current.get(key)
          const leftCount = left?.count ?? 0
          const rightCount = right?.count ?? 0
          if (leftCount !== rightCount) {
            const entry = left ?? right!
            errors.push(`environment mismatch in ${scope.project} shard ${scope.shard}: ${displayIdentity(entry.identity)} has ${leftCount} in PostgreSQL ${reference} and ${rightCount} in PostgreSQL ${env}`)
          }
        }
      }
    }
  }
  return coverage
}

function candidateProjectPresence(coverage: CandidateCoverage, project: ProjectName, key: string): number {
  let highest = 0
  for (const counts of coverage.byProject.get(project)?.values() ?? []) {
    highest = Math.max(highest, counts.get(key)?.count ?? 0)
  }
  return highest
}

/** Declarations are validated against the candidate independently of base additions or removals. */
function validateRemovalDeclarations(
  removals: readonly ExpectedTestException[],
  coverage: CandidateCoverage,
): string[] {
  const errors: string[] = []
  for (const entry of removals) {
    const identity = { file: entry.file, groups: entry.groups, title: entry.title }
    const key = identityKey(identity)
    const presence = candidateProjectPresence(coverage, entry.project, key)
    if (presence > 0) {
      errors.push(`declared removal cannot coexist with presence in candidate project ${entry.project}: ${displayIdentity(identity)} (${presence} occurrences)`)
    }
    if (entry.reason.trim().length > 0 && coverage.unavailable) {
      errors.push(`declared removal cannot be authorized while report coverage is unavailable in project ${entry.project}: ${displayIdentity(identity)}`)
    }
  }
  return errors
}

export function compareWithBase(rows: ResultSummary[], inventory: TestInventory | undefined, removals = expectedRemovals): {
  errors: string[]
  lines: string[]
} {
  const errors: string[] = []
  const lines: string[] = []
  if (!inventory) {
    errors.push("missing base test inventory: results-base-inventory.json")
    return { errors, lines }
  }
  if (!inventory.tests.every(test => parseIdentity(test) !== undefined)) {
    errors.push("ambiguous base test inventory identity: results-base-inventory.json")
    return { errors, lines }
  }

  const removedKeys = new Set<string>()
  const baseIdentities = new Map<string, { identity: TestIdentity; projects: Map<ProjectName, number> }>()
  for (const item of inventory.tests) {
    const identity = parseIdentity(item)!
    const rawProject = (item as { project?: unknown }).project
    let origin: ProjectName | undefined
    if (rawProject !== undefined) {
      if (typeof rawProject !== "string" || !projectNames.includes(rawProject as ProjectName)) {
        errors.push(`base inventory has unknown or invalid project ${JSON.stringify(rawProject)}: ${displayIdentity(identity)}`)
        continue
      }
      origin = rawProject as ProjectName
    } else {
      origin = projectOfFile(identity.file)
      if (!origin) {
        errors.push(`legacy base inventory test without project metadata cannot be mapped: ${displayIdentity(identity)}`)
        removedKeys.add(identityKey(identity))
        continue
      }
    }
    const key = identityKey(identity)
    const record = baseIdentities.get(key) ?? { identity, projects: new Map<ProjectName, number>() }
    record.projects.set(origin, (record.projects.get(origin) ?? 0) + 1)
    baseIdentities.set(key, record)
  }

  const coverage = analyzeCandidateCoverage(rows, errors)
  errors.push(...validateRemovalDeclarations(removals, coverage))

  const currentIdentities = new Map<string, IdentityCoverage>()
  for (const [project, envMap] of coverage.byProject) {
    for (const [env, counts] of envMap) {
      for (const [key, entry] of counts) {
        const record = currentIdentities.get(key) ?? { identity: entry.identity, projects: new Map() }
        const envs = record.projects.get(project) ?? new Map<EnvKey, number>()
        envs.set(env, entry.count)
        record.projects.set(project, envs)
        currentIdentities.set(key, record)
      }
    }
  }

  const contextCount = (key: string, runtime: string, env: EnvKey): number =>
    coverage.byContext.get(contextId(runtime, env))?.get(key)?.count ?? 0
  const contextUnavailable = (runtime: string, env: EnvKey): boolean =>
    coverage.unavailableContexts.has(contextId(runtime, env))
  const projectComplete = (key: string, project: ProjectName, expectedCount: number): boolean => {
    for (const env of projectEnvironments(project)) {
      const pContext = projectContextId(project, env)
      if (coverage.unavailableProjectContexts.has(pContext) || !coverage.presentProjectContexts.has(pContext)) return false
      const count = coverage.byProject.get(project)?.get(env)?.get(key)?.count ?? 0
      if (count !== expectedCount) return false
    }
    return true
  }

  const expectedLines: string[] = []
  const skipCoverageKeys = new Set<string>()
  for (const [key, base] of [...baseIdentities].sort(([a], [b]) => a.localeCompare(b))) {
    for (const [origin, baseCount] of [...base.projects].sort(([a], [b]) => a.localeCompare(b))) {
      const declared = removals.find(item =>
        item.project === origin && sameExceptionIdentity(item, base.identity) && item.reason.trim().length > 0)
      const runtime = environmentOf[origin]
      let status: "satisfied" | "lostAll" | "partial"
      let counts: Array<[EnvKey, number]> = []
      if (databaseEnabled(origin)) {
        if (contextUnavailable(runtime, "16") || contextUnavailable(runtime, "18")) {
          skipCoverageKeys.add(key)
          continue
        }
        const pg16 = contextCount(key, runtime, "16")
        const pg18 = contextCount(key, runtime, "18")
        if (pg16 === baseCount && pg18 === baseCount) status = "satisfied"
        else if (pg16 === 0 && pg18 === 0) status = "lostAll"
        else {
          status = "partial"
          counts = [["16", pg16], ["18", pg18]]
        }
      } else {
        if (contextUnavailable(runtime, "single")) {
          skipCoverageKeys.add(key)
          continue
        }
        const single = contextCount(key, runtime, "single")
        if (single === baseCount) status = "satisfied"
        else if (single > 0) {
          status = "partial"
          counts = [["single", single]]
        } else {
          if (contextUnavailable(runtime, "16") || contextUnavailable(runtime, "18")) {
            skipCoverageKeys.add(key)
            continue
          }
          const pg16 = contextCount(key, runtime, "16")
          const pg18 = contextCount(key, runtime, "18")
          if (pg16 === baseCount && pg18 === baseCount) status = "satisfied"
          else if (pg16 === 0 && pg18 === 0) status = "lostAll"
          else {
            status = "partial"
            counts = [["16", pg16], ["18", pg18]]
          }
        }
      }

      if (status === "satisfied") {
        if (declared) errors.push(`declared removal hides presence in base project ${origin}: ${displayIdentity(base.identity)} has ${baseCount} occurrences`)
        continue
      }
      if (status === "lostAll") {
        removedKeys.add(key)
        const destinationRecord = currentIdentities.get(key)
        const destinationProjects = destinationRecord ? [...destinationRecord.projects.keys()].sort() : []
        if (declared) {
          if (destinationProjects.length > 0) {
            const incomplete = destinationProjects.filter(project => !projectComplete(key, project, baseCount))
            if (incomplete.length > 0) {
              errors.push(`declared removal cannot hide incomplete destination coverage from base project ${origin}: ${displayIdentity(base.identity)} current coverage ${coverageLabel(destinationRecord!.projects)}`)
            }
          } else {
            expectedLines.push(`${displayIdentity(base.identity)} — ${declared.reason}`)
          }
          continue
        }
        if (destinationProjects.length > 0) {
          const complete = destinationProjects.every(project => projectComplete(key, project, baseCount))
          if (complete) {
            errors.push(`test removed versus base ${inventory.ref} in base project ${origin}: ${displayIdentity(base.identity)} moved to ${destinationProjects.join(", ")} without authorization`)
          } else {
            errors.push(`test removed versus base ${inventory.ref} in base project ${origin}: ${displayIdentity(base.identity)} has incomplete destination coverage ${coverageLabel(destinationRecord!.projects)}`)
          }
        } else {
          errors.push(`test removed versus base ${inventory.ref} in base project ${origin}: ${displayIdentity(base.identity)} expected ${baseCount}, found 0`)
        }
        continue
      }
      if (declared) {
        const highest = Math.max(...counts.map(([, count]) => count))
        errors.push(`declared removal hides partial presence in base project ${origin}: ${displayIdentity(base.identity)} has ${highest} of ${baseCount} occurrences`)
        continue
      }
      for (const [env, found] of counts) {
        if (found === baseCount) continue
        if (found < baseCount) removedKeys.add(key)
        const suffix = env === "single" ? "" : ` PostgreSQL ${env}`
        if (found === 0 && baseCount > 0) {
          errors.push(`test removed versus base ${inventory.ref} in base project ${origin}${suffix}: ${displayIdentity(base.identity)} expected ${baseCount}, found 0`)
        } else {
          errors.push(`case identity or multiplicity differs from base in base project ${origin}${suffix}: ${displayIdentity(base.identity)} expected ${baseCount}, found ${found}`)
        }
      }
    }
  }

  const added = new Map<string, { identity: TestIdentity; count: number }>()
  for (const [key, record] of [...currentIdentities].sort(([a], [b]) => a.localeCompare(b))) {
    if (baseIdentities.has(key)) continue
    const counts = [...record.projects.values()].flatMap(envs => [...envs.values()])
    added.set(key, { identity: record.identity, count: Math.max(...counts) })
  }

  const coverageLines: string[] = []
  for (const [key, base] of [...baseIdentities].sort(([a], [b]) => a.localeCompare(b))) {
    if (skipCoverageKeys.has(key)) continue
    const before = coverageLabel(baseCoverage(base.projects))
    const current = currentIdentities.get(key)
    const after = current ? coverageLabel(current.projects) : "none"
    if (before === after) continue
    const reasons = [...new Set(removals
      .filter(item => sameExceptionIdentity(item, base.identity) && base.projects.has(item.project) && item.reason.trim().length > 0)
      .map(item => item.reason))]
    coverageLines.push(`${displayIdentity(base.identity)}: ${before} -> ${after}${reasons.length > 0 ? ` — declared: ${reasons.join("; ")}` : ""}`)
  }

  lines.push(`Compared with base ${inventory.ref.slice(0, 12)}: ${added.size} added, ${removedKeys.size} removed versus base.`)
  for (const line of coverageLines.sort()) lines.push(`Coverage change: ${line}`)
  for (const entry of [...expectedLines].sort()) lines.push(`Expected removal declared: ${entry}`)
  for (const entry of [...added.values()].sort((a, b) => identityKey(a.identity).localeCompare(identityKey(b.identity)))) {
    lines.push(`Added versus base: ${displayIdentity(entry.identity)}${entry.count > 1 ? ` (x${entry.count})` : ""}`)
  }
  return { errors, lines }
}

export function compareCandidateInventory(rows: ResultSummary[], inventory: TestInventory | undefined): {
  errors: string[]
  lines: string[]
} {
  const errors: string[] = []
  const lines: string[] = []
  if (!inventory) {
    errors.push("missing candidate test inventory: results-candidate-inventory.json")
    return { errors, lines }
  }
  if (!inventory.tests.every(test => parseIdentity(test) !== undefined)) {
    errors.push("ambiguous candidate test inventory identity: results-candidate-inventory.json")
    return { errors, lines }
  }
  const candidateScopes = new Map<string, CountMap>()
  for (const item of inventory.tests) {
    const identity = parseIdentity(item)!
    const rawProject = (item as { project?: unknown }).project
    let mapped: ProjectName | undefined
    if (rawProject !== undefined) {
      if (typeof rawProject !== "string" || !projectNames.includes(rawProject as ProjectName)) {
        errors.push(`candidate inventory has unknown or invalid project ${JSON.stringify(rawProject)}: ${displayIdentity(identity)}`)
        continue
      }
      const expectedProject = projectOfFile(identity.file)
      if (!expectedProject) {
        errors.push(`candidate inventory test is not mapped to a project or shard: ${displayIdentity(identity)}`)
        continue
      }
      if (expectedProject !== rawProject) {
        errors.push(`candidate inventory project ${rawProject} disagrees with map project ${expectedProject}: ${displayIdentity(identity)}`)
        continue
      }
      mapped = expectedProject
    } else {
      mapped = projectOfFile(identity.file)
      if (!mapped) {
        errors.push(`candidate inventory test is not mapped to a project or shard: ${displayIdentity(identity)}`)
        continue
      }
    }
    const shard = shards[mapped].findIndex(list => list.includes(identity.file)) + 1
    if (shard <= 0) {
      errors.push(`candidate inventory test is not mapped to a project or shard: ${displayIdentity(identity)}`)
      continue
    }
    const key = `${mapped}|${shard}`
    const map = candidateScopes.get(key) ?? new Map()
    const identityKeyValue = identityKey(identity)
    const current = map.get(identityKeyValue)
    if (current) current.count += 1
    else map.set(identityKeyValue, { identity, count: 1 })
    candidateScopes.set(key, map)
  }
  const rowsByScope = new Map<string, ResultSummary[]>()
  for (const row of rows) {
    const key = `${row.project}|${row.shard}`
    rowsByScope.set(key, [...(rowsByScope.get(key) ?? []), row])
  }
  for (const [scopeKey, scopeRows] of [...rowsByScope].sort(([a], [b]) => a.localeCompare(b))) {
    const project = scopeRows[0]!.project
    const envs: Array<string | undefined> = databaseEnabled(project) ? [...postgresVersions] : [undefined]
    for (const env of envs) {
      const row = scopeRows.find(item => item.postgres === env)
      if (!row) continue
      if (row.errors.some(error => structuralError.test(error))) continue
      const discovered = countsOf(row.discovered)
      const candidateCounts = candidateScopes.get(scopeKey) ?? new Map()
      const keys = new Set([...candidateCounts.keys(), ...discovered.keys()])
      for (const key of [...keys].sort()) {
        const fromCandidate = candidateCounts.get(key)
        const fromDiscovered = discovered.get(key)
        const left = fromCandidate?.count ?? 0
        const right = fromDiscovered?.count ?? 0
        if (left !== right) {
          const entry = fromCandidate ?? fromDiscovered!
          errors.push(`candidate inventory differs from discovered cases in ${row.project} shard ${row.shard}${env ? ` PostgreSQL ${env}` : ""}: ${displayIdentity(entry.identity)} candidate ${left}, discovered ${right}`)
        }
      }
    }
  }
  if (errors.length === 0) {
    const files = new Set(inventory.tests.map(test => test.file))
    lines.push(`Candidate inventory as next base (${inventory.ref.slice(0, 12)}): ${inventory.tests.length} cases in ${files.size} files matches discovered cases (executed and declared skips/todos).`)
  }
  return { errors, lines }
}

export function summarizeResult(
  expected: ExpectedResult,
  directory: string,
  checkoutRoot: string = root,
  skips: readonly ExpectedTestException[] = expectedSkips,
): ResultSummary {
  const file = join(directory, expected.filename)
  const errors: string[] = []
  const base: ResultSummary = {
    ...expected, tests: 0, failures: 0, skipped: 0, durationMs: 0, failed: [], declaredSkips: [], discovered: [], executed: [], reportedFiles: [], errors,
  }
  let report: TestReport | undefined
  try {
    report = readReport(file)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    errors.push(code === "ENOENT" ? `missing result: ${expected.filename}` : `unreadable result: ${expected.filename}: ${String(error)}`)
  }
  if (!report) return base
  const fileResults = report.testResults ?? []
  const actualFiles = fileResults.map(result => normalizeResultPath(result.name, checkoutRoot)).sort()
  const wanted = [...expected.files].sort()
  const reportedCounts = new Map<string, number>()
  for (const name of actualFiles) reportedCounts.set(name, (reportedCounts.get(name) ?? 0) + 1)
  const wantedSet = new Set(wanted)
  for (const item of wanted) if (!reportedCounts.has(item)) errors.push(`missing file in ${expected.project} shard ${expected.shard}: ${item}`)
  for (const [item, count] of reportedCounts) {
    if (!wantedSet.has(item)) errors.push(`unexpected file in ${expected.project} shard ${expected.shard}: ${item}`)
    if (count > 1) errors.push(`duplicate file in ${expected.project} shard ${expected.shard}: ${item} (${count} results)`)
  }
  const failed: RejectedTest[] = []
  const declaredSkips: RejectedTest[] = []
  const discovered: TestIdentity[] = []
  const executed: TestIdentity[] = []
  let skipped = 0
  let passed = 0
  let failedCount = 0
  for (const result of fileResults) {
    const relativeFile = normalizeResultPath(result.name, checkoutRoot)
    const command = localCommand(expected.project, relativeFile)
    const assertions = result.assertionResults ?? []
    let fileFailed = 0
    for (const assertion of assertions) {
      if (typeof assertion.title !== "string" || !Array.isArray(assertion.ancestorTitles) ||
          !assertion.ancestorTitles.every(group => typeof group === "string")) {
        errors.push(`ambiguous test identity in ${expected.project} shard ${expected.shard}${expected.postgres ? ` PostgreSQL ${expected.postgres}` : ""}: ${relativeFile}: assertion lacks literal title or ancestor titles`)
        continue
      }
      const identity: TestIdentity = { file: relativeFile, groups: [...assertion.ancestorTitles], title: assertion.title }
      const label = identityLabel(identity)
      const display = displayIdentity(identity)
      const status = assertion.status
      discovered.push(identity)
      if (status === "passed") {
        passed += 1
        executed.push(identity)
      } else if (status === "failed") {
        failedCount += 1
        fileFailed += 1
        executed.push(identity)
        failed.push({ identity, test: label, file: relativeFile, command })
        errors.push(`failed test in ${expected.project} shard ${expected.shard}${expected.postgres ? ` PostgreSQL ${expected.postgres}` : ""}: ${display}`)
      } else if (status === "skipped" || status === "todo") {
        skipped += 1
        const declared = skips.find(entry =>
          entry.project === expected.project && sameExceptionIdentity(entry, identity) && entry.reason.trim().length > 0)
        if (declared) declaredSkips.push({ identity, test: label, file: relativeFile, command, reason: declared.reason })
        else {
          failed.push({ identity, test: label, file: relativeFile, command })
          errors.push(`unexpected ${status} test in ${expected.project} shard ${expected.shard}${expected.postgres ? ` PostgreSQL ${expected.postgres}` : ""}: ${display}`)
        }
      } else {
        failed.push({ identity, test: label, file: relativeFile, command })
        errors.push(`illegitimate test status ${status ?? "(missing)"} in ${expected.project} shard ${expected.shard}${expected.postgres ? ` PostgreSQL ${expected.postgres}` : ""}: ${display}`)
      }
    }
    if (fileFailed === 0 && result.status === "failed") {
      const message = (result.message ?? "file failed before assertions").split("\n")[0] ?? "file failed"
      const identity: TestIdentity = { file: relativeFile, groups: [], title: `file failure: ${message}` }
      failed.push({ identity, test: identityLabel(identity), file: relativeFile, command })
      errors.push(`file failed in ${expected.project} shard ${expected.shard}: ${relativeFile}: ${message}`)
    }
  }
  const tests = passed + failedCount
  const failures = failedCount
  if (tests === 0 && skipped === 0 && failed.length === 0) errors.push(`no tests reported in ${expected.filename}`)
  if (report.success === false && failures === 0 && failed.length === 0) errors.push(`unsuccessful result in ${expected.filename}`)
  const end = fileResults.reduce((max, result) => Math.max(max, result.endTime ?? 0), 0)
  const start = report.startTime ?? fileResults.reduce((min, result) => Math.min(min, result.startTime ?? Infinity), Infinity)
  const durationMs = Number.isFinite(start) && end > start ? end - start : 0
  return { ...base, tests, failures, skipped, durationMs, failed, declaredSkips, discovered, executed, reportedFiles: actualFiles }
}

export function markdownSummary(rows: ResultSummary[], errors: string[] = [], notes: string[] = []): string {
  const lines: string[] = []
  lines.push("### Test summary by project and shard")
  lines.push("")
  lines.push("| Project | Shard | PostgreSQL | Tests | Failures | Skipped/Todo | Duration |")
  lines.push("| --- | ---: | --- | ---: | ---: | ---: | ---: |")
  for (const row of rows) {
    lines.push(`| ${row.project} | ${row.shard} | ${row.postgres ?? "—"} | ${row.tests} | ${row.failures} | ${row.skipped} | ${formatSeconds(row.durationMs)} |`)
  }
  const rejected = rows.flatMap(row => row.failed.map(test => ({ ...test, row })))
  if (rejected.length) {
    lines.push("")
    lines.push("**Failed or rejected tests**")
    lines.push("")
    for (const item of rejected) {
      const name = item.test.replaceAll("|", "\\|")
      lines.push(`- \`${item.row.project}\` shard ${item.row.shard} (PostgreSQL ${item.row.postgres ?? "—"}): ${name} — repeat with \`${item.command}\``)
    }
  }
  const declared = rows.flatMap(row => row.declaredSkips.map(test => ({ ...test, row })))
  if (declared.length) {
    lines.push("")
    lines.push("**Expected skips/todos declared**")
    lines.push("")
    for (const item of declared) {
      lines.push(`- \`${item.row.project}\` shard ${item.row.shard}: ${item.test} — ${item.reason ?? ""}`)
    }
  }
  const groups = new Map<string, ResultSummary[]>()
  for (const row of rows) {
    const key = `${row.project}|${row.postgres ?? "none"}`
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  for (const [key, group] of groups) {
    if (group.length < 2) continue
    const durations = group.map(row => row.durationMs).filter(duration => duration > 0)
    if (durations.length < 2) continue
    const min = Math.min(...durations)
    const max = Math.max(...durations)
    if (min > 0 && max / min >= 1.25 && max - min >= 10_000) {
      const [project = key, postgres = "none"] = key.split("|")
      lines.push("")
      lines.push(`Imbalance warning: \`${project}\` PostgreSQL ${postgres === "none" ? "—" : postgres} shards took ${group.map(row => formatSeconds(row.durationMs)).join(" / ")} (max/min ${(max / min).toFixed(2)}, threshold 1.25 and 10s).`)
    }
  }
  if (notes.length) {
    lines.push("")
    lines.push("**Base comparison**")
    lines.push("")
    for (const note of notes) lines.push(`- ${note}`)
  }
  if (errors.length) {
    lines.push("")
    lines.push("**Errors**")
    lines.push("")
    for (const error of errors) lines.push(`- ${error}`)
  }
  return lines.join("\n")
}

export function resultDirectory(): string {
  return resolve(process.env.SCRIPTUM_RESULTS_DIR ?? join(root, "test-results"))
}
