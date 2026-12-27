import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  databaseProjects, databaseEnabled, expectedRemovals, expectedSkips, postgresVersions, projectNames, projects,
  resultFile, shards, type ExpectedTestException, type ProjectName,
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
  const base = countsOf(inventory.tests)
  const scopes = new Map<string, { project: ProjectName; shard: number; rows: ResultSummary[] }>()
  for (const row of rows) {
    const key = `${row.project}|${row.shard}`
    const scope = scopes.get(key) ?? { project: row.project, shard: row.shard, rows: [] }
    scope.rows.push(row)
    scopes.set(key, scope)
  }
  const baseByScope = new Map<string, CountMap>()
  const unmapped: CountMap = new Map()
  for (const entry of base.values()) {
    const project = projectNames.find(name => projects[name].includes(entry.identity.file))
    const shard = project ? shards[project].findIndex(list => list.includes(entry.identity.file)) + 1 : 0
    if (!project || shard <= 0) {
      unmapped.set(identityKey(entry.identity), { ...entry })
      continue
    }
    const key = `${project}|${shard}`
    const map = baseByScope.get(key) ?? new Map()
    map.set(identityKey(entry.identity), { ...entry })
    baseByScope.set(key, map)
  }
  const expectedLines: string[] = []
  const removedKeys = new Set<string>()
  for (const entry of [...unmapped.values()].sort((a, b) => identityKey(a.identity).localeCompare(identityKey(b.identity)))) {
    const declared = removals.find(item => sameExceptionIdentity(item, entry.identity) && item.reason.trim().length > 0)
    if (declared) expectedLines.push(`${displayIdentity(entry.identity)} — ${declared.reason}`)
    else {
      errors.push(`test removed versus base ${inventory.ref}: ${displayIdentity(entry.identity)}`)
      removedKeys.add(identityKey(entry.identity))
    }
  }
  const added = new Map<string, { identity: TestIdentity; count: number }>()
  for (const [scopeKey, scope] of [...scopes].sort(([a], [b]) => a.localeCompare(b))) {
    const envs: Array<string | undefined> = databaseEnabled(scope.project) ? [...postgresVersions] : [undefined]
    const rowByEnv = new Map<string, ResultSummary>()
    let unavailable = false
    for (const env of envs) {
      const row = scope.rows.find(item => item.postgres === env)
      if (!row) {
        errors.push(`missing result scope: ${scope.project} shard ${scope.shard}${env ? ` PostgreSQL ${env}` : ""}`)
        unavailable = true
        continue
      }
      if (row.errors.some(error => /^(?:missing result:|unreadable result:|missing file |unexpected file |duplicate file )/.test(error))) {
        unavailable = true
        continue
      }
      rowByEnv.set(env ?? "single", row)
    }
    if (unavailable || rowByEnv.size === 0) continue
    const countsByEnv = new Map<string, CountMap>()
    for (const [env, row] of rowByEnv) countsByEnv.set(env, countsOf(row.discovered))
    const envNames = [...countsByEnv.keys()]
    if (envNames.length > 1) {
      const reference = envNames[0]!
      const referenceCounts = countsByEnv.get(reference)!
      for (const env of envNames.slice(1)) {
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
    const baseScope = baseByScope.get(scopeKey) ?? new Map<string, { identity: TestIdentity; count: number }>()
    for (const [env, row] of rowByEnv) {
      const current = countsByEnv.get(env)!
      for (const [key, expected] of [...baseScope].sort(([a], [b]) => a.localeCompare(b))) {
        const found = current.get(key)?.count ?? 0
        const declared = removals.find(item =>
          item.project === scope.project && sameExceptionIdentity(item, expected.identity) && item.reason.trim().length > 0)
        if (declared) {
          if (found !== 0) {
            errors.push(`declared removal hides partial presence in ${scope.project} shard ${scope.shard}${env === "single" ? "" : ` PostgreSQL ${env}`}: ${displayIdentity(expected.identity)} has ${found} of ${expected.count} occurrences`)
          }
          continue
        }
        if (found !== expected.count) {
          if (found === 0 && expected.count > 0) {
            errors.push(`test removed versus base ${inventory.ref} in ${scope.project} shard ${scope.shard}${env === "single" ? "" : ` PostgreSQL ${env}`}: ${displayIdentity(expected.identity)} expected ${expected.count}, found 0`)
          } else {
            errors.push(`case identity or multiplicity differs from base in ${scope.project} shard ${scope.shard}${env === "single" ? "" : ` PostgreSQL ${env}`}: ${displayIdentity(expected.identity)} expected ${expected.count}, found ${found}`)
          }
          if (found < expected.count) removedKeys.add(identityKey(expected.identity))
        }
      }
    }
    const baseKeys = new Set(baseScope.keys())
    const referenceCounts = countsByEnv.get(envNames[0]!)!
    const reference = envNames[0]!
    for (const [key, entry] of referenceCounts) {
      if (baseKeys.has(key)) continue
      added.set(identityKey(entry.identity), { identity: entry.identity, count: entry.count })
      const declared = removals.find(item =>
        item.project === scope.project && sameExceptionIdentity(item, entry.identity) && item.reason.trim().length > 0)
      if (declared) {
        errors.push(`declared removal is present in ${scope.project} shard ${scope.shard}${reference === "single" ? "" : ` PostgreSQL ${reference}`}: ${displayIdentity(entry.identity)} (${entry.count} occurrences)`)
      }
    }
    for (const [key, expected] of [...baseScope].sort(([a], [b]) => a.localeCompare(b))) {
      const declared = removals.find(item =>
        item.project === scope.project && sameExceptionIdentity(item, expected.identity) && item.reason.trim().length > 0)
      if (!declared) continue
      if (envNames.some(env => (countsByEnv.get(env)?.get(key)?.count ?? 0) > 0)) continue
      expectedLines.push(`${displayIdentity(expected.identity)} — ${declared.reason}`)
    }
  }
  lines.push(`Compared with base ${inventory.ref.slice(0, 12)}: ${added.size} added, ${removedKeys.size + expectedLines.length} removed versus base.`)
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
  const candidate = countsOf(inventory.tests)
  const candidateScopes = new Map<string, CountMap>()
  for (const entry of candidate.values()) {
    const project = projectNames.find(name => projects[name].includes(entry.identity.file))
    const shard = project ? shards[project].findIndex(list => list.includes(entry.identity.file)) + 1 : 0
    if (!project || shard <= 0) {
      errors.push(`candidate inventory test is not mapped to a project or shard: ${displayIdentity(entry.identity)}`)
      continue
    }
    const key = `${project}|${shard}`
    const map = candidateScopes.get(key) ?? new Map()
    map.set(identityKey(entry.identity), { ...entry })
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
      if (row.errors.some(error => /^(?:missing result:|unreadable result:|missing file |unexpected file |duplicate file )/.test(error))) continue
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
