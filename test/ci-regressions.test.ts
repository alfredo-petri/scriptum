import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, expect, it } from "vitest"
import { collectBaseInventory } from "../scripts/test-inventory.ts"
import { planChanged, planFileCount } from "../scripts/test-change-plan.ts"
import {
  compareCandidateInventory, compareWithBase, expectedResults, normalizeResultPath, summarizeResult,
  type ExpectedResult, type TestInventory,
} from "../scripts/test-results.ts"
import { discoverTestFiles } from "./project-guard.ts"
import { postgresVersions, projectNames, projects, shards, type ProjectName } from "./projects.ts"

const root = resolve(import.meta.dirname, "..")
const temps: string[] = []
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function tempDir(prefix = "p3-reg-") {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

interface FixtureAssertion { fullName: string; title: string; status: string; duration: number }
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
    const assertions = (names[file] ?? [`case:${file}`]).map(name => ({ fullName: name, title: name, status: "passed", duration: 1 }))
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
  const tests = Object.entries(names).flatMap(([file, list]) => list.map(name => ({ file, name })))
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
  const compared = compareWithBase(rows, inventory, removals)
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
  mutateFile(directory, entry, "test/p18-teardown.test.ts", assertions => assertions.filter(item => item.fullName !== P19))
  const { errors } = evaluate(directory, inventoryFrom(names))
  expect(errors.some(error => error.includes(P19) && error.includes(`PostgreSQL 18`) && error.includes(`shard ${entry.shard}`))).toBe(true)
})

it("rejects A03 removed only from PostgreSQL 16 in real JSON", () => {
  const directory = tempDir()
  const names = writeFixture(directory)
  const entry = expectedEntry("test/a03-operation-identity.test.ts", "16")
  mutateFile(directory, entry, "test/a03-operation-identity.test.ts", assertions => assertions.filter(item => item.fullName !== A03_FIRST))
  const { errors } = evaluate(directory, inventoryFrom(names))
  expect(errors.some(error => error.includes(A03_FIRST) && error.includes(`PostgreSQL 16`) && error.includes(`shard ${entry.shard}`))).toBe(true)
})

it("requires new cases and multiplicity to match in every environment and every shard", () => {
  const directory = tempDir()
  const names = writeFixture(directory)
  const pg16 = expectedEntry("test/p18-teardown.test.ts", "16")
  const pg18 = expectedEntry("test/p18-teardown.test.ts", "18")
  const added = { fullName: "new case added to both environments", title: "new case", status: "passed", duration: 1 }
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
    const index = assertions.findIndex(item => item.fullName === P01_REPEATED)
    return assertions.filter((_, position) => position !== index)
  })
  mutateFile(other, p01_18, "test/p01-error-order.test.ts", assertions => {
    const index = assertions.findIndex(item => item.fullName === P01_REPEATED)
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
    test: P19,
    reason: "case intentionally retired",
  }
  const partialDir = tempDir()
  writeFixture(partialDir, names)
  const p18 = expectedEntry("test/p18-teardown.test.ts", "18")
  mutateFile(partialDir, p18, "test/p18-teardown.test.ts", assertions => assertions.filter(item => item.fullName !== P19))
  const partial = evaluate(partialDir, inventoryFrom(names), [removal])
  expect(partial.errors.some(error => error.includes("declared removal hides partial presence") && error.includes(P19))).toBe(true)

  const fullDir = tempDir()
  writeFixture(fullDir, names)
  mutateFile(fullDir, expectedEntry("test/p18-teardown.test.ts", "16"), "test/p18-teardown.test.ts", assertions => assertions.filter(item => item.fullName !== P19))
  mutateFile(fullDir, p18, "test/p18-teardown.test.ts", assertions => assertions.filter(item => item.fullName !== P19))
  const full = evaluate(fullDir, inventoryFrom(names), [removal])
  expect(full.errors).toEqual([])
  expect(full.lines.some(line => line.includes("Expected removal declared") && line.includes(P19))).toBe(true)

  const multiplicityDir = tempDir()
  writeFixture(multiplicityDir, names)
  const multiplicityRemoval = {
    project: "postgres" as ProjectName,
    file: "test/p01-error-order.test.ts",
    test: P01_REPEATED,
    reason: "one duplicate intentionally retired",
  }
  for (const version of postgresVersions) {
    const entry = expectedEntry("test/p01-error-order.test.ts", version)
    mutateFile(multiplicityDir, entry, "test/p01-error-order.test.ts", assertions => {
      const index = assertions.findIndex(item => item.fullName === P01_REPEATED)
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
    { file: "scripts/probe.spec.ts", name: "fixture outside test one" },
    { file: "scripts/probe.spec.ts", name: "fixture outside test two" },
    { file: "test/docs/docs-probe.spec.ts", name: "docs fixture alternative extension" },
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
      assertionResults: [{ fullName: `case ${file}`, title: `case ${file}`, status: "passed", duration: 1 }],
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

it("candidate inventory as the next base matches executed cases without fixed counts and rejects drift", () => {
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
    tests: inventory.tests.filter(test => !(test.file === "test/p18-teardown.test.ts" && test.name === P19)),
  })
  expect(missing.errors.some(error => error.includes(P19) && error.includes("candidate 0, executed 1"))).toBe(true)
  const extra = compareCandidateInventory(rows, {
    ...inventory,
    tests: [...inventory.tests, { file: "test/p18-teardown.test.ts", name: P18 }],
  })
  expect(extra.errors.some(error => error.includes(P18) && error.includes("candidate 2, executed 1"))).toBe(true)
  const unmapped = compareCandidateInventory(rows, {
    ...inventory,
    tests: [...inventory.tests, { file: "src/test/probe.spec.mts", name: "probe" }],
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

it("CI concurrency uses per-PR cancellation only on pull requests and unique runs elsewhere", () => {
  for (const file of [".github/workflows/ci.yml", ".github/workflows/ai-latest.yml"]) {
    const workflow = readFileSync(join(root, file), "utf8")
    expect(workflow, file).toContain("github.event.pull_request.number")
    expect(workflow, file).toContain("github.run_id")
    expect(workflow, file).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}")
  }
})
