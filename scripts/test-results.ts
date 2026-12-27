import { readFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import {
  databaseProjects, expectedRemovals, expectedSkips, postgresVersions, projectNames, projects, resultFile, shards, type ProjectName,
} from "../test/projects.ts"

const root = resolve(import.meta.dirname, "..")

export interface AssertionResult {
  fullName?: string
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

export interface RejectedTest {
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
  discovered: Array<{ file: string; test: string }>
  errors: string[]
}

export interface TestInventory {
  ref: string
  tests: Array<{ file: string; name: string }>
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

const normalize = (path: string) => {
  const posix = path.split(sep).join("/")
  if (posix.startsWith("test/")) return posix
  const marker = "/test/"
  const index = posix.lastIndexOf(marker)
  if (index >= 0) return posix.slice(index + 1)
  return relative(root, path).split(sep).join("/")
}
const formatSeconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`

export function readReport(file: string): TestReport {
  return JSON.parse(readFileSync(file, "utf8")) as TestReport
}

export function readInventory(file: string): TestInventory {
  const data = JSON.parse(readFileSync(file, "utf8")) as TestInventory
  if (typeof data.ref !== "string" || !Array.isArray(data.tests)) throw new Error(`invalid inventory: ${file}`)
  return data
}

const projectOf = (file: string): ProjectName | undefined =>
  projectNames.find(project => projects[project].includes(file))

export function summarizeResult(expected: ExpectedResult, directory: string): ResultSummary {
  const file = join(directory, expected.filename)
  const errors: string[] = []
  const base: ResultSummary = {
    ...expected, tests: 0, failures: 0, skipped: 0, durationMs: 0, failed: [], declaredSkips: [], discovered: [], errors,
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
  const actualFiles = fileResults.map(result => normalize(result.name)).sort()
  const wanted = [...expected.files].sort()
  if (actualFiles.join("\n") !== wanted.join("\n")) {
    const missing = wanted.filter(item => !actualFiles.includes(item))
    const extra = actualFiles.filter(item => !wanted.includes(item))
    if (missing.length) errors.push(`missing files in ${expected.project} shard ${expected.shard}: ${missing.join(", ")}`)
    if (extra.length) errors.push(`unexpected files in ${expected.project} shard ${expected.shard}: ${extra.join(", ")}`)
  }
  const failed: RejectedTest[] = []
  const declaredSkips: RejectedTest[] = []
  const discovered: Array<{ file: string; test: string }> = []
  let skipped = 0
  let passed = 0
  let failedCount = 0
  for (const result of fileResults) {
    const relativeFile = normalize(result.name)
    const command = localCommand(expected.project, relativeFile)
    const assertions = result.assertionResults ?? []
    for (const assertion of assertions) {
      const name = assertion.fullName ?? assertion.title ?? relativeFile
      discovered.push({ file: relativeFile, test: name })
      if (assertion.status === "passed") passed += 1
      else if (assertion.status === "failed") failedCount += 1
      else {
        skipped += 1
        const declared = expectedSkips.find(entry =>
          entry.project === expected.project && entry.file === relativeFile && entry.test === name && entry.reason.trim().length > 0)
        if (declared) declaredSkips.push({ test: name, file: relativeFile, command, reason: declared.reason })
        else {
          failed.push({ test: name, file: relativeFile, command })
          errors.push(`unexpected ${assertion.status ?? "skipped"} test: ${relativeFile}: ${name}`)
        }
      }
    }
    const failedAssertions = assertions.filter(assertion => assertion.status === "failed")
    for (const assertion of failedAssertions) {
      failed.push({ test: assertion.fullName ?? assertion.title ?? relativeFile, file: relativeFile, command })
    }
    if (failedAssertions.length === 0 && result.status === "failed" && !result.message?.includes("No test suite")) {
      const message = (result.message ?? "file failed before assertions").split("\n")[0] ?? "file failed"
      failed.push({ test: `${relativeFile}: ${message}`, file: relativeFile, command })
    }
  }
  const tests = report.numPassedTests ?? passed
  const failures = report.numFailedTests ?? failedCount
  if (failures > 0) errors.push(`${failures} failed test(s) in ${expected.filename}`)
  if (tests === 0 && skipped === 0) errors.push(`no tests reported in ${expected.filename}`)
  if (report.success === false && failures === 0) errors.push(`unsuccessful result in ${expected.filename}`)
  const end = fileResults.reduce((max, result) => Math.max(max, result.endTime ?? 0), 0)
  const start = report.startTime ?? fileResults.reduce((min, result) => Math.min(min, result.startTime ?? Infinity), Infinity)
  const durationMs = Number.isFinite(start) && end > start ? end - start : 0
  return { ...base, tests, failures, skipped, durationMs, failed, declaredSkips, discovered }
}

export function compareWithBase(rows: ResultSummary[], inventory: TestInventory | undefined): {
  errors: string[]
  lines: string[]
} {
  const errors: string[] = []
  const lines: string[] = []
  if (!inventory) {
    errors.push("missing base test inventory: results-base-inventory.json")
    return { errors, lines }
  }
  const current = new Set<string>()
  for (const row of rows) for (const test of row.discovered) current.add(`${test.file} :: ${test.test}`)
  const missingFiles = new Set(rows
    .filter(row => row.errors.some(error => error.startsWith("missing result:") || error.startsWith("unreadable result:")))
    .flatMap(row => row.files))
  const base = new Set(inventory.tests.map(test => `${test.file} :: ${test.name}`))
  const added = [...current].filter(key => !base.has(key))
  const expected: string[] = []
  for (const key of [...base].sort()) {
    if (current.has(key)) continue
    const [file = "", name = ""] = key.split(" :: ")
    if (missingFiles.has(file)) continue
    const declared = expectedRemovals.find(entry =>
      entry.file === file && entry.test === name && entry.reason.trim().length > 0 &&
      (projectOf(file) === undefined || projectOf(file) === entry.project))
    if (declared) expected.push(`${file} — ${name} — ${declared.reason}`)
    else errors.push(`test removed versus base ${inventory.ref}: ${file}: ${name}`)
  }
  lines.push(`Compared with base ${inventory.ref.slice(0, 12)}: ${added.length} added, ${expected.length + errors.filter(error => error.startsWith("test removed versus base")).length} removed versus base.`)
  for (const test of added.sort()) lines.push(`Added versus base: ${test}`)
  for (const entry of expected) lines.push(`Expected removal declared: ${entry}`)
  return { errors, lines }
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
