import { execFileSync, spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterEach, expect, it } from "vitest"
import { collectBaseInventory } from "../scripts/test-inventory.ts"
import { planChanged, planFileCount } from "../scripts/test-change-plan.ts"
import {
  compareCandidateInventory, compareWithBase, expectedResults, normalizeResultPath, runtimeProofFile, summarizeResult,
  validateRuntimeProofs, type ExpectedResult, type TestInventory,
} from "../scripts/test-results.ts"
import { discoverTestFiles } from "./project-guard.ts"
import {
  databaseEnabled, environmentOf, postgresVersions, projectNames, projects, resultFile, shards, type ExpectedTestException,
  type ProjectName,
} from "./projects.ts"

const root = resolve(import.meta.dirname, "..")
const temps: string[] = []
const fixtureReports = new Map<string, FixtureReport>()
const fixtureInventories = new Map<string, TestInventory>()
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
  fixtureReports.clear()
  fixtureInventories.clear()
})
function tempDir(prefix = "p3-reg-") {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

const nodeModules = join(root, "node_modules")
const FIXTURE_FILE = "test/p18-teardown.test.ts"
const NODE_FIXTURE_FILE = "test/test-projects.test.ts"
const DOM_FIXTURE_FILE = "test/c07-tiptap-proof.test.ts"
const EXECUTOR_FIXTURE_FILE = "test/m02-credits.test.ts"

function fixtureConfig(name: string, environment?: string): string {
  return `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "${name}",${environment ? ` environment: "${environment}",` : ""} include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`
}

function environmentDirective(tool: "vitest" | "jest", environment: string): string {
  return ["// @", tool, "-environment ", environment, "\n"].join("")
}

const runtimeSetupFile = resolve(root, "scripts/test-runtime-setup.ts")

function withoutProofEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
  if (!("SCRIPTUM_TEST_RUNTIME_DIR" in extra)) delete env.SCRIPTUM_TEST_RUNTIME_DIR
  if (!("SCRIPTUM_TEST_RUNTIME_ROOT" in extra)) delete env.SCRIPTUM_TEST_RUNTIME_ROOT
  if (!("SCRIPTUM_TEST_POSTGRES_CONTAINER" in extra)) delete env.SCRIPTUM_TEST_POSTGRES_CONTAINER
  return env
}

function runProvenFixture(
  repo: string,
  project: ProjectName,
  shard: number,
  postgres: string | undefined,
  files: readonly string[],
  extraEnv: NodeJS.ProcessEnv = {},
): string {
  const directory = join(repo, "test-results")
  const output = join(directory, resultFile(project, shard, postgres))
  const run = spawnSync(process.execPath, [
    join(root, "scripts", "test-run.ts"), "--root", repo, project, String(shard), postgres ?? "-", "--",
    process.execPath, join(nodeModules, "vitest", "vitest.mjs"), "run", "--project", project,
    "--reporter=default", "--reporter=json", `--outputFile.json=${output}`, ...files,
  ], { cwd: repo, encoding: "utf8", env: withoutProofEnv(extraEnv) })
  if (run.status !== 0) throw new Error(`proven fixture run failed: ${run.stderr}\n${run.stdout}`)
  return directory
}

function provenConfig(name: string, environment: string): string {
  return `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "${name}", environment: ${environment}, setupFiles: ["./scripts/test-runtime-setup.ts"], include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`
}

function writeProofSetup(fixture: ReturnType<typeof fixtureRepo>): void {
  fixture.write("scripts/test-runtime-setup.ts", readFileSync(runtimeSetupFile, "utf8"))
}

function proofRowFor(project: ProjectName, files: readonly string[], postgres: string, shard = 1): ExpectedResult {
  return { project, shard, postgres, filename: resultFile(project, shard, postgres), files }
}

function proofRow(files: readonly string[], postgres: string): ExpectedResult {
  return proofRowFor("postgres", files, postgres)
}

