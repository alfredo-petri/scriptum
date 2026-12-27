import { readFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import {
  baselineTests, baselineTotal, databaseProjects, postgresVersions, projectNames, resultFile, shards, type ProjectName,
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

export interface FailedTest {
  test: string
  file: string
  command: string
}

export interface ResultSummary extends ExpectedResult {
  tests: number
  failures: number
  durationMs: number
  failed: FailedTest[]
  errors: string[]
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

export function summarizeResult(expected: ExpectedResult, directory: string): ResultSummary {
  const file = join(directory, expected.filename)
  const errors: string[] = []
  let report: TestReport | undefined
  try {
    report = readReport(file)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    errors.push(code === "ENOENT" ? `missing result: ${expected.filename}` : `unreadable result: ${expected.filename}: ${String(error)}`)
  }
  if (!report) {
    return { ...expected, tests: 0, failures: 0, durationMs: 0, failed: [], errors }
  }
  const fileResults = report.testResults ?? []
  const actualFiles = fileResults.map(result => normalize(result.name)).sort()
  const wanted = [...expected.files].sort()
  if (actualFiles.join("\n") !== wanted.join("\n")) {
    const missing = wanted.filter(item => !actualFiles.includes(item))
    const extra = actualFiles.filter(item => !wanted.includes(item))
    if (missing.length) errors.push(`missing files in ${expected.project} shard ${expected.shard}: ${missing.join(", ")}`)
    if (extra.length) errors.push(`unexpected files in ${expected.project} shard ${expected.shard}: ${extra.join(", ")}`)
  }
  const failed: FailedTest[] = []
  for (const result of fileResults) {
    const relativeFile = normalize(result.name)
    const command = localCommand(expected.project, relativeFile)
    const assertions = result.assertionResults ?? []
    const failedAssertions = assertions.filter(assertion => assertion.status === "failed")
    for (const assertion of failedAssertions) {
      failed.push({ test: assertion.fullName ?? assertion.title ?? relativeFile, file: relativeFile, command })
    }
    if (failedAssertions.length === 0 && result.status === "failed") {
      const message = (result.message ?? "file failed before assertions").split("\n")[0] ?? "file failed"
      failed.push({ test: `${relativeFile}: ${message}`, file: relativeFile, command })
    }
  }
  const tests = report.numTotalTests ?? 0
  const failures = report.numFailedTests ?? failed.length
  const end = fileResults.reduce((max, result) => Math.max(max, result.endTime ?? 0), 0)
  const start = report.startTime ?? fileResults.reduce((min, result) => Math.min(min, result.startTime ?? Infinity), Infinity)
  const durationMs = Number.isFinite(start) && end > start ? end - start : 0
  if (tests === 0) errors.push(`no tests reported in ${expected.filename}`)
  if (failures > 0) errors.push(`${failures} failed test(s) in ${expected.filename}`)
  if (report.success === false && failures === 0) errors.push(`unsuccessful result in ${expected.filename}`)
  return { ...expected, tests, failures, durationMs, failed, errors }
}

export function markdownSummary(rows: ResultSummary[], errors: string[] = []): string {
  const lines: string[] = []
  lines.push("### Test summary by project and shard")
  lines.push("")
  lines.push("| Project | Shard | PostgreSQL | Tests | Failures | Duration |")
  lines.push("| --- | ---: | --- | ---: | ---: | ---: |")
  for (const row of rows) {
    lines.push(`| ${row.project} | ${row.shard} | ${row.postgres ?? "—"} | ${row.tests} | ${row.failures} | ${formatSeconds(row.durationMs)} |`)
  }
  const failed = rows.flatMap(row => row.failed.map(test => ({ ...test, row })))
  if (failed.length) {
    lines.push("")
    lines.push("**Failed tests**")
    lines.push("")
    for (const item of failed) {
      const name = item.test.replaceAll("|", "\\|")
      lines.push(`- \`${item.row.project}\` shard ${item.row.shard} (PostgreSQL ${item.row.postgres ?? "—"}): ${name} — repeat with \`${item.command}\``)
    }
  }
  if (errors.length) {
    lines.push("")
    lines.push("**Errors**")
    lines.push("")
    for (const error of errors) lines.push(`- ${error}`)
  }
  return lines.join("\n")
}

export function baselineCheck(rows: ResultSummary[]): string[] {
  const errors: string[] = []
  for (const project of projectNames) {
    const versions: Array<string | undefined> = databaseProjects.includes(project) ? [...postgresVersions] : [undefined]
    for (const postgres of versions) {
      const matching = rows.filter(row => row.project === project && row.postgres === postgres)
      const tests = matching.reduce((sum, row) => sum + row.tests, 0)
      const expectedShards = shards[project].length
      if (matching.length !== expectedShards) errors.push(`missing shard results for ${project}${postgres ? ` on PostgreSQL ${postgres}` : ""}: expected ${expectedShards}, found ${matching.length}`)
      if (tests < baselineTests[project]) errors.push(`${project}${postgres ? ` on PostgreSQL ${postgres}` : ""}: ${tests} tests < baseline ${baselineTests[project]}`)
    }
  }
  const perVersion = [...postgresVersions].map(postgres => {
    const db = rows.filter(row => row.postgres === postgres).reduce((sum, row) => sum + row.tests, 0)
    const single = rows.filter(row => row.postgres === undefined).reduce((sum, row) => sum + row.tests, 0)
    return { postgres, total: db + single }
  })
  for (const { postgres, total } of perVersion) {
    if (total < baselineTotal) errors.push(`PostgreSQL ${postgres} full suite: ${total} tests < baseline ${baselineTotal}`)
  }
  return errors
}

export function resultDirectory(): string {
  return resolve(process.env.SCRIPTUM_RESULTS_DIR ?? join(root, "test-results"))
}
