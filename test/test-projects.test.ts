import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { expect, it } from "vitest"
import { expectedResults } from "../scripts/test-results.ts"
import { discoverTestFiles, findDatabaseImports, validateProjectPlan } from "./project-guard.ts"
import {
  databaseEnabled, expectedRemovals, expectedSkips, postgresVersions, projectNames, projects, shards, type ProjectName,
} from "./projects.ts"

const root = resolve(import.meta.dirname, "..")
const testFiles = discoverTestFiles(root)
const readText = (file: string) => existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : undefined

it("every test file belongs to exactly one non-empty project and one non-empty shard", () => {
  expect(testFiles.length).toBeGreaterThan(0)
  expect(validateProjectPlan({ projects, shards }, testFiles)).toEqual([])
  expect(Object.keys(projects).sort()).toEqual([...projectNames].sort())
  expect(Object.keys(shards).sort()).toEqual([...projectNames].sort())
})

it("a file without project, an empty project and an empty shard are refused", () => {
  const missing = validateProjectPlan({
    projects: { node: ["test/a.test.ts"] },
    shards: { node: [["test/a.test.ts"]] },
  }, ["test/a.test.ts", "test/b.test.ts"])
  expect(missing).toContain("unassigned test file: test/b.test.ts")

  const empty = validateProjectPlan({
    projects: { node: [], dom: ["test/a.test.ts"] },
    shards: { node: [[]], dom: [["test/a.test.ts"]] },
  }, ["test/a.test.ts"])
  expect(empty.join("\n")).toMatch(/empty project: node/)
  expect(empty.join("\n")).toMatch(/empty shard: node shard 1/)

  const duplicate = validateProjectPlan({
    projects: { a: ["test/a.test.ts"], b: ["test/a.test.ts"] },
    shards: { a: [["test/a.test.ts"]], b: [["test/a.test.ts"]] },
  }, ["test/a.test.ts"])
  expect(duplicate.join("\n")).toMatch(/file in more than one project: test\/a\.test\.ts/)
})

it("Projects without a database have no database import, direct or transitive, and PostgreSQL projects cover 16 and 18", () => {
  expect(postgresVersions).toEqual(["16", "18"])
  const noDatabase = projectNames.filter(project => !databaseEnabled(project))
  expect(noDatabase).toEqual(["node", "docs"])
  const files = noDatabase.flatMap(project => projects[project as ProjectName])
  expect(findDatabaseImports(files, readText)).toEqual([])
  const transitive: Record<string, string> = {
    "test/start.test.ts": 'import { helper } from "./helper.ts"\n',
    "test/helper.ts": 'import { runner } from "./support/executor.ts"\n',
    "test/support/executor.ts": 'import { agents } from "./agents.ts"\n',
    "test/support/agents.ts": 'import { createPostgresStore } from "../../src/postgres/index.ts"\n',
  }
  expect(findDatabaseImports(["test/start.test.ts"], file => transitive[file])).toEqual([
    expect.stringContaining("support/agents.ts"),
  ])
})

it("each database file runs in one shard per PostgreSQL version and other files once", () => {
  const runs = expectedResults()
  for (const project of projectNames) {
    for (const file of projects[project as ProjectName]) {
      const entries = runs.filter(entry => entry.files.includes(file))
      if (databaseEnabled(project)) {
        expect(entries.map(entry => entry.postgres).sort(), file).toEqual([...postgresVersions].sort())
        for (const version of postgresVersions) {
          expect(entries.filter(entry => entry.postgres === version), `${file} PG${version}`).toHaveLength(1)
        }
      } else {
        expect(entries, file).toHaveLength(1)
        expect(entries[0]!.postgres).toBeUndefined()
      }
    }
  }
})

it("declared skips and removals carry a reason and structured identity", () => {
  for (const entry of [...expectedSkips, ...expectedRemovals]) {
    expect(projectNames, entry.file).toContain(entry.project)
    expect(entry.file, entry.title).toMatch(/^(?:\w+\/)*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?$/)
    expect(Array.isArray(entry.groups), entry.file).toBe(true)
    for (const group of entry.groups) expect(typeof group, entry.file).toBe("string")
    expect(entry.title.trim().length, entry.file).toBeGreaterThan(0)
    expect(entry.reason.trim().length, entry.file).toBeGreaterThan(0)
    expect(entry.file.startsWith("test/") ? readText(entry.file) !== undefined || expectedRemovals.includes(entry) : true).toBe(true)
  }
})

it("CI matrices match the project and shard map", () => {
  const workflow = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8")
  const job = (id: string) => {
    const start = workflow.indexOf(`\n  ${id}:\n`)
    if (start < 0) return ""
    const rest = workflow.slice(start + 1)
    const next = rest.slice(1).search(/^  [A-Za-z0-9_-]+:\n/m)
    return next < 0 ? rest : rest.slice(0, next + 1)
  }
  const versions = `[${postgresVersions.map(version => `"${version}"`).join(", ")}]`
  const postgres = job("postgres")
  expect(postgres).toContain(`postgres: ${versions}`)
  expect(postgres).toContain(`shard: [${shards.postgres.map((_, index) => index + 1).join(", ")}]`)
  const ui = job("executor")
  expect(ui).toContain(`postgres: ${versions}`)
  for (const project of ["dom", "executor"] as const) {
    const count = shards[project].length
    if (count > 1) expect(ui).toContain(`shard: [${Array.from({ length: count }, (_, index) => index + 1).join(", ")}]`)
    else if (project === "dom") expect(ui).toContain("node scripts/test-shard.ts dom 1")
    else expect(ui).toContain("pnpm test:executor")
  }
})