function fixtureRepo(prefix = "scriptum-fixture-") {
  const repo = tempDir(prefix)
  const git = (args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
  git(["init", "--quiet"])
  writeFileSync(join(repo, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(join(repo, ".gitignore"), "node_modules\nexecuted-marker.txt\n")
  writeFileSync(join(repo, "vitest.config.ts"), `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "postgres", include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`)
  writeFileSync(join(repo, "vitest.docs.config.ts"), `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "docs", include: ["test/docs/**/*.test.ts"] } })
`)
  mkdirSync(join(repo, "test"), { recursive: true })
  mkdirSync(join(repo, "test", "docs"), { recursive: true })
  symlinkSync(nodeModules, join(repo, "node_modules"), "dir")
  const write = (file: string, content: string) => {
    const target = join(repo, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  const commit = (message: string) => {
    git(["add", "-A"])
    git(["-c", "user.name=Proof", "-c", "user.email=proof@local", "commit", "--quiet", "-m", message])
    return git(["rev-parse", "HEAD"])
  }
  return { repo, git, write, commit }
}

function fixtureResult(repo: string, output: string, config = "vitest.config.ts"): FixtureReport {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()
  const cacheKey = `${repo}:${head}:${config}`
  const cached = fixtureReports.get(cacheKey)
  if (cached) {
    writeFileSync(output, JSON.stringify(cached))
    return structuredClone(cached)
  }
  const run = spawnSync(process.execPath, [
    join(nodeModules, "vitest", "vitest.mjs"), "run", "--config", join(repo, config),
    "--reporter=json", `--outputFile.json=${output}`,
  ], { cwd: repo, encoding: "utf8", env: { ...process.env } })
  if (!existsSync(output)) throw new Error(`fixture run produced no report: ${run.stderr}\n${run.stdout}`)
  const report = JSON.parse(readFileSync(output, "utf8")) as FixtureReport
  fixtureReports.set(cacheKey, report)
  return structuredClone(report)
}

function fixtureInventory(repo: string, ref: string): TestInventory {
  const key = `${repo}:${ref}`
  const cached = fixtureInventories.get(key)
  if (cached) return cached
  const inventory = collectBaseInventory(ref, { root: repo, nodeModules })
  fixtureInventories.set(key, inventory)
  return inventory
}

function fixtureExpected(): ExpectedResult[] {
  const shard = shards.postgres.findIndex(list => list.includes(FIXTURE_FILE)) + 1
  if (shard <= 0) throw new Error("fixture file is not mapped")
  return [...postgresVersions].map(postgres => ({
    project: "postgres" as ProjectName,
    shard,
    postgres,
    filename: `fixture-pg${postgres}.json`,
    files: [FIXTURE_FILE],
  }))
}

function expectedEntriesFor(file: string, project: ProjectName, shard: number): ExpectedResult[] {
  if (!databaseEnabled(project)) {
    return [{ project, shard, filename: `fixture-${project}-${shard}.json`, files: [file] }]
  }
  return [...postgresVersions].map(postgres => ({
    project,
    shard,
    postgres,
    filename: `fixture-${project}-${shard}-pg${postgres}.json`,
    files: [file],
  }))
}

function evaluateRealFixture(
  repo: string,
  baseRef: string,
  candidateRef: string,
  options: {
    skips?: readonly ExpectedTestException[]
    removals?: readonly ExpectedTestException[]
    entries?: ExpectedResult[]
    includeCandidate?: boolean
    omitResults?: boolean
    mutate?: (postgres: string | undefined, report: FixtureReport) => void
  } = {},
) {
  const directory = tempDir()
  const raw = join(directory, "raw.json")
  const baseReport = fixtureResult(repo, raw)
  const entries = options.entries ?? fixtureExpected()
  for (const entry of entries) {
    if (options.omitResults) continue
    const report = structuredClone(baseReport)
    options.mutate?.(entry.postgres, report)
    writeFileSync(join(directory, entry.filename), JSON.stringify(report))
  }
  const skips = options.skips ?? []
  const removals = options.removals ?? []
  const rows = entries.map(entry => summarizeResult(entry, directory, repo, skips))
  const baseInventory = fixtureInventory(repo, baseRef)
  const candidateInventory = fixtureInventory(repo, candidateRef)
  const compared = compareWithBase(rows, baseInventory, removals, candidateInventory)
  const candidate = options.includeCandidate === false
    ? { errors: [], lines: [] }
    : compareCandidateInventory(rows, candidateInventory)
  return {
    rows, baseInventory, candidateInventory,
    errors: [...rows.flatMap(row => row.errors), ...compared.errors, ...candidate.errors],
    lines: [...compared.lines, ...candidate.lines],
  }
}

interface FixtureAssertion { fullName?: string; ancestorTitles?: string[]; title: string; status: string; duration: number }
interface FixtureFile { name: string; status: string; startTime: number; endTime: number; message: string; assertionResults: FixtureAssertion[] }
interface FixtureReport {
  numTotalTests: number; numPassedTests: number; numFailedTests: number; numPendingTests: number; numTodoTests: number
  success: boolean; startTime: number; testResults: FixtureFile[]
}

const P18 = "P18: idle and duplicate removals cannot stand in for another connected client"
const P19 = "P19: failed connections need no remove; a missing disconnect has its own deadline"
const A03_FIRST = "A03: operation identity is scoped and idempotent"
const A03_SECOND = "A03: operation identity keeps the original outcome"
const P01_REPEATED = "P01: repeated case"

function fixtureNames(): Record<string, string[]> {
  const names: Record<string, string[]> = {}
  for (const project of projectNames) for (const file of projects[project]) names[file] = [`case:${file}`]
  names["test/p18-teardown.test.ts"] = [P18, P19]
  names["test/a03-operation-identity.test.ts"] = [A03_FIRST, A03_SECOND]
  names["test/p01-error-order.test.ts"] = ["P01: first", P01_REPEATED, P01_REPEATED]
  return names
}

function writeReport(directory: string, entry: ExpectedResult, names: Record<string, string[]>) {
  let total = 0
  const testResults: FixtureFile[] = entry.files.map(file => {
    const assertions = (names[file] ?? [`case:${file}`]).map(name => ({ ancestorTitles: [], title: name, status: "passed", duration: 1 }))
    total += assertions.length
    return { name: join(root, file), status: "passed", startTime: 1, endTime: 2, message: "", assertionResults: assertions }
  })
  const report: FixtureReport = {
    ...{ numTotalTests: total, numPassedTests: total, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, success: true, startTime: 1 },
    testResults,
  }
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, entry.filename), JSON.stringify(report))
}

function writeFixture(directory: string, names = fixtureNames()) {
  for (const entry of expectedResults()) writeReport(directory, entry, names)
  return names
}

function inventoryFrom(names: Record<string, string[]>): TestInventory {
  const tests = Object.entries(names).flatMap(([file, list]) => {
    const project = projectNames.find(name => projects[name].includes(file))
    if (!project) throw new Error(`fixture file is not mapped: ${file}`)
    return list.map(name => ({ file, groups: [], title: name, runtime: environmentOf[project] }))
  })
  return { ref: "fixturebase000000", tests }
}

function readFixture(directory: string, entry: ExpectedResult): FixtureReport {
  return JSON.parse(readFileSync(join(directory, entry.filename), "utf8")) as FixtureReport
}
const localName = (path: string) => normalizeResultPath(path, root)
function writeFixtureReport(directory: string, entry: ExpectedResult, report: FixtureReport) {
  const assertions = report.testResults.flatMap(item => item.assertionResults)
  report.numTotalTests = assertions.length
  report.numPassedTests = assertions.filter(assertion => assertion.status === "passed").length
  report.numFailedTests = assertions.filter(assertion => assertion.status === "failed").length
  report.numPendingTests = assertions.length - report.numPassedTests - report.numFailedTests
  report.success = report.numFailedTests === 0
  writeFileSync(join(directory, entry.filename), JSON.stringify(report))
}
function expectedEntry(file: string, postgres?: string): ExpectedResult {
  const entry = expectedResults().find(item => item.files.includes(file) && item.postgres === postgres)
  if (!entry) throw new Error(`no expected result for ${file} ${postgres ?? "single"}`)
  return entry
}
function mutateFile(directory: string, entry: ExpectedResult, file: string, change: (assertions: FixtureAssertion[]) => FixtureAssertion[]) {
  const report = readFixture(directory, entry)
  const result = report.testResults.find(item => localName(item.name) === file)
  if (!result) throw new Error(`file absent in fixture: ${file}`)
  result.assertionResults = change(result.assertionResults)
  writeFixtureReport(directory, entry, report)
}
function evaluate(directory: string, inventory: TestInventory, removals?: typeof import("../test/projects.ts").expectedRemovals) {
  const rows = expectedResults().map(entry => summarizeResult(entry, directory))
  const compared = compareWithBase(rows, inventory, removals, inventory)
  return { rows, errors: [...rows.flatMap(row => row.errors), ...compared.errors], lines: compared.lines }
}

it("a clean fixture passes and never requires PostgreSQL rows for node or docs", () => {
  const directory = tempDir()
  const names = writeFixture(directory)
  const { rows, errors } = evaluate(directory, inventoryFrom(names))
  expect(errors).toEqual([])
  for (const entry of expectedResults()) {
    if (entry.project === "node" || entry.project === "docs") expect(entry.postgres).toBeUndefined()
  }
})

it("rejects P19 removed only from PostgreSQL 18 in real JSON", () => {
  const directory = tempDir()
  const names = writeFixture(directory)
  const entry = expectedEntry("test/p18-teardown.test.ts", "18")
  mutateFile(directory, entry, "test/p18-teardown.test.ts", assertions => assertions.filter(item => item.title !== P19))
  const { errors } = evaluate(directory, inventoryFrom(names))
  expect(errors.some(error => error.includes(P19) && error.includes(`PostgreSQL 18`) && error.includes(`shard ${entry.shard}`))).toBe(true)
})

it("rejects A03 removed only from PostgreSQL 16 in real JSON", () => {
  const directory = tempDir()
  const names = writeFixture(directory)
  const entry = expectedEntry("test/a03-operation-identity.test.ts", "16")
  mutateFile(directory, entry, "test/a03-operation-identity.test.ts", assertions => assertions.filter(item => item.title !== A03_FIRST))
  const { errors } = evaluate(directory, inventoryFrom(names))
  expect(errors.some(error => error.includes(A03_FIRST) && error.includes(`PostgreSQL 16`) && error.includes(`shard ${entry.shard}`))).toBe(true)
})

it("requires new cases and multiplicity to match in every environment and every shard", () => {
  const directory = tempDir()
  const names = writeFixture(directory)
  const pg16 = expectedEntry("test/p18-teardown.test.ts", "16")
  const pg18 = expectedEntry("test/p18-teardown.test.ts", "18")
  const added = { ancestorTitles: [], title: "new case added to both environments", status: "passed", duration: 1 }
  mutateFile(directory, pg16, "test/p18-teardown.test.ts", assertions => [...assertions, added])
  let evaluated = evaluate(directory, inventoryFrom(names))
  expect(evaluated.errors.some(error => error.includes("new case added to both environments") && error.includes("PostgreSQL 16") && error.includes("PostgreSQL 18"))).toBe(true)
  mutateFile(directory, pg18, "test/p18-teardown.test.ts", assertions => [...assertions, { ...added }])
  evaluated = evaluate(directory, inventoryFrom(names))
  expect(evaluated.errors).toEqual([])
  expect(evaluated.lines.some(line => line.includes("Added versus base") && line.includes("new case added to both environments"))).toBe(true)

  const other = tempDir()
  writeFixture(other)
  const p01_16 = expectedEntry("test/p01-error-order.test.ts", "16")
  const p01_18 = expectedEntry("test/p01-error-order.test.ts", "18")
  mutateFile(other, p01_16, "test/p01-error-order.test.ts", assertions => {
    const index = assertions.findIndex(item => item.title === P01_REPEATED)
    return assertions.filter((_, position) => position !== index)
  })
  mutateFile(other, p01_18, "test/p01-error-order.test.ts", assertions => {
    const index = assertions.findIndex(item => item.title === P01_REPEATED)
    return assertions.filter((_, position) => position !== index)
  })
  const multiplicity = evaluate(other, inventoryFrom(names))
  expect(multiplicity.errors.some(error => error.includes(P01_REPEATED) && error.includes("expected 2, found 1"))).toBe(true)
})

it("rejects whole files missing or duplicated and missing result artifacts", () => {
  const directory = tempDir()
  const names = writeFixture(directory)
  const entry = expectedEntry("test/c01-public-content.test.ts", "18")
  const report = readFixture(directory, entry)
  report.testResults = report.testResults.filter(item => localName(item.name) !== "test/c01-public-content.test.ts")
  writeFixtureReport(directory, entry, report)
  let evaluated = evaluate(directory, inventoryFrom(names))
  expect(evaluated.errors.some(error => error.includes("missing file") && error.includes("test/c01-public-content.test.ts"))).toBe(true)

  const duplicateDir = tempDir()
  writeFixture(duplicateDir)
  const dupEntry = expectedEntry("test/c01-public-content.test.ts", "16")
  const dupReport = readFixture(duplicateDir, dupEntry)
  const duplicate = dupReport.testResults.find(item => localName(item.name) === "test/c01-public-content.test.ts")!
  dupReport.testResults.push({ ...duplicate, assertionResults: duplicate.assertionResults.map(item => ({ ...item })) })
  writeFixtureReport(duplicateDir, dupEntry, dupReport)
  evaluated = evaluate(duplicateDir, inventoryFrom(names))
  expect(evaluated.errors.some(error => error.includes("duplicate file") && error.includes("test/c01-public-content.test.ts"))).toBe(true)

  const missingDir = tempDir()
  writeFixture(missingDir)
  const missingEntry = expectedEntry("test/c05-event-cursor.test.ts", "18")
  rmSync(join(missingDir, missingEntry.filename))
  evaluated = evaluate(missingDir, inventoryFrom(names))
  expect(evaluated.errors.some(error => error.includes(`missing result: ${missingEntry.filename}`))).toBe(true)
})

it("declared removals do not hide partial loss and multiplicity changes fail", () => {
  const names = fixtureNames()
  const removal = {
    project: "postgres" as ProjectName,
    file: "test/p18-teardown.test.ts",
    groups: [],
    title: P19,
    reason: "case intentionally retired",
  }
  const partialDir = tempDir()
  writeFixture(partialDir, names)
  const p18 = expectedEntry("test/p18-teardown.test.ts", "18")
  mutateFile(partialDir, p18, "test/p18-teardown.test.ts", assertions => assertions.filter(item => item.title !== P19))
  const partial = evaluate(partialDir, inventoryFrom(names), [removal])
  expect(partial.errors.some(error => error.includes("declared removal hides partial presence") && error.includes(P19))).toBe(true)

  const fullDir = tempDir()
  writeFixture(fullDir, names)
  mutateFile(fullDir, expectedEntry("test/p18-teardown.test.ts", "16"), "test/p18-teardown.test.ts", assertions => assertions.filter(item => item.title !== P19))
  mutateFile(fullDir, p18, "test/p18-teardown.test.ts", assertions => assertions.filter(item => item.title !== P19))
  const full = evaluate(fullDir, inventoryFrom(names), [removal])
  expect(full.errors).toEqual([])
  expect(full.lines.some(line => line.includes("Expected removal declared") && line.includes(P19))).toBe(true)

  const multiplicityDir = tempDir()
  writeFixture(multiplicityDir, names)
  const multiplicityRemoval = {
    project: "postgres" as ProjectName,
    file: "test/p01-error-order.test.ts",
    groups: [],
    title: P01_REPEATED,
    reason: "one duplicate intentionally retired",
  }
  for (const version of postgresVersions) {
    const entry = expectedEntry("test/p01-error-order.test.ts", version)
    mutateFile(multiplicityDir, entry, "test/p01-error-order.test.ts", assertions => {
      const index = assertions.findIndex(item => item.title === P01_REPEATED)
      return assertions.filter((_, position) => position !== index)
    })
  }
  const multiplicity = evaluate(multiplicityDir, inventoryFrom(names), [multiplicityRemoval])
  expect(multiplicity.errors.some(error => error.includes("declared removal hides partial presence") && error.includes("1 of 2"))).toBe(true)
})

it("base inventory discovers fixtures outside test/ and alternative extensions and gate catches removal from map/disk", () => {
  const repo = tempDir("scriptum-base-fixture-")
  const git = (args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
  git(["init", "--quiet"])
  writeFileSync(join(repo, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(join(repo, "vitest.config.ts"), `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { include: ["test/**/*.test.ts", "scripts/**/*.spec.ts"], exclude: ["test/docs/**"] } })
`)
  writeFileSync(join(repo, "vitest.docs.config.ts"), `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { include: ["test/docs/**/*.spec.ts"] } })
`)
  mkdirSync(join(repo, "scripts"), { recursive: true })
  mkdirSync(join(repo, "test", "docs"), { recursive: true })
  writeFileSync(join(repo, "scripts", "probe.spec.ts"), `import { expect, it } from "vitest"\nit("fixture outside test one", () => { expect(1).toBe(1) })\nit("fixture outside test two", () => { expect(2).toBe(2) })\n`)
  writeFileSync(join(repo, "test", "docs", "docs-probe.spec.ts"), `import { expect, it } from "vitest"\nit("docs fixture alternative extension", () => { expect(true).toBe(true) })\n`)
  git(["add", "-A"])
  git(["-c", "user.name=Proof", "-c", "user.email=proof@local", "commit", "--quiet", "-m", "base fixture"])
  const baseCommit = git(["rev-parse", "HEAD"])
  rmSync(join(repo, "scripts", "probe.spec.ts"))
  rmSync(join(repo, "test", "docs", "docs-probe.spec.ts"))
  git(["add", "-A"])
  git(["-c", "user.name=Proof", "-c", "user.email=proof@local", "commit", "--quiet", "-m", "remove fixtures"])
  const headCommit = git(["rev-parse", "HEAD"])
  expect(headCommit).not.toBe(baseCommit)
  expect(discoverTestFiles(repo).some(file => file.startsWith("scripts/"))).toBe(false)
  const inventory = collectBaseInventory(baseCommit, { root: repo, nodeModules: join(root, "node_modules") })
  expect(inventory.tests).toEqual(expect.arrayContaining([
    { file: "scripts/probe.spec.ts", groups: [], title: "fixture outside test one", runtime: "node" },
    { file: "scripts/probe.spec.ts", groups: [], title: "fixture outside test two", runtime: "node" },
    { file: "test/docs/docs-probe.spec.ts", groups: [], title: "docs fixture alternative extension", project: "docs", runtime: "node" },
  ]))
  expect(collectBaseInventory(headCommit, { root: repo, nodeModules: join(root, "node_modules") }).tests).toEqual([])

  const directory = tempDir()
  const names = writeFixture(directory)
  const current = inventoryFrom(names)
  const withRemovedFixture: TestInventory = {
    ref: baseCommit,
    tests: [...current.tests, ...inventory.tests.filter(test => test.file === "scripts/probe.spec.ts" || test.file === "test/docs/docs-probe.spec.ts")],
  }
  const { errors } = evaluate(directory, withRemovedFixture)
  expect(errors.some(error => error.includes("scripts/probe.spec.ts") && error.includes("fixture outside test one"))).toBe(true)
  expect(errors.some(error => error.includes("scripts/probe.spec.ts") && error.includes("fixture outside test two"))).toBe(true)
  expect(errors.some(error => error.includes("test/docs/docs-probe.spec.ts"))).toBe(true)
})

it("test:changed refuses manifest, lock, config and broad changes and combinations instead of running everything", () => {
  const total = [...projects.node, ...projects.dom, ...projects.postgres, ...projects.executor, ...projects.docs].length
  for (const file of ["package.json", "pnpm-lock.yaml", "tsconfig.json", "tsconfig.build.json", "vitest.config.ts", "test/projects.ts"]) {
    const plan = planChanged([file], root)
    expect(plan.needsDirected, file).toBe(true)
    expect(planFileCount(plan), file).toBe(0)
    expect(planFileCount(plan), file).toBeLessThan(total)
  }
  const combo = planChanged(["package.json", "test/s3b-exports.test.ts"], root)
  expect(combo.needsDirected).toBe(true)
  expect(combo.selections).toEqual([{ project: "node", files: ["test/s3b-exports.test.ts"] }])
  const broad = planChanged(["test/support/world.ts"], root)
  expect(broad.needsDirected).toBe(true)
  expect(planFileCount(broad)).toBe(0)
  const allFiles = projectNames.flatMap(project => projects[project])
  const every = planChanged(allFiles, root)
  expect(every.needsDirected).toBe(true)
  expect(planFileCount(every)).toBe(0)
})

it("test:changed selects migration-focused cases for an isolated SQL migration change", () => {
  const plan = planChanged(["migrations/0001_editorial_core.sql"], root)
  expect(plan.needsDirected).toBe(false)
  expect(plan.docs).toBe(false)
  expect(plan.selections.map(selection => selection.project)).toEqual(["postgres"])
  const files = plan.selections[0]!.files
  expect(files.length).toBeGreaterThan(0)
  expect(files.length).toBeLessThan(projects.postgres.length)
  expect(files).toContain("test/a08-migration.test.ts")
  expect(files).toContain("test/h08-schema-parity.test.ts")
  for (const file of files) expect(file).toMatch(/(?:migration|schema-parity|upgrade-data)/)
  const cli = spawnSync(process.execPath, ["scripts/test-changed.ts", "--plan", "--files", "migrations/0001_editorial_core.sql"], {
    cwd: root, encoding: "utf8",
  })
  expect(cli.status).toBe(0)
  const printed = JSON.parse(cli.stdout) as { selections: Array<{ project: string; files: string[] }> }
  expect(printed.selections).toEqual(plan.selections)
  expect(cli.stdout).not.toContain("RUN  v")
})

it("test:changed preserves docs and normal test selections and prints the plan without running the suite", () => {
  const docs = planChanged(["README.md"], root)
  expect(docs.needsDirected).toBe(false)
  expect(docs.docs).toBe(true)
  expect(docs.selections).toEqual([{ project: "docs", files: [...projects.docs].sort() }])
  const spec = planChanged(["specs/002-editorial-core.md"], root)
  expect(spec.docs).toBe(true)
  const normal = planChanged(["test/s3b-exports.test.ts"], root)
  expect(normal.needsDirected).toBe(false)
  expect(normal.docs).toBe(false)
  expect(normal.selections).toEqual([{ project: "node", files: ["test/s3b-exports.test.ts"] }])
  const source = planChanged(["test/support/schema-diff.ts"], root)
  expect(source.needsDirected).toBe(false)
  expect(source.selections.some(selection => selection.files.includes("test/h08-schema-parity.test.ts"))).toBe(true)

  const cli = spawnSync(process.execPath, ["scripts/test-changed.ts", "--plan", "--files", "package.json,README.md"], {
    cwd: root, encoding: "utf8",
  })
  expect(cli.status).toBe(0)
  const printed = JSON.parse(cli.stdout) as { needsDirected: boolean; selections: Array<{ project: string; files: string[] }> }
  expect(printed.needsDirected).toBe(true)
  expect(printed.selections).toEqual([{ project: "docs", files: [...projects.docs].sort() }])
  expect(cli.stdout).not.toContain("RUN  v")
})

it("normalizes report paths against the effective checkout root without collapsing same-suffix paths", () => {
  const directory = tempDir()
  const checkoutRoot = join(tempDir("checkout-"), "scriptum")
  const files = [
    "src/test/probe.spec.mts",
    "scripts/test/probe.spec.ts",
    "src/test/shared.test.ts",
    "scripts/test/shared.test.ts",
    "test/integration/deep/nested.test.ts",
    "test/docs/naming.test.ts",
  ]
  const expected: ExpectedResult = { project: "node", shard: 1, filename: "normalize.json", files }
  const writeProbe = (entries: Array<[string, string]>) => {
    const testResults: FixtureFile[] = entries.map(([name, file]) => ({
      name,
      status: "passed",
      startTime: 1,
      endTime: 2,
      message: "",
      assertionResults: [{ ancestorTitles: [], title: `case ${file}`, status: "passed", duration: 1 }],
    }))
    const report: FixtureReport = {
      numTotalTests: entries.length, numPassedTests: entries.length, numFailedTests: 0, numPendingTests: 0,
      numTodoTests: 0, success: true, startTime: 1, testResults,
    }
    writeFileSync(join(directory, expected.filename), JSON.stringify(report))
  }
  writeProbe([
    [join(checkoutRoot, "src/test/probe.spec.mts"), "src/test/probe.spec.mts"],
    ["scripts/test/probe.spec.ts", "scripts/test/probe.spec.ts"],
    ["src/test/shared.test.ts", "src/test/shared.test.ts"],
    [join(checkoutRoot, "scripts/test/shared.test.ts"), "scripts/test/shared.test.ts"],
    [join(checkoutRoot, "test/integration/deep/nested.test.ts"), "test/integration/deep/nested.test.ts"],
    ["test/docs/naming.test.ts", "test/docs/naming.test.ts"],
  ])
  const clean = summarizeResult(expected, directory, checkoutRoot)
  expect(clean.errors).toEqual([])
  expect(clean.reportedFiles).toEqual([...files].sort())
  expect(clean.discovered.map(item => item.file).sort()).toEqual([...files].sort())
  expect(normalizeResultPath("/other/checkout/src/test/probe.spec.mts", checkoutRoot)).toBe("/other/checkout/src/test/probe.spec.mts")

  writeProbe([
    [join(checkoutRoot, "src/test/probe.spec.mts"), "src/test/probe.spec.mts"],
    ["src/test/shared.test.ts", "src/test/shared.test.ts"],
    [join(checkoutRoot, "scripts/test/shared.test.ts"), "scripts/test/shared.test.ts"],
    [join(checkoutRoot, "test/integration/deep/nested.test.ts"), "test/integration/deep/nested.test.ts"],
    ["test/docs/naming.test.ts", "test/docs/naming.test.ts"],
  ])
  const missing = summarizeResult(expected, directory, checkoutRoot)
  expect(missing.errors.some(error => error.includes("missing file in node shard 1: scripts/test/probe.spec.ts"))).toBe(true)

  writeProbe([
    [join(checkoutRoot, "src/test/probe.spec.mts"), "src/test/probe.spec.mts"],
    ["scripts/test/probe.spec.ts", "scripts/test/probe.spec.ts"],
    [join(checkoutRoot, "scripts/test/probe.spec.ts"), "scripts/test/probe.spec.ts"],
    ["src/test/shared.test.ts", "src/test/shared.test.ts"],
    [join(checkoutRoot, "scripts/test/shared.test.ts"), "scripts/test/shared.test.ts"],
    [join(checkoutRoot, "test/integration/deep/nested.test.ts"), "test/integration/deep/nested.test.ts"],
    ["test/docs/naming.test.ts", "test/docs/naming.test.ts"],
  ])
  const duplicate = summarizeResult(expected, directory, checkoutRoot)
  expect(duplicate.errors.some(error => error.includes("duplicate file in node shard 1: scripts/test/probe.spec.ts (2 results)"))).toBe(true)
})

it("candidate inventory as the next base matches discovered cases without fixed counts and rejects drift", () => {
  const directory = tempDir()
  const names = writeFixture(directory)
  const rows = expectedResults().map(entry => summarizeResult(entry, directory))
  const baseInventory = inventoryFrom(names)
  const inventory: TestInventory = { ref: "candidatefixture000000", tests: baseInventory.tests }
  const clean = compareCandidateInventory(rows, inventory)
  expect(clean.errors).toEqual([])
  expect(clean.lines).toEqual([expect.stringContaining(`${inventory.tests.length} cases in ${new Set(inventory.tests.map(test => test.file)).size} files`)])
  const missing = compareCandidateInventory(rows, {
    ...inventory,
    tests: inventory.tests.filter(test => !(test.file === "test/p18-teardown.test.ts" && test.title === P19)),
  })
  expect(missing.errors.some(error => error.includes(P19) && error.includes("candidate 0, discovered 1"))).toBe(true)
  const extra = compareCandidateInventory(rows, {
    ...inventory,
    tests: [...inventory.tests, { file: "test/p18-teardown.test.ts", groups: [], title: P18 }],
  })
  expect(extra.errors.some(error => error.includes(P18) && error.includes("candidate 2, discovered 1"))).toBe(true)
  const unmapped = compareCandidateInventory(rows, {
    ...inventory,
    tests: [...inventory.tests, { file: "src/test/probe.spec.mts", groups: [], title: "probe" }],
  })
  expect(unmapped.errors.some(error => error.includes("not mapped to a project or shard"))).toBe(true)
  expect(compareCandidateInventory(rows, undefined).errors).toContain("missing candidate test inventory: results-candidate-inventory.json")
})

it("executor command and CI follow the project map without duplicating file lists", () => {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> }
  expect(manifest.scripts["test:executor"]).toBe("vitest run --project executor")
  expect(projects.executor).toEqual(shards.executor.flat())
  expect(manifest.scripts["test:executor"]).not.toContain("test/")
  const config = readFileSync(join(root, "vitest.config.ts"), "utf8")
  expect(config).toContain("include: [...projects[name]]")
  const listed = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "list", "--filesOnly", "--project", "executor"], {
    cwd: root, encoding: "utf8",
  })
  expect(listed.status).toBe(0)
  const listedFiles = listed.stdout.trim().split("\n").map(line => line.replace(/^\[[^\]]+\]\s+/, "")).sort()
  expect(listedFiles).toEqual([...projects.executor].sort())
  const ci = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8")
  const latest = readFileSync(join(root, ".github", "workflows", "ai-latest.yml"), "utf8")
  expect(ci).toContain("pnpm test:executor")
  expect(latest).toContain("pnpm test:executor")
})

it("inventory uses Vitest Node API and keeps static skip, todo and describe.skip children without running tests", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-inventory-")
  write(FIXTURE_FILE, `import { writeFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
it("active case", () => { writeFileSync("executed-marker.txt", "ran"); expect(1).toBe(1) })
it.skip("static skip case", () => { expect(1).toBe(1) })
it.todo("static todo case")
describe.skip("skipped suite", () => {
  it("nested child one", () => { expect(1).toBe(1) })
  it("nested child two", () => { expect(1).toBe(1) })
})
`)
  const sha = commit("inventory fixture")
  const inventory = collectBaseInventory(sha, { root: repo, nodeModules })
  expect(inventory.tests).toHaveLength(5)
  expect(inventory.tests.map(test => ({ groups: test.groups, title: test.title }))).toEqual(expect.arrayContaining([
    { groups: [], title: "active case" },
    { groups: [], title: "static skip case" },
    { groups: [], title: "static todo case" },
    { groups: ["skipped suite"], title: "nested child one" },
    { groups: ["skipped suite"], title: "nested child two" },
  ]))
  expect(inventory.tests.every(test => test.project === "postgres")).toBe(true)
  expect(existsSync(join(repo, "executed-marker.txt"))).toBe(false)

  const directory = tempDir()
  const raw = join(directory, "raw.json")
  const report = fixtureResult(repo, raw)
  const entries = fixtureExpected()
  for (const entry of entries) copyFileSync(raw, join(directory, entry.filename))
  const declarations: ExpectedTestException[] = [
    { project: "postgres", file: FIXTURE_FILE, groups: [], title: "static skip case", reason: "static skip" },
    { project: "postgres", file: FIXTURE_FILE, groups: [], title: "static todo case", reason: "open todo" },
    { project: "postgres", file: FIXTURE_FILE, groups: ["skipped suite"], title: "nested child one", reason: "suite temporarily skipped" },
    { project: "postgres", file: FIXTURE_FILE, groups: ["skipped suite"], title: "nested child two", reason: "suite temporarily skipped" },
  ]
  const declaredRows = entries.map(entry => summarizeResult(entry, directory, repo, declarations))
  expect(declaredRows.every(row => row.tests === 1 && row.skipped === 4 && row.declaredSkips.length === 4)).toBe(true)
  expect(compareWithBase(declaredRows, inventory).errors).toEqual([])
  expect(compareCandidateInventory(declaredRows, inventory).errors).toEqual([])
  const undeclaredRows = entries.map(entry => summarizeResult(entry, directory, repo, []))
  const undeclaredErrors = undeclaredRows.flatMap(row => row.errors)
  for (const name of ["static skip case", "static todo case", "[skipped suite] > nested child one", "[skipped suite] > nested child two"]) {
    expect(undeclaredErrors.some(error => error.includes(name))).toBe(true)
  }
  expect(report.numTotalTests).toBe(5)
})

it("accepts declared ctx.skip without counting it as success and rejects undeclared, empty reason, failed and illegitimate statuses", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-ctxskip-")
  write(FIXTURE_FILE, `import { expect, it } from "vitest"
it("active case", () => { expect(1).toBe(1) })
it("dynamic skip case", ctx => { ctx.skip() })
`)
  const sha = commit("ctx skip fixture")
  const declaration: ExpectedTestException[] = [{
    project: "postgres", file: FIXTURE_FILE, groups: [], title: "dynamic skip case", reason: "temporarily suspended",
  }]
  const clean = evaluateRealFixture(repo, sha, sha, { skips: declaration })
  expect(clean.errors).toEqual([])
  expect(clean.rows.every(row => row.tests === 1 && row.skipped === 1)).toBe(true)
  expect(clean.rows[0]!.declaredSkips.map(item => item.test)).toContain("dynamic skip case")

  const undeclared = evaluateRealFixture(repo, sha, sha)
  expect(undeclared.errors.some(error => error.includes("dynamic skip case"))).toBe(true)
  const noReason = evaluateRealFixture(repo, sha, sha, { skips: [{ ...declaration[0]!, reason: "   " }] })
  expect(noReason.errors.some(error => error.includes("dynamic skip case"))).toBe(true)

  const mutateStatus = (target: string, status: string) => (postgres: string | undefined, report: FixtureReport) => {
    if (postgres !== "16") return
    const assertion = report.testResults[0]!.assertionResults.find(item => item.title === target)!
    assertion.status = status
  }
  const pending = evaluateRealFixture(repo, sha, sha, { skips: declaration, mutate: mutateStatus("dynamic skip case", "pending") })
  expect(pending.errors.some(error => error.includes("pending") && error.includes("dynamic skip case"))).toBe(true)
  const illegitimate = evaluateRealFixture(repo, sha, sha, { skips: declaration, mutate: mutateStatus("active case", "mystery") })
  expect(illegitimate.errors.some(error => error.includes("mystery") && error.includes("active case"))).toBe(true)
  const failed = evaluateRealFixture(repo, sha, sha, { skips: declaration, mutate: mutateStatus("active case", "failed") })
  expect(failed.errors.some(error => error.includes("failed") && error.includes("active case"))).toBe(true)

  const omitted = evaluateRealFixture(repo, sha, sha, {
    skips: declaration,
    mutate: (postgres, report) => {
      if (postgres === "18") report.testResults[0]!.assertionResults = report.testResults[0]!.assertionResults.filter(item => item.title !== "dynamic skip case")
    },
  })
  expect(omitted.errors.some(error => error.includes("dynamic skip case") && error.includes("PostgreSQL"))).toBe(true)
  const duplicate = evaluateRealFixture(repo, sha, sha, {
    skips: declaration,
    mutate: (postgres, report) => {
      if (postgres === "16") {
        const assertions = report.testResults[0]!.assertionResults
        assertions.push({ ...assertions.find(item => item.title === "active case")! })
      }
    },
  })
  expect(duplicate.errors.some(error => error.includes("active case") && error.includes("expected 1, found 2"))).toBe(true)
})

it("keeps authorized static skips in the next base and rejects their silent deletion while allowing declaration and reactivation", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-lifecycle-")
  const testFile = (body: string) => `import { expect, it } from "vitest"\n${body}\n`
  write(FIXTURE_FILE, testFile(`it("lifecycle case", () => { expect(1).toBe(1) })`))
  const active = commit("active lifecycle case")
  write(FIXTURE_FILE, testFile(`it.skip("lifecycle case", () => { expect(1).toBe(1) })`))
  const skipped = commit("declared static skip")
  const skipDeclaration: ExpectedTestException[] = [{
    project: "postgres", file: FIXTURE_FILE, groups: [], title: "lifecycle case", reason: "temporarily skipped",
  }]
  const toSkipDeclared = evaluateRealFixture(repo, active, skipped, { skips: skipDeclaration })
  expect(toSkipDeclared.errors).toEqual([])
  expect(toSkipDeclared.rows.every(row => row.tests === 0 && row.skipped === 1)).toBe(true)
  const toSkipUndeclared = evaluateRealFixture(repo, active, skipped)
  expect(toSkipUndeclared.errors.some(error => error.includes("lifecycle case"))).toBe(true)

  write(FIXTURE_FILE, testFile(`it("other case", () => { expect(1).toBe(1) })`))
  const removed = commit("remove authorized skip")
  const removalDeclaration: ExpectedTestException[] = [{
    project: "postgres", file: FIXTURE_FILE, groups: [], title: "lifecycle case", reason: "intentionally retired",
  }]
  const removalUndeclared = evaluateRealFixture(repo, skipped, removed)
  expect(removalUndeclared.errors.some(error => error.includes("test removed versus base") && error.includes("lifecycle case"))).toBe(true)
  const removalDeclared = evaluateRealFixture(repo, skipped, removed, { removals: removalDeclaration })
  expect(removalDeclared.errors).toEqual([])
  expect(removalDeclared.lines.some(line => line.includes("lifecycle case") && line.includes("intentionally retired"))).toBe(true)

  write(FIXTURE_FILE, testFile(`it("other case", () => { expect(1).toBe(1) })\nit("lifecycle case", () => { expect(1).toBe(1) })`))
  const reactivated = commit("reactivate lifecycle case")
  const fromRemoved = evaluateRealFixture(repo, removed, reactivated)
  expect(fromRemoved.errors).toEqual([])
  expect(fromRemoved.rows.every(row => row.tests === 2 && row.skipped === 0)).toBe(true)
  const fromSkipped = evaluateRealFixture(repo, skipped, reactivated)
  expect(fromSkipped.errors).toEqual([])
})

it("inventory rejects real collection errors, broken imports, missing configured files and missing config", () => {
  const broken = fixtureRepo("scriptum-broken-")
  broken.write(FIXTURE_FILE, `import { it } from "vitest"
import { nope } from "./missing-helper.ts"
it("broken", () => { void nope })
`)
  const brokenSha = broken.commit("broken import")
  expect(() => collectBaseInventory(brokenSha, { root: broken.repo, nodeModules })).toThrow(/missing-helper|collection|Cannot find module/i)

  const missingFile = fixtureRepo("scriptum-missing-file-")
  missingFile.write("vitest.config.ts", `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { include: ["test/present.test.ts", "test/absent.test.ts"] } })
`)
  missingFile.write("test/present.test.ts", `import { expect, it } from "vitest"\nit("present", () => expect(1).toBe(1))\n`)
  const missingSha = missingFile.commit("missing configured file")
  expect(() => collectBaseInventory(missingSha, { root: missingFile.repo, nodeModules })).toThrow(/absent\.test\.ts/i)

  const noConfig = fixtureRepo("scriptum-no-config-")
  noConfig.write(FIXTURE_FILE, `import { expect, it } from "vitest"\nit("present", () => expect(1).toBe(1))\n`)
  rmSync(join(noConfig.repo, "vitest.config.ts"))
  const noConfigSha = noConfig.commit("missing config")
  expect(() => collectBaseInventory(noConfigSha, { root: noConfig.repo, nodeModules })).toThrow(/vitest\.config|config|ENOENT/i)
})

it("identity separates literal separators, grouped names and nested group separators in real Vitest fixtures", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-identity-")
  write(FIXTURE_FILE, `import { describe, expect, it } from "vitest"
it("review > publish", () => { expect(1).toBe(1) })
it("review publish", () => { expect(1).toBe(1) })
describe("review", () => {
  it("publish", () => { expect(1).toBe(1) })
})
describe("outer > inner", () => {
  it("case", () => { expect(1).toBe(1) })
})
describe("outer", () => {
  describe("inner", () => {
    it("case", () => { expect(1).toBe(1) })
  })
})
describe("outer", () => {
  it("inner > case", () => { expect(1).toBe(1) })
})
`)
  const sha = commit("identity fixture")
  const inventory = collectBaseInventory(sha, { root: repo, nodeModules })
  const identities = inventory.tests.map(test => ({ file: test.file, groups: test.groups, title: test.title }))
  expect(identities).toEqual(expect.arrayContaining([
    { file: FIXTURE_FILE, groups: [], title: "review > publish" },
    { file: FIXTURE_FILE, groups: [], title: "review publish" },
    { file: FIXTURE_FILE, groups: ["review"], title: "publish" },
    { file: FIXTURE_FILE, groups: ["outer > inner"], title: "case" },
    { file: FIXTURE_FILE, groups: ["outer", "inner"], title: "case" },
    { file: FIXTURE_FILE, groups: ["outer"], title: "inner > case" },
  ]))
  expect(identities).toHaveLength(6)
  const clean = evaluateRealFixture(repo, sha, sha)
  expect(clean.errors).toEqual([])
  expect(clean.rows.every(row => row.tests === 6 && row.skipped === 0)).toBe(true)
  const discovered = clean.rows[0]!.discovered.map(test => ({ file: test.file, groups: test.groups, title: test.title }))
  expect(discovered).toEqual(expect.arrayContaining(identities))
  expect(discovered).toHaveLength(6)

  const ambiguous = evaluateRealFixture(repo, sha, sha, {
    mutate: (postgres, report) => {
      if (postgres !== "16") return
      const assertion = report.testResults[0]!.assertionResults[0]! as unknown as Record<string, unknown>
      delete assertion.title
      delete assertion.ancestorTitles
      assertion.fullName = "review publish"
    },
  })
  expect(ambiguous.errors.some(error => error.includes("ambiguous") || error.includes("identity"))).toBe(true)
})

it("skip declarations use exact structured identity and one skip does not authorize another case", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-identity-skip-")
  write(FIXTURE_FILE, `import { describe, expect, it } from "vitest"
it.skip("review publish", () => { expect(1).toBe(1) })
describe("review", () => {
  it.skip("publish", () => { expect(1).toBe(1) })
})
`)
  const sha = commit("identity skip fixture")
  const inventory = collectBaseInventory(sha, { root: repo, nodeModules })
  expect(inventory.tests.map(test => ({ groups: test.groups, title: test.title }))).toEqual(expect.arrayContaining([
    { groups: [], title: "review publish" },
    { groups: ["review"], title: "publish" },
  ]))
  const top = { project: "postgres" as ProjectName, file: FIXTURE_FILE, groups: [], title: "review publish", reason: "top level exact" }
  const nested = { project: "postgres" as ProjectName, file: FIXTURE_FILE, groups: ["review"], title: "publish", reason: "nested exact" }
  const onlyTop = evaluateRealFixture(repo, sha, sha, { skips: [top] })
  expect(onlyTop.errors.some(error => error.includes("unexpected skipped test"))).toBe(true)
  expect(onlyTop.rows[0]!.declaredSkips).toHaveLength(1)
  const onlyNested = evaluateRealFixture(repo, sha, sha, { skips: [nested] })
  expect(onlyNested.errors.some(error => error.includes("unexpected skipped test"))).toBe(true)
  expect(onlyNested.rows[0]!.declaredSkips).toHaveLength(1)
  const both = evaluateRealFixture(repo, sha, sha, { skips: [top, nested] })
  expect(both.errors).toEqual([])
  expect(both.rows.every(row => row.skipped === 2 && row.declaredSkips.length === 2 && row.tests === 0)).toBe(true)
})

it("rejects replacing a skipped title across revisions for removal and unauthorized skip while exact declarations, addition, reactivation and maintenance pass", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-identity-revisions-")
  const testFile = (body: string) => `import { expect, it } from "vitest"\n${body}\n`
  const oldSkip = { project: "postgres" as ProjectName, file: FIXTURE_FILE, groups: [], title: "review > publish", reason: "old exact" }
  const newSkip = { project: "postgres" as ProjectName, file: FIXTURE_FILE, groups: [], title: "review publish", reason: "new exact" }
  const oldRemoval = { project: "postgres" as ProjectName, file: FIXTURE_FILE, groups: [], title: "review > publish", reason: "retired old" }

  write(FIXTURE_FILE, testFile(`it.skip("review > publish", () => { expect(1).toBe(1) })`))
  const first = commit("skip old separator title")
  const exact = evaluateRealFixture(repo, first, first, { skips: [oldSkip] })
  expect(exact.errors).toEqual([])
  expect(exact.rows.every(row => row.tests === 0 && row.skipped === 1 && row.declaredSkips.length === 1)).toBe(true)

  write(FIXTURE_FILE, testFile(`it.skip("review publish", () => { expect(1).toBe(1) })`))
  const second = commit("replace skipped title")
  const replaced = evaluateRealFixture(repo, first, second, { skips: [oldSkip] })
  expect(replaced.errors.some(error => error.includes("test removed versus base") && error.includes("review > publish"))).toBe(true)
  expect(replaced.errors.some(error => error.includes("unexpected skipped test") && error.includes("review publish"))).toBe(true)
  const declared = evaluateRealFixture(repo, first, second, { skips: [newSkip], removals: [oldRemoval] })
  expect(declared.errors).toEqual([])
  expect(declared.rows.every(row => row.tests === 0 && row.skipped === 1 && row.declaredSkips.length === 1)).toBe(true)

  write(FIXTURE_FILE, testFile(`it("review publish", () => { expect(1).toBe(1) })`))
  const third = commit("reactivate replacement")
  const reactivated = evaluateRealFixture(repo, second, third)
  expect(reactivated.errors).toEqual([])
  expect(reactivated.rows.every(row => row.tests === 1 && row.skipped === 0)).toBe(true)

  write(FIXTURE_FILE, testFile(`it("review publish", () => { expect(1).toBe(1) })\nit("new legitimate case", () => { expect(1).toBe(1) })`))
  const fourth = commit("legitimate addition")
  const added = evaluateRealFixture(repo, third, fourth)
  expect(added.errors).toEqual([])
  expect(added.rows.every(row => row.tests === 2 && row.skipped === 0)).toBe(true)
  expect(added.lines.some(line => line.includes("Added versus base") && line.includes("new legitimate case"))).toBe(true)
  const maintained = evaluateRealFixture(repo, fourth, fourth)
  expect(maintained.errors).toEqual([])
  expect(maintained.rows.every(row => row.tests === 2 && row.skipped === 0)).toBe(true)
  const duplicate = evaluateRealFixture(repo, fourth, fourth, {
    mutate: (postgres, report) => {
      if (postgres !== "16") return
      const assertions = report.testResults[0]!.assertionResults
      assertions.push({ ...assertions.find(item => item.title === "review publish")! })
    },
  })
  expect(duplicate.errors.some(error => error.includes("review publish") && error.includes("expected 1, found 2"))).toBe(true)
})

it("named base origins survive project moves, require exact origin authorization and keep the destination covered", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-origin-")
  const writeConfig = (name?: string) => write("vitest.config.ts", `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { ${name ? `name: "${name}", ` : ""}include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`)
  writeConfig("postgres")
  write(NODE_FIXTURE_FILE, `import { expect, it } from "vitest"\nit("moved case", () => { expect(1).toBe(1) })\n`)
  const base = commit("named postgres base")
  writeConfig("node")
  write(NODE_FIXTURE_FILE, `import { expect, it } from "vitest"\nit("moved case", () => { expect(1).toBe(1) })\nit("new node case", () => { expect(1).toBe(1) })\n`)
  const candidate = commit("moved to node with addition")
  const shard = shards.node.findIndex(list => list.includes(NODE_FIXTURE_FILE)) + 1
  const entries = expectedEntriesFor(NODE_FIXTURE_FILE, "node", shard)
  const removal = (project: ProjectName, reason: string) => ({
    project, file: NODE_FIXTURE_FILE, groups: [], title: "moved case", reason,
  })

  const undeclared = evaluateRealFixture(repo, base, candidate, { entries })
  expect(undeclared.errors.some(error => error.includes("base project postgres") && error.includes("moved case") && error.includes("moved to node"))).toBe(true)
  const wrong = evaluateRealFixture(repo, base, candidate, { entries, removals: [removal("docs", "wrong origin")] })
  expect(wrong.errors.some(error => error.includes("base project postgres") && error.includes("moved case"))).toBe(true)
  const authorized = evaluateRealFixture(repo, base, candidate, { entries, removals: [removal("postgres", "moved to node")] })
  expect(authorized.errors).toEqual([])
  expect(authorized.lines.some(line => line.includes("Added versus base") && line.includes("new node case"))).toBe(true)
  expect(authorized.lines.some(line => line.includes("Coverage change") && line.includes("postgres[PG16x1, PG18x1]") && line.includes("node[singlex1]") && line.includes("moved to node"))).toBe(true)

  const missingDestination = evaluateRealFixture(repo, base, candidate, {
    entries,
    removals: [removal("postgres", "moved to node")],
    mutate: (_postgres, report) => {
      report.testResults[0]!.assertionResults = report.testResults[0]!.assertionResults.filter(item => item.title !== "moved case")
    },
  })
  expect(missingDestination.errors.some(error => error.includes("moved case"))).toBe(true)
  const missingReport = evaluateRealFixture(repo, base, candidate, {
    entries,
    removals: [removal("postgres", "moved to node")],
    omitResults: true,
  })
  expect(missingReport.errors.some(error => error.includes("missing result") || error.includes("cannot be authorized while report coverage is unavailable"))).toBe(true)

  const historical = evaluateRealFixture(repo, candidate, candidate, { entries, removals: [removal("postgres", "historical")] })
  expect(historical.errors).toEqual([])
  expect(historical.lines.some(line => line.includes("Coverage change") || line.includes("Expected removal declared"))).toBe(false)
  const nextBaseInventory = historical.candidateInventory
  const historicalDelete = compareWithBase([], nextBaseInventory, [removal("postgres", "historical")])
  expect(historicalDelete.errors.some(error => error.includes("base project node") && error.includes("moved case"))).toBe(true)
  const newCaseRemoval = { project: "node" as ProjectName, file: NODE_FIXTURE_FILE, groups: [], title: "new node case", reason: "retired new case" }
  const nodeDelete = compareWithBase([], nextBaseInventory, [removal("node", "retired in node"), newCaseRemoval])
  expect(nodeDelete.errors).toEqual([])
  expect(nodeDelete.lines.some(line => line.includes("Expected removal declared") && line.includes("moved case") && line.includes("retired in node"))).toBe(true)
})

it("partial PG16/18 loss is not hidden by an origin authorization", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-partial-origin-")
  write(FIXTURE_FILE, `import { expect, it } from "vitest"\nit("partial case", () => { expect(1).toBe(1) })\n`)
  const sha = commit("partial fixture")
  const declaration = { project: "postgres" as ProjectName, file: FIXTURE_FILE, groups: [], title: "partial case", reason: "drop environment" }
  const partial = evaluateRealFixture(repo, sha, sha, {
    removals: [declaration],
    mutate: (postgres, report) => {
      if (postgres !== "18") return
      report.testResults[0]!.assertionResults = report.testResults[0]!.assertionResults.filter(item => item.title !== "partial case")
    },
  })
  expect(partial.errors.some(error => error.includes("declared removal hides partial presence") && error.includes("partial case"))).toBe(true)
})

it("whole file removal requires the exact origin project even without a new map entry", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-file-removal-")
  write("vitest.config.ts", `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "node", include: ["scripts/**/*.test.ts"] } })
`)
  write("scripts/removed.test.ts", `import { expect, it } from "vitest"\nit("removed case", () => { expect(1).toBe(1) })\n`)
  const sha = commit("removed file fixture")
  const inventory = collectBaseInventory(sha, { root: repo, nodeModules })
  const declaration = (project: ProjectName, reason: string) => ({
    project, file: "scripts/removed.test.ts", groups: [], title: "removed case", reason,
  })
  const wrong = compareWithBase([], inventory, [declaration("docs", "wrong origin")])
  expect(wrong.errors.some(error => error.includes("base project node") && error.includes("removed case") && error.includes("removed.test.ts"))).toBe(true)
  const exact = compareWithBase([], inventory, [declaration("node", "retired in node")])
  expect(exact.errors).toEqual([])
  expect(exact.lines.some(line => line.includes("Expected removal declared") && line.includes("removed case") && line.includes("retired in node"))).toBe(true)
})

it("legacy unnamed base falls back only on real absence and shard redistribution is not a removal", () => {
  const legacy = fixtureRepo("scriptum-legacy-")
  legacy.write("vitest.config.ts", `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`)
  legacy.write(NODE_FIXTURE_FILE, `import { expect, it } from "vitest"\nit("legacy case", () => { expect(1).toBe(1) })\n`)
  const legacyBase = legacy.commit("legacy unnamed base")
  legacy.write("vitest.config.ts", `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "node", include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`)
  const namedCandidate = legacy.commit("named candidate")
  const nodeShard = shards.node.findIndex(list => list.includes(NODE_FIXTURE_FILE)) + 1
  const legacyResult = evaluateRealFixture(legacy.repo, legacyBase, namedCandidate, { entries: expectedEntriesFor(NODE_FIXTURE_FILE, "node", nodeShard) })
  expect(legacyResult.errors).toEqual([])
  expect(legacyResult.lines.some(line => line.includes("0 added, 0 removed"))).toBe(true)

  const balanced = fixtureRepo("scriptum-rebalance-")
  balanced.write(FIXTURE_FILE, `import { expect, it } from "vitest"\nit("balanced case", () => { expect(1).toBe(1) })\n`)
  const sha = balanced.commit("rebalance fixture")
  const actualShard = shards.postgres.findIndex(list => list.includes(FIXTURE_FILE)) + 1
  const otherShard = actualShard === 1 ? 2 : 1
  const entries: ExpectedResult[] = [...postgresVersions].map(postgres => ({
    project: "postgres" as ProjectName,
    shard: otherShard,
    postgres,
    filename: `fixture-rebalance-pg${postgres}.json`,
    files: [FIXTURE_FILE],
  }))
  const rebalanced = evaluateRealFixture(balanced.repo, sha, sha, { entries, includeCandidate: false })
  expect(rebalanced.errors).toEqual([])
  expect(rebalanced.lines.some(line => line.includes("0 added, 0 removed"))).toBe(true)
  expect(rebalanced.lines.some(line => line.includes("Coverage change"))).toBe(false)
})

it("moving to amplified coverage passes without authorization and exposes the coverage change", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-amplified-")
  write("vitest.config.ts", `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "node", include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`)
  write(FIXTURE_FILE, `import { expect, it } from "vitest"\nit("amplified case", () => { expect(1).toBe(1) })\n`)
  const base = commit("node named base")
  write("vitest.config.ts", `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "postgres", include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`)
  const candidate = commit("postgres amplified destination")
  const result = evaluateRealFixture(repo, base, candidate)
  expect(result.errors).toEqual([])
  expect(result.lines.some(line => line.includes("0 added, 0 removed"))).toBe(true)
  expect(result.lines.some(line => line.includes("Coverage change") && line.includes("node[singlex1]") && line.includes("postgres[PG16x1, PG18x1]") && line.includes("amplified case"))).toBe(true)
})

it("keeps origin authorization from hiding destination multiplicity loss", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-origin-multiplicity-")
  write("vitest.config.ts", `import { defineConfig } from "vitest/config"\nexport default defineConfig({ test: { name: "postgres", include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })\n`)
  write(NODE_FIXTURE_FILE, `import { expect, it } from "vitest"\nit("repeated case", () => { expect(1).toBe(1) })\nit("repeated case", () => { expect(1).toBe(1) })\n`)
  const base = commit("postgres base with duplicate title")
  write("vitest.config.ts", `import { defineConfig } from "vitest/config"\nexport default defineConfig({ test: { name: "node", include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })\n`)
  write(NODE_FIXTURE_FILE, `import { expect, it } from "vitest"\nit("repeated case", () => { expect(1).toBe(1) })\n`)
  const candidate = commit("node destination drops one duplicate")
  const shard = shards.node.findIndex(list => list.includes(NODE_FIXTURE_FILE)) + 1
  const entries = expectedEntriesFor(NODE_FIXTURE_FILE, "node", shard)
  const declaration = { project: "postgres" as ProjectName, file: NODE_FIXTURE_FILE, groups: [], title: "repeated case", reason: "moved with one duplicate" }
  const partial = evaluateRealFixture(repo, base, candidate, { entries, removals: [declaration] })
  expect(partial.errors.some(error => error.includes("repeated case") && error.includes("incomplete destination coverage"))).toBe(true)

  write(NODE_FIXTURE_FILE, `import { expect, it } from "vitest"\nit("repeated case", () => { expect(1).toBe(1) })\nit("repeated case", () => { expect(1).toBe(1) })\n`)
  const complete = commit("node destination preserves both duplicates")
  const undeclared = evaluateRealFixture(repo, base, complete, { entries })
  expect(undeclared.errors.some(error => error.includes("repeated case") && error.includes("moved to node without authorization"))).toBe(true)
  const authorized = evaluateRealFixture(repo, base, complete, { entries, removals: [declaration] })
  expect(authorized.errors).toEqual([])
})

it("rejects unknown base project names and inconsistent or invalid candidate projects", () => {
  const invalidBase = fixtureRepo("scriptum-invalid-base-")
  invalidBase.write("vitest.config.ts", `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "mystery", include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`)
  invalidBase.write(NODE_FIXTURE_FILE, `import { expect, it } from "vitest"\nit("invalid base case", () => { expect(1).toBe(1) })\n`)
  const invalidBaseSha = invalidBase.commit("invalid base project")
  const invalidBaseInventory = collectBaseInventory(invalidBaseSha, { root: invalidBase.repo, nodeModules })
  const invalidBaseResult = compareWithBase([], invalidBaseInventory)
  expect(invalidBaseResult.errors.some(error => error.includes("unknown or invalid project") && error.includes("mystery"))).toBe(true)

  const mismatch = fixtureRepo("scriptum-candidate-mismatch-")
  mismatch.write("vitest.config.ts", `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "node", include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`)
  mismatch.write(FIXTURE_FILE, `import { expect, it } from "vitest"\nit("mismatch case", () => { expect(1).toBe(1) })\n`)
  const mismatchSha = mismatch.commit("candidate project mismatch")
  const mismatchInventory = collectBaseInventory(mismatchSha, { root: mismatch.repo, nodeModules })
  const mismatchResult = compareCandidateInventory([], mismatchInventory)
  expect(mismatchResult.errors.some(error => error.includes("candidate inventory project node disagrees with map project postgres"))).toBe(true)

  mismatch.write("vitest.config.ts", `import { defineConfig } from "vitest/config"
export default defineConfig({ test: { name: "mystery", include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })
`)
  const unknownSha = mismatch.commit("candidate unknown project")
  const unknownInventory = collectBaseInventory(unknownSha, { root: mismatch.repo, nodeModules })
  const unknownResult = compareCandidateInventory([], unknownInventory)
  expect(unknownResult.errors.some(error => error.includes("unknown or invalid project") && error.includes("mystery"))).toBe(true)
})

it("models Vitest runtime separately from PostgreSQL environments across project transitions", () => {
  const scenario = (
    prefix: string, file: string, baseName: string, baseEnv: string | undefined,
    candidateName: ProjectName, candidateEnv: string | undefined,
  ) => {
    const fixture = fixtureRepo(prefix)
    fixture.write("vitest.config.ts", fixtureConfig(baseName, baseEnv))
    fixture.write(file, `import { expect, it } from "vitest"\nit("runtime case", () => { expect(1).toBe(1) })\n`)
    const base = fixture.commit(`${baseName} base`)
    fixture.write("vitest.config.ts", fixtureConfig(candidateName, candidateEnv))
    const candidate = fixture.commit(`${candidateName} candidate`)
    const shard = shards[candidateName].findIndex(list => list.includes(file)) + 1
    if (shard <= 0) throw new Error(`${file} is not mapped to ${candidateName}`)
    return { repo: fixture.repo, base, candidate, entries: expectedEntriesFor(file, candidateName, shard), removal: (project: ProjectName, reason: string) => ({
      project, file, groups: [], title: "runtime case", reason,
    }) }
  }

  const domToPostgres = scenario("scriptum-runtime-dom-pg-", FIXTURE_FILE, "dom", "happy-dom", "postgres", undefined)
  const domPgUndeclared = evaluateRealFixture(domToPostgres.repo, domToPostgres.base, domToPostgres.candidate, { entries: domToPostgres.entries })
  expect(domPgUndeclared.errors.some(error => error.includes("base project dom") && error.includes("runtime case") && error.includes("moved to postgres"))).toBe(true)
  const domPgWrong = evaluateRealFixture(domToPostgres.repo, domToPostgres.base, domToPostgres.candidate, {
    entries: domToPostgres.entries, removals: [domToPostgres.removal("docs", "wrong origin")],
  })
  expect(domPgWrong.errors.some(error => error.includes("base project dom") && error.includes("runtime case"))).toBe(true)
  const domPgAuthorized = evaluateRealFixture(domToPostgres.repo, domToPostgres.base, domToPostgres.candidate, {
    entries: domToPostgres.entries, removals: [domToPostgres.removal("dom", "happy-dom environment replaced")],
  })
  expect(domPgAuthorized.errors).toEqual([])
  expect(domPgAuthorized.lines.some(line => line.includes("Coverage change") && line.includes("dom[PG16x1, PG18x1] (happy-dom)") && line.includes("postgres[PG16x1, PG18x1] (node)") && line.includes("happy-dom environment replaced"))).toBe(true)
  const domPgPartial = evaluateRealFixture(domToPostgres.repo, domToPostgres.base, domToPostgres.candidate, {
    entries: domToPostgres.entries, removals: [domToPostgres.removal("dom", "happy-dom environment replaced")],
    mutate: (postgres, report) => {
      if (postgres !== "18") return
      report.testResults[0]!.assertionResults = report.testResults[0]!.assertionResults.filter(item => item.title !== "runtime case")
    },
  })
  expect(domPgPartial.errors.some(error => error.includes("incomplete destination coverage") && error.includes("runtime case"))).toBe(true)

  const postgresToDom = scenario("scriptum-runtime-pg-dom-", DOM_FIXTURE_FILE, "postgres", undefined, "dom", "happy-dom")
  const pgDomUndeclared = evaluateRealFixture(postgresToDom.repo, postgresToDom.base, postgresToDom.candidate, { entries: postgresToDom.entries })
  expect(pgDomUndeclared.errors.some(error => error.includes("base project postgres") && error.includes("runtime case") && error.includes("moved to dom"))).toBe(true)
  const pgDomWrong = evaluateRealFixture(postgresToDom.repo, postgresToDom.base, postgresToDom.candidate, {
    entries: postgresToDom.entries, removals: [postgresToDom.removal("dom", "wrong candidate origin")],
  })
  expect(pgDomWrong.errors.some(error => error.includes("base project postgres") && error.includes("runtime case"))).toBe(true)
  const pgDomAuthorized = evaluateRealFixture(postgresToDom.repo, postgresToDom.base, postgresToDom.candidate, {
    entries: postgresToDom.entries, removals: [postgresToDom.removal("postgres", "node runtime replaced")],
  })
  expect(pgDomAuthorized.errors).toEqual([])
  expect(pgDomAuthorized.lines.some(line => line.includes("Coverage change") && line.includes("postgres[PG16x1, PG18x1] (node)") && line.includes("dom[PG16x1, PG18x1] (happy-dom)") && line.includes("node runtime replaced"))).toBe(true)

  const nodeToDom = scenario("scriptum-runtime-node-dom-", DOM_FIXTURE_FILE, "node", undefined, "dom", "happy-dom")
  const nodeDomUndeclared = evaluateRealFixture(nodeToDom.repo, nodeToDom.base, nodeToDom.candidate, { entries: nodeToDom.entries })
  expect(nodeDomUndeclared.errors.some(error => error.includes("base project node") && error.includes("runtime case") && error.includes("moved to dom"))).toBe(true)
  const nodeDomAuthorized = evaluateRealFixture(nodeToDom.repo, nodeToDom.base, nodeToDom.candidate, {
    entries: nodeToDom.entries, removals: [nodeToDom.removal("node", "node runtime replaced")],
  })
  expect(nodeDomAuthorized.errors).toEqual([])
  expect(nodeDomAuthorized.lines.some(line => line.includes("Coverage change") && line.includes("node[singlex1] (node)") && line.includes("dom[PG16x1, PG18x1] (happy-dom)"))).toBe(true)

  const domToNode = scenario("scriptum-runtime-dom-node-", NODE_FIXTURE_FILE, "dom", "happy-dom", "node", undefined)
  const domNodeUndeclared = evaluateRealFixture(domToNode.repo, domToNode.base, domToNode.candidate, { entries: domToNode.entries })
  expect(domNodeUndeclared.errors.some(error => error.includes("base project dom") && error.includes("runtime case") && error.includes("moved to node"))).toBe(true)
  const domNodeAuthorized = evaluateRealFixture(domToNode.repo, domToNode.base, domToNode.candidate, {
    entries: domToNode.entries, removals: [domToNode.removal("dom", "happy-dom runtime removed")],
  })
  expect(domNodeAuthorized.errors).toEqual([])
  expect(domNodeAuthorized.lines.some(line => line.includes("Coverage change") && line.includes("dom[PG16x1, PG18x1] (happy-dom)") && line.includes("node[singlex1] (node)"))).toBe(true)

  const postgresToExecutor = scenario("scriptum-runtime-pg-executor-", EXECUTOR_FIXTURE_FILE, "postgres", undefined, "executor", undefined)
  const pgExecutor = evaluateRealFixture(postgresToExecutor.repo, postgresToExecutor.base, postgresToExecutor.candidate, { entries: postgresToExecutor.entries })
  expect(pgExecutor.errors).toEqual([])
  expect(pgExecutor.lines.some(line => line.includes("Coverage change") && line.includes("postgres[PG16x1, PG18x1] (node)") && line.includes("executor[PG16x1, PG18x1] (node)"))).toBe(true)

  const executorToPostgres = scenario("scriptum-runtime-executor-pg-", FIXTURE_FILE, "executor", undefined, "postgres", undefined)
  const executorPg = evaluateRealFixture(executorToPostgres.repo, executorToPostgres.base, executorToPostgres.candidate, { entries: executorToPostgres.entries })
  expect(executorPg.errors).toEqual([])
  expect(executorPg.lines.some(line => line.includes("Coverage change") && line.includes("executor[PG16x1, PG18x1] (node)") && line.includes("postgres[PG16x1, PG18x1] (node)"))).toBe(true)
})

it("rejects stale removal declarations across the full project cycle including skipped and added cases", () => {
  const { repo, write, commit } = fixtureRepo("scriptum-removal-cycle-")
  const nodeShard = shards.node.findIndex(list => list.includes(NODE_FIXTURE_FILE)) + 1
  const postgresShard = shards.postgres.findIndex(list => list.includes(FIXTURE_FILE)) + 1
  const nodeEntries = expectedEntriesFor(NODE_FIXTURE_FILE, "node", nodeShard)
  const postgresEntries: ExpectedResult[] = [...postgresVersions].map(postgres => ({
    project: "postgres" as ProjectName,
    shard: postgresShard,
    postgres,
    filename: `fixture-cycle-pg${postgres}.json`,
    files: [NODE_FIXTURE_FILE],
  }))
  const caseFile = (body: string) => `import { expect, it } from "vitest"\n${body}\n`
  const removal = (project: ProjectName, title: string, reason: string) => ({
    project, file: NODE_FIXTURE_FILE, groups: [], title, reason,
  })
  const skipPostgres = {
    project: "postgres" as ProjectName, file: NODE_FIXTURE_FILE, groups: [], title: "cycle case", reason: "temporarily skipped in postgres",
  }

  write("vitest.config.ts", fixtureConfig("postgres"))
  write(NODE_FIXTURE_FILE, caseFile(`it("cycle case", () => { expect(1).toBe(1) })`))
  const basePostgres = commit("postgres base")

  write("vitest.config.ts", fixtureConfig("node"))
  write(NODE_FIXTURE_FILE, caseFile(`it("cycle case", () => { expect(1).toBe(1) })\nit("added case", () => { expect(1).toBe(1) })`))
  const nodeCandidate = commit("node move with addition")
  const stale = removal("postgres", "cycle case", "postgres environment retired")
  const movedWithout = evaluateRealFixture(repo, basePostgres, nodeCandidate, { entries: nodeEntries })
  expect(movedWithout.errors.some(error => error.includes("base project postgres") && error.includes("cycle case") && error.includes("moved to node"))).toBe(true)
  const movedDeclared = evaluateRealFixture(repo, basePostgres, nodeCandidate, { entries: nodeEntries, removals: [stale] })
  expect(movedDeclared.errors).toEqual([])
  expect(movedDeclared.lines.some(line => line.includes("Coverage change") && line.includes("cycle case") && line.includes("postgres environment retired"))).toBe(true)
  const movedWithAddedDeclared = evaluateRealFixture(repo, basePostgres, nodeCandidate, {
    entries: nodeEntries, removals: [stale, removal("node", "added case", "cannot remove addition")],
  })
  expect(movedWithAddedDeclared.errors.some(error => error.includes("declared removal") && error.includes("added case") && error.includes("node"))).toBe(true)

  write("vitest.config.ts", fixtureConfig("postgres"))
  write(NODE_FIXTURE_FILE, caseFile(`it("cycle case", () => { expect(1).toBe(1) })\nit("added case", () => { expect(1).toBe(1) })`))
  const returnPostgres = commit("clean return to postgres")
  const returnedClean = evaluateRealFixture(repo, nodeCandidate, returnPostgres, { entries: postgresEntries, includeCandidate: false })
  expect(returnedClean.errors).toEqual([])
  expect(returnedClean.lines.some(line => line.includes("Coverage change") && line.includes("node[singlex1]") && line.includes("postgres[PG16x1, PG18x1]"))).toBe(true)
  const returnedStale = evaluateRealFixture(repo, nodeCandidate, returnPostgres, {
    entries: postgresEntries, includeCandidate: false, removals: [stale],
  })
  expect(returnedStale.errors.some(error => error.includes("declared removal") && error.includes("cycle case") && error.includes("postgres"))).toBe(true)

  write(NODE_FIXTURE_FILE, caseFile(`it.skip("cycle case", () => { expect(1).toBe(1) })\nit("added case", () => { expect(1).toBe(1) })`))
  const skippedPostgres = commit("skipped return to postgres")
  const skippedClean = evaluateRealFixture(repo, nodeCandidate, skippedPostgres, {
    entries: postgresEntries, includeCandidate: false, skips: [skipPostgres],
  })
  expect(skippedClean.errors).toEqual([])
  const skippedStale = evaluateRealFixture(repo, nodeCandidate, skippedPostgres, {
    entries: postgresEntries, includeCandidate: false, skips: [skipPostgres], removals: [stale],
  })
  expect(skippedStale.errors.some(error => error.includes("declared removal") && error.includes("cycle case") && error.includes("postgres"))).toBe(true)
  const skippedNoSkipDecl = evaluateRealFixture(repo, nodeCandidate, skippedPostgres, {
    entries: postgresEntries, includeCandidate: false, removals: [stale],
  })
  expect(skippedNoSkipDecl.errors.some(error => error.includes("unexpected skipped test") && error.includes("cycle case"))).toBe(true)

  write(NODE_FIXTURE_FILE, caseFile(`it("added case", () => { expect(1).toBe(1) })`))
  const deletedPostgres = commit("delete cycle case in postgres")
  const deletedUndeclared = evaluateRealFixture(repo, returnPostgres, deletedPostgres, { entries: postgresEntries, includeCandidate: false })
  expect(deletedUndeclared.errors.some(error => error.includes("test removed versus base") && error.includes("base project postgres") && error.includes("cycle case"))).toBe(true)
  const deletedDeclared = evaluateRealFixture(repo, returnPostgres, deletedPostgres, {
    entries: postgresEntries, includeCandidate: false, removals: [removal("postgres", "cycle case", "new explicit retirement")],
  })
  expect(deletedDeclared.errors).toEqual([])
  expect(deletedDeclared.lines.some(line => line.includes("Expected removal declared") && line.includes("cycle case") && line.includes("new explicit retirement"))).toBe(true)
  const deletedWrongOrigin = evaluateRealFixture(repo, returnPostgres, deletedPostgres, {
    entries: postgresEntries, includeCandidate: false, removals: [removal("node", "cycle case", "wrong origin")],
  })
  expect(deletedWrongOrigin.errors.some(error => error.includes("base project postgres") && error.includes("cycle case"))).toBe(true)
})

it("legacy unnamed docs config preserves docs origin while other unnamed legacy tests only fall back by map", () => {
  const docsFixture = fixtureRepo("scriptum-legacy-docs-")
  docsFixture.write("vitest.docs.config.ts", `import { defineConfig } from "vitest/config"\nexport default defineConfig({ test: { include: ["test/docs/**/*.test.ts"] } })\n`)
  docsFixture.write("test/docs/legacy-doc.test.ts", `import { expect, it } from "vitest"\nit("legacy doc case", () => { expect(1).toBe(1) })\n`)
  const docsSha = docsFixture.commit("legacy unnamed docs config")
  const docsInventory = collectBaseInventory(docsSha, { root: docsFixture.repo, nodeModules })
  expect(docsInventory.tests).toHaveLength(1)
  expect(docsInventory.tests[0]!.project).toBe("docs")
  const docsDeclaration = { project: "docs" as ProjectName, file: "test/docs/legacy-doc.test.ts", groups: [], title: "legacy doc case", reason: "retired docs file" }
  const docsDeleted = compareWithBase([], docsInventory, [docsDeclaration])
  expect(docsDeleted.errors).toEqual([])
  expect(docsDeleted.lines.some(line => line.includes("Expected removal declared") && line.includes("legacy doc case") && line.includes("retired docs file"))).toBe(true)
  const wrongDocsOrigin = compareWithBase([], docsInventory, [{ ...docsDeclaration, project: "node" }])
  expect(wrongDocsOrigin.errors.some(error => error.includes("base project docs") && error.includes("legacy-doc.test.ts"))).toBe(true)

  const unnamedFixture = fixtureRepo("scriptum-legacy-unnamed-")
  unnamedFixture.write("vitest.config.ts", `import { defineConfig } from "vitest/config"\nexport default defineConfig({ test: { include: ["scripts/**/*.test.ts"] } })\n`)
  unnamedFixture.write("scripts/unmapped.test.ts", `import { expect, it } from "vitest"\nit("unmapped case", () => { expect(1).toBe(1) })\n`)
  const unnamedSha = unnamedFixture.commit("unnamed unmapped main config")
  const unnamedInventory = collectBaseInventory(unnamedSha, { root: unnamedFixture.repo, nodeModules })
  expect(unnamedInventory.tests[0]!.project).toBeUndefined()
  const unnamedDeclared = compareWithBase([], unnamedInventory, [{
    project: "node", file: "scripts/unmapped.test.ts", groups: [], title: "unmapped case", reason: "cannot infer origin",
  }])
  expect(unnamedDeclared.errors.some(error => error.includes("cannot be mapped") && error.includes("unmapped case"))).toBe(true)
})

interface RuntimeCarrier { runtime?: string }
const entryRuntime = (test: unknown) => (test as RuntimeCarrier).runtime
function withoutRuntime(inventory: TestInventory): TestInventory {
  return {
    ref: inventory.ref,
    tests: inventory.tests.map(test => {
      const copy = { ...test } as Record<string, unknown>
      delete copy.runtime
      return copy as unknown as TestInventory["tests"][number]
    }),
  }
}
function withRuntime(inventory: TestInventory, runtime: string): TestInventory {
  return {
    ref: inventory.ref,
    tests: inventory.tests.map(test => ({ ...test, runtime }) as unknown as TestInventory["tests"][number]),
  }
}

it("inventories effective runtime per checkout and rejects directive or default overrides even on reintroduction", () => {
  const simple = `import { expect, it } from "vitest"\nit("effective case", () => { expect(1).toBe(1) })\n`

  const dom = fixtureRepo("scriptum-effective-dom-")
  dom.write("vitest.config.ts", fixtureConfig("dom", "happy-dom"))
  dom.write(DOM_FIXTURE_FILE, simple)
  const domBase = dom.commit("dom base")
  const domBaseInventory = fixtureInventory(dom.repo, domBase)
  expect(domBaseInventory.tests).toHaveLength(1)
  expect(entryRuntime(domBaseInventory.tests[0])).toBe("happy-dom")
  dom.write(DOM_FIXTURE_FILE, environmentDirective("vitest", "node") + simple)
  const domOverride = dom.commit("dom node directive")
  expect(entryRuntime(fixtureInventory(dom.repo, domOverride).tests[0])).toBe("node")
  const domShard = shards.dom.findIndex(list => list.includes(DOM_FIXTURE_FILE)) + 1
  const domEntries = expectedEntriesFor(DOM_FIXTURE_FILE, "dom", domShard)
  const domRemoval = { project: "dom" as ProjectName, file: DOM_FIXTURE_FILE, groups: [], title: "effective case", reason: "override runtime" }
  const domUndeclared = evaluateRealFixture(dom.repo, domBase, domOverride, { entries: domEntries })
  expect(domUndeclared.errors.some(error => error.includes("base project dom") && error.includes("effective case"))).toBe(true)
  const domDeclared = evaluateRealFixture(dom.repo, domBase, domOverride, { entries: domEntries, removals: [domRemoval] })
  expect(domDeclared.errors.some(error => error.includes("runtime") && error.includes("disagrees"))).toBe(true)
  dom.write(DOM_FIXTURE_FILE, simple)
  const domRestored = dom.commit("dom restored control")
  expect(entryRuntime(fixtureInventory(dom.repo, domRestored).tests[0])).toBe("happy-dom")
  const domRestoredResult = evaluateRealFixture(dom.repo, domBase, domRestored, { entries: domEntries })
  expect(domRestoredResult.errors).toEqual([])
  const domBack = evaluateRealFixture(dom.repo, domOverride, domRestored, { entries: domEntries })
  expect(domBack.errors.some(error => error.includes("base project dom") && error.includes("effective case"))).toBe(true)
  const domBackDeclared = evaluateRealFixture(dom.repo, domOverride, domRestored, { entries: domEntries, removals: [domRemoval] })
  expect(domBackDeclared.errors.some(error => error.includes("declared removal") && error.includes("dom") && error.includes("effective case"))).toBe(true)

  const postgres = fixtureRepo("scriptum-effective-postgres-")
  postgres.write("vitest.config.ts", fixtureConfig("postgres"))
  postgres.write(FIXTURE_FILE, simple)
  const pgBase = postgres.commit("postgres base")
  expect(entryRuntime(fixtureInventory(postgres.repo, pgBase).tests[0])).toBe("node")
  postgres.write(FIXTURE_FILE, environmentDirective("jest", "happy-dom") + simple)
  const pgOverride = postgres.commit("postgres jest directive")
  expect(entryRuntime(fixtureInventory(postgres.repo, pgOverride).tests[0])).toBe("happy-dom")
  const pgEntries = fixtureExpected()
  const pgRemoval = { project: "postgres" as ProjectName, file: FIXTURE_FILE, groups: [], title: "effective case", reason: "override runtime" }
  const pgUndeclared = evaluateRealFixture(postgres.repo, pgBase, pgOverride, { entries: pgEntries })
  expect(pgUndeclared.errors.some(error => error.includes("base project postgres") && error.includes("effective case"))).toBe(true)
  const pgDeclared = evaluateRealFixture(postgres.repo, pgBase, pgOverride, { entries: pgEntries, removals: [pgRemoval] })
  expect(pgDeclared.errors.some(error => error.includes("runtime") && error.includes("disagrees"))).toBe(true)
  postgres.write(FIXTURE_FILE, simple)
  const pgRestored = postgres.commit("postgres restored control")
  expect(entryRuntime(fixtureInventory(postgres.repo, pgRestored).tests[0])).toBe("node")
  const pgRestoredResult = evaluateRealFixture(postgres.repo, pgBase, pgRestored, { entries: pgEntries })
  expect(pgRestoredResult.errors).toEqual([])
  const pgBack = evaluateRealFixture(postgres.repo, pgOverride, pgRestored, { entries: pgEntries })
  expect(pgBack.errors.some(error => error.includes("base project postgres") && error.includes("effective case"))).toBe(true)
  const pgBackDeclared = evaluateRealFixture(postgres.repo, pgOverride, pgRestored, { entries: pgEntries, removals: [pgRemoval] })
  expect(pgBackDeclared.errors.some(error => error.includes("declared removal") && error.includes("postgres") && error.includes("effective case"))).toBe(true)

  const domDefaults = fixtureRepo("scriptum-defaults-dom-")
  domDefaults.write("vitest.config.ts", fixtureConfig("dom", "happy-dom"))
  domDefaults.write(DOM_FIXTURE_FILE, simple)
  const domDefaultsBase = domDefaults.commit("dom defaults base")
  domDefaults.write("vitest.config.ts", fixtureConfig("dom"))
  const domDefaultsChanged = domDefaults.commit("dom default changed to node")
  expect(entryRuntime(fixtureInventory(domDefaults.repo, domDefaultsChanged).tests[0])).toBe("node")
  const domDefaultsUndeclared = evaluateRealFixture(domDefaults.repo, domDefaultsBase, domDefaultsChanged, { entries: domEntries })
  expect(domDefaultsUndeclared.errors.some(error => error.includes("base project dom") && error.includes("effective case"))).toBe(true)
  const domDefaultsDeclared = evaluateRealFixture(domDefaults.repo, domDefaultsBase, domDefaultsChanged, {
    entries: domEntries, removals: [domRemoval],
  })
  expect(domDefaultsDeclared.errors.some(error => error.includes("runtime") && error.includes("disagrees"))).toBe(true)
  domDefaults.write("vitest.config.ts", fixtureConfig("dom", "happy-dom"))
  const domDefaultsRestored = domDefaults.commit("dom default restored")
  expect(evaluateRealFixture(domDefaults.repo, domDefaultsBase, domDefaultsRestored, { entries: domEntries }).errors).toEqual([])

  const pgDefaults = fixtureRepo("scriptum-defaults-postgres-")
  pgDefaults.write("vitest.config.ts", fixtureConfig("postgres"))
  pgDefaults.write(FIXTURE_FILE, simple)
  const pgDefaultsBase = pgDefaults.commit("postgres defaults base")
  pgDefaults.write("vitest.config.ts", fixtureConfig("postgres", "happy-dom"))
  const pgDefaultsChanged = pgDefaults.commit("postgres default changed to happy-dom")
  expect(entryRuntime(fixtureInventory(pgDefaults.repo, pgDefaultsChanged).tests[0])).toBe("happy-dom")
  const pgDefaultsUndeclared = evaluateRealFixture(pgDefaults.repo, pgDefaultsBase, pgDefaultsChanged, { entries: pgEntries })
  expect(pgDefaultsUndeclared.errors.some(error => error.includes("base project postgres") && error.includes("effective case"))).toBe(true)
  const pgDefaultsDeclared = evaluateRealFixture(pgDefaults.repo, pgDefaultsBase, pgDefaultsChanged, {
    entries: pgEntries, removals: [pgRemoval],
  })
  expect(pgDefaultsDeclared.errors.some(error => error.includes("runtime") && error.includes("disagrees"))).toBe(true)
  pgDefaults.write("vitest.config.ts", fixtureConfig("postgres"))
  const pgDefaultsRestored = pgDefaults.commit("postgres default restored")
  expect(evaluateRealFixture(pgDefaults.repo, pgDefaultsBase, pgDefaultsRestored, { entries: pgEntries }).errors).toEqual([])
})

it("rejects missing or unknown runtime metadata instead of falling back to the map and preserves legacy runtimes", () => {
  const fixture = fixtureRepo("scriptum-runtime-metadata-")
  fixture.write("vitest.config.ts", fixtureConfig("node"))
  fixture.write(NODE_FIXTURE_FILE, `import { expect, it } from "vitest"\nit("metadata case", () => { expect(1).toBe(1) })\n`)
  const sha = fixture.commit("runtime metadata fixture")
  const inventory = fixtureInventory(fixture.repo, sha)
  expect(entryRuntime(inventory.tests[0])).toBe("node")
  const missingBase = compareWithBase([], withoutRuntime(inventory))
  expect(missingBase.errors.some(error => error.includes("base inventory") && error.includes("missing") && error.includes("runtime metadata"))).toBe(true)
  const unknownBase = compareWithBase([], withRuntime(inventory, "mystery"))
  expect(unknownBase.errors.some(error => error.includes("base inventory") && error.includes("unknown") && error.includes("runtime metadata"))).toBe(true)

  const nodeShard = shards.node.findIndex(list => list.includes(NODE_FIXTURE_FILE)) + 1
  const entries = expectedEntriesFor(NODE_FIXTURE_FILE, "node", nodeShard)
  const directory = tempDir()
  const raw = join(directory, "raw.json")
  const report = fixtureResult(fixture.repo, raw)
  for (const entry of entries) writeFileSync(join(directory, entry.filename), JSON.stringify(report))
  const rows = entries.map(entry => summarizeResult(entry, directory, fixture.repo))
  const missingCandidate = compareCandidateInventory(rows, withoutRuntime(inventory))
  expect(missingCandidate.errors.some(error => error.includes("candidate inventory") && error.includes("missing") && error.includes("runtime metadata"))).toBe(true)
  const unknownCandidate = compareCandidateInventory(rows, withRuntime(inventory, "mystery"))
  expect(unknownCandidate.errors.some(error => error.includes("candidate inventory") && error.includes("unknown") && error.includes("runtime metadata"))).toBe(true)
  const inconsistentCandidate = compareCandidateInventory(rows, {
    ref: inventory.ref,
    tests: [
      ...inventory.tests,
      { ...inventory.tests[0]!, groups: ["extra"], title: "extra", runtime: "happy-dom" } as unknown as TestInventory["tests"][number],
    ],
  })
  expect(inconsistentCandidate.errors.some(error => error.includes("inconsistent") && error.includes("runtime metadata"))).toBe(true)

  const legacy = fixtureRepo("scriptum-legacy-runtime-")
  legacy.write("vitest.config.ts", `import { defineConfig } from "vitest/config"\nexport default defineConfig({ test: { include: ["test/**/*.test.ts"], exclude: ["test/docs/**"] } })\n`)
  legacy.write("vitest.docs.config.ts", `import { defineConfig } from "vitest/config"\nexport default defineConfig({ test: { include: ["test/docs/**/*.test.ts"] } })\n`)
  legacy.write(DOM_FIXTURE_FILE, environmentDirective("vitest", "happy-dom") + `import { expect, it } from "vitest"\nit("legacy override case", () => { expect(1).toBe(1) })\n`)
  legacy.write("test/legacy-node.test.ts", `import { expect, it } from "vitest"\nit("legacy node case", () => { expect(1).toBe(1) })\n`)
  legacy.write("test/docs/legacy-doc.test.ts", `import { expect, it } from "vitest"\nit("legacy docs case", () => { expect(1).toBe(1) })\n`)
  const legacySha = legacy.commit("legacy unnamed runtime fixture")
  const legacyInventory = collectBaseInventory(legacySha, { root: legacy.repo, nodeModules })
  const legacyC07 = legacyInventory.tests.filter(test => test.file === DOM_FIXTURE_FILE)
  expect(legacyC07.length).toBeGreaterThan(0)
  expect(legacyC07.every(test => entryRuntime(test) === "happy-dom" && test.project === undefined)).toBe(true)
  const legacyNode = legacyInventory.tests.filter(test => test.file === "test/legacy-node.test.ts")
  expect(legacyNode.length).toBeGreaterThan(0)
  expect(legacyNode.every(test => entryRuntime(test) === "node" && test.project === undefined)).toBe(true)
  const legacyDocs = legacyInventory.tests.filter(test => test.file.startsWith("test/docs/"))
  expect(legacyDocs.length).toBeGreaterThan(0)
  expect(legacyDocs.every(test => entryRuntime(test) === "node" && test.project === "docs")).toBe(true)
})

it("requires execution runtime proofs and rejects conditional config divergence in one or both PostgreSQL jobs", () => {
  const simple = `import { expect, it } from "vitest"\nit("conditional case", () => { expect(1).toBe(1) })\n`
  const conditional = fixtureRepo("scriptum-proof-conditional-")
  writeProofSetup(conditional)
  conditional.write("vitest.config.ts", provenConfig("dom", `process.env.SCRIPTUM_TEST_POSTGRES_CONTAINER ? "node" : "happy-dom"`))
  conditional.write(DOM_FIXTURE_FILE, simple)
  const conditionalSha = conditional.commit("conditional runtime same sha")
  const conditionalInventory = fixtureInventory(conditional.repo, conditionalSha)
  expect(entryRuntime(conditionalInventory.tests[0])).toBe("happy-dom")
  expect(conditionalInventory.tests[0]!.project).toBe("dom")
  const conditionalDir = join(conditional.repo, "test-results")
  const runBoth = (env: NodeJS.ProcessEnv) => {
    runProvenFixture(conditional.repo, "dom", 1, "16", [DOM_FIXTURE_FILE], env)
    runProvenFixture(conditional.repo, "dom", 1, "18", [DOM_FIXTURE_FILE], env)
    return (["16", "18"] as const).map(postgres => summarizeResult(proofRowFor("dom", [DOM_FIXTURE_FILE], postgres), conditionalDir, conditional.repo))
  }
  const positiveRows = runBoth({})
  expect(validateRuntimeProofs(positiveRows, conditionalDir, conditionalInventory)).toEqual([])
  expect(compareWithBase(positiveRows, conditionalInventory, [], conditionalInventory).errors).toEqual([])

  const negativeRows = runBoth({ SCRIPTUM_TEST_POSTGRES_CONTAINER: "container" })
  expect(compareWithBase(negativeRows, conditionalInventory, [], conditionalInventory).errors).toEqual([])
  const divergent = validateRuntimeProofs(negativeRows, conditionalDir, conditionalInventory)
  for (const filename of [resultFile("dom", 1, "16"), resultFile("dom", 1, "18")]) {
    expect(divergent.some(error => error.includes("disagrees with candidate inventory") && error.includes(filename))).toBe(true)
  }

  runProvenFixture(conditional.repo, "dom", 1, "16", [DOM_FIXTURE_FILE], {})
  runProvenFixture(conditional.repo, "dom", 1, "18", [DOM_FIXTURE_FILE], { SCRIPTUM_TEST_POSTGRES_CONTAINER: "container" })
  const oneRow = ["16", "18"].map(postgres => summarizeResult(proofRowFor("dom", [DOM_FIXTURE_FILE], postgres), conditionalDir, conditional.repo))
  const oneDivergence = validateRuntimeProofs(oneRow, conditionalDir, conditionalInventory)
  expect(oneDivergence.some(error => error.includes("disagrees with candidate inventory") && error.includes(resultFile("dom", 1, "18")))).toBe(true)
  expect(oneDivergence.every(error => !error.includes(resultFile("dom", 1, "16")))).toBe(true)

  const control = fixtureRepo("scriptum-proof-control-")
  writeProofSetup(control)
  control.write("vitest.config.ts", provenConfig("postgres", `"node"`))
  control.write(FIXTURE_FILE, simple)
  const controlSha = control.commit("unconditional node control")
  const controlInventory = fixtureInventory(control.repo, controlSha)
  expect(entryRuntime(controlInventory.tests[0])).toBe("node")
  const controlDir = join(control.repo, "test-results")
  runProvenFixture(control.repo, "postgres", 1, "16", [FIXTURE_FILE], { SCRIPTUM_TEST_POSTGRES_CONTAINER: "container" })
  runProvenFixture(control.repo, "postgres", 1, "18", [FIXTURE_FILE], { SCRIPTUM_TEST_POSTGRES_CONTAINER: "container" })
  const controlRows = ["16", "18"].map(postgres => summarizeResult(proofRow([FIXTURE_FILE], postgres), controlDir, control.repo))
  expect(validateRuntimeProofs(controlRows, controlDir, controlInventory)).toEqual([])
})

it("validates runtime proofs for skipped files, staleness, duplication, mixing, invalid values and source divergence", () => {
  const secondFile = "test/a03-operation-identity.test.ts"
  const simple = (title: string) => `import { expect, it } from "vitest"\nit("${title}", () => { expect(1).toBe(1) })\n`
  const fixture = fixtureRepo("scriptum-proof-artifacts-")
  writeProofSetup(fixture)
  fixture.write("vitest.config.ts", provenConfig("postgres", `"node"`))
  fixture.write(FIXTURE_FILE, simple("proof case one"))
  fixture.write(secondFile, simple("proof case two"))
  const sha = fixture.commit("proof artifacts fixture")
  const inventory = fixtureInventory(fixture.repo, sha)
  const directory = join(fixture.repo, "test-results")
  runProvenFixture(fixture.repo, "postgres", 1, "16", [FIXTURE_FILE, secondFile])
  runProvenFixture(fixture.repo, "postgres", 1, "18", [FIXTURE_FILE, secondFile])
  const rows = ["16", "18"].map(postgres => summarizeResult(proofRow([FIXTURE_FILE, secondFile], postgres), directory, fixture.repo))
  expect(validateRuntimeProofs(rows, directory, inventory)).toEqual([])

  const pg18ProofPath = join(directory, runtimeProofFile(resultFile("postgres", 1, "18")))
  const pg18ResultPath = join(directory, resultFile("postgres", 1, "18"))
  const originalProof = JSON.parse(readFileSync(pg18ProofPath, "utf8")) as { version: number; project: string; shard: number; postgres?: string; result: string; resultDigest: string; files: Array<{ file: string; runtime: string }> }
  const originalResult = readFileSync(pg18ResultPath, "utf8")
  const restoreProof = () => writeFileSync(pg18ProofPath, JSON.stringify(originalProof))
  const restoreResult = () => writeFileSync(pg18ResultPath, originalResult)
  const invalid = (change: (proof: typeof originalProof) => void) => {
    const copy = structuredClone(originalProof)
    change(copy)
    writeFileSync(pg18ProofPath, JSON.stringify(copy))
    return validateRuntimeProofs(rows, directory, inventory)
  }

  const mismatchInventory: TestInventory = {
    ...inventory,
    tests: inventory.tests.map(test => test.file === secondFile ? { ...test, runtime: "happy-dom" } : test),
  }
  const divergence = validateRuntimeProofs(rows, directory, mismatchInventory)
  expect(divergence.some(error => error.includes("disagrees with candidate inventory") && error.includes(secondFile))).toBe(true)
  expect(divergence.every(error => !error.includes(FIXTURE_FILE))).toBe(true)

  rmSync(pg18ProofPath)
  const missingProof = validateRuntimeProofs(rows, directory, inventory)
  expect(missingProof.some(error => error.includes("missing runtime proof") && error.includes(runtimeProofFile(resultFile("postgres", 1, "18"))))).toBe(true)
  restoreProof()

  const changedReport = JSON.parse(originalResult) as { startTime: number }
  changedReport.startTime += 1
  writeFileSync(pg18ResultPath, JSON.stringify(changedReport))
  const stale = validateRuntimeProofs(rows, directory, inventory)
  expect(stale.some(error => error.includes("stale") || error.includes("digest"))).toBe(true)
  restoreResult()

  expect(invalid(proof => { proof.files[0]!.runtime = "mystery" }).some(error => error.includes("invalid runtime value") && error.includes("mystery"))).toBe(true)
  expect(invalid(proof => { proof.files.push(structuredClone(proof.files[0]!)) }).some(error => error.includes("duplicate file entry"))).toBe(true)
  expect(invalid(proof => { proof.files.push({ file: "test/c05-event-cursor.test.ts", runtime: "node" }) }).some(error => error.includes("unexpected file"))).toBe(true)
  expect(invalid(proof => { proof.shard = 2 }).some(error => error.includes("shard") && error.includes("does not match"))).toBe(true)
  expect(invalid(proof => { proof.files = proof.files.filter(item => item.file !== secondFile) }).some(error => error.includes("missing file") && error.includes(secondFile))).toBe(true)
  expect(invalid(proof => { proof.version = 2 }).some(error => error.includes("invalid runtime proof"))).toBe(true)
  restoreProof()

  const skipRepo = fixtureRepo("scriptum-proof-skipped-")
  writeProofSetup(skipRepo)
  skipRepo.write("vitest.config.ts", provenConfig("postgres", `"node"`))
  skipRepo.write(FIXTURE_FILE, `import { expect, it } from "vitest"\nit.skip("skipped proof case", () => { expect(1).toBe(1) })\n`)
  const skipSha = skipRepo.commit("skipped runtime proof fixture")
  const skipInventory = fixtureInventory(skipRepo.repo, skipSha)
  const skipDir = join(skipRepo.repo, "test-results")
  runProvenFixture(skipRepo.repo, "postgres", 1, "16", [FIXTURE_FILE])
  runProvenFixture(skipRepo.repo, "postgres", 1, "18", [FIXTURE_FILE])
  const skipDeclarations: ExpectedTestException[] = [{ project: "postgres", file: FIXTURE_FILE, groups: [], title: "skipped proof case", reason: "fully skipped fixture" }]
  const skipRows = ["16", "18"].map(postgres => summarizeResult(proofRow([FIXTURE_FILE], postgres), skipDir, skipRepo.repo, skipDeclarations))
  expect(skipRows.every(row => row.skipped === 1 && row.errors.length === 0)).toBe(true)
  expect(validateRuntimeProofs(skipRows, skipDir, skipInventory)).toEqual([])
  for (const postgres of ["16", "18"]) {
    const proof = JSON.parse(readFileSync(join(skipDir, runtimeProofFile(resultFile("postgres", 1, postgres))), "utf8")) as { files: Array<{ file: string; runtime: string }> }
    expect(proof.files).toEqual([{ file: FIXTURE_FILE, runtime: "node" }])
  }
})

it("CI concurrency uses per-PR cancellation only on pull requests and unique runs elsewhere", () => {
  for (const file of [".github/workflows/ci.yml", ".github/workflows/ai-latest.yml"]) {
    const workflow = readFileSync(join(root, file), "utf8")
    expect(workflow, file).toContain("github.event.pull_request.number")
    expect(workflow, file).toContain("github.run_id")
    expect(workflow, file).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}")
  }
})
